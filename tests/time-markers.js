'use strict';
const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {pathToFileURL}=require('node:url');
const P=require('../src/model');
const {setPlan}=require('./week-plan');
const desktopUrl=pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const mobileUrl=pathToFileURL(path.resolve(__dirname,'../ios/Zhaomu/Web/index.html')).href;
const dir=process.env.SHIYU_TEST||os.tmpdir();

(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const errors=[];
  let page;
  const shot=(name)=>page.screenshot({path:path.join(dir,'time-marker-'+name+'.png')});
  try{
    page=await browser.newPage({viewport:{width:1440,height:920},locale:'zh-CN'});
    page.setDefaultTimeout(4000);
    page.on('pageerror',e=>errors.push('desktop: '+e.message));
    const $=s=>page.locator(s);
    const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
    const day='2026-12-18', friday=$('.column[data-day="2026-12-18"]');
    const card=title=>$('.event').filter({hasText:title}).first();
    const drag=async(x,y,dx,dy)=>{
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+dx,y+dy,{steps:7});await page.mouse.up();
    };

    await page.clock.setFixedTime(new Date(2026,11,18,11,35));
    await page.goto(desktopUrl);
    const meeting=P.scheduled({...P.blank(),title:'项目例会',location:'A301',color:0},day+'T14:00',day+'T17:00');
    const report={...P.blank(),title:'交实验报告',color:2,deadline:day+'T15:30'};
    await setPlan(page,{...P.initial(),tasks:[meeting,report]});
    const widthBefore=await card('项目例会').evaluate(el=>el.getBoundingClientRect().width);
    const inboxBefore=await $('#inbox').innerText();
    assert.equal(await $('#allNum').textContent(),'2');

    // 1) 在时间表双击空白处并切到「时间点」模式创建默认紫色时间点（覆盖在日程上方）
    const colBox=await friday.boundingBox();
    await page.mouse.dblclick(colBox.x+40,colBox.y+210);
    await $('[data-timed="marker"]').click();
    assert.equal(await $('.outcome-picker').count(),0);
    assert.equal(await $('.group-select').count(),0);
    assert.equal(await $('#markerDate').inputValue(),day);
    await $('#titleField').fill('演唱会开抢');
    await $('#markerTime').fill('15:00');
    await shot('desktop-editor');
    await $('#editor .primary').click();
    await $('#editor').waitFor({state:'hidden'});

    const firstSaved=(await read()).markers;
    assert.equal(firstSaved.length,1);
    assert.equal(firstSaved[0].title,'演唱会开抢');
    assert.equal(firstSaved[0].at,day+'T15:00');
    assert.equal(firstSaved[0].color,P.DEFAULT_MARKER_COLOR);

    // 验证不进入左侧待办、不进入全部事项、无完成/未完成状态
    assert.equal(await $('#inbox').innerText(),inboxBefore);
    assert.equal(await $('#allNum').textContent(),'2');
    assert.equal(await $('.overlap').count(),0);
    const widthAfter=await card('项目例会').evaluate(el=>el.getBoundingClientRect().width);
    assert.ok(Math.abs(widthAfter-widthBefore)<0.5,'时间点绝不影响日程列宽');

    // 验证半透明横线位于日程卡片上方且 pointer-events: none 不阻塞底层卡片交互
    const mLine=friday.locator('.marker-line').first();
    assert.equal(await mLine.evaluate(el=>el.offsetTop),540);
    const hitCheck=await mLine.evaluate(el=>{
      const css=getComputedStyle(el), rule=el.getBoundingClientRect();
      const ev=el.parentElement.querySelector('.event');
      return {
        pointerEvents:css.pointerEvents,
        aboveCard:+css.zIndex>+getComputedStyle(ev).zIndex,
        hitsCard:document.elementFromPoint(rule.left+24,rule.top+1)?.closest('.event')===ev
      };
    });
    assert.deepEqual(hitCheck,{pointerEvents:'none',aboveCard:true,hitsCard:true});

    // 拖动横线正下方的日程卡片：卡片正常移动，时间点丝毫不动
    const lineBox=await mLine.boundingBox();
    await drag(lineBox.x+24,lineBox.y+1,0,30);
    assert.equal((await read()).tasks.find(t=>t.title==='项目例会').start,day+'T14:30');
    assert.equal(await mLine.evaluate(el=>el.offsetTop),540);
    // 移回原位，便于后续视觉对比
    const lineBox2=await mLine.boundingBox();
    await drag(lineBox2.x+24,lineBox2.y+1,0,-30);
    assert.equal((await read()).tasks.find(t=>t.title==='项目例会').start,day+'T14:00');

    // 2) 直接在日程上方右键创建同天另一时间点，自选预设颜色（与 15:30 截止红线同刻检验避让）
    await page.mouse.click(colBox.x+40,colBox.y+570,{button:'right'});
    await $('#titleField').waitFor();
    await $('#titleField').fill('二轮放票');
    await $('#markerTime').fill('15:30');
    await $('[name="markerColor"][value="#1f8a7d"]').check({force:true});
    await $('#editor .primary').click();
    await $('#editor').waitFor({state:'hidden'});

    // 3) 通过顶栏按钮创建凌晨 01:30 时间点并使用自定义色
    await $('#newMarker').click();
    await $('#titleField').fill('凌晨限免');
    await $('#markerDate').fill('2026-12-19');
    await $('#markerTime').fill('01:30');
    assert.ok(await $('#markerNightHint').isVisible());
    await $('#markerCustomColor').fill('#d44d27');
    await $('#editor .primary').click();
    await $('#editor').waitFor({state:'hidden'});

    // 校验凌晨时间点归入 12-18 列下方（offset 1170）
    assert.equal(await friday.locator('.marker-line').count(),3);
    assert.equal(await friday.locator('[data-at="2026-12-19T01:30"]').evaluate(el=>el.offsetTop),1170);

    // 校验 15:30 截止线标签与所有时间点标签互不重叠
    const overlayRects=await friday.locator('.deadline-caption,.marker-caption').evaluateAll(els=>
      els.map(el=>({text:el.textContent.trim(),top:el.offsetTop,bottom:el.offsetTop+el.offsetHeight})).sort((a,b)=>a.top-b.top)
    );
    assert.equal(overlayRects.length,4);
    for(let i=1;i<overlayRects.length;i++){
      assert.ok(overlayRects[i].top>=overlayRects[i-1].bottom,'标签不应互相覆盖: '+JSON.stringify(overlayRects));
    }
    await page.evaluate(()=>{document.querySelector('#scroll').scrollTop=420;});
    await page.mouse.move(4,4);
    await shot('desktop-overlay');

    // 4) 重载后持久化
    await page.reload();
    assert.equal(await friday.locator('.marker-line').count(),3);
    assert.equal((await read()).markers.length,3);

    // 5) 点击标签编辑改名、改色与改时刻，再删除并用 Ctrl+Z 撤销
    await friday.locator('.marker-caption').filter({hasText:'演唱会开抢'}).click();
    assert.equal(await $('#titleField').inputValue(),'演唱会开抢');
    assert.equal(await $('.outcome-picker').count(),0);
    await $('#titleField').fill('演唱会正式开抢');
    await $('#markerTime').fill('15:10');
    await $('[name="markerColor"][value="#c24782"]').check({force:true});
    await $('#editor .primary').click();
    await $('#editor').waitFor({state:'hidden'});
    const edited=(await read()).markers.find(m=>m.title==='演唱会正式开抢');
    assert.equal(edited.at,day+'T15:10');
    assert.equal(edited.color,'#c24782');

    await friday.locator('.marker-caption').filter({hasText:'演唱会正式开抢'}).click();
    await $('#deleteMarker').click();
    await $('#confirmBox .primary').click();
    await $('#editor').waitFor({state:'hidden'});
    assert.equal((await read()).markers.length,2);
    await page.keyboard.press('Control+z');
    assert.equal((await read()).markers.length,3);
    console.log('PASS 桌面端时间点创建、覆盖日程不引发冲突、避让截止线、凌晨时段、编辑换色、删除撤销与持久化');

    // 6) 手机端与 iOS Web 端到端测试
    const desktopData=await read();
    await page.close();
    const phone={...devices['iPhone 13'],viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:1};
    page=await browser.newPage(phone);
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push('mobile: '+e.message));
    await page.clock.setFixedTime(new Date(2026,11,18,11,35));
    await page.goto(mobileUrl);
    await setPlan(page,desktopData);

    // 列表视图展示时间点且不进待办和全部
    assert.equal(await page.locator('.moment.marker').count(),3);
    await page.locator('#nav [data-tab="tasks"]').tap();
    assert.ok(!(await page.locator('#view').innerText()).includes('演唱会正式开抢'));
    await page.locator('#nav [data-tab="all"]').tap();
    assert.ok(!(await page.locator('#view').innerText()).includes('演唱会正式开抢'));
    await page.locator('#nav [data-tab="agenda"]').tap();

    // 切到时间轴视图，验证覆盖在日程上方且日程保持单列无冲突
    await page.locator('[data-display="grid"]').tap();
    assert.equal(await page.locator('#timeline .block').count(),1);
    assert.equal(await page.locator('#timeline .conflict-range').count(),0);
    assert.equal(await page.locator('#timeline .marker-line').count(),3);
    const mobileOverlay=await page.locator('#timeline .marker-line').first().evaluate(el=>{
      const css=getComputedStyle(el), block=document.querySelector('#timeline .block');
      return css.pointerEvents==='none' && +css.zIndex>+getComputedStyle(block).zIndex;
    });
    assert.ok(mobileOverlay,'手机端时间点横线应覆盖在日程上方且不拦截点击');
    await page.evaluate(()=>{
      const view=document.querySelector('#view');
      view.scrollTop=620;
    });
    await shot('mobile-timeline');

    // 手机端点击时间轴创建新时间点并换色
    await page.locator('#nav #add').tap();
    await page.locator('[data-entry-kind="marker"]').tap();
    assert.equal(await page.locator('[data-outcome]').count(),0);
    await page.locator('#titleField').fill('手机抢票提醒');
    await page.locator('#markerDate').fill(day);
    await page.locator('#markerTime').fill('16:20');
    await page.locator('[name="markerColor"][value="#c97b18"]').check({force:true});
    await shot('mobile-editor');
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    assert.equal((await read()).markers.length,4);

    // 手机端点击标签编辑并删除
    await page.locator('.marker-label').filter({hasText:'手机抢票提醒'}).tap();
    await page.locator('#titleField').fill('手机抢票已改名');
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    assert.ok((await read()).markers.some(m=>m.title==='手机抢票已改名'));
    await page.locator('.marker-label').filter({hasText:'手机抢票已改名'}).tap();
    await page.locator('#deleteMarker').tap();
    await page.locator('#confirmOK').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    assert.equal((await read()).markers.length,3);

    // 窄屏 320px 检查无横向溢出
    await page.setViewportSize({width:320,height:568});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'手机端窄屏不应横向溢出');
    await page.reload();
    assert.equal((await read()).markers.length,3);
    assert.deepEqual(errors,[]);
    console.log('PASS 手机端时间点展示、覆盖日程、创建改色、编辑删除、重载与窄屏校验');
  }catch(e){
    if(page)await shot('failure').catch(()=>{});
    throw e;
  }finally{
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exit(1);});
