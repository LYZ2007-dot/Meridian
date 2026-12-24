'use strict';
((M,P)=> {
  if(M.native||M.missingBridge||!/^https?:$/.test(location.protocol))return;
  const {$}=M;
  const key='shiyu.planner.v1.cloud';
  const defaults={enabled:false,serverUrl:'',token:'',syncBase:null,remoteRev:null,
    dirty:false,lastSyncedAt:null,lastError:'',conflict:null};
  let state={...defaults};
  try{state={...defaults,...JSON.parse(localStorage.getItem(key))};}catch{}

  let active=true,operation,pending,timer=null,refreshQueued=false,settingsChanged=false;
  let stream,opened=false,authFailed=false,retryTimer,attempt=0;
  let announced=false,storageError='';

  function serverOrigin(value){
    const server=new URL(value.trim()||location.origin);
    if(server.username||server.password||server.pathname!=='/'||server.search||server.hash||
       (server.origin!==location.origin&&server.protocol!=='https:'))
      throw new Error('请输入服务器的同源地址或 HTTPS 根地址。');
    return server.origin;
  }
  function available(){
    return active&&!document.hidden&&navigator.onLine!==false&&state.enabled&&!M.locked&&!settingsChanged;
  }
  function update(){
    M.updateCloudSettings?.();
  }
  function save(changes){
    const next={...state,...changes};
    try{
      localStorage.setItem(key,JSON.stringify(next));
      state=next;
      storageError='';
      return true;
    }catch{
      storageError='无法保存云同步设置或基准，请检查本机存储空间。';
      return false;
    }finally{update();}
  }
  function stopEvents(){
    clearTimeout(retryTimer);
    retryTimer=null;
    stream?.abort();
    opened=false;
    stream=null;
  }
  function configure({enabled,serverUrl,token}){
    if(settingsChanged)return '另一窗口已修改云同步设置，请重新载入此页面。';
    let origin;
    try{origin=serverOrigin(serverUrl);}
    catch(error){return error.message;}
    token=token.trim();
    if((enabled&&!token)||/[^\x21-\x7e]|,/.test(token))
      return '请输入服务器配置的同步密钥（不含空格或逗号）。';
    if(enabled===state.enabled&&origin===(state.serverUrl||location.origin)&&token===state.token)return '';
    const reset=origin!==(state.serverUrl||location.origin);
    const metadata=reset?{...defaults,dirty:!DesktopSync.same(M.data,P.initial())}:{};
    if(!save({...metadata,enabled,serverUrl:origin,token,lastError:''}))return storageError;
    operation?.abort();
    operation=null;
    pending=null;
    announced=false;
    clearTimeout(timer);
    timer=null;
    refreshQueued=false;
    stopEvents();
    attempt=0;
    authFailed=false;
    resume();
    return '';
  }
  function errorText(result){
    if(result.code==='HTTP'){
      if(result.httpStatus===401||result.httpStatus===403)return '同步密钥未通过验证，请检查后重试。';
      if(result.httpStatus===413)return '日程超过同步服务器的大小限制。';
      return '服务器返回错误（HTTP '+result.httpStatus+'）。';
    }
    if(result.code==='RetryLimit')return '云端正在连续更新，请稍后重试。';
    if(result.code==='InvalidState'||result.code==='InvalidResponse')return '同步版本信息无效，请检查服务器。';
    if(navigator.onLine===false)return '';
    return '无法连接同步服务器，请检查网络和服务器地址。';
  }
  function checkAuthorization(status){
    if(status!==401&&status!==403)return;
    authFailed=true;
    stopEvents();
    update();
  }
  function record(result){
    checkAuthorization(result.httpStatus);
    if(result.code==='Conflict'||result.code==='Incompatible'){
      announced=false;
      save({lastError:'',conflict:{code:result.code,rev:result.remoteRev??null}});
    }else save({lastError:errorText(result)});
    update();
  }
  function schedule(delay=0,refresh=false){
    refreshQueued ||= refresh;
    clearTimeout(timer);
    if(available()&&!authFailed&&!state.conflict)timer=setTimeout(run,delay);
    update();
  }
  function localChange(){
    if(settingsChanged)return;
    save({dirty:true});
    if(state.enabled)schedule(300);
  }
  function createClient(){
    return CloudSync.createClient({baseUrl:state.serverUrl||location.origin,token:state.token});
  }
  function currentOnDisk(){
    if(M.currentOnDisk())return true;
    save({lastError:'另一窗口已保存日程，请重新载入此页面再同步。'});
    return false;
  }
  // Keep the checked plan and its ETag together. Rebase edits made while the
  // request was in flight, including the contents of a sheet saved afterwards.
  async function apply({draft,result},controller){
    const latest=M.data;
    let next=result.plan;
    if(DesktopSync.same(draft,result.plan))next=latest;
    else if(result.plan&&latest!==draft){
      try{next=DesktopSync.merge(draft,latest,result.plan);}
      catch(error){
        record({code:error instanceof DesktopSync.Incompatible?'Incompatible':'Conflict',remoteRev:result.rev});
        return;
      }
    }
    if(next&&!DesktopSync.same(latest,next)){
      if(!await M.change(next,'',{fromCloud:true})){
        save({lastError:'云端日程尚未保存到手机，请检查本机存储后重试。'});
        return;
      }
    }
    if(controller.signal.aborted)return;
    const base=result.rev===null?null:result.plan;
    const dirty=!DesktopSync.same(M.data,base??P.initial());
    save({syncBase:base,remoteRev:result.rev,dirty,lastSyncedAt:new Date().toISOString(),
      lastError:'',conflict:null});
    if(dirty)schedule(300);
  }
  async function run(){
    timer=null;
    if(operation||pending){refreshQueued=true;return;}
    if(!available()||authFailed||state.conflict||!currentOnDisk())return;
    refreshQueued=false;
    const draft=M.data;
    await withOperation(async(controller,signal)=>{
      const client=createClient();
      const {syncBase:base,remoteRev:baseRev}=state;
      const result=await client.sync({base,baseRev,local:draft,signal});
      if(controller.signal.aborted)return;
      if(!result.ok){record(result);return;}
      if(M.blocksSyncUpdate&&!DesktopSync.same(draft,result.plan))pending={draft,result};
      else if(currentOnDisk())await apply({draft,result},controller);
    });
  }
  async function withOperation(work){
    const controller=new AbortController();
    operation=controller;
    const timeout=setTimeout(()=>controller.abort('timeout'),12000);
    update();
    try{await work(controller,controller.signal);}
    catch(error){
      if(!controller.signal.aborted)
        record(error instanceof DesktopSync.Incompatible?{code:'Incompatible',remoteRev:state.conflict?.rev}:{code:'SyncError'});
    }finally{
      clearTimeout(timeout);
      if(operation===controller){
        operation=null;
        if(controller.signal.reason==='timeout')save({lastError:'连接超时，请稍后重试。'});
        settle();
      }
    }
  }
  function settle(){
    update();
    if(settingsChanged||operation||!active||document.hidden||M.blocksSyncUpdate)return;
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
  function reconnect(){
    if(available())retryTimer=setTimeout(()=>{
      retryTimer=null;
      void connect();
    },CloudSync.reconnectDelay(attempt++));
  }
  async function connect(){
    if(!available()||authFailed||stream||retryTimer)return;
    const controller=new AbortController();
    const {signal}=controller;
    stream=controller;
    let openedAt;
    let timeout=setTimeout(()=>controller.abort(),12000);
    try{
      const url=await createClient().eventSourceUrl({signal});
      if(signal.aborted||!available())return;
      // EventSource hides HTTP status. Read the ticketed stream with fetch so
      // an authorization failure can stop retries at either stage.
      const response=await fetch(url,{signal,headers:{Accept:'text/event-stream'},
        cache:'no-store',credentials:'omit',redirect:'error'});
      if(!response.ok)throw Object.assign(new Error(),{httpStatus:response.status});
      if(signal.aborted||!response.headers.get('Content-Type')?.startsWith('text/event-stream'))return;
      const reader=response.body.getReader(),decoder=new TextDecoder();
      const parser=CloudSync.createEventParser({onEvent(event){
        if(event.type!=='plan_updated'||signal.aborted)return;
        let rev;
        try{({rev}=JSON.parse(event.data));}catch{return;}
        attempt=0;
        if(typeof rev==='string'&&rev!==state.remoteRev)schedule(100,true);
      }});
      opened=true;
      openedAt=Date.now();
      schedule(0,true);
      while(!signal.aborted){
        clearTimeout(timeout);
        timeout=setTimeout(()=>controller.abort(),45000);
        const {done,value}=await reader.read();
        if(done)break;
        parser.push(decoder.decode(value,{stream:true}));
      }
    }catch(error){
      if(!signal.aborted)checkAuthorization(error.httpStatus);
    }finally{
      clearTimeout(timeout);
      controller.abort();
      if(stream===controller){
        stream=null;
        opened=false;
        if(Date.now()-openedAt>=15000)attempt=0;
        if(!authFailed)reconnect();
      }
    }
  }
  function resume(){
    if(available()){
      // Give a new stream a short head start so the first pull also covers
      // its registration window. The check still runs if the stream is slow.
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
  function start(){
    // The plan is saved before its dirty bit. A reload after a partial save can
    // recover the pending edit by comparing the plan with the last synced base.
    if(state.enabled&&!M.locked){
      const dirty=!DesktopSync.same(M.data,state.syncBase??P.initial());
      if(dirty!==state.dirty)save({dirty});
    }
    window.addEventListener('online',resume);
    window.addEventListener('offline',pause);
    window.addEventListener('pageshow',()=>{active=true;resume();});
    window.addEventListener('pagehide',()=>{active=false;pause();});
    window.addEventListener('storage',event=>{
      if(event.key!==key&&event.key!==null)return;
      let current;
      try{current=JSON.parse(event.newValue);}catch{}
      if(['enabled','serverUrl','token'].every(field=>(current??defaults)[field]===state[field]))return;
      settingsChanged=true;
      operation?.abort();
      operation=null;
      pending=null;
      if(dialog.open)dialog.close();
      pause();
    });
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)pause();
      else{active=true;resume();}
    });
    resume();
  }
  const dialog=$('#cloudConflict');
  function showConflict(){
    if(settingsChanged||!state.enabled||!state.conflict||M.blocksSyncUpdate||dialog.open)return;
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
        const response=await fetch((state.serverUrl||location.origin)+'/api/plan',{
          method:'PUT',signal,cache:'no-store',credentials:'omit',redirect:'error',
          headers:{Authorization:'Bearer '+state.token,'Content-Type':'application/json',
            ...(match===null?{'If-None-Match':'*'}:{'If-Match':match})},
          body:JSON.stringify(draft)
        });
        if(signal.aborted)return;
        const rev=response.headers.get('ETag');
        const validRev=/^"[\x21\x23-\x7e]+"$/.test(rev||'');
        if(response.status===404||(response.status===409&&validRev)){
          save({conflict:{code:conflict.code,rev:response.status===404?null:rev}});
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
          record(result);
          showResolutionError('请更新 Meridian 后再采用这份云端日程。');
        }else{
          checkAuthorization(result.httpStatus);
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

  M.sync={start,configure,localChange,settle,showConflict,
    retry(){authFailed=false;attempt=0;resume();},
    get settings(){return {enabled:state.enabled,serverUrl:state.serverUrl||location.origin,token:state.token};},
    get status(){
      if(storageError)return {kind:'error',text:storageError};
      if(settingsChanged)return {kind:'error',text:'另一窗口已修改云同步设置，请重新载入此页面。'};
      if(!state.enabled)return {kind:'off',text:'云同步未启用'};
      if(M.locked)return {kind:'error',text:'手机日程读取失败，请恢复备份后再同步。'};
      if(state.conflict)return {kind:'conflict',text:'冲突待处理'};
      if(navigator.onLine===false)return {kind:'offline',text:state.dirty?'离线待同步':'当前离线'};
      if(authFailed)return {kind:'error',text:'同步密钥未通过验证，请检查后重试。'};
      if(operation)return {kind:'working',text:'同步中…'};
      if(state.lastError)return {kind:'error',text:state.lastError};
      if(pending)return {kind:'pending',text:'云端有更新，关闭当前编辑后应用。'};
      if(state.dirty||!state.lastSyncedAt)return {kind:'pending',text:'待同步'};
      return {kind:'ready',text:'已同步 · '+new Date(state.lastSyncedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})};
    }
  };
})(Mobile,Planner);
