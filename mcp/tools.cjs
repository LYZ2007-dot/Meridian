'use strict';
// Transport and storage are deliberately outside this module. Only the shared
// planner model knows the on-disk format of a validated Windows/iOS backup.
const P = require('../src/model.js');
const AW = require('../src/academic-weeks.js');

const str = (description, maxLength, minLength = 0) => ({type:'string', description, minLength, maxLength});
const flag = description => ({type:'boolean', description});
const integer = (description, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) => ({type:'integer', description, minimum, maximum});
const taskId = str('list_tasks 返回的事项 id', 80, 1);
const placementId = str('要操作的那次安排的 placementId。有多次安排时必填。', 80, 1);
const markerId = str('list_markers 返回的时间点 id', 80, 1);
const groupId = integer('list_groups 返回的分组 id');
const outcome = {...str('完成情况：unmarked（未标记）、done（已完成）、incomplete（没完成）。', 10, 1), enum:['unmarked','done','incomplete']};
const outcomeScope = {...str('作用范围：occurrence（仅单次安排）或 task（整项，使整项彻底结案并退出待办）。未传时：普通单事项或未排期事项作用于整项；可延长/多安排事项传 placementId 或仅单次安排时作用于该次安排。', 12, 4), enum:['occurrence','task']};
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
const markerColor = str('十六进制颜色 #rrggbb，默认紫色 #7d4ec2。预设：紫罗兰 #7d4ec2、靛蓝 #2d6ec4、青绿 #1f8a7d、琥珀 #c97b18、玫粉 #c24782、暖棕 #8d5a3b', 7, 7);
const markerFields = {
  title:str('时间点标题', 300, 1),
  at:str('本地时刻 YYYY-MM-DDTHH:mm（与 date/time 二选一）', 16, 16),
  date:str('本地日期 YYYY-MM-DD（配合 time 使用；修改时可单传以保留原时刻）', 10, 10),
  time:str('本地时间 HH:mm（配合 date 使用；修改时可单传以保留原日期）', 5, 5),
  color:markerColor
};
const academicTermSchema = {
  type:'object',
  properties:{
    name:str('学期或假期名称，如 2026 秋学期、2027 寒假', 40, 1),
    startDate:str('起始日期 YYYY-MM-DD，非周一将自动对齐至该周周一', 10, 10),
    weeks:integer('总周数（1-60）', 1, 60),
    type:{...str('类型：term（学期）或 break（假期）', 5, 4), enum:['term','break']}
  },
  required:['name','startDate','weeks','type'],
  additionalProperties:false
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
  tool('get_sync_status','只读查询云同步开关、桌面运行状态、服务器源、最近同步时间、离线待同步及错误代码。不会发起同步或返回密钥。',{}),
  tool('list_groups','列出 Meridian 待办分组，第一组是新事项的默认分组。',{}),
  tool('list_tasks','查找事项并列出各次安排和进度。默认包含所有状态。指定 taskId 可查看完整备注。',{
    taskId, query:str('在标题、地点、备注中搜索', 300), groupId, outcome, starred:flag('只返回指定重点状态'),
    unscheduled:flag('只返回未安排或已安排的事项'), overdue:flag('已过截止时间、仍未标记'),
    missed:flag('桌面“已过时间，待处理”，也包含最后一次安排已结束的未标记事项'),
    deadlineFrom:str('截止日期起点 YYYY-MM-DD，包含',10,10), deadlineBefore:str('截止日期终点 YYYY-MM-DD，不包含',10,10),
    ...page
  }),
  tool('get_schedule','查询与区间重叠的全部安排（含只定日期清单）、该区间内的独立时间点 markers 及对应校历周次。共用时段是一条记录，items 列出各事项。',{...interval,...page},['start','end']),
  tool('find_free_time','列出区间内的连续空档。已排时段均占用时间，只定日期、截止时间和独立时间点均不占用。',{
    ...interval, minMinutes:integer('每段至少多少分钟，默认 1',1)
  },['start','end']),
  tool('check_conflicts','busy 为区间内占用时间的安排，available 表示整个区间是否空闲。conflicts 为现有安排相互重叠的时间，共用时段只计一次，时间点不引发冲突。',interval,['start','end']),
  tool('list_markers','列出独立时间点标记（时间轴上的时刻横线，不占用时段、不进待办）。可按 id、关键词或时间区间筛选。',{
    markerId, query:str('在时间点标题中搜索', 300), ...interval, ...page
  }),
  tool('get_academic_calendar','查询校历周数配置、今天或指定日期对应的周次，并支持按学期/假期名称与第 N 周换算对应周一至周日日期范围。',{
    date:str('查询指定日期对应的校历周次 YYYY-MM-DD', 10, 10),
    term:str('按学期或假期名称筛选（支持全称、简称或子串，如 "2026 秋学期"、"秋学期"、"寒假"）；搭配 week 使用时可省略，默认取当前或最近有效学期', 40, 1),
    week:integer('要换算的周次（从 1 开始），返回该周周一至周日及每日日期', 1, 60)
  }),
  tool('create_task','新建待办。可同时指定 start 和 end，或仅指定 day（只定日期，默认按普通当天事项处理，不强行开启可延长）。未传时间时只记入待办。',{
    ...fields,...timing, extendable:flag('创建可延长事项。填写进度时自动开启；只定日期默认按普通当天事项处理，需要续排时传 true。')
  },['title'],'add'),
  tool('update_task','只更新传入的字段。标题等属于整项，改期（含只定日期与指定时段互转）、改进度或切换可延长只影响对应安排。对普通红叉事项开启可延长会把红叉迁至该次安排并回到待办。改动共用时间时本事项会移出原时段。',{
    taskId, placementId,...fields,...timing,
    extendable:flag('切换可延长状态。普通红叉事项（含只定日期）开启可延长后，红叉迁至历史安排、事项恢复未标记并留在待办。')
  },['taskId'],'edit'),
  tool('set_outcome','设置整项或单次安排的完成情况。普通单事项（含普通只定日期）设 done/incomplete 作用于整项并退出待办；可延长/多安排事项传 placementId（或仅单次安排时省略）仅标记该次安排（item.done / item.incomplete），不影响其他续排且保留在待办；传 scope="task" 可将整项标为已完成（保留历史红叉）并退出待办。',{taskId,placementId,outcome,scope:outcomeScope},['taskId','outcome'],'edit'),
  tool('continue_task','为未标记事项增加一次安排，保留所有历史和进度（不继承历史红叉）。请传 start 和 end 或 day。progress 仅用于新安排。',{
    taskId,...timing
  },['taskId'],'add'),
  tool('cancel_placement','仅取消该事项的某一次安排，保留其他日期、历史红叉、共用成员及待办。',{
    taskId, placementId, discardProgress:flag('若本次有进度，仅在用户确认可一并移除后传 true')
  },['taskId'],'edit'),
  tool('delete_task','删除整个事项和它的所有安排及进度，保留共用时段里的其他事项。仅取消一次时用 cancel_placement。',{taskId},['taskId'],'edit'),
  tool('create_marker','新建独立时间点标记（时间轴上的半透明横线，不占用时段、不进待办）。请传 at 或 date+time，颜色默认紫色 #7d4ec2。',{
    ...markerFields
  },['title'],'add'),
  tool('update_marker','修改已有时间点标记的标题、时刻或颜色，只更新传入字段。',{
    markerId, ...markerFields
  },['markerId'],'edit'),
  tool('delete_marker','删除指定时间点标记。',{markerId},['markerId'],'edit'),
  tool('update_academic_calendar','修改校历周数设置：可开关显示、替换自定义学期/假期列表，或恢复上海科技大学 2025–2027 默认校历。非周一的起始日自动对齐至该周周一。',{
    enabled:flag('是否启用校历周数显示'),
    terms:{type:'array', maxItems:200, description:'完整学期/假期列表（传空数组 [] 可清空）。不能与 resetPreset 同时传入。', items:academicTermSchema},
    resetPreset:flag('传 true 一键恢复上海科技大学 2025–2027 默认校历（除非显式传 enabled:false，否则同时启用）')
  },[],'edit')
];

