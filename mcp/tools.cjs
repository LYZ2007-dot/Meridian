'use strict';
// Transport and storage are deliberately outside this module. Only the shared
// planner model knows the on-disk format of a validated Windows/iOS backup.
const P = require('../src/model.js');

const str = (description, maxLength, minLength = 0) => ({type:'string', description, minLength, maxLength});
const flag = description => ({type:'boolean', description});
const integer = (description, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) => ({type:'integer', description, minimum, maximum});
const taskId = str('list_tasks 返回的事项 id', 80, 1);
const placementId = str('要操作的那次安排的 placementId。有多次安排时必填。', 80, 1);
const groupId = integer('list_groups 返回的分组 id');
const outcome = {...str('整项的状态。未标记、已完成、没完成。', 10, 1), enum:['unmarked','done','incomplete']};
const page = {offset:integer('从第几条开始，从 0 计'), limit:integer('返回条数，默认 50', 1, 200)};
const interval = {
  start:str('起点，包含。本地 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm', 16, 10),
  end:str('终点，不包含。查一天时填写次日日期。', 16, 10),
  plannerDay:flag('日期按 Meridian 列的 06:00 划分，默认按 00:00 划分。明确填写的时刻不变。')
};
const timing = {
  start:str('本地开始时刻 YYYY-MM-DDTHH:mm，和 end 一起传', 16, 16),
  end:str('本地结束时刻 YYYY-MM-DDTHH:mm，跨午夜时用次日日期', 16, 16),
  day:str('只定日期 YYYY-MM-DD，不占用时间，不能同时传 start 或 end', 10, 10),
  progress:str('本次安排的进度，空字符串清除', 2000)
};
const fields = {
  title:str('事项标题', 300, 1), groupId, location:str('地点', 300), notes:str('备注', 50000),
  deadline:str('独立截止日期或时刻 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm，空字符串清除', 16),
  starred:flag('标为重点')
};
function tool(name, description, properties, required = [], mode = 'read') {
  return {
    name, description,
    inputSchema:{type:'object', properties:{...properties}, required, additionalProperties:false},
    annotations:{
      readOnlyHint:mode === 'read', destructiveHint:mode === 'edit',
      idempotentHint:mode === 'read' || name === 'set_outcome', openWorldHint:false
    }
  };
}
const tools = [
  tool('list_groups','列出 Meridian 待办分组，第一组是新事项的默认分组。',{}),
  tool('list_tasks','查找事项并列出各次安排和进度。默认包含所有状态。指定 taskId 可查看完整备注。',{
    taskId, query:str('在标题、地点、备注中搜索', 300), groupId, outcome, starred:flag('只返回指定重点状态'),
    unscheduled:flag('只返回未安排或已安排的事项'), overdue:flag('已过截止时间、仍未标记'),
    missed:flag('桌面“已过时间，待处理”，也包含最后一次安排已结束的未标记事项'),
    deadlineFrom:str('截止日期起点 YYYY-MM-DD，包含',10,10), deadlineBefore:str('截止日期终点 YYYY-MM-DD，不包含',10,10),
    ...page
  }),
  tool('get_schedule','查询与区间重叠的全部安排，包括只定日期的清单。共用时段是一条记录，items 列出各事项。',{...interval,...page},['start','end']),
  tool('find_free_time','列出区间内的连续空档。已排时段均占用时间，只定日期和截止时间不占用。',{
    ...interval, minMinutes:integer('每段至少多少分钟，默认 1',1)
  },['start','end']),
  tool('check_conflicts','busy 为区间内占用时间的安排，available 表示整个区间是否空闲。conflicts 为现有安排相互重叠的时间，共用时段只计一次。',interval,['start','end']),
  tool('create_task','新建待办。可同时指定 start 和 end，或仅指定 day。未传时间时只记入待办。',{
    ...fields,...timing, extendable:flag('创建可延长事项。只定日期或填写进度时自动开启。')
  },['title'],'add'),
  tool('update_task','只更新传入的字段。标题等属于整项，改期或改进度只影响一次安排。改动共用时间时本事项会移出原时段。',{
    taskId, placementId,...fields,...timing
  },['taskId'],'edit'),
  tool('set_outcome','设置整项或单次可延长安排的完成情况。传 placementId 且设为 incomplete/unmarked 时仅标记该次安排，事项仍留在待办。',{taskId,placementId,outcome},['taskId','outcome'],'edit'),
  tool('continue_task','为未标记事项增加一次安排，保留所有历史和进度。请传 start 和 end 或 day。progress 仅用于新安排。',{
    taskId,...timing
  },['taskId'],'add'),
  tool('cancel_placement','仅取消该事项的某一次安排，保留其他日期、共用成员及待办。',{
    taskId, placementId, discardProgress:flag('若本次有进度，仅在用户确认可一并移除后传 true')
  },['taskId'],'edit'),
  tool('delete_task','删除整个事项和它的所有安排及进度，保留共用时段里的其他事项。仅取消一次时用 cancel_placement。',{taskId},['taskId'],'edit')
];

