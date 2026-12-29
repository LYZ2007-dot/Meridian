using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Text.RegularExpressions;

namespace Shiyu {
  // Both the WebView host and the short-lived MCP writer use this commit path.
  // Nothing about the lock, revision or audit trail is part of the v1 backup.
  internal sealed class PlanFiles {
    internal const int MaxChars=20*1024*1024;
    internal const int MaxSyncBytes=2*1024*1024;
    internal sealed class SyncLimitExceeded : Exception {}
    internal static readonly Encoding Utf8=new UTF8Encoding(false,true);
    internal static string ProductionFolder {
      get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ShiyuPlanner"); }
    }
    internal static string TestFolder(string id) {
      return Path.Combine(Path.GetTempPath(),"ShiyuPlanner-build-1218","verify-"+Guid.ParseExact(id,"N").ToString("N"));
    }
    readonly string folder, file;
    internal PlanFiles(string root) {
      folder=root;
      file=Path.Combine(root,"plan.json");
    }
    internal string ReadLocked() {
      Directory.CreateDirectory(folder);
      using(Lock())return Read();
    }
    // Callers already hold plan.lock (including Snapshot, Finish and Commit).
    string Read() {return ReadShared(file,true);}
    static string ReadShared(string path,bool optional=false) {
      try {
        using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
        using(var reader=new StreamReader(stream,Utf8,false)) {
          if(stream.Length>MaxChars*4L)throw new InvalidDataException();
          string value=reader.ReadToEnd();
          // Match TextDecoder's strict UTF-8 handling, including a single optional BOM.
          if(value.Length>0&&value[0]=='\uFEFF')value=value.Substring(1);
          if(value.Length==0||value.Length>MaxChars)throw new InvalidDataException();
          return value;
        }
      }catch(FileNotFoundException){if(optional)return "";throw;}
    }
    internal static string Revision(string text) {
      using(var sha=SHA256.Create())
        return BitConverter.ToString(sha.ComputeHash(Utf8.GetBytes(text))).Replace("-","").ToLowerInvariant();
    }
    FileStream Lock() {
      for(int attempt=0;;attempt++) {
        try {
          return new FileStream(Path.Combine(folder,"plan.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
        }catch(IOException) {
          if(attempt>=80)throw;
          Thread.Sleep(15);
        }
      }
    }
    internal static JavaScriptSerializer Json() {
      return new JavaScriptSerializer{MaxJsonLength=MaxChars*6,RecursionLimit=32};
    }
    internal sealed class SyncState {
      public bool enabled {get;set;}
      public string serverUrl {get;set;}
      public string encryptedToken {get;set;}
      public string remoteRev {get;set;}
      public string baseHash {get;set;}
      public string lastSyncedAt {get;set;}
      public string lastError {get;set;}
      public string generation {get;set;}

      internal string Secret() {
        if(String.IsNullOrEmpty(encryptedToken)||Endpoint(serverUrl)!=serverUrl)throw new InvalidDataException();
        return Utf8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(encryptedToken),
          Utf8.GetBytes(serverUrl),DataProtectionScope.CurrentUser));
      }
      internal object PublicInfo() {
        return new {enabled,serverUrl,lastSyncedAt,lastError,remoteRev,hasToken=!String.IsNullOrEmpty(encryptedToken)};
      }
    }
    // Canonical origins only. Bind the DPAPI ciphertext to its destination.
    internal static string Endpoint(string url) {
      Uri uri;
      if(!Uri.TryCreate(url,UriKind.Absolute,out uri)||uri.UserInfo!=""||uri.Query!=""||uri.Fragment!=""||
        uri.AbsolutePath!="/"||uri.Host==""||url.Contains("\\")||
        !(uri.Scheme=="https"||uri.Scheme=="http"&&(uri.Host=="localhost"||uri.Host=="127.0.0.1"||uri.Host=="[::1]")))
        throw new InvalidDataException();
      return uri.GetLeftPart(UriPartial.Authority);
    }
    string StatePath {get{return Path.Combine(folder,"sync-state.json");}}
    string BasePath {get{return Path.Combine(folder,"sync-base.json");}}
    internal SyncState State() {
      // External callers share the same lock as Snapshot, Finish and Configure.
      using(Lock())return ReadState();
    }
    SyncState ReadState() {
      string text=ReadShared(StatePath,true);
      if(text=="")return new SyncState();
      var state=Json().Deserialize<SyncState>(text);
      if(state==null||String.IsNullOrEmpty(state.generation))throw new InvalidDataException();
      return state;
    }
    internal bool DesktopRunning() {
      Mutex mutex;
      if(!Mutex.TryOpenExisting(@"Local\ShiyuTimePlanner-"+Path.GetFileName(folder),out mutex))return false;
      mutex.Dispose();
      return true;
    }
    void SaveState(SyncState state) {
      state.generation=Guid.NewGuid().ToString("N");
      Replace(StatePath,Json().Serialize(state),null);
    }
    internal SyncState Configure(bool enabled,string url,string token,bool clear) {
      Directory.CreateDirectory(folder);
      using(Lock()) {
        var state=clear?new SyncState():ReadState();
        if(!clear&&enabled) {
          url=Endpoint(url);
          if(state.serverUrl!=url)state=new SyncState{serverUrl=url};
          if(!String.IsNullOrEmpty(token)){
            if(token.Contains(",")||!Regex.IsMatch(token,@"\A[!-~]{1,4096}\z"))throw new InvalidDataException();
            state.encryptedToken=Convert.ToBase64String(ProtectedData.Protect(Utf8.GetBytes(token),
              Utf8.GetBytes(url),DataProtectionScope.CurrentUser));
          }
          state.Secret();
        }
        state.enabled=enabled&&!clear;
        state.lastError=null;
        SaveState(state);
        if(state.remoteRev==null&&File.Exists(BasePath))File.Delete(BasePath);
        return state;
      }
    }
    internal object Snapshot(bool forMcp) {
      using(Lock()) {
        var state=ReadState();
        if(!state.enabled||forMcp&&DesktopRunning())return null;
        string baseline=null;
        if(state.remoteRev!=null) {
          baseline=ReadShared(BasePath);
          if(Revision(baseline)!=state.baseHash)throw new InvalidDataException();
        }
        var local=Read();
        return new {state.generation,state.remoteRev,state.lastSyncedAt,state.serverUrl,baseline,local,
          revision=Revision(local)};
      }
    }
    internal sealed class SyncResult {
      public string generation {get;set;}
      public string revision {get;set;}
      public string plan {get;set;}
      public string rev {get;set;}
      public string error {get;set;}
    }
    // Never hold plan.lock across a request. Compare both local revisions
    // before committing. A torn base/state pair fails closed via baseHash.
    internal bool Finish(SyncResult result,bool forMcp) {
      using(Lock()) {
        var state=ReadState();
        string before=Read();
        if(!state.enabled||forMcp&&DesktopRunning()||state.generation!=result.generation||
           Revision(before)!=result.revision)return false;
        if(result.error==null) {
          if(result.rev!=null) {
            if(!Regex.IsMatch(result.rev,"\\A\"[\\x21\\x23-\\x7e]+\"\\z")||
              String.IsNullOrEmpty(result.plan)||result.plan.Length>MaxChars)throw new InvalidDataException();
            string hash=Revision(result.plan);
            if(before!=result.plan)Replace(file,result.plan,Path.Combine(folder,"plan.previous.json"));
            if(hash!=state.baseHash)Replace(BasePath,result.plan,null);
            state.baseHash=hash;
            state.remoteRev=result.rev;
          }
          state.lastSyncedAt=DateTime.UtcNow.ToString("o");
        }else if(!Regex.IsMatch(result.error,@"\A(Conflict|Incompatible|Offline|Unauthorized|TooLarge|InvalidState)\z"))
          throw new InvalidDataException();
        state.lastError=result.error;
        SaveState(state);
        return true;
      }
    }
    static void Replace(string target,string text,string backup) {
      string tmp=target+".writing";
      using(var stream=new FileStream(tmp,FileMode.Create,FileAccess.Write,FileShare.None)) {
        byte[] bytes=Utf8.GetBytes(text);
        stream.Write(bytes,0,bytes.Length);
        stream.Flush(true);
      }
      if(!File.Exists(target)){File.Move(tmp,target);return;}
      for(int attempt=0;;attempt++){
        try{File.Replace(tmp,target,backup);return;}
        catch(IOException ex){
          // A reader outside plan.lock can briefly deny sharing or deletion.
          int code=ex.HResult&0xffff;
          if((code!=32&&code!=33)||attempt>=5||!File.Exists(tmp))throw;
          Thread.Sleep(15);
        }
      }
    }
    internal bool Commit(string expected,string text,string operation,out bool logged) {
      logged=false;
      if(String.IsNullOrEmpty(text)||text.Length>MaxChars)throw new InvalidDataException();
      using(Lock()) {
        string before=Read();
        if((operation==null?before:Revision(before))!=expected)return false;
        if(before==text)return true;
        // Recheck the MCP preflight under the lock in case Configure raced it.
        if(operation!=null&&text.Length>MaxSyncBytes/3&&Utf8.GetByteCount(text)>MaxSyncBytes&&ReadState().enabled)
          throw new SyncLimitExceeded();
        Replace(file,text,Path.Combine(folder,"plan.previous.json"));
        if(operation!=null) {
          // Record only committed actions, never titles or notes. A failed log
          // append must not lead a client to retry an already completed create.
          try {
            string record=DateTime.UtcNow.ToString("o")+"\t"+operation+"\t"+expected+"\t"+Revision(text)+"\n";
            File.AppendAllText(Path.Combine(folder,"mcp-history.log"),record,Utf8);
            logged=true;
          }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        return true;
      }
    }
  }
}
