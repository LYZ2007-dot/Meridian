'use strict';
// Real WebView2, Edge PWA and stdio MCP. Only verify.exe and --verify may
// access this random profile. Never log requests, frames, credentials or plans.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {createHash,randomBytes}=require('node:crypto');
const {tmpdir}=require('node:os');
const {chromium,devices}=require('playwright');
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const {createServer,createMemoryMailer}=require('../sync-server/node-server.cjs');
const {cache,profile,connect}=require('./mcp-client.cjs');
const {createAuthClient,parseSocketMessage}=require('../src/cloud-sync.js');
const assetsDir=path.resolve(__dirname,'../ios/Zhaomu/Web');
const day='2030-05-21';
const key=()=>randomBytes(32).toString('base64url');
const headers=token=>({Authorization:'Bearer '+token});
let stage='setup';

async function until(name,check){
  for(let i=0;i<560;i++){
    if(check())return;
    await delay(25);
  }
  throw Error('Timeout waiting for '+name);
}

async function phone(browser,origin,identifier,password){
  // Independent browser contexts keep both phones online on the same origin.
  const page=await browser.newPage({...devices['iPhone 13'],locale:'zh-CN',reducedMotion:'reduce'});
  page.setDefaultTimeout(10000);
  const updates=[],errors=[];
  let disconnecting=false;
  page.on('pageerror',()=>errors.push('page'));
  page.on('websocket',ws=>{
    if(new URL(ws.url()).pathname!=='/api/ws')errors.push('unexpected socket');
    ws.on('close',()=>{if(!disconnecting)errors.push('unexpected reconnect');disconnecting=false;});
    ws.on('framereceived',({payload})=>{
      const message=parseSocketMessage(payload);
      if(message?.type==='plan_updated')updates.push(message.rev);
      else if(message?.type!=='pong')errors.push('unexpected message');
    });
  });
  const $=selector=>page.locator(selector);
  const ready=()=>page.waitForFunction(()=>Mobile.sync.status.kind==='ready');
  await page.goto(origin);
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  await $('#settings').tap();
  await $('#useAccount').tap();
  await $('#auth-identifier').fill(identifier);
  await $('#auth-password').fill(password);
  await $('#authSubmit').tap();
  await $('#activateAccount').tap();
  await $('#accountName').filter({hasText:identifier}).waitFor();
  assert.equal(await $('#cloudEnabled').isChecked(),false);
  await $('#cloudEnabled').check();
  await ready();
  await $('#sheetCancel').tap();
  await $('#top [data-tab="tasks"]').tap();
  async function add(title,hour){
    await $('#add').tap();
    await $('#titleField').fill(title);
    await $('[data-mode="time"]').tap();
    await $('#startDate').fill(day);
    await $('#startTime').fill(hour+':00');
    await $('#endDate').fill(day);
    await $('#endTime').fill(hour+':30');
    await $('#sheetSave').tap();
    await $('#sheet').waitFor({state:'hidden'});
    await ready();
  }
  return {page,updates,errors,add,ready,allowDisconnect(){disconnecting=true;},
    visible:title=>$('#view [data-edit]').filter({hasText:title}).first().waitFor(),
    titles:()=>page.evaluate(()=>Mobile.data.tasks.map(t=>t.title).sort())};
}

// Same account, separate installations. The original, closed desktop supplies
// MCP's DPAPI session. The second WebView logs in normally, so its PUT can
// actually race PlanWriter instead of sharing one file and one root lock.
function secondDesktop(port,phase){
  const {id,dir}=profile(),file=name=>path.join(dir,name);
  fs.mkdirSync(dir,{recursive:true});
  let app,closed;
  return {
    id,file,
    start(){
      app=spawn(path.join(cache,'verify.exe'),[id,'v2-e2e',String(port),phase],{windowsHide:true,stdio:'ignore'});
      closed=once(app,'close');
    },
    signal:name=>fs.writeFileSync(file(name),'ok'),
    wait:name=>until(name,()=>{
      if(fs.existsSync(file(name)))return true;
      if(app.exitCode!==null)throw Error('verify.exe stopped before '+name);
      return false;
    }),
    async exited(){
      await until('verify.exe exit',()=>app.exitCode!==null);
      assert.equal((await closed)[0],0);
    },
    async close(){
      if(app?.pid&&app.exitCode===null){app.kill();await closed;}
      fs.rmSync(dir,{recursive:true,force:true,maxRetries:8});
    }
  };
}

