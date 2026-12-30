'use strict';
((M,P,profiles)=> {
  if(M.native||M.missingBridge||!/^https?:$/.test(location.protocol)||profiles.invalid)return;
  const {$}=M;
  const {id,fail}=profiles, key=profiles.key+'.cloud';
  const defaults={enabled:false,syncBase:null,remoteRev:null,dirty:false,lastSyncedAt:null,lastError:'',conflict:null};
  const legacy={...defaults,serverUrl:'',token:''};
  const revoked={enabled:false,needsLogin:true,lastError:''};
  const quota='无法保存云同步设置或基准，请检查本机存储空间。';
  const stale='另一窗口已修改档案或日程，请先保留草稿，再刷新页面。';
  const expired='账号授权已失效，请重新登录。本机日程仍可编辑。';
  let state=id?{...defaults,needsLogin:true}:{...legacy},stored,credential;
  let active=true,operation,pending,timer=null,refreshQueued=false,settingsChanged=false;
  let stream,opened=false,authFailed=false,retryTimer,attempt=0,pollTimer,connectAfter=0,checkAfter=0;
  let announced=false,storageError='',switching=false,broken=false;
  let configuring=false,configGeneration=0;
  const dialog=$('#cloudConflict');
  let defaultServer='';
  try{defaultServer=serverOrigin('');}catch{/* HTTP LAN previews are offline by default. */}
  const server=()=>id?location.origin:state.serverUrl||defaultServer;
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
    const offline=value?.enabled===false&&value.serverUrl==='';
    if(typeof value?.enabled!=='boolean'||(value.syncBase===null)!==(value.remoteRev===null)||
       (value.syncBase!==null&&!/^"[\x21\x23-\x7e]+"$/.test(value.remoteRev))||
       (account&&(Object.hasOwn(value,'token')||Object.hasOwn(value,'serverUrl')||
         !/^[a-f0-9]{32}$/.test(value.sessionEpoch)))||
       (!account&&(typeof value.token!=='string'||(value.enabled&&!value.token)||
         (!offline&&serverOrigin(value.serverUrl)!==(value.serverUrl||location.origin)))))throw fail('invalid_state');
    if(value.syncBase!==null)value.syncBase=DesktopSync.parse(JSON.stringify(value.syncBase));
    if(value.conflict!==null&&(!['Conflict','Incompatible'].includes(value.conflict?.code)||
        !(value.conflict.rev===null||/^"[\x21\x23-\x7e]+"$/.test(value.conflict.rev))))throw fail('invalid_state');
    return value;
  }
  const encode=s=>JSON.stringify({...s,syncBase:null});
  function available(){
    return active&&(!id||!authFailed)&&!document.hidden&&navigator.onLine!==false&&state.enabled&&!state.needsLogin&&
      !M.locked&&!settingsChanged&&!switching&&!configuring&&!broken&&!!token();
  }
  function update(){M.updateCloudSettings?.();}
  function invalidate(){
    if(settingsChanged)return;
    settingsChanged=true;
    M.ai?.dispose();
    if(!profiles.current())M.disposeView?.({stale:true});
    credential=null;
    if(!switching)cancelAccount();
    pause();
    pending=null;
    if(dialog.open)dialog.close();
    M.toast(stale);
    update();
  }
  function currentOnDisk(){
    try{
      if(!settingsChanged&&M.currentOnDisk()){
        const raw=localStorage.getItem(key);
        if(raw===stored)return true;
        // Another tab may have already removed this session. Accept only
        // the exact revocation transition on this plan and epoch.
        if(id&&raw===encode({...state,...revoked})){
          stored=raw;state={...state,...revoked};
          credential=null;
          authFailed=true;
          reset();
          return true;
        }
      }
    }catch{}
    invalidate();
    return false;
  }
  // Compare the live session as well as its generation. A storage event may
  // still be queued when a suspended tab resumes a fetch or a form submit.
  async function locked(work,options={}){
    try{
      return await profiles.run(ctx=>{
        if(!currentOnDisk()||(id&&credential&&!DesktopSync.same(ctx.session,credential)))throw fail('stale');
        return work(ctx);
      },options);
    }catch(e){
      if(e.code==='stale')invalidate();
      throw e;
    }
  }
  function putState(ctx,changes){
    const next={...state,...changes};
    if(Object.hasOwn(changes,'syncBase'))delete next.resumeRev;
    if(next.syncBase!==state.syncBase){
      if(next.syncBase){
        next.baseRef=profiles.epoch();
        ctx.copies.put({baseRef:next.baseRef,text:P.serialize(next.syncBase)},key);
      }else{
        delete next.baseRef;
        ctx.copies.delete(key);
      }
    }
    const text=encode(next);
    if(text!==stored)ctx.set(key,text);
    const previous=state,raw=stored;
    ctx.onAbort(()=>{state=previous;stored=raw;});
    state=next;stored=text;storageError='';
  }
  async function save(changes,request){
    const generation=configGeneration;
    try{
      await locked(ctx=>{
        if(generation!==configGeneration||(request&&!request.current())||switching||broken)throw fail('aborted');
        putState(ctx,changes);
      },{writes:[key]});
      return true;
    }catch(e){
      if(!settingsChanged&&e.code!=='aborted')storageError=quota;
      return false;
    }finally{update();}
  }
  async function writePlan(value,{backup,commit,track,guard,verify}){
    if(switching||broken){M.toast(broken?'未保存，存储不可用或配置损坏。请在设置中导出本机备份。':'档案切换中，已暂停写入。');return false;}
    const {id:profileKey,version:profileEpoch}=profiles,generation=configGeneration;
    try{
      return await locked(ctx=>{
        if(switching||commit&&(!commit.request.current()||M.editing))return false;
        if(guard&&(profileKey!==profiles.id||profileEpoch!==profiles.version||!profiles.current()||
            generation!==configGeneration||configuring||broken||!guard()))return false;
        const old=localStorage.getItem(profiles.key);
        if(!M.canOverwrite(old))return false;
        if(state.enabled){
          const bytes=new TextEncoder().encode(value).byteLength;
          if(bytes>P.MAX_SYNC_BYTES){M.toast(M.limitMessage(bytes));return false;}
        }
        if(old&&backup)ctx.copies.put(old,profiles.key+'.previous');
        ctx.set(profiles.key,value);
        track(ctx);
        if(commit)putState(ctx,commit.changes);
        else if(!state.dirty)putState(ctx,{dirty:true});
        return true;
      },{writes:[profiles.key,key],verify});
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
    M.ai?.dispose();
    configGeneration++;
    pause();
    pending=null;refreshQueued=false;announced=false;
    attempt=connectAfter=checkAfter=0;
    if(dialog.open)dialog.close();
  }
  async function configure(input){
    if(settingsChanged)return stale;
    if(configuring||switching||broken||M.busy)return '请先完成当前保存或检查档案状态。';
    configuring=true;
    update();
    try{return await applyConfiguration(input);}
    finally{configuring=false;M.refreshAISettings?.();resume();}
  }
  async function applyConfiguration({enabled,serverUrl,token:legacyToken=''}){
    if(enabled){
      const bytes=Math.max(P.planBytes(M.data),new TextEncoder().encode(localStorage.getItem(profiles.key)||'').length);
      if(bytes>P.MAX_SYNC_BYTES)return M.limitMessage(bytes);
    }
    let changes={enabled,lastError:''};
    if(id){
      if(!credential||state.needsLogin||authFailed)return expired;
    }else{
      let origin;
      try{origin=!enabled&&!serverUrl.trim()?defaultServer:serverOrigin(serverUrl);}
      catch{return '请使用 HTTPS 根地址或本机回环地址。';}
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
    if(!await save(changes))return settingsChanged?stale:quota;
    authFailed=false;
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
    M.ai?.dispose();
    authFailed=true;
    stopEvents();
    if(id){
      pause();pending=null;refreshQueued=false;
      if(dialog.open)dialog.close();
      try{
        await locked(ctx=>{
          if(!credential)return; // Another tab already handled this rejection.
          ctx.store.delete(id);
          credential=null;
          putState(ctx,revoked);
        },{writes:[key]});
      }catch{
        // If IDB aborts, still drop the bearer and try to persist the pause.
        credential=null;
        if(!await save(revoked)){
          state.enabled=false;state.needsLogin=true;
        }
      }
      M.toast(expired);
    }
    update();
    return true;
  }
  function oversized(draft,result,request,blocked){
    // Keep the last validated server copy in memory only. A local edit
    // retries the three-way merge against the same ancestor and ETag.
    pending={draft,result,request,blocked};
    M.refreshInsight?.();
    update();
  }
  async function record(result,request){
    if(!request.current()||await checkAuthorization(result.httpStatus)||!request.current())return;
    // CloudSync checks the merged body before retrying a 409. Its 413 also
    // covers invalidly large responses, which are not safe to offer as plans.
    if(result.httpStatus===413&&result.base&&result.remote&&result.remoteRev&&
        new TextEncoder().encode(result.remoteText).length<=P.MAX_SYNC_BYTES){
      try{
        const remote=DesktopSync.parse(result.remoteText);
        if(P.planBytes(remote)<=P.MAX_SYNC_BYTES&&P.planBytes(result.local)<=P.MAX_SYNC_BYTES&&
           P.planBytes(DesktopSync.merge(result.base,result.local,remote))>P.MAX_SYNC_BYTES){
          oversized(result.base,{plan:remote,rev:result.remoteRev,status:'pulled'},request,result.local);
          return;
        }
      }catch{/* Keep the original HTTP error for an unusable snapshot. */}
    }
    if(result.code==='Conflict'||result.code==='Incompatible'){
      announced=false;
      await save({lastError:'',conflict:{code:result.code,rev:result.remoteRev??null}},request);
    }else await save({lastError:errorText(result)},request);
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
  // Keep the original generation through every CAS retry, deferred result
  // and lock acquisition, even if a transport ignores abort().
  function syncRequest(){
    const generation=configGeneration,controller=new AbortController();
    return {signal:controller.signal,abort:reason=>controller.abort(reason),
      current:()=>generation===configGeneration&&!controller.signal.aborted};
  }
  async function checkedFetch(request,url,options){
    if(!request.current())throw fail('aborted');
    await locked(()=>{});
    if(!request.current()||!available()||new URL(url).origin!==serverOrigin(server()))throw fail('aborted');
    const response=await fetch(url,options);
    if(!request.current())throw fail('aborted');
    if(new URL(url).pathname==='/api/plan'&&retryAfter(response)){
      checkAfter=Date.now()+retryAfter(response);
      schedule(0,true);
    }
    return response;
  }
  function createClient(request){
    return CloudSync.createClient({baseUrl:server(),token:token(),fetchImpl:(url,options)=>checkedFetch(request,url,options)});
  }
  // Rebase edits made during the request and during a deferred editor save.
  async function apply({draft,result},request){
    if(!request.current())return;
    request.incoming={draft,result};
    M.refreshInsight?.();
    const latest=M.data;
    let next=result.plan;
    if(DesktopSync.same(draft,result.plan))next=latest;
    else if(result.plan&&latest!==draft){
      try{next=DesktopSync.merge(draft,latest,result.plan);}
      catch(error){
        await record({code:error instanceof DesktopSync.Incompatible?'Incompatible':'Conflict',remoteRev:result.rev},request);
        return;
      }
    }
    if(next&&P.planBytes(next)>P.MAX_SYNC_BYTES){
      oversized(draft,result,request,latest);
      return;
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
      if(!await M.change(next,'',{fromCloud:true,commit:{changes,request,discardUndo:!!state.conflict}})){
        if(!request.current()||settingsChanged)return;
        if(M.blocksSyncUpdate)pending={draft,result,request};
        else storageError='云端日程尚未保存到手机，请检查本机存储后重试。';
        return;
      }
    }else if(!await save(changes,request))return;
    if(request.current()&&dirty)schedule(300);
  }
  async function run(){
    timer=null;
    if(operation||pending){refreshQueued=true;return;}
    if(!available()||authFailed||state.conflict||!currentOnDisk())return;
    if(checkAfter>Date.now()){schedule();return;}
    refreshQueued=false;
    const draft=M.data;
    await withOperation(async(controller,signal)=>{
      const client=createClient(controller);
      const {syncBase:base,remoteRev:baseRev}=state;
      let result;
      if(id&&!base&&state.resumeRev){
        result=await client.sync({signal});
        if(!controller.current()||!currentOnDisk()||authFailed)return;
        if(result.ok&&!DesktopSync.same(draft,result.plan)){
          if(result.rev===state.resumeRev&&result.plan){
            result=await client.sync({base:result.plan,baseRev:result.rev,local:draft,signal});
          }else if(state.dirty||!result.plan){
            result={ok:false,code:'Conflict',remoteRev:result.rev};
          }
        }
      }else result=await client.sync({base,baseRev,local:draft,signal});
      if(!controller.current()||!currentOnDisk()||authFailed)return;
      if(!result.ok){await record(result,controller);return;}
      if(M.busy||M.blocksSyncUpdate&&!DesktopSync.same(draft,result.plan)){
        pending={draft,result,request:controller};
        M.refreshInsight?.();
      }else await apply({draft,result},controller);
    });
  }
  async function withOperation(work){
    const controller=syncRequest();
    operation=controller;
    const timeout=setTimeout(()=>controller.abort('timeout'),12000);
    controller.signal.addEventListener('abort',()=>clearTimeout(timeout),{once:true});
    update();
    try{await work(controller,controller.signal);}
    catch(error){
      if(controller.current())
        await record(error instanceof DesktopSync.Incompatible?{code:'Incompatible',remoteRev:state.conflict?.rev}:{code:'SyncError'},controller);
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
    if(settingsChanged||operation||!active||document.hidden||M.blocksSyncUpdate||switching||configuring||authFailed)return;
    if(state.conflict){
      if(state.enabled&&!announced)showConflict();
      return;
    }
    if(pending){
      if(pending.blocked===M.data)return;
      const outcome=pending;
      pending=null;
      if(currentOnDisk()&&outcome.request.current())void withOperation(controller=>apply(outcome,controller));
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
    const url=await createClient(controller).webSocketUrl({signal});
    if(!controller.current()||!available()||stream!==controller||!currentOnDisk())return;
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
    const url=await createClient(controller).eventSourceUrl({signal});
    if(!controller.current()||!available())return;
    const response=await checkedFetch(controller,url,{signal,headers:{Accept:'text/event-stream'},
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
    const controller=syncRequest();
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
      if(stream===controller&&controller.current()&&(code===4401||code===4403))await checkAuthorization(code-4000);
    }catch(error){
      if(controller.current()&&stream===controller){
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
      const loaded=await profiles.loadSettings();
      stored=loaded.raw;
      state=decode(loaded.text,id);
      if(id){
        serverOrigin(location.origin);
        if(localStorage.getItem(profiles.key)===null)throw fail('invalid_state');
        let session;
        try{session=await locked(ctx=>ctx.session);}catch{}
        if(!state.needsLogin&&session?.profileKey===id&&session.serverUrl===location.origin&&session.username===state.username&&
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
      if(state.enabled&&!M.locked&&!(id&&state.resumeRev)){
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
      ?'云端日程含有此版本无法读取的数据。请更新 Meridian 后再尝试采用云端，当前不能覆盖云端。'
      :'手机与云端的修改无法自动合并。请选择要保留的日程。备份会导出当前手机上的内容。';
    $('#cloudConflictError').hidden=true;
    $('#cloudKeepLocal').disabled=state.conflict.code==='Incompatible';
    dialog.showModal();
  }
  async function resolveConflict(useRemote){
    if(!available()||!state.conflict||operation||!currentOnDisk()){
      showResolutionError(state.lastError||'请联网后再处理云同步冲突。');
      return;
    }
    const draft=M.data;
    const conflict=state.conflict;
    if(!useRemote&&conflict.code==='Incompatible')return;
    if(!useRemote&&P.planBytes(draft)>P.MAX_SYNC_BYTES)return showResolutionError(M.limitMessage(P.planBytes(draft)));
    const buttons=dialog.querySelectorAll('button');
    buttons.forEach(button=>button.disabled=true);
    $('#cloudConflictError').hidden=true;
    await withOperation(async(controller,signal)=>{
      signal.addEventListener('abort',()=>buttons.forEach(button=>button.disabled=false),{once:true});
      let result;
      if(useRemote){
        result=await createClient(controller).sync({signal});
        if(!controller.current())return;
        if(result.ok&&result.rev!==conflict.rev){
          await save({conflict:{code:'Conflict',rev:result.rev}},controller);
          showResolutionError('云端日程在处理期间有更新，请重新选择。');
          return;
        }
        if(result.ok&&!result.plan){
          showResolutionError('云端暂无日程。可以保留手机日程并上传。');
          return;
        }
      }else{
        // A 409 may introduce an incompatible document. Inspect it before
        // offering to replace a newly observed revision.
        const match=conflict.rev;
        const response=await checkedFetch(controller,server()+'/api/plan',{
          method:'PUT',signal,cache:'no-store',credentials:'omit',redirect:'error',
          headers:{Authorization:'Bearer '+token(),'Content-Type':'application/json',
            ...(match===null?{'If-None-Match':'*'}:{'If-Match':match})},
          body:P.serialize(draft)
        });
        if(!controller.current())return;
        const rev=response.headers.get('ETag');
        const validRev=/^"[\x21\x23-\x7e]+"$/.test(rev||'');
        if(response.status===404||(response.status===409&&validRev)){
          if(response.status===409){
            try{
              await CloudSync.readPlan(response);
              if(!controller.current())return;
            }catch(error){
              if(!controller.current())return;
              if(!(error instanceof DesktopSync.TooLarge||error instanceof CloudSync.InvalidResponse||
                   error instanceof DesktopSync.Incompatible||error instanceof SyntaxError))throw error;
              await save({conflict:{code:'Incompatible',rev}},controller);
              showResolutionError('云端日程无法读取或超过容量限制，不能覆盖。');
              return;
            }
          }
          await save({conflict:{code:'Conflict',rev:response.status===404?null:rev}},controller);
          showResolutionError('云端日程在处理期间有更新，请重新选择。');
          return;
        }
        result=response.status===200
          ?(validRev?{ok:true,plan:draft,rev}:{code:'InvalidResponse'})
          :{code:'HTTP',httpStatus:response.status};
      }
      if(!controller.current())return;
      if(!result.ok){
        if(result.code==='Incompatible'){
          await record(result,controller);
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
    if(state.conflict?.code==='Incompatible')$('#cloudKeepLocal').disabled=true;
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
  async function revoke(session,action='logout'){
    if(!session)return false;
    try{await auth(session)[action]({signal:AbortSignal.timeout(8000)});return true;}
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
  function checkSwitch(target,keepConflict=false){
    if(!currentOnDisk())throw fail('stale');
    if(M.busy||M.editing||M.locked||configuring||dialog.open||
       (state.conflict&&!(id&&state.needsLogin&&(target===id||keepConflict))))
      throw fail('draft');
  }
  async function switchProfile(next,copy,action,payload){
    const target=next?.session.profileKey??null;
    const logout=action==='logout'||action==='logoutAll';
    const keepConflict=logout&&id&&state.needsLogin&&!!state.conflict;
    if(keepConflict&&!await M.confirm('保留冲突副本并退出？',
      '账号授权已失效，暂时无法解决同步冲突。冲突副本和未同步修改将保留在原账号下，重新登录该账号后可继续处理。',
      '保留副本并退出'))return;
    if(switching)throw fail('draft');
    checkSwitch(target,keepConflict);
    switching=true;
    reset();
    let message='已登录，请确认账号后手动开启同步。';
    let passwordChanged=false;
    try{
      if(action==='changePassword'){
        await locked(()=>{});
        await auth(credential).changePassword(payload,{signal:AbortSignal.timeout(12000)});
        passwordChanged=true;
        message='密码已修改，请重新登录。';
      }
      // Commit local sign-out before the server can notify other tabs. Only
      // the validated old session survives in memory for the revocation call.
      const previous=await locked(ctx=>{
        checkSwitch(target,keepConflict);
        const session=credential;
        if(next&&requireCandidate()!==next)throw fail('candidate_expired');
        if(next&&next.exists!==profiles.exists(target))throw fail('state_changed');
        profiles.activate(ctx,next?.session,copy,decode,{...defaults,dirty:!!copy,emailVerified:next?.emailVerified});
        return session;
      },profiles.switchKeys(target));
      M.disposeView?.();
      clearTimeout(expiry);candidate=null;credential=null;
      if(logout){
        const confirmed=await revoke(previous,action);
        message=!confirmed?'本机已退出，远端注销未确认。':
          action==='logoutAll'?'已退出全部设备。':'已退出当前设备。';
      }else if(next)await revoke(previous);
      try{sessionStorage.setItem('meridian-profile-notice',message);}catch{}
      M.close();
      if(navigator.onLine===false&&!navigator.serviceWorker?.controller){
        // A first visit may go offline before the app shell is cached.
        const notice=document.createElement('p');
        notice.id='profileNotice';notice.setAttribute('role','status');
        notice.textContent=message+' 联网后将重新载入本机日程。';
        $('#phone').hidden=true;
        document.body.append(notice);
        window.addEventListener('online',()=>location.reload(),{once:true});
        return;
      }
      location.reload();
    }catch(error){
      switching=false;
      // Only a validated 401/invalid_credentials means the current password
      // was wrong. A malformed 401 or a 403 must not restart automatic sync.
      const rejected=action==='changePassword'&&[401,403].includes(error.httpStatus)&&error.code!=='invalid_credentials';
      if(passwordChanged||rejected)await checkAuthorization(passwordChanged?401:error.httpStatus);
      else resume();
      throw error;
    }
  }
  async function request(action,payload){
    if(switching||configuring||!currentOnDisk())throw fail('stale');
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
    // The server has already rotated the only recovery code. Local profile
    // changes may veto activation, but must never suppress that response.
    if(action==='resetPassword')return {recoveryCode:result.recoveryCode,stale:!currentOnDisk()};
    if(action==='register'||action==='login'){
      const {user,token,recoveryCode}=result;
      cancelAccount();
      try{
        const profileKey=await profiles.identity(user.id);
        if(!currentOnDisk())throw fail('stale');
        const session={profileKey,userId:user.id,username:user.username,serverUrl:location.origin,token};
        const exists=profiles.exists(profileKey);
        candidate={session,until:Date.now()+300000,exists,emailVerified:user.emailVerified};
        expiry=setTimeout(cancelAccount,300000);
        return {username:user.username,exists,recoveryCode};
      }catch(error){
        void revoke({token});
        if(recoveryCode)return {recoveryCode,stale:true};
        throw error;
      }
    }
    if(!currentOnDisk())throw fail('stale');
    if(result.user){
      if(result.user.id!==credential?.userId)throw fail('invalid_state');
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
      if(!await M.confirm('确认复制离线日程？','将本机离线日程中的 '+copy.count+' 件事项、'+copy.goals+' 个月计划、'+copy.memos+' 条随心记和 '+copy.notes+' 条批注复制到「'+
        next.session.username+'」。源摘要 '+copy.summary+'。原日程保留，不复制同步基准。','确认复制'))return;
    }
    if(!id&&state.token&&!await M.confirm('停用旧密钥？','切换到账号将关闭原日程的同步并清除本机旧密钥，日程仍保留。','继续'))return;
    if(next!==requireCandidate())throw fail('candidate_expired');
    await switchProfile(next,copy);
  }

  M.sync={start,configure,writePlan,localChange,settle,showConflict,request,activateAccount,cancelAccount,currentOnDisk,
    retry(){
      if(id&&(authFailed||state.needsLogin))return;
      if(pending?.blocked&&available())pending=null;
      authFailed=false;resume();
    },
    exportCopy(remote){
      if(!pending?.blocked||!pending.request.current()||!currentOnDisk())return;
      return M.exportFile(remote?pending.result.plan:M.data,remote?'cloud':'local');
    },
    pendingMemo(id,body){
      const incoming=pending||operation?.incoming;
      const plan=incoming?.result.plan;
      if(!plan)return;
      const memo=plan.memos.find(m=>m.id===id);
      if(!memo)return incoming.draft.memos.some(m=>m.id===id)?'removed':undefined;
      return memo.body!==body?'changed':'same';
    },
    get enabled(){return state.enabled;},
    get stale(){return settingsChanged||switching||broken;},
    get configuring(){return configuring;},
    get settings(){
      return id?{account:true,enabled:state.enabled,username:state.username,emailVerified:state.emailVerified,
        needsLogin:!!state.needsLogin,serverUrl:location.origin}
        :{enabled:state.enabled,serverUrl:server(),token:sessionPattern.test(state.token)?'':state.token};
    },
    get status(){
      if(settingsChanged)return {kind:'error',text:stale};
      if(configuring)return {kind:'working',text:'正在保存同步设置…'};
      if(pending?.blocked)return {kind:'error',copies:true,text:'合并后超过云同步上限 2 MiB，已暂停上传。请导出两份副本，精简后再同步。'};
      if(storageError)return {kind:'error',text:storageError};
      if(id&&state.needsLogin)return {kind:'error',text:expired};
      if(legacyCheck&&!state.enabled)return {kind:'off',text:'旧密钥需要验证服务器模式。请手动启用同步。'};
      if(!state.enabled)return {kind:'off',text:'云同步未启用'};
      if(M.locked)return {kind:'error',text:M.incompatible?M.incompatibleMessage:'手机日程读取失败，请恢复备份后再同步。'};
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
