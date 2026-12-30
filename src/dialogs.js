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
  const count=Planner.placements(t,sessionsFor(t)).length;
  const message=count?'将删除「'+t.title+'」和它的全部 '+count+' 次安排及进度。其他事项会保留。':'将从清单删除「'+t.title+'」。';
  confirmAction('删除整个事项？',message,'删除整个事项',async()=>{
    if(await change(Planner.removeTask(data,t.id),'已删除「'+t.title+'」及全部安排'))editor.close();
  });
}
function cancelOccurrence(source,taskId,fromEditor=false){
  const task=taskId&&byId(taskId);
  const entries=(source?.items||[]).filter(i=>!task||i.taskId===taskId);
  const notes=entries.some(i=>i.progress);
  const label=task?'「'+task.title+'」':'这一组 '+entries.length+' 项';
  async function apply(){
    if(task)folded.delete(task.color);
    if(await change(Planner.cancelPlacement(data,source,taskId),'已取消'+label+'的本次安排')&&fromEditor)editor.close();
  }
  if(!fromEditor&&!notes&&task){apply();return;}
  const ordinaryDay=Planner.isPlainSession(task,source);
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
    const overlapping=Planner.scheduledBlocks(data).filter(o=>o.id!==id && o.start && o.start<end && o.end>start);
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
  const context=editorContext(task,startTime,endTime,occurrence);
  const {t}=context;
  editor.innerHTML=taskEditorHTML(context);
  const form=$('#editForm');
  const fields=bindEditorSchedule(context,form);
  bindEditorActions(context,form,fields);
  if(!editor.open)editor.showModal();
  $('.group-select input:checked',editor)?.parentElement.scrollIntoView({block:'nearest'});
  $('#titleField').focus();
  if(task) $('#titleField').setSelectionRange(t.title.length,t.title.length);
}

function editorContext(task,startTime,endTime,occurrence){
  const t=task||blank();
  if(!task)t.color=data.groups[0].id;
  // A list opens the time it displays. A grid card always edits that specific occurrence.
  const source=occurrence===undefined?sessionById(slotFor(t)?.id):occurrence;
  const linked=!!source||!!sessionsFor(t).length;
  const sourceItem=Planner.sessionItem(source,t.id);
  const progress=Planner.occurrenceProgress(t,source);
  const initialOutcome=itemOutcome(t,sourceItem);
  const daySeed=!task&&typeof startTime==='string'&&validDate(startTime)?startTime:null;
  const timedSeed=daySeed?null:startTime;
  const a=source?(source.start||source.day+'T09:00'):daySeed?daySeed+'T09:00':t.start||timedSeed||stamp(days.includes(columnDate())?columnDate():weekDay,Math.max(9,data.startHour)*60);
  const b=(source?source.end:t.end||endTime)||toPoint(a.slice(0,10),minute(clock(a))+t.duration);
  const initMode=(source?.day||daySeed)?'day':(source||t.start||timedSeed)?'time':'none';
  const initExtend=isExtendable(t,source);
  return {task,t,source,linked,sourceItem,progress,initialOutcome,a,b,initMode,initExtend};
}

function taskEditorHTML({task,t,source,linked,progress,initialOutcome,a,b,initExtend}){
  return `<form id="editForm">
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
    <div data-mv-size></div>
    <div class="actions">
      ${task?`<button type="button" class="icon-btn danger" title="${linked?'取消本次安排或删除整个事项':'删除事项'}" id="delete">${icon('Trash2')}</button>`:''}
      <button type="button" id="saveAndContinue" hidden>保存并续排</button>
      <div class="grow"></div><button type="button" class="secondary" data-close>取消</button>
      <button class="primary" type="submit">保存</button>
    </div>
  </form>`;
}