function timestamp(value) {
  if (typeof value !== 'string' || !P.validDate(value.slice(0,10)) || !/^T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.slice(10)))
    throw Error('请填写有效的本地时刻 YYYY-MM-DDTHH:mm。');
  return value;
}
function range(start,end) {
  if (timestamp(start) >= timestamp(end)) throw Error('结束时刻必须晚于开始时刻。');
  return {start,end};
}
function timingOf(s) {
  return s.day ? {day:s.day} : {start:s.start,end:s.end};
}
function placementRange({day,start,end}) {
  if (day !== undefined) {
    if (!P.validDate(day) || start !== undefined || end !== undefined) throw Error('只定日期请单独传有效的 day。');
    return {day};
  }
  if (start !== undefined || end !== undefined) return range(start,end);
}
function paginate(list, {offset = 0, limit = 50}, key) {
  return {total:list.length, offset, [key]:list.slice(offset,offset+limit)};
}
function byTime(a,b) {
  const at = s => s.day ? P.columnPoint(s.day,0) : s.start;
  return at(a).localeCompare(at(b));
}

// A placement identifies one appearance. Fixed appointments use their task ID.
// A shared session has one ID, but each task in it owns its own progress.
function indexSessions(plan) {
  const index = new Map();
  for (const s of plan.sessions || []) for (const item of s.items) {
    if (!index.has(item.taskId)) index.set(item.taskId,[]);
    index.get(item.taskId).push({
      placementId:s.id,...timingOf(s),shared:s.items.length>1,progress:item.progress || '',
      ...(item.incomplete?{incomplete:true}:{})
    });
  }
  return index;
}
function describeTask(t, index, now, includeNotes) {
  const sessions = index.get(t.id) || [];
  const placements = t.start
    ? [{placementId:t.id,...timingOf(t),shared:false,progress:t.progress || ''},...sessions]
    : [...sessions];
  return {
    id:t.id,title:t.title,groupId:t.color,location:t.location,starred:!!t.starred,
    outcome:P.outcome(t),deadline:t.deadline || null,overdue:P.deadlineState(t,now) === 'late',
    missed:!!P.missedAt(t,now,P.nextSlot(t,sessions,now)),
    ...(!t.start && t.progress ? {progress:t.progress} : {}),
    ...(includeNotes ? {notes:t.notes} : {}),placements:placements.sort(byTime)
  };
}
function listTasks(plan, a) {
  const {deadlineFrom,deadlineBefore} = a;
  if ([deadlineFrom,deadlineBefore].some(d=>d !== undefined && !P.validDate(d)) ||
      (deadlineFrom && deadlineBefore && deadlineFrom >= deadlineBefore)) throw Error('截止日期筛选区间无效。');
  const index = indexSessions(plan), now = P.nowKey(), query = a.query?.trim().toLowerCase();
  const results = [];
  for (const t of plan.tasks) {
    if (a.taskId && a.taskId !== t.id || a.groupId !== undefined && a.groupId !== t.color ||
        a.outcome && a.outcome !== P.outcome(t) || a.starred !== undefined && a.starred !== !!t.starred ||
        deadlineFrom && (!t.deadline || t.deadline < deadlineFrom) ||
        deadlineBefore && (!t.deadline || t.deadline >= deadlineBefore) ||
        query && ![t.title,t.location,t.notes].some(v=>v.toLowerCase().includes(query))) continue;
    const task = describeTask(t,index,now,!!a.taskId);
    if (a.unscheduled !== undefined && a.unscheduled !== !task.placements.length ||
        a.overdue !== undefined && a.overdue !== task.overdue ||
        a.missed !== undefined && a.missed !== task.missed) continue;
    results.push(task);
  }
  return paginate(results,a,'tasks');
}

