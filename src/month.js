'use strict';
const DesktopMonth=(()=>{
  const root=$('#monthView'),P=Planner;
  let month,carry,dialog;
  const monthText=ym=>ym.slice(0,4)+' 年 '+Number(ym.slice(5))+' 月';
  const dayButton=d=>$('[data-month-day="'+d+'"]',root);
  const rate=d=>d.completion===null?'—':Math.round(100*d.completion)+'%';
  const durationLabel=n=>(n>=60?Math.floor(n/60)+' 小时 ':'')+(n%60||!n?n%60+' 分钟':'');
  function cell(d){
    const holiday=d.marks.map(m=>m.name).join(' · ');
    const label=[d.date,holiday,d.lunar,durationLabel(d.busyMinutes),d.total+' 安排项次',rate(d),
      '截止 '+d.ddlCount,'时间点 '+d.markerCount,...d.previews.map(p=>p.title)].filter(Boolean).join('，');
    const value=monthMetric==='completion'?rate(d):d.busyMinutes?Math.floor(d.busyMinutes/60)+':'+String(d.busyMinutes%60).padStart(2,'0'):'';
    return `<button class="mv-cell heat-${d.level}${d.inMonth?'':' adjacent'}" data-month-day="${d.date}"
      ${d.valid?'':'disabled'} ${d.today?'aria-current="date"':''} title="${esc(label)}" aria-label="${esc(label)}">
      <span class="mv-date"><b>${+d.date.slice(-2)}</b>${d.ddlCount?`<strong>● ${d.ddlCount}</strong>`:''}
        <small class="${holiday?'festival':''}">${esc(holiday||d.lunar||'')}</small></span>
      ${d.previews.map(p=>`<span class="mv-preview c${groupAt(p.groupId).tone}">${p.outcome==='done'?'✓ ':p.outcome==='incomplete'?'× ':''}${esc(p.title)}</span>`).join('')}
      <small class="mv-cell-foot">${monthMetric==='off'?'':value}<span>${d.total>2?'+'+(d.total-2):''}</span></small>
    </button>`;
  }
  function goalCard(g){
    const group=groupAt(g.groupId);
    return `<article data-month-goal="${g.id}" class="c${group.tone}">
      <div class="mv-goal-row"><input type="checkbox" aria-label="完成月计划" ${g.done?'checked':''}>
      <button data-month-edit class="mv-name">${esc(g.title)}</button>
      <button data-month-handle aria-label="拖入日历或点击排入某天" title="拖到日历定日期，按住 Shift 指定时段">⠿</button></div>
      <small>${esc(group.name)}${g.done?' · 完成于 '+new Date(g.doneAt).toLocaleString():''}</small>
      ${g.progress?`<p class="mv-body">${esc(g.progress)}</p>`:''}
      ${g.notes?`<details><summary>说明</summary><p class="mv-body">${esc(g.notes)}</p></details>`:''}
      <div class="mv-actions"><button data-month-todo>转待办</button><button data-month-plan>排入某天</button>
        <button data-month-edit>编辑</button><button data-month-delete>删除</button></div></article>`;
  }
  function render(){
    month??=(weekDay||columnDate()).slice(0,7);
    const {weeks,totals}=MonthUtils.grid(data,month,{metric:monthMetric});
    const order=new Map(data.groups.map((g,i)=>[g.id,i]));
    const goals=data.monthlyGoals.filter(g=>g.month===month).sort((a,b)=>
      order.get(a.groupId)-order.get(b.groupId)||a.done-b.done||b.createdAt.localeCompare(a.createdAt)||(a.id<b.id?-1:1));
    const scroll=$('.mv-goals',root)?.scrollTop||0;
    root.innerHTML=`<section class="mv-month">
      <div class="mv-actions mv-month-nav">
        <h2>${monthText(month)}</h2>
        <button aria-label="上个月" data-month-shift="-1" ${MonthUtils.shiftMonth(month,-1)?'':'disabled'}>${icon('ChevronLeft')}</button>
        <button data-month-shift="0">本月</button>
        <button aria-label="下个月" data-month-shift="1" ${MonthUtils.shiftMonth(month,1)?'':'disabled'}>${icon('ChevronRight')}</button>
        <span class="grow"></span><label>热力
        <select data-month-metric>${['日程时长','完成率','关'].map((x,i)=>`<option value="${['minutes','completion','off'][i]}">${x}</option>`).join('')}</select></label>
        ${monthMetric==='off'?'':heatLegend(monthMetric==='minutes'?'0、1、120、240、360 分钟起':'无安排、0%、25%、50%、100% 起')}
      </div>
      <div class="mv-totals"><b>${durationLabel(totals.busyMinutes)}</b> · ${totals.total} 安排项次 · 已完成 ${totals.done}（${rate(totals)}） · 没完成 ${totals.incomplete} · 未标记 ${totals.unmarked}</div>
      <small>日程按早 6 点分日，完成率按安排项次计算</small>
      <div class="mv-grid"><span></span>${Array.from('一二三四五六日',s=>'<span>周'+s+'</span>').join('')}
      ${weeks.map(w=>`<small title="${esc(w.academic?.tooltip||'')}">${esc(w.academic?.label||'').split(' · ').map(s=>'<span>'+s+'</span>').join('')}</small>${w.days.map(cell).join('')}`).join('')}</div>
    </section><section class="mv-goals">
      <div class="mv-actions"><h2>本月整体计划</h2><small>${goals.filter(g=>g.done).length} / ${goals.length}</small>
      <button class="mv-accent" data-month-add>＋ 新增</button></div>
      <button data-month-review>复盘本月</button>
      ${goals.map(goalCard).join('')||'<p>还没有计划。想在这个月做点什么？</p>'}
    </section>`;
    $('[data-month-metric]',root).value=monthMetric;
    $('.mv-goals',root).scrollTop=scroll;
  }
  function move(delta,focus){
    const next=delta?MonthUtils.shiftMonth(month,delta):columnDate().slice(0,7);
    if(!next)return;
    month=next;
    render();
    if(focus)(dayButton(month+focus)||dayButton(month+'-01'))?.focus();
  }
  function keys(e){
    const date=e.target.dataset.monthDay;
    if(date&&['PageUp','PageDown'].includes(e.key)){
      e.preventDefault();move(e.key==='PageUp'?-1:1,date.slice(7));return;
    }
    const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}[e.key];
    if(!delta||!date&&Math.abs(delta)>1)return;
    e.preventDefault();
    if(!date)return move(delta);
    const target=shift(date,delta);
    if(!validDate(target))return;
    if(!dayButton(target)){month=target.slice(0,7);render();}
    dayButton(target)?.focus();
  }
  function openGoal(id){
    const goal=id?data.monthlyGoals.find(g=>g.id===id):null;
    if(id&&!goal)return;
    const g=goal||{month:month||weekDay.slice(0,7),title:'',progress:'',notes:'',groupId:data.groups[0].id};
    const box=dialog=mvDialog(goal?'编辑月计划':'新增月计划',`<form class="mv-form">
      <label>标题<input name="title" required autofocus></label>
      <div class="mv-pair"><label>月份<input type="month" name="month" required min="1900-01" max="2199-12"></label>
      <label>分组<select name="groupId">${data.groups.map(o=>`<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select></label></div>
      <label>说明<textarea rows="4" name="notes"></textarea></label>
      <label>本月进度<textarea rows="2" name="progress"></textarea></label>
      <label><input type="checkbox" name="done"> 已完成</label>
      <div data-mv-size></div><button class="mv-accent" data-month-save>保存计划</button></form>`,'mv-goal-editor');
    const form=$('form',box),fields=form.elements;
    for(const key of ['title','month','groupId','notes','progress'])fields.namedItem(key).value=g[key];
    fields.done.checked=!!g.done;
    function project(){
      const patch={...Object.fromEntries(new FormData(form)),groupId:+fields.groupId.value,done:fields.done.checked};
      return (id?P.updateMonthlyGoal(data,id,patch):P.createMonthlyGoal(data,patch)).plan;
    }
    watchCapacity(form,project);
    form.onsubmit=async e=>{
      e.preventDefault();
      if(await mvSave(project,'月计划已保存')){
        box.close();
        month=fields.month.value;
        render();
      }
    };
  }
  function schedule(goalId,day=columnDate().startsWith(month)?columnDate():month+'-01',timed=false,sourceRevision=lastSaved){
    const box=dialog=mvDialog('排入某天',`<form class="mv-form">
      <select aria-label="安排方式" name="mode"><option value="date">只定日期</option><option value="time">指定时段</option></select>
      <label>日期<input type="date" name="day" value="${day}"></label>
      <label>实际开始<input type="datetime-local" name="start" value="${day}T09:00"></label>
      <label>实际结束<input type="datetime-local" name="end" value="${day}T10:00"></label>
      <p>可跨月安排。凌晨 6 点前的时段显示在前一天。</p>
      <div data-mv-size></div><button class="mv-accent">生成独立事项</button></form>`);
    const form=$('form',box),f=form.elements,range=()=>f.mode.value==='time'?{start:f.start.value,end:f.end.value}:{day:f.day.value};
    f.mode.value=timed?'time':'date';
    f.mode.onchange=()=>{
      for(const field of [f.day,f.start,f.end])field.parentNode.hidden=(field===f.day)===(f.mode.value==='time');
    };
    f.mode.onchange();
    watchCapacity(form,()=>P.makeTask(data,{goalId},range()).plan)();
    form.onsubmit=async e=>{e.preventDefault();if(await convertRecord({goalId},range(),null,sourceRevision))box.close();};
  }
  root.onchange=async e=>{
    if(e.target.matches('[data-month-metric]')){
      monthMetric=e.target.value;persistView();render();return;
    }
    const id=e.target.closest('[data-month-goal]')?.dataset.monthGoal;
    if(id&&!await mvSave(()=>P.updateMonthlyGoal(data,id,{done:e.target.checked}).plan,'月计划已更新'))e.target.checked=!e.target.checked;
  };
  root.onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn||btn.disabled||e.detail>1)return;
    const d=btn.dataset,id=btn.closest('[data-month-goal]')?.dataset.monthGoal;
    if(d.monthDay)setMainView('week',{date:d.monthDay});
    else if(d.monthShift!=null)move(+d.monthShift);
    else if(d.monthAdd!=null)openGoal();
    else if(d.monthReview!=null)DesktopAI.review(month);
    else if(d.monthEdit!=null)openGoal(id);
    else if(d.monthTodo!=null)convertRecord({goalId:id},null);
    else if(d.monthPlan!=null||d.monthHandle!=null)schedule(id);
    else if(d.monthDelete!=null){
      const g=data.monthlyGoals.find(g=>g.id===id),base=lastSaved;
      confirmAction('删除月计划？','「'+g.title+'」已排入日程的独立事项会保留。','删除',()=>{
        if(!viewCurrent(base))return;
        mvSave(()=>P.removeMonthlyGoal(data,id),'已删除月计划');
      });
    }
  };
  // Pointer capture keeps the nonce entirely in this document. A DataTransfer
  // from another tab, an OS file or a pasted string can never start a drop.
  function clear(){
    carry=null;
    $('.mv-drop',root)?.classList.remove('mv-drop');
    root.classList.remove('mv-carry');
  }
  root.onpointerdown=e=>{
    const handle=e.target.closest('[data-month-handle]');
    if(!handle||e.button||!e.isPrimary)return;
    carry={goalId:handle.closest('article').dataset.monthGoal,sourceRevision:lastSaved,nonce:Symbol(),pointer:e.pointerId,x:e.clientX,y:e.clientY};
    handle.setPointerCapture(e.pointerId);
  };
  const hit=e=>document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-month-day]:enabled');
  root.onpointermove=e=>{
    if(!carry||e.pointerId!==carry.pointer)return;
    if(!carry.active&&Math.hypot(e.clientX-carry.x,e.clientY-carry.y)<5)return;
    carry.active=true;
    root.classList.add('mv-carry');
    $('.mv-drop',root)?.classList.remove('mv-drop');
    hit(e)?.classList.add('mv-drop');
  };
  root.onpointerup=e=>{
    if(!carry||e.pointerId!==carry.pointer)return;
    const d=carry,day=hit(e)?.dataset.monthDay;
    clear();
    if(!d.active)return;
    suppressUntil=performance.now()+150;
    if(!day||!viewCurrent(d.sourceRevision)||!data.monthlyGoals.some(g=>g.id===d.goalId))return;
    if(e.shiftKey)schedule(d.goalId,day,true,d.sourceRevision);
    else convertRecord({goalId:d.goalId},{day},null,d.sourceRevision);
  };
  root.onpointercancel=root.onlostpointercapture=clear;
  function cancel(){if(carry){suppressUntil=performance.now()+200;clear();}}
  window.addEventListener('blur',cancel);
  window.addEventListener('keydown',e=>{if(e.key==='Escape')cancel();},true);
  return {render,keys,openGoal,hasDraft:()=>!!dialog?.open,dragging:()=>!!carry,reset(){month=null;clear();}};
})();
