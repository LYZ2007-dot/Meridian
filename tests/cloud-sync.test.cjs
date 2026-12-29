'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {timingSafeEqual} = require('node:crypto');
const Planner = require('../src/model');
const DesktopSync = require('../src/desktop-sync');
const CloudSync = require('../src/cloud-sync');
const {createServer} = require('../sync-server/node-server.cjs');

const token = 'temporary-integration-test-token';
const auth = {Authorization:`Bearer ${token}`};
const task = (id,fields)=>({...Planner.blank(),id,title:id,...fields});
const marker = (id,fields)=>({id,title:id,at:'2026-12-20T10:00',color:'#7d4ec2',...fields});
const initial = (...tasks)=>({...Planner.initial(),tasks});
const edit = (rows,id,fields)=>rows.map(row=>row.id===id?{...row,...fields}:row);
const put = (request,plan,rev)=>request('/api/plan',{
  method:'PUT',headers:{...auth,...(rev?{'If-Match':rev}:{'If-None-Match':'*'})},body:JSON.stringify(plan)
});

test('broken SSE controllers release slots on PUT and heartbeat without interrupting healthy streams',async t=>{
  const {createPlanService}=await import('../sync-server/src/protocol.js');
  let plan;
  const service=createPlanService({read:()=>plan,write:value=>{plan=value;}});
  const request=(url,init)=>service.fetch(new Request('https://fixture.invalid'+url,init));
  const timers=new Set(),controllers=[];
  t.mock.method(globalThis,'setInterval',(callback,ms)=>{
    assert.equal(ms,15000);
    timers.add(callback);
    return callback;
  });
  t.mock.method(globalThis,'clearInterval',callback=>timers.delete(callback));
  const enqueue=ReadableStreamDefaultController.prototype.enqueue;
  t.mock.method(ReadableStreamDefaultController.prototype,'enqueue',function(value){
    if(new TextDecoder().decode(value).startsWith(': connected'))controllers.push(this);
    return enqueue.call(this,value);
  });
  for(let i=0;i<3;i++)await request('/api/events');
  const healthy=(await request('/api/events')).body.getReader();
  await healthy.read();
  controllers[0].error();
  controllers[1].enqueue=()=>{throw Error('peer reset');};
  for(let i=0;i<2;i++){
    const response=await put(request,initial(task('edit'+i)),plan?.rev);
    assert.equal(response.status,200);
    assert.ok(new TextDecoder().decode((await healthy.read()).value).includes(JSON.stringify(plan.rev)));
  }
  assert.equal(timers.size,2);
  controllers[2].enqueue=()=>{throw Error('peer reset during heartbeat');};
  for(const beat of [...timers])beat();
  assert.equal(timers.size,1);
  assert.match(new TextDecoder().decode((await healthy.read()).value),/: heartbeat/);
  await healthy.cancel();
  for(let i=0;i<32;i++)assert.equal((await request('/api/events')).status,200);
  assert.equal((await request('/api/events')).status,503);
  for(const controller of controllers.slice(4))controller.error();
  for(const beat of [...timers])beat();
  assert.equal(timers.size,0);
});

test('ticket validation allows five seconds of edge skew and still enforces expiration',async t=>{
  const {route}=await import('../sync-server/src/protocol.js');
  let clock=1700000000000;
  t.mock.method(Date,'now',()=>clock);
  const request=(path,headers)=>route(new Request('https://fixture.invalid/api/events'+path,{headers}),
    {token,timingSafeEqual,dispatch:()=>new Response('ok')});
  const {ticket}=await (await request('',{...auth,Accept:'application/json'})).json();
  for(const [offset,status] of [[-3,200],[-5,200],[-6,401],[29,200],[30,401]]){
    clock=1700000000000+offset*1000;
    assert.equal((await request('?ticket='+ticket)).status,status);
  }
});

test('malformed responses are distinct from future plans',async()=>{
  for(const body of ['{',JSON.stringify({...initial(),version:2})]){
    const client=CloudSync.createClient({token,fetchImpl:async()=>new Response(body,{headers:{ETag:'"r1"'}})});
    assert.equal((await client.sync()).code,body==='{'?'InvalidResponse':'Incompatible');
  }
});

