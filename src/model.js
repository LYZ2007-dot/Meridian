'use strict';
// Local calendar dates are represented as ISO dates. Minutes are wall-clock minutes, not elapsed UTC.
const Planner = (() => {
  const Academic = typeof AcademicWeeks==='object'?AcademicWeeks:(typeof require==='function'?require('./academic-weeks.js'):null);
  const DEFAULT_THEME='paper';
  const DEFAULT_DONE_STYLE='check';
  const DEFAULT_MARKER_COLOR='#7d4ec2';
  const markerColors=[
    {color:'#7d4ec2',name:'紫罗兰'},
    {color:'#2d6ec4',name:'靛蓝'},
    {color:'#1f8a7d',name:'青绿'},
    {color:'#c97b18',name:'琥珀'},
    {color:'#c24782',name:'玫粉'},
    {color:'#8d5a3b',name:'暖棕'}
  ];
  const validHexColor=c=>typeof c==='string'&&/^#[0-9a-fA-F]{6}$/.test(c);
  const doneStyle=p=>p?.doneStyle==='slash'?'slash':DEFAULT_DONE_STYLE;
  const academicCalendar=p=>Academic.resolveCalendar(p);
  // "color" on existing tasks is the stable group ID. Styling is independent of order.
  const groupTones={0:'松绿',1:'暖金',2:'陶红',4:'天蓝',5:'丁香',6:'青碧',7:'蔷薇',8:'岩灰'};
  const groupSymbols={BookOpen:'书本',Coffee:'咖啡',NotebookPen:'笔记',House:'居家',Files:'文件',Sun:'太阳',CalendarDays:'日历',Tag:'标签',ListTodo:'清单',Bell:'铃铛'};
  const defaultGroups=()=>[
    {id:0,name:'学习疑点',tone:0,icon:'BookOpen'},
    {id:1,name:'日常事务',tone:1,icon:'Coffee'},
    {id:2,name:'课业任务',tone:2,icon:'NotebookPen'}
  ];
  const pad = n => String(n).padStart(2, '0');
  const dateKey = (d = new Date()) => [d.getFullYear(), pad(d.getMonth()+1), pad(d.getDate())].join('-');
  const dateObj = s => new Date(s + 'T12:00:00');
  function shift(s, n) {
    const d = dateObj(s);
    d.setDate(d.getDate()+n);
    return dateKey(d);
  }
  const daysBetween = (a,b) => Math.round((dateObj(b)-dateObj(a))/86400000);
  const monday = s => shift(s, -((dateObj(s).getDay()+6)%7));
  const validDate = d => typeof d === 'string' && /^(19|20|21)\d\d-\d\d-\d\d$/.test(d) && dateKey(dateObj(d))===d;
  const time = m => pad(Math.floor(m/60)) + ':' + pad(m%60);
  const minute = s => Number(s.slice(0,2))*60 + Number(s.slice(3,5));
  const stamp = (day,m) => day + 'T' + time(m);
  const nowKey = (d = new Date()) => stamp(dateKey(d), d.getHours()*60 + d.getMinutes());
  const id = () => (globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2));
  const blank = () => ({id:id(), title:'', location:'', notes:'', start:null, end:null, duration:60, color:0, done:false});
  const blankMarker = (at = nowKey()) => ({id:id(), title:'', at, color:DEFAULT_MARKER_COLOR});
  const toPoint = (day,m) => stamp(shift(day, Math.floor(m/1440)), ((m%1440)+1440)%1440);
  const offset = (s, day) => daysBetween(day,s.slice(0,10))*1440+minute(s.slice(11));
  const duration = (a,b) => offset(b, a.slice(0,10))-minute(a.slice(11));
  // The date on the column is the date of its 06:00 boundary. Persist actual local timestamps.
  const START_MINUTE=360;
  const columnDate=(s=nowKey())=>shift(s.slice(0,10),minute(s.slice(11))<START_MINUTE?-1:0);
  const columnPoint=(day,y)=>toPoint(day,START_MINUTE+y);
  const columnOffset=(s,day=columnDate(s))=>offset(s,day)-START_MINUTE;
  const columnLabel=y=>y+START_MINUTE===1440?'24:00':time((y+START_MINUTE)%1440);
  const scrollMinute=hour=>(hour*60-START_MINUTE+1440)%1440;
  const scheduled = (task,a,b) => ({...task, start:a, end:b, duration:duration(a,b)});
  const unscheduled = task => ({...task, start:null, end:null});
  // Earlier files store only "done". A negative result must always be explicit.
  const outcome = t => t.done?'done':t.incomplete?'incomplete':'unmarked';
  const itemOutcome = (t,item) => item?.done?'done':item?.incomplete?'incomplete':t.done?'done':t.incomplete?'incomplete':'unmarked';
  const itemDone = (t,slot) => !!(slot?.items?slot.items.find(i=>i.taskId===t.id)?.done:slot?.done);
  const itemIncomplete = (t,slot) => !!(slot?.items?slot.items.find(i=>i.taskId===t.id)?.incomplete:slot?.incomplete);
  const itemMarked = (t,slot) => itemDone(t,slot)||itemIncomplete(t,slot);
  function occurrenceProgress(t,slot){
    const item=slot?.items?slot.items.find(i=>i.taskId===t.id):slot;
    if(item?.progress)return item.progress;
    if(!slot||(!t.start&&t.extendable===false&&(!slot.items||slot.items.length===1)))return t.progress||'';
    return '';
  }
  const isExtendable = (t,slots) => t.extendable===true||(t.extendable!==false&&(Array.isArray(slots)?slots.length>0:!!slots));
  function withOutcome(task,mark) {
    const next={...task,done:mark==='done'};
    if(mark==='incomplete')next.incomplete=true;
    else delete next.incomplete;
    return next;
  }
  // A date without a time includes the entire local day, even when the planner rolls over at 06:00.
  const deadlineAt = value => value?.length===10 ? toPoint(value,1440) : value;
  // All appearances of one assignment share its identity and deadline.
  // Work progress and per-occurrence completion/incomplete marks belong to a particular time slot.
  function nextSlot(t,slots=[],now=nowKey()){
    let active=null,activeMarked=null,last=null;
    for(const entry of t.start?[t,...slots]:slots){
      // Undated hours follow the same 06:00 boundary as their column, without blocking the grid.
      const s=entry.day?{...entry,start:columnPoint(entry.day,0),end:columnPoint(entry.day,1440)}:entry;
      if(s.end>now){
        if(itemMarked(t,entry)){
          if(!activeMarked||s.start<activeMarked.start)activeMarked=s;
        }else if(!active||s.start<active.start)active=s;
      }else if(!last||s.end>last.end)last=s;
    }
    return active||activeMarked||last;
  }
  function missedAt(t,now,slot=t){
    if(outcome(t)!=='unmarked')return null;
    const end=slot?.end&&slot.end<=now&&!itemMarked(t,slot)?slot.end:null, due=deadlineAt(t.deadline);
    return due&&due<=now&&(!end||due>end)?due:end;
  }
  const missed = (t,now) => !!missedAt(t,now);
  function deadlineState(t,now=nowKey()){
    if(!t.deadline)return '';
    if(outcome(t)!=='unmarked')return 'closed';
    if(deadlineAt(t.deadline)<=now)return 'late';
    const today=now.slice(0,10),day=t.deadline.slice(0,10);
    return day===today?'today':day===shift(today,1)?'tomorrow':'later';
  }
  const validStamp = s => typeof s==='string' && /^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/.test(s) && validDate(s.slice(0,10));
  function validate(data) {
    if (!data || data.version!==1 || !Array.isArray(data.tasks)) throw Error('无法识别这份备份。');
    const list=data.groups===undefined?defaultGroups():data.groups;
    if(!Array.isArray(list)||!list.length)throw Error('清单需要至少一个分组。');
    const groupIds=new Set(), names=new Set();
    const groups=list.map(g=>{
      if(!g||!Number.isSafeInteger(g.id)||g.id<0||groupIds.has(g.id)||
        typeof g.name!=='string'||!g.name.trim()||g.name.length>30||names.has(g.name.trim())||
        !Number.isInteger(g.tone)||!Object.hasOwn(groupTones,g.tone)||
        typeof g.icon!=='string'||!Object.hasOwn(groupSymbols,g.icon))throw Error('分组名称、编号或外观有误。');
      groupIds.add(g.id);names.add(g.name.trim());
      return {id:g.id,name:g.name.trim(),tone:g.tone,icon:g.icon};
    });
    const ids = new Set();
    const tasks = data.tasks.map(t => {
      if (!t || typeof t.id!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(t.id) || ids.has(t.id)
       || typeof t.title!=='string' || !t.title.trim() || t.title.length>300
       || typeof t.location!=='string' || t.location.length>300 || typeof t.notes!=='string' || t.notes.length>50000
       || !groupIds.has(t.color) || typeof t.done!=='boolean'
       || (t.starred!==undefined && typeof t.starred!=='boolean')
       || (t.extendable!==undefined && typeof t.extendable!=='boolean')
       || (t.progress!==undefined && (typeof t.progress!=='string'||t.progress.length>2000))
       || (t.deadline!=null && !validDate(t.deadline) && !validStamp(t.deadline))
       || (t.incomplete!==undefined && typeof t.incomplete!=='boolean') || (t.done && t.incomplete)
       || !Number.isInteger(t.duration) || t.duration<1 || t.duration>1440*365
       || (!(t.start===null && t.end===null) && (!validStamp(t.start) || !validStamp(t.end) || duration(t.start,t.end)!==t.duration))) {
        throw Error('事项格式或时间有误，已保留原来的数据。');
      }
      ids.add(t.id);
      return {id:t.id, title:t.title, location:t.location, notes:t.notes, start:t.start, end:t.end, duration:t.duration,
              color:t.color, done:t.done, ...(t.incomplete?{incomplete:true}:{}), ...(t.starred?{starred:true}:{}),
              ...(t.deadline?{deadline:t.deadline}:{}),...(t.progress?{progress:t.progress}:{}),
              ...(t.extendable===false||!t.start&&t.extendable===true?{extendable:t.extendable}:{})};
    });
    if(data.sessions!==undefined&&!Array.isArray(data.sessions))throw Error('弹性时段格式有误。');
    const sessionIds=new Set(), inSessions=new Set();
    const sessions=(data.sessions||[]).map(s=>{
      const dateOnly=s?.day!==undefined;
      const validRange=dateOnly?validDate(s.day)&&s.start==null&&s.end==null:
        validStamp(s?.start)&&validStamp(s.end)&&s.end>s.start&&duration(s.start,s.end)<=365*1440;
      if(!s||typeof s.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(s.id)||ids.has(s.id)||sessionIds.has(s.id)||
         typeof s.title!=='string'||s.title.length>300||!validRange||!Array.isArray(s.items))throw Error('弹性安排的名称或时间有误。');
      sessionIds.add(s.id);
      const linked=new Set();
      const items=s.items.map(item=>{
        if(!item||!ids.has(item.taskId)||linked.has(item.taskId)||
          (item.progress!==undefined&&(typeof item.progress!=='string'||item.progress.length>2000))||
          (item.done!==undefined&&typeof item.done!=='boolean')||
          (item.incomplete!==undefined&&typeof item.incomplete!=='boolean')||
          (item.done&&item.incomplete))
          throw Error('弹性安排里的事项或进度有误。');
        linked.add(item.taskId);
        inSessions.add(item.taskId);
        return {taskId:item.taskId,...(item.progress?{progress:item.progress}:{}),...(item.done?{done:true}:{}),...(item.incomplete?{incomplete:true}:{})};
      });
      const range=dateOnly?{day:s.day}:{start:s.start,end:s.end};
      return {id:s.id,title:s.title.trim(),...range,items};
    });
    for(const t of tasks){
      if(t.extendable===false&&!t.start&&!inSessions.has(t.id))delete t.extendable;
    }
    if(data.markers!==undefined&&!Array.isArray(data.markers))throw Error('时间点格式有误。');
    const markerIds=new Set();
    const markers=(data.markers||[]).map(m=>{
      const color=m?.color===undefined?DEFAULT_MARKER_COLOR:m.color;
      if(!m||typeof m.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(m.id)||ids.has(m.id)||sessionIds.has(m.id)||markerIds.has(m.id)||
         typeof m.title!=='string'||!m.title.trim()||m.title.length>300||
         !validStamp(m.at)||!validHexColor(color))throw Error('时间点名称、时刻或颜色有误。');
      markerIds.add(m.id);
      return {id:m.id,title:m.title.trim(),at:m.at,color:color.toLowerCase()};
    });
    const academic=Academic.validateCalendar(data.academicCalendar);
    return {version:1,tasks,...(sessions.length?{sessions}:{}),...(markers.length?{markers}:{}),groups,showOverdue:data.showOverdue!==false,zoom:[44,60,84].includes(data.zoom)?data.zoom:60,
      theme:['clear','paper','focus','blue'].includes(data.theme)?data.theme:DEFAULT_THEME,
      ...(data.doneStyle==='slash'?{doneStyle:'slash'}:{}),
      ...(academic?{academicCalendar:academic}:{}),
      titleSize:[16,18,20,22].includes(data.titleSize)?data.titleSize:18,
      step:[5,15,30].includes(data.step)?data.step:15, startHour:Number.isInteger(data.startHour)&&data.startHour>=0&&data.startHour<=23?data.startHour:8};
  }
  // Build only the visible slice of each multi-day event. Overlapping events share a day column.
  function layout(tasks,day) {
    const start=columnPoint(day,0), end=columnPoint(day,1440);
    const blocks = tasks.filter(t=>t.start && t.start<end && t.end>start).map(t=>({
      t, start:Math.max(0,columnOffset(t.start,day)), end:Math.min(1440,columnOffset(t.end,day))
    })).sort((a,b)=>a.start-b.start || b.end-a.end || a.t.id.localeCompare(b.t.id));
    let group=[], lanes=[], last=0;
    function closeGroup() {
      for (const b of group) b.count=lanes.length;
      lanes=[]; group=[];
    }
    for (const b of blocks) {
      if (b.start>=last) closeGroup();
      let lane=lanes.findIndex(e=>e<=b.start);
      if (lane===-1) lane=lanes.length;
      lanes[lane]=b.end;
      b.lane=lane;
      group.push(b);
      last=Math.max(last,b.end);
    }
    closeGroup();
    return blocks;
  }
  // Keep non-overlapping short cards readable and clickable without splitting them into conflict lanes.
  function placeBlocks(blocks,{scale,minHeight,compactHeight=minHeight,inset=2,gap=1}) {
    const floorMin=Math.min(minHeight,compactHeight);
    const sameTrack=(a,b)=>
      a.lane*b.count<(b.lane+1)*a.count && b.lane*a.count<(a.lane+1)*b.count;
    const placed=blocks.map(b=>({
      ...b,
      top:b.start*scale+inset,
      height:Math.max(minHeight,(b.end-b.start)*scale-inset*2),
      tight:false
    }));
    for (let i=0;i<placed.length;i++) {
      const cur=placed[i];
      let prevBottom=-Infinity;
      for (let j=0;j<i;j++) {
        const prev=placed[j];
        if (prev.end<=cur.start && sameTrack(prev,cur)) {
          prevBottom=Math.max(prevBottom,prev.top+prev.height+gap);
        }
      }
      const baseTop=cur.start*scale+inset;
      const minTop=Math.max(cur.start*scale+Math.max(0,inset-1),prevBottom);
      if (prevBottom>baseTop) {
        cur.top=prevBottom;
        cur.height=Math.max(minHeight,cur.end*scale-inset-cur.top);
      }
      let nextTop=Infinity;
      for (let k=i+1;k<placed.length;k++) {
        const next=placed[k];
        if (next.start>=cur.end && sameTrack(cur,next)) {
          nextTop=Math.min(nextTop,next.start*scale+inset);
        }
      }
      if (nextTop<Infinity && cur.top+cur.height+gap>nextTop) {
        const comfortable=nextTop-cur.top-inset;
        if (cur.top===baseTop && comfortable>=floorMin) {
          cur.height=Math.min(cur.height,comfortable);
        } else {
          cur.top=Math.min(cur.top,minTop);
          cur.height=Math.max(floorMin,Math.min(cur.height,nextTop-cur.top-gap));
        }
      }
      cur.tight=cur.height<minHeight;
    }
    return placed;
  }
  function conflicts(blocks) {
    const changes = new Map();
    for (const {start,end} of blocks) {
      changes.set(start,(changes.get(start)||0)+1);
      changes.set(end,(changes.get(end)||0)-1);
    }
    const ranges=[];
    let level=0, from;
    for(const [at,delta] of [...changes].sort((a,b)=>a[0]-b[0])) {
      if (level<2 && level+delta>=2) from=at;
      if (level>=2 && level+delta<2) ranges.push({start:from,end:at});
      level+=delta;
    }
    return ranges;
  }
  function removeGroup(plan,source,destination){
    const groups=plan.groups.filter(g=>g.id!==source);
    if(!groups.length)throw Error('请至少保留一个分组。');
    const tasks=plan.tasks.map(t=>{
      if(t.color!==source)return t;
      if(!groups.some(g=>g.id===destination))throw Error('请选择接收事项的分组。');
      return {...t,color:destination};
    });
    return {...plan,groups,tasks};
  }
  function removeTask(plan,id){
    const sessions=plan.sessions?.flatMap(s=>{
      const items=s.items.filter(i=>i.taskId!==id);
      return items.length===s.items.length?[s]:items.length?[{...s,items}]:[];
    });
    return {...plan,tasks:plan.tasks.filter(t=>t.id!==id),sessions};
  }
  function putSession(plan,session){
    const sessions=plan.sessions||[];
    return {...plan,sessions:sessions.some(s=>s.id===session.id)
      ?sessions.map(s=>s.id===session.id?session:s):[...sessions,session]};
  }
  function putMarker(plan,marker){
    const markers=plan.markers||[];
    return {...plan,markers:markers.some(m=>m.id===marker.id)
      ?markers.map(m=>m.id===marker.id?marker:m):[...markers,marker]};
  }
  function removeMarker(plan,markerId){
    const markers=(plan.markers||[]).filter(m=>m.id!==markerId);
    const next={...plan};
    if(markers.length)next.markers=markers;
    else delete next.markers;
    return next;
  }
  // Detach just one appearance. The rest of a shared block retains its time and identity.
  function detach(plan,source,taskId){
    const items=source.items.filter(i=>i.taskId!==taskId);
    return items.length?putSession(plan,{...source,items}):
      {...plan,sessions:plan.sessions.filter(s=>s.id!==source.id)};
  }
  function moveMember(plan,source,taskId,target){
    const item=source.items.find(i=>i.taskId===taskId);
    if(!item||target.items?.some(i=>i.taskId===taskId))return plan;
    const next=target.items?{...target,items:[...target.items,item]}:
      {id:source.items.length===1?source.id:id(),title:source.items.length===1?source.title:'',...target,items:[item]};
    let result=putSession(detach(plan,source,taskId),next);
    if(target.items){
      const t=result.tasks.find(x=>x.id===taskId);
      if(t&&t.extendable===false){
        const migrated=t.done?'done':t.incomplete?'incomplete':null;
        const clean={...withOutcome(t,migrated?'unmarked':outcome(t))};
        delete clean.extendable;
        result={...result,tasks:result.tasks.map(x=>x.id===taskId?clean:x)};
        if(migrated){
          result=putSession(result,{...next,items:next.items.map(i=>i.taskId===taskId?{...i,[migrated]:true}:i)});
        }
      }
    }
    return result;
  }
  function cancelPlacement(plan,source,taskId){
    // A legacy task may also have a separate ordinary time on the grid.
    if(!source)return {...plan,tasks:plan.tasks.map(t=>t.id===taskId?unscheduled(t):t)};
    const result=taskId?detach(plan,source,taskId):
      {...plan,sessions:plan.sessions.filter(s=>s.id!==source.id)};
    const removed=new Set(taskId?[taskId]:source.items.map(i=>i.taskId));
    for(const s of result.sessions)for(const i of s.items)removed.delete(i.taskId);
    // When the last extendable time is cancelled, remember the choice for the next sidebar drop.
    // An ordinary date-only task returns to the inbox as a normal unscheduled task.
    return {...result,tasks:plan.tasks.map(t=>{
      if(!removed.has(t.id)||t.start)return t;
      if(t.extendable===false){const {extendable,...rest}=t;return rest;}
      return {...t,extendable:true};
    })};
  }
  function materializeInheritedOutcome(plan,taskId,excludeSessionId,inherited,skipFixed=false){
    if(inherited==='unmarked')return plan;
    const task=plan.tasks.find(t=>t.id===taskId);
    let nextPlan=plan;
    if(task?.start&&!skipFixed){
      const migrated={id:id(),title:'',start:task.start,end:task.end,
        items:[{taskId,...(task.progress?{progress:task.progress}:{}),[inherited]:true}]};
      const clean=withOutcome(unscheduled({...task,progress:undefined,extendable:undefined}),'unmarked');
      nextPlan=putSession({...nextPlan,tasks:nextPlan.tasks.map(t=>t.id===taskId?clean:t)},migrated);
    }else if(task){
      nextPlan={...nextPlan,tasks:nextPlan.tasks.map(t=>t.id===taskId?withOutcome(t,'unmarked'):t)};
    }
    if(nextPlan.sessions?.length){
      nextPlan={...nextPlan,sessions:nextPlan.sessions.map(s=>{
        if(s.id===excludeSessionId||!s.items.some(i=>i.taskId===taskId))return s;
        return {...s,items:s.items.map(i=>{
          if(i.taskId!==taskId||i.done||i.incomplete)return i;
          return {...i,[inherited]:true};
        })};
      })};
    }
    return nextPlan;
  }
  function setTaskOutcome(plan,taskId,mark){
    const task=plan.tasks.find(t=>t.id===taskId);
    if(!task)return plan;
    return {...plan,tasks:plan.tasks.map(t=>t.id===taskId?withOutcome(t,mark):t)};
  }
  function setOccurrenceOutcome(plan,source,taskId,mark){
    const task=plan.tasks.find(t=>t.id===taskId);
    if(!task)return plan;
    if(!source){
      const taskSessions=(plan.sessions||[]).filter(s=>s.items.some(i=>i.taskId===taskId));
      if((mark==='done'||mark==='incomplete')&&task.start&&(isExtendable(task,taskSessions)||taskSessions.length>0)){
        const migrated={id:id(),title:'',start:task.start,end:task.end,
          items:[{taskId,...(task.progress?{progress:task.progress}:{}),[mark]:true}]};
        const clean=withOutcome(unscheduled({...task,progress:undefined,extendable:undefined}),'unmarked');
        return putSession({...plan,tasks:plan.tasks.map(t=>t.id===taskId?clean:t)},migrated);
      }
      return {...plan,tasks:plan.tasks.map(t=>t.id===taskId?withOutcome(t,mark):t)};
    }
    if(!source.items.some(i=>i.taskId===taskId))return plan;
    const ordinary=task.extendable===false&&!task.start&&source.items.length===1&&
      !(plan.sessions||[]).some(s=>s.id!==source.id&&s.items.some(i=>i.taskId===taskId));
    if(ordinary){
      const updated=putSession(plan,{...source,items:source.items.map(i=>{
        if(i.taskId!==taskId)return i;
        const {done,incomplete,...rest}=i;
        return rest;
      })});
      return {...updated,tasks:updated.tasks.map(t=>t.id===taskId?withOutcome(t,mark):t)};
    }
    const inherited=outcome(task);
    if(inherited!=='unmarked'&&inherited===mark){
      return putSession(plan,{...source,items:source.items.map(i=>{
        if(i.taskId!==taskId)return i;
        const {done,incomplete,...rest}=i;
        if(inherited==='done')return i.done||i.incomplete?{...rest,done:true}:rest;
        return i.incomplete?{...rest,incomplete:true}:rest;
      })});
    }
    let nextPlan=inherited!=='unmarked'?materializeInheritedOutcome(plan,taskId,source.id,inherited):plan;
    const targetSession=(nextPlan.sessions||[]).find(s=>s.id===source.id);
    return putSession(nextPlan,{...targetSession,items:targetSession.items.map(i=>{
      if(i.taskId!==taskId)return i;
      const {done,incomplete,...rest}=i;
      return mark==='done'?{...rest,done:true}:mark==='incomplete'?{...rest,incomplete:true}:rest;
    })});
  }
  // Edit just this occurrence, keeping the other dates and the rest of a shared list intact.
  function arrangeTask(plan,task,source,range,extend,progress='',occurrenceMark){
    const prevTask=plan.tasks.find(x=>x.id===task.id);
    const wasOrdinary=task.extendable===false;
    const link=!!range&&extend;
    const plainDay=!!range&&!extend&&!!range.day;
    const prevItem=source?.items.find(i=>i.taskId===task.id);
    const otherSessions=(plan.sessions||[]).filter(s=>s.id!==source?.id&&s.items.some(i=>i.taskId===task.id));
    const hasOtherFixed=!!source&&!!prevTask?.start;
    const hasOthers=otherSessions.length>0||hasOtherFixed;
    const isOrdinarySingle=wasOrdinary&&!hasOthers&&(!source||source.items.length===1);
    const explicitOcc=occurrenceMark===true?'incomplete':occurrenceMark===false?'unmarked':
      (occurrenceMark==='done'||occurrenceMark==='incomplete'||occurrenceMark==='unmarked')?occurrenceMark:undefined;
    const keepWholeDone=link&&!!prevTask?.done&&((!!source&&!isOrdinarySingle)||(!source&&otherSessions.length>0))&&
      (explicitOcc===undefined||explicitOcc==='done'||(explicitOcc==='incomplete'&&!!prevItem?.incomplete));
    const reopenWhole=link&&!!prevTask?.done&&((!!source&&!isOrdinarySingle)||(!source&&otherSessions.length>0))&&!keepWholeDone;
    let occOutcome='unmarked';
    if(link){
      if(keepWholeDone){
        if(explicitOcc==='done'){
          if(prevItem?.done||prevItem?.incomplete)occOutcome='done';
        }else{
          if(prevItem?.incomplete)occOutcome='incomplete';
          else if(prevItem?.done)occOutcome='done';
        }
      }else if(explicitOcc!==undefined)occOutcome=explicitOcc;
      else if(prevItem?.done)occOutcome='done';
      else if(prevItem?.incomplete)occOutcome='incomplete';
      else if(!task.done&&task.incomplete)occOutcome='incomplete';
      else if(task.done&&(!source||isOrdinarySingle))occOutcome='done';
    }
    const nonLinkMark=explicitOcc!==undefined?explicitOcc:outcome(task);
    const keepClosedOnNonLink=!link&&!!range&&!!prevTask?.done&&hasOthers&&
      (nonLinkMark==='done'||(nonLinkMark==='incomplete'&&!!prevItem?.incomplete));
    const reopenOnNonLink=!link&&!!range&&!!prevTask?.done&&hasOthers&&!keepClosedOnNonLink;
    const preserveExplicitClosed=keepClosedOnNonLink&&(!!prevItem?.done||!!prevItem?.incomplete);
    const preserveOccOnMulti=!link&&!!range&&hasOthers&&
      (preserveExplicitClosed||((!prevTask?.done||reopenOnNonLink)&&(nonLinkMark==='done'||nonLinkMark==='incomplete')));
    const occFlag=link?occOutcome:(preserveOccOnMulti?nonLinkMark:'unmarked');
    const item={taskId:task.id,progress:progress.trim(),
      ...(occFlag==='done'?{done:true}:{}),
      ...(occFlag==='incomplete'?{incomplete:true}:{})};
    const keepGroup=source&&(link||plainDay||preserveOccOnMulti)&&(source.items.length===1||
      (link&&source.day===range.day&&source.start===range.start&&source.end===range.end));
    let result=plan;
    const fixedMigrated=(reopenWhole||reopenOnNonLink)&&hasOtherFixed;
    if(reopenWhole||reopenOnNonLink)result=materializeInheritedOutcome(result,task.id,source?.id,'done',!source);
    if(source&&!keepGroup)result=detach(result,source,task.id);
    if(link){
      const curSource=keepGroup?(result.sessions||[]).find(s=>s.id===source.id)||source:null;
      const next=keepGroup?{id:curSource.id,title:curSource.title,...range,
        items:curSource.items.map(i=>i.taskId===task.id?item:i)}:
        {id:id(),title:'',...range,items:[item]};
      result=putSession(result,next);
      if(keepWholeDone){
        task=withOutcome(task,'done');
      }else if(task.done||task.incomplete){
        task=withOutcome(task,'unmarked');
      }
      if(!source||reopenWhole)task=unscheduled({...task,progress:undefined,extendable:undefined});
      else if(task.extendable===false)task={...task,progress:undefined,extendable:undefined};
      if(!range.day&&!task.start)task={...task,duration:duration(range.start,range.end)};
    }else if(preserveOccOnMulti){
      if(hasOtherFixed&&!fixedMigrated){
        result=putSession(result,{id:id(),title:'',start:prevTask.start,end:prevTask.end,
          items:[{taskId:task.id,...(prevTask.progress?{progress:prevTask.progress}:{})}]});
      }
      const curSource=keepGroup?(result.sessions||[]).find(s=>s.id===source.id)||source:null;
      const next=keepGroup?{id:curSource.id,title:curSource.title,...range,items:[item]}:
        {id:id(),title:'',...range,items:[item]};
      result=putSession(result,next);
      task=withOutcome(unscheduled({...task,progress:undefined,extendable:false}),preserveExplicitClosed?'done':'unmarked');
      if(!range.day)task={...task,duration:duration(range.start,range.end)};
    }else if(plainDay){
      if(source&&task.start&&!fixedMigrated){
        result=putSession(result,{id:id(),title:'',start:task.start,end:task.end,
          items:[{taskId:task.id,...(task.progress?{progress:task.progress}:{})}]});
      }
      const dayItem={taskId:task.id};
      const next=keepGroup?{id:source.id,title:source.title,day:range.day,items:[dayItem]}:
        {id:id(),title:'',day:range.day,items:[dayItem]};
      result=putSession(result,next);
      task=unscheduled({...task,progress:item.progress||undefined,extendable:false});
    }else if(range){
      if(source&&task.start&&!fixedMigrated&&(task.start!==range.start||task.end!==range.end)){
        // Imported plans may already have a separate fixed occurrence. Preserve its time.
        result=putSession(result,{id:id(),title:'',start:task.start,end:task.end,
          items:[{taskId:task.id,...(task.progress?{progress:task.progress}:{})}]});
      }
      task=scheduled({...task,progress:item.progress,extendable:undefined},range.start,range.end);
      // Older versions sometimes stored a sidebar drop as a fixed time too.
      // Only an explicit switch back to ordinary scheduling should disable further drops.
      if((source||wasOrdinary)&&result.sessions?.some(s=>s.items.some(i=>i.taskId===task.id)))task.extendable=false;
    }else if(!source||!task.start){
      if(source&&!isOrdinarySingle)task=withOutcome(task,prevTask?outcome(prevTask):'unmarked');
      task=unscheduled({...task,progress:item.progress,...(source&&isOrdinarySingle?{extendable:undefined}:{})});
      if(source&&!wasOrdinary&&!result.sessions?.some(s=>s.items.some(i=>i.taskId===task.id)))task.extendable=true;
    }else if(source&&!isOrdinarySingle){
      task=withOutcome(task,prevTask?outcome(prevTask):'unmarked');
    }
    const tasks=result.tasks.some(t=>t.id===task.id)?result.tasks.map(t=>t.id===task.id?task:t):[task,...result.tasks];
    return {...result,tasks};
  }
  function initial() {
    return {version:1,tasks:[],groups:defaultGroups(),showOverdue:true,zoom:60,theme:DEFAULT_THEME,titleSize:18,step:15,startHour:8};
  }
  return {dateKey,dateObj,shift,daysBetween,monday,validDate,time,minute,stamp,nowKey,id,blank,blankMarker,toPoint,offset,duration,scheduled,unscheduled,missed,validate,layout,placeBlocks,conflicts,initial,
    START_MINUTE,columnDate,columnPoint,columnOffset,columnLabel,scrollMinute,outcome,itemOutcome,itemDone,itemIncomplete,itemMarked,occurrenceProgress,isExtendable,withOutcome,setTaskOutcome,setOccurrenceOutcome,deadlineAt,deadlineState,missedAt,doneStyle,academicCalendar,groupTones,groupSymbols,removeGroup,
    DEFAULT_MARKER_COLOR,markerColors,validHexColor,putMarker,removeMarker,
    nextSlot,putSession,removeTask,arrangeTask,moveMember,cancelPlacement};
})();
if (typeof module==='object') module.exports=Planner;
