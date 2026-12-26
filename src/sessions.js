'use strict';
const sessionIndex=new Map();
const sessions=()=>data.sessions||[];
const sessionById=id=>sessions().find(s=>s.id===id);
const sessionName=s=>s.items.map(i=>byId(i.taskId)?.title).filter(Boolean).join('、')||'待添加事项';
const sessionDate=s=>s.day||columnDate(s.start);
const sessionStart=s=>s.day?columnPoint(s.day,0):s.start;
const sessionsFor=t=>sessionIndex.get(t.id)||[];
const canContinue=t=>outcome(t)==='unmarked'&&t.extendable!==false&&sessionsFor(t).length>0;
const slotFor=(t,now)=>Planner.nextSlot(t,sessionsFor(t),now);
const slotText=s=>!s?'待安排':s.day?pretty(s.day)+' · 当天清单':rangeText(s);
function indexSessions(){
  sessionIndex.clear();
  for(const s of sessions().slice().sort((a,b)=>sessionStart(a).localeCompare(sessionStart(b)))){
    for(const {taskId} of s.items){
      if(!sessionIndex.has(taskId))sessionIndex.set(taskId,[]);
      sessionIndex.get(taskId).push(s);
    }
  }
}
function showSlot(s){
  if(mobile.matches)toggleSide(false);
  const day=sessionDate(s),at=s.day?null:columnOffset(s.start);
  if(!days.includes(day)||at!=null&&(at*data.zoom/60<scrollArea.scrollTop||at*data.zoom/60>scrollArea.scrollTop+scrollArea.clientHeight-44))
    jump(day,dayCount,at);
  if(s.day)$('[data-session="'+s.id+'"]')?.scrollIntoView({block:'nearest'});
}
function sessionHistory(t){
  const slots=sessionsFor(t);
  if(!slots.length||(!t.start&&slots.length===1&&t.extendable===false))return '';
  return `<details class="session-history"><summary>历次安排 · ${slots.length} 次</summary>${slots.map(s=>{
    const entry=s.items.find(i=>i.taskId===t.id);
    const mark=itemOutcome(t,entry);
    const tag=mark==='done'?' · 已完成':mark==='incomplete'?' · 没完成':'';
    return `<p>${esc(slotText(s))}${s.title?' · '+esc(s.title):''}${tag}${entry.progress?'<br>'+esc(entry.progress):''}</p>`;
  }).join('')}</details>`;
}
function previousProgress(t,before,excludeId){
  const history=sessionsFor(t);
  for(let i=history.length-1;i>=0;i--){
    const s=history[i];
    if(s.id===excludeId||sessionStart(s)>=before)continue;
    const row=s.items.find(item=>item.taskId===t.id);
    if(row?.progress)return row.progress;
  }
  return '';
}
function sessionProgress(s,item){
  if(item.progress)return item.progress;
  const previous=previousProgress(byId(item.taskId),sessionStart(s),s.id);
  return previous?'上次 · '+previous:'';
}
function continuationMark(t,s){
  if(t.extendable===false)return '';
  const at=sessionStart(s);
  if(!(t.start&&t.start<at)&&!sessionsFor(t).some(other=>sessionStart(other)<at))return '';
  return '<span class="continue-mark" aria-label="续排">续</span>';
}
function sessionClasses(s){
  const tones=new Set(s.items.map(i=>toneOf(byId(i.taskId))));
  const tone=tones.size===1?'c'+toneOf(s):'mixed-session';
  return s.items.length>1?tone+' parallel':tone;
}
// Each uninterrupted group of completed rows shares one stripe pattern.
// Grid lines keep the ink aligned even when a short card expands or scrolls.
function completedInk(entries){
  let html='';
  for(let i=0;i<entries.length;){
    if(entries[i].mark!=='done'){i++;continue;}
    const first=i;
    while(i<entries.length&&entries[i].mark==='done')i++;
    const count=i-first;
    const fadeIn=first>0?' fade-top':'';
    const fadeOut=i<entries.length?' fade-bottom':'';
    html+=`<span class="strip-ink completed-run${fadeIn}${fadeOut}" style="grid-row:${first+1} / ${i+1};--run-length:${count}">${stampHtml(entries[first].task,entries[first].item)}</span>`;
  }
  return html;
}
function sessionContents(s,showProgress=true){
  const entries=s.items.map(item=>{const task=byId(item.taskId);return {task,item,mark:itemOutcome(task,item)};});
  const slash=isSlashDone();
  const complete=slash&&entries.length>0&&entries.every(e=>e.mark==='done');
  const rows=entries.map(({task:t,item,mark},i)=>{
    const progress=sessionProgress(s,item);
    const previous=i?toneOf(entries[i-1].task):null;
    const label=[t.title,marks[mark],progress,t.location,deadlineText(t)].filter(Boolean).join(' · ');
    const rowStamp=mark==='incomplete'||(!slash&&mark==='done');
    return `<div class="session-item session-strip c${toneOf(t)} ${mark}" data-member="${t.id}" aria-label="${esc(label)}" title="${esc(label)}">
      ${i?`<span class="session-blend c${previous}${previous===toneOf(t)?' same-tone':''}" aria-hidden="true"></span>`:''}
      ${highlightFrame(t,true)}
      ${rowStamp?`<span class="strip-ink">${stampHtml(t,item)}</span>`:''}
      <span class="session-copy"><span class="session-name">${esc(t.title)}</span>
      ${showProgress&&progress?`<small>${esc(progress)}</small>`:''}</span>
      ${deadlineNote(t)}
      ${continuationMark(t,s)}
      ${markControls(t,s)}
    </div>`;
  }).join('')||'<span class="session-empty">从待办拖入事项</span>';
  const inside=rows+(!slash||complete?'':completedInk(entries));
  const contents=s.day?inside:`<div class="session-stack">${inside}</div>`;
  return contents+(complete?`<span class="strip-ink completed-card">${stampHtml(entries[0].task,entries[0].item)}</span>`:'');
}
function sessionEditButton(s){
  const label=s.items.length===1?'编辑事项':'编辑整组安排';
  return `<button class="session-edit" data-open-session="${s.id}" title="${label}" aria-label="${label}">${icon('Pencil',14)}</button>`;
}
function isOrdinaryDaySession(s){
  return !!s?.day&&s.items.length===1&&byId(s.items[0].taskId)?.extendable===false;
}
function renderDayLists(){
  const area=$('#dayLists');
  const visible=sessions().filter(s=>s.day&&days.includes(s.day));
  area.hidden=!visible.length;
  area.innerHTML=visible.length?`<div class="day-list-label">当天</div>`+days.map(day=>
    `<div class="day-list-cell" data-day="${day}">${visible.filter(s=>s.day===day).map(s=>
      `<div class="day-list session-card ${sessionClasses(s)}${isOrdinaryDaySession(s)?' plain-day':''}" data-session="${s.id}">${sessionContents(s)}${sessionEditButton(s)}</div>`
    ).join('')}</div>`).join(''):'';
}
function sessionEvent(s,style,height,timing,isTop,isBottom,tight=false){
  const rows=Math.max(1,s.items.length);
  const line=titleLine()+3,perRow=(height-28)/rows;
  const showProgress=perRow>=line+17;
  const crowded=perRow<line;
  const visibleRows=Math.min(rows,Math.max(1,Math.floor(height/line)));
  const hidden=rows-visibleRows;
  const expanded=rows*(line+7)+28;
  const footerTone=s.items.length?'c'+toneOf(byId(s.items.at(-1).taskId)):'';
  const wrap=perRow>=2*titleLine()+4?' wrap-titles':'';
  const wrapWithNote=perRow>=2*titleLine()+21?' wrap-progress':'';
  return `<div class="event session-card bundle ${sessionClasses(s)}${crowded?' crowded':''}${tight?' tight':''}${wrap}${wrapWithNote}" data-id="${s.id}" data-session="${s.id}" style="${style};--strip-height:${line}px;--expanded:${expanded}px;--visible-rows:${visibleRows}" role="button" tabindex="0" aria-label="${esc(sessionName(s)+' · '+rangeText(s))}">
    ${isTop?'<span class="handle top" data-edge="start"></span>':''}
    ${sessionContents(s,showProgress)}
    ${rows>1?'<span class="session-edge-grip" title="拖动竖线移动整组" aria-hidden="true"></span>':''}
    ${hidden>0?`<span class="more-count">+${hidden}</span>`:''}
    <div class="session-footer ${footerTone}" title="拖动时间或空白处移动整组">
      <span class="session-time">${timing}</span>${sessionEditButton(s)}
    </div>
    ${isBottom?'<span class="handle bottom" data-edge="end"></span>':''}
  </div>`;
}
function sessionPeek(s){
  return s.items.map(item=>{
      const t=byId(item.taskId),progress=sessionProgress(s,item),mark=itemOutcome(t,item);
      return `<p>${icon(markIcons[mark],14)}${esc(t.title)}${progress?' · '+esc(progress):''}${t.location?' · '+esc(t.location):''}${t.deadline?'<br>'+deadlineText(t):''}</p>`;
    }).join('')+`<p>${icon('Clock3',15)}${esc(rangeText(s))}</p>`;
}
function continueByDrop(t,{start,end}){
  if(t.start===start||sessionsFor(t).some(s=>s.start===start)){
    toast('这个时间已经安排了「'+t.title+'」');return;
  }
  // Only the dragged task continues. The original group and each progress note stay in place.
  const next={id:Planner.id(),title:'',start,end,items:[{taskId:t.id}]};
  change(Planner.putSession(data,next),(canContinue(t)?'已续排至 ':'已安排在 ')+rangeText(next));
}
function continueByDropDay(t,day){
  if(sessionsFor(t).some(s=>s.day===day)){
    toast(pretty(day)+' 当天已经安排了「'+t.title+'」');return;
  }
  const next={id:Planner.id(),title:'',day,items:[{taskId:t.id}]};
  change(Planner.putSession(data,next),(canContinue(t)?'已续排至 ':'已放到 ')+slotText(next));
}
function joinSession(s,t){
  if(s.items.some(i=>i.taskId===t.id)){toast('这个安排里已有「'+t.title+'」');return;}
  const message=canContinue(t)?'已续排至 '+slotText(s):'已加入「'+sessionName(s)+'」';
  let next=Planner.putSession(data,{...s,items:[...s.items,{taskId:t.id}]});
  if(t.extendable===false){
    const clean={...t};delete clean.extendable;
    next={...next,tasks:next.tasks.map(x=>x.id===t.id?clean:x)};
  }
  change(next,message);
}
function moveSessionItem(source,id,target){
  const t=byId(id);
  const next=Planner.moveMember(data,source,id,target);
  if(next===data){toast('这个安排里已有「'+t.title+'」，原安排已保留');return;}
  change(next,'已将「'+t.title+'」移至 '+slotText(target));
}
function openFollowing(s,items){
  const next=v=>shift(v.slice(0,10),1)+v.slice(10);
  openSession({continuation:true,items,...(s.day?{day:next(s.day)}:{start:next(s.start),end:next(s.end)})});
}
function openSession(seed,backForm=null){
  const day=seed.day||columnDate(seed.start);
  const start=seed.start||day+'T14:00',end=seed.end||day+'T17:00';
  const source=seed.id?sessionById(seed.id):null;
  const removed=new Map();
  const rows=seed.items.map(i=>{
    const task=i.draft||byId(i.taskId);
    return {task,progress:i.progress||'',mark:itemOutcome(task,i)};
  });
  const group=backForm?+backForm.elements.color.value:data.groups[0].id;
  editor.innerHTML=`<form id="sessionForm">
    ${titleBar(seed.id?'编辑这次安排':seed.continuation?'继续安排':'一起安排多件事')}
    <div class="form-mode">
      <button type="button" data-slot="day">${icon('CalendarDays',16)}只定日期</button>
      <button type="button" data-slot="time">${icon('Clock3',16)}指定时段</button>
    </div>
    <div class="date-line session-date"><span>日期</span><input id="sessionDay" aria-label="安排日期" type="date" required min="1900-01-01" max="2199-12-31" value="${day}"></div>
    ${timeFields(start,end)}
    <div class="session-intro"><b>想做的事</b><span>勾选仅标记本次安排，整项结束请在待办勾选</span></div>
    <div id="sessionRows"></div>
    <div class="session-add">
      ${icon('Plus',17)}<input id="sessionQuery" aria-label="搜索或添加事项" autocomplete="off" maxlength="300" placeholder="搜索待办，或输入新事项">
      <button id="clearSessionQuery" type="button" aria-label="清空搜索" hidden>${icon('X',15)}</button>
    </div>
    <div id="sessionChoices"></div>
    <div id="sessionCreate" hidden>
      <select id="sessionGroup" aria-label="新事项分组">${data.groups.map(g=>`<option value="${g.id}" ${g.id===group?'selected':''}>${esc(g.name)}</option>`).join('')}</select>
      <button type="button" id="createMember">${icon('Plus',15)}新建并加入</button>
    </div>
    <div class="actions">
      ${seed.id?`<button type="button" class="icon-btn danger" title="删除这次安排" id="deleteSession">${icon('Trash2')}</button>
        <button type="button" id="continueSession" title="保存本次进度，把没做完的事项带到下一次">保存并续排</button>`:''}
      <div class="grow"></div>
      ${backForm?'<button type="button" class="secondary" id="backToTask">返回</button>':'<button type="button" class="secondary" data-close>取消</button>'}
      <button class="primary" type="submit">保存</button>
    </div>
  </form>`;
  const form=$('#sessionForm'),query=$('#sessionQuery'),date=$('#sessionDay');
  const {values,enable}=bindTimes(start,seed.id,()=>{if(!date.disabled)return;drawHistory();});
  let timed=!seed.day;
  function mode(on){
    if(on&&!timed&&date.value){
      const startTime=$('#startTime').value;
      const targetDate=startTime.length===5&&minute(startTime)<START_MINUTE?shift(date.value,1):date.value;
      if(targetDate!==$('#startDate').value){
        $('#startDate').value=targetDate;
        $('#startDate').dispatchEvent(new Event('input'));
      }
    }
    if(!on&&timed&&$('#startDate').value)date.value=columnDate(values().start);
    timed=on;
    for(const b of $$('[data-slot]',form))b.classList.toggle('active',(b.dataset.slot==='time')===on);
    date.disabled=on;date.parentElement.hidden=on;
    enable(on);drawHistory();
  }
  for(const btn of $$('[data-slot]',form))btn.onclick=()=>mode(btn.dataset.slot==='time');
  date.oninput=drawHistory;
  function drawHistory(){
    const at=timed?values().start:date.value&&columnPoint(date.value,0);
    for(const el of $$('.last-progress',form)){
      const t=rows[+el.dataset.row].task;
      const previous=previousProgress(t,at,seed.id);
      el.textContent=previous?'上次 · '+previous:'';
    }
  }
  function showContinue(){
    if(seed.id)$('#continueSession').hidden=!rows.some(r=>{
      const origItem=source?.items.find(i=>i.taskId===r.task.id);
      return !(r.task.done&&(r.mark==='done'||(r.mark==='incomplete'&&!!origItem?.incomplete)));
    });
  }
  function drawRows(){
    $('#sessionRows').innerHTML=rows.map(({task:t,progress,mark},i)=>`<div class="session-row c${toneOf(t)}">
      <label><input type="checkbox" data-row="${i}" aria-label="本次完成 ${esc(t.title)}" ${mark==='done'?'checked':''}>
        <b>${esc(t.title)}${mark==='incomplete'?'（没完成）':''}</b>${deadlineNote(t)}</label>
      <button type="button" data-detach="${i}" title="仅从这次安排中移除">${icon('Minus',16)}</button>
      <small class="last-progress" data-row="${i}"></small>
      <input class="progress-input" data-row="${i}" aria-label="${esc(t.title)}本次进度" value="${esc(progress)}" maxlength="2000" placeholder="记下本次进度（可选）" autocomplete="off">
    </div>`).join('');
    for(const b of $$('[data-detach]',form))b.onclick=()=>{
      const idx=+b.dataset.detach,row=rows[idx];
      const orig=source?.items.find(i=>i.taskId===row.task.id);
      const detach=()=>{
        removed.set(row.task.id,{progress:row.progress,mark:row.mark});
        rows.splice(idx,1);drawRows();choices();
      };
      if(row.progress.trim()||orig?.progress){
        confirmAction('从本次安排移除？','将移除「'+row.task.title+'」的本次进度。其他安排会保留。','移除',detach);
      }else detach();
    };
    for(const input of $$('.progress-input',form))input.oninput=()=>{rows[+input.dataset.row].progress=input.value;};
    for(const box of $$('#sessionRows input[type=checkbox]'))box.onchange=()=>{
      const row=rows[+box.dataset.row];
      row.mark=box.checked?'done':'unmarked';
      drawRows();
    };
    showContinue();drawHistory();
  }
  function available(){
    const picked=new Set(rows.map(r=>r.task.id)),key=query.value.trim().toLowerCase();
    return data.tasks.filter(t=>outcome(t)==='unmarked'&&!picked.has(t.id)&&
      (t.title+' '+groupAt(t.color).name).toLowerCase().includes(key));
  }
  function choices(){
    const q=query.value.trim(),options=available();
    $('#clearSessionQuery').hidden=!q;
    $('#sessionCreate').hidden=!q||options.some(t=>t.title===q)||rows.some(r=>r.task.title===q);
    $('#sessionChoices').innerHTML=options.map(t=>`<button type="button" data-pick="${t.id}" class="c${toneOf(t)}">
      <span>${esc(t.title)}</span><small>${esc(groupAt(t.color).name)}</small>${icon('Plus',14)}
    </button>`).join('');
    for(const b of $$('[data-pick]',form))b.onclick=()=>add(byId(b.dataset.pick));
    if(q&&!options.length&&$('#sessionCreate').hidden)$('#sessionChoices').textContent='这件事已经在本次安排中';
  }
  function add(t){
    if(t&&!rows.some(r=>r.task.id===t.id)){
      const prior=removed.get(t.id)||source?.items.find(i=>i.taskId===t.id)||seed.items.find(i=>i.taskId===t.id);
      const mark=prior?.mark??itemOutcome(t,prior);
      rows.push({task:t,progress:prior?.progress||'',mark});
    }
    query.value='';drawRows();choices();query.focus();
  }
  function addTyped(){
    const name=query.value.trim();
    if(!name)return;
    if(rows.some(r=>r.task.title===name)){add(null);return;}
    add(available().find(t=>t.title===name)||{...blank(),title:name,color:+$('#sessionGroup').value});
  }
  query.oninput=choices;
  query.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();addTyped();}
  };
  $('#clearSessionQuery').onclick=()=>{query.value='';choices();query.focus();};
  $('#createMember').onclick=addTyped;
  if(backForm)$('#backToTask').onclick=()=>{editor.replaceChildren(backForm);$('#titleField').focus();};
  if(seed.id)$('#deleteSession').onclick=()=>{
    const source=sessionById(seed.id);
    cancelOccurrence(source,source.items.length===1?source.items[0].taskId:null,true);
  };
  if(seed.id)$('#continueSession').onclick=()=>{if(form.reportValidity())saveSession(true);};
  form.onsubmit=e=>{e.preventDefault();saveSession(false);};
  function saveSession(continueLater){
    if(query.value.trim()){
      const options=available();
      if(!options.length||options.some(t=>t.title===query.value.trim()))addTyped();
      else {query.setCustomValidity('请选择已有事项、新建并加入，或清空搜索');query.reportValidity();query.setCustomValidity('');return;}
    }
    if(seed.id&&!rows.length&&sessionById(seed.id).items.length){
      $('#deleteSession').click();return;
    }
    const {start,end}=values();
    let basePlan=data;
    const cleaned=rows.map(r=>{
      let task=r.task,mark=r.mark;
      const orig=byId(task.id);
      const origItem=source?.items.find(i=>i.taskId===task.id);
      if(orig?.done&&mark!=='done'&&!(mark==='incomplete'&&origItem?.incomplete)){
        basePlan=setOccurrenceOutcome(basePlan,source,task.id,mark);
        task=basePlan.tasks.find(x=>x.id===task.id)||withOutcome(task,'unmarked');
      }else if(orig?.done){
        task=withOutcome(task,'done');
      }else if(task.done||task.incomplete){
        task=withOutcome(task,'unmarked');
      }
      if(task.extendable===false){
        const {extendable,...rest}=task;
        task=rest;
      }
      const itemMark=task.done?(mark==='incomplete'?'incomplete':(origItem?.done||origItem?.incomplete)?'done':'unmarked'):mark;
      return {task,progress:r.progress.trim(),mark:itemMark};
    });
    const s={id:seed.id||Planner.id(),title:seed.title||'',...(timed?{start,end}:{day:date.value}),
      items:cleaned.map(r=>({taskId:r.task.id,progress:r.progress,
        ...(r.mark==='done'?{done:true}:{}),...(r.mark==='incomplete'?{incomplete:true}:{})}))};
    const selected=new Map(cleaned.map(r=>[r.task.id,r.task]));
    const tasks=[...cleaned.filter(r=>!basePlan.tasks.some(x=>x.id===r.task.id)).map(r=>r.task),...basePlan.tasks.map(t=>selected.get(t.id)||t)];
    const nextPlan=Planner.putSession({...basePlan,tasks},s);
    if(seed.id){
      const prev=sessionById(seed.id);
      const detached=new Set((prev?.items||[]).map(i=>i.taskId));
      for(const item of s.items)detached.delete(item.taskId);
      for(const other of nextPlan.sessions||[])for(const i of other.items)detached.delete(i.taskId);
      if(detached.size)nextPlan.tasks=nextPlan.tasks.map(t=>detached.has(t.id)&&!t.start?{...t,extendable:true}:t);
    }
    if(!change(nextPlan,'已保存弹性安排'))return;
    const saved=sessionById(s.id);
    if(!saved){editor.close();return;}
    const openItems=saved.items.filter(i=>outcome(byId(i.taskId))==='unmarked');
    const unfinished=openItems.filter(i=>itemOutcome(byId(i.taskId),i)!=='done');
    const carry=(unfinished.length?unfinished:openItems).map(({taskId})=>({taskId}));
    if(continueLater&&carry.length){
      openFollowing(saved,carry);
      return;
    }
    editor.close();showSlot(saved);
  }
  mode(timed);drawRows();choices();
  if(!editor.open)editor.showModal();
  editor.scrollTop=0;
  (seed.id?$('.progress-input',form)||query:query).focus({preventScroll:true});
}
