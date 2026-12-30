'use strict';
let raf, suppressUntil=0, touchTimer, lastTouch=0;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
function pointAt(clientX,clientY,near=false){
  const columns=$$('.column');
  const rect=columns[0].getBoundingClientRect();
  const frame=scrollArea.getBoundingClientRect();
  const x=(clientX-rect.left)/rect.width;
  if(!near&&(x<0||x>=columns.length||clientY<frame.top-4||clientY>frame.bottom+8))return null;
  const col=columns[clamp(Math.floor(x),0,columns.length-1)];
  const y=clamp(clientY,frame.top,frame.bottom)-rect.top;
  return {day:col.dataset.day, minute:clamp(y/data.zoom*60,0,1440)};
}
function memberAt(el){
  // Leave the space above and below the task name available for moving the whole group.
  return el.matches('.bundle .session-strip')?null:el.closest('[data-member]');
}
function beginDrag(e){
  if(e.isPrimary)suppressUntil=0;
  if(e.button!==0||!e.isPrimary||e.target.closest('button,input,textarea,dialog,select')||$('dialog[open]'))return;
  const hit=e.target.closest('.task-row,.event,.day-list');
  const col=e.target.closest('.column');
  if(!hit&&!col)return;
  const session=hit?.dataset.session&&sessionById(hit.dataset.session);
  const row=memberAt(e.target);
  const member=row?.dataset.member;
  if(session?.day&&!member)return;
  const part=member&&(session.day||session.items.length>1);
  const t=part?byId(member):session?{...session,duration:duration(session.start,session.end)}:hit?byId(hit.dataset.id):null;
  const touch=e.pointerType==='touch';
  const kind=!hit?'new':part?'part':!col?'inbox':e.target.dataset.edge||'move';
  const origin=pointAt(e.clientX,e.clientY,true);
  drag={kind,t,hit:part?row:hit,origin,px:e.clientX,py:e.clientY,x:e.clientX,y:e.clientY,active:false,
        continuing:kind==='inbox'&&canContinue(t),
        member,source:session,
        touch,id:e.pointerId, result:null,returning:false,wasSide:document.body.classList.contains('show-side')};
  if(touch) {
    lastTouch=Date.now();
    touchTimer=setTimeout(()=>{if(drag&&!drag.active)startMoving();},320);
  }
}
function dragCaption(d){
  if(d.dayTarget){
    if(d.kind==='part'&&d.source?.day===d.dayTarget&&d.source.items.length===1)return '拖到其他天或时间轴';
    if(d.kind==='part')return '移至 '+pretty(d.dayTarget)+' · 当天';
    return (d.continuing?'续排 · ':'放到 ')+pretty(d.dayTarget)+' · 当天';
  }
  if(d.kind==='part'){
    if(d.returning)return '只取消本次安排';
    if(d.join)return '移入「'+sessionName(d.join)+'」';
    return d.result?'移动 · '+rangeText(d.result):'单独移动这一项';
  }
  if(d.join)return (d.continuing?'续排到':'加入')+'「'+sessionName(d.join)+'」';
  if(d.result)return (d.continuing?'续排 · ':'')+rangeText(d.result);
  return d.continuing?'续排 · 保留原安排':groupAt(d.t.color).name+' · '+rangeText(d.t);
}
function clearDropTargets(){
  for(const el of $$('.day-drop-target')){
    el.classList.remove('day-drop-target');
    delete el.dataset.dropHint;
  }
}
function highlightDayTarget(day,hint){
  const head=$('.date-head[data-jump="'+day+'"]');
  if(head){
    head.classList.add('day-drop-target');
    head.dataset.dropHint=hint;
  }
  const cell=$('.day-list-cell[data-day="'+day+'"]');
  if(cell)cell.classList.add('day-drop-target');
}
function liftRow(d){
  const bounds=d.hit.getBoundingClientRect();
  const card=document.createElement('div');
  card.className='drag-card c'+toneOf(d.t);
  card.setAttribute('aria-hidden','true');
  card.style.width=Math.min(246,Math.max(198,bounds.width),innerWidth-16)+'px';
  card.innerHTML=`${highlightFrame(d.t,true)}<b>${esc(d.t.title)}</b><small>${icon('Clock3',13)}<span></span></small>`;
  document.body.appendChild(card);
  d.card=card;
  d.caption=$('small span',card);
  d.caption.textContent=dragCaption(d);
  d.width=card.offsetWidth;
  d.height=card.offsetHeight;
  d.grabX=(d.px-bounds.left)*d.width/bounds.width;
}
function moveLiftedRow(d){
  const x=clamp(d.x-d.grabX,8,innerWidth-d.width-8);
  const y=clamp(d.y-d.height-(d.touch?28:7),8,innerHeight-d.height-8);
  d.card.style.transform=`translate3d(${x}px,${y}px,0)`;
  const caption=dragCaption(d);
  if(d.caption.textContent!==caption)d.caption.textContent=caption;
}
function startMoving(){
  drag.active=true;
  if(drag.kind==='inbox'||drag.kind==='part'){
    liftRow(drag);
    if(drag.kind==='inbox'&&mobile.matches)toggleSide(false);
  }
  drag.hit?.classList.add('picked');
  document.body.classList.add('moving');
  if(drag.kind==='move'||drag.kind==='part'){
    const group=drag.source&&!drag.member&&drag.source.items.length>1;
    const plainDay=Planner.isPlainSession(drag.t,drag.source);
    $('#returnZone b').textContent=group?'取消整组这次安排':drag.source&&!plainDay?'取消这次安排':'放回待办';
    $('#returnZone span:last-child').textContent=drag.source&&!plainDay?'保留事项和其他日期的安排':'保留分组、时长和备注';
    document.body.classList.add('can-return');
  }
  try{document.body.setPointerCapture(drag.id);}catch{}
  preview();
  function scrollIfNeeded(){
    if(!drag?.active)return;
    const rect=scrollArea.getBoundingClientRect();
    // Leaving the date-only list crosses the upper scroll zone. Keep the grid still until entered.
    if(drag.y>=rect.top+38)drag.enteredGrid=true;
    if(!drag.join&&!drag.dayTarget&&drag.y>=rect.top&&(!drag.source?.day||drag.enteredGrid)&&drag.x>rect.left && drag.x<rect.right){
      const pixels=drag.y<rect.top+38?-Math.min(12,(rect.top+38-drag.y)/4):
        drag.y>rect.bottom-38?Math.min(12,(drag.y-rect.bottom+38)/4):0;
      if(pixels){
        const before=scrollArea.scrollTop;
        scrollArea.scrollTop+=pixels;
        if(scrollArea.scrollTop!==before)preview();
      }
    }
    raf=requestAnimationFrame(scrollIfNeeded);
  }
  raf=requestAnimationFrame(scrollIfNeeded);
}
function handleMove(e){
  if(!drag||drag.id!==e.pointerId)return;
  const d=drag;
  d.x=e.clientX;d.y=e.clientY;
  if(!d.active){
    if(Math.hypot(d.x-d.px,d.y-d.py)<5)return;
    if(d.touch){cancelDrag();return;}
    startMoving();
  }
  if(e.cancelable)e.preventDefault();
  preview();
}
function newTimes(d,point){
  const {t,origin,kind}=d;
  const {day,minute:m}=point;
  const step=data.step;
  const snap=n=>Math.round(n/step)*step;
  if(kind==='inbox'||kind==='part'){
    const pos=clamp(snap(m),0,1440-step);
    return scheduled(t,columnPoint(day,pos),columnPoint(day,pos+t.duration));
  }
  if(kind==='new'){
    const first=clamp(snap(origin.minute),0,1440-step);
    const last=snap(m);
    const a=Math.min(first,last), b=last===first?first+step:Math.max(last,first);
    return {start:columnPoint(origin.day,a),end:columnPoint(origin.day,b),title:'新建事项',color:data.groups[0].id};
  }
  const delta=snap(m-origin.minute);
  if(kind==='move'){
    const start=columnOffset(t.start,origin.day)+delta;
    return scheduled(t,columnPoint(day,start),columnPoint(day,start+t.duration));
  }
  const a=columnOffset(t.start,origin.day),b=columnOffset(t.end,origin.day);
  const min=Math.min(t.duration,step);
  if(kind==='start')return scheduled(t,columnPoint(origin.day,clamp(a+delta,0,b-min)),t.end);
  return scheduled(t,t.start,columnPoint(origin.day,clamp(b+delta,a+min,1440)));
}
function dragLabel(d,text){
  const label=$('#draglabel');
  label.hidden=false;
  label.textContent=text;
  label.style.left=clamp(d.x+14,6,innerWidth-label.offsetWidth-8)+'px';
  label.style.top=Math.max(6,d.y-43)+'px';
}
function preview(){
  const d=drag;
  $$('.ghost').forEach(el=>el.remove());
  $('#draglabel').hidden=true;
  d.result=null;
  const sidebarRect=sidebar.getBoundingClientRect();
  d.returning=(d.kind==='move'||d.kind==='part')&&sidebarRect.width>0&&d.x>=sidebarRect.left&&d.x<sidebarRect.right&&d.y>sidebarRect.top&&d.y<=sidebarRect.bottom;
  document.body.classList.toggle('returning',d.returning);
  d.target?.classList.remove('joining');
  d.join=null;
  d.dayTarget=null;
  clearDropTargets();
  if(d.returning){if(d.card)moveLiftedRow(d);return;}
  const canDropDay=d.kind==='inbox'||d.kind==='move'||d.kind==='part';
  const over=canDropDay?document.elementFromPoint(d.x,d.y):null;
  if(canDropDay&&over){
    const head=over.closest('.date-head[data-jump]');
    if(head){
      const day=head.dataset.jump;
      const sameSingleDay=d.kind==='part'&&d.source?.day===day&&d.source.items.length===1;
      d.dayTarget=day;
      highlightDayTarget(day,sameSingleDay?'当前日期':d.continuing?'续排当天':'放到当天');
      if(d.card)moveLiftedRow(d);
      else dragLabel(d,pretty(day)+' · 放到当天');
      return;
    }
  }
  if(d.kind==='inbox'||d.kind==='part'||(d.kind==='move'&&d.member)){
    d.target=over?.closest('[data-session]:not(.plain-day)');
    if(d.target&&d.target.dataset.session!==d.source?.id){
      d.join=sessionById(d.target.dataset.session);
      d.target.classList.add('joining');
      if(d.card)moveLiftedRow(d);
      else dragLabel(d,'移入「'+sessionName(d.join)+'」');
      return;
    }
    if(d.kind==='part'&&d.target&&d.hit.contains(over)){
      moveLiftedRow(d);return;
    }
  }
  if(canDropDay&&over){
    const cell=over.closest('.day-list-cell[data-day]');
    if(cell){
      const day=cell.dataset.day;
      if(d.kind==='part'&&d.source?.day===day&&d.source.items.length===1){
        moveLiftedRow(d);return;
      }
      d.dayTarget=day;
      highlightDayTarget(day,d.continuing?'续排当天':'放到当天');
      if(d.card)moveLiftedRow(d);
      else dragLabel(d,pretty(day)+' · 放到当天');
      return;
    }
  }
  const point=pointAt(d.x,d.y,['start','end','new'].includes(d.kind));
  if(point)d.result=newTimes(d,point);
  if(d.card)moveLiftedRow(d);
  if(!point)return;
  const result=d.result;
  for(const col of $$('.column')){
    const date=col.dataset.day;
    const a=Math.max(0,columnOffset(result.start,date)), b=Math.min(1440,columnOffset(result.end,date));
    if(b<=a)continue;
    col.insertAdjacentHTML('beforeend',`<div class="ghost c${toneOf(result)}${d.card?' drop-slot':''}" style="top:${a*data.zoom/60}px;height:${Math.max(5,(b-a)*data.zoom/60)}px">${d.card?'':esc(result.items?sessionName(result):result.title)}</div>`);
  }
  if(d.card)return;
  dragLabel(d,pretty(result.start)+'  '+hours(result));
}
function cancelDrag(){
  clearTimeout(touchTimer);
  cancelAnimationFrame(raf);
  const d=drag;
  drag=null;
  if(d?.active){
    suppressUntil=performance.now()+130;
    if(document.body.hasPointerCapture(d.id))document.body.releasePointerCapture(d.id);
    $$('.ghost').forEach(el=>el.remove());
    d.card?.remove();
    d.target?.classList.remove('joining');
    clearDropTargets();
    d.hit?.classList.remove('picked');
    document.body.classList.remove('moving','can-return','returning');
    $('#draglabel').hidden=true;
  }
}
function finishDrag(e){
  const d=drag;if(!d||d.id!==e.pointerId)return;
  if(d.active){d.x=e.clientX;d.y=e.clientY;preview();}
  cancelDrag();
  if(!d.active){
    if(d.touch&&d.t){
      suppressUntil=performance.now()+350;
      if(d.member)openEditor(byId(d.member),null,null,d.source);
      else editCard(d.hit);
    }
    return;
  }
  if(d.join&&d.source)moveSessionItem(d.source,d.member,d.join);
  else if(d.join)joinSession(d.join,d.t);
  else if(d.dayTarget){
    const day=d.dayTarget;
    if(d.kind==='inbox'){
      if(d.continuing||d.t.extendable===true)continueByDropDay(d.t,day);
      else{
        const existingDay=Planner.ordinaryDay(d.t,sessionsFor(d.t));
        if(existingDay&&existingDay.day===day)return;
        if(!existingDay&&sessionsFor(d.t).some(s=>s.day===day)){
          toast(pretty(day)+' 当天已经安排了「'+d.t.title+'」');return;
        }
        change(Planner.arrangeTask(data,d.t,existingDay,{day},false,Planner.occurrenceProgress(d.t,existingDay)),'已放到 '+pretty(day)+' · 当天');
      }
    }else if(d.kind==='part'){
      if(d.source?.day===day&&d.source.items.length===1)return;
      if(Planner.isPlainSession(d.t,d.source)){
        change(Planner.arrangeTask(data,d.t,d.source,{day},false,Planner.occurrenceProgress(d.t,d.source)),'已将「'+d.t.title+'」移至 '+pretty(day)+' · 当天');
      }else if(sessionsFor(d.t).some(s=>s.id!==d.source.id&&s.day===day)){
        toast(pretty(day)+' 当天已经安排了「'+d.t.title+'」');
      }else moveSessionItem(d.source,d.member,{day});
    }else if(d.kind==='move'){
      if(d.source){
        const conflict=d.source.items.find(i=>sessionsFor(byId(i.taskId)).some(s=>s.id!==d.source.id&&s.day===day));
        if(conflict){toast(pretty(day)+' 当天已经安排了「'+byId(conflict.taskId).title+'」');return;}
        change(Planner.putSession(data,{id:d.source.id,title:d.source.title,day,items:d.source.items}),'已放到 '+pretty(day)+' · 当天');
      }else{
        if(sessionsFor(d.t).some(s=>s.day===day)){
          toast(pretty(day)+' 当天已经安排了「'+d.t.title+'」');return;
        }
        change(Planner.arrangeTask(data,d.t,null,{day},false,d.t.progress||''),'已放到 '+pretty(day)+' · 当天');
      }
    }
  }else if(d.returning&&d.source)cancelOccurrence(d.source,d.member||null);
  else if(d.returning){
    folded.delete(d.t.color);
    change(Planner.cancelPlacement(data,null,d.t.id),'已取消「'+groupAt(d.t.color).name+'」中的时间安排');
  }else if(d.result){
    const r=d.result;
    if(d.kind==='new')openEditor(null,r.start,r.end);
    else if(d.kind==='part'){
      if(Planner.isPlainSession(d.t,d.source)){
        change(Planner.arrangeTask(data,d.t,d.source,{start:r.start,end:r.end},false,Planner.occurrenceProgress(d.t,d.source)),'已安排在 '+rangeText(r));
      }else moveSessionItem(d.source,d.member,{start:r.start,end:r.end});
    }else if(r.items){
      if(d.t.start!==r.start||d.t.end!==r.end)change(Planner.putSession(data,r),'已调整弹性时段');
    }else if(d.continuing||d.t.extendable===true)continueByDrop(d.t,r);
    else{
      const existingDay=d.kind==='inbox'&&Planner.ordinaryDay(d.t,sessionsFor(d.t));
      if(existingDay){
        change(Planner.arrangeTask(data,d.t,existingDay,{start:r.start,end:r.end},false,Planner.occurrenceProgress(d.t,existingDay)),'已安排在 '+rangeText(r));
      }else if(d.t.start!==r.start||d.t.end!==r.end)updateTask(r,'已安排在 '+rangeText(r));
    }
  }else if(d.wasSide&&mobile.matches) toggleSide(true);
}
document.addEventListener('pointerdown',beginDrag);
document.addEventListener('pointermove',handleMove);
document.addEventListener('pointerup',finishDrag);
document.addEventListener('pointercancel',cancelDrag);
document.addEventListener('touchmove',e=>{if(drag?.active&&e.cancelable)e.preventDefault();},{passive:false});
window.addEventListener('blur',cancelDrag);
document.addEventListener('click',e=>{
  if(performance.now()<suppressUntil){e.stopImmediatePropagation();e.preventDefault();return;}
  if(!e.target.closest('#picker,#dateBtn'))$('#picker').hidden=true;
},true);
function editCard(hit){
  const item=byId(hit.dataset.id)||sessionById(hit.dataset.id);
  if(hit.classList.contains('event'))openEditor(item,null,null,null);
  else openEditor(item);
}
document.addEventListener('dblclick',e=>{
  if(performance.now()<suppressUntil||Date.now()-lastTouch<700||e.target.closest('button,input,dialog,textarea'))return;
  const hit=e.target.closest('[data-id]');
  const member=memberAt(e.target);
  if(member&&hit)openEditor(byId(member.dataset.member),null,null,sessionById(hit.dataset.id));
  else if(hit)editCard(hit);
  else if(e.target.closest('.day-list-cell[data-day]')&&!e.target.closest('.day-list')){
    openEditor(null,e.target.closest('.day-list-cell[data-day]').dataset.day);
  }
  else if(e.target.closest('.column')){
    const p=pointAt(e.clientX,e.clientY);
    if(p){
      const start=clamp(Math.floor(p.minute/data.step)*data.step,0,1440-data.step);
      openEditor(null,columnPoint(p.day,start),columnPoint(p.day,start+60));
    }
  }
});
document.addEventListener('click',e=>{
  const btn=e.target.closest('button');
  if(!btn){
    const list=e.target.closest('.day-list');
    if(list){
      const s=sessionById(list.dataset.session),member=e.target.closest('[data-member]');
      if(member)openEditor(byId(member.dataset.member),null,null,s);
      else openEditor(s);
    }
    return;
  }
  const d=btn.dataset;
  if(btn.hasAttribute('data-close'))btn.closest('dialog').close();
  else if(d.done)toggleDone(d.done,'done',d.slot||null,btn.closest('.task-row,.result')?'task':'occurrence');
  else if(d.incomplete)toggleDone(d.incomplete,'incomplete',d.slot||null,btn.closest('.task-row,.result')?'task':'occurrence');
  else if(d.edit)openEditor(byId(d.edit));
  else if(d.marker){const m=markerById(d.marker);if(m)openMarkerEditor(m);}
  else if(d.markersDay)openDayMarkers(d.markersDay);
  else if(d.openSession)openEditor(sessionById(d.openSession));
  else if(d.dueDay)openLibrary(d.dueDay);
  else if(d.locateDeadline){
    const at=deadlineAt(byId(d.locateDeadline).deadline);
    library.close();if(mainView!=='week')setMainView('week');if(mobile.matches)toggleSide(false);
    jump(columnDate(at),dayCount,columnOffset(at));
  }
  else if(d.quick!=null) toggleQuick(+d.quick);
  else if(d.fold!=null){
    const k=+d.fold;
    const fold=()=>{
      if(openGroup===k)openGroup=-1;
      if(folded.has(k))folded.delete(k);else folded.add(k);
      renderSide();
    };
    if(openGroup===k)finishQuick(fold);else fold();
  }else if(d.count)jump(weekDay,+d.count);
  else if(d.jump)jump(d.jump,dayCount===1?7:1);
  else if(d.locate){
    const task=slotFor(byId(d.locate));
    library.close();if(mainView!=='week')setMainView('week');if(mobile.matches)toggleSide(false);
    if(task.items){showSlot(task);return;}
    jump(columnDate(task.start),dayCount,columnOffset(task.start));
    const card=$('.event[data-id="'+task.id+'"]');
    card?.focus({preventScroll:true});card?.classList.add('flash');
    setTimeout(()=>card?.classList.remove('flash'),1800);
  }
});
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented||e.isComposing||e.keyCode===229)return;
  if(e.key==='Escape'){cancelDrag();$('#picker').hidden=true;return;}
  if(drag||DesktopMonth.dragging()||$('dialog[open]')||e.target.isContentEditable||e.target.closest('input,textarea,select'))return;
  const key=e.key.toLowerCase();
  const modifier=e.ctrlKey||e.metaKey;
  if(modifier&&key==='z'){e.preventDefault();undo();}
  else if(modifier&&key==='k'){e.preventDefault();openLibrary();}
  else if(e.altKey&&!modifier&&!e.shiftKey&&/^[123]$/.test(key)){
    e.preventDefault();setMainView(viewNames[Number(key)-1],{focus:true});
  }
  else if(mainView!=='week'){
    if(mainView==='month'&&!modifier&&!e.altKey)DesktopMonth.keys(e);
  }
  else if(!modifier&&!e.altKey&&key==='n'){e.preventDefault();openEditor();}
  else if(!modifier&&!e.altKey&&key==='m'){e.preventDefault();openMarkerEditor(null,null,true);}
  else if(key==='enter'&&e.target.dataset.id)editCard(e.target);
  else if(!modifier&&key==='arrowright')movePage(1);
  else if(!modifier&&key==='arrowleft')movePage(-1);
});
$('#today').onclick=()=>{jump(columnDate());scrollStart();};
$('#prev').onclick=()=>movePage(-1);
$('#next').onclick=()=>movePage(1);
$('#undo').onclick=undo;
$('#newMarker').onclick=()=>openMarkerEditor(null,null,true);
$('#newTask').onclick=()=>openEditor();
$('#calendar').addEventListener('contextmenu',e=>{
  if(drag?.active||$('dialog[open]'))return;
  const head=e.target.closest('.date-head[data-jump]');
  if(head){
    e.preventDefault();
    openEditor(null,head.dataset.jump);
    return;
  }
  const cell=e.target.closest('.day-list-cell[data-day]');
  if(cell&&!e.target.closest('.day-list')){
    e.preventDefault();
    openEditor(null,cell.dataset.day);
  }
});
grid.addEventListener('contextmenu',e=>{
  if(drag?.active||$('dialog[open]')||e.target.closest('.marker-caption,.deadline-caption'))return;
  const col=e.target.closest('.column');
  if(!col)return;
  const p=pointAt(e.clientX,e.clientY);
  if(!p)return;
  e.preventDefault();
  const snapped=clamp(Math.round(p.minute/data.step)*data.step,0,1440-data.step);
  openMarkerEditor(null,columnPoint(p.day,snapped),true);
});
$('#allBtn').onclick=$('#searchBtn').onclick=()=>openLibrary();
$('#settingsBtn').onclick=$('#saveInfo').onclick=openSettings;
$('#helpBtn').onclick=openHelp;
$('#collapse').onclick=$('#mobileCover').onclick=$('#closeSide').onclick=()=>toggleSide(false);
$('#expand').onclick=()=>toggleSide(true);
$('#dateBtn').onclick=()=>{
  const p=$('#picker');p.hidden=!p.hidden;
  if(!p.hidden){calendarMonth=weekDay.slice(0,7)+'-01';drawPicker();}
};
$('#picker').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.dir){
    const d=dateObj(calendarMonth);
    d.setMonth(d.getMonth()+Number(b.dataset.dir));
    calendarMonth=dateKey(d);drawPicker();
  }else if(b.dataset.date)jump(b.dataset.date);
};
function refreshClock(){
  if(drag||DesktopMonth.dragging())return;
  const now=nowKey();
  if(now===currentMin)return;
  const newDay=columnDate(now)!==prevToday;
  const deadlinesChanged=now.slice(0,10)!==currentMin.slice(0,10)||
    data.tasks.some(t=>t.deadline&&deadlineState(t,currentMin)!==deadlineState(t,now));
  currentMin=now;prevToday=columnDate(now);
  if(mainView!=='week'){
    if(newDay&&mainView==='month')DesktopMonth.render();
    if(deadlinesChanged&&mainView==='memos')DesktopMemos.refreshStats();
    return;
  }
  if(newDay||deadlinesChanged)timeGrid();else showNow();
  if(!$('#quickForm input')?.value)renderSide();
  if(library.open&&deadlinesChanged)renderLibrary();
}
window.addEventListener('resize',()=>{
  $('#picker').hidden=true;
  if(mainView==='week')alignDayColumns();
});
window.addEventListener('storage',e=>{
  if(nativeStore||e.key!==storeKey||e.newValue===lastSaved)return;
  if(hasViewDraft()||editor.open||manager.open)viewError('其他窗口已更新。保存时会尝试合并，冲突时请复制草稿。');
  syncDesktop();
});
// Session submission reads the committed session immediately to decide which
// members to carry forward. Run its whole synchronous handler under the lock.
if(!nativeStore){
  function submitSession(e){
    if(insideWrite||releaseWrite)return;
    const target=e.type==='submit'?e.target.closest('#sessionForm'):e.target.closest('#continueSession');
    if(!target)return;
    e.preventDefault();e.stopPropagation();
    withPlanWrite(()=>{
      if(!editor.open||!target.isConnected)return;
      if(e.type==='submit')target.requestSubmit();else target.click();
    });
  }
  editor.addEventListener('submit',submitSession,true);
  editor.addEventListener('click',submitSession,true);
}
window.addEventListener('beforeunload',e=>{
  if(!pendingWrite&&$('#quickForm input')?.value.trim())$('#quickForm').requestSubmit();
  if(pendingWrite||saveFailure||hasViewDraft()||editor.open||manager.open){e.preventDefault();e.returnValue='';}
});
window.addEventListener('pagehide',()=>DesktopAI.dispose());
for(const b of $$('#mainViews button'))b.onclick=()=>setMainView(b.dataset.mainView);
$('#viewSave').onclick=$('#viewSettings').onclick=()=>openSettings();
// A change in whitespace, property order or explicit empty collections alone
// must not rotate a backup, revision or baseline.
function needsMigration(){
  if(!raw)return true;
  if(raw===Planner.serialize(data))return false;
  const old=JSON.parse(raw.replace(/^\uFEFF/,''));
  const canonical=v=>JSON.stringify(v,(_,row)=>row&&typeof row==='object'&&!Array.isArray(row)?
    Object.fromEntries(Object.keys(row).sort().map(k=>[k,row[k]])):row);
  return canonical(Planner.wire(old))!==canonical(Planner.wire(data));
}
lastSaved=raw;
if(!readFailed&&needsMigration())withPlanWrite(()=>{
  const saved=save();
  if(!saved)return;
  data=saved.next;
  if(saved.disk)render();
});
else saveState();
prepareWrite();
restoreAppIcon();
restoreView();
render();
if(mainView==='week')scrollStart();
else weekScroll=[Math.max(0,scrollMinute(data.startHour)*data.zoom/60-14),0,0];
window.__MERIDIAN_READY__=true;
setInterval(refreshClock,15000);
window.addEventListener('focus',refreshClock);
if(nativeStore)window.addEventListener('focus',syncDesktop);
