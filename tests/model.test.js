const test=require('node:test');
const assert=require('node:assert/strict');
const P=require('../src/model');
const {weekPlan}=require('./week-plan');
const day='2026-12-18';
test('初次使用从空白手帐开始，旧计划保留时间和外观',()=>{
  assert.deepEqual(P.initial().tasks,[]);
  const current=weekPlan();
  assert.equal(current.theme,'paper');
  const {theme,titleSize,...legacy}=current;
  const loaded=P.validate(legacy);
  assert.equal(loaded.theme,'paper');
  assert.deepEqual(loaded.tasks,legacy.tasks);
  assert.equal(loaded.startHour,8);
  for(const selected of ['clear','paper','focus','blue']){
    assert.equal(P.validate({...legacy,theme:selected}).theme,selected);
  }
});
test('旧记录全部按普通事项处理，保留标记、时间、备注、分组和顺序',()=>{
  const plan=weekPlan();
  const gym=plan.tasks.find(t=>t.title==='羽毛球');
  Object.assign(gym,{incomplete:true,notes:'改到周末'});
  const {groups,showOverdue,...legacy}=plan;
  const old={...legacy,tasks:plan.tasks.map(t=>({...t,sample:t.title!=='英语课'}))};
  const migrated=P.validate(old);
  assert.deepEqual(migrated,plan);
  assert.deepEqual(P.validate(migrated),plan);
  const past=migrated.tasks.filter(t=>P.missed(t,day+'T21:50'));
  assert.equal(past.length,8);
  assert.ok(!past.some(t=>t.id===gym.id));
  assert.equal(new Set(past.map(t=>t.color)).size,3);
});
test('分组独立于颜色和顺序，删除分组保留全部事项，禁止丢失分组引用',()=>{
  const plan=weekPlan();
  const extra={id:99,name:'阅读',tone:0,icon:'Tag'};
  const updated=P.validate({...plan,groups:[extra,...plan.groups].reverse()});
  assert.deepEqual(updated.tasks,plan.tasks);
  const moved=P.removeGroup(updated,0,99);
  assert.deepEqual(P.validate(moved).tasks,plan.tasks.map(t=>t.color===0?{...t,color:99}:t));
  assert.throws(()=>P.removeGroup(updated,0,0));
  assert.throws(()=>P.validate({...updated,groups:[extra]}));
  assert.throws(()=>P.validate({...updated,groups:[extra,...updated.groups]}));
  assert.throws(()=>P.validate({...plan,groups:[...plan.groups,{...extra,icon:'bad'}]}));
  assert.throws(()=>P.removeGroup({groups:[extra],tasks:[]},99));
});
function item(a,b){return P.scheduled({...P.blank(),title:'test'}, P.toPoint(day,a),P.toPoint(day,b));}
test('留白、绿勾/绿斜线和手动红叉互斥。时间过去不会替人选择',()=>{
  const t=item(60,120);
  assert.equal(P.missed(t,day+'T20:00'),true);
  assert.equal(P.outcome(t),'unmarked');
  const red=P.withOutcome(t,'incomplete');
  assert.equal(P.outcome(red),'incomplete');
  assert.equal(P.missed(red,day+'T20:00'),false);
  assert.equal(P.missed(P.withOutcome(red,'unmarked'),day+'T20:00'),true);
  assert.equal(P.outcome(P.unscheduled(red)),'incomplete');
  assert.equal(P.validate({...P.initial(),tasks:[red]}).tasks[0].incomplete,true);
  const green=P.withOutcome(red,'done');
  assert.equal(P.outcome(green),'done');
  assert.equal(!!green.incomplete,false);
  assert.deepEqual(P.withOutcome(green,'unmarked'),t);
  assert.throws(()=>P.validate({...P.initial(),tasks:[{...red,done:true}]}));
});
test('重点标记独立于排期和完成情况，导入后保留，旧事项默认不标为重点',()=>{
  const old=item(540,660);
  const parse=t=>P.validate({...P.initial(),tasks:[t]}).tasks[0];
  assert.deepEqual(parse(old),old);
  const starred=parse({...old,starred:true});
  for(const mark of ['done','incomplete','unmarked']){
    assert.equal(parse(P.unscheduled(P.withOutcome(starred,mark))).starred,true);
  }
  assert.deepEqual(parse({...starred,starred:false}),old);
  assert.throws(()=>parse({...old,starred:'false'}));
});
test('截止时间独立保存，排期、取消和手动标记均不改动截止时间',()=>{
  const parse=task=>P.validate({...P.initial(),tasks:[task]}).tasks[0];
  const t={...P.blank(),title:'交报告',deadline:'2027-01-01T01:00'};
  assert.deepEqual(parse(t),t);
  const meeting=P.scheduled(t,'2026-12-30T18:00','2026-12-30T19:00');
  assert.deepEqual(P.unscheduled(parse(meeting)),t);
  for(const mark of ['done','incomplete']){
    const closed=parse(P.withOutcome(meeting,mark));
    assert.equal(closed.deadline,t.deadline);
    assert.equal(P.deadlineState(closed,'2027-01-02T12:00'),'closed');
  }
  assert.equal(P.deadlineState(t,'2026-12-31T22:00'),'tomorrow');
  assert.equal(P.deadlineState(t,'2027-01-01T00:59'),'today');
  assert.equal(P.deadlineState(t,'2027-01-01T01:00'),'late');
  assert.equal(P.missed(t,'2027-01-01T00:59'),false);
  assert.equal(P.missed(t,'2027-01-01T01:00'),true);
  assert.equal(P.missedAt(meeting,'2026-12-30T21:00'),meeting.end);
  assert.equal(P.missedAt(meeting,'2027-01-01T01:30'),t.deadline);
  assert.equal(P.outcome(t),'unmarked');
  assert.ok(!Object.hasOwn(parse({...t,deadline:null}),'deadline'));
  for(const deadline of ['2026-02-29','2026-01-01T24:01','2026-12-18T14:60','',true,123]){
    assert.throws(()=>parse({...t,deadline}));
  }
});
test('仅设置截止日期时按本地自然日结束计算，支持闰日',()=>{
  const t={deadline:'2028-02-29'};
  assert.equal(P.deadlineAt(t.deadline),'2028-03-01T00:00');
  assert.equal(P.deadlineState(t,'2028-02-29T23:59'),'today');
  assert.equal(P.deadlineState(t,'2028-03-01T00:00'),'late');
  assert.equal(P.deadlineState({}),'');
});
test('弹性安排跨天共用同一个事项，进度属于当次，删除安排不删除事项',()=>{
  const t={...P.blank(),title:'模电',deadline:'2026-12-22T16:00'};
  const sunday={id:'work',title:'周末',start:'2026-12-20T14:00',end:'2026-12-20T21:00',items:[{taskId:t.id,progress:'第 5 题'}]};
  const monday={id:'more',title:'',day:'2026-12-21',items:[{taskId:t.id}]};
  const base={...P.initial(),tasks:[t]};
  const plan=P.validate(P.putSession(P.putSession(base,sunday),monday));
  assert.deepEqual(plan.tasks,[t]);
  assert.deepEqual(P.validate(JSON.parse(JSON.stringify(plan))),plan);
  assert.equal(P.layout(plan.sessions,'2026-12-20').length,1);
  assert.equal(P.layout(plan.sessions,'2026-12-21').length,0);
  const now='2026-12-20T21:30';
  assert.equal(P.missedAt(t,now,P.nextSlot(t,[sunday],now)),sunday.end);
  assert.equal(P.missedAt(t,now,P.nextSlot(t,plan.sessions,now)),null);
  assert.equal(P.nextSlot(t,plan.sessions,now).id,'more');
  const moved=P.putSession(plan,{...sunday,end:'2026-12-20T22:00'});
  assert.equal(moved.sessions.length,2);
  assert.equal(moved.sessions[0].items[0].progress,'第 5 题');
  assert.equal(moved.sessions[1].items[0].progress,undefined);
  assert.deepEqual(P.validate({...plan,sessions:[]}),base);
  assert.equal(P.validate(P.removeTask(plan,t.id)).sessions,undefined);
  for(const broken of [{day:'2026-12-20'},{id:t.id},{end:sunday.start},{items:[{taskId:'missing'}]},
    {items:[...sunday.items,...sunday.items]},{items:[{taskId:t.id,progress:3}]}]){
    assert.throws(()=>P.validate({...base,sessions:[{...sunday,...broken}]}));
  }
  assert.throws(()=>P.validate({...base,sessions:[monday,monday]}));
});
test('周一开头的日期边界',()=>{
  assert.equal(P.monday('2027-01-03'),'2026-12-28');
  assert.equal(P.shift('2028-02-28',1),'2028-02-29');
  assert.equal(P.toPoint(day,-15),'2026-12-17T23:45');
  assert.equal(P.toPoint(day,1440),'2026-12-19T00:00');
  assert.equal(P.validDate('2026-02-29'),false);
});
test('待办排期再退回不损失信息',()=>{
  const t={...P.blank(),title:'实验',notes:'备忘',location:'实验室',color:2};
  const s=P.scheduled(t,day+'T10:05',day+'T11:40');
  assert.deepEqual(P.unscheduled(s),{...t,duration:95});
  assert.equal(P.missed(s,day+'T11:39'),false);
  assert.equal(P.missed(s,day+'T11:40'),true);
  assert.equal(P.missed({...s,done:true},day+'T12:00'),false);
  assert.equal(P.missed(t,day+'T23:59'),false);
});
test('部分重叠与相邻会议',()=>{
  const list=[item(840,900),item(870,930),item(930,960)];
  const b=P.layout(list,day);
  assert.deepEqual(b.map(o=>[o.count,o.lane]),[[2,0],[2,1],[1,0]]);
  assert.deepEqual(P.conflicts(b),[{start:510,end:540}]);
  assert.deepEqual(P.conflicts(P.layout([list[0],item(900,930)],day)),[]);
  assert.equal(P.layout(list.map(t=>({...t,done:true})),day).length,3);
});
test('同起点、三重冲突与跨午夜',()=>{
  const arr=[item(1380,1530),item(1380,1440),item(1420,1460)];
  const b=P.layout(arr,day);
  assert.deepEqual(b.map(o=>o.count),[3,3,3]);
  assert.deepEqual(P.conflicts(b),[{start:1020,end:1100}]);
  assert.equal(P.layout(arr,P.shift(day,1)).length,0);
});
test('备份往返、重复 ID 和错误日期',()=>{
  const data=weekPlan();
  assert.deepEqual(P.validate(JSON.parse(JSON.stringify(data))),data);
  assert.throws(()=>P.validate({...data,tasks:[data.tasks[0],data.tasks[0]]}));
  assert.throws(()=>P.validate({...data,tasks:[{...item(40,50),end:'2026-13-01T12:00'}]}));
  assert.throws(()=>P.validate({...data,tasks:[{...item(40,50),duration:20}]}));
});
test('从上午六点到次日六点，跨月、跨周、跨年日期正确',()=>{
  for (const date of [day,'2026-12-20','2026-12-31','2028-02-29']){
    for (const m of [0,15,120,1079,1080,1100,1439]){
      const point=P.columnPoint(date,m);
      assert.equal(P.columnDate(point),date);
      assert.equal(P.columnOffset(point),m);
    }
    assert.equal(P.columnDate(P.columnPoint(date,1440)),P.shift(date,1));
  }
  assert.equal(P.columnLabel(0),'06:00');
  assert.equal(P.columnLabel(1080),'24:00');
  assert.equal(P.columnLabel(1140),'01:00');
  assert.equal(P.columnLabel(1440),'06:00');
  assert.equal(P.scrollMinute(8),120);
  assert.equal(P.scrollMinute(1),1140);
});
test('只有经过六点的日程切分成两张卡片',()=>{
  const list=[item(1410,1500),item(1790,1820),item(1800,1860)];
  const a=P.layout(list,day),b=P.layout(list,P.shift(day,1));
  assert.deepEqual(a.map(t=>[t.start,t.end]),[[1050,1140],[1430,1440]]);
  assert.deepEqual(b.map(t=>[t.start,t.end]),[[0,60],[0,20]]);
  assert.deepEqual(P.conflicts(b),[{start:0,end:20}]);
});
test('旧备份保留时间并采用大标题，紧挨或接近的短事项不误拆成冲突并列',()=>{
  const data=weekPlan();delete data.titleSize;
  assert.equal(P.validate(data).titleSize,18);
  const pairs=P.layout([item(510,515),item(515,525)],day);
  assert.deepEqual(pairs.map(o=>[o.count,o.lane]),[[1,0],[1,0]]);
  assert.deepEqual(P.conflicts(pairs),[]);
  // 紧邻 15 分钟、间隔 5/15 分钟、相邻 30 分钟均保持整列单栏
  const close=P.layout([
    item(540,555),item(555,600),
    item(660,675),item(680,720),
    item(780,795),item(810,840),
    item(900,930),item(930,990)
  ],day);
  assert.deepEqual(close.map(o=>[o.count,o.lane]),close.map(()=>[1,0]));
  assert.deepEqual(P.conflicts(close),[]);
  // 冲突组之后紧接的不重叠日程不卷入冲突列
  const afterConflict=P.layout([item(540,570),item(555,570),item(570,630)],day);
  assert.deepEqual(afterConflict.map(o=>[o.count,o.lane]),[[2,0],[2,1],[1,0]]);
  assert.deepEqual(P.conflicts(afterConflict),[{start:195,end:210}]);
});
test('紧凑竖向排布避免短事项互相遮挡，同时保持真正重叠的并列列宽',()=>{
  // 桌面默认行高下，连续 15 分钟与 5+10 分钟均无竖向重叠
  const chain=P.layout([item(540,545),item(545,555),item(555,600)],day);
  for(const [scale,minHeight,compactHeight,inset] of [[1,29,14,2],[44/60,29,14,2],[82/60,40,20,1]]){
    const placed=P.placeBlocks(chain,{scale,minHeight,compactHeight,inset,gap:1});
    assert.deepEqual(placed.map(p=>p.count),[1,1,1]);
    for(let i=0;i<placed.length;i++){
      assert.ok(placed[i].height>=compactHeight);
      if(i>0)assert.ok(placed[i-1].top+placed[i-1].height+1<=placed[i].top+1e-6);
    }
  }
  // 桌面默认 60px/h 下，09:00-09:15 紧邻 09:15-10:00 不偏移后者起点
  const quarter=P.placeBlocks(P.layout([item(540,555),item(555,600)],day),{scale:1,minHeight:29,compactHeight:14,inset:2,gap:1});
  assert.equal(quarter[0].tight,true);
  assert.ok(quarter[0].top+quarter[0].height+1<=quarter[1].top);
  assert.equal(quarter[1].top,197);
  assert.equal(quarter[1].tight,false);
  // 同冲突组中，第 0 列长事项不受第 1 列紧邻短事项挤压
  const mixed=P.placeBlocks(P.layout([item(540,600),item(540,555),item(555,585)],day),{scale:1,minHeight:29,compactHeight:14,inset:2,gap:1});
  assert.deepEqual(mixed.map(p=>[p.count,p.lane]),[[2,0],[2,1],[2,1]]);
  assert.equal(mixed[0].top,182);
  assert.equal(mixed[0].height,56);
  assert.ok(mixed[1].top+mixed[1].height+1<=mixed[2].top);
});
test('完成标记样式默认绿色对勾并兼容旧数据，切换为斜线后持久化',()=>{
  const base=P.initial();
  assert.equal(P.doneStyle(base),'check');
  assert.equal(Object.hasOwn(base,'doneStyle'),false);
  const legacy=weekPlan();
  delete legacy.doneStyle;
  assert.equal(P.doneStyle(P.validate(legacy)),'check');
  assert.equal(Object.hasOwn(P.validate(legacy),'doneStyle'),false);
  const explicitCheck=P.validate({...legacy,doneStyle:'check'});
  assert.equal(P.doneStyle(explicitCheck),'check');
  assert.equal(Object.hasOwn(explicitCheck,'doneStyle'),false);
  const slash=P.validate({...legacy,doneStyle:'slash'});
  assert.equal(P.doneStyle(slash),'slash');
  assert.equal(slash.doneStyle,'slash');
  assert.equal(P.validate(JSON.parse(JSON.stringify(slash))).doneStyle,'slash');
  const fallback=P.validate({...legacy,doneStyle:'other'});
  assert.equal(P.doneStyle(fallback),'check');
  assert.equal(Object.hasOwn(fallback,'doneStyle'),false);
});
test('时间点标记独立保存、支持默认紫与自定义色、凌晨时段换算并兼容旧版无 markers 数据',()=>{
  const base=P.initial();
  assert.equal(Object.hasOwn(base,'markers'),false);
  assert.deepEqual(P.validate({...base,markers:[]}),base);
  const concert=P.blankMarker('2026-12-18T12:00');
  assert.equal(concert.color,P.DEFAULT_MARKER_COLOR);
  const night={id:'m-night',title:' 凌晨抢票 ',at:'2026-12-19T01:30',color:'#2D6EC4'};
  const untinted={id:'m-default',title:'默认紫色',at:'2026-12-18T15:30'};
  const plan=P.validate(P.putMarker(P.putMarker(base,night),untinted));
  assert.equal(plan.markers.length,2);
  assert.deepEqual(plan.markers[0],{id:'m-night',title:'凌晨抢票',at:'2026-12-19T01:30',color:'#2d6ec4'});
  assert.deepEqual(plan.markers[1],{id:'m-default',title:'默认紫色',at:'2026-12-18T15:30',color:P.DEFAULT_MARKER_COLOR});
  assert.equal(P.columnDate(plan.markers[0].at),'2026-12-18');
  assert.equal(P.columnOffset(plan.markers[0].at,'2026-12-18'),1170);
  // 编辑与删除
  const edited=P.validate(P.putMarker(plan,{...plan.markers[0],title:'演唱会开抢',color:'#c24782'}));
  assert.equal(edited.markers.length,2);
  assert.equal(edited.markers[0].title,'演唱会开抢');
  assert.equal(edited.markers[0].color,'#c24782');
  const afterRemoveOne=P.validate(P.removeMarker(edited,'m-night'));
  assert.deepEqual(afterRemoveOne.markers.map(m=>m.id),['m-default']);
  const afterRemoveAll=P.validate(P.removeMarker(afterRemoveOne,'m-default'));
  assert.equal(Object.hasOwn(afterRemoveAll,'markers'),false);
  // 校验非法输入
  const valid={id:'ok1',title:'有效',at:'2026-12-18T10:00',color:'#7d4ec2'};
  assert.throws(()=>P.validate({...base,markers:'bad'}));
  for(const bad of [
    {id:''},{id:'bad id'},{title:'   '},{at:'2026-12-18'},{at:'2026-02-29T10:00'},
    {at:'2026-12-18T24:00'},{color:'purple'},{color:'#123'},{color:''},{color:123}
  ]){
    assert.throws(()=>P.validate({...base,markers:[{...valid,...bad}]}));
  }
  assert.throws(()=>P.validate({...base,markers:[valid,valid]}));
  const t=item(540,600);
  assert.throws(()=>P.validate({...base,tasks:[t],markers:[{...valid,id:t.id}]}));
});
test('可延长事项支持单次安排级红叉：普通红叉开可延长回待办，续排不带红叉，取消续排仍保留在待办',()=>{
  const baseTask=P.withOutcome(item(840,900),'incomplete');
  assert.equal(P.outcome(baseTask),'incomplete');
  const initialPlan=P.validate({...P.initial(),tasks:[baseTask]});
  // Step 2: 勾选可延长后，红叉迁至原历史安排，顶层 task 回到 unmarked
  const extended=P.validate(P.arrangeTask(initialPlan,baseTask,null,{start:baseTask.start,end:baseTask.end},true,'',true));
  assert.equal(P.outcome(extended.tasks[0]),'unmarked');
  assert.equal(extended.tasks[0].start,null);
  assert.equal(extended.sessions.length,1);
  assert.equal(extended.sessions[0].items[0].incomplete,true);
  assert.equal(P.itemOutcome(extended.tasks[0],extended.sessions[0].items[0]),'incomplete');
  // Step 3: 拖出续排不带红叉，nextSlot 优先指向未标记的后续安排
  const follow={id:'follow',title:'',start:P.shift(day,1)+'T14:00',end:P.shift(day,1)+'T15:00',items:[{taskId:baseTask.id}]};
  const continued=P.validate(P.putSession(extended,follow));
  assert.equal(P.itemOutcome(continued.tasks[0],continued.sessions[0].items[0]),'incomplete');
  assert.equal(P.itemOutcome(continued.tasks[0],continued.sessions[1].items[0]),'unmarked');
  assert.equal(P.nextSlot(continued.tasks[0],continued.sessions,day+'T12:00').id,'follow');
  // Step 4: 取消续排后，历史安排保留红叉，事项仍为 unmarked 可继续续排
  const afterCancel=P.validate(P.cancelPlacement(continued,continued.sessions[1],baseTask.id));
  assert.equal(P.outcome(afterCancel.tasks[0]),'unmarked');
  assert.equal(afterCancel.sessions.length,1);
  assert.equal(afterCancel.sessions[0].items[0].incomplete,true);
  assert.equal(P.missedAt(afterCancel.tasks[0],day+'T20:00',P.nextSlot(afterCancel.tasks[0],afterCancel.sessions,day+'T20:00')),null);
  // 取消最后一次安排后记住 extendable=true，仍保持 unmarked
  const afterLast=P.validate(P.cancelPlacement(afterCancel,afterCancel.sessions[0],baseTask.id));
  assert.equal(P.outcome(afterLast.tasks[0]),'unmarked');
  assert.equal(afterLast.tasks[0].extendable,true);
  assert.equal(afterLast.sessions,undefined);
  // setOccurrenceOutcome: 单次标红叉不影响其他次与顶层待办；整体标完成覆盖所有安排；普通事项标红叉仍在顶层
  const two=P.validate(P.putSession(extended,{id:'s2',title:'',start:P.shift(day,2)+'T10:00',end:P.shift(day,2)+'T11:00',items:[{taskId:baseTask.id}]}));
  const clearedFirst=P.validate(P.setOccurrenceOutcome(two,two.sessions[0],baseTask.id,'unmarked'));
  assert.equal(Object.hasOwn(clearedFirst.sessions[0].items[0],'incomplete'),false);
  const markedSecond=P.validate(P.setOccurrenceOutcome(clearedFirst,clearedFirst.sessions[1],baseTask.id,'incomplete'));
  assert.equal(P.outcome(markedSecond.tasks[0]),'unmarked');
  assert.equal(markedSecond.sessions[0].items[0].incomplete,undefined);
  assert.equal(markedSecond.sessions[1].items[0].incomplete,true);
  const doneFirst=P.validate(P.setOccurrenceOutcome(markedSecond,markedSecond.sessions[0],baseTask.id,'done'));
  assert.equal(P.outcome(doneFirst.tasks[0]),'unmarked');
  assert.equal(doneFirst.sessions[0].items[0].done,true);
  assert.equal(P.itemOutcome(doneFirst.tasks[0],doneFirst.sessions[0].items[0]),'done');
  assert.equal(P.itemOutcome(doneFirst.tasks[0],doneFirst.sessions[1].items[0]),'incomplete');
  const doneWhole=P.validate(P.setTaskOutcome(doneFirst,baseTask.id,'done'));
  assert.equal(P.outcome(doneWhole.tasks[0]),'done');
  assert.equal(P.itemOutcome(doneWhole.tasks[0],doneWhole.sessions[0].items[0]),'done');
  assert.equal(P.itemOutcome(doneWhole.tasks[0],doneWhole.sessions[1].items[0]),'incomplete');
  // 改回普通不可延长日程时，红叉回到顶层并退出待办
  const backOrdinary=P.validate(P.arrangeTask(afterCancel,P.withOutcome(afterCancel.tasks[0],'incomplete'),afterCancel.sessions[0],{start:baseTask.start,end:baseTask.end},false,''));
  assert.equal(P.outcome(backOrdinary.tasks[0]),'incomplete');
  assert.equal(backOrdinary.sessions,undefined);
  // 校验：false 归一化省略，非法类型拒绝
  const norm=P.validate({...afterCancel,sessions:[{...afterCancel.sessions[0],items:[{taskId:baseTask.id,incomplete:false}]}]});
  assert.equal(Object.hasOwn(norm.sessions[0].items[0],'incomplete'),false);
  assert.throws(()=>P.validate({...afterCancel,sessions:[{...afterCancel.sessions[0],items:[{taskId:baseTask.id,incomplete:'yes'}]}]}));
});
test('校历周数默认启用上科大校历且旧数据规范等价，自定义与关闭开关均持久化',()=>{
  const AW=require('../src/academic-weeks');
  const base=P.initial();
  assert.equal(Object.hasOwn(base,'academicCalendar'),false);
  assert.equal(P.academicCalendar(base).enabled,true);
  assert.equal(P.academicCalendar(base).terms.length,10);
  const legacy=weekPlan();
  assert.equal(Object.hasOwn(P.validate(legacy),'academicCalendar'),false);
  const explicitDefault=P.validate({...legacy,academicCalendar:AW.defaultCalendar()});
  assert.equal(Object.hasOwn(explicitDefault,'academicCalendar'),false);
  const disabled=P.validate({...legacy,academicCalendar:{enabled:false,terms:AW.presetShanghaitech()}});
  assert.equal(disabled.academicCalendar.enabled,false);
  assert.deepEqual(P.validate(JSON.parse(JSON.stringify(disabled))),disabled);
  const custom=P.validate({...legacy,academicCalendar:{enabled:true,terms:[{name:'自定义学期',startDate:'2026-09-16',weeks:16,type:'term'}]}});
  assert.deepEqual(custom.academicCalendar,{enabled:true,terms:[{name:'自定义学期',startDate:'2026-09-14',weeks:16,type:'term'}]});
  const empty=P.validate({...legacy,academicCalendar:{enabled:true,terms:[]}});
  assert.deepEqual(empty.academicCalendar,{enabled:true,terms:[]});
  assert.throws(()=>P.validate({...legacy,academicCalendar:{enabled:true,terms:[{name:'',startDate:'2026-09-14',weeks:16,type:'term'}]}}));
});
test('普通只定日期事项与可延长只定日期事项解耦，兼容旧数据并准确处理转时段、取消与红叉',()=>{
  const base=P.initial();
  const plain={...P.blank(),title:'买牛奶',color:1};
  // 1. 直接创建普通（非可延长）只定日期事项
  const onDay=P.validate(P.arrangeTask(base,plain,null,{day},false,''));
  assert.equal(onDay.tasks[0].start,null);
  assert.equal(onDay.tasks[0].extendable,false);
  assert.equal(onDay.sessions.length,1);
  assert.equal(onDay.sessions[0].day,day);
  assert.equal(P.isExtendable(onDay.tasks[0],onDay.sessions),false);
  assert.deepEqual(P.validate(JSON.parse(JSON.stringify(onDay))),onDay);
  // 2. 普通只定日期事项手动标红叉：作用于整项（退出待办），不在 session item 上留红叉
  const red=P.validate(P.setOccurrenceOutcome(onDay,onDay.sessions[0],plain.id,'incomplete'));
  assert.equal(P.outcome(red.tasks[0]),'incomplete');
  assert.equal(red.sessions[0].items[0].incomplete,undefined);
  assert.equal(P.itemOutcome(red.tasks[0],red.sessions[0].items[0]),'incomplete');
  // 3. 普通红叉只定日期事项开启可延长：红叉迁至该次安排，事项恢复未标记回待办
  const upgraded=P.validate(P.arrangeTask(red,red.tasks[0],red.sessions[0],{day},true,'',true));
  assert.equal(P.outcome(upgraded.tasks[0]),'unmarked');
  assert.equal(Object.hasOwn(upgraded.tasks[0],'extendable'),false);
  assert.equal(upgraded.sessions[0].items[0].incomplete,true);
  assert.equal(P.isExtendable(upgraded.tasks[0],upgraded.sessions),true);
  // 4. 普通只定日期事项换天、转普通指定时段、转回只定日期、取消安排均保持非可延长且不留脏字段
  const movedDay=P.validate(P.arrangeTask(onDay,onDay.tasks[0],onDay.sessions[0],{day:P.shift(day,1)},false,''));
  assert.equal(movedDay.sessions[0].id,onDay.sessions[0].id);
  assert.equal(movedDay.sessions[0].day,P.shift(day,1));
  assert.equal(movedDay.tasks[0].extendable,false);
  const timed=P.validate(P.arrangeTask(movedDay,movedDay.tasks[0],movedDay.sessions[0],{start:day+'T14:00',end:day+'T15:00'},false,''));
  assert.equal(timed.sessions,undefined);
  assert.equal(timed.tasks[0].start,day+'T14:00');
  assert.equal(Object.hasOwn(timed.tasks[0],'extendable'),false);
  const backToDay=P.validate(P.arrangeTask(timed,timed.tasks[0],null,{day},false,''));
  assert.equal(backToDay.tasks[0].start,null);
  assert.equal(backToDay.tasks[0].duration,60);
  assert.equal(backToDay.tasks[0].extendable,false);
  assert.equal(backToDay.sessions[0].day,day);
  const cancelled=P.validate(P.cancelPlacement(backToDay,backToDay.sessions[0],plain.id));
  assert.equal(cancelled.sessions,undefined);
  assert.equal(cancelled.tasks[0].start,null);
  assert.equal(Object.hasOwn(cancelled.tasks[0],'extendable'),false);
  // 5. 旧数据无 extendable 字段的只定日期 session 保持 100% 兼容，仍按可延长处理
  const legacyTask={...P.blank(),title:'旧版当天'};
  const legacyPlan=P.validate({...base,tasks:[legacyTask],sessions:[{id:'old-day',title:'',day,items:[{taskId:legacyTask.id}]}]});
  assert.equal(P.isExtendable(legacyPlan.tasks[0],legacyPlan.sessions),true);
  const legacyRed=P.validate(P.setOccurrenceOutcome(legacyPlan,legacyPlan.sessions[0],legacyTask.id,'incomplete'));
  assert.equal(P.outcome(legacyRed.tasks[0]),'unmarked');
  assert.equal(legacyRed.sessions[0].items[0].incomplete,true);
  const legacyCancelled=P.validate(P.cancelPlacement(legacyPlan,legacyPlan.sessions[0],legacyTask.id));
  assert.equal(legacyCancelled.tasks[0].extendable,true);
});
test('回归：普通只定日期保留进度统一读取、固定+续排标红叉迁移、保留历史时的固定编辑不丢失 extendable:false',()=>{
  const base=P.initial();
  // P0-②: 可延长带进度改普通当天后，occurrenceProgress 仍可读出 task.progress，且不串读到其他可延长安排
  const t1={...P.blank(),title:'刷题'};
  const ext=P.validate(P.arrangeTask(base,t1,null,{day},true,'做到第 5 题'));
  const plainDay=P.validate(P.arrangeTask(ext,ext.tasks[0],ext.sessions[0],{day},false,'做到第 5 题'));
  assert.equal(plainDay.tasks[0].progress,'做到第 5 题');
  assert.equal(plainDay.sessions[0].items[0].progress,undefined);
  assert.equal(P.occurrenceProgress(plainDay.tasks[0],plainDay.sessions[0]),'做到第 5 题');
  assert.equal(P.occurrenceProgress(plainDay.tasks[0],null),'做到第 5 题');
  // 存在固定时段进度时，另一条可延长安排不误读 task.progress
  const fixedWithSess=P.validate({
    ...base,
    tasks:[{...P.scheduled(t1,day+'T10:00',day+'T11:00'),progress:'固定进度'}],
    sessions:[{id:'s-ext',title:'',day:P.shift(day,1),items:[{taskId:t1.id}]}]
  });
  assert.equal(P.occurrenceProgress(fixedWithSess.tasks[0],fixedWithSess.sessions[0]),'');
  assert.equal(P.occurrenceProgress(fixedWithSess.tasks[0],null),'固定进度');
  // P1-②: 固定时段已续排时，对原固定安排标 incomplete 应先迁为单次红叉 session 并保留进度，整项与续排保持 unmarked
  const markedFixed=P.validate(P.setOccurrenceOutcome(fixedWithSess,null,t1.id,'incomplete'));
  assert.equal(P.outcome(markedFixed.tasks[0]),'unmarked');
  assert.equal(markedFixed.tasks[0].start,null);
  assert.equal(markedFixed.tasks[0].progress,undefined);
  assert.equal(markedFixed.sessions.length,2);
  const migrated=markedFixed.sessions.find(s=>s.id!=='s-ext');
  assert.equal(migrated.start,day+'T10:00');
  assert.equal(migrated.end,day+'T11:00');
  assert.equal(migrated.items[0].progress,'固定进度');
  assert.equal(migrated.items[0].incomplete,true);
  assert.equal(markedFixed.sessions.find(s=>s.id==='s-ext').items[0].incomplete,undefined);
  // P0-① 模型层：存在历史可延长当天 A 且续排 B 改普通时段后，编辑 B 保持 extendable:false 且不动 A
  const withA=P.validate(P.arrangeTask(base,t1,null,{day},true,'旧进度'));
  const withAB=P.validate(P.putSession(withA,{id:'b-sess',title:'',start:P.shift(day,1)+'T10:00',end:P.shift(day,1)+'T11:00',items:[{taskId:t1.id}]}));
  const bFixed=P.validate(P.arrangeTask(withAB,withAB.tasks[0],withAB.sessions[1],{start:P.shift(day,1)+'T10:00',end:P.shift(day,1)+'T11:00'},false,''));
  assert.equal(bFixed.tasks[0].extendable,false);
  assert.equal(bFixed.sessions.length,1);
  assert.equal(bFixed.sessions[0].items[0].progress,'旧进度');
  const bEdited=P.validate(P.arrangeTask(bFixed,bFixed.tasks[0],null,{start:P.shift(day,1)+'T14:00',end:P.shift(day,1)+'T15:00'},false,''));
  assert.equal(bEdited.tasks[0].extendable,false);
  assert.equal(bEdited.tasks[0].start,P.shift(day,1)+'T14:00');
  assert.equal(bEdited.sessions.length,1);
  assert.equal(bEdited.sessions[0].items[0].progress,'旧进度');
});
test('可延长/续排事项支持单次安排级完成：周六点完成不影响周天且保留待办，整项结案保留历史红叉，兼容旧版 task.done',()=>{
  const sat='2026-12-19', sun='2026-12-20', fri='2026-12-18';
  const proj={...P.blank(),title:'数电 project',color:2};
  const sSat={id:'sat',title:'',start:sat+'T14:00',end:sat+'T17:00',items:[{taskId:proj.id}]};
  const sSun={id:'sun',title:'',start:sun+'T14:00',end:sun+'T17:00',items:[{taskId:proj.id}]};
  const base=P.validate({...P.initial(),tasks:[proj],sessions:[sSat,sSun]});
  // 1. 周六点完成 -> 仅周六 item.done=true，周天仍 unmarked，整项仍 unmarked 留在待办
  const satDone=P.validate(P.setOccurrenceOutcome(base,base.sessions[0],proj.id,'done'));
  assert.equal(P.outcome(satDone.tasks[0]),'unmarked');
  assert.equal(satDone.sessions[0].items[0].done,true);
  assert.equal(Object.hasOwn(satDone.sessions[1].items[0],'done'),false);
  assert.equal(P.itemOutcome(satDone.tasks[0],satDone.sessions[0].items[0]),'done');
  assert.equal(P.itemOutcome(satDone.tasks[0],satDone.sessions[1].items[0]),'unmarked');
  // 2. 周六未结束时提前点完，nextSlot 跳过已完成的周六，指向未标记的周天
  assert.equal(P.nextSlot(satDone.tasks[0],satDone.sessions,sat+'T15:00').id,'sun');
  // 3. 仅有周六历史块且已标 item.done=true，不再触发过期提醒
  const onlySat=P.validate(P.cancelPlacement(satDone,satDone.sessions[1],proj.id));
  assert.equal(P.outcome(onlySat.tasks[0]),'unmarked');
  assert.equal(P.missedAt(onlySat.tasks[0],sat+'T20:00',P.nextSlot(onlySat.tasks[0],onlySat.sessions,sat+'T20:00')),null);
  // 4. 在待办整项结案：task.done=true，未标块回退显示已完成，已有历史红叉块保留红叉
  const sFri={id:'fri',title:'',start:fri+'T10:00',end:fri+'T12:00',items:[{taskId:proj.id,incomplete:true}]};
  const withHistory=P.validate(P.putSession(satDone,sFri));
  const closed=P.validate(P.setTaskOutcome(withHistory,proj.id,'done'));
  assert.equal(P.outcome(closed.tasks[0]),'done');
  assert.equal(P.itemOutcome(closed.tasks[0],closed.sessions.find(s=>s.id==='sat').items[0]),'done');
  assert.equal(P.itemOutcome(closed.tasks[0],closed.sessions.find(s=>s.id==='sun').items[0]),'done');
  assert.equal(P.itemOutcome(closed.tasks[0],closed.sessions.find(s=>s.id==='fri').items[0]),'incomplete');
  // 5. 旧版 plan.json 顶层 task.done=true 100% 兼容；取消其中一次的完成时，另一块物化为 item.done=true，整项恢复待办
  const legacyClosed=P.validate({...P.initial(),tasks:[{...proj,done:true}],sessions:[sSat,sSun]});
  assert.equal(P.itemOutcome(legacyClosed.tasks[0],legacyClosed.sessions[0].items[0]),'done');
  assert.equal(P.itemOutcome(legacyClosed.tasks[0],legacyClosed.sessions[1].items[0]),'done');
  const uncheckedSat=P.validate(P.setOccurrenceOutcome(legacyClosed,legacyClosed.sessions[0],proj.id,'unmarked'));
  assert.equal(P.outcome(uncheckedSat.tasks[0]),'unmarked');
  assert.equal(P.itemOutcome(uncheckedSat.tasks[0],uncheckedSat.sessions[0].items[0]),'unmarked');
  assert.equal(P.itemOutcome(uncheckedSat.tasks[0],uncheckedSat.sessions[1].items[0]),'done');
  assert.equal(uncheckedSat.sessions[1].items[0].done,true);
  // 6. 校验：done:false 归一化省略，done 与 incomplete 不可同时为 true，非法类型拒绝
  const norm=P.validate({...base,sessions:[{...sSat,items:[{taskId:proj.id,done:false}]},sSun]});
  assert.equal(Object.hasOwn(norm.sessions[0].items[0],'done'),false);
  assert.throws(()=>P.validate({...base,sessions:[{...sSat,items:[{taskId:proj.id,done:true,incomplete:true}]}]}));
  assert.throws(()=>P.validate({...base,sessions:[{...sSat,items:[{taskId:proj.id,done:'yes'}]}]}));
});
test('回归（盲审 P1-①/P1-②）：单次切待安排或取消可延长不误结案其他续排，整项结案后改历史进度不抹除显式 item.done',()=>{
  const sat='2026-12-19', sun='2026-12-20';
  const proj={...P.blank(),title:'数电 project',color:2};
  const sSat={id:'sat',title:'',start:sat+'T14:00',end:sat+'T17:00',items:[{taskId:proj.id,done:true}]};
  const sSun={id:'sun',title:'',start:sun+'T14:00',end:sun+'T17:00',items:[{taskId:proj.id}]};
  const base=P.validate({...P.initial(),tasks:[proj],sessions:[sSat,sSun]});

  // P1-①a: 已勾完成的周六块切回待安排（range=null），只取消周六，绝不把 done 写回顶层误结案周天
  const satToInbox=P.validate(P.arrangeTask(base,P.withOutcome(base.tasks[0],'done'),base.sessions[0],null,false,''));
  assert.equal(P.outcome(satToInbox.tasks[0]),'unmarked');
  assert.equal(satToInbox.sessions.length,1);
  assert.equal(satToInbox.sessions[0].id,'sun');
  assert.equal(P.itemOutcome(satToInbox.tasks[0],satToInbox.sessions[0].items[0]),'unmarked');

  // P1-①b: 已勾完成的周六块取消勾选可延长（extend=false），保留周六 done 且不误结案周天
  const satUnextend=P.validate(P.arrangeTask(base,P.withOutcome(base.tasks[0],'done'),base.sessions[0],{start:sSat.start,end:sSat.end},false,''));
  assert.equal(P.outcome(satUnextend.tasks[0]),'unmarked');
  assert.equal(satUnextend.tasks[0].extendable,false);
  assert.equal(satUnextend.sessions.find(s=>s.id==='sat').items[0].done,true);
  assert.equal(P.itemOutcome(satUnextend.tasks[0],satUnextend.sessions.find(s=>s.id==='sun').items[0]),'unmarked');

  // P1-①c: 固定周六 + 续排周天，在编辑器对固定周六标完成（未勾选可延长）-> 迁为单次完成 session，不误结案周天
  const mixedTask=P.scheduled({...P.blank(),title:'混合项目',color:2},sat+'T10:00',sat+'T12:00');
  const mixedBase=P.validate({...P.initial(),tasks:[mixedTask],sessions:[{id:'m-sun',title:'',start:sun+'T10:00',end:sun+'T12:00',items:[{taskId:mixedTask.id}]}]});
  const mixedDone=P.validate(P.arrangeTask(mixedBase,P.withOutcome(mixedBase.tasks[0],'done'),null,{start:mixedTask.start,end:mixedTask.end},false,''));
  assert.equal(P.outcome(mixedDone.tasks[0]),'unmarked');
  assert.equal(mixedDone.tasks[0].start,null);
  assert.equal(mixedDone.sessions.length,2);
  assert.equal(mixedDone.sessions.find(s=>s.id!=='m-sun').items[0].done,true);
  assert.equal(P.itemOutcome(mixedDone.tasks[0],mixedDone.sessions.find(s=>s.id==='m-sun').items[0]),'unmarked');

  // P1-②: 周六显式 item.done=true 后整项结案，再改周六进度或重复标完成 -> 显式 item.done 不被抹除，重开整项后周六仍保留勾、周天恢复未标记
  const closed=P.validate(P.setTaskOutcome(base,proj.id,'done'));
  const repeated=P.validate(P.setOccurrenceOutcome(closed,closed.sessions[0],proj.id,'done'));
  assert.equal(repeated.sessions[0].items[0].done,true);
  const editedProg=P.validate(P.arrangeTask(repeated,P.withOutcome(repeated.tasks[0],'done'),repeated.sessions[0],{start:sSat.start,end:sSat.end},true,'补充周六记录','done'));
  assert.equal(editedProg.tasks[0].done,true);
  assert.equal(editedProg.sessions[0].items[0].done,true);
  assert.equal(editedProg.sessions[0].items[0].progress,'补充周六记录');
  const reopened=P.validate(P.setTaskOutcome(editedProg,proj.id,'unmarked'));
  assert.equal(P.outcome(reopened.tasks[0]),'unmarked');
  assert.equal(P.itemOutcome(reopened.tasks[0],reopened.sessions[0].items[0]),'done');
  assert.equal(P.itemOutcome(reopened.tasks[0],reopened.sessions[1].items[0]),'unmarked');
});
test('回归（复审 5 项边界）：固定+session 关可延长、两 session 关可延长再切待安排、已结案混合项改固定块不重复、结案后关可延长再重开保留显式勾、先关可延长再结案补进度不误重开',()=>{
  const sat='2026-12-19', sun='2026-12-20';
  // 1. 固定周日 + 已勾周六 session，关周六「可延长」不误结案周日
  const fixedSun=P.scheduled({...P.blank(),title:'固定周日+周六勾',color:2},sun+'T14:00',sun+'T17:00');
  const satDoneSess={id:'sat-done',title:'',start:sat+'T14:00',end:sat+'T17:00',items:[{taskId:fixedSun.id,done:true}]};
  const case1Base=P.validate({...P.initial(),tasks:[fixedSun],sessions:[satDoneSess]});
  const case1After=P.validate(P.arrangeTask(case1Base,P.withOutcome(case1Base.tasks[0],'done'),case1Base.sessions[0],{start:satDoneSess.start,end:satDoneSess.end},false,''));
  assert.equal(P.outcome(case1After.tasks[0]),'unmarked');
  assert.equal(case1After.tasks[0].extendable,false);
  assert.equal(case1After.sessions.length,2);
  assert.equal(case1After.sessions.find(s=>s.id==='sat-done').items[0].done,true);
  assert.equal(P.itemOutcome(case1After.tasks[0],case1After.sessions.find(s=>s.id!=='sat-done').items[0]),'unmarked');

  // 2. 两个 session：先关周六「可延长」，再把周六切「待安排」-> 不误结案周日
  const twoTask={...P.blank(),title:'双安排切待安排',color:2};
  const sSat={id:'sat2',title:'',start:sat+'T14:00',end:sat+'T17:00',items:[{taskId:twoTask.id,done:true}]};
  const sSun={id:'sun2',title:'',start:sun+'T14:00',end:sun+'T17:00',items:[{taskId:twoTask.id}]};
  const case2Base=P.validate({...P.initial(),tasks:[twoTask],sessions:[sSat,sSun]});
  const case2Unext=P.validate(P.arrangeTask(case2Base,P.withOutcome(case2Base.tasks[0],'done'),case2Base.sessions[0],{start:sSat.start,end:sSat.end},false,''));
  assert.equal(case2Unext.tasks[0].extendable,false);
  const case2Inbox=P.validate(P.arrangeTask(case2Unext,P.withOutcome(case2Unext.tasks[0],'done'),case2Unext.sessions[0],null,false,''));
  assert.equal(P.outcome(case2Inbox.tasks[0]),'unmarked');
  assert.equal(case2Inbox.sessions.length,1);
  assert.equal(case2Inbox.sessions[0].id,'sun2');
  assert.equal(P.itemOutcome(case2Inbox.tasks[0],case2Inbox.sessions[0].items[0]),'unmarked');

  // 3. 已结案混合项（固定周六 + 周日 session）在编辑器把固定周六改为未标记或红叉 -> 物化跳过正在编辑的固定块，不产生重复块
  const closedMixed=P.withOutcome(P.scheduled({...P.blank(),title:'已结案混合项',color:2},sat+'T10:00',sat+'T12:00'),'done');
  const mixedBase=P.validate({...P.initial(),tasks:[closedMixed],sessions:[{id:'msun',title:'',start:sun+'T10:00',end:sun+'T12:00',items:[{taskId:closedMixed.id}]}]});
  const fixedUnmarked=P.validate(P.arrangeTask(mixedBase,P.withOutcome(mixedBase.tasks[0],'unmarked'),null,{start:closedMixed.start,end:closedMixed.end},false,''));
  assert.equal(P.outcome(fixedUnmarked.tasks[0]),'unmarked');
  assert.equal(fixedUnmarked.tasks[0].start,sat+'T10:00');
  assert.equal(fixedUnmarked.sessions.length,1,'改固定块为未标记不得产生重复周六块');
  assert.equal(fixedUnmarked.sessions[0].id,'msun');
  assert.equal(fixedUnmarked.sessions[0].items[0].done,true);
  const fixedIncomplete=P.validate(P.arrangeTask(mixedBase,P.withOutcome(mixedBase.tasks[0],'incomplete'),null,{start:closedMixed.start,end:closedMixed.end},false,''));
  assert.equal(P.outcome(fixedIncomplete.tasks[0]),'unmarked');
  assert.equal(fixedIncomplete.tasks[0].start,null);
  assert.equal(fixedIncomplete.sessions.length,2,'改固定块为红叉不得产生重复周六块');
  assert.equal(fixedIncomplete.sessions.find(s=>s.id==='msun').items[0].done,true);
  assert.equal(fixedIncomplete.sessions.find(s=>s.id!=='msun').items[0].incomplete,true);

  // 4. 整项结案后对显式 item.done=true 的周六关「可延长」，再重开整项 -> 周六显式勾仍保留，周日恢复未标记
  const case4Closed=P.validate(P.setTaskOutcome(case2Base,twoTask.id,'done'));
  const case4Unext=P.validate(P.arrangeTask(case4Closed,P.withOutcome(case4Closed.tasks[0],'done'),case4Closed.sessions[0],{start:sSat.start,end:sSat.end},false,''));
  assert.equal(case4Unext.tasks[0].done,true);
  assert.equal(case4Unext.tasks[0].extendable,false);
  assert.equal(case4Unext.sessions.find(s=>s.id==='sat2').items[0].done,true);
  const case4Reopen=P.validate(P.setTaskOutcome(case4Unext,twoTask.id,'unmarked'));
  assert.equal(P.outcome(case4Reopen.tasks[0]),'unmarked');
  assert.equal(P.itemOutcome(case4Reopen.tasks[0],case4Reopen.sessions.find(s=>s.id==='sat2').items[0]),'done');
  assert.equal(P.itemOutcome(case4Reopen.tasks[0],case4Reopen.sessions.find(s=>s.id==='sun2').items[0]),'unmarked');

  // 5. 先关「可延长」再结案，随后补周六进度（extend=true, occurrenceMark=undefined）-> 保持整项结案、周日继承勾不丢、周六显式勾保留
  const case5Closed=P.validate(P.setTaskOutcome(case2Unext,twoTask.id,'done'));
  const case5Prog=P.validate(P.arrangeTask(case5Closed,case5Closed.tasks[0],case5Closed.sessions[0],{start:sSat.start,end:sSat.end},true,'补记周六进度'));
  assert.equal(case5Prog.tasks[0].done,true);
  assert.equal(case5Prog.sessions.find(s=>s.id==='sat2').items[0].progress,'补记周六进度');
  assert.equal(case5Prog.sessions.find(s=>s.id==='sat2').items[0].done,true);
  assert.equal(P.itemOutcome(case5Prog.tasks[0],case5Prog.sessions.find(s=>s.id==='sun2').items[0]),'done');

  // 6. 周日固定块 + 周六 session 整项结案后，编辑周六改为未标记并关闭可延长：指定时段与只定日期两种保存均不得重复迁移周日块
  const closedSunFixed=P.withOutcome(P.scheduled({...P.blank(),title:'周日固定+周六session结案',color:2},sun+'T14:00',sun+'T17:00'),'done');
  const closedSatSess={id:'sat6',title:'',start:sat+'T14:00',end:sat+'T17:00',items:[{taskId:closedSunFixed.id}]};
  const case6Base=P.validate({...P.initial(),tasks:[closedSunFixed],sessions:[closedSatSess]});
  // 混合计划中两个来源都可见，继承的勾不等于显式标记。
  const slots=P.sessionsFor(case6Base,closedSunFixed.id);
  assert.deepEqual(P.placements(closedSunFixed,slots).map(s=>s.id),[closedSunFixed.id,'sat6']);
  assert.equal(P.isOrdinarySingle(closedSunFixed,slots),false);
  assert.equal(P.effectiveOutcome(closedSunFixed,slots[0]),'done');
  assert.equal(P.itemMarked(closedSunFixed,slots[0]),false);
  // 6a. 指定时段保存
  const case6Timed=P.validate(P.arrangeTask(case6Base,P.withOutcome(case6Base.tasks[0],'unmarked'),case6Base.sessions[0],{start:sat+'T14:00',end:sat+'T17:00'},false,''));
  assert.equal(P.outcome(case6Timed.tasks[0]),'unmarked');
  assert.equal(case6Timed.tasks[0].start,sat+'T14:00');
  assert.equal(case6Timed.tasks[0].extendable,false);
  assert.equal(case6Timed.sessions.length,1,'指定时段保存不得重复迁移周日固定块');
  assert.equal(case6Timed.sessions[0].start,sun+'T14:00');
  assert.equal(case6Timed.sessions[0].items[0].done,true);
  // 6b. 只定日期保存
  const case6Day=P.validate(P.arrangeTask(case6Base,P.withOutcome(case6Base.tasks[0],'unmarked'),case6Base.sessions[0],{day:sat},false,''));
  assert.equal(P.outcome(case6Day.tasks[0]),'unmarked');
  assert.equal(case6Day.tasks[0].start,null);
  assert.equal(case6Day.tasks[0].extendable,false);
  assert.equal(case6Day.sessions.length,2,'只定日期保存应仅保留周六当天块与唯一周日完成块');
  const sunSessions=case6Day.sessions.filter(s=>s.start===sun+'T14:00');
  assert.equal(sunSessions.length,1);
  assert.equal(sunSessions[0].items[0].done,true);
  const satDaySessions=case6Day.sessions.filter(s=>s.day===sat);
  assert.equal(satDaySessions.length,1);
  assert.equal(P.itemOutcome(case6Day.tasks[0],satDaySessions[0].items[0]),'unmarked');
});

