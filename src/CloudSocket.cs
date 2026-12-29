using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Diagnostics;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Shiyu {
  internal sealed partial class CloudHost {
    // Framework ClientWebSocket calls WebRequest.Create on the ws(s) URI.
    // Use the more specific prefixes for this app's handshakes. CreateDefault
    // consults only the scheme, retaining the Framework's WebSocket upgrade
    // implementation. Disable redirects on the actual request before it runs.
    sealed class SocketRequests:IWebRequestCreate {
      internal static readonly bool Installed=WebRequest.RegisterPrefix("ws://",new SocketRequests())&&
        WebRequest.RegisterPrefix("wss://",new SocketRequests());
      public WebRequest Create(Uri uri){
        var request=(HttpWebRequest)WebRequest.CreateDefault(uri);
        request.AllowAutoRedirect=false;
        return request;
      }
    }
    // Resolve routing for the HTTPS origin only. PAC must never receive the
    // one-use ticket. Refuse a change of destination, including on redirects.
    sealed class OriginProxy:IWebProxy {
      readonly Uri origin,endpoint;
      readonly IWebProxy proxy;
      internal OriginProxy(Uri source,Uri socket){
        origin=source;endpoint=socket;
        proxy=source.Host=="127.0.0.1"||source.Host=="[::1]"||source.Host=="localhost"?
          new WebProxy():WebRequest.GetSystemWebProxy();
      }
      public ICredentials Credentials {get{return proxy.Credentials;}set{proxy.Credentials=value;}}
      void Check(Uri url){
        if(url.Host!=endpoint.Host||url.Port!=endpoint.Port||url.Query!=endpoint.Query||url.UserInfo!=""||
           url.AbsolutePath!=endpoint.AbsolutePath||
           url.Scheme!=origin.Scheme&&url.Scheme!=endpoint.Scheme)throw new InvalidOperationException();
      }
      public bool IsBypassed(Uri url){Check(url);return proxy.IsBypassed(origin);}
      public Uri GetProxy(Uri url){
        Check(url);
        var route=proxy.GetProxy(origin);
        return route==origin?url:route;
      }
    }
    System.Windows.Forms.Timer fallback;
    void StopFallback(){
      if(fallback==null)return;
      fallback.Dispose();
      fallback=null;
      if(!retired)post(new {cloudRealtime=true});
    }
    void StartFallback(CancellationToken stop){
      if(fallback!=null||stop.IsCancellationRequested)return;
      post(new {cloudRealtime=false});
      fallback=new System.Windows.Forms.Timer{Interval=300000};
      fallback.Tick+=delegate{if(!stop.IsCancellationRequested&&!paused&&!retired)post(new {cloudWake=true});};
      fallback.Start();
    }
    bool CurrentSession(PlanFiles.SyncState config,CancellationToken stop){
      if(retired||paused||stop.IsCancellationRequested||authFailed||configuration!=config)return false;
      // State() checks the captured profile key and epoch under plan.lock.
      // Finish rotates generation, but leaves this session's ciphertext alone.
      var saved=files.State();
      return saved.enabled&&!saved.needsLogin&&saved.encryptedToken==config.encryptedToken;
    }
    sealed class Attempt {
      internal int retry;
      internal bool established,pong;
      internal readonly Stopwatch open=new Stopwatch();
    }
    static readonly ArraySegment<byte> Ping=new ArraySegment<byte>(PlanFiles.Utf8.GetBytes("ping"));
    static bool UpdateMessage(string message,out string rev){
      rev=null;
      try{
        var v=PlanFiles.Json().Deserialize<Map>(message);
        if(!Exact(v,"type","rev","updatedAt")||!Equals(v["type"],"plan_updated")||!Iso(v["updatedAt"] as string))return false;
        rev=v["rev"] as string;
        return Regex.IsMatch(rev??"",@"\A""[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9][0-9]*""\z");
      }catch{return false;}
    }
    async Task SocketOnce(PlanFiles.SyncState config,CancellationToken stop,Attempt attempt){
      if(!SocketRequests.Installed)throw new InvalidOperationException();
      string ticket;
      using(var req=Api(config.serverUrl,"ws-ticket",config.Secret(),new Map()))
      using(var timeout=SyncHttp.Deadline(http,stop))
      using(var res=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,timeout.Token)){
        if(Rejected(res,stop,config))return;
        if((int)res.StatusCode==429||(int)res.StatusCode==503)attempt.retry=Retry(res)??0;
        if((int)res.StatusCode!=200)throw new InvalidDataException();
        var body=await ReadJson(res,timeout.Token);
        ticket=Field(body,"ticket") as string;
        if(!Exact(body,"ticket","expiresIn")||!Equals(body["expiresIn"],30)||
           !Regex.IsMatch(ticket??"",@"\Amw_[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]\z"))throw new InvalidDataException();
      }
      if(!CurrentSession(config,stop))return;
      var origin=new Uri(PlanFiles.Endpoint(config.serverUrl));
      var url=new UriBuilder(origin){Scheme=origin.Scheme=="https"?"wss":"ws",Port=origin.Port,
        Path="/api/ws",Query="ticket="+Uri.EscapeDataString(ticket)}.Uri;
      if(url.Host!=origin.Host||url.Port!=origin.Port||url.UserInfo!=""||url.AbsolutePath!="/api/ws")
        throw new InvalidDataException();
      using(var socket=new ClientWebSocket())
      using(var life=CancellationTokenSource.CreateLinkedTokenSource(stop))
      using(life.Token.Register(socket.Abort)){
        socket.Options.KeepAliveInterval=TimeSpan.Zero;
        socket.Options.Proxy=new OriginProxy(origin,url);
        life.CancelAfter(12000);
        await socket.ConnectAsync(url,life.Token);
        if(!CurrentSession(config,stop))return;
        attempt.established=true;
        attempt.open.Start();
        StopFallback();
        post(new {cloudWake=true});
        life.CancelAfter(60000);
        try{
          // One spare byte allows a final empty continuation at the exact limit.
          var buffer=new byte[8193];
          int used=0;
          // One sender. Only the next receive and the ping deadline can be
          // outstanding. CloseOutput and ping never race with another send.
          var tick=Task.Delay(25000,life.Token);
          while(!life.IsCancellationRequested){
            var read=socket.ReceiveAsync(new ArraySegment<byte>(buffer,used,buffer.Length-used),life.Token);
            while(tick.IsCompleted||await Task.WhenAny(read,tick)==tick){
              life.Token.ThrowIfCancellationRequested();
              await socket.SendAsync(Ping,WebSocketMessageType.Text,true,life.Token);
              tick=Task.Delay(25000,life.Token);
            }
            var part=await read;
            if(stop.IsCancellationRequested)return;
            if(part.MessageType==WebSocketMessageType.Close){
              var code=(int)(part.CloseStatus??WebSocketCloseStatus.NormalClosure);
              if(code==4401||code==4403){Unauthorized(config);return;}
              life.CancelAfter(2000);
              await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure,"",life.Token);
              return;
            }
            if(part.MessageType!=WebSocketMessageType.Text)throw new InvalidDataException();
            used+=part.Count;
            if(used>8192)throw new InvalidDataException();
            if(!part.EndOfMessage)continue;
            string text=PlanFiles.Utf8.GetString(buffer,0,used),rev;
            used=0;
            if(text=="pong")attempt.pong=true;
            else if(UpdateMessage(text,out rev)){
              if(!CurrentSession(config,stop))return;
              if(rev!=files.State().remoteRev)post(new {cloudWake=true});
            }else continue;
            life.CancelAfter(60000);
          }
        }finally{life.Cancel();}
      }
    }
    async void ListenWs(PlanFiles.SyncState config,CancellationToken stop){
      int delay=1000,failures=0;
      var random=new Random();
      while(!stop.IsCancellationRequested){
        var attempt=new Attempt();
        try{
          if(!CurrentSession(config,stop))return;
          await SocketOnce(config,stop,attempt);
        }catch(Exception error){
          if(stop.IsCancellationRequested)return;
          // Some Framework versions expose the HTTP handshake rejection.
          // Otherwise authenticate again by requesting a fresh ticket.
          for(var ex=error;ex!=null;ex=ex.InnerException){
            var web=ex as WebException;
            var response=web==null?null:web.Response as HttpWebResponse;
            if(response==null)continue;
            using(response){
              int status=(int)response.StatusCode;
              if(status==401||status==403){Unauthorized(config);return;}
              int retry;
              if((status==429||status==503)&&Int32.TryParse(response.Headers["Retry-After"],out retry))
                attempt.retry=retry;
            }
          }
        }
        if(stop.IsCancellationRequested)return;
        if(attempt.established)failures=0;
        else if(++failures>=3)StartFallback(stop);
        if(attempt.pong||attempt.open.ElapsedMilliseconds>=15000)delay=1000;
        int wait=(int)Math.Min(Int32.MaxValue,Math.Max(attempt.retry*1000L,random.Next(delay/2,delay+1)));
        try{await Task.Delay(wait,stop);}
        catch(OperationCanceledException){return;}
        delay=Math.Min(30000,delay*2);
      }
    }
  }
}
