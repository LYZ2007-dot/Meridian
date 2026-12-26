'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {profile,connect} = require('./mcp-client.cjs');
const P = require('../src/model.js');

async function fixture(t,env) {
  const {id,dir} = profile();
  const peer = await connect(id,env);
  t.after(async()=>{await peer.client.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {...peer,id,dir,file:path.join(dir,'plan.json')};
}
test('MCP syncs when desktop is closed, preserves offline writes and never returns credentials',async t=>{
  const {call,raw,id,dir,file}=await fixture(t);
  const {createServer}=require('../sync-server/node-server.cjs');
  const {once}=require('node:events');
  const {spawnSync}=require('node:child_process');
  const assetsDir=path.join(dir,'public'),dataDir=path.join(dir,'remote');
  const token='private-fixture-secret';
  fs.mkdirSync(assetsDir,{recursive:true});
  const server=await createServer({token,dataDir,assetsDir});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const origin='http://127.0.0.1:'+server.address().port;
  const setup=spawnSync(path.resolve(__dirname,'../mcp/PlanWriter.exe'),['--verify',id,'--sync-test-setup'],
    {input:origin+'\n'+token+'\n',encoding:'utf8',windowsHide:true});
  assert.equal(setup.status,0);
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
  assert.doesNotMatch(JSON.stringify(state),/token|secret|encrypted|serverUrl|Bearer/i);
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
  const {once}=require('node:events');
  const {spawnSync}=require('node:child_process');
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
  assert.equal(tools.length,19);
  assert.equal(tools.filter(t=>t.annotations.readOnlyHint).length,8);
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
});
