'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {profile,connect} = require('./mcp-client.cjs');
const P = require('../src/model.js');
const {execFile,spawnSync} = require('node:child_process');
const {once} = require('node:events');
const {revisionOf} = require('../mcp/storage.cjs');
const writer = path.resolve(__dirname,'../mcp/PlanWriter.exe');

async function fixture(t,env,onStderr) {
  const {id,dir} = profile();
  const peer = await connect(id,env,onStderr);
  t.after(async()=>{await peer.client.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {...peer,id,dir,file:path.join(dir,'plan.json')};
}
async function loopback(t,handler){
  const server=require('node:http').createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  return 'http://127.0.0.1:'+server.address().port;
}
function enableSync(id,origin){
  const result=spawnSync(writer,['--verify',id,'--sync-test-setup'],
    {input:origin+'\nprivate-fixture-secret\n',windowsHide:true});
  assert.equal(result.status,0);
}
function invokeWriter(id,command,input){
  const proc=spawnSync(writer,['--verify',id,...command],{input,windowsHide:true,encoding:'utf8'});
  assert.equal(proc.status,0,'isolated PlanWriter call failed');
  return proc.stdout;
}
function fixtureCiphertext(entropy){
  const encrypted=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "Add-Type -AssemblyName System.Security; $u=[Text.Encoding]::UTF8; "+
    "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($u.GetBytes('ms_'+('A'*43)),"+
    "$u.GetBytes([Console]::In.ReadToEnd()),'CurrentUser'))"],{input:entropy,windowsHide:true,encoding:'utf8'});
  assert.equal(encrypted.status,0);
  return encrypted.stdout.trim();
}

test('a legacy DPAPI root cannot use a saved account session to upload the offline plan',async t=>{
  let hits=0;
  const {id,dir,call}=await fixture(t);
  const {revision}=await call('create_task',{title:'不允许上传'});
  const serverUrl=await loopback(t,(_,res)=>{hits++;res.writeHead(404).end();});
  const encryptedToken=fixtureCiphertext(serverUrl),generation='7'.repeat(32);
  for(const authMode of [undefined,'token']){
    fs.writeFileSync(path.join(dir,'sync-state.json'),JSON.stringify({authMode,serverUrl,enabled:true,encryptedToken,generation}));
    const status=await call('get_sync_status');
    assert.ok(!status.enabled&&status.lastError==='InvalidState');
    const list=await call('list_tasks');
    assert.equal(list.syncStatus,'invalid_state');
    assert.equal(list.revision,revision);
    const direct=spawnSync(writer,['--verify',id,'--sync-request'],{windowsHide:true,
      input:JSON.stringify({profileEpoch:'0'.repeat(32),generation,revision})});
    assert.notEqual(direct.status,0);
  }
  assert.equal(hits,0);
});

test('MCP rejects the old plan and delete preview if the first read races a switch to a disabled account',async t=>{
  const {id,dir}=profile();
  fs.mkdirSync(dir,{recursive:true});
  // Switch immediately after the real Writer has released plan.lock, before
  // storage sees the read result. The new account never starts a sync.
  const hook=path.join(dir,'switch.cjs');
  fs.writeFileSync(hook,String.raw`const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
    const run=cp.execFile, next=path.join(__dirname,'next.json');
    cp.execFile=(exe,args,opts,reply)=>run(exe,args,opts,(...result)=>{
      if(args.includes('--read-context')&&fs.existsSync(next))
        fs.renameSync(next,path.join(__dirname,'active-profile.json'));
      reply(...result);
    });`);
  const {client,call,raw}=await connect(id,{NODE_OPTIONS:'--require="'+hook.replaceAll('\\','/')+'"'});
  t.after(async()=>{await client.close();fs.rmSync(dir,{recursive:true,force:true});});
  const {task,revision}=await call('create_task',{title:'仅属于旧档案'});
  const userId=require('node:crypto').randomUUID(),serverUrl='http://127.0.0.1:1';
  const profileKey=revisionOf(JSON.stringify([serverUrl,userId]));
  const account=path.join(dir,'profiles',profileKey);
  fs.mkdirSync(account,{recursive:true});
  fs.writeFileSync(path.join(account,'sync-state.json'),JSON.stringify({
    enabled:false,generation:'2'.repeat(32),serverUrl,username:'新档案',userId,authMode:'account',
    encryptedToken:fixtureCiphertext(serverUrl+'\n'+userId)
  }));
  fs.writeFileSync(path.join(account,'plan.json'),JSON.stringify(P.initial()));
  for(const [i,name] of ['list_tasks','delete_task'].entries()){
    if(i){
      fs.writeFileSync(path.join(dir,'active-profile.json'),JSON.stringify({profileKey:null,profileEpoch:'3'.repeat(32)}));
      assert.equal((await call('list_tasks')).revision,revision);
    }
    fs.writeFileSync(path.join(dir,'next.json'),JSON.stringify({profileKey,profileEpoch:String(i+1).repeat(32)}));
    const result=await raw(name,i?{taskId:task.id,revision}:{});
    assert.ok(result.isError);
    assert.match(result.content[0].text,/档案已切换/);
    assert.ok(!JSON.stringify(result).includes(task.title));
    const status=await call('get_sync_status');
    assert.ok(status.username==='新档案'&&!status.enabled&&!status.needsLogin&&!status.lastError);
    assert.equal((await call('list_tasks')).total,0);
  }
});

test('a local undo during the initial GET or CAS conflict prevents the next PUT',async t=>{
  const {id,file,call}=await fixture(t);
  const methods=[],empty=P.serialize(P.initial());
  const remote={...P.initial(),tasks:[{...P.blank(),title:'另一台设备'}]};
  const {revision}=await call('create_task',{title:'即将被撤销'});
  const undo=expected=>invokeWriter(id,[],'undo_last_change\n'+expected+'\n'+'0'.repeat(32)+'\n'+empty);
  const origin=await loopback(t,(req,res)=>{
    methods.push(req.method);
    if(methods.length===1){
      undo(revision);
      return res.writeHead(404).end();
    }
    if(req.method==='GET')return res.writeHead(200,{ETag:'"base"'}).end(empty);
    req.resume().on('end',()=>{
      if(req.headers['if-match']==='"base"'){
        undo(revisionOf(fs.readFileSync(file)));
        return res.writeHead(409,{ETag:'"remote"'}).end(JSON.stringify(remote));
      }
      res.writeHead(200,{ETag:'"unexpected"'}).end();
    });
  });
  enableSync(id,origin);
  const first=await call('list_tasks');
  assert.equal(first.syncStatus,'pending_retry');
  assert.equal(first.total,0);
  assert.deepEqual(methods,['GET']);
  assert.equal((await call('list_tasks')).syncStatus,'synced');
  const retry=await call('create_task',{title:'撤销并发写入'});
  assert.equal(retry.syncStatus,'pending_retry');
  assert.deepEqual(methods,['GET','GET','PUT']);
  assert.equal(fs.readFileSync(file,'utf8'),empty);
});

test('401/403 survives a concurrent Finish, ignores oversized or stalled bodies and spares a replaced credential',async t=>{
  const {id,dir,call}=await fixture(t);
  const state=()=>JSON.parse(fs.readFileSync(path.join(dir,'sync-state.json')));
  let requests=0;
  const origin=await loopback(t,(_,res)=>{
    requests++;
    const {generation}=state();
    if(requests===1)enableSync(id,origin); // Fresh DPAPI ciphertext.
    else{
      const result=invokeWriter(id,['--sync-finish'],JSON.stringify({
        generation,profileEpoch:'0'.repeat(32),revision:revisionOf(''),rev:null,plan:null,error:requests===2?'Offline':null
      }));
      assert.equal(JSON.parse(result),true);
    }
    assert.notEqual(state().generation,generation);
    if(requests===2)return res.writeHead(401).end(Buffer.alloc(2*1024*1024+1));
    res.writeHead(403,{'Content-Length':1234}).flushHeaders();
  });
  enableSync(id,origin);
  assert.equal((await call('list_tasks')).syncStatus,'pending_retry');
  assert.ok(!state().needsLogin);
  for(const count of [2,3]){
    if(count===3)enableSync(id,origin);
    const start=Date.now();
    assert.equal((await call('list_tasks')).syncStatus,'unauthorized');
    assert.ok(Date.now()-start<3500,'waited for an error body');
    assert.ok(state().needsLogin&&state().lastError==='Unauthorized');
    assert.equal((await call('list_tasks')).syncStatus,'unauthorized');
    assert.equal(requests,count);
  }
});