test('plan reads count BOM bytes, cancel oversize streams and reject malformed UTF-8 on GET and 409',async()=>{
  const headers={ETag:'"raw"'},limit=Planner.MAX_SYNC_BYTES;
  const plan=initial(task('utf8',{title:'汉字'}));
  const prefix=Buffer.from('\uFEFF'+Planner.serialize(plan));
  const over=Buffer.concat([prefix,Buffer.alloc(limit+1-prefix.length,0x20)]);
  assert.equal(over.byteLength,2097153);
  const cut=prefix.indexOf('汉')+1;
  const corrupt=Buffer.from(prefix);
  corrupt[cut]=0xff; // A replacement character would still be a valid task title.
  const sync=(response,options)=>CloudSync.createClient({token,fetchImpl:async()=>response}).sync(options);
  let cancelled=false;
  const body=new ReadableStream({
    start(controller){
      controller.enqueue(over.subarray(0,cut));
      controller.enqueue(over.subarray(cut,limit));
      controller.enqueue(over.subarray(limit));
    },
    pull(controller){controller.error(Error('read past the size limit'));},
    cancel(){cancelled=true;}
  },{highWaterMark:0});
  const overflow=await sync(new Response(body,{headers}));
  assert.equal(overflow.httpStatus,413);
  assert.ok(cancelled);
  assert.equal(overflow.remoteText,undefined);
  for(const stream of [true,false]){
    const response=(bytes,status=200)=>stream?new Response(new ReadableStream({start(c){
      c.enqueue(bytes.subarray(0,cut));c.enqueue(bytes.subarray(cut));c.close();
    }}),{status,headers}):{status,headers:new Headers(headers),arrayBuffer:async()=>Uint8Array.from(bytes).buffer};
    assert.deepEqual((await sync(response(over.subarray(0,limit)))).plan,plan);
    assert.equal((await sync(response(over))).httpStatus,413);
    const clash=await sync(response(prefix),{local:initial(task('local'))});
    assert.equal(clash.code,'Conflict');
    assert.equal(clash.remoteText,prefix.toString('utf8'));
    for(const status of [200,409]){
      const result=await sync(response(corrupt,status),status===409?{base:initial(),baseRev:'"base"',local:plan}:{});
      assert.equal(result.code,'InvalidResponse');
      assert.equal(result.remote,null);
      assert.equal(result.remoteText,undefined);
    }
  }
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'meridian-sync-'));
  const assetsDir = path.join(root,'public');
  const dataDir = path.join(root,'data');
  await fs.mkdir(assetsDir);
  await fs.writeFile(path.join(assetsDir,'index.html'),'<title>Meridian test</title>');
  let server;
  async function stop(){
    const closed = once(server,'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  t.after(async()=>{
    if(server?.listening)await stop();
    await fs.rm(root,{recursive:true,force:true});
  });
  async function start(){
    server = await createServer({token,dataDir,assetsDir});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    return {
      request:(url,options)=>fetch(baseUrl+url,options),
      client:(fetchImpl)=>CloudSync.createClient({baseUrl,token,fetchImpl})
    };
  }
  return {...await start(),stop,start,dataDir};
}

async function readEvent(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let event;
  const parser = CloudSync.createEventParser({onEvent:value=>{event=value;}});
  try{
    const connected=await reader.read();
    assert.match(decoder.decode(connected.value,{stream:true}),/: connected/);
    // Signal to the caller that the stream is subscribed before issuing a PUT.
    return {async next(){
      try{
        while(!event){
          const {done,value}=await reader.read();
          assert.equal(done,false);
          parser.push(decoder.decode(value,{stream:true}));
        }
        return event;
      }finally{await reader.cancel();}
    }};
  }catch(error){
    await reader.cancel();
    throw error;
  }
}

