using System;
using System.IO;
using System.Threading.Tasks;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
namespace Shiyu{
  static class SmokeTests {
    static void CheckProfilePublication(){
      // A normal profile fits here but a full GUID quarantine suffix exceeds
      // the .NET Framework path limit, as it can in nested worktree test runs.
      string root=Path.Combine(Program.Folder,"publication").PadRight(144,'x');
      var files=new PlanFiles(root);
      const string url="http://127.0.0.1:1",plan="{\"version\":1,\"tasks\":[]}";
      string id=Guid.NewGuid().ToString("D"),token="ms_"+new string('A',43);
      var parent=Directory.CreateDirectory(Path.Combine(root,"profiles")).FullName;
      string key=PlanFiles.Revision(PlanFiles.Json().Serialize(new[]{url,id}));
      string folder=Path.Combine(parent,key),source=Path.Combine(root,"plan.json");
      File.WriteAllText(source,plan);
      string copyHash=PlanFiles.Revision(plan);
      // A failed rename must leave the original root usable for a retry.
      File.WriteAllText(folder,"occupied");
      try{
        files.Enter(url,id,"Account",token,copyHash,"");
        throw new Exception("Replaced a non-profile target");
      }catch(IOException){}
      if(File.ReadAllText(folder)!="occupied"||files.ReadLocked()!=plan||Directory.GetDirectories(parent).Length!=0)
        throw new Exception("Publication failure left a partial profile");
      File.Delete(folder);
      using(var moved=new System.Threading.ManualResetEventSlim())
      using(var watcher=new FileSystemWatcher(parent){NotifyFilter=NotifyFilters.DirectoryName}){
        watcher.Renamed+=(sender,e)=>{
          if(e.Name==key&&e.OldName.StartsWith(".pending-")&&File.Exists(Path.Combine(folder,"sync-state.json"))&&
            File.Exists(Path.Combine(folder,"plan.json")))moved.Set();
        };
        watcher.EnableRaisingEvents=true;
        files.Enter(url,id,"Account",token,copyHash,"");
        if(!moved.Wait(2000))throw new Exception("Profile not published in a single directory rename");
      }
      var account=new PlanFiles(root);
      if(!account.Account||account.State().enabled||account.ReadLocked()!=plan)throw new Exception("Invalid first publication");
      var validated=account.TargetPlan(null,null);
      File.WriteAllText(source,"{");
      try{
        account.Leave(validated);
        throw new Exception("Accepted a target changed after validation");
      }catch(InvalidDataException){}
      if(account.State().needsLogin||new PlanFiles(root).Epoch!=account.Epoch)throw new Exception("Stale switch lost the current account");
      File.WriteAllText(source,plan);
      File.WriteAllText(Path.Combine(folder,"sync-state.json"),"{");
      File.WriteAllText(Path.Combine(folder,"sync-base.json"),"[");
      account.Leave(plan);
      new PlanFiles(root).Enter(url,id,"Account",token,null,plan);
      var saved=Directory.GetFiles(folder,"*.corrupt");
      if(saved.Length!=2||!Array.Exists(saved,p=>File.ReadAllText(p)=="{")||!Array.Exists(saved,p=>File.ReadAllText(p)=="[")||
         new PlanFiles(root).ReadLocked()!=plan)throw new Exception("Long-path quarantine lost data");
    }
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window,int message,IntPtr w,IntPtr l);
    static void CheckClosing(PlannerWindow form){
      var first=new FormClosingEventArgs(CloseReason.UserClosing,false);
      var second=new FormClosingEventArgs(CloseReason.UserClosing,false);
      if(!form.BeginCloseCheck(first)||!first.Cancel||form.BeginCloseCheck(second)||!second.Cancel)
        throw new Exception("Repeated user close entered the draft check twice");
      foreach(var reason in new[]{CloseReason.WindowsShutDown,CloseReason.TaskManagerClosing}){
        var system=new FormClosingEventArgs(reason,false);
        if(form.BeginCloseCheck(system)||system.Cancel)throw new Exception("System close blocked: "+reason);
      }
    }
    static async Task CheckAppIcons(WebView2 web,PlanStore storage,bool restart){
      var form=(PlannerWindow)web.FindForm();
      if(restart){
        if(form.CurrentAppIcon!="sunbeam")throw new Exception("App icon did not persist across restart: "+form.CurrentAppIcon);
        var restored=await web.ExecuteScriptAsync("window.__MERIDIAN_ICON__==='sunbeam'&&document.documentElement.dataset.appIcon==='sunbeam'");
        if(restored!="true")throw new Exception("WebView did not restore appIcon: "+restored);
        string corruptDir=Path.Combine(Program.Folder,"icon-corrupt");
        Directory.CreateDirectory(corruptDir);
        File.WriteAllText(Path.Combine(corruptDir,"app-icon.json"),"{\"icon\":\"../evil\"}");
        if(PlanFiles.ReadAppIcon(corruptDir)!="sundial")throw new Exception("Invalid app-icon.json did not fall back");
        File.WriteAllText(Path.Combine(corruptDir,"app-icon.json"),"{broken");
        if(PlanFiles.ReadAppIcon(corruptDir)!="sundial")throw new Exception("Corrupt app-icon.json did not fall back");
        return;
      }
      foreach(var id in PlanFiles.AppIcons){
        using(var small=PlannerWindow.LoadEmbeddedIcon(id,SystemInformation.SmallIconSize))
        using(var big=PlannerWindow.LoadEmbeddedIcon(id,SystemInformation.IconSize)){
          if(small.Handle==IntPtr.Zero||big.Handle==IntPtr.Zero)throw new Exception("Embedded icon handle invalid: "+id);
        }
        form.ApplyAppIcon(id,false);
        if(form.CurrentAppIcon!=id||form.Icon==null||form.Icon.Handle==IntPtr.Zero)
          throw new Exception("ApplyAppIcon failed for "+id);
      }
      form.ApplyAppIcon("not-a-valid-icon",false);
      if(form.CurrentAppIcon!="sundial")throw new Exception("Invalid icon did not fall back to sundial");
      // Exercise Dispose(bool) icon cleanup after base.Dispose(bool).
      using(var probeWin=new PlannerWindow()){
        probeWin.ApplyAppIcon("washi",false);
        if(probeWin.CurrentAppIcon!="washi")throw new Exception("Probe window icon apply failed");
      }
      // Isolated shortcut & random exclusive temp file test (never touches user Desktop or Start Menu).
      string iso=Path.Combine(Program.Folder,"shortcut-iso");
      Directory.CreateDirectory(iso);
      string sentinelIcoWriting=Path.Combine(iso,"app-icon.ico.writing");
      string sentinelJsonWriting=Path.Combine(Program.Folder,"app-icon.json.writing");
      File.WriteAllText(sentinelIcoWriting,"keep-ico");
      File.WriteAllText(sentinelJsonWriting,"keep-json");
      string targetExe=Path.Combine(iso,"Meridian.exe"), otherExe=Path.Combine(iso,"Other.exe");
      File.WriteAllBytes(targetExe,new byte[0]);
      File.WriteAllBytes(otherExe,new byte[0]);
      string matchLnk=Path.Combine(iso,"Meridian.lnk"), otherLnk=Path.Combine(iso,"Other.lnk");
      Type shellType=Type.GetTypeFromProgID("WScript.Shell");
      if(shellType!=null){
        object shell=Activator.CreateInstance(shellType);
        try{
          Action<string,string,string> makeLnk=(lnk,target,iconLoc)=>{
            object sc=shellType.InvokeMember("CreateShortcut",System.Reflection.BindingFlags.InvokeMethod,null,shell,new object[]{lnk});
            try{
              sc.GetType().InvokeMember("TargetPath",System.Reflection.BindingFlags.SetProperty,null,sc,new object[]{target});
              sc.GetType().InvokeMember("IconLocation",System.Reflection.BindingFlags.SetProperty,null,sc,new object[]{iconLoc});
              sc.GetType().InvokeMember("Save",System.Reflection.BindingFlags.InvokeMethod,null,sc,null);
            }finally{Marshal.FinalReleaseComObject(sc);}
          };
          Func<string,string> readIcon=lnk=>{
            object sc=shellType.InvokeMember("CreateShortcut",System.Reflection.BindingFlags.InvokeMethod,null,shell,new object[]{lnk});
            try{return sc.GetType().InvokeMember("IconLocation",System.Reflection.BindingFlags.GetProperty,null,sc,null) as string;}
            finally{Marshal.FinalReleaseComObject(sc);}
          };
          makeLnk(matchLnk,targetExe,targetExe+",0");
          makeLnk(otherLnk,otherExe,otherExe+",0");
          int count=PlannerWindow.UpdateShortcutsInFolders("linen",iso,targetExe,new[]{matchLnk,otherLnk},false);
          string expectedIco=Path.Combine(iso,"app-icon.ico");
          if(count!=1||!File.Exists(expectedIco)||readIcon(matchLnk)!=expectedIco+",0"||readIcon(otherLnk)!=otherExe+",0")
            throw new Exception("Isolated shortcut update mismatch: count="+count);
        }finally{Marshal.FinalReleaseComObject(shell);}
      }
      if(File.ReadAllText(sentinelIcoWriting)!="keep-ico"||Directory.GetFiles(iso,"*.tmp").Length!=0)
        throw new Exception("Shortcut icon write touched fixed .writing file or leaked .tmp");
      string planBefore=storage.Read();
      var uiOk=await web.ExecuteScriptAsync(@"(()=>{
        openSettings();
        $('[data-app-icon=""sunbeam""]').click();
        const ok=document.documentElement.dataset.appIcon==='sunbeam'&&
          $('#brandIcon').src===AppIcons.dataUri('sunbeam')&&
          $('#appFavicon').href===AppIcons.dataUri('sunbeam')&&
          $('[data-app-icon=""sunbeam""]').getAttribute('aria-pressed')==='true';
        $('#settings').close();
        return ok;
      })()");
      if(uiOk!="true")throw new Exception("Desktop UI icon switch failed: "+uiOk);
      for(int i=0;i<30&&form.CurrentAppIcon!="sunbeam";i++)await Task.Delay(40);
      if(form.CurrentAppIcon!="sunbeam"||storage.files.AppIconPreference()!="sunbeam")
        throw new Exception("Host did not apply/persist sunbeam icon");
      if(File.ReadAllText(sentinelJsonWriting)!="keep-json"||Directory.GetFiles(Program.Folder,"app-icon.json.*.tmp").Length!=0)
        throw new Exception("app-icon.json write touched fixed .writing file or leaked .tmp");
      await web.ExecuteScriptAsync("window.badIconErr='';DesktopAI.ui('setAppIcon',{icon:'evil'}).then(()=>badIconErr='unexpected',e=>badIconErr=e.code)");
      for(int i=0;i<30&&await web.ExecuteScriptAsync("window.badIconErr")=="\"\"";i++)await Task.Delay(40);
      if(await web.ExecuteScriptAsync("window.badIconErr")!="\"invalid_request\"")
        throw new Exception("Invalid icon IPC was not rejected");
      // Verify desktop UI rolls back and displays an error when host setAppIcon fails.
      await web.ExecuteScriptAsync(@"window.rollbackOk=null;(async()=>{
        openSettings();
        const orig=DesktopAI.ui;
        DesktopAI.ui=()=>Promise.reject(Object.assign(Error(),{code:'storage'}));
        try{
          const ok=await setAppIcon('washi');
          window.rollbackOk=!ok &&
            document.documentElement.dataset.appIcon==='sunbeam' &&
            window.__MERIDIAN_ICON__==='sunbeam' &&
            $('#brandIcon').src===AppIcons.dataUri('sunbeam') &&
            $('#appFavicon').href===AppIcons.dataUri('sunbeam') &&
            $('[data-app-icon=""sunbeam""]').getAttribute('aria-pressed')==='true' &&
            $('[data-app-icon=""washi""]').getAttribute('aria-pressed')==='false' &&
            $('#appIconError').textContent.includes('切换应用图标失败');
        }finally{DesktopAI.ui=orig;$('#settings').close();}
      })()");
      for(int i=0;i<30&&await web.ExecuteScriptAsync("window.rollbackOk")=="null";i++)await Task.Delay(40);
      if(await web.ExecuteScriptAsync("window.rollbackOk")!="true")
        throw new Exception("Desktop UI did not roll back icon on host failure");
      if(form.CurrentAppIcon!="sunbeam"||storage.Read()!=planBefore)
        throw new Exception("Icon switch unexpectedly modified plan.json or state");
    }
    static async Task CheckCalendar(WebView2 web){
      var protectedRows=await web.ExecuteScriptAsync(@"(()=>{
        openSettings({expandAcademic:true});
        const external=AcademicWeeks.resolveCalendar(data);
        external.terms.shift();
        const text=JSON.stringify({...data,academicCalendar:external});
        nativeStore.Write(text);
        syncDesktop();
        const unchanged=AcademicWeeks.resolveCalendar(data).terms.length===external.terms.length+1;
        $('#academicList [data-remove-term=""1""]').click();
        $('#settings').close();
        return unchanged && nativeStore.Read()===text;
      })()");
      if(protectedRows!="true")throw new Exception("Settings did not protect calendar rows: "+protectedRows);
      for(int i=0;i<30;i++){
        if(await web.ExecuteScriptAsync("data.academicCalendar?.terms[0].name===AcademicWeeks.defaultTerms()[1].name")=="true")break;
        await Task.Delay(50);
      }
      var merged=await web.ExecuteScriptAsync(@"(()=>{
        if(data.academicCalendar?.terms[0].name!==AcademicWeeks.defaultTerms()[1].name)return false;
        openSettings({expandAcademic:true});
        const external=AcademicWeeks.resolveCalendar(data);
        external.terms.shift();
        nativeStore.Write(JSON.stringify({...data,academicCalendar:external}));
        $('[data-appearance=clear]').click();
        const safe=!$('#academicList [data-remove-term]') && data.theme==='clear' &&
          data.academicCalendar.terms[0].name===external.terms[0].name;
        $('#settings').close();
        return safe;
      })()");
      if(merged!="true")throw new Exception("Calendar rows stale after closing settings or merging a preference");
    }
    static async Task CheckWindow(WebView2 web) {
      var form=web.FindForm();
      form.WindowState=FormWindowState.Normal;
      await Task.Delay(120);
      var top=form.PointToScreen(Point.Empty);
      var frame=top.X-form.Left;
      if(top.Y-form.Top>frame+2 || !web.CoreWebView2.Settings.IsNonClientRegionSupportEnabled)
        throw new Exception("Unexpected caption "+top+" "+form.Bounds);
      var lParam=new IntPtr(((form.Top+form.Height/2)<<16)|((form.Left+1)&65535));
      if(SendMessage(form.Handle,0x84,IntPtr.Zero,lParam).ToInt32()!=10)
        throw new Exception("Left frame is not resizable, frame width "+frame);
      string controls=await web.ExecuteScriptAsync(@"getComputedStyle(document.querySelector('.bar')).webkitAppRegion==='drag' &&
        getComputedStyle(document.getElementById('newTask')).webkitAppRegion==='no-drag' &&
        document.querySelectorAll('[data-window]').length===3");
      if(controls!="true")throw new Exception("Window toolbar unavailable");
      foreach(var state in new[]{FormWindowState.Maximized, FormWindowState.Normal, FormWindowState.Minimized}){
        var command=state==FormWindowState.Minimized?"minimize":"maximize";
        await web.ExecuteScriptAsync("document.querySelector('[data-window="+command+"]').click()");
        for(int n=0;n<30 && form.WindowState!=state;n++)await Task.Delay(40);
        if(form.WindowState!=state)throw new Exception("Window command failed: "+state);
        if(state!=FormWindowState.Minimized){
          await Task.Delay(130);
          string icon=await web.ExecuteScriptAsync("document.getElementById('windowControls').classList.contains('maximized')");
          if((icon=="true")!=(state==FormWindowState.Maximized))throw new Exception("Window icon is out of sync");
        }
      }
      form.WindowState=FormWindowState.Normal;
    }
    internal static async Task Run(WebView2 web,PlanStore storage) {
      if(Environment.GetCommandLineArgs()[2]=="ai"){
        await AiHostTests.Run(web,storage.files);
        return;
      }
      if(Environment.GetCommandLineArgs()[2]=="v2-e2e"){
        await SyncTests.CrossDevice((PlannerWindow)web.FindForm());
        return;
      }
      if(Environment.GetCommandLineArgs()[2]=="auth"){
        await SyncTests.Auth((PlannerWindow)web.FindForm());
        return;
      }
      if(Environment.GetCommandLineArgs()[2]=="cloud"){
        await SyncTests.Cloud(web);
        return;
      }
      if(Environment.GetCommandLineArgs()[2]=="sync"){
        await SyncTests.Run(web);
        return;
      }
      var appearance=await web.ExecuteScriptAsync("document.documentElement.dataset.theme==='paper' && data.theme==='paper'");
      if(appearance!="true")throw new Exception("Paper appearance was not selected");
      if(Environment.GetCommandLineArgs()[2]=="restart"){
        var hasData=await web.ExecuteScriptAsync(@"data.tasks[0].title==='重启测试' && data.tasks[0].location==='图书馆' &&
          document.getElementById('inbox').innerText.includes('重启测试') &&
          document.querySelector('.group.c3').innerText.includes('旧日程') &&
          !document.getElementById('inbox').innerText.includes('羽毛球') &&
          document.querySelectorAll('.event .highlight-frame').length===1 &&
          data.tasks[0].deadline===columnPoint(weekDay,630) &&
          data.sessions.length===2 && data.sessions[0].items[0].progress==='进度验证' &&
          document.querySelectorAll('.session-card').length===2 &&
          data.sessions.every(s=>s.items[0].taskId===data.tasks[0].id) &&
          document.querySelectorAll('.deadline-line').length===1 &&
          data.tasks.find(t=>t.title==='高等数学').starred===true &&
          !JSON.parse(nativeStore.Read()).tasks.some(t=>'sample' in t) &&
          data.tasks.length===5 &&
          document.documentElement.dataset.doneStyle==='check' &&
          document.querySelectorAll('.incomplete-stamp').length===1 &&
          document.querySelectorAll('.done-stamp').length===2 &&
          document.querySelector('.done-stamp').tagName.toLowerCase()==='svg' &&
          document.querySelectorAll('.done-stamp path').length===2 &&
          data.tasks.find(t=>t.title==='羽毛球').incomplete===true");
        if(hasData!="true")throw new Exception("Saved state failed to load after restart");
        await CheckAppIcons(web,storage,true);
        await CheckCalendar(web);
        CheckClosing((PlannerWindow)web.FindForm());
        File.WriteAllText(Program.Result,"PASS: native restart preserved location, deadline, highlights, outcomes, app icon and linked sessions");
        return;
      }
      AiHostTests.CheckLocal();
      CheckProfilePublication();
      string result=await web.ExecuteScriptAsync(@"(()=>{try {
        if(!nativeStore||saveFailure)return 'storage: '+saveFailure;
        if(data.tasks.length||document.querySelector('#clearSamples'))return 'expected empty planner';
        updateTask({...blank(),title:'本机验证'});
        if(saveFailure)return saveFailure;
        toggleDone(data.tasks[0].id);
        return data.tasks[0].done?'success':'check failed';
      }catch(e){return String(e)}})()");
      if(result!="\"success\"")throw new Exception(result);
      var fresh=new PlanStore();
      if(!fresh.Read().Contains("本机验证")||!File.Exists(Path.Combine(Program.Folder,"plan.previous.json"))) throw new Exception("No backup");
      var roundTrip=await web.ExecuteScriptAsync("validate(JSON.parse(nativeStore.Read())).tasks[0].done");
      if(roundTrip!="true")throw new Exception("Read failed");
      await web.ExecuteScriptAsync("download();");
      string export=Path.Combine(Program.Folder,"export.json");
      for(int n=0;n<40&&!File.Exists(export);n++)await Task.Delay(100);
      if(!File.Exists(export)|| !File.ReadAllText(export).Contains("本机验证"))throw new Exception("Export failed");
      await web.ExecuteScriptAsync(@"undo();undo();
        ['高等数学','整理实验数据','羽毛球'].forEach((title,i)=>{
          const start=180+120*i;
          const t=scheduled({...blank(),title,color:i},columnPoint(weekDay,start),columnPoint(weekDay,start+90));
          updateTask(withOutcome(t,i===2?'incomplete':'done'));
        });
        updateTask({...data.tasks.find(t=>t.title==='高等数学'),starred:true});
        updateTask(scheduled({...blank(),title:'旧日程'},'2001-01-01T09:00','2001-01-01T10:00'));
        document.getElementById('toast').hidden=true;");
      await Task.Delay(400);
      using(var fs=File.Create(Path.Combine(Path.GetDirectoryName(Program.Result),"desktop.png"))){
        await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,fs);
      }
      await web.ExecuteScriptAsync(@"updateTask({...blank(),title:'重启测试',location:'图书馆',deadline:columnPoint(weekDay,630)});
        change({...data,sessions:[
          {id:'timed-slot',title:'复习',start:columnPoint(weekDay,710),end:columnPoint(weekDay,815),items:[{taskId:data.tasks[0].id,progress:'进度验证'}]},
          {id:'day-slot',title:'',day:weekDay,items:[{taskId:data.tasks[0].id}]}
        ]});
        nativeStore.Write(JSON.stringify({...data,tasks:data.tasks.map((t,i)=>({...t,sample:i>0}))}));");
      await CheckAppIcons(web,storage,false);
      await CheckWindow(web);
      File.WriteAllText(Program.Result,"PASS: native save, backup and export, app icon switching, integrated caption, sizing frame, maximize, restore and minimize");
    }
  }
}