function bindEditorTiming({t,source,a},schedule){
  const {extending,undatedHours}=schedule;
  const {values,enable}=bindTimes(a,source?.id||t.id,showDeadlineInfo);
  const dueDate=$('#deadlineDate'), dueTime=$('#deadlineTime');
  function readDeadline(){
    return dueDate.disabled||!dueDate.value?null:dueDate.value+(dueTime.value?'T'+dueTime.value:'');
  }
  function showDeadlineInfo(){
    const deadline=readDeadline();
    $('#dateOnlyHint').hidden=!!dueTime.value;
    $('#dateOnly').hidden=!dueTime.value;
    $('#deadlineConflict').hidden=!(schedule.timed()&&deadline&&values().end>deadlineAt(deadline));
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
    if(!dueDate.value)dueDate.value=(undatedHours()?$('#startDate').value:schedule.timed()?$('#endDate').value:'')||dateKey();
    enableDeadline(true);
    dueDate.focus();
  };
  $('#removeDeadline').onclick=()=>{enableDeadline(false);$('#addDeadline').focus();};
  $('#dateOnly').onclick=()=>{dueTime.value='';showDeadlineInfo();dueDate.focus();};
  dueDate.oninput=dueTime.oninput=showDeadlineInfo;
  return {values,enable,readDeadline};
}

function bindEditorSchedule({t,source,sourceItem,a,initMode},form){
  let scheduleMode=initMode;
  const extend=$('#extendable');
  const isScheduled=()=>scheduleMode!=='none';
  const undatedHours=()=>scheduleMode==='day';
  const extending=()=>isScheduled()&&extend.checked;
  const {values,enable,readDeadline}=bindEditorTiming({t,source,a},{
    extending,undatedHours,timed:()=>scheduleMode==='time'
  });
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
    const keptClosed=Planner.staysClosed(t,chosen,sourceItem);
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
  return {readTask,readRange,extending,undatedHours,isScheduled};
}

