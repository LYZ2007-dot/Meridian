'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const P=require('../src/model.js');
const {commit,parse,Conflict,Incompatible}=require('../src/desktop-sync.js');
const task=(id,changes={})=>({...P.blank(),id,title:id,...changes});
const plan=(...tasks)=>P.validate({...P.initial(),tasks});
const file=p=>p?P.serialize(p):JSON.stringify(p);
function memory(disk){
  return {
    text:file(disk),
    Read(){return this.text;},
    CompareWrite(expected,next){
      if(expected!==this.text)return false;
      this.text=next;
      return true;
    }
  };
}

test('独立的新增、改名、完成标记和删除同时保留，撤销本地改动只回到合并前的磁盘版',()=>{
  const base=plan(task('a'),task('b'),task('c'));
  const mine=plan(task('quick'),task('a',{title:'新标题'}),task('c'));
  const disk=plan(task('muse'),task('a',{done:true}),task('b'));
  const store=memory(disk);
  const result=commit(store,file(base),mine);
  assert.deepEqual(result.next,plan(task('quick'),task('muse'),task('a',{title:'新标题',done:true})));
  assert.equal(store.text,file(result.next));
  assert.deepEqual(result.disk,disk);
  assert.deepEqual(commit(store,result.text,result.disk).next,disk);
});
test('旧格式计划按原文比较，初始化竞争不覆盖其他应用的第一条记录',()=>{
  const legacy={version:1,tasks:[]};
  const store=memory(legacy);
  assert.deepEqual(commit(store,file(legacy),P.initial()).next,P.initial());
  const disk=plan(task('first'));
  assert.deepEqual(commit(memory(disk),'',P.initial()).next,disk);
});
test('同一字段、互斥的完成标记、删除和整份恢复冲突都不落盘',()=>{
  const base=plan(task('a',{done:true}));
  const remote=task('a',{title:'外部标题',incomplete:true});
  const disk=plan(remote);
  const store=memory(disk);
  for(const mine of [plan(task('a',{title:'本地标题',done:true})),plan(task('a')),plan()])
    assert.throws(()=>commit(store,file(base),mine),Conflict);
  assert.throws(()=>commit(store,file(base),plan(task('other')),true),Conflict);
  assert.equal(store.text,file(disk));
});
test('共享时段的调整和进度可以合并，但不会写出悬空引用',()=>{
  const base=P.putSession(plan(task('a'),task('b')),{id:'s',title:'',day:'2026-12-20',items:[{taskId:'a'},{taskId:'b'}]});
  const mine=P.putSession(base,{...base.sessions[0],day:'2026-12-21'});
  const disk=P.putSession(base,{...base.sessions[0],items:[{taskId:'a'},{taskId:'b',progress:'第 9 题'}]});
  const {next}=commit(memory(disk),file(base),mine);
  assert.deepEqual(next.sessions,[{...disk.sessions[0],day:'2026-12-21'}]);
  const additional=P.putSession(base,{id:'s2',title:'',day:'2026-12-21',items:[{taskId:'b'}]});
  const store=memory(additional);
  assert.throws(()=>commit(store,file(base),P.removeTask(base,'b')),Conflict);
  assert.equal(store.text,file(additional));
});
test('重试只提交原始改动，不会重新带回已删除的外部日程',()=>{
  const store=memory(plan(task('old')));
  const write=store.CompareWrite;
  let calls=0;
  store.CompareWrite=function(expected,next){
    if(++calls===2)this.text=file(plan(task('new')));
    return write.call(this,expected,next);
  };
  const result=commit(store,file(plan()),plan(task('local')));
  assert.equal(calls,3);
  assert.deepEqual(result.next,plan(task('local'),task('new')));
});
test('损坏或不兼容的文件不会被自动覆盖',()=>{
  for(const text of ['','{',file({...P.initial(),version:2}),file({...P.initial(),futureKey:1})]){
    const store=memory(null);
    store.text=text;
    assert.throws(()=>commit(store,file(plan()),plan(task('local'))));
    assert.equal(store.text,text);
  }
});
test('清理旧版示例标记和空值，但拒绝丢失新版事项、共用时段和进度字段',()=>{
  const row=task('a',{sample:true,deadline:null,progress:'',incomplete:false,extendable:false,starred:false});
  assert.deepEqual(parse(file({version:1,tasks:[row],sessions:[]})),plan(task('a')));
  const session={id:'abc',title:'',day:'2026-12-20',start:null,end:null,items:[{taskId:'a',progress:''}]};
  const raw={version:1,tasks:[row],sessions:[session]};
  assert.deepEqual(parse(file(raw)),P.validate(raw));
  for(const piece of [raw,row,session,session.items[0]]){
    piece.futureKey='future';
    assert.throws(()=>parse(file(raw)),Incompatible);
    delete piece.futureKey;
  }
});
test('完成标记样式支持兼容解析、并发合并与未知值保护',()=>{
  const base=plan(task('a'));
  const slashLocal=P.validate({...base,doneStyle:'slash'});
  const remoteAdded=plan(task('remote'),task('a'));
  assert.deepEqual(parse(file({...base,doneStyle:'check'})),base);
  assert.equal(parse(file(slashLocal)).doneStyle,'slash');
  assert.throws(()=>parse(file({...base,doneStyle:'future'})),Incompatible);
  const mergedSlash=commit(memory(remoteAdded),file(base),slashLocal);
  assert.equal(mergedSlash.next.doneStyle,'slash');
  assert.equal(mergedSlash.next.tasks.length,2);
  const backToCheck=P.validate({...mergedSlash.next,doneStyle:'check'});
  const remoteMarked=P.validate({...mergedSlash.next,tasks:mergedSlash.next.tasks.map(t=>t.id==='a'?{...t,done:true}:t)});
  const mergedCheck=commit(memory(remoteMarked),file(mergedSlash.next),backToCheck);
  assert.equal(Object.hasOwn(mergedCheck.next,'doneStyle'),false);
  assert.equal(mergedCheck.next.tasks.find(t=>t.id==='a').done,true);
});
test('时间点支持兼容解析、独立字段并发合并、冲突保护与未知字段拒绝',()=>{
  const m1={id:'m1',title:'演唱会开抢',at:'2026-12-18T12:00',color:'#7d4ec2'};
  const m2={id:'m2',title:'放票提醒',at:'2026-12-19T00:30',color:'#2d6ec4'};
  const base=P.validate({...plan(task('a')),markers:[m1]});
  assert.deepEqual(parse(file({...plan(task('a')),markers:[]})),plan(task('a')));
  assert.deepEqual(parse(file(base)),base);
  assert.throws(()=>parse(file({...base,markers:[{...m1,futureKey:1}]})),Incompatible);
  // 本地改色 + 远端改标题并新增另一时间点与任务，自动合并
  const localColor=P.validate(P.putMarker(base,{...m1,color:'#1f8a7d'}));
  const remoteEdit=P.validate({...P.putMarker(P.putMarker(base,{...m1,title:'抢票开始'}),m2),tasks:[task('remote'),task('a')]});
  const merged=commit(memory(remoteEdit),file(base),localColor);
  assert.equal(merged.next.tasks.length,2);
  assert.deepEqual(merged.next.markers,[
    {id:'m1',title:'抢票开始',at:'2026-12-18T12:00',color:'#1f8a7d'},
    m2
  ]);
  // 同一时间点同字段修改或编辑 vs 删除触发冲突
  const localTitle=P.validate(P.putMarker(base,{...m1,title:'本地标题'}));
  const localDelete=P.validate(P.removeMarker(base,'m1'));
  const store=memory(remoteEdit);
  assert.throws(()=>commit(store,file(base),localTitle),Conflict);
  assert.throws(()=>commit(store,file(base),localDelete),Conflict);
  assert.equal(store.text,file(remoteEdit));
  // 仅本地删除时间点，远端改任务 -> 合并后删除时间点且保留远端任务改动
  const remoteTaskOnly=P.validate({...base,tasks:[task('a',{done:true})]});
  const deleted=commit(memory(remoteTaskOnly),file(base),localDelete);
  assert.equal(Object.hasOwn(deleted.next,'markers'),false);
  assert.equal(deleted.next.tasks[0].done,true);
});
test('单次安排级红叉字段支持兼容解析、空值归一、未知字段拦截与并发合并',()=>{
  const base=P.putSession(plan(task('a'),task('b')),{id:'s',title:'',day:'2026-12-20',items:[{taskId:'a'},{taskId:'b'}]});
  const withFalse={...base,sessions:[{...base.sessions[0],items:[{taskId:'a',incomplete:false},{taskId:'b'}]}]};
  assert.deepEqual(parse(file(withFalse)),base);
  const mine=P.putSession(base,{...base.sessions[0],day:'2026-12-21'});
  const disk=P.setOccurrenceOutcome(base,base.sessions[0],'a','incomplete');
  assert.equal(parse(file(disk)).sessions[0].items[0].incomplete,true);
  const {next}=commit(memory(disk),file(base),mine);
  assert.equal(next.sessions[0].day,'2026-12-21');
  assert.equal(next.sessions[0].items[0].incomplete,true);
  assert.equal(P.outcome(next.tasks.find(t=>t.id==='a')),'unmarked');
  const bad={...disk,sessions:[{...disk.sessions[0],items:[{taskId:'a',incomplete:true,futureKey:1},{taskId:'b'}]}]};
  assert.throws(()=>parse(file(bad)),Incompatible);
});
test('校历配置支持兼容解析、并发合并与未知字段保护',()=>{
  const AW=require('../src/academic-weeks.js');
  const base=plan(task('a'));
  const customCal={enabled:true,terms:[{name:'复旦秋学期',startDate:'2026-09-07',weeks:18,type:'term'}]};
  const customLocal=P.validate({...base,academicCalendar:customCal});
  const remoteAdded=plan(task('remote'),task('a'));
  assert.deepEqual(parse(file({...base,academicCalendar:AW.defaultCalendar()})),base);
  assert.deepEqual(parse(file(customLocal)).academicCalendar,customCal);
  assert.throws(()=>parse(file({...base,academicCalendar:{...customCal,futureFlag:true}})),Incompatible);
  assert.throws(()=>parse(file({...base,academicCalendar:{enabled:true,terms:[{...customCal.terms[0],futureProp:1}]}})),Incompatible);
  assert.throws(()=>parse(file({...base,academicCalendar:{enabled:true,terms:[{...customCal.terms[0],type:'future'}]}})),Incompatible);
  const mergedCustom=commit(memory(remoteAdded),file(base),customLocal);
  assert.deepEqual(mergedCustom.next.academicCalendar,customCal);
  assert.equal(mergedCustom.next.tasks.length,2);
  const resetDefault=P.validate({...mergedCustom.next,academicCalendar:AW.defaultCalendar()});
  const remoteDone=P.validate({...mergedCustom.next,tasks:mergedCustom.next.tasks.map(t=>t.id==='a'?{...t,done:true}:t)});
  const mergedReset=commit(memory(remoteDone),file(mergedCustom.next),resetDefault);
  assert.equal(Object.hasOwn(mergedReset.next,'academicCalendar'),false);
  assert.equal(mergedReset.next.tasks.find(t=>t.id==='a').done,true);
});
test('普通只定日期事项支持解析、并发改期/完成合并，以及取消后清除 extendable:false',()=>{
  const base=plan(task('a'));
  const localDay=P.validate(P.arrangeTask(base,base.tasks[0],null,{day:'2026-12-20'},false,''));
  assert.equal(parse(file(localDay)).tasks[0].extendable,false);
  const remoteMeta=plan(task('remote'),task('a',{location:'宿舍'}));
  const merged=commit(memory(remoteMeta),file(base),localDay);
  const mergedA=merged.next.tasks.find(t=>t.id==='a');
  assert.equal(mergedA.location,'宿舍');
  assert.equal(mergedA.extendable,false);
  assert.equal(merged.next.sessions[0].day,'2026-12-20');
  // 本地换天 + 远端标红叉（普通整项红叉）独立合并
  const localMoved=P.validate(P.arrangeTask(merged.next,mergedA,merged.next.sessions[0],{day:'2026-12-21'},false,''));
  const remoteRed=P.validate(P.setOccurrenceOutcome(merged.next,merged.next.sessions[0],'a','incomplete'));
  const mergedBoth=commit(memory(remoteRed),file(merged.next),localMoved);
  assert.equal(mergedBoth.next.sessions[0].day,'2026-12-21');
  assert.equal(mergedBoth.next.tasks.find(t=>t.id==='a').incomplete,true);
  assert.equal(mergedBoth.next.tasks.find(t=>t.id==='a').extendable,false);
  // 取消安排后回到普通未安排待办（无 extendable:false）
  const cancelled=P.validate(P.cancelPlacement(mergedBoth.next,mergedBoth.next.sessions[0],'a'));
  assert.equal(Object.hasOwn(cancelled.tasks.find(t=>t.id==='a'),'extendable'),false);
});
test('双端离线同时首次设为普通只定日期：同日自动去重并保留整项红叉能力，异日或模式不一致报冲突',()=>{
  const base=plan(task('a'));
  // 1. 双端离线设为同一天的普通只定日期（各自生成不同 session.id）并改不同元数据 -> 自动去重且采用磁盘 ID
  const localSame=P.validate(P.arrangeTask(base,{...base.tasks[0],location:'超市'},null,{day:'2026-12-20'},false,''));
  const diskSame=P.validate(P.arrangeTask(base,{...base.tasks[0],notes:'全脂'},null,{day:'2026-12-20'},false,''));
  assert.notEqual(localSame.sessions[0].id,diskSame.sessions[0].id);
  const merged=commit(memory(diskSame),file(base),localSame);
  assert.equal(merged.next.sessions.length,1);
  assert.equal(merged.next.sessions[0].id,diskSame.sessions[0].id);
  assert.equal(merged.next.sessions[0].day,'2026-12-20');
  const mergedA=merged.next.tasks.find(t=>t.id==='a');
  assert.equal(mergedA.extendable,false);
  assert.equal(mergedA.location,'超市');
  assert.equal(mergedA.notes,'全脂');
  // 合并后打红叉仍作为普通整项退出待办
  const red=P.validate(P.setOccurrenceOutcome(merged.next,merged.next.sessions[0],'a','incomplete'));
  assert.equal(P.outcome(red.tasks[0]),'incomplete');
  assert.equal(red.sessions[0].items[0].incomplete,undefined);
  // 2. 双端离线设为不同日期的普通只定日期 -> 报 Conflict，不产生双份记录
  const localDiff=P.validate(P.arrangeTask(base,base.tasks[0],null,{day:'2026-12-21'},false,''));
  const storeDiff=memory(diskSame);
  assert.throws(()=>commit(storeDiff,file(base),localDiff),Conflict);
  assert.equal(storeDiff.text,file(diskSame));
  // 3. 一端设普通只定日期、另一端设同日可延长只定日期 -> 报 Conflict
  const diskExt=P.validate(P.arrangeTask(base,base.tasks[0],null,{day:'2026-12-20'},true,''));
  const storeExt=memory(diskExt);
  assert.throws(()=>commit(storeExt,file(base),localSame),Conflict);
  assert.equal(storeExt.text,file(diskExt));
});
test('单次安排级完成字段支持兼容解析、双端周六/周天独立完成与进度三方合并，互斥冲突保护与未知字段拦截',()=>{
  const base=P.validate({
    ...plan(task('proj')),
    sessions:[
      {id:'sat',title:'',start:'2026-12-19T14:00',end:'2026-12-19T17:00',items:[{taskId:'proj'}]},
      {id:'sun',title:'',start:'2026-12-20T14:00',end:'2026-12-20T17:00',items:[{taskId:'proj'}]}
    ]
  });
  // done: false 归一化省略，done: true 正常解析，未知字段拒绝
  const withFalse={...base,sessions:[{...base.sessions[0],items:[{taskId:'proj',done:false}]},base.sessions[1]]};
  assert.deepEqual(parse(file(withFalse)),base);
  const satDone=P.setOccurrenceOutcome(base,base.sessions[0],'proj','done');
  assert.equal(parse(file(satDone)).sessions[0].items[0].done,true);
  const badFuture={...satDone,sessions:[{...satDone.sessions[0],items:[{taskId:'proj',done:true,futureFlag:1}]},satDone.sessions[1]]};
  assert.throws(()=>parse(file(badFuture)),Incompatible);
  // 设备 A 点周六完成 + 设备 B 改周六进度且点周天完成 -> 三方合并无冲突
  const deviceB=P.validate(P.putSession(
    P.setOccurrenceOutcome(base,base.sessions[1],'proj','done'),
    {...base.sessions[0],items:[{taskId:'proj',progress:'完成电路仿真'}]}
  ));
  const merged=commit(memory(deviceB),file(base),satDone);
  assert.equal(P.outcome(merged.next.tasks[0]),'unmarked');
  assert.deepEqual(merged.next.sessions[0].items[0],{taskId:'proj',progress:'完成电路仿真',done:true});
  assert.deepEqual(merged.next.sessions[1].items[0],{taskId:'proj',done:true});
  // 设备 A 对周六标完成 vs 设备 B 对周六标未完成 -> 同一原子结果组触发 Conflict，绝不产生双 true
  const satIncomplete=P.setOccurrenceOutcome(base,base.sessions[0],'proj','incomplete');
  const store=memory(satIncomplete);
  assert.throws(()=>commit(store,file(base),satDone),Conflict);
  assert.equal(store.text,file(satIncomplete));
});
test('回归（盲审 P1-③/P1-④）：固定项续排后双端离线一勾一叉报冲突不重复；旧整项完成基线双端分取消周六/周天不互吞',()=>{
  const satStart='2026-12-19T14:00', satEnd='2026-12-19T17:00';
  const sunStart='2026-12-20T14:00', sunEnd='2026-12-20T17:00';

  // P1-③: 固定周六 + 续排周天，双端离线对原固定周六一勾一叉 -> 必须报 Conflict，绝不静默生成两条重复周六记录
  const fixedProj=P.scheduled({...P.blank(),id:'proj',title:'数电 project'},satStart,satEnd);
  const fixedBase=P.validate({
    ...P.initial(),
    tasks:[fixedProj],
    sessions:[{id:'sun',title:'',start:sunStart,end:sunEnd,items:[{taskId:'proj'}]}]
  });
  const devADone=P.validate(P.setOccurrenceOutcome(fixedBase,null,'proj','done'));
  const devBInc=P.validate(P.setOccurrenceOutcome(fixedBase,null,'proj','incomplete'));
  const conflictStore=memory(devBInc);
  assert.throws(()=>commit(conflictStore,file(fixedBase),devADone),Conflict);
  assert.equal(conflictStore.text,file(devBInc));
  // 双端均对原固定周六标完成（随机 session ID 不同）-> 去重保留磁盘 ID，不产生重复周六
  const devBDone=P.validate(P.setOccurrenceOutcome(fixedBase,null,'proj','done'));
  assert.notEqual(devADone.sessions.find(s=>s.id!=='sun').id,devBDone.sessions.find(s=>s.id!=='sun').id);
  const deduped=commit(memory(devBDone),file(fixedBase),devADone);
  assert.equal(deduped.next.sessions.length,2);
  assert.equal(deduped.next.sessions.find(s=>s.id!=='sun').id,devBDone.sessions.find(s=>s.id!=='sun').id);
  // 一端取消原固定周六、另一端对原固定周六标完成 -> 报 Conflict
  const devACancel=P.validate(P.cancelPlacement(fixedBase,null,'proj'));
  assert.throws(()=>commit(memory(devBDone),file(fixedBase),devACancel),Conflict);

  // P1-④: 旧基线整项已完成且周六/周天无显式标记 -> 双端分别取消周六和取消周天，合并后两天均为未标记且整项恢复待办
  const legacyBase=P.validate({
    ...plan(task('proj',{done:true})),
    sessions:[
      {id:'sat',title:'',start:satStart,end:satEnd,items:[{taskId:'proj'}]},
      {id:'sun',title:'',start:sunStart,end:sunEnd,items:[{taskId:'proj'}]}
    ]
  });
  const uncheckSat=P.validate(P.setOccurrenceOutcome(legacyBase,legacyBase.sessions[0],'proj','unmarked'));
  const uncheckSun=P.validate(P.setOccurrenceOutcome(legacyBase,legacyBase.sessions[1],'proj','unmarked'));
  const mergedUnchecks=commit(memory(uncheckSun),file(legacyBase),uncheckSat);
  assert.equal(P.outcome(mergedUnchecks.next.tasks[0]),'unmarked');
  assert.equal(P.itemOutcome(mergedUnchecks.next.tasks[0],mergedUnchecks.next.sessions[0].items[0]),'unmarked');
  assert.equal(P.itemOutcome(mergedUnchecks.next.tasks[0],mergedUnchecks.next.sessions[1].items[0]),'unmarked');
  // 设备 A 取消周天完成 + 设备 B 将周六标没完成 -> 合并为周六没完成、周天未标记
  const incSat=P.validate(P.setOccurrenceOutcome(legacyBase,legacyBase.sessions[0],'proj','incomplete'));
  const mergedMix=commit(memory(incSat),file(legacyBase),uncheckSun);
  assert.equal(P.outcome(mergedMix.next.tasks[0]),'unmarked');
  assert.equal(P.itemOutcome(mergedMix.next.tasks[0],mergedMix.next.sessions[0].items[0]),'incomplete');
  assert.equal(P.itemOutcome(mergedMix.next.tasks[0],mergedMix.next.sessions[1].items[0]),'unmarked');
  // 设备 A 取消周六完成 vs 设备 B 将周六标没完成 -> 同一块有效状态冲突，抛 Conflict
  assert.throws(()=>commit(memory(incSat),file(legacyBase),uncheckSat),Conflict);
});