test('streaming plan responses enforce the UTF-8 byte limit without Content-Length and time out stalled bodies',async t=>{
  const {id,file,call}=await fixture(t);
  const plan=JSON.stringify({...P.initial(),tasks:[{...P.blank(),title:'刚好达到上限'}]});
  const remaining=2*1024*1024-Buffer.byteLength(plan);
  let hits=0;
  const origin=await loopback(t,(_,res)=>{
    hits++;
    res.writeHead(200,{ETag:'"remote"'});
    res.write(plan);
    if(hits===2)return; // No final chunk.
    res.end(' '.repeat(remaining+(hits===1?1:0)));
  });
  enableSync(id,origin);
  assert.equal((await call('list_tasks')).total,0);
  assert.equal(fs.existsSync(file),false);
  const started=Date.now();
  assert.equal((await call('list_tasks')).syncStatus,'pending_offline');
  assert.ok(Date.now()-started<6000);
  assert.equal(fs.existsSync(file),false);
  const accepted=await call('list_tasks');
  assert.equal(accepted.syncStatus,'synced');
  assert.equal(accepted.tasks[0].title,'刚好达到上限');
  assert.equal(hits,3);
});

test('identical profiles fence writes, both delete previews, undo and legacy Writer commands',async t=>{
  const {id,dir,file,call,raw}=await fixture(t);
  const {task,revision:start}=await call('create_task',{title:'不得跨档案'});
  const {memo,revision:mid}=await call('create_memo',{body:'不得跨档案的卡',revision:start});
  const {goal}=await call('create_monthly_goal',{title:'不得跨档案的目标',month:'2026-12',revision:mid});
  const {marker,revision}=await call('create_marker',{title:'独立标记',at:'2026-12-25T10:00'});
  const text=fs.readFileSync(file,'utf8');
  const targets=[
    ['delete_task',{taskId:task.id,confirmTitle:task.title,revision}],
    ['delete_marker',{markerId:marker.id,confirmTitle:marker.title,revision}],
    ['delete_memo',{memoId:memo.id,confirmSummary:memo.summary,revision}],
    ['delete_monthly_goal',{goalId:goal.id,confirmTitle:goal.title,revision}]
  ];
  for(const [name,args] of targets)assert.ok((await call(name,args)).requiresConfirmation);
  const ptr=path.join(dir,'active-profile.json'),profileEpoch='1'.repeat(32);
  const userId=require('node:crypto').randomUUID(),serverUrl='http://127.0.0.1:1';
  const profileKey=revisionOf(JSON.stringify([serverUrl,userId]));
  const account=path.join(dir,'profiles',profileKey);
  fs.mkdirSync(account,{recursive:true});
  const config=path.join(account,'sync-state.json');
  const state={enabled:false,generation:'2'.repeat(32),serverUrl,username:'测试用户',userId,authMode:'account',
    needsLogin:true,lastError:'Unauthorized',email:'unsafe@example.test',ticket:'sensitive'};
  fs.writeFileSync(config,JSON.stringify(state));
  fs.writeFileSync(path.join(account,'plan.json'),text);
  fs.writeFileSync(ptr,JSON.stringify({profileKey,profileEpoch}));
  const status=await raw('get_sync_status');
  const {localNow,timeZone,...info}=status.structuredContent;
  assert.deepEqual(info,{enabled:false,desktopRunning:false,serverOrigin:serverUrl,lastSyncedAt:null,pendingOffline:false,
    lastError:'Unauthorized',username:'测试用户',authMode:'account',needsLogin:true});
  assert.ok(!JSON.stringify(status).includes(userId)&&!JSON.stringify(status).includes(profileKey));
  assert.doesNotMatch(JSON.stringify(status),/unsafe|@|sensitive|ticket|email|profile|generation|revision|token|password/i);
  for(const [name,args] of targets)assert.ok((await raw(name,args)).isError);
  assert.ok((await raw('create_task',{title:'跨档案',revision})).isError);
  assert.ok((await raw('undo_last_change',{revision})).isError);
  assert.equal((await call('list_tasks')).revision,revision);
  assert.ok((await raw('undo_last_change',{revision})).isError);
  assert.ok((await raw('delete_task',targets[0][1])).isError);
  assert.equal((await call('list_tasks')).revision,revision);
  for(const [name,args] of targets)assert.ok((await call(name,args)).requiresConfirmation);
  const invoke=(extra,input)=>spawnSync(writer,['--verify',id,...extra],{input,encoding:'utf8',windowsHide:true});
  const ctx=invoke(['--read-context'],'{}');
  assert.equal(ctx.status,0);
  assert.deepEqual(JSON.parse(ctx.stdout),{text,profileEpoch});
  for(const line of ['','0'.repeat(32)+'\n']){
    const attempt=invoke([],'update_task\n'+revision+'\n'+line+JSON.stringify(P.initial()));
    assert.equal(attempt.status,3);
  }
  assert.notEqual(invoke(['--previous'],JSON.stringify({profileEpoch:'0'.repeat(32),revision})).status,0);
  assert.notEqual(invoke(['--read-context'],'{"path":"other"}').status,0);
  assert.equal(fs.readFileSync(file,'utf8'),text);
  assert.equal(fs.readFileSync(path.join(account,'plan.json'),'utf8'),text);
  const added=await call('create_task',{title:'独立撤销'});
  assert.equal((await call('undo_last_change',{revision:added.revision})).revision,revision);
  for(const change of [{username:'unsafe@example.test'},{serverUrl:'https://secret@fixture.invalid'},{userId:require('node:crypto').randomUUID()}]){
    fs.writeFileSync(config,JSON.stringify({...state,...change}));
    const reply=await raw('get_sync_status');
    assert.equal(reply.structuredContent.lastError,'InvalidState');
    assert.doesNotMatch(JSON.stringify(reply),/@|secret|unsafe|ticket|sensitive/i);
  }
  for(const bad of ['{','{}','null',JSON.stringify({profileEpoch}),JSON.stringify({profileKey:'../',profileEpoch}),
      JSON.stringify({profileKey:null,profileEpoch:'0'.repeat(32)})]){
    fs.writeFileSync(ptr,bad);
    assert.ok((await raw('list_tasks')).isError);
    assert.ok((await raw('create_task',{title:'禁止静默降级'})).isError);
    assert.equal((await call('get_sync_status')).lastError,'InvalidState');
    assert.equal(fs.readFileSync(file,'utf8'),text);
  }
  fs.writeFileSync(ptr,JSON.stringify({profileKey:null,profileEpoch:'3'.repeat(32)}));
  assert.equal(invoke([],'create_task\n'+revision+'\n'+JSON.stringify(P.initial())).status,3);
  assert.equal((await call('list_tasks')).revision,revision);
  assert.ok((await raw('undo_last_change',{revision})).isError);
  assert.equal(fs.readFileSync(file,'utf8'),text);
});

test('unauthorized plan requests persist a local stop even when the HTTP response is private',async t=>{
  let hits=0;
  const origin=await loopback(t,(req,res)=>{hits++;res.writeHead(403).end('sensitive@example.test');});
  const {id,call,raw,dir}=await fixture(t);
  enableSync(id,origin);
  const {generation}=JSON.parse(fs.readFileSync(path.join(dir,'sync-state.json')));
  for(const extra of [{profileEpoch:'a'.repeat(32)},{url:origin},{Authorization:'bad'}]){
    const res=spawnSync(writer,['--verify',id,'--sync-request'],{windowsHide:true,input:JSON.stringify({generation,...extra})});
    assert.notEqual(res.status,0);
  }
  assert.equal(hits,0);
  const result=await raw('list_tasks');
  assert.equal(result.structuredContent.syncStatus,'unauthorized');
  assert.doesNotMatch(JSON.stringify(result),/sensitive|example|Bearer/);
  const state=await call('get_sync_status');
  assert.ok(state.needsLogin&&state.lastError==='Unauthorized');
  await call('create_task',{title:'本机继续编辑'});
  assert.equal((await call('list_tasks')).total,1);
  assert.equal(hits,1);
});

