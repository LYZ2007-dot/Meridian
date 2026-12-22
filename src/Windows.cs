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
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Meridian")]
[assembly: AssemblyProduct("Meridian · 个人时间表")]
[assembly: AssemblyVersion("1.8.0.0")]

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
    public string Read(){return files.Read();}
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
  internal sealed class PlannerWindow:Form {
    readonly WebView2 web=new WebView2();
    readonly PlanStore storage=new PlanStore();
    readonly FileSystemWatcher watcher=new FileSystemWatcher(Program.Folder,"plan.json");
    readonly System.Windows.Forms.Timer syncTimer=new System.Windows.Forms.Timer{Interval=180};
    int dirty=1, idleTicks;
    DateTime lastWrite;
    bool loaded, closing;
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
#endif
      Shown+=Start;
      FormClosing+=BeforeClose;
      watcher.Changed+=PlanChanged;
      watcher.Created+=PlanChanged;
      watcher.Renamed+=PlanChanged;
      watcher.Error+=delegate{Interlocked.Exchange(ref dirty,1);};
      watcher.EnableRaisingEvents=true;
      syncTimer.Tick+=CheckPlan;
      FormClosed+=delegate{syncTimer.Dispose();watcher.Dispose();};
      Resize+=delegate{SendWindowState();};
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
        web.CoreWebView2.PostWebMessageAsJson("{\"planChanged\":true}");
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
    async void BeforeClose(object sender,FormClosingEventArgs args){
      if(!loaded||closing||web.CoreWebView2==null)return;
      args.Cancel=true;
      try {
        var state=await web.ExecuteScriptAsync(@"(()=>{const q=document.querySelector('#quickForm input');
          if(q && q.value.trim())q.form.requestSubmit();
          const drafting=editor.open||manager.open||document.querySelector('#quickForm input')?.value.trim();
          return saveFailure?'error':drafting?'editing':'ok';})()");
        if(state!="\"ok\"") {
          string message=state=="\"editing\""?"有正在编辑的事项。确定要放弃这次编辑并退出吗？":"可能有数据未能保存。建议先在设置中导出备份。仍要退出吗？";
          if(MessageBox.Show(this,message,"Meridian",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        }
      }catch{ }
      closing=true;
      BeginInvoke((Action)Close);
    }
  }
}
