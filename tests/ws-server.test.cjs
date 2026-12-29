'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once,EventEmitter}=require('node:events');
const net=require('node:net');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {randomBytes,createHash,randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {createServer}=require('../sync-server/node-server.cjs');
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const Cloud=require('../src/cloud-sync.js');
const key=()=>randomBytes(32).toString('base64url');
const password='test password for ws';
const auth=token=>({Authorization:'Bearer '+token});
const fields=name=>({username:name,email:name+'@example.test',password});
const next=(ws,type)=>once(ws,type,{signal:AbortSignal.timeout(2500)}).then(([event])=>event);
const signalURL=(baseUrl,token)=>Cloud.createClient({baseUrl,token}).webSocketUrl();
const connect=async url=>{
  const ws=new WebSocket(url);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('timeout')),2500);
    ws.onopen=()=>{clearTimeout(timer);resolve();};
    ws.onerror=()=>{clearTimeout(timer);reject(Error('handshake rejected'));};
  });
  return ws;
};
const ping=async ws=>{
  const p=next(ws,'message');
  ws.send('ping');
  assert.equal((await p).data,'pong');
};
async function server(t,bootstrapName){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'meridian-ws-'));
  let time=Date.now();
  const adminSecret=key(),token=key();
  const options={authMode:'hybrid',token,adminSecret,authPepper:key(),dataDir,now:()=>time};
  let server,origin;
  async function start(planMaintenance){
    server=await createServer({...options,planMaintenance});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
  }
  await start(!!bootstrapName);
  const db=new DatabaseSync(path.join(dataDir,'auth.sqlite'));
  t.after(async()=>{db.close();await server.meridian.shutdown();await fs.rm(dataDir,{recursive:true,force:true});});
  const admin=async(route,body)=>{
    const r=await fetch(origin+'/api/admin/'+route,{method:'POST',headers:{...auth(adminSecret),'Content-Type':'application/json'},
      body:JSON.stringify(body)});
    assert.ok(r.ok);
    return r.json();
  };
  async function create(name,bootstrap=false){
    const data=fields(name);
    const {inviteCode}=await admin('invites/create',{maxUses:1,note:'',bootstrap,expiresAt:new Date(time+600000).toISOString(),
      ...(bootstrap?{boundEmail:data.email}:{})});
    return Cloud.createAuthClient({baseUrl:origin}).register({...data,inviteCode});
  }
  const client=token=>Cloud.createAuthClient({baseUrl:origin,token});
  const url=token=>signalURL(origin,token);
  const plan=(token,title,match)=>fetch(origin+'/api/plan',{
    method:title?'PUT':'GET',
    headers:{...auth(token),'X-Meridian-Principal':JSON.stringify({kind:'token',spaceId:'personal-plan'}),
      'X-Space-Id':'personal-plan',...(title?match?{'If-Match':match}:{'If-None-Match':'*'}:{})},
    ...(title?{body:JSON.stringify({version:1,tasks:[{title}]})}:{})
  });
  const owner=bootstrapName&&await create(bootstrapName,true);
  if(owner){
    await server.meridian.shutdown();
    await start(false);
  }
  return {advance:ms=>{time+=ms;},dataDir,db,server,origin,admin,create,client,url,plan,token,owner};
}

test('shared fixture supports Stage 2 login, mail drain, WS disconnect, reconnect and automatic cleanup',async t=>{
  const fixture=await startAuthFixture();
  t.after(()=>fixture.close());
  const {origin,server,mailer}=fixture;
  const {token}=await fixture.register({...fields('Alice'),inviteCode:await fixture.invite()});
  assert.equal(mailer.messages.length,1);
  const ws=await connect(await signalURL(origin,token));
  await ping(ws);
  assert.equal(server.meridian.socketCount(),1);
  const end=next(ws,'close');
  server.meridian.disconnectSockets();
  assert.equal((await end).code,1001);
  assert.equal(server.meridian.socketCount(),0);
  const again=await connect(await signalURL(origin,token));
  await ping(again);
  const closed=next(again,'close');
  again.close(1000);
  assert.equal((await closed).code,1000);
});

