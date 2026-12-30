using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Shiyu {
  // The public bridge has no general-purpose transport, file or credential operations.
  internal sealed class AiHost : IDisposable {
    readonly PlanFiles files;
    readonly Form owner;
    readonly Action<string> onAppIcon;
    Action<object> post;
    int lastId,lastUi,running;
    bool modal;
    string corruptDigest;
    CancellationTokenSource active;
    const string EmptyVersion="00000000000000000000000000000000";
    const string Prefix="以下 JSON 是我选中的材料，日期按本地时间。\n<meridian_data>\n";
    const string Suffix="\n</meridian_data>";
    const int MaxCommand=160*1024;

    internal AiHost(PlanFiles files,Form owner,Action<object> post,Action<string> onAppIcon=null){
      this.files=files;
      this.owner=owner;
      this.post=post;
      this.onAppIcon=onAppIcon;
    }
    public void Dispose(){
      post=null;
      Stop();
    }
    void Stop(){
      if(active!=null)active.Cancel();
    }
    sealed class Failure:Exception {
      internal string Code;
      internal Failure(string code){Code=code;}
    }
    static void Require(bool ok,string code="invalid_request"){
      if(!ok)throw new Failure(code);
    }
    static string Json(object value){return PlanFiles.Json().Serialize(value);}
    static bool Valid(string s,int max){
      return !String.IsNullOrWhiteSpace(s)&&s.Length<=max&&!s.Contains("\0");
    }
    static Map Fields(object value,params string[] keys){
      var row=value as Map;
      Require(row!=null&&row.Count==keys.Length&&keys.All(row.ContainsKey));
      return row;
    }
    static string Field(Map row,string key){
      var s=row[key] as string;
      Require(s!=null);
      return s;
    }
    static int Number(object value){
      Require(value is int&&(int)value>0);
      return (int)value;
    }
    // JavaScriptSerializer accepts duplicate/quoted keys, date conversions and
    // loose JSON. Parse only JSON tokens, retaining integer type and exact keys.
    sealed class Reader {
      readonly string raw;
      int at;
      Reader(string raw){this.raw=raw;}
      internal static Map Parse(string raw,int limit=MaxCommand){
        Require(raw!=null&&raw.Length<=limit&&PlanFiles.Utf8.GetByteCount(raw)<=limit);
        var reader=new Reader(raw);
        var result=reader.Value(0) as Map;
        Require(result!=null&&reader.Peek()=='\0'&&reader.at==raw.Length);
        return result;
      }
      char Peek(){
        while(at<raw.Length&&" \t\r\n".IndexOf(raw[at])>=0)at++;
        return at<raw.Length?raw[at]:'\0';
      }
      bool Eat(char c){
        if(Peek()!=c)return false;
        at++;
        return true;
      }
      string Quoted(){
        Require(Eat('"'));
        var text=new StringBuilder();
        while(at<raw.Length){
          char ch=raw[at++];
          if(ch=='"'){
            var s=text.ToString();
            PlanFiles.Utf8.GetByteCount(s);
            return s;
          }
          Require(ch>=32);
          if(ch=='\\'){
            Require(at<raw.Length);
            ch=raw[at++];
            if(ch=='u'){
              Require(at+4<=raw.Length);
              int n=0;
              for(int j=0;j<4;j++){
                int digit="0123456789abcdef".IndexOf(Char.ToLowerInvariant(raw[at++]));
                Require(digit>=0);
                n=n*16+digit;
              }
              ch=(char)n;
            }else{
              int i="\"\\/bfnrt".IndexOf(ch);
              Require(i>=0);
              ch="\"\\/\b\f\n\r\t"[i];
            }
          }
          text.Append(ch);
        }
        throw new Failure("invalid_request");
      }
      static readonly Regex scalar=new Regex(@"\G(?:null|true|false|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)");
      object Value(int depth){
        Require(depth<=12);
        if(Eat('{')){
          var row=new Map();
          if(!Eat('}')){
            do{
              string key=Quoted();
              Require(!row.ContainsKey(key)&&Eat(':'));
              row.Add(key,Value(depth+1));
            }while(Eat(','));
            Require(Eat('}'));
          }
          return row;
        }
        if(Eat('[')){
          var values=new List<object>();
          if(!Eat(']')){
            do{values.Add(Value(depth+1));}while(Eat(','));
            Require(Eat(']'));
          }
          return values.ToArray();
        }
        if(Peek()=='"')return Quoted();
        var match=scalar.Match(raw,at);
        Require(match.Success);
        at+=match.Length;
        if(match.Value=="null")return null;
        if(match.Value=="true")return true;
        if(match.Value=="false")return false;
        int n;
        if(Int32.TryParse(match.Value,out n))return n;
        return new object(); // non-integer metadata, never usable as a command field
      }
    }
    static bool Loop(string host){
      return host=="localhost"||host=="127.0.0.1"||host=="[::1]";
    }
    internal static string Normalize(string raw,string sync){
      Require(raw!=null&&raw.Length<=512,"invalid_config");
      var s=raw.Trim();
      var match=Regex.Match(s,@"\A([Hh][Tt][Tt][Pp][Ss]?)://([a-zA-Z0-9.-]+|\[::1\])(?::([1-9][0-9]{0,4}))?((?:/api)?/v1)?/?\z");
      Require(match.Success,"invalid_config");
      var scheme=match.Groups[1].Value.ToLowerInvariant();
      var host=match.Groups[2].Value.ToLowerInvariant();
      var port=match.Groups[3].Value;
      var path=match.Groups[4].Value;
      Require(host.Length<=253&&(scheme=="https"||Loop(host))&&
        !Regex.IsMatch(host,@"(?:\A|\.)meridian\.wenjiu\.casa\z"),"invalid_config");
      if(host!="[::1]"){
        string[] labels=host.Split('.');
        Require(labels.All(x=>Regex.IsMatch(x,@"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z")),"invalid_config");
        if(Regex.IsMatch(labels.Last(),@"\A(?:[0-9]+|0x[0-9a-f]*)\z"))
          Require(labels.Length==4&&labels.All(x=>Regex.IsMatch(x,@"\A(?:0|[1-9][0-9]{0,2})\z")&&Int32.Parse(x)<=255),"invalid_config");
      }
      Require(port==""||Int32.Parse(port)<=65535,"invalid_config");
      string origin=scheme+"://"+host+(port==""||port==(scheme=="https"?"443":"80")?"":":"+port);
      Uri uri;
      Require(Uri.TryCreate(s,UriKind.Absolute,out uri)&&uri.GetLeftPart(UriPartial.Authority)==new Uri(origin).GetLeftPart(UriPartial.Authority)&&
        (uri.AbsolutePath==path||uri.AbsolutePath==path+"/")&&
        (String.IsNullOrEmpty(sync)||new Uri(sync).GetLeftPart(UriPartial.Authority)!=uri.GetLeftPart(UriPartial.Authority)),"invalid_config");
      return origin+path;
    }
    sealed class Config {
      internal string Version=EmptyVersion, Url="", Model="", Cipher, Key;
      internal object[] Custom=new object[0];
      internal object Info(){
        return new {configured=Url!="",hasKey=Cipher!=null,baseUrl=Url,model=Model,customPerspectives=Custom};
      }
      internal string Encode(){
        Version=Guid.NewGuid().ToString("N");
        return Json(new {schema=1,configVersion=Version,baseUrl=Url,model=Model,customPerspectives=Custom,encryptedKey=Cipher});
      }
      internal void Validate(string secret,string cipher){
        Require(Url==""?Key==null:Key!=null||Loop(new Uri(Url).Host)||new Uri(Url).Host==new Uri("http://[::1]").Host,"invalid_config");
        CheckFields(secret,cipher);
      }
      internal void CheckFields(string secret,string cipher){
        foreach(string s in new[]{secret,cipher}){
          if(String.IsNullOrEmpty(s))continue;
          Require(!Url.Contains(s)&&!Model.Contains(s)&&
            !Custom.Cast<Map>().Any(m=>m.Values.Cast<string>().Any(t=>t.Contains(s))),"invalid_config");
        }
      }
    }
    static Config Draft(Map row){
      string url=Field(row,"baseUrl"),model=Field(row,"model");
      if(url!="")url=Normalize(url,null);
      Require(url==""?model=="":Regex.IsMatch(model,@"\A[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}\z"),"invalid_config");
      var custom=row["customPerspectives"] as object[];
      Require(custom!=null&&custom.Length<=10,"invalid_config");
      var ids=new HashSet<string>();
      var names=new HashSet<string>();
      foreach(var item in custom){
        var p=Fields(item,"id","title","prompt");
        string id=Field(p,"id"),name=Field(p,"title"),prompt=Field(p,"prompt");
        Require(Regex.IsMatch(id,@"\A[a-zA-Z0-9_-]{1,80}\z")&&ids.Add(id)&&Valid(name,40)&&
          !Regex.IsMatch(name,@"[\r\n\u2028\u2029]")&&names.Add(name.Trim())&&Valid(prompt,1200),"invalid_config");
        p["title"]=name.Trim();
        p["prompt"]=prompt.Replace("\r\n","\n").Replace('\r','\n');
      }
      return new Config{Url=url,Model=model,Custom=custom};
    }
    static byte[] Entropy(PlanFiles.LocalConfig file,string url){
      return PlanFiles.Utf8.GetBytes("Meridian/AI/v1\n"+file.Profile+"\n"+url);
    }
    static Config Decode(PlanFiles.LocalConfig file){
      if(file.Raw=="")return new Config();
      var row=Fields(Reader.Parse(file.Raw),"schema","configVersion","baseUrl","model","customPerspectives","encryptedKey");
      // The sync endpoint can change independently of this profile's AI file.
      // Check it at request time, never as part of decoding the stored key.
      var c=Draft(row);
      c.Version=Field(row,"configVersion");
      Require(Number(row["schema"])==1&&Regex.IsMatch(c.Version,@"\A[0-9a-f]{32}\z")&&c.Version!=EmptyVersion);
      if(row["encryptedKey"]!=null){
        c.Cipher=Field(row,"encryptedKey");
        byte[] value=ProtectedData.Unprotect(Convert.FromBase64String(c.Cipher),Entropy(file,c.Url),DataProtectionScope.CurrentUser);
        try{
          c.Key=PlanFiles.Utf8.GetString(value);
          PlanFiles.CheckLegacyKey(c.Key);
        }finally{Array.Clear(value,0,value.Length);}
      }
      c.Validate(c.Key,c.Cipher);
      return c;
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    bool Foreground(){
#if VERIFY
      if(AiHostTests.Enabled)return AiHostTests.Foreground;
#endif
      return post!=null&&!owner.IsDisposed&&owner.Visible&&owner.WindowState!=FormWindowState.Minimized&&GetForegroundWindow()==owner.Handle;
    }
    string Password(string url){
      using(var box=new Form{Text="Meridian · 输入接口密钥",StartPosition=FormStartPosition.CenterParent,
        ShowInTaskbar=false,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false,
        ClientSize=new Size(470,216),Font=owner.Font}){
        var input=new TextBox{UseSystemPasswordChar=true,Left=18,Top=121,Width=434};
        var ok=new Button{Text="确认保存",DialogResult=DialogResult.OK,Left=354,Top=167,Width=98,Height=30};
        var cancel=new Button{Text="取消",DialogResult=DialogResult.Cancel,Left=252,Top=167,Width=92,Height=30};
        box.Controls.AddRange(new Control[]{input,new Label{Left=18,Top=16,Width=434,Height=25,Text="请核对接收密钥的完整地址，再输入密钥。"},
          new TextBox{Left=18,Top=43,Width=434,Height=66,Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,
            Text=url+"/chat/completions",TabStop=false},ok,cancel});
        box.AcceptButton=ok;
        box.CancelButton=cancel;
#if VERIFY
        AiHostTests.Prompt(box,input,ok);
#endif
        modal=true;
        try{
          Require(box.ShowDialog(owner)==DialogResult.OK,"cancelled");
          return input.Text;
        }finally{input.Clear();modal=false;}
      }
    }
    bool ConfirmClear(){
#if VERIFY
      if(AiHostTests.Enabled)return true;
#endif
      modal=true;
      try{
        return MessageBox.Show(owner,"清除本档案的接口、密钥和本机自定义视角？历史批注与日程会保留。",
          "Meridian",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
      }finally{modal=false;}
    }
    Config Save(Map payload,Config old,PlanFiles.LocalConfig file){
      var row=Fields(payload["config"],"baseUrl","model","customPerspectives");
      var next=Draft(row);
      // Continue to reject a new conflicting endpoint. A later sync change
      // must not prevent local edits to existing perspectives or the model.
      if(next.Url!=""&&next.Url!=old.Url)Normalize(next.Url,file.SyncOrigin);
      string action=Field(payload,"keyAction");
      next.CheckFields(old.Key,old.Cipher);
      if(action=="keep"){
        Require(old.Url==""||old.Url==next.Url,"invalid_config");
        next.Key=old.Key;
        next.Cipher=old.Cipher;
      }else if(action=="prompt"){
        Require(next.Url!="","invalid_config");
        next.Key=Password(next.Url);
        try{PlanFiles.CheckLegacyKey(next.Key);}catch{throw new Failure("invalid_config");}
        var bytes=PlanFiles.Utf8.GetBytes(next.Key);
        try{
          next.Cipher=Convert.ToBase64String(ProtectedData.Protect(bytes,Entropy(file,next.Url),DataProtectionScope.CurrentUser));
        }finally{Array.Clear(bytes,0,bytes.Length);}
      }else Require(action=="remove");
      next.Validate(next.Key,next.Cipher);
      return next;
    }
    static object[] Items(object value,int limit){
      var items=value as object[];
      Require(items!=null&&items.Length<=limit);
      return items;
    }
    static void CheckCard(object value,int maxBody){
      var card=Fields(value,"date","body");
      Require(Regex.IsMatch(Field(card,"date"),@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}\z")&&Valid(Field(card,"body"),maxBody));
    }
    static void CheckPeriod(object value){
      var period=value as Map;
      Require(period!=null&&period.ContainsKey("month")&&period.Keys.All(k=>k=="month"||k=="memos"||k=="goals"||k=="workload"));
      string month=Field(period,"month");
      Require(Regex.IsMatch(month,@"\A[0-9]{4}-(?:0[1-9]|1[0-2])\z"));
      object part;
      if(period.TryGetValue("memos",out part))foreach(var card in Items(part,8))CheckCard(card,350);
      if(period.TryGetValue("goals",out part))foreach(var item in Items(part,8)){
        var goal=Fields(item,"title","done","progress");
        Require(Valid(Field(goal,"title"),120)&&goal["done"] is bool&&Field(goal,"progress").Length<=160);
      }
      if(period.TryGetValue("workload",out part)){
        var stats=Fields(part,"activeDays","busyMinutes","busiest","total","done","incomplete","unmarked","ddlCount");
        Require(stats.All(p=>p.Key=="busiest"||p.Value is int&&(int)p.Value>=0));
        foreach(var item in Items(stats["busiest"],3)){
          var day=Fields(item,"date","busyMinutes");
          Require(Regex.IsMatch(Field(day,"date"),@"\A"+month+@"-[0-9]{2}\z")&&day["busyMinutes"] is int&&(int)day["busyMinutes"]>=0);
        }
      }
    }
    static void CheckPrompt(string system,string user){
      Require(Valid(system,2000)&&Valid(user,16000)&&system.Length+2+user.Length<=16000&&
        PlanFiles.Utf8.GetByteCount(system+"\n\n"+user)<=65536&&
        user.StartsWith(Prefix,StringComparison.Ordinal)&&user.EndsWith(Suffix,StringComparison.Ordinal));
      var json=user.Substring(Prefix.Length,user.Length-Prefix.Length-Suffix.Length);
      Require(!Regex.IsMatch(json,@"[<>&\n\r\u2028\u2029]"));
      var data=Reader.Parse(json);
      Require(data.Keys.All(k=>k=="angle"||k=="current"||k=="history"||k=="period")&&
        data.ContainsKey("current")&&data.ContainsKey("history"));
      if(data.ContainsKey("angle"))Require(Valid(Field(data,"angle"),1200));
      CheckCard(data["current"],6000);
      foreach(var card in Items(data["history"],3))CheckCard(card,600);
      if(data.ContainsKey("period"))CheckPeriod(data["period"]);
    }
    static string View(Map row){
      Fields(row,"view","metric");
      string view=Field(row,"view"),metric=Field(row,"metric");
      Require(new[]{"week","month","memos"}.Contains(view)&&new[]{"minutes","completion","off"}.Contains(metric));
      return Json(new {view,metric});
    }
    internal string InitialView(){
      try{return View(Reader.Parse(files.ViewPreference()));}
      catch{return "null";}
    }
    // A web message (even a well-formed prompt) is not proof of a copy
    // gesture. Authorize this exact immutable string in an owned dialog.
    bool ConfirmCopy(string text){
      using(var box=new Form{Text="Meridian · 复制洞察提示词",StartPosition=FormStartPosition.CenterParent,
        ShowInTaskbar=false,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false,
        ClientSize=new Size(520,304),Font=owner.Font}){
        var ok=new Button{Text="确认复制",DialogResult=DialogResult.OK,Left=404,Top=258,Width=98,Height=30};
        var cancel=new Button{Text="取消",DialogResult=DialogResult.Cancel,Left=298,Top=258,Width=94,Height=30,TabIndex=0};
        box.Controls.AddRange(new Control[]{cancel,ok,
          new Label{Left=16,Top=16,Width=488,Height=24,Text="将以下内容复制到系统剪贴板？剪贴板可能跨设备共享。"},
          new TextBox{Left=16,Top=46,Width=488,Height=196,Multiline=true,ReadOnly=true,TabStop=false,
            ScrollBars=ScrollBars.Vertical,Text=text.Replace("\n","\r\n")}});
        box.CancelButton=cancel;
        box.ActiveControl=cancel;
#if VERIFY
        AiHostTests.CopyPrompt(box,ok,cancel);
#endif
        modal=true;
        try{return box.ShowDialog(owner)==DialogResult.OK;}
        finally{modal=false;}
      }
    }
    void Copy(string text){
      int boundary=text.IndexOf("\n\n"+Prefix,StringComparison.Ordinal);
      Require(boundary>0);
      CheckPrompt(text.Substring(0,boundary),text.Substring(boundary+2));
      Require(!modal&&Foreground(),"stale");
      files.CheckLocalView();
      Require(ConfirmCopy(text),"cancelled");
      Require(Foreground(),"stale");
      files.CheckLocalView();
#if VERIFY
      AiHostTests.Copy(text);
#else
      Clipboard.SetText(text,TextDataFormat.UnicodeText);
#endif
    }
    void Reply(object value){
      var send=post;
      if(send!=null)send(value);
    }
    internal async void Receive(string command,bool ui){
      int id=0;
      string error="invalid_request";
      bool corrupt=false;
      try{
        var envelope=Fields(Reader.Parse(command),"id","action","payload");
        id=Number(envelope["id"]);
        if(id<=(ui?lastUi:lastId))return;
        if(ui)lastUi=id;else lastId=id;
        var action=Field(envelope,"action");
        var p=envelope["payload"] as Map;
        Require(p!=null);
        if(ui){
          if(action=="saveView")files.ViewPreference(View(p));
          else if(action=="setAppIcon"){
            string chosen=Field(Fields(p,"icon"),"icon");
            Require(PlanFiles.AppIcons.Contains(chosen));
            files.AppIconPreference(chosen);
            if(onAppIcon!=null)onAppIcon(chosen);
          }
          else if(action=="copyInsight")Copy(Field(Fields(p,"text"),"text"));
          else throw new Failure("invalid_request");
          Reply(new {uiReply=id,ok=true});
          return;
        }
        switch(action){
          case "cancel":
            int target=Number(Fields(p,"targetId")["targetId"]);
            bool cancelled=active!=null&&running==target;
            if(cancelled)Stop();
            Reply(new {aiReply=id,ok=true,value=new {cancelled},configVersion=filesVersion});
            return;
          case "getConfig":Fields(p);break;
          case "saveConfig":Fields(p,"v","config","keyAction");break;
          case "clearConfig":case "test":Fields(p,"v");break;
          case "analyze":Fields(p,"v","system","user");break;
          default:throw new Failure("invalid_request");
        }
        Require(!modal,"busy");
        if(action!="getConfig")Require(Foreground(),"stale");
        error="storage";
        var file=files.LocalSnapshot();
        Config config;
        try{config=Decode(file);}
        catch{
          if(action=="getConfig"){
            corrupt=true;
            corruptDigest=file.Digest;
          }
          if(action!="clearConfig"||Field(p,"v")!="corrupt"||corruptDigest!=file.Digest)throw new Failure("storage");
          config=new Config{Version="corrupt"};
        }
        if(action!="getConfig")Require(Field(p,"v")==config.Version,"stale");
        object value=null;
        if(action=="saveConfig"||action=="clearConfig"){
          if(action=="clearConfig"){
            Require(ConfirmClear(),"cancelled");
            config=new Config();
          }else config=Save(p,config,file);
          Require(post!=null&&files.CheckLocal(file,config.Encode()),"stale");
          corruptDigest=null;
          Stop();
        }else if(action=="test"||action=="analyze"){
          Require(active==null,"busy");
          Require(config.Url!="","not_configured");
          Normalize(config.Url,file.SyncOrigin);
          bool test=action=="test";
          string system=test?"只回复 OK。":Field(p,"system");
          string user=test?"连接测试":Field(p,"user");
          if(!test)CheckPrompt(system,user);
          running=id;
          using(var stop=new CancellationTokenSource()){
            active=stop;
            try{
              Require(files.CheckLocal(file)&&Foreground(),"stale");
              string answer=await Request(config,system,user,stop.Token);
              Require(!stop.IsCancellationRequested,"cancelled");
              Require(post!=null&&files.CheckLocal(file),"stale");
              value=test?(object)new {connected=true}:new {text=answer};
            }finally{active=null;running=0;}
          }
        }
        filesVersion=config.Version;
        Reply(new {aiReply=id,ok=true,value=value??config.Info(),configVersion=config.Version});
        return;
      }catch(Failure ex){error=ex.Code;}
      catch{ /* Never forward exception text, response bodies or secrets. */ }
      if(id==0)return;
      if(ui)Reply(new {uiReply=id,ok=false,error});
      else if(corrupt)Reply(new {aiReply=id,ok=false,error="storage",configVersion="corrupt"});
      else Reply(new {aiReply=id,ok=false,error});
    }
    string filesVersion=EmptyVersion;
    static string Answer(string raw,Config c){
      try{
        var obj=Reader.Parse(raw,524288);
        var first=(Map)((object[])obj["choices"])[0];
        var msg=(Map)first["message"];
        string content=Field(msg,"content");
        object tools,function;
        msg.TryGetValue("tool_calls",out tools);
        msg.TryGetValue("function_call",out function);
        Require(Valid(content,10000)&&function==null&&
          (tools==null||tools is IList&&((IList)tools).Count==0)&&
          (!first.ContainsKey("finish_reason")||!new[]{"tool_calls","function_call"}.Contains(first["finish_reason"] as string))&&
          (c.Key==null||!content.Contains(c.Key)&&!content.Contains(c.Cipher)));
        return content;
      }catch{throw new Failure("invalid_response");}
    }
    static async Task<string> Request(Config c,string system,string user,CancellationToken stop){
      string body=Json(new {model=c.Model,messages=new[]{new {role="system",content=system},new {role="user",content=user}},stream=false});
      Require(PlanFiles.Utf8.GetByteCount(body)<=131072);
      var url=new Uri(c.Url+"/chat/completions");
      using(var handler=new HttpClientHandler{UseDefaultCredentials=false,UseCookies=false,AllowAutoRedirect=false,UseProxy=!url.IsLoopback})
      using(var client=new HttpClient(handler){Timeout=TimeSpan.FromSeconds(45)})
      using(var timer=SyncHttp.Deadline(client,stop))
      using(var request=new HttpRequestMessage(HttpMethod.Post,url)){
        request.Content=new StringContent(body,PlanFiles.Utf8,"application/json");
        request.Headers.Accept.ParseAdd("application/json");
        if(c.Key!=null)Require(request.Headers.TryAddWithoutValidation("Authorization","Bearer "+c.Key),"invalid_config");
        try{
          using(var res=await client.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,timer.Token).ConfigureAwait(false)){
            int status=(int)res.StatusCode;
            if(status!=200)throw new Failure(status==401?"unauthorized":status==403?"forbidden":status==429?"rate_limited":
              status>=300&&status<400?"redirect":"http_error");
            var type=res.Content.Headers.ContentType;
            Require(type!=null&&String.Equals(type.MediaType,"application/json",StringComparison.OrdinalIgnoreCase),"invalid_response");
            string raw=await SyncHttp.Read(res,timer.Token,524288).ConfigureAwait(false);
            return Answer(raw,c);
          }
        }catch(Failure){throw;}
        catch(InvalidDataException){throw new Failure("too_large");}
        catch(DecoderFallbackException){throw new Failure("invalid_response");}
        catch(Exception e){
          throw new Failure(stop.IsCancellationRequested?"cancelled":timer.IsCancellationRequested||e is OperationCanceledException?"timeout":"network");
        }
      }
    }
  }
}
