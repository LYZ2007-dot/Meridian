'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const {mixed,sized,legacy,expected}=require('./helpers/v21-fixtures.cjs');
const P=require('../src/model');
const url=pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const key='shiyu.planner.v1';
const errors=[];
async function pageIn(context){
  const page=await context.newPage();
  page.setDefaultTimeout(6000);
  await page.route(/^https?:/,route=>route.abort());
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('Unexpected HTTP request');});
  await page.clock.setFixedTime(new Date(expected().now));
  return page;
}
async function openPage(page){
  await page.goto(url);
  await page.waitForFunction(()=>window.__MERIDIAN_READY__&&!pendingWrite);
}
async function restore(page,plan){
  await page.setInputFiles('#importFile',{name:'restore.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(plan))});
  await page.locator('#confirmBox[open]').waitFor();
}
const idle=page=>page.waitForFunction(()=>!pendingWrite);
const disk=page=>page.evaluate(k=>localStorage.getItem(k),key);
async function twoWindows(browser,locks){
  const context=await browser.newContext({timezoneId:'Asia/Shanghai'});
  try{
    await context.addInitScript(({locks,key,initial})=>{
      if(!locks)Object.defineProperty(navigator,'locks',{value:undefined});
      if(!localStorage.getItem(key))localStorage.setItem(key,initial);
      localStorage.setItem('meridian.view.v21',JSON.stringify({view:'memos',metric:'minutes'}));
    },{locks,key,initial:P.serialize(mixed())});
    const left=await pageIn(context),right=await pageIn(context);
    await openPage(left);await openPage(right);
    await left.fill('#memoBody','左窗提交');
    await right.fill('#memoBody','右窗提交');
    const submit=page=>page.evaluate(()=>document.querySelector('#memoComposer').requestSubmit());
    if(locks){
      // Hold the actual origin lock until both saves have queued on the same
      // previous revision. An unguarded setItem would return immediately.
      for(const page of [left,right])await page.evaluate(()=>releaseWrite?.());
      await left.evaluate(()=>new Promise(ready=>{
        navigator.locks.request(storeKey,()=>new Promise(release=>{window.release=release;ready();}));
      }));
      await Promise.all([submit(left),submit(right)]);
      await left.waitForFunction(async()=>(await navigator.locks.query()).pending.filter(x=>x.name===storeKey).length===2);
      assert.equal(await disk(left),P.serialize(mixed()));
      await left.evaluate(()=>window.release());
      await Promise.all([idle(left),idle(right)]);
      const contents=JSON.parse(await disk(left)).memos.map(m=>m.body);
      assert.deepEqual(contents.slice(-2).sort(),['右窗提交','左窗提交']);
      for(const page of [left,right])assert.equal(await page.inputValue('#memoBody'),'');
      // Exercise normal takeover too, with the previous writer's reservation.
      await left.fill('#memoBody','左窗第二次');
      await right.fill('#memoBody','右窗第二次');
      await Promise.all([submit(left),submit(right)]);
      await Promise.all([idle(left),idle(right)]);
      const both=JSON.parse(await disk(left)).memos.map(m=>m.body);
      assert.deepEqual(both.slice(-4).sort(),['左窗提交','右窗提交','左窗第二次','右窗第二次'].sort());
      console.log('PASS simultaneous windows queue on an exclusive Web Lock and preserve both edits');
    }else{
      await submit(left);await idle(left);
      const saved=await disk(left);
      assert.equal(JSON.parse(saved).memos.at(-1).body,'左窗提交');
      await submit(right);await idle(right);
      assert.equal(await disk(right),saved);
      assert.equal(await right.inputValue('#memoBody'),'右窗提交');
      assert.match(await right.textContent('#toast'),/刷新.*合并/);
      // Interleave a write *between* the fallback's compare and final reread.
      await right.close();
      const raced=P.serialize({...mixed(),theme:'blue'});
      await left.evaluate(({key,raced})=>{
        const get=Storage.prototype.getItem;
        let armed=true;
        Storage.prototype.getItem=function(k){
          const value=get.call(this,k);
          if(armed&&k===key){armed=false;this.setItem(k,raced);}
          return value;
        };
      },{key,raced});
      await left.fill('#memoBody','不要覆盖抢先提交');
      await submit(left);await idle(left);
      assert.equal(await disk(left),raced);
      assert.equal(await left.inputValue('#memoBody'),'不要覆盖抢先提交');
      console.log('PASS fallback refuses stale and interleaved writes and retains drafts');
    }
  }finally{await context.close();}
}
async function standalone(browser){
  const context=await browser.newContext({timezoneId:'Asia/Shanghai',viewport:{width:1440,height:920}});
  const page=await pageIn(context);
  const load=async text=>{
    await page.evaluate(([key,text])=>localStorage.setItem(key,text),[key,text]);
    await page.reload();await idle(page);
  };
  try{
    await openPage(page);
    const newer=mixed();
    const nested=mixed();
    nested.tasks[0].title='';
    nested.sessions[0].items[0].future='keep';
    await load(JSON.stringify(nested));
    assert.equal(await page.evaluate(()=>incompatibleDisk),true);
    assert.equal(await page.evaluate(()=>change(initial(),'',true,true)),false);
    assert.equal(await disk(page),JSON.stringify(nested));
    newer.memos[0].future='仍须保留';
    const raw=JSON.stringify(newer);
    await load(raw);
    await page.click('#settingsBtn');await restore(page,legacy());
    assert.match(await page.innerText('#confirmBox'),/当前存储包含新版字段.*升级.*手工备份/);
    await page.click('#confirmBox .primary');
    assert.equal(await page.evaluate(()=>change(initial(),'',true,true)),false);
    assert.equal(await disk(page),raw);
    await load(P.serialize(mixed()));
    await page.click('#settingsBtn');await restore(page,legacy());
    await page.evaluate(([key,text])=>localStorage.setItem(key,text),[key,raw]);
    await page.click('#confirmBox .primary');await idle(page);
    assert.equal(await disk(page),raw);
    assert.match(await page.innerText('#settings [data-mv-error]'),/新版字段/);
    await load('{');
    await page.click('#settingsBtn');await restore(page,mixed());
    await page.click('#confirmBox .primary');await idle(page);
    assert.equal(await disk(page),P.serialize(mixed()));
    console.log('PASS incompatible startup, restore race and explicit recovery from malformed JSON');

    await page.click('[data-main-view=month]');
    const a=await page.locator('[data-month-goal=goal] [data-month-handle]').boundingBox();
    const b=await page.locator('[data-month-day="2026-12-18"]').boundingBox();
    await page.mouse.move(a.x+5,a.y+6);await page.mouse.down();await page.keyboard.down('Shift');
    await page.mouse.move(b.x+12,b.y+12,{steps:7});await page.mouse.up();await page.keyboard.up('Shift');
    assert.equal(await page.inputValue('.mv-dialog [name=mode]'),'time');
    const removed=await page.evaluate(()=>{
      const text=Planner.serialize(Planner.removeMonthlyGoal(data,'goal'));
      localStorage.setItem(storeKey,text);return text;
    });
    await page.evaluate(()=>document.querySelector('.mv-dialog form').requestSubmit());await idle(page);
    assert.equal(await disk(page),removed);
    assert.match(await page.innerText('.mv-dialog[open] [data-mv-error]'),/月计划已删除.*重新核对/);
    console.log('PASS Shift drop rejects a goal deleted before timed submission');

    const tagged=mixed();
    await load(P.serialize(P.updateMemo(tagged,'period',{body:'测试 #xyz'}).plan));
    await page.click('[data-main-view=memos]');
    const input=page.locator('#memoBody');
    for(const token of ['https://example.test/?#xy','www.example.test/?#xy','git+ssh://host/!#xy','a@example.test/?#xy']){
      await input.fill(token);
      assert.ok(await page.isHidden('#memoSuggestions'),token);
      await input.press('Enter');
      assert.equal(await input.inputValue(),token+'\n');
    }
    await input.fill('https://example.test/?#xy，#xy');
    await input.press('Enter');
    assert.equal(await input.inputValue(),'https://example.test/?#xy，#xyz ');
    console.log('PASS URL anchors do not trigger completion or consume Enter');
  }finally{await context.close();}
}

// Controlled delivery of native CAS misses and late replies. The separate
// verify.exe suite exercises the real DPAPI, transport and clipboard gates.
function bridge(initial){
  window.__SHIYU_DESKTOP__=true;
  window.rawDisk=initial;
  window.confirmations=[];
  window.confirm=message=>{
    confirmations.push(message);
    if(window.onConfirm)onConfirm();
    return !window.decline;
  };
  const store={
    Read:()=>rawDisk,
    CompareWrite(expected,text){
      if(expected!==rawDisk)return false;
      if(window.onCAS){onCAS();return false;}
      rawDisk=text;return true;
    }
  };
  let listener;
  const post=data=>queueMicrotask(()=>listener({data}));
  window.chrome.webview={
    hostObjects:{sync:{planStore:store}},
    addEventListener:(_,callback)=>listener=callback,
    postMessage(message){
      const prefix=message.split(':')[0],command=JSON.parse(message.slice(prefix.length+1));
      const {id,action}=command;
      if(prefix==='ui'&&action==='saveView')return post({uiReply:id,ok:true});
      if(prefix==='cloud')return post({cloudReply:id,value:window.syncFixture(command)});
      const ok=value=>post({aiReply:id,ok:true,configVersion:'fixture',value});
      if(action==='getConfig')return ok({baseUrl:'http://localhost/v1',configured:true,hasKey:false,
        customPerspectives:[],model:'mock'});
      if(action==='analyze'){
        window.respond=text=>{window.respond=null;ok({text});};
        return;
      }
      throw Error('Unexpected action '+action);
    }
  };
  window.edit=project=>{
    rawDisk=Planner.serialize(project(DesktopSync.parse(rawDisk)));
    post({planChanged:true,cloudEcho:true});
  };
  window.editBody=body=>edit(plan=>Planner.updateMemo(plan,'current',{body}).plan);
}
async function nativePanel(browser){
  const context=await browser.newContext({timezoneId:'Asia/Shanghai'});
  const page=await pageIn(context);
  await page.addInitScript(bridge,P.serialize(mixed()));
  const cur=()=>page.evaluate(()=>JSON.parse(rawDisk).memos.find(m=>m.id==='current'));
  const open=()=>page.click('[data-memo-id=current] [data-memo-insight]');
  try{
    await openPage(page);
    await page.click('[data-main-view=memos]');
    await open();
    await page.click('#aiGenerate');
    await page.evaluate(()=>{
      edit(plan=>({...plan,tasks:[{...Planner.blank(),title:'无关 MCP 日程'},...plan.tasks]}));
      respond('保留这条回答');
    });
    await page.waitForFunction(()=>$('#aiReply').value==='保留这条回答');
    await page.click('#aiGenerate');
    await page.evaluate(()=>{
      edit(plan=>Planner.updateMemo(plan,'private',{body:'非所选材料'}).plan);
      respond('重试的回答');
    });
    await page.waitForFunction(()=>$('#aiReply').value==='重试的回答');
    await page.click('#aiAppend');
    assert.equal((await cur()).annotations.at(-1).text,'重试的回答');
    assert.equal(await page.evaluate(()=>JSON.parse(rawDisk).tasks[0].title),'无关 MCP 日程');
    await open();
    await page.click('#aiGenerate');
    await page.evaluate(()=>{
      edit(plan=>Planner.updateMemo(plan,'old',{body:'这段入选的旧记被改了'}).plan);
      respond('过时回答');
    });
    await page.waitForFunction(()=>!$('#aiGenerate').disabled);
    assert.equal(await page.inputValue('#aiReply'),'');
    assert.match(await page.innerText('[data-ai-feedback]'),/重新核对/);
    await page.keyboard.press('Escape');
    console.log('PASS unrelated edits preserve AI replies, retries and save, changed selected history invalidates generation');

    for(const point of ['onConfirm','onCAS']){
      await page.reload();await page.click('[data-main-view=memos]');await open();
      await page.fill('#aiReply','等待复核的草稿');
      await page.evaluate(point=>{
        editBody('已确认正文 B');
        window[point]=()=>{window[point]=null;editBody('未复核正文 C');};
      },point);
      await page.click('#aiAppend');
      const current=await cur();
      assert.equal(current.body,'未复核正文 C');
      assert.equal(current.annotations.length,2);
      assert.equal(await page.inputValue('#aiReply'),'等待复核的草稿');
      assert.match(await page.innerText('.ai-panel [data-mv-error]:not(:empty)'),/正文已变化.*重新复核/);
      assert.match(await page.evaluate(()=>confirmations.at(-1)),/已确认正文 B/);
      await page.click('#aiAppend');
      assert.match(await page.evaluate(()=>confirmations.at(-1)),/未复核正文 C/);
      assert.equal((await cur()).annotations.at(-1).text,'等待复核的草稿');
    }
    console.log('PASS approval bound to memo body during confirmation and CAS retries');

    await page.click('#viewSettings');await page.click('#aiSettings summary');
    await page.fill('#aiModel','尚未保存的设置');
    await page.click('#aiAdd');
    await page.fill('[data-ai-custom] textarea','新视角指令');
    await page.evaluate(()=>window.decline=true);
    await restore(page,legacy());await page.click('#confirmBox .primary');
    assert.match(await page.evaluate(()=>confirmations.at(-1)),/放弃.*接口设置和自定义视角/);
    assert.equal(await page.inputValue('#settings[open] #aiModel'),'尚未保存的设置');
    assert.equal(await page.inputValue('[data-ai-custom] textarea'),'新视角指令');
    assert.equal((await cur()).annotations.length,3);
    await page.evaluate(()=>window.decline=false);
    await restore(page,legacy());await page.click('#confirmBox .primary');
    assert.ok(await page.isHidden('#settings'));
    assert.deepEqual(JSON.parse(await page.evaluate(()=>rawDisk)),legacy());
    console.log('PASS settings and perspective drafts survive a declined restore');
    const future=JSON.stringify({...legacy(),version:2});
    await page.evaluate(text=>{rawDisk=text;syncDesktop();},future);
    // The settings close event clears the AI draft asynchronously. Until then
    // syncDesktop defers the refresh, and reopening settings would defer it again.
    await page.waitForFunction(()=>incompatibleDisk);
    await page.click('#viewSettings');await restore(page,mixed());
    assert.match(await page.innerText('#confirmBox'),/当前存储包含新版字段/);
    await page.click('#confirmBox .primary');
    assert.equal(await page.evaluate(()=>rawDisk),future);
    console.log('PASS incompatible native refresh blocks restore');
  }finally{await context.close();}
}
async function overLimit(browser){
  const context=await browser.newContext({timezoneId:'Asia/Shanghai'});
  const page=await pageIn(context);
  const left=sized(1100000),right=sized(1100000);
  for(const memo of right.memos)if(memo.id.startsWith('fill-'))memo.id='other-'+memo.id;
  const local=P.serialize(left),remote=P.serialize(right),baseline=P.serialize(mixed());
  for(const text of [local,remote])assert.ok(Buffer.byteLength(text)<=P.MAX_SYNC_BYTES);
  await page.addInitScript(bridge,local);
  try{
    await openPage(page);
    await page.evaluate(async({remote,baseline})=>{
      window.puts=0;
      window.syncFixture=command=>{
        if(command.action==='snapshot')return {profileEpoch:'p',generation:'g',revision:'r',baseline,local:rawDisk,remoteRev:'"1"'};
        if(command.action==='plan'){
          puts++;
          if(puts>1||command.body!==rawDisk)throw Error('Unexpected merged upload');
          return {status:409,rev:'"2"',text:remote};
        }
        if(command.action==='finish'){
          window.finalResult=command.result;
          return {saved:true,error:command.result.error};
        }
        throw Error('Unexpected sync action');
      };
      cloudState.enabled=true;
      await syncCloud();
      openSettings();
    },{remote,baseline});
    assert.equal(await page.evaluate(()=>puts),1);
    assert.deepEqual(await page.evaluate(()=>[finalResult.error,finalResult.plan]),['TooLarge',null]);
    assert.ok(await page.isVisible('#cloudCopies'));
    assert.match(await page.innerText('#cloudCopies'),/合并后超过 2 MiB/);
    for(const [name,text] of [['本机副本',local],['云端副本',remote]]){
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'导出'+name}).click();
      const file=await download;
      assert.ok(file.suggestedFilename().includes(name));
      assert.ok(fs.readFileSync(await file.path(),'utf8')===text,name+' contents');
    }
    assert.ok(await page.evaluate(text=>rawDisk===text,local));
    await page.evaluate(()=>cloudMessage({cloudState:{authMode:'none',enabled:false}}));
    assert.ok(await page.isHidden('#cloudCopies'));
    assert.equal(await page.evaluate(()=>cloudCopies),null);
    console.log('PASS over-limit merge preserves both independent downloads and clears them on profile reset');
  }finally{await context.close();}
}
async function run(){
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    await twoWindows(browser,true);
    await twoWindows(browser,false);
    await standalone(browser);
    await nativePanel(browser);
    await overLimit(browser);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
