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
