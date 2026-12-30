'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/model.js');
const {tools, execute} = require('../mcp/tools.cjs');
const day = '2028-02-29';
const at = (a,b) => ({start:P.toPoint(day,a),end:P.toPoint(day,b)});

// Match the adapter's immutable read → command → validated write cycle.
function fixture(initial = P.initial()) {
  let plan = P.validate(initial);
  return {
    get plan() { return plan; },
    run(name, args = {}) {
      const before = structuredClone(plan);
      const output = execute(name,args,plan);
      assert.deepEqual(plan,before);
      assert.equal(!!output.plan,!tools.find(t=>t.name === name).annotations.readOnlyHint);
      if (output.plan) {
        plan = P.validate(JSON.parse(JSON.stringify(output.plan)));
        assert.deepEqual(plan,output.plan);
      }
      return output.result;
    }
  };
}
function shared() {
  const tasks = ['甲','乙'].map((title,i)=>({...P.blank(),title,id:'task'+i,color:i}));
  const items = [{taskId:'task0',progress:'第 5 题'},{taskId:'task1',progress:'已校对'}];
  return fixture({...P.initial(),tasks,sessions:[{id:'pair',title:'一起复习',...at(600,680),items}]});
}

test('MCP 工具声明完整，读取和改动提示明确',()=>{
  assert.equal(tools.length,29);
  assert.equal(new Set(tools.map(t=>t.name)).size,29);
  const sync=tools.find(t=>t.name==='get_sync_status');
  assert.equal(sync.annotations.readOnlyHint,true);
  assert.deepEqual(sync.inputSchema.properties,{});
  assert.match(sync.description,/本机.*用户名.*重新登录.*无需联网/);
  assert.ok(tools.every(t=>!/auth|login|password|ticket|token|admin|email|register/.test(t.name)));
  for (const tool of tools) {
    const {type,properties,required,additionalProperties} = tool.inputSchema;
    assert.equal(type,'object');
    assert.equal(additionalProperties,false);
    for (const k of required) assert.ok(Object.hasOwn(properties,k));
    assert.equal(tool.annotations.openWorldHint,false);
    if (tool.annotations.readOnlyHint) assert.equal(tool.annotations.destructiveHint,false);
  }
  assert.equal(tools.filter(t=>t.annotations.readOnlyHint).length,12);
});

test('新建未排期待办，使用当前首分组，按备注搜索，修改分组、时间和状态',()=>{
  const f = fixture({...P.initial(),groups:P.initial().groups.reverse()});
  const {groups} = f.run('list_groups');
  const {task} = f.run('create_task',{title:' 交报告 ',notes:'请检查 Python 作业',starred:true,deadline:day});
  const taskId = task.id;
  assert.equal(task.title,'交报告');
  assert.equal(task.groupId,groups[0].id);
  assert.deepEqual(task.placements,[]);
  const filter = {query:'python',starred:true,unscheduled:true,groupId:2};
  assert.equal(f.run('list_tasks',filter).tasks[0].id,taskId);
  assert.equal(f.run('list_tasks',filter).tasks[0].notes,undefined);
  assert.equal(f.run('list_tasks',{taskId}).tasks[0].notes,task.notes);
  const {task:scheduled} = f.run('update_task',{taskId,...at(500,560),groupId:1,starred:false,location:'图书馆'});
  assert.equal(scheduled.location,'图书馆');
  assert.equal(scheduled.deadline,day);
  assert.equal(scheduled.placements[0].placementId,taskId);
  assert.equal(f.run('list_tasks',filter).total,0);
  for (const outcome of ['done','incomplete','unmarked']) {
    assert.equal(f.run('set_outcome',{taskId,outcome}).task.outcome,outcome);
    assert.equal(f.run('list_tasks',{outcome}).total,1);
  }
  assert.equal(f.run('cancel_placement',{taskId}).task.placements.length,0);
  assert.equal(f.run('update_task',{taskId,deadline:''}).task.deadline,null);
  assert.equal(f.run('delete_task',{taskId}).deletedTaskId,taskId);
  assert.deepEqual(f.run('list_tasks').tasks,[]);
});

test('自然日和 Meridian 列的跨夜边界，首尾时间不重复，日期安排不占时间',()=>{
  const {run} = fixture();
  run('create_task',{title:'上午',...at(360,420)});
  run('create_task',{title:'凌晨',...at(30,60)});
  run('create_task',{title:'跨夜',...at(1380,1560)});
  run('create_task',{title:'次日清晨',...at(1800,1900)});
  run('create_task',{title:'当天清单',day});
  run('create_task',{title:'次日清单',day:P.shift(day,1)});
  const period = {start:day,end:P.shift(day,1)};
  const titles = a => run('get_schedule',a).events.map(e=>e.items[0].title);
  assert.deepEqual(titles(period),['当天清单','凌晨','上午','跨夜']);
  assert.deepEqual(titles({...period,plannerDay:true}),['上午','当天清单','跨夜']);
  assert.deepEqual(titles({...period,plannerDay:true,offset:1,limit:1}),['当天清单']);
  assert.deepEqual(run('find_free_time',{...period,plannerDay:true}).slots,[
    {...at(420,1380),minutes:960},{...at(1560,1800),minutes:240}
  ]);
  assert.equal(run('check_conflicts',at(420,1380)).available,true);
  assert.equal(run('check_conflicts',at(420,1381)).available,false);
});

test('多重冲突、跨日裁剪、首尾相接与最短空档',()=>{
  const {run} = fixture();
  for (const [a,b] of [[1200,1600],[1420,1490],[1440,1465],[1500,1630],[1630,1700],[1710,1730]]) {
    run('create_task',{title:'任务'+a,...at(a,b)});
  }
  const query = at(1430,1510);
  const result = run('check_conflicts',query);
  assert.deepEqual(result.conflicts,[at(1430,1490),at(1500,1510)]);
  assert.equal(result.busy.length,4);
  assert.deepEqual(run('find_free_time',query).slots,[]);
  assert.deepEqual(run('find_free_time',{...at(1100,1800),minMinutes:70}).slots,[
    {...at(1100,1200),minutes:100},{...at(1730,1800),minutes:70}
  ]);
});

