'use strict';
// Run after build.ps1 -Verify. Uses only a fresh profile and a loopback server.
const {profile,connect,cache}=require('./mcp-client.cjs');
const {createServer}=require('../sync-server/node-server.cjs');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const token='desktop-fixture-key';
async function run(){
  const {id,dir}=profile(),{client,call}=await connect(id);
  const file=name=>path.join(dir,name);
  const read=name=>JSON.parse(fs.readFileSync(file(name),'utf8'));
  const signal=name=>fs.writeFileSync(file(name),'ok');
  const assetsDir=file('public'),dataDir=file('remote');
  fs.mkdirSync(assetsDir,{recursive:true});
  let app,server,port,streamCount=0,requests=0,puts=0,tickets=0,gets=0,streams=0;
  let rejectPlan=false,rejectTicket=false,holdGet=false,releaseGet;
  async function start(onPort=port){
    server=await createServer({token,dataDir,assetsDir});
    const handle=server.listeners('request');
    server.removeAllListeners('request');
    server.on('request',(req,res)=>{
      if(rejectPlan&&req.url==='/api/plan'||rejectTicket&&req.url==='/api/events')
        return res.writeHead(401).end(Buffer.alloc(2*1024*1024+1));
      const respond=()=>{for(const fn of handle)fn.call(server,req,res);};
      if(holdGet&&req.method==='GET'&&req.url==='/api/plan'){
        holdGet=false;
        releaseGet=respond;
        return;
      }
      respond();
    });
    server.on('request',(req,res)=>{
      requests++;
      if(req.url==='/api/events')tickets++;
      if(req.url==='/api/plan'&&req.method==='GET')gets++;
      if(req.url.startsWith('/api/events?ticket=')){
        assert.ok(!req.headers.authorization&&!req.url.includes(token));
        streamCount++;
        streams++;
        res.on('close',()=>streams--);
      }
      if(req.method==='PUT')puts++;
    });
    server.listen(onPort||0,'127.0.0.1');
    await once(server,'listening');
    port=server.address().port;
  }
  async function stop(){
    server.close();
    server.closeAllConnections();
    await once(server,'close');
  }
  async function wait(name,condition=()=>fs.existsSync(file(name))){
    for(let n=0;n<480;n++){
      // Windows ReplaceFile can briefly hide the target or deny sharing.
      // Keep the same deadline so a missing file still fails the test.
      try{if(condition())return;}
      catch(error){if(!['EBUSY','ENOENT'].includes(error.code))throw error;}
      if(app.exitCode!==null)break;
      await delay(25);
    }
    throw Error(name+' timed out. Requests '+requests+', SSE '+streamCount+', PUT '+puts+
      ', last error '+(fs.existsSync(file('sync-state.json'))?read('sync-state.json').lastError:'no state')+
      ' '+fs.readFileSync(path.join(cache,'verify.txt'),'utf8'));
  }
  const remote=()=>read('remote/plan.json');
  const tasks=()=>JSON.parse(remote().body).tasks;
  async function phone(index,title){
    const {rev,body}=remote();
    const plan=JSON.parse(body);
    plan.tasks[index].title=title;
    const r=await fetch('http://127.0.0.1:'+port+'/api/plan',{method:'PUT',headers:{
      Authorization:'Bearer '+token,'If-Match':rev,'Content-Type':'application/json'},body:JSON.stringify(plan)});
    assert.equal(r.status,200);
  }
  async function disconnectedPhone(index,title){
    // Keep the desktop endpoint down until the other device's PUT is durable.
    const desktopPort=port;
    await start(0);
    await phone(index,title);
    await stop();
    await start(desktopPort);
  }
  async function edit(index,title){
    const {tasks,revision}=await call('list_tasks');
    const result=await call('update_task',{revision,taskId:tasks[index].id,title});
    assert.equal(result.syncStatus,'desktop');
  }
  try{
    await start();
    await call('create_task',{title:'首次绑定'});
    fs.writeFileSync(file('sync-state.json'),'{');
    fs.writeFileSync(file('sync-base.json'),'stale');
    app=spawn(path.join(cache,'verify.exe'),[id,'cloud',String(port)],{windowsHide:true,stdio:'ignore'});
    await wait('disabled');
    await delay(3200); // Cover both the first watcher tick and the missed-event timestamp check.
    assert.equal(requests,0);
    signal('test');
    await wait('tested');
    assert.equal(requests,1);
    assert.equal(gets,1);
    assert.equal(read('sync-state.json').encryptedToken,null);
    assert.equal(fs.existsSync(file('sync-base.json')),false);
    signal('enable');
    await wait('rejected');
    await delay(1350);
    assert.equal(tickets,1);
    assert.equal(streamCount,0);
    holdGet=true;
    signal('retry');
    console.log('PASS damaged state allows explicit connection test and clear, 401 stops reconnects and wakeups until manual retry');
    await wait('held initial GET',()=>releaseGet);
    signal('withdraw');
    await wait('withdrawn');
    assert.equal(read('plan.json').tasks.length,0);
    releaseGet();
    await wait('emptyChecked');
    assert.equal(puts,0);
    assert.equal(fs.existsSync(file('remote/plan.json')),false);
    console.log('PASS desktop cancelled the draft during first GET, delayed 404 sent no stale PUT');
    signal('restoreDraft');
    await wait('desktop push',()=>streamCount&&puts>=2&&tasks()[0].title==='桌面自动推送'&&read('sync-state.json').remoteRev===remote().rev);
    assert.ok(read('sync-state.json').encryptedToken);
    assert.ok(!JSON.stringify(read('sync-state.json')).includes(token));
    await delay(650); // Let all watcher notifications settle before measuring SSE.
    const beforePull=gets;
    const startTime=Date.now();
    await phone(0,'手机实时更新');
    await wait('refreshed');
    const elapsed=Date.now()-startTime;
    await delay(600);
    assert.equal(gets-beforePull,1,'Watcher echoed a cloud write');
    assert.ok(elapsed<1000,'SSE took '+elapsed+'ms');
    console.log('PASS disabled zero requests, DPAPI, automatic push, ticket SSE to DOM in '+elapsed+' ms');
    assert.equal(streams,1);
    const beforeRotation=requests;
    rejectPlan=true;
    signal('rotate');
    await wait('paused');
    await wait('revoked stream closed',()=>streams===0);
    await delay(1250);
    assert.equal(requests,beforeRotation+1,'Unexpected automatic retry after plan rejection');
    assert.equal(read('sync-state.json').lastError,'Unauthorized');
    rejectPlan=false;
    signal('reauth');
    await wait('resumed');
    await wait('renewed SSE',()=>streams===1);
    console.log('PASS oversized 401 closes active SSE, ignores wakeups and permits manual retry');
    signal('minimize');
    await wait('idle SSE suspension',()=>streams===0);
    const beforeRestore=gets;
    await phone(0,'最小化时更新');
    await delay(650);
    assert.equal(gets,beforeRestore);
    assert.equal(streams,0);
    const restoreTime=Date.now();
    signal('restore');
    await wait('restored');
    await wait('restored SSE',()=>streams===1);
    assert.ok(Date.now()-restoreTime<1000);
    console.log('PASS minimized stream closes and restoration catches up in '+(Date.now()-restoreTime)+' ms');
    const created=await call('create_task',{title:'MCP 联动'});
    assert.equal(created.syncStatus,'desktop');
    await wait('watcher push',()=>tasks().length===2&&read('sync-state.json').remoteRev===remote().rev);
    await stop();
    await edit(0,'本机断网修改');
    await wait('offline',()=>read('sync-state.json').lastError==='Offline');
    const changed=read('plan.json').tasks.find(t=>t.title==='本机断网修改');
    await disconnectedPhone(tasks().findIndex(t=>t.id!==changed.id),'手机断网修改');
    await wait('merged');
    await wait('merge push',()=>tasks().some(t=>t.title==='本机断网修改')&&read('sync-state.json').remoteRev===remote().rev);
    assert.deepEqual(read('sync-base.json'),read('plan.json'));
    console.log('PASS MCP desktop ownership, offline three-way merge and retry');
    await stop();
    await edit(0,'冲突本机');
    await wait('offline again',()=>read('sync-state.json').lastError==='Offline');
    signal('draft');
    await wait('editing');
    const local=read('plan.json').tasks.find(t=>t.title==='冲突本机');
    await disconnectedPhone(tasks().findIndex(t=>t.id===local.id),'冲突云端');
    await wait('protected');
    assert.ok(tasks().some(t=>t.title==='冲突云端'));
    assert.ok(read('plan.json').tasks.some(t=>t.title==='冲突本机'));
    assert.deepEqual(read('plan.json'),read('export.json'));
    assert.doesNotMatch(JSON.stringify(read('export.json')),/serverUrl|token|desktop-fixture-key/i);
    signal('resolve');
    await wait('cleared');
    assert.equal(read('sync-state.json').encryptedToken,null);
    assert.deepEqual(read('plan.json'),JSON.parse(remote().body));
    console.log('PASS same-field conflict, editor draft, backup isolation, choose remote and clear key');
    const chosen=read('plan.json');
    await phone(0,'首次绑定冲突');
    signal('rebind');
    await wait('bindingConflict');
    await wait('conflicting SSE active',()=>streams===1);
    rejectTicket=true;
    server.closeAllConnections();
    await wait('keyPrompt');
    const beforeKey=tickets;
    await delay(1100);
    assert.equal(tickets,beforeKey);
    assert.equal(read('sync-state.json').lastError,'Unauthorized');
    assert.deepEqual(read('plan.json'),chosen);
    rejectTicket=false;
    signal('refreshKey');
    await wait('rebound');
    assert.deepEqual(JSON.parse(remote().body),chosen);
    const newer={...chosen,version:2};
    const response=await fetch('http://127.0.0.1:'+port+'/api/plan',{method:'PUT',headers:{
      Authorization:'Bearer '+token,'If-Match':remote().rev},body:JSON.stringify(newer)});
    assert.equal(response.status,200);
    await wait('passed');
    assert.deepEqual(read('plan.json'),chosen);
    assert.deepEqual(read('sync-base.json'),chosen);
    assert.deepEqual(JSON.parse(remote().body),newer);
    console.log('PASS conflict followed by SSE 401 requires key repair before resolution, choose local and protect newer versions');
  }finally{
    if(app&&app.exitCode===null){
      await Promise.race([once(app,'exit'),delay(500)]);
      if(app.exitCode===null)app.kill();
    }
    if(server?.listening)await stop();
    await client.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
