'use strict';
// Run after node build-ios.js. Set SHIYU_BROWSER=webkit to use Playwright WebKit.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {once,EventEmitter}=require('node:events');
const path=require('node:path');
const os=require('node:os');
const {chromium,webkit,devices}=require('playwright');
const {createServer}=require('../sync-server/node-server.cjs');
const P=require('../src/model');

const assetsDir=path.resolve(__dirname,'../ios/Zhaomu/Web');
const token='meridian-mobile-test-secret';
const key='shiyu.planner.v1';
const cloudKey=key+'.cloud';
const day='2026-12-24';
const task=(title,hour)=>({...P.blank(),title,start:day+'T'+hour+':00',end:day+'T'+hour+':30',duration:30});
const replaceTitle=(plan,id,title)=>({...plan,tasks:plan.tasks.map(t=>t.id===id?{...t,title}:t)});
const planPath=url=>new URL(url).pathname==='/api/plan';
const isStream=url=>new URL(url).searchParams.has('ticket');

async function run(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'meridian-mobile-sync-'));
  const screenshots=process.env.SHIYU_TEST||dir;
  const server=await createServer({token,assetsDir,dataDir:path.join(dir,'data')});
  const streams=new Set();
  const traffic=new EventEmitter();
  server.prependListener('request',(req,res)=>{
    if(req.url==='/api/plan')res.on('finish',()=>traffic.emit('plan',req,res.statusCode));
    if(!req.url.startsWith('/api/events?ticket='))return;
    streams.add(res);
    res.on('close',()=>streams.delete(res));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const engine=process.env.SHIYU_BROWSER||'msedge';
  let browser;
  try{
    browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
    const mobile={...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,
      locale:'zh-CN',timezoneId:'Asia/Shanghai',acceptDownloads:true};
    const context=await browser.newContext(mobile);
    const page=await context.newPage();
    page.setDefaultTimeout(6000);
    const requests=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/'))requests.push(request);});
    await page.clock.setFixedTime(new Date(day+'T09:00:00+08:00'));
    const $=selector=>page.locator(selector);
    const status=kind=>$('#cloudStatus[data-kind="'+kind+'"]').waitFor();
    const conflict=()=>$('#cloudConflict[open]').waitFor();
    const waitRev=rev=>page.waitForFunction(({cloudKey,rev})=>{
      return JSON.parse(localStorage.getItem(cloudKey))?.remoteRev===rev;
    },{cloudKey,rev});
    const local=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
    const remote=async()=>{
      const res=await fetch(origin+'/api/plan',{headers:{Authorization:'Bearer '+token}});
      assert.equal(res.status,200);
      return {plan:await res.json(),rev:res.headers.get('ETag')};
    };
    const put=async(plan,rev=null,{raw=false}={})=>{
      const res=await fetch(origin+'/api/plan',{method:'PUT',headers:{
        Authorization:'Bearer '+token,'Content-Type':'application/json',
        ...(rev?{'If-Match':rev}:{'If-None-Match':'*'})
      },body:JSON.stringify(raw?plan:P.validate(plan))});
      assert.equal(res.status,200);
      return res.headers.get('ETag');
    };
    const edit=async(id,title)=>{
      await $('[data-edit="'+id+'"]').first().tap();
      await $('#titleField').fill(title);
    };
    const save=async()=>{
      await $('#sheetSave').tap();
      await $('#titleField').waitFor({state:'hidden'});
    };
    const watchStream=()=>page.waitForResponse(res=>isStream(res.url())&&res.ok());
    const denyPlan=code=>page.evaluate(code=>{
      const original=window.fetch;
      window.restoreFetch=()=>{window.fetch=original;};
      window.denials=0;
      window.fetch=(url,options)=>{
        if(new URL(url,location.href).pathname!=='/api/plan')return original(url,options);
        window.denials++;
        return Promise.resolve(new Response('',{status:code}));
      };
    },code);
    const expectDisconnected=async()=>{
      for(let n=0;n<60&&streams.size;n++)await page.waitForTimeout(25);
      assert.equal(streams.size,0,'Rejected plan left SSE running');
    };
    const closed=()=>page.evaluate(()=>dispatchEvent(new Event('pagehide')));
    const open=()=>page.evaluate(()=>dispatchEvent(new Event('pageshow')));
    const conditional=rev=>new Promise((resolve,reject)=>{
      const signal=AbortSignal.timeout(6000);
      const check=(req,status)=>{
        if(status!==304||req.headers['if-none-match']!==rev)return;
        traffic.off('plan',check);
        resolve();
      };
      traffic.on('plan',check);
      signal.addEventListener('abort',()=>{
        traffic.off('plan',check);
        reject(new Error('Server did not return 304 for '+rev));
      },{once:true});
    });
    const verifyFits=async(selector)=>{
      await page.waitForFunction(selector=>{
        const node=document.querySelector(selector);
        return node.getBoundingClientRect().width<=window.innerWidth;
      },selector);
      const dimensions=await $(selector).evaluate(node=>({
        w:node.getBoundingClientRect().width,v:window.innerWidth,
        content:node.scrollWidth,inner:node.clientWidth
      }));
      assert.ok(dimensions.w<=dimensions.v&&dimensions.content===dimensions.inner,
        selector+' should fit on screen: '+JSON.stringify(dimensions));
    };

    const phoneTask=task('手机事项','10'),desktopTask=task('电脑事项','11');
    const initial={...P.initial(),tasks:[phoneTask,desktopTask]};
    const rev1=await put(initial);
    await page.goto(origin);
    if(engine!=='webkit')await page.waitForFunction(()=>navigator.serviceWorker.controller);
    await $('#settings').tap();
    assert.equal(await $('#cloudServer').inputValue(),origin);
    assert.equal(await $('#cloudToken').getAttribute('type'),'password');
    await status('off');
    await closed();
    await open();
    await page.waitForTimeout(400);
    assert.equal(requests.length,0);
    console.log('PASS sync disabled by default and same-origin address prefilled');

    const firstStream=watchStream();
    await $('#cloudToken').fill(token);
    await $('#cloudEnabled').check();
    await waitRev(rev1);
    const eventResponse=await firstStream;
    assert.equal(await eventResponse.request().headerValue('authorization'),null);
    assert.ok(!eventResponse.url().includes(token));
    assert.equal(eventResponse.fromServiceWorker(),false);
    await status('ready');
    await fs.mkdir(screenshots,{recursive:true});
    await verifyFits('.cloud-settings');
    await page.screenshot({path:path.join(screenshots,'meridian-cloud-settings-'+engine+'.png')});
    await page.setViewportSize({width:320,height:650});
    await verifyFits('.cloud-settings');
    await page.setViewportSize(mobile.viewport);
    const beforeImport=await local();
    const newerBackup={...beforeImport,tasks:beforeImport.tasks.map(t=>({...t,futureField:1}))};
    await $('#importFile').setInputFiles({name:'newer.json',mimeType:'application/json',
      buffer:Buffer.from('\uFEFF'+JSON.stringify(newerBackup))});
    await $('#toast').filter({hasText:/请更新 Meridian/}).waitFor();
    assert.ok(await $('#prompt').isHidden());
    assert.deepEqual(await local(),beforeImport);
    assert.equal((await remote()).rev,rev1);
    console.log('PASS unknown v1 backup field prevents replacement while sync is enabled');
    await $('#sheetCancel').tap();
    await page.getByText(phoneTask.title,{exact:true}).first().waitFor();
    console.log('PASS authenticated first sync and ticket SSE without credentials in the URL');

    // Rotate credentials only on the plan endpoint while the original SSE is live.
    for(const code of [401,403]){
      assert.equal(streams.size,1);
      await denyPlan(code);
      await page.evaluate(()=>Mobile.sync.retry());
      await page.waitForFunction(()=>Mobile.sync.status.kind==='error');
      await expectDisconnected();
      await open();
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(()=>window.denials),1);
      assert.equal(streams.size,0);
      const recovered=watchStream();
      await page.evaluate(()=>{window.restoreFetch();Mobile.sync.retry();});
      await recovered;
      await page.waitForFunction(()=>Mobile.sync.status.kind==='ready');
    }
    console.log('PASS active SSE stops after plan 401/403, stays stopped on pageshow and resumes on retry');

    const newTask=task('电脑新增日程','12');
    const marker={...P.blankMarker(day+'T12:45'),title:'电脑新增时间点'};
    const ssePull=page.waitForResponse(res=>planPath(res.url())&&res.status()===200);
    let rev2=await put({...initial,tasks:[...initial.tasks,newTask],markers:[marker]},rev1);
    assert.equal((await ssePull).fromServiceWorker(),false);
    await page.getByText(newTask.title,{exact:true}).first().waitFor({timeout:1200});
    await page.getByText(marker.title,{exact:true}).first().waitFor();
    await waitRev(rev2);
    if(engine!=='webkit'){
      const cached=await page.evaluate(async()=>{
        const keys=await caches.keys();
        return (await Promise.all(keys.map(async key=>(await (await caches.open(key)).keys()).map(req=>req.url)))).flat();
      });
      assert.ok(cached.length>0&&cached.every(url=>!new URL(url).pathname.startsWith('/api/')));
    }
    console.log('PASS foreground SSE pulls task and marker with API outside the service worker cache');

    assert.equal(streams.size,1);
    const close=once([...streams][0],'close');
    await closed();
    await close;
    const restart=watchStream();
    const unchanged=conditional(rev2);
    await open();
    await unchanged;
    await restart;
    const reconnect=watchStream();
    for(const stream of streams)stream.destroy();
    await reconnect;
    console.log('PASS pagehide closes SSE, pageshow checks ETag, and a broken stream reconnects');

    const visibility=hidden=>page.evaluate(hidden=>{
      if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
      else delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },hidden);
    // Simulate a WebKit request whose promise stays frozen after pagehide.
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>{
        if(new URL(url,location.href).pathname!=='/api/plan')return original(url,options);
        window.fetch=original;
        window.frozenSignal=options.signal;
        return new Promise(()=>{});
      };
      Mobile.sync.retry();
    });
    await page.waitForFunction(()=>window.frozenSignal);
    const hiddenStreamClosed=once([...streams][0],'close');
    await closed();
    await visibility(true);
    await hiddenStreamClosed;
    assert.equal(await page.evaluate(()=>window.frozenSignal.aborted),true);
    const background=await remote();
    rev2=await put({...background.plan,markers:[...background.plan.markers,
      {...P.blankMarker(day+'T15:00'),title:'后台新增时间点'}]},background.rev);
    assert.equal(await page.getByText('后台新增时间点',{exact:true}).count(),0);
    const visibleStream=watchStream();
    await visibility(false);
    await visibleStream;
    await waitRev(rev2);
    await page.getByText('后台新增时间点',{exact:true}).first().waitFor();
    console.log('PASS pagehide aborts a frozen request and visibility alone restores sync and SSE');

    await $('[data-edit="'+phoneTask.id+'"]').first().tap();
    const firstUpdate=page.waitForResponse(res=>planPath(res.url())&&res.status()===200);
    const beforePair=await remote();
    const interim=replaceTitle(beforePair.plan,desktopTask.id,'连存第一版');
    const firstRev=await put(interim,rev2);
    await firstUpdate;
    await page.waitForFunction(()=>Mobile.sync.status.kind==='pending');
    rev2=await put(replaceTitle(interim,desktopTask.id,'连存第二版'),firstRev);
    await page.waitForTimeout(350);
    assert.equal(await $('#titleField').inputValue(),phoneTask.title);
    await $('#sheetCancel').tap();
    await waitRev(rev2);
    await page.getByText('连存第二版',{exact:true}).first().waitFor();
    console.log('PASS second SSE revision queued while first result waits for editor dismissal');

    // Delay returning the first GET until the second SSE debounce fires.
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!=='/api/plan')return original(url,options);
        window.fetch=original;
        const response=await original(url,options);
        await new Promise(resolve=>{window.releasePull=resolve;});
        return response;
      };
    });
    const slow=await remote();
    const editA=replaceTitle(slow.plan,desktopTask.id,'请求中第一版');
    const revA=await put(editA,slow.rev);
    await page.waitForFunction(()=>!!window.releasePull);
    rev2=await put(replaceTitle(editA,desktopTask.id,'请求中第二版'),revA);
    await page.waitForTimeout(350);
    await page.evaluate(()=>window.releasePull());
    await waitRev(rev2);
    await page.getByText('请求中第二版',{exact:true}).first().waitFor();
    console.log('PASS second SSE revision queued while the first GET is in flight');

    await context.setOffline(true);
    await edit(phoneTask.id,'手机离线修改');
    await save();
    assert.equal((await local()).tasks.find(t=>t.id===phoneTask.id).title,'手机离线修改');
    await $('#settings').tap();
    await status('offline');
    await $('#sheetCancel').tap();
    const beforeMerge=await remote();
    const desktopRev=await put(replaceTitle(beforeMerge.plan,desktopTask.id,'电脑并行修改'),beforeMerge.rev);
    if(engine!=='webkit')await page.reload();
    const stalePut=page.waitForResponse(res=>planPath(res.url())&&res.request().method()==='PUT'&&res.status()===409);
    const mergedPut=page.waitForResponse(res=>planPath(res.url())&&res.request().method()==='PUT'&&res.status()===200);
    const firstAfterOffline=page.waitForRequest(req=>planPath(req.url()));
    await context.setOffline(false);
    assert.equal((await firstAfterOffline).method(),'PUT');
    assert.equal(await (await stalePut).request().headerValue('if-match'),rev2);
    assert.equal(await (await mergedPut).request().headerValue('if-match'),desktopRev);
    await page.getByText('电脑并行修改',{exact:true}).first().waitFor();
    const merged=await remote();
    await waitRev(merged.rev);
    assert.equal(merged.plan.tasks.find(t=>t.id===phoneTask.id).title,'手机离线修改');
    console.log('PASS offline edits merge against a concurrent remote edit after 409'+(engine==='webkit'?'':' and survive offline reload'));

    await edit(phoneTask.id,'手机冲突草稿');
    const draftPull=page.waitForResponse(res=>planPath(res.url())&&res.status()===200);
    const conflictRev=await put(replaceTitle(merged.plan,phoneTask.id,'电脑冲突修改'),merged.rev);
    await draftPull;
    assert.equal(await $('#titleField').inputValue(),'手机冲突草稿');
    assert.equal(await $('#cloudConflict').evaluate(dialog=>dialog.open),false);
    await save();
    await conflict();
    assert.equal((await local()).tasks.find(t=>t.id===phoneTask.id).title,'手机冲突草稿');
    await verifyFits('#cloudConflict');
    await page.screenshot({path:path.join(screenshots,'meridian-cloud-conflict-'+engine+'.png')});
    await page.setViewportSize({width:320,height:650});
    await verifyFits('#cloudConflict');
    await page.setViewportSize(mobile.viewport);
    for(const button of ['#cloudKeepLocal','#cloudUseRemote','#cloudExport'])
      assert.ok(await $(button).isEnabled());
    const download=page.waitForEvent('download');
    await $('#cloudExport').tap();
    const backup=await fs.readFile(await (await download).path(),'utf8');
    assert.ok(!backup.includes(token)&&!backup.includes(origin));
    assert.ok(!Object.hasOwn(JSON.parse(backup),'serverUrl')&&!Object.hasOwn(JSON.parse(backup),'token'));
    assert.equal(JSON.parse(backup).tasks.find(t=>t.id===phoneTask.id).title,'手机冲突草稿');
    assert.equal((await remote()).rev,conflictRev);
    assert.equal(streams.size,1);
    await denyPlan(403);
    await $('#cloudKeepLocal').tap();
    await $('#cloudConflictError').filter({hasText:/密钥/}).waitFor();
    await expectDisconnected();
    assert.equal((await remote()).rev,conflictRev);
    await page.evaluate(()=>window.restoreFetch());
    const resolvedStream=watchStream();
    await $('#cloudUseRemote').tap();
    await $('#cloudConflict[open]').waitFor({state:'hidden'});
    await resolvedStream;
    await waitRev(conflictRev);
    assert.equal((await local()).tasks.find(t=>t.id===phoneTask.id).title,'电脑冲突修改');
    console.log('PASS editor draft survives SSE conflict; export excludes credentials; adopting remote works');

    // A second browser has an existing, unrelated local plan on first bind.
    const second=await browser.newContext(mobile);
    const newcomer=await second.newPage();
    const newcomerPlan=P.validate({...P.initial(),tasks:[task('另一台手机原有事项','14')]});
    newcomer.on('pageerror',error=>errors.push(error.message));
    await newcomer.addInitScript(({key,plan})=>localStorage.setItem(key,JSON.stringify(plan)),{key,plan:newcomerPlan});
    await newcomer.goto(origin);
    await newcomer.locator('#settings').tap();
    await newcomer.locator('#cloudToken').fill(token);
    await newcomer.locator('#cloudEnabled').check();
    await newcomer.locator('#cloudConflict[open]').waitFor();
    const changedRev=await put(replaceTitle((await remote()).plan,phoneTask.id,'等待确认期间电脑又改动'),conflictRev);
    await newcomer.locator('#cloudKeepLocal').tap();
    await newcomer.getByText('云端日程在处理期间有更新，请重新选择。').waitFor();
    assert.equal((await remote()).rev,changedRev);
    await newcomer.locator('#cloudKeepLocal').tap();
    await newcomer.locator('#cloudConflict[open]').waitFor({state:'hidden'});
    assert.deepEqual((await remote()).plan,newcomerPlan);
    await second.close();
    console.log('PASS first-bind divergence protects local data and overwrite requires the exact confirmed revision');

    await $('#settings').tap();
    await status('ready');
    for(const code of [401,403]){
      await closed();
      await page.evaluate(code=>{
        const original=window.fetch;
        window.restoreFetch=()=>{window.fetch=original;};
        window.denials=0;
        window.fetch=(url,options)=>{
          const parsed=new URL(url,location.href);
          if(parsed.pathname==='/api/events'&&parsed.searchParams.has('ticket')===(code===403)){
            window.denials++;
            return Promise.resolve(new Response('',{status:code}));
          }
          return original(url,options);
        };
      },code);
      await open();
      await status('error');
      await closed();
      await open();
      await page.waitForTimeout(1250);
      assert.equal(await page.evaluate(()=>window.denials),1);
      await page.evaluate(()=>window.restoreFetch());
      const recovered=watchStream();
      await $('#cloudNow').tap();
      await recovered;
      await status('ready');
    }
    await $('#sheetCancel').tap();
    console.log('PASS ticket 401 and stream 403 stop reconnects until manual retry');

    const lastGood=await remote();
    await waitRev(lastGood.rev);
    const future={...lastGood.plan,version:2,futureField:'must survive'};
    const incompatibleRev=await put(future,lastGood.rev,{raw:true});
    await conflict();
    await page.getByText(/此版本无法读取/).waitFor();
    await $('#cloudUseRemote').tap();
    await page.getByText('请更新 Meridian 后再采用这份云端日程。').waitFor();
    assert.deepEqual(await remote(),{plan:future,rev:incompatibleRev});
    assert.deepEqual(await local(),lastGood.plan);
    await $('#cloudLater').tap();
    await $('#settings').tap();
    await status('conflict');
    await $('#cloudToken').fill(token+'-changed');
    await $('#cloudNow').waitFor();
    assert.ok(await $('#cloudNow').isEnabled());
    await $('#cloudToken').fill(token);
    await $('#cloudReview').tap();
    await conflict();
    console.log('PASS incompatible remote snapshot is protected and a dismissed conflict can be reopened');
    await $('#cloudLater').tap();
    await $('#cloudEnabled').uncheck();
    await status('off');
    const disabledCount=requests.length;
    await closed();
    await open();
    await page.waitForTimeout(400);
    assert.equal(requests.length,disabledCount);
    console.log('PASS disabling sync closes the connection and subsequent foregrounding makes no API requests');
    assert.deepEqual(errors,[]);
    console.log('Screenshots at '+screenshots);
  }finally{
    await browser?.close();
    server.close();
    server.closeAllConnections();
    await fs.rm(path.join(dir,'data'),{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