const WEEKDAY_LABELS = ['周一','周二','周三','周四','周五','周六','周日'];
const validClock = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
function timestamp(value) {
  if (typeof value !== 'string' || !P.validDate(value.slice(0,10)) || !/^T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.slice(10)))
    throw Error('请填写有效的本地时刻 YYYY-MM-DDTHH:mm。');
  return value;
}
function range(start,end) {
  if (timestamp(start) >= timestamp(end)) throw Error('结束时刻必须晚于开始时刻。');
  return {start,end};
}
function intervalBounds(a) {
  const point = day => a.plannerDay ? P.columnPoint(day,0) : day+'T00:00';
  const bound = s => P.validDate(s) ? point(s) : timestamp(s);
  return {point,bound};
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
function byMarkerTime(a,b) {
  return a.at.localeCompare(b.at) || a.id.localeCompare(b.id);
}

// A placement identifies one appearance. Fixed appointments use their task ID.
// A shared session has one ID, but each task in it owns its own progress.
function indexSessions(plan) {
  const index = new Map();
  for (const s of plan.sessions || []) for (const item of s.items) {
    if (!index.has(item.taskId)) index.set(item.taskId,[]);
    index.get(item.taskId).push({
      placementId:s.id,...timingOf(s),shared:s.items.length>1,progress:item.progress || '',
      ...(item.done?{done:true}:{}),
      ...(item.incomplete?{incomplete:true}:{})
    });
  }
  return index;
}
function describeTask(t, index, now, includeNotes) {
  const sessions = index.get(t.id) || [];
  const taskOut = P.outcome(t);
  const placements = [
    ...(t.start ? [{placementId:t.id,...timingOf(t),shared:false,progress:t.progress || '',outcome:taskOut}] : []),
    ...sessions.map(s => ({...s,outcome:P.itemOutcome(t,s)}))
  ];
  return {
    id:t.id,title:t.title,groupId:t.color,location:t.location,starred:!!t.starred,
    extendable:!!(t.extendable === true || (sessions.length > 0 && t.extendable !== false)),
    outcome:taskOut,taskOutcome:taskOut,deadline:t.deadline || null,overdue:P.deadlineState(t,now) === 'late',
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

function listMarkers(plan, a) {
  const {bound} = intervalBounds(a);
  const start = a.start !== undefined ? bound(a.start) : null;
  const end = a.end !== undefined ? bound(a.end) : null;
  if (start && end && start >= end) throw Error('结束时刻必须晚于开始时刻。');
  const query = a.query?.trim().toLowerCase();
  const results = (plan.markers || []).filter(m =>
    (!a.markerId || m.id === a.markerId) &&
    (!start || m.at >= start) &&
    (!end || m.at < end) &&
    (!query || m.title.toLowerCase().includes(query))
  ).sort(byMarkerTime);
  return {...paginate(results,a,'markers'),defaultColor:P.DEFAULT_MARKER_COLOR,presetColors:P.markerColors};
}

function formatTerm(term) {
  const startDate = AW.monday(term.startDate);
  return {
    name:term.name,shortName:AW.shortTermName(term.name),
    startDate,endDate:AW.termEndDate(startDate,term.weeks),
    weeks:term.weeks,type:term.type === 'break' ? 'break' : 'term'
  };
}
function buildResolvedWeek(term, week) {
  const weekStart = AW.shift(term.startDate,(week - 1) * 7);
  const weekEnd = AW.shift(weekStart,6);
  return {
    name:term.name,shortName:term.shortName,type:term.type,week,totalWeeks:term.weeks,
    startDate:term.startDate,endDate:term.endDate,
    weekStart,weekEnd,scheduleEnd:AW.shift(weekEnd,1),
    days:WEEKDAY_LABELS.map((label,idx)=>({weekday:idx+1,label,date:AW.shift(weekStart,idx)})),
    isLastTwoWeeks:term.type === 'term' && term.weeks >= 2 && week > term.weeks - 2,
    label:`${term.shortName} · 第${week}周`
  };
}
function pickPreferredTerm(candidates, today, explicitTerm) {
  if (!candidates.length) return null;
  const active = candidates.filter(t => today >= t.startDate && today <= t.endDate);
  if (active.length) return active.sort((a,b)=>b.startDate.localeCompare(a.startDate))[0];
  let pool = candidates;
  if (!explicitTerm) {
    const semesters = candidates.filter(t => t.type === 'term');
    if (semesters.length) pool = semesters;
  }
  const upcoming = pool.filter(t => t.startDate >= today).sort((a,b)=>a.startDate.localeCompare(b.startDate));
  if (upcoming.length) return upcoming[0];
  return [...pool].sort((a,b)=>b.startDate.localeCompare(a.startDate))[0];
}
function getAcademicCalendar(plan, a = {}) {
  const cal = AW.resolveCalendar(plan);
  const terms = cal.terms.map(formatTerm);
  const today = P.nowKey().slice(0,10);
  const result = {
    enabled:cal.enabled,isDefault:AW.isDefault(cal),terms,
    currentWeek:AW.getAcademicWeek(today,plan)
  };
  if (a.date !== undefined) {
    if (!P.validDate(a.date)) throw Error('请填写有效的日期 YYYY-MM-DD。');
    result.date = a.date;
    result.academicWeek = AW.getAcademicWeek(a.date,plan);
  }
  if (a.term !== undefined || a.week !== undefined) {
    if (!cal.enabled) {
      result.matchedTerms = [];
      if (a.week !== undefined) result.resolvedWeek = null;
      return result;
    }
    let matched = terms;
    if (a.term !== undefined) {
      const q = a.term.trim();
      if (!q) throw Error('学期或假期名称不能为空。');
      const ql = q.toLowerCase();
      const exactName = terms.filter(t => t.name.toLowerCase() === ql);
      const exactShort = exactName.length ? exactName : terms.filter(t => t.shortName.toLowerCase() === ql);
      matched = exactShort.length ? exactShort : terms.filter(t => t.name.toLowerCase().includes(ql));
    }
    result.matchedTerms = matched;
    if (a.week !== undefined) {
      const inRange = matched.filter(t => a.week >= 1 && a.week <= t.weeks);
      const preferred = pickPreferredTerm(inRange,today,a.term !== undefined);
      result.resolvedWeek = preferred ? buildResolvedWeek(preferred,a.week) : null;
      if (inRange.length > 1) result.matchedWeeks = inRange.map(t => buildResolvedWeek(t,a.week));
    }
  }
  return result;
}
function academicWeeksInRange(plan, start, end, plannerDay) {
  const startDay = plannerDay ? P.columnDate(start) : start.slice(0,10);
  const endMinus1 = P.toPoint(end.slice(0,10),P.minute(end.slice(11)) - 1);
  let lastDay = plannerDay ? P.columnDate(endMinus1) : endMinus1.slice(0,10);
  if (lastDay < startDay) lastDay = startDay;
  const cal = AW.resolveCalendar(plan);
  const academicWeek = AW.getAcademicWeek(startDay,cal);
  const seen = new Set();
  const academicWeeks = [];
  const push = info => {
    if (!info) return;
    const key = `${info.weekStart}#${info.startDate}#${info.name}#${info.week}`;
    if (!seen.has(key)) { seen.add(key); academicWeeks.push(info); }
  };
  if (cal.enabled && cal.terms.length) {
    const rangeStart = AW.monday(startDay);
    const rangeEnd = AW.monday(lastDay);
    const mondays = new Set();
    for (const term of cal.terms) {
      if (!term || !AW.validDate(term.startDate) || !Number.isInteger(term.weeks) || term.weeks < 1) continue;
      const tStart = AW.monday(term.startDate);
      const tEnd = AW.shift(tStart,(term.weeks - 1) * 7);
      if (tEnd < rangeStart || tStart > rangeEnd) continue;
      let cur = tStart > rangeStart ? tStart : rangeStart;
      const limit = tEnd < rangeEnd ? tEnd : rangeEnd;
      while (cur <= limit) {
        mondays.add(cur);
        cur = AW.shift(cur,7);
      }
    }
    for (const mon of [...mondays].sort()) push(AW.getAcademicWeek(mon,cal));
  }
  return {academicWeek,academicWeeks};
}

function schedule(plan, name, a) {
  const {point,bound} = intervalBounds(a);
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
      const isSession = !!s.items;
      return {taskId,title:t.title,location:t.location,outcome:P.itemOutcome(t,isSession?entry:null),
        taskOutcome:P.outcome(t),groupId:t.color,
        starred:!!t.starred,deadline:t.deadline || null,progress:progress || '',
        ...(isSession && entry.done ? {done:true} : {}),
        ...(isSession && entry.incomplete ? {incomplete:true} : {})};
    })
  });
  if (name === 'get_schedule') {
    const page = paginate(blocks,a,'events');
    const markers = (plan.markers || []).filter(m=>m.at >= start && m.at < end).sort(byMarkerTime);
    const academic = academicWeeksInRange(plan,start,end,!!a.plannerDay);
    return {start,end,...page,events:page.events.map(event),markers,...academic};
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

function resolveMarkerAt(a, existingAt = null) {
  if (a.at !== undefined) {
    if (a.date !== undefined || a.time !== undefined) throw Error('请只传 at，或只传 date 与 time。');
    return timestamp(a.at);
  }
  if (a.date !== undefined || a.time !== undefined) {
    const date = a.date !== undefined ? a.date : existingAt?.slice(0,10);
    const time = a.time !== undefined ? a.time : existingAt?.slice(11,16);
    if (!P.validDate(date) || !validClock(time)) throw Error('请填写有效的日期 YYYY-MM-DD 和时刻 HH:mm。');
    return date + 'T' + time;
  }
  if (existingAt) return existingAt;
  throw Error('请填写时间点时刻 at（YYYY-MM-DDTHH:mm）或 date 与 time。');
}
function resolveMarkerColor(color, fallback = P.DEFAULT_MARKER_COLOR) {
  if (color === undefined) return fallback;
  if (!P.validHexColor(color)) throw Error('请填写有效的十六进制颜色 #rrggbb。');
  return color.toLowerCase();
}
function writeMarker(plan, name, a) {
  if (name === 'create_marker') {
    const title = a.title.trim();
    if (!title) throw Error('请填写时间点标题。');
    const marker = {id:P.id(),title,at:resolveMarkerAt(a),color:resolveMarkerColor(a.color)};
    const validated = P.validate(P.putMarker(plan,marker));
    return {plan:validated,result:{marker:validated.markers.find(m=>m.id === marker.id)}};
  }
  const existing = (plan.markers || []).find(m=>m.id === a.markerId);
  if (!existing) throw Error(name === 'delete_marker' ? '找不到待删除的时间点。' : '找不到时间点，请重新查询。');
  if (name === 'delete_marker') {
    return {plan:P.validate(P.removeMarker(plan,existing.id)),result:{deletedMarkerId:existing.id}};
  }
  if (a.title === undefined && a.at === undefined && a.date === undefined && a.time === undefined && a.color === undefined)
    throw Error('请提供要修改的字段。');
  const title = a.title !== undefined ? a.title.trim() : existing.title;
  if (!title) throw Error('请填写时间点标题。');
  const updated = {id:existing.id,title,at:resolveMarkerAt(a,existing.at),color:resolveMarkerColor(a.color,existing.color)};
  const validated = P.validate(P.putMarker(plan,updated));
  return {plan:validated,result:{marker:validated.markers.find(m=>m.id === existing.id)}};
}
function writeAcademicCalendar(plan, a) {
  if (a.enabled === undefined && a.terms === undefined && !a.resetPreset)
    throw Error('请提供要修改的校历选项（enabled、terms 或 resetPreset）。');
  if (a.resetPreset && a.terms !== undefined)
    throw Error('resetPreset 不能与 terms 同时使用。');
  const current = AW.resolveCalendar(plan);
  const candidate = {
    enabled:a.enabled !== undefined ? a.enabled : (a.resetPreset ? true : current.enabled),
    terms:a.resetPreset ? AW.presetShanghaitech() : (a.terms !== undefined ? a.terms : current.terms)
  };
  const normalized = AW.validateCalendar(candidate);
  const next = {...plan};
  if (normalized) next.academicCalendar = normalized;
  else delete next.academicCalendar;
  const validated = P.validate(next);
  return {plan:validated,result:getAcademicCalendar(validated)};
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
  if (name === 'update_task' && !when && a.progress === undefined && a.extendable === undefined) {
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
  const sourceItem = source ? source.items.find(i=>i.taskId === t.id) : null;
  const isPlainDay = !!sourceItem && !t.start && t.extendable === false && source.items.length === 1;
  const oldProgress = P.occurrenceProgress(t,source);
  if (name === 'cancel_placement') {
    if (!selected) throw Error('此事项没有可取消的安排。');
    if (oldProgress && !a.discardProgress) throw Error('这次安排有进度，需用户确认移除后再传 discardProgress=true。');
    const next = (!source || isPlainDay) && oldProgress ? replaceTask(plan,{...t,progress:undefined}) : plan;
    return P.cancelPlacement(next,source,t.id);
  }
  if (!when && !selected) {
    if (a.progress !== undefined) throw Error('填写进度前请先指定安排的时间或日期。');
    if (a.extendable !== undefined) {
      return replaceTask(plan,a.extendable ? {...t,extendable:true} : {...t,extendable:undefined});
    }
    throw Error('填写进度前请先指定安排的时间或日期。');
  }
  const target = when || timingOf(selected);
  const progress = a.progress ?? oldProgress ?? '';
  if (a.extendable === false && a.progress?.trim())
    throw Error('记录进度时需要可延长安排。');
  const wasExtendable = P.isExtendable(t,sessions);
  const extend = a.extendable !== undefined
    ? a.extendable
    : !!(wasExtendable || a.progress?.trim());
  const otherSessions = sessions.filter(s => s !== source);
  const hasOtherPlacements = otherSessions.length > 0 || (!!source && !!t.start);
  const sourceMark = sourceItem?.done ? 'done' : sourceItem?.incomplete ? 'incomplete' : undefined;
  const taskForArrange = !extend && !hasOtherPlacements && !t.done && sourceMark
    ? P.withOutcome(t,sourceMark)
    : t;
  return P.arrangeTask(plan,taskForArrange,source,target,extend,progress,!extend && hasOtherPlacements ? sourceMark : undefined);
}
function write(plan, name, a) {
  if (name === 'create_marker' || name === 'update_marker' || name === 'delete_marker')
    return writeMarker(plan,name,a);
  if (name === 'update_academic_calendar')
    return writeAcademicCalendar(plan,a);
  let t, next;
  if (name === 'create_task') {
    t = editFields({...P.blank(),color:plan.groups[0].id},a);
    const when = placementRange(a);
    if (!when && a.progress) throw Error('填写进度前请先指定安排的时间或日期。');
    if (a.extendable === false && a.progress) throw Error('记录进度时需要可延长安排。');
    const extend = !!(a.extendable || a.progress);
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
        if (a.scope === 'task' && a.placementId) throw Error('设置整项状态（scope="task"）时不能同时指定 placementId。');
        const sessions = (plan.sessions || []).filter(s=>s.items.some(i=>i.taskId === t.id));
        const previous = t.start ? [t,...sessions] : sessions;
        const ordinaryDay = !P.isExtendable(t,sessions) && !t.start && sessions.length === 1 && sessions[0].items.length === 1;
        if (a.scope === 'task') {
          next = P.setTaskOutcome(plan,t.id,a.outcome);
          break;
        }
        if (a.scope === 'occurrence' && !previous.length) {
          throw Error('该事项尚未安排时间，无法按单次安排标记。');
        }
        let source = null;
        if (a.placementId) {
          source = sessions.find(s=>s.id === a.placementId) || null;
          if (!source && !(t.start && a.placementId === t.id)) throw Error('这次安排不存在或不属于该事项，请刷新后重试。');
        } else if (sessions.length && !ordinaryDay) {
          if (previous.length === 1 && !t.start) {
            source = sessions[0];
          } else if (a.scope === 'occurrence') {
            throw Error('该事项有多次安排，按单次安排标记时请指定 placementId。');
          } else if (a.outcome === 'done') {
            throw Error('该事项有多次安排，标记单次完成请指定 placementId，标记整项完成请传 scope="task"。');
          } else if (a.outcome === 'incomplete') {
            throw Error('可延长事项有多次安排，标记「没完成」时请指定 placementId。');
          } else if (a.outcome === 'unmarked') {
            if (P.outcome(t) === 'unmarked') {
              if (sessions.some(s=>s.items.some(i=>i.taskId === t.id && (i.done || i.incomplete))))
                throw Error('该事项有多次安排，请指定要清除标记的 placementId。');
            } else {
              throw Error('该事项有多次安排，清除单次标记请指定 placementId，恢复整项未标记请传 scope="task"。');
            }
          }
        } else if (ordinaryDay) {
          source = sessions[0];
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
    case 'list_markers': return {result:listMarkers(plan,args)};
    case 'get_academic_calendar': return {result:getAcademicCalendar(plan,args)};
    case 'get_schedule':
    case 'check_conflicts':
    case 'find_free_time': return {result:schedule(plan,name,args)};
    default: return write(plan,name,args);
  }
}
module.exports = {tools,execute};
