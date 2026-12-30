'use strict';
((M,P)=>{
  const {$,state:S,esc,icon,groups,history,pretty,short,rangeText}=M;
  const filters={any:'全部',unmarked:'未标记',done:'已完成',incomplete:'没完成',star:'重点',due:'截止时间',free:'未安排'};
  const checkButton=(t,s=null)=>{
    const mark=s?P.itemOutcome(t,s.items.find(i=>i.taskId===t.id)):P.outcome(t);
    return `<button class="check" data-check="${t.id}"${s?` data-slot="${s.id}"`:''} aria-pressed="${mark==='done'}" aria-label="${mark==='unmarked'?'标为已完成':'清除标记'} ${esc(t.title)}"><span>${mark==='unmarked'?'':icon(mark==='done'?'Check':'X',16)}</span></button>`;
  };
  function deadline(t){
    if(!t.deadline)return '';
    const at=t.deadline,state=P.deadlineState(t);
    const date=state==='today'?'今天':state==='tomorrow'?'明天':pretty(at);
    return `<small class="task-due ${state}">${icon('Bell',13)}${date} ${short(at)} ${state==='late'?'已逾期':'截止'}</small>`;
  }
  function row(t,slot,all=false){
    const g=groups.get(t.color),mark=P.outcome(t);
    const more=P.canContinue(t,history.get(t.id));
    const waiting=more&&(slot.end<=P.nowKey()||P.itemMarked(t,slot));
    const progress=waiting&&slot.items?.find(i=>i.taskId===t.id)?.progress;
    const desc=slot?(waiting?'待续 · ':'')+(progress||rangeText(slot)):'未安排';
    const jump=all&&S.filter==='due'?P.deadlineAt(t.deadline):slot&&(slot.day||slot.start);
    const next=!all&&(!slot||more);
    return `<article class="task-row tone${g.tone} ${mark}${t.starred?' starred':''}">
      ${checkButton(t)}
      <button class="row-body" data-edit="${t.id}">
        <b>${esc(t.title)}</b>
        <small>${all?'<span class="group-text">'+esc(g.name)+'</span> · ':''}${esc(desc)}</small>
        ${deadline(t)}
      </button>
      ${next?`<button class="row-action" data-plan="${t.id}" aria-label="${more?'续排':'安排时间'} ${esc(t.title)}">${more?'续排':icon('CalendarPlus',20)}</button>`:
        jump?`<button class="row-action" data-jump="${jump}" data-target="${all&&S.filter==='due'?t.id:slot.id}" aria-label="查看日期">${icon('CalendarClock',20)}</button>`:''}
    </article>`;
  }
  function groupList(g,list,slots){
    const past=g.id===-1,open=!S.folded.has(g.id);
    const visible=past&&!S.showOld?list.slice(0,2):list;
    return `<section class="group tone${g.tone}${past?' overdue':''}">
      <div class="group-head">
        <button data-fold="${g.id}" aria-expanded="${open}">${icon(g.icon,20)}<b>${esc(g.name)}</b><small>${list.length}</small>${icon(open?'ChevronDown':'ChevronRight',15)}</button>
        ${past?'':`<button class="square" aria-label="添加到${esc(g.name)}" data-group="${g.id}">${icon('Plus',21)}</button>`}
      </div>
      ${!open?'':!list.length?`<button class="empty-task" data-group="${g.id}">添加待办</button>`:
        visible.map(t=>row(t,slots.get(t))).join('')}
      ${open&&past&&list.length>2?`<button class="more-old" data-more>${S.showOld?'收起':'展开其余 '+(list.length-2)+' 项'}</button>`:''}
    </section>`;
  }
  function todo(){
    const now=P.nowKey(),items=M.data.tasks.filter(t=>P.outcome(t)==='unmarked');
    const slots=new Map(items.map(t=>[t,P.nextSlot(t,history.get(t.id),now)]));
    const missed=t=>P.missedAt(t,now,slots.get(t));
    const old=M.data.showOverdue?items.filter(missed).sort((a,b)=>missed(b).localeCompare(missed(a))):[];
    const rank=t=>!slots.get(t)?0:(slots.get(t).end<=now||P.itemMarked(t,slots.get(t)))?2:1;
    const compare=(a,b)=>rank(a)-rank(b)||(rank(a)===0?0:rank(a)===1?
      slots.get(a).start.localeCompare(slots.get(b).start):slots.get(b).end.localeCompare(slots.get(a).end));
    $('#tools').innerHTML=`<button data-action="groups">${icon('Pencil',16)}编辑分组</button>`;
    $('#top').innerHTML=`<div class="heading"><h1>待办清单</h1><span class="count">${items.length} 项</span>
      <button class="right square" data-find aria-label="搜索全部事项">${icon('Search',21)}</button></div>`;
    $('#view').innerHTML=(old.length?groupList({id:-1,name:'已过时间，待处理',icon:'History',tone:3},old,slots):'')+
      M.data.groups.map(g=>groupList(g,items.filter(t=>t.color===g.id).sort(compare),slots)).join('');
  }
  const pages=taskPages();
  function results(reset=false){
    const q=S.query.trim().toLowerCase(),now=P.nowKey();
    const items=M.data.tasks.filter(t=>{
      if(q&&![t.title,t.location,t.notes,groups.get(t.color).name].some(s=>s.toLowerCase().includes(q)))return false;
      switch(S.filter){
        case 'any':return true;
        case 'star':return t.starred;
        case 'due':return t.deadline;
        case 'free':return !P.hasPlacement(t,history.get(t.id));
        default:return P.outcome(t)===S.filter;
      }
    });
    if(S.filter==='due')items.sort((a,b)=>Number(P.outcome(a)!=='unmarked')-Number(P.outcome(b)!=='unmarked')||
      P.deadlineAt(a.deadline).localeCompare(P.deadlineAt(b.deadline)));
    $('#resultCount').textContent=items.length+' 项';
    $('#view').innerHTML=items.length?'<div class="results"></div>':
      `<div class="no-matches">${icon('Inbox',36)}<p>${q||S.filter!=='any'?'没有匹配的事项':'还没有事项'}</p></div>`;
    if(items.length)pages($('.results'),items,t=>row(t,P.nextSlot(t,history.get(t.id),now),true),reset);
  }
  function library(){
    $('#tools').innerHTML='';
    const filtersOpen=$('.filters'),lastScroll=filtersOpen?.scrollLeft||0;
    $('#top').innerHTML=`<div class="heading"><h1>全部事项</h1><span class="count" id="resultCount"></span></div>
      <label class="search">${icon('Search',19)}<input type="search" id="search" value="${esc(S.query)}" placeholder="搜索标题、地点、备注或分组" aria-label="搜索事项"></label>
      <div class="filters">${Object.entries(filters).map(([id,name])=>`<button data-filter="${id}" aria-pressed="${id===S.filter}">${name}</button>`).join('')}</div>`;
    $('.filters').scrollLeft=lastScroll;
    bindSearch($('#search'),value=>{S.query=value;results(true);$('#view').scrollTop=0;});
    results(!filtersOpen);
  }
  function pickPending(){
    const items=M.data.tasks.filter(t=>P.outcome(t)==='unmarked'&&!P.hasPlacement(t,history.get(t.id)));
    const form=M.sheet({title:'安排待办',action:'',html:`<div class="menu">${items.map(t=>{
      const g=groups.get(t.color);
      return `<button type="button" class="tone${g.tone}" data-choose="${t.id}">${icon(g.icon)}<span>${esc(t.title)}</span>${icon('ChevronRight',17)}</button>`;
    }).join('')}</div>`});
    for(const b of form.querySelectorAll('[data-choose]'))b.onclick=()=>editTask({id:b.dataset.choose,day:S.day,start:M.defaultTime()});
  }
  Object.assign(M,{checkButton,todo,library,results,pickPending});
})(Mobile,Planner);