test('Node serves the static PWA, protects API routes and rejects invalid or oversized UTF-8 input',async t=>{
  const {request}=await fixture(t);
  let res = await request('/api/health');
  assert.deepEqual(await res.json(),{ok:true,service:'meridian-sync',protocolVersion:2,authMode:'token',emailVerification:false,realtime:'sse'});
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.match(await (await request('/')).text(),/Meridian test/);
  assert.equal((await request('/plan.json')).status,404);
  for(const url of ['/api/plan','/api/events','/api/events?ticket='+token]){
    res = await request(url);
    assert.equal(res.status,401);
    assert.equal(res.headers.get('cache-control'),'no-store');
  }
  assert.equal((await request('/api/plan',{headers:{Authorization:'Bearer wrong'}})).status,401);
  assert.equal((await request('/api/unknown')).status,404);
  res = await request('/api/plan',{method:'PUT',headers:auth,body:'{}'});
  assert.equal(res.status,428);
  assert.equal(res.headers.get('cache-control'),'no-store');
  const create = {...auth,'If-None-Match':'*'};
  for(const body of ['{','[]','{}',Buffer.from([0xff])]){
    res = await request('/api/plan',{method:'PUT',headers:create,body});
    assert.equal(res.status,400);
  }
  assert.equal((await request('/api/plan',{
    method:'PUT',headers:{...auth,'If-Match':'*'},body:JSON.stringify(initial())
  })).status,400);
  const over = Buffer.alloc(2*1024*1024+1,0x20);
  assert.equal((await request('/api/plan',{method:'PUT',headers:create,body:over})).status,413);
  const chunked = new ReadableStream({start(controller){
    controller.enqueue(over.subarray(0,1024*1024));
    controller.enqueue(over.subarray(1024*1024));
    controller.close();
  }});
  assert.equal((await request('/api/plan',{method:'PUT',headers:create,body:chunked,duplex:'half'})).status,413);
  assert.equal((await request('/api/plan',{headers:auth})).status,404);
});

test('first binding is explicit and Node persists snapshots, revisions and zero-body 304 across restarts',async t=>{
  const fixtureResult = await fixture(t);
  const {client,request,stop,start}=fixtureResult;
  assert.deepEqual(await client().sync(),{ok:true,plan:null,rev:null,status:'empty'});
  const local = initial(task('a',{title:'私人日程'}));
  const pushed = await client().sync({local});
  assert.equal(pushed.status,'pushed');
  const clash = await client().sync({local:initial(task('other'))});
  assert.equal(clash.code,'Conflict');
  assert.equal(clash.local.tasks[0].id,'other');
  assert.deepEqual(clash.remote,Planner.wire(local));
  assert.equal(clash.base,null);
  assert.equal(clash.remoteRev,pushed.rev);
  assert.deepEqual(await client().sync({local:initial()}),{...pushed,status:'pulled'});
  const stale = await put(request,initial(),null);
  assert.equal(stale.status,409);
  assert.equal(stale.headers.get('etag'),pushed.rev);
  assert.deepEqual(await stale.json(),Planner.wire(local));
  await stop();
  const restarted = await start();
  const response = await restarted.request('/api/plan',{headers:{...auth,'If-None-Match':pushed.rev}});
  assert.equal(response.status,304);
  assert.equal(response.headers.get('etag'),pushed.rev);
  assert.equal(response.headers.get('cache-control'),'no-store, no-transform');
  assert.equal((await response.arrayBuffer()).byteLength,0);
  assert.equal((await restarted.client().sync({base:local,baseRev:pushed.rev})).status,'unchanged');
  const updated = await put(restarted.request,initial(task('updated')),pushed.rev);
  assert.equal(updated.status,200);
  assert.notEqual(updated.headers.get('etag'),pushed.rev);
});

test('two offline clients merge different tasks, markers, group names, session items and settings after a 409',async t=>{
  const {client}=await fixture(t);
  const a = client(), b = client();
  const base = {...initial(task('a'),task('b')),markers:[marker('m'),marker('n')],
    sessions:[{id:'s',title:'',day:'2026-12-20',items:[{taskId:'a'},{taskId:'b'}]}]};
  const {rev:baseRev} = await a.sync({local:base});
  const localA = {...base,tasks:edit(base.tasks,'a',{title:'A on desktop'}),markers:edit(base.markers,'m',{title:'M on desktop'}),
    groups:edit(base.groups,0,{name:'Group desktop'}),doneStyle:'slash',
    sessions:[{...base.sessions[0],day:'2026-12-21',items:[{taskId:'a',incomplete:true},{taskId:'b'}]}]};
  const localB = {...base,tasks:edit(base.tasks,'b',{title:'B on phone'}),markers:edit(base.markers,'n',{title:'N on phone'}),
    groups:edit(base.groups,1,{name:'Group phone'}),academicCalendar:{enabled:false,terms:[]},
    sessions:[{...base.sessions[0],items:[{taskId:'a'},{taskId:'b',progress:'page 8'}]}]};
  const first = await a.sync({base,baseRev,local:localA});
  assert.equal(first.status,'pushed');
  const result = await b.sync({base,baseRev,local:localB});
  assert.equal(result.status,'merged');
  assert.deepEqual(result.plan.tasks.map(row=>row.title),['A on desktop','B on phone']);
  assert.deepEqual(result.plan.markers.map(row=>row.title),['M on desktop','N on phone']);
  assert.deepEqual(result.plan.groups.slice(0,2).map(row=>row.name),['Group desktop','Group phone']);
  assert.equal(result.plan.doneStyle,'slash');
  assert.deepEqual(result.plan.academicCalendar,localB.academicCalendar);
  assert.deepEqual(result.plan.sessions,[{...localA.sessions[0],items:[{taskId:'a',incomplete:true},{taskId:'b',progress:'page 8'}]}]);
  assert.deepEqual(await a.sync({base:first.plan,baseRev:first.rev}),{...result,status:'pulled'});
});

