'use strict';
((M,P)=>{
  const {$,state:S,icon}=M;
  const tabs={agenda:M.agenda,tasks:M.todo,all:M.library,month:M.month,memos:M.memos};
  const prefKey='meridian.view.v21.'+(MobileProfiles.id||'offline');
  const persist=!M.native&&!M.missingBridge&&!MobileProfiles.invalid;
  S.metric='minutes';
  if(persist)try{
    const pref=JSON.parse(localStorage.getItem(prefKey));
    if(['agenda','month','memos'].includes(pref?.view))S.tab=pref.view;
    if(['minutes','completion','off'].includes(pref?.metric))S.metric=pref.metric;
  }catch{}
  let lastPref,previous;
  const scroll={};
  function scheduleBar(){
    $('#top').insertAdjacentHTML('afterbegin',`<nav class="mv-schedule" aria-label="日程导航">
      <button data-schedule-home aria-label="返回当天">${icon('CalendarClock',17)} 今天</button>
      <button data-tab="tasks">${icon('ListTodo',17)} 待办</button>
      <button data-tab="all">${icon('NotebookTabs',17)} 全部</button></nav>`);
    for(const b of document.querySelectorAll('#top [data-tab]'))
      if(b.dataset.tab===S.tab)b.setAttribute('aria-current','page');
  }
  function render(reset=false){
    const view=$('#view'), y=view.scrollTop;
    if(previous)scroll[previous]=y;
    const main=['month','memos'].includes(S.tab)?S.tab:'agenda';
    $('#app').dataset.mainView=main;
    $('#add').setAttribute('aria-label',({month:'新增月计划',memos:'写随心记'})[main]||'新建事项');
    for(const b of document.querySelectorAll('#nav [data-tab]')){
      if(main===b.dataset.tab)b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
    const pref=JSON.stringify({view:main,metric:S.metric});
    if(persist&&pref!==lastPref&&MobileProfiles.current())try{
      localStorage.setItem(prefKey,pref);lastPref=pref;
    }catch{}
    tabs[S.tab]();
    if(main==='agenda')scheduleBar();
    view.scrollTop=reset?(main==='agenda'?0:scroll[S.tab]||0):y;
    previous=S.tab;
    if(reset&&S.tab==='agenda')M.scrollAgenda();
  }
  function goDay(day,range){
    if(!P.validDate(day))return;
    S.tab='agenda';S.day=day;render(true);
    if(range)M.scrollAgenda(range);
  }
  function locate(range){
    if(S.tab==='agenda'&&range)goDay(range.day||P.columnDate(range.start),range);
  }
  function openNew(schedule){
    editTask({day:S.day,start:schedule?M.defaultTime():undefined});
  }
  function renderSynced(){
    const search=$('#search');
    const selection=search===document.activeElement&&[search.selectionStart,search.selectionEnd];
    const scroller=$('#timeScroll');
    const left=scroller?.scrollLeft||0;
    render();
    if(scroller&&$('#timeScroll'))$('#timeScroll').scrollLeft=left;
    if(selection){
      $('#search').focus({preventScroll:true});
      $('#search').setSelectionRange(...selection);
    }
    M.refreshSettingsPlan();
  }
  Object.assign(M,{render,renderSynced,goDay,locate});
  for(const [name,glyph] of Object.entries({agenda:'CalendarClock',month:'CalendarDays',memos:'NotebookPen'})){
    const b=$('[data-tab="'+name+'"]');
    b.innerHTML=icon(glyph,23)+b.textContent;
  }
  $('#add').innerHTML=icon('Plus',28);
  $('#settings').innerHTML=icon('Settings',22);
  $('#settings').onclick=$('#readError').onclick=M.missingBridge?()=>location.reload():M.settings;
  $('#app').onclick=e=>{
    const b=e.target.closest('button');
    if(!b||b.disabled||M.busy)return;
    const d=b.dataset;
    if(d.tab){S.tab=d.tab;render(true);return;}
    if('scheduleHome' in d)return goDay(P.columnDate());
    if(b.id==='add'&&S.tab==='month')return M.openGoal();
    if(b.id==='add'&&S.tab==='memos')return M.focusMemoComposer();
    if(b.id==='add'||'new' in d)openNew(S.tab==='agenda');
    if('newMarker' in d)editMarker({day:S.day,at:M.defaultTime(),allowSwitch:true});
    if('note' in d)openNew(false);
    if('pending' in d)M.pickPending();
    if(d.day)goDay(d.day);
    if(d.display){S.grid=d.display==='grid';render(true);}
    if(d.edit)editTask({id:d.edit,day:S.day,sessionId:d.slot===''?null:d.slot});
    if(d.marker)editMarker({id:d.marker,day:S.day});
    if(d.joint)editTask({sessionId:d.joint,day:S.day});
    if('dues' in d)M.showDeadlines();
    if('markers' in d)M.showMarkers();
    if(d.check)M.toggle(d.check,d.slot||null,b.closest('.task-row')?'task':'occurrence');
    if(d.group){S.folded.delete(+d.group);editTask({group:+d.group,day:S.day});}
    if(d.action==='groups')M.manageGroups();
    if(d.plan){
      const t=M.tasks.get(d.plan);
      const slots=M.history.get(t.id);
      const continuing=slots.length>0&&t.extendable!==false;
      let start=M.defaultTime();
      if(continuing){
        // Do not suggest duplicating the current slot when the user taps 续排.
        for(const s of [...slots,...(t.start?[t]:[])].filter(s=>s.start).sort((a,b)=>a.start.localeCompare(b.start)))
          if(s.start<=start&&start<s.end)start=s.end;
      }
      editTask({id:t.id,start,day:S.day,continueTask:continuing});
    }
    if(d.jump){
      if(P.validDate(d.jump))goDay(d.jump,{day:d.jump,id:d.target});
      else goDay(P.columnDate(d.jump),{start:d.jump,id:d.target});
    }
    if(d.fold){
      const id=+d.fold;
      if(S.folded.has(id))S.folded.delete(id);else S.folded.add(id);
      render();
    }
    if('more' in d){S.showOld=!S.showOld;render();}
    if('find' in d){S.tab='all';S.query='';S.filter='any';render(true);$('#search').focus();}
    if(d.filter){
      S.filter=d.filter;
      for(const btn of document.querySelectorAll('[data-filter]'))
        btn.setAttribute('aria-pressed',btn===b);
      b.scrollIntoView({block:'nearest',inline:'nearest'});
      M.results(true);$('#view').scrollTop=0;
    }
    if('hour' in d){
      const box=b.getBoundingClientRect(),step=M.data.step;
      const local=e.detail?Math.max(0,Math.min(60-step,Math.floor((e.clientY-box.top)*60/box.height/step)*step)):0;
      editTask({day:S.day,start:P.columnPoint(S.day,Number(d.hour)*60+local)});
    }
  };
  // Horizontal swipes change the week in the date rail, or one day in the agenda.
  let touch;
  $('#app').addEventListener('touchstart',e=>{
    touch=null;
    if(S.tab!=='agenda'||e.touches.length!==1)return;
    const scroller=e.target.closest('#timeScroll');
    if(scroller&&scroller.scrollWidth>scroller.clientWidth+1)return;
    const week=e.target.closest('.weekbar');
    if(week||e.target.closest('#view'))touch={x:e.touches[0].clientX,y:e.touches[0].clientY,n:week?7:1};
  },{passive:true});
  $('#app').addEventListener('touchend',e=>{
    if(!touch)return;
    const dx=e.changedTouches[0].clientX-touch.x,dy=e.changedTouches[0].clientY-touch.y;
    if(Math.abs(dx)>60&&Math.abs(dx)>Math.abs(dy)*1.8)goDay(P.shift(S.day,dx>0?-touch.n:touch.n));
    touch=null;
  },{passive:true});

  // Keep the sheet's own scrollable area above the iOS software keyboard.
  function fit(){
    const vv=window.visualViewport;
    if(!vv||vv.scale!==1)return;
    const phone=$('#phone');
    phone.style.height=vv.height+'px';
    phone.style.top=vv.offsetTop+'px';
    if(document.activeElement?.matches('#sheet input,#sheet textarea,#view input,#view textarea'))
      document.activeElement.scrollIntoView({block:'nearest'});
  }
  window.visualViewport?.addEventListener('resize',fit);
  window.visualViewport?.addEventListener('scroll',fit);
  let minute=P.nowKey();
  function tick(){
    const now=P.nowKey();
    if(document.hidden||!$('#sheet').hidden||now===minute)return;
    if(S.day===P.columnDate(minute))S.day=P.columnDate(now);
    if(S.tab==='memos'){
      if(now.slice(0,10)!==minute.slice(0,10))M.refreshMemos();
      minute=now;return;
    }
    if(S.tab==='month'&&P.columnDate(now)===P.columnDate(minute)){minute=now;return;}
    minute=now;
    if(S.tab!=='all')render();
    else M.results();
  }
  function setupWebApp(){
    const link=document.createElement('link');
    link.rel='manifest';link.href='./manifest.webmanifest';document.head.appendChild(link);
    const standalone=navigator.standalone===true||matchMedia('(display-mode: standalone)').matches;
    const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||
      (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    const steps='Safari 共享 → 添加到主屏幕 → 作为网页 App 打开 → 添加';
    const hint=$('#webHint'),message=$('#webMessage');
    const key=standalone?'zhaomu.home.ack':'zhaomu.safari.ack';
    let dismissed=false;
    try{dismissed=localStorage.getItem(key)==='1';}catch{}
    const states={
      checking:['Clock3','正在准备离线使用，请保持联网。'],
      ready:['CircleCheck','离线已就绪，可以断网使用。'],
      failed:['TriangleAlert','离线尚未就绪，请联网后在设置中重试。'],
      unsupported:['Info','此页面无法离线使用，请在 Safari 打开 HTTPS 链接。']
    };
    let status='checking',timer,port,attempt=0,sw;
    try{if(window.isSecureContext)sw=navigator.serviceWorker;}catch{}
    function refresh(){
      const [glyph,text]=states[status];
      const statusHTML=icon(glyph,17)+'<span>'+text+'</span>';
      if(standalone){
        message.className='web-status';
        message.dataset.status=status;
        message.innerHTML=statusHTML;
      }else{
        message.innerHTML='<strong>'+steps+'</strong>请从主屏幕打开后再记事项或导入备份，Safari 的数据可能不互通。';
      }
      hint.hidden=dismissed||!(standalone||ios);
      const details=$('#webStatus');
      if(details){
        details.dataset.status=status;
        details.innerHTML=statusHTML;
        $('[data-action="retryOffline"]').hidden=status!=='failed';
      }
    }
    $('#dismissHint').innerHTML=icon('X',17);
    $('#dismissHint').onclick=()=>{
      dismissed=true;
      hint.hidden=true;
      if(!standalone||status==='ready')try{localStorage.setItem(key,'1');}catch{}
    };

    // Ask the worker controlling this page about its own versioned cache.
    // A registration or a successful network fetch alone cannot prove offline readiness.
    function check(){
      const id=++attempt;
      clearTimeout(timer);
      port?.close();
      function finish(next){
        if(id!==attempt)return;
        clearTimeout(timer);
        port?.close();
        if(standalone&&next==='failed')dismissed=false;
        status=next;
        refresh();
      }
      if(!sw)return finish('unsupported');
      status='checking';refresh();
      timer=setTimeout(()=>finish('failed'),18000);
      const url=new URL('./sw.js',location.href).href;
      const controller=sw.controller;
      const ours=controller?.scriptURL===url;
      sw.register(url).catch(()=>{if(!ours)finish('failed');});
      if(!ours)return; // clients.claim() will trigger controllerchange.
      const channel=new MessageChannel();
      port=channel.port1;
      port.onmessage=event=>{
        if(sw.controller!==controller)return;
        finish(event.data?.ready===true?'ready':'failed');
      };
      try{controller.postMessage({action:'offlineStatus'},[channel.port2]);}
      catch{finish('failed');}
    }
    M.webApp={standalone,steps,refresh,check};
    sw?.addEventListener('controllerchange',check);
    window.addEventListener('online',()=>{if(status==='failed')check();});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&sw)check();});
    check();
  }
  async function start(){
    $('#app').inert=true;
    await M.load();
    S.day=P.columnDate();
    render(true);fit();
    setInterval(tick,15000);
    document.addEventListener('visibilitychange',tick);
    if(!M.native&&!M.missingBridge&&/^https?:$/.test(location.protocol))setupWebApp();
    await M.sync?.start();
    $('#app').inert=!$('#sheet').hidden;
  }
  window.addEventListener('beforeunload',e=>{
    if(M.hasViewDraft()){e.preventDefault();e.returnValue='';}
  });
  start();
})(Mobile,Planner);
