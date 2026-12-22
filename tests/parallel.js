'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const P=require('../src/model');
const {setPlan}=require('./week-plan');
const url=require('node:url').pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const dir=process.env.SHIYU_TEST||require('node:os').tmpdir();
const make=(title,color)=>({...P.blank(),title,color});
const pair=[make('复习条件概率',0),make('模电作业',2)];
const trio=[make('整理读书笔记',0),make('写实验报告',2),make('给家里打电话',1)];
const same=[make('概率论作业',2),make('准备小组汇报',2)];
const slot=(id,day,hours,tasks)=>({
  id,title:'',start:'2026-12-'+day+'T'+hours[0],end:'2026-12-'+day+'T'+hours[1],
  items:tasks.map(t=>({taskId:t.id,...(t===trio[1]?{progress:'已整理好实验数据'}:{})}))
});
const plan={...P.initial(),startHour:13,zoom:84,tasks:[...pair,...trio,...same],sessions:[
  slot('pair',19,['14:00','18:00'],pair),slot('trio',20,['13:30','18:30'],trio),slot('same',21,['14:30','17:30'],same)
]};
(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1150,height:703},locale:'zh-CN',deviceScaleFactor:1.5});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const $=s=>page.locator(s);
  const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
  try{
    await page.clock.setFixedTime(new Date(2026,11,19,20,0));
    await page.goto(url);
    for(const [theme,zoom] of [['paper',84],['clear',60],['focus',44]]){
      await setPlan(page,{...plan,theme,zoom});
      await $('[data-count="3"]').click();
      await page.mouse.move(3,5);
      await page.evaluate(()=>document.fonts.ready);
      const result=await $('.bundle').evaluateAll(cards=>cards.map(card=>{
        const rows=[...card.querySelectorAll('.session-strip')];
        const bounds=card.getBoundingClientRect();
        const joins=[...card.querySelectorAll('.session-blend')];
        const heights=rows.map(r=>r.getBoundingClientRect().height);
        const footer=card.querySelector('.session-footer');
        return {n:rows.length,heights,filled:heights.reduce((a,b)=>a+b)+footer.offsetHeight,
          height:card.offsetHeight,
          aligned:rows.every(r=>r.getBoundingClientRect().left===bounds.left&&getComputedStyle(r,'::before').width==='3px'),
          colours:rows.every(r=>getComputedStyle(r,'::before').getPropertyValue('--color')===getComputedStyle(r).getPropertyValue('--color')),
          blends:joins.filter(j=>[getComputedStyle(j),getComputedStyle(j,'::before')].every(c=>c.backgroundImage.startsWith('linear-gradient'))).length,
          overflowing:rows.some(r=>r.scrollHeight>r.clientHeight+1||r.scrollWidth>r.clientWidth+1)};
      }));
      assert.deepEqual(result.map(r=>r.n),[2,3,2]);
      for(const r of result){
        assert.ok(Math.max(...r.heights)-Math.min(...r.heights)<.1);
        assert.ok(Math.abs(r.filled-r.height)<1);
        assert.ok(r.aligned);
        assert.equal(r.blends,r.n-1);
        assert.ok(r.colours&&!r.overflowing);
      }
      if(theme==='paper')await $('#calendar').screenshot({path:path.join(dir,'parallel-cards.png')});
    }
    console.log('PASS 三种外观和行高，两项、三项、同色、带进度的并列事项均分整块，单条左边线和底色同步渐变');
    const handle=await $('[data-session="trio"] .session-edge-grip').boundingBox();
    await page.mouse.move(handle.x+6,handle.y+56);
    await page.mouse.down();
    await page.mouse.move(handle.x+6,handle.y+100,{steps:8});
    await page.mouse.up();
    const moved=await read();
    assert.equal(moved.sessions[1].start,'2026-12-20T14:30');
    assert.deepEqual(moved.sessions[1].items,plan.sessions[1].items);
    await page.keyboard.press('Control+z');
    assert.deepEqual((await read()).sessions,plan.sessions);
    console.log('PASS 拖动竖线能移动整组，保留各项进度，可撤销');
    const one=P.scheduled(make('复习高等数学',0),'2026-12-19T14:00','2026-12-19T18:00');
    const comparison={...plan,tasks:[one,...pair,...trio],sessions:[
      slot('two',20,['14:00','18:00'],pair),slot('three',21,['14:00','18:00'],trio)
    ]};
    for(const theme of ['paper','clear','focus','blue']){
      await setPlan(page,{...comparison,theme});
      await $('[data-count="3"]').click();
      await page.mouse.move(1,1);
      await page.evaluate(()=>document.fonts.ready);
      const [base,...others]=await $('.event').evaluateAll(cards=>cards.map(card=>{
        const style=getComputedStyle(card.querySelector('.session-strip')||card,'::before');
        const end=getComputedStyle(card.querySelector('.session-footer')||card,'::before');
        return [style.width,style.backgroundColor,style.opacity,style.borderTopRightRadius,
          parseFloat(style.left),parseFloat(style.top),parseFloat(end.bottom)];
      }));
      assert.equal(others.length,2);
      for(const edge of others)assert.deepEqual(edge,base,theme);
      if(theme==='paper'){
        assert.equal(base[0],'3px');
        assert.deepEqual(base.slice(4),[0,0,0]);
        await $('#calendar').screenshot({path:path.join(dir,'parallel-edges.png')});
      }
    }
    await setPlan(page,{...comparison,sessions:[comparison.sessions[0],slot('five',21,['14:00','18:00'],[...pair,...trio])]});
    await $('[data-count="3"]').click();await page.mouse.move(1,1);
    const joined=$('[data-session="five"]');
    assert.ok(await joined.locator('.session-strip').evaluateAll(rows=>rows.length===5&&rows.every(row=>getComputedStyle(row,'::before').width==='3px')));
    assert.ok(await joined.locator('.session-blend').evaluateAll(joins=>joins.length===4&&joins.every(j=>getComputedStyle(j,'::before').backgroundImage.startsWith('linear-gradient'))));
    await $('#calendar').screenshot({path:path.join(dir,'parallel-joined.png')});
    console.log('PASS 四种外观中单线与普通事项的边线一致，五项与两项同样使用分段渐变单线');
    const groups=[
      [make('复习矩阵求逆',0),pair[1],make('整理书单',1)],
      trio,
      [pair[0],same[1],make('取快递',1)]
    ];
    const inkPlan={...plan,tasks:groups.flatMap((tasks,i)=>tasks.map((t,j)=>({...t,done:i===2||j===1||(i===1&&j===0)}))),
      sessions:groups.map((tasks,i)=>slot('ink'+i,19+i,['14:00','18:00'],tasks))};
    await setPlan(page,inkPlan);
    await $('[data-count="3"]').click();await page.mouse.move(1,1);
    await page.evaluate(()=>document.fonts.ready);
    const card=i=>$('[data-session="ink'+i+'"]');
    // Default green checkmark mode: each completed row shows its own green checkmark.
    assert.equal(await page.getAttribute('html','data-done-style'),'check');
    assert.equal(await card(0).locator('svg.done-stamp').count(),1);
    assert.equal(await card(0).locator('.session-strip').nth(1).locator('svg.done-stamp').count(),1);
    assert.equal(await card(0).locator('.completed-run,.completed-card').count(),0);
    assert.equal(await card(1).locator('svg.done-stamp').count(),2);
    assert.equal(await card(1).locator('.session-strip').nth(2).locator('svg.done-stamp').count(),0);
    assert.equal(await card(2).locator('svg.done-stamp').count(),3);
    await $('#calendar').screenshot({path:path.join(dir,'parallel-completion-check.png')});
    await card(2).locator('[data-done]').nth(1).click();
    assert.equal(await card(2).locator('svg.done-stamp').count(),2);
    assert.equal(await card(2).locator('.session-strip').nth(1).locator('svg.done-stamp').count(),0);
    await page.keyboard.press('Control+z');
    assert.equal(await card(2).locator('svg.done-stamp').count(),3);
    console.log('PASS 并列事项默认对勾模式：单项、相邻多项、整组完成、取消中间一项与撤销还原');
    // Switch to green slash mode in settings: live refresh preserves gradient fades and continuous card stripes.
    await $('#settingsBtn').click();
    await $('[data-done-choice="slash"]').click();
    await $('#settings .primary').click();
    await page.mouse.move(1,1);
    assert.equal(await page.getAttribute('html','data-done-style'),'slash');
    const checkInk=async(i,start,end)=>{
      const rows=card(i).locator('.session-strip');
      const top=await rows.nth(start).boundingBox(),bottom=await rows.nth(end).boundingBox();
      const paint=card(i).locator('.completed-run');
      const bounds=await paint.boundingBox();
      assert.ok(Math.abs(bounds.y-top.y)<1&&Math.abs(bounds.y+bounds.height-bottom.y-bottom.height)<1);
      assert.ok(await paint.evaluate(el=>getComputedStyle(el).maskImage.includes('linear-gradient')));
      assert.equal(await paint.evaluate(el=>el.classList.contains('fade-top')),start>0);
      assert.equal(await card(i).locator('.done-stamp').count(),1);
    };
    await checkInk(0,1,1);
    await checkInk(1,0,1);
    assert.equal(await card(2).locator('.done-stamp').count(),1);
    assert.deepEqual(await card(2).locator('.done-stamp').boundingBox(),await card(2).boundingBox());
    await $('#calendar').screenshot({path:path.join(dir,'parallel-completion.png')});
    await card(2).locator('[data-done]').nth(1).click();
    assert.equal(await card(2).locator('.completed-run').count(),2);
    assert.equal(await card(2).locator('.completed-card').count(),0);
    await page.keyboard.press('Control+z');
    assert.equal(await card(2).locator('.completed-card').count(),1);
    assert.deepEqual(errors,[]);
    console.log('PASS 并列事项斜线模式：单项边缘淡出、相邻两项共享斜线、整组完成覆盖整卡、取消中间一项后分开和撤销还原');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
