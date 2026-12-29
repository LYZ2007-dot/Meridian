using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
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
    internal const string InitialEpoch="00000000000000000000000000000000";
    internal const string ReservedKey=@"\Ams_[a-zA-Z0-9_-]{43}\z";
    internal const string SessionPattern=@"\Ams_[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]\z";
    internal const string UserPattern=@"\A[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿_-]{2,31}\z";
    internal const string IdPattern=@"\A[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\z";
    readonly string root, key, folder, file;
    internal readonly string Epoch;
    internal string Folder {get{return folder;}}
    internal bool Account {get{return key!=null;}}
    string Pointer {get{return Path.Combine(root,"active-profile.json");}}
    sealed class Profile {
      public string profileKey {get;set;}
      public string profileEpoch {get;set;}
    }
    Profile Current() {
      try{return ParsePointer();}
      catch(Exception){throw new InvalidDataException("活动档案指针损坏或不可读，请恢复 active-profile.json。");}
    }
    Profile ParsePointer(){
      var text=ReadShared(Pointer,true);
      if(text=="")return new Profile{profileEpoch=InitialEpoch};
      // Both keys are mandatory, including an explicit null for the offline root.
      var map=Json().Deserialize<Dictionary<string,object>>(text);
      if(map==null||map.Count!=2||!map.ContainsKey("profileKey")||!map.ContainsKey("profileEpoch")||
         !Regex.IsMatch(text,@"\A\s*\{\s*""(?:profileKey|profileEpoch)""\s*:\s*(?:null|""[a-f0-9]+"")\s*,\s*""(?:profileKey|profileEpoch)""\s*:\s*(?:null|""[a-f0-9]+"")\s*\}\s*\z")||
         !(map["profileEpoch"] is string)||
         !Regex.IsMatch((string)map["profileEpoch"],@"\A[a-f0-9]{32}\z")||(string)map["profileEpoch"]==InitialEpoch||
         map["profileKey"]!=null&&!Regex.IsMatch(map["profileKey"] as string??"",@"\A[a-f0-9]{64}\z"))
        throw new InvalidDataException("活动档案指针损坏，请恢复 active-profile.json。");
      return new Profile{profileKey=(string)map["profileKey"],profileEpoch=(string)map["profileEpoch"]};
    }
    string DirectoryFor(string profileKey){
      if(profileKey==null)return root;
      var parent=Path.Combine(root,"profiles");
      var child=Path.Combine(parent,profileKey);
      foreach(var path in new[]{parent,child})
        if(Directory.Exists(path)&&(File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException();
      return child;
    }
    internal PlanFiles(string path){
      root=path;
      Directory.CreateDirectory(root);
      using(RootLock()){
        var profile=Current();
        key=profile.profileKey;
        Epoch=profile.profileEpoch;
        folder=DirectoryFor(key);
        if(!Directory.Exists(folder))throw new InvalidDataException("找不到当前账号档案，请恢复本机副本。");
        file=Path.Combine(folder,"plan.json");
      }
    }
    // A target may only be prepared inside the source's root lock.
    PlanFiles(PlanFiles source,string targetKey){
      root=source.root;
      key=targetKey;
      folder=DirectoryFor(key);
      file=Path.Combine(folder,"plan.json");
    }
    FileStream Lock(){
      var handle=RootLock();
      try{
        var current=Current();
        if(current.profileEpoch!=Epoch||current.profileKey!=key||DirectoryFor(key)!=folder)
          throw new IOException("档案已更改，请重新打开 Meridian。");
        return handle;
      }catch{handle.Dispose();throw;}
    }
    internal string ReadLocked() {
      using(Lock())return Read();
    }
    internal object ReadContext(){
      using(Lock())return new {text=Read(),profileEpoch=Epoch};
    }
    internal object Previous(string epoch,string revision){
      using(Lock()){
        if(epoch!=Epoch||Revision(Read())!=revision)throw new InvalidDataException();
        var row=ReadShared(Path.Combine(folder,"mcp-history.log")).TrimEnd().Split('\n').Last().Split('\t');
        if(!(row.Length==4&&Epoch==InitialEpoch||row.Length==5&&row[4]==Epoch)||
           row[3]!=revision||row[1]=="undo_last_change"||
           !Regex.IsMatch(row[1],@"\A[a-z_]{1,40}\z"))throw new InvalidDataException();
        string text=row[2]==Revision("")?"":ReadShared(Path.Combine(folder,"plan.previous.json"));
        if(Revision(text)!=row[2])throw new InvalidDataException();
        return new {text,action=row[1]};
      }
    }
    // Callers already hold plan.lock (including Snapshot, Finish and Commit).
    string Read() {
      string text=ReadShared(file,true);
      if(Account&&text==""&&(File.Exists(BasePath)||File.Exists(Path.Combine(folder,"plan.previous.json"))||
         File.Exists(Path.Combine(folder,"mcp-history.log"))))throw new InvalidDataException();
      return text;
    }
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
    FileStream RootLock() {
      for(int attempt=0;;attempt++) {
        try {
          return new FileStream(Path.Combine(root,"plan.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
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
      public string authMode {get;set;}
      public string userId {get;set;}
      public string username {get;set;}
      public bool needsLogin {get;set;}
      public bool enabled {get;set;}
      public string serverUrl {get;set;}
      public string encryptedToken {get;set;}
      public string remoteRev {get;set;}
      public string baseHash {get;set;}
      public string lastSyncedAt {get;set;}
      public string lastError {get;set;}
      public string generation {get;set;}

      byte[] Entropy(){return Utf8.GetBytes(authMode=="account"?serverUrl+"\n"+userId:serverUrl);}
      internal void Protect(string secret){
        encryptedToken=Convert.ToBase64String(ProtectedData.Protect(Utf8.GetBytes(secret),Entropy(),DataProtectionScope.CurrentUser));
      }
      internal string Secret() {
        if(String.IsNullOrEmpty(encryptedToken)||Endpoint(serverUrl)!=serverUrl)throw new InvalidDataException();
        var token=Utf8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(encryptedToken),
          Entropy(),DataProtectionScope.CurrentUser));
        if(authMode=="account"&&!Regex.IsMatch(token,SessionPattern))throw new InvalidDataException();
        return token;
      }
      internal object PublicInfo() {
        if(lastError!=null&&!Regex.IsMatch(lastError,@"\A(Conflict|Incompatible|Offline|Unauthorized|TooLarge|InvalidState)\z")||
           lastSyncedAt!=null&&!Regex.IsMatch(lastSyncedAt,@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{1,7}Z\z"))
          throw new InvalidDataException();
        return new {authMode=authMode??"none",username,needsLogin,enabled,serverUrl,lastSyncedAt,lastError,remoteRev,hasToken=!String.IsNullOrEmpty(encryptedToken)};
      }
    }
    // Canonical origins only. Bind the DPAPI ciphertext to its destination.
    internal static string Endpoint(string url) {
      Uri uri;
      if(!Regex.IsMatch(url??"",@"\Ahttps?://[^\\/?#@\s]+/?\z",RegexOptions.IgnoreCase)||
         !Uri.TryCreate(url,UriKind.Absolute,out uri)||uri.UserInfo!=""||uri.Query!=""||uri.Fragment!=""||
        uri.AbsolutePath!="/"||uri.Host==""||url.Contains("\\")||
        !(uri.Scheme=="https"||uri.Scheme=="http"&&(uri.Host=="localhost"||uri.Host=="127.0.0.1"||uri.Host=="[::1]")))
        throw new InvalidDataException();
      if(uri.Scheme=="http"&&!Regex.IsMatch(url,@"\Ahttp://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/?\z",RegexOptions.IgnoreCase))
        throw new InvalidDataException();
      return new UriBuilder(uri){Host=uri.IdnHost}.Uri.GetLeftPart(UriPartial.Authority);
    }
    string StatePath {get{return Path.Combine(folder,"sync-state.json");}}
    string BasePath {get{return Path.Combine(folder,"sync-base.json");}}
    internal SyncState State() {
      // External callers share the same lock as Snapshot, Finish and Configure.
      using(Lock())return ReadState();
    }
    static string ProfileKey(string url,string id){
      if(Endpoint(url)!=url||!Regex.IsMatch(id??"",IdPattern))throw new InvalidDataException();
      return Revision(Json().Serialize(new[]{url,id}));
    }
    SyncState ReadState(bool recovering=false) {
      string text=ReadShared(StatePath,true);
      if(text==""&&!Account)return new SyncState{authMode="none"};
      var state=Json().Deserialize<SyncState>(text);
      if(state==null||String.IsNullOrEmpty(state.generation))throw new InvalidDataException();
      if(state.authMode==null)state.authMode=state.encryptedToken==null?"none":"token";
      if(Account){
        if(state.authMode!="account"||ProfileKey(state.serverUrl,state.userId)!=key||
           !Regex.IsMatch(state.username??"",UserPattern))throw new InvalidDataException();
      }else if(state.authMode!="token"&&state.authMode!="none"||state.userId!=null||state.username!=null)
        throw new InvalidDataException();
      if(state.serverUrl!=null&&Endpoint(state.serverUrl)!=state.serverUrl||
         state.authMode=="none"&&(state.enabled||state.encryptedToken!=null)||
         (state.baseHash==null)!=(state.remoteRev==null))throw new InvalidDataException();
      if(!recovering&&(state.enabled||state.encryptedToken!=null||Account&&!state.needsLogin))state.Secret();
      return state;
    }
    internal bool DesktopRunning(){return DesktopRunning(root);}
    internal static bool DesktopRunning(string root) {
      Mutex mutex;
      if(!Mutex.TryOpenExisting(@"Local\ShiyuTimePlanner-"+Path.GetFileName(root),out mutex))return false;
      mutex.Dispose();
      return true;
    }
    void SaveState(SyncState state) {
      state.generation=Guid.NewGuid().ToString("N");
      Replace(StatePath,Json().Serialize(state),null);
    }
    internal SyncState Configure(bool enabled,string url,string token,bool clear) {
      using(Lock()) {
        if(clear&&Account)throw new InvalidDataException();
        var state=clear?new SyncState{authMode="none"}:ReadState();
        bool resetBase=clear;
        if(Account){
          if(url!=null||token!=null||state.needsLogin)throw new InvalidDataException();
          if(enabled)Baseline(state);
          state.Secret();
        }else if(!clear&&enabled) {
          url=Endpoint(url);
          if(state.serverUrl!=url){
            resetBase=true;
            state=new SyncState{serverUrl=url,authMode="token"};
          }
          else Baseline(state);
          if(!String.IsNullOrEmpty(token)){
            if(token.Contains(",")||!Regex.IsMatch(token,@"\A[!-~]{1,4096}\z")||Regex.IsMatch(token,ReservedKey))
              throw new InvalidDataException();
            state.authMode="token";
            state.Protect(token);
          }
          state.Secret();
        }
        state.enabled=enabled&&!clear;
        if(enabled)state.needsLogin=false;
        state.lastError=null;
        SaveState(state);
        if(resetBase&&File.Exists(BasePath))File.Delete(BasePath);
        return state;
      }
    }
    internal void Reject(string epoch,string generation,string ciphertext){
      using(Lock()){
        var state=ReadState();
        if(epoch!=Epoch||generation!=null&&state.generation!=generation||
           state.encryptedToken!=ciphertext||state.needsLogin)return;
        state.needsLogin=true;
        state.lastError="Unauthorized";
        if(Account){state.enabled=false;state.encryptedToken=null;}
        SaveState(state);
      }
    }
    string Baseline(SyncState state){
      if(state.remoteRev==null){
        if(File.Exists(BasePath))throw new InvalidDataException();
        return null;
      }
      string text=ReadShared(BasePath);
      if(Revision(text)!=state.baseHash)throw new InvalidDataException();
      return text;
    }
    // Only the original offline root can supply an import. Bind the user's
    // preview to its exact bytes and check again at the pointer commit.
    internal string OfflineSource(string url,string id){
      using(Lock()){
        if(Directory.Exists(DirectoryFor(ProfileKey(url,id))))return null;
        string text=ReadShared(Path.Combine(root,"plan.json"),true);
        return text!=""&&Utf8.GetByteCount(text)<=MaxSyncBytes?text:null;
      }
    }
    void Select(string profileKey){
      Replace(Pointer,Json().Serialize(new {profileKey,profileEpoch=Guid.NewGuid().ToString("N")}),null);
    }
    void Forget(SyncState state){
      state.enabled=false;
      state.encryptedToken=null;
      state.needsLogin=Account;
      if(!Account)state.authMode="none";
      SaveState(state);
    }
    internal void Enter(string url,string id,string name,string token,string copyHash){
      using(Lock()){
        if(!Regex.IsMatch(name,UserPattern)||!Regex.IsMatch(token,SessionPattern))throw new InvalidDataException();
        var target=new PlanFiles(this,ProfileKey(url,id));
        bool fresh=!Directory.Exists(target.folder);
        var source=ReadState(true);
        var state=fresh?new SyncState{serverUrl=url,authMode="account",userId=id}:target.ReadState(true);
        if(!fresh){
          target.Baseline(state);
          target.Read();
        }
        state.username=name;
        state.Protect(token);
        state.enabled=state.needsLogin=false;
        state.lastError=null;
        string copy=null;
        if(copyHash!=null){
          if(!fresh)throw new InvalidDataException();
          copy=ReadShared(Path.Combine(root,"plan.json"));
          if(Utf8.GetByteCount(copy)>MaxSyncBytes||Revision(copy)!=copyHash)throw new InvalidDataException();
        }
        Directory.CreateDirectory(target.folder);
        if(copy!=null)Replace(target.file,copy,null);
        target.SaveState(state);
        if(key!=target.key&&(Account||source.encryptedToken!=null||source.enabled))Forget(source);
        Select(target.key);
      }
    }
    internal void Leave(){
      using(Lock()){
        if(!Account)throw new InvalidDataException();
        var offline=new PlanFiles(this,null);
        var legacy=offline.ReadState(true);
        if(legacy.enabled||legacy.encryptedToken!=null)offline.Forget(legacy);
        Forget(ReadState(true));
        Select(null);
      }
    }
    internal object Snapshot(bool forMcp) {
      using(Lock()) {
        var state=ReadState();
        if(!state.enabled||state.needsLogin||forMcp&&DesktopRunning())return null;
        string baseline=Baseline(state);
        var local=Read();
        return new {profileEpoch=Epoch,state.generation,state.remoteRev,state.lastSyncedAt,state.serverUrl,baseline,local,
          revision=Revision(local)};
      }
    }
    internal sealed class SyncResult {
      public string profileEpoch {get;set;}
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
        if(!state.enabled||state.needsLogin||forMcp&&DesktopRunning()||state.generation!=result.generation||
           (result.profileEpoch??InitialEpoch)!=Epoch||
           Revision(before)!=result.revision)return false;
        if(result.error==null) {
          Baseline(state);
          if(result.rev!=null) {
            if(!Regex.IsMatch(result.rev,"\\A\"[\\x21\\x23-\\x7e]+\"\\z")||
              String.IsNullOrEmpty(result.plan)||Utf8.GetByteCount(result.plan)>MaxSyncBytes)throw new InvalidDataException();
            string hash=Revision(result.plan);
            if(before!=result.plan)Replace(file,result.plan,Path.Combine(folder,"plan.previous.json"));
            if(hash!=state.baseHash)Replace(BasePath,result.plan,null);
            state.baseHash=hash;
            state.remoteRev=result.rev;
          }
          state.lastSyncedAt=DateTime.UtcNow.ToString("o");
        }else if(!Regex.IsMatch(result.error,@"\A(Conflict|Incompatible|Offline|Unauthorized|TooLarge|InvalidState)\z"))
          throw new InvalidDataException();
        if(result.error=="Unauthorized"){
          state.needsLogin=true;
          if(Account){state.enabled=false;state.encryptedToken=null;}
        }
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
    internal bool Commit(string expected,string text,string operation,out bool logged,string epoch=null) {
      logged=false;
      if(String.IsNullOrEmpty(text)||text.Length>MaxChars)throw new InvalidDataException();
      using(Lock()) {
        string before=Read();
        if(operation!=null&&(epoch??InitialEpoch)!=Epoch)return false;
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
            string record=DateTime.UtcNow.ToString("o")+"\t"+operation+"\t"+expected+"\t"+Revision(text)+"\t"+Epoch+"\n";
            File.AppendAllText(Path.Combine(folder,"mcp-history.log"),record,Utf8);
            logged=true;
          }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        return true;
      }
    }
  }
}
