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
  assert.equal(tools.length,11);
  assert.equal(new Set(tools.map(t=>t.name)).size,11);
  for (const tool of tools) {
    const {type,properties,required,additionalProperties} = tool.inputSchema;
    assert.equal(type,'object');
    assert.equal(additionalProperties,false);
    for (const k of required) assert.ok(Object.hasOwn(properties,k));
    assert.equal(tool.annotations.openWorldHint,false);
    if (tool.annotations.readOnlyHint) assert.equal(tool.annotations.destructiveHint,false);
  }
  assert.equal(tools.filter(t=>t.annotations.readOnlyHint).length,5);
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
  run('set_outcome',{taskId,outcome:'done'});
  assert.throws(()=>run('continue_task',{taskId,...at(920,950)}),/未标记/);
  assert.ok(run('get_schedule',at(0,2880)).events.every(e=>e.items[0].outcome === 'done'));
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
  assert.deepEqual(moved.placements,[{placementId,day,progress:'准备材料',shared:false}]);
  const timed = run('update_task',{taskId,placementId,...at(700,760)}).task;
  assert.deepEqual(timed.placements,[{placementId,...at(700,760),progress:'准备材料',shared:false}]);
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
    ['create_task',{title:'x',day,extendable:false}],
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