function bindEditorActions({task,t,source,sourceItem,linked},form,fields){
  const {readTask,readRange,extending,undatedHours,isScheduled}=fields;
  const note=$('#taskProgress');
  watchCapacity(form,()=>Planner.validate(Planner.arrangeTask(data,readTask(),source,readRange(),extending(),
    note.value,extending()?form.elements.outcome.value:undefined)));
  $('#newSession').onclick=()=>{
    const title=$('#titleField');
    title.required=!!task;
    const valid=form.reportValidity();
    title.required=true;
    if(!valid)return;
    const chosen=form.elements.outcome.value;
    const result=readTask();
    const keepWholeDone=Planner.staysClosed(t,chosen,sourceItem);
    const clean=keepWholeDone?withOutcome(result,'done'):withOutcome(result,'unmarked');
    const draft=Planner.sharedDraft(clean,source);
    const current=Planner.withItemOutcome({taskId:t.id,draft,progress:note.value},
      Planner.explicitMark(chosen,sourceItem,keepWholeDone));
    const items=source?source.items.map(i=>i.taskId===t.id?current:i):result.title?[current]:[];
    openSession({id:source?.id,title:source?.title,...readRange(),items},form);
  };
  if($('#completeWholeTask'))$('#completeWholeTask').onclick=async()=>{
    const title=$('#titleField').value.trim();
    if(!title){$('#titleField').setCustomValidity('请填写事项名称');$('#titleField').reportValidity();return;}
    if(!form.reportValidity())return;
    const result=readTask(),range=readRange();
    const chosen=form.elements.outcome.value;
    const preserveMark=Planner.preservedMark(sourceItem,chosen);
    const arranged=Planner.arrangeTask(data,withOutcome(result,'unmarked'),source,range,extending(),note.value,preserveMark);
    const next=setTaskOutcome(arranged,t.id,'done');
    if(!await change(next,'整项已标记为「已完成」'))return;
    editor.close();
  };
  if(task)$('#delete').onclick=()=>linked?cancelOccurrence(source,t.id,true):deleteEntireTask(t);
  $('#titleField').oninput=()=>$('#titleField').setCustomValidity('');
  form.onsubmit=e=>{e.preventDefault();saveTask(false);};
  $('#saveAndContinue').onclick=()=>{if(form.reportValidity())saveTask(true);};
  async function saveTask(continueLater){
    const title=$('#titleField').value.trim();
    if(!title){$('#titleField').setCustomValidity('请填写事项名称');$('#titleField').reportValidity();return;}
    const result=readTask(),range=readRange();
    const chosen=form.elements.outcome.value;
    const next=Planner.arrangeTask(data,result,source,range,extending(),note.value,extending()?chosen:undefined);
    const savedMsg=undatedHours()?'已放到 '+pretty(range.day)+' · 当天':isScheduled()?'已保存时间安排':'已保存到「'+groupAt(result.color).name+'」';
    if(!await change(next,savedMsg))return;
    const saved=byId(t.id);
    if(continueLater&&saved&&outcome(saved)==='unmarked'){openFollowing(range,[{taskId:t.id}]);return;}
    editor.close();
    if(library.open)return;
    if(isScheduled()){
      const slot=sessionsFor(t).find(s=>Planner.sameRange(s,range))||byId(t.id);
      if(slot&&(slot.day||slot.start))showSlot(slot);
    }else if(folded.delete(result.color))renderSide();
  }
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
    confirmAction('删除时间点？','将删除时间点「'+marker.title+'」。','删除',async()=>{
      if(await change(Planner.removeMarker(data,marker.id),'已删除时间点'))editor.close();
    });
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    const title=titleField.value.trim();
    if(!title){titleField.setCustomValidity('请填写时间点名称');titleField.reportValidity();return;}
    const d=dateField.value, clk=timeField.value;
    if(!validDate(d)||!clk)return;
    const nextMarker={id:m.id,title,at:d+'T'+clk,color:selectedColor};
    if(!await change(Planner.putMarker(data,nextMarker),marker?'已更新时间点':'已添加时间点'))return;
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
const libraryPages=taskPages();
function openLibrary(dueDay=''){
  library.dataset.dueDay=dueDay;
  const filters=['全部','未标记','已完成','没完成','未安排','重点'];
  if(dueDay||data.tasks.some(t=>t.deadline))filters.push(dueDay?pretty(dueDay)+' 截止':'截止时间');
  library.innerHTML=`${titleBar('全部事项')}
    <label class="field search-field">${icon('Search',17)}<input type="search" id="query" placeholder="搜索标题、地点或备注" aria-label="搜索事项"><small id="libraryCount" aria-live="polite"></small></label>
    <div class="lib-filters">${filters.map((label,i)=>`<button class="${i===(dueDay?6:0)?'active':''}" data-filter="${i}">${label}</button>`).join('')}</div>
    <div id="results"></div>`;
  bindSearch($('#query'),()=>renderLibrary(true));
  for(const btn of $$('[data-filter]'))btn.onclick=()=>{
    $('.lib-filters .active').classList.remove('active'); btn.classList.add('active'); renderLibrary(true);
  };
  library.showModal(); renderLibrary(true);$('#query').focus();
}
function renderLibrary(reset=false){
  const q=$('#query').value.toLowerCase().trim();
  const filter=+$('.lib-filters .active').dataset.filter;
  const day=library.dataset.dueDay;
  const matches=data.tasks.filter(t=>{
    const include=filter===6?t.deadline&&(!day||outcome(t)==='unmarked'&&columnDate(deadlineAt(t.deadline))===day):
      filter===0?true:filter===1?outcome(t)==='unmarked':filter===2?t.done:filter===3?t.incomplete:
      filter===4?!Planner.hasPlacement(t,sessionsFor(t)):t.starred;
    return include&&(!q||[t.title,t.location,t.notes,groupAt(t.color).name,t.start||'',t.deadline||''].join(' ').toLowerCase().includes(q));
  });
  if(filter===6)matches.sort((a,b)=>Number(outcome(a)!=='unmarked')-Number(outcome(b)!=='unmarked')||
    deadlineAt(a.deadline).localeCompare(deadlineAt(b.deadline)));
  else matches.sort((a,b)=>Number(a.done)-Number(b.done)||(a.start||'').localeCompare(b.start||''));
  function locate(t,slot){
    if(t.deadline&&outcome(t)==='unmarked'&&(filter===6||!slot))
      return `<button title="在时间表中查看截止线" class="icon-btn" data-locate-deadline="${t.id}">${icon('CalendarClock')}</button>`;
    return slot?`<button title="在时间表中查看" class="icon-btn" data-locate="${t.id}">${icon('CalendarDays')}</button>`:'';
  }
  $('#libraryCount').textContent=matches.length+' 项';
  const now=nowKey(),out=$('#results');
  libraryPages(out,matches,t=>{
    const slot=slotFor(t,now);
    return `<article class="result c${toneOf(t)} ${t.done?'done':''}">
    ${highlightFrame(t,true)}
    ${check(t)}<button data-edit="${t.id}"><b>${esc(t.title)}</b><small>${esc(groupAt(t.color).name)} · ${t.start?t.start.slice(0,4)+'年':''}${slotText(slot)} ${esc(t.location)}</small>${deadlineNote(t)}</button>
    ${t.done?'<span class="done-badge">已完成</span>':t.incomplete?'<span class="incomplete-badge">没完成</span>':''}
    ${locate(t,slot)}
    </article>`;
  },reset);
  if(reset)out.scrollTop=0;
  if(!matches.length)out.innerHTML='<p class="empty-results">没有符合条件的事项</p>';
}


const overSync=text=>new TextEncoder().encode(text).length>Planner.MAX_SYNC_BYTES;
const planCounts=plan=>`${plan.tasks.length} 条事项、${plan.monthlyGoals.length} 条月计划、${plan.memos.length} 条随心记和 ${plan.memos.reduce((n,m)=>n+m.annotations.length,0)} 条批注`;
function capacity(plan=data){
  const n=Planner.planBytes(plan),percent=n*100/Planner.MAX_SYNC_BYTES;
  const warning=percent>=95?'danger':percent>=80?'warning':'';
  return `<small class="mv-capacity ${warning}">${plan===data?'当前':'预计'} ${n.toLocaleString()} 字节 · 同步容量 ${percent.toFixed(1)}% ${n>20971520?'超过跨端导入上限':percent>100?'超过 2 MiB，仅可离线保存':percent>=95?'即将用尽，请先备份精简':percent>=80?'容量紧张':''}</small>`;
}
// Delay the full UTF-8 calculation until typing pauses. Actual writes always recheck.
function watchCapacity(root,project){
  let timer;
  const out=$('[data-mv-size]',root);
  out.innerHTML=capacity();
  const update=()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(!out.isConnected)return;
      try{out.innerHTML=capacity(project());}catch{out.innerHTML=capacity();}
    },320);
  };
  root.addEventListener('input',update);
  return update;
}
function viewError(message){
  const out=$$('dialog[open] [data-mv-error]').at(-1);
  if(!out){toast(message,false,7000);return;}
  out.textContent=message;
  out.scrollIntoView({block:'nearest'});
}
function mvDialog(title,content,kind=''){
  const box=document.createElement('dialog'),origin=document.activeElement;
  box.className='mv-dialog '+kind;
  box.setAttribute('aria-label',title);
  box.innerHTML=titleBar(esc(title))+content+'<div class="danger" role="alert" data-mv-error></div>';
  document.body.append(box);
  box.onclose=()=>{
    box.remove();
    if(origin?.isConnected&&!origin.closest('[hidden]'))origin.focus({preventScroll:true});
  };
  box.showModal();
  return box;
}
function mvSave(project,message,check){
  try{return change(project(),message,true,false,check);}
  catch(e){viewError(e.message);return false;}
}
let lastConversion;
async function convertRecord(source,when,month,sourceRevision=lastSaved){
  const kind=month?'月计划':'事项';
  const key=kind+(source.goalId||source.memoId);
  if(lastConversion?.key===key&&performance.now()-lastConversion.time<600)return;
  let result;
  const check=source.goalId?text=>{
    if(text!==sourceRevision||lastSaved!==sourceRevision||!data.monthlyGoals.some(g=>g.id===source.goalId))
      throw new DesktopSync.Conflict('原月计划已删除或内容已更新，请重新核对后再生成事项。');
  }:null;
  const saved=await mvSave(()=>{
    result=month?Planner.makeMonthlyGoal(data,source.memoId,month):Planner.makeTask(data,source,when);
    return result.plan;
  },'已生成独立'+kind,check);
  if(!saved)return false;
  lastConversion={key,time:performance.now()};
  const go=document.createElement('button');
  go.textContent='查看'+kind;
  go.onclick=()=>{
    $('#toast').hidden=true;
    if(month){setMainView('month');DesktopMonth.openGoal(result.goal.id);}
    else{setMainView('week');openEditor(byId(result.task.id));}
  };
  $('#toast').append(go);
  return true;
}

function viewCurrent(base){
  try{if(lastSaved===base&&(nativeStore||browserStore).Read()===base)return true;}catch{}
  viewError('内容已更新，请重新核对。');
  return false;
}
function heatLegend(title){
  return `<span class="mv-legend" title="${title}" aria-label="${title}">少${[0,1,2,3,4].map(i=>'<i class="heat-'+i+'"></i>').join('')}多</span>`;
}