test('conflicting drafts, deletions and unknown data survive intact with all three snapshots',async t=>{
  const {client,request}=await fixture(t);
  const a = client(), b = client();
  const base = initial(task('a'));
  const {rev:baseRev} = await a.sync({local:base});
  const remote = initial(task('a',{title:'remote'}));
  const {rev:remoteRev} = await a.sync({base,baseRev,local:remote});
  for(const local of [initial(task('a',{title:'local'})),initial()]){
    const result = await b.sync({base,baseRev,local});
    assert.equal(result.code,'Conflict');
    assert.equal(result.local,local);
    assert.equal(result.base,base);
    assert.deepEqual(result.remote,Planner.wire(remote));
    assert.equal(result.remoteRev,remoteRev);
  }
  const newer = {...remote,version:2,future:{sample:true}};
  let rev = (await put(request,newer,remoteRev)).headers.get('etag');
  const local = initial(task('a',{notes:'keep my draft'}));
  for(const future of [newer,{...remote,tasks:[{...remote.tasks[0],futureField:true}]}]){
    if(future!==newer)rev = (await put(request,future,rev)).headers.get('etag');
    for(const draft of [local,null]){
      const result = await b.sync({base,baseRev,local:draft});
      assert.equal(result.code,'Incompatible');
      assert.equal(result.local,draft);
      assert.deepEqual(result.remote,future);
      assert.equal(result.remoteRev,rev);
    }
    assert.deepEqual(await (await request('/api/plan',{headers:auth})).json(),future);
  }
});

test('racing CAS writes produce one winner and the client caps retries at three',async t=>{
  const {request,client}=await fixture(t);
  const base = initial(task('a'));
  const {rev:baseRev} = await client().sync({local:base});
  const results = await Promise.all(['x','y'].map(id=>put(request,initial(task('a'),task(id)),baseRev)));
  assert.deepEqual(results.map(res=>res.status).sort(),[200,409]);
  const winner = results.find(res=>res.status===200).headers.get('etag');
  assert.equal(results.find(res=>res.status===409).headers.get('etag'),winner);
  const newest = await request('/api/plan',{headers:auth});
  let rev = newest.headers.get('etag'), calls = 0;
  const local = initial(task('a',{notes:'keep this change'}));
  const impatient = client(async(url,options)=>{
    calls++;
    const update = await put(request,initial(task('a'),task(`competing-${calls}`)),rev);
    assert.equal(update.status,200);
    rev = update.headers.get('etag');
    return fetch(url,options);
  });
  const result = await impatient.sync({base,baseRev,local});
  assert.equal(calls,4);
  assert.equal(result.code,'RetryLimit');
  assert.equal(result.remoteRev,rev);
  assert.equal(result.local,local);
  assert.equal(result.remote.tasks[1].id,'competing-4');

  calls = 0;
  const rebase = client(async(url,options)=>{
    if(++calls===2)await put(request,initial(task('a'),task('newest')),rev);
    return fetch(url,options);
  });
  const merged = await rebase.sync({base,baseRev,local});
  assert.equal(merged.status,'merged');
  assert.equal(calls,3);
  assert.deepEqual(merged.plan,initial(task('a',{notes:'keep this change'}),task('newest')));
});

