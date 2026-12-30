'use strict';
window.Mobile = (() => {
  const P=Planner, $=s=>document.querySelector(s);
  const icon=(name,size=20)=>`<svg viewBox="0 0 24 24" width="${size}" height="${size}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">${ICONS[name]}</svg>`;
  const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const pretty=s=>Number(s.slice(5,7))+'月'+Number(s.slice(8,10))+'日';
  const short=s=>s.slice(11,16);
  const rangeText=s=>s.day?pretty(s.day)+' · 当天清单':
    pretty(s.start)+' '+short(s.start)+'–'+(s.end.slice(0,10)===s.start.slice(0,10)?'':pretty(s.end)+' ')+short(s.end);
  const native=window.webkit?.messageHandlers?.planner;
  const missingBridge=!!window.__ZHAOMU_IOS__&&!native;
  const key=MobileProfiles.key, prevKey=key+'.previous';
  const state={tab:'agenda',day:P.columnDate(),grid:false,query:'',filter:'any',folded:new Set(),showOld:false};
  const tasks=new Map(),groups=new Map(),history=new Map();
  const undoLog=[];
  const incompatibleMessage='本机日程含有当前版本不支持的数据。请先升级 Meridian。';
  let data=P.initial(), protectedRead=false, incompatibleRead=false, writing=false, saved=null, iconBusy=false;
  let appIcon=(()=>{
    if(native||window.__ZHAOMU_IOS__){
      return AppIcons.normalize(typeof window.__MERIDIAN_ICON__==='string'?window.__MERIDIAN_ICON__:AppIcons.DEFAULT);
    }
    try{return AppIcons.normalize(localStorage.getItem(AppIcons.STORAGE_KEY));}
    catch{return AppIcons.DEFAULT;}
  })();
  function applyAppIcon(id){
    appIcon=AppIcons.normalize(id);
    document.documentElement.dataset.appIcon=appIcon;
    const src=AppIcons.dataUri(appIcon);
    const brand=$('#brandIcon');
    if(brand)brand.src=src;
    const favicon=$('#appFavicon');
    if(favicon){favicon.type='image/jpeg';favicon.href=src;}
    for(const btn of document.querySelectorAll('#appIconCard [data-app-icon]'))
      btn.setAttribute('aria-pressed',btn.dataset.appIcon===appIcon);
    const link=$('#safariIconLink');
    if(link)link.setAttribute('href','./icons/'+appIcon+'.html');
  }
  async function setAppIcon(id){
    const next=AppIcons.normalize(id), prev=appIcon;
    if(native){
      if(iconBusy)return false;
      iconBusy=true;
      applyAppIcon(next);
      try{
        const applied=await native.postMessage({action:'setAppIcon',icon:next});
        const resolved=typeof applied==='string'?AppIcons.normalize(applied):next;
        window.__MERIDIAN_ICON__=resolved;
        applyAppIcon(resolved);
        return true;
      }catch(error){
        window.__MERIDIAN_ICON__=prev;
        applyAppIcon(prev);
        toast(error?.message||'切换应用图标失败，请稍后重试');
        return false;
      }finally{iconBusy=false;}
    }
    if(missingBridge){
      toast('无法连接本机存储，请重新载入');
      return false;
    }
    applyAppIcon(next);
    try{localStorage.setItem(AppIcons.STORAGE_KEY,appIcon);}catch{}
    return true;
  }
  applyAppIcon(appIcon);

  function index(){
    tasks.clear();groups.clear();
    for(const g of data.groups)groups.set(g.id,g);
    for(const t of data.tasks)tasks.set(t.id,t);
    P.indexSessions(data,{chronological:true,index:history});
    $('#readError').hidden=!protectedRead;
    if(missingBridge)$('#readError').textContent='无法连接本机存储，已暂停写入。轻点重新载入';
    document.documentElement.dataset.theme=data.theme;
    document.documentElement.dataset.doneStyle=P.doneStyle(data);
    document.documentElement.style.setProperty('--task-size',data.titleSize+'px');
    applyAppIcon(appIcon);
    $('meta[name="theme-color"]').content=getComputedStyle(document.documentElement).getPropertyValue('--paper').trim();
  }
  async function load(){
    if(missingBridge||MobileProfiles.invalid){
      protectedRead=true;index();
      if(!missingBridge)$('#readError').textContent='本机档案指针损坏，已暂停读取和写入。请检查浏览器存储。';
      return;
    }
    try{
      if(MobileProfiles.web)await MobileProfiles.recover();
      saved=native?await native.postMessage({action:'read'}):localStorage.getItem(key);
      if(saved!==null&&!(native&&saved===''))data=DesktopSync.parse(saved);
    }catch(error){
      protectedRead=true;
      if(error instanceof DesktopSync.Incompatible){
        incompatibleRead=true;
        $('#readError').textContent=error.message;
      }
    }
    index();
  }
  const limitMessage=n=>'共 '+n+' 字节，超过云同步上限 2 MiB。请精简内容或关闭同步后保存。';
  function capacity(plan=data,expected=false){
    const bytes=P.planBytes(plan),ratio=bytes/P.MAX_SYNC_BYTES;
    const warning=ratio>=.95?'紧张':ratio>=.8?'提醒':'';
    return `<p class="mv-capacity" data-warning="${warning}">${expected?'预计':'当前'} ${bytes.toLocaleString('zh-CN')} 字节 · 云容量 ${ratio<.01?'不足 1':Math.floor(ratio*100)}% / 2 MiB${bytes>P.MAX_SYNC_BYTES?' · 超出同步上限':warning?' · 容量'+warning:''}${bytes>20*1024*1024?' · 超过跨端导入上限':''}</p>`;
  }
  // Preview byte counts on a debounce. Never commit a projection.
  function estimate(node,build){
    clearTimeout(node.estimateTimer);
    node.estimateTimer=setTimeout(()=>{
      if(!node.isConnected)return;
      try{node.innerHTML=capacity(build(),true);}
      catch{node.innerHTML=capacity();}
    },220);
  }
  // Reapply the inverse of the last local edit on top of the cloud update.
  // Rebase older entries only when exposed, not 30 entire plans per pull.
  function rebaseUndo(next){
    const entry=undoLog.at(-1);
    if(!entry||entry.after===next||DesktopSync.same(entry.after,next))return;
    try{
      const before=DesktopSync.merge(entry.after,entry.before,next);
      if(!DesktopSync.same(before,next)&&(!Mobile.sync?.enabled||P.planBytes(before)<=P.MAX_SYNC_BYTES)){
        entry.before=before;entry.after=next;
        return;
      }
    }catch{/* A conflicting inverse must never overwrite another device's edit. */}
    undoLog.length=0;
  }
  function canOverwrite(raw){
    // Only the exact bytes of a successfully loaded or saved plan are already known to be compatible.
    if(raw&&(protectedRead||raw!==saved)){
      try{DesktopSync.parse(raw);}
      catch(error){
        if(error instanceof DesktopSync.Incompatible){toast(incompatibleMessage);return false;}
        // An explicit restore may still replace the original damaged JSON.
      }
    }
    if(raw!==saved){toast('另一窗口已改动数据，请刷新后再编辑');return false;}
    return true;
  }
  async function change(plan,message,{restore=false,undo=false,fromCloud=false,commit,guard,verify}={}){
    if(MobileProfiles.invalid){toast('本机档案指针损坏，已暂停写入。');return false;}
    if(writing){toast('正在保存，请稍后再试');return false;}
    if(missingBridge){toast('无法连接本机存储，请重新载入');return false;}
    if(incompatibleRead){toast(incompatibleMessage);return false;}
    if(protectedRead&&!restore){toast('无法读取原数据，请先在设置中恢复备份');return false;}
    let next;
    try{next=P.validate(plan);}catch(e){toast(e.message);return false;}
    writing=true;
    const value=P.serialize(next);
    const bytes=new TextEncoder().encode(value).length;
    if(Mobile.sync?.enabled&&bytes>P.MAX_SYNC_BYTES){
      writing=false;toast(limitMessage(bytes));return false;
    }
    try{
      if(native&&!canOverwrite(await native.postMessage({action:'read'})))return false;
      if(guard&&!guard())return false;
      if(native)await native.postMessage({action:'write',value});
      else if(Mobile.sync){
        // Update the exact snapshot with the localStorage write. A heartbeat
        // may arrive before the surrounding IndexedDB transaction completes.
        const track=ctx=>{
          const old=saved;
          saved=value;
          ctx.onAbort(()=>{saved=old;});
        };
        if(!await Mobile.sync.writePlan(value,{backup:!protectedRead,commit,track,guard,verify}))return false;
      }else{
        const old=localStorage.getItem(key);
        if(!canOverwrite(old))return false;
        const prior=localStorage.getItem(prevKey);
        if(old&&!protectedRead)localStorage.setItem(prevKey,old);
        try{localStorage.setItem(key,value);}
        catch(error){
          if(prior===null)localStorage.removeItem(prevKey);else localStorage.setItem(prevKey,prior);
          throw error;
        }
      }
    }catch(e){
      toast('未保存，请检查本机空间或存储权限。可在设置中导出本机备份。');
      return false;
    }finally{
      writing=false;
      // A reply can arrive while a direct toggle is waiting for the profile
      // lock. Rebase only after this turn has installed and rendered the draft.
      if(!fromCloud)queueMicrotask(()=>Mobile.sync?.settle());
    }
    if(fromCloud){
      if(commit?.discardUndo)undoLog.length=0;
      else rebaseUndo(next);
      if(!undoLog.length)notice.querySelector('button')?.remove();
    }else if(undo){
      undoLog.pop();
      rebaseUndo(next);
    }else if(!protectedRead){
      undoLog.push({before:data,after:next});
      if(undoLog.length>30)undoLog.shift();
    }
    Mobile.invalidateMemoIndex?.();
    saved=value;data=next;protectedRead=false;
    Mobile.refreshInsight?.();
    if(!fromCloud)Mobile.sync?.localChange();
    index();
    if(fromCloud)Mobile.renderSynced();
    else Mobile.render();
    if(message)toast(message,!undo&&undoLog.length>0);
    Mobile.refreshSettingsPlan?.();
    return true;
  }
  async function undo(){
    if(!undoLog.length)return false;
    return change(undoLog.at(-1).before,'已撤销',{undo:true});
  }
  async function previous(){
    if(!MobileProfiles.current())throw MobileProfiles.fail('stale');
    if(MobileProfiles.web)return MobileProfiles.previous();
    return native?native.postMessage({action:'readPrevious'}):localStorage.getItem(prevKey);
  }
  function toggle(id,slotId=null,scope='occurrence'){
    const t=tasks.get(id);
    if(!t)return;
    if(scope==='task'){
      const current=P.outcome(t);
      const nextMark=current==='unmarked'?'done':'unmarked';
      const next=P.setTaskOutcome(data,id,nextMark);
      const linked=P.hasLinkedSessions(t,history.get(id));
      return change(next,nextMark==='done'?(linked?'整项已完成':'已完成'):'已恢复为未标记');
    }
    const s=slotId?(data.sessions||[]).find(x=>x.id===slotId):null;
    const current=P.effectiveOutcome(t,s);
    const nextMark=current==='unmarked'?'done':'unmarked';
    const next=P.setOccurrenceOutcome(data,s,id,nextMark);
    const ordinary=P.isOrdinarySingle(t,history.get(id));
    return change(next,nextMark==='done'?(ordinary?'已完成':'本次安排已完成'):(ordinary?'已恢复为未标记':'已清除本次完成标记'));
  }
  function defaultTime(day=state.day){
    const at=day===P.columnDate()?Math.ceil(P.columnOffset(P.nowKey())/data.step)*data.step:P.scrollMinute(data.startHour);
    return P.columnPoint(day,Math.min(1440-data.step,at));
  }

  const sheetBox=$('#sheet'),form=$('#sheetForm'),prompt=$('#prompt'),notice=$('#toast');
  let activeSheet,noticeTimer,reply,returnFocus;
  function toast(message,canUndo=false){
    clearTimeout(noticeTimer);
    notice.innerHTML=esc(message)+(canUndo?'<button>撤销</button>':'');
    notice.hidden=false;
    if(canUndo)notice.querySelector('button').onclick=undo;
    noticeTimer=setTimeout(()=>notice.hidden=true,canUndo?4000:3100);
  }
  function sheet({title,html,action='保存',onSubmit,onCancel,onClose,allowSync=false,noValidate=false}){
    if(sheetBox.hidden)returnFocus=document.activeElement;
    notice.hidden=true;
    activeSheet?.onClose?.();
    Mobile.resetViewEditor?.();
    activeSheet={onSubmit,onCancel,onClose,allowSync};
    form.noValidate=noValidate;
    $('#sheetTitle').textContent=title;
    $('#sheetCancel').textContent=action?'取消':'完成';
    $('#sheetSave').hidden=!action;
    $('#sheetSave').disabled=false;
    $('#sheetSave').textContent=action;
    $('#sheetBody').innerHTML=html;
    $('#app').inert=true;
    sheetBox.hidden=false;
    $('#sheetBody').scrollTop=0;
    $('#sheetCancel').focus({preventScroll:true});
    return form;
  }
  function close(){
    activeSheet?.onClose?.();
    Mobile.resetViewEditor?.();
    activeSheet=null;
    sheetBox.hidden=true;
    $('#app').inert=false;
    $('#sheetBody').replaceChildren();
    if(returnFocus&&!returnFocus.isConnected){
      // A successful save can replace the card that launched this sheet.
      const memo=returnFocus.closest('[data-memo-id]')?.dataset.memoId;
      const goal=returnFocus.closest('[data-month-goal]')?.dataset.monthGoal;
      const parent=memo?$('[data-memo-id="'+memo+'"]'):goal?$('[data-month-goal="'+goal+'"]'):null;
      const attr=Array.from(returnFocus.attributes).find(a=>/^data-(memo|month)-/.test(a.name));
      returnFocus=attr&&parent?.querySelector('['+attr.name+']')||$('#nav [aria-current]');
    }
    returnFocus?.focus({preventScroll:true});
    returnFocus=null;
    queueMicrotask(()=>Mobile.sync?.settle());
  }
  async function cancel(){
    const original=activeSheet;
    if(!original||writing||original.busy||!prompt.hidden)return;
    if((await original.onCancel?.())!==false&&activeSheet===original)close();
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    const current=activeSheet;
    if(!current?.onSubmit||current.busy||!prompt.hidden)return;
    current.busy=true;
    $('#sheetSave').disabled=true;
    try{await current.onSubmit(form);}
    finally{
      current.busy=false;
      if(current===activeSheet)$('#sheetSave').disabled=false;
    }
  };
  $('#sheetCancel').onclick=cancel;
  sheetBox.onclick=e=>{if(e.target===sheetBox)cancel();};
  function confirm(title,description,confirmText='确定'){
    if(reply)return Promise.resolve(false);
    const focus=document.activeElement;
    $('#confirmTitle').textContent=title;
    $('#confirmBody').textContent=description;
    $('#confirmOK').textContent=confirmText;
    $('#app').inert=true;
    sheetBox.inert=true;
    prompt.hidden=false;
    $('#confirmCancel').focus({preventScroll:true});
    return new Promise(resolve=>reply=ok=>{
      reply=null;prompt.hidden=true;
      sheetBox.inert=false;
      $('#app').inert=!sheetBox.hidden;
      focus?.focus({preventScroll:true});
      resolve(ok);
      queueMicrotask(()=>Mobile.sync?.settle());
    });
  }
  $('#confirmOK').onclick=()=>reply?.(true);
  $('#confirmCancel').onclick=()=>reply?.(false);
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||e.isComposing)return;
    if(reply)reply(false);
    else if(activeSheet)cancel();
  });
  return {$,esc,icon,pretty,short,rangeText,native,missingBridge,state,tasks,groups,history,
    get data(){return data;},get canUndo(){return !!undoLog.length;},
    get appIcon(){return appIcon;},setAppIcon,
    get locked(){return protectedRead;},get incompatible(){return incompatibleRead;},get busy(){return writing;},
    incompatibleMessage,canOverwrite,
    get blocksSyncUpdate(){return writing||Mobile.hasViewDraft?.()||!prompt.hidden||(activeSheet&&!activeSheet.allowSync);},
    get editing(){return !!Mobile.hasViewDraft?.()||!prompt.hidden||!!(activeSheet&&!activeSheet.allowSync);},
    currentOnDisk:()=>MobileProfiles.current()&&localStorage.getItem(key)===saved,
    capacity,estimate,limitMessage,load,change,previous,undo,toggle,defaultTime,toast,sheet,close,confirm};
})();
