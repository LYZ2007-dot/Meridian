'use strict';
// Independent browser contexts, a loopback PWA, and a simulated Swift message
// handler. The same legacy bytes are also read by verify.exe and stdio MCP.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {isDeepStrictEqual}=require('node:util');
const {chromium,webkit,devices}=require('playwright');
const {upgradeSamples}=require('./week-plan');
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const {expected}=require('./helpers/v21-fixtures.cjs');
const engine=process.env.SHIYU_BROWSER||'msedge';
const key='shiyu.planner.v1',assetsDir=path.resolve(__dirname,'../ios/Zhaomu/Web');
const samples=upgradeSamples();
const old=JSON.parse(samples.legacy);
const memory=plan=>({monthlyGoals:[],memos:[],...plan});
const same=(got,want,label)=>assert.ok(isDeepStrictEqual(got,want),label);

async function open(browser,kind,origin,errors){
  const desktop=kind==='desktop',native=kind==='ios';
  const context=await browser.newContext({...(desktop?{viewport:{width:1440,height:920}}:devices['iPhone 13']),
    locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(10000);
  await page.clock.setFixedTime(new Date(expected().now));
  await page.addInitScript(({key,native})=>{
    localStorage.setItem('zhaomu.safari.ack','1');
    window.writes=0;
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(name,value){
      if(name===key)window.writes++;
      return set.call(this,name,value);
    };
    if(!native)return;
    window.__ZHAOMU_IOS__=true;
    window.webkit={messageHandlers:{planner:{postMessage:async({action,value})=>{
      if(action==='read')return sessionStorage.plan||'';
      if(action==='readPrevious')return sessionStorage.previous||'';
      if(action==='write'){window.writes++;sessionStorage.plan=value;return 'ok';}
      if(action==='import')return window.incoming;
      if(action==='export'){window.outgoing=value;return 'ok';}
      throw Error('Unexpected bridge request');
    }}}};
  },{key,native});
  const $=s=>page.locator(s),click=s=>$(s).click();
  // A new standalone page can still be committing its initial blank plan.
  const ready=()=>desktop?page.waitForFunction(()=>window.__MERIDIAN_READY__&&!pendingWrite):$('#app:not([inert])').waitFor();
  const read=()=>page.evaluate(({key,native})=>native?sessionStorage.plan:localStorage.getItem(key),{key,native});
  const state=()=>page.evaluate(desktop=>desktop?data:Mobile.data,desktop);
  await page.goto(desktop?pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href:
    native?pathToFileURL(path.join(assetsDir,'index.html')).href:origin);
  await ready();
  if(kind==='pwa')await page.waitForFunction(()=>navigator.serviceWorker.controller);
  if(!desktop){
    const future=JSON.stringify({...old,tasks:[{title:'',futureField:'保留原文'}]},null,2)+'\n';
    await page.evaluate(({key,native,future,previous})=>{
      if(native){sessionStorage.plan=future;sessionStorage.previous=previous;}
      else {localStorage.setItem(key,future);localStorage.setItem(key+'.previous',previous);}
    },{key,native,future,previous:samples.legacy});
    const overwrite=()=>page.evaluate(()=>Mobile.change(Planner.initial(),'',{restore:true}));
    assert.equal(await overwrite(),false,kind+' changed on disk before restore');
    assert.equal(await read(),future);
    await page.reload();await ready();
    assert.ok(await page.evaluate(()=>Mobile.locked&&Mobile.incompatible));
    await click('#readError');
    assert.match(await $('#sheetBody').innerText(),/先升级 Meridian/);
    for(const action of ['import','previous'])assert.ok(await $('[data-action='+action+']').isDisabled());
    // Bypass disabled buttons to exercise late file selections and the restore path itself.
    if(native)await page.evaluate(async text=>{
      window.incoming=text;
      await document.querySelector('[data-action=import]').onclick();
    },samples.legacy);
    else await $('#importFile').setInputFiles({name:'old.json',mimeType:'application/json',buffer:Buffer.from(samples.legacy)});
    await $('#toast').filter({hasText:/先升级 Meridian/}).waitFor();
    await page.evaluate(()=>document.querySelector('[data-action=previous]').onclick());
    assert.ok(await $('#prompt').isHidden());
    assert.equal(await overwrite(),false);
    if(!native)assert.equal(await page.evaluate(text=>Mobile.sync.writePlan(text,{backup:true,track(){}}),samples.legacy),false);
    assert.equal(await read(),future);
    assert.equal(await page.evaluate(()=>Mobile.previous()),samples.legacy);
    assert.equal(await page.evaluate(()=>window.writes),0);
    console.log('PASS '+kind+' protects future plan and previous bytes from import, restore and direct writes');
  }
  async function restart(raw,plan){
    await page.reload();await ready();
    const stored=await read(),actual=await state();
    const label=kind+' '+(Object.keys(samples).find(name=>samples[name]===raw)||'restored backup');
    assert.ok(stored===raw,label+' changed stored bytes on read ('+stored?.length+' vs '+raw.length+')');
    same(actual,memory(plan),label+' reloaded plan ('+actual.tasks.length+' tasks)');
    assert.equal(await page.evaluate(()=>window.writes),0);
    if(native)assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),null);
  }
  // Edge can lose a just-seeded 2 MiB file: value when its only document
  // unloads immediately. Check propagation in a script-free peer first.
  const peer=desktop&&engine==='msedge'?await context.newPage():null;
  if(peer){
    await peer.goto(pathToFileURL(path.resolve(__dirname,'../src/template.html')).href);
    await page.bringToFront();
  }
  for(const name of ['limit','legacyLimit','empty','desktop','legacy']){
    const raw=samples[name],plan=JSON.parse(raw);
    await page.evaluate(({key,native,raw})=>{
      if(native)sessionStorage.plan=raw;
      else localStorage.setItem(key,raw);
    },{key,native,raw});
    if(peer)await peer.waitForFunction(([k,value])=>localStorage.getItem(k)===value,[key,raw],{polling:20});
    await restart(raw,plan);
    if(name==='limit'||name==='legacyLimit')assert.equal(Buffer.byteLength(await read()),2097152);
    for(const field of ['monthlyGoals','memos'])assert.equal(Object.hasOwn(plan,field),name==='empty'||name==='limit');
  }

  await peer?.close();
  if(desktop)await $('.task-row[data-id=old]').dblclick();
  else {await click('#top [data-tab=tasks]');await click('[data-edit=old]');}
  const edited=structuredClone(old);
  edited.tasks[0].title='修好收音机';
  await $('#titleField').fill(edited.tasks[0].title);
  await click(desktop?'#editForm .primary':'#sheetSave');
  await $(desktop?'#editor':'#sheet').waitFor({state:'hidden'});
  assert.deepEqual(JSON.parse(await read()),edited);
  const settings=()=>click(desktop?'#viewSettings':'#settings');
  async function backup(){
    await settings();
    let text;
    if(native){
      await click('[data-action=export]');
      text=await page.evaluate(()=>window.outgoing);
    }else{
      const [download]=await Promise.all([page.waitForEvent('download'),click(desktop?'#export':'[data-action=export]')]);
      text=await fs.readFile(await download.path(),'utf8');
    }
    await click(desktop?'#settings .primary':'#sheetCancel');
    assert.deepEqual(JSON.parse(text),await state());
    return text;
  }
  async function restore(text){
    await settings();
    if(native){
      await page.evaluate(value=>window.incoming=value,text);
      await click('[data-action=import]');
    }else await $('#importFile').setInputFiles({name:'Meridian.json',mimeType:'application/json',buffer:Buffer.from(text)});
    await click(desktop?'#confirmBox .primary':'#confirmOK');
    await $(desktop?'#settings':'#sheet').waitFor({state:'hidden'});
    const plan=JSON.parse(text),raw=await read();
    assert.deepEqual(JSON.parse(raw),plan);
    await restart(raw,plan);
    await click(desktop?'[data-main-view=month]':'#nav [data-tab=month]');
    await $('[data-month-goal]').filter({hasText:'听见雨声'}).waitFor();
    await click(desktop?'[data-main-view=memos]':'#nav [data-tab=memos]');
    await $('[data-memo-id]').filter({hasText:'焊好一根线'}).waitFor();
  }
  console.log('PASS '+kind+' v2.0, explicit empty arrays and exact 2 MiB read without writes, legacy edit preserved all fields');
  return {$,click,backup,restore,state,edited};
}

