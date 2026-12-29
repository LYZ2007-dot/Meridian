'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {pathToFileURL}=require('node:url');
const {chromium,webkit,devices}=require('playwright');
const {openMock}=require('./helpers/mock-openai.cjs');
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const {mixed,expected}=require('./helpers/v21-fixtures.cjs');
const P=require('../src/model');
const engine=process.env.SHIYU_BROWSER||'msedge',assetsDir=path.resolve(__dirname,'../ios/Zhaomu/Web');
const secret='fixture-'+require('node:crypto').randomUUID();
const options={...devices['iPhone 13'],timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce',deviceScaleFactor:1};
const errors=[];
async function pageAt(browser,origin,init,mode='allow'){
  const page=await (await browser.newContext({...options,serviceWorkers:mode})).newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror',()=>errors.push('pageerror'));
  page.on('console',m=>{if(m.text().includes(secret)||m.text().includes('private-fixture-secret'))errors.push('unsafe console');});
  await page.clock.setFixedTime(new Date(expected().now));
  if(init)await page.addInitScript(init);
  await page.addInitScript(raw=>{
    if(!localStorage.getItem('shiyu.planner.v1'))localStorage.setItem('shiyu.planner.v1',raw);
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
  },P.serialize(mixed()));
  await page.goto(origin);
  await page.waitForSelector('#app:not([inert])');
  return page;
}
async function config(page,baseUrl,key=null){
  return page.evaluate(async({baseUrl,key})=>{
    const {configVersion:v}=await Mobile.ai.getConfig();
    const f=document.createElement('input');f.type='password';f.value=key||'';document.body.append(f);
    try{
      const cfg=await Mobile.ai.saveConfig({v,config:{baseUrl,model:'fixture-v1',customPerspectives:[]},keyAction:key?'prompt':'remove'},f);
      return cfg.configVersion;
    }catch(e){return e.code;}
    finally{f.value='';f.remove();}
  },{baseUrl,key});
}
const call=(page,v,test=false)=>page.evaluate(async({v,test})=>{
  try{
    if(test)return (await Mobile.ai.test({v})).connected?'connected':'failure';
    const {system,user}=AiPrompts.build(Mobile.data,{memoId:'current',perspective:'comfort',related:'auto'});
    const r=await Mobile.ai.analyze({v,system,user});
    return r.text==='那根线已经焊好了。先在这里歇一会儿吧。'?'ok':r.text==='<img src="/other">'?'literal':'unexpected';
  }catch(e){return e.code;}
},{v,test});
async function reached(mock){
  for(let i=0;i<200&&!mock.counts().post;i++)await new Promise(r=>setTimeout(r,20));
  assert.equal(mock.counts().post,1);
}
async function timeout(browser,origin,scenario){
  const mock=await openMock();
  try{
    const page=await pageAt(browser,origin);
    const v=await config(page,mock.baseUrl);
    mock.setScenario(scenario);
    const start=Date.now();
    assert.equal(await call(page,v),'timeout');
    const elapsed=Date.now()-start;
    assert.ok(elapsed>=44500&&elapsed<55000);
    assert.equal(mock.counts().post,1);
    await page.close();
    console.log('PASS',scenario,'total deadline',elapsed+'ms');
  }finally{await mock.close();}
}
async function downgraded(browser,origin){
  const file=pathToFileURL(path.join(assetsDir,'index.html')).href;
  for(const [url,init] of [[file,null],[origin,()=>Object.defineProperty(window,'indexedDB',{value:null})],
    [origin,()=>{window.__ZHAOMU_IOS__=true;window.webkit={messageHandlers:{planner:{postMessage:async()=>localStorage.getItem('shiyu.planner.v1')}}};}],
    [origin,()=>{window.__ZHAOMU_IOS__=true;}]]){
    const page=await pageAt(browser,url,init);
    assert.equal(await page.evaluate(()=>Mobile.ai.supported),false);
    if(await page.evaluate(()=>Mobile.missingBridge))await page.evaluate(()=>Mobile.settings());
    else await page.click('#settings');
    await page.click('#aiSettings summary');
    assert.equal(await page.locator('[data-ai-key]').count(),0);
    await page.click('#sheetCancel');
    if(!await page.evaluate(()=>Mobile.missingBridge)){
      await page.click('[data-tab=memos]');await page.click('[data-memo-id=current] [data-memo-ai]');
      await page.click('[data-ai-copy]');
      assert.equal(await page.evaluate(()=>window.copied),expected().prompts[0].clipboardText);
    }
    await page.close();
  }
  const failed=await pageAt(browser,origin,()=>{
    const open=indexedDB.open.bind(indexedDB);
    indexedDB.open=name=>{if(name==='meridian-ai-v2')throw Error('unavailable');return open(name);};
  });
  assert.equal(await failed.evaluate(()=>Mobile.ai.getConfig().catch(e=>e.code)),'storage');
  await failed.click('[data-tab=memos]');await failed.click('[data-memo-id=current] [data-memo-ai]');
  await failed.click('[data-ai-copy]');assert.ok(await failed.evaluate(()=>window.copied.includes('meridian_data')));
  await failed.close();
  const blocked=await browser.newPage(options);
  await blocked.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('storage denied','SecurityError');}}));
  await blocked.goto(file);await blocked.waitForSelector('#readError');
  await blocked.click('[data-tab=memos]');await blocked.fill('#memoComposer','未授权存储');
  await blocked.click('[data-memo-post]');
  assert.equal(await blocked.inputValue('#memoComposer'),'未授权存储');
  assert.equal(await blocked.evaluate(()=>Mobile.ai.supported),false);
  await blocked.close();
  console.log('PASS file, denied storage, missing or failed IDB, simulated iOS and missing bridge');
}
async function exercise(browser,f,mock){
  const {origin}=f;
  const page=await pageAt(browser,origin),$=s=>page.locator(s);
  const out=[];
  page.on('request',r=>{
    if(!r.url().startsWith(origin+'/')&&!r.url().startsWith('blob:'))out.push(new URL(r.url()).origin);
    if(r.url().includes(secret))errors.push('unsafe URL');
  });
  assert.equal(await page.evaluate(()=>Mobile.ai.supported),true);
  assert.equal(await config(page,origin+'/v1',secret),'invalid_config');
  assert.equal(await config(page,mock.baseUrl,'ms_bad'),'invalid_config');
  assert.equal(await config(page,mock.baseUrl,'bad,key'),'invalid_config');
  await page.click('[data-tab=memos]');await page.click('[data-memo-id=current] [data-memo-ai]');
  await page.waitForSelector('[data-ai-copy]:enabled');
  for(const [i,preset] of expected().presets.entries()){
    await page.selectOption('[data-ai-view]',preset.id);
    if(preset.id==='review')await page.click('[data-ai-include]');
    if(preset.id==='custom'){
      await page.click('[data-ai-only]');
      await page.check('[data-ai-old]');
      await page.fill('[data-ai-custom]','想聊聊一起听雨的那十分钟。');
    }
    await page.click('[data-ai-copy]');
    assert.ok(await page.evaluate(t=>window.copied===t,expected().prompts[i].clipboardText),preset.id);
  }
  await page.fill('[data-ai-custom]','');
  await page.selectOption('[data-ai-view]','question');
  await page.click('[data-ai-only]');
  await page.click('[data-ai-copy]');
  assert.equal(await page.evaluate(()=>window.copied.includes('室友')),false);
  await page.check('[data-ai-old]');
  await page.click('[data-ai-copy]');
  assert.equal(await page.evaluate(()=>window.copied),expected().prompts[2].clipboardText);
  await page.fill('[data-ai-reply]','用户确认的批注');await page.click('[data-ai-save]');
  await $('#sheet').waitFor({state:'hidden'});
  await page.click('#settings');await page.click('#aiSettings summary');
  await page.click('[data-ai-add]');await page.fill('[data-ai-title]','随想');
  await page.fill('[data-ai-custom-list] textarea','用平常的语气。');
  await page.click('[data-ai-store]');await $('[data-ai-feedback]').filter({hasText:/已保存/}).waitFor();
  assert.equal((await page.evaluate(()=>Mobile.ai.getConfig())).value.configured,false);
  await page.fill('[data-ai-key]',secret);await page.fill('[data-ai-url]',mock.baseUrl);
  assert.ok(!await $('[data-ai-key]').inputValue());
  await page.fill('[data-ai-key]',secret);await page.fill('[data-ai-model]','fixture-v1');
  await page.click('[data-ai-store]');await $('[data-ai-feedback]').filter({hasText:/已保存/}).waitFor();
  assert.ok(!await $('[data-ai-key]').inputValue());
  await page.click('#sheetCancel');await page.reload();
  const info=await page.evaluate(()=>Mobile.ai.getConfig());
  let v=info.configVersion;
  assert.ok(info.value.hasKey&&info.value.configured&&!JSON.stringify(info).includes(secret));
  assert.equal(await page.evaluate(async({v,url})=>{
    try{await Mobile.ai.saveConfig({v,config:{baseUrl:url,model:'sample',customPerspectives:[]},keyAction:'keep'});}
    catch(e){return e.code;}
  },{v,url:mock.redirectOrigin+'/v1'}),'invalid_config');
  assert.equal(mock.counts().post+mock.counts().options+out.length,0);
  const snapshot=()=>page.evaluate(()=>[MobileProfiles.key,localStorage.getItem(MobileProfiles.key),localStorage.getItem(MobileProfiles.key+'.cloud')]);
  const before=await snapshot();
  assert.equal(await page.evaluate(async v=>{
    const controller=new AbortController();
    controller.abort();
    return Mobile.ai.test({v},controller.signal).catch(e=>e.code);
  },v),'cancelled');
  assert.equal(mock.counts().post+mock.counts().options,0);
  const safe=()=>page.evaluate(async secret=>{
    const inspect=async(name,table)=>{
      const op=indexedDB.open(name);
      const db=await new Promise((res,rej)=>{op.onsuccess=()=>res(op.result);op.onerror=rej;});
      if(!db.objectStoreNames.contains(table)){db.close();return [];}
      const q=db.transaction(table).objectStore(table).getAll();
      const rows=await new Promise((res,rej)=>{q.onsuccess=()=>res(q.result);q.onerror=rej;});
      db.close();return rows;
    };
    const ai=await inspect('meridian-ai-v2','configs');
    if(ai.length!==1||ai[0].profileKey!=='offline'||ai[0].key!==secret)return false;
    const other=[localStorage,sessionStorage,Mobile.data,Mobile.state,window.copied,location.href,document.body.innerText];
    if((await indexedDB.databases?.())?.some(x=>x.name==='meridian-auth-v2'))other.push(await inspect('meridian-auth-v2','sessions'));
    for(const name of await caches.keys()){
      const cache=await caches.open(name);
      for(const req of await cache.keys()){
        if(req.url.includes('/chat/')||req.headers.has('Authorization'))return false;
        other.push(req.url,await (await cache.match(req)).text());
      }
    }
    return !JSON.stringify(other).includes(secret)&&!document.body.innerText.includes('private-fixture-secret');
  },secret);
  assert.ok(await safe());
  console.log('PASS zero outbound, custom settings, canonical endpoint binding and isolated IDB');
  // A cold uncontrolled page guarantees a real CORS preflight. On Windows
  // WebKit a controlled fetch falling through a SW may omit OPTIONS. Exercise
  // the response-denied case and all other requests with the SW active.
  const cold=await pageAt(browser,origin,null,'block');
  const coldVersion=await config(cold,mock.baseUrl,secret);
  const scenarios={
    'cors-deny':'network','cors-allow':'ok','cors-response-deny':'network',ok:'ok',test:'connected',
    redirect302:'network',redirect307:'network',redirect308:'network','redirect-path':'network',
    auth401:'unauthorized',forbidden403:'forbidden',limit429:'rate_limited',fail500:'http_error',
    'at-limit':'ok',overflow:'too_large','chunked-overflow':'too_large','literal-html':'literal',
    ...Object.fromEntries(['bad-json','bad-utf8','html','echo-key','tools','long-answer','empty'].map(s=>[s,'invalid_response']))
  };
  for(const [scenario,code] of Object.entries(scenarios)){
    mock.setScenario(scenario);
    const preflight=['cors-deny','cors-allow'].includes(scenario);
    assert.equal(await call(preflight?cold:page,preflight?coldVersion:v,scenario==='test'),code,scenario);
    const stats=mock.counts();
    assert.equal(stats.redirectTarget,0,scenario);
    if(preflight)assert.ok(stats.options);
    if(scenario==='cors-deny'){assert.equal(stats.post,0);assert.ok(stats.options);continue;}
    assert.equal(stats.post,1,scenario);
    assert.ok(stats.shapeOK&&stats.expectedContext&&stats.authPresent&&!stats.cookiePresent&&!stats.unexpectedPrivate,scenario);
  }
  assert.deepEqual(await snapshot(),before);
  await cold.close();
  console.log('PASS',Object.keys(scenarios).length,'real fetch scenarios including HTTP, CORS, redirects, encoding and byte limits');
  mock.setScenario('cancel');
  const blocked=call(page,v);
  await reached(mock);
  assert.equal(await call(page,v),'busy');
  await page.evaluate(()=>Mobile.ai.cancel());assert.equal(await blocked,'cancelled');
  mock.setScenario('late');
  await page.click('[data-memo-id=current] [data-memo-ai]');await page.click('[data-ai-generate]');
  await reached(mock);
  await page.click('#sheetCancel');
  await page.click('[data-memo-id=period] [data-memo-ai]');
  await page.waitForTimeout(1300);assert.equal(await $('[data-ai-reply]').inputValue(),'');
  await page.click('#sheetCancel');
  mock.setScenario('ok');
  await page.click('[data-memo-id=current] [data-memo-ai]');await page.click('[data-ai-generate]');
  await page.waitForFunction(()=>document.querySelector('[data-ai-reply]').value.length);
  assert.deepEqual(await snapshot(),before);
  const peer=await page.context().newPage();await peer.goto(origin);
  mock.setScenario('late');
  const another=call(page,v,true);
  await reached(mock);
  await peer.evaluate(v=>Mobile.ai.clearConfig({v}),v);
  assert.equal(await another,'stale');
  await page.click('[data-ai-save]');
  assert.deepEqual(await snapshot(),before);
  await page.click('#sheetCancel');await page.click('#confirmOK');
  await peer.close();
  assert.equal(await call(page,v),'stale');
  v=await config(page,mock.baseUrl);
  mock.setScenario('late');
  const late=call(page,v);await reached(mock);
  const newVersion=await config(page,mock.baseUrl.replace('/v1','/api/v1'));
  assert.equal(await late,'stale');
  assert.equal(await call(page,v),'stale');
  assert.notEqual(newVersion,v);
  v=await config(page,mock.baseUrl);
  mock.setScenario('no-key');
  assert.equal(await call(page,v),'ok');assert.equal(mock.counts().authPresent,false);
  assert.ok(out.every(u=>u===new URL(mock.baseUrl).origin));
  console.log('PASS no-key, cancel, busy, close, change card, peer clear and stale response');
  // Sign into a real loopback sync account. AI settings must stay in their own store.
  const password='fixturePassword42';
  const a=await f.register({username:'LocalTester',password,email:'tester@example.test',inviteCode:await f.invite()});
  const login=async()=>{
    await page.evaluate(async password=>{
      await Mobile.sync.request('login',{identifier:'LocalTester',password});
      await Mobile.sync.activateAccount(false);
    },password).catch(e=>{if(!/navigation|destroyed|closed/.test(e.message))throw e;});
    await $('#accountName').waitFor();
  };
  await login();
  assert.ok(!(await page.evaluate(()=>Mobile.ai.getConfig())).value.configured);
  await page.evaluate(plan=>Mobile.change(plan),mixed());
  v=await config(page,mock.baseUrl,secret);
  await page.click('#cloudEnabled');await $('#cloudStatus[data-kind=ready]').waitFor();
  const client=require('../src/cloud-sync').createClient({baseUrl:origin,token:a.token});
  for(const name of ['auth401','forbidden403']){
    mock.setScenario(name);await call(page,v);
    assert.ok(await page.evaluate(()=>Mobile.sync.settings.enabled&&!Mobile.sync.settings.needsLogin));
  }
  mock.setScenario('ok');
  await page.click('#sheetCancel');await page.click('[data-tab=memos]');
  await page.click('[data-memo-id=current] [data-memo-ai]');await page.click('[data-ai-generate]');
  await page.waitForFunction(()=>document.querySelector('[data-ai-reply]').value.length);
  const remote=await client.sync();
  assert.ok(remote.ok&&!JSON.stringify(remote.plan).includes(secret)&&!JSON.stringify(remote.plan).includes('那根线已经'));
  await page.click('[data-ai-save]');await $('#sheet').waitFor({state:'hidden'});
  await page.waitForFunction(()=>Mobile.sync.status.kind==='ready');
  const saved=JSON.stringify((await client.sync()).plan);
  assert.ok(saved.includes('那根线已经')&&!saved.includes(secret)&&!saved.includes(mock.baseUrl));
  await page.click('#settings');
  const download=page.waitForEvent('download');await page.click('[data-action=export]');
  const exported=await fs.readFile(await (await download).path(),'utf8');
  assert.ok(!exported.includes(secret)&&!exported.includes(mock.baseUrl));
  mock.setScenario('late');
  const prior=call(page,v);
  await reached(mock);await page.click('#logout');await page.click('#confirmOK');
  assert.equal(await prior,'stale');await $('#cloudToken').waitFor();
  assert.ok(!(await page.evaluate(()=>Mobile.ai.getConfig())).value.hasKey);
  await login();
  assert.equal((await page.evaluate(()=>Mobile.ai.getConfig())).configVersion,v);
  assert.ok(await page.evaluate(k=>![localStorage,sessionStorage,Mobile.state,Mobile.data].some(s=>JSON.stringify(s).includes(k)),secret));
  console.log('PASS login isolation, cloud 401/403 independence, explicit annotation sync, backup, A → offline → A');
}
async function main(){
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
  const f=await startAuthFixture({assetsDir,emailVerification:false});
  const mock=await openMock();
  try{
    console.log(engine,browser.version());
    await exercise(browser,f,mock);
    const deadlines=Promise.all(['slow-header','slow-body'].map(s=>timeout(browser,f.origin,s)));
    deadlines.catch(()=>{});
    await downgraded(browser,f.origin);
    await deadlines;
    assert.deepEqual(errors,[]);
  }finally{await browser.close();await mock.close();await f.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