test('locked MCP reads never observe the Windows replacement gap during repeated PlanWriter commits',async t=>{
  const {id,dir,file,call}=await fixture(t);
  const day={start:'2026-12-25',end:'2026-12-26'};
  const {revision}=await call('create_task',{title:'保留',day:day.start});
  // Force the missing-target window under an incompatible Windows file handle.
  const lock=fs.openSync(path.join(dir,'plan.lock'),'r');
  const held=file+'.held';
  fs.renameSync(file,held);
  const blocked=call('list_tasks');
  try{await new Promise(resolve=>setTimeout(resolve,250));}
  finally{fs.renameSync(held,file);fs.closeSync(lock);}
  assert.equal((await blocked).total,1);
  const plan=JSON.parse(fs.readFileSync(file));
  async function writeLoop(){
    let expected=revision;
    for(let n=0;n<24;n++){
      plan.tasks[0].location='房间'+n;
      const text=JSON.stringify(plan);
      await new Promise((resolve,reject)=>{
        const proc=execFile(writer,['--verify',id],{windowsHide:true,timeout:5000},
          error=>error?reject(Error('PlanWriter commit failed')):resolve());
        proc.stdin.on('error',reject);
        proc.stdin.end('update_task\n'+expected+'\n'+text);
      });
      expected=revisionOf(text);
    }
    return expected;
  }
  async function readLoop(name,args){
    for(let n=0;n<24;n++)assert.equal((await call(name,args)).total,1);
  }
  const [last]=await Promise.all([writeLoop(),readLoop('list_tasks'),readLoop('get_schedule',day)]);
  assert.equal((await call('list_tasks')).revision,last);
});

test('UTF-8 sync limit blocks oversized commits and historical PUTs but allows exactly 2 MiB',async t=>{
  const {id,dir,file,call,raw}=await fixture(t);
  const limit=2*1024*1024;
  const plan=P.validate({...P.initial(),tasks:Array.from({length:14},(_,i)=>({
    ...P.blank(),title:'中文'+i,notes:i<13?'文'.repeat(50000):''
  }))});
  const remaining=limit-Buffer.byteLength(P.serialize(plan));
  plan.tasks[13].notes='字'.repeat(Math.floor(remaining/3))+'x'.repeat(remaining%3);
  const exact=P.serialize(plan);
  assert.equal(Buffer.byteLength(exact),limit);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,exact);
  const taskId=plan.tasks[0].id;
  assert.equal((await call('list_tasks')).revision,revisionOf(exact));
  const offline=await call('update_task',{taskId,revision:revisionOf(exact),location:'x'});
  assert.equal(fs.statSync(file).size,limit+1);
  const puts=[];
  const origin=await loopback(t,(req,res)=>{
    if(req.method==='GET')return res.writeHead(404).end();
    let bytes=0;
    req.on('data',chunk=>bytes+=chunk.length).on('end',()=>{
      puts.push(bytes);
      if(bytes<=limit)res.writeHead(200,{ETag:'"ok"'}).end();
      // An oversized PUT would stall and be misreported as Offline.
    });
  });
  enableSync(id,origin);
  // The original, potentially indented text must also fit when it is
  // passed back to Finish unchanged. Whitespace alone can cross the cap.
  const original=fs.readFileSync(file),spaced='{ '+exact.slice(1);
  fs.writeFileSync(file,spaced);
  const padded=await call('list_tasks');
  assert.equal(padded.syncStatus,'too_large');
  assert.equal(padded.revision,revisionOf(spaced));
  assert.equal(revisionOf(fs.readFileSync(file)),padded.revision);
  fs.writeFileSync(file,original);
  const historical=await call('list_tasks');
  assert.equal(historical.revision,offline.revision);
  assert.equal(historical.syncStatus,'too_large');
  const status=await call('get_sync_status');
  assert.equal(status.lastError,'TooLarge');
  assert.equal(status.pendingOffline,false);
  assert.deepEqual(puts,[]);
  const fixed=await call('update_task',{taskId,revision:offline.revision,location:''});
  assert.equal(fixed.syncStatus,'synced');
  assert.equal(fixed.revision,revisionOf(exact));
  assert.deepEqual(puts,[limit]);
  const denied=await raw('update_task',{taskId,revision:fixed.revision,location:'x'});
  assert.ok(denied.isError);
  assert.match(denied.content[0].text,/已开启云同步.*2 MiB.*UTF-8/);
  assert.equal(revisionOf(fs.readFileSync(file)),fixed.revision);
  assert.deepEqual(puts,[limit]);
});

test('concurrent task and marker confirmations cannot arm each other, survive a revision change or outlive ten minutes',async t=>{
  // Advance only the stdio child's clock, with no production test hooks.
  const {id,dir}=profile();
  fs.mkdirSync(dir,{recursive:true});
  const clock=path.join(dir,'clock.cjs');
  fs.writeFileSync(clock,"const now=Date.now; Date.now=()=>now()+(require('fs').existsSync(__filename+'.expired')?601000:0);");
  const {client,call,raw}=await connect(id,{NODE_OPTIONS:'--require="'+clock.replaceAll('\\','/')+'"'});
  t.after(async()=>{await client.close();fs.rmSync(dir,{recursive:true,force:true});});
  const {task,revision:start}=await call('create_task',{title:'测试事项'});
  const {memo,revision:mid}=await call('create_memo',{body:'测试卡',revision:start});
  const {goal}=await call('create_monthly_goal',{title:'测试目标',month:'2026-12',revision:mid});
  const {marker,revision}=await call('create_marker',{title:'测试时间点',at:'2026-12-25T10:00'});
  const targets=[
    ['delete_task',{taskId:task.id,confirmTitle:task.title}],
    ['delete_marker',{markerId:marker.id,confirmTitle:marker.title}],
    ['delete_memo',{memoId:memo.id,confirmSummary:memo.summary}],
    ['delete_monthly_goal',{goalId:goal.id,confirmTitle:goal.title}]
  ];
  for(const [name,args] of targets){
    const both=await Promise.all([call(name,{...args,revision}),call(name,{...args,revision})]);
    for(const reply of both)assert.ok(reply.requiresConfirmation&&!reply.changed);
  }
  const next=await call('update_task',{taskId:task.id,revision,location:'新地点'});
  for(const [name,args] of targets)assert.ok((await raw(name,{...args,revision})).isError);
  assert.ok((await raw('delete_task',{...targets[0][1],revision:next.revision})).isError);
  assert.equal((await call('list_tasks')).revision,next.revision);
  for(const [name,args] of targets)assert.ok((await call(name,{...args,revision:next.revision})).requiresConfirmation);
  fs.writeFileSync(clock+'.expired','');
  for(const [name,args] of targets)
    assert.ok((await call(name,{...args,revision:next.revision})).requiresConfirmation);
  assert.equal((await call('list_tasks')).total,1);
  assert.equal((await call('list_markers')).total,1);
});