test('共用时段占用一次，改动单项进度仍共用，单独改期保留其他成员、进度和续排',()=>{
  const f = shared(), taskId = 'task0';
  const {run} = f;
  const result = run('check_conflicts',at(600,680));
  assert.deepEqual(result.conflicts,[]);
  assert.equal(result.busy.length,1);
  assert.equal(result.busy[0].items.length,2);
  run('update_task',{taskId,progress:'第 6 题'});
  assert.equal(f.plan.sessions[0].items[0].progress,'第 6 题');
  assert.equal(f.plan.sessions[0].items[1].progress,'已校对');
  run('continue_task',{taskId,day:P.shift(day,1)});
  assert.throws(()=>run('update_task',{taskId,...at(720,790)}),/placementId/);
  assert.throws(()=>run('cancel_placement',{taskId}),/placementId/);
  assert.throws(()=>run('update_task',{taskId,placementId:'missing',progress:'错误'}),/不存在/);
  assert.throws(()=>run('cancel_placement',{taskId,placementId:'pair'}),/进度/);
  const {task} = run('update_task',{taskId,placementId:'pair',...at(720,790)});
  assert.equal(task.placements.length,2);
  const [moved,otherDay] = task.placements;
  assert.equal(moved.progress,'第 6 题');
  assert.notEqual(moved.placementId,'pair');
  assert.equal(otherDay.day,P.shift(day,1));
  run('cancel_placement',{taskId,placementId:moved.placementId,discardProgress:true});
  assert.deepEqual(run('list_tasks',{taskId}).tasks[0].placements,[otherDay]);
  assert.deepEqual(f.plan.sessions.find(s=>s.id === 'pair').items,[{taskId:'task1',progress:'已校对'}]);
});

test('只删一次或整项均保留共用的其他事项，取消最后一次后能重新排入',()=>{
  for (const name of ['cancel_placement','delete_task']) {
    const f = shared(), taskId = 'task1';
    f.run(name,name === 'delete_task' ? {taskId} : {taskId,discardProgress:true});
    assert.deepEqual(f.plan.sessions[0].items,[{taskId:'task0',progress:'第 5 题'}]);
    assert.equal(f.plan.sessions[0].title,'一起复习');
    if (name === 'cancel_placement') {
      assert.equal(f.run('list_tasks',{taskId,unscheduled:true}).total,1);
      f.run('update_task',{taskId,...at(800,900)});
      assert.equal(f.plan.sessions.length,2);
    } else assert.equal(f.run('list_tasks',{taskId}).total,0);
  }
});

test('普通日程续排后所有时段均保存，修改一条不动其他条，整项完成和取消限定准确',()=>{
  const f = fixture(), {run} = f;
  const taskId = run('create_task',{title:'实验',...at(600,710),deadline:day}).task.id;
  const {task} = run('continue_task',{taskId,...at(810,900),progress:'记录'});
  const followId = task.placements[1].placementId;
  assert.equal(task.placements[0].placementId,taskId);
  assert.equal(task.placements[1].progress,'记录');
  run('update_task',{taskId,placementId:followId,day:P.shift(day,1)});
  assert.equal(f.plan.tasks[0].start,at(600,710).start);
  assert.equal(f.plan.sessions[0].items[0].progress,'记录');
  assert.equal(run('update_task',{taskId,title:'实验二'}).task.placements.length,2);
  // 多次安排：不传 placementId 且不传 scope="task" 时拒绝，防止误伤其他安排
  assert.throws(()=>run('set_outcome',{taskId,outcome:'done'}),/placementId|scope/);
  // 单次完成仅标记该次安排，不影响另一条且整项仍未标记
  const oneDone = run('set_outcome',{taskId,placementId:followId,outcome:'done'}).task;
  assert.equal(oneDone.outcome,'unmarked');
  assert.equal(oneDone.taskOutcome,'unmarked');
  assert.equal(oneDone.placements[0].outcome,'unmarked');
  assert.equal(oneDone.placements[1].outcome,'done');
  assert.equal(oneDone.placements[1].done,true);
  // 显式传 scope="task" 将整项标为已完成
  run('set_outcome',{taskId,outcome:'done',scope:'task'});
  assert.throws(()=>run('continue_task',{taskId,...at(920,950)}),/未标记/);
  assert.ok(run('get_schedule',at(0,2880)).events.every(e=>e.items[0].outcome === 'done' && e.items[0].taskOutcome === 'done'));
  run('cancel_placement',{taskId,placementId:taskId});
  assert.equal(f.plan.tasks[0].start,null);
  assert.equal(f.plan.sessions[0].id,followId);
  assert.equal(f.plan.tasks[0].deadline,day);
});

test('创建可延长事项后调整单次排期，在指定时段与只定日期间转换，保留原进度',()=>{
  const f = fixture(), {run} = f;
  const taskId = run('create_task',{title:'可延长',extendable:true}).task.id;
  const scheduled = run('update_task',{taskId,...at(500,560),progress:'准备材料'}).task;
  const placementId = scheduled.placements[0].placementId;
  assert.notEqual(placementId,taskId);
  const moved = run('update_task',{taskId,placementId,day}).task;
  assert.deepEqual(moved.placements,[{placementId,day,progress:'准备材料',shared:false,outcome:'unmarked'}]);
  const timed = run('update_task',{taskId,placementId,...at(700,760)}).task;
  assert.deepEqual(timed.placements,[{placementId,...at(700,760),progress:'准备材料',shared:false,outcome:'unmarked'}]);
  assert.equal(f.plan.tasks[0].start,null);
  assert.equal(run('update_task',{taskId,progress:''}).task.placements[0].progress,'');
});

test('过期处理与截止筛选遵循 Meridian 规则，续排后不再按历史已过时段提醒',()=>{
  const {run} = fixture();
  const taskId = run('create_task',{title:'已过期',day:'2000-01-01',deadline:'2199-01-01'}).task.id;
  run('create_task',{title:'逾期',deadline:'2000-01-02T06:00'});
  run('create_task',{title:'待做',deadline:'2000-01-03'});
  assert.equal(run('list_tasks',{missed:true}).total,3);
  assert.equal(run('list_tasks',{overdue:true}).total,2);
  assert.equal(run('list_tasks',{deadlineFrom:'2000-01-02',deadlineBefore:'2000-01-03'}).total,1);
  assert.equal(run('list_tasks',{deadlineFrom:'2000-01-03',deadlineBefore:'2000-01-04'}).total,1);
  run('continue_task',{taskId,day:'2198-01-01'});
  assert.equal(run('list_tasks',{missed:true,taskId}).total,0);
  assert.equal(run('list_tasks',{limit:1,offset:2}).tasks[0].id,taskId);
});

test('无效输入和重复续排不改动原计划',()=>{
  const f = shared(), taskId = 'task0';
  const original = structuredClone(f.plan);
  const bad = [
    ['create_task',{title:'  '}],
    ['create_task',{title:'x',day:'2029-02-29'}],
    ['create_task',{title:'x',...at(700,600)}],
    ['create_task',{title:'x',day,...at(700,780)}],
    ['create_task',{title:'x',day,progress:'冲突',extendable:false}],
    ['create_task',{title:'x',progress:'不能悬空'}],
    ['create_task',{title:'x',start:'2028-02-29T24:00',end:'2028-03-01T00:01'}],
    ['update_task',{taskId,deadline:'2028-02-30'}],
    ['update_task',{taskId,title:'修改',placementId:'absent'}],
    ['update_task',{taskId,groupId:999}],
    ['update_task',{taskId,start:'2028-02-29T09:00'}],
    ['continue_task',{taskId,...at(600,725)}],
    ['continue_task',{taskId}],
    ['cancel_placement',{taskId,placementId:'absent'}],
    ['get_schedule',{start:day,end:day}],
    ['list_tasks',{deadlineFrom:'2028-02-30'}],
    ['delete_task',{taskId:'absent'}]
  ];
  for (const [name,args] of bad) assert.throws(()=>f.run(name,args),name);
  assert.deepEqual(f.plan,original);
});