const D=require('../src/desktop-sync');
const F=require('./helpers/v21-fixtures.cjs');
const one='2026-12-19T00:00:00.000Z',two='2026-12-20T00:00:00.000Z';
test('原始字段白名单、未知来源、格式错、全局 ID 与缺省标签',()=>{
  const raw=F.mixed();
  assert.deepEqual(parse('\ufeff'+file(raw)),raw);
  const noTag=F.mixed();
  delete noTag.memos[0].tags;
  assert.deepEqual(parse(file(noTag)),raw);
  for(const part of [raw,raw.monthlyGoals[0],raw.memos[2],raw.memos[2].annotations[0]]){
    part.future=42;
    assert.throws(()=>parse(file(raw)),Incompatible);
    delete part.future;
  }
  for(const key of ['source','perspective']){
    const p=F.mixed();
    p.memos[2].annotations[1][key]='future';
    assert.throws(()=>parse(file(p)),Incompatible);
  }
  for(const edit of [
    p=>p.monthlyGoals[0].month='1899-12',p=>p.monthlyGoals[0].doneAt=one,
    p=>p.monthlyGoals[0].groupId=9,p=>p.monthlyGoals[0].title=null,
    p=>p.memos[2].annotations[0].source=null,p=>p.memos[2].annotations[0].id='day',
    p=>p.memos[2].annotations[1].id='hand',p=>p.memos[2].annotations[0].createdAt=two,
    p=>p.memos[2].annotations[0].createdAt='2024-02-30T00:00:00.000Z',
    p=>p.memos[0].refs=['current','current'],p=>p.memos[2].refs=['missing'],
    p=>p.memos[0].id='goal',p=>p.memos[1].id='marker',p=>p.monthlyGoals[0].id='D',
    p=>p.memos[0].tags=[],p=>p.memos[0].tags=null,p=>delete p.memos[0].annotations,
    p=>p.memos[0].body='字'.repeat(20001),p=>p.memos[0].updatedAt='2027-01-01T00:00:00Z'
  ]){
    const p=F.mixed();edit(p);
    assert.throws(()=>parse(file(p)),e=>e instanceof Error&&!(e instanceof Incompatible));
  }
});
test('月计划和随心记双端交换对称，同卡批注、引用、标签、时间戳独立合并',()=>{
  const base=F.mixed();
  let a=P.updateMemo(base,'current',{body:'新版 #随记',refs:['old']},one).plan;
  let b=P.updateMemo(base,'current',{pinned:true,refs:['private','period']},one).plan;
  a=P.addMemoAnnotation(a,'current',{text:'本机',source:'user'},two).plan;
  b=P.addMemoAnnotation(b,'current',{text:'另一端',source:'ai',perspective:'meaning'},one).plan;
  b=P.addMemoAnnotation(b,'old',{text:'旧记',source:'user'},two).plan;
  a=P.createMemo(a,{body:'甲'},one).plan;
  b=P.createMemo(b,{body:'乙'},one).plan;
  a=P.updateMonthlyGoal(a,'goal',{done:true,progress:'新进度'},two).plan;
  b=P.updateMonthlyGoal(b,'goal',{done:true,title:'新标题'},one).plan;
  a=P.createMonthlyGoal(a,{title:'甲',month:'2027-01'},two).plan;
  b=P.createMonthlyGoal(b,{title:'乙',month:'2027-01'},one).plan;
  a.groups.reverse();
  b.academicCalendar={enabled:false,terms:[]};
  const merged=D.merge(base,a,b);
  assert.deepEqual(merged,D.merge(base,b,a));
  assert.deepEqual(merged.groups,a.groups);
  assert.deepEqual(merged.academicCalendar,b.academicCalendar);
  assert.deepEqual(merged.monthlyGoals.map(g=>g.title),['新标题','乙','甲']);
  assert.deepEqual(merged.monthlyGoals[0],{...base.monthlyGoals[0],title:'新标题',progress:'新进度',done:true,doneAt:one,updatedAt:two});
  assert.deepEqual(merged.memos.slice(4).map(m=>m.id),[a.memos[4].id,b.memos[4].id].sort());
  const m=merged.memos[2];
  assert.deepEqual(m.tags,['随记']);
  assert.deepEqual(m.refs,['old','period']);
  assert.equal(m.pinned,true);
  assert.equal(m.updatedAt,two);
  assert.deepEqual(m.annotations.slice(-2).map(n=>n.text),['另一端','本机']);
  assert.equal(merged.memos[0].annotations[0].text,'旧记');
  const reopened=P.updateMonthlyGoal(merged,'goal',{done:false},two).plan;
  assert.equal(D.merge(merged,reopened,reopened).monthlyGoals[0].doneAt,null);
});
test('删除与编辑或入链、不可变元数据、同字段分歧、合并后超限都阻止提交',()=>{
  const p=F.mixed();
  const clash=(a,b)=>{
    assert.throws(()=>D.merge(p,a,b),Conflict);
    assert.throws(()=>D.merge(p,b,a),Conflict);
  };
  const gone=P.removeMemo(p,'old',two);
  const edit=body=>P.updateMemo(p,'old',{body},one).plan;
  assert.deepEqual(D.merge(p,gone,p),gone);
  clash(gone,edit('新'));
  clash(gone,P.createMemo(p,{body:'引用',refs:['old']},one).plan);
  clash(gone,P.addMemoAnnotation(p,'old',{source:'user',text:'新增'},one).plan);
  clash(edit('新'),edit('改'));
  clash(P.removeGroup(p,0,1,one),P.createMonthlyGoal(p,{month:'2026-12',title:'新目标'},two).plan);
  const a=F.mixed(),b=F.mixed();
  a.memos[2].annotations[0].text='a';b.memos[2].annotations[0].text='b';
  clash(a,b);
  const changed=F.mixed();
  changed.memos[0].createdAt='2025-01-01T00:00:00.000Z';
  clash(changed,p);
  const extra=P.createMemo(p,{body:'并发新增'},one).plan;
  const other=structuredClone(extra);
  other.memos.at(-1).body='同一 ID';
  clash(extra,other);
  assert.deepEqual(D.merge(p,extra,extra),extra);
  const add=n=>({...p,memos:[...p.memos.slice(0,2),{...p.memos[2],
    annotations:Array.from({length:60},(_,i)=>({...p.memos[2].annotations[0],id:n+i})).concat(p.memos[2].annotations)},p.memos[3]]});
  clash(add('a'),add('b'));
});
test('桌面真实写入前按字节检查，包括 CAS 合并及连续失败',()=>{
  const p=F.sized(P.MAX_SYNC_BYTES),store=memory(p),sync={syncEnabled:true};
  assert.equal(commit(store,file(p),p,false,sync).text,file(p));
  const over=F.sized(P.MAX_SYNC_BYTES+1);
  const tooLarge=e=>e instanceof D.TooLarge&&e.bytes===2097153&&e.limit===2097152;
  assert.throws(()=>commit(store,file(p),over,true,sync),tooLarge);
  assert.equal(store.text,file(p));
  assert.equal(commit(store,file(p),over).text,file(over));
  const base=F.sized(P.MAX_SYNC_BYTES-1),local=structuredClone(base),disk=structuredClone(base);
  local.tasks[0].notes+='x';disk.tasks[1].notes+='y';
  const race=memory(disk);
  assert.throws(()=>commit(race,file(base),local,false,sync),tooLarge);
  assert.equal(race.text,file(disk));
  let calls=0;
  assert.throws(()=>commit({CompareWrite:()=>{calls++;return false;},Read:()=>file(F.mixed())},file(F.mixed()),F.mixed()),Conflict);
  assert.equal(calls,3);
});

test('已知字段损坏不能掩盖未来字段，旧键和纯坏档仍按原有方式处理',()=>{
  const {mixed}=require('./helpers/v21-fixtures.cjs');
  for(const target of [p=>p.groups[0],p=>p.tasks[0],p=>p.sessions[0],p=>p.sessions[0].items[0],
    p=>p.markers[0],p=>p.academicCalendar,p=>p.academicCalendar.terms[0]]){
    const p=mixed();
    p.tasks[0].title='';
    p.academicCalendar={enabled:true,terms:[{name:'冬',startDate:'2026-10-05',weeks:8,type:'term'}]};
    target(p).future=true;
    assert.throws(()=>parse(file(p)),Incompatible);
  }
  for(const cal of [null,[],{},undefined]){
    const p=mixed();p.academicCalendar=cal;p.tasks[0].title='';
    assert.throws(()=>parse(file(p)),e=>e.constructor===Error);
  }
  const p=mixed();
  p.theme='unknown';p.tasks[0].sample=true;delete p.markers[0].color;
  Object.assign(p.sessions[1],{start:null,end:null});
  assert.equal(parse(file(p)).theme,'paper');
});
