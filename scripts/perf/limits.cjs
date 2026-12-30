'use strict';
const assert=require('node:assert/strict');
const P=require('../../src/model');
const F=require('./profiles.cjs');
const key='shiyu.planner.v1';
const cloud=(base,dirty=false)=>JSON.stringify({enabled:true,syncBase:P.wire(base),remoteRev:'"base"',dirty,
  lastSyncedAt:F.now,lastError:'',conflict:null,serverUrl:'',token:'perf-fixture'});

async function quota({browser,origin},bounds,open,opts){
  const page=await browser.newPage();
  try{
    await page.goto(origin+'/blank');
    const measured=await page.evaluate(()=>{
      const store=localStorage;
      let lo=0,hi=8*1024*1024;
      function fits(n){
        try{store.setItem('x','汉'.repeat(n-1));return store.getItem('x').length===n-1;}
        catch(e){if(e.name!=='QuotaExceededError')throw e;return false;}
      }
      if(fits(hi))throw Error('increase quota probe upper bound');
      while(lo+1<hi){
        const mid=Math.floor((hi+lo)/2);
        if(fits(mid))lo=mid;else hi=mid;
      }
      store.clear();
      return {units:lo,firstFailure:hi};
    });
    const rows={};
    const year=F.profile('1-year');
    const extras={below:bounds.below,ascii:F.grow(year,1992294,0,true)};
    // Construct two valid plans on opposite sides of the measured three-copy boundary.
    // Engines may account for Latin-1 keys differently from CJK values.
    // Probe the three exact keys separately, then verify both adjacent valid plans.
    const units=measured.triplicateUnits=await page.evaluate(({key,extra,limit})=>{
      let lo=0,hi=Math.floor(limit/2);
      while(lo+1<hi){
        const n=Math.floor((lo+hi)/2);
        localStorage.clear();
        try{
          localStorage.setItem(key,'汉'.repeat(n));
          localStorage.setItem(key+'.previous','汉'.repeat(n));
          localStorage.setItem(key+'.cloud','汉'.repeat(n+extra));
          lo=n;
        }catch(e){if(e.name!=='QuotaExceededError')throw e;hi=n;}
      }
      localStorage.clear();
      return lo;
    },{key,extra:cloud(year).length-P.serialize(year).length,limit:measured.units});
    const at=F.size(year)+units-P.serialize(year).length;
    extras.fits=F.grow(year,at,0,true);
    extras.exceeds=F.grow(year,at+1,0,true);
    for(const name of [...Object.keys(F.specs),...Object.keys(extras)]){
      const plan=extras[name]||F.profile(name);
      const row=await page.evaluate(({raw,key,settings})=>{
        const entries=[[key,raw],[key+'.previous',raw],[key+'.cloud',settings]];
        const total=entries.reduce((n,[k,v])=>n+k.length+v.length,0);
        const attempts=[];
        for(let i=0;i<3;i++){
          localStorage.clear();
          let failed=null;
          const start=performance.now();
          for(const [k,v] of entries){
            try{localStorage.setItem(k,v);}
            catch(e){if(e.name!=='QuotaExceededError')throw e;failed=k;break;}
          }
          const elapsed=performance.now()-start;
          for(const [k,v] of entries){
            if(k===failed)break;
            if(localStorage.getItem(k)!==v)throw Error('storage roundtrip');
          }
          attempts.push({failed,elapsed});
        }
        localStorage.clear();
        return {units:raw.length,total,utf16:2*total,attempts};
      },{raw:P.serialize(plan),key,settings:cloud(plan)});
      rows[name]={bytes:F.size(plan),...row};
    }
    assert.ok(rows.fits.attempts.every(x=>!x.failed)&&rows.exceeds.attempts.every(x=>x.failed),
      JSON.stringify({measured,fit:rows.fits,over:rows.exceeds}));
    // Real write order when the baseline has already been downloaded.
    for(const name of Object.keys(F.specs)){
      const plan=F.profile(name);
      const state=cloud(plan);
      const fits=await page.evaluate(({raw,key,state})=>{
        try{localStorage.setItem(key,raw);localStorage.setItem(key+'.cloud',state);return true;}
        catch(e){if(e.name!=='QuotaExceededError')throw e;return false;}
        finally{localStorage.clear();}
      },{raw:P.serialize(plan),key,state});
      if(!fits){rows[name].edit='baseline full';continue;}
      const app=await open(opts,plan,state,true);
      try{
        const edit=await app.page.evaluate(async key=>{
          const read=k=>localStorage.getItem(key+k);
          const before=read(''),base=read('.cloud');
          const next={...Mobile.data,tasks:Mobile.data.tasks.map((t,i)=>i?t:{...t,title:t.title+'A'})};
          const start=performance.now();
          const saved=await Mobile.change(next);
          const elapsed=performance.now()-start;
          const intact=Mobile.currentOnDisk()&&(saved?
            read('.previous')===before&&read('')===Planner.serialize(next):
            read('.previous')===null&&read('')===before&&read('.cloud')===base);
          return {saved,intact,elapsed,message:document.querySelector('#toast').textContent};
        },key);
        assert.ok(edit.intact);
        assert.equal(edit.saved,!rows[name].attempts[0].failed);
        rows[name].edit=edit;
      }finally{await app.context.close();}
    }
    // Force the second write to fail after rotating a smaller previous version.
    const app=await open(opts,year,cloud(year),true);
    let rollback;
    try{
      rollback=await app.page.evaluate(async({key,limit,old})=>{
        const store=localStorage;
        store.setItem(key+'.previous',old);
        const used=Object.keys(store).reduce((n,k)=>n+k.length+store.getItem(k).length,0);
        const remaining=limit-used-store.getItem(key).length+old.length;
        store.setItem('f','汉'.repeat(remaining-256));
        const snapshot=()=>[key,key+'.previous',key+'.cloud'].map(k=>store.getItem(k));
        const before=snapshot();
        const errors=[];
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          try{return set.call(this,k,v);}
          catch(e){errors.push([k,e.name]);throw e;}
        };
        const next={...Mobile.data,tasks:Mobile.data.tasks.map((t,i)=>i?t:{...t,notes:t.notes+'增加正文以超过配额'.repeat(80)})};
        const saved=await Mobile.change(next);
        const intact=snapshot().every((v,i)=>v===before[i])&&Mobile.currentOnDisk();
        const message=document.querySelector('#toast').textContent;
        store.removeItem('f');
        const retry=await Mobile.change(next);
        return {saved,intact,message,errors,retry};
      },{key,limit:measured.units,old:P.serialize(F.profile('new-user'))});
      assert.deepEqual(rollback.errors,[[key,'QuotaExceededError']]);
      assert.ok(!rollback.saved&&rollback.intact&&rollback.retry);
    }finally{await app.context.close();}
    return {measured,rows,rollback};
  }finally{await page.context().close();}
}