test('MCP 读写日程时完整保留时间点，且时间点不占用空档或触发冲突',()=>{
  const markers = [
    {id:'mk1',title:'演唱会开抢',at:day+'T14:30',color:'#7d4ec2'},
    {id:'mk2',title:'凌晨抢号',at:P.shift(day,1)+'T01:15',color:'#1f8a7d'}
  ];
  const f = fixture({...P.initial(),markers});
  assert.equal(f.run('check_conflicts',at(840,900)).available,true);
  assert.deepEqual(f.run('find_free_time',at(840,900)).slots,[{...at(840,900),minutes:60}]);
  const created = f.run('create_task',{title:'项目例会',...at(840,960)});
  assert.deepEqual(f.plan.markers,markers);
  assert.equal(f.run('check_conflicts',at(840,960)).conflicts.length,0);
  f.run('update_task',{taskId:created.task.id,location:'会议室'});
  assert.deepEqual(f.plan.markers,markers);
  f.run('set_outcome',{taskId:created.task.id,outcome:'done'});
  assert.deepEqual(f.plan.markers,markers);
  f.run('delete_task',{taskId:created.task.id});
  assert.deepEqual(f.plan.markers,markers);
});

test('可延长事项支持单次安排级红叉、改期保留与取消续排后继续待办',()=>{
  const f = fixture(), {run} = f;
  const taskId = run('create_task',{title:'复习模电',...at(600,660)}).task.id;
  run('set_outcome',{taskId,outcome:'incomplete'});
  assert.equal(run('list_tasks',{taskId}).tasks[0].outcome,'incomplete');
  // 转为可延长（通过进度/只定日期）后，红叉迁到单次安排，整项回到 unmarked
  const ext = run('update_task',{taskId,progress:'做了前两题'}).task;
  assert.equal(ext.outcome,'unmarked');
  assert.equal(ext.placements.length,1);
  const firstId = ext.placements[0].placementId;
  assert.equal(ext.placements[0].incomplete,true);
  // 续排不带红叉；改期历史安排保留红叉
  const cont = run('continue_task',{taskId,...at(840,900)}).task;
  const followId = cont.placements[1].placementId;
  assert.equal(cont.placements[0].incomplete,true);
  assert.equal(cont.placements[1].incomplete,undefined);
  const sched = run('get_schedule',at(540,960)).events;
  assert.equal(sched[0].items[0].outcome,'incomplete');
  assert.equal(sched[1].items[0].outcome,'unmarked');
  run('update_task',{taskId,placementId:firstId,...at(620,680)});
  assert.equal(f.plan.sessions.find(s=>s.id === firstId).items[0].incomplete,true);
  // 取消续排后，历史安排保留红叉且整项仍为 unmarked
  const afterCancel = run('cancel_placement',{taskId,placementId:followId}).task;
  assert.equal(afterCancel.outcome,'unmarked');
  assert.equal(afterCancel.placements.length,1);
  assert.equal(afterCancel.placements[0].incomplete,true);
  // set_outcome 指定 placementId 仅改该次安排，不阻塞整项
  const cleared = run('set_outcome',{taskId,placementId:firstId,outcome:'unmarked'}).task;
  assert.equal(cleared.placements[0].incomplete,undefined);
  const markedAgain = run('set_outcome',{taskId,placementId:firstId,outcome:'incomplete'}).task;
  assert.equal(markedAgain.outcome,'unmarked');
  assert.equal(markedAgain.placements[0].incomplete,true);
  assert.throws(()=>run('set_outcome',{taskId,placementId:'missing',outcome:'incomplete'}),/不存在/);
});

test('MCP 写入工具完整保留自定义校历配置',()=>{
  const academicCalendar = {
    enabled: true,
    terms: [
      {name:'自定义秋学期',startDate:'2026-09-07',weeks:16,type:'term'},
      {name:'自定义寒假',startDate:'2027-01-11',weeks:5,type:'break'}
    ]
  };
  const f = fixture({...P.initial(),academicCalendar});
  const {task} = f.run('create_task',{title:'选课准备',day});
  assert.deepEqual(f.plan.academicCalendar,academicCalendar);
  f.run('update_task',{taskId:task.id,location:'教务处'});
  assert.deepEqual(f.plan.academicCalendar,academicCalendar);
  f.run('set_outcome',{taskId:task.id,outcome:'done'});
  assert.deepEqual(f.plan.academicCalendar,academicCalendar);
  f.run('delete_task',{taskId:task.id});
  assert.deepEqual(f.plan.academicCalendar,academicCalendar);
});

