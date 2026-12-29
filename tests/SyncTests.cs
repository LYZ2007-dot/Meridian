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
      for(int i=0;i<180;i++) {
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
      await WaitSignal("withdraw");
      await Expect(web,"cloudBusy && data.tasks.length===1","Missing pending first GET");
      await web.ExecuteScriptAsync("change(initial())");
      Signal("withdrawn");
      await Expect(web,"!cloudBusy && cloudStatus==='已同步' && data.tasks.length===0","Stale draft returned after empty GET");
      Signal("emptyChecked");
      await WaitSignal("restoreDraft");
      await web.ExecuteScriptAsync("undo();scheduleCloud(0)");
      await Expect(web,"cloudStatus==='已同步' && data.tasks.length===1 && $('#cloudToken').value==='' && cloudState.hasToken","Failed to bind");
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
      Signal("bindingConflict");
      await Expect(web,"cloudState.needsLogin && !!cloudConflict && !$('#cloudConflict') && $('#cloudNow').textContent.includes('更新密钥')","Legacy conflict obscured authorization failure");
      await web.ExecuteScriptAsync("$('#cloudNow').click()");
      await Expect(web,"!$('#cloudConflict') && document.activeElement===$('#cloudToken') && $('#cloudHint').textContent.includes('新密钥')","Missing key repair prompt");
      Signal("keyPrompt");
      await WaitSignal("refreshKey");
      await web.ExecuteScriptAsync("$('#cloudToken').value='desktop-fixture-key';$('#cloudNow').click()");
      await Expect(web,"!cloudState.needsLogin && $('#cloudConflict')?.open && !!$('#cloudLocal')","Conflict was not rechecked after reconfiguration");
      await web.ExecuteScriptAsync("$('#cloudLocal').click()");
      await Expect(web,"cloudStatus==='已同步' && data.tasks.some(t=>t.title==='冲突云端')","Choose local failed");
      Signal("rebound");
      await Expect(web,"cloudConflict?.code==='Incompatible' && $('#cloudConflict')?.open && !$('#cloudLocal') && !$('#cloudRemote')","Unknown version not protected");
      Signal("passed");
    }
    static async Task<WebView2> Reloaded(PlannerWindow window,WebView2 old,string expected){
      for(int i=0;i<240;i++){
        var page=window.Page;
        if(page!=old&&!page.IsDisposed&&page.CoreWebView2!=null&&
          await page.ExecuteScriptAsync("!!document.querySelector('#cloudNotice')?.textContent && ("+expected+")")=="true"){
          await Expect(page,"undoLog.length===0 && !saveFailure","Stale undo or failed read");
          return page;
        }
        await Task.Delay(50);
      }
      throw new Exception("Profile did not reload: "+expected);
    }
    static async Task Login(WebView2 web,string name,int port,bool copy){
      await web.ExecuteScriptAsync("if(!$('#settings').open)openSettings();$('#accountUse').click();"+
        "$('#accountForm input').value='http://127.0.0.1:"+port+"';$('#accountForm').requestSubmit()");
      await Expect(web,"!!$('#accountForm [name=identifier]')","Login form");
      await web.ExecuteScriptAsync("$('#accountForm [name=identifier]').value='"+name+"';"+
        "$('#accountForm [name=password]').value='desktop test long password';$('#accountForm').requestSubmit()");
      await Expect(web,"!!$('[data-auth=copy]')","Candidate missing");
      if(copy){
        await web.ExecuteScriptAsync(@"window.confirm=text=>{window.checkedCopy=text.includes('DeskTwo')&&text.includes('1 条事项')&&text.includes('摘要');return false};
          $('[data-auth=copy]').click()");
        await Expect(web,"window.checkedCopy&&!$('#accountDialog').inert","Copy summary missing or invalid");
        await web.ExecuteScriptAsync("window.confirm=()=>true;$('[data-auth=copy]').click()");
      }else await web.ExecuteScriptAsync("$('#accountForm').requestSubmit()");
    }
    static async Task<string> BeginRegistration(WebView2 web,int port,StreamReader input,int offlineTasks){
      await web.ExecuteScriptAsync("openSettings()");
      await Expect(web,"cloudState.authMode==='none' && !cloudState.enabled && data.tasks.length==="+offlineTasks,"Offline root");
      Signal("idle");
      await WaitSignal("register");
      string invite=await input.ReadLineAsync();
      if(!System.Text.RegularExpressions.Regex.IsMatch(invite??"",@"\Ami_[a-zA-Z0-9_-]{32}\z"))throw new Exception("Invite fixture unavailable");
      await web.ExecuteScriptAsync(@"window.leaked=false;chrome.webview.addEventListener('message',e=>{
        const text=JSON.stringify(e.data);
        if(/@example|ms_[\w-]{43}|mw_[\w-]{43}|encryptedToken|userId|profileKey|desktop test long password|mi_[\w-]{32}/.test(text))window.leaked=true;
      });
      $('#accountUse').click();$('#accountForm input').value='http://127.0.0.1:"+port+"';$('#accountForm').requestSubmit()");
      await Expect(web,"!!$('[data-auth=register]')","Health did not enable registration");
      return invite;
    }
    static async Task TestRecovery(WebView2 web,int port,StreamReader input){
      await web.ExecuteScriptAsync("cloudCall('login',{url:'http://127.0.0.1:"+port+"',payload:{identifier:'probe',password:'unused'}})"+
        ".then(r=>window.statusChecked=!r.ok&&r.httpStatus===503&&r.error==='invalid_response')");
      await Expect(web,"window.statusChecked","Accepted a mismatched HTTP status and error");
      string recovery=await input.ReadLineAsync();
      if(!System.Text.RegularExpressions.Regex.IsMatch(recovery??"",@"\Amr_[a-zA-Z0-9_-]{32}\z"))throw new Exception("Recovery fixture unavailable");
      await web.ExecuteScriptAsync(@"$('[data-auth=forgot]').click();
        $('#accountForm [name=email]').value='missing@example.test';$('[data-auth=send]').click()");
      await Expect(web,"$('#accountHint')?.textContent.includes('如该邮箱可用于找回')","Reset enumerated emails");
      await web.ExecuteScriptAsync(@"$('[data-auth=recovery]').click();
        $('#accountForm [name=identifier]').value='DeskReset';
        $('#accountForm [name=recoveryCode]').value='"+recovery+@"';
        $('#accountForm [name=newPassword]').value='updated long password';$('#accountForm').requestSubmit()");
      await Expect(web,"$('#recoveryDisplay')?.textContent.length===35 && !window.leaked","No replacement recovery code");
      await web.ExecuteScriptAsync("$('#accountForm input').click();$('#accountForm').requestSubmit()");
      await Expect(web,"!$('#recoveryDisplay') && !!$('[data-auth=register]')","Reset must not log in");
      await web.ExecuteScriptAsync(@"$('#accountForm [name=identifier]').value='DeskReset';
        $('#accountForm [name=password]').value='updated long password';$('#accountForm').requestSubmit()");
      await Expect(web,"!!$('[data-auth=copy]')","Reset password failed");
      await web.ExecuteScriptAsync("$('#accountDialog').close()");
      await Expect(web,"!$('#accountDialog') && !cloudReplies.size","Candidate cancellation failed");
      await web.ExecuteScriptAsync("$('#accountUse').click();$('#accountForm input').value='http://127.0.0.1:"+port+"';$('#accountForm').requestSubmit()");
      await Expect(web,"!!$('[data-auth=register]')","No registration after cancellation");
    }
    static async Task Register(WebView2 web,StreamReader input,string invite){
      await web.ExecuteScriptAsync(@"$('[data-auth=register]').click();
        $('#accountForm [name=username]').value='DeskOne';
        $('#accountForm [name=email]').value='one@example.test';
        $('#accountForm [name=inviteCode]').value='"+invite+"';$('[data-auth=send]').click()");
      await Expect(web,"$('[data-auth=send]').disabled","No code countdown");
      Signal("code");
      string code=await input.ReadLineAsync();
      if(!System.Text.RegularExpressions.Regex.IsMatch(code??"",@"\A[0-9]{6}\z"))throw new Exception("Missing test code");
      await web.ExecuteScriptAsync("$('#accountForm [name=code]').value='"+code+"';"+
        "$('#accountForm [name=password]').value='short';$('#accountForm').requestSubmit()");
      await Expect(web,@"$('#accountHint')?.textContent.includes('8–128') && document.activeElement===$('#accountHint') &&
        $('#accountForm [name=inviteCode]').value.length===35 && $('#accountForm [name=code]').value.length===6 &&
        $('#accountForm [name=password]').value==='short' && $('[data-auth=send]').disabled","Registration error lost focus or inputs");
      await web.ExecuteScriptAsync("$('#accountForm [name=password]').value='desktop test long password';$('#accountForm').requestSubmit()");
      await Expect(web,"$('#recoveryDisplay')?.textContent.length===35 && !window.leaked","Recovery missing or private data leaked");
      await web.ExecuteScriptAsync("$('#accountForm').requestSubmit()");
      await Expect(web,"!!$('#recoveryDisplay') && !cloudState.enabled","Skipped recovery acknowledgement");
      await web.ExecuteScriptAsync("$('#accountForm input').click();$('#accountForm').requestSubmit()");
      await Expect(web,"!$('#recoveryDisplay') && !document.body.innerText.includes('mr_') && !!$('[data-auth=copy]')","Recovery was retained");
    }
    static async Task Collaborate(PlannerWindow window,int port){
      var web=window.Page;
      await Login(web,"DeskOne",port,false);
      web=await Reloaded(window,web,"cloudState.username==='DeskOne' && !cloudState.enabled && !data.tasks.length");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click();$('#settings').close()");
      await Expect(web,"cloudRealtime && !cloudBusy && data.tasks.length===3 && cloudStatus==='已同步'","No shared account baseline");
      await web.ExecuteScriptAsync(@"$('[data-main-view=month]').click();$('[data-month-add]').click();
        $('.mv-goal-editor [name=title]').value='完成电路实验';
        $('.mv-goal-editor [name=month]').value='2030-05';$('[data-month-save]').click()");
      await Expect(web,"data.monthlyGoals.length===1 && !!$('[data-month-plan]') && !hasViewDraft()","Goal creation failed");
      await web.ExecuteScriptAsync(@"$('[data-month-plan]').click();$('.mv-dialog[open] [name=day]').value='2030-05-21';
        $('.mv-dialog[open] form').requestSubmit()");
      await Expect(web,@"data.sessions?.some(s=>s.day==='2030-05-21' && byId(s.items[0].taskId).title==='完成电路实验')
        && !hasViewDraft()","Date-only copy missing");
      await web.ExecuteScriptAsync("$('[data-main-view=memos]').click()");
      Signal("planned");
      await WaitSignal("linked");
      await Expect(web,@"!cloudBusy && data.memos.length===2 && data.memos.some(m=>m.refs.length===1) &&
        $$('.memo-card').length===2 && $('#memoCards').innerText.includes('今天焊好一根线')","Missing linked phone cards");
      await web.ExecuteScriptAsync(@"window.cardId=data.memos.find(m=>m.refs.length).id;
        window.card=()=>data.memos.find(m=>m.id===cardId);
        window.row=()=>$('.memo-card[data-memo-id=""'+cardId+'""]');
        $('[data-memo-notes]',row()).click();$('[data-memo-write]',row()).click();
        $('.mv-dialog[open] textarea').value='电脑手写批注'");
      await Expect(web,"hasViewDraft() && !canSwitchProfile()","Unguarded annotation draft");
      Signal("writing");
      await WaitSignal("submit");
      await web.ExecuteScriptAsync("$('[data-memo-save]').click()");
      await Expect(web,@"!cloudBusy && cloudStatus==='已同步' && !cloudConflict &&
        card().annotations.length===2 && new Set(card().annotations.map(a=>a.id)).size===2 &&
        card().annotations.some(a=>a.source==='ai' && a.text==='先歇一会儿') &&
        card().annotations.some(a=>a.source==='user' && a.text==='电脑手写批注') &&
        $('[data-memo-notes]',row()).innerText.includes('2')","Missing merged annotations");
      await web.ExecuteScriptAsync("if(!$('[data-memo-write]',row()))$('[data-memo-notes]',row()).click()");
      await Expect(web,"row().innerText.includes('电脑手写批注') && row().innerText.includes('先歇一会儿')","Hidden annotations");
      Signal("merged");
      await WaitSignal("editBody");
      await web.ExecuteScriptAsync(@"$('[data-memo-menu]',row()).click();$('[data-memo-edit]',row()).click();
        $('.mv-dialog[open] textarea').value='电脑改写正文';$('[data-memo-save]').click()");
      await Expect(web,"card().body==='电脑改写正文' && !hasViewDraft()","Desktop edit failed");
      Signal("edited");
      await WaitSignal("deleted");
      await Expect(web,"!card() && !row() && data.memos.length===1 && !cloudConflict","Deleted card reappeared");
      Signal("removed");
      await WaitSignal("leave");
      await web.ExecuteScriptAsync("openSettings();$('#accountExit').click();$('#accountForm').requestSubmit()");
      web=await Reloaded(window,web,"cloudState.authMode==='none' && !cloudState.enabled && !data.tasks.length && !data.monthlyGoals.length && !data.memos.length");
      Signal("isolated");
    }
    internal static async Task CrossDevice(PlannerWindow window){
      var args=Environment.GetCommandLineArgs();
      if(args[3]=="backup"){
        await Expect(window.Page,@"!readFailed && !saveFailure && DesktopSync.same(data,DesktopSync.parse(nativeStore.Read())) &&
          (data.tasks[0].id==='old' && data.memos.length===0 && data.monthlyGoals.length===0 ||
          Planner.planBytes(data)===2097152 && data.memos.length>4 && data.monthlyGoals.length===1)","Backup read failed");
        Signal("loaded");
        return;
      }
      int port=Int32.Parse(args[3]);
      if(args.Length==5 && args[4]=="collaborate"){
        await Collaborate(window,port);
        return;
      }
      var web=window.Page;
      using(var input=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8)){
        var invite=await BeginRegistration(web,port,input,0);
        await Register(web,input,invite);
      }
      await Expect(web,"$('#accountForm').innerText.includes('邮箱已验证')","Registration email not verified");
      // Cancel the registration candidate and exercise a fresh password login.
      await web.ExecuteScriptAsync("$('#accountDialog').close()");
      await Expect(web,"!$('#accountDialog') && !cloudReplies.size","Registration candidate not cancelled");
      await Login(web,"DeskOne",port,false);
      web=await Reloaded(window,web,"cloudState.username==='DeskOne' && !cloudState.enabled && !data.tasks.length");
      await web.ExecuteScriptAsync(@"window.wakes=0;
        chrome.webview.addEventListener('message',e=>{if(e.data.cloudWake)window.wakes++});
        $('#cloudEnabled').click();$('#settings').close()");
      await Expect(web,"window.wakes>0 && cloudStatus==='已同步' && !cloudBusy","Initial WS handshake");
      await web.ExecuteScriptAsync(@"openEditor(null,'2030-05-21T09:00','2030-05-21T09:30');
        $('#titleField').value='桌面日程';$('#editForm').requestSubmit()");
      await Expect(web,"!editor.open && $('#inbox').innerText.includes('桌面日程')","Desktop schedule missing");
      Signal("created");
      await WaitSignal("watch");
      await Expect(web,"!cloudBusy && !cloudPending && cloudStatus==='已同步'","Desktop upload pending");
      await web.ExecuteScriptAsync("window.wakes=0");
      Signal("watching");
      await Expect(web,@"window.wakes>0 && cloudRealtime && !cloudBusy && cloudStatus==='已同步' &&
        data.tasks.length===2 && $('#inbox').innerText.includes('手机日程') &&
        data.tasks.some(t=>t.title==='手机日程' && t.start==='2030-05-21T10:00')","Missing WS wake or mobile schedule");
      Signal("pushed");
    }
    internal static async Task Auth(PlannerWindow window){
      int port=Int32.Parse(Environment.GetCommandLineArgs()[3]);
      var web=window.Page;
      var input=new StreamReader(Console.OpenStandardInput(),PlanFiles.Utf8);
      var invite=await BeginRegistration(web,port,input,1);
      await TestRecovery(web,port,input);
      await Register(web,input,invite);
      await web.ExecuteScriptAsync(@"cloudCall('activateAccount',{payload:{candidateId:'expired',copyOffline:false}})
        .then(r=>window.expired=r.error==='candidate_expired')");
      await Expect(web,"window.expired","Foreign candidate accepted");
      await web.ExecuteScriptAsync(@"cloudCall('login',{url:'http://127.0.0.1:1',payload:{identifier:'bad',password:'bad',extra:true}})
        .then(r=>window.strict=r.error==='invalid_request')");
      await Expect(web,"window.strict","Unknown field accepted");
      Signal("candidate");
      await WaitSignal("activate");
      await web.ExecuteScriptAsync("$('#accountForm').requestSubmit()");
      web=await Reloaded(window,web,"cloudState.username==='DeskOne' && !cloudState.enabled && !data.tasks.length");
      await web.ExecuteScriptAsync(@"$('#accountManage').click()");
      await Expect(web,"!!$('[data-auth=changePassword]') && !document.body.innerText.includes('@example.test')","Me leaked email");
      await web.ExecuteScriptAsync("$('[data-auth=changePassword]').click()");
      await Expect(web,"$('#accountForm [name=newPassword]').placeholder.includes('至少 8 位字符') && !$('#accountForm [name=currentPassword]').placeholder","New password hint missing");
      await web.ExecuteScriptAsync(@"$('#accountDialog').close();
        (async()=>{
          const rejected=await cloudCall('sendVerifyCode',{url:'http://127.0.0.1:1',payload:{}});
          const second=await cloudCall('verifyEmail',{payload:{code:'012345'}});
          const invalid=await cloudCall('changePassword',{payload:{currentPassword:'incorrect',newPassword:'updated long password'}});
          window.checkedActions=rejected.error==='already_verified'&&second.error==='already_verified'&&invalid.error==='invalid_credentials';
        })()");
      await Expect(web,"window.checkedActions&&!cloudState.needsLogin","Authenticated endpoint or authorization mismatch");
      await web.ExecuteScriptAsync(@"cloudCall('configure',{enabled:true,token:'bogus',url:'http://127.0.0.1:1'})
        .then(()=>window.strict=false,()=>window.strict=true)");
      await Expect(web,"window.strict && !cloudState.enabled","Account configure accepted a replacement origin");
      await web.ExecuteScriptAsync(@"$('#settings').close(); toggleQuick(data.groups[0].id);
        $('#quickForm input').value='保留草稿';openSettings();$('#accountExit').click()");
      await Expect(web,"!$('#accountDialog')&&$('#cloudNotice').textContent===draftWarning&&$('#quickForm input').value==='保留草稿'","Quick draft lost");
      await web.ExecuteScriptAsync("$('#quickForm input').value='';openGroup=-1;renderSide()");
      Signal("activated");
      await WaitSignal("enable");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click();$('#settings').close()");
      await Expect(web,"cloudStatus==='已同步'","Account sync failed");
      Signal("empty");
      await Expect(web,"$('#inbox').innerText.includes('异端写入')","No WS refresh");
      Signal("pushed");
      await WaitSignal("minimize");
      window.WindowState=System.Windows.Forms.FormWindowState.Minimized;
      await WaitSignal("restore");
      window.WindowState=System.Windows.Forms.FormWindowState.Normal;
      await Expect(web,"$('#inbox').innerText.includes('唤醒补查')","No restore refresh");
      Signal("resumed");
      await WaitSignal("failTickets");
      await Expect(web,"!cloudRealtime","Realtime failures were not surfaced");
      Signal("fallback");
      await WaitSignal("revoke");
      await Expect(web,"cloudState.needsLogin && !cloudState.enabled && data.tasks.length===1","Session revocation did not stop sync");
      Signal("revoked");
      await WaitSignal("again");
      await Login(web,"one@example.test",port,false);
      web=await Reloaded(window,web,"cloudState.username==='DeskOne' && !cloudState.enabled && data.tasks.length===1");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click()");
      await Expect(web,"cloudStatus==='已同步'","Session did not resume");
      Signal("activeAgain");
      await WaitSignal("startRead");
      await web.ExecuteScriptAsync("scheduleCloud(0)");
      await WaitSignal("switch");
      await Login(web,"DeskTwo",port,true);
      web=await Reloaded(window,web,"cloudState.username==='DeskTwo' && !cloudState.enabled && data.tasks[0]?.title==='离线来源'");
      Signal("copied");
      await WaitSignal("leave");
      await web.ExecuteScriptAsync("$('#accountExit').click();$('#accountForm').requestSubmit()");
      web=await Reloaded(window,web,"cloudState.authMode==='none' && !cloudState.enabled && data.tasks[0]?.title==='离线来源'");
      Signal("root");
      await WaitSignal("badTarget");
      await Login(web,"DeskTwo",port,false);
      await Expect(web,"$('#accountHint')?.textContent.includes('无法切换') && !$('#accountDialog').inert && !changingProfile && data.tasks[0]?.title==='离线来源'","Invalid target plan activated");
      Signal("targetRefused");
      await WaitSignal("back");
      await web.ExecuteScriptAsync("$('#accountForm').requestSubmit()");
      web=await Reloaded(window,web,"cloudState.username==='DeskTwo' && !cloudState.enabled && data.tasks[0]?.title==='离线来源'");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click();$('#settings').close()");
      await Expect(web,"cloudStatus==='已同步'","Copy not synced");
      await web.ExecuteScriptAsync("download()");
      await WaitSignal("export.json");
      Signal("owned");
      await Expect(web,"$('#inbox').innerText.includes('MCP在线')","Account watcher not rebound");
      Signal("online");
      await Expect(web,"cloudState.needsLogin && !cloudState.enabled && data.tasks.length===2","Logout-all did not revoke WS");
      Signal("allRevoked");
      await WaitSignal("renew");
      await Login(web,"DeskTwo",port,false);
      web=await Reloaded(window,web,"cloudState.username==='DeskTwo' && !cloudState.enabled && data.tasks.length===2");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click()");
      await Expect(web,"cloudState.needsLogin && !cloudState.enabled && !cloudBusy","Oversized WS ticket rejection did not stop sync");
      Signal("ticketDenied");
      await WaitSignal("renewAgain");
      await Login(web,"DeskTwo",port,false);
      web=await Reloaded(window,web,"cloudState.username==='DeskTwo' && !cloudState.enabled && data.tasks.length===2");
      Signal("renewed");
      await WaitSignal("damaged");
      await web.ExecuteScriptAsync("$('#settings').close();syncDesktop()");
      await Expect(web,"readFailed && saveFailure && canSwitchProfile() && $('#saveInfo').textContent.includes('读取失败')","Read error trapped active account");
      await web.ExecuteScriptAsync("openEditor(data.tasks[0]);$('#notes').value='仍在编辑'");
      await Expect(web,"!canSwitchProfile() && editor.open","Read error bypassed editor protection");
      await web.ExecuteScriptAsync("editor.close();openSettings();$('#accountExit').click();$('#accountForm').requestSubmit()");
      web=await Reloaded(window,web,"cloudState.authMode==='none' && !cloudState.enabled && data.tasks[0]?.title==='离线来源'");
      Signal("escaped");
      await WaitSignal("recover");
      await Login(web,"DeskTwo",port,false);
      web=await Reloaded(window,web,"cloudState.username==='DeskTwo' && !cloudState.enabled && !cloudState.needsLogin && data.tasks.length===2");
      await web.ExecuteScriptAsync("$('#cloudEnabled').click();$('#settings').close()");
      await Expect(web,"cloudStatus==='已同步'","Session renewal failed");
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
      await web.ExecuteScriptAsync("setMainView('month');DesktopMonth.openGoal();$('.mv-goal-editor [name=title]').value='窗口月计划';$('.mv-goal-editor form').requestSubmit()");
      await Expect(web,"data.monthlyGoals.length===1 && !$('.mv-goal-editor[open]')","Goal not persisted");
      await web.ExecuteScriptAsync("setMainView('memos');$('#memoBody').value='窗口随心记 #联动';$('#memoComposer').requestSubmit();$('[data-memo-notes]').click();$('[data-memo-write]').click();$('.mv-dialog[open] textarea').value='窗口批注'");
      await Expect(web,"!canSwitchProfile()&&hasViewDraft()","Draft not protected");
      Signal("memo_ready");
      await Expect(web,"nativeStore.Read().includes('外部批注')","Missing remote annotation");
      await web.ExecuteScriptAsync("$('.mv-dialog[open] form').requestSubmit()");
      await Expect(web,"data.memos[0].annotations.length===2&&nativeStore.Read().includes('窗口批注')","Concurrent annotation lost");
      await web.ExecuteScriptAsync("undo()");
      await Expect(web,"data.memos[0].annotations.length===1&&data.memos[0].annotations[0].text==='外部批注'","Undo removed remote note");
      Signal("memo_undo");
      await Expect(web,"data.memos[0].pinned&&document.querySelector('.memo-card time').textContent.includes('置顶')","File watcher missed memo update");
      Signal("passed");
    }
  }
}