test('Node broadcasts the ETag via Bearer and EventSource ticket, with no private plan in the event',{timeout:5000},async t=>{
  const {request,client}=await fixture(t);
  const abort = new AbortController();
  t.after(()=>abort.abort());
  const url = new URL(await client().eventSourceUrl());
  assert.equal(url.pathname,'/api/events');
  const ticket = url.searchParams.get('ticket');
  assert.notEqual(ticket,token);
  assert.equal((await request(`/api/events?ticket=invalid${ticket}`)).status,401);
  assert.equal((await request(url.pathname+url.search,{headers:{Accept:'application/json'}})).status,401);
  assert.equal((await request(`/api/plan?ticket=${ticket}`)).status,401);
  const ticketResponse = await fetch(url,{signal:abort.signal});
  assert.match(ticketResponse.headers.get('cache-control'),/\bno-store\b/);
  const bearerResponse = await client().openEvents({signal:abort.signal});
  const streams = await Promise.all([bearerResponse,ticketResponse].map(readEvent));
  const sent = performance.now();
  const response = await put(request,initial(task('a',{title:'private title'})),null);
  for(const stream of streams){
    const event = await stream.next();
    assert.equal(event.type,'plan_updated');
    const data = JSON.parse(event.data);
    assert.deepEqual(Object.keys(data),['rev','updatedAt']);
    assert.equal(data.rev,response.headers.get('etag'));
    assert.ok(Number.isFinite(Date.parse(data.updatedAt)));
    assert.doesNotMatch(event.data,/private title/);
  }
  assert.ok(performance.now()-sent<1000,'local SSE should arrive immediately');
});

test('Worker routes assets and authorized API to a SQLite Durable Object with CAS and SSE',{timeout:5000},async t=>{
  const {default:worker,PlanSync} = await import('../sync-server/src/worker.js');
  const {DatabaseSync} = require('node:sqlite');
  const database = new DatabaseSync(':memory:');
  t.after(()=>database.close());
  const comparisons=[];
  Object.defineProperty(crypto.subtle,'timingSafeEqual',{configurable:true,value:(a,b)=>{
    comparisons.push([a.byteLength,b.byteLength]);
    return timingSafeEqual(a,b);
  }});
  t.after(()=>delete crypto.subtle.timingSafeEqual);
  const storage = {sql:{exec(query,...params){
    const statement = database.prepare(query);
    if(query.startsWith('SELECT'))return {toArray:()=>statement.all(...params)};
    statement.run(...params);
  }},async sync(){}};
  let object = new PlanSync({storage}), dispatched = 0;
  const env = {SYNC_TOKEN:token,ASSETS:{fetch:()=>new Response('PWA')},PLANS:{
    idFromName:name=>name,get(id){
      assert.equal(id,'personal-plan');
      dispatched++;
      return object;
    }
  }};
  const request = (url,options)=>worker.fetch(new Request('https://plan.example.com'+url,options),env);
  assert.equal(await (await request('/')).text(),'PWA');
  assert.deepEqual(await (await request('/api/health')).json(),{ok:true,service:'meridian-sync',protocolVersion:2,authMode:'token',emailVerification:false,realtime:'sse'});
  assert.equal((await request('/api/plan')).status,401);
  for(const suffix of ['short',token+'long'])assert.equal((await request('/api/plan',{headers:{Authorization:`Bearer ${suffix}`}})).status,401);
  assert.deepEqual(comparisons,[[32,32],[32,32]]);
  assert.equal(dispatched,0);
  const abort = new AbortController();
  t.after(()=>abort.abort());
  const stream = await readEvent(await request('/api/events',{headers:auth,signal:abort.signal}));
  const seeded = await put(request,initial(task('start')),null);
  const baseRev = seeded.headers.get('etag');
  assert.equal(seeded.status,200);
  assert.equal(seeded.headers.get('cache-control'),'no-store, no-transform');
  assert.equal(JSON.parse((await stream.next()).data).rev,baseRev);
  const results = await Promise.all(['a','b'].map(id=>put(request,initial(task(id)),baseRev)));
  assert.deepEqual(results.map(res=>res.status).sort(),[200,409]);
  const winner = results.find(res=>res.status===200).headers.get('etag');
  const conflict = results.find(res=>res.status===409);
  assert.equal(conflict.headers.get('etag'),winner);
  object = new PlanSync({storage});
  const latest = await request('/api/plan',{headers:auth});
  assert.equal(latest.headers.get('etag'),winner);
  assert.deepEqual(await latest.json(),await conflict.json());
  assert.equal((await request('/api/plan',{headers:{...auth,'If-None-Match':winner}})).status,304);
});

