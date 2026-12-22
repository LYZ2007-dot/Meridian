'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {profile,connect} = require('./mcp-client.cjs');
const P = require('../src/model.js');

async function fixture(t) {
  const {id,dir} = profile();
  const peer = await connect(id);
  t.after(async()=>{await peer.client.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {...peer,id,dir,file:path.join(dir,'plan.json')};
}
test('stdio discovery, offline persistence, preview, delete, exact undo and restart',async t=>{
  const {client,call,raw,id,dir,file} = await fixture(t);
  const {tools} = await client.listTools();
  assert.equal(tools.length,12);
  assert.equal(tools.filter(t=>t.annotations.readOnlyHint).length,5);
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
