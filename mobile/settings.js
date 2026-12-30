'use strict';
((M,P)=>{
  const {$,state:S,icon,esc,native,sheet,close,toast}=M;
  const option=(key,value,name)=>`<option value="${key}" ${key===value?'selected':''}>${esc(name)}</option>`;
  const row=(action,label,glyph,disabled=false)=>`<button type="button" data-action="${action}" ${disabled?'disabled':''}>${icon(glyph)}<span>${label}</span>${icon('ChevronRight',17)}</button>`;
  const pref=(title,key,dict)=>`<label><span>${title}</span><select aria-label="${title}" data-pref="${key}">${Object.entries(dict).map(([k,v])=>option(k,String(key==='doneStyle'?P.doneStyle(M.data):M.data[key]),v)).join('')}</select></label>`;
  const localCount=()=>`本机数据 · ${M.data.tasks.length} 件事项 · ${M.data.monthlyGoals.length} 个月计划 · ${M.data.memos.length} 条随心记${M.data.markers?.length?' · '+M.data.markers.length+' 个时间点':''}`;

  function cloudSettings(){
    const {account,username,emailVerified,needsLogin}=M.sync.settings;
    const identity=account?`
      <div class="account-identity"><strong id="accountName">${esc(username||'本机账号')}</strong>
        <p class="cloud-note">${needsLogin?'当前为离线副本':emailVerified?'邮箱已验证':'邮箱尚未验证'} · ${esc(location.host)}</p>
      </div>`:`
      <button type="button" class="account-primary" id="useAccount">使用账号</button>
      <p class="cloud-note">默认离线。登录后可选择日程，再开启同步。</p>
      <h3>单人密钥模式</h3>`;
    return `<section class="cloud-settings" aria-labelledby="cloudHeading">
      <h2 id="cloudHeading">${icon('CloudCheck',21)}云同步</h2>
      ${identity}
      <label class="cloud-toggle"><span>启用云同步</span><input id="cloudEnabled" type="checkbox"></label>
      ${account?'':`<label class="cloud-field">服务器地址<input id="cloudServer" type="url" inputmode="url" autocapitalize="off" spellcheck="false"></label>
      <label class="cloud-field">同步密钥<input id="cloudToken" type="password" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <p class="cloud-note">密钥仅保存在此设备。跨域 HTTPS 服务器需允许此页面访问，并公开 ETag 响应头。</p>`}
      <p id="cloudConfigError" class="cloud-note" role="status" hidden></p>
      <div class="cloud-footer">
        <p id="cloudStatus" role="status"></p>
        <button id="cloudNow" type="button">立即同步</button>
        <button id="cloudReview" type="button" hidden>查看冲突</button>
      </div>
      <div id="cloudCopies" class="cloud-footer" hidden>
        <button id="cloudExportLocal" type="button">导出本机副本</button>
        <button id="cloudExportRemote" type="button">导出云端副本</button>
      </div>
      ${account?`<div class="account-actions">
        <button type="button" id="useAccount">${needsLogin?'重新登录':'切换账号'}</button>
        <button type="button" id="verifyAccount" ${needsLogin||emailVerified?'hidden':''}>验证邮箱</button>
        <button type="button" id="changePassword" ${needsLogin?'hidden':''}>修改密码</button>
        <button type="button" id="logout">退出当前设备</button>
        <button type="button" id="logoutAll" ${needsLogin?'hidden':''}>退出全部设备</button>
      </div>`:''}
    </section>`;
  }
  function updateCloudSettings(){
    const status=$('#cloudStatus');
    const sync=M.sync?.status;
    $('#settings').classList.toggle('has-cloud-conflict',sync?.kind==='conflict'||!!sync?.copies);
    if(!status||!sync)return;
    status.dataset.kind=sync.kind;
    if(status.textContent!==sync.text)status.textContent=sync.text;
    const saved=M.sync.settings;
    const review=sync.kind==='conflict'&&(saved.account||
      $('#cloudServer').value===saved.serverUrl&&$('#cloudToken').value===saved.token);
    $('#cloudReview').hidden=!review;
    $('#cloudCopies').hidden=!sync.copies;
    $('#cloudNow').hidden=review||!!saved.needsLogin;
    $('#cloudNow').disabled=!saved.enabled||M.locked||sync.kind==='working';
    const saving=M.sync.configuring;
    $('#cloudEnabled').disabled=saving||M.locked||!!saved.needsLogin;
    if(!saving)$('#cloudEnabled').checked=saved.enabled;
    $('#cloudReview').disabled=saving;
    if(!saved.account)$('#cloudServer').disabled=$('#cloudToken').disabled=saving;
    if(saved.needsLogin){
      $('#cloudEnabled').checked=false;
      $('#useAccount').textContent='重新登录';
      for(const id of ['verifyAccount','changePassword','logoutAll'])$('#'+id).hidden=true;
    }
  }
  function wireCloudSettings(){
    const toggle=$('#cloudEnabled'),server=$('#cloudServer'),token=$('#cloudToken');
    const saved=M.sync.settings, error=$('#cloudConfigError');
    toggle.checked=saved.enabled;
    async function save(){
      const message=await M.sync.configure({enabled:toggle.checked,serverUrl:server?.value,token:token?.value});
      if(!toggle.isConnected)return false;
      error.textContent=message;
      error.hidden=!message;
      toggle.checked=M.sync.settings.enabled;
      if(!message&&server)server.value=M.sync.settings.serverUrl;
      updateCloudSettings();
      return !message;
    }
    toggle.onchange=save;
    if(!saved.account){
      server.value=saved.serverUrl;
      token.value=saved.token;
      server.oninput=token.oninput=event=>{
        if(event.target===server)token.value='';
        updateCloudSettings();
        error.hidden=!M.sync.settings.enabled;
        error.textContent='点「立即同步」应用新的服务器地址或密钥。';
      };
    }
    $('#cloudNow').onclick=async()=>{if(await save())M.sync.retry();};
    $('#cloudReview').onclick=()=>M.sync.showConflict();
    $('#cloudExportLocal').onclick=()=>M.sync.exportCopy(false);
    $('#cloudExportRemote').onclick=()=>M.sync.exportCopy(true);
    M.wireAccount();
    updateCloudSettings();
  }
  function refreshSettingsPlan(){
    if(!$('#settingsPlanCount'))return;
    for(const field of document.querySelectorAll('#sheetBody [data-pref]'))
      field.value=field.dataset.pref==='doneStyle'?P.doneStyle(M.data):M.data[field.dataset.pref];
    const calendar=AcademicWeeks.resolveCalendar(M.data);
    $('#showOverdue').checked=M.data.showOverdue;
    $('#academicEnabled').checked=calendar.enabled;
    $('[data-action="academic"] span').textContent='校历学期设置（'+calendar.terms.length+'）';
    $('[data-action="undo"]').disabled=!M.canUndo;
    $('#settingsPlanCount').textContent=localCount();
    $('#planCapacity').innerHTML=M.capacity();
  }
  function settings(){
    const cal=AcademicWeeks.resolveCalendar(M.data);
    const version=$('meta[name="meridian-version"]')?.content;
    const settingsLife=new AbortController();
    const form=sheet({title:'设置与备份',action:'',allowSync:true,onCancel:()=>M.leaveAISettings?.(),onClose:()=>{settingsLife.abort();M.closeAISettings?.();},html:`
      ${M.webApp ? `<section class="web-settings">
        <p class="web-status" id="webStatus" role="status"></p>
        ${M.webApp.standalone ? '' : `<p>${M.webApp.steps}。</p>
          <p>Safari 与主屏幕的 Meridian 可能各自保存日程。请从常用入口打开，并在联网时确认离线已就绪。</p>`}
        <button type="button" data-action="retryOffline" hidden>重新检查离线状态</button>
      </section>` : ''}
      ${M.sync?cloudSettings():''}
      <details id="aiSettings" class="mv-box mv-form"><summary>AI 洞察接口（可选）</summary>
        <p>不用填密钥，随心记里可以直接复制提示词、粘贴回复。</p>
        <div id="aiConfig"></div>
      </details>
      <p class="menu-label">应用图标</p>
      <section class="icon-picker-card" id="appIconCard">
        <div class="icon-picker-grid" role="group" aria-label="应用图标">
          ${AppIcons.LIST.map(item=>`<button type="button" data-app-icon="${item.id}" aria-pressed="${M.appIcon===item.id}">
            <span class="icon-picker-thumb"><img src="${item.src}" alt="" width="48" height="48"></span>
            <span class="icon-picker-name">${esc(item.name)}</span>
            ${item.isDefault?'<span class="icon-picker-badge">默认</span>':''}
          </button>`).join('')}
        </div>
        <p class="icon-picker-note">应用内图标已切换；受 iOS 限制，如需更换主屏幕桌面图标，请用 Safari 打开此图标专属页并点「添加到主屏幕」。</p>
        ${!native?`<a class="icon-picker-safari" id="safariIconLink" href="./icons/${M.appIcon}.html" target="_blank" rel="noopener">${icon('ArrowUpRight',16)}<span>在 Safari 中设为桌面图标</span></a>`:''}
      </section>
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
        <label><span>显示校历周数</span><input type="checkbox" id="academicEnabled" ${cal.enabled?'checked':''}></label>
        ${row('academic','校历学期设置（'+cal.terms.length+'）','CalendarRange',M.locked)}
      </div>
      <div id="planCapacity">${M.capacity()}</div><p class="menu-note">归档仍占容量。转为事项会保留原记录，增加用量。</p>
      <p id="settingsPlanCount" class="menu-label">${localCount()}</p>
      <div class="menu">
        ${row('export','导出 JSON 备份','Download',M.locked)}
        ${row('import','导入备份','Upload',M.incompatible)}
        ${row('previous','恢复上一次保存','History',M.incompatible)}
      </div>
      <p class="menu-note">${M.incompatible?M.incompatibleMessage:M.locked?'读取失败，已停止自动保存。请恢复上一版或导入备份。':
        '日程会自动保存到'+(native?'这台 iPhone 的应用中':M.webApp?.standalone?'当前主屏幕 App':'当前浏览器')+'。可通过 JSON 备份和电脑版互相转移，导入将替换现有数据。'}</p>
      <p class="menu-note">每天从 06:00 开始，到次日 06:00 结束。时间到了，未标记的事项仍会保留。</p>
      <p class="settings-version">Meridian${version?' v'+esc(version):''}</p>`});
    M.bindAISettings();
    // Leaving this single sheet for another form must not discard edited settings.
    $('#sheetBody').addEventListener('click',function guard(e){
      if(!$('#aiSettings'))return;
      if(e.target.closest('#aiSettings')||!M.aiDraft()||!e.target.closest('button'))return;
      e.stopImmediatePropagation();e.preventDefault();toast('请先保存接口设置或取消编辑。');
    },{capture:true,signal:settingsLife.signal});
    M.webApp?.refresh();
    if(M.sync)wireCloudSettings();
    for(const btn of form.querySelectorAll('[data-app-icon]'))btn.onclick=()=>{
      M.setAppIcon(btn.dataset.appIcon);
      for(const other of form.querySelectorAll('[data-app-icon]'))other.setAttribute('aria-pressed',other.dataset.appIcon===M.appIcon);
      const link=form.querySelector('#safariIconLink');
      if(link)link.setAttribute('href','./icons/'+M.appIcon+'.html');
    };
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
    const acToggle=form.querySelector('#academicEnabled');
    acToggle.disabled=M.locked;
    acToggle.onchange=async()=>{
      const next=AcademicWeeks.resolveCalendar(M.data);
      next.enabled=acToggle.checked;
      const ok=await M.change({...M.data,academicCalendar:next});
      if(ok)form.querySelector('[data-action="undo"]').disabled=false;
      else acToggle.checked=AcademicWeeks.resolveCalendar(M.data).enabled;
    };
    for(const button of form.querySelectorAll('[data-action]'))button.onclick=async()=>{
      if(M.busy)return;
      switch(button.dataset.action){
        case 'retryOffline':M.webApp.check();break;
        case 'groups':manageGroups();break;
        case 'academic':manageAcademic();break;
        case 'undo':if(await M.undo())close();break;
        case 'export':await exportFile();break;
        case 'import':if(native)await readText(()=>native.postMessage({action:'import'}));else $('#importFile').click();break;
        case 'previous':await readText(()=>M.previous(),true);break;
      }
    };
  }
  async function exportFile(plan=M.data,copy=''){
    const value=P.serialize(plan);
    try{
      if(native){
        if(await native.postMessage({action:'export',value}))toast('备份已导出');
        return;
      }
      const file=new File([value],'Meridian-'+(copy?copy+'-':'')+P.dateKey()+'.json',{type:'application/json'});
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
    if(M.incompatible){toast(M.incompatibleMessage);return;}
    let raw,plan;
    try{raw=await reader();}
    catch{toast('读取备份失败，请检查文件');return;}
    if(!raw){if(previous)toast('还没有上一版备份');return;}
    try{plan=DesktopSync.parse(raw.replace(/^\uFEFF/,''));}
    catch(e){toast(e instanceof SyntaxError?'无法识别这份 JSON 备份，原数据未变':e.message);return;}
    const markerNote=plan.markers?.length?'、'+plan.markers.length+' 个时间点':'';
    if(!await M.confirm(previous?'恢复上一版？':'导入备份？',
      '将用备份中的 '+plan.tasks.length+' 件事项'+markerNote+'、'+plan.monthlyGoals.length+' 个月计划、'+plan.memos.length+' 条随心记和 '+plan.groups.length+' 个分组替换本机现有数据。预计 '+P.planBytes(plan)+' 字节。',previous?'恢复':'替换并导入'))return;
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
    const goals=M.data.monthlyGoals.filter(goal=>goal.groupId===g.id).length;
    const transfer=count+goals;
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
        ${transfer?`<label><span>将 ${count} 件事项、${goals} 个月计划移到</span><select id="destination" aria-label="接收事项的分组"><option value="">请选择</option>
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
      if(transfer&&!destination){toast('请选择接收事项的分组');return;}
      if(await M.confirm('删除「'+g.name+'」？',transfer?count+' 件事项和 '+goals+' 个月计划将转到「'+M.groups.get(+destination).name+'」，排期和进度都会保留。':'该分组中没有事项。','删除')){
        if(await M.change(P.removeGroup(M.data,g.id,+destination))){
          S.folded.delete(g.id);back();
        }
      }
    };
  }
  function manageAcademic(){
    const cal=AcademicWeeks.resolveCalendar(M.data);
    const form=sheet({title:'校历学期设置',action:'',html:`
      <div class="menu">
        <label><span>显示校历周数</span><input type="checkbox" id="academicSheetEnabled" ${cal.enabled?'checked':''}></label>
      </div>
      <div class="menu">
        ${cal.terms.map((t,i)=>`<button type="button" class="academic-item" data-term="${i}">
          <span><b>${esc(t.name)}</b><small>${t.type==='break'?'假期':'学期'} · ${t.startDate} 起 ${t.weeks} 周</small></span>
          ${icon('Pencil',16)}
        </button>`).join('')}
        ${row('addTerm','新增学期/假期','Plus',M.locked)}
      </div>
      <div class="menu">
        ${row('loadShtech','载入上海科技大学校历（2025–2027）','RotateCcw',M.locked)}
        ${row('clearAcademic','清空全部区间','Trash2',M.locked)}
      </div>
      <p class="menu-note">第 1 周开始日期会自动对齐到所在周的周一，与其他学校校历完全兼容。</p>`});
    const toggle=form.querySelector('#academicSheetEnabled');
    toggle.disabled=M.locked;
    toggle.onchange=async()=>{
      const next=AcademicWeeks.resolveCalendar(M.data);
      next.enabled=toggle.checked;
      if(!await M.change({...M.data,academicCalendar:next}))toggle.checked=AcademicWeeks.resolveCalendar(M.data).enabled;
    };
    for(const b of form.querySelectorAll('[data-term]'))b.onclick=()=>configureTerm(Number(b.dataset.term));
    form.querySelector('[data-action="addTerm"]').onclick=()=>configureTerm();
    form.querySelector('[data-action="loadShtech"]').onclick=async()=>{
      const next=AcademicWeeks.resolveCalendar(M.data);
      next.terms=AcademicWeeks.presetShanghaitech();
      if(await M.change({...M.data,academicCalendar:next},'已载入上海科技大学 2025–2027 校历'))manageAcademic();
    };
    form.querySelector('[data-action="clearAcademic"]').onclick=async()=>{
      const next=AcademicWeeks.resolveCalendar(M.data);
      next.terms=[];
      if(await M.change({...M.data,academicCalendar:next},'已清空校历区间'))manageAcademic();
    };
  }
  function configureTerm(index){
    const cal=AcademicWeeks.resolveCalendar(M.data);
    const editing=index!==undefined;
    const item=editing?cal.terms[index]:{name:'',startDate:AcademicWeeks.nextTermStartDate(cal.terms,S.day),weeks:16,type:'term'};
    const back=()=>{manageAcademic();return false;};
    const form=sheet({title:editing?'编辑学期/假期':'新增学期/假期',onCancel:back,html:`
      <div class="menu">
        <label><span>名称</span><input type="text" id="termName" maxlength="40" placeholder="如 2026 秋学期" value="${esc(item.name)}"></label>
        <label><span>类型</span><select id="termType" aria-label="类型">
          <option value="term" ${item.type==='term'?'selected':''}>学期</option>
          <option value="break" ${item.type==='break'?'selected':''}>假期</option>
        </select></label>
        <label><span>第 1 周开始</span><input type="date" id="termStart" min="1900-01-01" max="2199-12-31" value="${item.startDate}"></label>
        <label><span>总周数</span><input type="number" id="termWeeks" min="1" max="60" value="${item.weeks}"></label>
      </div>
      <p class="menu-note">如果填写的开始日期不是周一，保存时会自动对齐到该周周一。</p>
      ${editing?`<div class="menu delete-group">${row('deleteTerm','删除此区间','Trash2')}</div>`:''}`,
      onSubmit:async()=>{
        const name=$('#termName').value.trim();
        const type=$('#termType').value;
        const startDate=$('#termStart').value;
        const weeks=Number($('#termWeeks').value);
        if(!name||!AcademicWeeks.validDate(startDate)||!Number.isInteger(weeks)||weeks<1||weeks>60){
          toast('请填写有效名称、日期和 1–60 的周数');
          return;
        }
        const aligned=AcademicWeeks.monday(startDate);
        const next=AcademicWeeks.resolveCalendar(M.data);
        const entry={name,type,startDate:aligned,weeks};
        if(editing)next.terms[index]=entry;else next.terms.push(entry);
        if(await M.change({...M.data,academicCalendar:next},aligned!==startDate?'已自动对齐到周一 '+aligned:''))back();
      }});
    if(!editing)$('#termName').focus();
    if(editing)form.querySelector('[data-action="deleteTerm"]').onclick=async()=>{
      const next=AcademicWeeks.resolveCalendar(M.data);
      next.terms.splice(index,1);
      if(await M.change({...M.data,academicCalendar:next},'已删除校历区间'))back();
    };
  }
  Object.assign(M,{settings,manageGroups,manageAcademic,updateCloudSettings,refreshSettingsPlan,exportFile});
})(Mobile,Planner);
