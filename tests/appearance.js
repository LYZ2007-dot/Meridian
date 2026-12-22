'use strict';
const {chromium}=require('playwright');
const path=require('node:path');
const assert=require('node:assert/strict');
const {setPlan,weekPlan}=require('./week-plan');
const url=require('node:url').pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const dest=process.env.SHIYU_TEST||require('node:os').tmpdir();
const scale=Number(process.env.SHIYU_SCALE||1);
(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:920},locale:'zh-CN',deviceScaleFactor:scale});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    // Use the desktop layout with isolated browser storage for screenshots.
    await page.addInitScript(()=>{
      window.__SHIYU_DESKTOP__=true;
      window.chrome.webview={hostObjects:{sync:{}},addEventListener(){},postMessage(){}};
    });
    await page.clock.setFixedTime(new Date(2026,11,18,11,35));
    await page.goto(url);
    const plan=weekPlan();
    plan.tasks.find(t=>t.title==='复习矩阵求逆').deadline='2026-12-18T15:30';
    plan.tasks.find(t=>t.title==='写课程论文').deadline='2026-12-20T18:00';
    await setPlan(page,plan);
    assert.equal(await page.getAttribute('html','data-theme'),'paper');
    await page.locator('.event').filter({hasText:'羽毛球'}).locator('.task-cross').click();
    for(const item of [page.locator('.event').filter({hasText:'项目例会'}),page.locator('.task-row').filter({hasText:'弄懂条件概率'})]){
      await item.dblclick();
      await page.locator('.editor-highlight input').check();
      await page.locator('#editor .primary').click();
    }
    const tasks=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')).tasks);
    const before=await tasks();
    for(const theme of ['clear','paper','focus']){
      await page.click('#settingsBtn');
      await page.click('[data-appearance="'+theme+'"]');
      await page.click('#settings .primary');
      await page.mouse.move(1,1);
      await page.reload();
      assert.equal(await page.getAttribute('html','data-theme'),theme);
      assert.equal(await page.getAttribute('html','data-done-style'),'check');
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForTimeout(180);
      assert.equal(await page.locator('.event').count(),13);
      assert.equal(await page.locator('.deadline-line').count(),2);
      assert.equal(await page.locator('.column').first().evaluate(el=>getComputedStyle(el).cursor),'default');
      assert.equal(await page.locator('svg.done-stamp').count(),2);
      assert.equal(await page.locator('.incomplete-stamp').count(),1);
      assert.equal(await page.locator('.event .highlight-frame').count(),1);
      assert.ok(await page.locator('#inbox .highlight-frame').count()>=2);
      assert.equal(await page.locator('#windowControls').isVisible(),true);
      assert.equal(await page.locator('#progress,#sideProgress').count(),0);
      const groupRule=await page.locator('#inbox .group').first().evaluate(el=>getComputedStyle(el,'::after').borderImageSource);
      assert.equal(groupRule.includes('data:image/svg+xml;base64,'),theme==='paper');
      const followsRows=await page.locator('#inbox').evaluate(list=>{
        const tops=()=>[...list.querySelectorAll('.group-top')].map(el=>el.getBoundingClientRect().top);
        list.scrollTop=0;
        const start=tops();
        for(const offset of [72,300]){
          list.scrollTop=offset;
          if(!list.scrollTop||tops().some((top,i)=>Math.abs(start[i]-top-list.scrollTop)>1))return false;
        }
        list.scrollTop=0;
        return true;
      });
      assert.ok(followsRows,theme+' 分组标题应随清单滚出视野');
      assert.equal(await page.locator('.event-name b').first().evaluate(e=>getComputedStyle(e).fontSize),'18px');
      assert.deepEqual(await tasks(),before);
      await page.screenshot({path:path.join(dest,theme+(scale===1?'':'-large')+'.png')});
      for(const width of [830,940,980,1024,1180,1231,1440]){
        await page.setViewportSize({width,height:920});
        const layout=await page.evaluate(()=>{
          const rect=s=>document.querySelector(s).getBoundingClientRect();
          return [rect('#newTask').right,rect('#windowControls').left,rect('#windowControls').right,rect('.nav').right,rect('#undo').left];
        });
        const [end,controls,right,nav,undo]=layout;
        assert.ok(end<=controls+1 && right<=width+1 && nav<=undo+1,theme+' '+width+' '+layout);
      }
      console.log('PASS '+theme+' 窗口按钮与日历工具栏，830–1440 像素');
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