test('独立时间点 CRUD、颜色校验、区间/Meridian日筛选与日程查询集成且不影响空档',()=>{
  const f = fixture(), {run} = f;
  // 默认紫色与 at 格式创建
  const m1 = run('create_marker',{title:' 演唱会开抢 ',at:'2026-12-23T12:00'}).marker;
  assert.equal(m1.title,'演唱会开抢');
  assert.equal(m1.at,'2026-12-23T12:00');
  assert.equal(m1.color,'#7d4ec2');
  // date + time + 大写颜色自动归一化
  const m2 = run('create_marker',{title:'凌晨抢号',date:'2026-12-24',time:'01:15',color:'#2D6EC4'}).marker;
  assert.equal(m2.at,'2026-12-24T01:15');
  assert.equal(m2.color,'#2d6ec4');
  // list_markers 支持全量、关键词、id 与 plannerDay 筛选并返回预设色
  const all = run('list_markers');
  assert.equal(all.total,2);
  assert.equal(all.defaultColor,'#7d4ec2');
  assert.equal(all.presetColors.length,6);
  assert.deepEqual(all.markers.map(m=>m.id),[m1.id,m2.id]);
  assert.equal(run('list_markers',{query:'抢号'}).total,1);
  assert.equal(run('list_markers',{markerId:m1.id}).markers[0].title,'演唱会开抢');
  // 自然日 vs plannerDay：2026-12-24T01:15 归属 2026-12-23 的 Meridian 列
  assert.deepEqual(run('list_markers',{start:'2026-12-23',end:'2026-12-24'}).markers.map(m=>m.id),[m1.id]);
  assert.deepEqual(run('list_markers',{start:'2026-12-23',end:'2026-12-24',plannerDay:true}).markers.map(m=>m.id),[m1.id,m2.id]);
  // get_schedule 顺带返回区间内的 markers，find_free_time / check_conflicts 不受影响
  const sched = run('get_schedule',{start:'2026-12-23',end:'2026-12-24',plannerDay:true});
  assert.deepEqual(sched.markers.map(m=>m.id),[m1.id,m2.id]);
  assert.equal(run('check_conflicts',{start:'2026-12-23T11:30',end:'2026-12-23T12:30'}).available,true);
  assert.deepEqual(run('find_free_time',{start:'2026-12-23T11:30',end:'2026-12-23T12:30'}).slots,[
    {start:'2026-12-23T11:30',end:'2026-12-23T12:30',minutes:60}
  ]);
  // update_marker 支持局部改标题、单改 time、单改 date、改色与传 at
  const u1 = run('update_marker',{markerId:m1.id,time:'12:30',color:'#C24782'}).marker;
  assert.equal(u1.at,'2026-12-23T12:30');
  assert.equal(u1.color,'#c24782');
  const u2 = run('update_marker',{markerId:m1.id,date:'2026-12-25',title:'二次开抢'}).marker;
  assert.equal(u2.at,'2026-12-25T12:30');
  assert.equal(u2.title,'二次开抢');
  // 非法输入不改动计划
  const snapshot = structuredClone(f.plan);
  for (const [name,args] of [
    ['create_marker',{title:'  ',at:'2026-12-23T10:00'}],
    ['create_marker',{title:'缺时间'}],
    ['create_marker',{title:'混传',at:'2026-12-23T10:00',date:'2026-12-23'}],
    ['create_marker',{title:'坏日期',date:'2026-02-29',time:'10:00'}],
    ['create_marker',{title:'坏时刻',date:'2026-12-23',time:'24:00'}],
    ['create_marker',{title:'坏颜色',at:'2026-12-23T10:00',color:'purple'}],
    ['create_marker',{title:'短颜色',at:'2026-12-23T10:00',color:'#123'}],
    ['update_marker',{markerId:m1.id}],
    ['update_marker',{markerId:'missing',title:'无'}],
    ['update_marker',{markerId:m1.id,color:'#zzzzzz'}],
    ['delete_marker',{markerId:'missing'}],
    ['list_markers',{start:'2026-12-24',end:'2026-12-23'}]
  ]) assert.throws(()=>run(name,args),name);
  assert.deepEqual(f.plan,snapshot);
  // 删除全部时间点后 plan.markers 规范省略
  assert.equal(run('delete_marker',{markerId:m1.id}).deletedMarkerId,m1.id);
  assert.equal(f.plan.markers.length,1);
  assert.equal(run('delete_marker',{markerId:m2.id}).deletedMarkerId,m2.id);
  assert.equal(Object.hasOwn(f.plan,'markers'),false);
});

test('校历周数查询、按学期与第 N 周换算日期范围、读写配置及与 get_schedule 联动',()=>{
  const f = fixture(), {run} = f;
  // 默认启用上海科技大学 2025-2027 校历
  const cal = run('get_academic_calendar');
  assert.equal(cal.enabled,true);
  assert.equal(cal.isDefault,true);
  assert.equal(cal.terms.length,10);
  // 按日期查周次
  const d15 = run('get_academic_calendar',{date:'2026-12-23'});
  assert.equal(d15.academicWeek.name,'2026 秋学期');
  assert.equal(d15.academicWeek.week,15);
  assert.equal(d15.academicWeek.weekStart,'2026-12-21');
  assert.equal(d15.academicWeek.weekEnd,'2026-12-27');
  assert.equal(run('get_academic_calendar',{date:'2025-09-14'}).academicWeek,null);
  // 按学期 + 第 16 周换算周一至周日及周三具体日期
  const w16 = run('get_academic_calendar',{term:'2026 秋学期',week:16});
  assert.equal(w16.resolvedWeek.name,'2026 秋学期');
  assert.equal(w16.resolvedWeek.week,16);
  assert.equal(w16.resolvedWeek.weekStart,'2026-12-28');
  assert.equal(w16.resolvedWeek.weekEnd,'2027-01-03');
  assert.equal(w16.resolvedWeek.scheduleEnd,'2027-01-04');
  assert.deepEqual(w16.resolvedWeek.days[2],{weekday:3,label:'周三',date:'2026-12-30'});
  // 按简称匹配多个学年时返回 matchedWeeks，超周数/不存在学期优雅返回 null
  const breaks = run('get_academic_calendar',{term:'寒假',week:2});
  assert.equal(breaks.resolvedWeek.type,'break');
  assert.equal(breaks.matchedWeeks.length,2);
  assert.equal(run('get_academic_calendar',{term:'2026 秋学期',week:19}).resolvedWeek,null);
  assert.deepEqual(run('get_academic_calendar',{term:'不存在学期',week:1}).matchedTerms,[]);
  // get_schedule 附带单周与跨周 academicWeek / academicWeeks
  const singleWeek = run('get_schedule',{start:w16.resolvedWeek.weekStart,end:w16.resolvedWeek.scheduleEnd});
  assert.equal(singleWeek.academicWeek.week,16);
  assert.equal(singleWeek.academicWeeks.length,1);
  const crossTerm = run('get_schedule',{start:'2027-01-11',end:'2027-01-25'});
  assert.deepEqual(crossTerm.academicWeeks.map(w=>`${w.name}#${w.week}`),['2026 秋学期#18','2027 寒假#1']);
  // 修改为自定义校历（非周一自动对齐周一）
  const custom = run('update_academic_calendar',{
    terms:[{name:'测试秋学期',startDate:'2026-09-16',weeks:16,type:'term'}]
  });
  assert.equal(custom.enabled,true);
  assert.equal(custom.isDefault,false);
  assert.equal(custom.terms[0].startDate,'2026-09-14');
  assert.equal(run('get_academic_calendar',{date:'2026-12-23'}).academicWeek.name,'测试秋学期');
  assert.equal(run('get_academic_calendar',{week:16}).resolvedWeek.weekStart,'2026-12-28');
  // 关闭校历后周次查询和日程返回 null / []，保留 terms 配置
  const disabled = run('update_academic_calendar',{enabled:false});
  assert.equal(disabled.enabled,false);
  assert.equal(disabled.currentWeek,null);
  assert.equal(run('get_academic_calendar',{date:'2026-12-23'}).academicWeek,null);
  assert.equal(run('get_academic_calendar',{week:16}).resolvedWeek,null);
  const disabledSched = run('get_schedule',{start:'2026-12-28',end:'2027-01-04'});
  assert.equal(disabledSched.academicWeek,null);
  assert.deepEqual(disabledSched.academicWeeks,[]);
  // 一键恢复默认预设，plan.academicCalendar 自动省略
  const restored = run('update_academic_calendar',{resetPreset:true,confirmReplace:true});
  assert.equal(restored.enabled,true);
  assert.equal(restored.isDefault,true);
  assert.equal(Object.hasOwn(f.plan,'academicCalendar'),false);
  // 非法参数拦截
  assert.throws(()=>run('update_academic_calendar',{}),/校历选项/);
  assert.throws(()=>run('update_academic_calendar',{resetPreset:true,terms:[]}),/同时/);
  assert.throws(()=>run('get_academic_calendar',{date:'2026-02-29'}),/日期/);
});

