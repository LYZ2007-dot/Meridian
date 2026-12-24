using System;
using System.IO;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.WinForms;

namespace Shiyu {
  // Test-only handshake with mcp-desktop.cjs. All JS is fixed, compiled
  // into verify.exe only. No script comes from a marker file or from MCP.
  static class SyncTests {
    static void Signal(string name) {File.WriteAllText(Path.Combine(Program.Folder,name),"ok");}
    static async Task Expect(WebView2 web,string code,string message) {
      for(int i=0;i<120;i++) {
        if(await web.ExecuteScriptAsync(code)=="true")return;
        await Task.Delay(60);
      }
      throw new Exception(message);
    }
    static async Task WaitSignal(string name){
      for(int i=0;i<240;i++){
        if(File.Exists(Path.Combine(Program.Folder,name)))return;
        await Task.Delay(50);
      }
      throw new Exception("Missing test signal "+name);
    }
    internal static async Task Cloud(WebView2 web){
      int port=Int32.Parse(Environment.GetCommandLineArgs()[3]);
      if(System.Net.ServicePointManager.DefaultConnectionLimit<16)throw new Exception("Connection limit too low");
      await web.ExecuteScriptAsync("window.startupChanges=0;chrome.webview.addEventListener('message',e=>{if(e.data.planChanged)startupChanges++});openSettings()");
      await Expect(web,"cloudState.lastError==='InvalidState' && !$('#cloudClear').hidden","Damaged settings cannot be cleared");
      Signal("disabled");
      await WaitSignal("test");
      await Expect(web,"startupChanges===0","Unchanged plan incorrectly triggered a startup refresh");
      await web.ExecuteScriptAsync("$('#cloudUrl').value='http://127.0.0.1:"+port+"';$('#cloudToken').value='desktop-fixture-key';$('#cloudTest').click()");
      await Expect(web,"$('#cloudHint').textContent.includes('连接成功') && cloudState.lastError==='InvalidState'","Explicit credentials required a readable saved state");
      await web.ExecuteScriptAsync("$('#cloudClear').click()");
      await Expect(web,"!cloudState.enabled && !cloudState.lastError && $('#cloudClear').hidden","Damaged settings not cleared");
      // Simulate a short-lived external reader that did not share delete.
      var files=new PlanFiles(Program.Folder);
      using(var reader=new FileStream(Path.Combine(Program.Folder,"sync-state.json"),FileMode.Open,FileAccess.Read,FileShare.ReadWrite)){
        var release=Task.Run(()=>{System.Threading.Thread.Sleep(30);reader.Dispose();});
        files.Configure(false,null,null,true);
        await release;
      }
      if(files.State().enabled)throw new Exception("State replacement failed");
      await web.ExecuteScriptAsync("window.wakes=0;chrome.webview.addEventListener('message',e=>{if(e.data.cloudWake)wakes++});$('#cloudUrl').value='http://127.0.0.1:"+port+"';$('#cloudToken').value='incorrect-key'");
      await Task.Delay(650);
      Signal("tested");
      await WaitSignal("enable");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click()");
      await Expect(web,"cloudState.authFailed && cloudStatus==='密钥无效'","Unauthorized stream did not stop");
      Signal("rejected");
      await WaitSignal("retry");
      await Expect(web,"wakes===0","Unauthorized connection woke desktop");
      await web.ExecuteScriptAsync("$('#cloudToken').value='desktop-fixture-key';$('#cloudNow').click()");
      await Expect(web,"cloudStatus==='已同步' && $('#cloudToken').value==='' && cloudState.hasToken","Failed to bind");
      await web.ExecuteScriptAsync("$('#settings').close();updateTask({...data.tasks[0],title:'桌面自动推送'},'')");
      await Expect(web,"$('#inbox').innerText.includes('手机实时更新')","SSE did not refresh DOM");
      Signal("refreshed");
      await WaitSignal("rotate");
      await web.ExecuteScriptAsync("scheduleCloud(0)");
      await Expect(web,"cloudState.authFailed && !cloudBusy && cloudStatus==='密钥无效'","Plan rejection did not pause sync");
      await web.ExecuteScriptAsync("cloudMessage({cloudWake:true})");
      Signal("paused");
      await WaitSignal("reauth");
      await web.ExecuteScriptAsync("openSettings();$('#cloudNow').click()");
      await Expect(web,"!cloudState.authFailed && cloudStatus==='已同步'","Manual retry failed");
      await web.ExecuteScriptAsync("$('#settings').close()");
      Signal("resumed");
      await WaitSignal("minimize");
      var form=web.FindForm();
      form.WindowState=System.Windows.Forms.FormWindowState.Minimized;
      await WaitSignal("restore");
      form.WindowState=System.Windows.Forms.FormWindowState.Normal;
      await Expect(web,"data.tasks.some(t=>t.title==='最小化时更新')","Missed update across minimize");
      Signal("restored");
      await Expect(web,"$('#inbox').innerText.includes('MCP 联动')","MCP refresh failed");
      await Expect(web,"data.tasks.some(t=>t.title==='本机断网修改') && data.tasks.some(t=>t.title==='手机断网修改')","Offline merge failed");
      Signal("merged");
      await WaitSignal("draft");
      await web.ExecuteScriptAsync("openEditor(data.tasks[0]);$('#notes').value='未保存的草稿'");
      Signal("editing");
      await Expect(web,"cloudConflict?.code==='Conflict' && editor.open && $('#notes').value==='未保存的草稿' && !$('#cloudConflict')","Draft or conflict lost");
      await web.ExecuteScriptAsync("editor.close()");
      await Expect(web,"$('#cloudConflict')?.open && !!$('#cloudRemote')","Conflict choice missing");
      await web.ExecuteScriptAsync("$('#cloudBackup').click()");
      await WaitSignal("export.json");
      Signal("protected");
      await WaitSignal("resolve");
      await web.ExecuteScriptAsync("$('#cloudRemote').click()");
      await Expect(web,"cloudStatus==='已同步' && data.tasks.some(t=>t.title==='冲突云端')","Choose remote failed");
      await web.ExecuteScriptAsync("openSettings();$('#cloudClear').click()");
      await Expect(web,"!cloudState.enabled && !cloudState.hasToken","Credential clear failed");
      Signal("cleared");
      await WaitSignal("rebind");
      await web.ExecuteScriptAsync("$('#cloudUrl').value='http://127.0.0.1:"+port+"';$('#cloudToken').value='desktop-fixture-key';$('#cloudTest').click()");
      await Expect(web,"$('#cloudHint').textContent.includes('连接成功') && !cloudState.enabled","Connection test failed");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click()");
      await Expect(web,"$('#cloudConflict')?.open && !!$('#cloudLocal')","First binding silently replaced a plan");
      await web.ExecuteScriptAsync("$('#cloudLocal').click()");
      await Expect(web,"cloudStatus==='已同步' && data.tasks.some(t=>t.title==='冲突云端')","Choose local failed");
      Signal("rebound");
      await Expect(web,"cloudConflict?.code==='Incompatible' && $('#cloudConflict')?.open && !$('#cloudLocal') && !$('#cloudRemote')","Unknown version not protected");
      Signal("passed");
    }
    internal static async Task Run(WebView2 web) {
      await Expect(web,"!saveFailure && data.tasks.length===1 && $('#inbox').innerText.includes('关闭时新增')","Offline task missing");
      Signal("ready");
      await Expect(web,"data.tasks.length===2 && $('#inbox').innerText.includes('实时新增')","No live refresh");
      await web.ExecuteScriptAsync(@"(()=>{
        const t=data.tasks.find(t=>t.title==='实时新增');
        document.querySelector('[data-done=""'+t.id+'""]').click();
        openEditor(data.tasks.find(t=>t.title==='关闭时新增'));
        $('#notes').value='本机草稿';
      })()");
      await Expect(web,"data.tasks.some(t=>t.done) && editor.open && $('#notes').value==='本机草稿'","Desktop interaction failed");
      Signal("editing");
      await Expect(web,"nativeStore.Read().includes('异地更新')","Concurrent change missing");
      await Task.Delay(500);
      await web.ExecuteScriptAsync("$('#editForm').requestSubmit()");
      await Expect(web,"!editor.open && data.tasks.some(t=>t.notes==='本机草稿' && t.location==='异地更新')","Independent fields failed to merge");
      await web.ExecuteScriptAsync("openEditor(data.tasks.find(t=>!t.done));$('#notes').value='冲突草稿'");
      Signal("conflict");
      await Expect(web,"nativeStore.Read().includes('外部笔记')","Conflicting write missing");
      await web.ExecuteScriptAsync("$('#editForm').requestSubmit()");
      await Expect(web,"editor.open && $('#notes').value==='冲突草稿' && $('#confirmBox').open && nativeStore.Read().includes('外部笔记')","Conflict silently lost");
      await web.ExecuteScriptAsync("$('#confirmBox .primary').click()");
      await Expect(web,"!editor.open && data.tasks.some(t=>t.notes==='外部笔记')","Dismissal did not pull latest data");
      Signal("marker_ready");
      await Expect(web,"(data.markers||[]).length===1 && data.markers[0].title==='MCP时间点' && data.markers[0].color==='#1f8a7d' && !!document.querySelector('.marker-line[data-marker-id]') && (document.querySelector('.marker-caption')?.innerText||'').includes('MCP时间点')","Live marker creation did not sync");
      Signal("marker_created");
      await Expect(web,"(data.markers||[]).length===1 && data.markers[0].title==='MCP时间点已改' && data.markers[0].color==='#c24782' && (document.querySelector('.marker-caption')?.innerText||'').includes('MCP时间点已改')","Live marker update did not sync");
      Signal("marker_updated");
      await Expect(web,"!(data.markers&&data.markers.length) && !document.querySelector('.marker-line')","Live marker deletion did not sync");
      Signal("passed");
    }
  }
}
