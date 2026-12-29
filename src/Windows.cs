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
using System.Net.Http;
using System.Net.Http.Headers;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Meridian")]
[assembly: AssemblyProduct("Meridian · 个人时间表")]
[assembly: AssemblyVersion("1.9.6.0")]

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
    readonly PlanFiles files=new PlanFiles(Program.Folder);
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
  internal sealed class CloudHost:IDisposable {
    readonly PlanFiles files=new PlanFiles(Program.Folder);
    readonly Action<object> post;
    readonly HttpClient http;
    CancellationTokenSource session=new CancellationTokenSource();
    CancellationTokenSource events;
    PlanFiles.SyncState configuration;
    bool paused,authFailed;
    internal string PulledHash;
    internal CloudHost(Action<object> notify) {
      ServicePointManager.DefaultConnectionLimit=Math.Max(ServicePointManager.DefaultConnectionLimit,16);
      post=notify;
      try{ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12|(SecurityProtocolType)12288;}
      catch(NotSupportedException){ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;}
      http=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false,UseProxy=true}){
        Timeout=TimeSpan.FromSeconds(12),MaxResponseContentBufferSize=2*1024*1024
      };
    }
    public void Dispose(){StopEvents();session.Cancel();session.Dispose();http.Dispose();}
    public sealed class Command {
      public int id {get;set;}
      public string action {get;set;}
      public bool enabled {get;set;}
      public string url {get;set;}
      public string token {get;set;}
      public string generation {get;set;}
      public string match {get;set;}
      public string none {get;set;}
      public string body {get;set;}
      public PlanFiles.SyncResult result {get;set;}
    }
    internal void Start(){
      try{Activate(files.State());}
      catch{post(new {cloudState=new {enabled=false,lastError="InvalidState"}});}
    }
    void StopEvents(){
      if(events==null)return;
      events.Cancel();
      events.Dispose();
      events=null;
    }
    void StartEvents(){
      if(paused||authFailed||configuration==null||!configuration.enabled)return;
      events=new CancellationTokenSource();
      Listen(configuration,events.Token);
    }
    internal void PauseEvents(bool value){
      if(paused==value)return;
      paused=value;
      if(paused)StopEvents();
      else if(configuration!=null&&configuration.enabled&&!authFailed){
        post(new {cloudWake=true});
        StartEvents();
      }
    }
    void Activate(PlanFiles.SyncState state){
      StopEvents();
      configuration=state;
      authFailed=false;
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
          Activate(files.Configure(cmd.enabled,cmd.url,cmd.token,cmd.action=="clear"));
          return true;
        case "snapshot":return files.Snapshot(false);
        case "finish":{
          bool saved=files.Finish(cmd.result,false);
          if(saved&&cmd.result.error==null&&cmd.result.rev!=null){
            string hash=PlanFiles.Revision(cmd.result.plan);
            if(hash!=cmd.result.revision)PulledHash=hash;
          }
          return new {saved,error=saved?cmd.result.error:null,revision=cmd.result.revision};
        }
        case "test":
          var url=PlanFiles.Endpoint(cmd.url);
          string token=cmd.token;
          if(String.IsNullOrEmpty(token)){
            var credentials=files.State();
            if(credentials.serverUrl!=url)throw new InvalidDataException();
            token=credentials.Secret();
          }
          using(var req=Request(url,"plan",token))
          using(var response=await http.SendAsync(req,session.Token))return (int)response.StatusCode;
        case "plan":
          var stop=session.Token;
          var state=files.State();
          if(!state.enabled||cmd.generation!=state.generation)throw new InvalidOperationException();
          using(var req=Request(state.serverUrl,"plan",state.Secret(),cmd.body)){
            if(cmd.match!=null)req.Headers.IfMatch.Add(EntityTagHeaderValue.Parse(cmd.match));
            if(cmd.none!=null)req.Headers.IfNoneMatch.Add(cmd.none=="*"?EntityTagHeaderValue.Any:EntityTagHeaderValue.Parse(cmd.none));
            using(var response=await http.SendAsync(req,stop)){
              stop.ThrowIfCancellationRequested();
              if(Rejected(response,stop))return new {status=(int)response.StatusCode};
              return new {status=(int)response.StatusCode,rev=response.Headers.ETag==null?null:response.Headers.ETag.ToString(),
                text=PlanFiles.Utf8.GetString(await response.Content.ReadAsByteArrayAsync())};
            }
          }
        default:throw new InvalidOperationException();
      }
    }
    internal async void Receive(string json) {
      Command cmd;
      try{cmd=PlanFiles.Json().Deserialize<Command>(json);}
      catch{return;}
      try{
        var value=await Handle(cmd);
        post(new {cloudReply=cmd.id,value});
      }catch{post(new {cloudReply=cmd.id,error=true});}
    }
    sealed class Ticket {public string ticket {get;set;}}
    sealed class Update {public string rev {get;set;}}
    bool Rejected(HttpResponseMessage response,CancellationToken stop){
      if(stop.IsCancellationRequested)return true;
      if(response.StatusCode!=HttpStatusCode.Unauthorized&&response.StatusCode!=HttpStatusCode.Forbidden)return false;
      authFailed=true;
      StopEvents();
      post(new {cloudUnauthorized=true});
      return true;
    }
    async void Listen(PlanFiles.SyncState state,CancellationToken stop){
      int delay=1000;
      var jitter=new Random();
      while(!stop.IsCancellationRequested){
        try{
          string ticket;
          using(var issue=Request(state.serverUrl,"events",state.Secret())){
            issue.Headers.Accept.ParseAdd("application/json");
            using(var res=await http.SendAsync(issue,stop)){
              if(Rejected(res,stop))return;
              res.EnsureSuccessStatusCode();
              ticket=PlanFiles.Json().Deserialize<Ticket>(await res.Content.ReadAsStringAsync()).ticket;
              if(String.IsNullOrEmpty(ticket))throw new InvalidDataException();
            }
          }
          using(var req=Request(state.serverUrl,"events?ticket="+Uri.EscapeDataString(ticket),null)){
            req.Headers.Accept.ParseAdd("text/event-stream");
            using(var res=await http.SendAsync(req,HttpCompletionOption.ResponseHeadersRead,stop))
            using(var watchdog=CancellationTokenSource.CreateLinkedTokenSource(stop))
            using(watchdog.Token.Register(res.Dispose)){
              if(Rejected(res,stop))return;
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
    readonly CloudHost cloud;
    readonly WebView2 web=new WebView2();
    readonly PlanStore storage=new PlanStore();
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
    internal PlannerWindow(){
      Text="Meridian · 我的时间表";
      BackColor=Color.FromArgb(255,253,246);
      StartPosition=FormStartPosition.CenterScreen;
      Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
      AutoScaleMode=AutoScaleMode.Dpi;
      AutoScaleDimensions=new SizeF(96,96);
      MinimumSize=new Size(830,590);
      var room=Screen.PrimaryScreen.WorkingArea;
      using(var graphics=Graphics.FromHwnd(IntPtr.Zero)){
        var scale=graphics.DpiX/96f;
        Size=new Size(Math.Min((int)(1440*scale),room.Width*95/100),Math.Min((int)(940*scale),room.Height*94/100));
        if(room.Width<1520*scale||room.Height<980*scale)WindowState=FormWindowState.Maximized;
      }
      web.Dock=DockStyle.Fill;
      web.DefaultBackgroundColor=BackColor;
      Controls.Add(web);
#if VERIFY
      Opacity=0;ShowInTaskbar=false;
      minimizeTimer.Interval=350; // Exercise idle suspension in the isolated WebView test.
#endif
      cloud=new CloudHost(value=>{
        if(loaded&&!closing&&!web.IsDisposed)web.CoreWebView2.PostWebMessageAsJson(PlanFiles.Json().Serialize(value));
      });
      Shown+=Start;
      FormClosing+=BeforeClose;
      watcher.Changed+=PlanChanged;
      watcher.Created+=PlanChanged;
      watcher.Renamed+=PlanChanged;
      watcher.Error+=delegate{Interlocked.Exchange(ref dirty,1);};
      watcher.EnableRaisingEvents=true;
      // Establish the baseline before navigation. Keep notifications that
      // arrive while WebView is loading, even after its initial plan read.
      try{lastWrite=File.GetLastWriteTimeUtc(Path.Combine(Program.Folder,"plan.json"));}
      catch(IOException){Interlocked.Exchange(ref dirty,1);}
      catch(UnauthorizedAccessException){Interlocked.Exchange(ref dirty,1);}
      syncTimer.Tick+=CheckPlan;
      FormClosed+=delegate{cloud.Dispose();syncTimer.Dispose();minimizeTimer.Dispose();watcher.Dispose();};
      minimizeTimer.Tick+=delegate{
        minimizeTimer.Stop();
        if(WindowState==FormWindowState.Minimized)cloud.PauseEvents(true);
      };
      Resize+=delegate{
        SendWindowState();
        if(WindowState==FormWindowState.Minimized)minimizeTimer.Start();
        else{minimizeTimer.Stop();cloud.PauseEvents(false);}
      };
    }
    void PlanChanged(object sender,FileSystemEventArgs e){Interlocked.Exchange(ref dirty,1);}
    void CheckPlan(object sender,EventArgs args){
      if(!loaded||closing||web.IsDisposed||web.CoreWebView2==null)return;
      try {
        // Coalesce replace/write notifications. Also catch missed events on resume.
        bool notified=Interlocked.Exchange(ref dirty,0)!=0;
        if(!notified && ++idleTicks<15)return;
        idleTicks=0;
        DateTime stamp=File.GetLastWriteTimeUtc(Path.Combine(Program.Folder,"plan.json"));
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
      string command=e.TryGetWebMessageAsString();
      if(closing||IsDisposed)return;
      BeginInvoke((Action)delegate{
        if(closing||IsDisposed)return;
        if(command.StartsWith("cloud:")){cloud.Receive(command.Substring(6));return;}
        switch(command){
          case "minimize":WindowState=FormWindowState.Minimized;break;
          case "maximize":WindowState=WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;break;
          case "close":Close();break;
        }
      });
    }
    async void Start(object sender,EventArgs args){
      try {
        CoreWebView2Environment.SetLoaderDllFolderPath(Program.Lib);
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
        view.NavigationStarting+=(o,e)=>{ if(loaded || !(e.Uri=="about:blank" || e.Uri.StartsWith("data:text/html", StringComparison.OrdinalIgnoreCase))) e.Cancel=true; };
        view.DownloadStarting+=SaveBackup;
        view.AddHostObjectToScript("planStore",storage);
        view.NavigationCompleted+=PageReady;
        string html=Encoding.UTF8.GetString(Program.Resource("planner.html")).Replace("<script>","<script>window.__SHIYU_DESKTOP__=true;\n");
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
            dlg.FileName="Meridian备份-"+DateTime.Now.ToString("yyyyMMdd-HHmm")+".json";
            if(dlg.ShowDialog(this)==DialogResult.OK)e.ResultFilePath=dlg.FileName;
            else e.Cancel=true;
          }
        }finally{wait.Complete();}
      });
#endif
    }
    async void PageReady(object sender,CoreWebView2NavigationCompletedEventArgs args){
      try {
        if(!args.IsSuccess)throw new Exception(args.WebErrorStatus.ToString());
        loaded=true;
        syncTimer.Start();
        cloud.Start();
        SendWindowState();
        var state=await web.ExecuteScriptAsync("document.querySelectorAll('.column').length");
        if(state!="7" && state!="3")throw new InvalidOperationException("日历载入失败。");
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
          const drafting=editor.open||manager.open||document.querySelector('#quickForm input')?.value.trim();
          return saveFailure?'error':drafting?'editing':'ok';})()");
        if(IsDisposed||Disposing)return;
        if(state!="\"ok\"") {
          string message=state=="\"editing\""?"有正在编辑的事项。确定要放弃这次编辑并退出吗？":"可能有数据未能保存。建议先在设置中导出备份。仍要退出吗？";
          if(MessageBox.Show(this,message,"Meridian",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        }
      }catch{ }
      finally{checkingClose=false;}
      if(IsDisposed||Disposing)return;
      closing=true;
      BeginInvoke((Action)Close);
    }
  }
}
