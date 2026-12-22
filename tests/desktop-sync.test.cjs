'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const P=require('../src/model.js');
const {commit,parse,Conflict,Incompatible}=require('../src/desktop-sync.js');
const task=(id,changes={})=>({...P.blank(),id,title:id,...changes});
const plan=(...tasks)=>P.validate({...P.initial(),tasks});
const file=p=>JSON.stringify(p);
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
