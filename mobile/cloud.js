'use strict';
((M,P,profiles)=> {
  if(M.native||M.missingBridge||!/^https?:$/.test(location.protocol)||profiles.invalid)return;
  const {$}=M;
  const {id,fail}=profiles, key=profiles.key+'.cloud';
  const defaults={enabled:false,syncBase:null,remoteRev:null,dirty:false,lastSyncedAt:null,lastError:'',conflict:null};
  const legacy={...defaults,serverUrl:'',token:''};
  const quota='无法保存云同步设置或基准，请检查本机存储空间。';
  const stale='另一窗口已修改档案或日程，请先保留草稿，再刷新页面。';
  const expired='账号授权已失效，请重新登录。本机日程仍可编辑。';
  let state=id?{...defaults,needsLogin:true}:{...legacy},stored,credential;
  let active=true,operation,pending,timer=null,refreshQueued=false,settingsChanged=false;
  let stream,opened=false,authFailed=false,retryTimer,attempt=0,pollTimer,connectAfter=0,checkAfter=0;
  let announced=false,storageError='',switching=false,broken=false;
  const dialog=$('#cloudConflict');
  const server=()=>id?location.origin:state.serverUrl||location.origin;
  const sessionPattern=/^ms_[\w-]{43}$/;
  let legacyCheck=false;
  const token=()=>id?credential?.token:state.token;
  function serverOrigin(value){
    const url=new URL(value.trim()||location.origin);
    if(url.username||url.password||url.pathname!=='/'||url.search||url.hash||
       (url.protocol!=='https:'&&!(url.origin===location.origin&&url.protocol==='http:'&&
         ['localhost','127.0.0.1','[::1]'].includes(url.hostname))))throw fail('invalid_request');
    return url.origin;
  }
  function decode(raw,account){
    if(raw===null&&!account)return {...legacy};
    const value=JSON.parse(raw);
    if(typeof value?.enabled!=='boolean'||(value.syncBase===null)!==(value.remoteRev===null)||
       (value.syncBase!==null&&!/^"[\x21\x23-\x7e]+"$/.test(value.remoteRev))||
       (account&&(Object.hasOwn(value,'token')||Object.hasOwn(value,'serverUrl')||
         !/^[a-f0-9]{32}$/.test(value.sessionEpoch)))||
       (!account&&(typeof value.token!=='string'||(value.enabled&&!value.token)||
         serverOrigin(value.serverUrl)!==(value.serverUrl||location.origin))))throw fail('invalid_state');
    if(value.syncBase!==null)DesktopSync.parse(JSON.stringify(value.syncBase));
    if(value.conflict!==null&&(!['Conflict','Incompatible'].includes(value.conflict?.code)||
        !(value.conflict.rev===null||/^"[\x21\x23-\x7e]+"$/.test(value.conflict.rev))))throw fail('invalid_state');
    return value;
  }
  function available(){
    return active&&(!id||!authFailed)&&!document.hidden&&navigator.onLine!==false&&state.enabled&&!state.needsLogin&&
      !M.locked&&!settingsChanged&&!switching&&!broken&&!!token();
  }
  function update(){M.updateCloudSettings?.();}
  function invalidate(){
    if(settingsChanged)return;
    settingsChanged=true;
    pause();
    pending=null;
    if(dialog.open)dialog.close();
    M.toast(stale);
    update();
  }
  function currentOnDisk(){
    try{
      if(!settingsChanged&&M.currentOnDisk()&&localStorage.getItem(key)===stored)return true;
    }catch{}
    invalidate();
    return false;
  }
  // Compare the live session as well as its generation. A storage event may
  // still be queued when a suspended tab resumes a fetch or a form submit.
  async function locked(work,credentials=!!credential){
    try{
      return await profiles.run(ctx=>{
        if(!currentOnDisk()||(id&&credential&&!DesktopSync.same(ctx.session,credential)))throw fail('stale');
        return work(ctx);
      },{credentials});
    }catch(e){
      if(e.code==='stale')invalidate();
      throw e;
    }
  }
  function putState(ctx,changes){
    const next={...state,...changes};
    const text=JSON.stringify(next);
    if(text!==stored)ctx.set(key,text);
    const previous=state,raw=stored;
    ctx.onAbort(()=>{state=previous;stored=raw;});
    state=next;stored=text;storageError='';
  }
  async function save(changes,signal){
    try{
      await locked(ctx=>{
        if(signal?.aborted||switching||broken)throw fail('aborted');
        putState(ctx,changes);
      });
      return true;
    }catch(e){
      if(!settingsChanged&&e.code!=='aborted')storageError=quota;
      return false;
    }finally{update();}
  }
  async function writePlan(value,{backup,commit,track}){
    if(switching||broken){M.toast('档案切换中或配置损坏，已暂停写入。');return false;}
    try{
      return await locked(ctx=>{
        if(switching||commit&&(commit.signal.aborted||M.editing))return false;
        const old=localStorage.getItem(profiles.key);
        if(old&&backup){
          try{ctx.set(profiles.key+'.previous',old);}catch{/* Keep the previous working copy. */}
        }
        ctx.set(profiles.key,value);
        track(ctx);
        if(commit)putState(ctx,commit.changes);
        else if(!state.dirty){
          // Saving the draft takes priority. On restart recompute dirty from the base.
          try{putState(ctx,{dirty:true});}catch{state.dirty=true;storageError=quota;}
        }
        return true;
      });
    }catch(e){
      if(settingsChanged){M.toast(stale);return false;}
      throw e;
    }
  }
  function stopEvents(){
    clearTimeout(retryTimer);clearInterval(pollTimer);
    retryTimer=pollTimer=null;
    stream?.abort();
    opened=false;
    stream=null;
  }
  function reset(){
    pause();
    pending=null;refreshQueued=false;announced=false;
    attempt=connectAfter=checkAfter=0;
    if(dialog.open)dialog.close();
  }
  async function configure({enabled,serverUrl,token:legacyToken}){
    if(settingsChanged)return stale;
    if(switching||broken||M.busy)return '请先完成当前保存或检查档案状态。';
    let changes={enabled,lastError:''};
    if(id){
      if(!credential||state.needsLogin||authFailed)return expired;
    }else{
      let origin;
      try{origin=serverOrigin(serverUrl);}
      catch{return '请输入服务器的同源地址或 HTTPS 根地址。';}
      let secret=legacyToken.trim();
      if(sessionPattern.test(secret))return '请使用账号登录，不能将会话当作同步密钥。';
      // A pre-v2 deployment could already have chosen a key with the new
      // prefix. Keep it masked until an explicit opt-in confirms pure token mode.
      if(!secret&&origin===server()&&sessionPattern.test(state.token)){
        if(enabled&&legacyCheck){
          let health;
          try{health=await CloudSync.createAuthClient({baseUrl:origin}).health({signal:AbortSignal.timeout(12000)});}
          catch{return '无法确认旧密钥服务器的模式，请检查网络后重试。';}
          if(health.authMode&&health.authMode!=='token')return '此服务器已启用账号，请使用账号登录。';
          legacyCheck=false;
        }
        secret=state.token;
      }
      if((enabled&&!secret)||/[^\x21-\x7e]|,/.test(secret))return '请输入服务器配置的同步密钥（不含空格或逗号）。';
      if(origin!==server()){
        if(M.blocksSyncUpdate||state.conflict)return '请先处理草稿或同步冲突。';
        if(!await M.confirm('更换同步服务器？','将清除旧同步基准。启用后，本机离线日程可能上传到 '+origin+'。','确认更换'))return '已取消更换。';
        changes={...legacy,...changes,dirty:!DesktopSync.same(M.data,P.initial())};
      }
      changes={...changes,serverUrl:origin,token:secret};
    }
    if(enabled===state.enabled&&(id||changes.serverUrl===server()&&changes.token===state.token))return '';
    if(!id&&!sessionPattern.test(changes.token))legacyCheck=false;
    reset();
    if(!await save(changes)){resume();return settingsChanged?stale:quota;}
    authFailed=false;
    resume();
    return '';
  }
  function errorText(result){
    if(result.code==='HTTP'){
      if(result.httpStatus===401||result.httpStatus===403)return id?expired:'同步密钥未通过验证，请检查后重试。';
      if(result.httpStatus===413)return '日程超过同步服务器的大小限制。';
      return '服务器返回错误（HTTP '+result.httpStatus+'）。';
    }
    if(result.code==='RetryLimit')return '云端正在连续更新，请稍后重试。';
    if(result.code==='InvalidState'||result.code==='InvalidResponse')return '同步版本信息无效，请检查服务器。';
    if(navigator.onLine===false)return '';
    return '无法连接同步服务器，本机仍可编辑。请检查网络和服务器地址。';
  }
  async function checkAuthorization(status){
    if(status!==401&&status!==403)return false;
    authFailed=true;
    stopEvents();
    if(id){
      pause();pending=null;refreshQueued=false;
      if(dialog.open)dialog.close();
      // Publish needsLogin with the durable flag. The UI may reload the
      // moment it sees this state, while the IDB lock is still being acquired.
      if(!await save({enabled:false,needsLogin:true,lastError:''})){
        state.enabled=false;state.needsLogin=true;
      }
      M.toast(expired);
    }
    update();
    return true;
  }
  async function record(result,signal){
    if(await checkAuthorization(result.httpStatus))return;
    if(result.code==='Conflict'||result.code==='Incompatible'){
      announced=false;
      await save({lastError:'',conflict:{code:result.code,rev:result.remoteRev??null}},signal);
    }else await save({lastError:errorText(result)},signal);
  }
  function schedule(delay=0,refresh=false){
    refreshQueued ||= refresh;
    clearTimeout(timer);
    if(available()&&!authFailed&&!state.conflict)timer=setTimeout(run,Math.max(delay,checkAfter-Date.now()));
    update();
  }
  function localChange(){
    if(state.enabled)schedule(300);
  }
  function retryAfter(response){
    const value=response.headers.get('Retry-After');
    return [429,503].includes(response.status)&&/^\d+$/.test(value)?Number(value)*1000:0;
  }
  async function checkedFetch(url,options){
    await locked(()=>{});
    if(options.signal.aborted||switching||!available())throw fail('aborted');
    const response=await fetch(url,options);
    if(!options.signal.aborted&&new URL(url).pathname==='/api/plan'&&retryAfter(response)){
      checkAfter=Date.now()+retryAfter(response);
      schedule(0,true);
    }
    return response;
  }
  function createClient(){
    return CloudSync.createClient({baseUrl:server(),token:token(),fetchImpl:checkedFetch});
  }
  // Rebase edits made during the request and during a deferred editor save.
  async function apply({draft,result},controller){
    const {signal}=controller;
    const latest=M.data;
    let next=result.plan;
    if(DesktopSync.same(draft,result.plan))next=latest;
    else if(result.plan&&latest!==draft){
      try{next=DesktopSync.merge(draft,latest,result.plan);}
      catch(error){
        await record({code:error instanceof DesktopSync.Incompatible?'Incompatible':'Conflict',remoteRev:result.rev},signal);
        return;
      }
    }
    const base=result.rev===null?null:result.plan;
    const dirty=!DesktopSync.same(next??latest,base??P.initial());
    // A 304 in a second tab should not invalidate another open editor.
    if(['empty','unchanged'].includes(result.status)&&!dirty&&!state.dirty&&!state.lastError&&!state.conflict&&state.lastSyncedAt){
      storageError='';
      return;
    }
    const changes={syncBase:base,remoteRev:result.rev,dirty,lastSyncedAt:new Date().toISOString(),
      lastError:'',conflict:null};
    if(next&&!DesktopSync.same(latest,next)){
      if(!await M.change(next,'',{fromCloud:true,commit:{changes,signal}})){
        if(signal.aborted||settingsChanged)return;
        if(M.blocksSyncUpdate)pending={draft,result};
        else storageError='云端日程尚未保存到手机，请检查本机存储后重试。';
        return;
      }
    }else if(!await save(changes,signal))return;
    if(!signal.aborted&&dirty)schedule(300);
  }
  async function run(){
    timer=null;
    if(operation||pending){refreshQueued=true;return;}
    if(!available()||authFailed||state.conflict||!currentOnDisk())return;
    if(checkAfter>Date.now()){schedule();return;}
    refreshQueued=false;
    const draft=M.data;
    await withOperation(async(controller,signal)=>{
      const client=createClient();
      const {syncBase:base,remoteRev:baseRev}=state;
      const result=await client.sync({base,baseRev,local:draft,signal});
      if(signal.aborted||!currentOnDisk())return;
      if(!result.ok){await record(result,signal);return;}
      if(M.busy||M.blocksSyncUpdate&&!DesktopSync.same(draft,result.plan))pending={draft,result};
      else await apply({draft,result},controller);
    });
  }
  async function withOperation(work){
    const controller=new AbortController();
    operation=controller;
    const timeout=setTimeout(()=>controller.abort('timeout'),12000);
    controller.signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
    update();
    try{await work(controller,controller.signal);}
    catch(error){
      if(!controller.signal.aborted)
        await record(error instanceof DesktopSync.Incompatible?{code:'Incompatible',remoteRev:state.conflict?.rev}:{code:'SyncError'},controller.signal);
    }finally{
      clearTimeout(timeout);
      if(operation===controller){
        operation=null;
        if(controller.signal.reason==='timeout')await save({lastError:'连接超时，请稍后重试。'});
        settle();
      }
    }
  }
  function settle(){
    update();
    if(settingsChanged||operation||!active||document.hidden||M.blocksSyncUpdate||switching||authFailed)return;
    if(state.conflict){
      if(state.enabled&&!announced)showConflict();
      return;
    }
    if(pending){
      const outcome=pending;
      pending=null;
      if(currentOnDisk())void withOperation(controller=>apply(outcome,controller));
      return;
    }
    if(refreshQueued&&timer===null)schedule();
  }

  function reconnect(delay=0){
    if(!available()||authFailed||retryTimer)return;
    connectAfter=Math.max(connectAfter,Date.now()+delay);
    const wait=Math.max(connectAfter-Date.now(),CloudSync.reconnectDelay(attempt++));
    if(id&&attempt>=3&&!pollTimer)pollTimer=setInterval(()=>schedule(0,true),300000);
    retryTimer=setTimeout(()=>{retryTimer=null;void connect();},wait);
    update();
  }
  // The socket carries revision hints only. Each attempt exchanges a new
  // single-use ticket, including after an opaque browser handshake failure.
  async function socket(controller,ready){
    const {signal}=controller;
    const url=await createClient().webSocketUrl({signal});
    if(signal.aborted||!available()||stream!==controller||!currentOnDisk())return;
    const endpoint=new URL(url);
    if(endpoint.host!==location.host||endpoint.protocol!==(location.protocol==='https:'?'wss:':'ws:'))throw fail('invalid_state');
    return new Promise(resolve=>{
      const ws=new WebSocket(url);
      let heartbeat,watchdog;
      function finish(code){
        clearInterval(heartbeat);clearTimeout(watchdog);
        ws.onclose=ws.onopen=ws.onmessage=null;
        if(ws.readyState<2)ws.close();
        resolve(code);
      }
      signal.addEventListener('abort',()=>finish(),{once:true});
      const alive=()=>{
        clearTimeout(watchdog);
        watchdog=setTimeout(()=>finish(),60000);
      };
      ws.onopen=()=>{
        if(signal.aborted||stream!==controller||!available()||!currentOnDisk())return finish();
        alive();
        heartbeat=setInterval(()=>{
          if(!available()||stream!==controller||!currentOnDisk())return finish();
          try{ws.send('ping');}catch{finish();}
        },25000);
        ready();
      };
      ws.onmessage=event=>{
        if(signal.aborted||stream!==controller||!available()||!currentOnDisk())return;
        const message=CloudSync.parseSocketMessage(event.data);
        if(!message)return;
        alive();
        if(message.type==='pong')attempt=0;
        else if(message.rev!==state.remoteRev)schedule(100,true);
      };
      // Browsers deliver close after error. Only close has an authorization code.
      ws.onclose=event=>finish(event.code);
    });
  }
  async function events(controller,ready){
    const {signal}=controller;
    const url=await createClient().eventSourceUrl({signal});
    if(signal.aborted||!available())return;
    const response=await checkedFetch(url,{signal,headers:{Accept:'text/event-stream'},
      cache:'no-store',credentials:'omit',redirect:'error'});
    if(!response.ok)throw Object.assign(new Error(),{httpStatus:response.status,retryAfter:retryAfter(response)/1000});
    if(signal.aborted||!response.headers.get('Content-Type')?.startsWith('text/event-stream'))return;
    const reader=response.body.getReader(),decoder=new TextDecoder();
    const parser=CloudSync.createEventParser({onEvent(event){
      if(event.type!=='plan_updated'||signal.aborted||stream!==controller)return;
      let rev;
      try{({rev}=JSON.parse(event.data));}catch{return;}
      attempt=0;
      if(typeof rev==='string'&&rev!==state.remoteRev)schedule(100,true);
    }});
    ready();
    let watchdog;
    signal.addEventListener('abort',()=>clearTimeout(watchdog),{once:true});
    while(!signal.aborted){
      clearTimeout(watchdog);
      watchdog=setTimeout(()=>controller.abort(),45000);
      const {done,value}=await reader.read();
      if(done)break;
      parser.push(decoder.decode(value,{stream:true}));
    }
  }
  async function connect(){
    if(!available()||authFailed||stream||retryTimer||!currentOnDisk())return;
    if(Date.now()<connectAfter){
      retryTimer=setTimeout(()=>{retryTimer=null;void connect();},connectAfter-Date.now());
      return;
    }
    const controller=new AbortController();
    const {signal}=controller;
    stream=controller;
    let openedAt,delay=0;
    const timeout=setTimeout(()=>controller.abort(),12000);
    signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
    function ready(){
      clearTimeout(timeout);clearInterval(pollTimer);pollTimer=null;
      opened=true;openedAt=Date.now();
      schedule(0,true);
    }
    try{
      const code=await (id?socket:events)(controller,ready);
      if(stream===controller&&!signal.aborted&&(code===4401||code===4403))await checkAuthorization(code-4000);
    }catch(error){
      if(!signal.aborted&&stream===controller){
        if([429,503].includes(error.httpStatus))delay=(error.retryAfter||0)*1000;
        await checkAuthorization(error.httpStatus);
      }
    }finally{
      controller.abort();
      if(stream===controller){
        stream=null;opened=false;
        if(Date.now()-openedAt>=15000)attempt=0;
        reconnect(delay);
      }
    }
  }
  function resume(){
    if(available()&&!authFailed&&currentOnDisk()){
      schedule(opened?0:200,true);
      void connect();
    }
    settle();
  }
  function pause(){
    stopEvents();
    if(operation){
      operation.abort();
      operation=null;
      refreshQueued=true;
    }
    clearTimeout(timer);
    timer=null;
    update();
  }
  async function start(){
    try{
      stored=localStorage.getItem(key);
      state=decode(stored,id);
      if(id){
        serverOrigin(location.origin);
        if(localStorage.getItem(profiles.key)===null)throw fail('invalid_state');
        let session;
        try{session=await locked(ctx=>ctx.session,true);}catch{}
        if(session?.profileKey===id&&session.serverUrl===location.origin&&session.username===state.username&&
           /^ms_[\w-]{42}[AEIMQUYcgkosw048]$/.test(session.token)&&state.sessionEpoch===profiles.version&&
           await profiles.identity(session.userId)===id){
          credential=session;
        }else{
          state.enabled=false;state.needsLogin=true;
          await save({enabled:false,needsLogin:true});
        }
      }
      if(!id&&sessionPattern.test(state.token)){
        legacyCheck=true;
        state.enabled=false;
      }
      if(state.enabled&&!M.locked){
        const dirty=!DesktopSync.same(M.data,state.syncBase??P.initial());
        if(dirty!==state.dirty)await save({dirty});
      }
    }catch{
      broken=true;
      storageError='同步档案损坏，已暂停写入，请导出本机备份。';
    }
    window.addEventListener('online',resume);
    window.addEventListener('offline',pause);
    window.addEventListener('pageshow',()=>{active=true;resume();});
    window.addEventListener('pagehide',()=>{active=false;pause();});
    window.addEventListener('storage',event=>{
      if(event.key===key||event.key===profiles.key||event.key===profiles.pointer||event.key===null)currentOnDisk();
    });
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)pause();
      else{active=true;resume();}
    });
    resume();
    let note;
    try{note=sessionStorage.getItem('meridian-profile-notice');}catch{}
    if(note){
      sessionStorage.removeItem('meridian-profile-notice');
      M.settings();
      const message=document.createElement('p');
      message.id='profileNotice';message.setAttribute('role','status');
      message.textContent=note;
      $('#cloudHeading').after(message);
      $('.cloud-settings').scrollIntoView({block:'start'});
    }
  }
  function showConflict(){
    if($('#accountForm')||settingsChanged||!state.enabled||!state.conflict||M.blocksSyncUpdate||dialog.open)return;
    announced=true;
    $('#cloudConflictNote').textContent=state.conflict.code==='Incompatible'
      ?'云端日程含有此版本无法读取的数据。请更新 Meridian 后再尝试采用云端，或选择用手机日程替换云端。'
      :'手机与云端的修改无法自动合并。请选择要保留的日程。备份会导出当前手机上的内容。';
    $('#cloudConflictError').hidden=true;
    dialog.showModal();
  }
  async function resolveConflict(useRemote){
    if(!available()||!state.conflict||operation||!currentOnDisk()){
      showResolutionError(state.lastError||'请联网后再处理云同步冲突。');
      return;
    }
    const draft=M.data;
    const conflict=state.conflict;
    const buttons=dialog.querySelectorAll('button');
    buttons.forEach(button=>button.disabled=true);
    $('#cloudConflictError').hidden=true;
    await withOperation(async(controller,signal)=>{
      signal.addEventListener('abort',()=>buttons.forEach(button=>button.disabled=false),{once:true});
      let result;
      if(useRemote){
        result=await createClient().sync({signal});
        if(signal.aborted)return;
        if(result.ok&&!result.plan){
          showResolutionError('云端暂无日程。可以保留手机日程并上传。');
          return;
        }
      }else{
        // An explicit replacement still uses CAS, even if this client cannot
        // parse the cloud plan. A new revision requires a new confirmation.
        const match=conflict.rev;
        const response=await checkedFetch(server()+'/api/plan',{
          method:'PUT',signal,cache:'no-store',credentials:'omit',redirect:'error',
          headers:{Authorization:'Bearer '+token(),'Content-Type':'application/json',
            ...(match===null?{'If-None-Match':'*'}:{'If-Match':match})},
          body:JSON.stringify(draft)
        });
        if(signal.aborted)return;
        const rev=response.headers.get('ETag');
        const validRev=/^"[\x21\x23-\x7e]+"$/.test(rev||'');
        if(response.status===404||(response.status===409&&validRev)){
          await save({conflict:{code:conflict.code,rev:response.status===404?null:rev}},signal);
          showResolutionError('云端日程在处理期间有更新，请重新选择。');
          return;
        }
        result=response.status===200
          ?(validRev?{ok:true,plan:draft,rev}:{code:'InvalidResponse'})
          :{code:'HTTP',httpStatus:response.status};
      }
      if(controller.signal.aborted)return;
      if(!result.ok){
        if(result.code==='Incompatible'){
          await record(result,signal);
          showResolutionError('请更新 Meridian 后再采用这份云端日程。');
        }else{
          await checkAuthorization(result.httpStatus);
          showResolutionError(errorText(result));
        }
        return;
      }
      // A successful explicit retry of a conflict can resume the stream.
      authFailed=false;
      if(currentOnDisk())await apply({draft,result},controller);
      if(!state.conflict){
        dialog.close();
        resume();
      }else showResolutionError(storageError||state.lastError);
    });
    buttons.forEach(button=>button.disabled=false);
    if(state.lastError&&dialog.open&&$('#cloudConflictError').hidden)showResolutionError(state.lastError);
  }
  function showResolutionError(message){
    const element=$('#cloudConflictError');
    element.textContent=message;
    element.hidden=false;
  }
  $('#cloudLater').onclick=()=>dialog.close();
  $('#cloudExport').onclick=()=>M.exportFile();
  $('#cloudUseRemote').onclick=()=>resolveConflict(true);
  $('#cloudKeepLocal').onclick=()=>resolveConflict(false);
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation();});
  dialog.addEventListener('cancel',event=>{if(operation)event.preventDefault();});
  dialog.addEventListener('close',()=>{announced=true;});


  // Session tokens never leave this closure through settings or an auth reply.
  // A candidate can only bind to the authenticated user on this origin.
  let candidate,expiry;
  const auth=session=>CloudSync.createAuthClient({baseUrl:location.origin,token:session?.token});
  async function revoke(session){
    try{await auth(session).logout({signal:AbortSignal.timeout(8000)});return true;}
    catch{return false;}
  }
  function cancelAccount(){
    clearTimeout(expiry);
    if(candidate)void revoke(candidate.session);
    candidate=null;
  }
  function requireCandidate(){
    if(!candidate||Date.now()>=candidate.until){
      cancelAccount();
      throw fail('candidate_expired');
    }
    return candidate;
  }
  function checkSwitch(target){
    if(!currentOnDisk())throw fail('stale');
    if(M.busy||M.editing||M.locked||(state.conflict&&!(state.needsLogin&&target===id))||dialog.open)
      throw fail('draft');
  }
  async function switchProfile(next,copy,action,payload){
    const target=next?.session.profileKey??null;
    if(switching)throw fail('draft');
    checkSwitch(target);
    switching=true;
    reset();
    let message='已登录，请确认账号后手动开启同步。';
    let revoked=false;
    try{
      await locked(()=>{},true);
      if(!next){
        const all=action==='logoutAll',change=action==='changePassword';
        let confirmed=false;
        if(change||all){
          const client=auth(credential),options={signal:AbortSignal.timeout(12000)};
          if(change)await client.changePassword(payload,options);
          else await client.logoutAll(options);
          confirmed=true;
        }else if(credential)confirmed=await revoke(credential);
        revoked=confirmed;
        message=change?'密码已修改，请重新登录。':all?'已退出全部设备。':
          confirmed?'已退出当前设备。':'本机授权已清除，服务器尚未确认退出。';
      }
      await locked(ctx=>{
        checkSwitch(target);
        if(id&&target!==id&&state.enabled)ctx.set(key,JSON.stringify({...state,enabled:false}));
        if(next){
          if(requireCandidate()!==next)throw fail('candidate_expired');
          const preview=profiles.snapshot(target);
          if(next.exists!==preview.some(v=>v!==null))throw fail('state_changed');
          const config=next.exists?decode(preview[2],true):{...defaults,dirty:!!copy};
          if(next.exists)DesktopSync.parse(preview[0]);
          profiles.activate(ctx,next.session,preview,copy,{...config,lastError:'',
            username:next.session.username,emailVerified:next.emailVerified});
        }else profiles.activate(ctx,null);
      },true);
      clearTimeout(expiry);candidate=null;
      if(next&&credential)await revoke(credential);
      credential=null;
      try{sessionStorage.setItem('meridian-profile-notice',message);}catch{}
      M.close();
      location.reload();
    }catch(error){
      switching=false;
      if(revoked||error.code==='unauthorized')await checkAuthorization(401);
      else resume();
      throw error;
    }
  }
  async function request(action,payload){
    if(switching||!currentOnDisk())throw fail('stale');
    if(['logout','logoutAll','changePassword'].includes(action))return switchProfile(null,null,action,payload);
    if(!['health','login','register','sendRegisterCode','sendResetCode','resetPassword','sendVerifyCode','verifyEmail','me'].includes(action))
      throw fail('invalid_state');
    const authorized=['me','sendVerifyCode','verifyEmail'].includes(action);
    if(authorized)await locked(()=>{});
    const client=auth(authorized?credential:null),options={signal:AbortSignal.timeout(12000)};
    let result;
    try{
      result=await (payload===undefined?client[action](options):client[action](payload,options));
    }catch(error){
      if(authorized&&[401,403].includes(error.httpStatus))await checkAuthorization(error.httpStatus);
      throw error;
    }
    if(action==='register'||action==='login'){
      const {user,token,recoveryCode}=result;
      const profileKey=await profiles.identity(user.id);
      const session={profileKey,userId:user.id,username:user.username,serverUrl:location.origin,token};
      if(!currentOnDisk()){void revoke(session);throw fail('stale');}
      cancelAccount();
      const exists=[profiles.keyFor(profileKey),profiles.keyFor(profileKey)+'.cloud',profiles.keyFor(profileKey)+'.previous']
        .some(k=>Object.hasOwn(localStorage,k));
      candidate={session,until:Date.now()+300000,exists,emailVerified:user.emailVerified};
      expiry=setTimeout(cancelAccount,300000);
      return {username:user.username,exists,recoveryCode};
    }
    if(!currentOnDisk())throw fail('stale');
    if(result.user){
      if(result.user.id!==credential.userId)throw fail('invalid_state');
      await save({emailVerified:result.user.emailVerified});
      return {emailVerified:result.user.emailVerified};
    }
    return result;
  }
  async function activateAccount(copyOffline){
    const next=requireCandidate();
    checkSwitch(next.session.profileKey);
    let copy;
    if(copyOffline){
      if(next.exists)throw fail('invalid_state');
      copy=await profiles.offline();
      if(!copy)throw fail('empty');
      if(!await M.confirm('确认复制离线日程？','将本机离线日程中的 '+copy.count+' 件事项复制到「'+
        next.session.username+'」。源摘要 '+copy.summary+'。原日程保留，不复制同步基准。','确认复制'))return;
    }
    if(!id&&state.token&&!await M.confirm('停用旧密钥？','切换到账号将关闭原日程的同步并清除本机旧密钥，日程仍保留。','继续'))return;
    if(next!==requireCandidate())throw fail('candidate_expired');
    await switchProfile(next,copy);
  }

  M.sync={start,configure,writePlan,localChange,settle,showConflict,request,activateAccount,cancelAccount,
    retry(){if(id&&(authFailed||state.needsLogin))return;authFailed=false;resume();},
    get settings(){
      return id?{account:true,enabled:state.enabled,username:state.username,emailVerified:state.emailVerified,
        needsLogin:!!state.needsLogin,serverUrl:location.origin}
        :{enabled:state.enabled,serverUrl:server(),token:sessionPattern.test(state.token)?'':state.token};
    },
    get status(){
      if(settingsChanged)return {kind:'error',text:stale};
      if(storageError)return {kind:'error',text:storageError};
      if(id&&state.needsLogin)return {kind:'error',text:expired};
      if(legacyCheck&&!state.enabled)return {kind:'off',text:'旧密钥需要验证服务器模式。请手动启用同步。'};
      if(!state.enabled)return {kind:'off',text:'云同步未启用'};
      if(M.locked)return {kind:'error',text:'手机日程读取失败，请恢复备份后再同步。'};
      if(state.conflict)return {kind:'conflict',text:'冲突待处理'};
      if(navigator.onLine===false)return {kind:'offline',text:state.dirty?'离线待同步':'当前离线'};
      if(authFailed)return {kind:'error',text:id?expired:'同步密钥未通过验证，请检查后重试。'};
      if(id&&!opened&&attempt>=3)return {kind:'error',text:'实时连接不可用，前台每 5 分钟检查一次。'};
      if(operation)return {kind:'working',text:'同步中…'};
      if(state.lastError)return {kind:'error',text:state.lastError};
      if(pending)return {kind:'pending',text:'云端有更新，关闭当前编辑后应用。'};
      if(state.dirty||!state.lastSyncedAt)return {kind:'pending',text:'待同步'};
      return {kind:'ready',text:'已同步 · '+new Date(state.lastSyncedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})};
    }
  };
})(Mobile,Planner,MobileProfiles);