test('three physical spaces isolate GET, CAS and broadcast even with spoofed headers, and hybrid SSE is owner only',async t=>{
  const f=await server(t,'Owner');
  const users=await Promise.all([f.owner,f.create('Alice'),f.create('Bobby')]);
  const sockets=await Promise.all(users.map(async u=>connect(await f.url(u.token))));
  const messages=sockets.map(ws=>{
    const list=[];
    ws.addEventListener('message',e=>{if(e.data!=='pong')list.push(Cloud.parseSocketMessage(e.data));});
    return list;
  });
  const sse=await fetch(f.origin+'/api/events',{headers:auth(f.token)});
  const reader=sse.body.getReader();
  await reader.read();
  const writes=await Promise.all(users.map((u,i)=>f.plan(u.token,'private-'+i)));
  const revs=writes.map(r=>r.headers.get('etag'));
  assert.equal(new Set(revs).size,3);
  const frame=new TextDecoder().decode((await reader.read()).value);
  assert.ok(frame.includes(JSON.stringify(revs[0])));
  assert.ok(!frame.includes(JSON.stringify(revs[1])));
  await reader.cancel();
  for(let i=0;i<3;i++){
    const u=users[i];
    await ping(sockets[i]);
    assert.equal(messages[i].length,1);
    assert.equal(messages[i][0].rev,revs[i]);
    assert.deepEqual(Object.keys(messages[i][0]).sort(),['rev','type','updatedAt']);
    const get=await f.plan(u.token);
    assert.equal((await get.json()).tasks[0].title,'private-'+i);
    const clash=await f.plan(u.token,'invalid',revs[(i+1)%3]);
    assert.equal(clash.status,409);
    assert.equal(clash.headers.get('etag'),revs[i]);
    assert.equal((await clash.json()).tasks[0].title,'private-'+i);
    const file=path.join(f.dataDir,...(i?['spaces',u.user.id]:[]),'plan.json');
    const snap=JSON.parse(await fs.readFile(file,'utf8'));
    assert.equal(snap.rev,revs[i]);
    assert.equal(JSON.parse(snap.body).tasks[0].title,'private-'+i);
  }
  assert.equal((await f.plan(f.token)).headers.get('etag'),revs[0]);
  assert.equal((await f.plan(f.token,'legacy',revs[0])).status,403);
  const closed=next(sockets[1],'close');
  await f.admin('users/disable',{id:users[1].user.id});
  assert.equal((await closed).code,4403);
  await ping(sockets[0]);
  await ping(sockets[2]);
});

test('single-use DELETE RETURNING, expiry, wrong space, no SSE interchange or replay after logout',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  const url=await f.url(token);
  const outcomes=await Promise.allSettled([connect(url),connect(url)]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(outcomes.find(r=>r.status==='rejected').reason.message,'handshake rejected');
  const ws=outcomes.find(r=>r.status==='fulfilled').value;
  assert.equal(f.db.prepare('SELECT count(*) n FROM ws_tickets').get().n,0);
  assert.equal((await raw(url)).status,401);
  const expired=await f.url(token);
  f.advance(30000);
  assert.equal((await raw(expired)).status,401);
  const mismatch=await f.url(token);
  f.db.exec("UPDATE ws_tickets SET space_id='personal-plan'");
  assert.equal((await raw(mismatch)).status,401);
  const active=await f.url(token);
  const ticket=new URL(active).searchParams.get('ticket');
  assert.equal((await fetch(f.origin+'/api/events?ticket='+ticket)).status,401);
  assert.equal((await fetch(f.origin+'/api/events',{headers:auth(token)})).status,403);
  await assert.rejects(f.url(f.token),{code:'realtime_forbidden'});
  const sse=await Cloud.createClient({baseUrl:f.origin,token:f.token}).eventSourceUrl();
  assert.equal((await raw(active.split('?')[0]+new URL(sse).search)).status,401);
  const done=next(ws,'close');
  await f.client(token).logout();
  assert.equal((await done).code,4401);
  assert.equal((await raw(active)).status,401);
  await assert.rejects(f.url(token),{code:'unauthorized'});
});