test('自定义校历清空、缩减或恢复预设须明确确认，开关、增补、等量编辑直接生效',()=>{
  const {run} = fixture();
  const update = args=>run('update_academic_calendar',args);
  assert.ok(update({resetPreset:true}).isDefault);
  const term = {name:'自定义',startDate:'2026-09-07',weeks:16,type:'term'};
  const terms = [term,{...term,name:'假期',startDate:'2027-01-04',type:'break'}];
  assert.equal(update({terms:[term]}).terms.length,1);
  assert.equal(update({terms}).terms.length,2);
  assert.equal(update({enabled:false}).enabled,false);
  const edited = update({terms:[{...term,weeks:17},terms[1]]});
  for(const change of [{terms:[]},{terms:[term]},{resetPreset:true}]){
    for(const confirmReplace of [undefined,false,'true']){
      assert.throws(()=>update({...change,confirmReplace}),/向用户确认.*confirmReplace/);
      assert.deepEqual(run('get_academic_calendar'),edited);
    }
  }
  assert.equal(update({terms:[term],confirmReplace:true}).terms.length,1);
  assert.deepEqual(update({terms:[],confirmReplace:true}).terms,[]);
  assert.ok(update({resetPreset:true,confirmReplace:true}).isDefault);
  assert.deepEqual(update({terms:[]}).terms,[]);
});

test('对齐单次安排级红叉：普通红叉开启可延长迁至单次、省略 placementId 行为一致、切回普通同步回顶层',()=>{
  const f = fixture(), {run} = f;
  // 1. 普通红叉事项通过 update_task({extendable: true}) 迁移红叉至历史安排并回到待办
  const taskId = run('create_task',{title:'模电习题',...at(600,660)}).task.id;
  assert.equal(run('list_tasks',{taskId}).tasks[0].extendable,false);
  run('set_outcome',{taskId,outcome:'incomplete'});
  assert.equal(run('list_tasks',{taskId}).tasks[0].outcome,'incomplete');
  const migrated = run('update_task',{taskId,extendable:true}).task;
  assert.equal(migrated.outcome,'unmarked');
  assert.equal(migrated.extendable,true);
  assert.equal(migrated.placements.length,1);
  assert.equal(migrated.placements[0].incomplete,true);
  const firstId = migrated.placements[0].placementId;
  assert.notEqual(firstId,taskId);
  // 2. 单次可延长安排省略 placementId 时，set_outcome 仅改该次安排而不踢出待办
  const cleared = run('set_outcome',{taskId,outcome:'unmarked'}).task;
  assert.equal(cleared.outcome,'unmarked');
  assert.equal(cleared.placements[0].incomplete,undefined);
  const markedSingle = run('set_outcome',{taskId,outcome:'incomplete'}).task;
  assert.equal(markedSingle.outcome,'unmarked');
  assert.equal(markedSingle.placements[0].incomplete,true);
  // 3. 续排后有多次安排：省略 placementId 标 incomplete 被拒绝，指定 placementId 精确标记
  const cont = run('continue_task',{taskId,...at(840,900)}).task;
  const secondId = cont.placements[1].placementId;
  assert.throws(()=>run('set_outcome',{taskId,outcome:'incomplete'}),/placementId/);
  assert.throws(()=>run('set_outcome',{taskId,outcome:'unmarked'}),/placementId/);
  const sched = run('get_schedule',at(540,960)).events;
  assert.equal(sched[0].items[0].outcome,'incomplete');
  assert.equal(sched[0].items[0].incomplete,true);
  assert.equal(sched[0].items[0].taskOutcome,'unmarked');
  assert.equal(sched[1].items[0].outcome,'unmarked');
  assert.equal(sched[1].items[0].incomplete,undefined);
  assert.equal(sched[1].items[0].taskOutcome,'unmarked');
  // 4. 取消续排后历史红叉与待办状态保留；把单次红叉改回不可延长时红叉迁回顶层
  const afterCancel = run('cancel_placement',{taskId,placementId:secondId}).task;
  assert.equal(afterCancel.outcome,'unmarked');
  assert.equal(afterCancel.placements[0].incomplete,true);
  const backOrdinary = run('update_task',{taskId,extendable:false}).task;
  assert.equal(backOrdinary.outcome,'incomplete');
  assert.equal(backOrdinary.extendable,false);
  assert.equal(backOrdinary.placements[0].placementId,taskId);
  assert.equal(f.plan.sessions,undefined);
  // 5. 未排期事项也可通过 update_task 切换 extendable
  const todoId = run('create_task',{title:'未排期'}).task.id;
  assert.equal(run('update_task',{taskId:todoId,extendable:true}).task.extendable,true);
  assert.equal(run('update_task',{taskId:todoId,extendable:false}).task.extendable,false);
});

