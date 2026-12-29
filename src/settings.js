'use strict';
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
  const editorOpen=options?.expandAcademic===true;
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
  bindAcademicSettings(el,editorOpen);
  bindAppearanceSettings(el);
  if(nativeStore)bindCloud();
  $('#export').onclick=download; $('#import').onclick=()=>$('#importFile').click();
  el.showModal();
  if(editorOpen)$('#academicField',el)?.scrollIntoView({block:'nearest'});
}

function bindAcademicSettings(el,editorOpen){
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
}

function bindAppearanceSettings(el){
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