test('idle expiry and externally revoked sessions are rechecked at broadcast even if no eviction was delivered',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  const open=await connect(await f.url(token));
  await ping(open);
  const active=(await f.client().login({identifier:'Alice',password})).token;
  const closed=next(open,'close');
  const events=[];
  open.onmessage=e=>events.push(e);
  f.db.prepare('UPDATE sessions SET revoked_at=1 WHERE token_hash=?').run(createHash('sha256').update(token).digest('hex'));
  let rev=(await f.plan(active,'post-revoke')).headers.get('etag');
  assert.equal((await closed).code,4401);
  assert.equal(events.length,0);
  const idle=await connect(await f.url(active));
  f.advance(30*86400000);
  const newer=await f.client().login({identifier:'Alice',password});
  const end=next(idle,'close');
  assert.equal((await f.plan(newer.token,'newer',rev)).status,200);
  assert.equal((await end).code,4401);
});

test('only revoked session closes, all-device and password revocation use a version cutoff',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  const login=async()=>(await f.client().login({identifier:'Alice',password})).token;
  const b=await login();
  const first=await connect(await f.url(token)),second=await connect(await f.url(b));
  const ended=next(first,'close');
  await f.client(token).logout();
  assert.equal((await ended).code,4401);
  await ping(second);
  const logout=next(second,'close');
  await f.client(b).logoutAll();
  assert.equal((await logout).code,4401);
  const newer=await login(),changed=await connect(await f.url(newer));
  const done=next(changed,'close');
  await f.client(newer).changePassword({currentPassword:password,newPassword:password+'2'});
  assert.equal((await done).code,4401);
});

test('per-session limits and per-space capacity release on close',async t=>{
  const f=await server(t),a=await f.create('Alice');
  const connections=[];
  for(let i=0;i<32;i++){
    connections.push(await connect(await f.url(a.token)));
    if((i+1)%12===0){
      await assert.rejects(f.url(a.token),{code:'rate_limited',retryAfter:60});
      f.advance(60000);
    }
  }
  assert.equal(f.server.meridian.socketCount(),32);
  assert.equal((await raw(await f.url(a.token))).status,503);
  const end=next(connections[0],'close');
  connections[0].close();
  await end;
  await ping(await connect(await f.url(a.token)));
  const other=await f.create('Bobby');
  await ping(await connect(await f.url(other.token)));
  assert.equal(f.server.meridian.socketCount(),33);
});

test('a fresh login can upgrade past 32 idle expired sockets without a broadcast',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  const idle=[];
  for(let i=0;i<32;i++){
    if(i&&i%12===0)f.advance(60000);
    idle.push(await connect(await f.url(token)));
  }
  f.advance(30*86400000);
  const fresh=await f.client().login({identifier:'Alice',password});
  const url=await f.url(fresh.token);
  assert.equal(f.server.meridian.socketCount(),32);
  const closed=Promise.all(idle.map(ws=>next(ws,'close')));
  await ping(await connect(url));
  assert.ok((await closed).every(event=>event.code===4401));
  assert.equal(f.server.meridian.socketCount(),1);
});

test('capacity checks remove disabled, revoked and closing sockets in one batch and recount competing upgrades',async()=>{
  const {revalidatePeers,requireCapacity}=await import('../sync-server/src/realtime.js');
  const id=randomUUID(),space='user:'+id,rows=[],peers=[],closed=[];
  function add(fields={},readyState=1){
    const session=randomUUID();
    rows.push({id,space_id:space,auth_version:1,session_id:session,version:1,expires_at:100,
      disabled_at:null,revoked_at:null,...fields});
    peers.push({readyState,close(code){this.readyState=2;closed.push(code);},
      deserializeAttachment:()=>({spaceId:space,userId:id,sessionId:session,authVersion:1,expiresAtMs:100})});
  }
  for(let i=0;i<29;i++)add();
  add({disabled_at:1});
  add({revoked_at:1});
  add({},2);
  let queries=0;
  const db={all(sql,...args){queries++;assert.equal(args.length,31);return rows;}};
  await revalidatePeers({db,now:()=>0},peers,space);
  assert.equal(queries,1);
  assert.deepEqual(closed.sort(),[1001,4401,4403]);
  add();add();
  requireCapacity(peers);
  add();
  assert.throws(()=>requireCapacity(peers),{status:503,message:'too_many_streams',headers:{'Retry-After':'30'}});
});