async function nativeUpgrade(){
  for(const [name,text] of Object.entries(require('./week-plan').upgradeSamples())){
    stage='native backup '+name;
    if(name==='legacyLimit'||name==='limit')assert.equal(Buffer.byteLength(text),2097152);
    const desk=secondDesktop('backup',name);
    let mcp;
    try{
      const plan=desk.file('plan.json');
      fs.writeFileSync(plan,text);
      const before=fs.statSync(plan,{bigint:true});
      desk.start();await desk.wait('loaded');await desk.exited();
      mcp=await connect(desk.id,{},()=>{});
      const results=await mcp.call('list_memos',{archived:'all'});
      assert.equal(results.revision,createHash('sha256').update(text).digest('hex'));
      const sample=JSON.parse(text);
      assert.equal(results.total,sample.memos?.length||0);
      assert.equal((await mcp.call('list_monthly_goals')).total,sample.monthlyGoals?.length||0);
      assert.equal((await mcp.call('list_tasks')).total,sample.tasks.length);
      const after=fs.statSync(plan,{bigint:true});
      assert.deepEqual([before.ino,before.mtimeNs],[after.ino,after.mtimeNs]);
      assert.ok(fs.readFileSync(plan,'utf8')===text&&!fs.existsSync(desk.file('plan.previous.json')));
    }finally{await mcp?.client.close();await desk.close();}
  }
  console.log('PASS WebView2 and stdio MCP read v2.0, explicit empty arrays and exact 2 MiB without rewriting');
}

// Hold the first request before the real HTTP handler reads it. No response,
// ETag or plan is mocked. The subsequent writer must win a genuine CAS.
function holdFirstPut(server){
  const listeners=server.listeners('request'),responses=[];
  let resume;
  function route(req,res){
    const deliver=()=>{for(const fn of listeners)fn.call(server,req,res);};
    if(req.method!=='PUT'||req.url!=='/api/plan')return deliver();
    res.once('finish',()=>responses.push({status:res.statusCode,match:req.headers['if-match']}));
    if(resume)return deliver();
    resume=deliver;
  }
  for(const fn of listeners)server.off('request',fn);
  server.on('request',route);
  let released=false;
  function release(){if(!released&&resume){released=true;resume();}}
  return {responses,release,blocked:()=>!!resume,restore(){
    release();server.off('request',route);
    for(const fn of listeners)server.on('request',fn);
  }};
}

