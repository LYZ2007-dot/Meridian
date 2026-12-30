'use strict';
const $ = (s,root=document) => root.querySelector(s);
const $$ = (s,root=document) => [...root.querySelectorAll(s)];
const icon = (name,size=18) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">${ICONS[name]}</svg>`;
for(const el of $$('[data-i]')) el.innerHTML=icon(el.dataset.i);
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const {dateKey,dateObj,shift,monday,validDate,time,minute,stamp,nowKey,blank,blankMarker,toPoint,offset,duration,scheduled,unscheduled,missed,validate,layout,placeBlocks,conflicts,initial}=Planner;
const {START_MINUTE,columnDate,columnPoint,columnOffset,columnLabel,scrollMinute}=Planner;
const {outcome,itemOutcome,effectiveOutcome,itemMarked,isExtendable,withOutcome,setTaskOutcome,setOccurrenceOutcome,deadlineAt,deadlineState,doneStyle,markerColors,DEFAULT_MARKER_COLOR}=Planner;
const isSlashDone=()=>doneStyle(data)==='slash';
const marks={unmarked:'未标记',done:'已完成',incomplete:'没完成'};
const markIcons={unmarked:'Circle',done:'Check',incomplete:'X'};
const dayNames=['日','一','二','三','四','五','六'];
const OVERDUE=-2;
const groupAt=id=>data.groups.find(g=>g.id===id);
const toneOf=t=>t.items?t.items.length?toneOf(byId(t.items[0].taskId)):8:groupAt(t.color).tone;
const pretty = s => Number(s.slice(5,7))+'月'+Number(s.slice(8,10))+'日';
const clock = s => s.slice(11);
const hours = t => clock(t.start)+'–'+(t.end.slice(0,10)===t.start.slice(0,10)?'':pretty(t.end)+' ')+clock(t.end);
const rangeText = t => t.start ? pretty(t.start)+' '+hours(t):'待安排';
function deadlineText(t){
  if(!t.deadline)return '';
  return '截止 '+t.deadline.slice(0,4)+'年'+pretty(t.deadline)+(clock(t.deadline)?' '+clock(t.deadline):'');
}
function deadlineNote(t){
  if(!t.deadline)return '';
  const value=t.deadline, state=deadlineState(t);
  const date=(value.slice(0,4)===dateKey().slice(0,4)?'':value.slice(0,4)+'/')+(+value.slice(5,7))+'/'+(+value.slice(8,10));
  const day=state==='today'?'今天':state==='tomorrow'?'明天':date;
  return `<time class="deadline-note ${state}" datetime="${value}" title="${deadlineText(t)}">${day}${clock(value)?' '+clock(value):''} ${state==='late'?'已逾期':'截止'}</time>`;
}
const detail = (t,slot=slotFor(t)) => [t.title,slotText(slot),deadlineText(t),t.location,t.notes].filter(Boolean).join('\n');
const byId = id => data.tasks.find(t=>t.id===id);
const markerById = id => (data.markers||[]).find(m=>m.id===id);
const markerText = m => m.at.slice(0,4)+'年'+pretty(m.at)+' '+clock(m.at);
const mobile = matchMedia('(max-width: 760px)');
const storeKey='shiyu.planner.v1';
const incompatibleNotice='当前存储包含新版字段，请先升级或手工备份后再处理。';
let nativeStore, readFailed=false, incompatibleDisk=false, raw=null, data, lastSaved='', saveFailure='';
let undoLog=[], weekDay=columnDate(), dayCount=mobile.matches?3:7, days=[], calendarMonth, showOlder=false;
let openGroup=-1, folded=new Set(), toastTimer, drag=null, prevToday=columnDate(), currentMin=nowKey();
const scrollArea=$('#scroll'), grid=$('#grid'), sidebar=$('#sidebar'), editor=$('#editor'), library=$('#library');
if(window.__SHIYU_DESKTOP__){
  const controls=$('#windowControls'), maximize=$('[data-window="maximize"]');
  document.documentElement.classList.add('desktop');
  controls.hidden=false;
  for(const btn of $$('[data-window]'))btn.onclick=()=>window.chrome.webview.postMessage(btn.dataset.window);
  window.chrome.webview.addEventListener('message',({data:state})=>{
    if(state?.planChanged){syncDesktop();if(!state.cloudEcho)scheduleCloud(160);return;}
    if(state?.aiReply||state?.uiReply){DesktopAI.receive(state);return;}
    if(cloudMessage(state))return;
    if(typeof state?.maximized!=='boolean')return;
    controls.classList.toggle('maximized',state.maximized);
    maximize.title=state.maximized?'还原':'最大化';
    maximize.setAttribute('aria-label',maximize.title);
  });
}
try {
  if(window.__SHIYU_DESKTOP__) nativeStore=window.chrome.webview.hostObjects.sync.planStore;
  raw=nativeStore?nativeStore.Read():localStorage.getItem(storeKey);
  if(raw)data=DesktopSync.parse(raw);
} catch(e) {
  readFailed=true;
  incompatibleDisk=e instanceof DesktopSync.Incompatible;
  saveFailure=incompatibleDisk?incompatibleNotice:'读取失败，已保护原数据。可从备份恢复。';
}
if(!data) data=initial();
// The host owns credentials. Only forward CAS headers and the plan body
// from CloudSync's fetch adapter. No browser requests or persisted secrets.
let cloudState={enabled:false,authMode:'none'},cloudStatus='未开启',cloudConflict=null,cloudCopies=null;
let changingProfile=false,cloudRealtime=true;
function canSwitchProfile(){
  return !hasViewDraft()&&!changingProfile&&(!saveFailure||readFailed)&&!drag&&!editor.open&&!manager.open&&!$('#confirmBox').open&&
    !$('#quickForm input')?.value.trim()&&!cloudConflict&&!$('#cloudConflict')?.open;
}
function confirmOfflineCopy(text,username,digest){
  if(!canSwitchProfile()||overSync(text))return false;
  try{
    const offline=DesktopSync.parse(text);
    if(Planner.planBytes(offline)>Planner.MAX_SYNC_BYTES)return false;
    return window.confirm('将这台设备的离线日程复制到「'+username+'」？\n\n'+
      '离线日程包含 '+planCounts(offline)+'，摘要 '+digest+'。原文件会保留，开启同步后副本可能上传。');
  }catch{return false;}
}
function profileReady(notice){
  openSettings();
  $('#cloudSection').scrollIntoView({block:'center'});
  $('#cloudNotice').textContent=notice;
}
const loginPrompt=()=>cloudState.authMode==='account'?'请重新登录':'密钥无效';
let cloudId=0,cloudEpoch=0,cloudTimer,cloudBusy=false,cloudPending=false;
const cloudReplies=new Map();
function cloudCall(action,options={}){
  return new Promise((resolve,reject)=>{
    const id=++cloudId;
    const timer=setTimeout(()=>{
      cloudReplies.delete(id);
      reject(Error('同步请求超时'));
    },20000);
    cloudReplies.set(id,{resolve,reject,timer});
    window.chrome.webview.postMessage('cloud:'+JSON.stringify({id,action,...options}));
  });
}
function cloudMessage(state){
  if(state?.cloudReply){
    const pending=cloudReplies.get(state.cloudReply);
    clearTimeout(pending?.timer);
    cloudReplies.delete(state.cloudReply);
    if(state.error)pending?.reject(Error('同步请求失败'));
    else pending?.resolve(state.value);
  }else if(state?.cloudState){
    cloudEpoch++;
    cloudCopies=null;
    cloudState=state.cloudState;
    cloudState.authFailed=cloudState.needsLogin;
    cloudRealtime=true;
    cloudConflict=null;
    $('#cloudConflict')?.close();
    clearTimeout(cloudTimer);
    showCloudStatus(cloudState.lastError==='InvalidState'?'配置读取失败':
      cloudState.needsLogin?loginPrompt():cloudState.enabled?'同步中':'未开启',true);
    scheduleCloud(0);
  }else if(state?.cloudUnauthorized){
    cloudEpoch++;
    cloudCopies=null;
    cloudState.authFailed=cloudState.needsLogin=true;
    if(cloudState.authMode==='account')cloudState.enabled=cloudState.hasToken=false;
    clearTimeout(cloudTimer);
    clearTimeout(cloudPromptTimer);
    $('#cloudConflict')?.close();
    showCloudStatus(state.saved===false?'授权已失效，未能保存停用状态':loginPrompt(),true);
  }else if(typeof state?.cloudRealtime==='boolean'){
    cloudRealtime=state.cloudRealtime;
    showCloudStatus(cloudStatus);
  }else if(state?.cloudChanging){
    changingProfile=true;
    cloudCopies=null;
    disposeViews();
    cloudEpoch++;
    clearTimeout(cloudTimer);
    clearTimeout(desktopTimer);
    clearTimeout(cloudPromptTimer);
    undoLog=[];
    cloudConflict=null;
    document.body.inert=true;
  }else if(state?.cloudWake)scheduleCloud(0);
  else return false;
  return true;
}
function scheduleCloud(ms){
  if(changingProfile||!cloudState.enabled||cloudState.needsLogin||cloudState.authFailed||cloudConflict)return;
  clearTimeout(cloudTimer);
  // WebView timers may still be throttled just after restoring the window.
  if(ms===0)void syncCloud();
  else cloudTimer=setTimeout(()=>syncCloud(),ms);
}
async function cloudRequest(snapshot,{body,headers={}}){
  const {generation,profileEpoch,revision}=snapshot;
  const response=await cloudCall('plan',{generation,profileEpoch,revision,body,match:headers['If-Match'],none:headers['If-None-Match']});
  if(response.stale){snapshot.stale=true;return {status:0};}
  return {status:response.status,headers:{get:()=>response.rev},text:async()=>response.text};
}
async function chooseCloud(snapshot,choice,conflict){
  if(snapshot.revision!==conflict.revision)return null;
  const mine=choice==='local';
  const local=mine?(snapshot.local===''?initial():DesktopSync.parse(snapshot.local)):null;
  const tooLarge={code:'HTTP',httpStatus:413};
  if(mine&&(overSync(snapshot.local)||Planner.planBytes(local)>Planner.MAX_SYNC_BYTES))return tooLarge;
  // An explicit overwrite applies to exactly the version the user saw.
  // A newer edit on either side must go through conflict detection again.
  const response=await cloudRequest(snapshot,mine?{
    body:Planner.serialize(local),
    headers:conflict.remoteRev?{'If-Match':conflict.remoteRev}:{'If-None-Match':'*'}
  }:{});
  if([409,404].includes(response.status))return null;
  if(response.status!==200)return {code:'HTTP',httpStatus:response.status};
  const rev=response.headers.get('ETag');
  if(!/^"[\x21\x23-\x7e]+"$/.test(rev||''))return {code:'InvalidResponse'};
  if(!mine&&rev!==conflict.remoteRev)return null;
  const text=mine?'':await response.text();
  if(overSync(text))return tooLarge;
  const plan=mine?local:DesktopSync.parse(text);
  return Planner.planBytes(plan)>Planner.MAX_SYNC_BYTES?tooLarge:{ok:true,rev,plan};
}
// A failed merge can exceed the limit even when each input is individually
// usable. Keep the validated inputs only in this profile's live WebView.
function separateCopies(result){
  if(!result.local||!result.remote||!result.remoteRev||!result.remoteText)return null;
  try{
    const local=Planner.serialize(result.local),remote=Planner.serialize(DesktopSync.parse(result.remoteText));
    return overSync(local)||overSync(remote)?null:{local,remote};
  }catch{return null;}
}
async function syncCloud(choice){
  if(changingProfile||cloudState.needsLogin||cloudState.authFailed||!cloudState.enabled)return;
  if(cloudBusy){cloudPending=true;return;}
  clearTimeout(cloudTimer);
  cloudBusy=true;
  const epoch=cloudEpoch,conflict=cloudConflict;
  cloudConflict=null;
  showCloudStatus('同步中');
  let readingSnapshot=true;
  try{
    const snapshot=await cloudCall('snapshot');
    readingSnapshot=false;
    if(epoch!==cloudEpoch||!snapshot)return;
    const {generation,revision,local,baseline,remoteRev}=snapshot;
    const client=CloudSync.createClient({token:'native',fetchImpl:(_,options)=>cloudRequest(snapshot,options)});
    let result;
    try{
      result=choice?await chooseCloud(snapshot,choice,conflict):await client.sync({
        base:baseline?DesktopSync.parse(baseline):null,baseRev:remoteRev,local:local?DesktopSync.parse(local):initial()
      });
    }catch(e){
      if(!(e instanceof SyntaxError||e instanceof DesktopSync.Incompatible))throw e;
      result={code:e instanceof SyntaxError?'InvalidResponse':'Incompatible'};
    }
    if(epoch!==cloudEpoch)return;
    if(!result||snapshot.stale){cloudPending=true;return;}
    if([401,403].includes(result.httpStatus))return; // The native host posts cloudUnauthorized.
    const error=result.ok?null:['Conflict','Incompatible','InvalidState'].includes(result.code)?result.code:
      result.code==='InvalidResponse'?'InvalidState':result.httpStatus===413?'TooLarge':'Offline';
    const reply=await cloudCall('finish',{result:{generation,profileEpoch:snapshot.profileEpoch,revision,error,rev:result.rev,
      plan:result.ok&&result.rev?Planner.serialize(result.plan):null}});
    if(epoch!==cloudEpoch)return;
    if(!reply.saved){cloudPending=true;return;}
    if(error==='TooLarge')cloudCopies=separateCopies(result);
    else if(error!=='Offline')cloudCopies=null;
    if(!error){
      cloudState.lastSyncedAt=new Date().toISOString();
      showCloudStatus(cloudState.authFailed?loginPrompt():'已同步');
      syncDesktop();
    }else if(error==='Conflict'||error==='Incompatible'){
      cloudConflict={code:reply.error,revision:reply.revision,remoteRev:result.remoteRev};
      showCloudStatus(error==='Conflict'?'有冲突需处理':'版本不兼容');
      promptCloudConflict();
    }else{
      showCloudStatus(({TooLarge:cloudCopies?'合并后超过 2 MiB':'日程超过 2 MiB',InvalidState:result.code==='InvalidResponse'?'日程或服务器响应无效':'同步基准异常'})[error]||'离线待同步');
      if(error==='Offline')scheduleCloud(10000);
    }
  }catch{
    if(epoch===cloudEpoch){
      showCloudStatus(readingSnapshot?'同步基准读取失败':'离线待同步');
      scheduleCloud(10000);
    }
  }finally{
    cloudBusy=false;
    if(cloudPending){cloudPending=false;scheduleCloud(100);}
  }
}
function saveState() {
  const el=$('#saveInfo');
  el.classList.toggle('danger',!!saveFailure);
  el.innerHTML=icon(saveFailure?'TriangleAlert':'CircleCheck',15)+(readFailed?'读取失败 · 查看原因':saveFailure?'未保存 · 查看原因':'已保存在本机');
  el.title=saveFailure||'设置与数据备份';
  $('#viewSave').innerHTML=el.innerHTML;
  $('#viewSave').title=el.title;
  $('#viewSave').classList.toggle('danger',!!saveFailure);
}
function remember(snapshot,external=false){
  undoLog.push({snapshot,external});
  if(undoLog.length>40)undoLog.shift();
}
let desktopTimer;
function syncDesktop(){
  if(changingProfile)return;
  clearTimeout(desktopTimer);
  // Forms and a drag keep references to the plan they opened on. Commit
  // against that version if saved, or load the latest file after dismissal.
  const quick=$('#quickForm input');
  if(pendingWrite||hasViewDraft()||drag||editor.open||manager.open||$('#settings').open||$('#confirmBox').open||(quick?.value&&quick===document.activeElement)){
    desktopTimer=setTimeout(syncDesktop,250);
    return;
  }
  let text;
  try {
    text=nativeStore?nativeStore.Read():localStorage.getItem(storeKey);
    if(text===lastSaved&&!readFailed)return;
    if(!text)throw Error();
    const next=DesktopSync.parse(text);
    if(quick?.value&&!next.groups.some(g=>g.id===openGroup)){
      desktopTimer=setTimeout(syncDesktop,500);
      return;
    }
    const changed=!DesktopSync.same(data,next);
    if(readFailed)undoLog=[];
    else if(changed)remember(data,true);
    lastSaved=text;readFailed=incompatibleDisk=false;saveFailure='';saveState();
    if(!changed)return;
    data=next;
  }catch(e){
    if(typeof text==='string')lastSaved=text;
    readFailed=true;
    incompatibleDisk=e instanceof DesktopSync.Incompatible;
    saveFailure=incompatibleDisk?incompatibleNotice:'无法读取更新，已保留窗口中的日程。请检查文件或从备份恢复。';
    saveState();
    return;
  }
  render();
  toast('已同步其他应用的更改',!!undoLog.length);
}
const concurrentNotice='其他窗口已写入日程，请先复制草稿，刷新核对后再合并。';
let pendingWrite=false,insideWrite=false,releaseWrite,preparingWrite=false,writeChannel;
// Reserve an uncontended lock for the next click or keypress only.
// A waiting writer asks the current window to release it, without exchanging
// any plan data. Visibility loss and a short timeout also end the reservation.
if(!nativeStore&&navigator.locks?.request&&window.BroadcastChannel){
  try{
    writeChannel=new BroadcastChannel(storeKey+'.release');
    writeChannel.onmessage=()=>releaseWrite?.();
  }catch{}
}
function prepareWrite(){
  if(nativeStore||!navigator.locks?.request||preparingWrite||pendingWrite||document.hidden)return;
  preparingWrite=true;
  navigator.locks.request(storeKey,{mode:'exclusive',ifAvailable:true},lock=>{
    if(!lock||pendingWrite||document.hidden)return;
    return new Promise(resolve=>{
      releaseWrite=(afterCommit=false)=>{
        clearTimeout(timer);releaseWrite=null;resolve(afterCommit);
      };
      const timer=setTimeout(releaseWrite,writeChannel?5000:400);
    });
  }).catch(()=>{}).then(afterCommit=>{
    preparingWrite=false;
    // Give queued writers priority before trying a fresh reservation.
    if(afterCommit)prepareWrite();
  });
}
for(const event of ['pointerover','pointerdown','keydown','beforeinput','focusin'])
  document.addEventListener(event,prepareWrite,true);
