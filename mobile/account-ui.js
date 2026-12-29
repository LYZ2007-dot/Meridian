'use strict';
((M)=>{
  if(!M.sync)return;
  const {$,esc}=M;
  const messages={
    invalid_request:'请检查填写内容和服务器地址。',invalid_username:'用户名须为 3–32 位汉字、字母、数字、下划线或连字符，首位须为文字或数字。',
    invalid_email:'请填写有效的邮箱地址。',weak_password:'新密码需要 8–128 个字符，不能全为空白或包含控制字符。',
    code_format:'请输入邮件中的 6 位数字验证码。',bootstrap_unavailable:'站长注册窗口尚未开启或已关闭，请联系站长。',
    unavailable:'账号服务暂时不可用，请稍后重试。',rate_limited:'请求过于频繁，请稍后重试。',
    invalid_code:'验证码有误或已失效，请检查后重试。',invalid_reset:'找回信息有误或已失效，请重新核对。',
    invalid_credentials:'账号或密码有误，或账号已停用。',invalid_invite:'邀请码无效、已过期或与邮箱不符。',
    registration_unavailable:'注册未成功，请更换用户名或邮箱后重试。',email_disabled:'服务器未开启邮件验证，请使用恢复码找回密码。',
    already_verified:'邮箱已经验证。',unauthorized:'账号已过期或停用，请重新登录。',missing_token:'请重新登录。',
    invalid_response:'服务器响应不完整，请核对服务版本。',forbidden_origin:'服务器不允许此站点访问。',
    token_only:'此服务器仅支持单人密钥，请返回设置。',empty:'本机还没有可复制的离线日程。',
    candidate_expired:'登录确认已过期，请返回并重新登录。',draft:'请先保存编辑并处理同步冲突。',
    payload_too_large:'离线日程超过 2 MiB，请缩减后重试。',state_changed:'日程已有变化，请重新确认。',
    stale:'另一窗口已修改本机档案，请保留草稿后刷新。',invalid_state:'本机档案不完整，已保护原数据。',
    storage:'无法写入本机档案，请检查可用空间和浏览器存储权限。'
  };
  function errorText(e,action){
    if(e.retryAfter)return '请求过于频繁或服务繁忙，请在 '+e.retryAfter+' 秒后重试。';
    if(e.name==='QuotaExceededError'||e.name==='SecurityError')return messages.storage;
    if(e instanceof DesktopSync.Incompatible)return e.message;
    if(['network_error','aborted','invalid_response'].includes(e.code)){
      if(action==='register')return '无法确认注册结果，请先尝试登录。如未收到恢复码，请联系站长。';
      if(action==='resetPassword')return '无法确认重置结果，请先尝试新密码。如未收到恢复码，请联系站长。';
    }
    return messages[e.code]||'暂时无法完成请求，请检查网络或服务状态。本机日程仍可编辑。';
  }
  const button=(id,text)=>`<button type="button" id="${id}">${text}</button>`;
  const field=(name,label,type='text',extra='')=>`<label class="cloud-field">${label}
    <input id="auth-${name}" type="${type}" autocapitalize="off" spellcheck="false" autocorrect="off" ${extra} required></label>`;
  const email=field('email','邮箱','email','autocomplete="email"');
  const identifier=field('identifier','用户名或邮箱','text','autocomplete="username"');
  const password=(name,label,kind)=>field(name,label,'password','autocomplete="'+kind+'-password"');
  const newPassword=name=>field(name,'新密码 · 8–128 个字符','password',
    'autocomplete="new-password" placeholder="至少 8 位字符，可用好记的短语"');
  const code=`<div class="code-line">${field('code','邮箱验证码','text',
    'inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字"')}
    ${button('authSend','发送验证码')}</div>`;
  const titles={login:'账号登录',register:'邀请码注册',resetEmail:'邮箱找回',resetRecovery:'恢复码找回',
    verify:'验证邮箱',change:'修改密码',recovery:'保存恢复码',activate:'选择本机日程'};
  const actions={login:'登录',register:'注册',resetEmail:'重置密码',resetRecovery:'重置密码',
    verify:'确认验证',change:'修改并重新登录',recovery:'我已保存恢复码'};
  const operations={login:'login',register:'register',resetEmail:'resetPassword',resetRecovery:'resetPassword',
    verify:'verifyEmail',change:'changePassword'};
  const sendActions={register:'sendRegisterCode',resetEmail:'sendResetCode',verify:'sendVerifyCode'};

  function accountUI(mode,mail,info={},hint=''){
    let content='',links='',busy=false,timer;
    switch(mode){
      case 'login':
        content=identifier+password('password','当前密码','current');
        links=button('authRegister','邀请码注册')+button('authReset','忘记密码？');
        break;
      case 'register':
        content=field('username','用户名 · 3–32 位','text','autocomplete="username"')+email+
          field('inviteCode','邀请码','password','autocomplete="off"')+(mail?code:'')+newPassword('password');
        if(!mail)hint='服务器未开启邮件验证。请妥善保存注册后显示的恢复码。';
        break;
      case 'verify':
        content=code;
        hint='验证码将发送到当前账号的注册邮箱。';
        break;
      case 'resetEmail':
        content=email+code+newPassword('newPassword');
        links=button('authRecovery','改用恢复码');
        break;
      case 'resetRecovery':
        content=identifier+field('recoveryCode','恢复码','password','autocomplete="off"')+newPassword('newPassword');
        if(mail)links=button('authEmail','改用邮箱验证码');
        break;
      case 'change':
        content=password('currentPassword','当前密码','current')+newPassword('newPassword');
        hint='修改成功后，所有设备都需要重新登录。';
        break;
      case 'recovery':
        if(info.stale)hint='本机档案已变化。请先保存恢复码并确认，再刷新页面登录。';
        content=`<h2>仅显示这一次</h2><p>请将恢复码保存在安全的地方，找回密码时可以使用。请勿分享给他人。</p>
          <code id="recoveryCode" tabindex="0"></code>`;
        break;
      case 'activate':
        content=`<h2 id="candidateName">${esc(info.username)}</h2>
          <p>${info.exists?'将打开这个账号在本机保存的日程。':'空白开始后，可在设置中开启同步，拉取此账号的云端日程。'}</p>
          <p class="cloud-note">登录不会自动上传日程。请在 5 分钟内确认。</p>
          <button type="button" class="account-primary" id="activateAccount">${info.exists?'打开本机副本':'空白开始'}</button>
          ${info.exists?'':button('copyOffline','复制本机离线日程到此账号')}`;
        break;
    }
    const backToLogin=['register','resetEmail','resetRecovery'].includes(mode);
    M.sheet({title:titles[mode],allowSync:true,noValidate:mode==='register',action:'',onCancel(){
      if(busy)return false;
      if(mode==='recovery'){notice('请先保存恢复码并确认。',true);return false;}
      clearInterval(timer);
      M.sync.cancelAccount();
      if(backToLogin)accountUI('login',mail);
      else{M.settings();M.sync.settle();}
      return false;
    },onSubmit:()=>run(submit,operations[mode]),html:`
      <section data-mode="${mode}" id="accountForm" class="cloud-settings" aria-labelledby="sheetTitle">
        <p class="account-server">${M.icon('CloudCheck',18)}<span>${esc(location.host)}</span></p>
        ${content}
        <p id="authNotice" role="status" tabindex="-1" aria-atomic="true" ${hint?'':'hidden'}>${esc(hint)}</p>
        ${actions[mode]?`<button type="submit" class="account-primary" id="authSubmit">${actions[mode]}</button>`:''}
        ${links?`<div class="account-actions">${links}</div>`:''}
      </section>`});
    $('#sheetCancel').textContent='返回';
    $('#sheetCancel').disabled=mode==='recovery';
    const box=$('#accountForm'),send=$('#authSend'),status=$('#authNotice');
    if(mode==='recovery'){
      $('#recoveryCode').textContent=info.recoveryCode;
      delete info.recoveryCode;
    }
    function notice(text,error=false){
      status.setAttribute('role',error?'alert':'status');
      status.textContent=text;status.hidden=!text;status.classList.toggle('auth-error',error);
      if(error)status.focus({preventScroll:true});
      if(text)status.scrollIntoView({block:error?'center':'nearest'});
    }
    function show(next,data,message){
      clearInterval(timer);
      $('#sheetCancel').disabled=false;
      accountUI(next,mail,data,message);
    }
    function countdown(seconds){
      if(!send)return;
      clearInterval(timer);
      const end=Date.now()+seconds*1000;
      function tick(){
        const left=Math.ceil((end-Date.now())/1000);
        send.textContent=left>0?left+' 秒后重发':'重新发送';
        if(left<=0||!box.isConnected){clearInterval(timer);timer=null;}
        send.disabled=busy||left>0;
      }
      timer=setInterval(tick,500);tick();
    }
    async function run(work,action){
      if(busy||!box.isConnected)return;
      busy=true;notice('');
      const controls=box.querySelectorAll('input,button');
      controls.forEach(el=>el.disabled=true);
      try{await work();}
      catch(e){
        if(action&&action===sendActions[mode]&&e.retryAfter)countdown(e.retryAfter);
        notice(errorText(e,action),true);
      }finally{
        busy=false;
        controls.forEach(el=>el.disabled=false);
        if(send&&timer)send.disabled=true;
      }
    }
    const value=name=>$('#auth-'+name).value;
    async function submit(){
      if(mode==='recovery'){
        $('#recoveryCode').textContent='';
        if(info.stale||!M.sync.currentOnDisk()){
          M.sync.cancelAccount();
          show('login',{},'本机档案已变化，请刷新页面后重新登录。');
        }else if(info.username)show('activate',info);
        else show('login',{},'密码已重置，请重新登录。');
        return;
      }
      if(!operations[mode])return;
      const body={};
      for(const input of box.querySelectorAll('input')){
        const key=input.id.slice(5);
        body[key]=['inviteCode','recoveryCode'].includes(key)?input.value.trim():input.value;
      }
      if(mode==='register'){
        const error=CloudSync.registrationError(body);
        if(error)throw MobileProfiles.fail(error);
      }
      if(mode==='resetEmail')body.method='email';
      if(mode==='resetRecovery')body.method='recovery';
      const result=await M.sync.request(operations[mode],body);
      if(!box.isConnected)return;
      if(result?.recoveryCode)show('recovery',result);
      else if(mode==='login')show('activate',result);
      else if(mode==='verify'){
        clearInterval(timer);
        M.settings();M.toast('邮箱已验证');
      }
    }
    if(send)send.onclick=()=>run(async()=>{
      const payload=mode==='verify'?undefined:{email:value('email')};
      if(mode==='register')payload.inviteCode=value('inviteCode').trim();
      const result=await M.sync.request(sendActions[mode],payload);
      countdown(result.retryAfter);
      notice(mode==='resetEmail'?'如该邮箱可用于找回，我们会发送验证码。':'请查看邮箱，验证码 10 分钟内有效。');
    },sendActions[mode]);
    for(const [id,next] of Object.entries({authRegister:'register',authReset:mail?'resetEmail':'resetRecovery',
      authRecovery:'resetRecovery',authEmail:'resetEmail'})){
      if($('#'+id))$('#'+id).onclick=()=>show(next);
    }
    if(mode==='activate'){
      $('#activateAccount').onclick=()=>run(()=>M.sync.activateAccount(false));
      if($('#copyOffline'))$('#copyOffline').onclick=()=>run(()=>M.sync.activateAccount(true));
    }
  }

  M.wireAccount=()=>{
    const error=$('#cloudConfigError');
    let busy=false;
    for(const action of ['useAccount','verifyAccount','changePassword','logout','logoutAll']){
      const button=$('#'+action);
      if(!button)continue;
      button.onclick=async()=>{
        if(busy)return;
        busy=true;button.disabled=true;
        try{
          if(action==='logout'||action==='logoutAll'){
            const all=action==='logoutAll';
            if(await M.confirm(all?'退出全部设备？':'退出当前设备？','将返回本机离线日程。此账号的本机副本和未同步修改仍保留。','确认退出'))
              await M.sync.request(action);
          }else if(action==='changePassword')accountUI('change',false);
          else{
            if($('#cloudToken'))$('#cloudToken').value='';
            const health=await M.sync.request('health');
            if(!button.isConnected)return;
            if(!health.authMode||health.authMode==='token')throw MobileProfiles.fail('token_only');
            if(action==='verifyAccount'&&!health.emailVerification)throw MobileProfiles.fail('email_disabled');
            accountUI(action==='useAccount'?'login':'verify',health.emailVerification);
          }
        }catch(e){
          error.textContent=errorText(e,action);error.hidden=false;
          error.scrollIntoView({block:'nearest'});
        }finally{button.disabled=false;busy=false;}
      };
    }
  };
})(Mobile);