test('DPAPI rejects a substituted loopback origin and corrupted ciphertext without sending or logging secrets',async t=>{
  let stderr='',hitsA=0,hitsB=0;
  const {raw,call,id,dir}=await fixture(t,{},chunk=>stderr+=chunk);
  await call('create_task',{title:'本地保留'});
  const a=await loopback(t,(_,res)=>{hitsA++;res.writeHead(404).end();});
  const b=await loopback(t,(_,res)=>{hitsB++;res.writeHead(404).end();});
  enableSync(id,a);
  const file=path.join(dir,'sync-state.json');
  const original=JSON.parse(fs.readFileSync(file));
  const damaged=Buffer.from(original.encryptedToken,'base64');
  damaged[damaged.length-1]^=1;
  for(const change of [{serverUrl:b},{encryptedToken:damaged.toString('base64')}]){
    const state={...original,...change};
    fs.writeFileSync(file,JSON.stringify(state));
    const list=await raw('list_tasks');
    const status=await raw('get_sync_status');
    assert.equal(list.structuredContent?.total,1);
    assert.ok(status.structuredContent?.lastError);
    assert.equal(hitsA,0);
    assert.equal(hitsB,0);
    const output=JSON.stringify([list,status])+stderr+fs.readFileSync(path.join(dir,'mcp-history.log'),'utf8');
    for(const secret of [original.encryptedToken,state.encryptedToken,'private-fixture-secret'])
      assert.ok(!output.includes(secret),'sensitive value in MCP output or logs');
    assert.ok(!/encryptedToken|Bearer|Exception|stack|\\n\s+at\s|\n\s+at\s/i.test(output));
  }
});
test('MCP syncs when desktop is closed, preserves offline writes and never returns credentials',async t=>{
  const {call,raw,id,dir,file}=await fixture(t);
  const {createServer}=require('../sync-server/node-server.cjs');
  const assetsDir=path.join(dir,'public'),dataDir=path.join(dir,'remote');
  const token='private-fixture-secret';
  fs.mkdirSync(assetsDir,{recursive:true});
  const server=await createServer({token,dataDir,assetsDir});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const origin='http://127.0.0.1:'+server.address().port;
  enableSync(id,origin);
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const phone={...P.initial(),tasks:[{...P.blank(),title:'手机录入'}]};
  const url=origin+'/api/plan';
  const put=await fetch(url,{method:'PUT',headers:{...headers,'If-None-Match':'*'},body:JSON.stringify(phone)});
  assert.equal(put.status,200);
  const pulled=await call('list_tasks');
  assert.equal(pulled.tasks[0].title,'手机录入');
  const added=await call('create_task',{title:'云端可见'});
  assert.equal(added.syncStatus,'synced');
  const remote=await fetch(url,{headers});
  assert.deepEqual(await remote.json(),JSON.parse(fs.readFileSync(file)));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'sync-base.json'))),JSON.parse(fs.readFileSync(file)));
  const state=await raw('get_sync_status');
  assert.equal(state.structuredContent.authMode,'token');
  assert.equal(state.structuredContent.username,null);
  assert.doesNotMatch(JSON.stringify(state),/"token":|secret|encrypted|serverUrl|Bearer/i);
  assert.equal(state.structuredContent.enabled,true);
  assert.equal(state.structuredContent.desktopRunning,false);
  assert.equal(state.structuredContent.serverOrigin,origin);
  assert.ok(state.structuredContent.lastSyncedAt);
  assert.equal(state.structuredContent.pendingOffline,false);
  server.close();
  server.closeAllConnections();
  await once(server,'close');
  const offline=await call('create_task',{title:'断网保留'});
  assert.equal(offline.syncStatus,'pending_offline');
  assert.equal((await call('get_sync_status')).pendingOffline,true);
  assert.ok(JSON.parse(fs.readFileSync(file)).tasks.some(t=>t.title==='断网保留'));
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'mcp-history.log'),'utf8'),/token|secret|Bearer/i);
  assert.equal((await call('list_tasks')).total,3);
  // A dirty local snapshot must merge against the original baseline even
  // when the phone changed during the outage.
  const baseline=JSON.parse(fs.readFileSync(path.join(dir,'sync-base.json')));
  const localEdit=await call('update_task',{taskId:baseline.tasks[0].id,revision:offline.revision,title:'本机离线更改'});
  assert.equal(localEdit.syncStatus,'pending_offline');
  server.listen(Number(new URL(origin).port),'127.0.0.1');
  await once(server,'listening');
  const next=structuredClone(baseline);
  next.tasks[0].title='手机离线更改';
  const external=await fetch(url,{method:'PUT',headers:{...headers,'If-Match':remote.headers.get('etag')},body:JSON.stringify(next)});
  assert.equal(external.status,200);
  const conflict=await call('create_task',{title:'冲突时保留本机写入'});
  assert.equal(conflict.syncStatus,'conflict');
  assert.equal((await call('get_sync_status')).lastError,'Conflict');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'sync-base.json'))),baseline);
  assert.ok(JSON.parse(fs.readFileSync(file)).tasks.some(t=>t.title==='本机离线更改'));
  assert.deepEqual(await (await fetch(url,{headers})).json(),next);
});
test('MCP honors proxy settings, allows a slow CAS merge, and bounds stalled requests',async t=>{
  const methods=[];
  const base={...P.initial(),tasks:[{...P.blank(),title:'base'}]};
  const remote={...base,tasks:[{...base.tasks[0],title:'remote edit'}]};
  let merged,stall=false,connectCount=0;
  const proxy=require('node:http').createServer((req,res)=>{
    methods.push(req.method);
    assert.equal(req.url,'/api/plan');
    if(stall)return;
    if(req.method==='GET')return res.writeHead(200,{ETag:'"r1"'}).end(JSON.stringify(base));
    let body='';
    req.setEncoding('utf8').on('data',chunk=>body+=chunk).on('end',()=>{
      if(req.headers['if-match']==='"r1"'){
        setTimeout(()=>res.writeHead(409,{ETag:'"r2"'}).end(JSON.stringify(remote)),1400);
      }else{
        assert.equal(req.headers['if-match'],'"r2"');
        merged=JSON.parse(body);
        setTimeout(()=>res.writeHead(200,{ETag:'"r3"'}).end(),1400);
      }
    });
  });
  proxy.on('connect',(req,socket)=>{
    assert.equal(req.url,'fixture.invalid:443');
    assert.ok(!req.headers.authorization);
    socket.on('error',error=>assert.equal(error.code,'ECONNRESET'));
    connectCount++;
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
  });
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  t.after(()=>{proxy.close();proxy.closeAllConnections();});
  const address='http://127.0.0.1:'+proxy.address().port;
  const {id,call}=await fixture(t,{HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:address,NO_PROXY:'127.0.0.1'});
  function setup(origin){
    const child=spawnSync(path.resolve(__dirname,'../mcp/PlanWriter.exe'),['--verify',id,'--sync-test-setup'],
      {input:origin+'\nproxy-fixture-key\n',windowsHide:true});
    assert.equal(child.status,0);
  }
  setup(address);
  assert.equal((await call('list_tasks')).total,1);
  assert.equal((await call('create_task',{title:'local edit'})).syncStatus,'synced');
  assert.deepEqual(methods,['GET','PUT','PUT']);
  assert.deepEqual(merged.tasks.map(task=>task.title).sort(),['local edit','remote edit']);
  stall=true;
  const start=Date.now();
  assert.equal((await call('create_task',{title:'keep offline'})).syncStatus,'pending_offline');
  assert.ok(Date.now()-start<6000);
  setup('https://fixture.invalid');
  await call('list_tasks');
  assert.equal(connectCount,1);
});