test('public merge preserves group ordering and catches incompatible snapshots and dangling group references',()=>{
  const base = initial(task('a'));
  const local = {...base,groups:[base.groups[1],base.groups[0],base.groups[2]]};
  const remote = {...base,groups:edit(base.groups,2,{name:'Remote group'})};
  const next = DesktopSync.merge(base,local,remote);
  assert.deepEqual(next.groups.map(group=>group.id),[1,0,2]);
  assert.equal(next.groups[2].name,'Remote group');
  assert.throws(()=>DesktopSync.merge(base,local,{...remote,futureKey:true}),DesktopSync.Incompatible);
  assert.throws(()=>DesktopSync.merge(base,local,{...remote,groups:[remote.groups[0],remote.groups[2],remote.groups[1]]}),DesktopSync.Conflict);
  const removed = Planner.removeGroup(base,0,1);
  assert.throws(()=>DesktopSync.merge(base,removed,{...base,tasks:[...base.tasks,task('b')]}),DesktopSync.Conflict);
});

test('browser globals load without Node and SSE parser handles split lines and bounded jitter',async()=>{
  const scripts = ['academic-weeks','memo-utils','model','desktop-sync','cloud-sync'];
  const browser = vm.createContext({});
  for(const script of scripts)vm.runInContext(await fs.readFile(path.join(__dirname,`../src/${script}.js`),'utf8'),browser);
  assert.equal(vm.runInContext('typeof CloudSync.createClient',browser),'function');
  const events=[], retry=[];
  const parser=CloudSync.createEventParser({onEvent:event=>events.push(event),onRetry:ms=>retry.push(ms)});
  for(const chunk of ['\uFEFF: comment\r','\nid: 1\rretry: 2000\r\nevent: plan_',
    'updated\r\ndata: line one\r\ndata: line two\r','\n\r','\ndata: skipped until blank line'])parser.push(chunk);
  assert.deepEqual(events,[{type:'plan_updated',data:'line one\nline two',id:'1'}]);
  assert.deepEqual(retry,[2000]);
  assert.equal(CloudSync.reconnectDelay(2,{random:()=>0.5}),3000);
  assert.equal(CloudSync.reconnectDelay(200,{random:()=>1}),30_000);
});

test('v2 auth surface uses isolated fixed paths, no ambient credentials, abort forwarding, no token on public posts',async()=>{
  const calls=[];
  const baseUrl='https://fixture.invalid';
  const signal=new AbortController().signal;
  const session='ms_'+'A'.repeat(43);
  const user={id:'12345678-1234-4234-8234-123456789abc',username:'Alice',email:'alice@example.test',emailVerified:true};
  const recoveryCode='mr_'+'a'.repeat(32);
  const account={user,token:session};
  const health={ok:true,service:'meridian-sync',protocolVersion:2,authMode:'hybrid',emailVerification:true,realtime:'ws'};
  const login={identifier:'Alice',password:'test password phrase'};
  const register={username:user.username,password:login.password,email:user.email,inviteCode:'mi_'+'v'.repeat(32),code:'012345'};
  const accepted={ok:true,retryAfter:60};
  const cases=[
    ['health','health',null,health,200,false],
    ['login','auth/login',login,account,200,false],
    ['register','auth/register',register,{...account,recoveryCode},201,false],
    ['sendRegisterCode','auth/send-register-code',{email:user.email,inviteCode:register.inviteCode},accepted,202,false],
    ['sendResetCode','auth/send-reset-code',{email:user.email},accepted,202,false],
    ['resetPassword','auth/reset-password',{method:'recovery',identifier:user.username,recoveryCode,newPassword:login.password},
      {ok:true,recoveryCode},200,false],
    ['me','auth/me',null,{user,expiresAt:'2026-12-29T00:00:00.000Z'},200,true],
    ['verifyEmail','auth/verify-email',{code:'012345'},{user},200,true],
    ['sendVerifyCode','auth/send-verify-code',{},accepted,202,true],
    ['changePassword','auth/change-password',{currentPassword:login.password,newPassword:login.password},{ok:true},200,true],
    ['logout','auth/logout',{},{ok:true},200,true],['logoutAll','auth/logout-all',{},{ok:true},200,true]
  ];
  let response;
  const client=CloudSync.createAuthClient({baseUrl,token:session,fetchImpl:async(url,options)=>{
    calls.push([url,options]);return response;
  }});
  for(const [name,endpoint,payload,value,status,privateCall] of cases){
    response=Response.json(value,{status});
    const args=payload&&Object.keys(payload).length?[payload,{signal}]:[{signal}];
    assert.deepEqual(await client[name](...args),value);
    const [url,opts]=calls.at(-1);
    assert.equal(url,baseUrl+'/api/'+endpoint);
    assert.equal(opts.method,payload?'POST':'GET');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.cache,'no-store');
    assert.equal(opts.signal,signal);
    assert.equal(!!opts.headers.Authorization,privateCall);
    if(payload)assert.deepEqual(JSON.parse(opts.body),payload);
  }
  assert.equal(calls.length,cases.length);
});

