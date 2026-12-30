'use strict';
// Executed as a Playwright init script. Keep clocks, layout, storage and CSP intact.
module.exports=function install({desktop,seed,fixed}){
  const epoch=Date.parse(fixed);
  window.Date=new Proxy(Date,{
    apply:target=>new target(epoch).toString(),
    construct:(target,args)=>new target(...(args.length?args:[epoch])),
    get:(target,name)=>name==='now'?()=>epoch:target[name]
  });
  let random=seed;
  Math.random=()=>((random=(Math.imul(random,1664525)+1013904223)>>>0)/2**32);
  const now=()=>performance.now();
  const select=s=>document.querySelector(s);
  const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(now())));
  const counters={grid:0,tree:0,steps:0,related:0};
  const stats=window.perfRun={counters};
  const native=PerformanceObserver.supportedEntryTypes?.includes('longtask');
  const long=[];
  let observer;
  if(native){
    observer=new PerformanceObserver(list=>long.push(...list.getEntries()));
    observer.observe({type:'longtask',buffered:true});
  }
  const phases={};
  function wrap(obj,method,label){
    const fn=obj[method];
    obj[method]=function(...args){
      const start=now();
      try{return fn.apply(this,args);}
      finally{
        if(label in counters)counters[label]++;
        phases[label]=(phases[label]||0)+now()-start;
      }
    };
  }
  const key='shiyu.planner.v1',get=Storage.prototype.getItem;
  Storage.prototype.getItem=function(k){
    const start=now(), value=get.call(this,k);
    if(k===key&&stats.read===undefined){
      stats.read=now()-start;
      wrap(DesktopSync,'parse','parse');
      wrap(MonthUtils,'grid','grid');
      wrap(MemoUtils,'tagTree','tree');
      wrap(MemoUtils.buildIndex,'steps','steps');
      wrap(MemoUtils,'related','related');
      wrap(Planner,'serialize','serialize');
      wrap(Planner,'validate','validate');
      wrap(DesktopSync,'commit','commit');
      wrap(Festivals,'forDate','festivals');
      if(desktop)for(const fn of ['renderSide','timeGrid','renderLibrary','indexSessions','render',
        'alignDayColumns','titleHtml','renderDayLists']){
        if(typeof window[fn]==='function')wrap(window,fn,fn);
      }
    }
    return value;
  };
  if(desktop){
    window.__SHIYU_DESKTOP__=true;
    let listener,text;
    const planStore={
      Read(){return text??=localStorage.getItem(key);},
      CompareWrite(expected,next){
        if(text!==expected)return false;
        text=next;
        return true;
      }
    };
    const reply=data=>queueMicrotask(()=>listener({data}));
    window.chrome.webview={
      hostObjects:{sync:{planStore}},
      addEventListener(type,callback){if(type==='message')listener=callback;},
      postMessage(message){
        if(message.startsWith('ui:'))return reply({uiReply:JSON.parse(message.slice(3)).id,ok:true});
        if(!message.startsWith('cloud:'))return;
        const args=JSON.parse(message.slice(6));
        const value=stats.host?.(args,text);
        reply({cloudReply:args.id,value});
      }
    };
    stats.raw=()=>text;
  }
  stats.ready=new Promise(resolve=>{
    document.addEventListener('DOMContentLoaded',async()=>{
      const dom=now();
      const ready=()=>desktop?window.__MERIDIAN_READY__:!select('#app').inert;
      while(!ready())await frame();
      const interactive=now(), first=await frame(),paint=await frame();
      // Some engines expose FCP only after the compositor has reported it.
      if(PerformanceObserver.supportedEntryTypes?.includes('paint')){
        while(!performance.getEntriesByName('first-contentful-paint').length&&now()-paint<500)await frame();
      }
      await new Promise(r=>window.requestIdleCallback?requestIdleCallback(()=>r(),{timeout:1500}):setTimeout(r,0));
      resolve({dom,interactive,first,paint,idle:now(),read:stats.read,phases:{...phases},counts:{...counters},
        fcp:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
        load:performance.getEntriesByType('navigation')[0]?.loadEventEnd,
        nodes:document.getElementsByTagName('*').length,
        week:desktop?select('.column')!==null:select('.moment')!==null,
        tasks:(desktop?data:Mobile.data).tasks.length,
        hiddenContent:document.querySelectorAll('[data-month-day],[data-memo-id]').length});
    });
  });
  stats.plan=()=>desktop?data:Mobile.data;
  stats.field=(s,value)=>{
    const el=select(s);el.value=value;
    el.dispatchEvent(new Event('input',{bubbles:true}));
  };
  stats.click=s=>{
    const el=select(s);
    if(!el||el.disabled)throw Error('missing or disabled '+s);
    el.click();
  };
  stats.begin=async()=>{
    await frame();
    const start=now(),frames=[];
    let last=start,tick;
    function collect(){
      const t=now();frames.push(t-last);last=t;
      tick=requestAnimationFrame(collect);
    }
    tick=requestAnimationFrame(collect);
    const before={...phases};
    stats.end=async(sync)=>{
      await frame();await frame();
      cancelAnimationFrame(tick);
      const elapsed=now()-start;
      if(observer)long.push(...observer.takeRecords());
      const tasks=long.filter(t=>t.startTime+t.duration>start&&t.duration>50);
      return {elapsed,sync,worst:Math.max(...frames),over50:frames.filter(f=>f>50).length,
        long:native?tasks.length:null,blocking:native?tasks.map(t=>t.duration):null,
        phases:Object.fromEntries(Object.entries(phases).map(([k,v])=>[k,v-(before[k]||0)]))};
    };
    return start;
  };
  stats.measure=async([op,arg])=>{
    const start=await stats.begin();
    const {click,field,plan}=stats;
    let wait,scroll;
    const nav=v=>click(desktop?'[data-main-view='+v+']':'#nav [data-tab='+v+']');
    switch(op){
      case 'month': nav('month');break;
      case 'memos': nav('memos');break;
      case 'week': nav(desktop?'week':'agenda');break;
      case 'check': click(desktop?'.event [data-done=t0]':'[data-check=t0]');wait=()=>plan().tasks[0].done;break;
      case 'move':
      case 'resize':
        click('.moment [data-edit=t0]');
        if(op==='move')field('#startTime','09:30');
        else field('#endTime','11:00');
        click('#sheetSave');
        wait=()=>select('#sheet').hidden;break;
      case 'all': click('#top [data-tab=all]');break;
      case 'query': field(desktop?'#query':'#search',arg);break;
      case 'filter': click(desktop?'#memoTree [data-memo-tag]':'.mv-tags [data-memo-tag]');break;
      case 'walk': click('[data-memo-walk]');break;
      case 'related': {
        const before=counters.related;
        click('[data-memo-related]');
        wait=()=>counters.related>before;break;
      }
      case 'scroll': scroll=select(desktop?'.memo-stream':'#view');break;
      default: throw Error(op);
    }
    const sync=now()-start;
    const quota=()=>!desktop&&!Mobile.busy&&!select('#toast').hidden&&select('#toast').textContent.includes('未保存');
    while(wait&&!wait()&&!quota()){
      if(now()-start>8000)throw Error('timeout '+op+' '+select('#toast')?.innerText);
      await frame();
    }
    if(scroll){
      const range=scroll.scrollHeight-scroll.clientHeight;
      if(range<=0)throw Error('stream has no scroll range');
      for(let i=1;i<=40;i++){
        scroll.scrollTop=range*i/40;
        await frame();
      }
    }
    const result=await stats.end(sync);
    if(['move','resize','check'].includes(op)&&quota()){
      result.failure=select('#toast').textContent;
      result.draft=select(op==='move'?'#startTime':'#endTime')?.value;
      result.preserved=Mobile.currentOnDisk()&&Mobile.data.tasks[0].start.endsWith('09:00')&&
        !Mobile.data.tasks[0].done&&localStorage.getItem('shiyu.planner.v1.previous')===null;
      if(!select('#sheet').hidden)Mobile.close();
      select('#toast').hidden=true;
    }
    if(scroll)result.distance=scroll.scrollTop;
    if(op==='query'||op==='all')result.hits=document.querySelectorAll(desktop?'#results .result':'.results [data-edit]').length;
    if(op==='month')result.days=document.querySelectorAll('[data-month-day]').length;
    if(op==='walk'||op==='memos')result.cards=document.querySelectorAll('[data-memo-id]').length;
    return result;
  };
};