async function collaborate({server,origin,a,b,mcp,read,owner,friend,friendRev}){
  const desk=secondDesktop(new URL(origin).port,'collaborate');
  const page=a.page,$=selector=>page.locator(selector),tap=s=>$(s).tap();
  const remote=async()=>{const res=await read(owner.token);assert.equal(res.status,200);return res.json();};
  // A just-synced closed installation can reuse its snapshot for 3 seconds.
  async function fromMcp(select){
    for(let i=0;i<24;i++){
      const result=await mcp.call('list_memos');
      if(select(result.memos))return result;
      await delay(200);
    }
    throw Error('MCP did not pull the expected account revision');
  }
  const card=()=>$('article[data-memo-id]').filter({hasText:'今天焊好一根线'});
  let companion;
  try{
    stage='desktop month goal and date-only copy';
    assert.equal((await mcp.client.listTools()).tools.length,30);
    desk.start();await desk.wait('planned');
    await page.waitForFunction(()=>Mobile.data.sessions?.some(s=>s.day==='2030-05-21'));
    await a.ready();
    const goalPlan=await remote();
    assert.equal(goalPlan.monthlyGoals[0].month,'2030-05');
    const scheduled=goalPlan.tasks.find(t=>t.title==='完成电路实验');
    assert.equal(scheduled.extendable,false);
    assert.ok(goalPlan.sessions.some(s=>s.day===day&&s.items[0].taskId===scheduled.id));
    await a.visible(scheduled.title);

    stage='PWA linked memos';
    await tap('#nav [data-tab=memos]');
    for(const body of ['旧记里听见雨声 #实验/电路','今天焊好一根线 #实验/电路']){
      await $('#memoComposer').fill(body);await tap('[data-memo-post]');
      await $('[data-memo-id]').filter({hasText:body.split(' ')[0]}).waitFor();
      await a.ready();
    }
    await card().locator('[data-memo-related]').tap();
    await tap('#memoChoices [data-memo-ref]');await $('#memoRefs [data-memo-ref]').waitFor();
    await tap('#sheetCancel');await a.ready();
    desk.signal('linked');await desk.wait('writing');
    const linked=await fromMcp(rows=>rows.some(m=>m.refCount===1));
    const memoId=linked.memos.find(m=>m.refCount===1).id;
    const current=await mcp.call('list_memos',{memoId});
    assert.deepEqual(current.memos[0].refs,[linked.memos.find(m=>m.id!==memoId).id]);
    assert.equal((await mcp.call('list_monthly_goals')).goals[0].id,goalPlan.monthlyGoals[0].id);

    stage='parallel annotation uploads';
    const prompt=await mcp.call('build_insight_prompt',{memoId,perspective:'comfort',related:'none'});
    assert.match(prompt.clipboardText,/今天焊好一根线/);
    assert.doesNotMatch(prompt.clipboardText,/旧记里听见雨声|完成电路实验/);
    const gate=holdFirstPut(server);
    let saved;
    try{
      desk.signal('submit');await until('desktop annotation PUT',gate.blocked);
      saved=await mcp.call('add_memo_annotation',{memoId,revision:prompt.revision,
        source:'ai',perspective:'comfort',text:'先歇一会儿'});
      assert.equal(saved.syncStatus,'synced');
      const won=await read(owner.token),etag=won.headers.get('etag');
      assert.deepEqual((await won.json()).memos.find(m=>m.id===memoId).annotations,[saved.annotation]);
      gate.release();
      await desk.wait('merged');
      const [first,stale,retry]=gate.responses;
      assert.deepEqual(gate.responses.map(r=>r.status),[200,409,200]);
      assert.ok(first.match&&etag&&first.match===stale.match&&etag===retry.match&&etag!==stale.match);
    }finally{gate.restore();}
    await page.waitForFunction(id=>Mobile.data.memos.find(m=>m.id===id)?.annotations.length===2,memoId);
    await a.ready();
    await card().locator('[data-memo-notes]').tap();
    assert.equal(await $('.mv-note').count(),2);
    await tap('#sheetCancel');
    await fromMcp(rows=>rows.some(m=>m.id===memoId&&m.annotationCount===2));
    const notes=(await mcp.call('list_memos',{memoId})).memos[0].annotations;
    assert.equal(new Set(notes.map(n=>n.id)).size,2);
    assert.equal(notes.find(n=>n.source==='ai').id,saved.annotation.id);
    assert.equal(notes.find(n=>n.source==='user').text,'电脑手写批注');
    const ids=rows=>rows.map(n=>n.id).sort();
    const visible=await page.evaluate(id=>Mobile.data.memos.find(m=>m.id===id),memoId);
    assert.deepEqual(ids(visible.annotations),ids(notes));
    assert.deepEqual(ids((await remote()).memos.find(m=>m.id===memoId).annotations),ids(notes));
    console.log('PASS WebView2 goal → PWA linked cards → 30-tool MCP prompt, concurrent manual and AI annotations, 409 and merged retry');

    stage='same-card offline conflict and reconnect';
    const count=()=>server.meridian.socketCount();
    a.allowDisconnect();
    await page.context().setOffline(true);
    await until('offline PWA',()=>count()===2);
    await card().locator('[data-memo-menu]').tap();await tap('[data-memo-act=edit]');
    await $('#memoEdit').fill('手机离线正文');await tap('#sheetSave');
    await $('[data-memo-id]').filter({hasText:'手机离线正文'}).waitFor();
    let pushed;
    const observe=(req,res)=>{
      if(req.url!=='/api/plan'||req.method!=='PUT')return;
      server.off('request',observe);
      res.once('finish',()=>pushed=res.statusCode);
    };
    server.on('request',observe);
    desk.signal('editBody');await desk.wait('edited');
    await until('desktop body uploaded',()=>pushed);assert.equal(pushed,200);
    const conflict=page.waitForResponse(res=>res.url()===origin+'/api/plan'&&res.status()===409);
    await page.context().setOffline(false);await conflict;
    await $('#cloudConflict[open]').waitFor();
    const [download]=await Promise.all([page.waitForEvent('download'),tap('#cloudExport')]);
    const copy=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
    const body=plan=>plan.memos.find(m=>m.id===memoId).body;
    assert.equal(body(copy),'手机离线正文');assert.equal(body(await remote()),'电脑改写正文');
    await tap('#cloudUseRemote');await a.ready();
    await until('PWA reconnected',()=>count()===3);
    const changed=$('[data-memo-id]').filter({hasText:'电脑改写正文'});
    await changed.waitFor();
    await changed.locator('[data-memo-ai]').tap();
    await $('[data-ai-reply]').fill('保留到确认关闭');
    stage='external deletion and unsaved reply';
    const latest=await fromMcp(rows=>rows.some(m=>m.summary==='电脑改写正文'));
    const args={memoId,revision:latest.revision};
    const preview=await mcp.call('delete_memo',args);
    assert.ok(preview.requiresConfirmation&&preview.annotationCount===2);
    const removed=await mcp.call('delete_memo',{...args,confirmSummary:preview.summary});
    assert.equal(removed.deletedAnnotations,2);
    assert.equal(removed.syncStatus,'synced');
    desk.signal('deleted');await desk.wait('removed');
    await $('[data-ai-status]').filter({hasText:'原记录已删除'}).waitFor();
    assert.ok(await $('[data-ai-save]').isDisabled());
    await tap('#sheetCancel');await tap('#confirmCancel');
    assert.equal(await $('[data-ai-reply]').inputValue(),'保留到确认关闭');
    await tap('#sheetCancel');await tap('#confirmOK');await a.ready();
    await changed.waitFor({state:'detached'});
    assert.deepEqual((await remote()).memos.map(m=>m.id),current.memos[0].refs);

    stage='profile switch invalidates stale MCP request';
    companion=await connect(desk.id,{},()=>{});
    const before=await companion.call('list_memos');
    assert.equal(before.memos.length,1);
    desk.signal('leave');await desk.wait('isolated');await desk.exited();
    assert.ok((await companion.raw('create_memo',{revision:before.revision,body:'过期请求'})).isError);
    assert.deepEqual((await companion.call('list_memos')).memos,[]);
    assert.equal((await read(friend.token,friendRev)).status,304);
    assert.deepEqual(b.updates,[friendRev]);
    assert.deepEqual(await b.titles(),['朋友日程']);
    assert.deepEqual(await b.page.evaluate(()=>[Mobile.data.monthlyGoals,Mobile.data.memos]),[[],[]]);
    assert.deepEqual([...a.errors,...b.errors],[]);
    console.log('PASS offline same-card edit, conflict backup and reconnect, external deletion with recoverable reply, profile change, zero cross-account updates');
  }finally{await companion?.client.close();await desk.close();}
}

