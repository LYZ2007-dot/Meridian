'use strict';
// Local calendar dates are represented as ISO dates. Minutes are wall-clock minutes, not elapsed UTC.
const Planner = (() => {
  const Academic = typeof AcademicWeeks==='object'?AcademicWeeks:(typeof require==='function'?require('./academic-weeks.js'):null);
  const Memo=typeof module==='object'?require('./memo-utils'):MemoUtils;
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
  const outcome = t => t?.done?'done':t?.incomplete?'incomplete':'unmarked';
  const itemOutcome = (t,item) => item?.done||item?.incomplete?outcome(item):outcome(t);
  const sessionItem = (s,taskId) => s?.items?.find(i=>i.taskId===taskId);
  const slotItem = (t,slot) => slot?.items?sessionItem(slot,t.id):slot;
  const itemDone = (t,slot) => !!slotItem(t,slot)?.done;
  const itemIncomplete = (t,slot) => !!slotItem(t,slot)?.incomplete;
  const itemMarked = (t,slot) => outcome(slotItem(t,slot))!=='unmarked';
  const effectiveOutcome = (t,slot) => itemOutcome(t,slotItem(t,slot));
  // Slots are the sessions for this task only. A fixed time is a separate
  // placement even when a legacy plan also has sessions for the same task.
  const sessionsFor = (plan,taskId) => (plan.sessions||[]).filter(s=>sessionItem(s,taskId));
  const placements = (t,slots=[]) => t.start?[t,...slots]:slots.slice();
  const isPlainSession = (t,s) => t?.extendable===false&&s?.items.length===1;
  const isOrdinarySingle = (t,slots) => slots.length
    ? !t.start&&slots.length===1&&isPlainSession(t,slots[0])
    : t.extendable!==true;
  const sameRange = (a,b) => a.day===b.day&&a.start===b.start&&a.end===b.end;
  const slotStart = s => s.day?columnPoint(s.day,0):s.start;
  const byStart = (a,b) => slotStart(a).localeCompare(slotStart(b));
  const scheduledBlocks = plan => [...plan.tasks.filter(t=>t.start),...(plan.sessions||[])];
  const hasPlacement = (t,slots) => !!t.start||slots.length>0;
  const hasHistory = (t,slots) => slots.length>0&&(!!t.start||slots.length>1||t.extendable!==false);
  const hasLinkedSessions = (t,slots) => slots.length>0&&t.extendable!==false;
  const canContinue = (t,slots) => outcome(t)==='unmarked'&&hasLinkedSessions(t,slots);
  const ordinaryDay = (t,slots) => slots[0]?.day&&isOrdinarySingle(t,slots)?slots[0]:null;
  function isContinuation(t,s,slots){
    if(!s||t.extendable===false)return false;
    const at=slotStart(s);
    return !!(t.start&&t.start<at)||slots.some(other=>slotStart(other)<at);
  }
  // UI histories are chronological. Sync and MCP retain file order for ties
  // and for selecting the original occurrence.
  function indexSessions(plan,{chronological=false,index=new Map(),project=s=>s}={}){
    index.clear();
    for(const t of plan.tasks)index.set(t.id,[]);
    const slots=plan.sessions||[];
    for(const s of chronological?slots.slice().sort(byStart):slots){
      for(const i of s.items)index.get(i.taskId).push(project(s,i));
    }
    return index;
  }
  function occurrenceProgress(t,slot){
    const item=slotItem(t,slot);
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
  // Items omit false flags. An absent flag can still inherit the task result.
  function withItemOutcome({done,incomplete,...item},mark){
    return mark==='done'||mark==='incomplete'?{...item,[mark]:true}:item;
  }
  const staysClosed = (task,mark,item) => !!task?.done&&
    (mark==='done'||(mark==='incomplete'&&!!item?.incomplete));
  function explicitMark(mark,item,closed){
    return closed&&mark==='done'&&outcome(item)==='unmarked'?'unmarked':mark;
  }
  // A date without a time includes the entire local day, even when the planner rolls over at 06:00.
  const deadlineAt = value => value?.length===10 ? toPoint(value,1440) : value;
  // All appearances of one assignment share its identity and deadline.
  // Work progress and per-occurrence completion/incomplete marks belong to a particular time slot.
  function nextSlot(t,slots=[],now=nowKey()){
    let active=null,activeMarked=null,last=null;
    for(const entry of placements(t,slots)){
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
  const MAX_SYNC_BYTES=2097152;
  function wire(plan){
    const out={...plan};
    if(Array.isArray(out.monthlyGoals)&&out.monthlyGoals.length===0)delete out.monthlyGoals;
    if(Array.isArray(out.memos)&&out.memos.length===0)delete out.memos;
    return out;
  }
  const serialize=(plan,space=0)=>JSON.stringify(wire(plan),null,space);
  const planBytes=plan=>new TextEncoder().encode(serialize(plan)).byteLength;
  const perspectives=['comfort','meaning','question','small_step','review','custom'];
  const goalKeys=['month','title','groupId','notes','progress','done'];
  const memoKeys=['body','pinned','archived','refs'];
  const noteKeys=['text','source','perspective'];
  const meta=['id','createdAt','updatedAt'];
  function ensure(ok,message='月计划或随心记格式有误，请检查内容。'){
    if(!ok)throw Error(message);
  }
  function keys(row,allowed,required=[]){
    ensure(row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).length&&
      Object.keys(row).every(k=>allowed.includes(k)&&row[k]!==undefined)&&required.every(k=>Object.hasOwn(row,k)),
      '请提供正确的字段。');
  }
  function content(s,limit,required=false,single=false){
    ensure(typeof s==='string'&&s.length<=limit&&!/[\0\p{Cs}]/u.test(s)&&(!required||s.trim())&&
      (!single||!/[\r\n\u2028\u2029]/.test(s)),'文字为空、过长或含无效字符。');
    return single?s.trim():s.replace(/\r\n?/g,'\n');
  }
  function instant(value){
    ensure(typeof value==='string'&&/^(19|20|21)\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&
      Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,'记录时间格式有误。');
    return value;
  }
  const later=(now,old)=>instant(now)>old?now:old;
  function array(rows,max){
    ensure(Array.isArray(rows)&&rows.length<=max,'列表格式有误或记录数量超限。');
    return Array.from(rows);
  }
  function collections({monthlyGoals=[],memos=[]},used,groups){
    function claim(key){
      ensure(typeof key==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(key)&&!used.has(key),'记录编号重复或格式有误。');
      used.add(key);
    }
    function metadata(row){
      claim(row.id);
      ensure(instant(row.createdAt)<=instant(row.updatedAt));
    }
    const goals=array(monthlyGoals,5000).map(g=>{
      const fields=[...goalKeys,'doneAt',...meta];
      keys(g,fields,fields);
      metadata(g);
      const {id,month,groupId,done,doneAt,createdAt,updatedAt}=g;
      ensure(typeof month==='string'&&validDate(month+'-01'),'请填写正确的月份。');
      ensure(groups.has(groupId),'请选择已有分组。');
      ensure(typeof done==='boolean'&&(done?createdAt<=instant(doneAt)&&doneAt<=updatedAt:doneAt===null));
      return {id,month,title:content(g.title,300,true,true),groupId,notes:content(g.notes,20000),
        progress:content(g.progress,2000),done,doneAt,createdAt,updatedAt};
    });
    const cards=array(memos,10000),memoIds=new Set(cards.map(m=>m?.id));
    return {monthlyGoals:goals,memos:cards.map(m=>{
      const fields=[...memoKeys,'annotations',...meta];
      keys(m,[...fields,'tags'],fields);
      metadata(m);
      const {id,pinned,archived,createdAt,updatedAt}=m;
      ensure(typeof pinned==='boolean'&&typeof archived==='boolean');
      const body=content(m.body,20000,true),tags=Memo.parseTags(body);
      if(Object.hasOwn(m,'tags'))ensure(array(m.tags,64).length===tags.length&&
        tags.every((t,i)=>t===m.tags[i]),'随心记标签与正文不符。');
      const refs=array(m.refs,32);
      ensure(refs.every((r,i)=>r!==id&&memoIds.has(r)&&(!i||r>refs[i-1])),'引用须指向其他已有随心记，按编号排序且不重复。');
      const annotations=array(m.annotations,100).map(a=>{
        keys(a,['id',...noteKeys,'createdAt'],['id','source','text','createdAt']);
        claim(a.id);
        ensure(instant(a.createdAt)>=createdAt&&a.createdAt<=updatedAt);
        ensure(a.source==='user'?!Object.hasOwn(a,'perspective'):
          a.source==='ai'&&Object.hasOwn(a,'perspective')&&perspectives.includes(a.perspective),'请核对批注来源与视角。');
        return {id:a.id,text:content(a.text,10000,true),source:a.source,
          ...(a.source==='ai'?{perspective:a.perspective}:{}),createdAt:a.createdAt};
      });
      return {id,body,tags,pinned,archived,annotations,refs,createdAt,updatedAt};
    })};
  }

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
      step:[5,15,30].includes(data.step)?data.step:15, startHour:Number.isInteger(data.startHour)&&data.startHour>=0&&data.startHour<=23?data.startHour:8,
      ...collections(data,new Set([...ids,...sessionIds,...markerIds]),groupIds)};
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
  const utcNow=()=>new Date().toISOString();
  function lookup(list,key){
    const row=list.find(r=>r.id===key);
    ensure(row,'找不到记录，请重新查询。');
    return row;
  }
  function saveRecord(plan,collection,row,previous){
    const rows=plan[collection];
    const next=validate({...plan,[collection]:previous?rows.map(r=>r===previous?row:r):[...rows,row]});
    return {plan:next,[collection==='memos'?'memo':'goal']:lookup(next[collection],row.id)};
  }
  function createMonthlyGoal(plan,input,now=utcNow()){
    keys(input,goalKeys,['month','title']);
    return saveRecord(plan,'monthlyGoals',{id:id(),groupId:plan.groups[0].id,notes:'',progress:'',done:false,
      ...input,doneAt:input.done?now:null,createdAt:now,updatedAt:now});
  }
  function updateMonthlyGoal(plan,goalId,patch,now=utcNow()){
    keys(patch,goalKeys);
    const old=lookup(plan.monthlyGoals,goalId),at=later(now,old.updatedAt);
    const g={...old,...patch};
    g.title=content(g.title,300,true,true);
    g.notes=content(g.notes,20000);
    g.progress=content(g.progress,2000);
    if(g.done!==old.done)g.doneAt=g.done?at:null;
    if(goalKeys.some(k=>g[k]!==old[k]))g.updatedAt=at;
    return saveRecord(plan,'monthlyGoals',g,old);
  }
  function removeMonthlyGoal(plan,goalId){
    lookup(plan.monthlyGoals,goalId);
    return validate({...plan,monthlyGoals:plan.monthlyGoals.filter(g=>g.id!==goalId)});
  }
  function sortedRefs(refs){
    const list=array(refs,32);
    ensure(list.every(r=>typeof r==='string'));
    return list.sort();
  }
  function createMemo(plan,input,now=utcNow()){
    keys(input,memoKeys,['body']);
    const m={id:id(),pinned:false,archived:false,refs:[],annotations:[],...input,createdAt:now,updatedAt:now};
    m.refs=sortedRefs(m.refs);
    return saveRecord(plan,'memos',m);
  }
  function updateMemo(plan,memoId,patch,now=utcNow()){
    keys(patch,memoKeys);
    const old=lookup(plan.memos,memoId),at=later(now,old.updatedAt);
    const m={...old,...patch};
    m.body=content(m.body,20000,true);
    delete m.tags; // Recompute from the normalized body in validate().
    m.refs=sortedRefs(m.refs);
    if(m.body!==old.body||m.pinned!==old.pinned||m.archived!==old.archived||
       JSON.stringify(m.refs)!==JSON.stringify(old.refs))m.updatedAt=at;
    return saveRecord(plan,'memos',m,old);
  }
  function addMemoAnnotation(plan,memoId,input,now=utcNow()){
    keys(input,noteKeys,['text','source']);
    const old=lookup(plan.memos,memoId),at=later(now,old.updatedAt);
    const note={id:id(),...input,createdAt:at};
    const saved=saveRecord(plan,'memos',{...old,annotations:[...old.annotations,note],updatedAt:at},old);
    return {...saved,annotation:lookup(saved.memo.annotations,note.id)};
  }
  function removeMemo(plan,memoId,now=utcNow()){
    instant(now);
    lookup(plan.memos,memoId);
    return validate({...plan,memos:plan.memos.filter(m=>m.id!==memoId).map(m=>m.refs.includes(memoId)?
      {...m,refs:m.refs.filter(r=>r!==memoId),updatedAt:later(now,m.updatedAt)}:m)});
  }
  function copyMemo(plan,memoId,groupId=plan.groups[0].id){
    const {body}=lookup(plan.memos,memoId);
    const line=body.split(/[\n\u2028\u2029]/).find(s=>s.trim()).trim();
    const title=line.slice(0,300).replace(/[\uD800-\uDBFF]$/,'').trimEnd();
    return {title,notes:body,groupId};
  }
  function makeMonthlyGoal(plan,memoId,month,groupId,now=utcNow()){
    return createMonthlyGoal(plan,{month,...copyMemo(plan,memoId,groupId)},now);
  }
  function makeTask(plan,source,when,groupId){
    keys(source,['memoId','goalId']);
    ensure(Object.keys(source).length===1);
    if(when!==null){
      keys(when,['day','start','end']);
      ensure(Object.hasOwn(when,'day')?Object.keys(when).length===1&&validDate(when.day):
        validStamp(when.start)&&validStamp(when.end)&&when.start<when.end&&duration(when.start,when.end)<=525600,
        '请填写正确的安排日期或时段。');
    }
    const copy=Object.hasOwn(source,'memoId')?copyMemo(plan,source.memoId):lookup(plan.monthlyGoals,source.goalId);
    const task={...blank(),title:copy.title,notes:copy.notes,color:groupId===undefined?copy.groupId:groupId};
    ensure(!plan.tasks.some(t=>t.id===task.id),'事项编号重复。');
    const next=validate(arrangeTask(plan,task,null,when,false,''));
    return {plan:next,task:lookup(next.tasks,task.id)};
  }
  function removeGroup(plan,source,destination,now=utcNow()){
    instant(now);
    lookup(plan.groups,source);
    const groups=plan.groups.filter(g=>g.id!==source);
    if(!groups.length)throw Error('请至少保留一个分组。');
    const tasks=plan.tasks.map(t=>{
      if(t.color!==source)return t;
      if(!groups.some(g=>g.id===destination))throw Error('请选择接收事项的分组。');
      return {...t,color:destination};
    });
    const monthlyGoals=(plan.monthlyGoals||[]).map(g=>{
      if(g.groupId!==source)return g;
      ensure(groups.some(group=>group.id===destination),'请选择接收月计划的分组。');
      return {...g,groupId:destination,updatedAt:later(now,g.updatedAt)};
    });
    return {...plan,groups,tasks,monthlyGoals};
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
  const replaceTask = (plan,task) => ({...plan,tasks:plan.tasks.map(t=>t.id===task.id?task:t)});
  // Ordinary day-only placements may store the sole item's note on its owner.
  function plainProgressSlot(plan,task){
    if(!task?.progress||task.start||task.extendable!==false)return;
    const slots=sessionsFor(plan,task.id);
    if(slots.length===1&&isPlainSession(task,slots[0])&&!slots[0].items[0].progress)return slots[0];
  }
  function restoreProgress(plan,task,slot){
    return putSession(plan,{...slot,items:[{...slot.items[0],progress:task.progress}]});
  }
  function moveMember(plan,source,taskId,target){
    let item=sessionItem(source,taskId);
    if(!item||sessionItem(target,taskId))return plan;
    const task=plan.tasks.find(t=>t.id===taskId);
    if(target.items&&task?.extendable===false){
      const {extendable,...rest}=task;
      if(plainProgressSlot(plan,task)?.id===source.id){
        item={...item,progress:task.progress};
        delete rest.progress;
      }
      plan=replaceTask(plan,withOutcome(rest,'unmarked'));
      if(outcome(task)!=='unmarked')item=withItemOutcome(item,outcome(task));
    }
    const solo=source.items.length===1;
    const next=target.items?{...target,items:[...target.items,item]}:
      {id:solo?source.id:id(),title:solo?source.title:'',...target,items:[item]};
    return putSession(detach(plan,source,taskId),next);
  }
  // Only the last cancellation changes the default for the next sidebar drop.
  function rememberDetached(plan,removed,fromGroup=false){
    for(const s of plan.sessions)for(const i of s.items)removed.delete(i.taskId);
    if(!removed.size)return plan;
    return {...plan,tasks:plan.tasks.map(t=>{
      if(!removed.has(t.id)||t.start)return t;
      if(!fromGroup&&t.extendable===false){const {extendable,...rest}=t;return rest;}
      return {...t,extendable:true};
    })};
  }
  function cancelPlacement(plan,source,taskId){
    if(!source)return {...plan,tasks:plan.tasks.map(t=>t.id===taskId?unscheduled(t):t)};
    const result=taskId?detach(plan,source,taskId):
      {...plan,sessions:plan.sessions.filter(s=>s.id!==source.id)};
    return rememberDetached(result,new Set(taskId?[taskId]:source.items.map(i=>i.taskId)));
  }
  const withoutFixed = task => unscheduled({...task,progress:undefined,extendable:undefined});
  const fixedItem = (task,mark) => withItemOutcome({
    taskId:task.id,...(task.progress?{progress:task.progress}:{})
  },mark);
  function migrateFixed(plan,task,mark){
    return putSession(plan,{id:id(),title:'',start:task.start,end:task.end,items:[fixedItem(task,mark)]});
  }
  // Expand inherited marks only on untouched rows. The caller decides once
  // whether the fixed slot is being edited, retained or moved into history.
  function expandInherited(sessions,ownerFor,excludeId){
    return sessions?.map(s=>{
      if(s.id===excludeId)return s;
      let changed=false;
      const items=s.items.map(i=>{
        if(outcome(i)!=='unmarked')return i;
        const mark=outcome(ownerFor(i.taskId));
        if(mark==='unmarked')return i;
        changed=true;
        return withItemOutcome(i,mark);
      });
      return changed?{...s,items}:s;
    });
  }
  function materializeInheritedOutcome(plan,task,source){
    const sessions=expandInherited(plan.sessions,id=>id===task.id?task:null,source?.id);
    return {...plan,sessions};
  }
  function setTaskOutcome(plan,taskId,mark){
    const task=plan.tasks.find(t=>t.id===taskId);
    return task?replaceTask(plan,withOutcome(task,mark)):plan;
  }
  function setOccurrenceOutcome(plan,source,taskId,mark){
    const task=plan.tasks.find(t=>t.id===taskId);
    if(!task)return plan;
    const slots=sessionsFor(plan,taskId);
    const ordinary=isOrdinarySingle(task,slots);
    if(!source){
      if(!task.start||ordinary||mark==='unmarked')return replaceTask(plan,withOutcome(task,mark));
      return replaceTask(migrateFixed(plan,task,mark),withOutcome(withoutFixed(task),'unmarked'));
    }
    const item=sessionItem(source,taskId);
    if(!item)return plan;
    const inherited=outcome(task);
    if(ordinary){
      plan=replaceTask(plan,withOutcome(task,mark));
      mark='unmarked';
    }else if(inherited!=='unmarked'&&mark===inherited){
      // Repeating an inherited mark must not pin it after a whole-task reopen.
      if(!item.incomplete&&!(item.done&&mark==='done'))mark='unmarked';
    }else if(inherited!=='unmarked'){
      plan=materializeInheritedOutcome(plan,task,source);
      if(task.start)plan=migrateFixed(plan,task,inherited);
      plan=replaceTask(plan,withOutcome(task.start?withoutFixed(task):task,'unmarked'));
    }
    return putSession(plan,{...source,items:source.items.map(i=>i===item?withItemOutcome(i,mark):i)});
  }
  function requestedMark(mark){
    if(typeof mark==='boolean')return mark?'incomplete':'unmarked';
    if(['done','incomplete','unmarked'].includes(mark))return mark;
  }
  function linkedMark(task,item,requested,closed,ordinary){
    if(closed)return explicitMark(requested??outcome(item),item,true);
    if(requested!==undefined)return requested;
    if(outcome(item)!=='unmarked')return outcome(item);
    return task.done&&item&&!ordinary?'unmarked':outcome(task);
  }
  // Reuse a solo session's identity. A member stays in a shared session only
  // when the time is unchanged and the edit keeps the shared arrangement.
  function writePlacement(plan,source,range,item,linked){
    const keep=source&&(source.items.length===1||linked&&sameRange(source,range));
    if(!keep){
      if(source)plan=detach(plan,source,item.taskId);
      return putSession(plan,{id:id(),title:'',...range,items:[item]});
    }
    return putSession(plan,{id:source.id,title:source.title,...range,
      items:source.items.map(i=>i.taskId===item.taskId?item:i)});
  }
  // A partial schedule update carries the existing item mark. Editors pass
  // their own selection instead, including an intentional uncheck.
  function rearrangePlacement(plan,task,source,range,extend,progress){
    return editPlacement(plan,task,source,range,{extend,progress,keepMark:true});
  }
  function arrangeTask(plan,task,source,range,extend,progress,occurrenceMark){
    return editPlacement(plan,task,source,range,{extend,progress,occurrenceMark});
  }
  function editPlacement(plan,task,source,range,{extend,progress='',occurrenceMark,keepMark}){
    const previous=plan.tasks.find(t=>t.id===task.id);
    const slots=sessionsFor(plan,task.id);
    const ordinary=isOrdinarySingle(task,slots);
    const others=slots.some(s=>s.id!==source?.id)||!!(source&&previous?.start);
    const note=progress.trim();
    function save(next){
      return previous?replaceTask(plan,next):{...plan,tasks:[next,...plan.tasks]};
    }
    if(!range){
      if(source){
        plan=detach(plan,source,task.id);
        if(!ordinary)task=withOutcome(task,outcome(previous));
        if(task.start)return save(task);
        if(ordinary)task={...task,extendable:undefined};
        else if(task.extendable!==false&&!others)task={...task,extendable:true};
      }
      return save(unscheduled({...task,progress:note}));
    }

    const prior=sessionItem(source,task.id);
    if(keepMark&&!extend&&outcome(prior)!=='unmarked'){
      if(others)occurrenceMark=outcome(prior);
      else if(!task.done)task=withOutcome(task,outcome(prior));
    }
    const requested=requestedMark(occurrenceMark);
    const selected=extend?requested:requested??outcome(task);
    const wasClosed=previous?.done&&(others||extend&&source&&!ordinary);
    const closed=wasClosed&&(selected===undefined||staysClosed(previous,selected,prior));
    const reopen=wasClosed&&!closed;
    const mark=extend?linkedMark(task,prior,requested,closed,ordinary):explicitMark(selected,prior,closed);
    // A marked occurrence with siblings needs its own row even after the
    // user turns off extension. Otherwise its mark would close every sibling.
    const perItem=extend||others&&mark!=='unmarked';
    if(reopen)plan=materializeInheritedOutcome(plan,previous,source);
    if(source&&previous?.start&&(reopen||!extend&&(perItem||!sameRange(previous,range)))){
      plan=migrateFixed(plan,previous,reopen?'done':'unmarked');
    }

    if(perItem){
      const item=withItemOutcome({taskId:task.id,progress:note},mark);
      plan=writePlacement(plan,source,range,item,extend);
      task=withOutcome(task,closed?'done':'unmarked');
      if(!extend||!source||reopen)task=withoutFixed(task);
      else if(task.extendable===false)task={...task,progress:undefined,extendable:undefined};
      if(!extend)task.extendable=false;
      if(!range.day&&!task.start)task.duration=duration(range.start,range.end);
    }else if(range.day){
      plan=writePlacement(plan,source,range,{taskId:task.id},false);
      task=unscheduled({...task,progress:note||undefined,extendable:false});
    }else{
      if(source)plan=detach(plan,source,task.id);
      const disable=(source||task.extendable===false)&&sessionsFor(plan,task.id).length>0;
      task=scheduled({...task,progress:note,extendable:disable?false:undefined},range.start,range.end);
    }
    return save(task);
  }
  function appendPlacement(plan,task,target,progress){
    const item={taskId:task.id,...(progress?{progress}:{})};
    const next=target.items?{...target,items:[...target.items,item]}:
      {id:id(),title:'',...target,items:[item]};
    if(task.extendable===false){
      const {extendable,...rest}=task;
      const old=plainProgressSlot(plan,task);
      if(old){
        plan=restoreProgress(plan,task,old);
        delete rest.progress;
      }
      plan=replaceTask(plan,rest);
    }
    return putSession(plan,next);
  }
  const preservedMark = (item,mark) => mark!=='unmarked'&&outcome(item)===mark?mark:undefined;
  function sharedDraft(task,source,append=false){
    if(!source&&!append)return withoutFixed(task);
    if(task.extendable!==false)return task;
    return {...task,extendable:undefined,...(source&&!task.start?{progress:undefined}:{})};
  }
  // Both editors stage rows until Save. The phone may also edit a primary
  // task's fields and time while editing its neighbours in the same sheet.
  function arrangeSession(plan,source,slot,rows,primary){
    const original=new Map(plan.tasks.map(t=>[t.id,t]));
    const selected=new Map();
    function prepare({task,mark,progress},main=false){
      const owner=original.get(task.id);
      const old=plainProgressSlot(plan,owner);
      const prior=sessionItem(source,task.id);
      const reopen=owner?.done&&!staysClosed(owner,mark,prior);
      if(reopen){
        plan=setOccurrenceOutcome(plan,source,task.id,mark);
        const refreshed=plan.tasks.find(t=>t.id===task.id);
        task=main?{...task,start:refreshed.start,end:refreshed.end}:refreshed;
      }
      if(main){
        const closed=!reopen&&owner?.done&&source&&owner.extendable!==false;
        task=sharedDraft(withOutcome(task,closed?'done':'unmarked'),source,primary.append);
        if(slot.start&&!task.start&&(!source||!sameRange(slot,source)))task.duration=duration(slot.start,slot.end);
      }else{
        if(!reopen)task=withOutcome(task,owner?.done?'done':'unmarked');
        if(task.extendable===false){const {extendable,...rest}=task;task=rest;}
      }
      if(old){
        // Editing the source replaces its note with the explicit draft (including empty).
        if(old.id!==source?.id)plan=restoreProgress(plan,owner,old);
        task={...task,progress:undefined};
      }
      selected.set(task.id,task);
      return withItemOutcome({taskId:task.id,progress:progress.trim()},explicitMark(mark,prior,task.done));
    }
    const items=rows.map(row=>prepare(row));
    if(primary){
      const before=source?source.items.slice(0,source.items.findIndex(i=>i.taskId===primary.task.id)):[];
      const index=before.filter(i=>selected.has(i.taskId)).length;
      items.splice(index,0,prepare(primary,true));
    }
    const added=[...selected.values()].filter(t=>!original.has(t.id));
    const tasks=[...added,...plan.tasks.map(t=>selected.get(t.id)||t)];
    const next=putSession({...plan,tasks},{...slot,items});
    if(!source)return next;
    const removed=new Set(source.items.map(i=>i.taskId).filter(id=>!selected.has(id)));
    return rememberDetached(next,removed,true);
  }
  function initial() {
    return {version:1,tasks:[],groups:defaultGroups(),showOverdue:true,zoom:60,theme:DEFAULT_THEME,titleSize:18,step:15,startHour:8,monthlyGoals:[],memos:[]};
  }
  return {dateKey,dateObj,shift,daysBetween,monday,validDate,time,minute,stamp,nowKey,id,blank,blankMarker,toPoint,offset,duration,scheduled,unscheduled,missed,validate,layout,placeBlocks,conflicts,initial,
    createMonthlyGoal,updateMonthlyGoal,removeMonthlyGoal,createMemo,updateMemo,addMemoAnnotation,removeMemo,
    makeTask,makeMonthlyGoal,wire,serialize,planBytes,MAX_SYNC_BYTES,
    START_MINUTE,columnDate,columnPoint,columnOffset,columnLabel,scrollMinute,outcome,itemOutcome,itemDone,itemIncomplete,itemMarked,occurrenceProgress,isExtendable,withOutcome,setTaskOutcome,setOccurrenceOutcome,deadlineAt,deadlineState,missedAt,doneStyle,academicCalendar,groupTones,groupSymbols,removeGroup,
    DEFAULT_MARKER_COLOR,markerColors,validHexColor,putMarker,removeMarker,
    sessionItem,sessionsFor,placements,isOrdinarySingle,isPlainSession,sameRange,effectiveOutcome,
    slotStart,byStart,scheduledBlocks,hasPlacement,hasHistory,hasLinkedSessions,canContinue,ordinaryDay,isContinuation,indexSessions,
    expandInherited,rearrangePlacement,appendPlacement,preservedMark,sharedDraft,arrangeSession,
    staysClosed,explicitMark,withItemOutcome,fixedItem,replaceTask,
    nextSlot,putSession,removeTask,arrangeTask,moveMember,cancelPlacement};
})();
if (typeof module==='object') module.exports=Planner;
