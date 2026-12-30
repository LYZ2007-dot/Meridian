'use strict';
function download(text,kind='备份'){
  const blob=new Blob([typeof text==='string'?text:Planner.serialize(data)],{type:'application/json'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download='Meridian'+kind+'-'+dateKey()+'.json';
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),15000);
}
const cloudSection=`<section class="data-box" id="cloudSection">
  <div class="pref"><b>账号与云同步</b><output id="cloudStatus" aria-live="polite"></output></div>
  <p id="cloudNotice" role="status"></p>
  <div id="cloudCopies" hidden>
    <p>合并后超过 2 MiB，双方原有日程都已保留。可分别导出本次合并前的副本，精简后再同步。</p>
    <div class="backup"><button class="secondary" id="exportLocalCopy">导出本机副本</button>
      <button class="secondary" id="exportRemoteCopy">导出云端副本</button></div>
  </div>
  <div id="accountSummary">
    <div><strong id="accountName"></strong><p id="accountOrigin"></p></div>
    <button class="secondary" id="accountUse">使用账号</button>
  </div>
  <div id="accountActions" class="auth-links">
    <button id="accountManage">账号管理</button>
    <button id="accountExit">退出本机</button>
    <button id="accountExitAll">退出全部设备</button>
  </div>
  <details id="legacyCloud">
    <summary>使用旧版单人密钥</summary>
    <label class="cloud-entry">服务器地址<input type="url" id="cloudUrl" autocomplete="off" spellcheck="false" placeholder="https://plan.example.com"></label>
    <label class="cloud-entry">同步密钥<input type="password" id="cloudToken" autocomplete="new-password" maxlength="4096"></label>
  </details>
  <div id="cloudControls">
    <label class="pref">启用云同步<input id="cloudEnabled" class="toggle-switch" type="checkbox"></label>
    <p id="cloudHint" role="status"></p>
    <div class="backup"><button id="cloudTest" class="secondary">测试连接</button>
      <button id="cloudNow" class="secondary">立即同步</button><button id="cloudClear" class="danger">清除密钥</button></div>
  </div>
</section>`;
function showCloudStatus(status,reset=false){
  cloudStatus=status;
  const out=$('#cloudStatus');
  if(!out)return;
  const {authMode,needsLogin,username,serverUrl,lastError,lastSyncedAt:at,enabled,hasToken}=cloudState;
  const account=authMode==='account';
  out.textContent=!cloudRealtime&&enabled&&!needsLogin&&!cloudConflict?'实时连接不可用 · 定时检查':
    status==='已同步'&&at?status+' · '+(Date.now()-Date.parse(at)<60000?'刚刚':
    new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})):status;
  out.classList.toggle('danger',!!cloudConflict||!!needsLogin||!!cloudCopies);
  $('#cloudCopies').hidden=!cloudCopies;
  if(!reset)return;
  const legacy=$('#legacyCloud');
  legacy.hidden=account;
  if(hasToken||lastError)legacy.open=true;
  (account?$('#cloudSection'):legacy).append($('#cloudControls'));
  $('#accountName').textContent=account?username||'账号配置异常':hasToken?'单人密钥':'本机离线日程';
  $('#accountOrigin').textContent=account?serverUrl:hasToken?'切换账号后会清除旧密钥':'登录后可选择是否开启同步';
  $('#accountUse').textContent=account?needsLogin?'重新登录':'切换账号':'使用账号';
  $('#accountActions').hidden=!account;
  $('#accountManage').hidden=$('#accountExitAll').hidden=!!needsLogin;
  $('#cloudEnabled').checked=enabled;
  $('#cloudEnabled').disabled=account&&needsLogin;
  $('#cloudUrl').value=account?'':serverUrl||'';
  $('#cloudToken').value='';
  $('#cloudToken').placeholder=needsLogin?'请输入新密钥':hasToken&&!account?'已保存 · 留空沿用原密钥':'输入服务器密钥';
  $('#cloudClear').hidden=account||!hasToken&&lastError!=='InvalidState';
  $('#cloudTest').hidden=account;
  $('#cloudNow').hidden=account&&!enabled&&!cloudConflict;
  $('#cloudNow').textContent=account&&needsLogin&&cloudConflict?'保留本机冲突草稿':
    !account&&needsLogin?'更新密钥并同步':'立即同步';
  $('#cloudHint').textContent=account?(needsLogin?'授权已失效，仍可编辑本机副本。请重新登录。':
    enabled?'关闭同步会保留本机日程和登录状态。':'启用后会同步此账号的日程和外观，离线日程仍单独保留。'):
    needsLogin?'密钥失效，请输入新密钥并同步。已有冲突会在验证后重新检查。':
    enabled?'修改地址或密钥后点「立即同步」保存。关闭同步会保留密钥。':
      '填写地址和密钥后开启，同步全部日程和外观设置。密钥由 Windows 加密保存，不随备份导出。';
}
const draftWarning='请先保存编辑、处理冲突或完成快捷输入，再切换档案。';
function bindCloud(){
  showCloudStatus(cloudStatus,true);
  $('#exportLocalCopy').onclick=()=>{if(cloudCopies)download(cloudCopies.local,'本机副本');};
  $('#exportRemoteCopy').onclick=()=>{if(cloudCopies)download(cloudCopies.remote,'云端副本');};
  const enabled=$('#cloudEnabled'),url=$('#cloudUrl'),token=$('#cloudToken'),hint=$('#cloudHint');
  async function apply(action){
    const account=cloudState.authMode==='account';
    if(action==='configure'){
      try{
        const text=nativeStore.Read();
        if(overSync(text)||Planner.planBytes(text?DesktopSync.parse(text):data)>Planner.MAX_SYNC_BYTES){
          hint.textContent='日程超过 2 MiB，请先精简或继续离线使用。';
          enabled.checked=cloudState.enabled;
          return;
        }
      }catch{hint.textContent='无法核对本机副本。';enabled.checked=cloudState.enabled;return;}
    }
    if(action==='configure'&&!enabled.checked){
      hint.textContent='请先开启云同步。';
      return;
    }
    const options=account?{enabled:enabled.checked}:{enabled:enabled.checked,url:url.value.trim(),token:token.value.trim()};
    if(!account&&action==='configure'&&cloudState.needsLogin&&cloudConflict&&!options.token){
      hint.textContent='请先输入新密钥，再处理同步冲突。';
      token.focus();
      return;
    }
    if(!account&&action==='configure'&&cloudState.serverUrl&&options.url.replace(/\/$/,'')!==cloudState.serverUrl){
      if(!canSwitchProfile()||!confirm('更换服务器会清除旧基线，并可能将本机离线日程上传到新地址。确定继续？')){
        enabled.checked=cloudState.enabled;
        hint.textContent=canSwitchProfile()?'未更换服务器。':draftWarning;
        return;
      }
    }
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
      hint.textContent=account?'无法更新同步设置，请检查本机副本或重新登录。':'请检查 HTTPS 地址和密钥。更换服务器时需重新输入密钥。';
    }
  }
  enabled.onchange=()=>apply(enabled.checked?'configure':'disable');
  $('#cloudTest').onclick=()=>apply('test');
  $('#cloudNow').onclick=()=>{
    if(cloudState.needsLogin&&cloudState.authMode!=='account'){
      apply('configure');
    }else if(cloudConflict&&cloudState.needsLogin&&cloudState.authMode==='account'){
      confirmAction('保留本机草稿？','将保留本机副本和同步基线。重新登录并启用同步后，再核对云端冲突。','保留草稿',()=>{
        cloudConflict=null;
        $('#cloudConflict')?.close();
        showCloudStatus(loginPrompt(),true);
      });
    }else if(cloudConflict&&(cloudState.authMode==='account'||!token.value&&url.value===cloudState.serverUrl)){
      if(cloudConflict.code==='Incompatible')syncCloud();
      else promptCloudConflict();
    }else if(cloudState.authMode==='account')scheduleCloud(0);
    else apply('configure');
  };
  $('#cloudClear').onclick=()=>apply('clear');
  $('#settings').onclose=()=>{token.value='';};
  url.oninput=()=>{token.value='';};
  $('#legacyCloud').ontoggle=e=>{if(!e.target.open)token.value='';};
  for(const [id,page] of [['accountUse','connect'],['accountManage','manage'],['accountExit','logout'],['accountExitAll','logoutAll']]){
    $('#'+id).onclick=()=>{
      if(!canSwitchProfile()){$('#cloudNotice').textContent=draftWarning;return;}
      token.value='';
      openAccount(page);
    };
  }
}
const authErrors={
  invalid_username:'用户名需为 3–32 个汉字、字母或数字，可在中间或末尾使用 _ 和 -。',
  invalid_email:'请检查邮箱格式。',invalid_credentials:'账号或密码不正确，请重新输入。',
  invalid_invite:'邀请码无效、已过期或与邮箱不符。',invalid_reset:'账号或重置凭证无效，请重新检查。',
  code_format:'请输入邮件中的 6 位数字验证码。',bootstrap_unavailable:'站长注册窗口尚未开启或已关闭，请联系站长。',
  unavailable:'账号服务暂时不可用，请稍后重试。',forbidden_origin:'服务器不允许此站点访问。',
  weak_password:'新密码需为 8–128 个字符，不能只用空格或包含控制字符。',
  invalid_code:'验证码错误或已过期，请重新输入。',registration_unavailable:'暂时无法注册，请核对用户名和邮箱。',
  email_disabled:'此服务器未开启邮件验证。',already_verified:'邮箱已经验证。',
  unauthorized:'授权已失效，请重新登录。',candidate_expired:'登录确认已过期，请重新登录。',
  invalid_state:'无法切换，请检查本机档案。仅首次登录可复制兼容且不超过 2 MiB 的离线日程。',
  network_error:'暂时无法连接，仍可编辑本机副本。若刚提交注册或重置，请先尝试登录。',
  rate_limited:'请求过于频繁，请稍后重试。',invalid_request:'请检查地址和输入内容。'
};
function openAccount(start){
  if($('#accountDialog'))return;
  const box=document.createElement('dialog');
  box.id='accountDialog';
  box.setAttribute('aria-label','Meridian 账号');
  document.body.append(box);
  let origin=cloudState.serverUrl||'',emailEnabled=false,busy=false,candidate,page,timer,resendAt=0;
  const field=(key,label,type='text',more='')=>`<label class="auth-field">${label}
    <input name="${key}" type="${type}" spellcheck="false" autocomplete="off" required ${more}></label>`;
  const action=(id,label,kind='')=>`<button type="button" data-auth="${id}" class="${kind}">${label}</button>`;
  const submit=label=>`<button class="primary" type="submit">${label}</button>`;
  const code=()=>`<div class="auth-code">${field('code','邮箱验证码','text','inputmode="numeric" maxlength="6" pattern="[0-9]{6}" placeholder="6 位数字"')}
    ${action('send','发送验证码','secondary')}</div>`;
  const identifier=field('identifier','用户名或邮箱'),email=field('email','邮箱','email');
  const password=key=>{
    if(key==='currentPassword')return field(key,'当前密码','password');
    if(page==='login')return field(key,'密码','password');
    return field(key,'新密码（8–128 个字符）','password','placeholder="至少 8 位字符，可用好记的短语"');
  };
  function hint(text,error=false){
    const status=$('#accountHint',box);
    status.setAttribute('role',error?'alert':'status');
    status.textContent=text;
  }
  function show(next,content,title){
    clearInterval(timer);
    page=next;
    box.innerHTML=titleBar(title)+`<p class="auth-origin"></p><form id="accountForm" autocomplete="off">${content}</form>
      <p role="status" tabindex="-1" aria-atomic="true" id="accountHint"></p>`;
    $('.auth-origin',box).textContent=next==='connect'?'仅连接你信任的服务器。':origin;
    if(next==='register'){
      $('form',box).noValidate=true;
      $('button[type=submit]',box).before($('#accountHint',box));
    }
    if(next==='saved')$('[data-close]',box).hidden=true;
    if($('[data-auth=send]',box)){
      const tick=()=>{
        const button=$('[data-auth=send]',box),seconds=Math.ceil((resendAt-Date.now())/1000);
        button.disabled=seconds>0;
        button.textContent=seconds>0?seconds+' 秒后重发':'发送验证码';
      };
      tick();timer=setInterval(tick,500);
    }
    box.scrollTop=0;
    if(!box.open)box.showModal();
    $('form input,form button',box)?.focus();
  }
  function form(next){
    page=next;
    switch(next){
      case 'connect':
        show(next,field('url','服务器地址','url','placeholder="https://plan.example.com"')+submit('连接服务器'),'使用账号');
        $('input',box).value=origin;
        break;
      case 'login':
        show(next,identifier+password('password')+submit('登录')+
          `<div class="auth-links">${action('register','邀请码注册')}${action('forgot','忘记密码')}${action('connect','更换服务器')}</div>`,'登录');
        break;
      case 'register':
        show(next,field('username','用户名')+email+field('inviteCode','邀请码','password')+(emailEnabled?code():'')+
          password('password')+submit('注册')+action('login','返回登录'),'邀请码注册');
        break;
      case 'forgot':
        return form(emailEnabled?'email':'recovery');
      case 'email':
      case 'recovery':
        show(next,(next==='email'?email+code():identifier+field('recoveryCode','恢复码','password'))+
          password('newPassword')+submit('重置密码')+
          `<div class="auth-links">${next==='email'?action('recovery','改用恢复码'):emailEnabled?action('email','改用邮箱验证码'):''}${action('login','返回登录')}</div>`,'找回账号');
        break;
      case 'changePassword':
        show(next,password('currentPassword')+password('newPassword')+'<p>修改后所有设备都需要重新登录，原恢复码仍有效。</p>'+submit('修改密码'),'修改密码');
        break;
      case 'verifyEmail':
        show(next,code()+submit('验证邮箱'),'验证当前账号邮箱');
        break;
      case 'logout':
      case 'logoutAll':
        show(next,'<p>将返回本机离线日程。此账号的本机副本会保留，重新登录后可继续使用。</p>'+
          submit(next==='logout'?'退出本机':'退出全部设备'),esc(cloudState.username||'当前账号'));
        break;
      case 'activate':
        show(next,`<p>${candidate.emailVerified?'邮箱已验证。':'邮箱尚未验证。'} 登录后同步默认关闭。</p>
          <p>已有本机副本会继续使用，新账号从空白开始。</p>${cloudState.hasToken?'<p>继续将替换本机原有授权。</p>':''}
          ${submit('打开本机副本或空白开始')}${action('copy','复制这台设备的离线日程到此账号','secondary')}
          <p>仅首次使用此账号时可复制，原日程会保留。</p>`,'登录到 '+esc(candidate.username));
        break;
    }
  }
  function saved(value){
    show('saved',`<p>恢复码只显示这一次。请保存在安全的位置，可在无法使用邮箱时找回账号。</p>
      <code id="recoveryDisplay" tabindex="0"></code><label class="auth-check"><input type="checkbox" required>我已安全保存恢复码</label>
      ${submit('确认并继续')}`,'保存恢复码');
    $('#recoveryDisplay',box).textContent=value;
  }
  async function request(name,payload={},publicRequest=false){
    const result=await cloudCall(name,publicRequest?{url:origin,payload}:{payload});
    if(!result.ok)throw result;
    return result.data;
  }
  async function run(kind){
    if(busy)return;
    const data=Object.fromEntries(new FormData($('form',box)));
    busy=true;
    box.inert=true;
    hint('正在处理…');
    try{
      if(kind==='send'){
        const registration=page==='register',verify=page==='verifyEmail';
        const response=await request(verify?'sendVerifyCode':registration?'sendRegisterCode':'sendResetCode',
          verify?{}:registration?{email:data.email,inviteCode:data.inviteCode.trim()}:{email:data.email},!verify);
        resendAt=Date.now()+response.retryAfter*1000;
        hint(page==='email'?'如该邮箱可用于找回，我们会发送验证码。':'已受理，请查收邮件。验证码 10 分钟内有效。');
      }else if(page==='connect'){
        origin=data.url.trim();
        const health=await request('health',{},true);
        if(!['account','hybrid'].includes(health.authMode)){hint('此服务器仅支持旧版单人密钥，请返回设置。');return;}
        emailEnabled=health.emailVerification;
        form('login');
      }else if(page==='manage'){
        const info=await request('me');
        show('manage',`<p>${info.emailVerified?'邮箱已验证':'邮箱尚未验证'} · 登录有效至 ${esc(info.expiresAt.slice(0,10))}</p>
          ${info.emailVerified?'':action('verifyEmail','补验邮箱','secondary')}${action('changePassword','修改密码','secondary')}`,esc(info.username));
      }else if(page==='login'||page==='register'){
        if(data.inviteCode)data.inviteCode=data.inviteCode.trim();
        if(page==='register'){
          const error=CloudSync.registrationError(data);
          if(error){hint(authErrors[error],true);return;}
        }
        const {recoveryCode,...identity}=await request(page,data,true);
        candidate=identity;
        if(recoveryCode)saved(recoveryCode);
        else form('activate');
      }else if(page==='email'||page==='recovery'){
        if(data.recoveryCode)data.recoveryCode=data.recoveryCode.trim();
        const reply=await request('resetPassword',{method:page,...data},true);
        saved(reply.recoveryCode);
      }else if(page==='saved'){
        $('#recoveryDisplay',box).textContent='';
        form(candidate?'activate':'login');
      }else if(!canSwitchProfile())hint(draftWarning);
      else if(page==='activate'){
        await request('activateAccount',{candidateId:candidate.candidateId,copyOffline:kind==='copy'});
        candidate=null;
      }else{
        await request(page,data);
        if(page==='verifyEmail'||page==='changePassword'){
          box.close();
          $('#cloudNotice').textContent=page==='verifyEmail'?'邮箱已验证。':'密码已修改，请重新登录。';
        }
      }
    }catch(e){
      if(page!=='register'&&kind!=='send')for(const input of $$('input[type=password],input[name=code]',box))input.value='';
      if(e.retryAfter&&kind==='send')resendAt=Date.now()+e.retryAfter*1000;
      const uncertain=page==='register'&&kind!=='send'&&(!e.error||['invalid_response','network_error'].includes(e.error));
      const message=uncertain?'无法确认注册结果，请先尝试登录。如未收到恢复码，请联系站长。':
        authErrors[e.error]||'请求失败，请检查网络和服务器设置。';
      hint(message+(e.retryAfter?' 请在 '+e.retryAfter+' 秒后重试。':''),true);
    }finally{
      busy=false;
      box.inert=false;
      const status=$('#accountHint',box);
      if(box.open&&status?.textContent&&status.matches('[role=alert]')){
        status.focus({preventScroll:true});
        status.scrollIntoView({block:'center'});
      }else if(box.open&&!box.contains(document.activeElement))$('form input,form button,[data-close]',box)?.focus();
    }
  }
  box.onsubmit=e=>{e.preventDefault();void run('submit');};
  box.onclick=e=>{
    const kind=e.target.closest('[data-auth]')?.dataset.auth;
    if(!kind||busy)return;
    if(kind==='send'||kind==='copy')void run(kind);
    else form(kind);
  };
  box.oncancel=e=>{if(busy||page==='saved')e.preventDefault();};
  box.onclose=()=>{
    clearInterval(timer);
    box.replaceChildren();
    box.remove();
    if(candidate&&!changingProfile)void request('cancelAccount',{candidateId:candidate.candidateId}).catch(()=>{});
  };
  if(start==='manage'){show(start,'','账号管理');void run('me');}
  else form(start);
}
let cloudPromptTimer;
function promptCloudConflict(){
  clearTimeout(cloudPromptTimer);
  if(!cloudConflict||cloudState.needsLogin||$('#cloudConflict')?.open)return;
  if(hasViewDraft()||drag||editor.open||manager.open||$('#confirmBox').open||$('#quickForm input')?.value){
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
      download(Planner.serialize(current?DesktopSync.parse(current):data));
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
    <div id="appIconField"><strong>应用图标</strong><div class="app-icon-grid" role="group" aria-label="应用图标">${AppIcons.LIST.map(item=>`<button type="button" data-app-icon="${item.id}" aria-pressed="${appIcon===item.id}"><span class="app-icon-frame"><img src="${item.src}" alt="" width="46" height="46"></span><span class="app-icon-name">${esc(item.name)}${item.isDefault?'<em class="app-icon-tag">默认</em>':''}</span></button>`).join('')}</div><p id="appIconError" class="app-icon-error danger" role="alert"></p></div>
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
    <details id="aiSettings" class="data-box"><summary>AI 洞察接口（可选）</summary>
      <p>不用填密钥，随心记里可以直接复制提示词、粘贴回复。保存的批注会随计划同步。</p>
      <div data-ai-settings></div></details>
    <div id="planCapacity"></div>
    <div class="data-box"><b>本机数据</b><p>${nativeStore?'数据存放在 %LOCALAPPDATA%\\ShiyuPlanner，自动保留上一版。':'数据仅存在当前浏览器中。移动网页文件、更换浏览器或清理浏览数据前请导出备份。不会自动同步到其他设备。'}</p>
    <p data-mv-error role="alert" class="danger">${esc(saveFailure)}</p>
    <div class="backup"><button class="secondary" id="export">${icon('Download',16)}导出备份</button>
    <button class="secondary" id="import">${icon('Upload',16)}导入备份</button></div></div>
    <div class="actions"><button class="primary" data-close>完成</button></div>
    <p class="settings-version">Meridian${version?' v'+esc(version):''}</p>`;
  bindAcademicSettings(el,editorOpen);
  bindAppearanceSettings(el);
  if(nativeStore)bindCloud();
  DesktopAI.settings($('#aiSettings'));
  $('#planCapacity').innerHTML=capacity();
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
  $('#academicEnabled',el).onchange=async e=>{
    const next=AcademicWeeks.resolveCalendar(data);
    next.enabled=e.target.checked;
    if(!await change({...data,academicCalendar:next},''))e.target.checked=AcademicWeeks.resolveCalendar(data).enabled;
    renderAcademic();
  };
  $('#loadShtech',el).onclick=async()=>{
    const next=AcademicWeeks.resolveCalendar(data);
    next.terms=AcademicWeeks.presetShanghaitech();
    if(await change({...data,academicCalendar:next},'已载入上海科技大学 2025–2027 校历'))renderAcademic();
  };
  $('#clearAcademic',el).onclick=async()=>{
    const next=AcademicWeeks.resolveCalendar(data);
    next.terms=[];
    if(await change({...data,academicCalendar:next},'已清空校历区间'))renderAcademic();
  };
  $('#addTerm',el).onclick=async()=>{
    const next=AcademicWeeks.resolveCalendar(data);
    const startDate=AcademicWeeks.nextTermStartDate(next.terms,weekDay);
    next.terms.push({name:'新学期',startDate,weeks:16,type:'term'});
    if(await change({...data,academicCalendar:next},'')){
      renderAcademic();
      const input=$$('.academic-row input[data-field="name"]',el).at(-1);
      if(input){input.scrollIntoView({block:'nearest'});input.focus();input.select();}
    }
  };
  $('#academicList',el).onchange=async e=>{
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
    if(!await change({...data,academicCalendar:current},aligned!==startDate?'已自动对齐到周一 '+aligned:'')){
      nameEl.value=prev.name;typeEl.value=prev.type;startEl.value=prev.startDate;weeksEl.value=prev.weeks;
      return;
    }
    nameEl.value=name;
    startEl.value=aligned;
    weeksEl.value=weeks;
    $('.academic-range',row).textContent=aligned+' 至 '+AcademicWeeks.termEndDate(aligned,weeks);
    $('[data-remove-term]',row).setAttribute('aria-label','删除 '+name);
  };
  $('#academicList',el).onclick=async e=>{
    const btn=e.target.closest('[data-remove-term]');
    if(!btn)return;
    const index=Number(btn.dataset.removeTerm);
    const next=AcademicWeeks.resolveCalendar(data);
    next.terms.splice(index,1);
    if(await change({...data,academicCalendar:next},''))renderAcademic();
  };
}

function bindAppearanceSettings(el){
  for(const btn of $$('[data-appearance]',el))btn.onclick=async()=>{
    if(btn.dataset.appearance===data.theme)return;
    if(!await change({...data,theme:btn.dataset.appearance},''))return;
    for(const other of $$('[data-appearance]',el))other.setAttribute('aria-pressed',other===btn);
  };
  for(const btn of $$('[data-app-icon]',el))btn.onclick=()=>{
    void setAppIcon(btn.dataset.appIcon);
  };
  for(const btn of $$('[data-done-choice]',el))btn.onclick=async()=>{
    if(btn.dataset.doneChoice===doneStyle(data))return;
    if(!await change({...data,doneStyle:btn.dataset.doneChoice},''))return;
    for(const other of $$('[data-done-choice]',el))other.setAttribute('aria-pressed',other===btn);
  };
  for(const select of $$('.pref select:is(#zoom,#titleSize,#step,#startHour)',el))select.onchange=async()=>{
    const at=(scrollArea.scrollTop+14)/data.zoom;
    const val=Number(select.value);
    if(!await change({...data,[select.id]:val},'')){select.value=data[select.id];return;}
    if(select.id==='zoom')scrollArea.scrollTop=at*data.zoom-14;
    if(select.id==='startHour')scrollStart();
  };
}

$('#academicWeek').onclick=()=>openSettings({expandAcademic:true});
$('#importFile').onchange=async e=>{
  const file=e.target.files[0]; if(!file)return;
  e.target.value='';
  if(incompatibleDisk){
    confirmAction('无法导入',incompatibleNotice,'知道了',()=>{});
    return;
  }
  try {
    if(file.size>20*1024*1024)throw Error();
    const text=await file.text();
    const incoming=DesktopSync.parse(text);
    if(cloudState.enabled&&(overSync(text)||Planner.planBytes(incoming)>Planner.MAX_SYNC_BYTES)){
      confirmAction('备份超过同步上限','请关闭同步后再导入，或先将备份精简至 2 MiB 以内。','知道了',()=>{});
      return;
    }
    const extra=incoming.markers?.length?'和 '+incoming.markers.length+' 个时间点':'';
    confirmAction('恢复备份？','备份中有 '+planCounts(incoming)+extra+'，共 '+Planner.planBytes(incoming)+' 字节'+'，将替换当前的 '+data.tasks.length+' 条记录。需要时可点击撤销。','恢复',async()=>{
      if(DesktopAI.hasDraft()&&!confirm('恢复备份会关闭设置。放弃尚未保存的接口设置和自定义视角？'))return;
      if(await change(incoming,'已恢复备份',true,true)){
        $('#settings').close();
        scrollStart();
      }
    });
  }catch(e){
    const reason=e instanceof DesktopSync.Incompatible?e.message:'请选择从 Meridian 导出的有效 JSON 备份文件。你的现有事项未受影响。';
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