test('只定日期与可延长解耦：create_task/update_task 传 day 默认普通当天事项，支持互转、红叉、取消与旧数据兼容',()=>{
  const f = fixture(), {run} = f;
  // 1. create_task 仅传 day 默认按普通（非可延长）当天事项处理
  const plain = run('create_task',{title:'买牛奶',day}).task;
  assert.equal(plain.extendable,false);
  assert.equal(plain.placements.length,1);
  assert.equal(plain.placements[0].day,day);
  assert.equal(f.plan.tasks[0].extendable,false);
  assert.equal(f.plan.sessions[0].day,day);
  // 不占用空档、不触发冲突，但在 get_schedule 中可见
  assert.equal(run('check_conflicts',at(0,1440)).available,true);
  assert.equal(run('find_free_time',at(540,660)).slots[0].minutes,120);
  const sched = run('get_schedule',{start:day,end:P.shift(day,1)});
  assert.equal(sched.events.length,1);
  assert.equal(sched.events[0].day,day);
  assert.equal(sched.events[0].items[0].title,'买牛奶');
  // 2. 普通只定日期事项设 incomplete 作用于整项（退出待办），不走单次红叉
  const red = run('set_outcome',{taskId:plain.id,outcome:'incomplete'}).task;
  assert.equal(red.outcome,'incomplete');
  assert.equal(red.placements[0].incomplete,undefined);
  assert.equal(run('list_tasks',{outcome:'unmarked'}).total,0);
  assert.equal(run('get_schedule',{start:day,end:P.shift(day,1)}).events[0].items[0].outcome,'incomplete');
  assert.equal(run('get_schedule',{start:day,end:P.shift(day,1)}).events[0].items[0].taskOutcome,'incomplete');
  // 清除红叉后恢复未标记
  assert.equal(run('set_outcome',{taskId:plain.id,outcome:'unmarked'}).task.outcome,'unmarked');
  // 3. 普通只定日期事项改天仍保持普通，转指定时段变为普通定时事项，再转回只定日期仍保持普通
  const movedDay = run('update_task',{taskId:plain.id,day:P.shift(day,1)}).task;
  assert.equal(movedDay.extendable,false);
  assert.equal(movedDay.placements[0].day,P.shift(day,1));
  const timed = run('update_task',{taskId:plain.id,...at(600,660)}).task;
  assert.equal(timed.extendable,false);
  assert.equal(timed.placements[0].placementId,plain.id);
  assert.equal(f.plan.sessions,undefined);
  const backDay = run('update_task',{taskId:plain.id,day}).task;
  assert.equal(backDay.extendable,false);
  assert.equal(backDay.placements[0].day,day);
  // 4. 取消普通只定日期事项安排后回到普通未排期待办（不强行变可延长）
  const cancelled = run('cancel_placement',{taskId:plain.id}).task;
  assert.equal(cancelled.extendable,false);
  assert.equal(cancelled.placements.length,0);
  assert.equal(Object.hasOwn(f.plan.tasks[0],'extendable'),false);
  // 5. 显式传 extendable: true 创建可延长只定日期事项，保留单次红叉与续排能力
  const ext = run('create_task',{title:'复习模电',day,extendable:true}).task;
  assert.equal(ext.extendable,true);
  const extRed = run('set_outcome',{taskId:ext.id,outcome:'incomplete'}).task;
  assert.equal(extRed.outcome,'unmarked');
  assert.equal(extRed.placements[0].incomplete,true);
  const extCont = run('continue_task',{taskId:ext.id,day:P.shift(day,1)}).task;
  assert.equal(extCont.placements.length,2);
  assert.equal(extCont.placements[0].incomplete,true);
  assert.equal(extCont.placements[1].incomplete,undefined);
  // 6. 普通红叉只定日期事项开启可延长，红叉迁至历史安排并回到待办
  run('update_task',{taskId:plain.id,day});
  run('set_outcome',{taskId:plain.id,outcome:'incomplete'});
  const upgraded = run('update_task',{taskId:plain.id,extendable:true}).task;
  assert.equal(upgraded.extendable,true);
  assert.equal(upgraded.outcome,'unmarked');
  assert.equal(upgraded.placements[0].incomplete,true);
});

test('回归：普通只定日期改期不丢进度、固定项续排后对原固定项打红叉迁为单次红叉、同名跨年校历与超两年区间完整返回',()=>{
  const f = fixture(), {run} = f;
  // P0-②: 可延长带进度改普通当天后，MCP 改期保留 progress 且不误升为可延长；再开启可延长迁回 item.progress
  const t1 = run('create_task',{title:'整理讲义',day,extendable:true,progress:'第 3 节'}).task;
  const plain = run('update_task',{taskId:t1.id,day,extendable:false}).task;
  assert.equal(plain.extendable,false);
  assert.equal(plain.progress,'第 3 节');
  const moved = run('update_task',{taskId:t1.id,day:P.shift(day,1)}).task;
  assert.equal(moved.extendable,false);
  assert.equal(moved.progress,'第 3 节');
  assert.throws(()=>run('cancel_placement',{taskId:t1.id}),/进度/);
  assert.throws(()=>run('update_task',{taskId:t1.id,extendable:false,progress:'冲突'}),/可延长/);
  const backExt = run('update_task',{taskId:t1.id,extendable:true}).task;
  assert.equal(backExt.extendable,true);
  assert.equal(backExt.placements[0].progress,'第 3 节');
  assert.equal(f.plan.tasks.find(x=>x.id === t1.id).progress,undefined);

  // P1-②: 普通固定项通过 continue_task 续排后，对原固定 placementId 标 incomplete 仅标该次并迁为 session
  const t2 = run('create_task',{title:'实验课',...at(600,660)}).task;
  const cont = run('continue_task',{taskId:t2.id,...at(840,900),progress:'续做'}).task;
  assert.equal(cont.placements[0].placementId,t2.id);
  const redFirst = run('set_outcome',{taskId:t2.id,placementId:t2.id,outcome:'incomplete'}).task;
  assert.equal(redFirst.outcome,'unmarked');
  assert.equal(redFirst.placements.length,2);
  assert.equal(redFirst.placements[0].incomplete,true);
  assert.notEqual(redFirst.placements[0].placementId,t2.id);
  assert.equal(redFirst.placements[1].incomplete,undefined);
  assert.equal(redFirst.placements[1].progress,'续做');
  assert.equal(f.plan.tasks.find(x=>x.id === t2.id).start,null);

  // P1-⑥: 同名不同年学期不去重，且超过 732 天查询返回全部中间周次
  run('update_academic_calendar',{
    terms:[
      {name:'秋学期',startDate:'2025-09-15',weeks:2,type:'term'},
      {name:'秋学期',startDate:'2026-09-14',weeks:2,type:'term'},
      {name:'秋学期',startDate:'2028-09-11',weeks:2,type:'term'}
    ]
  });
  const sched = run('get_schedule',{start:'2025-09-01',end:'2028-10-01'});
  assert.deepEqual(
    sched.academicWeeks.map(w=>`${w.weekStart}#${w.name}#${w.week}`),
    [
      '2025-09-15#秋学期#1',
      '2025-09-22#秋学期#2',
      '2026-09-14#秋学期#1',
      '2026-09-21#秋学期#2',
      '2028-09-11#秋学期#1',
      '2028-09-18#秋学期#2'
    ]
  );
});