async function threshold(bounds,opts,open){
  const desktop=opts.target==='desktop';
  const initial=F.profile('new-user');
  const {page,context,errors}=await open(opts,initial,desktop?null:cloud(initial),true);
  try{
    const rows=[];
    for(const k of ['below','above']){
      const raw=P.serialize(bounds[k]);
      const row=await page.evaluate(async({raw,desktop,key})=>{
        if(desktop)cloudState.enabled=true;
        const plan=DesktopSync.parse(raw);
        const read=()=>desktop?perfRun.raw():localStorage.getItem(key);
        const before=read();
        const saved=await (desktop?change(plan):Mobile.change(plan));
        const message=desktop?saveFailure:document.querySelector('#toast').textContent;
        const calls=[];
        const client=CloudSync.createClient({token:'perf-fixture',fetchImpl:async(_,options)=>{
          const put=options.method==='PUT';
          calls.push(put?'PUT':'GET');
          return new Response(put?'':raw,{status:200,headers:{ETag:'"next"'}});
        }});
        const put=await client.sync({base:Planner.initial(),baseRev:'"base"',local:plan});
        const get=await client.sync();
        return {saved,message,calls,intact:read()===(saved?raw:before),active:desktop?cloudState.enabled:Mobile.sync.enabled,
          put:put.status||put.httpStatus,get:get.status||get.httpStatus};
      },{raw,desktop,key});
      const ok=k==='below';
      assert.ok(row.active&&row.intact);
      assert.equal(row.saved,ok);
      assert.deepEqual(row.calls,ok?['PUT','GET']:['GET']);
      assert.equal(row.get,ok?'pulled':413);
      assert.equal(row.put,ok?'pushed':413);
      if(!ok)assert.match(row.message,/2 MiB/);
      rows.push(row);
    }
    assert.deepEqual(errors,[]);
    return rows;
  }finally{await context.close();}
}

