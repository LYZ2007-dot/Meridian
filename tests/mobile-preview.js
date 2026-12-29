'use strict';
// Capture the real touch interface with fictional records. No live planner data is accessed.
const fs=require('node:fs');
const path=require('node:path');
const {webkit,chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const {openMock}=require('./helpers/mock-openai.cjs');
const F=require('./helpers/v21-fixtures.cjs');
const engine=process.env.SHIYU_BROWSER||'webkit';
const P=require('../src/model');
const {weekPlan}=require('./week-plan');
const day='2026-12-18';
const slot=(title,color,h,m,minutes,location)=>{
  const start=h*60+m;
  return P.scheduled({...P.blank(),title,color,location},P.stamp(day,start),P.toPoint(day,start+minutes));
};
async function main(){
  const plan=weekPlan();
  plan.showOverdue=false;
  plan.tasks=plan.tasks.filter(t=>t.start?.slice(0,10)!==day);
  plan.tasks.push(
    slot('项目例会',0,9,30,90,'会议室 A'),
    slot('和嘉宁吃午饭',1,11,45,60,'一食堂二楼'),
    {...slot('写课程论文',2,14,30,120,'图书馆'),notes:'整理访谈记录，完成初稿。',deadline:'2026-12-20T18:00'},
    slot('沿江骑行',1,17,30,60,'滨江步道'),
    slot('复习概率论',0,20,0,90,'自习室')
  );
  plan.tasks[0].starred=true;
  plan.tasks[1].deadline=day+'T15:30';
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
  try{
    const page=await browser.newPage({viewport:{width:1286,height:880},locale:'zh-CN',
      timezoneId:'Asia/Shanghai',deviceScaleFactor:2,reducedMotion:'reduce'});
    const html=fs.readFileSync(path.resolve(__dirname,'../ios/Zhaomu/Web/index.html'),'utf8');
    await page.clock.setFixedTime(new Date(day+'T10:20:00+08:00'));
    await page.setContent(`<style>
      body{background:#e8e3da;display:flex;align-items:center;justify-content:center;margin:0;height:100%;gap:24px}
      iframe{width:390px;height:812px;background:#faf7ef;border-radius:28px;border:1px solid #ccc2b2;box-shadow:0 7px 20px #39220e16}
      </style><iframe></iframe><iframe></iframe><iframe></iframe>`);
    await page.evaluate(({html,plan})=>{
      // srcdoc has no origin of its own. Feed the sample through the same read interface as the app.
      const bridge='<script>window.webkit={messageHandlers:{planner:{postMessage:async()=>'+JSON.stringify(JSON.stringify(plan))+'}}}</script>';
      for(const frame of document.querySelectorAll('iframe'))frame.srcdoc=html.replace('<body>','<body>'+bridge);
    },{html,plan});
    const [,agenda,todo,editor]=page.frames();
    await agenda.getByText('项目例会',{exact:true}).waitFor();
    await todo.locator('[data-tab=tasks]').click();
    await editor.getByText('写课程论文',{exact:true}).click();
    await editor.locator('#deadlineTime').waitFor();
    await page.screenshot({path:path.resolve(process.env.SHIYU_TEST||path.dirname(__dirname),'iPhone界面预览.png')});
    await page.close();
    if(process.env.SHIYU_TEST)await matrix(browser);
  }finally{await browser.close();}
}
async function matrix(browser){
  const fixture=await startAuthFixture({assetsDir:path.resolve(__dirname,'../ios/Zhaomu/Web')});
  const mock=await openMock(),errors=[];
  let frames=0;
  try{
    console.log(engine,browser.version(),process.env.SHIYU_TEST);
    for(const [width,height] of [[320,568],[390,844],[844,390]])for(const colorScheme of ['light','dark']){
      const page=await browser.newPage({...devices['iPhone 13'],viewport:{width,height},locale:'zh-CN',timezoneId:'Asia/Shanghai',
        deviceScaleFactor:1,reducedMotion:'reduce',colorScheme});
      page.setDefaultTimeout(6500);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('console',e=>{if(e.type()==='error')errors.push(e.text().slice(0,100));});
      await page.clock.setFixedTime(new Date(F.expected().now));
      await page.addInitScript(()=>localStorage.setItem('zhaomu.safari.ack','1'));
      await page.goto(fixture.origin);await page.waitForSelector('#app:not([inert])');
      const tap=selector=>page.locator(selector).first().tap();
      const tab=name=>tap('[data-tab='+name+']');
      const shot=async scene=>{
        await page.evaluate(async()=>{await document.fonts.ready;await new Promise(requestAnimationFrame);});
        const issues=await page.evaluate(()=>{
          const result=[];
          const visible=el=>!!el.getClientRects().length&&!!el.offsetHeight;
          for(const el of document.querySelectorAll('html,#app,#top,#nav,#view,#sheetBody,#sheetForm,#mvMonth,#mvMemos,.mv-form,.mv-calendar,.mv-box')){
            if(visible(el)&&el.scrollWidth>el.clientWidth)result.push([el.id||el.className,el.scrollWidth,el.clientWidth]);
          }
          for(const el of document.querySelectorAll('[data-month-day]')){
            if(el.offsetWidth<40||el.offsetHeight<44)result.push(['day',el.offsetWidth,el.offsetHeight]);
          }
          const controls=Array.from(document.querySelectorAll('#nav button,.mv-schedule button,#mvMonth button,#mvMemos button,.mv-month-head button,.mv-form button,.sheet-head button')).filter(visible);
          controls.forEach((el,i)=>{
            const r=el.getBoundingClientRect();
            if(r.left<-.5||r.right>innerWidth+.5||el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1)
              result.push(['cropped',el.outerHTML.slice(0,80),r.width,r.height,el.scrollWidth,el.scrollHeight]);
            for(const other of controls.slice(0,i)){
              if(other.parentElement!==el.parentElement)continue;
              const s=other.getBoundingClientRect();
              if(Math.min(r.right,s.right)>Math.max(r.left,s.left)+.5&&Math.min(r.bottom,s.bottom)>Math.max(r.top,s.top)+.5)
                result.push(['overlap',el.outerHTML.slice(0,70)]);
            }
          });
          return result.slice(0,5);
        });
        const name=`mobile-${engine}-${width}x${height}-paper-${colorScheme}-${scene}`;
        await page.screenshot({path:path.join(process.env.SHIYU_TEST,name+'.png'),animations:'disabled'});
        assert.deepEqual(issues,[],name);
        frames++;
      };
      await tab('month');await shot('empty');
      const sample=F.mixed();
      sample.tasks.forEach((t,i)=>{t.title=['写实验报告','整理元件','复习模拟电路','测试音量'][i];});
      sample.markers[0].title='出门';
      sample.monthlyGoals[0].notes='一边焊接，一边把收音机里听见的声音记下来。';
      for(let i=1;i<=20;i++){
        const d='2026-12-'+String(i).padStart(2,'0');
        sample.tasks.push({...P.blank(),id:'d'+i,title:'读书笔记 '+i,start:d+'T08:00',end:P.stamp(d,480+20*i),duration:20*i,deadline:d});
      }
      sample.memos[2].pinned=true;
      sample.memos[2].annotations=[];
      sample.memos[0].body+=' '+('LongContinuousText'.repeat(110));
      assert.ok(await page.evaluate(p=>Mobile.change(p),sample));
      await tab('agenda');await shot('agenda');
      await tab('tasks');await shot('todo');await tab('all');await shot('library');
      await tab('month');await shot('month');await page.locator('[data-month-goal=goal]').scrollIntoViewIfNeeded();await shot('goals');
      await tap('[data-month-edit]');await shot('goal-edit');await tap('#sheetCancel');
      await tab('memos');await shot('memos');
      await tap('[data-memo-tree]');await shot('tree');await tap('#sheetCancel');
      await tap('[data-memo-year="2026"]');await page.locator('.mv-heat').first().scrollIntoViewIfNeeded();await shot('year');
      await tap('[data-memo-year="0"]');await tap('[data-memo-walk]');await shot('walk');await tap('[data-memo-exit]');
      await page.locator('[data-memo-id=old]').scrollIntoViewIfNeeded();await shot('long-body');
      await tap('[data-memo-id=current] [data-memo-ai]');await page.waitForSelector('[data-ai-copy]:enabled');
      await shot('insight');
      await page.fill('[data-ai-reply]','长回复'.repeat(3300));
      await page.setViewportSize({width,height:Math.min(height,360)});
      for(const selector of ['[data-ai-reply]','[data-ai-save]']){
        await page.locator(selector).scrollIntoViewIfNeeded();
        assert.ok(await page.locator(selector).evaluate(el=>{
          const rect=el.getBoundingClientRect();return rect.top>=0&&rect.bottom<=innerHeight+1;
        }),selector+' unreachable above keyboard');
      }
      await shot('keyboard');await page.setViewportSize({width,height});
      await page.locator('[data-ai-save]').scrollIntoViewIfNeeded();await shot('long-reply');
      await tap('#sheetCancel');await tap('#confirmOK');
      await tap('#settings');await tap('#aiSettings summary');await page.waitForSelector('[data-ai-key]');
      await page.locator('#aiSettings').evaluate(el=>el.scrollIntoView());await shot('settings');
      await tap('#sheetCancel');
      await page.evaluate(async baseUrl=>{
        const {configVersion:v}=await Mobile.ai.getConfig();
        await Mobile.ai.saveConfig({v,config:{baseUrl,model:'local-fixture',customPerspectives:[]},keyAction:'remove'});
      },mock.baseUrl);
      mock.setScenario('cancel');
      await tap('[data-memo-id=current] [data-memo-ai]');await tap('[data-ai-generate]');
      await page.waitForSelector('[data-ai-cancel]');await shot('waiting');
      await tap('[data-ai-cancel]');await page.waitForSelector('[data-ai-cancel]',{state:'hidden'});await tap('#sheetCancel');
      await tap('#add');
      await page.evaluate(()=>{
        document.documentElement.style.fontSize='19px';
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){
          if(key===MobileProfiles.key)throw new DOMException('full','QuotaExceededError');
          set.call(this,key,value);
        };
      });
      await page.fill('#memoComposer','保存失败后，我还能继续编辑这句话。');
      await tap('[data-memo-post]');await page.locator('#toast').filter({hasText:/未保存/}).waitFor();
      await shot('quota');await page.close();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',frames,'frames, light/dark, portrait/landscape, no overflow, cropped or overlapping controls, no console errors');
  }finally{await mock.close();await fixture.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
