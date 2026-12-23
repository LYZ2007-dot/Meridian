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
  const shot=name=>page.screenshot({path:path.join(dir,'day-only-'+name+'.png')});
  try{
    page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',deviceScaleFactor:1.5});
    page.setDefaultTimeout(4500);
    page.on('pageerror',e=>errors.push('desktop: '+e.message));
    const $=s=>page.locator(s);
    const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
    const head=day=>$('.date-head[data-jump="'+day+'"]');
    const col=day=>$('.column[data-day="'+day+'"]');
    const row=title=>$('.group:not(.c3) .task-row').filter({hasText:title}).first();
    const dayCard=title=>$('.day-list').filter({hasText:title}).first();

    async function dragBox(fromLoc,toPoint,midCheck){
      const a=await fromLoc.boundingBox();
      assert.ok(a,'drag source missing');
      await page.mouse.move(a.x+Math.min(40,a.width/2),a.y+a.height/2);
      await page.mouse.down();
      await page.mouse.move(toPoint[0],toPoint[1],{steps:10});
      if(midCheck)await midCheck();
      await page.mouse.up();
      await page.waitForTimeout(160);
    }
    async function centerOf(loc){
      const b=await loc.boundingBox();
      assert.ok(b,'target missing');
      return [b.x+b.width/2,b.y+b.height/2];
    }

    // Week of 2026-12-21..2026-12-27 includes 冬至 (12-22), 平安夜 (12-24), 圣诞节 (12-25)
    await page.clock.setFixedTime(new Date(2026,11,22,10,0));
    await page.goto(desktopUrl);

    const milk={...P.blank(),title:'买牛奶',color:1};
    const parcel={...P.blank(),title:'取快递',color:1};
    const circuit={...P.blank(),title:'复习模电',color:2};
    const discuss=P.scheduled({...P.blank(),title:'小组讨论',color:0,location:'教研室'},'2026-12-23T14:00','2026-12-23T15:30');
    const monSlot={id:'ext-mon',title:'',start:'2026-12-21T10:00',end:'2026-12-21T11:30',items:[{taskId:circuit.id,progress:'第 3 章'}]};
    const marker={id:'mk-ticket',title:'音乐会开票',at:'2026-12-23T12:00',color:'#7d4ec2'};
    await setPlan(page,{...P.initial(),tasks:[milk,parcel,circuit,discuss],sessions:[monSlot],markers:[marker]});

    // Initially no date-only tasks -> #dayLists is hidden
    assert.ok(await $('#dayLists').isHidden());
    const headHeightBefore=await $('#weekhead').evaluate(el=>el.getBoundingClientRect().height);

    // 1. Timeline double-click -> switch directly to 只定日期 (without checking extendable)
    const wedBox=await col('2026-12-23').boundingBox();
    await page.mouse.dblclick(wedBox.x+wedBox.width/2,wedBox.y+210);
    await $('[data-timed="day"]').click();
    assert.ok(!await $('#extendable').isChecked(),'只定日期默认不应勾选可延长');
    assert.ok(await $('#taskProgress').isHidden());
    assert.equal(await $('#startDate').inputValue(),'2026-12-23');
    await $('#titleField').fill('整理实验数据');
    await shot('desktop-editor');
    await $('#editForm .primary').click();
    await $('#editor').waitFor({state:'hidden'});

    let data=await read();
    const created=data.tasks.find(t=>t.title==='整理实验数据');
    assert.equal(created.start,null);
    assert.equal(created.extendable,false);
    const createdSlot=data.sessions.find(s=>s.items.some(i=>i.taskId===created.id));
    assert.equal(createdSlot.day,'2026-12-23');
    assert.ok(await $('#dayLists').isVisible());
    assert.equal(await dayCard('整理实验数据').locator('.continue-mark').count(),0);
    assert.ok(!(await row('整理实验数据').innerText()).includes('待续'));

    // Undo to return to hidden #dayLists state and test dragging onto day header when #dayLists is hidden
    await page.keyboard.press('Control+z');
    assert.ok(await $('#dayLists').isHidden());

    // 2. Drag ordinary todo from sidebar onto Tuesday (冬至) date header while #dayLists is hidden
    const tueHeadCenter=await centerOf(head('2026-12-22'));
    await dragBox(row('买牛奶'),tueHeadCenter,async()=>{
      assert.ok(await head('2026-12-22').evaluate(el=>el.classList.contains('day-drop-target')));
      assert.equal(await head('2026-12-22').getAttribute('data-drop-hint'),'放到当天');
      assert.match(await $('.drag-card').innerText(),/放到 12月22日 · 当天/);
      const headHeightDuring=await $('#weekhead').evaluate(el=>el.getBoundingClientRect().height);
      assert.equal(headHeightDuring,headHeightBefore,'表头高亮不得引起高度跳动');
      await shot('drag-hover');
    });
    assert.ok(await $('#dayLists').isVisible());
    assert.equal(await dayCard('买牛奶').count(),1);
    assert.equal(await dayCard('买牛奶').locator('.continue-mark').count(),0);
    data=await read();
    assert.equal(data.tasks.find(t=>t.id===milk.id).extendable,false);
    assert.equal(data.sessions.find(s=>s.items.some(i=>i.taskId===milk.id)).day,'2026-12-22');

    // 3. Drag a second ordinary todo onto Tuesday's #dayLists cell (over 买牛奶) -> stays separate ordinary card, NOT merged
    const milkCardCenter=await centerOf(dayCard('买牛奶'));
    await dragBox(row('取快递'),milkCardCenter);
    data=await read();
    assert.equal(data.sessions.filter(s=>s.day==='2026-12-22').length,2);
    assert.equal(data.tasks.find(t=>t.id===parcel.id).extendable,false);

    // 4. Drag extendable task from sidebar onto Thursday (平安夜) date header -> creates continuation with 续 badge
    const thuHeadCenter=await centerOf(head('2026-12-24'));
    await dragBox(row('复习模电'),thuHeadCenter,async()=>{
      assert.equal(await head('2026-12-24').getAttribute('data-drop-hint'),'续排当天');
      assert.match(await $('.drag-card').innerText(),/续排 · 12月24日 · 当天/);
    });
    data=await read();
    assert.equal(data.sessions.filter(s=>s.items.some(i=>i.taskId===circuit.id)).length,2);
    assert.equal(await dayCard('复习模电').locator('.continue-mark').innerText(),'续');

    // 5. Drag ordinary timed event from timeline up onto Wednesday date header -> converts to ordinary date-only
    const wedHeadCenter=await centerOf(head('2026-12-23'));
    await dragBox($('.event').filter({hasText:'小组讨论'}).first(),wedHeadCenter);
    data=await read();
    const discussTask=data.tasks.find(t=>t.id===discuss.id);
    assert.equal(discussTask.start,null);
    assert.equal(discussTask.duration,90);
    assert.equal(discussTask.extendable,false);
    assert.equal(data.sessions.find(s=>s.items.some(i=>i.taskId===discuss.id)).day,'2026-12-23');
    assert.equal(await $('.event').filter({hasText:'小组讨论'}).count(),0);
    assert.equal(await dayCard('小组讨论').count(),1);

    // 6. Right-click Friday (圣诞节) header -> opens directly in 只定日期 mode for 2026-12-25
    await head('2026-12-25').click({button:'right'});
    assert.ok(await $('[data-timed="day"].active').isVisible());
    assert.ok(!await $('#extendable').isChecked());
    assert.equal(await $('#startDate').inputValue(),'2026-12-25');
    await $('#titleField').fill('买圣诞礼物');
    await $('#editForm .primary').click();
    await $('#editor').waitFor({state:'hidden'});

    await page.mouse.move(4,4);
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForSelector('#toast',{state:'hidden',timeout:4500}).catch(()=>{});
    await shot('desktop-populated');

    // 7. Drag ordinary day-only card from Tuesday header to Friday header -> moves day cleanly
    const friHeadCenter=await centerOf(head('2026-12-25'));
    await dragBox(dayCard('买牛奶'),friHeadCenter);
    data=await read();
    assert.equal(data.sessions.find(s=>s.items.some(i=>i.taskId===milk.id)).day,'2026-12-25');
    assert.equal(data.tasks.find(t=>t.id===milk.id).extendable,false);

    // 8. Drag ordinary day-only card down onto Friday timeline -> converts to ordinary timed event
    const friCol=await col('2026-12-25').boundingBox();
    await dragBox(dayCard('买牛奶'),[friCol.x+friCol.width/2,friCol.y+(14-6)*60]);
    data=await read();
    const milkTimed=data.tasks.find(t=>t.id===milk.id);
    assert.equal(milkTimed.start,'2026-12-25T14:00');
    assert.equal(Object.hasOwn(milkTimed,'extendable'),false);
    assert.ok(!data.sessions.some(s=>s.items.some(i=>i.taskId===milk.id)));

    // Undo -> back to Friday #dayLists
    await page.keyboard.press('Control+z');
    assert.equal(await dayCard('买牛奶').count(),1);

    // 9. Mark ordinary date-only task as incomplete (red X) -> exits left sidebar, keeps red X on card
    await dayCard('买牛奶').hover();
    await dayCard('买牛奶').locator('[data-incomplete]').click();
    assert.equal(await row('买牛奶').count(),0,'普通只定日期事项打红叉后应退出左侧待办');
    assert.equal(await dayCard('买牛奶').locator('.incomplete-stamp').count(),1);
    data=await read();
    assert.equal(data.tasks.find(t=>t.id===milk.id).incomplete,true);
    // Clear red X -> returns to sidebar
    await dayCard('买牛奶').hover();
    await dayCard('买牛奶').locator('[data-incomplete]').click();
    assert.equal(await row('买牛奶').count(),1);

    // 10. Drag ordinary date-only card back to left sidebar -> returns as ordinary unplanned todo
    await dragBox(dayCard('买牛奶'),[100,320]);
    data=await read();
    const milkCancelled=data.tasks.find(t=>t.id===milk.id);
    assert.equal(milkCancelled.start,null);
    assert.equal(Object.hasOwn(milkCancelled,'extendable'),false);
    assert.ok(!data.sessions.some(s=>s.items.some(i=>i.taskId===milk.id)));
    assert.ok(await row('买牛奶').evaluate(el=>el.classList.contains('unplanned')));

    console.log('PASS 桌面端只定日期解耦、拖到日期表头（含空当天栏展开与节日共存）、换天、转时段、红叉与拖回取消');

    // 11. Mobile E2E verification
    await page.close();
    const phone={...devices['iPhone 13'],viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:1.5};
    page=await browser.newPage(phone);
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push('mobile: '+e.message));
    await page.clock.setFixedTime(new Date(2026,11,22,10,0));
    await page.goto(mobileUrl);
    await setPlan(page,P.initial());

    await page.locator('#add').tap();
    await page.locator('[data-mode="day"]').tap();
    assert.ok(await page.locator('#extendable').isVisible(),'手机端只定日期应显示可延长开关');
    assert.ok(!await page.locator('#extendable').isChecked(),'手机端只定日期默认不勾选可延长');
    assert.ok(await page.locator('#teProgress').isHidden());
    assert.ok(await page.locator('#saveAndContinue').isHidden());
    await page.locator('#titleField').fill('手机当天事项');
    await shot('mobile-editor');
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});

    let mData=await read();
    const mTask=mData.tasks[0];
    assert.equal(mTask.extendable,false);
    assert.equal(mData.sessions[0].day,'2026-12-22');
    assert.equal(await page.locator('.loose .agenda-item').count(),1);
    assert.ok(!(await page.locator('.loose').innerText()).includes('续'));
    await shot('mobile-agenda');

    // Check todo tab: shows 当天清单, NOT 续排 button
    await page.locator('#nav [data-tab="tasks"]').tap();
    assert.match(await page.locator('.task-row').innerText(),/12月22日 · 当天清单/);
    assert.equal(await page.locator('[data-plan]').count(),0);

    // Edit -> mark incomplete (ordinary red X exits todo)
    await page.locator('[data-edit="'+mTask.id+'"]').tap();
    assert.ok(!await page.locator('#extendable').isChecked());
    await page.locator('[data-outcome="incomplete"]').tap();
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    assert.equal(await page.locator('.task-row').count(),0);

    // On agenda, tap item -> enable extendable -> red X migrates and returns to todo
    await page.locator('#nav [data-tab="agenda"]').tap();
    assert.equal(await page.locator('.loose .agenda-item.incomplete').count(),1);
    await page.locator('[data-edit="'+mTask.id+'"]').tap();
    await page.locator('#extendable').tap();
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    await page.locator('#nav [data-tab="tasks"]').tap();
    assert.equal(await page.locator('[data-plan="'+mTask.id+'"]').innerText(),'续排');

    // Create another ordinary day-only task, convert to timed (stays non-extendable), then cancel
    await page.locator('#nav [data-tab="agenda"]').tap();
    await page.locator('#add').tap();
    await page.locator('[data-mode="day"]').tap();
    await page.locator('#titleField').fill('转时段测试');
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    const secondId=(await read()).tasks.find(t=>t.title==='转时段测试').id;
    await page.locator('[data-edit="'+secondId+'"]').tap();
    await page.locator('[data-mode="time"]').tap();
    assert.ok(!await page.locator('#extendable').isChecked(),'从只定日期切到指定时段不应强行勾选可延长');
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    mData=await read();
    const secondTask=mData.tasks.find(t=>t.id===secondId);
    assert.ok(secondTask.start);
    assert.equal(Object.hasOwn(secondTask,'extendable'),false);

    assert.deepEqual(errors,[]);
    console.log('PASS 手机端只定日期解耦、普通红叉、升级可延长及转指定时段验证通过');
  }catch(e){
    if(page)await shot('failure').catch(()=>{});
    throw e;
  }finally{
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exit(1);});
