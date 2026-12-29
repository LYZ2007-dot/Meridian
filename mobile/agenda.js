'use strict';
((M,P)=>{
  const {$,state:S,groups,tasks,esc,icon,pretty,short}=M;
  const days='一二三四五六日';
  const label=day=>P.daysBetween(P.columnDate(),day);
  const dayName=day=>({'-1':'昨天',0:'今天',1:'明天'}[label(day)]||pretty(day));
  const dates=(first,n)=>Array.from({length:n},(_,i)=>P.shift(first,i));
  const between=(time,start,end)=>time>=start&&time<end;
  const dayIcon=(on,name,description,draw)=>`<button data-display="${name}" aria-pressed="${on}" aria-label="${description}">${icon(draw,19)}</button>`;
  function dotMap(first,n){
    const from=P.columnPoint(first,0),to=P.columnPoint(P.shift(first,n),0),dots=new Map();
    function mark(d,tone){
      if(!dots.has(d))dots.set(d,new Set());
      dots.get(d).add(tone);
    }
    function markSlot(s,tone){
      if(s.day){mark(s.day,tone);return;}
      if(!s.start||s.start>=to||s.end<=from)return;
      for(let d=s.start<from?first:P.columnDate(s.start);d&&P.columnPoint(d,0)<s.end&&P.columnPoint(d,0)<to;d=P.shift(d,1))
        mark(d,tone);
    }
    for(const t of tasks.values()){
      markSlot(t,groups.get(t.color).tone);
      if(t.deadline&&P.outcome(t)==='unmarked')mark(P.columnDate(P.deadlineAt(t.deadline)),3);
    }
    for(const s of M.data.sessions||[])markSlot(s,s.items.length?groups.get(tasks.get(s.items[0].taskId).color).tone:8);
    for(const m of M.data.markers||[])if(between(m.at,from,to))mark(P.columnDate(m.at),m.color);
    return dots;
  }
  function dayButtons(first,n,month){
    const dots=dotMap(first,n), list=dates(first,n), marksList=list.map(d=>Festivals.forDate(d));
    const hasMarks=marksList.some(m=>m.items.length);
    return list.map((d,i)=>{
      const marks=marksList[i], primary=marks.items[0];
      const tag=!hasMarks?'':primary
        ?`<em class="cal-tag is-${primary.kind}${marks.items.length>1?' has-more':''}" data-kind="${primary.kind}">${esc(primary.name)}</em>`
        :'<em class="cal-tag empty" aria-hidden="true"></em>';
      const aria=pretty(d)+' 周'+days[i%7]+(marks.title?' '+marks.title:'');
      return `
      <button type="button" ${month?'data-pick':'data-day'}="${d}" class="weekday${month&&month!==d.slice(0,7)?' outside':''}"
        aria-label="${esc(aria)}" aria-pressed="${S.day===d}" ${!label(d)?'aria-current="date"':''}
        ${P.validDate(d)?'':'disabled'}>
        ${month?'':'<span>'+days[i%7]+'</span>'}<b>${+d.slice(8)}</b>
        ${tag}
        <small>${[...(dots.get(d)||[])].slice(0,3).map(tone=>`<i style="background:${typeof tone==='number'?'var(--tone-'+tone+')':tone}"></i>`).join('')}</small>
      </button>`;
    }).join('');
  }
  function calendar(month=S.day.slice(0,7)){
    const first=P.monday(month+'-01');
    const nextMonth=k=>P.dateKey(new Date(+month.slice(0,4),+month.slice(5)-1+k,1)).slice(0,7);
    M.sheet({title:'选择日期',action:'',html:`
      <div class="month-nav"><button type="button" class="square" id="monthBack" aria-label="上月">${icon('ChevronLeft')}</button>
        <strong>${month.slice(0,4)} 年 ${+month.slice(5)} 月</strong>
        <button type="button" class="square" id="monthNext" aria-label="下月">${icon('ChevronRight')}</button></div>
      <div class="month-grid">${[...days].map(d=>'<span>'+d+'</span>').join('')}${dayButtons(first,42,month)}</div>
      <button type="button" class="inline-button" id="returnToday">回到今天</button>`});
    for(const [btn,n] of [['#monthBack',-1],['#monthNext',1]]){
      $(btn).disabled=!P.validDate(nextMonth(n)+'-01');
      $(btn).onclick=()=>calendar(nextMonth(n));
    }
    $('.month-grid').onclick=e=>{
      const d=e.target.closest('[data-pick]')?.dataset.pick;
      if(d){M.close();M.goDay(d);}
    };
    $('#returnToday').onclick=()=>{M.close();M.goDay(P.columnDate());};
  }
  function editAttr(t,s){
    return `data-edit="${t.id}" data-slot="${s?.id||''}"`;
  }
  function doneStamp(done){
    if(!done)return '';
    if(P.doneStyle(M.data)==='slash')return '<span class="done-stamp" aria-hidden="true"></span>';
    return '<svg class="done-stamp" viewBox="0 0 80 64" aria-hidden="true"><path d="M10 34L31 54L70 10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function member(t,s,progress){
    const g=groups.get(t.color),mark=P.effectiveOutcome(t,s);
    const past=P.isContinuation(t,s,M.history.get(t.id));
    return `<div class="agenda-item tone${g.tone} ${mark}${t.starred?' starred':''}">
      ${doneStamp(mark==='done')}
      <button class="entry" ${editAttr(t,s)}>
        <span class="entry-group">${icon(g.icon,15)}<span>${esc(g.name)}</span>${past?'<em>续</em>':''}
          ${mark==='incomplete'?'<em>没完成</em>':''}</span>
        <b>${esc(t.title)}</b>
        ${t.location?`<span class="meta">${icon('MapPin',14)}<span>${esc(t.location)}</span></span>`:''}
        ${progress?`<span class="meta">${icon('ListChecks',14)}<span>${esc(progress)}</span></span>`:''}
      </button>${M.checkButton(t,s)}
    </div>`;
  }
  function card(t){
    if(!t.items)return member(t,null,t.progress);
    const shared=t.items.length!==1||t.title;
    return `<div class="joint" data-id="${t.id}">${shared?`<button data-joint="${t.id}">${icon('ListChecks',16)}<span>${esc(t.title||'一起安排')} · ${t.items.length} 项</span>${icon('Pencil',15)}</button>`:''}
      ${t.items.map(i=>member(tasks.get(i.taskId),t,i.progress)).join('')}</div>`;
  }
  function list(blocks,due,markers){
    const all=blocks.map(({t,start,end})=>({t,start,end}));
    for(const t of due)all.push({t,start:P.columnOffset(P.deadlineAt(t.deadline),S.day),deadline:true});
    for(const m of markers)all.push({m,start:P.columnOffset(m.at,S.day),marker:true});
    all.sort((a,b)=>a.start-b.start);
    const now=P.nowKey(),ranges=P.conflicts(blocks);
    return '<div class="day-list">'+all.map(({t,m,start,end,deadline,marker})=>{
      const live=!deadline&&!marker&&between(now,t.start,t.end),next=start>1080;
      const conflict=!deadline&&!marker&&ranges.filter(r=>r.start<end&&r.end>start);
      const startLabel=P.columnLabel(start);
      if(marker){
        return `<section class="moment marker" data-at="${start}" data-id="${m.id}" style="--marker-color:${m.color}">
          <div class="time-col">
            <time>${startLabel}</time>
            <small>时间点</small>
            ${next?'<em>次日</em>':''}
          </div>
          <div class="event-wrap">
            <button data-marker="${m.id}" class="marker-row"><i class="marker-dot" aria-hidden="true"></i><span>${esc(m.title)}</span></button>
          </div>
        </section>`;
      }
      return `<section class="moment${deadline?' due':''}${live?' live':''}" data-at="${start}" data-id="${t.id}">
        <div class="time-col">
          <time>${startLabel}</time>
          ${deadline?'<small>截止</small>':'<small>'+P.columnLabel(end)+'</small>'}
          ${next?'<em>次日</em>':end>1080?'<em>跨夜</em>':''}
          ${live?'<em>进行中</em>':''}
        </div>
        <div class="event-wrap">${deadline?
          `<button data-edit="${t.id}" class="cutoff">${icon('Bell',16)}<span>${esc(t.title)}</span>${P.deadlineAt(t.deadline)<=now?'<em>已逾期</em>':''}</button>`:
          card(t)}
          ${conflict&&conflict.length?`<div class="clash">${icon('CalendarClock',14)}<span>${conflict.map(r=>P.columnLabel(Math.max(start,r.start))+'–'+P.columnLabel(Math.min(end,r.end))).join('、')} 时间重叠</span></div>`:''}
        </div>
      </section>`;
    }).join('')+'</div>';
  }
  function dueOn(day){
    const from=P.columnPoint(day,0),to=P.columnPoint(day,1440);
    return M.data.tasks.filter(t=>t.deadline&&P.outcome(t)==='unmarked'&&between(P.deadlineAt(t.deadline),from,to))
      .sort((a,b)=>P.deadlineAt(a.deadline).localeCompare(P.deadlineAt(b.deadline)));
  }
  function markersOn(day){
    const from=P.columnPoint(day,0),to=P.columnPoint(day,1440);
    return (M.data.markers||[]).filter(m=>between(m.at,from,to))
      .sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
  }
  function showDeadlines(){
    const form=M.sheet({title:pretty(S.day)+'截止',action:'',html:
      '<div class="menu">'+dueOn(S.day).map(t=>{
        const at=P.columnOffset(P.deadlineAt(t.deadline),S.day);
        return `<button type="button" data-due-item="${t.id}"><time>${at>1080?'次日 ':''}${P.columnLabel(at)}</time><span>${esc(t.title)}</span>${icon('ChevronRight',16)}</button>`;
      }).join('')+'</div>'});
    for(const b of form.querySelectorAll('[data-due-item]'))
      b.onclick=()=>editTask({id:b.dataset.dueItem,day:S.day});
  }
  function showMarkers(){
    const form=M.sheet({title:pretty(S.day)+'时间点',action:'',html:
      '<div class="menu">'+markersOn(S.day).map(m=>{
        const at=P.columnOffset(m.at,S.day);
        return `<button type="button" data-marker-item="${m.id}" style="--marker-color:${m.color}"><i class="marker-dot" aria-hidden="true"></i><time>${at>1080?'次日 ':''}${P.columnLabel(at)}</time><span>${esc(m.title)}</span>${icon('ChevronRight',16)}</button>`;
      }).join('')+'</div>'});
    for(const b of form.querySelectorAll('[data-marker-item]'))
      b.onclick=()=>editMarker({id:b.dataset.markerItem,day:S.day});
  }
  function deadlineLines(due,markers,scale){
    // Keep every line at its exact minute. Coordinate deadline and marker captions to avoid collisions.
    const limit=1440*scale;
    const dueCaps=[],markerCaps=[],dueLineYs=new Set(),markerRules=[],occupied=[];
    const entries=[
      ...due.map(task=>({kind:'deadline',at:P.deadlineAt(task.deadline),task})),
      ...markers.map(marker=>({kind:'marker',at:marker.at,marker}))
    ].sort((a,b)=>a.at.localeCompare(b.at)||(a.kind===b.kind?0:a.kind==='deadline'?-1:1));
    const pick=(y,tiers)=>{
      for(const tier of tiers){
        const found=tier.find(top=>top>=0&&top+31<=limit&&!occupied.some(o=>Math.abs(o-top)<34));
        if(found!==undefined)return found;
      }
      return null;
    };
    for(const entry of entries){
      const at=P.columnOffset(entry.at,S.day),y=at*scale;
      if(entry.kind==='deadline'){
        dueLineYs.add(y);
        const prev=dueCaps.at(-1);
        if(prev&&y-prev.y<36){
          prev.extra++;
        }else{
          const spot=pick(y,[[y-37,y+6],[y-71,y+40],[y-105,y+74]]);
          if(spot!==null){
            dueCaps.push({at,y,top:spot,task:entry.task,extra:0});
            occupied.push(spot);
          }else if(prev){
            prev.extra++;
          }else{
            const finalTop=Math.max(0,Math.min(limit-31,y-37));
            dueCaps.push({at,y,top:finalTop,task:entry.task,extra:0});
            occupied.push(finalTop);
          }
        }
      }else{
        const m=entry.marker;
        markerRules.push(`<i class="marker-line" data-marker-id="${m.id}" data-at="${m.at}" style="top:${y}px;--marker-color:${m.color}" aria-hidden="true"></i>`);
        const spot=pick(y,[[y-37,y+6],[y-71,y+40]]);
        if(spot!==null){
          markerCaps.push({at,top:spot,marker:m,extra:0});
          occupied.push(spot);
        }else if(markerCaps.length){
          markerCaps.at(-1).extra++;
        }else{
          const fallback=Math.max(0,Math.min(limit-31,y-37));
          markerCaps.push({at,top:fallback,marker:m,extra:0});
          occupied.push(fallback);
        }
      }
    }
    return [...dueLineYs].map(y=>`<i class="deadline-line" style="top:${y}px"></i>`).join('')+
      markerRules.join('')+
      dueCaps.map(({at,top,task,extra})=>`<button class="due-label" style="top:${top}px" ${extra?'data-dues':'data-edit="'+task.id+'"'}>
        <time>${P.columnLabel(at)}</time><span>${esc(task.title)}</span><strong>${extra?'+'+extra:'截止'}</strong>
      </button>`).join('')+
      markerCaps.map(({at,top,marker:m,extra})=>`<button class="marker-label" style="top:${top}px;--marker-color:${m.color}" ${extra?'data-markers':'data-marker="'+m.id+'"'}>
        <i class="marker-dot" aria-hidden="true"></i><time>${P.columnLabel(at)}</time><span>${esc(m.title)}</span>${extra?'<strong>+'+extra+'</strong>':''}
      </button>`).join('');
  }
  function timeline(scheduled,due,markers){
    const scale=(M.data.zoom+22)/60,height=1440*scale;
    const blocks=P.layout(scheduled,S.day);
    const placed=P.placeBlocks(blocks,{scale,minHeight:40,compactHeight:20,inset:1,gap:1});
    const lanes=Math.max(1,...blocks.map(b=>b.count));
    const now=P.columnOffset(P.nowKey(),S.day);
    const timeRows=Array.from({length:24},(_,i)=>`<button data-hour="${i}" aria-label="${P.columnLabel(i*60)} 新建日程" style="height:${scale*60}px"><span>${P.columnLabel(i*60)}</span></button>`).join('');
    return `<div id="timeScroll"><div id="timeline" style="height:${height}px;min-width:${56+lanes*104}px">
      <div class="hours">${timeRows}</div><div class="track">
      ${placed.map(({t,start,end,lane,count,top,height:boxHeight,tight})=>{
        const members=t.items?t.items.map(i=>({task:tasks.get(i.taskId),item:i})):[{task:t,item:null}],first=members[0]?.task;
        const tone=first?groups.get(first.color).tone:8;
        const title=members.map(m=>m.task.title).join('、')||t.title||'一起安排';
        const time=P.columnLabel(start)+'–'+P.columnLabel(end);
        const attrs=members.length===1?editAttr(first,t.items?t:null):'data-joint="'+t.id+'"';
        const allDone=members.length>0&&members.every(m=>P.itemOutcome(m.task,m.item)==='done');
        const box=`top:${top}px;height:${boxHeight}px;left:${100*lane/count}%;width:calc(${100/count}% - 3px)`;
        return `<button class="block tone${tone} ${allDone?'done ':''}${members.some(m=>m.task.starred)?'starred':''}${tight?' tight':''}${count>1?' layer':''}" ${attrs} data-id="${t.id}" style="${box}">
          ${doneStamp(allDone)}
          <b>${members.map(m=>`<span class="${P.itemOutcome(m.task,m.item)}">${esc(m.task.title)}</span>`).join('、')||esc(title)}</b>
          <small>${time}</small>${first?.location?'<small>'+esc(first.location)+'</small>':''}
        </button>`;
      }).join('')}
      ${P.conflicts(blocks).map(r=>`<i class="conflict-range" style="top:${r.start*scale}px;height:${(r.end-r.start)*scale}px"></i>`).join('')}
      ${deadlineLines(due,markers,scale)}
      ${now>=0&&now<1440?`<div id="now" style="top:${now*scale}px"><span>${short(P.nowKey())}</span></div>`:''}
      </div><small class="next-day">次日 06:00</small></div></div>`;
  }
  function empty(){
    const pending=M.data.tasks.filter(t=>P.outcome(t)==='unmarked'&&!P.hasPlacement(t,M.history.get(t.id))).length;
    return `<div class="day-empty">
      <svg viewBox="0 0 240 114" width="215" height="103" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
        <circle cx="151" cy="37" r="19" fill="#dfa36d" stroke="none"/>
        <path d="M19 83q21-2 39-18t27-12c28 8 27 14 67-12q10-7 25 5t46 32" fill="#e7dcc3" stroke="none"/>
        <path d="M9 82c39-6 54-49 79-49 23 1 43 55 103 45l31 4" fill="#e0e7d8" stroke="#79907c" stroke-width="2"/>
        <path d="M51 81q24-4 56-23t51 3q21 17 69 21" fill="#f6edd9" stroke="#ac8563" stroke-width="1.5"/>
        <path d="M31 90q23-5 69 0t91-1M80 99q15-2 38 0m10 1h27" stroke="#c0a083" stroke-width="1.5"/>
        <path d="M67 18q5 0 8 4 1-5 8-6m8-6q4 0 6 3 1-3 6-4" stroke="#806959" stroke-width="1.6"/>
      </svg>
      <h2>${dayName(S.day)}还没有安排</h2>
      <p>${pending?'有 '+pending+' 件待办还没定时间':'没定时间的事，可以先记在待办里。'}</p>
      <div class="actions">${pending?'<button data-pending>安排待办</button>':'<button data-note>记待办</button>'}
        <button data-new>${icon('Plus',17)}新建日程</button></div>
      <button class="inline-button add-marker" data-new-marker>${icon('Bookmark',16)}添加时间点</button>
    </div>`;
  }
  function agenda(){
    const day=S.day,week=P.monday(day);
    const slots=M.data.sessions||[];
    const loose=slots.filter(s=>s.day===day);
    const scheduled=P.scheduledBlocks(M.data);
    const blocks=P.layout(scheduled,day);
    const due=dueOn(day);
    const markers=markersOn(day);
    const count=loose.length+blocks.length;
    const dayMarks=Festivals.forDate(day);
    const marksBar=dayMarks.items.length
      ?`<div class="day-cal-marks" aria-label="${esc(dayMarks.title)}">${dayMarks.items.map(item=>
          `<span class="cal-mark is-${item.kind}" data-kind="${item.kind}">${esc(item.name)}</span>`).join('')}</div>`
      :'';
    const academic=AcademicWeeks.getAcademicWeek(day,M.data);
    $('#tools').innerHTML=`<button id="pickMonth">${day.slice(0,4)} 年 ${+day.slice(5,7)} 月 ${icon('ChevronDown',15)}</button>`;
    $('#top').innerHTML=`${academic?`<div class="academic-bar">
      <button type="button" id="academicWeek" class="academic-week" data-kind="${academic.type}" title="${esc(academic.tooltip)}" aria-label="${esc(academic.tooltip)}">${esc(academic.label)}</button>
      <span class="academic-meta">第 ${academic.week}/${academic.totalWeeks} 周</span>
    </div>`:''}
    <div class="weekbar">
      <button aria-label="上一周" id="prevWeek">${icon('ChevronLeft',17)}</button>
      ${dayButtons(week,7)}
      <button aria-label="下一周" id="nextWeek">${icon('ChevronRight',17)}</button>
    </div>
    <div class="heading">
      <h1>${dayName(day)}</h1>
      <button id="today" ${label(day)?'':'class="is-today"'}>${label(day)?'今天':pretty(day)+' 周'+days[P.daysBetween(week,day)]}</button>
      <div class="right display-mode">${dayIcon(!S.grid,'list','日程列表','ListOrdered')}${dayIcon(S.grid,'grid','时间轴','Clock3')}</div>
    </div>${marksBar}`;
    $('#pickMonth').onclick=()=>calendar();
    if($('#academicWeek'))$('#academicWeek').onclick=()=>M.manageAcademic();
    $('#prevWeek').onclick=()=>M.goDay(P.shift(S.day,-7));
    $('#nextWeek').onclick=()=>M.goDay(P.shift(S.day,7));
    $('#today').onclick=()=>M.goDay(P.columnDate());
    const dayOnly=loose.length?`<section class="loose"><h3>当天清单</h3>${loose.map(s=>card(s)).join('')}</section>`:'';
    const hasItems=count||due.length||markers.length;
    $('#view').innerHTML=dayOnly+(S.grid?timeline(scheduled,due,markers):hasItems?list(blocks,due,markers):empty())+
      (!S.grid&&hasItems?`<div class="agenda-foot"><button class="inline-button add-line" data-new>${icon('Plus',17)}添加日程</button><button class="inline-button add-line add-marker" data-new-marker>${icon('Bookmark',16)}添加时间点</button></div>`:'');
  }
  function scrollAgenda(range){
    const view=$('#view');
    const task=range?.taskId&&'[data-edit="'+range.taskId+'"]';
    let target;
    if(S.grid&&!range?.day){
      const grid=$('#timeScroll');
      const y=range?.start?Math.max(0,P.columnOffset(range.start,S.day)-35):P.scrollMinute(M.data.startHour);
      view.scrollTop=!range&&$('.loose')?0:grid.offsetTop+y*(M.data.zoom+22)/60;
      const block=(task&&grid.querySelector('.block'+task))||(range?.id&&grid.querySelector('[data-id="'+range.id+'"]'));
      if(block)grid.scrollLeft=Math.max(0,block.offsetLeft-12);
      target=block;
    }else{
      const at=range?.start?Math.max(0,P.columnOffset(range.start,S.day)):null;
      const selector=range?.day?'.loose .joint':'.moment[data-at="'+at+'"]';
      target=task&&$(selector+' .entry'+task);
      const row=target||(range?.id&&$(selector+'[data-id="'+range.id+'"]'))||$(selector);
      view.scrollTop=row?Math.max(0,view.scrollTop+row.getBoundingClientRect().top-view.getBoundingClientRect().top-22):0;
    }
    if(range?.highlight&&target){
      target.focus({preventScroll:true});
      target.classList.add('agenda-target');
      setTimeout(()=>target.classList.remove('agenda-target'),3000);
    }
  }
  Object.assign(M,{agenda,scrollAgenda,showDeadlines,showMarkers});
})(Mobile,Planner);
