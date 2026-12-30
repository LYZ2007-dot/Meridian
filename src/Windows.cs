using System;
using System.IO;
using System.Text;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Drawing;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Collections.Generic;
using System.Net.Http;
using System.Net.Http.Headers;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Meridian")]
[assembly: AssemblyProduct("Meridian · 个人时间表")]
[assembly: AssemblyVersion("2.1.1.0")]
[assembly: AssemblyFileVersion("2.1.1.0")]

namespace Shiyu {
  internal static class Program {
#if VERIFY
    internal static readonly string Folder = PlanFiles.TestFolder(Environment.GetCommandLineArgs()[1]);
    internal static readonly string Result = Path.Combine(Path.GetTempPath(),"ShiyuPlanner-build-1218","verify.txt");
#else
    internal static readonly string Folder = PlanFiles.ProductionFolder;
#endif
    internal static readonly string Lib = Path.Combine(Folder,"Runtime-3537");
    internal static byte[] Resource(string name) {
      using(var s=Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
      using(var ms=new MemoryStream()) { s.CopyTo(ms); return ms.ToArray(); }
    }
    internal static void Fail(Exception ex) {
#if VERIFY
      File.WriteAllText(Result,ex.ToString());
#else
      MessageBox.Show("Meridian 未能打开。请检查本机是否装有 Microsoft Edge WebView2 运行时，以及数据目录是否可写。\n\n"+ex.Message,"Meridian",MessageBoxButtons.OK,MessageBoxIcon.Warning);
#endif
    }
    static void Prepare(string file) {
      var bytes=Resource(file);
      string location=Path.Combine(Lib,file);
      if(!File.Exists(location) || !File.ReadAllBytes(location).SequenceEqual(bytes)) File.WriteAllBytes(location,bytes);
    }
    [STAThread] static void Main(){
      bool first;
      using(var mutex=new Mutex(true,@"Local\ShiyuTimePlanner-" + Path.GetFileName(Folder),out first)){
        if(!first) { MessageBox.Show("Meridian 已经打开了，请在任务栏切换到原来的窗口。","Meridian"); return; }
        try {
          Directory.CreateDirectory(Lib);
          Prepare("Microsoft.Web.WebView2.Core.dll");
          Prepare("Microsoft.Web.WebView2.WinForms.dll");
          Prepare("WebView2Loader.dll");
          Prepare("LICENSE-WebView2.txt");
          AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs args){
            string name=new AssemblyName(args.Name).Name;
            if(name!="Microsoft.Web.WebView2.Core" && name!="Microsoft.Web.WebView2.WinForms")return null;
            return Assembly.LoadFrom(Path.Combine(Lib,name+".dll"));
          };
          Application.EnableVisualStyles();
          Application.SetCompatibleTextRenderingDefault(false);
#if VERIFY
          if(AiHostTests.Enabled)AiHostTests.Prepare();
#endif
          using(var sync=new Mutex(false,@"Local\ShiyuPlanner-Sync-v1"+(Folder==PlanFiles.ProductionFolder?"":Path.GetFileName(Folder))))
            Application.Run(new PlannerWindow());
        }catch(Exception ex){Fail(ex);}
      }
    }
  }
  // The only exposed operations use a fixed file. No paths or commands are accepted from the page.
  [ComVisible(true), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
  public interface IPlanStore {
    [DispId(1)]string Read();
#if VERIFY
    [DispId(2)]void Write(string text);
#endif
    [DispId(3)]bool CompareWrite(string expectedRaw,string nextText);
  }
  [ComVisible(true), ClassInterface(ClassInterfaceType.None), ComDefaultInterface(typeof(IPlanStore))]
  public sealed class PlanStore:IPlanStore {
    internal readonly PlanFiles files=new PlanFiles(Program.Folder);
    public string Read(){return files.ReadLocked();}
    public bool CompareWrite(string expectedRaw,string nextText){
      bool logged;
      return files.Commit(expectedRaw,nextText,null,out logged);
    }
#if VERIFY
    public void Write(string text){
      if(!CompareWrite(Read(),text))throw new IOException();
    }
#endif
  }
  // The page runs the shared merge/CAS algorithm. All sockets, destinations,
  // authorization and stream tickets stay in this host.
  internal sealed partial class CloudHost:IDisposable {
    readonly PlanFiles files;
    readonly Func<string,Task<string>> script;
    readonly Action<string> reload;
    readonly Action<object> post;
    readonly HttpClient http,accountHttp;
    CancellationTokenSource session=new CancellationTokenSource();
    CancellationTokenSource events;
    PlanFiles.SyncState configuration;
    bool paused,authFailed,offline;
    internal void Availability(bool connected){
      if(retired||!files.Account||configuration==null||configuration.serverUrl==null||
         new Uri(configuration.serverUrl).IsLoopback||connected==!offline)return;
      offline=!connected;
      if(offline)StopEvents();
      else if(!paused&&configuration.enabled&&!authFailed){
        post(new {cloudWake=true});
        StartEvents();
      }
    }
    internal string PulledHash;
    internal CloudHost(PlanFiles store,Action<object> notify,Func<string,Task<string>> execute,Action<string> refresh) {
      files=store;
      script=execute;
      reload=refresh;
      ServicePointManager.DefaultConnectionLimit=Math.Max(ServicePointManager.DefaultConnectionLimit,16);
      post=notify;
      try{ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12|(SecurityProtocolType)12288;}
      catch(NotSupportedException){ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;}
      http=Client();
      // A pending conditional GET must not block a manual account switch
      // behind it in the Framework HTTP/1.1 connection group.
      accountHttp=Client();
    }
    static HttpClient Client(){
      return new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false,UseProxy=true}){
        Timeout=TimeSpan.FromSeconds(12),MaxResponseContentBufferSize=2*1024*1024
      };
    }
    public void Dispose(){retired=true;candidate=null;StopEvents();session.Cancel();session.Dispose();http.Dispose();accountHttp.Dispose();}
    public sealed class Command {
      public int id {get;set;}
      public string action {get;set;}
      public bool enabled {get;set;}
      public string url {get;set;}
      public string token {get;set;}
      public string generation {get;set;}
      public string profileEpoch {get;set;}
      public string revision {get;set;}
      public string match {get;set;}
      public string none {get;set;}
      public string body {get;set;}
      public PlanFiles.SyncResult result {get;set;}
    }
    internal void Start(){
      try{Activate(files.State());}
      catch{post(new {cloudState=new {authMode=files.Account?"account":"none",enabled=false,lastError="InvalidState",needsLogin=files.Account}});}
    }
    void StopEvents(){
      StopFallback();
      if(events==null)return;
      events.Cancel();
      events.Dispose();
      events=null;
    }
    void StartEvents(){
      if(retired||events!=null||paused||offline||authFailed||configuration==null||!configuration.enabled)return;
      events=new CancellationTokenSource();
      if(files.Account)ListenWs(configuration,events.Token);
      else Listen(configuration,events.Token);
    }
    internal void PauseEvents(bool value){
      if(paused==value)return;
      paused=value;
      if(paused)StopEvents();
      else if(!offline&&configuration!=null&&configuration.enabled&&!authFailed){
        post(new {cloudWake=true});
        StartEvents();
      }
    }
    void Activate(PlanFiles.SyncState state){
      StopEvents();
      candidate=null;
      configuration=state;
      offline=files.Account&&!new Uri(state.serverUrl).IsLoopback&&!NetworkInterface.GetIsNetworkAvailable();
      authFailed=state.needsLogin;
      PulledHash=null;
      session.Cancel();
      session.Dispose();
      session=new CancellationTokenSource();
      post(new {cloudState=state.PublicInfo()});
      StartEvents();
    }
    static HttpRequestMessage Request(string url,string path,string secret,string body=null) {
      var req=new HttpRequestMessage(body==null?HttpMethod.Get:HttpMethod.Put,url+"/api/"+path);
      if(secret!=null)req.Headers.Add("Authorization","Bearer "+secret);
      if(body!=null)req.Content=new StringContent(body,Encoding.UTF8,"application/json");
      return req;
    }
    // Only fixed protocol operations are available, never an arbitrary fetch.
    async Task<object> Handle(Command cmd) {
      switch(cmd.action) {
        case "configure":
        case "clear":
          if(files.Account&&(cmd.token!=null||cmd.url!=null))throw new InvalidDataException();
          Activate(files.Configure(cmd.enabled,cmd.url,cmd.token,cmd.action=="clear",true));
          return true;
        case "status":return files.State().PublicInfo();
        case "snapshot":return authFailed?null:files.Snapshot(false);
        case "finish":{
          var original=cmd.result.revision;
          bool saved=files.Finish(cmd.result,false);
          if(saved&&cmd.result.error==null&&cmd.result.rev!=null){
            if(original!=cmd.result.revision)PulledHash=cmd.result.revision;
          }
          return new {saved,error=saved?cmd.result.error:null,revision=cmd.result.revision};
        }
        case "test":
          if(files.Account)throw new InvalidDataException();
          var url=PlanFiles.Endpoint(cmd.url);
          string token=cmd.token;
          if(String.IsNullOrEmpty(token)){
            var credentials=files.State();
            if(credentials.serverUrl!=url)throw new InvalidDataException();
            token=credentials.Secret();
          }
          PlanFiles.CheckLegacyKey(token);
          using(var req=Request(url,"plan",token))
          using(var response=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,session.Token))
            return (int)response.StatusCode;
        case "plan":
          var stop=session.Token;
          var state=files.State();
          if(!state.enabled||state.needsLogin||authFailed||cmd.profileEpoch!=files.Epoch||cmd.generation!=state.generation)
            return new {stale=true};
          if(cmd.body!=null&&PlanFiles.Utf8.GetByteCount(cmd.body)>PlanFiles.MaxSyncBytes)return new {status=413};
          using(var req=Request(state.serverUrl,"plan",state.Secret(),cmd.body)){
            if(cmd.match!=null)req.Headers.IfMatch.Add(EntityTagHeaderValue.Parse(cmd.match));
            if(cmd.none!=null)req.Headers.IfNoneMatch.Add(cmd.none=="*"?EntityTagHeaderValue.Any:EntityTagHeaderValue.Parse(cmd.none));
            if(cmd.body!=null&&!files.CanUpload(cmd.profileEpoch,cmd.generation,cmd.revision,false))
              return new {stale=true};
            using(var timeout=SyncHttp.Deadline(http,stop))
            using(var response=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,timeout.Token)){
              stop.ThrowIfCancellationRequested();
              if(Rejected(response,stop,state))return new {status=(int)response.StatusCode};
              int status=(int)response.StatusCode;
              string text="";
              if(status==200&&cmd.body==null||status==409){
                try{text=await SyncHttp.Read(response,timeout.Token);}
                catch(InvalidDataException){return new {status=413};}
              }
              stop.ThrowIfCancellationRequested();
              if(authFailed||files.State().generation!=cmd.generation)throw new InvalidOperationException();
              return new {status,rev=response.Headers.ETag==null?null:response.Headers.ETag.ToString(),text};
            }
          }
        default:throw new InvalidOperationException();
      }
    }
    internal async void Receive(string json) {
      if(retired)return;
      Dictionary<string,object> message;
      try{message=PlanFiles.Json().Deserialize<Dictionary<string,object>>(json);}
      catch{return;}
      if(message==null||!(Field(message,"id") is int)||!(Field(message,"action") is string))return;
      int id=(int)message["id"];
      string action=(string)message["action"];
      bool auth=AuthRoutes.ContainsKey(action)||action=="activateAccount"||action=="cancelAccount";
      try{
        if(switching||accountBusy&&(auth||action=="configure"||action=="clear"))throw new InvalidOperationException();
        object value;
        if(auth){
          accountBusy=true;
          try{value=await AccountAction(action,message);}
          finally{accountBusy=false;}
        }else{
          if(action=="configure"&&files.Account&&(!Exact(message,"id","action","enabled")||!(message["enabled"] is bool)))
            throw new InvalidDataException();
          value=await Handle(PlanFiles.Json().Deserialize<Command>(json));
        }
        if(!retired){
          post(new {cloudReply=id,value});
          if(pendingReload!=null){retired=true;reload(pendingReload);}
        }
      }catch{
        if(retired)return;
        if(auth)post(new {cloudReply=id,value=Failure("invalid_state",0,null)});
        else post(new {cloudReply=id,error=true});
      }
    }
    sealed class Ticket {public string ticket {get;set;}}
    sealed class Update {public string rev {get;set;}}
    bool Rejected(HttpResponseMessage response,CancellationToken stop,PlanFiles.SyncState source){
      if(stop.IsCancellationRequested)return true;
      if(response.StatusCode!=HttpStatusCode.Unauthorized&&response.StatusCode!=HttpStatusCode.Forbidden)return false;
      Unauthorized(source);
      return true;
    }
    void Unauthorized(PlanFiles.SyncState source){
      if(retired||authFailed||configuration==null||configuration.encryptedToken!=source.encryptedToken)return;
      authFailed=true;
      StopEvents();
      bool saved=false;
      try{saved=files.Reject(files.Epoch,source.encryptedToken);}
      catch{/* Stop locally even if the state cannot be replaced. */}
      post(new {cloudUnauthorized=true,saved});
    }
    async void Listen(PlanFiles.SyncState state,CancellationToken stop){
      int delay=1000;
      var jitter=new Random();
      while(!stop.IsCancellationRequested){
        try{
          string ticket;
          using(var issue=Request(state.serverUrl,"events",state.Secret())){
            issue.Headers.Accept.ParseAdd("application/json");
            using(var timeout=SyncHttp.Deadline(http,stop))
            using(var res=await http.SendAsync(issue,HttpCompletionOption.ResponseHeadersRead,timeout.Token)){
              if(Rejected(res,stop,state))return;
              res.EnsureSuccessStatusCode();
              ticket=PlanFiles.Json().Deserialize<Ticket>(await SyncHttp.Read(res,timeout.Token,16384)).ticket;
              if(String.IsNullOrEmpty(ticket))throw new InvalidDataException();
            }
          }
          using(var req=Request(state.serverUrl,"events?ticket="+Uri.EscapeDataString(ticket),null)){
            req.Headers.Accept.ParseAdd("text/event-stream");
            using(var res=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,stop))
            using(var watchdog=CancellationTokenSource.CreateLinkedTokenSource(stop))
            using(watchdog.Token.Register(res.Dispose)){
              if(Rejected(res,stop,state))return;
              res.EnsureSuccessStatusCode();
              if(res.Content.Headers.ContentType.MediaType!="text/event-stream")throw new InvalidDataException();
              using(var reader=new StreamReader(await res.Content.ReadAsStreamAsync(),PlanFiles.Utf8)){
                post(new {cloudWake=true}); // Catch up across disconnects.
                string kind="",line;
                var data=new StringBuilder();
                while(!stop.IsCancellationRequested){
                  watchdog.CancelAfter(45000);
                  line=await reader.ReadLineAsync();
                  if(stop.IsCancellationRequested)return;
                  if(line==null)break;
                  if(line==""){
                    if(kind=="plan_updated"&&data.Length>0){
                      var rev=PlanFiles.Json().Deserialize<Update>(data.ToString()).rev;
                      if(rev!=files.State().remoteRev)post(new {cloudWake=true});
                    }
                    kind="";data.Clear();
                  }else if(line.StartsWith("event:"))kind=line.Substring(6).Trim();
                  else if(line.StartsWith("data:"))data.AppendLine(line.Substring(5));
                  else if(line.StartsWith(": heartbeat"))delay=1000;
                  if(data.Length>8192)throw new InvalidDataException();
                }
              }
            }
          }
        }catch(Exception){/* Never forward URLs, tickets or server text to logs. */}
        if(stop.IsCancellationRequested)return;
        post(new {cloudWake=true});
        try{await Task.Delay(jitter.Next(delay/2,delay+1),stop);}
        catch(OperationCanceledException){return;}
        delay=Math.Min(30000,delay*2);
      }
    }
  }
  internal sealed class PlannerWindow:Form {
    const int WM_SETICON=0x0080;
    static readonly IntPtr ICON_SMALL=IntPtr.Zero;
    static readonly IntPtr ICON_BIG=new IntPtr(1);
    [DllImport("user32.dll",CharSet=CharSet.Auto)]
    static extern IntPtr SendMessage(IntPtr hWnd,int msg,IntPtr wParam,IntPtr lParam);
    [DllImport("shell32.dll")]
    static extern void SHChangeNotify(uint wEventId,uint uFlags,IntPtr dwItem1,IntPtr dwItem2);
    CloudHost cloud;
    AiHost ai;
    WebView2 web;
    PlanStore storage;
    internal WebView2 Page {get{return web;}}
    string notice, currentIcon="sundial";
    Icon activeFormIcon, activeSmallIcon, activeBigIcon;
    internal string CurrentAppIcon {get{return currentIcon;}}
    bool reloading;
    readonly FileSystemWatcher watcher=new FileSystemWatcher(Program.Folder,"plan.json");
    readonly System.Windows.Forms.Timer syncTimer=new System.Windows.Forms.Timer{Interval=180};
    readonly System.Windows.Forms.Timer minimizeTimer=new System.Windows.Forms.Timer{Interval=60000};
    int dirty, idleTicks;
    DateTime lastWrite;
    bool loaded, closing, checkingClose;
    // Keep the native sizing frame, taskbar commands and maximize bounds.
    // WebView2 supplies the caption inside the calendar toolbar.
    protected override CreateParams CreateParams {
      get {
        const int WS_CAPTION=0x00C00000;
        var p=base.CreateParams;
        p.Style&=~WS_CAPTION;
        return p;
      }
    }
    internal static Icon LoadEmbeddedIcon(string id,Size size){
      string safe=PlanFiles.NormalizeAppIcon(id);
      byte[] bytes=Program.Resource("icon-"+safe+".ico");
      using(var ms=new MemoryStream(bytes))return new Icon(ms,size);
    }
    static bool IsProductionMode(){
#if VERIFY
      return false;
#else
      if(!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SHIYU_TEST")))return false;
      return String.Equals(Program.Folder,PlanFiles.ProductionFolder,StringComparison.OrdinalIgnoreCase);
#endif
    }
    internal static int UpdateShortcutsInFolders(string id,string dataFolder,string exePath,IEnumerable<string> shortcutPaths,bool notifyShell){
      string safe=PlanFiles.NormalizeAppIcon(id);
      if(String.IsNullOrEmpty(dataFolder)||String.IsNullOrEmpty(exePath)||!Directory.Exists(dataFolder))return 0;
      if((File.GetAttributes(dataFolder)&FileAttributes.ReparsePoint)!=0)return 0;
      string icoPath=Path.Combine(dataFolder,"app-icon.ico");
      if(File.Exists(icoPath)&&(File.GetAttributes(icoPath)&FileAttributes.ReparsePoint)!=0)return 0;
      byte[] bytes=Program.Resource("icon-"+safe+".ico");
      string tmp=icoPath+".writing";
      if(File.Exists(tmp)&&(File.GetAttributes(tmp)&FileAttributes.ReparsePoint)!=0)return 0;
      File.WriteAllBytes(tmp,bytes);
      if(File.Exists(icoPath))File.Replace(tmp,icoPath,null);
      else File.Move(tmp,icoPath);
      string expectedExe=Path.GetFullPath(exePath);
      int updated=0;
      Type shellType=Type.GetTypeFromProgID("WScript.Shell");
      if(shellType!=null&&shortcutPaths!=null){
        object shell=null;
        try{
          shell=Activator.CreateInstance(shellType);
          foreach(string lnk in shortcutPaths){
            if(String.IsNullOrEmpty(lnk)||!File.Exists(lnk))continue;
            if((File.GetAttributes(lnk)&FileAttributes.ReparsePoint)!=0)continue;
            object shortcut=null;
            try{
              shortcut=shellType.InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{lnk});
              string target=shortcut.GetType().InvokeMember("TargetPath",BindingFlags.GetProperty,null,shortcut,null) as string;
              if(!String.IsNullOrEmpty(target)&&
                 String.Equals(Path.GetFullPath(target),expectedExe,StringComparison.OrdinalIgnoreCase)){
                shortcut.GetType().InvokeMember("IconLocation",BindingFlags.SetProperty,null,shortcut,new object[]{icoPath+",0"});
                shortcut.GetType().InvokeMember("Save",BindingFlags.InvokeMethod,null,shortcut,null);
                updated++;
              }
            }catch{}
            finally{
              if(shortcut!=null&&Marshal.IsComObject(shortcut))Marshal.FinalReleaseComObject(shortcut);
            }
          }
        }finally{
          if(shell!=null&&Marshal.IsComObject(shell))Marshal.FinalReleaseComObject(shell);
        }
      }
      if(notifyShell)SHChangeNotify(0x08000000,0,IntPtr.Zero,IntPtr.Zero);
      return updated;
    }
    static void UpdateProductionShortcuts(string id){
      if(!IsProductionMode())return;
      try{
        var candidates=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string desktop=Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        if(!String.IsNullOrEmpty(desktop))candidates.Add(Path.Combine(desktop,"Meridian.lnk"));
        string programs=Environment.GetFolderPath(Environment.SpecialFolder.Programs);
        if(!String.IsNullOrEmpty(programs))candidates.Add(Path.Combine(programs,"Meridian.lnk"));
        string startMenu=Environment.GetFolderPath(Environment.SpecialFolder.StartMenu);
        if(!String.IsNullOrEmpty(startMenu))candidates.Add(Path.Combine(startMenu,"Programs","Meridian.lnk"));
        UpdateShortcutsInFolders(id,Program.Folder,Application.ExecutablePath,candidates,true);
      }catch{/* Never interrupt UI on shortcut update failure. */}
    }
    internal void ApplyAppIcon(string id,bool updateShortcut){
      string safe=PlanFiles.NormalizeAppIcon(id);
      var nextSmall=LoadEmbeddedIcon(safe,SystemInformation.SmallIconSize);
      var nextBig=LoadEmbeddedIcon(safe,SystemInformation.IconSize);
      var nextForm=(Icon)nextBig.Clone();
      var oldForm=activeFormIcon;
      var oldSmall=activeSmallIcon;
      var oldBig=activeBigIcon;
      currentIcon=safe;
      activeFormIcon=nextForm;
      activeSmallIcon=nextSmall;
      activeBigIcon=nextBig;
      Icon=nextForm;
      if(IsHandleCreated){
        SendMessage(Handle,WM_SETICON,ICON_SMALL,nextSmall.Handle);
        SendMessage(Handle,WM_SETICON,ICON_BIG,nextBig.Handle);
      }
      if(oldForm!=null)oldForm.Dispose();
      if(oldSmall!=null)oldSmall.Dispose();
      if(oldBig!=null)oldBig.Dispose();
      if(updateShortcut)UpdateProductionShortcuts(safe);
    }
    void DisposeAppIcons(){
      if(activeFormIcon!=null){activeFormIcon.Dispose();activeFormIcon=null;}
      if(activeSmallIcon!=null){activeSmallIcon.Dispose();activeSmallIcon=null;}
      if(activeBigIcon!=null){activeBigIcon.Dispose();activeBigIcon=null;}
    }
    protected override void OnHandleCreated(EventArgs e){
      base.OnHandleCreated(e);
      if(activeSmallIcon!=null)SendMessage(Handle,WM_SETICON,ICON_SMALL,activeSmallIcon.Handle);
      if(activeBigIcon!=null)SendMessage(Handle,WM_SETICON,ICON_BIG,activeBigIcon.Handle);
    }
    internal PlannerWindow(){
      Text="Meridian · 我的时间表";
      BackColor=Color.FromArgb(255,253,246);
      StartPosition=FormStartPosition.CenterScreen;
      ApplyAppIcon(PlanFiles.ReadAppIcon(Program.Folder),false);
      AutoScaleMode=AutoScaleMode.Dpi;
      AutoScaleDimensions=new SizeF(96,96);
      MinimumSize=new Size(830,590);
      var room=Screen.PrimaryScreen.WorkingArea;
      using(var graphics=Graphics.FromHwnd(IntPtr.Zero)){
        var scale=graphics.DpiX/96f;
        Size=new Size(Math.Min((int)(1440*scale),room.Width*95/100),Math.Min((int)(940*scale),room.Height*94/100));
        if(room.Width<1520*scale||room.Height<980*scale)WindowState=FormWindowState.Maximized;
      }
#if VERIFY
      Opacity=0;ShowInTaskbar=false;
      minimizeTimer.Interval=350; // Exercise idle suspension in the isolated WebView test.
#endif
      Shown+=Start;
      FormClosing+=BeforeClose;
      watcher.Changed+=PlanChanged;
      watcher.Created+=PlanChanged;
      watcher.Renamed+=PlanChanged;
      watcher.Error+=delegate{Interlocked.Exchange(ref dirty,1);};
      syncTimer.Tick+=CheckPlan;
      NetworkChange.NetworkAvailabilityChanged+=Availability;
      FormClosed+=delegate{NetworkChange.NetworkAvailabilityChanged-=Availability;if(ai!=null)ai.Dispose();if(cloud!=null)cloud.Dispose();syncTimer.Dispose();minimizeTimer.Dispose();watcher.Dispose();DisposeAppIcons();};
      minimizeTimer.Tick+=delegate{
        minimizeTimer.Stop();
        if(cloud!=null&&WindowState==FormWindowState.Minimized)cloud.PauseEvents(true);
      };
      Resize+=delegate{
        SendWindowState();
        if(WindowState==FormWindowState.Minimized)minimizeTimer.Start();
        else{minimizeTimer.Stop();if(cloud!=null)cloud.PauseEvents(false);}
      };
    }
    void Availability(object sender,NetworkAvailabilityEventArgs e){
      if(!IsHandleCreated)return;
      try{BeginInvoke((Action)delegate{if(loaded&&!closing)cloud.Availability(e.IsAvailable);});}
      catch(InvalidOperationException){/* Window closed. */}
    }
    void PlanChanged(object sender,FileSystemEventArgs e){Interlocked.Exchange(ref dirty,1);}
    void CheckPlan(object sender,EventArgs args){
      if(!loaded||closing||web.IsDisposed||web.CoreWebView2==null)return;
      try {
        // Coalesce replace/write notifications. Also catch missed events on resume.
        bool notified=Interlocked.Exchange(ref dirty,0)!=0;
        if(!notified && ++idleTicks<15)return;
        idleTicks=0;
        DateTime stamp=File.GetLastWriteTimeUtc(Path.Combine(storage.files.Folder,"plan.json"));
        if(!notified && lastWrite==stamp)return;
        lastWrite=stamp;
        bool echo=cloud.PulledHash!=null&&cloud.PulledHash==PlanFiles.Revision(storage.Read());
        cloud.PulledHash=null;
        web.CoreWebView2.PostWebMessageAsJson(echo?"{\"planChanged\":true,\"cloudEcho\":true}":"{\"planChanged\":true}");
      }catch(IOException){}catch(UnauthorizedAccessException){}
    }
    void SendWindowState(){
      if(!loaded||closing||web.IsDisposed||web.CoreWebView2==null)return;
      web.CoreWebView2.PostWebMessageAsJson(WindowState==FormWindowState.Maximized?
        "{\"maximized\":true}":"{\"maximized\":false}");
    }
    void WindowCommand(object sender,CoreWebView2WebMessageReceivedEventArgs e){
      string command;
      try{command=e.TryGetWebMessageAsString();}catch{return;}
      if(closing||IsDisposed||!loaded||sender!=web.CoreWebView2||e.Source!=web.CoreWebView2.Source||command==null)return;
      var page=web;
      var assistant=ai;
      var owner=cloud;
      BeginInvoke((Action)delegate{
        if(closing||IsDisposed||owner!=cloud||assistant!=ai||page!=web||!loaded)return;
        if(command.StartsWith("ai:",StringComparison.Ordinal)){ai.Receive(command.Substring(3),false);return;}
        if(command.StartsWith("ui:",StringComparison.Ordinal)){ai.Receive(command.Substring(3),true);return;}
        if(command.StartsWith("cloud:")){cloud.Receive(command.Substring(6));return;}
        switch(command){
          case "minimize":WindowState=FormWindowState.Minimized;break;
          case "maximize":WindowState=WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;break;
          case "close":Close();break;
        }
      });
    }
    void Reload(string message){
      loaded=false;
      ai.Dispose();
      syncTimer.Stop();
      watcher.EnableRaisingEvents=false;
      notice=message;
      BeginInvoke((Action)delegate{
        if(closing||IsDisposed)return;
        reloading=true;
        cloud.Dispose();
        Controls.Remove(web);
        web.Dispose();
        Start(null,EventArgs.Empty);
      });
    }
    async void Start(object sender,EventArgs args){
      try {
        storage=new PlanStore();
        watcher.Path=storage.files.Folder;
        Interlocked.Exchange(ref dirty,0);
        watcher.EnableRaisingEvents=true;
        lastWrite=File.GetLastWriteTimeUtc(Path.Combine(storage.files.Folder,"plan.json"));
        web=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor};
        Controls.Add(web);
        var page=web;
        Action<object> post=value=>{
          if(loaded&&page==web&&!closing&&!web.IsDisposed)web.CoreWebView2.PostWebMessageAsJson(PlanFiles.Json().Serialize(value));
        };
        ai=new AiHost(storage.files,this,post,iconId=>ApplyAppIcon(iconId,true));
        cloud=new CloudHost(storage.files,post,web.ExecuteScriptAsync,Reload);
        if(!reloading)CoreWebView2Environment.SetLoaderDllFolderPath(Program.Lib);
        var runtime=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Program.Folder,"WebView"),null);
        await web.EnsureCoreWebView2Async(runtime);
        var view=web.CoreWebView2;
        view.Settings.AreDefaultContextMenusEnabled=false;
        view.Settings.IsStatusBarEnabled=false;
        view.Settings.AreDevToolsEnabled=false;
        view.Settings.IsPasswordAutosaveEnabled=false;
        view.Settings.IsGeneralAutofillEnabled=false;
        view.Settings.IsBuiltInErrorPageEnabled=false;
        view.Settings.IsZoomControlEnabled=true;
        view.Settings.IsNonClientRegionSupportEnabled=true;
        view.WebMessageReceived+=WindowCommand;
        view.NewWindowRequested+=(o,e)=>e.Handled=true;
        bool navigated=false;
        view.NavigationStarting+=(o,e)=>{ if(navigated || loaded || !(e.Uri=="about:blank" || e.Uri.StartsWith("data:text/html", StringComparison.OrdinalIgnoreCase))) e.Cancel=true; else navigated=true; };
        view.DownloadStarting+=SaveBackup;
        view.AddHostObjectToScript("planStore",storage);
        view.NavigationCompleted+=PageReady;
        string html=Encoding.UTF8.GetString(Program.Resource("planner.html")).Replace("<script>",
          "<script>window.__SHIYU_DESKTOP__=true;window.__MERIDIAN_VIEW__="+ai.InitialView()+
          ";window.__MERIDIAN_ICON__="+PlanFiles.Json().Serialize(currentIcon)+";\n");
