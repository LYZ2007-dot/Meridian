#if VERIFY
using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using Map=System.Collections.Generic.Dictionary<string,object>;

namespace Shiyu {
  static class AiHostTests {
    internal static bool Enabled {get{return Environment.GetCommandLineArgs()[2]=="ai";}}
    internal static bool Foreground=true;
    static string key,copy;
    static bool outbound,approveCopy;
    internal static void Prepare(){
      var files=new PlanFiles(Program.Folder);
      if(!files.Account)files.Enter("http://127.0.0.1:1",Guid.NewGuid().ToString("D"),"MockAccount",
        "ms_"+new string('A',43),PlanFiles.Revision(files.ReadLocked()),"");
    }
    internal static void Watch(Microsoft.Web.WebView2.Core.CoreWebView2 view){
      view.AddWebResourceRequestedFilter("*",Microsoft.Web.WebView2.Core.CoreWebView2WebResourceContext.All);
      view.WebResourceRequested+=(s,e)=>{
        if(e.Request.Uri.StartsWith("http:",StringComparison.OrdinalIgnoreCase)||
           e.Request.Uri.StartsWith("https:",StringComparison.OrdinalIgnoreCase)){
          outbound=true;
          e.Response=view.Environment.CreateWebResourceResponse(null,403,"Blocked","");
        }
      };
    }
    static string PathOf(string name){return Path.Combine(Program.Folder,name);}
    static void Assert(bool ok,string label){if(!ok)throw new Exception(label);}
    internal static void Prompt(Form box,TextBox input,Button ok){
      Assert(Enabled&&input.UseSystemPasswordChar,"Unexpected password dialog");
      key="test-"+Guid.NewGuid().ToString("N");
      box.Opacity=0;
      box.Shown+=delegate{
        Assert(box.Modal&&box.Owner!=null,"Password window has no owner");
        input.Text=key;
        ok.PerformClick();
      };
    }
    internal static void Copy(string text){
      Assert(Enabled,"No system clipboard in tests");
      copy=text;
    }
    internal static void CopyPrompt(Form box,Button ok,Button cancel){
      Assert(Enabled,"Unexpected copy prompt");
      box.Opacity=0;
      box.Shown+=delegate{
        Assert(box.Modal&&box.Owner!=null&&box.ActiveControl==cancel&&
          box.Controls.OfType<TextBox>().Single().ReadOnly,"Copy confirmation missing");
        var choice=approveCopy?ok:cancel;
        approveCopy=false;
        choice.PerformClick();
      };
    }
    internal static void CheckLocal(){
      Assert(AiHost.Normalize(" HTTPS://Api.Example.com:443/v1/ ",null)=="https://api.example.com/v1","Normalized URL mismatch");
      Assert(AiHost.Normalize("http://[::1]:65535/v1/",null)=="http://[::1]:65535/v1","Loopback URL mismatch");
      foreach(var url in new[]{"http://127.1/v1","https://192.168.001.1/v1","https://example.test/%76%31",
        "https://example.test:080","http://localhost:1234/api/v1","https://x..test","https://x.test/v1/../v1"}){
        bool rejected=false;
        try{AiHost.Normalize(url,"http://localhost:1234");}catch{rejected=true;}
        Assert(rejected,"Unexpected URL accepted");
      }
      var files=new PlanFiles(PathOf("ai-local"));
      var state=files.Configure(true,"http://127.0.0.1:1","test-only",false);
      bool logged;
      string before="{ \"memos\": [], \"tasks\": [], \"version\": 1 }";
      string compact="{\"version\":1,\"tasks\":[]}";
      Assert(files.Commit("",before,null,out logged),"Setup local plan");
      var result=new PlanFiles.SyncResult{generation=state.generation,revision=PlanFiles.Revision(before),plan=compact,rev="\"1\""};
      Assert(files.Finish(result,false)&&files.ReadLocked()==before&&result.revision==PlanFiles.Revision(before)&&
        !File.Exists(Path.Combine(files.Folder,"plan.previous.json"))&&File.ReadAllText(Path.Combine(files.Folder,"sync-base.json"))==compact,
        "Equivalent plan rotated local backup");
      result.generation=files.State().generation;
      Assert(files.Finish(result,true)&&files.ReadLocked()==before,"304 rotated local backup");
      var history=new PlanFiles(PathOf("large-legacy"));
      string spaced=before+new string(' ',PlanFiles.MaxSyncBytes),previous="{\"version\":1}";
      Assert(history.Commit("",previous,null,out logged)&&history.Commit(previous,spaced,null,out logged),"Large plan setup");
      var enabled=history.Configure(true,"http://127.0.0.1:1","test-only",false);
      var same=new PlanFiles.SyncResult{generation=enabled.generation,revision=PlanFiles.Revision(spaced),plan=compact,rev="\"1\""};
      foreach(bool mcp in new[]{false,true}){
        Assert(history.Finish(same,mcp)&&same.revision==PlanFiles.Revision(spaced)&&history.ReadLocked()==spaced&&
          File.ReadAllText(Path.Combine(history.Folder,"plan.previous.json"))==previous&&
          File.ReadAllText(Path.Combine(history.Folder,"sync-base.json"))==compact&&
          history.State().baseHash==PlanFiles.Revision(compact)&&history.State().generation!=same.generation,
          "Oversize whitespace rotated local backup or changed CAS text");
        same.generation=history.State().generation;
      }
      var exact="{\"n\":\"字"+new string('a',PlanFiles.MaxSyncBytes-11)+"\"}";
      Assert(PlanFiles.Utf8.GetByteCount(exact)==PlanFiles.MaxSyncBytes&&files.Commit(before,exact,null,out logged),"Boundary refused");
      foreach(var action in new string[]{null,"create_memo"}){
        try{
          files.Commit(action==null?exact:PlanFiles.Revision(exact),exact+" ",action,out logged);
          throw new Exception("Limit not enforced");
        }catch(PlanFiles.SyncLimitExceeded){}
        Assert(files.ReadLocked()==exact&&File.ReadAllText(Path.Combine(files.Folder,"plan.previous.json"))==before,"Limit rotated history");
      }
    }
    static async Task Expect(WebView2 web,string expression,string label,int attempts=200){
      for(int i=0;i<attempts;i++){
        if(await web.ExecuteScriptAsync(expression)=="true")return;
        await Task.Delay(30);
      }
      throw new Exception(label);
    }
    static void Signal(string name){File.WriteAllText(PathOf(name),"ok");}
    static async Task RunCall(WebView2 web,string expr,string expected,int attempts=200){
      await web.ExecuteScriptAsync("window.answer=null;("+expr+").then(x=>{window.last=x;answer='ok'},e=>answer=e.code)");
      await Expect(web,"answer!==null","Missing reply "+expected,attempts);
      Assert(await web.ExecuteScriptAsync("answer==='"+expected+"'")=="true","Expected "+expected+" got "+await web.ExecuteScriptAsync("answer"));
    }
    static void NoSecret(string s,string cipher){
      Assert(!s.Contains(key)&&!s.Contains(cipher)&&!s.Contains("private-fixture-secret"),"Private material in output");
    }
    static void CheckSyncOrigin(Form owner,string url){
      var files=new PlanFiles(PathOf("colliding-origin"));
      Map reply=null;
      using(var probe=new AiHost(files,owner,r=>reply=PlanFiles.Json().Deserialize<Map>(PlanFiles.Json().Serialize(r)))){
        Action<int,string,object> send=(id,action,payload)=>{
          reply=null;
          probe.Receive(PlanFiles.Json().Serialize(new {id,action,payload}),false);
          Assert(reply!=null,"Unexpected network operation on conflicting origin");
        };
        send(1,"getConfig",new {});
        send(2,"saveConfig",new {v=reply["configVersion"],keyAction="remove",
          config=new {baseUrl=url,model="mock",customPerspectives=new object[0]}});
        var v=(string)reply["configVersion"];
        var saved=files.LocalSnapshot().Raw;
        files.Configure(true,new Uri(url).GetLeftPart(UriPartial.Authority),"test-only",false);
        send(3,"getConfig",new {});
        Assert((bool)reply["ok"]&&(string)reply["configVersion"]==v&&
          (string)((Map)reply["value"])["baseUrl"]==url,"Sync origin misclassified as corrupt");
        send(4,"test",new {v});
        Assert((string)reply["error"]=="invalid_config","Test sent to sync origin");
        send(5,"analyze",new {v,system="x",user="x"});
        Assert((string)reply["error"]=="invalid_config"&&files.LocalSnapshot().Raw==saved,"Analyze sent to sync origin");
        send(6,"saveConfig",new {v,keyAction="keep",
          config=new {baseUrl=url,model="changed",customPerspectives=new object[0]}});
        Assert((bool)reply["ok"],"Cannot edit saved model after sync origin change");
        v=(string)reply["configVersion"];
        send(7,"test",new {v});
        Assert((string)reply["error"]=="invalid_config","Edited configuration can contact sync origin");
        send(8,"saveConfig",new {v,keyAction="remove",
          config=new {baseUrl="http://localhost/v1",model="changed",customPerspectives=new object[0]}});
        Assert((bool)reply["ok"],"Cannot edit conflicting origin");
        send(9,"clearConfig",new {v=reply["configVersion"]});
        Assert((bool)reply["ok"],"Cannot clear AI config");
      }
    }
    internal static async Task Run(WebView2 web,PlanFiles files){
      int port=Int32.Parse(Environment.GetCommandLineArgs()[3]);
      Assert(port>0&&port<=65535,"Port");
      string url="http://127.0.0.1:"+port+"/v1";
      string original=files.ReadLocked();
      var login=files.State().encryptedToken;
      Assert(files.Account&&login!=null&&!files.State().enabled,"Missing signed-in isolation");
      var phase=Environment.GetCommandLineArgs().Length>4?Environment.GetCommandLineArgs()[4]:"suite";
      if(phase!="suite"){
        await Expect(web,"mainView==='"+(phase=="first"?"month":"memos")+"'","Startup preference");
        await RunCall(web,"DesktopAI.call('getConfig')","ok");
        await Expect(web,"last.value.hasKey","Reopen key");
        await web.ExecuteScriptAsync("setMainView('memos')");
        await Expect(web,"!!$('#memoBody')","Composer missing");
        await Task.Delay(200);
        Signal("done-"+phase);return;
      }
      await web.ExecuteScriptAsync(@"window.leak='';chrome.webview.addEventListener('message',e=>leak+=JSON.stringify(e.data));
        window.aiCall=(action,payload)=>DesktopAI.call(action,payload);
        window.promptFixture=AiPrompts.build(data,{memoId:'current',related:'auto'});
        window.runModel=()=>aiCall('analyze',{v,system:promptFixture.system,user:promptFixture.user});
        window.putKey=keyAction=>aiCall('saveConfig',{v,config:{baseUrl:'"+url+@"',model:'mock',customPerspectives:[]},keyAction});
        window.versionNow=()=>window.v=last.configVersion;
        chrome.webview.postMessage({action:'test'});");
      await RunCall(web,"aiCall('getConfig')","ok");
      await web.ExecuteScriptAsync("versionNow();window.none=v");
      await RunCall(web,"runModel()","not_configured");
      await RunCall(web,"aiCall('test',{v,headers:[]})","invalid_request");
      await RunCall(web,"aiCall('other',{})","invalid_request");
      await web.ExecuteScriptAsync("openSettings();$('#aiSettings').open=true");
      await Expect(web,"!!$('#aiBase')&&!$('#aiSettings input[type=password]')","Configuration form");
      await web.ExecuteScriptAsync("$('#aiBase').value='"+url+"';$('#aiModel').value='mock';$('#aiKeyAction').value='prompt';$('#aiBase').dispatchEvent(new Event('input',{bubbles:true}))");
      await Expect(web,"!canSwitchProfile()&&$('#aiTest').disabled","Unsaved settings lost");
      await web.ExecuteScriptAsync("$('#aiSave').click()");
      await Expect(web,"!$('#aiTest').disabled&&!hasViewDraft()","Settings save failed");
      await web.ExecuteScriptAsync("$('#settings').close()");
      await RunCall(web,"aiCall('getConfig')","ok");
      var raw=files.LocalSnapshot().Raw;
      string cipher=(string)PlanFiles.Json().Deserialize<Map>(raw)["encryptedKey"];
      Assert(!raw.Contains(key)&&cipher.Length>50,"Unprotected key");
      await RunCall(web,"putKey('keep')","stale");
      await web.ExecuteScriptAsync("versionNow();window.keyed=v;setMainView('memos');DesktopMemos.openInsight('current')");
      await Expect(web,"!!$('#aiGenerate')&&!$('#aiGenerate').hidden","No optional model button");
      await web.ExecuteScriptAsync("document.dispatchEvent(new MouseEvent('mousemove'));$('#aiCopy').click()");
      await RunCall(web,"DesktopAI.ui('copyInsight',{text:promptFixture.clipboardText})","cancelled");
      Assert(copy==null,"Script copied without a native gesture");
      approveCopy=true;
      await RunCall(web,"DesktopAI.ui('copyInsight',{text:promptFixture.clipboardText})","ok");
      Assert(copy!=null&&copy.Contains("焊好了一根线"),"Copy missing");
      copy=null;
      await RunCall(web,"DesktopAI.ui('copyInsight',{text:promptFixture.clipboardText})","cancelled");
      Assert(copy==null,"Copy approval was reused");
      approveCopy=true;
      await RunCall(web,@"DesktopAI.ui('copyInsight',{text:AiPrompts.build(data,{memoId:'current',perspective:'review',
        includeWorkload:true,goalIds:AiPrompts.suggest(data,'current').goals,
        periodMemoIds:AiPrompts.suggest(data,'current').periodMemos}).clipboardText})","ok");
      Assert(copy.Contains("workload")&&copy.Contains("goals"),"Review material missing");
      approveCopy=true;
      await RunCall(web,@"DesktopAI.ui('copyInsight',{text:AiPrompts.build(data,{memoId:'current',perspective:'custom',
        customPrompt:'sk-1'+'甲'.repeat(1196)}).clipboardText})","ok");
      Assert(copy.Contains("[已隐藏]")&&copy.Contains("…")&&!copy.Contains("sk-1"),"Custom angle redaction");
      CheckSyncOrigin(web.FindForm(),url);
      await RunCall(web,@"aiCall('analyze',{v,system:promptFixture.system,
        user:promptFixture.user.replace('[{','[{""headers"":{},')})","invalid_request");
      await web.ExecuteScriptAsync("$('.ai-panel').close()");
      await Expect(web,"!$('.ai-panel')","Panel did not release");
      Foreground=false;
      await RunCall(web,"runModel()","stale");
      Foreground=true;
      foreach(string changed in new[]{raw.Replace("/v1","/api/v1"),raw.Replace("127.0.0.1","localhost"),
        raw.Replace(":"+port+"/",":"+(port==1?2:1)+"/"),raw.Replace(cipher,"broken")}){
        Assert(files.CheckLocal(files.LocalSnapshot(),changed),"Tamper test setup");
        await RunCall(web,"runModel()","storage");
      }
      Assert(files.CheckLocal(files.LocalSnapshot(),raw),"Restore fixture");
      string pointer=PathOf("active-profile.json"),savedPointer=File.ReadAllText(pointer);
      File.WriteAllText(pointer,"{");
      await RunCall(web,"runModel()","storage");
      File.WriteAllText(pointer,savedPointer.Replace(files.Epoch,Guid.NewGuid().ToString("N")));
      await RunCall(web,"runModel()","storage");
      File.WriteAllText(pointer,savedPointer);
      var other=new PlanFiles(PathOf("other"));
      Assert(other.CheckLocal(other.LocalSnapshot(),raw),"Moving config");
      bool moved=false;
      using(var probe=new AiHost(other,web.FindForm(),r=>moved=PlanFiles.Json().Serialize(r).Contains("corrupt"))){
        probe.Receive("{\"id\":1,\"action\":\"getConfig\",\"payload\":{}}",false);
        Assert(moved,"Wrong profile decrypted key");
        moved=false;
        probe.Receive("{\"id\":2,\"action\":\"getConfig\",\"action\":\"getConfig\",\"payload\":{}}",false);
        Assert(!moved,"Duplicate command key");
      }
      await RunCall(web,"aiCall('getConfig')","ok");
      await RunCall(web,"aiCall('saveConfig',{v,config:{...last.value},keyAction:'keep'})","invalid_request");
      await RunCall(web,"aiCall('saveConfig',{v,config:{baseUrl:'http://localhost/v1',model:'mock',customPerspectives:[]},keyAction:'keep'})","invalid_config");
      Signal("offline");
      // Keep a successful RunCall immediately before cancel, which targets last.aiReply + 1.
      string[] names={"ok","test","redirect302","redirect307","redirect308","redirect-path","auth401","forbidden403","limit429","fail500",
        "null-tools","empty-tools","null-function","length","invalid-tools","function","finish-tools","finish-function",
        "at-limit","overflow","chunked-overflow","bad-json","bad-utf8","html","echo-key","tools","long-answer","empty","literal-html",
        "cancel","late","slow-header","slow-body","no-key"};
      string[] expected={"ok","ok","redirect","redirect","redirect","redirect","unauthorized","forbidden","rate_limited","http_error",
        "ok","ok","ok","ok","invalid_response","invalid_response","invalid_response","invalid_response",
        "ok","too_large","too_large","invalid_response","invalid_response","invalid_response","invalid_response","invalid_response",
        "invalid_response","invalid_response","ok","cancelled","cancelled","timeout","timeout","ok"};
      for(int i=0;i<names.Length;i++){
        var name=names[i];
        for(int n=0;!File.Exists(PathOf("go-"+name));n++){
          Assert(n<300,"Scenario handshake "+name);await Task.Delay(30);
        }
        if(name=="no-key"){
          await RunCall(web,"putKey('remove')","ok");
          await web.ExecuteScriptAsync("versionNow()");
        }
        if(name=="ok"||name=="length"){
          await web.ExecuteScriptAsync("DesktopMemos.openInsight('current')");
          await Expect(web,"!!$('#aiGenerate')&&!$('#aiGenerate').hidden","Configured generation hidden");
        }
        if(name=="ok"){
          await web.ExecuteScriptAsync("$('#aiGenerate').click()");
          await Expect(web,"nativeStore.Read().includes('洞察期间的无关日程') && !$('#aiReply').value","Missing concurrent MCP edit");
          await Expect(web,"$('#aiReply').value.includes('那根线已经焊好了')","UI generation missing");
          Signal("answer-kept");
          await Expect(web,"!nativeStore.Read().includes('洞察期间的无关日程')","Missing MCP undo");
          await web.ExecuteScriptAsync("$('.ai-panel').close()");
        }else if(name=="length"){
          await web.ExecuteScriptAsync(@"$('#aiReply').value='旧回复';$('#aiReply').dispatchEvent(new Event('input'));
            $('#aiAngle').value='meaning';$('#aiAngle').dispatchEvent(new Event('input',{bubbles:true}))");
          await Expect(web,"!$('[data-ai-review]').hidden","Review missing after angle change");
          await web.ExecuteScriptAsync(@"{const ask=window.confirm;
            try{window.confirm=()=>true;$('#aiGenerate').click();}finally{window.confirm=ask;}}");
          await Expect(web,"$('#aiReply').value.includes('那根线已经焊好了')&&$('[data-ai-review]').hidden","Regeneration did not clear review");
          await web.ExecuteScriptAsync("$('.ai-panel').close()");
        }else if(name=="cancel"||name=="late"){
          await web.ExecuteScriptAsync("window.slow='';window.runningId=last.aiReply+1;runModel().then(()=>slow='ok',e=>slow=e.code)");
          await Task.Delay(240);
          await RunCall(web,"runModel()","busy");
          if(name=="cancel"){
            await RunCall(web,"aiCall('cancel',{targetId:window.runningId})","ok");
          }else{
            await RunCall(web,"putKey('keep')","ok");
            await web.ExecuteScriptAsync("versionNow()");
          }
          await Expect(web,"slow==='cancelled'","No cancellation");
          if(name=="late"){await Task.Delay(1300);await Expect(web,"slow==='cancelled'","Late result");}
        }else await RunCall(web,name=="test"?"aiCall('test',{v})":"runModel()",expected[i],1800);
        if(name=="literal-html")await Expect(web,"last.value.text==='<img src=\"/other\">'","HTML response");
        Assert(files.ReadLocked()==original&&!files.State().needsLogin&&files.State().encryptedToken==login&&!outbound,"Model changed plan or cloud state");
        NoSecret(await web.ExecuteScriptAsync("leak+document.body.innerHTML"),cipher);
        Signal("done-"+name);
      }
      string localPath=Path.Combine(files.Folder,"ai-config.json");
      File.WriteAllBytes(localPath,new byte[0]);
      await RunCall(web,"aiCall('getConfig')","storage");
      File.WriteAllBytes(localPath,new byte[]{255});
      await RunCall(web,"aiCall('clearConfig',{v:'corrupt'})","storage");
      Assert(File.ReadAllBytes(localPath).SequenceEqual(new byte[]{255}),"Changed damaged file cleared");
      await RunCall(web,"aiCall('getConfig')","storage");
      await RunCall(web,"aiCall('clearConfig',{v:'corrupt'})","ok");
      Assert(files.CheckLocal(files.LocalSnapshot(),"{"),"Corrupt config setup");
      await RunCall(web,"aiCall('getConfig')","storage");
      await RunCall(web,"aiCall('clearConfig',{v:'corrupt'})","ok");
      await Expect(web,"!last.value.hasKey&&!last.value.configured&&last.configVersion!==none","Clear generation");
      await web.ExecuteScriptAsync("versionNow()");
      await RunCall(web,"putKey('prompt')","ok");
      await web.ExecuteScriptAsync("setMainView('month');download()");
      await Task.Delay(550);
      foreach(var path in Directory.GetFiles(Program.Folder).Concat(Directory.GetFiles(files.Folder))){
        if(path.EndsWith("ai-config.json")||path.EndsWith(".lock"))continue;
        NoSecret(File.ReadAllText(path),cipher);
      }
      Assert(!outbound,"Unexpected WebView request");
      Signal("done-suite");
    }
  }
}
#endif
