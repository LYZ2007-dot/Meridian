'use strict';
((M,P)=>{
  const {$,state:S,icon,esc,native,sheet,close,toast}=M;
  const option=(key,value,name)=>`<option value="${key}" ${key===value?'selected':''}>${esc(name)}</option>`;
  const row=(action,label,glyph,disabled=false)=>`<button type="button" data-action="${action}" ${disabled?'disabled':''}>${icon(glyph)}<span>${label}</span>${icon('ChevronRight',17)}</button>`;
  const pref=(title,key,dict)=>`<label><span>${title}</span><select aria-label="${title}" data-pref="${key}">${Object.entries(dict).map(([k,v])=>option(k,String(key==='doneStyle'?P.doneStyle(M.data):M.data[key]),v)).join('')}</select></label>`;

  function settings(){
    const form=sheet({title:'设置与备份',action:'',html:`
      ${M.webApp ? `<section class="web-settings">
        <p class="web-status" id="webStatus" role="status"></p>
        ${M.webApp.standalone ? '' : `<p>${M.webApp.steps}。若提示登录，请使用同一 ChatGPT 账号。</p>
          <p>Safari 与主屏幕可能分开存储。请联网从主屏幕打开「Meridian」，确认离线就绪后再记录事项或导入备份。</p>`}
        <button type="button" data-action="retryOffline" hidden>重新检查离线状态</button>
      </section>` : ''}
      <p class="menu-label">我的手帐</p>
      <div class="menu">
        ${row('groups','编辑分组','NotebookTabs',M.locked)}
        ${row('undo','撤销上一步','Undo2',!M.canUndo)}
        ${pref('界面外观','theme',{paper:'纸质手帐',clear:'清爽日历',focus:'专业效率',blue:'湖蓝'})}
        ${pref('完成标记样式','doneStyle',{check:'绿色对勾',slash:'绿色斜线'})}
        ${pref('日程字号','titleSize',{16:'小',18:'标准',20:'大',22:'更大'})}
        ${pref('时间轴行高','zoom',{44:'紧凑',60:'标准',84:'宽松'})}
        ${pref('时间轴起始位置','startHour',Array.from({length:24},(_,i)=>P.time(i*60)))}
        ${pref('新建时段间隔','step',{5:'5 分钟',15:'15 分钟',30:'30 分钟'})}
        <label><span>显示已过时间的待办</span><input type="checkbox" id="showOverdue" ${M.data.showOverdue?'checked':''}></label>
      </div>
      <p class="menu-label">本机数据 · ${M.data.tasks.length} 件事项${M.data.markers?.length?' · '+M.data.markers.length+' 个时间点':''}</p>
      <div class="menu">
        ${row('export','导出 JSON 备份','Download',M.locked)}
        ${row('import','导入备份','Upload')}
        ${row('previous','恢复上一次保存','History')}
      </div>
      <p class="menu-note">${M.locked?'读取失败，已停止自动保存。请恢复上一版或导入备份。':
        '数据仅保存在'+(native?'这台 iPhone 的应用中':M.webApp?.standalone?'当前主屏幕 App 中':'当前浏览器中')+'。可通过 JSON 备份和电脑版互相转移，导入将替换现有数据。'}</p>
      <p class="menu-note">每天从 06:00 开始，到次日 06:00 结束。时间到了，未标记的事项仍会保留。</p>`});
    M.webApp?.refresh();
    for(const field of form.querySelectorAll('[data-pref],#showOverdue')){
      field.disabled=M.locked;
      field.onchange=async()=>{
        const key=field.dataset.pref||'showOverdue';
        const next=key==='theme'||key==='doneStyle'?field.value:key==='showOverdue'?field.checked:+field.value;
        const ok=await M.change({...M.data,[key]:next});
        if(ok){
          form.querySelector('[data-action="undo"]').disabled=false;
          if(key==='startHour'&&S.tab==='agenda'&&S.grid)M.scrollAgenda();
        }else if(key==='showOverdue')field.checked=M.data[key];
        else field.value=key==='doneStyle'?P.doneStyle(M.data):M.data[key];
      };
    }
    for(const button of form.querySelectorAll('[data-action]'))button.onclick=async()=>{
      if(M.busy)return;
      switch(button.dataset.action){
        case 'retryOffline':M.webApp.check();break;
        case 'groups':manageGroups();break;
        case 'undo':if(await M.undo())close();break;
        case 'export':await exportFile();break;
        case 'import':if(native)await readText(()=>native.postMessage({action:'import'}));else $('#importFile').click();break;
        case 'previous':await readText(()=>M.previous(),true);break;
      }
    };
  }
  async function exportFile(){
    const value=JSON.stringify(M.data);
    try{
      if(native){
        if(await native.postMessage({action:'export',value}))toast('备份已导出');
        return;
      }
      const file=new File([value],'Meridian-'+P.dateKey()+'.json',{type:'application/json'});
      if(location.protocol==='https:'&&navigator.canShare?.({files:[file]})){
        await navigator.share({files:[file]});
        return;
      }
      const link=document.createElement('a');
      link.href=URL.createObjectURL(file);link.download=file.name;
      document.body.appendChild(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    }catch(e){if(e.name!=='AbortError')toast('无法导出备份，请重试');}
  }
  async function readText(reader,previous=false){
    let raw,parsed,plan;
    try{raw=await reader();}
    catch{toast('读取备份失败，请检查文件');return;}
    if(!raw){if(previous)toast('还没有上一版备份');return;}
    try{parsed=JSON.parse(raw.replace(/^\uFEFF/,''));}
    catch{toast('无法识别这份 JSON 备份，原数据未变');return;}
    try{plan=P.validate(parsed);}catch(e){toast(e.message);return;}
    const markerNote=plan.markers?.length?'、'+plan.markers.length+' 个时间点':'';
    if(!await M.confirm(previous?'恢复上一版？':'导入备份？',
      '将用备份中的 '+plan.tasks.length+' 件事项'+markerNote+'和 '+plan.groups.length+' 个分组替换本机现有数据。',previous?'恢复':'替换并导入'))return;
    if(await M.change(plan,previous?'已恢复上一版':'已导入备份',{restore:true})){
      S.folded.clear();S.query='';S.filter='any';
      close();M.render(true);
    }
  }
  $('#importFile').onchange=e=>{
    const file=e.target.files[0];e.target.value='';
    if(!file)return;
    if(file.size>20*1024*1024){toast('备份不能超过 20 MB');return;}
    readText(()=>file.text());
  };
  function manageGroups(){
    const list=M.data.groups;
    const form=sheet({title:'编辑分组',action:'',html:`
      <div class="menu">${list.map((g,i)=>`<div class="group-pref tone${g.tone}">
        <button type="button" data-config="${g.id}">${icon(g.icon)}<span>${esc(g.name)}</span>${icon('Pencil',16)}</button>
        <button type="button" aria-label="上移" data-move="-1" data-index="${i}" ${!i?'disabled':''}>${icon('ChevronUp')}</button>
        <button type="button" aria-label="下移" data-move="1" data-index="${i}" ${i===list.length-1?'disabled':''}>${icon('ChevronDown')}</button>
      </div>`).join('')}${row('newGroup','新增分组','Plus')}</div>
      <p class="menu-note">新建事项默认放入第一个分组。轻点组名可修改名称、颜色和图标。</p>`});
    for(const b of form.querySelectorAll('[data-config]'))b.onclick=()=>configure(M.groups.get(+b.dataset.config));
    form.querySelector('[data-action="newGroup"]').onclick=()=>configure();
    for(const b of form.querySelectorAll('[data-move]'))b.onclick=async()=>{
      const from=+b.dataset.index,to=from+Number(b.dataset.move),groups=list.slice();
      [groups[from],groups[to]]=[groups[to],groups[from]];
      const scroll=$('#sheetBody').scrollTop;
      if(await M.change({...M.data,groups})){
        manageGroups();$('#sheetBody').scrollTop=scroll;
      }
    };
  }
  function configure(original){
    const list=M.data.groups;
    let id=0;while(M.groups.has(id))id++;
    const g=original||{id,name:'',tone:0,icon:'BookOpen'};
    const count=M.data.tasks.filter(t=>t.color===g.id).length;
    const removable=original&&list.length>1;
    const back=()=>{manageGroups();return false;};
    const form=sheet({title:original?'修改分组':'新增分组',onCancel:back,
      html:`<div class="menu"><label>名称<input type="text" id="groupName" maxlength="30" placeholder="输入组名" value="${esc(g.name)}"></label></div>
      <p class="menu-label">分组颜色</p><div class="palette">
      ${Object.entries(P.groupTones).map(([k,v])=>`<label class="tone${k}">
        <input type="radio" name="tone" value="${k}" aria-label="${v}" ${+k===g.tone?'checked':''}><span>${icon('Check',18)}</span>
      </label>`).join('')}</div>
      <p class="menu-label">图标</p><div class="palette symbols">
      ${Object.entries(P.groupSymbols).map(([k,v])=>`<label><input type="radio" name="symbol" value="${k}" aria-label="${v}" ${k===g.icon?'checked':''}><span>${icon(k,22)}</span></label>`).join('')}</div>
      ${removable?`<div class="menu delete-group">
        ${count?`<label><span>将 ${count} 件事项移到</span><select id="destination" aria-label="接收事项的分组"><option value="">请选择</option>
          ${list.filter(t=>t!==g).map(t=>option(t.id,-1,t.name)).join('')}</select></label>`:''}
        ${row('deleteGroup','删除分组','Trash2')}</div>`:''}`,
      onSubmit:async f=>{
        const name=$('#groupName').value.trim();
        if(!name||list.some(t=>t!==g&&t.name===name)){toast('请填写不重复的分组名称');return;}
        const edited={id:g.id,name,tone:+f.elements.tone.value,icon:f.elements.symbol.value};
        const groups=original?list.map(t=>t===g?edited:t):[...list,edited];
        if(await M.change({...M.data,groups}))back();
      }});
    if(!original)$('#groupName').focus();
    if(removable)form.querySelector('[data-action="deleteGroup"]').onclick=async()=>{
      const destination=$('#destination')?.value;
      if(count&&!destination){toast('请选择接收事项的分组');return;}
      if(await M.confirm('删除「'+g.name+'」？',count?'事项将转到「'+M.groups.get(+destination).name+'」，排期和进度都会保留。':'该分组中没有事项。','删除')){
        if(await M.change(P.removeGroup(M.data,g.id,+destination))){
          S.folded.delete(g.id);back();
        }
      }
    };
  }
  Object.assign(M,{settings,manageGroups});
})(Mobile,Planner);