test('可延长/续排事项单次完成与整项结案：周六完成不影响周天、单次可延长省略 placementId 自动定位、scope="task" 保留历史红叉',()=>{
  const f = fixture(), {run} = f;
  // 1. 单次可延长安排省略 placementId 标 done -> 仅标记该次安排，整项仍留在待办
  const single = run('create_task',{title:'数电 project',start:'2026-12-19T14:00',end:'2026-12-19T17:00',extendable:true}).task;
  const satId = single.placements[0].placementId;
  const markedSatOnly = run('set_outcome',{taskId:single.id,outcome:'done'}).task;
  assert.equal(markedSatOnly.outcome,'unmarked');
  assert.equal(markedSatOnly.taskOutcome,'unmarked');
  assert.equal(markedSatOnly.placements[0].done,true);
  assert.equal(markedSatOnly.placements[0].outcome,'done');
  assert.equal(run('list_tasks',{missed:true,taskId:single.id}).total,0);
  // 2. 续排到周天 -> 周六已完成、周天未标记、两者在 get_schedule 和 list_tasks 中清晰区分
  const cont = run('continue_task',{taskId:single.id,start:'2026-12-20T14:00',end:'2026-12-20T17:00'}).task;
  const sunId = cont.placements[1].placementId;
  assert.equal(cont.placements[0].outcome,'done');
  assert.equal(cont.placements[0].done,true);
  assert.equal(cont.placements[1].outcome,'unmarked');
  assert.equal(cont.placements[1].done,undefined);
  const sched = run('get_schedule',{start:'2026-12-19',end:'2026-12-21'}).events;
  assert.equal(sched[0].items[0].outcome,'done');
  assert.equal(sched[0].items[0].done,true);
  assert.equal(sched[0].items[0].taskOutcome,'unmarked');
  assert.equal(sched[1].items[0].outcome,'unmarked');
  assert.equal(sched[1].items[0].done,undefined);
  assert.equal(sched[1].items[0].taskOutcome,'unmarked');
  // 3. 多次安排时必须明确 placementId 或 scope="task"，且二者不可同时传入
  assert.throws(()=>run('set_outcome',{taskId:single.id,outcome:'done'}),/placementId/);
  assert.throws(()=>run('set_outcome',{taskId:single.id,placementId:satId,outcome:'done',scope:'task'}),/不能同时/);
  // 4. 周天标没完成 -> 周六仍已完成，周天为没完成；整项 scope="task" 标已完成 -> 保留周天历史红叉
  run('set_outcome',{taskId:single.id,placementId:sunId,outcome:'incomplete'});
  const whole = run('set_outcome',{taskId:single.id,outcome:'done',scope:'task'}).task;
  assert.equal(whole.outcome,'done');
  assert.equal(whole.taskOutcome,'done');
  assert.equal(whole.placements[0].outcome,'done');
  assert.equal(whole.placements[1].outcome,'incomplete');
  assert.equal(whole.placements[1].incomplete,true);
  const schedClosed = run('get_schedule',{start:'2026-12-19',end:'2026-12-21'}).events;
  assert.equal(schedClosed[0].items[0].outcome,'done');
  assert.equal(schedClosed[0].items[0].taskOutcome,'done');
  assert.equal(schedClosed[1].items[0].outcome,'incomplete');
  assert.equal(schedClosed[1].items[0].taskOutcome,'done');
  // 5. 清除整项完成恢复待办
  const reopened = run('set_outcome',{taskId:single.id,outcome:'unmarked',scope:'task'}).task;
  assert.equal(reopened.outcome,'unmarked');
  assert.equal(reopened.placements[0].outcome,'done');
  assert.equal(reopened.placements[1].outcome,'incomplete');
  // 6. 回归（P1-①/P1-⑤）：多安排已结案时 scope="occurrence" 或省略 scope/placementId 传 unmarked 必须拒绝；两安排对已完成周六传 extendable:false 不丢周六勾且不误结案周天
  run('set_outcome',{taskId:single.id,outcome:'done',scope:'task'});
  assert.throws(()=>run('set_outcome',{taskId:single.id,outcome:'unmarked',scope:'occurrence'}),/placementId/);
  assert.throws(()=>run('set_outcome',{taskId:single.id,outcome:'unmarked'}),/placementId|scope/);
  run('set_outcome',{taskId:single.id,outcome:'unmarked',scope:'task'});
  run('set_outcome',{taskId:single.id,placementId:sunId,outcome:'unmarked'});
  const unextended = run('update_task',{taskId:single.id,placementId:satId,extendable:false}).task;
  assert.equal(unextended.outcome,'unmarked');
  assert.equal(unextended.extendable,false);
  assert.equal(unextended.placements[0].outcome,'done');
  assert.equal(unextended.placements[0].done,true);
  assert.equal(unextended.placements[1].outcome,'unmarked');
  // 7. 回归（复审场景 5 & 场景 1）：先关可延长再结案，随后 MCP 补周六进度不得误重开整项；固定周日+已勾周六 session 关周六可延长不得误结案周日
  run('set_outcome',{taskId:single.id,outcome:'done',scope:'task'});
  const afterProg = run('update_task',{taskId:single.id,placementId:satId,progress:'MCP 补记周六进度'}).task;
  assert.equal(afterProg.outcome,'done');
  assert.equal(afterProg.taskOutcome,'done');
  assert.equal(afterProg.placements[0].progress,'MCP 补记周六进度');
  assert.equal(afterProg.placements[0].done,true);
  assert.equal(afterProg.placements[1].outcome,'done');
  const mix = run('create_task',{title:'混合周日固定',start:'2026-12-20T14:00',end:'2026-12-20T17:00'}).task;
  const mixCont = run('continue_task',{taskId:mix.id,start:'2026-12-19T14:00',end:'2026-12-19T17:00'}).task;
  const mixSatId = mixCont.placements[0].placementId;
  assert.equal(mixCont.placements[1].placementId,mix.id);
  assert.deepEqual(run('list_tasks',{taskId:mix.id}).tasks[0].placements,mixCont.placements);
  assert.throws(()=>run('set_outcome',{taskId:mix.id,placementId:satId,outcome:'done'}),/不属于/);
  assert.deepEqual(run('set_outcome',{taskId:mix.id,outcome:'unmarked'}).task.placements,mixCont.placements);
  run('set_outcome',{taskId:mix.id,placementId:mixSatId,outcome:'done'});
  const mixUnext = run('update_task',{taskId:mix.id,placementId:mixSatId,extendable:false}).task;
  assert.equal(mixUnext.outcome,'unmarked');
  assert.equal(mixUnext.extendable,false);
  assert.equal(mixUnext.placements.length,2);
  assert.equal(mixUnext.placements[0].outcome,'done');
  assert.equal(mixUnext.placements[0].done,true);
  assert.equal(mixUnext.placements[1].outcome,'unmarked');
});