async function overMerge({local,remote,base},opts,open){
  const desktop=opts.target==='desktop';
  const localText=P.serialize(local), remoteText=P.serialize(remote);
  Object.assign(opts.serverState,{raw:remoteText,rev:'"other"',log:[]});
  const {page,context,errors}=await open(opts,local,desktop?null:cloud(base,true));
  try{
    if(desktop)await page.evaluate(async({baseline,remote})=>{
      cloudState.enabled=true;
      perfRun.calls=[];
      perfRun.host=(args,text)=>{
        if(args.action==='snapshot')return {local:text,baseline,remoteRev:'"base"'};
        if(args.action==='plan'){
          perfRun.calls.push({method:args.body?'PUT':'GET',status:409,bytes:new TextEncoder().encode(args.body).length});
          return {status:409,rev:'"other"',text:remote};
        }
        if(args.action==='finish'){
          perfRun.error=args.result.error;
          return {saved:true};
        }
      };
      await syncCloud();
    },{baseline:P.serialize(base),remote:remoteText});
    else await page.waitForFunction(()=>Mobile.sync.status.copies);
    const result=await page.evaluate(async({desktop,key,local,remote})=>{
      if(desktop)openSettings();else Mobile.settings();
      const visible=!document.querySelector('#cloudCopies').hidden;
      const message=document.querySelector('#cloudStatus').textContent;
      // Capture only the two generated Blob objects. Never invoke a system download.
      const files=[];
      URL.createObjectURL=blob=>{files.push(blob);return 'blob:test';};
      HTMLAnchorElement.prototype.click=()=>{};
      for(const id of desktop?['exportLocalCopy','exportRemoteCopy']:['cloudExportLocal','cloudExportRemote']){
        document.getElementById(id).click();
      }
      const copies=await Promise.all(files.map(f=>f.text()));
      return {visible,message,correct:copies.length===2&&copies[0]===local&&copies[1]===remote,
        preserved:(desktop?perfRun.raw():localStorage.getItem(key))===local,
        requests:perfRun.calls,finish:perfRun.error};
    },{desktop,key,local:localText,remote:remoteText});
    if(!desktop)result.requests=opts.serverState.log.slice();
    assert.deepEqual(result.requests,[{method:'PUT',status:409,bytes:Buffer.byteLength(localText)}]);
    assert.match(result.message,/2 MiB/);
    assert.ok(result.visible&&result.correct&&result.preserved);
    assert.deepEqual(errors,[]);
    return result;
  }finally{await context.close();opts.serverState.raw=null;}
}
module.exports=async function limits(bounds,opts,open){
  return {threshold:await threshold(bounds,opts,open),merge:await overMerge(bounds,opts,open),
    quota:opts.target==='desktop'?undefined:await quota(opts,bounds,open,opts)};
};