async function crossDevice(){
  const {id,dir}=profile();
  const file=name=>path.join(dir,name);
  const signal=name=>fs.writeFileSync(file(name),'ok');
  const f=await startAuthFixture({assetsDir});
  const {origin,server}=f;
  let browser,app,closed,mcp,upgrades=0,puts=0,logins=0;
  const sockets=()=>server.meridian.socketCount();
  const wait=name=>until(name,()=>{
    if(fs.existsSync(file(name)))return true;
    if(app.exitCode!==null)throw Error('verify.exe stopped before '+name);
    return false;
  });
  const read=(token,rev)=>fetch(origin+'/api/plan',{headers:{...headers(token),...(rev?{'If-None-Match':rev}:{})}});
  async function snapshot(token,titles){
    const res=await read(token);
    assert.equal(res.status,200);
    const {tasks}=await res.json();
    assert.deepEqual(tasks.map(t=>t.title).sort(),[...titles].sort());
    assert.ok(tasks.every(t=>t.start?.startsWith(day+'T')&&t.end?.startsWith(day+'T')));
    const rev=res.headers.get('etag');
    assert.ok(rev);
    return rev;
  }
  try{
    server.on('upgrade',()=>upgrades++);
    server.prependListener('request',(req,res)=>{
      if(req.url==='/api/auth/login')logins++;
      if(req.url==='/api/plan'&&req.method==='PUT')res.once('finish',()=>{if(res.statusCode===200)puts++;});
    });
    stage='friend registration and subscription';
    browser=await chromium.launch({channel:'msedge'});
    const password=key();
    const friend=await f.register({username:'Friend',email:'friend@example.test',password,inviteCode:await f.invite()});
    const b=await phone(browser,origin,friend.user.username,password);
    await until('B subscription',()=>sockets()===1);
    assert.equal((await read(friend.token)).status,404);

    stage='desktop registration and verified login';
    app=spawn(path.join(cache,'verify.exe'),[id,'v2-e2e',new URL(origin).port],
      {windowsHide:true,stdio:['pipe','ignore','ignore']});
    closed=once(app,'close');
    app.stdin.on('error',()=>{});
    await wait('idle');
    app.stdin.write(await f.invite()+'\n');
    signal('register');
    await wait('code');
    const mail=()=>f.mailer.messages.find(m=>m.to==='one@example.test'&&m.purpose==='register');
    await until('in-memory verification mail',mail);
    app.stdin.end(mail().code+'\n');
    await wait('created');
    await until('desktop upload and subscription',()=>puts===1&&sockets()===2);
    assert.equal(logins,2);
    const desktopPassword='desktop test long password';
    const owner=await createAuthClient({baseUrl:origin}).login({identifier:'DeskOne',password:desktopPassword});
    assert.ok(owner.user.emailVerified);
    const one=['桌面日程'],two=[...one,'手机日程'],three=[...two,'Muse日程'];
    await snapshot(owner.token,one);

    stage='PWA pull and native WS wake';
    const a=await phone(browser,origin,owner.user.username,desktopPassword);
    await a.visible(one[0]);
    await until('three subscriptions',()=>sockets()===3);
    assert.equal(upgrades,3);
    signal('watch');
    await wait('watching');
    await a.add(two[1],'10');
    await wait('pushed');
    await until('desktop exit',()=>app.exitCode!==null&&sockets()===2);
    assert.equal((await closed)[0],0);
    const mobileRev=await snapshot(owner.token,two);
    assert.deepEqual(a.updates,[mobileRev]);
    console.log('PASS verified desktop login → PWA pull → mobile edit → WebView2 WS wake and visible schedule');

    stage='closed desktop DPAPI and MCP push';
    const priorLogins=logins;
    mcp=await connect(id,{},()=>{});
    const status=await mcp.call('get_sync_status');
    assert.ok(status.enabled&&!status.desktopRunning&&status.authMode==='account'&&status.username==='DeskOne');
    const result=await mcp.call('create_task',{title:three[2],start:day+'T11:00',end:day+'T11:30'});
    assert.equal(result.syncStatus,'synced');
    assert.equal(logins,priorLogins);
    await a.visible(three[2]);
    await a.ready();
    const mcpRev=await snapshot(owner.token,three);
    assert.notEqual(mcpRev,mobileRev);
    assert.deepEqual(a.updates,[mobileRev,mcpRev]);
    assert.deepEqual(await a.titles(),[...three].sort());
    console.log('PASS stdio MCP reused desktop DPAPI session → matching WS revision and visible PWA schedule');

    stage='two-way account isolation';
    assert.deepEqual(await b.titles(),[]);
    assert.equal((await read(friend.token)).status,404);
    assert.deepEqual(b.updates,[]);
    await b.add('朋友日程','12');
    await until('B positive control',()=>b.updates.length>0);
    const friendRev=await snapshot(friend.token,['朋友日程']);
    assert.deepEqual(b.updates,[friendRev]);
    assert.deepEqual(await b.titles(),['朋友日程']);
    assert.equal((await read(owner.token,mcpRev)).status,304);
    assert.deepEqual(a.updates,[mobileRev,mcpRev]);
    assert.deepEqual(await a.titles(),[...three].sort());
    assert.deepEqual([...a.errors,...b.errors],[]);
    assert.deepEqual([upgrades,sockets(),puts],[3,2,4]);
    console.log('PASS B received zero A updates, one own update. A retained the same ETag, schedules and WS count');
    await collaborate({server,origin,a,b,mcp,read,owner,friend,friendRev});
  }finally{
    if(app?.pid&&app.exitCode===null){app.kill();await closed;}
    await mcp?.client.close();
    await browser?.close();
    await f.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:8});
  }
}