test('stdio discovery, offline persistence, preview, delete, exact undo and restart',async t=>{
  const {client,call,raw,id,dir,file} = await fixture(t);
  const {tools} = await client.listTools();
  assert.equal(tools.length,30);
  const calendar=tools.find(t=>t.name==='update_academic_calendar').inputSchema;
  assert.equal(calendar.properties.confirmReplace.type,'boolean');
  assert.deepEqual(calendar.required,['revision']);
  assert.equal(calendar.additionalProperties,false);
  assert.equal(tools.filter(t=>t.annotations.readOnlyHint).length,12);
  assert.equal((await call('list_tasks')).total,0);
  assert.equal(fs.existsSync(file),false);
  const title = '写作业 📘';
  const result = await call('create_task',{title,notes:'第一行\n第二行',start:'2026-12-24T23:30',end:'2026-12-25T01:00'});
  const taskId = result.task.id;
  assert.equal(JSON.parse(fs.readFileSync(file)).tasks[0].title,title);
  const next = await call('continue_task',{taskId,day:'2026-12-26',progress:'第二题',revision:result.revision});
  const {revision} = next;
  // Even a client sending the right title without a preview cannot skip it.
  const preview = await call('delete_task',{taskId,revision,confirmTitle:title});
  assert.ok(preview.requiresConfirmation);
  assert.match(preview.localNow,/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
  assert.ok(preview.timeZone);
  assert.equal(preview.placements,2);
  assert.ok((await raw('delete_task',{taskId,revision,confirmTitle:'其他'})).isError);
  assert.equal((await call('list_tasks')).total,1);
  const deleted = await call('delete_task',{taskId,revision,confirmTitle:title});
  assert.equal((await call('list_tasks')).total,0);
  const restart = await connect(id);
  t.after(()=>restart.client.close());
  assert.ok((await restart.raw('undo_last_change',{revision:deleted.revision})).isError);
  assert.equal((await restart.call('list_tasks')).revision,deleted.revision);
  const undo = await restart.call('undo_last_change',{revision:deleted.revision});
  assert.equal(undo.revision,revision);
  assert.ok((await raw('undo_last_change',{revision})).isError);
  const found = (await restart.call('list_tasks',{taskId})).tasks[0];
  assert.equal(found.notes,'第一行\n第二行');
  assert.equal(found.placements[1].progress,'第二题');
  const log = fs.readFileSync(path.join(dir,'mcp-history.log'),'utf8');
  assert.equal(log.trim().split('\n').length,4);
  assert.ok(!log.includes(title));
});
test('separate MCP processes cannot overwrite one another, audit undo rejects an intervening desktop save',async t=>{
  const {id,call,raw,file} = await fixture(t);
  const second = await connect(id);
  t.after(()=>second.client.close());
  const {task,revision} = await call('create_task',{title:'并发'});
  assert.equal((await second.call('list_tasks')).revision,revision);
  const attempts = await Promise.all([raw,second.raw].map((request,i)=>
    request('update_task',{taskId:task.id,revision,location:'房间 '+i})));
  assert.equal(attempts.filter(x=>x.isError).length,1);
  const read = await call('list_tasks');
  assert.equal(read.tasks[0].location,attempts.find(x=>!x.isError).structuredContent.task.location);
  const copy = JSON.parse(fs.readFileSync(file));
  copy.tasks[0].notes='后续手动修改';
  fs.writeFileSync(file,JSON.stringify(copy));
  const after = await second.call('list_tasks',{taskId:task.id});
  assert.equal(after.tasks[0].notes,'后续手动修改');
  assert.ok((await raw('undo_last_change',{revision:after.revision})).isError);
  assert.ok((await raw('set_outcome',{taskId:task.id,revision:read.revision,outcome:'done'})).isError);
  assert.ok((await raw('update_task',{taskId:task.id,title:'无版本'})).isError);
});
test('invalid arguments, newer schema and corrupted files are never overwritten', async t=>{
  const {raw,dir,file} = await fixture(t);
  assert.ok((await raw('create_task',{title:'测试',other:true})).isError);
  assert.ok((await raw('create_task',{title:333})).isError);
  assert.ok((await raw('create_task',{title:'测试',start:'2026-02-30T09:00',end:'2026-02-30T10:00'})).isError);
  assert.ok((await raw('not_a_tool')).isError);
  fs.mkdirSync(dir,{recursive:true});
  const legacy=P.serialize(P.initial());
  fs.writeFileSync(file,'\uFEFF'+legacy);
  assert.equal((await raw('list_tasks')).structuredContent.revision,revisionOf(legacy));
  for(const bytes of [Buffer.from('\uFEFF'+legacy,'utf16le'),Buffer.from('\uFEFF'),Buffer.from([0xff])]){
    fs.writeFileSync(file,bytes);
    assert.ok((await raw('list_tasks')).isError);
    assert.deepEqual(fs.readFileSync(file),bytes);
  }
  for (const body of ['', '{"tasks":', JSON.stringify({...P.initial(),version:2}),JSON.stringify({...P.initial(),newField:'未来数据'}),JSON.stringify({...P.initial(),doneStyle:'future'})]) {
    fs.writeFileSync(file,body);
    assert.ok((await raw('create_task',{title:'禁止'})).isError);
    assert.equal(fs.readFileSync(file,'utf8'),body);
  }
});
test('MCP preserves doneStyle setting across writes and accepts legacy plans without doneStyle', async t=>{
  const {call,dir,file} = await fixture(t);
  fs.mkdirSync(dir,{recursive:true});
  // Legacy plan.json without doneStyle is immediately writable.
  fs.writeFileSync(file,JSON.stringify(P.initial()));
  const first = await call('create_task',{title:'旧版兼容'});
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file,'utf8')),'doneStyle'),false);
  // Plan with doneStyle='slash' is writable and preserved across MCP writes & undo.
  const withSlash = P.validate({...JSON.parse(fs.readFileSync(file,'utf8')),doneStyle:'slash'});
  fs.writeFileSync(file,JSON.stringify(withSlash));
  const listed = await call('list_tasks');
  const marked = await call('set_outcome',{taskId:first.task.id,outcome:'done',revision:listed.revision});
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).doneStyle,'slash');
  await call('undo_last_change',{revision:marked.revision});
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).doneStyle,'slash');
});
test('MCP preserves time markers across writes & undo, and rejects unknown marker fields', async t=>{
  const {call,raw,dir,file} = await fixture(t);
  fs.mkdirSync(dir,{recursive:true});
  const markers = [
    {id:'m-concert',title:'演唱会开抢',at:'2026-12-18T12:00',color:'#7d4ec2'},
    {id:'m-night',title:'凌晨抢票',at:'2026-12-19T00:45',color:'#c24782'}
  ];
  const initialPlan = P.validate({...P.initial(),markers});
  fs.writeFileSync(file,JSON.stringify(initialPlan));
  const created = await call('create_task',{title:'下午会议',start:'2026-12-18T11:00',end:'2026-12-18T13:00'});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).markers,markers);
  const updated = await call('update_task',{taskId:created.task.id,location:'A301',revision:created.revision});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).markers,markers);
  await call('undo_last_change',{revision:updated.revision});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).markers,markers);
  // Unknown field inside markers must block overwrite.
  const futureBody = JSON.stringify({...initialPlan,markers:[{...markers[0],futureFlag:true}]});
  fs.writeFileSync(file,futureBody);
  assert.ok((await raw('create_task',{title:'禁止覆写'})).isError);
  assert.equal(fs.readFileSync(file,'utf8'),futureBody);
});
test('MCP preserves per-occurrence incomplete across writes and undo', async t=>{
  const {call,dir,file} = await fixture(t);
  fs.mkdirSync(dir,{recursive:true});
  const baseTask = {...P.blank(),title:'单次红叉'};
  const plan = P.validate({...P.initial(),tasks:[baseTask],sessions:[
    {id:'s1',title:'',start:'2026-12-20T14:00',end:'2026-12-20T15:00',items:[{taskId:baseTask.id,incomplete:true}]}
  ]});
  fs.writeFileSync(file,JSON.stringify(plan));
  const listed = await call('list_tasks');
  assert.equal(listed.tasks[0].outcome,'unmarked');
  assert.equal(listed.tasks[0].placements[0].incomplete,true);
  const continued = await call('continue_task',{taskId:baseTask.id,start:'2026-12-21T14:00',end:'2026-12-21T15:00',revision:listed.revision});
  const saved = JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(saved.sessions[0].items[0].incomplete,true);
  assert.equal(Object.hasOwn(saved.sessions[1].items[0],'incomplete'),false);
  const cancelled = await call('cancel_placement',{taskId:baseTask.id,placementId:continued.task.placements[1].placementId,revision:continued.revision});
  assert.equal(cancelled.task.outcome,'unmarked');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).sessions[0].items[0].incomplete,true);
  await call('undo_last_change',{revision:cancelled.revision});
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).sessions.length,2);
});
test('MCP preserves academicCalendar across writes/undo and rejects unknown nested fields', async t=>{
  const {call,raw,dir,file} = await fixture(t);
  fs.mkdirSync(dir,{recursive:true});
  // Legacy plan without academicCalendar stays writable and canonical.
  fs.writeFileSync(file,JSON.stringify(P.initial()));
  const first = await call('create_task',{title:'校历兼容任务'});
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file,'utf8')),'academicCalendar'),false);

  // Plan with custom academicCalendar is writable and preserved across writes & undo.
  const customCal = {
    enabled: false,
    terms: [{name:'自定义学期',startDate:'2026-09-07',weeks:16,type:'term'}]
  };
  const withCal = P.validate({...JSON.parse(fs.readFileSync(file,'utf8')),academicCalendar:customCal});
  fs.writeFileSync(file,JSON.stringify(withCal));
  const listed = await call('list_tasks');
  const marked = await call('set_outcome',{taskId:first.task.id,outcome:'done',revision:listed.revision});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).academicCalendar,customCal);
  await call('undo_last_change',{revision:marked.revision});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).academicCalendar,customCal);

  // Unknown fields inside academicCalendar or terms are protected against overwrite.
  for (const future of [
    {...withCal,academicCalendar:{...customCal,futureField:1}},
    {...withCal,academicCalendar:{enabled:true,terms:[{...customCal.terms[0],futureTermField:1}]}},
    {...withCal,academicCalendar:{enabled:true,terms:[{...customCal.terms[0],type:'future'}]}}
  ]) {
    const body = JSON.stringify(future);
    fs.writeFileSync(file,body);
    assert.ok((await raw('create_task',{title:'禁止覆写'})).isError);
    assert.equal(fs.readFileSync(file,'utf8'),body);
  }
});
test('MCP time markers CRUD, confirmation delete, undo and audit log privacy over stdio', async t=>{
  const {call,raw,dir,file} = await fixture(t);
  const title = '演唱会开抢 🎵';
  const created = await call('create_marker',{title,date:'2026-12-25',time:'12:00'});
  const markerId = created.marker.id;
  assert.equal(created.marker.color,'#7d4ec2');
  assert.equal(created.marker.at,'2026-12-25T12:00');
  assert.equal(created.changed,true);
  // Schedule query includes the marker, free time ignores it
  const sched = await call('get_schedule',{start:'2026-12-25',end:'2026-12-26'});
  assert.equal(sched.markers.length,1);
  assert.equal(sched.markers[0].id,markerId);
  assert.equal((await call('find_free_time',{start:'2026-12-25T11:00',end:'2026-12-25T13:00'})).slots[0].minutes,120);
  // Update requires current revision and validates color
  assert.ok((await raw('update_marker',{markerId,color:'#1f8a7d'})).isError);
  assert.ok((await raw('update_marker',{markerId,revision:created.revision,color:'bad'})).isError);
  const updated = await call('update_marker',{markerId,revision:created.revision,time:'12:30',color:'#1F8A7D'});
  assert.equal(updated.marker.at,'2026-12-25T12:30');
  assert.equal(updated.marker.color,'#1f8a7d');
  // Delete requires preview first; passing confirmTitle directly cannot skip preview
  const preview = await call('delete_marker',{markerId,revision:updated.revision,confirmTitle:title});
  assert.equal(preview.requiresConfirmation,true);
  assert.equal(preview.changed,false);
  assert.equal(preview.markerId,markerId);
  assert.equal(preview.title,title);
  assert.ok((await raw('delete_marker',{markerId,revision:updated.revision,confirmTitle:'错误标题'})).isError);
  const deleted = await call('delete_marker',{markerId,revision:updated.revision,confirmTitle:title});
  assert.equal(deleted.deletedMarkerId,markerId);
  assert.equal((await call('list_markers')).total,0);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file,'utf8')),'markers'),false);
  // Undo restores deleted marker; audit log never records marker title
  const undone = await call('undo_last_change',{revision:deleted.revision});
  assert.equal(undone.undone,'delete_marker');
  assert.equal((await call('list_markers')).markers[0].title,title);
  const log = fs.readFileSync(path.join(dir,'mcp-history.log'),'utf8');
  assert.ok(!log.includes(title));
  assert.ok(log.includes('\tcreate_marker\t'));
  assert.ok(log.includes('\tupdate_marker\t'));
  assert.ok(log.includes('\tdelete_marker\t'));
});
test('MCP academic calendar query, week lookup, write and undo over stdio', async t=>{
  const {call,raw,file} = await fixture(t);
  const w16 = await call('get_academic_calendar',{term:'2026 秋学期',week:16});
  assert.equal(w16.enabled,true);
  assert.equal(w16.resolvedWeek.weekStart,'2026-12-28');
  assert.equal(w16.resolvedWeek.days[2].date,'2026-12-30');
  // Write requires revision
  assert.ok((await raw('update_academic_calendar',{enabled:false})).isError);
  const custom = await call('update_academic_calendar',{
    revision:w16.revision,
    terms:[{name:'测试学期',startDate:'2026-09-16',weeks:16,type:'term'}]
  });
  assert.equal(custom.isDefault,false);
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).academicCalendar.terms[0].startDate,'2026-09-14');
  const sched = await call('get_schedule',{start:'2026-12-28',end:'2027-01-04'});
  assert.equal(sched.academicWeek.name,'测试学期');
  assert.equal(sched.academicWeek.week,16);
  for(const confirmReplace of [undefined,false,'true']){
    const denied=await raw('update_academic_calendar',{revision:custom.revision,terms:[],confirmReplace});
    assert.ok(denied.isError);
    assert.match(denied.content[0].text,/confirmReplace/);
  }
  // Undo restores default ShanghaiTech calendar
  const undone = await call('undo_last_change',{revision:custom.revision});
  assert.equal(undone.undone,'update_academic_calendar');
  assert.equal((await call('get_academic_calendar')).isDefault,true);
});
test('MCP per-occurrence incomplete migration via extendable toggle and undo over stdio', async t=>{
  const {call,raw} = await fixture(t);
  const created = await call('create_task',{title:'数电复习',start:'2026-12-24T14:00',end:'2026-12-24T15:00'});
  const taskId = created.task.id;
  const red = await call('set_outcome',{taskId,outcome:'incomplete',revision:created.revision});
  assert.equal(red.task.outcome,'incomplete');
  const extended = await call('update_task',{taskId,extendable:true,revision:red.revision});
  assert.equal(extended.task.outcome,'unmarked');
  assert.equal(extended.task.extendable,true);
  assert.equal(extended.task.placements[0].incomplete,true);
  const cont = await call('continue_task',{taskId,start:'2026-12-25T14:00',end:'2026-12-25T15:00',revision:extended.revision});
  assert.ok((await raw('set_outcome',{taskId,outcome:'incomplete',revision:cont.revision})).isError);
  const secondId = cont.task.placements[1].placementId;
  const markSecond = await call('set_outcome',{taskId,placementId:secondId,outcome:'incomplete',revision:cont.revision});
  assert.equal(markSecond.task.outcome,'unmarked');
  assert.equal(markSecond.task.placements[1].incomplete,true);
  const undone = await call('undo_last_change',{revision:markSecond.revision});
  assert.equal(undone.undone,'set_outcome');
  assert.equal((await call('list_tasks',{taskId})).tasks[0].placements[1].incomplete,undefined);
});
test('MCP direct date-only task (non-extendable default), timed conversion, outcome and undo over stdio', async t=>{
  const {call,file} = await fixture(t);
  const created = await call('create_task',{title:'买车票',day:'2026-12-25'});
  assert.equal(created.task.extendable,false);
  assert.equal(created.task.placements[0].day,'2026-12-25');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).tasks[0].extendable,false);
  const red = await call('set_outcome',{taskId:created.task.id,outcome:'incomplete',revision:created.revision});
  assert.equal(red.task.outcome,'incomplete');
  assert.equal(red.task.placements[0].incomplete,undefined);
  const undoneRed = await call('undo_last_change',{revision:red.revision});
  assert.equal(undoneRed.undone,'set_outcome');
  const timed = await call('update_task',{taskId:created.task.id,start:'2026-12-25T14:00',end:'2026-12-25T15:00',revision:undoneRed.revision});
  assert.equal(timed.task.extendable,false);
  assert.equal(timed.task.placements[0].placementId,created.task.id);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file,'utf8')),'sessions'),false);
  const undoneTimed = await call('undo_last_change',{revision:timed.revision});
  assert.equal(undoneTimed.undone,'update_task');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).sessions[0].day,'2026-12-25');
});
test('MCP per-occurrence done vs whole-task scope, undo and unknown-field protection over stdio', async t=>{
  const {call,raw,file} = await fixture(t);
  const created = await call('create_task',{title:'数电 project',start:'2026-12-19T14:00',end:'2026-12-19T17:00',extendable:true});
  const taskId = created.task.id;
  const satId = created.task.placements[0].placementId;
  const cont = await call('continue_task',{taskId,start:'2026-12-20T14:00',end:'2026-12-20T17:00',revision:created.revision});
  const sunId = cont.task.placements[1].placementId;
  // Multi-placement without placementId or scope="task" is rejected safely.
  assert.ok((await raw('set_outcome',{taskId,outcome:'done',revision:cont.revision})).isError);
  // Mark Saturday done only -> Sunday remains unmarked and task stays in todo.
  const satDone = await call('set_outcome',{taskId,placementId:satId,outcome:'done',revision:cont.revision});
  assert.equal(satDone.task.outcome,'unmarked');
  assert.equal(satDone.task.taskOutcome,'unmarked');
  assert.equal(satDone.task.placements[0].done,true);
  assert.equal(satDone.task.placements[0].outcome,'done');
  assert.equal(satDone.task.placements[1].outcome,'unmarked');
  const onDisk = JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(onDisk.sessions[0].items[0].done,true);
  assert.equal(Object.hasOwn(onDisk.sessions[1].items[0],'done'),false);
  // Undo reverts Saturday's done mark cleanly.
  const undoneSat = await call('undo_last_change',{revision:satDone.revision});
  assert.equal(undoneSat.undone,'set_outcome');
  assert.equal((await call('list_tasks',{taskId})).tasks[0].placements[0].outcome,'unmarked');
  // Re-mark Saturday done, then close whole task with scope="task" and undo.
  const satDone2 = await call('set_outcome',{taskId,placementId:satId,outcome:'done',revision:undoneSat.revision});
  const closed = await call('set_outcome',{taskId,outcome:'done',scope:'task',revision:satDone2.revision});
  assert.equal(closed.task.outcome,'done');
  assert.equal(closed.task.taskOutcome,'done');
  assert.equal(closed.task.placements[1].outcome,'done');
  // P1-⑤: closed multi-placement with scope="occurrence" and unmarked without placementId must reject.
  assert.ok((await raw('set_outcome',{taskId,outcome:'unmarked',scope:'occurrence',revision:closed.revision})).isError);
  assert.ok((await raw('set_outcome',{taskId,outcome:'unmarked',revision:closed.revision})).isError);
  const undoneClose = await call('undo_last_change',{revision:closed.revision});
  assert.equal(undoneClose.undone,'set_outcome');
  const afterUndo = (await call('list_tasks',{taskId})).tasks[0];
  assert.equal(afterUndo.outcome,'unmarked');
  assert.equal(afterUndo.placements[0].outcome,'done');
  assert.equal(afterUndo.placements[1].outcome,'unmarked');
  // Unknown field alongside item.done is still rejected without overwriting.
  const rawPlan = JSON.parse(fs.readFileSync(file,'utf8'));
  rawPlan.sessions[0].items[0].futureMark = true;
  const futureText = JSON.stringify(rawPlan);
  fs.writeFileSync(file,futureText);
  assert.ok((await raw('set_outcome',{taskId,placementId:sunId,outcome:'done',revision:undoneClose.revision})).isError);
  assert.equal(fs.readFileSync(file,'utf8'),futureText);
  rawPlan.tasks[0].title='';
  const invalidFuture=JSON.stringify(rawPlan);
  fs.writeFileSync(file,invalidFuture);
  assert.ok((await raw('create_task',{title:'不可覆盖'})).isError);
  assert.equal(fs.readFileSync(file,'utf8'),invalidFuture);
});

