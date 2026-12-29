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
  page.on('pageerror',()=>errors.push('page'));
  page.on('websocket',ws=>{
    if(new URL(ws.url()).pathname!=='/api/ws')errors.push('unexpected socket');
    ws.on('close',()=>errors.push('unexpected reconnect'));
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
  await $('[data-tab="tasks"]').tap();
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
  return {updates,errors,add,ready,
    visible:title=>$('#view [data-edit]').filter({hasText:title}).first().waitFor(),
    titles:()=>page.evaluate(()=>Mobile.data.tasks.map(t=>t.title).sort())};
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

crossDevice().then(migration).catch(error=>{
  console.error('FAIL '+stage,error.name,error.stack?.split('\n').filter(s=>s.includes('v2-e2e-desktop.cjs')).slice(0,3));
  process.exitCode=1;
});
