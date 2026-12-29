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
  try{
    // 1. Desktop E2E: Saturday + Sunday continuation, parallel check/slash, overdue, editor & sidebar whole-task close
    page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',deviceScaleFactor:1.5});
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push('desktop: '+e.message));
    const $=s=>page.locator(s);
    const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
    const slot=id=>$('[data-session="'+id+'"]');
    const row=id=>$('.group:not(.c3) .task-row[data-id="'+id+'"]');

    await page.clock.setFixedTime(new Date(2026,11,19,18,0)); // Saturday 18:00 (after Saturday's 14:00-17:00)
    await page.goto(desktopUrl);

    const proj={...P.blank(),title:'数电 project',color:2};
    const peerA={...P.blank(),title:'模电实验',color:0};
    const peerB={...P.blank(),title:'概率复习',color:1};
    const fri={id:'fri',title:'',start:'2026-12-18T10:00',end:'2026-12-18T12:00',items:[{taskId:proj.id,incomplete:true}]};
    const sat={id:'sat',title:'',start:'2026-12-19T14:00',end:'2026-12-19T17:00',items:[{taskId:proj.id}]};
    const sun={id:'sun',title:'',start:'2026-12-20T14:00',end:'2026-12-20T17:00',items:[{taskId:proj.id}]};
    const trio={id:'trio',title:'',start:'2026-12-20T09:00',end:'2026-12-20T12:00',
      items:[{taskId:peerA.id},{taskId:proj.id},{taskId:peerB.id}]};

    await setPlan(page,{...P.initial(),tasks:[proj,peerA,peerB],sessions:[fri,sat,sun,trio]});

    // Click done on Saturday block -> ONLY Saturday is marked done; Sunday & trio stay unmarked; task remains in todo.
    await slot('sat').hover();
    await slot('sat').locator('[data-done]').click();
    let plan=await read();
    assert.equal(plan.tasks.find(t=>t.id===proj.id).done,false);
    assert.equal(plan.sessions.find(s=>s.id==='sat').items[0].done,true);
    assert.equal(Object.hasOwn(plan.sessions.find(s=>s.id==='sun').items[0],'done'),false);
    assert.equal(await slot('sat').locator('svg.done-stamp').count(),1);
    assert.equal(await slot('sun').locator('.done-stamp').count(),0);
    assert.equal(await slot('trio').locator('[data-member="'+proj.id+'"] .done-stamp').count(),0);
    assert.equal(await slot('fri').locator('.incomplete-stamp').count(),1);
    assert.equal(await row(proj.id).count(),1);

    // Editor on Saturday shows "本次安排状态" & "整项已完成", radio is done, and "保存并续排" stays available.
    await slot('sat').dblclick();
    assert.ok(await $('#outcomeHead').isVisible());
    assert.match(await $('#outcomeScope').innerText(),/本次安排状态/);
    assert.ok(await $('#completeWholeTask').isVisible());
    assert.equal(await $('input[name="outcome"]:checked').inputValue(),'done');
    assert.ok(await $('#saveAndContinue').isVisible());
    await $('#editor .secondary').click();

    // Parallel card: mark members via per-occurrence item.done (task.done stays false for all 3!).
    // Verify BOTH check mode and slash mode (single row, adjacent rows, full card, split on uncheck).
    await slot('trio').locator('[data-member="'+peerA.id+'"] [data-done]').click();
    await slot('trio').locator('[data-member="'+proj.id+'"] [data-done]').click();
    assert.equal(await slot('trio').locator('svg.done-stamp').count(),2);
    assert.equal(await slot('sun').locator('.done-stamp').count(),0,'并列块中点完成也不得影响周天另一块');
    assert.equal(await row(peerA.id).count(),1);
    assert.equal(await row(proj.id).count(),1);

    // Switch to slash mode
    await $('#settingsBtn').click();
    await $('[data-done-choice="slash"]').click();
    await $('#settings .primary').click();
    assert.equal(await page.getAttribute('html','data-done-style'),'slash');
    assert.equal(await slot('sat').locator('span.done-stamp').count(),1);
    assert.equal(await slot('sun').locator('.done-stamp').count(),0);
    assert.equal(await slot('trio').locator('.completed-run').count(),1);
    assert.equal(await slot('trio').locator('.completed-card').count(),0);
    // Mark 3rd member done -> full card stripe
    await slot('trio').locator('[data-member="'+peerB.id+'"] [data-done]').click();
    assert.equal(await slot('trio').locator('.completed-card').count(),1);
    assert.equal(await slot('trio').locator('.completed-run').count(),0);
    // Uncheck middle member -> splits into two completed-runs, leaves sat done untouched
    await slot('trio').locator('[data-member="'+proj.id+'"] [data-done]').click();
    assert.equal(await slot('trio').locator('.completed-card').count(),0);
    assert.equal(await slot('trio').locator('.completed-run').count(),2);
    assert.equal(await slot('sat').locator('span.done-stamp').count(),1);

    // Switch back to check mode
    await $('#settingsBtn').click();
    await $('[data-done-choice="check"]').click();
    await $('#settings .primary').click();

    // Past occurrence marked item.done=true must NOT appear in overdue group (.group.c3)
    const onlyPast={...P.blank(),title:'单次已完成历史',color:2};
    const pastSlot={id:'past1',title:'',start:'2026-12-19T10:00',end:'2026-12-19T12:00',items:[{taskId:onlyPast.id,done:true}]};
    await setPlan(page,{...P.initial(),tasks:[proj,onlyPast],sessions:[fri,sat,sun,pastSlot]});
    assert.equal(await $('.group.c3 .task-row[data-id="'+onlyPast.id+'"]').count(),0,'已标单次完成的历史块不得弹出过期提醒');
    assert.equal(await row(onlyPast.id).count(),1,'未整项结案的可延长事项仍留在左侧待办');

    // Close whole task via editor "整项已完成" button -> exits todo, preserves Friday red X!
    await slot('sun').dblclick();
    await $('#taskProgress').fill('全部验收通过');
    await $('#completeWholeTask').click();
    await $('#editor').waitFor({state:'hidden'});
    plan=await read();
    assert.equal(plan.tasks.find(t=>t.id===proj.id).done,true);
    assert.equal(plan.sessions.find(s=>s.id==='sun').items[0].progress,'全部验收通过');
    assert.equal(plan.sessions.find(s=>s.id==='fri').items[0].incomplete,true);
    assert.equal(await row(proj.id).count(),0);
    assert.equal(await slot('fri').locator('.incomplete-stamp').count(),1,'整项结案不得篡改历史红叉');
    assert.equal(await slot('sun').locator('.done-stamp').count(),1);
    // Ctrl+Z undoes whole-task completion cleanly
    await page.keyboard.press('Control+z');
    assert.equal(await row(proj.id).count(),1);
    assert.equal(await slot('sun').locator('.done-stamp').count(),0);

    // Close whole task via sidebar check button -> exits todo, preserves Friday red X!
    await row(proj.id).locator('[data-done]').click();
    assert.equal(await row(proj.id).count(),0);
    assert.equal(await slot('fri').locator('.incomplete-stamp').count(),1);
    assert.equal(await slot('sun').locator('.done-stamp').count(),1);

    // Regression P1-① & P1-② (Desktop UI):
    // 1. Editing done Saturday -> switching to 待安排 or unchecking 可延长 must NOT close Sunday.
    const rProj={...P.blank(),title:'回归项目',color:2};
    const rSat={id:'rsat',title:'',start:'2026-12-19T14:00',end:'2026-12-19T17:00',items:[{taskId:rProj.id,done:true}]};
    const rSun={id:'rsun',title:'',start:'2026-12-20T14:00',end:'2026-12-20T17:00',items:[{taskId:rProj.id}]};
    await setPlan(page,{...P.initial(),tasks:[rProj],sessions:[rSat,rSun]});
    await slot('rsat').dblclick();
    await $('[data-timed="0"]').click();
    await $('#editForm .primary').click();
    assert.equal(await row(rProj.id).count(),1,'已完成周六切待安排不得误结案整项');
    assert.equal(await slot('rsun').locator('.done-stamp').count(),0,'已完成周六切待安排不得误结案周天');
    await page.keyboard.press('Control+z');
    await slot('rsat').dblclick();
    await $('#extendable').uncheck();
    await $('#editForm .primary').click();
    assert.equal(await row(rProj.id).count(),1,'已完成周六取消可延长不得误结案整项');
    assert.equal(await slot('rsat').locator('.done-stamp').count(),1,'已完成周六取消可延长应保留周六完成');
    assert.equal(await slot('rsun').locator('.done-stamp').count(),0,'已完成周六取消可延长不得误结案周天');
    // 2. Explicit item.done preserved when editing progress after whole-task close, then reopening whole task.
    await setPlan(page,{...P.initial(),tasks:[{...rProj,done:true}],sessions:[rSat,rSun]});
    await slot('rsat').dblclick();
    await $('#taskProgress').fill('补记进度');
    await $('#editForm .primary').click();
    assert.equal((await read()).sessions[0].items[0].done,true,'整项结案后改周六进度不得抹除显式 item.done');
    await $('#allBtn').click();
    await $('.result .task-check').click();
    await $('#library [data-close]').click();
    assert.equal(await slot('rsat').locator('.done-stamp').count(),1,'重开整项后周六显式完成仍保留');
    assert.equal(await slot('rsun').locator('.done-stamp').count(),0,'重开整项后周天恢复未标记');

    console.log('PASS 桌面端单次完成闭环（周六不连带周天、对勾/斜线并列卡片、过期过滤、编辑弹层与侧栏整项结案保留红叉、P1-①/② 回归）');
    await page.close();

    // 2. Mobile E2E: day-only + timed continuation, check/slash styles, todo tab whole-task completion
    const phone={...devices['iPhone 13'],viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:1};
    page=await browser.newPage(phone);
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push('mobile: '+e.message));
    await page.clock.setFixedTime(new Date(2026,11,19,18,0));
    await page.goto(mobileUrl);

    const mProj={...P.blank(),title:'数电 project',color:2};
    const mFri={id:'mfri',title:'',start:'2026-12-18T10:00',end:'2026-12-18T12:00',items:[{taskId:mProj.id,incomplete:true}]};
    const mSat={id:'msat',title:'',day:'2026-12-19',items:[{taskId:mProj.id}]};
    const mSun={id:'msun',title:'',start:'2026-12-20T14:00',end:'2026-12-20T17:00',items:[{taskId:mProj.id}]};
    await setPlan(page,{...P.initial(),tasks:[mProj],sessions:[mFri,mSat,mSun]});

    // Mark Saturday day-only card done -> only Saturday is done, Sunday stays unmarked, stays in todo tab.
    await page.locator('[data-check="'+mProj.id+'"][data-slot="msat"]').tap();
    assert.equal(await page.locator('.loose .agenda-item.done').count(),1);
    await page.locator('[data-day="2026-12-20"]').tap();
    assert.equal(await page.locator('.agenda-item.done').count(),0);
    // Switch to todo tab and check off whole task -> exits todo, Friday keeps red X!
    await page.locator('#top [data-tab="tasks"]').tap();
    assert.equal(await page.locator('[data-edit="'+mProj.id+'"]').count(),1);
    await page.locator('.task-row [data-check="'+mProj.id+'"]').tap();
    assert.equal(await page.locator('[data-edit="'+mProj.id+'"]').count(),0);
    await page.locator('#nav [data-tab="agenda"]').tap();
    await page.locator('[data-day="2026-12-18"]').tap();
    assert.equal(await page.locator('.agenda-item.incomplete').count(),1,'手机端整项结案保留历史红叉');
    await page.locator('[data-day="2026-12-20"]').tap();
    assert.equal(await page.locator('.agenda-item.done').count(),1);

    // Regression P1-① & P2 (Mobile UI):
    // 1. Switching done Saturday to 待安排 or toggling extendable off must NOT close Sunday.
    const mReg={...P.blank(),title:'手机回归项',color:2};
    const mRegSat={id:'mrsat',title:'',start:'2026-12-19T14:00',end:'2026-12-19T17:00',items:[{taskId:mReg.id,done:true}]};
    const mRegSun={id:'mrsun',title:'',start:'2026-12-20T14:00',end:'2026-12-20T17:00',items:[{taskId:mReg.id}]};
    await setPlan(page,{...P.initial(),tasks:[mReg],sessions:[mRegSat,mRegSun]});
    await page.locator('[data-day="2026-12-19"]').tap();
    await page.locator('[data-edit="'+mReg.id+'"][data-slot="mrsat"]').tap();
    await page.locator('[data-mode="none"]').tap();
    await page.locator('#sheetSave').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    let mData=await page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
    assert.equal(mData.tasks[0].done,false,'手机端已完成周六切待安排不得误结案整项');
    assert.equal(mData.sessions.length,1);
    assert.equal(mData.sessions[0].id,'mrsun');
    // 2. P2: Group sheet with closed task carrying historical red X must NOT show/carry it in 保存并续排.
    const closedRed={...P.blank(),title:'已结案历史红叉',color:2,done:true};
    const openPeer={...P.blank(),title:'仍未完成同伴',color:0};
    const closedOnlySess={id:'m-closed-only',title:'',start:'2026-12-19T09:00',end:'2026-12-19T10:00',
      items:[{taskId:closedRed.id,incomplete:true}]};
    const mixedGroupSess={id:'m-mixed-group',title:'',start:'2026-12-19T11:00',end:'2026-12-19T12:00',
      items:[{taskId:closedRed.id,incomplete:true},{taskId:openPeer.id}]};
    await setPlan(page,{...P.initial(),tasks:[closedRed,openPeer],sessions:[closedOnlySess,mixedGroupSess]});
    await page.locator('[data-day="2026-12-19"]').tap();
    await page.locator('[data-edit="'+closedRed.id+'"][data-slot="m-closed-only"]').tap();
    assert.ok(await page.locator('#saveAndContinue').isHidden(),'仅含已结案历史红叉项不应显示保存并续排');
    await page.locator('#sheetCancel').tap();
    await page.locator('[data-joint="m-mixed-group"]').tap();
    assert.ok(await page.locator('#saveAndContinue').isVisible());
    await page.locator('#saveAndContinue').tap();
    await page.locator('#titleField').waitFor();
    assert.equal(await page.locator('#titleField').inputValue(),'仍未完成同伴','整组保存并续排不得带入已结案历史红叉成员');
    await page.locator('#sheetCancel').tap();
    mData=await page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
    assert.equal(mData.tasks.find(t=>t.id===closedRed.id).done,true,'已结案历史红叉成员不得被意外重开');

    assert.deepEqual(errors,[]);
    console.log('PASS 手机端当天+续排单次完成、待办整项结案、历史红叉保留与 P1-①/P2 回归闭环');
  }catch(e){
    if(page)await page.screenshot({path:path.join(dir,'per-occurrence-done-failure.png')}).catch(()=>{});
    throw e;
  }finally{
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exit(1);});
