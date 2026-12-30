using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Net.Http;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Text.RegularExpressions;

namespace Shiyu {
  // ResponseHeadersRead ends HttpClient.Timeout at the headers. Keep one
  // deadline through the body and close stalled Framework network streams.
  internal static class SyncHttp {
    internal static CancellationTokenSource Deadline(HttpClient client,CancellationToken stop){
      var timer=CancellationTokenSource.CreateLinkedTokenSource(stop);
      timer.CancelAfter(client.Timeout);
      return timer;
    }
    internal static async Task<string> Read(HttpResponseMessage response,CancellationToken stop,int limit=PlanFiles.MaxSyncBytes){
      if(response.Content.Headers.ContentLength>limit)throw new InvalidDataException();
      using(stop.Register(response.Dispose))
      using(var stream=await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
      using(var body=new MemoryStream()){
        var buffer=new byte[16384];
        int count;
        while((count=await stream.ReadAsync(buffer,0,Math.Min(buffer.Length,limit+1-(int)body.Length),stop)
          .ConfigureAwait(false))!=0){
          if(body.Length+count>limit)throw new InvalidDataException();
          body.Write(buffer,0,count);
        }
        stop.ThrowIfCancellationRequested();
        return PlanFiles.Utf8.GetString(body.GetBuffer(),0,(int)body.Length);
      }
    }
  }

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
    internal const string ReservedKey=@"\Ams_";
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
    // Private UI state never participates in the plan revision, journal or sync snapshot.
    internal sealed class LocalConfig {
      internal string Raw, Profile, SyncOrigin, DamagedBytes;
      internal string Digest {get{return DamagedBytes??Revision(Raw);}}
    }
    static void NoLink(string path){
      try{
        if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException();
      }catch(FileNotFoundException){}
    }
    string PrivatePath(bool view){
      NoLink(root); NoLink(Pointer);
      string path=Path.Combine(folder,view?"view-state.json":"ai-config.json");
      NoLink(path); NoLink(path+".writing");
      return path;
    }
    LocalConfig ReadLocal(string path){
      NoLink(StatePath);
      var result=new LocalConfig{Profile=key??"offline",SyncOrigin=ReadState(true).serverUrl};
      try{result.Raw=ReadShared(path,true);return result;}
      catch(DecoderFallbackException){}
      catch(InvalidDataException){}
      // A truncated or non-UTF8 file is not an empty configuration. Bind a
      // confirmed repair to the exact bytes. I/O and pointer errors still stop.
      using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read))
      using(var sha=SHA256.Create()){
        if(stream.Length>MaxChars*4L)throw new InvalidDataException();
        result.DamagedBytes=Convert.ToBase64String(sha.ComputeHash(stream));
      }
      return result;
    }
    internal LocalConfig LocalSnapshot(){
      using(Lock())return ReadLocal(PrivatePath(false));
    }
    internal bool CheckLocal(LocalConfig expected,string replacement=null){
      using(Lock()){
        var path=PrivatePath(false);
        var current=ReadLocal(path);
        if(expected.Profile!=current.Profile||expected.Raw!=current.Raw||expected.DamagedBytes!=current.DamagedBytes||
           expected.SyncOrigin!=current.SyncOrigin)return false;
        if(replacement!=null)Replace(path,replacement,null);
        return true;
      }
    }
    internal void CheckLocalView(){using(Lock())PrivatePath(true);}
    internal string ViewPreference(string replacement=null){
      using(Lock()){
        var path=PrivatePath(true);
        if(replacement==null)return ReadShared(path,true);
        Replace(path,replacement,null);
        return replacement;
      }
    }
    internal static readonly string[] AppIcons=new[]{"sundial","sunbeam","linen","washi"};
    internal static string NormalizeAppIcon(string id){
      return id!=null&&AppIcons.Contains(id)?id:"sundial";
    }
    string AppIconPath {
      get {
        NoLink(root);
        string path=Path.Combine(root,"app-icon.json");
        NoLink(path);
        return path;
      }
    }
    static string ParseAppIcon(string raw){
      if(String.IsNullOrEmpty(raw))return "sundial";
      var map=Json().Deserialize<Dictionary<string,object>>(raw);
      if(map==null||!map.ContainsKey("icon")||!(map["icon"] is string))return "sundial";
      return NormalizeAppIcon((string)map["icon"]);
    }
    internal string AppIconPreference(string replacement=null){
      using(RootLock()){
        var path=AppIconPath;
        if(replacement==null){
          try{return ParseAppIcon(ReadShared(path,true));}
          catch{return "sundial";}
        }
        string safe=NormalizeAppIcon(replacement);
        ReplaceExclusive(path,Utf8.GetBytes(Json().Serialize(new {icon=safe})));
        return safe;
      }
    }
    internal static string ReadAppIcon(string rootFolder){
      try{
        if(String.IsNullOrEmpty(rootFolder)||!Directory.Exists(rootFolder))return "sundial";
        if((File.GetAttributes(rootFolder)&FileAttributes.ReparsePoint)!=0)return "sundial";
        string path=Path.Combine(rootFolder,"app-icon.json");
        if(!File.Exists(path)||(File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)return "sundial";
        return ParseAppIcon(ReadShared(path,true));
      }catch{return "sundial";}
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
        if(authMode=="account"){
          if(!Regex.IsMatch(token,SessionPattern))throw new InvalidDataException();
        }else CheckLegacyKey(token);
        return token;
      }
      internal object PublicInfo() {
        if(lastError!=null&&!Regex.IsMatch(lastError,@"\A(Conflict|Incompatible|Offline|Unauthorized|TooLarge|InvalidState)\z")||
           lastSyncedAt!=null&&!Regex.IsMatch(lastSyncedAt,@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{1,7}Z\z"))
          throw new InvalidDataException();
        return new {authMode=authMode??"none",username,needsLogin,enabled,serverUrl,lastSyncedAt,lastError,remoteRev,hasToken=!String.IsNullOrEmpty(encryptedToken)};
      }
    }
    internal static void CheckLegacyKey(string token){
      if(!Regex.IsMatch(token??"",@"\A[!-~]{1,4096}\z")||token.Contains(",")||Regex.IsMatch(token,ReservedKey))
        throw new InvalidDataException();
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
    const string Quarantined="{\"quarantined\":true}";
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
    void SaveState(SyncState state,string path=null) {
      state.generation=Guid.NewGuid().ToString("N");
      Replace(path??StatePath,Json().Serialize(state),null);
    }
    internal SyncState Configure(bool enabled,string url,string token,bool clear,bool desktop=false) {
      using(Lock()) {
        if(desktop&&enabled&&Utf8.GetByteCount(Read())>MaxSyncBytes)throw new SyncLimitExceeded();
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
            CheckLegacyKey(token);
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
    // A Finish can rotate generation while a rejection is in flight. Only
    // the profile epoch and the credential used for this request identify it.
    internal bool Reject(string epoch,string ciphertext){
      using(Lock()){
        var state=ReadState();
        if(epoch!=Epoch||String.IsNullOrEmpty(ciphertext)||state.encryptedToken!=ciphertext)return false;
        if(state.needsLogin&&state.lastError=="Unauthorized")return true;
        state.needsLogin=true;
        state.lastError="Unauthorized";
        if(Account){state.enabled=false;state.encryptedToken=null;}
        SaveState(state);
        var saved=ReadState();
        if(saved.generation!=state.generation||!saved.needsLogin||saved.lastError!="Unauthorized"||
           Account&&(saved.enabled||saved.encryptedToken!=null))throw new IOException();
        return true;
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
    // Validate in the desktop's real plan parser outside the lock, then
    // compare the exact input again at pointer publication.
    internal string TargetPlan(string url,string id){
      using(Lock()){
        var target=new PlanFiles(this,id==null?null:ProfileKey(url,id));
        return Directory.Exists(target.folder)?target.Read():"";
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
    void Publish(SyncState state,string copy){
      var staging=Path.Combine(Path.GetDirectoryName(folder),".pending-"+Guid.NewGuid().ToString("N"));
      Directory.CreateDirectory(staging);
      try{
        if(copy!=null)Replace(Path.Combine(staging,"plan.json"),copy,null);
        SaveState(state,Path.Combine(staging,"sync-state.json"));
        Directory.Move(staging,folder);
      }catch{
        // An interrupted cleanup only leaves an unselectable staging folder.
        try{Directory.Delete(staging,true);}catch(IOException){}catch(UnauthorizedAccessException){}
        throw;
      }
    }
    internal void Enter(string url,string id,string name,string token,string copyHash,string validatedPlan){
      using(Lock()){
        if(!Regex.IsMatch(name,UserPattern)||!Regex.IsMatch(token,SessionPattern))throw new InvalidDataException();
        var target=new PlanFiles(this,ProfileKey(url,id));
        bool fresh=!Directory.Exists(target.folder);
        if((fresh?"":target.Read())!=validatedPlan)throw new InvalidDataException();
        var source=ReadState(true);
        bool reset=!fresh&&ReadShared(target.StatePath,true)==Quarantined;
        var state=fresh||reset?new SyncState{serverUrl=url,authMode="account",userId=id}:target.ReadState(true);
        if(!fresh&&!reset)target.Baseline(state);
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
        if(fresh)target.Publish(state,copy);
        else{
          if(reset&&File.Exists(target.BasePath))File.Move(target.BasePath,QuarantinePath(target.BasePath));
          target.SaveState(state);
        }
        if(key!=target.key&&(Account||source.encryptedToken!=null||source.enabled))Forget(source);
        Select(target.key);
      }
    }
    static string QuarantinePath(string path){
      string backup=path+"."+Guid.NewGuid().ToString("N")+".corrupt";
      if(backup.Length<260)return backup;
      // Framework File.Replace also applies MAX_PATH to the backup. Keep it
      // in this profile and no longer than the corresponding .writing file.
      string prefix=Path.GetFileName(path)=="sync-state.json"?"s-":"b-";
      do{
        backup=Path.Combine(Path.GetDirectoryName(path),prefix+Path.GetRandomFileName()+".corrupt");
      }while(File.Exists(backup));
      return backup;
    }
    void LeaveAccount(){
      SyncState state=null;
      try{state=ReadState(true);}
      catch(InvalidDataException){}
      catch(ArgumentException){}
      catch(InvalidOperationException){}
      catch(FormatException){}
      catch(OverflowException){}
      if(state!=null){Forget(state);return;}
      // Explicit local logout only. The root pointer was verified by Lock().
      // Preserve the broken bytes, and require a new authenticated login
      // for the exact profile key before recreating a disabled configuration.
      Replace(StatePath,Quarantined,QuarantinePath(StatePath));
    }
    internal void Leave(string validatedPlan){
      using(Lock()){
        if(!Account)throw new InvalidDataException();
        var offline=new PlanFiles(this,null);
        if(offline.Read()!=validatedPlan)throw new InvalidDataException();
        var legacy=offline.ReadState(true);
        if(legacy.enabled||legacy.encryptedToken!=null)offline.Forget(legacy);
        LeaveAccount();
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
    // Recheck the original on-disk draft even when sending a merged CAS
    // retry. Do not hold the root lock during network I/O.
    internal bool CanUpload(string epoch,string generation,string revision,bool forMcp){
      using(Lock()){
        var state=ReadState();
        return epoch==Epoch&&state.generation==generation&&state.enabled&&!state.needsLogin&&
          !(forMcp&&DesktopRunning())&&Revision(Read())==revision;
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
    // Property order, indentation and the two optional empty collections are
    // not edits. Preserve the exact local CAS text and undo file in that case.
    static bool SameValue(object a,object b){
      var left=a as Dictionary<string,object>;
      var right=b as Dictionary<string,object>;
      if(left!=null&&right!=null)return left.Count==right.Count&&
        left.All(p=>right.ContainsKey(p.Key)&&SameValue(p.Value,right[p.Key]));
      var x=a as object[];
      var y=b as object[];
      if(x!=null&&y!=null)return x.Length==y.Length&&x.Zip(y,SameValue).All(equal=>equal);
      return Object.Equals(a,b);
    }
    static object Comparable(string text){
      // DeserializeObject interprets escaped /Date(...)/ as a CLR date. Decode
      // escaped slashes literally first so user text remains an exact string.
      var row=Json().DeserializeObject(Regex.Replace(text,@"\\(?:\\|/)",m=>m.Value==@"\/"?"/":m.Value)) as Dictionary<string,object>;
      if(row==null)throw new InvalidDataException();
      foreach(var name in new[]{"monthlyGoals","memos"}){
        object value;
        if(row.TryGetValue(name,out value)&&value is object[]&&((object[])value).Length==0)row.Remove(name);
      }
      return row;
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
            if(before!=result.plan&&(before.Length==0||
               !SameValue(Comparable(before),Comparable(result.plan)))){
              Replace(file,result.plan,Path.Combine(folder,"plan.previous.json"));
              result.revision=hash;
            }
            if(hash!=state.baseHash)Replace(BasePath,result.plan,null);
            state.baseHash=hash;
            state.remoteRev=result.rev;
          }
          state.lastSyncedAt=DateTime.UtcNow.ToString("o");
        // Only the native transport knows which credential received a 401.
        // It must persist that decision through Reject, never via this IPC.
        }else if(!Regex.IsMatch(result.error,@"\A(Conflict|Incompatible|Offline|TooLarge|InvalidState)\z"))
          throw new InvalidDataException();
        state.lastError=result.error;
        SaveState(state);
        return true;
      }
    }
    internal static void ReplaceExclusive(string target,byte[] bytes,string backup=null) {
      string tmp=target+"."+Guid.NewGuid().ToString("N")+".tmp";
      try{
        using(var stream=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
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
      }catch{
        try{if(File.Exists(tmp))File.Delete(tmp);}catch{}
        throw;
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
        // Recheck both desktop and MCP preflights under the lock in case Configure raced it.
        if(text.Length>MaxSyncBytes/3&&Utf8.GetByteCount(text)>MaxSyncBytes&&ReadState().enabled)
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
