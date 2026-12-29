'use strict';
const manager=$('#groupManager');
const {groupTones,groupSymbols,removeGroup}=Planner;
const groupSize=id=>data.tasks.filter(t=>t.color===id).length;

function showGroups(focusId){
  const action=(kind,label,symbol,disabled=false)=>`<button type="button" data-action="${kind}" class="icon-btn" title="${label}" aria-label="${label}" ${disabled?'disabled':''}>${icon(symbol,16)}</button>`;
  manager.innerHTML=`${titleBar('编辑分组')}
    <div class="group-list">${data.groups.map((g,index)=>`
      <div class="group-entry c${g.tone}" data-entry="${g.id}">
        <button class="entry-name" data-action="edit" title="${esc(g.name)}"><i>${icon(g.icon,18)}</i><b>${esc(g.name)}</b></button>
        ${action('up','上移','ChevronUp',index===0)}
        ${action('down','下移','ChevronDown',index===data.groups.length-1)}
        ${action('edit','编辑','Pencil')}
        ${action('remove',data.groups.length===1?'至少保留一个分组':'删除分组','Trash2',data.groups.length===1)}
      </div>`).join('')}
    </div>
    <label class="overdue-pref"><input id="showOverdue" type="checkbox" ${data.showOverdue?'checked':''}>显示「已过时间，待处理」</label>
    <div class="actions"><button class="secondary" id="addGroup">${icon('Plus',16)}新增分组</button>
    <div class="grow"></div><button class="primary" data-close>完成</button></div>`;
  $('#addGroup').onclick=()=>editGroup();
  $('#showOverdue').onchange=e=>change({...data,showOverdue:e.target.checked});
  $('.group-list',manager).onclick=async e=>{
    const button=e.target.closest('[data-action]');
    if(!button||button.disabled)return;
    const id=+button.closest('[data-entry]').dataset.entry;
    const action=button.dataset.action;
    if(action==='edit')return editGroup(groupAt(id));
    if(action==='remove')return askRemoveGroup(groupAt(id));
    const groups=data.groups.slice();
    const i=groups.findIndex(g=>g.id===id),j=i+(action==='up'?-1:1);
    if(!groups[j])return;
    [groups[i],groups[j]]=[groups[j],groups[i]];
    if(await change({...data,groups}))showGroups(id);
  };
  if(!manager.open)manager.showModal();
  if(focusId!=null)$('[data-entry="'+focusId+'"] .entry-name',manager)?.focus();
}

function editGroup(current){
  const toneNames={...groupTones};
  if(data.theme!=='paper')Object.assign(toneNames,{0:'蓝色',1:'橙色',2:'紫色'});
  const tones=Object.keys(toneNames).map(Number), symbols=Object.keys(groupSymbols);
  const tone=current?.tone??tones.find(n=>!data.groups.some(g=>g.tone===n))??tones[data.groups.length%tones.length];
  const symbol=current?.icon??symbols.find(i=>!data.groups.some(g=>g.icon===i))??'Tag';
  manager.innerHTML=`<form id="groupForm">
    ${titleBar(current?'编辑分组':'新增分组')}
    <input id="groupName" class="title-field" aria-label="分组名称" placeholder="分组名称" required maxlength="30" autocomplete="off" value="${esc(current?.name||'')}">
    <fieldset><legend>分组颜色</legend><div class="tone-list">
      ${tones.map(n=>`<label class="c${n}" title="${toneNames[n]}"><input type="radio" name="tone" aria-label="${toneNames[n]}" value="${n}" ${tone===n?'checked':''}><i>${icon('Check',17)}</i></label>`).join('')}
    </div></fieldset>
    <fieldset><legend>分组图标</legend><div id="symbolList" class="c${tone}">
      ${symbols.map(i=>`<label title="${groupSymbols[i]}"><input type="radio" name="symbol" aria-label="${groupSymbols[i]}" value="${i}" ${symbol===i?'checked':''}><i>${icon(i,20)}</i></label>`).join('')}
    </div></fieldset>
    <div class="actions"><button type="button" class="secondary" data-back>取消</button><button type="submit" class="primary">保存</button></div>
  </form>`;
  const form=$('#groupForm'), name=$('#groupName');
  name.focus();name.select();
  name.oninput=()=>name.setCustomValidity('');
  form.onchange=()=>$('#symbolList').className='c'+form.elements.tone.value;
  $('[data-back]',manager).onclick=()=>showGroups(current?.id);
  form.onsubmit=async e=>{
    e.preventDefault();
    const value=name.value.trim();
    const duplicate=data.groups.some(g=>g.id!==current?.id && g.name===value);
    if(!value||duplicate){
      name.setCustomValidity(!value?'请输入分组名称':'已有同名分组，请换个名称。');
      name.reportValidity();return;
    }
    let id=current?.id??0;
    if(!current)while(groupAt(id))id++;
    const updated={id,name:value,tone:+form.elements.tone.value,icon:form.elements.symbol.value};
    const groups=current?data.groups.map(g=>g.id===id?updated:g):[...data.groups,updated];
    if(!current)folded.delete(id);
    if(await change({...data,groups})){
      showGroups(id);
      if(!current)$('[data-group="'+id+'"]')?.scrollIntoView({block:'nearest'});
    }
  };
}

function askRemoveGroup(group){
  const tasks=groupSize(group.id),goals=data.monthlyGoals.filter(g=>g.groupId===group.id).length;
  const count=tasks+goals;
  manager.innerHTML=`${titleBar('删除分组')}
    <p>${count?`「${esc(group.name)}」中有 ${tasks} 条事项、${goals} 条月计划（含已完成）。请选择接收分组，时间、地点和完成情况都会保留。`:`确定删除空分组「${esc(group.name)}」吗？`}</p>
    ${count?`<label class="pref transfer">移至<select id="transferTo"><option value="">选择分组</option>${data.groups.filter(g=>g.id!==group.id).map(g=>`<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></label>`:''}
    <div class="actions"><button class="secondary" data-back>取消</button>
    <button class="primary" id="removeGroup" ${count?'disabled':''}>${count?'转移并删除分组':'删除分组'}</button></div>`;
  const destination=$('#transferTo'),remove=$('#removeGroup');
  if(destination)destination.onchange=()=>{remove.disabled=destination.value==='';};
  $('[data-back]',manager).onclick=()=>showGroups(group.id);
  remove.onclick=async()=>{
    if(count&&!destination.value)return;
    const target=destination?+destination.value:undefined;
    if(await change(removeGroup(data,group.id,target))){
      folded.delete(group.id);
      if(target!=null){folded.delete(target);renderSide();}
      showGroups(target);
    }
  };
}
$('#manageGroups').onclick=()=>finishQuick(()=>{
  openGroup=-1;renderSide();
  showGroups();
});