test('shutdown closes the listener before waiting for initialization and rejects a simultaneous Upgrade',{timeout:8000},async t=>{
  const f=await server(t),{token,user}=await f.create('Alice');
  const ws=await connect(await f.url(token));
  const events=await fetch(f.origin+'/api/events',{headers:auth(f.token)});
  const reader=events.body.getReader();
  await reader.read();
  const url=await f.url(token);
  const gate=Promise.withResolvers(),entered=Promise.withResolvers(),realpath=fs.realpath;
  t.mock.method(fs,'realpath',async(file,...args)=>{
    if(path.basename(file)===user.id){entered.resolve();await gate.promise;}
    return realpath(file,...args);
  });
  const request=f.plan(token).catch(()=>null);
  let stopping,listening,settled=false;
  try{
    await entered.promise;
    f.server.prependOnceListener('upgrade',()=>{
      stopping=f.server.meridian.shutdown();
      stopping.then(()=>{settled=true;});
      listening=f.server.listening;
    });
    const status=await new Promise((resolve,reject)=>{
      const req=require('node:http').get(url.replace(/^ws/,'http'),{agent:false,headers:{
        Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Key':randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version':'13'
      }},res=>{res.resume();resolve(res.statusCode);});
      req.on('upgrade',(res,socket)=>{socket.destroy();resolve(res.statusCode);});
      req.on('error',e=>e.code==='ECONNRESET'?resolve(0):reject(e));
    });
    assert.equal(listening,false);
    assert.notEqual(status,101);
    assert.equal(settled,false);
    assert.equal(f.server.meridian.shutdown(),stopping);
  }finally{gate.resolve();}
  await Promise.all([request,stopping,reader.read().catch(()=>null)]);
  assert.equal(f.server.meridian.socketCount(),0);
  if(ws.readyState!==WebSocket.CLOSED)await next(ws,'close');
});

function masked(input,{op=1,fin=true,mask=true,rsv=0,force=0}={}){
  const data=Buffer.from(input);
  const n=force||(data.length<126?0:data.length<65536?2:8);
  const header=Buffer.alloc(2+n);
  header[0]=(fin?128:0)|rsv|op;
  header[1]=(mask?128:0)|(n===8?127:n===2?126:data.length);
  if(n===8)header.writeBigUInt64BE(BigInt(data.length),2);
  if(n===2)header.writeUInt16BE(data.length,2);
  if(!mask)return Buffer.concat([header,data]);
  const salt=randomBytes(4);
  return Buffer.concat([header,salt,data.map((b,i)=>b^salt[i%4])]);
}
async function raw(url,{extra=[],head=Buffer.alloc(0),replace={}}={}){
  const u=new URL(url),socket=net.connect(Number(u.port),'127.0.0.1');
  await once(socket,'connect');
  const key=randomBytes(16).toString('base64');
  const headers={Host:u.host,Connection:'keep-alive, UpGraDe',Upgrade:'websocket','Sec-WebSocket-Key':key,
    'Sec-WebSocket-Version':'13','Sec-WebSocket-Extensions':'permessage-deflate',...replace};
  const request=['GET '+u.pathname+u.search+' HTTP/1.1',...Object.entries(headers).map(([name,value])=>name+': '+value),...extra,'',''].join('\r\n');
  const it=socket[Symbol.asyncIterator]();
  let buffer=Buffer.alloc(0);
  async function read(){
    const part=await it.next();
    assert.ok(!part.done);
    buffer=Buffer.concat([buffer,part.value]);
  }
  socket.setTimeout(2500,()=>socket.destroy());
  socket.write(Buffer.concat([Buffer.from(request),head]));
  while(buffer.indexOf('\r\n\r\n')<0)await read();
  const split=buffer.indexOf('\r\n\r\n');
  const response=buffer.subarray(0,split).toString();
  buffer=buffer.subarray(split+4);
  const status=Number(response.split(' ')[1]);
  if(status===101){
    const accept=createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    assert.ok(response.includes('Sec-WebSocket-Accept: '+accept));
    assert.doesNotMatch(response,/permessage/i);
  }else socket.destroy();
  async function frame(){
    while(buffer.length<2)await read();
    const [type,size]=buffer;
    assert.ok(type&128);
    assert.ok(!(size&128));
    while(buffer.length<size+2)await read();
    const data=buffer.subarray(2,2+size);
    buffer=buffer.subarray(2+size);
    return {op:type&15,data};
  }
  return {socket,status,frame};
}

