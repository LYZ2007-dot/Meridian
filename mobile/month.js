'use strict';
((M,P,U)=>{
  const {$,state:S,esc,icon}=M;
  const today=()=>P.columnDate(), monthOf=d=>d.slice(0,7);
  const month=()=>S.month||=monthOf(S.day||today());
  const first=()=>today().startsWith(month())?today():month()+'-01';
  const rate=c=>c===null?'—':Math.round(c*100)+'%';
  const dateTime=s=>P.nowKey(new Date(s)).replace('T',' ');
  const byId=id=>M.data.monthlyGoals.find(g=>g.id===id);
  const tone=g=>'var(--tone-'+M.groups.get(g.groupId).tone+')';
  const nav=(n,label,glyph)=>`<button data-month-step="${n}" aria-label="${label}" ${n&&!U.shiftMonth(month(),n)?'disabled':''}>${glyph?icon(glyph):label}</button>`;
  const marks=d=>[...d.marks].sort((a,b)=>(a.kind==='term')-(b.kind==='term')).map(m=>m.name);
  const describe=d=>`${d.date} ${[...marks(d),d.lunar].filter(Boolean).join(' · ')}，${d.busyMinutes} 分钟，完成 ${d.done}/${d.total} 项次，红叉 ${d.incomplete}，未标记 ${d.unmarked}，截止 ${d.ddlCount}，时间点 ${d.markerCount}`;
  function cell(d){
    const mark=marks(d)[0];
    return `<button data-month-day="${d.date}" data-level="${d.level}" ${d.valid?'':'disabled'}
      data-outside="${!d.inMonth}" ${d.today?'aria-current="date"':''} aria-label="${esc(describe(d))}">
      <strong>${+d.date.slice(-2)}</strong>${d.ddlCount?`<span class="mv-deadline">●${d.ddlCount}</span>`:''}
      <small class="${mark?'mv-mark':''}">${esc(Array.from(mark||d.lunar||'').slice(0,3).join(''))}</small></button>`;
  }
  function goalRow(g){
    return `<article class="mv-box mv-goal" data-month-goal="${g.id}" style="--group-color:${tone(g)}">
      <div class="mv-line"><button data-month-done aria-pressed="${g.done}" aria-label="${g.done?'重新打开':'完成'} ${esc(g.title)}">${icon(g.done?'CircleCheck':'CircleDashed')}</button>
      <button data-month-edit>${esc(g.title)} ${icon('Pencil',15)}</button></div>
      <small>${esc(M.groups.get(g.groupId).name)}${g.done?' · 完成于 '+dateTime(g.doneAt):''}</small>
      ${g.progress?`<p class="mv-text">${esc(g.progress)}</p>`:''}
      ${g.notes?`<details><summary>计划说明</summary><div class="mv-text">${esc(g.notes)}</div></details>`:''}
      <div class="mv-row"><button data-month-task>转待办</button><button data-month-plan>排入某天</button><button class="mv-delete" data-month-delete>删除</button></div>
    </article>`;
  }
  const metrics={minutes:'日程时长',completion:'完成率',off:'关'};
  function render(){
    const {weeks,totals:t}=U.grid(M.data,month(),{metric:S.metric});
    const days=weeks.flatMap(w=>w.days);
    const groups=M.data.groups.map(g=>g.id);
    const goals=M.data.monthlyGoals.filter(g=>g.month===month()).sort((a,b)=>
      groups.indexOf(a.groupId)-groups.indexOf(b.groupId)||a.done-b.done||b.createdAt.localeCompare(a.createdAt)||(a.id<b.id?-1:1));
    $('#tools').innerHTML='<button data-month-review>复盘本月</button>';
    $('[data-month-review]').onclick=review;
    $('#top').innerHTML=`<div class="mv-month-head mv-line"><h1>${month().slice(0,4)} 年 ${+month().slice(5)} 月</h1>
      ${nav(-1,'上个月','ChevronLeft')}${nav(0,'本月')}${nav(1,'下个月','ChevronRight')}</div>`;
    $('#top').firstElementChild.onclick=e=>{
      const b=e.target.closest('[data-month-step]');
      if(b)move(+b.dataset.monthStep);
    };
    const legend=S.metric==='minutes'?['0','<2h','2h+','4h+','6h+']:['无','<25%','25%+','50%+','100%'];
    $('#view').innerHTML=`<section id="mvMonth">
      <div class="mv-segment">${Object.entries(metrics).map(([v,label])=>`<button data-month-metric="${v}" aria-pressed="${v===S.metric}">${label}</button>`).join('')}</div>
      <p class="mv-totals">${t.busyMinutes} 分钟　${t.total} 安排项次　完成 ${t.done}（${rate(t.completion)}）<br>红叉 ${t.incomplete}　未标记 ${t.unmarked}　截止 ${t.ddlCount}　时间点 ${t.markerCount}</p>
      <p class="mv-sub">日程按早 6 点分日 · 完成率按安排项次计算</p>
      ${S.metric==='off'?'':`<div class="mv-legend">${legend.map((l,i)=>`<span><i data-level="${i}"></i>${l}</span>`).join('')}</div>`}
      <div class="mv-calendar">${[...'一二三四五六日'].map(d=>`<span>${d}</span>`).join('')}
        ${weeks.map(w=>(w.academic?`<small title="${esc(w.academic.tooltip)}">${esc(w.academic.label)}</small>`:'')+w.days.map(cell).join('')).join('')}
      </div><div id="mvFocus" aria-live="polite"></div>
      <div class="mv-line"><h2>本月整体计划</h2><span>${goals.filter(g=>g.done).length} / ${goals.length}</span><button data-month-add>＋ 新增</button></div>
      ${goals.map(goalRow).join('')||'<p class="mv-empty">这个月想做什么？点「新增」写下第一件事。</p>'}
    </section>`;
    const root=$('#mvMonth');
    function detail(date){
      const d=days.find(d=>d.date===date);
      if(!d)return;
      $('#mvFocus').innerHTML=esc(describe(d))+d.previews.map(p=>`<p style="border-color:${tone(p)}">${esc(p.title)}</p>`).join('')+(d.total>2?' +'+(d.total-2):'');
    }
    detail(S.day.startsWith(month())?S.day:first());
    root.addEventListener('focusin',e=>{if(e.target.dataset.monthDay)detail(e.target.dataset.monthDay);});
    root.onclick=async e=>{
      const b=e.target.closest('button');
      if(!b||M.busy||b.disabled)return;
      const d=b.dataset,g=byId(b.closest('article')?.dataset.monthGoal);
      if(d.monthDay)return M.goDay(d.monthDay);
      if(d.monthMetric){S.metric=d.monthMetric;M.render();$('[data-month-metric="'+S.metric+'"]').focus({preventScroll:true});return;}
      if('monthAdd' in d)return openGoal();
      if(!g)return;
      if('monthEdit' in d)return openGoal(g.id);
      if('monthPlan' in d)return schedule(g);
      if('monthTask' in d)return M.convert({goalId:g.id},null);
      if('monthDone' in d)return M.change(P.updateMonthlyGoal(M.data,g.id,{done:!g.done}).plan,g.done?'已重新打开':'月计划已完成');
      if('monthDelete' in d&&await M.confirm('删除月计划？','「'+g.title+'」已排入日程的独立事项会保留。','删除')&&g===byId(g.id))
        await M.change(P.removeMonthlyGoal(M.data,g.id),'已删除月计划');
    };
  }
  function move(n,day){
    const next=n?U.shiftMonth(month(),n):monthOf(today());
    if(!next)return;
    S.month=next;M.render();$('#view').scrollTop=0;
    if(day){
      let d=+day.slice(-2);
      while(!P.validDate(next+'-'+String(d).padStart(2,'0')))d--;
      $('[data-month-day="'+next+'-'+String(d).padStart(2,'0')+'"]').focus();
    }
  }
  document.addEventListener('keydown',e=>{
    if(S.tab!=='month'||!$('#sheet').hidden||!$('#prompt').hidden||e.isComposing||e.ctrlKey||e.metaKey||e.altKey||
       e.target.matches('input,select,textarea,[contenteditable]'))return;
    const d=e.target.dataset.monthDay;
    const n=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7})[e.key];
    if(d&&['PageUp','PageDown'].includes(e.key)){e.preventDefault();return move(e.key==='PageUp'?-1:1,d);}
    if(!n)return;
    if(!d){if(Math.abs(n)===1)move(n);return;}
    e.preventDefault();
    const next=P.shift(d,n);
    if(!P.validDate(next))return;
    const selector='[data-month-day="'+next+'"]';
    if(!$(selector)){S.month=monthOf(next);M.render();}
    $(selector).focus();
  });
  function openGoal(id){
    const g=id?byId(id):{month:month(),title:'',groupId:M.data.groups[0].id,notes:'',progress:''};
    if(!g)return;
    const fields=()=>({title:$('#goalTitle').value,month:$('#goalMonth').value,groupId:+$('#goalGroup').value,
      progress:$('#goalProgress').value,notes:$('#goalNotes').value});
    const build=()=>id?P.updateMonthlyGoal(M.data,id,fields()):P.createMonthlyGoal(M.data,fields());
    M.sheet({title:id?'编辑月计划':'新增月计划',html:`<div class="mv-form" data-view-editor>
      <label>标题<input id="goalTitle" required value="${esc(g.title)}" placeholder="这个月想推进的事"></label>
      <label>月份<input id="goalMonth" type="month" min="1900-01" max="2199-12" required value="${g.month}"></label>
      <label>分组<select id="goalGroup">${M.data.groups.map(x=>`<option value="${x.id}" ${g.groupId===x.id?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label>
      <label>说明<textarea id="goalNotes" rows="4"></textarea></label>
      <label>本月进度<textarea id="goalProgress" rows="2"></textarea></label>
      <div id="goalSize">${M.capacity()}</div></div>`,onCancel:M.discardViewEdit,onSubmit:async()=>{
        try{
          const {plan,goal}=build();
          if(await M.change(plan,'已保存月计划')){
            S.month=goal.month;M.close();M.render();
            $('[data-month-goal="'+goal.id+'"]')?.scrollIntoView({block:'nearest'});
          }
        }catch(error){M.toast(error.message);}
      }});
    $('#goalNotes').value=g.notes;$('#goalProgress').value=g.progress;
    $('[data-view-editor]').oninput=()=>M.estimate($('#goalSize'),()=>build().plan);
    $('#goalTitle').focus();
  }
  function schedule(g){
    const when=()=>$('#goalMode').value==='day'?{day:$('#goalDate').value}:{start:$('#goalStart').value,end:$('#goalEnd').value};
    M.sheet({title:'排入某天',action:'生成',onCancel:M.discardViewEdit,html:`<div class="mv-form" data-view-editor>
      <h3>${esc(g.title)}</h3><label>安排方式<select id="goalMode"><option value="day">只定日期</option><option value="time">指定时段</option></select></label>
      <label id="goalDay">日期<input id="goalDate" type="date" value="${first()}"></label>
      <div id="goalTime" hidden><label>实际开始<input id="goalStart" type="datetime-local" value="${first()}T09:00"></label>
      <label>实际结束<input id="goalEnd" type="datetime-local" value="${first()}T10:00"></label></div>
      <p id="goalColumn"></p><div id="goalSize">${M.capacity()}</div></div>`,
      onSubmit:()=>M.convert({goalId:g.id},when(),true)});
    const update=()=>{
      const w=when();
      $('#goalDay').hidden=!('day' in w);$('#goalTime').hidden='day' in w;
      const col=w.day||(w.start&&P.columnDate(w.start));
      $('#goalColumn').textContent=col?'显示在 '+col+' 栏'+(col.startsWith(g.month)?'':'（跨月）')+'，凌晨 6 点前归前一天。':'请填写日期';
      M.estimate($('#goalSize'),()=>P.makeTask(M.data,{goalId:g.id},w).plan);
    };
    $('[data-view-editor]').oninput=update;update();
  }
  let lastConversion;
  async function convert(source,when,close=false,goal=false){
    const key=JSON.stringify([source,when,goal]);
    if(M.busy||lastConversion===key)return;
    lastConversion=key;
    try{
      const result=goal?P.makeMonthlyGoal(M.data,source.memoId,monthOf(today())):P.makeTask(M.data,source,when);
      if(!await M.change(result.plan,goal?'已生成独立月计划':'已生成独立事项'))return;
      if(close)M.close();
      const jump=document.createElement('button');jump.textContent='查看';
      jump.onclick=()=>{
        $('#toast').hidden=true;
        if(goal){S.month=result.goal.month;S.tab='month';M.render();openGoal(result.goal.id);}
        else if(when)M.goDay(when.day||P.columnDate(when.start),{...when,taskId:result.task.id,highlight:true});
        else editTask({id:result.task.id,day:S.day});
      };
      $('#toast').append(jump);
    }catch(error){M.toast(error.message);}
    finally{setTimeout(()=>{if(lastConversion===key)lastConversion=null;},500);}
  }
  function review(){
    const rows=MemoUtils.filter(M.data.memos);
    M.sheet({title:'选择复盘的随心记',action:'',html:`<div class="mv-form">
      <button type="button" id="goalReviewNew">新建「${month()} 复盘」并打开洞察</button>
      <input type="search" placeholder="查找一条随心记" aria-label="查找一条随心记" maxlength="300" id="reviewQuery">
      <div id="reviewChoices"></div></div>`});
    const open=id=>M.openInsight(id,{month:month(),perspective:'review'});
    $('#goalReviewNew').onclick=async()=>{
      if(M.busy)return;
      try{
        const {plan,memo}=P.createMemo(M.data,{body:month()+' 复盘'});
        if(await M.change(plan))open(memo.id);
      }catch(error){M.toast(error.message);}
    };
    const list=()=>$('#reviewChoices').innerHTML=MemoUtils.filter(rows,{query:$('#reviewQuery').value}).slice(0,30).map(m=>
      `<button type="button" data-month-review-id="${m.id}">${dateTime(m.createdAt)} · ${esc(m.body.slice(0,80))}</button>`).join('');
    list();$('#reviewQuery').oninput=list;
    $('#reviewChoices').onclick=e=>{if(e.target.dataset.monthReviewId)open(e.target.dataset.monthReviewId);};
  }
  Object.assign(M,{month:render,openGoal,convert,dateTime});
})(Mobile,Planner,MonthUtils);
