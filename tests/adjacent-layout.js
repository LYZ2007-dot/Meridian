'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {pathToFileURL}=require('node:url');
const {chromium,devices}=require('playwright');
const P=require('../src/model');
const {setPlan}=require('./week-plan');

const desktopUrl=pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const mobileUrl=pathToFileURL(path.resolve(__dirname,'../ios/Zhaomu/Web/index.html')).href;
const dir=process.env.SHIYU_TEST||os.tmpdir();
const day1='2026-12-14',day2='2026-12-15',day3='2026-12-16';
const task=(title,day,a,b,color=0)=>P.scheduled({...P.blank(),title,color},day+'T'+a,day+'T'+b);

(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const errors=[];
  try{
    // 1. Desktop verification across multiple zoom levels & title sizes
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    page.setDefaultTimeout(4000);
    page.on('pageerror',e=>errors.push('desktop: '+e.message));
    await page.clock.setFixedTime(new Date(2026,11,14,9,0));
    await page.goto(desktopUrl);

    const p1={...P.blank(),title:'并行数学',color:0};
    const p2={...P.blank(),title:'并行模电',color:2};
    const desktopTasks=[
      // Day 1: adjacent normal, adjacent 30m, adjacent 15m, 5m-gap short, 10m-gap short, ultra-short chain
      task('一小时甲',day1,'08:00','09:00',0),
      task('一小时乙',day1,'09:00','10:00',1),
      task('半小时甲',day1,'10:30','11:00',2),
      task('半小时乙',day1,'11:00','12:00',0),
      task('一刻钟甲',day1,'12:30','12:45',1),
      task('接续常规',day1,'12:45','13:30',2),
      task('间隔五分甲',day1,'14:00','14:15',0),
      task('间隔五分乙',day1,'14:20','15:00',1),
      task('间隔十分甲',day1,'15:30','15:45',2),
      task('间隔十分乙',day1,'15:55','16:30',0),
      task('极短五分',day1,'17:00','17:05',1),
      task('极短十分',day1,'17:05','17:15',2),
      task('极短后续',day1,'17:15','18:00',0),
      // Day 2: real overlap + adjacent event immediately after conflict
      task('冲突会议甲',day2,'09:00','10:30',0),
      task('冲突会议乙',day2,'10:00','11:00',2),
      task('冲突后紧接',day2,'11:00','12:00',1),
      // Day 3: parallel shared-slot session + adjacent event
      p1,p2,
      task('并列后单排',day3,'12:00','13:00',1)
    ];
    const desktopSessions=[{
      id:'shared-adj',title:'',start:day3+'T09:00',end:day3+'T12:00',
      items:[{taskId:p1.id},{taskId:p2.id}]
    }];

    for(const [zoom,titleSize] of [[60,18],[44,18],[60,22],[84,18]]){
      await setPlan(page,{...P.initial(),zoom,titleSize,startHour:8,tasks:desktopTasks,sessions:desktopSessions});
      await page.locator('[data-count="3"]').click();
      await page.mouse.move(2,2);

      // Day 1: zero conflicts, all 13 cards full-width & vertically non-overlapping
      const d1=page.locator(`.column[data-day="${day1}"]`);
      assert.equal(await d1.locator('.overlap').count(),0,`zoom=${zoom} day1 should have no overlap stripe`);
      assert.equal(await d1.locator('.event.layer').count(),0,`zoom=${zoom} day1 should have no side-by-side .layer cards`);
      const d1Boxes=await d1.locator('.event').evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();
        return {title:el.querySelector('.event-name b')?.textContent?.trim(),x:r.x,y:r.y,w:r.width,h:r.height,
          tight:el.classList.contains('tight')};
      }));
      assert.equal(d1Boxes.length,13);
      const colWidth=d1Boxes[0].w;
      const colX=d1Boxes[0].x;
      for(let i=0;i<d1Boxes.length;i++){
        assert.ok(Math.abs(d1Boxes[i].w-colWidth)<1,`zoom=${zoom} card ${d1Boxes[i].title} should stay full width`);
        assert.ok(Math.abs(d1Boxes[i].x-colX)<1,`zoom=${zoom} card ${d1Boxes[i].title} should align to column left`);
        assert.ok(d1Boxes[i].h>=13.5,`zoom=${zoom} card ${d1Boxes[i].title} should stay clickable (h=${d1Boxes[i].h})`);
        if(i>0){
          assert.ok(d1Boxes[i-1].y+d1Boxes[i-1].h<=d1Boxes[i].y+0.5,
            `zoom=${zoom} titleSize=${titleSize} ${d1Boxes[i-1].title} overlaps ${d1Boxes[i].title}: ${d1Boxes[i-1].y+d1Boxes[i-1].h} > ${d1Boxes[i].y}`);
        }
      }

      // Day 2: true overlap stays side-by-side; following event stays full-width
      const d2=page.locator(`.column[data-day="${day2}"]`);
      assert.equal(await d2.locator('.overlap').count(),1);
      assert.equal(await d2.locator('.event.layer').count(),2);
      const d2Boxes=await d2.locator('.event').evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();
        return {title:el.querySelector('.event-name b')?.textContent?.trim(),x:r.x,y:r.y,w:r.width,h:r.height,
          layer:el.classList.contains('layer')};
      }));
      const cA=d2Boxes.find(b=>b.title==='冲突会议甲');
      const cB=d2Boxes.find(b=>b.title==='冲突会议乙');
      const after=d2Boxes.find(b=>b.title==='冲突后紧接');
      assert.ok(cA.layer && cB.layer && cB.x>cA.x+10 && cA.w<colWidth*0.75);
      assert.ok(!after.layer && Math.abs(after.w-colWidth)<1);

      // Day 3: shared-slot parallel card + adjacent event stay full-width with no conflict
      const d3=page.locator(`.column[data-day="${day3}"]`);
      assert.equal(await d3.locator('.overlap').count(),0);
      assert.equal(await d3.locator('.event.layer').count(),0);
      assert.equal(await d3.locator('.bundle .session-strip').count(),2);
      const d3Boxes=await d3.locator('.event').evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();
        return {x:r.x,y:r.y,w:r.width,h:r.height};
      }));
      assert.equal(d3Boxes.length,2);
      assert.ok(Math.abs(d3Boxes[0].w-colWidth)<1 && Math.abs(d3Boxes[1].w-colWidth)<1);
      assert.ok(d3Boxes[0].y+d3Boxes[0].h<=d3Boxes[1].y+0.5);

      if(zoom===60&&titleSize===18){
        await page.locator('#calendar').screenshot({path:path.join(dir,'adjacent-desktop-60.png')});
        // Verify each short/tight card is directly clickable (double-click opens its own editor)
        for(const name of ['一刻钟甲','接续常规','极短五分','极短十分','极短后续']){
          const card=d1.locator('.event').filter({hasText:name});
          await card.scrollIntoViewIfNeeded();
          await card.dblclick();
          await page.locator('#editor[open]').waitFor();
          assert.equal(await page.locator('#titleField').inputValue(),name);
          await page.locator('#editor [data-close]').first().click();
          await page.locator('#editor[open]').waitFor({state:'hidden'});
        }
      }
      if(zoom===44&&titleSize===18){
        await page.locator('#calendar').screenshot({path:path.join(dir,'adjacent-desktop-44.png')});
      }
    }
    console.log('PASS 桌面端（多行高/大字号）：紧邻、短时长、间隔5-10分、极短连排均保持整列且不遮挡可点击，真重叠与弹性并列正常');
    await page.close();

    // 2. Mobile timeline verification
    const phone=await browser.newPage({
      ...devices['iPhone 13'],viewport:{width:390,height:844},
      locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:1
    });
    phone.setDefaultTimeout(4000);
    phone.on('pageerror',e=>errors.push('mobile: '+e.message));
    await phone.clock.setFixedTime(new Date(day1+'T09:00:00+08:00'));
    await phone.goto(mobileUrl);

    for(const zoom of [60,44]){
      await setPlan(phone,{...P.initial(),zoom,startHour:8,tasks:desktopTasks,sessions:desktopSessions});
      await phone.locator('[data-display="grid"]').tap();
      await phone.locator('#timeline .block').first().waitFor();

      assert.equal(await phone.locator('#timeline .conflict-range').count(),0);
      assert.equal(await phone.locator('#timeline .block.layer').count(),0);
      const mBoxes=await phone.locator('#timeline .block').evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();
        return {title:el.querySelector('b')?.textContent?.trim(),x:r.x,y:r.y,w:r.width,h:r.height};
      }));
      assert.equal(mBoxes.length,13);
      const fullW=mBoxes[0].w,fullX=mBoxes[0].x;
      for(let i=0;i<mBoxes.length;i++){
        assert.ok(Math.abs(mBoxes[i].w-fullW)<1,`mobile zoom=${zoom} ${mBoxes[i].title} should stay full width`);
        assert.ok(Math.abs(mBoxes[i].x-fullX)<1,`mobile zoom=${zoom} ${mBoxes[i].title} should align to track left`);
        assert.ok(mBoxes[i].h>=19.5,`mobile zoom=${zoom} ${mBoxes[i].title} should stay tappable (h=${mBoxes[i].h})`);
        if(i>0){
          assert.ok(mBoxes[i-1].y+mBoxes[i-1].h<=mBoxes[i].y+0.5,
            `mobile zoom=${zoom} ${mBoxes[i-1].title} overlaps ${mBoxes[i].title}`);
        }
      }

      if(zoom===60){
        await phone.screenshot({path:path.join(dir,'adjacent-mobile-60.png')});
        for(const name of ['一刻钟甲','极短五分','极短十分']){
          const blk=phone.locator('#timeline .block').filter({hasText:name});
          await blk.scrollIntoViewIfNeeded();
          await blk.tap();
          await phone.locator('#titleField').waitFor();
          assert.equal(await phone.locator('#titleField').inputValue(),name);
          await phone.locator('#sheetCancel').tap();
          await phone.locator('#sheet').waitFor({state:'hidden'});
        }
      }

      // Day 2 on mobile: true overlap keeps side-by-side + conflict marker; following event stays full-width
      await phone.locator(`[data-day="${day2}"]`).tap();
      assert.equal(await phone.locator('#timeline .conflict-range').count(),1);
      assert.equal(await phone.locator('#timeline .block.layer').count(),2);
      const m2=await phone.locator('#timeline .block').evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();
        return {title:el.querySelector('b')?.textContent?.trim(),x:r.x,w:r.width,layer:el.classList.contains('layer')};
      }));
      const mcA=m2.find(b=>b.title==='冲突会议甲');
      const mcB=m2.find(b=>b.title==='冲突会议乙');
      const mAfter=m2.find(b=>b.title==='冲突后紧接');
      assert.ok(mcA.layer && mcB.layer && mcB.x>mcA.x+50);
      assert.ok(!mAfter.layer && mAfter.w>mcA.w*1.7);
    }
    console.log('PASS 手机端时间轴（默认/紧凑行高）：紧邻与短时长不误拆两列、不遮挡可点击，真重叠正常并列');
    assert.deepEqual(errors,[]);
  }finally{
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exit(1);});