// Use one origin and the same private directory across actual server restarts.
// Freeze the server clock so the old 30-second SSE ticket cannot expire by itself.
async function migration(){
  stage='legacy snapshot';
  const dataDir=fs.mkdtempSync(path.join(tmpdir(),'meridian-cutover-'));
  const now=Date.now(),legacy=key(),adminSecret=key(),authPepper=key(),mailer=createMemoryMailer();
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  const oldFile=path.join(dataDir,'plan.json');
  let server,origin,port=0;
  async function restart(authMode,planMaintenance){
    await server?.meridian.shutdown();
    server=await createServer({assetsDir,dataDir,authMode,planMaintenance,legacyAccess:'readonly',now:()=>now,
      ...(authMode==='account'?{}:{token:legacy}),...(authMode==='token'?{}:{mailer,adminSecret,authPepper})});
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    port=server.address().port;
    origin='http://127.0.0.1:'+port;
    assert.equal((await createAuthClient({baseUrl:origin}).health()).authMode,authMode);
  }
  const request=(route,options)=>fetch(origin+'/api/'+route,{redirect:'error',signal:AbortSignal.timeout(5000),...options});
  const plan=(token,extra)=>request('plan',{headers:{...headers(token),...extra}});
  const issue=()=>request('events',{headers:{...headers(legacy),Accept:'application/json'}});
  async function admin(route,body,status){
    const res=await request('admin/'+route,{method:'POST',headers:{...headers(adminSecret),'Content-Type':'application/json'},
      body:JSON.stringify(body)});
    assert.equal(res.status,status);
    return res.json();
  }
  const invite=(boundEmail,status=201)=>admin('invites/create',{maxUses:1,note:'',bootstrap:!!boundEmail,
    expiresAt:new Date(now+600000).toISOString(),boundEmail},status);
  const auth=()=>createAuthClient({baseUrl:origin});
  async function register(username,email,inviteCode,password){
    await auth().sendRegisterCode({email,inviteCode});
    await server.meridian.drainMail();
    const {code}=mailer.messages.find(m=>m.to===email&&m.purpose==='register');
    return auth().register({username,email,password,inviteCode,code});
  }
  try{
    await restart('token',false);
    const body=Buffer.from(' {\r\n  "version": 1, "tasks": [],\n  "未来字段": ["梅雨🌦️", "\\u3000", "e\u0301"] }\n');
    const put=(token,condition)=>request('plan',{method:'PUT',body,headers:{...headers(token),...condition,'Content-Type':'application/json'}});
    const initial=await put(legacy,{'If-None-Match':'*'});
    assert.equal(initial.status,200);
    const old=await plan(legacy);
    assert.equal(old.status,200);
    const bytes=Buffer.from(await old.arrayBuffer()),sha=digest(bytes),etag=old.headers.get('etag');
    assert.ok(bytes.equals(body)&&etag&&etag===initial.headers.get('etag'));
    const original=fs.statSync(oldFile,{bigint:true});
    const {ticket}=await (await issue()).json();
    assert.ok(ticket);
    const stream=()=>request('events?ticket='+encodeURIComponent(ticket));
    const live=await stream();
    assert.equal(live.status,200);
    await live.body.cancel();
    async function unchanged(token){
      const res=await plan(token);
      assert.equal(res.status,200);
      const current=Buffer.from(await res.arrayBuffer());
      assert.ok(current.equals(bytes)&&current.length===bytes.length&&digest(current)===sha);
      assert.equal(res.headers.get('etag'),etag);
      assert.equal((await plan(token,{'If-None-Match':etag})).status,304);
      const stat=fs.statSync(oldFile,{bigint:true});
      assert.ok(stat.ino===original.ino&&stat.mtimeNs===original.mtimeNs,'personal snapshot was replaced or rewritten');
    }
    stage='read-only maintenance and unique bootstrap';
    await restart('hybrid',true);
    await unchanged(legacy);
    assert.equal((await put(legacy,{'If-Match':etag})).status,503);
    const email='owner@example.test',password=key();
    const bootstrap=await invite(email);
    assert.equal((await invite(email,409)).error,'bootstrap_unavailable');
    const owner=await register('Owner',email,bootstrap.inviteCode,password);
    await unchanged(owner.token);
    assert.equal((await put(owner.token,{'If-Match':etag})).status,503);
    const other=await register('Other','other@example.test',(await invite()).inviteCode,key());
    const empty=await plan(other.token);
    assert.equal(empty.status,404);
    assert.equal(empty.headers.get('etag'),null);
    assert.deepEqual(await empty.json(),{error:'empty'});
    const users=(await admin('users/list',{},200)).items;
    assert.ok(users.length===2&&users.filter(u=>u.legacyOwner).length===1&&users.find(u=>u.legacyOwner).id===owner.user.id);
    stage='account cutover and restart';
    await restart('account',true);
    for(const res of [await plan(legacy),await issue(),await stream()])assert.equal(res.status,401);
    const fresh=await auth().login({identifier:email,password});
    await unchanged(fresh.token);
    await restart('account',false);
    await unchanged(fresh.token);
    assert.equal((await plan(other.token)).status,404);
    console.log('PASS token → hybrid readonly maintenance → account. Original bytes, SHA-256, ETag and file unchanged, old Bearer and SSE rejected');
  }finally{
    await server?.meridian.shutdown();
    fs.rmSync(dataDir,{recursive:true,force:true,maxRetries:5});
  }
}

nativeUpgrade().then(crossDevice).then(migration).catch(error=>{
  console.error('FAIL '+stage,error.name,error.stack?.split('\n').filter(s=>s.includes('v2-e2e-desktop.cjs')).slice(0,3));
  process.exitCode=1;
});