function schedule(plan, name, a) {
  const point = day => a.plannerDay ? P.columnPoint(day,0) : day+'T00:00';
  const bound = s => P.validDate(s) ? point(s) : timestamp(s);
  const {start,end} = range(bound(a.start),bound(a.end));
  const tasks = new Map(plan.tasks.map(t=>[t.id,t]));
  const blocks = [...plan.tasks.filter(t=>t.start),...(plan.sessions || [])].filter(s=>
    s.day ? name === 'get_schedule' && point(s.day) < end && point(P.shift(s.day,1)) > start
          : s.start < end && s.end > start
  ).sort((a,b)=>(a.start || point(a.day)).localeCompare(b.start || point(b.day)));
  const event = s => ({
    placementId:s.id,title:s.title,...timingOf(s),
    items:(s.items || [{taskId:s.id,progress:s.progress}]).map(entry=>{
      const {taskId,progress} = entry;
      const t = tasks.get(taskId);
      return {taskId,title:t.title,location:t.location,outcome:P.itemOutcome(t,s.items?entry:null),groupId:t.color,
        starred:!!t.starred,deadline:t.deadline || null,progress:progress || ''};
    })
  });
  if (name === 'get_schedule') {
    const page = paginate(blocks,a,'events');
    return {start,end,...page,events:page.events.map(event)};
  }
  if (name === 'check_conflicts') {
    // Planner.conflicts operates on wall-clock minutes. Clip at query bounds
    // but return original event times so a caller can move an entire event.
    const day = start.slice(0,10);
    const clipped = blocks.map(s=>({
      start:P.offset(s.start < start ? start : s.start,day),
      end:P.offset(s.end > end ? end : s.end,day)
    }));
    const conflicts = P.conflicts(clipped).map(r=>({start:P.toPoint(day,r.start),end:P.toPoint(day,r.end)}));
    return {start,end,available:!blocks.length,conflicts,busy:blocks.map(event)};
  }
  const slots = [];
  let cursor = start;
  function gap(to) {
    if (cursor >= to) return;
    const minutes = P.duration(cursor,to);
    if (minutes >= (a.minMinutes ?? 1)) slots.push({start:cursor,end:to,minutes});
  }
  for (const s of blocks) {
    gap(s.start);
    if (s.end > cursor) cursor = s.end;
  }
  gap(end);
  return {start,end,slots};
}

