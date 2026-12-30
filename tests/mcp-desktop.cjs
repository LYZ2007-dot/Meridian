'use strict';
// Requires build.ps1 -Verify. This only launches verify.exe in a new profile.
const {profile,connect,cache} = require('./mcp-client.cjs');
const P = require('../src/model.js');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const path = require('node:path');
const fs = require('node:fs');
async function run() {
  const {id,dir} = profile();
  const {client,call,raw} = await connect(id);
  let app;
  async function waitFor(name) {
    for(let i=0;i<240;i++){
      if(fs.existsSync(path.join(dir,name))) return;
      if(app.exitCode!==null)break;
      await delay(50);
    }
    throw Error('Desktop did not reach '+name+': '+fs.readFileSync(path.join(cache,'verify.txt'),'utf8'));
  }
  try {
    const {task} = await call('create_task',{title:'关闭时新增'});
    const taskId = task.id;
    app = spawn(path.join(cache,'verify.exe'),[id,'sync'],{windowsHide:true,stdio:'ignore'});
    await waitFor('ready');
    const info=await call('get_sync_status');
    assert.equal(info.desktopRunning,true);
    assert.equal(info.authMode,'none');
    assert.equal(info.username,null);
    assert.equal(info.needsLogin,false);
    const calendar=await call('get_academic_calendar');
    const custom=await call('update_academic_calendar',{revision:calendar.revision,
      terms:[{name:'自定义',startDate:'2026-09-07',weeks:16,type:'term'}]});
    const reset={revision:custom.revision,resetPreset:true};
    assert.ok((await raw('update_academic_calendar',reset)).isError);
    assert.ok((await call('update_academic_calendar',{...reset,confirmReplace:true})).isDefault);
    const start = Date.now();
    await call('create_task',{title:'实时新增'});
    await waitFor('editing');
    const loaded = await call('list_tasks');
    assert.equal(loaded.tasks.find(t=>t.title==='实时新增').outcome,'done');
    console.log('PASS MCP write → WebView2 refresh → desktop click → MCP read in '+(Date.now()-start)+' ms');
    await call('update_task',{taskId,revision:loaded.revision,location:'异地更新'});
    await waitFor('conflict');
    const merged = await call('list_tasks',{taskId});
    assert.equal(merged.tasks[0].notes,'本机草稿');
    assert.equal(merged.tasks[0].location,'异地更新');
    await call('update_task',{taskId,revision:merged.revision,notes:'外部笔记'});
    await waitFor('marker_ready');
    const markerStart = Date.now();
    const createdMarker = await call('create_marker',{title:'MCP时间点',date:P.columnDate(),time:'14:30',color:'#1f8a7d'});
    const markerId = createdMarker.marker.id;
    await waitFor('marker_created');
    const updatedMarker = await call('update_marker',{markerId,revision:createdMarker.revision,title:'MCP时间点已改',color:'#c24782'});
    await waitFor('marker_updated');
    const preview = await call('delete_marker',{markerId,revision:updatedMarker.revision});
    assert.equal(preview.requiresConfirmation,true);
    await call('delete_marker',{markerId,revision:updatedMarker.revision,confirmTitle:preview.title});
    await waitFor('memo_ready');
    const goals=await call('list_monthly_goals',{});
    assert.equal(goals.goals[0].title,'窗口月计划');
    const memos=await call('list_memos',{});
    const memoId=memos.memos[0].id;
    await call('add_memo_annotation',{memoId,revision:memos.revision,text:'外部批注',source:'user'});
    await waitFor('memo_undo');
    const mergedMemo=await call('list_memos',{memoId});
    assert.deepEqual(mergedMemo.memos[0].annotations.map(a=>a.text),['外部批注']);
    await call('update_memo',{memoId,revision:mergedMemo.revision,pinned:true});
    await waitFor('passed');
    console.log('PASS MCP marker create/update/delete → WebView2 live DOM sync in '+(Date.now()-markerStart)+' ms');
    for (let i=0;i<100 && app.exitCode===null;i++)await delay(50);
    assert.equal(app.exitCode,0);
    assert.equal((await call('get_sync_status')).desktopRunning,false);
    const day=P.columnDate();
    const entry=await call('create_task',{title:'当日进度',day,progress:'原次'});
    const original=await call('update_task',{taskId:entry.task.id,day,extendable:false,revision:entry.revision});
    assert.equal(original.task.placements[0].progress,'原次');
    assert.equal((await call('list_memos',{memoId})).memos[0].pinned,true);
    console.log('PASS desktop goal, memo, concurrent MCP annotation, undo and file watcher');
    const result = await call('list_tasks',{taskId});
    assert.equal(result.tasks[0].notes,'外部笔记');
    await call('set_outcome',{taskId,revision:result.revision,outcome:'done'});
    assert.equal((await call('list_tasks',{outcome:'done'})).total,2);
    console.log('PASS offline before and after app exit, merge independent edits, preserve conflicting draft');
  } finally {
    if (app && app.exitCode===null)app.kill();
    await client.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