const F=require('./helpers/v21-fixtures.cjs');
test('月计划、随心记新工具的安全提示与嵌套 Schema',()=>{
  for(const [kind,names] of Object.entries(F.expected().tools)){
    for(const name of names){
      const t=tools.find(t=>t.name===name);
      assert.deepEqual(t.annotations,{readOnlyHint:'QS'.includes(kind),destructiveHint:kind==='E',
        idempotentHint:kind==='Q',openWorldHint:false},name);
      for(const field of Object.values(t.inputSchema.properties)){
        if(field.type==='object')assert.equal(field.additionalProperties,false);
        if(field.type==='array')assert.ok(field.uniqueItems&&field.maxItems&&field.items.pattern);
      }
    }
  }
});
test('月计划与随心记投影、批注分页、跨月转化、解除引用',()=>{
  const f=fixture(F.mixed()),{run}=f;
  const list=run('list_monthly_goals',{month:'2026-12',query:'隐私',includeCalendar:true,groupId:0,done:false});
  assert.equal(list.total,1);
  assert.equal(list.goals[0].notes,undefined);
  assert.deepEqual(list.calendar.totals,F.expected().totals);
  assert.equal(run('list_monthly_goals',{goalId:'goal'}).goals[0].notes,'目标说明隐私哨兵');
  assert.equal(run('list_monthly_goals',{goalId:'missing'}).total,0);
  assert.throws(()=>run('list_monthly_goals',{includeCalendar:true}));
  const {goal}=run('create_monthly_goal',{title:'目标',month:'2027-01',progress:'字'.repeat(159)+'😀'});
  assert.equal(run('list_monthly_goals',{limit:1}).goals[0].progress.length,159);
  const converted=run('update_monthly_goal',{goalId:goal.id,toTask:{day}});
  assert.deepEqual(converted.goal,goal);
  assert.equal(converted.task.placements[0].day,day);
  assert.equal(run('delete_monthly_goal',{goalId:goal.id}).deletedGoalId,goal.id);
  assert.ok(f.plan.tasks.some(t=>t.id===converted.task.id));
  const first=run('list_memos',{offset:0,limit:1});
  assert.equal(first.total,3);
  assert.equal(first.memos[0].body,undefined);
  assert.equal(first.memos[0].annotationCount,2);
  assert.equal(run('list_memos',{memoId:'private'}).total,1);
  const detail=run('list_memos',{memoId:'current',annotationLimit:1,annotationOffset:1}).memos[0];
  assert.equal(detail.annotations[0].id,'insight');
  assert.equal(detail.annotationTotal,2);
  assert.throws(()=>run('list_memos',{annotationOffset:0}));
  const {memo}=run('create_memo',{body:'  行 \n  '+'文'.repeat(157)+'😀 #AI',refs:['old']});
  assert.equal(memo.summary,'行 '+'文'.repeat(157)+'…');
  assert.deepEqual(memo.tags,['ai']);
  assert.equal(memo.annotations,undefined);
  const {annotation}=run('add_memo_annotation',{memoId:memo.id,text:'想听雨',source:'ai',perspective:'question'});
  assert.equal(annotation.perspective,'question');
  const {task,memo:saved}=run('update_memo',{memoId:memo.id,pinned:true,toTask:{...at(600,620),groupId:1}});
  assert.equal(saved.annotationCount,1);
  assert.equal(saved.annotations,undefined);
  assert.equal(task.title,'行');
  assert.equal(task.groupId,1);
  assert.equal(task.notes,memo.body);
  const copy=run('update_memo',{memoId:memo.id,toMonthlyGoal:{month:'2026-01'}});
  assert.equal(copy.goal.notes,memo.body);
  assert.deepEqual(copy.memo,saved);
  assert.deepEqual(run('delete_memo',{memoId:'private'}),{deletedMemoId:'private',deletedAnnotations:0,removedBacklinks:1});
  assert.deepEqual(run('list_memos',{memoId:'current'}).memos[0].refs,[]);
  assert.throws(()=>run('update_memo',{memoId:'old',toTask:{},toMonthlyGoal:{month:'2027-01'}}));
  assert.throws(()=>run('update_memo',{memoId:'old',toTask:{start:'2026-12-18T14:00'}}));
  assert.throws(()=>run('update_monthly_goal',{goalId:'goal'}));
});
test('统计五分支严格区分筛选条件，提示词与浏览器复制内容相同',()=>{
  const {run}=fixture(F.mixed());
  const stats=a=>run('get_memo_stats',a);
  assert.equal(stats({}).stats.total,3);
  assert.equal(stats({mode:'summary',query:'批注隐私'}).stats.total,1);
  assert.equal(stats({mode:'heatmap',year:2026,tag:'学习'}).days.reduce((n,d)=>n+d.count,0),2);
  assert.deepEqual(stats({mode:'tags',offset:1,limit:1}).tags,[{path:'学习/模电',name:'模电',parent:'学习',count:2,directCount:2}]);
  assert.equal(stats({mode:'random',archived:'archived'}).memos[0].id,'private');
  const [related]=stats({mode:'related',memoId:'current',k:1}).matches;
  assert.equal(related.memoId,'old');
  assert.ok(related.summary.includes('室友'));
  for(const a of [{offset:0},{mode:'heatmap',limit:1},{mode:'random',k:1},{mode:'related'},
    {mode:'related',memoId:'old',query:''},{mode:'related',memoId:'old',archived:'archived'},
    {mode:'heatmap',year:2025,weeks:12},{mode:'tags',year:2025}])assert.throws(()=>stats(a));
  F.scopes().forEach((scope,i)=>{
    const {system,user,...expected}=F.expected().prompts[i];
    assert.deepEqual(run('build_insight_prompt',scope),{perspective:scope.perspective,...expected});
  });
});
test('MCP 生成提示词时完整遮蔽主卡和历史中的 Bearer 凭据',()=>{
  const plan=F.mixed();
  plan.memos[2].body+='\ntoken: Bearer FAKEVALUE';
  plan.memos[0].body+='\nAuthorization: Bearer SECRET123';
  const result=fixture(plan).run('build_insight_prompt',F.scopes()[0]);
  assert.deepEqual(result.used.relatedIds,['old']);
  assert.doesNotMatch(JSON.stringify(result),/FAKEVALUE|SECRET123|Bearer/);
  assert.equal(result.clipboardText.match(/\[已隐藏\]/g).length,2);
});

test('普通当天的有效进度可查询、续排后保留并保护取消，共用时段不串读',()=>{
  const {run}=fixture(),taskId=run('create_task',{title:'实验',day,progress:'旧'}).task.id;
  const plain=run('update_task',{taskId,extendable:false,day}).task;
  const placementId=plain.placements[0].placementId;
  assert.equal(plain.progress,'旧');
  assert.equal(plain.placements[0].progress,'旧');
  const schedule=()=>run('get_schedule',{start:day,end:P.shift(day,1)}).events[0].items;
  assert.equal(schedule()[0].progress,'旧');
  const continued=run('continue_task',{taskId,day:P.shift(day,1),progress:'新'}).task;
  assert.deepEqual(continued.placements.map(s=>s.progress),['旧','新']);
  assert.throws(()=>run('cancel_placement',{taskId,placementId}),/discardProgress/);
  run('cancel_placement',{taskId,placementId,discardProgress:true});
  const shared=fixture({...P.initial(),tasks:['a','b'].map(id=>({...P.blank(),id,title:id,progress:'别处',extendable:false})),
    sessions:[{id:'s',title:'',day,items:[{taskId:'a'},{taskId:'b',progress:'同伴'}]}]});
  assert.deepEqual(shared.run('list_tasks').tasks.map(t=>t.placements[0].progress),['','同伴']);
  assert.deepEqual(shared.run('get_schedule',{start:day,end:P.shift(day,1)}).events[0].items.map(i=>i.progress),['','同伴']);
});