#if VERIFY
        if(Encoding.UTF8.GetByteCount(html)>=2*1024*1024)throw new InvalidDataException("Oversized WebView page");
        if(AiHostTests.Enabled)AiHostTests.Watch(view);
#endif
        view.NavigateToString(html);
      }catch(Exception ex){ Program.Fail(ex);Close(); }
    }
    void SaveBackup(object sender,CoreWebView2DownloadStartingEventArgs e){
#if VERIFY
      e.Handled=true;
      e.ResultFilePath=Path.Combine(Program.Folder,"export.json");
#else
      var wait=e.GetDeferral();
      e.Handled=true;
      BeginInvoke((Action)delegate{
        try {
          using(var dlg=new SaveFileDialog()){
            dlg.Filter="Meridian 备份 (*.json)|*.json";
            dlg.Title="导出 Meridian 备份";
            dlg.DefaultExt="json";
            var name=Path.GetFileName(e.ResultFilePath)??"";
            var kind=name.StartsWith("Meridian本机副本-")?"本机副本":name.StartsWith("Meridian云端副本-")?"云端副本":"备份";
            dlg.FileName="Meridian"+kind+"-"+DateTime.Now.ToString("yyyyMMdd-HHmm")+".json";
            if(dlg.ShowDialog(this)==DialogResult.OK)e.ResultFilePath=dlg.FileName;
            else e.Cancel=true;
          }
        }finally{wait.Complete();}
      });
#endif
    }
    async void PageReady(object sender,CoreWebView2NavigationCompletedEventArgs args){
      try {
        if(sender!=web.CoreWebView2||loaded)return;
        if(!args.IsSuccess)throw new Exception(args.WebErrorStatus.ToString());
        loaded=true;
        syncTimer.Start();
        if(WindowState==FormWindowState.Minimized)cloud.PauseEvents(true);
        cloud.Start();
        SendWindowState();
        var state=await web.ExecuteScriptAsync(@"window.__MERIDIAN_READY__===true && (
          mainView==='week'&&!document.querySelector('#calendar').hidden&&[1,3,7].includes(document.querySelectorAll('.column').length)||
          mainView==='month'&&!document.querySelector('#monthView').hidden&&document.querySelectorAll('[data-month-day]').length===42||
          mainView==='memos'&&!document.querySelector('#memoView').hidden&&!!document.querySelector('#memoBody'))");
        if(state!="true")throw new InvalidOperationException("日历载入失败。");
        if(reloading){
          await web.ExecuteScriptAsync("profileReady("+PlanFiles.Json().Serialize(notice)+")");
          return;
        }
#if VERIFY
        await SmokeTests.Run(web,storage);
        closing=true;
        Close();
#endif
      }catch(Exception ex){Program.Fail(ex); closing=true;Close();}
    }
    internal bool BeginCloseCheck(FormClosingEventArgs args){
      if(args.CloseReason==CloseReason.WindowsShutDown||args.CloseReason==CloseReason.TaskManagerClosing)return false;
      if(!loaded||closing||web.CoreWebView2==null)return false;
      args.Cancel=true;
      if(checkingClose)return false;
      checkingClose=true;
      return true;
    }
    async void BeforeClose(object sender,FormClosingEventArgs args){
      if(!BeginCloseCheck(args))return;
      try {
        var state=await web.ExecuteScriptAsync(@"(()=>{const q=document.querySelector('#quickForm input');
          if(q && q.value.trim())q.form.requestSubmit();
          const drafting=hasViewDraft()||editor.open||manager.open||document.querySelector('#quickForm input')?.value.trim();
          return saveFailure?'error':drafting?'editing':'ok';})()");
        if(IsDisposed||Disposing)return;
        if(state!="\"ok\"") {
          string message=state=="\"editing\""?"有尚未保存的内容。确定要放弃这次编辑并退出吗？":"可能有数据未能保存。建议先在设置中导出备份。仍要退出吗？";
          if(MessageBox.Show(this,message,"Meridian",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        }
      }catch{if(MessageBox.Show(this,"无法检查草稿。仍要退出吗？","Meridian",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;}
      finally{checkingClose=false;}
      if(IsDisposed||Disposing)return;
      closing=true;
      BeginInvoke((Action)Close);
    }
  }
}