const v21=require('./helpers/v21-fixtures.cjs');
const early='2026-01-01T00:00:00.000Z',late='2027-01-01T00:00:00.000Z';
test('v1 内存补空集合，旧版规范原文不变，可显式传空数组',()=>{
  const original=v21.legacy(),raw=JSON.stringify(original);
  assert.deepEqual(P.validate(original),P.initial());
  assert.equal(P.serialize(P.initial()),raw);
  assert.equal(P.serialize(P.initial(),2),JSON.stringify(original,null,2));
  assert.deepEqual(P.wire(P.initial()),original);
  assert.deepEqual(P.validate(v21.mixed()),v21.mixed());
  assert.equal(P.MAX_SYNC_BYTES,2097152);
  for(const n of [2097151,2097152,2097153])assert.equal(P.planBytes(P.validate(v21.sized(n))),n);
  for(const k of ['monthlyGoals','memos'])for(const v of [false,null,[null],{},[{}],1])
    assert.throws(()=>P.validate({...original,[k]:v}));
});
test('月计划完成、恢复和分组迁移保留原记录，时钟倒退不能覆盖最新时间',()=>{
  const p=P.initial(),input={title:' 焊线 ',month:'2026-12',notes:'\r\n  实验\r',groupId:0,done:true};
  const {plan,goal}=P.createMonthlyGoal(p,input,early);
  assert.equal(goal,plan.monthlyGoals[0]);
  assert.deepEqual([goal.doneAt,goal.title,goal.notes],[early,'焊线','\n  实验\n']);
  assert.deepEqual(P.updateMonthlyGoal(plan,goal.id,{done:true,title:' 焊线'},late).goal,goal);
  const updated=P.updateMonthlyGoal(plan,goal.id,{done:false,progress:'完成',notes:''},late);
  assert.equal(updated.goal.doneAt,null);
  assert.equal(updated.goal.notes,'');
  assert.equal(P.updateMonthlyGoal(updated.plan,goal.id,{done:true},early).goal.doneAt,late);
  assert.throws(()=>P.removeGroup(plan,0,0));
  assert.throws(()=>P.removeGroup(plan,0));
  const moved=P.removeGroup(plan,0,1,late);
  assert.equal(moved.monthlyGoals[0].groupId,1);
  assert.equal(moved.monthlyGoals[0].updatedAt,late);
  assert.equal(goal.groupId,0);
  assert.deepEqual(P.removeMonthlyGoal(plan,goal.id),p);
  for(const patch of [{},{title:''},{title:'\r学习'},{title:'a'.repeat(301)},{title:'x\u0000'},{notes:null},
    {progress:'😀'.repeat(1001)},{groupId:'0'},{done:1},{month:'2200-01'},{month:'2026-13'},{createdAt:late}])
    assert.throws(()=>P.updateMonthlyGoal(plan,goal.id,patch));
});
test('随心记规范化与反向引用清理，批注时钟和来源受保护',()=>{
  const {memo:a,plan:p}=P.createMemo(P.initial(),{body:'\r\n  第一条 #学习\r'},early);
  assert.equal(a.body,'\n  第一条 #学习\n');
  const {memo:b,plan:q}=P.createMemo(p,{body:'第二条',refs:[a.id],archived:true,pinned:true},early);
  const {plan:r,memo:c}=P.updateMemo(q,a.id,{body:'正文 #新',refs:[b.id]},late);
  assert.deepEqual(c.tags,['新']);
  assert.equal(P.updateMemo(r,b.id,{refs:[a.id]},late).memo.updatedAt,early);
  assert.deepEqual(P.updateMemo(r,b.id,{refs:[]},late).memo.refs,[]);
  const saved=P.addMemoAnnotation(r,a.id,{text:' \r\n留言\r',source:'ai',perspective:'custom'},early);
  assert.equal(saved.annotation,saved.memo.annotations[0]);
  assert.equal(saved.annotation.createdAt,late);
  assert.equal(saved.annotation.text,' \n留言\n');
  const removed=P.removeMemo(saved.plan,a.id,late);
  assert.deepEqual(removed.memos,[{...b,refs:[],updatedAt:late}]);
  assert.deepEqual(q.memos,[a,b]);
  for(const patch of [{},{body:'\ud800'},{body:'\0'},{body:' '},{body:'文'.repeat(20001)},{body:'文'.repeat(20000)+'\r'},
    {refs:[a.id]},{refs:[b.id,b.id]},{refs:['missing']},{tags:[]},{annotations:[]},{pinned:null},{archived:0}])
    assert.throws(()=>P.updateMemo(r,a.id,patch));
  for(const note of [{text:' ',source:'user'},{text:'文',source:'user',perspective:'review'},
    {text:'文',source:'ai'},{text:'文'.repeat(10001),source:'user'},{source:'bot',text:'文'},{text:'文',source:'ai',perspective:'unknown'}])
    assert.throws(()=>P.addMemoAnnotation(r,a.id,note));
});
test('目标、卡片只转独立副本，三种时间互斥且标题不截断代理对',()=>{
  const body='\n  '+'文'.repeat(299)+'😀\n#学习';
  const saved=P.createMemo(P.initial(),{body},early);
  const {plan,goal}=P.makeMonthlyGoal(saved.plan,saved.memo.id,'2026-12',1,early);
  assert.equal(goal.title,'文'.repeat(299));
  assert.equal(goal.notes,body);
  const {plan:p}=P.updateMonthlyGoal(plan,goal.id,{done:true,progress:'进度'},late);
  const source={goalId:goal.id};
  const todo=P.makeTask(p,source,null);
  assert.equal(todo.task.color,1);
  assert.equal(todo.task.done,false);
  assert.equal(todo.task.progress,undefined);
  assert.equal(todo.task.start,null);
  const only=P.makeTask(p,source,{day},0);
  assert.equal(only.task.color,0);
  assert.equal(only.task.extendable,false);
  assert.deepEqual(only.plan.sessions,[{id:only.plan.sessions[0].id,title:'',day,items:[{taskId:only.task.id}]}]);
  const fixed=P.makeTask(p,{memoId:saved.memo.id},{start:day+'T23:59',end:'2026-12-19T00:00'});
  assert.equal(fixed.task.duration,1);
  assert.equal(fixed.task.notes,body);
  assert.equal(fixed.task,fixed.plan.tasks[0]);
  assert.deepEqual(P.removeMonthlyGoal(fixed.plan,goal.id).tasks,[fixed.task]);
  assert.equal(p.tasks.length,0);
  for(const when of [undefined,{},[],{day,start:day+'T12:00'},{day:'2026-02-29'},
    {start:day+'T00:00',end:day+'T00:00'},{start:day+'T00:00',end:'2027-12-18T00:01'}])
    assert.throws(()=>P.makeTask(p,source,when));
  assert.throws(()=>P.makeTask(p,{...source,memoId:saved.memo.id},null));
  assert.throws(()=>P.makeTask(p,source,null,99));
});