const F=require('./helpers/v21-fixtures.cjs');
test('v21 stdio catalogue, observed revisions, schema protections and read-only projections',async t=>{
  const {client,call,raw,dir,file}=await fixture(t);
  const {tools}=await client.listTools();
  assert.equal(new Set(tools.map(x=>x.name)).size,30);
  for(const [kind,names] of Object.entries(F.expected().tools))for(const name of names){
    const {inputSchema,annotations}=tools.find(t=>t.name===name);
    const read='QS'.includes(kind);
    assert.deepEqual(annotations,{readOnlyHint:read,destructiveHint:kind==='E',idempotentHint:kind==='Q',openWorldHint:false});
    assert.equal(inputSchema.required.includes('revision'),!read);
    assert.equal(Object.hasOwn(inputSchema.properties,'revision'),!read);
    if(!read)assert.equal(inputSchema.properties.revision.pattern,'^[0-9a-f]{64}$');
  }
  const text=JSON.stringify(F.mixed(),null,2),revision=revisionOf(text);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,text);
  const log=path.join(dir,'mcp-history.log');
  async function denied(name,input){
    const result=await raw(name,input);
    assert.ok(result.isError,name);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_NOTE|Bearer|profileEpoch|restoreText|stack/);
    assert.equal(fs.readFileSync(file,'utf8'),text);
    assert.ok(!fs.existsSync(log));
  }
  await call('get_sync_status');
  await denied('create_memo',{revision,body:'PRIVATE_NOTE'});
  const prompt=await call('build_insight_prompt',F.scopes()[4]);
  assert.equal(prompt.clipboardText,F.expected().prompts[4].clipboardText);
  assert.equal(prompt.revision,revision);
  const custom=await call('build_insight_prompt',{memoId:'current',perspective:'custom',customPrompt:'sk-1'+'甲'.repeat(1196)});
  assert.deepEqual(custom.truncated,['angle']);
  assert.ok(custom.clipboardText.includes('[已隐藏]'+'甲'.repeat(1194)+'…'));
  assert.doesNotMatch(custom.clipboardText,/sk-1/);
  assert.equal(custom.revision,revision);
  for(const [name,args] of [
    ['create_memo',{body:'PRIVATE_NOTE'}],['create_monthly_goal',{month:'2026-12',title:'PRIVATE_NOTE'}],
    ['update_monthly_goal',{revision,goalId:'goal',toTask:{token:'PRIVATE_NOTE'}}],
    ['update_memo',{revision,memoId:'old',annotations:[]}],['update_memo',{revision,memoId:'old',tags:[]}],
    ['update_memo',{revision,memoId:'old',refs:['current','current']}],
    ['update_memo',{revision,memoId:'old',toTask:{},toMonthlyGoal:{month:'2026-12'}}],
    ['add_memo_annotation',{revision,memoId:'old',source:'ai',text:'PRIVATE_NOTE'}],
    ['add_memo_annotation',{revision,memoId:'old',source:'user',perspective:'question',text:'PRIVATE_NOTE'}],
    ['build_insight_prompt',{memoId:'current',perspective:'comfort',key:'PRIVATE_NOTE'}],
    ['list_memos',{revision}],['list_memos',{limit:201}],['list_memos',{memoId:'old',annotationLimit:6}],
    ['list_memos',{archived:null}],['list_memos',{offset:Number.MAX_SAFE_INTEGER+1}],
    ['list_monthly_goals',{query:'😀'.repeat(151)}],['get_memo_stats',{mode:'random',recentIds:Array(21).fill('old')}]
  ])await denied(name,args);
  const noChange=await call('update_memo',{revision,memoId:'old',pinned:false});
  assert.equal(noChange.revision,revision);
  assert.equal(noChange.changed,false);
  assert.equal(fs.readFileSync(file,'utf8'),text);
  const saved=await call('add_memo_annotation',{revision,memoId:'current',source:'ai',perspective:'review',text:'PRIVATE_NOTE'});
  assert.equal(saved.changed,true);
  assert.equal(fs.readFileSync(path.join(dir,'plan.previous.json'),'utf8'),text);
  assert.doesNotMatch(fs.readFileSync(log,'utf8'),/PRIVATE_NOTE/);
  const undone=await call('undo_last_change',{revision:saved.revision});
  assert.equal(undone.revision,revision);
  assert.doesNotMatch(JSON.stringify(undone),/restoreText|隐私哨兵/);
  assert.equal(fs.readFileSync(file,'utf8'),text);
});
test('v21 previews bind identical summaries to ID, expire on restart/undo, and only commit once',async t=>{
  const {id,dir,file,call,raw}=await fixture(t);
  const plan=F.mixed();
  plan.memos.push({...plan.memos[3],id:'twin'});
  const text=JSON.stringify(plan,null,2),revision=revisionOf(text);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,text);
  const log=path.join(dir,'mcp-history.log');
  assert.equal((await call('list_memos')).revision,revision);
  const a={revision,memoId:'private',confirmSummary:plan.memos[3].body},b={...a,memoId:'twin'};
  const preview=await call('delete_memo',a);
  assert.ok(preview.requiresConfirmation&&!preview.changed);
  assert.equal(preview.backlinkCount,1);
  assert.equal(preview.annotationCount,0);
  assert.ok((await call('delete_memo',b)).requiresConfirmation);
  assert.ok((await call('delete_memo',a)).requiresConfirmation);
  assert.ok((await raw('delete_memo',{...a,confirmSummary:a.confirmSummary+' '})).isError);
  assert.equal(fs.readFileSync(file,'utf8'),text);
  assert.ok(!fs.existsSync(log));
  const goal={goalId:'goal',confirmTitle:plan.monthlyGoals[0].title,revision};
  assert.ok((await call('delete_monthly_goal',goal)).requiresConfirmation);
  const both=await Promise.all([raw('delete_memo',a),raw('delete_memo',a)]);
  assert.equal(both.filter(r=>r.structuredContent?.changed).length,1);
  const saved=both.find(r=>r.structuredContent?.changed).structuredContent;
  assert.equal(saved.removedBacklinks,1);
  assert.equal(saved.deletedMemoId,'private');
  assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,1);
  const restart=await connect(id);
  t.after(()=>restart.client.close());
  await restart.call('list_memos');
  const undone=await restart.call('undo_last_change',{revision:saved.revision});
  assert.equal(undone.revision,revision);
  assert.equal(fs.readFileSync(file,'utf8'),text);
  await call('list_memos');
  assert.ok((await call('delete_monthly_goal',goal)).requiresConfirmation);
  assert.ok((await call('delete_memo',a)).requiresConfirmation);
  assert.ok((await restart.call('delete_memo',a)).requiresConfirmation);
  assert.ok((await restart.call('delete_monthly_goal',goal)).requiresConfirmation);
  const deleted=await restart.call('delete_monthly_goal',goal);
  assert.equal(deleted.deletedGoalId,'goal');
  await restart.call('undo_last_change',{revision:deleted.revision});
  assert.ok((await restart.call('delete_memo',a)).requiresConfirmation);
  assert.equal(fs.readFileSync(file,'utf8'),text);
});
test('v21 undo keeps explicit empty arrays and old omission, missing derived tags stay protected',async t=>{
  const {dir,file,call,raw}=await fixture(t);
  fs.mkdirSync(dir,{recursive:true});
  for(const plan of [F.legacy(),{memos:[],monthlyGoals:[],...F.legacy()}]){
    const text=JSON.stringify(plan,null,2);
    fs.writeFileSync(file,text);
    const {revision}=await call('list_memos');
    assert.equal(revision,revisionOf(text));
    const created=await call('create_memo',{revision,body:'测试'});
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file)),'monthlyGoals'),false);
    assert.equal((await call('undo_last_change',{revision:created.revision})).revision,revision);
    assert.equal(fs.readFileSync(file,'utf8'),text);
  }
  const broken=F.mixed();
  delete broken.memos[0].tags;
  const text=JSON.stringify(broken),log=path.join(dir,'mcp-history.log'),before=fs.readFileSync(log,'utf8');
  fs.writeFileSync(file,text);
  const {revision}=await call('list_memos');
  assert.ok((await raw('create_memo',{revision,body:'不能覆盖'})).isError);
  assert.equal(fs.readFileSync(file,'utf8'),text);
  assert.equal(fs.readFileSync(log,'utf8'),before);
});

