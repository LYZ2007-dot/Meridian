'use strict';
const titleBar = title => `<div class="dialog-top"><h2>${title}</h2><button type="button" class="icon-btn" data-close title="关闭">${icon('X',19)}</button></div>`;
function confirmAction(title, text, label, action){
  const box=$('#confirmBox');
  box.innerHTML=`${titleBar(title)}<p>${esc(text)}</p>
    <div class="actions"><button class="secondary" data-close>取消</button><button class="primary">${esc(label)}</button></div>`;
  $('.primary',box).onclick=()=>{box.close();action();};
  box.showModal();
  return box;
}
function deleteEntireTask(t){
  const count=sessionsFor(t).length+Number(!!t.start);
  const message=count?'将删除「'+t.title+'」和它的全部 '+count+' 次安排及进度。其他事项会保留。':'将从清单删除「'+t.title+'」。';
  confirmAction('删除整个事项？',message,'删除整个事项',()=>{
    if(change(Planner.removeTask(data,t.id),'已删除「'+t.title+'」及全部安排'))editor.close();
  });
}
function cancelOccurrence(source,taskId,fromEditor=false){
  const task=taskId&&byId(taskId);
  const entries=(source?.items||[]).filter(i=>!task||i.taskId===taskId);
  const notes=entries.some(i=>i.progress);
  const label=task?'「'+task.title+'」':'这一组 '+entries.length+' 项';
  function apply(){
    if(task)folded.delete(task.color);
    if(change(Planner.cancelPlacement(data,source,taskId),'已取消'+label+'的本次安排')&&fromEditor)editor.close();
  }
  if(!fromEditor&&!notes&&task){apply();return;}
  const ordinaryDay=task&&source&&!isExtendable(task,sessionsFor(task))&&source.items.length===1;
  const text=label+' · '+slotText(source||task)+'。'+(notes?'本次进度也会移除。':'')+
    (ordinaryDay?'事项本身会保留在待办清单中。':'事项本身、其他日期的安排和进度都会保留。')+(task&&source?.items.length>1?'同一时段的其他事项不受影响。':'');
  const box=confirmAction(task?'只取消这次安排？':'取消整组的这次安排？',text,'只取消这次',apply);
  $('.secondary',box).textContent='返回';
  if(fromEditor&&task){
    $('.actions',box).insertAdjacentHTML('beforebegin','<button type="button" class="danger" id="deleteEntireTask">删除整个事项…</button>');
    $('#deleteEntireTask').onclick=()=>{box.close();deleteEntireTask(task);};
  }
}
function timeFields(a,b){
  return `<div id="timing">
      <div class="date-line"><span>开始</span><input aria-label="开始日期" type="date" id="startDate" required min="1900-01-01" max="2199-12-31" value="${a.slice(0,10)}"><input aria-label="开始时间" type="time" id="startTime" required value="${clock(a)}"></div>
      <div class="date-line"><span>结束</span><input aria-label="结束日期" type="date" id="endDate" required min="1900-01-01" max="2199-12-31" value="${b.slice(0,10)}"><input aria-label="结束时间" type="time" id="endTime" required value="${clock(b)}"></div>
      <div id="length"></div>
    </div>`;
}
function bindTimes(a,id,onChange=()=>{}){
  let lastStart=a;
  function values(){
    const start=$('#startDate').value+'T'+$('#startTime').value;
    const end=$('#endDate').value+'T'+$('#endTime').value;
    return {start,end,mins:duration(start,end)};
  }
  function showLength(){
    const {start,end,mins}=values(), valid=mins>0&&mins<=525600;
    const overlapping=data.tasks.concat(sessions()).filter(o=>o.id!==id && o.start && o.start<end && o.end>start);
    const len=(mins>=60?Math.floor(mins/60)+' 小时 ':'')+(mins%60?mins%60+' 分钟':'');
    const msg=mins>525600?'一次安排请控制在 365 天内':'结束时间应晚于开始时间';
    $('#length').textContent=valid?'共 '+len+(overlapping.length?' · 与 '+overlapping.length+' 项重叠，仍可保存':''):msg;
    $('#length').className=valid?(overlapping.length?'warning':''):'danger';
    $('#endTime').setCustomValidity(valid?'':msg);
    onChange();
  }
  function enable(timed){
    $('#timing').hidden=!timed;
    for(const el of $$('#timing input'))el.disabled=!timed;
    if(timed)showLength();else onChange();
  }
  for(const field of $$('#timing input'))field.oninput=()=>{
    const {start,end}=values();
    if(field.id.startsWith('start')&&start.length===16&&validDate(start.slice(0,10))){
      const oldLength=duration(lastStart,end);
      if(oldLength>0&&end.length===16){
        const next=toPoint(start.slice(0,10),minute(clock(start))+oldLength);
        $('#endDate').value=next.slice(0,10);
        $('#endTime').value=clock(next);
      }
      lastStart=start;
    }
    showLength();
  };
  return {values,enable};
}
function openEditor(task=null,startTime=null,endTime=null,occurrence) {
  if(task?.items){
    if(task.items.length===1)return openEditor(byId(task.items[0].taskId),null,null,task);
    return openSession(task);
  }
  const t=task||blank();
  if(!task)t.color=data.groups[0].id;
  // A list opens the time it displays. A grid card always edits that specific occurrence.
  const source=occurrence===undefined?sessionById(slotFor(t)?.id):occurrence;
  const linked=!!source||!!sessionsFor(t).length;
  const sourceItem=source?source.items.find(i=>i.taskId===t.id):null;
  const progress=Planner.occurrenceProgress(t,source);
  const initialOutcome=itemOutcome(t,sourceItem);
  const daySeed=!task&&typeof startTime==='string'&&validDate(startTime)?startTime:null;
  const timedSeed=daySeed?null:startTime;
  const a=source?(source.start||source.day+'T09:00'):daySeed?daySeed+'T09:00':t.start||timedSeed||stamp(days.includes(columnDate())?columnDate():weekDay,Math.max(9,data.startHour)*60);
  const b=(source?source.end:t.end||endTime)||toPoint(a.slice(0,10),minute(clock(a))+t.duration);
  const initMode=(source?.day||daySeed)?'day':(source||t.start||timedSeed)?'time':'none';
  const initExtend=source?t.extendable!==false:t.extendable===true;
  editor.innerHTML=`<form id="editForm">
    ${titleBar(task?'编辑事项':'新建事项')}
    <div class="title-row">
      <input id="titleField" class="title-field" aria-label="事项名称" placeholder="要做什么？" required maxlength="300" autocomplete="off" value="${esc(t.title)}">
      <label class="editor-highlight"><input type="checkbox" name="highlight" ${t.starred?'checked':''}>标为重点</label>
    </div>
    <div class="group-select">${data.groups.map(g=>`<label class="c${g.tone}" title="${esc(g.name)}"><input type="radio" name="color" value="${g.id}" ${t.color===g.id?'checked':''}><span>${icon(g.icon,16)}<em>${esc(g.name)}</em></span></label>`).join('')}</div>
    <div class="form-mode"><button type="button" data-timed="0">${icon('Inbox',15)}待安排</button>
      <button type="button" data-timed="day">${icon('CalendarDays',15)}只定日期</button>
      <button type="button" data-timed="1">${icon('Clock3',15)}指定时段</button>${task?'':`<button type="button" data-timed="marker">${icon('Bookmark',15)}时间点</button>`}</div>
    <div id="extensionOptions" hidden>
      <label><input type="checkbox" id="extendable" ${initExtend?'checked':''}>可延长</label>
      <span id="extensionHint">可以另选一天接着做</span>
    </div>
    ${timeFields(a,b)}
    <div id="extensionDetails" hidden>
      <small id="previousProgress" class="last-progress"></small>
      <input id="taskProgress" maxlength="2000" aria-label="本次进度" placeholder="本次进度（可选），如做到第 5 题" value="${esc(progress||'')}" autocomplete="off">
      <button type="button" id="newSession">${icon('ListChecks',16)}${source?.items.length>1?'编辑整组安排':'一起安排其他事项'}</button>
    </div>
    ${source?.items.length>1?'<div class="shared-hint">和其他事项共用时段。单独改时间或取消「可延长」只会移出这一项。</div>':''}
    ${sessionHistory(t)}
    <button type="button" id="addDeadline">${icon('CalendarClock',16)}添加截止时间</button>
    <div id="deadlineFields" hidden>
      <div class="date-line">
        <span>截止</span>
        <input type="date" id="deadlineDate" aria-label="截止日期" required min="1900-01-01" max="2199-12-31" value="${t.deadline?.slice(0,10)||''}">
        <input type="time" id="deadlineTime" aria-label="截止时间（选填）" value="${t.deadline?clock(t.deadline):''}">
      </div>
      <div class="deadline-options">
        <span id="dateOnlyHint">时间留空则当天结束时截止</span>
        <button type="button" id="dateOnly">只保留日期</button>
        <button type="button" id="removeDeadline">移除截止时间</button>
      </div>
      <p class="warning" id="deadlineConflict" hidden>计划结束时间晚于截止时间</p>
    </div>
    <label class="field">${icon('MapPin',17)}<input id="location" aria-label="地点" placeholder="添加地点" autocomplete="off" maxlength="300" value="${esc(t.location)}"></label>
    <label class="field notes">${icon('AlignLeft',17)}<textarea id="notes" aria-label="备注" placeholder="添加备注" rows="2" maxlength="50000">${esc(t.notes)}</textarea></label>
    <div class="outcome-section">
      <div id="outcomeHead" class="outcome-head" hidden>
        <span id="outcomeScope">本次安排状态</span>
        ${task&&!t.done?'<button type="button" id="completeWholeTask" title="将整个事项标为已完成并退出待办，保留历史记录">整项已完成</button>':''}
      </div>
      <div class="outcome-picker" role="radiogroup" aria-label="完成情况">
        ${Object.entries(marks).map(([key,label])=>`<label><input type="radio" name="outcome" value="${key}" ${initialOutcome===key?'checked':''}><span>${icon(markIcons[key],15)}${label}</span></label>`).join('')}
      </div>
    </div>
    <div class="actions">
      ${task?`<button type="button" class="icon-btn danger" title="${linked?'取消本次安排或删除整个事项':'删除事项'}" id="delete">${icon('Trash2')}</button>`:''}
      <button type="button" id="saveAndContinue" hidden>保存并续排</button>
      <div class="grow"></div><button type="button" class="secondary" data-close>取消</button>
      <button class="primary" type="submit">保存</button>
    </div>
  </form>`;
  const form=$('#editForm');
  let scheduleMode=initMode;
  const extend=$('#extendable'),note=$('#taskProgress');
  const isScheduled=()=>scheduleMode!=='none';
  const undatedHours=()=>scheduleMode==='day';
  const extending=()=>isScheduled()&&extend.checked;
  const {values,enable}=bindTimes(a,source?.id||t.id,showDeadlineInfo);
  const dueDate=$('#deadlineDate'), dueTime=$('#deadlineTime');
  function readDeadline(){
    return dueDate.disabled||!dueDate.value?null:dueDate.value+(dueTime.value?'T'+dueTime.value:'');
  }
  function showDeadlineInfo(){
    const deadline=readDeadline();
    $('#dateOnlyHint').hidden=!!dueTime.value;
    $('#dateOnly').hidden=!dueTime.value;
    $('#deadlineConflict').hidden=!(scheduleMode==='time'&&deadline&&values().end>deadlineAt(deadline));
    if(extending()){
      const at=undatedHours()?columnPoint($('#startDate').value,0):values().start;
      const last=previousProgress(t,at,source?.id);
      $('#previousProgress').textContent=last?'上次 · '+last:'';
    }
  }
  function enableDeadline(on){
    $('#deadlineFields').hidden=!on;
    $('#addDeadline').hidden=on;
    dueDate.disabled=dueTime.disabled=!on;
    showDeadlineInfo();
  }
  enableDeadline(!!t.deadline);
  $('#addDeadline').onclick=()=>{
    if(!dueDate.value)dueDate.value=(undatedHours()?$('#startDate').value:scheduleMode==='time'?$('#endDate').value:'')||dateKey();
    enableDeadline(true);
    dueDate.focus();
  };
  $('#removeDeadline').onclick=()=>{enableDeadline(false);$('#addDeadline').focus();};
  $('#dateOnly').onclick=()=>{dueTime.value='';showDeadlineInfo();dueDate.focus();};
  dueDate.oninput=dueTime.oninput=showDeadlineInfo;
  function mode(next){
    if(next!==scheduleMode){
      const curStart=$('#startDate').value+'T'+$('#startTime').value;
      if(curStart.length===16&&validDate(curStart.slice(0,10))&&minute(curStart.slice(11))<START_MINUTE){
        if(scheduleMode==='day'&&next==='time'){
          $('#startDate').value=shift($('#startDate').value,1);
          $('#startDate').dispatchEvent(new Event('input'));
        }else if(scheduleMode==='time'&&next==='day'){
          $('#startDate').value=columnDate(curStart);
        }
      }
    }
    scheduleMode=next;
    const activeKey=scheduleMode==='none'?'0':scheduleMode==='day'?'day':'1';
    for(const btn of $$('[data-timed]',editor))btn.classList.toggle('active',btn.dataset.timed===activeKey);
    const on=isScheduled(), dayOnly=undatedHours();
    $('#extensionOptions').hidden=!on;
    $('#extensionHint').hidden=extending();
    $('#extensionHint').textContent=dayOnly?'显示在当天栏；勾选后可记进度或续排':'可以另选一天接着做';
    const chosen=form.elements.outcome.value;
    const keptClosed=t.done&&(chosen==='done'||(chosen==='incomplete'&&!!sourceItem?.incomplete));
    $('#extensionDetails').hidden=!extending();
    $('#outcomeHead').hidden=!extending();
    $('#outcomeScope').textContent=keptClosed?'本次安排状态 · 整项已完成':'本次安排状态';
    $('#saveAndContinue').hidden=!extending()||keptClosed;
    enable(on&&!dayOnly);
    $('#timing').hidden=!on;
    $('#timing').classList.toggle('date-only',dayOnly);
    $('#startDate').disabled=!on;
    $('#timing .date-line span').textContent=dayOnly?'日期':'开始';
  }
  for(const btn of $$('[data-timed]',editor))btn.onclick=()=>{
    if(btn.dataset.timed==='marker'){
      const date=$('#startDate').value, clockVal=$('#startTime').value;
      const at=validDate(date)&&clockVal?date+'T'+clockVal:a;
      openMarkerEditor(null,at,true,$('#titleField').value);
      return;
    }
    mode(btn.dataset.timed==='day'?'day':btn.dataset.timed==='1'?'time':'none');
  };
  for(const el of [extend,...$$('[name=outcome]',form)])el.onchange=()=>mode(scheduleMode);
  mode(scheduleMode);
  function readRange(){
    const {start,end}=values();
    return !isScheduled()?null:undatedHours()?{day:start.slice(0,10)}:{start,end};
  }
  function readTask(){
    return withOutcome({...t,title:$('#titleField').value.trim(),notes:$('#notes').value,location:$('#location').value.trim(),
      color:+form.elements.color.value,starred:form.elements.highlight.checked,deadline:readDeadline()},form.elements.outcome.value);
  }
  $('#newSession').onclick=()=>{
    const title=$('#titleField');
    title.required=!!task;
    const valid=form.reportValidity();
    title.required=true;
    if(!valid)return;
    const chosen=form.elements.outcome.value;
    const result=readTask();
    const keepWholeDone=t.done&&(chosen==='done'||(chosen==='incomplete'&&!!sourceItem?.incomplete));
    const clean=keepWholeDone?withOutcome(result,'done'):withOutcome(result,'unmarked');
    const draft=!source?unscheduled({...clean,progress:undefined,extendable:undefined})
      :clean.extendable===false?{...clean,extendable:undefined,...(!clean.start?{progress:undefined}:{})}:clean;
    const keepExplicitDone=chosen==='done'&&(!keepWholeDone||!!sourceItem?.done||!!sourceItem?.incomplete);
    const current={taskId:t.id,draft,progress:note.value,
      ...(keepExplicitDone?{done:true}:{}),
      ...(chosen==='incomplete'?{incomplete:true}:{})};
    const items=source?source.items.map(i=>i.taskId===t.id?current:i):result.title?[current]:[];
    openSession({id:source?.id,title:source?.title,...readRange(),items},form);
  };
  if($('#completeWholeTask'))$('#completeWholeTask').onclick=()=>{
    const title=$('#titleField').value.trim();
    if(!title){$('#titleField').setCustomValidity('请填写事项名称');$('#titleField').reportValidity();return;}
    if(!form.reportValidity())return;
    const result=readTask(),range=readRange();
    const chosen=form.elements.outcome.value;
    const preserveMark=sourceItem?.incomplete&&chosen==='incomplete'?'incomplete':sourceItem?.done&&chosen==='done'?'done':undefined;
    const arranged=Planner.arrangeTask(data,withOutcome(result,'unmarked'),source,range,extending(),note.value,preserveMark);
    const next=setTaskOutcome(arranged,t.id,'done');
    if(!change(next,'整项已标记为「已完成」'))return;
    editor.close();
  };
  if(task)$('#delete').onclick=()=>linked?cancelOccurrence(source,t.id,true):deleteEntireTask(t);
  $('#titleField').oninput=()=>$('#titleField').setCustomValidity('');
  form.onsubmit=e=>{e.preventDefault();saveTask(false);};
  $('#saveAndContinue').onclick=()=>{if(form.reportValidity())saveTask(true);};
  function saveTask(continueLater){
    const title=$('#titleField').value.trim();
    if(!title){$('#titleField').setCustomValidity('请填写事项名称');$('#titleField').reportValidity();return;}
    const result=readTask(),range=readRange();
    const chosen=form.elements.outcome.value;
    const next=Planner.arrangeTask(data,result,source,range,extending(),note.value,extending()?chosen:undefined);
    const savedMsg=undatedHours()?'已放到 '+pretty(range.day)+' · 当天':isScheduled()?'已保存时间安排':'已保存到「'+groupAt(result.color).name+'」';
    if(!change(next,savedMsg))return;
    const saved=byId(t.id);
    if(continueLater&&saved&&outcome(saved)==='unmarked'){openFollowing(range,[{taskId:t.id}]);return;}
    editor.close();
    if(library.open)return;
    if(isScheduled()){
      const slot=sessionsFor(t).find(s=>s.day===range.day&&s.start===range.start&&s.end===range.end)||byId(t.id);
      if(slot&&(slot.day||slot.start))showSlot(slot);
    }else if(folded.delete(result.color))renderSide();
  }
  if(!editor.open)editor.showModal();
  $('.group-select input:checked',editor)?.parentElement.scrollIntoView({block:'nearest'});
  $('#titleField').focus();
  if(task) $('#titleField').setSelectionRange(t.title.length,t.title.length);
}
function openMarkerEditor(marker=null,atTime=null,allowSwitch=false,initialTitle=''){
  const m=marker||blankMarker(atTime||stamp(days.includes(columnDate())?columnDate():weekDay,Math.max(9,data.startHour)*60));
  const titleVal=marker?marker.title:initialTitle;
  let selectedColor=(m.color||DEFAULT_MARKER_COLOR).toLowerCase();
  const isPreset=c=>markerColors.some(item=>item.color===c);
  editor.innerHTML=`<form id="markerForm">
    ${titleBar(marker?'编辑时间点':'新建时间点')}
    <div class="title-row">
      <input id="titleField" class="title-field" aria-label="时间点标题" placeholder="标记什么时刻？如演唱会开抢" required maxlength="300" autocomplete="off" value="${esc(titleVal)}">
    </div>
    ${!marker&&allowSwitch?`<div class="form-mode"><button type="button" data-switch-task="0">${icon('Inbox',15)}待安排</button>
      <button type="button" data-switch-task="day">${icon('CalendarDays',15)}只定日期</button>
      <button type="button" data-switch-task="1">${icon('Clock3',15)}指定时段</button>
      <button type="button" class="active" data-timed="marker">${icon('Bookmark',15)}时间点</button></div>`:''}
    <div class="marker-timing">
      <div class="date-line"><span>时刻</span><input aria-label="时间点日期" type="date" id="markerDate" required min="1900-01-01" max="2199-12-31" value="${m.at.slice(0,10)}"><input aria-label="时间点时刻" type="time" id="markerTime" required value="${clock(m.at)}"></div>
      <p class="marker-hint" id="markerNightHint" hidden></p>
    </div>
    <fieldset class="marker-palette">
      <legend>线条颜色</legend>
      <div class="marker-preview" id="markerPreview" style="--marker-color:${selectedColor}" aria-hidden="true">
        <span class="marker-preview-line"></span>
        <span class="marker-preview-tag"><i class="marker-dot"></i><time id="previewClock">${clock(m.at)}</time><span id="previewTitle">${esc(titleVal.trim()||'时间点预览')}</span></span>
      </div>
      <div class="marker-swatches">
        ${markerColors.map(c=>`<label title="${c.name}"><input type="radio" name="markerColor" value="${c.color}" aria-label="${c.name}" ${selectedColor===c.color?'checked':''}><i style="--swatch:${c.color}">${icon('Check',15)}</i></label>`).join('')}
        <label class="marker-custom${isPreset(selectedColor)?'':' active'}" title="自定义颜色">
          <input type="color" id="markerCustomColor" aria-label="自定义颜色" value="${selectedColor}">
          <i style="--swatch:${selectedColor}">${icon('Pencil',13)}</i>
        </label>
      </div>
    </fieldset>
    <p class="marker-note">仅在时间表上用半透明横线标出，不进入左侧待办，也不占用日程时段。</p>
    <div class="actions">
      ${marker?`<button type="button" class="icon-btn danger" title="删除时间点" aria-label="删除时间点" id="deleteMarker">${icon('Trash2')}</button>`:''}
      <div class="grow"></div>
      <button type="button" class="secondary" data-close>取消</button>
      <button class="primary" type="submit">保存</button>
    </div>
  </form>`;
  const form=$('#markerForm'), dateField=$('#markerDate'), timeField=$('#markerTime');
  const titleField=$('#titleField'), customInput=$('#markerCustomColor'), customWrap=customInput.parentElement;
  function refreshPreview(){
    const t=titleField.value.trim();
    const clk=timeField.value||'00:00';
    $('#markerPreview').style.setProperty('--marker-color',selectedColor);
    $('#previewClock').textContent=clk;
    $('#previewTitle').textContent=t||'时间点预览';
    $('i',customWrap).style.setProperty('--swatch',selectedColor);
    customWrap.classList.toggle('active',!isPreset(selectedColor));
    const d=dateField.value;
    const isNight=validDate(d)&&clk.length===5&&minute(clk)<START_MINUTE;
    $('#markerNightHint').hidden=!isNight;
    if(isNight)$('#markerNightHint').textContent='凌晨时刻将显示在 '+pretty(columnDate(d+'T'+clk))+' 列的 24:00 下方';
  }
  for(const radio of $$('[name=markerColor]',form))radio.onchange=()=>{
    selectedColor=radio.value;
    customInput.value=selectedColor;
    refreshPreview();
  };
  customInput.oninput=()=>{
    selectedColor=customInput.value.toLowerCase();
    for(const radio of $$('[name=markerColor]',form))radio.checked=radio.value===selectedColor;
    refreshPreview();
  };
  titleField.oninput=()=>{titleField.setCustomValidity('');refreshPreview();};
  dateField.oninput=timeField.oninput=refreshPreview;
  for(const btn of $$('[data-switch-task]',form))btn.onclick=()=>{
    const d=dateField.value, clk=timeField.value;
    const start=validDate(d)&&clk?d+'T'+clk:m.at;
    const end=toPoint(start.slice(0,10),minute(clock(start))+60);
    const draft=titleField.value;
    const mode=btn.dataset.switchTask;
    if(mode==='day'){
      const targetDay=validDate(d)?(clk&&minute(clk)<START_MINUTE?columnDate(d+'T'+clk):d):columnDate(m.at);
      openEditor(null,targetDay);
    }else openEditor(null,mode==='1'?start:null,mode==='1'?end:null);
    if(draft){$('#titleField').value=draft;$('#titleField').setSelectionRange(draft.length,draft.length);}
  };
  if(marker)$('#deleteMarker').onclick=()=>{
    confirmAction('删除时间点？','将删除时间点「'+marker.title+'」。','删除',()=>{
      if(change(Planner.removeMarker(data,marker.id),'已删除时间点'))editor.close();
    });
  };
  form.onsubmit=e=>{
    e.preventDefault();
    const title=titleField.value.trim();
    if(!title){titleField.setCustomValidity('请填写时间点名称');titleField.reportValidity();return;}
    const d=dateField.value, clk=timeField.value;
    if(!validDate(d)||!clk)return;
    const nextMarker={id:m.id,title,at:d+'T'+clk,color:selectedColor};
    if(!change(Planner.putMarker(data,nextMarker),marker?'已更新时间点':'已添加时间点'))return;
    editor.close();
    showMarker(nextMarker);
  };
  refreshPreview();
  if(!editor.open)editor.showModal();
  titleField.focus();
  if(titleVal)titleField.setSelectionRange(titleVal.length,titleVal.length);
}
function openDayMarkers(day){
  const start=columnPoint(day,0),end=columnPoint(day,1440);
  const items=(data.markers||[]).filter(m=>m.at>=start&&m.at<end).sort((a,b)=>a.at.localeCompare(b.at));
  editor.innerHTML=`${titleBar(pretty(day)+' 时间点')}
    <div class="marker-day-list">${items.map(m=>{
      const off=columnOffset(m.at,day);
      return `<button type="button" data-pick-marker="${m.id}" style="--marker-color:${m.color}">
        <i class="marker-dot"></i><time>${off>1080?'次日 ':''}${columnLabel(off)}</time><span>${esc(m.title)}</span>${icon('ChevronRight',16)}
      </button>`;
    }).join('')}</div>
    <div class="actions"><button type="button" class="secondary" id="addMarkerHere">${icon('Plus',15)}新增时间点</button><div class="grow"></div><button type="button" class="primary" data-close>关闭</button></div>`;
  for(const btn of $$('[data-pick-marker]',editor))btn.onclick=()=>{
    const found=markerById(btn.dataset.pickMarker);
    if(found)openMarkerEditor(found);
  };
  $('#addMarkerHere').onclick=()=>openMarkerEditor(null,stamp(day,Math.max(9,data.startHour)*60));
  if(!editor.open)editor.showModal();
}
function openLibrary(dueDay=''){
  library.dataset.dueDay=dueDay;
  const filters=['全部','未标记','已完成','没完成','未安排','重点'];
  if(dueDay||data.tasks.some(t=>t.deadline))filters.push(dueDay?pretty(dueDay)+' 截止':'截止时间');
  library.innerHTML=`${titleBar('全部事项')}
    <label class="field search-field">${icon('Search',17)}<input type="search" id="query" placeholder="搜索标题、地点或备注" aria-label="搜索事项"></label>
    <div class="lib-filters">${filters.map((label,i)=>`<button class="${i===(dueDay?6:0)?'active':''}" data-filter="${i}">${label}</button>`).join('')}</div>
    <div id="results"></div>`;
  $('#query').oninput=renderLibrary;
  for(const btn of $$('[data-filter]'))btn.onclick=()=>{
    $('.lib-filters .active').classList.remove('active'); btn.classList.add('active'); renderLibrary();
  };
  library.showModal(); renderLibrary();$('#query').focus();
}
function renderLibrary(){
  const q=$('#query').value.toLowerCase().trim();
  const filter=+$('.lib-filters .active').dataset.filter;
  const day=library.dataset.dueDay;
  const matches=data.tasks.filter(t=>{
    const include=filter===6?t.deadline&&(!day||outcome(t)==='unmarked'&&columnDate(deadlineAt(t.deadline))===day):
      [true,outcome(t)==='unmarked',t.done,t.incomplete,!slotFor(t),t.starred][filter];
    return include&&[t.title,t.location,t.notes,groupAt(t.color).name,t.start||'',t.deadline||''].join(' ').toLowerCase().includes(q);
  });
  if(filter===6)matches.sort((a,b)=>Number(outcome(a)!=='unmarked')-Number(outcome(b)!=='unmarked')||
    deadlineAt(a.deadline).localeCompare(deadlineAt(b.deadline)));
  else matches.sort((a,b)=>Number(a.done)-Number(b.done)||(a.start||'').localeCompare(b.start||''));
  function locate(t){
    if(t.deadline&&outcome(t)==='unmarked'&&(filter===6||!slotFor(t)))
      return `<button title="在时间表中查看截止线" class="icon-btn" data-locate-deadline="${t.id}">${icon('CalendarClock')}</button>`;
    return slotFor(t)?`<button title="在时间表中查看" class="icon-btn" data-locate="${t.id}">${icon('CalendarDays')}</button>`:'';
  }
  $('#results').innerHTML=matches.map(t=>`<article class="result c${toneOf(t)} ${t.done?'done':''}">
    ${highlightFrame(t,true)}
    ${check(t)}<button data-edit="${t.id}"><b>${esc(t.title)}</b><small>${esc(groupAt(t.color).name)} · ${t.start?t.start.slice(0,4)+'年':''}${slotText(slotFor(t))} ${esc(t.location)}</small>${deadlineNote(t)}</button>
    ${t.done?'<span class="done-badge">已完成</span>':t.incomplete?'<span class="incomplete-badge">没完成</span>':''}
    ${locate(t)}
    </article>`).join('')||'<p class="empty-results">没有符合条件的事项</p>';
}
function download(text){
  const blob=new Blob([typeof text==='string'?text:JSON.stringify(data,null,2)],{type:'application/json'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='Meridian备份-'+dateKey()+'.json';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),15000);
}
const cloudSection=`<section class="data-box" id="cloudSection">
  <div class="pref"><b>云同步</b><output id="cloudStatus" aria-live="polite"></output></div>
  <label class="pref">启用云同步<input id="cloudEnabled" class="toggle-switch" type="checkbox"></label>
  <label class="cloud-entry">服务器地址<input type="url" id="cloudUrl" autocomplete="off" spellcheck="false" placeholder="https://plan.example.com"></label>
  <label class="cloud-entry">同步密钥<input type="password" id="cloudToken" autocomplete="new-password" maxlength="4096"></label>
  <p id="cloudHint"></p>
  <div class="backup"><button id="cloudTest" class="secondary">测试连接</button>
    <button id="cloudNow" class="secondary">立即同步</button><button id="cloudClear" class="danger">清除密钥</button></div>
</section>`;
function showCloudStatus(status,reset=false){
  cloudStatus=status;
  const out=$('#cloudStatus');
  if(!out)return;
  const at=cloudState.lastSyncedAt;
  out.textContent=status==='已同步'&&at?status+' · '+(Date.now()-Date.parse(at)<60000?'刚刚':
    new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})):status;
  out.classList.toggle('danger',!!cloudConflict);
  if(reset){
    $('#cloudEnabled').checked=cloudState.enabled;
    $('#cloudUrl').value=cloudState.serverUrl||'';
    $('#cloudToken').value='';
    $('#cloudToken').placeholder=cloudState.hasToken?'已保存 · 留空沿用原密钥':'输入服务器密钥';
    $('#cloudClear').hidden=!cloudState.hasToken&&cloudState.lastError!=='InvalidState';
    $('#cloudHint').textContent=cloudState.enabled?'修改地址或密钥后点「立即同步」保存。关闭同步会保留密钥。':
      '填写地址和密钥后开启，同步全部日程和外观设置。密钥由 Windows 加密保存，不随备份导出。';
  }
}
function bindCloud(){
  showCloudStatus(cloudStatus,true);
  const enabled=$('#cloudEnabled'),url=$('#cloudUrl'),token=$('#cloudToken'),hint=$('#cloudHint');
  async function apply(action){
    if(action==='configure'&&!enabled.checked){
      hint.textContent='请先开启云同步。';
      return;
    }
    const options={enabled:enabled.checked,url:url.value.trim(),token:token.value.trim()};
    try{
      if(action==='test'){
        hint.textContent='正在验证服务器和密钥…';
        const code=await cloudCall('test',options);
        hint.textContent=[200,404].includes(code)?'连接成功，密钥有效。':[401,403].includes(code)?'密钥无效，请重新输入。':'连接失败，请检查服务器。';
      }else{
        if(action==='disable'||action==='clear')options.enabled=false;
        await cloudCall(action==='clear'?'clear':'configure',options);
      }
    }catch{
      if(action!=='test')enabled.checked=cloudState.enabled;
      hint.textContent='请检查 HTTPS 地址和密钥。更换服务器时需重新输入密钥。';
    }
  }
  enabled.onchange=()=>apply(enabled.checked?'configure':'disable');
  $('#cloudTest').onclick=()=>apply('test');
  $('#cloudNow').onclick=()=>{
    if(cloudConflict&&!cloudState.authFailed&&!token.value&&url.value===cloudState.serverUrl){
      if(cloudConflict.code==='Incompatible')syncCloud();
      else promptCloudConflict();
    }else apply('configure');
  };
  $('#cloudClear').onclick=()=>apply('clear');
  $('#settings').onclose=()=>{token.value='';};
}
let cloudPromptTimer;
function promptCloudConflict(){
  clearTimeout(cloudPromptTimer);
  if(!cloudConflict||$('#cloudConflict')?.open)return;
  if(drag||editor.open||manager.open||$('#confirmBox').open||$('#quickForm input')?.value){
    cloudPromptTimer=setTimeout(promptCloudConflict,300);
    return;
  }
  const problem=cloudConflict;
  const box=document.createElement('dialog');
  box.id='cloudConflict';
  box.onclose=()=>box.remove();
  const newer=problem.code==='Incompatible';
  box.innerHTML=titleBar(newer?'需要更新 Meridian':'云同步有冲突')+
    '<p>'+(newer?'日程包含此版本不支持的数据。已暂停同步，请更新 Meridian 后重试。':
      problem.remoteRev?'本机和云端的日程无法自动合并。选择后会替换另一端的整份日程，建议先导出本机备份。':
      '云端原有的日程已不存在。可以用本机日程重新建立云端副本。')+'</p>'+
    '<div class="cloud-actions"><button class="secondary" id="cloudBackup" autofocus>先导出本机备份</button>'+
    (newer?'':'<button class="secondary" id="cloudLocal">保留本机并覆盖云端</button>'+
      (problem.remoteRev?'<button class="secondary" id="cloudRemote">采用云端最新</button>':''))+
    '<button data-close>稍后处理</button></div>';
  document.body.append(box);
  $('#cloudBackup').onclick=()=>{
    try{
      const current=nativeStore.Read();
      download(JSON.stringify(current?DesktopSync.parse(current):data,null,2));
    }catch{
      $('#cloudBackup').textContent='无法读取此版本，请先更新 Meridian';
    }
  };
  for(const [id,choice] of [['cloudLocal','local'],['cloudRemote','remote']]){
    const button=$('#'+id);
    if(button)button.onclick=()=>{box.close();syncCloud(choice);};
  }
  box.showModal();
}
function openSettings(options){
  const el=$('#settings');
  const version=$('meta[name="meridian-version"]')?.content;
  const style=doneStyle(data);
  let editorOpen=options?.expandAcademic===true;
  const cal=AcademicWeeks.resolveCalendar(data);
  const choices=(key,label,items)=>`<label class="pref"><span>${label}</span><select id="${key}">${items.map(([v,n])=>`<option value="${v}" ${data[key]===v?'selected':''}>${n}</option>`).join('')}</select></label>`;
  el.innerHTML=`${titleBar('设置与备份')}
    <div id="themeField"><strong>界面外观</strong><div class="theme-grid">${[['clear','清爽日历'],['paper','纸质手帐'],['focus','专业效率'],['blue','湖蓝']].map(([id,name])=>`<button data-appearance="${id}" aria-pressed="${data.theme===id}"><i></i>${name}</button>`).join('')}</div></div>
    <div class="pref" id="doneStyleField"><span>完成标记样式</span>
      <div class="done-style-switch" role="group" aria-label="完成标记样式">
        <button type="button" data-done-choice="check" aria-pressed="${style==='check'}"><svg class="done-swatch" viewBox="0 0 18 14" aria-hidden="true"><path d="M2.5 7.5 7 11.5 15.5 2.5"/></svg>绿色对勾</button>
        <button type="button" data-done-choice="slash" aria-pressed="${style==='slash'}"><i class="done-swatch slash" aria-hidden="true"></i>绿色斜线</button>
      </div>
    </div>
    ${choices('titleSize','日程标题字号',[[16,'16 像素'],[18,'18 像素'],[20,'20 像素'],[22,'22 像素']])}
    ${choices('step','拖动对齐间隔',[[5,'5 分钟'],[15,'15 分钟'],[30,'30 分钟']])}
    ${choices('zoom','时间表行高',[[44,'紧凑'],[60,'标准'],[84,'宽松']])}
    ${choices('startHour','打开时从几点看起',Array.from({length:24},(_,i)=>{
      const hour=(i+START_MINUTE/60)%24;
      return [hour,(hour<6?'次日 ':'')+time(hour*60)];
    }))}
    <section id="academicField" class="academic-field">
      <div class="pref academic-head">
        <label class="academic-switch-label" for="academicEnabled">显示校历周数</label>
        <div class="academic-head-controls">
          <button type="button" id="toggleAcademicEditor" class="academic-toggle-editor" aria-expanded="${editorOpen}"><span id="academicSummary"></span>${icon('ChevronDown',15)}</button>
          <input type="checkbox" id="academicEnabled" class="toggle-switch" aria-label="显示校历周数" ${cal.enabled?'checked':''}>
        </div>
      </div>
      <div id="academicPanel" class="academic-panel" ${editorOpen?'':'hidden'}>
        <div class="academic-toolbar">
          <button type="button" id="loadShtech" class="academic-chip">载入上海科技大学校历（2025–2027）</button>
          <button type="button" id="clearAcademic" class="academic-chip danger">清空</button>
          <button type="button" id="addTerm" class="academic-chip accent">${icon('Plus',14)}新增学期/假期</button>
        </div>
        <div id="academicList" class="academic-list"></div>
        <p class="academic-hint">第 1 周开始日期会自动对齐到所在周的周一，修改后立即生效。</p>
      </div>
    </section>
    ${nativeStore?cloudSection:''}
    <div class="data-box"><b>本机数据</b><p>${nativeStore?'数据存放在 %LOCALAPPDATA%\\ShiyuPlanner，自动保留上一版。':'数据仅存在当前浏览器中。移动网页文件、更换浏览器或清理浏览数据前请导出备份。不会自动同步到其他设备。'}</p>
    ${saveFailure?'<p class="danger">'+esc(saveFailure)+'</p>':''}
    <div class="backup"><button class="secondary" id="export">${icon('Download',16)}导出备份</button>
    <button class="secondary" id="import">${icon('Upload',16)}导入备份</button></div></div>
    <div class="actions"><button class="primary" data-close>完成</button></div>
    <p class="settings-version">Meridian${version?' v'+esc(version):''}</p>`;
  function renderAcademic(){
    const current=AcademicWeeks.resolveCalendar(data);
    $('#academicEnabled',el).checked=current.enabled;
    $('#academicSummary',el).textContent=current.terms.length?current.terms.length+' 个学期/假期':'未配置';
    const list=$('#academicList',el);
    if(!current.terms.length){
      list.innerHTML='<p class="academic-empty">尚未配置学期或假期，可新增自定义校历或载入预设。</p>';
      return;
    }
    list.innerHTML=current.terms.map((t,i)=>`<div class="academic-row" data-index="${i}">
      <input type="text" data-field="name" aria-label="学期或假期名称" maxlength="40" placeholder="如 2026 秋学期" value="${esc(t.name)}">
      <select data-field="type" aria-label="类型">
        <option value="term" ${t.type==='term'?'selected':''}>学期</option>
        <option value="break" ${t.type==='break'?'selected':''}>假期</option>
      </select>
      <input type="date" data-field="startDate" aria-label="第 1 周开始日期" min="1900-01-01" max="2199-12-31" value="${t.startDate}">
      <label class="academic-weeks-input"><input type="number" data-field="weeks" aria-label="总周数" min="1" max="60" value="${t.weeks}"><span>周</span></label>
      <button type="button" class="icon-btn" data-remove-term="${i}" title="删除" aria-label="删除 ${esc(t.name)}">${icon('Trash2',15)}</button>
      <small class="academic-range">${t.startDate} 至 ${AcademicWeeks.termEndDate(t.startDate,t.weeks)}</small>
    </div>`).join('');
  }
  renderAcademic();
  $('#toggleAcademicEditor',el).onclick=()=>{
    editorOpen=!editorOpen;
    $('#academicPanel',el).hidden=!editorOpen;
    $('#toggleAcademicEditor',el).setAttribute('aria-expanded',editorOpen);
  };
  $('#academicEnabled',el).onchange=e=>{
    const next=AcademicWeeks.resolveCalendar(data);
    next.enabled=e.target.checked;
    if(!change({...data,academicCalendar:next},''))e.target.checked=AcademicWeeks.resolveCalendar(data).enabled;
    renderAcademic();
  };
  $('#loadShtech',el).onclick=()=>{
    const next=AcademicWeeks.resolveCalendar(data);
    next.terms=AcademicWeeks.presetShanghaitech();
    if(change({...data,academicCalendar:next},'已载入上海科技大学 2025–2027 校历'))renderAcademic();
  };
  $('#clearAcademic',el).onclick=()=>{
    const next=AcademicWeeks.resolveCalendar(data);
    next.terms=[];
    if(change({...data,academicCalendar:next},'已清空校历区间'))renderAcademic();
  };
  $('#addTerm',el).onclick=()=>{
    const next=AcademicWeeks.resolveCalendar(data);
    const startDate=AcademicWeeks.nextTermStartDate(next.terms,weekDay);
    next.terms.push({name:'新学期',startDate,weeks:16,type:'term'});
    if(change({...data,academicCalendar:next},'')){
      renderAcademic();
      const input=$$('.academic-row input[data-field="name"]',el).at(-1);
      if(input){input.scrollIntoView({block:'nearest'});input.focus();input.select();}
    }
  };
  $('#academicList',el).onchange=e=>{
    const row=e.target.closest('.academic-row');
    if(!row)return;
    const index=Number(row.dataset.index);
    const nameEl=$('[data-field="name"]',row), typeEl=$('[data-field="type"]',row);
    const startEl=$('[data-field="startDate"]',row), weeksEl=$('[data-field="weeks"]',row);
    const name=nameEl.value.trim(), type=typeEl.value, startDate=startEl.value, weeks=Number(weeksEl.value);
    const current=AcademicWeeks.resolveCalendar(data);
    const prev=current.terms[index];
    if(!prev)return;
    if(!name||!AcademicWeeks.validDate(startDate)||!Number.isInteger(weeks)||weeks<1||weeks>60){
      toast('请填写有效名称、开始日期和 1–60 的周数');
      nameEl.value=prev.name;typeEl.value=prev.type;startEl.value=prev.startDate;weeksEl.value=prev.weeks;
      return;
    }
    const aligned=AcademicWeeks.monday(startDate);
    current.terms[index]={name,type,startDate:aligned,weeks};
    if(!change({...data,academicCalendar:current},aligned!==startDate?'已自动对齐到周一 '+aligned:'')){
      nameEl.value=prev.name;typeEl.value=prev.type;startEl.value=prev.startDate;weeksEl.value=prev.weeks;
      return;
    }
    nameEl.value=name;
    startEl.value=aligned;
    weeksEl.value=weeks;
    $('.academic-range',row).textContent=aligned+' 至 '+AcademicWeeks.termEndDate(aligned,weeks);
    $('[data-remove-term]',row).setAttribute('aria-label','删除 '+name);
  };
  $('#academicList',el).onclick=e=>{
    const btn=e.target.closest('[data-remove-term]');
    if(!btn)return;
    const index=Number(btn.dataset.removeTerm);
    const next=AcademicWeeks.resolveCalendar(data);
    next.terms.splice(index,1);
    if(change({...data,academicCalendar:next},''))renderAcademic();
  };
  for(const btn of $$('[data-appearance]',el))btn.onclick=()=>{
    if(btn.dataset.appearance===data.theme)return;
    if(!change({...data,theme:btn.dataset.appearance},''))return;
    for(const other of $$('[data-appearance]',el))other.setAttribute('aria-pressed',other===btn);
  };
  for(const btn of $$('[data-done-choice]',el))btn.onclick=()=>{
    if(btn.dataset.doneChoice===doneStyle(data))return;
    if(!change({...data,doneStyle:btn.dataset.doneChoice},''))return;
    for(const other of $$('[data-done-choice]',el))other.setAttribute('aria-pressed',other===btn);
  };
  for(const select of $$('.pref select',el))select.onchange=()=>{
    const at=(scrollArea.scrollTop+14)/data.zoom;
    const val=Number(select.value);
    if(!change({...data,[select.id]:val},'')){select.value=data[select.id];return;}
    if(select.id==='zoom')scrollArea.scrollTop=at*data.zoom-14;
    if(select.id==='startHour')scrollStart();
  };
  if(nativeStore)bindCloud();
  $('#export').onclick=download; $('#import').onclick=()=>$('#importFile').click();
  el.showModal();
  if(editorOpen)$('#academicField',el)?.scrollIntoView({block:'nearest'});
}
$('#academicWeek').onclick=()=>openSettings({expandAcademic:true});
$('#importFile').onchange=async e=>{
  const file=e.target.files[0]; if(!file)return;
  e.target.value='';
  try {
    if(file.size>20*1024*1024)throw Error();
    const text=await file.text();
    const incoming=nativeStore?DesktopSync.parse(text):validate(JSON.parse(text));
    const extra=incoming.markers?.length?'和 '+incoming.markers.length+' 个时间点':'';
    confirmAction('恢复备份？','备份中有 '+incoming.tasks.length+' 条事项'+extra+'，将替换当前的 '+data.tasks.length+' 条记录。需要时可点击撤销。','恢复',()=>{
      $('#settings').close();
      if(change(incoming,'已恢复备份',true,true))scrollStart();
    });
  }catch(e){
    const reason=nativeStore&&e instanceof DesktopSync.Incompatible?e.message:'请选择从 Meridian 导出的有效 JSON 备份文件。你的现有事项未受影响。';
    confirmAction('无法导入',reason,'知道了',()=>{});
  }
};
function openHelp(){
  const el=$('#help');
  el.innerHTML=`${titleBar('使用 Meridian')}
  <div class="hints">
    <p><b>凌晨的安排</b>一列从当天 06:00 排到次日 06:00。凌晨事项显示在前一天的 24:00 下方，编辑时使用实际日期。</p>
    <p><b>快速记录</b>点分组右侧的 ＋，写下事项后按回车，接着记下一条。按 Esc 收起输入框。</p>
    <p><b>待办清单</b>点标题旁的铅笔管理分组。浅色行是未安排的事项。左侧只显示还没标记完成情况的事项，过期区和各分组同步更新。</p>
    <p><b>安排时间</b>从清单拖到某一天即可安排。普通事项再拖一次可以改期，拖回左边可取消安排。双击空白处或上下拖出时段也能创建日程。</p>
    <p><b>只定日期</b>还没想好具体时段时，新建或编辑事项可直接选「只定日期」（无需勾选可延长），或直接把左侧待办、时间轴卡片拖到某天的日期表头上放入「当天」栏；右键日期表头也可直接新建当天事项。从「当天」栏向下拖进时间轴即可定具体时段，拖回左侧待办取消安排。</p>
    <p><b>可延长</b>新建或双击事项名称，选「只定日期」或「指定时段」，勾选「可延长」即可记录进度、续排或多项共用一个时段。双击其中一项，取消勾选即可将这一项改回普通日程。</p>
    <p><b>接着做</b>先保存进度，有空时再把可延长事项从左侧拖到新时间。原安排会保留，后续安排标「续」。也可以直接点「保存并续排」。</p>
    <p><b>共用时段</b>拖动一行可单独改期，拖到另一张可延长卡片上可加入那次安排。拖动共用时间或空白处移动整组。悬停在某一行可单独打勾或打叉。</p>
    <p><b>取消一次</b>把卡片或其中一行拖回左侧，或双击可延长事项，点垃圾桶后选「只取消这次」。其他安排会保留。误操作可按 Ctrl + Z 撤销。</p>
    <p><b>截止时间</b>新建或编辑时点「添加截止时间」。只填日期就按当天 24:00 截止。未安排的事项也能设置，改动日程不会改变截止时间。</p>
    <p><b>看截止线</b>半透明红线标在截止时刻，可穿过日程。点右侧的小字查看事项，多项挤在一起时可点开查看当列清单。标记完成情况后，红线会收起。按 Ctrl + K 选择「截止时间」可按先后查看。</p>
    <p><b>时间点标记</b>点顶栏书签图标（或按 M、右键点击时间表、或在新建时切到「时间点」）可在具体时刻画一条半透明横线，默认紫色且支持自选颜色。横线直接覆盖在日程上方，不占用时段，也不放进左侧待办或标记完成。点线上标签即可编辑或删除。</p>
    <p><b>调整或编辑</b>拖动日程中间可移动，拖上、下边缘可改变起止时间。双击卡片编辑详情，触屏可轻点，长按后拖动。</p>
    <p><b>遇到冲突</b>重叠时段用斜纹标记。将鼠标放在卡片上可查看完整内容，点击日期可看单日。</p>
    <p><b>标记结果</b>绿勾表示已完成，红叉表示没完成且不再跟进。两种标记都会把事项从左侧待办移除，已安排的日程保留在原位。设置中可切换「绿色对勾」或「绿色斜线」完成样式。按 Ctrl + K 打开「全部事项」，清除标记即可恢复到待办。</p>
    <p><b>突出重点</b>双击事项打开详情，勾选「标为重点」并保存，事项周围就会出现半透明蓝框。按 Ctrl + K 选择「重点」可以集中查看。</p>
    <p><b>查找与撤销</b>按 Ctrl + K 搜索或按完成情况筛选，Ctrl + Z 撤销上一步。</p>
    <p><b>调大标题</b>左下角设置里可以调整日程标题字号和行高。鼠标悬停在卡片上可以查看完整名称、时间和地点。</p>
  </div>
  <div class="actions"><button class="primary" data-close>知道了</button></div>`;
  el.showModal();
}
