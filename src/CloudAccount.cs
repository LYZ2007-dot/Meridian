using System;
using System.IO;
using System.Net.Http;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Globalization;
using System.Collections.Generic;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Shiyu {
  internal sealed partial class CloudHost {
    sealed class Candidate {
      internal string id,token,url,userId,username;
      internal DateTime expires;
    }
    Candidate candidate;
    bool retired,switching,accountBusy;

    // Static routes and exact payloads. Never pass through headers, a path,
    // arbitrary response data or an address for an authenticated call.
    static readonly Dictionary<string,string> AuthRoutes=new Dictionary<string,string>{
      {"health","health"},{"sendRegisterCode","auth/send-register-code"},
      {"register","auth/register"},{"login","auth/login"},{"me","auth/me"},
      {"logout","auth/logout"},{"logoutAll","auth/logout-all"},{"changePassword","auth/change-password"},
      {"sendResetCode","auth/send-reset-code"},{"resetPassword","auth/reset-password"},
      {"sendVerifyCode","auth/send-verify-code"},{"verifyEmail","auth/verify-email"}
    };
    // Match CloudSync.authRequest. A known code at a different status is not
    // a valid explanation for a failed request (e.g. 503 invalid_credentials).
    static readonly Dictionary<int,string[]> Errors=new Dictionary<int,string[]>{
      {400,new[]{"invalid_json","invalid_request","invalid_username","invalid_email","weak_password",
        "invalid_code","invalid_reset","invalid_plan","invalid_precondition","invalid_upgrade"}},
      {401,new[]{"unauthorized","invalid_credentials","invalid_ticket"}},
      {403,new[]{"invalid_invite","forbidden_origin","legacy_read_only","realtime_forbidden","admin_forbidden"}},
      {404,new[]{"not_found","empty"}},{405,new[]{"method_not_allowed"}},
      {409,new[]{"registration_unavailable","email_disabled","already_verified","bootstrap_unavailable","state_changed"}},
      {413,new[]{"payload_too_large"}},{415,new[]{"unsupported_media_type"}},{426,new[]{"upgrade_required"}},
      {428,new[]{"precondition_required"}},{429,new[]{"rate_limited"}},{500,new[]{"internal_error"}},
      {503,new[]{"unavailable","too_many_streams"}}
    };
    static object Field(Map data,string key){
      object value;
      return data!=null&&data.TryGetValue(key,out value)?value:null;
    }
    static bool Exact(Map data,params string[] keys){
      return data!=null&&data.Count==keys.Length&&keys.All(data.ContainsKey);
    }
    static bool Strings(Map p,params string[] keys){
      return Exact(p,keys)&&p.Values.All(v=>v is string);
    }
    static bool ValidInput(string action,Map p){
      switch(action){
        case "register":return Strings(p,"username","email","password","inviteCode")||
          Strings(p,"username","email","password","inviteCode","code");
        case "sendRegisterCode":return Strings(p,"email","inviteCode");
        case "login":return Strings(p,"identifier","password");
        case "changePassword":return Strings(p,"currentPassword","newPassword");
        case "sendResetCode":return Strings(p,"email");
        case "resetPassword":return Strings(p,"method","email","code","newPassword")&&Equals(p["method"],"email")||
          Strings(p,"method","identifier","recoveryCode","newPassword")&&Equals(p["method"],"recovery");
        case "verifyEmail":return Strings(p,"code");
        case "activateAccount":return Exact(p,"candidateId","copyOffline")&&p["candidateId"] is string&&p["copyOffline"] is bool;
        case "cancelAccount":return Strings(p,"candidateId");
        default:return Exact(p);
      }
    }
    static bool Iso(string value){
      DateTime parsed;
      return DateTime.TryParseExact(value,"yyyy-MM-dd'T'HH:mm:ss.fff'Z'",CultureInfo.InvariantCulture,
        DateTimeStyles.None,out parsed);
    }
    static object Failure(string error,int httpStatus,int? retryAfter){
      return new {ok=false,error,httpStatus,retryAfter};
    }
    static object Success(object data){return new {ok=true,data};}
    static int? Retry(HttpResponseMessage res){
      var header=res.Headers.RetryAfter;
      if(header==null||!header.Delta.HasValue)return null;
      return (int)Math.Min(Int32.MaxValue,header.Delta.Value.TotalSeconds);
    }
    static HttpRequestMessage Api(string url,string path,string token,Map payload){
      var req=Request(PlanFiles.Endpoint(url),path,token);
      if(path!="health"&&path!="auth/me"){
        req.Method=HttpMethod.Post;
        string body=PlanFiles.Json().Serialize(payload);
        if(PlanFiles.Utf8.GetByteCount(body)>16384)throw new InvalidDataException();
        req.Content=new StringContent(body,PlanFiles.Utf8,"application/json");
      }
      return req;
    }
    static async Task<Map> ReadJson(HttpResponseMessage res,CancellationToken stop){
      return PlanFiles.Json().Deserialize<Map>(await SyncHttp.Read(res,stop,16384));
    }
    async Task Revoke(Candidate item){
      try{
        using(var req=Api(item.url,"auth/logout",item.token,new Map()))
        using(var result=await accountHttp.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,session.Token)){}
      }catch{/* Cancellation and expiry are best effort. */}
    }
    // Reload disposes the old host's clients and cancels its session. Keep
    // this one request independent and never wait for it on the UI thread.
    static void RevokePrevious(string url,string secret){
      Task.Run(async ()=>{
        try{
          using(var client=Client())
          using(var req=Api(url,"auth/logout",secret,new Map())){
            client.Timeout=TimeSpan.FromSeconds(4);
            using(var result=await client.SendAsync(req,HttpCompletionOption.ResponseHeadersRead)){}
          }
        }catch{/* The new profile is already active. */}
      });
    }
    async void Expire(string id){
      try{await Task.Delay(TimeSpan.FromMinutes(5),session.Token);}
      catch(OperationCanceledException){return;}
      if(retired||candidate==null||candidate.id!=id)return;
      var item=candidate;
      candidate=null;
      await Revoke(item);
    }
    static bool ValidHealth(Map value){
      if(!Equals(Field(value,"ok"),true)||!Equals(Field(value,"service"),"meridian-sync"))return false;
      if(Exact(value,"ok","service"))return true;
      if(!Exact(value,"ok","service","protocolVersion","authMode","emailVerification","realtime")||
         !Equals(value["protocolVersion"],2)||!(value["emailVerification"] is bool))return false;
      string mode=value["authMode"] as string;
      return mode=="token"?Equals(value["realtime"],"sse")&&!(bool)value["emailVerification"]:
        (mode=="account"||mode=="hybrid")&&Equals(value["realtime"],"ws");
    }
    object SafeReply(string action,string url,Map value,PlanFiles.SyncState state){
      if(action=="health"&&ValidHealth(value))return Success(value);
      if(action.StartsWith("send")&&Exact(value,"ok","retryAfter")&&Equals(value["ok"],true)&&Equals(value["retryAfter"],60))
        return Success(new {ok=true,retryAfter=60});
      if(action=="logout"||action=="logoutAll"||action=="changePassword"){
        if(!Exact(value,"ok")||!Equals(value["ok"],true))throw new InvalidDataException();
        return Success(new {ok=true});
      }
      if(action=="register"||action=="resetPassword"){
        if(!Regex.IsMatch(Field(value,"recoveryCode") as string??"",@"\Amr_[a-zA-Z0-9_-]{32}\z"))throw new InvalidDataException();
        if(action=="resetPassword"&&Exact(value,"ok","recoveryCode")&&Equals(value["ok"],true))
          return Success(new {ok=true,recoveryCode=(string)value["recoveryCode"]});
      }
      var user=Field(value,"user") as Map;
      if(!Exact(user,"id","username","email","emailVerified")||!(user["emailVerified"] is bool)||!(user["email"] is string))
        throw new InvalidDataException();
      string id=user["id"] as string,username=user["username"] as string;
      bool emailVerified=(bool)user["emailVerified"];
      if(!Regex.IsMatch(id??"",PlanFiles.IdPattern)||!Regex.IsMatch(username??"",PlanFiles.UserPattern))throw new InvalidDataException();
      if(action=="login"&&Exact(value,"user","token")||action=="register"&&Exact(value,"user","token","recoveryCode")){
        var token=value["token"] as string;
        if(!Regex.IsMatch(token??"",PlanFiles.SessionPattern))throw new InvalidDataException();
        string candidateId=Guid.NewGuid().ToString("N");
        candidate=new Candidate{id=candidateId,url=url,userId=id,username=username,token=token,expires=DateTime.UtcNow.AddMinutes(5)};
        Expire(candidateId);
        if(action=="register")return Success(new {candidateId,username,emailVerified,recoveryCode=(string)value["recoveryCode"]});
        return Success(new {candidateId,username,emailVerified});
      }
      if(state!=null&&state.userId==id&&state.username==username){
        if(action=="me"&&Exact(value,"user","expiresAt")&&Iso(value["expiresAt"] as string))
          return Success(new {username,emailVerified,expiresAt=(string)value["expiresAt"]});
        if(action=="verifyEmail"&&Exact(value,"user")&&emailVerified)return Success(new {username,emailVerified});
      }
      throw new InvalidDataException();
    }
    async Task ChangeProfile(Candidate item,string hash,string notice){
      string target=files.TargetPlan(item==null?null:item.url,item==null?null:item.userId);
      if(target!=""&&await script("(()=>{try{DesktopSync.parse("+PlanFiles.Json().Serialize(target)+
          ");return true;}catch{return false;}})()")!="true")throw new InvalidDataException();
      if(await script("canSwitchProfile()")!="true"||retired||
         item!=null&&(candidate!=item||item.expires<=DateTime.UtcNow))throw new InvalidOperationException();
      switching=true;
      StopEvents();
      session.Cancel();
      string oldUrl=null,oldSecret=null;
      if(item!=null&&files.Account){
        try{
          var state=files.State();
          if(!state.needsLogin){
            oldUrl=state.serverUrl;
            oldSecret=state.Secret();
          }
        }catch{/* Unreadable credentials must not prevent re-login. */}
      }
      try{
        if(item==null)files.Leave(target);
        else files.Enter(item.url,item.userId,item.username,item.token,hash,target);
      }catch{
        switching=false;
        Start();
        throw;
      }
      if(oldSecret!=null&&(oldUrl!=item.url||oldSecret!=item.token))RevokePrevious(oldUrl,oldSecret);
      candidate=null;
      post(new {cloudChanging=true});
      // Deliver the command reply before retiring this page and its COM object.
      pendingReload=notice;
    }
    string pendingReload;
    async Task<object> BindCandidate(string action,Map p){
      var item=candidate;
      if(item==null||item.id!=(string)p["candidateId"]||item.expires<=DateTime.UtcNow)
        return Failure("candidate_expired",0,null);
      if(action=="cancelAccount"){
        candidate=null;
        await Revoke(item);
      }else{
        string hash=null;
        if((bool)p["copyOffline"]){
          var text=files.OfflineSource(item.url,item.userId);
          if(text==null)return Failure("invalid_state",0,null);
          hash=PlanFiles.Revision(text);
          if(await script("confirmOfflineCopy("+PlanFiles.Json().Serialize(text)+","+
             PlanFiles.Json().Serialize(item.username)+",'"+hash.Substring(0,12)+"')")!="true")
            return Failure("invalid_state",0,null);
        }
        await ChangeProfile(item,hash,"已登录 "+item.username+"，同步尚未开启。");
      }
      return Success(new {ok=true});
    }
    async Task<object> AccountAction(string action,Map message){
      bool local=action=="activateAccount"||action=="cancelAccount";
      bool authorized=action=="me"||action=="logout"||action=="logoutAll"||action=="changePassword"||
        action=="sendVerifyCode"||action=="verifyEmail";
      var p=message.ContainsKey("payload")?message["payload"] as Map:new Map();
      if(message.Keys.Any(k=>k!="action"&&k!="id"&&k!="payload"&&(k!="url"||local))||
         !ValidInput(action,p))return Failure("invalid_request",0,null);
      if(local)return await BindCandidate(action,p);
      if((action=="register"||action=="login")&&candidate!=null){
        if(candidate.expires>DateTime.UtcNow)return Failure("invalid_state",0,null);
        candidate=null;
      }
      bool leaving=action=="logout"||action=="logoutAll";
      if(leaving&&await script("canSwitchProfile()")!="true")return Failure("invalid_state",0,null);
      PlanFiles.SyncState state=null;
      if(authorized){
        try{state=files.State();}
        catch{
          // Leave checks the active pointer and isolates unreadable state
          // without trying to use any damaged credentials on the network.
          if(action!="logout"||!files.Account)throw;
        }
        if(state==null){
          await ChangeProfile(null,null,"已清除本机授权，远端退出未确认。");
          return Success(new {ok=true});
        }
      }
      if(authorized&&!files.Account)return Failure("invalid_state",0,null);
      if(authorized&&state.needsLogin){
        if(action!="logout")return Failure("unauthorized",401,null);
        await ChangeProfile(null,null,"已返回离线日程。远端会话状态未确认。");
        return Success(new {ok=true});
      }
      string url;
      try{url=authorized?state.serverUrl:PlanFiles.Endpoint(Field(message,"url") as string);}
      catch(InvalidDataException){return Failure("invalid_request",0,null);}
      var stop=session.Token;
      var secret=authorized?state.Secret():null;
      object reply;
      int status=0;
      int? retry=null;
      bool success=false;
      try{
        using(var req=Api(url,AuthRoutes[action],secret,p))
        using(var timeout=SyncHttp.Deadline(accountHttp,stop))
        using(var res=await accountHttp.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,timeout.Token)){
          stop.ThrowIfCancellationRequested();
          status=(int)res.StatusCode;
          retry=Retry(res);
          // A wrong current password also returns 401. Only that endpoint
          // needs the small error payload to distinguish it from expiry.
          bool rejected=authorized&&(status==401||status==403);
          bool checkPassword=action=="changePassword"&&status==401;
          var body=rejected&&!checkPassword?null:await ReadJson(res,timeout.Token);
          stop.ThrowIfCancellationRequested();
          int expected=action=="register"?201:action.StartsWith("send")?202:200;
          if(status==expected){
            reply=SafeReply(action,url,body,state);
            success=true;
          }else{
            string error=Field(body,"error") as string;
            string[] allowed;
            if(!Exact(body,"error")||!Errors.TryGetValue(status,out allowed)||!allowed.Contains(error))error="invalid_response";
            if(rejected&&!(checkPassword&&error=="invalid_credentials")){
              Unauthorized(state);
              error="unauthorized";
            }
            reply=Failure(error,status,retry);
          }
        }
      }catch{
        if(authorized&&!stop.IsCancellationRequested&&(status==401||status==403))Unauthorized(state);
        reply=Failure(status==0?"network_error":"invalid_response",status,retry);
      }
      stop.ThrowIfCancellationRequested();
      if(leaving&&(success||action=="logout")){
        await ChangeProfile(null,null,!success?"已清除本机授权，远端退出未确认。":
          action=="logoutAll"?"已退出全部设备，已返回离线日程。":"已退出本机，已返回离线日程。");
      }else if(success&&action=="changePassword")Unauthorized(state);
      return reply;
    }
  }
}