test('v21 304 and undo PUT preserve exact plan bytes, previous file and observed revision',async t=>{
  const {id,dir,file,call}=await fixture(t);
  const previous=path.join(dir,'plan.previous.json'),stateFile=path.join(dir,'sync-state.json');
  const raw=JSON.stringify({memos:[],monthlyGoals:[],...F.legacy()},null,2);
  const canonical=P.serialize(P.initial()),prior=JSON.stringify(F.mixed());
  const puts=[];
  let conditional=0;
  const origin=await loopback(t,(req,res)=>{
    const etag='"r'+puts.length+'"';
    if(req.method==='GET'){
      if(!req.headers['if-none-match'])return res.writeHead(200,{ETag:etag}).end(canonical);
      assert.equal(req.headers['if-none-match'],etag);
      conditional++;
      return res.writeHead(304,{ETag:etag}).end();
    }
    assert.equal(req.headers['if-match'],etag);
    let text='';
    req.setEncoding('utf8').on('data',chunk=>text+=chunk).on('end',()=>{
      puts.push(text);
      res.writeHead(200,{ETag:'"r'+puts.length+'"'}).end();
    });
  });
  enableSync(id,origin);
  assert.equal((await call('list_memos')).syncStatus,'synced');
  fs.writeFileSync(file,raw);
  fs.writeFileSync(previous,prior);
  // Expire only the isolated fixture's cooldown.
  const state=JSON.parse(fs.readFileSync(stateFile));
  fs.writeFileSync(stateFile,JSON.stringify({...state,lastSyncedAt:null}));
  const {revision,syncStatus}=await call('list_memos');
  assert.equal(conditional,1);
  assert.equal(syncStatus,'synced');
  assert.equal(revision,revisionOf(raw));
  assert.equal(fs.readFileSync(file,'utf8'),raw);
  assert.equal(fs.readFileSync(previous,'utf8'),prior);
  const added=await call('create_memo',{body:'只改一次',revision});
  const changed=fs.readFileSync(file,'utf8');
  assert.equal(added.revision,revisionOf(changed));
  assert.equal(fs.readFileSync(previous,'utf8'),raw);
  const undone=await call('undo_last_change',{revision:added.revision});
  assert.equal(undone.syncStatus,'synced');
  assert.deepEqual(puts,[changed,canonical]);
  assert.equal(undone.revision,revision);
  assert.equal(fs.readFileSync(file,'utf8'),raw);
  assert.equal(fs.readFileSync(previous,'utf8'),changed);
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).remoteRev,'"r2"');
  assert.equal(P.serialize(P.validate(JSON.parse(fs.readFileSync(path.join(dir,'sync-base.json'))))),canonical);
});