test('新集合上限包含归档卡片和历史批注，错误不反射原文',()=>{
  const p=v21.mixed();
  const goal=p.monthlyGoals[0],card=p.memos[3],note=p.memos[2].annotations[0];
  const rows=(row,n)=>Array.from({length:n},(_,i)=>({...row,id:'row-'+i}));
  const goals={...p,monthlyGoals:rows(goal,5000)};
  assert.equal(P.validate(goals).monthlyGoals.length,5000);
  assert.throws(()=>P.createMonthlyGoal(goals,{month:'2026-12',title:'超限'}));
  const cards={...p,memos:rows(card,10000)};
  assert.equal(P.validate(cards).memos.length,10000);
  assert.throws(()=>P.createMemo(cards,{body:'超限'}));
  const full={...p,memos:[{...p.memos[2],refs:[],annotations:rows(note,100)}]};
  assert.equal(P.validate(full).memos[0].annotations.length,100);
  assert.throws(()=>P.addMemoAnnotation(full,'current',{source:'user',text:'超限'}));
  assert.throws(()=>P.createMemo(p,{body:'PRIVATE_NOTE'+'\udfff'}),e=>!e.message.includes('PRIVATE_NOTE'));
  assert.throws(()=>P.updateMonthlyGoal(p,'goal',{done:true},'2026-02-29T00:00:00.000Z'));
  assert.throws(()=>P.createMemo({...cards,memos:cards.memos.slice(0,33)},{body:'卡片',refs:rows(card,33).map(r=>r.id)}));
});