test('node:net validates handshake before ticket consumption and ignores compression offers',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  const url=await f.url(token);
  let probe=0;
  for(const [options,status] of [
    [{replace:{'Sec-WebSocket-Version':'12'}},426],
    [{replace:{'Sec-WebSocket-Key':'abcd'}},400],
    [{extra:['Sec-WebSocket-Key: '+randomBytes(16).toString('base64')]},400],
    [{extra:['Authorization: Bearer invalid']},400],[{extra:['Cookie: abc=1']},400],
    [{extra:['Sec-WebSocket-Protocol: credential']},400],[{extra:['Origin: null']},403],
    [{extra:['Origin: https://example.test']},403],[{extra:['Content-Length: 4']},400]
  ]){
    probe++;
    const r=await raw(url,options).catch(()=>assert.fail('handshake probe '+probe+' closed without HTTP response'));
    assert.equal(r.status,status);
  }
  assert.equal((await raw(url+'&extra=1')).status,400);
  assert.equal((await raw(url+'&ticket=x')).status,400);
  assert.equal((await raw(url.split('?')[0])).status,401);
  assert.equal((await fetch(url.replace(/^ws/,'http'))).status,426);
  const accepted=await raw(url,{extra:['Origin: '+f.origin]});
  assert.equal(accepted.status,101);
  accepted.socket.destroy();
});

test('node:net head, TCP splits, fragmented text with interleaved binary ping, pong, coalescing and close',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  const {frame,socket}=await raw(await f.url(token),{head:masked('ping')});
  assert.deepEqual(await frame(),{op:1,data:Buffer.from('pong')});
  const part=masked('pi',{fin:false});
  for(const b of part){socket.write(Buffer.of(b));await delay(2);}
  const binary=Buffer.from([0,255,192,1]);
  socket.write(Buffer.concat([masked(binary,{op:9}),masked('',{op:10}),masked('ng',{op:0}),masked('ping')]));
  assert.deepEqual(await frame(),{op:10,data:binary});
  for(let i=0;i<2;i++)assert.deepEqual(await frame(),{op:1,data:Buffer.from('pong')});
  socket.write(masked([3,232],{op:8}));
  assert.deepEqual(await frame(),{op:8,data:Buffer.from([3,232])});
  socket.destroy();
});

test('node:net rejects malformed frames, noncanonical lengths, reserved close codes, invalid UTF-8 and oversized payloads',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  const invalid=[
    [masked('ping',{mask:false}),1002],[masked('ping',{rsv:64}),1002],[masked('x',{op:3}),1002],
    [masked('x',{op:0}),1002],[masked('x',{op:2}),1003],[masked([0xff]),1007],[masked('not ping'),1008],
    [masked('x',{op:9,fin:false}),1002],[masked('x'.repeat(126),{op:9}),1002],
    [masked('x',{force:2}),1002],[masked('ping',{force:8}),1002],
    [Buffer.from([129,255,128,0,0,0,0,0,0,0,1,2,3,4]),1002],
    [Buffer.from([129,255,0,0,0,0,0,1,0,0,1,2,3,4]),1009],
    [masked('x'.repeat(8193)).subarray(0,8),1009],[masked('x'.repeat(8192)),1008],
    [Buffer.concat([masked('x'.repeat(8192),{fin:false}),masked('x',{op:0})]),1009],
    [Buffer.concat([masked('p',{fin:false}),masked('ing')]),1002],
    [masked([0],{op:8}),1002],[masked([3,238],{op:8}),1002],[masked([3,232,0xff],{op:8}),1007]
  ];
  for(const [input,code] of invalid){
    f.advance(60000);
    const {frame,socket}=await raw(await f.url(token),{head:input});
    const response=await frame();
    assert.equal(response.op,8);
    assert.equal(response.data.readUInt16BE(),code);
    socket.destroy();
  }
});