test('strict health v1 recognition and sanitized errors without network body, credentials or retries',async()=>{
  const baseUrl='https://fixture.invalid';
  const v1={ok:true,service:'meridian-sync'};
  const health=value=>CloudSync.createAuthClient({baseUrl,fetchImpl:async()=>Response.json(value)}).health();
  assert.deepEqual(await health(v1),v1);
  for(const value of [{...v1,protocolVersion:2},{...v1,authMode:'token'},null,{...v1,extra:123}])
    await assert.rejects(health(value),{code:'invalid_response',httpStatus:200,retryAfter:null});
  for(const url of ['http://example.test','https://name:pwd@fixture.invalid','https://fixture.invalid/foo','https://fixture.invalid?x=1'])
    assert.throws(()=>CloudSync.createAuthClient({baseUrl:url}),{code:'invalid_request'});
  const make=fetchImpl=>CloudSync.createAuthClient({baseUrl,fetchImpl});
  await assert.rejects(make().me(),{code:'missing_token',httpStatus:0,retryAfter:null});
  let count=0;
  const rejected=make(async()=>{count++;return Response.json({error:'rate_limited'},{status:429,headers:{'Retry-After':'17'}});});
  await assert.rejects(rejected.register({}),{code:'rate_limited',httpStatus:429,retryAfter:17});
  assert.equal(count,1);
  await assert.rejects(make(async()=>Response.json({error:'private server detail'},{status:502})).health(),
    {code:'invalid_response',httpStatus:502,message:'invalid_response'});
  await assert.rejects(make(async()=>{throw Error('private network detail');}).health(),{code:'network_error',httpStatus:0,message:'network_error'});
  await assert.rejects(make(async()=>{throw Error();}).health({signal:AbortSignal.abort()}),{code:'aborted'});
});

test('auth and WS ticket errors require the exact HTTP status and error pair',async()=>{
  const baseUrl='https://fixture.invalid';
  for(const [status,error] of [
    [400,'invalid_request'],[401,'unauthorized'],[401,'invalid_credentials'],[401,'invalid_ticket'],
    [403,'forbidden_origin'],[403,'legacy_read_only'],[404,'empty'],[405,'method_not_allowed'],
    [409,'bootstrap_unavailable'],[413,'payload_too_large'],[415,'unsupported_media_type'],
    [426,'upgrade_required'],[428,'precondition_required'],[429,'rate_limited'],
    [500,'internal_error'],[503,'unavailable'],[503,'too_many_streams']
  ]){
    for(const httpStatus of new Set([status,401,403,429,502])){
      const fetchImpl=async()=>Response.json({error},{status:httpStatus,headers:{'Retry-After':'7'}});
      const expected={httpStatus,code:httpStatus===status?error:'invalid_response',retryAfter:7};
      await assert.rejects(CloudSync.createAuthClient({baseUrl,fetchImpl,token}).me(),expected);
      await assert.rejects(CloudSync.createClient({baseUrl,fetchImpl,token}).webSocketUrl(),expected);
    }
  }
});