window.addEventListener('pagehide',()=>releaseWrite?.());
window.addEventListener('focus',prepareWrite);
document.addEventListener('visibilitychange',()=>{if(document.hidden)releaseWrite?.();});
// Older browsers can serialize a synchronous localStorage commit in an
// IndexedDB readwrite transaction. The store never contains any plan data.
function fallbackWrite(action){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(storeKey+'.mutex',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('mutex');
    request.onerror=()=>reject(Error());
    request.onblocked=()=>{request.onsuccess=()=>request.result.close();reject(Error());};
    request.onsuccess=()=>{
      const db=request.result;
      try{
        const tx=db.transaction('mutex','readwrite');
        tx.onabort=()=>reject(Error());
        tx.objectStore('mutex').get(0).onsuccess=()=>{
          try{resolve(action());}catch(e){reject(e);}
        };
      }catch(e){reject(e);}
      finally{db.close();}
    };
  });
}
function withPlanWrite(action){
  // The native host already provides atomic CAS. Keep native UI callbacks
  // synchronous, including the session editor's save-and-continue action.
  if(nativeStore||insideWrite)return action();
  if(pendingWrite){viewError('上一项修改正在保存，请稍后再试。');return false;}
  const run=()=>{
    insideWrite=true;
    try{return action();}
    finally{insideWrite=false;}
  };
  if(releaseWrite){
    try{return run();}
    finally{releaseWrite?.(true);}
  }
  pendingWrite=true;
  const write=async()=>{
    try{
      if(!navigator.locks?.request)return await fallbackWrite(run);
      const acquired=navigator.locks.request(storeKey,{mode:'exclusive'},run);
      writeChannel?.postMessage('release');
      return await acquired;
    }catch{
      saveFailure='无法安全锁定浏览器存储，请先复制草稿，刷新后重试。';
      saveState();viewError(saveFailure);
      return false;
    }finally{pendingWrite=false;prepareWrite();}
  };
  return write();
}
const browserStore={
  Read:()=>localStorage.getItem(storeKey),
  CompareWrite(expected,text){
    if(!insideWrite||this.Read()!==expected)throw new DesktopSync.Conflict(concurrentNotice);
    localStorage.setItem(storeKey,text);
    if(this.Read()!==text)throw new DesktopSync.Conflict(concurrentNotice);
    return true;
  }
};
function guardedStore(replace,check){
  const store=nativeStore||browserStore;
  if(nativeStore&&!replace&&!check)return store;
  function read(){
    const text=store.Read();
    // Corrupt JSON is recoverable by explicit import. Unknown fields are not.
    if(replace&&text){
      try{DesktopSync.parse(text);}
      catch(e){if(e instanceof DesktopSync.Incompatible)throw e;}
    }
    check?.(text);
    return text;
  }
  return {Read:read,CompareWrite(expected,text){
    // Recheck the user's approval on the exact version used by every CAS,
    // even if the shared commit loop rebases on another external revision.
    if(read()!==expected){
      if(!nativeStore&&!navigator.locks?.request)throw new DesktopSync.Conflict(concurrentNotice);
      return false;
    }
    return store.CompareWrite(expected,text);
  }};
}
function save(next=data,replace=false,check) {
  try {
    if(incompatibleDisk)throw new DesktopSync.Incompatible();
    if(readFailed&&!replace)throw Error();
    const result=DesktopSync.commit(guardedStore(replace,check),lastSaved,next,replace,{syncEnabled:cloudState.enabled});
    lastSaved=result.text;
    readFailed=false;saveFailure='';saveState();
    return result;
  } catch(e) {
    const conflict=e instanceof DesktopSync.Conflict;
    if(conflict)syncDesktop();
    else if(e instanceof DesktopSync.TooLarge)saveFailure=e.bytes+' 字节。'+e.message;
    else if(e instanceof DesktopSync.Incompatible){
      readFailed=incompatibleDisk=true;
      saveFailure=incompatibleNotice;
    }
    else if(nativeStore&&Planner.planBytes(next)>Planner.MAX_SYNC_BYTES){
      saveFailure=Planner.planBytes(next)+' 字节，超过同步上限。请精简或关闭同步后重试。';
      cloudCall('status').then(state=>{cloudState=state;showCloudStatus(cloudStatus,true);}).catch(()=>{});
    }
    else if(!readFailed)saveFailure='本机保存失败，请检查磁盘空间或存储权限后重试。';
    saveState();
    const message=conflict?e.message:saveFailure;
    if(editor.open||manager.open){
      const box=confirmAction('本次修改尚未保存',message+' 草稿仍在，可以返回编辑或复制内容。','放弃草稿并刷新',()=>{
        editor.close();manager.close();syncDesktop();
      });
      $('.secondary',box).textContent='返回编辑';
    }else viewError(message);
    return null;
  }
}
function change(newData, message, undoable=true, replace=false, check) {
  try { newData=validate(newData); } catch(e){ toast(e.message);return false; }
  return withPlanWrite(()=>commitChange(newData,message,undoable,replace,check));
}
function commitChange(newData,message,undoable,replace,check){
  const saved=save(newData,replace,check);
  if(!saved)return false;
  const disk=saved?.disk;
  if(undoable) {
    // Local undo must restore the external edits we merged, never the stale
    // pre-edit snapshot. An external batch has its own, confirmed undo step.
    if(disk&&!DesktopSync.same(data,disk))remember(data,true);
    if(!disk||!DesktopSync.same(disk,saved.next))remember(disk||data);
  }else{
    if(disk&&!DesktopSync.same(newData,saved.next))undoLog.at(-1).external=true;
    else undoLog.pop();
  }
  data=saved.next;
  if($('#settings').open)$('#planCapacity').innerHTML=capacity();
  // Saving another preference can merge an external calendar even while
  // syncDesktop is deferred. Retire its old row indices without discarding drafts.
  if(disk&&$('#settings').open&&!DesktopSync.same(newData.academicCalendar,data.academicCalendar)){
    $('#academicEnabled').checked=AcademicWeeks.resolveCalendar(data).enabled;
    $('#academicSummary').textContent='校历已更新';
    $('#academicList').textContent='其他应用已修改校历，请重新打开设置查看。';
  }
  render();
  if(saved&&message) toast(message,undoable);
  return true;
}
function updateTask(t,msg) {
  const tasks=byId(t.id)?data.tasks.map(item=>item.id===t.id?t:item):[t,...data.tasks];
  return change({...data,tasks},msg);
}
async function updateFromButton(id,mark,next,message,slotId=null){
  const oldControl=document.activeElement;
  const keyboard=oldControl?.matches(':focus-visible') && oldControl.dataset[mark]===id && (oldControl.dataset.slot||null)===slotId;
  const oldDay=oldControl?.closest('[data-day]')?.dataset.day;
  const oldGroup=oldControl?.closest('.group')?.querySelector('[data-fold]')?.dataset.fold;
  if(!await (next.tasks?change(next,message):updateTask(next,message)))return false;
  if(keyboard){
    const root=library.open?library:oldDay?$('.column[data-day="'+oldDay+'"]'):$('[data-group="'+oldGroup+'"]');
    const sel='[data-'+mark+'="'+id+'"]'+(slotId?'[data-slot="'+slotId+'"]':'');
    $(sel,root||document)?.focus({preventScroll:true});
  }
  return true;
}
async function toggleDone(id,mark='done',slotId=null,scope='occurrence') {
  const t=byId(id);
  if(!t)return;
  if(scope==='task'){
    const current=outcome(t);
    const next=current===mark?'unmarked':mark;
    const nextPlan=setTaskOutcome(data,id,next);
    const linked=Planner.hasLinkedSessions(t,sessionsFor(t));
    const msg=next==='unmarked'?'已清除完成标记':linked?'整项已标记为「'+marks[next]+'」':'已标记为「'+marks[next]+'」';
    if(!await updateFromButton(id,mark,nextPlan,msg,null))return;
    if(next!=='unmarked')$$('.event[data-id="'+id+'"],[data-member="'+id+'"]').forEach(el=>el.classList.add('just-marked'));
    return;
  }
  const s=slotId?sessionById(slotId):null;
  const current=effectiveOutcome(t,s);
  const next=current===mark?'unmarked':mark;
  const nextPlan=setOccurrenceOutcome(data,s,id,next);
  const ordinary=Planner.isOrdinarySingle(t,sessionsFor(t));
  const msg=next==='unmarked'?(ordinary?'已清除完成标记':'已清除本次安排标记')
    :!ordinary?'已标记本次安排为「'+marks[next]+'」':'已标记为「'+marks[next]+'」';
  if(!await updateFromButton(id,mark,nextPlan,msg,s?.id||null))return;
  if(next!=='unmarked'){
    const sel=s&&!ordinary?'[data-session="'+s.id+'"][data-member="'+id+'"],[data-session="'+s.id+'"] [data-member="'+id+'"]'
      :'.event[data-id="'+id+'"],[data-member="'+id+'"]';
    $$(sel).forEach(el=>el.classList.add('just-marked'));
  }
}
function undo(){
  const entry=undoLog.at(-1);
  if(!entry)return;
  const apply=()=>change(entry.snapshot,'已撤销',false);
  if(entry.external)confirmAction('撤销外部更新？','这将撤回上次同步收到的全部更改。','撤销这次同步',apply);
  else apply();
}
function toast(msg,allowUndo=false,timeout=3200){
  clearTimeout(toastTimer);
  const box=$('#toast');box.hidden=false;
  box.innerHTML=esc(msg)+(allowUndo?'<button>撤销</button>':'');
  if(allowUndo) $('button',box).onclick=undo;
  toastTimer=setTimeout(()=>box.hidden=true,timeout);
}
function check(t,s=null){
  const done=effectiveOutcome(t,s)==='done';
  const occ=!!s&&!Planner.isOrdinarySingle(t,sessionsFor(t));
  const label=done?(occ?'清除本次完成标记':'清除完成标记'):(occ?'本次标为已完成':'标为已完成');
  return `<button class="task-check" data-done="${t.id}"${s?` data-slot="${s.id}"`:''} title="${label}" aria-pressed="${done}" aria-label="${esc(label+' '+t.title)}">${icon('Check',15)}</button>`;
}
function highlightFrame(t,inList=false){
  if(!t.starred)return '';
  const frame='<svg class="highlight-frame" aria-hidden="true"><rect/></svg>';
  return inList?'<span class="frame-area">'+frame+'</span>':frame;
}
function markControls(t,s=null){
  const incomplete=effectiveOutcome(t,s)==='incomplete';
  const occ=!!s&&!Planner.isOrdinarySingle(t,sessionsFor(t));
  const label=incomplete?(occ?'清除本次没完成标记':'清除没完成标记'):(occ?'本次标为没完成':'标为没完成');
  return `<div class="mark-controls" role="group" aria-label="完成情况">
    ${check(t,s)}
    <button class="task-cross" data-incomplete="${t.id}"${s?` data-slot="${s.id}"`:''} title="${label}" aria-pressed="${incomplete}" aria-label="${esc(label+' '+t.title)}">${icon('X',15)}</button>
  </div>`;
}
function stampHtml(t,item=null){
  const mark=itemOutcome(t,item);
  if(mark==='done'){
    if(isSlashDone())return '<span class="outcome-stamp done-stamp" aria-hidden="true"></span>';
    return '<svg class="outcome-stamp done-stamp" viewBox="0 0 80 64" aria-hidden="true"><path d="M10 34L31 54L70 10" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  if(mark==='incomplete')return '<svg class="outcome-stamp incomplete-stamp" viewBox="0 0 80 64" aria-hidden="true"><path d="M14 7L66 57M66 7L14 57" fill="none" stroke="currentColor" stroke-linecap="round"/></svg>';
  return '';
}
function taskRow(t,isOld,now,slot){
  const continuing=canContinue(t);
  const waiting=continuing&&(slot.end<=now||itemMarked(t,slot));
  const desc=waiting&&!isOld?'待续 · '+(previousProgress(t,now)||slotText(slot)):slot?slotText(slot):t.location;
  const glyph=!slot?'MapPin':isOld?'History':slot.day&&!continuing?'CalendarDays':slot.items?'ListChecks':'Clock3';
  const unplanned=slot?'':'<span class="unplanned-label">未安排</span>';
  const hint=continuing?'\n拖到时间表续排，保留原安排':'';
  return `<div class="task-row c${toneOf(t)} ${slot?'planned':'unplanned'} ${outcome(t)}" role="button" tabindex="0" data-id="${t.id}" title="${esc((t.starred?'重点 · ':'')+detail(t,slot)+hint)}">
    ${highlightFrame(t,true)}
    ${check(t)}
    <span class="task-text"><b>${esc(t.title)}</b>${desc?`<small>${icon(glyph,12)}<span>${esc(desc)}</span></small>`:''}
      ${t.deadline?`<span class="task-deadline">${unplanned}${deadlineNote(t)}</span>`:''}</span>
    ${t.deadline?'':unplanned}
    <span class="grip">${icon('GripVertical',17)}</span>
    <button class="small-edit" title="编辑事项" data-edit="${t.id}">${icon('Pencil',14)}</button>
  </div>`;
}
function groupHtml(k,tasks,now,slots){
  const old=k===OVERDUE, foldedUp=folded.has(k);
  const group=old?{name:'已过时间，待处理',tone:3,icon:'History'}:groupAt(k);
  const name=esc(group.name);
  return `<section class="group c${group.tone}" data-group="${k}">
    <div class="group-top">
      <button data-fold="${k}" aria-expanded="${!foldedUp}">
        <span class="group-icon">${icon(group.icon,17)}</span><b title="${name}">${name}</b><span class="n">${tasks.length}</span>
        ${icon(foldedUp?'ChevronRight':'ChevronDown',14)}
      </button>
      ${old?'':`<button class="icon-btn" data-quick="${k}" title="添加到${name}">${icon('Plus',17)}</button>`}
    </div>
    ${foldedUp?'':`<div class="stack">
    ${openGroup===k?`<form id="quickForm" class="quick"><input aria-label="添加${name}" maxlength="300" autocomplete="off" placeholder="写下事项，回车保存"><button type="submit" title="保存">${icon('CornerDownLeft',16)}</button></form>`:''}
    ${(old&&!showOlder?tasks.slice(0,2):tasks).map(t=>taskRow(t,old,now,slots.get(t))).join('')}
    ${old&&tasks.length>2?`<button id="moreOld">${showOlder?'收起较早的事项':'还有 '+(tasks.length-2)+' 条待处理，点击展开'}</button>`:''}
    ${!tasks.length&&openGroup!==k?`<button class="empty-add" data-quick="${k}">${icon('Plus',15)}添加待办</button>`:''}
    </div>`}
  </section>`;
}
function groupTasks(color,now,slots){
  const rank=t=>!slots.get(t)?0:(slots.get(t).end<=now||itemMarked(t,slots.get(t)))?2:1;
  return data.tasks.filter(t=>t.color===color&&outcome(t)==='unmarked').sort((a,b)=>{
    const category=rank(a)-rank(b);
    if(category)return category;
    const left=slots.get(a),right=slots.get(b);
    if(!left)return 0;
    return rank(a)===1?left.start.localeCompare(right.start):right.end.localeCompare(left.end);
  });
}
function renderSide(){
  const now=nowKey();
  const slots=new Map(data.tasks.map(t=>[t,slotFor(t,now)]));
  const past=t=>Planner.missedAt(t,now,slots.get(t));
  const old=data.showOverdue?data.tasks.filter(past).sort((a,b)=>past(b).localeCompare(past(a))):[];
  if(openGroup!==-1&&!groupAt(openGroup))openGroup=-1;
  $('#allNum').textContent=data.tasks.length;
  const oldInput=$('#quickForm input');
  const draft=oldInput?.value, typing=document.activeElement===oldInput;
  $('#inbox').innerHTML=(old.length?groupHtml(OVERDUE,old,now,slots):'')+data.groups.map(g=>groupHtml(g.id,groupTasks(g.id,now,slots),now,slots)).join('');
  if($('#moreOld'))$('#moreOld').onclick=()=>{showOlder=!showOlder;renderSide();};
  if(openGroup!==-1 && $('#quickForm')){
    const form=$('#quickForm'), field=$('input',form);
    if(draft) field.value=draft;
    form.onsubmit=e=>{e.preventDefault();finishQuick();};
    field.onkeydown=e=>{ if(e.key==='Escape'&&!e.isComposing) {openGroup=-1;renderSide();} };
    if(typing) field.focus({preventScroll:true});
  }
  $('#undo').disabled=!undoLog.length;
}
function finishQuick(after){
  const input=$('#quickForm input');
  const title=input?.value.trim();
  if(!title)return after?.();
  const group=openGroup;
  return withPlanWrite(()=>{
    if(!updateTask({...blank(),title,color:group},'已记入「'+groupAt(group).name+'」'))return;
    const current=$('#quickForm input');
    if(current&&openGroup===group&&current.value.trim()===title){current.value='';current.focus();}
    if(!current?.value.trim())after?.();
  });
}
function toggleQuick(k){
  finishQuick(()=>{
    openGroup=openGroup===k?-1:k;
    folded.delete(k);
    renderSide(); $('#quickForm input')?.focus();
  });
}
const titleLine=()=>Math.ceil(data.titleSize*1.25);
// Only move the secondary text. The card edges, deadlines and markers must stay on their real times.
function fitAroundDeadlines(card,note){
  const labels=$$('.deadline-caption,.marker-caption',card.parentElement).sort((a,b)=>a.offsetTop-b.offsetTop);
  if(!labels.length)return;
  const bottom=note?.style.visibility==='visible'?note.offsetTop+3:card.clientHeight-2;
  let shift=0;
  for(const row of $$('.event-time,.event-progress,.event-where',card)){
    if(!row.offsetHeight)continue;
    const top=card.offsetTop+row.offsetTop;
    for(const label of labels){
      if(label.offsetLeft>=card.offsetLeft+card.offsetWidth||label.offsetLeft+label.offsetWidth<=card.offsetLeft)continue;
      const y=label.offsetTop;
      if(top+shift<y+label.offsetHeight&&top+shift+row.offsetHeight>y){
        shift=y+label.offsetHeight+1-top;
      }
    }
    row.style.transform=shift?'translateY('+shift+'px)':'';
    row.style.visibility=shift&&row.offsetTop+shift+row.offsetHeight>bottom?'hidden':'';
  }
}
// The heading takes priority. Only show secondary lines that fit beneath it.
const titleObserver=new ResizeObserver(entries=>{
  for(const entry of entries){
    const card=entry.target.parentElement;
    if(!card?.isConnected||!entry.contentRect.height)continue;
    const room=parseFloat(card.style.height)-parseFloat(card.style.paddingTop)-entry.contentRect.height-3;
    const note=$('.deadline-note',card);
    const inset=note?18+parseFloat(getComputedStyle(note).bottom)-3:0;
    const rowHeight=card.classList.contains('brief-progress')?15:20;
    const priority=card.classList.contains('single-session')?rowHeight*($('.event-progress',card)?2:1):0;
    const reserve=note&&room>=inset+priority&&note.scrollWidth<=note.clientWidth;
    if(note)note.style.visibility=reserve?'visible':'hidden';
    const lines=Math.max(0,Math.floor((room-(reserve?inset:0))/rowHeight));
    card.dataset.lines=lines;
    fitAroundDeadlines(card,note);
  }
});
function timeGrid(){
  hidePeek();
  titleObserver.disconnect();
  const h=data.zoom;
  grid.style.setProperty('--hour',h+'px');
  grid.style.setProperty('--title-line',titleLine()+'px');
  const start=dayCount===7?monday(weekDay):weekDay;
  days=Array.from({length:dayCount},(_,i)=>shift(start,i));
  const first=days[0], last=days.at(-1);
  let text=first.slice(0,4)+'年'+Number(first.slice(5,7))+'月';
  if(first.slice(0,7)!==last.slice(0,7)) text+=' – '+(first.slice(0,4)!==last.slice(0,4)?last.slice(0,4)+'年':'')+Number(last.slice(5,7))+'月';
  const label=$('#dateLabel');
  label.innerHTML=`<span class="year">${text.slice(0,5)}</span><span class="month">${text.slice(5)}</span>`;
  label.classList.toggle('span-month',text.includes('–'));
  const thursday=shift(monday(first),3);
  const weekNum=1+Math.floor(Planner.daysBetween(monday(thursday.slice(0,4)+'-01-04'),thursday)/7);
  $('#weekIndex').textContent=dayCount===7?'W'+String(weekNum).padStart(2,'0'):'';
  const academic=AcademicWeeks.getAcademicWeek(first,data);
  const weekBadge=$('#academicWeek');
  if(academic){
    weekBadge.hidden=false;
    weekBadge.textContent=academic.label;
    weekBadge.title=academic.tooltip;
    weekBadge.dataset.kind=academic.type;
    weekBadge.setAttribute('aria-label',academic.tooltip+'，点击管理校历');
  }else{
    weekBadge.hidden=true;
    weekBadge.textContent='';
    weekBadge.title='';
    delete weekBadge.dataset.kind;
  }
  $('#calendar').style.setProperty('--days',dayCount);
  for(const b of $$('#views button')) {
    b.classList.toggle('active',+b.dataset.count===dayCount);
    b.setAttribute('aria-pressed',+b.dataset.count===dayCount);
  }
  const today=columnDate();
  const dayMarks=days.map(day=>Festivals.forDate(day));
  const head=$('#weekhead');
  head.classList.toggle('has-cal-marks',dayMarks.some(m=>m.items.length));
  head.innerHTML=`<div class="time-title" title="按当地时间显示">${icon('Clock3',16)}</div>`+days.map((day,i)=>{
    const marks=dayMarks[i];
    const badges=marks.items.length?`<span class="cal-marks">${marks.items.map(item=>
      `<span class="cal-mark is-${item.kind}" data-kind="${item.kind}">${esc(item.name)}</span>`).join('')}</span>`:'';
    const tip='查看'+pretty(day)+(marks.title?' · '+marks.title:'');
    return `<button class="date-head ${day===today?'is-today':''}${marks.items.length?' has-marks':''}" data-jump="${day}" title="${esc(tip)}"><span class="date-head-inner"><span class="date-head-main"><span>周${dayNames[dateObj(day).getDay()]}</span><b>${Number(day.slice(8))}</b></span>${badges}</span></button>`;
  }).join('');
  const side=`<div class="times">${Array.from({length:25},(_,i)=>{
    const y=i*60, night=y+START_MINUTE>=1440;
    return `<span style="top:${i*h}px" class="${night?'night':''}">${columnLabel(y)}${y+START_MINUTE===1440?'<small>次日</small>':''}</span>`;
  }).join('')}</div>`;
  renderDayLists();
  const calendarItems=Planner.scheduledBlocks(data);
  grid.innerHTML=side+days.map(day=>{
    const blocks=layout(calendarItems,day);
    const placed=placeBlocks(blocks,{scale:h/60,minHeight:titleLine()+6,compactHeight:14,inset:2,gap:1});
    return `<div class="column ${day===today?'is-today':''}" data-day="${day}">${placed.map(b=>eventHtml(b,day)).join('')}${conflicts(blocks).map(r=>
      `<div class="overlap" style="top:${r.start*h/60}px;height:${(r.end-r.start)*h/60}px" title="时间重叠 ${columnLabel(r.start)}–${columnLabel(r.end)}"></div>`).join('')}${deadlineLines(day,blocks)}</div>`;
  }).join('');
  for(const name of $$('.event-name',grid))titleObserver.observe(name);
  alignDayColumns();
  showNow();
}
// Deadline and time-marker ink never reserve a time slot or change the layout of meetings.
function deadlineLines(day,blocks){
  const start=columnPoint(day,0),end=columnPoint(day,1440);
  const scale=data.zoom/60,limit=1440*scale;
  const dueGroups=new Map();
  for(const task of data.tasks){
    const at=deadlineAt(task.deadline);
    if(!at||at<start||at>=end||outcome(task)!=='unmarked')continue;
    if(!dueGroups.has(at))dueGroups.set(at,[]);
    dueGroups.get(at).push(task);
  }
  const entries=[
    ...[...dueGroups.entries()].map(([at,items])=>({kind:'deadline',at,items})),
    ...(data.markers||[]).filter(m=>m.at>=start&&m.at<end).map(marker=>({kind:'marker',at:marker.at,marker}))
  ].sort((a,b)=>a.at.localeCompare(b.at)||(a.kind===b.kind?0:a.kind==='deadline'?-1:1));
  const occupied=[],dueCaptions=[],markerCaptions=[],rules=[];
  const cost=top=>blocks.reduce((sum,b)=>{
    if(top+19<=b.start*scale||top>=b.end*scale)return sum;
    const off=top-b.start*scale-titleLine()-10;
    if(off<0)return sum+8;
    if(off<20)return sum+5;
    if(b.t.location&&off<36)return sum+3;
    return sum+(b.t.deadline&&top+19>b.end*scale-24?4:1);
  },0);
  const freeSpots=candidates=>candidates.filter(top=>top>=0&&top+19<=limit&&!occupied.some(c=>Math.abs(c.top-top)<21));
  const pickSpot=(y,tiers)=>{
    for(const tier of tiers){
      const spots=freeSpots(tier);
      if(spots.length)return spots.sort((a,b)=>cost(a)-cost(b))[0];
    }
    return null;
  };
  for(const entry of entries){
    const min=columnOffset(entry.at,day), y=min*scale;
    if(entry.kind==='deadline'){
      rules.push(`<div class="deadline-line" data-at="${entry.at}" style="top:${y}px" aria-hidden="true"></div>`);
      // Keep the line exact. Put its caption on the less crowded side of the line with clearance for the 8px stroke.
      const top=pickSpot(y,[[y-25,y+6]]);
      if(top!==null){
        dueCaptions.push({top,minute:min,items:entry.items});
        occupied.push({top});
      }else if(dueCaptions.length){
        dueCaptions.at(-1).items.push(...entry.items);
      }else{
        const alt=pickSpot(y,[[y-46,y+27],[y-67,y+48]]);
        const finalTop=alt!==null?alt:Math.max(0,Math.min(limit-19,y-25));
        dueCaptions.push({top:finalTop,minute:min,items:entry.items});
        occupied.push({top:finalTop});
      }
    }else{
      const m=entry.marker;
      rules.push(`<div class="marker-line" data-marker-id="${m.id}" data-at="${m.at}" style="top:${y}px;--marker-color:${m.color}" aria-hidden="true"></div>`);
      const top=pickSpot(y,[[y-25,y+6],[y-46,y+27],[y-67,y+48]]);
      if(top!==null){
        markerCaptions.push({top,minute:min,items:[m]});
        occupied.push({top});
      }else if(markerCaptions.length){
        markerCaptions.at(-1).items.push(m);
      }else{
        const fallback=Math.max(0,Math.min(limit-19,y-25));
        markerCaptions.push({top:fallback,minute:min,items:[m]});
        occupied.push({top:fallback});
      }
    }
  }
  const near=top=>blocks.some(b=>top+19>b.start*scale&&top<Math.min(b.start*scale+56,b.end*scale));
  return rules.join('')+dueCaptions.map(({top,minute:min,items})=>{
    const first=items[0], more=items.length-1;
    const label=items.map(t=>deadlineText(t)+' · '+t.title).join('\n');
    const action=more?`data-due-day="${day}"`:`data-edit="${first.id}"`;
    return `<button class="deadline-caption${near(top)?' near-controls':''}" style="top:${top}px" ${action} title="${esc(label)}" aria-label="${esc(label)}">
      <time>${columnLabel(min)}</time><span>${esc(first.title)}</span>${more?`<b>+${more}</b>`:'<em>截止</em>'}
    </button>`;
  }).join('')+markerCaptions.map(({top,minute:min,items})=>{
    const first=items[0], more=items.length-1;
    const label=items.map(m=>markerText(m)+' · '+m.title).join('\n');
    const action=more?`data-markers-day="${day}"`:`data-marker="${first.id}"`;
    return `<button class="marker-caption${near(top)?' near-controls':''}" style="top:${top}px;--marker-color:${first.color}" ${action} title="${esc(label)}" aria-label="${esc(label)}">
      <i class="marker-dot" aria-hidden="true"></i><time>${columnLabel(min)}</time><span>${esc(first.title)}</span>${more?`<b>+${more}</b>`:''}
    </button>`;
  }).join('');
}
function showMarker(m){
  const day=columnDate(m.at), off=columnOffset(m.at,day);
  if(!days.includes(day))jump(day,dayCount,off);
  else{
    const y=off*data.zoom/60;
    if(y<scrollArea.scrollTop+20||y>scrollArea.scrollTop+scrollArea.clientHeight-30)
      scrollArea.scrollTop=Math.max(0,y-scrollArea.clientHeight*0.35);
  }
}
function alignDayColumns(){
  const width=scrollArea.offsetWidth-scrollArea.clientWidth;
  const head=$('#weekhead'),lists=$('#dayLists');
  const padding=Math.max(0,width-(lists.offsetWidth-lists.clientWidth))+'px';
  if(head.style.paddingRight!==width+'px')head.style.paddingRight=width+'px';
  if(lists.style.paddingRight!==padding)lists.style.paddingRight=padding;
}
const chineseWords=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh-Hans',{granularity:'word'}):null;
function titleHtml(title){
  if(!chineseWords || title.length<=4)return esc(title);
  return [...chineseWords.segment(title)].map(({segment})=>
    /^[\u3400-\u9fff]{2,4}$/.test(segment)?`<span class="word">${segment}</span>`:esc(segment)
  ).join('');
}
function eventHtml({t,start,end,lane,count,top,height,tight},day){
  const row=titleLine();
  const padding=tight?0:Math.min(height<70?5:9,Math.floor((height-row)/2));
  const lines=tight?1:Math.max(1,Math.min(3,Math.floor((height-padding-3-(height>=row+30?20:0))/row)));
  const tightSize=tight?Math.max(11,Math.min(data.titleSize,Math.round(height*0.72))):data.titleSize;
  const extra=count>1?Math.min(9,16/count):0;
  const width=100/count+extra;
  const left=count>1?lane*(100-width)/(count-1):0;
  const isTop=t.start===columnPoint(day,start), isBottom=t.end===columnPoint(day,end);
  const timing=(isTop?clock(t.start):'续')+'–'+(isBottom?columnLabel(end):'06:00 续');
  const style=`top:${top}px;height:${height}px;padding-top:${padding}px;--lines:${lines};${tight?`--tight-size:${tightSize}px;`:''}left:calc(${left}% + 3px);width:calc(${width}% - 6px);z-index:${Math.min(lane+2,30)}`;
  const slot=t.items?t:null;
  if(slot&&slot.items.length!==1)return sessionEvent(slot,style,height,timing,isTop,isBottom,tight);
  const item=slot?slot.items[0]:null;
  if(slot)t=byId(item.taskId);
  const mark=itemOutcome(t,item);
  const progress=slot?sessionProgress(slot,item):'';
  const brief=!tight&&progress&&height<70&&height>=data.titleSize+38;
  const cls=[mark,height<70?'short':'',height<row+30?'compact':'',tight?'tight':'',count>1?'layer':'',
    slot?'session-card session-item single-session':'',brief?'brief-progress':''].join(' ');
  const attrs=slot?`data-session="${slot.id}" data-member="${t.id}"`:'';
  const desc=slot?[t.title,rangeText(slot),progress,deadlineText(t),t.location].filter(Boolean).join(' · '):detail(t);
  return `<div class="event c${toneOf(t)} ${cls}" style="${style}${brief?';padding-top:2px':''}" tabindex="0" role="button" data-id="${slot?.id||t.id}" ${attrs} data-lines="0" aria-label="${esc((t.starred?'重点 · ':'')+marks[mark]+' · '+desc)}">
    ${highlightFrame(t)}
    ${stampHtml(t,item)}
    ${isTop?'<span class="handle top" data-edge="start"></span>':''}
    <div class="event-name"><b${slot?' class="session-name"':''}>${titleHtml(t.title)}</b></div>
    <div class="event-time">${timing}</div>
    ${progress?`<div class="event-progress">${esc(progress)}</div>`:''}
    ${t.location?`<div class="event-where">${icon('MapPin',13)}<span>${esc(t.location)}</span></div>`:''}
    ${deadlineNote(t)}
    ${continuationMark(t,slot||t)}
    ${isBottom?'<span class="handle bottom" data-edge="end"></span>':''}
    ${markControls(t,slot)}
  </div>`;
}
const peek=$('#peek');
let peekTimer;
function hidePeek(){ clearTimeout(peekTimer);peek.hidden=true; }
function showPeek(card){
  hidePeek();
  peekTimer=setTimeout(()=>{
    if(!card.isConnected||drag||$('dialog[open]'))return;
    const t=byId(card.dataset.id)||sessionById(card.dataset.id);
    if(!t)return;
    const mark=t.items?.length===1?itemOutcome(byId(t.items[0].taskId),t.items[0]):outcome(t);
    const group=t.items?null:groupAt(t.color);
    peek.className='c'+toneOf(t)+' '+mark;
    peek.innerHTML=t.items?sessionPeek(t):`<div><span>${icon(group.icon,16)}${esc(group.name)}</span><span>${icon(markIcons[mark],16)}${marks[mark]}</span></div>
      <b>${t.starred?'重点 · ':''}${esc(t.title)}</b>
      <p>${icon('Clock3',15)}${rangeText(t)}</p>
      ${t.deadline?`<p>${icon('CalendarClock',15)}${deadlineText(t)}</p>`:''}
      ${t.location?`<p>${icon('MapPin',15)}${esc(t.location)}</p>`:''}
      ${t.notes?`<small>${esc(t.notes)}</small>`:''}`;
    peek.hidden=false;
    const r=card.getBoundingClientRect();
    const left=r.right+peek.offsetWidth+20>innerWidth?r.left-peek.offsetWidth-10:r.right+10;
    peek.style.left=Math.max(8,left)+'px';
    peek.style.top=Math.max(8,Math.min(r.top,innerHeight-peek.offsetHeight-10))+'px';
  },380);
}
grid.addEventListener('pointerover',e=>{
  const card=e.target.closest('.event');
  if(e.pointerType==='mouse'&&card&&!card.contains(e.relatedTarget))showPeek(card);
});
grid.addEventListener('pointerout',e=>{
  const card=e.target.closest('.event');
  if(card&&!card.contains(e.relatedTarget))hidePeek();
});
grid.addEventListener('focusin',e=>{if(e.target.matches('.event:focus-visible'))showPeek(e.target);});
grid.addEventListener('focusout',hidePeek);
scrollArea.addEventListener('scroll',hidePeek);
window.addEventListener('resize',hidePeek);
window.addEventListener('blur',hidePeek);
document.addEventListener('pointerdown',hidePeek);
document.addEventListener('keydown',hidePeek);
function showNow(){
  $('#now')?.remove();
  const col=$('.column.is-today'); if(!col)return;
  const now=nowKey(),minutes=columnOffset(now);
  col.insertAdjacentHTML('beforeend',`<div id="now" style="top:${minutes*data.zoom/60}px" title="现在 ${clock(now)}"></div>`);
}
const viewKey='meridian.view.v21', viewNames=['week','month','memos'];
let mainView='week',monthMetric='minutes',weekScroll=null,appIcon=AppIcons.DEFAULT,iconBusy=false;
function applyAppIcon(id){
  appIcon=AppIcons.normalize(id);
  document.documentElement.dataset.appIcon=appIcon;
  const src=AppIcons.dataUri(appIcon);
  const brand=$('#brandIcon');
  if(brand)brand.src=src;
  const favicon=$('#appFavicon');
  if(favicon){favicon.type='image/jpeg';favicon.href=src;}
  for(const btn of $$('[data-app-icon]'))btn.setAttribute('aria-pressed',btn.dataset.appIcon===appIcon);
}
function restoreAppIcon(){
  let saved=AppIcons.DEFAULT;
  try{
    saved=nativeStore&&typeof window.__MERIDIAN_ICON__==='string'?window.__MERIDIAN_ICON__:localStorage.getItem(AppIcons.STORAGE_KEY);
  }catch{}
  applyAppIcon(saved);
}
async function setAppIcon(id){
  const next=AppIcons.normalize(id), prev=appIcon;
  const errEl=$('#appIconError');
  if(errEl)errEl.textContent='';
  if(nativeStore){
    if(iconBusy)return false;
    iconBusy=true;
    applyAppIcon(next);
    try{
      await DesktopAI.ui('setAppIcon',{icon:next});
      window.__MERIDIAN_ICON__=next;
      return true;
    }catch{
      window.__MERIDIAN_ICON__=prev;
      applyAppIcon(prev);
      const msg='切换应用图标失败，已恢复原图标。请检查本机写入权限后重试。';
      const status=$('#appIconError');
      if(status)status.textContent=msg;
      toast(msg);
      return false;
    }finally{iconBusy=false;}
  }
  applyAppIcon(next);
  try{localStorage.setItem(AppIcons.STORAGE_KEY,next);}catch{}
  return true;
}
function restoreView(){
  try{
    const pref=nativeStore?window.__MERIDIAN_VIEW__:JSON.parse(localStorage.getItem(viewKey));
    if(pref&&Object.keys(pref).length===2&&viewNames.includes(pref.view)&&['minutes','completion','off'].includes(pref.metric)){
      mainView=pref.view;
      monthMetric=pref.metric;
    }
  }catch{}
}
function persistView(){
  const pref={view:mainView,metric:monthMetric};
  if(nativeStore)DesktopAI.ui('saveView',pref).catch(()=>{});
  else try{localStorage.setItem(viewKey,JSON.stringify(pref));}catch{}
}
function hasViewDraft(){
  return !!($('.mv-dialog[open]')||DesktopMonth.dragging()||DesktopMonth.hasDraft()||DesktopMemos.hasDraft()||DesktopAI.hasDraft());
}
function disposeViews(){
  DesktopAI.dispose();
  DesktopMemos.reset();
  DesktopMonth.reset();
  for(const dialog of $$('.mv-dialog'))dialog.remove();
}
function setMainView(view,{date,focus}={}){
  if(!viewNames.includes(view)||drag||DesktopMonth.dragging()||$('dialog[open]'))return;
  if(mainView==='week'&&view!=='week')weekScroll=[scrollArea.scrollTop,scrollArea.scrollLeft,$('#inbox').scrollTop];
  $('#picker').hidden=true;
  hidePeek();
  mainView=view;
  renderActive(date);
  persistView();
  if(view==='week'&&date){
    const col=$('.column[data-day="'+date+'"]');
    if(col){
      col.tabIndex=-1;
      col.focus({preventScroll:true});
      const left=col.getBoundingClientRect().left-scrollArea.getBoundingClientRect().left;
      if(left<0||left+col.offsetWidth>scrollArea.clientWidth)scrollArea.scrollLeft+=left;
      col.classList.add('mv-day-focus');
      setTimeout(()=>col.classList.remove('mv-day-focus'),1600);
    }
  }else if(focus)$('#mainViews [aria-pressed=true]').focus();
}
function renderActive(date){
  const week=mainView==='week';
  $('#app').dataset.view=mainView;
  for(const [selector,view] of [['#sidebar','week'],['#calendar','week'],['#monthView','month'],['#memoView','memos']]){
    const el=$(selector);
    el.inert=el.hidden=view!==mainView;
  }
  for(const btn of $$('#mainViews button'))btn.setAttribute('aria-pressed',btn.dataset.mainView===mainView);
  for(const el of $$('#collapse,#expand,.date-cluster,.nav,#newMarker,#views,#newTask'))el.hidden=!week;
  $('#viewSave').hidden=$('#viewSettings').hidden=week;
  $('#undo').disabled=!undoLog.length;
  if(week){
    renderSide();
    if(date)jump(date,dayCount);else timeGrid();
    if(weekScroll){
      [scrollArea.scrollTop,scrollArea.scrollLeft,$('#inbox').scrollTop]=weekScroll;
      weekScroll=null;
    }
  }else if(mainView==='month')DesktopMonth.render();
  else DesktopMemos.render();
}
function render(){
  indexSessions();
  document.documentElement.dataset.theme=data.theme;
  document.documentElement.dataset.doneStyle=doneStyle(data);
  document.documentElement.style.setProperty('--title-size',data.titleSize+'px');
  renderActive();
  if(library.open)renderLibrary();
}
function jump(date,n=dayCount,at){
  if(!validDate(date)) return;
  weekDay=date;dayCount=n;
  $('#picker').hidden=true;
  timeGrid();
  if(at!=null) scrollArea.scrollTop=Math.max(0,(at/60-.65)*data.zoom);
}
function scrollStart(){
  scrollArea.scrollTop=Math.max(0,scrollMinute(data.startHour)*data.zoom/60-14);
}
function movePage(dir){
  jump(shift(weekDay,dir*dayCount));
}
function toggleSide(on){
  if(mobile.matches) document.body.classList.toggle('show-side',on);
  else document.body.classList.toggle('hide-side',!on);
}
function drawPicker(){
  const m=calendarMonth, start=monday(m);
  const btns=Array.from({length:42},(_,i)=>{
    const d=shift(start,i);
    return `<button data-date="${d}" class="${d===columnDate()?'current':''} ${d.slice(0,7)===m.slice(0,7)?'':'other'} ${days.includes(d)?'chosen':''}">${+d.slice(-2)}</button>`;
  });
  $('#picker').innerHTML=`<div class="picker-head"><button class="icon-btn" data-dir="-1">${icon('ChevronLeft')}</button><b>${m.slice(0,4)} 年 ${+m.slice(5,7)} 月</b><button class="icon-btn" data-dir="1">${icon('ChevronRight')}</button></div>
    <div class="picker-days">${[1,2,3,4,5,6,0].map(i=>'<span>'+dayNames[i]+'</span>').join('')}${btns.join('')}</div>`;
  const pos=$('#dateBtn').getBoundingClientRect();
  Object.assign($('#picker').style,{left:Math.max(8,Math.min(pos.left,innerWidth-309))+'px',top:pos.bottom+10+'px'});
}
