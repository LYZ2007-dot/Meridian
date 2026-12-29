using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using System.Threading;
using System.Runtime.InteropServices;

namespace Shiyu {
  // stdin: action LF previous revision LF profileEpoch LF UTF-8 JSON. No caller-supplied file paths.
  internal static class PlanWriter {
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int handle);
    [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr handle);
    const uint Pipe=3;
    sealed class PlanRequest {
      public string profileEpoch {get;set;}
      public string generation {get;set;}
      public string revision {get;set;}
      public string body {get;set;}
      public string match {get;set;}
      public string none {get;set;}
    }
    // Explicit environment settings take precedence over WinINet. Only the
    // configured destination can be requested, and redirects stay disabled.
    static WebProxy ExplicitProxy(string value) {
      var address=new Uri(value.Contains("://")?value:"http://"+value);
      if(address.Scheme!="http")throw new InvalidDataException();
      var proxy=new WebProxy(new UriBuilder(address){UserName="",Password=""}.Uri);
      if(address.UserInfo!=""){
        string[] parts=address.UserInfo.Split(new[]{':'},2);
        proxy.Credentials=new NetworkCredential(Uri.UnescapeDataString(parts[0]),parts.Length==2?Uri.UnescapeDataString(parts[1]):"");
      }
      return proxy;
    }
    static bool Bypass(Uri uri) {
      foreach(string item in (Environment.GetEnvironmentVariable("NO_PROXY")??"").Split(',')){
        string host=item.Trim().TrimStart('*','.');
        if(item.Trim()=="*")return true;
        if(host.EndsWith(":"+uri.Port))host=host.Substring(0,host.LastIndexOf(':'));
        if(host!=""&&(uri.Host.Equals(host,StringComparison.OrdinalIgnoreCase)||
            uri.Host.EndsWith("."+host,StringComparison.OrdinalIgnoreCase)))return true;
      }
      return false;
    }
    static object Request(PlanFiles files,PlanRequest input) {
      var state=files.State();
      if(files.DesktopRunning()||!state.enabled||state.needsLogin||files.Epoch!=input.profileEpoch||
         state.generation!=input.generation)throw new InvalidOperationException();
      if(input.body!=null&&PlanFiles.Utf8.GetByteCount(input.body)>PlanFiles.MaxSyncBytes)
        return new {status=413,rev=(string)null,text=""};
      var uri=new Uri(state.serverUrl+"/api/plan");
      var proxy=uri.Scheme=="https"?Environment.GetEnvironmentVariable("HTTPS_PROXY"):null;
      if(String.IsNullOrWhiteSpace(proxy))proxy=Environment.GetEnvironmentVariable("HTTP_PROXY");
      var handler=new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false};
      if(uri.IsLoopback||Bypass(uri))handler.UseProxy=false;
      else if(!String.IsNullOrWhiteSpace(proxy))handler.Proxy=ExplicitProxy(proxy.Trim());
      // Otherwise HttpClientHandler uses the Windows system proxy.
      try{ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12|(SecurityProtocolType)12288;}
      catch(NotSupportedException){ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;}
      using(var client=new HttpClient(handler){Timeout=TimeSpan.FromSeconds(4),MaxResponseContentBufferSize=PlanFiles.MaxSyncBytes})
      using(var req=new HttpRequestMessage(input.body==null?HttpMethod.Get:HttpMethod.Put,uri)){
        req.Headers.Add("Authorization","Bearer "+state.Secret());
        if(input.body!=null)req.Content=new StringContent(input.body,PlanFiles.Utf8,"application/json");
        if(input.match!=null)req.Headers.IfMatch.Add(EntityTagHeaderValue.Parse(input.match));
        if(input.none!=null)req.Headers.IfNoneMatch.Add(input.none=="*"?EntityTagHeaderValue.Any:EntityTagHeaderValue.Parse(input.none));
        if(input.body!=null&&!files.CanUpload(input.profileEpoch,input.generation,input.revision,true))
          return new {stale=true};
        using(var timeout=SyncHttp.Deadline(client,CancellationToken.None))
        using(var res=client.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,timeout.Token).GetAwaiter().GetResult()){
          int status=(int)res.StatusCode;
          if(status==401||status==403){
            try{
              if(!files.Reject(input.profileEpoch,state.encryptedToken))return new {stale=true};
            }catch{return new {invalidState=true};}
            return new {status};
          }
          string text=status==200&&input.body==null||status==409?
            SyncHttp.Read(res,timeout.Token).GetAwaiter().GetResult():"";
          if(files.DesktopRunning()||files.State().generation!=input.generation)throw new InvalidOperationException();
          return new {status,rev=res.Headers.ETag==null?null:res.Headers.ETag.ToString(),text};
        }
      }
    }
    static string PipeInput(){
      if(GetFileType(GetStdHandle(-11))!=Pipe||GetFileType(GetStdHandle(-10))!=Pipe)throw new InvalidOperationException();
      using(var input=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8))return input.ReadToEnd();
    }
    static Dictionary<string,object> Fields(string json,params string[] allowed){
      var data=PlanFiles.Json().Deserialize<Dictionary<string,object>>(json);
      if(data==null||data.Any(pair=>!allowed.Contains(pair.Key)||!(pair.Value is string)))throw new InvalidDataException();
      return data;
    }
    static int Main(string[] args) {
      try {
        bool test=args.Length>0&&args[0]=="--verify";
        int index=test?2:0;
        string folder=test?PlanFiles.TestFolder(args[1]):PlanFiles.ProductionFolder;
        if(args.Length==index+1&&args[index]=="--folder") {
          using(var writer=new StreamWriter(Console.OpenStandardOutput(),PlanFiles.Utf8))writer.Write(folder);
          return 0;
        }
        if(args.Length==index+1){
          string cmd=args[index];
          var files=cmd=="--sync-info"||cmd=="--desktop"?null:new PlanFiles(folder);
          object result;
          if(cmd=="--read-plan"&&GetFileType(GetStdHandle(-11))==Pipe){
            using(var output=new StreamWriter(Console.OpenStandardOutput(),PlanFiles.Utf8))output.Write(files.ReadLocked());
            return 0;
          }
          if(cmd=="--read-context"){
            Fields(PipeInput());
            result=files.ReadContext();
          }else if(cmd=="--previous"){
            var p=Fields(PipeInput(),"profileEpoch","revision");
            result=files.Previous((string)p["profileEpoch"],(string)p["revision"]);
          }else if(cmd=="--desktop")result=PlanFiles.DesktopRunning(folder);
          else if(cmd=="--sync-info"){
            object info;
            try{info=new PlanFiles(folder).State().PublicInfo();}
            catch{info=new {enabled=false,authMode="none",lastError="InvalidState"};}
            result=new {desktopRunning=PlanFiles.DesktopRunning(folder),state=info};
          }
          else if(cmd=="--sync-snapshot"&&GetFileType(GetStdHandle(-11))==Pipe&&GetFileType(GetStdHandle(-10))==Pipe){
            // Private parent/child pipe only. Never include this payload in MCP output.
            if(Console.ReadLine()!="snapshot")return 2;
            result=files.Snapshot(true);
          }else if(cmd=="--sync-request"&&GetFileType(GetStdHandle(-11))==Pipe&&GetFileType(GetStdHandle(-10))==Pipe){
            string json=PipeInput();
            Fields(json,"generation","profileEpoch","revision","body","match","none");
            result=Request(files,PlanFiles.Json().Deserialize<PlanRequest>(json));
          }else if(cmd=="--sync-finish"){
            result=files.Finish(PlanFiles.Json().Deserialize<PlanFiles.SyncResult>(PipeInput()),true);
          }else if(test&&cmd=="--sync-test-setup"){
            using(var input=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8))
              result=files.Configure(true,input.ReadLine(),input.ReadLine(),false).PublicInfo();
          }else return 2;
          using(var output=new StreamWriter(Console.OpenStandardOutput(),PlanFiles.Utf8))output.Write(PlanFiles.Json().Serialize(result));
          return 0;
        }
        if(args.Length!=index)return 2;
        using(var reader=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8)) {
          string action=reader.ReadLine(),expected=reader.ReadLine();
          if(!Regex.IsMatch(action,@"^[a-z_]{1,40}$")||!Regex.IsMatch(expected,@"^[a-f0-9]{64}$"))return 2;
          string next=reader.ReadToEnd(),epoch=null;
          if(!next.StartsWith("{")){
            int end=next.IndexOf('\n');
            if(end<0||!Regex.IsMatch(epoch=next.Substring(0,end).TrimEnd('\r'),@"\A[a-f0-9]{32}\z"))return 2;
            next=next.Substring(end+1);
          }
          if(!next.StartsWith("{")||!next.EndsWith("}"))return 2;
          if(!test&&IsOpen(@"Local\ShiyuTimePlanner-ShiyuPlanner")&&!IsOpen(@"Local\ShiyuPlanner-Sync-v1"))return 4;
          Directory.CreateDirectory(folder);
          bool logged;
          if(!new PlanFiles(folder).Commit(expected,next,action,out logged,epoch))return 3;
          return logged?0:5;
        }
      }catch(PlanFiles.SyncLimitExceeded){return 6;}
      catch(Exception ex) {
        Console.Error.WriteLine(ex.GetType().Name);
        return 1;
      }
    }
    static bool IsOpen(string name) {
      Mutex m;
      if(!Mutex.TryOpenExisting(name,out m))return false;
      m.Dispose();
      return true;
    }
  }
}