test('普通当天进度只在转为历史或加入共用时段时回迁，显式编辑优先',()=>{
  const t={...P.blank(),title:'日程',progress:'旧',extendable:false},peer={...P.blank(),title:'同伴'};
  const source={id:'original',title:'',day,items:[{taskId:t.id}]};
  const target={id:'together',title:'',day:P.shift(day,1),items:[{taskId:peer.id}]};
  const plan=P.validate({...P.initial(),tasks:[t,peer],sessions:[source,target]});
  const row={task:t,progress:'新',mark:'unmarked'},other={task:peer,progress:'',mark:'unmarked'};
  const check=(next,id,note)=>{
    assert.equal(next.tasks.find(x=>x.id===t.id).progress,undefined);
    assert.equal(P.sessionItem(next.sessions.find(s=>s.id===id),t.id).progress,note);
  };
  for(const next of [P.appendPlacement(plan,t,target,'新'),
    P.arrangeSession(plan,target,target,[other,row]),
    P.arrangeSession(plan,null,{...target,id:'next'},[other],{...row,append:true})]){
    check(next,'original','旧');
    assert.equal(P.sessionsFor(next,t.id)[1].items.find(i=>i.taskId===t.id).progress,'新');
  }
  check(P.arrangeSession(plan,source,source,[row,other]),'original','新');
  check(P.moveMember(plan,source,t.id,target),'together','旧');
  assert.equal(plan.tasks[0].progress,'旧');
  assert.deepEqual(plan.sessions[0],source);
  const fixed={...t,start:day+'T10:00',end:day+'T11:00'};
  const both={...plan,tasks:[fixed,peer]};
  for(const next of [P.appendPlacement(both,fixed,target),P.moveMember(both,source,t.id,target)]){
    assert.equal(next.tasks[0].progress,'旧');
    assert.equal(P.sessionItem(next.sessions.at(-1),t.id).progress,undefined);
  }
});