async function run(){
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
  const fixture=await startAuthFixture({assetsDir}),errors=[];
  try{
    const pc=await open(browser,'desktop',fixture.origin,errors);
    const pwa=await open(browser,'pwa',fixture.origin,errors);
    const ios=await open(browser,'ios',fixture.origin,errors);
    const {click,$}=pc;
    await click('[data-main-view=month]');await click('[data-month-add]');
    await $('.mv-goal-editor [name=title]').fill('听见雨声');await click('[data-month-save]');
    await click('[data-main-view=memos]');
    await $('#memoBody').fill('焊好一根线 #学习/模电');await click('[data-memo-send]');
    await click('[data-memo-notes]');await click('[data-memo-write]');
    await $('.mv-dialog textarea').fill('保留原始记录');await click('[data-memo-save]');
    const {memos,monthlyGoals,...rest}=await pc.state();
    assert.deepEqual(rest,pc.edited);
    assert.equal(monthlyGoals[0].month,'2026-12');
    assert.deepEqual(memos[0].tags,['学习/模电']);
    assert.equal(memos[0].annotations[0].text,'保留原始记录');
    await pwa.restore(await pc.backup());
    await pwa.click('[data-memo-ai]');
    await pwa.$('[data-ai-copy]:enabled').waitFor();
    await pwa.$('[data-ai-reply]').fill('这根线是今天的开始。');await pwa.click('[data-ai-save]');
    await pwa.$('#sheet').waitFor({state:'hidden'});
    await ios.restore(await pwa.backup());
    await ios.click('[data-memo-notes]');
    assert.equal(await ios.$('.mv-note').count(),2);
    await ios.$('#memoNote').fill('明天继续');await ios.click('#sheetSave');
    await ios.$('#sheet').waitFor({state:'hidden'});
    await pc.restore(await ios.backup());
    await click('[data-memo-notes]');
    assert.equal(await $('.memo-note').count(),3);
    const final=await pc.state(),notes=final.memos[0].annotations;
    assert.deepEqual(notes.map(n=>[n.source,n.text]),[
      ['user','保留原始记录'],['ai','这根线是今天的开始。'],['user','明天继续']]);
    assert.equal(new Set(notes.map(n=>n.id)).size,3);
    const {memos:finalMemos,monthlyGoals:finalGoals,...legacyFields}=final;
    assert.deepEqual(finalGoals,monthlyGoals);
    assert.deepEqual(legacyFields,pc.edited);
    assert.deepEqual({...finalMemos[0],updatedAt:memos[0].updatedAt,annotations:[notes[0]]},memos[0]);
    assert.deepEqual(errors,[]);
    console.log('PASS '+engine+' '+browser.version()+' desktop → PWA → simulated iOS → desktop with backups, restarts and annotations');
  }finally{await browser.close();await fixture.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