function editFields(t,a) {
  const next = {...t};
  if (a.groupId !== undefined) next.color = a.groupId;
  if (a.title !== undefined) next.title = a.title.trim();
  if (a.deadline !== undefined) next.deadline = a.deadline || null;
  for (const key of ['starred','notes','location']) if (a[key] !== undefined) next[key] = a[key];
  return next;
}
function replaceTask(plan,task) {
  return {...plan,tasks:plan.tasks.map(t=>t.id === task.id ? task : t)};
}
function changePlacement(plan, t, name, a) {
  const sessions = (plan.sessions || []).filter(s=>s.items.some(i=>i.taskId === t.id));
  const previous = t.start ? [t,...sessions] : sessions;
  const when = placementRange(a);
  const selected = a.placementId ? previous.find(s=>s.id === a.placementId) : previous[0];
  if (a.placementId && !selected) throw Error('这次安排不存在或不属于该事项，请刷新后重试。');
  if (name === 'update_task' && !when && a.progress === undefined) {
    if (!Object.keys(fields).some(key=>a[key] !== undefined)) throw Error('请提供要修改的字段。');
    return replaceTask(plan,t);
  }
  const adding = name === 'continue_task';
  if (!adding && !a.placementId && previous.length > 1) throw Error('该事项有多次安排，请指定 placementId。');
  if (when && previous.some(s=>(adding || s !== selected) && (when.day ? s.day === when.day : s.start === when.start)))
    throw Error('该事项在这个时间已经有安排。');
  if (adding) {
    if (!when) throw Error('请指定续排时段或日期。');
    if (P.outcome(t) !== 'unmarked') throw Error('请先将事项恢复为未标记状态再续排。');
    // Append to the current plan even if a legacy fixed appointment still exists.
    const next = t.extendable === false ? replaceTask(plan,{...t,extendable:undefined}) : plan;
    return P.putSession(next,{id:P.id(),title:'',...when,items:[{taskId:t.id,progress:a.progress?.trim()}]});
  }
  const source = selected?.items ? selected : null;
  const oldProgress = source ? source.items.find(i=>i.taskId === t.id).progress : t.progress;
  if (name === 'cancel_placement') {
    if (!selected) throw Error('此事项没有可取消的安排。');
    if (oldProgress && !a.discardProgress) throw Error('这次安排有进度，需用户确认移除后再传 discardProgress=true。');
    const next = !source && oldProgress ? replaceTask(plan,{...t,progress:undefined}) : plan;
    return P.cancelPlacement(next,source,t.id);
  }
  if (!when && !selected) throw Error('填写进度前请先指定安排的时间或日期。');
  const target = when || timingOf(selected);
  const progress = a.progress ?? oldProgress ?? '';
  const extend = !!(source || target.day || t.extendable || progress.trim());
  return P.arrangeTask(plan,t,source,target,extend,progress);
}
function write(plan, name, a) {
  let t, next;
  if (name === 'create_task') {
    t = editFields({...P.blank(),color:plan.groups[0].id},a);
    const when = placementRange(a);
    if (!when && a.progress) throw Error('填写进度前请先指定安排的时间或日期。');
    if (a.extendable === false && (a.day || a.progress)) throw Error('只定日期或记录进度时需要可延长安排。');
    const extend = !!(a.extendable || a.day || a.progress);
    if (extend && !when) t.extendable = true;
    next = P.arrangeTask(plan,t,null,when,extend,a.progress);
  } else {
    t = plan.tasks.find(t=>t.id === a.taskId);
    if (!t) throw Error('找不到事项，请重新查询。');
    switch (name) {
      case 'delete_task':
        return {plan:P.validate(P.removeTask(plan,t.id)),result:{deletedTaskId:t.id}};
      case 'set_outcome': {
        if (!outcome.enum.includes(a.outcome)) throw Error('无效的完成状态。');
        let source = null;
        if (a.placementId) {
          source = (plan.sessions || []).find(s=>s.id === a.placementId && s.items.some(i=>i.taskId === t.id)) || null;
          if (!source && !(t.start && a.placementId === t.id)) throw Error('这次安排不存在或不属于该事项，请刷新后重试。');
        }
        next = P.setOccurrenceOutcome(plan,source,t.id,a.outcome);
        break;
      }
      case 'update_task':
      case 'continue_task':
      case 'cancel_placement':
        next = changePlacement(plan,name === 'update_task' ? editFields(t,a) : t,name,a);
        break;
      default: throw Error('未知工具。');
    }
  }
  const validated = P.validate(next);
  const saved = validated.tasks.find(task=>task.id === t.id);
  return {plan:validated,result:{task:describeTask(saved,indexSessions(validated),P.nowKey(),true)}};
}

// The MCP adapter validates inputSchema and handles revisions and confirmations.
function execute(name,args,plan) {
  switch (name) {
    case 'list_groups': return {result:{groups:plan.groups.map(({id,name})=>({id,name}))}};
    case 'list_tasks': return {result:listTasks(plan,args)};
    case 'get_schedule':
    case 'check_conflicts':
    case 'find_free_time': return {result:schedule(plan,name,args)};
    default: return write(plan,name,args);
  }
}
module.exports = {tools,execute};
