'use strict';
const assert=require('node:assert/strict');
const P=require('../../src/model');
const F=require('./profiles.cjs');
const install=require('./page.cjs');
const key='shiyu.planner.v1';

async function open({browser,target,origin},plan,cloud,offline=false){
  const desktop=target==='desktop';
  const context=await browser.newContext({viewport:desktop?{width:1440,height:920}:{width:390,height:844},
    isMobile:!desktop,hasTouch:!desktop,locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:1});
  const errors=[];
  await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(String(e)));
  page.setDefaultTimeout(15000);
  await page.goto(origin+'/blank');
  await page.evaluate(({key,raw,cloud})=>{
    localStorage.setItem(key,raw);
    if(cloud)localStorage.setItem(key+'.cloud',cloud);
  },{key,raw:P.serialize(plan),cloud});
  await page.addInitScript(install,{desktop,seed:F.seed,fixed:F.now});
  if(offline)await page.addInitScript(()=>Object.defineProperty(navigator,'onLine',{value:false}));
  await page.goto(origin+(desktop?'/Meridian.html':'/'));
  try{
    const start=await page.evaluate(()=>Promise.race([window.perfRun.ready,
      new Promise((_,reject)=>setTimeout(()=>reject(Error('planner startup timeout')),10000))]));
    assert.deepEqual(errors,[]);
    assert.equal(start.tasks,plan.tasks.length);
    assert.ok(start.week&&start.phases.parse>=0);
    return {page,context,errors,start};
  }catch(e){console.error(errors);await context.close();throw e;}
}
async function memory(page,cdp){
  const elements=await page.evaluate(()=>document.getElementsByTagName('*').length);
  if(!cdp)return {elements};
  const before=await cdp.send('Runtime.getHeapUsage');
  await cdp.send('HeapProfiler.collectGarbage');
  const after=await cdp.send('Runtime.getHeapUsage');
  const {nodes}=await cdp.send('Memory.getDOMCounters');
  return {elements,nodes,used:before.usedSize,live:after.usedSize};
}
async function drag(page,resize){
  const card=page.locator('.event[data-id=t0]'+(resize?' [data-edge=end]':''));
  const rect=await card.boundingBox();
  const x=rect.x+rect.width*.4, y=rect.y+rect.height*.5;
  await page.mouse.move(x,y);
  await page.evaluate(()=>perfRun.begin());
  await page.mouse.down();
  await page.mouse.move(x,y+30,{steps:6});
  await page.evaluate(()=>{
    document.addEventListener('pointerup',()=>{perfRun.release=performance.now();},{once:true,capture:true});
    window.addEventListener('pointerup',()=>{perfRun.handler=performance.now()-perfRun.release;},{once:true});
  });
  await page.mouse.up();
  const result=await page.evaluate(async()=>{
    const timing=await perfRun.end(perfRun.handler);
    return {...timing,drop:performance.now()-perfRun.release};
  });
  assert.ok(result.sync>=0);
  return result;
}
async function round(plan,opts){
  const {page,context,errors,start}=await open(opts,plan);
  const desktop=opts.target==='desktop';
  try{
    const cdp=opts.target==='webkit'?null:await context.newCDPSession(page);
    const result={start,initial:await memory(page,cdp)};
    const measure=(op,arg)=>page.evaluate(args=>perfRun.measure(args),[op,arg]);
    for(const op of ['move','resize']){
      result[op]=desktop?await drag(page,op==='resize'):await measure(op);
      if(result[op].failure){
        assert.ok(result[op].preserved);
        assert.equal(result[op].draft,op==='move'?'09:30':'11:00');
        continue;
      }
      const task=await page.evaluate(()=>perfRun.plan().tasks[0]);
      assert.equal(task.start,F.today+'T09:30');
      assert.equal(task.duration,op==='move'?60:90);
    }
    if(desktop)await page.waitForTimeout(180); // post-drag click suppression
    result.check=await measure('check');
    if(result.check.failure)assert.ok(result.check.preserved);
    else assert.ok(await page.evaluate(()=>perfRun.plan().tasks[0].done));
    result.month=await measure('month');
    assert.equal(result.month.days,42);
    result.memos=await measure('memos');
    assert.ok(result.memos.cards);
    result.scroll=await measure('scroll');
    assert.ok(result.scroll.distance>0);
    result.scrolled=await memory(page,cdp);
    result.filter=await measure('filter');
    await page.evaluate(()=>perfRun.click('[data-memo-tag=""]'));
    result.walk=await measure('walk');
    assert.equal(result.walk.cards,1);
    await page.evaluate(d=>perfRun.click(d?'[data-memo-return]':'[data-memo-exit]'),desktop);
    for(const op of ['related','cached']){
      result[op]=await measure('related');
      await page.evaluate(d=>perfRun.click(d?'[data-memo-related]':'#sheetCancel'),desktop);
    }
    result.indexed=await memory(page,cdp);
    result.week=await measure('week');
    result.counts=await page.evaluate(()=>perfRun.counters);
    assert.ok(result.counts.grid&&result.counts.tree&&result.counts.steps&&result.counts.related===2);
    if(desktop){
      await page.evaluate(async()=>{
        await perfRun.begin();
        document.addEventListener('keydown',e=>{
          if(e.key==='k')perfRun.press=performance.now();
        },true);
        window.addEventListener('keydown',e=>{
          if(e.key==='k')perfRun.handled=performance.now()-perfRun.press;
        });
      });
      await page.keyboard.press('Control+k');
      result.all=await page.evaluate(()=>perfRun.end(perfRun.handled));
      assert.ok(result.all.sync>=0);
    }else result.all=await measure('all');
    result.all.elements=await page.evaluate(()=>document.getElementsByTagName('*').length);
    const hits=await page.locator(desktop?'#results .result':'.results [data-edit]').count();
    assert.equal(hits,Math.min(60,plan.tasks.length));
    assert.equal(await page.locator(desktop?'#libraryCount':'#resultCount').innerText(),plan.tasks.length+' 项');
    result.queries=[];
    for(const q of ['模电','线代','电磁学','机器人','模电','线代','电磁学','机器人']){
      const row=await measure('query',q);
      const total=plan.tasks.filter(t=>t.title.includes(q)).length;
      assert.equal(row.hits,Math.min(60,total));
      assert.equal(await page.locator(desktop?'#libraryCount':'#resultCount').innerText(),total+' 项');
      result.queries.push(row);
    }
    assert.deepEqual(errors,[]);
    return result;
  }catch(e){console.error(errors,await page.evaluate(()=>({notes:document.querySelector('#toast')?.innerText,
    counters:window.perfRun?.counters})));throw e;}
  finally{await context.close();}
}

async function bench(plan,opts){
  const samples=[];
  for(let i=0;i<opts.rounds;i++){
    const result=await round(plan,opts);
    for(const op of ['move','resize','check'])assert.ok(!result[op].failure,opts.target+' '+op+' did not persist');
    samples.push(result);
  }
  return samples;
}
module.exports={bench,limits:(bounds,opts)=>require('./limits.cjs')(bounds,opts,open)};