test('WebSocket URL validates one-use ticket format and only application protocol messages are parsed',async()=>{
  const ticket='mw_'+'A'.repeat(43);
  const make=(value,baseUrl='https://fixture.invalid')=>CloudSync.createClient({baseUrl,token,fetchImpl:async(url,init)=>{
    assert.equal(url,baseUrl+'/api/ws-ticket');
    assert.equal(init.method,'POST');
    assert.equal(init.body,'{}');
    assert.ok(init.headers.Authorization==='Bearer '+token);
    return Response.json(value);
  }}).webSocketUrl();
  for(const [base,transport] of [['https://fixture.invalid','wss'],['http://127.0.0.1:8080','ws']]){
    const url=new URL(await make({ticket,expiresIn:30},base));
    assert.equal(url.protocol,transport+':');
    assert.equal(url.pathname,'/api/ws');
    assert.ok(!url.href.includes(token)&&url.searchParams.get('ticket')===ticket);
  }
  for(const invalid of [{ticket,expiresIn:31},{ticket:'mw_bad',expiresIn:30},{ticket:ticket.slice(0,-1)+'B',expiresIn:30}])
    await assert.rejects(make(invalid),{code:'invalid_response'});
  const event={type:'plan_updated',rev:'"12345678-1234-4234-8234-123456789abc:1"',updatedAt:'2026-12-29T00:00:00.000Z'};
  assert.deepEqual(CloudSync.parseSocketMessage('pong'),{type:'pong'});
  assert.deepEqual(CloudSync.parseSocketMessage(JSON.stringify(event)),event);
  for(const v of [null,Buffer.from('pong'),'ping','{',' '.repeat(8193)+JSON.stringify(event),
    JSON.stringify({...event,rev:'W/"rev"'}),JSON.stringify({...event,body:'hidden'}),JSON.stringify({...event,updatedAt:'2026-02-30T00:00:00.000Z'})])
    assert.equal(CloudSync.parseSocketMessage(v),null);
});

test('commit reauthorization runs in CAS order and failed notifications do not undo persisted writes',async()=>{
  const {createPlanService}=await import('../sync-server/src/protocol.js');
  let plan,notices=0;
  const pending=Promise.withResolvers(),entered=Promise.withResolvers();
  const service=createPlanService({
    read:()=>plan,write:p=>{plan=p;},
    authorizeCommit:async p=>{
      if(p.id===1){entered.resolve();await pending.promise;return new Response(null,{status:401});}
    },
    notify:()=>{notices++;throw Error('transient');}
  });
  const update=id=>service.fetch(new Request('https://fixture.invalid/api/plan',{
    method:'PUT',headers:{'If-None-Match':'*'},body:JSON.stringify({version:1,tasks:[],id})
  }),{id});
  const denied=update(1);
  await entered.promise;
  const allowed=update(2);
  pending.resolve();
  assert.equal((await denied).status,401);
  assert.equal((await allowed).status,200);
  assert.equal(JSON.parse(plan.body).id,2);
  assert.equal((await update(3)).status,409);
  assert.equal(notices,1);
});

test('every conditional PUT and raw or expanded pull is checked in UTF-8, including 409 rebase',async()=>{
  const F=require('./helpers/v21-fixtures.cjs');
  const base=F.sized(2097151),baseRev='"base"',local=structuredClone(base),remote=structuredClone(base);
  local.tasks[0].notes+='x';
  remote.tasks[1].notes+='y';
  let calls=[];
  const client=(status,text)=>CloudSync.createClient({token,fetchImpl:async(_,options)=>{
    calls.push(options);
    return new Response(text,{status,headers:{ETag:'"remote"'}});
  }});
  const over=F.sized(2097153);
  const denied=await client(200).sync({base,baseRev,local:over});
  assert.equal(denied.httpStatus,413);
  assert.equal(denied.local,over);
  assert.equal(calls.length,0);
  assert.equal((await client(200).sync({base,baseRev,local})).status,'pushed');
  assert.equal(Buffer.byteLength(calls.pop().body),2097152);
  const clash=await client(409,Planner.serialize(remote)).sync({base,baseRev,local});
  assert.equal(clash.httpStatus,413);
  assert.equal(clash.code,'HTTP');
  assert.equal(clash.local,local);
  assert.deepEqual(clash.remote,remote);
  assert.equal(calls.length,1);
  const expanded=structuredClone(over);
  delete expanded.memos[0].tags;
  for(const raw of [Planner.serialize(over),Planner.serialize(expanded)]){
    const result=await client(200,raw).sync();
    assert.equal(result.httpStatus,413);
    // A raw overflow stops before decoding. A valid wire document that
    // expands past the cap during normalization remains available for review.
    assert.equal(result.remoteText,Buffer.byteLength(raw)>Planner.MAX_SYNC_BYTES?undefined:raw);
  }
  calls=[];
  const merged=await client(200).sync({base,baseRev,local:remote});
  assert.equal(merged.ok,true);
  assert.equal(calls.length,1);
});