test('v21 a successful boolean Finish reports the actual locked disk revision',async t=>{
  const {id,dir}=profile();
  fs.mkdirSync(dir,{recursive:true});
  const hook=path.join(dir,'format.cjs'),file=path.join(dir,'plan.json');
  // Exercise the boolean Writer contract with an equivalent on-disk spelling
  // different from the input. Do not change the production Writer or its IPC.
  fs.writeFileSync(hook,String.raw`const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
    const original=cp.spawnSync,file=path.join(__dirname,'plan.json');
    cp.spawnSync=(exe,args,opts)=>{
      const result=original(exe,args,opts);
      if(args.includes('--sync-finish')&&result.stdout==='true'&&fs.existsSync(file))
        fs.writeFileSync(file,JSON.stringify(JSON.parse(fs.readFileSync(file)),null,2));
      return result;
    };`);
  const {client,call}=await connect(id,{NODE_OPTIONS:'--require="'+hook.replaceAll('\\','/')+'"'});
  t.after(async()=>{await client.close();fs.rmSync(dir,{recursive:true,force:true});});
  enableSync(id,await loopback(t,(req,res)=>req.method==='GET'?res.writeHead(404).end():
    req.resume().on('end',()=>res.writeHead(200,{ETag:'"saved"'}).end())));
  const saved=await call('create_task',{title:'同语义'});
  const text=fs.readFileSync(file,'utf8');
  assert.match(text,/\n/);
  assert.equal(saved.syncStatus,'synced');
  assert.equal(saved.revision,revisionOf(text));
  assert.equal((await call('delete_task',{taskId:saved.task.id,revision:saved.revision})).requiresConfirmation,true);
});

test('v21 real Writer CAS rejection invalidates all four previews and observation, even if bytes later return',async t=>{
  const {id,dir}=profile();
  fs.mkdirSync(dir,{recursive:true});
  const hook=path.join(dir,'race.cjs'),file=path.join(dir,'plan.json'),log=path.join(dir,'mcp-history.log');
  fs.writeFileSync(hook,String.raw`const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
    const original=cp.spawnSync;
    cp.spawnSync=(exe,args,opts)=>{
      if(args.length===2&&args[0]==='--verify'&&/^(delete_memo|update_monthly_goal|update_task|undo_last_change)\n/.test(opts.input)){
        fs.appendFileSync(path.join(__dirname,'plan.json'),' ');
      }
      return original(exe,args,opts);
    };`);
  const {client,call,raw}=await connect(id,{NODE_OPTIONS:'--require="'+hook.replaceAll('\\','/')+'"'});
  t.after(async()=>{await client.close();fs.rmSync(dir,{recursive:true,force:true});});
  const plan=F.mixed();
  fs.writeFileSync(file,JSON.stringify(plan));
  const {revision}=await call('create_task',{title:'产生可撤销的写入'});
  const text=fs.readFileSync(file,'utf8'),history=fs.readFileSync(log,'utf8');
  const confirm={memoId:'current',confirmSummary:plan.memos[2].body,revision};
  async function requireFreshPreviews(){
    for(const [name,args] of [
      ['delete_task',{taskId:'A',confirmTitle:plan.tasks[0].title,revision}],
      ['delete_marker',{markerId:'marker',confirmTitle:plan.markers[0].title,revision}],
      ['delete_monthly_goal',{goalId:'goal',confirmTitle:plan.monthlyGoals[0].title,revision}],
      ['delete_memo',confirm]
    ])assert.ok((await call(name,args)).requiresConfirmation,name);
  }
  await requireFreshPreviews();
  for(const [name,args] of [
    ['update_monthly_goal',{goalId:'goal',title:'新标题',revision}],
    ['update_task',{taskId:'A',title:'新标题',revision}],
    ['undo_last_change',{revision}],
    ['delete_memo',confirm]
  ]){
    const failed=await raw(name,args);
    assert.ok(failed.isError,name);
    assert.match(failed.content[0].text,/日程已变化/);
    assert.equal(fs.readFileSync(file,'utf8'),text+' ');
    fs.writeFileSync(file,text);
    // Check observation separately from the slots. The first two iterations
    // re-read immediately so another rejection cannot hide a surviving slot.
    if(name==='undo_last_change'||name==='delete_memo'){
      const replay=await raw('delete_memo',confirm);
      assert.ok(replay.isError);
      assert.match(replay.content[0].text,/重新查询/);
    }
    assert.equal((await call('list_memos')).revision,revision);
    await requireFreshPreviews();
  }
  assert.equal(fs.readFileSync(file,'utf8'),text);
  assert.equal(fs.readFileSync(log,'utf8'),history);
});

test('continue_task 将普通当天的进度归回原次，撤销逐字恢复旧计划',async t=>{
  const {call,file}=await fixture(t);
  const created=await call('create_task',{title:'旧进度',day:'2026-12-25',progress:'历史'});
  const taskId=created.task.id;
  const plain=await call('update_task',{taskId,extendable:false,day:'2026-12-25',revision:created.revision});
  const before=fs.readFileSync(file,'utf8');
  const next=await call('continue_task',{taskId,day:'2026-12-26',revision:plain.revision});
  assert.deepEqual(next.task.placements.map(s=>s.progress),['历史','']);
  await call('undo_last_change',{revision:next.revision});
  assert.equal(fs.readFileSync(file,'utf8'),before);
});