test('drain rechecks the session, replays only the newest revision and still drops a slow peer',async()=>{
  const {peer}=await import('../sync-server/src/node-ws.js');
  const {broadcast}=await import('../sync-server/src/realtime.js');
  const id=randomUUID(),session=randomUUID(),space='user:'+id;
  const p={spaceId:space,userId:id,sessionId:session,authVersion:1,expiresAtMs:100};
  const update=n=>({rev:'"'+id+':'+n+'"',updatedAt:new Date(n).toISOString()});
  for(const revoked of [false,true]){
    const socket=new EventEmitter(),sent=[],peers=new Set();
    socket.write=buf=>{sent.push(buf);return false;};
    socket.end=buf=>sent.push(buf);
    socket.destroy=()=>{};
    const row={id,space_id:space,auth_version:1,session_id:session,version:1,
      expires_at:100,disabled_at:null,revoked_at:null};
    let checks=0;
    const o={now:()=>0,db:{all:()=>{checks++;return [row];}}};
    const {ws}=peer(socket,peers,p,o);
    for(const n of [1,2,3])await broadcast(o,peers,space,update(n));
    assert.equal(sent.length,1);
    if(revoked)row.revoked_at=1;
    socket.emit('drain');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(checks,4);
    assert.equal(sent.length,2);
    if(!revoked){
      assert.deepEqual(Cloud.parseSocketMessage(sent[1].subarray(2).toString()),{type:'plan_updated',...update(3)});
      socket.emit('drain');
      socket.writableLength=65537;
      ws.send('overload');
    }
    assert.equal(peers.size,0);
    assert.equal(sent.at(-1)[0],0x88);
    assert.equal(sent.at(-1).readUInt16BE(2),revoked?4401:1013);
  }
});

test('one batched revalidation per broadcast from attachments, no peers means no query and sends fail independently',async()=>{
  const {broadcast}=await import('../sync-server/src/realtime.js');
  const id=randomUUID(),session=randomUUID(),space='user:'+id;
  const p={spaceId:space,userId:id,sessionId:session,authVersion:1,expiresAtMs:100};
  const closed=[],events=[];
  let calls=0;
  const db={all:async()=>{calls++;return [{id,space_id:space,auth_version:1,session_id:session,version:1,
    expires_at:100,disabled_at:null,revoked_at:null}];}};
  const socket={deserializeAttachment:()=>p,readyState:1,close:code=>closed.push(code),send:data=>events.push(data)};
  const run=peers=>broadcast({db,now:()=>0},peers,space,{rev:'test',updatedAt:'test'});
  await run([]);
  assert.equal(calls,0);
  await run([{...socket,deserializeAttachment:()=>null},{...socket,send:()=>{throw Error();}},socket]);
  assert.equal(calls,1);
  assert.deepEqual(closed,[4401,1011]);
  assert.equal(events.length,1);
});

test('HTTP Upgrade header without a real upgrade event cannot read a snapshot or consume a ticket',async t=>{
  const f=await server(t),{token}=await f.create('Alice');
  assert.equal((await f.plan(token,'private')).status,200);
  const url=await f.url(token);
  const response=await new Promise((resolve,reject)=>{
    require('node:http').get(url.replace(/^ws/,'http'),{headers:{Connection:'close',Upgrade:'websocket'}},res=>{
      res.resume();
      resolve(res.statusCode);
    }).on('error',reject);
  });
  assert.equal(response,426);
  await ping(await connect(url));
});
