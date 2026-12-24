'use strict';
const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const P=require('../src/model');
const {setPlan}=require('./week-plan');

const desktopUrl=pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const mobileUrl=pathToFileURL(path.resolve(__dirname,'../ios/Zhaomu/Web/index.html')).href;
const day='2026-12-22';

(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const errors=[];
  try{
    // 1. Desktop E2E regressions
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push('desktop: '+e.message));
    const $=s=>page.locator(s);
    const read=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));

    await page.clock.setFixedTime(new Date(2026,11,22,10,0));
    await page.goto(desktopUrl);

    // P0-①: task with extendable day-only session A (with progress) + fixed timed slot B (extendable:false)
    // Dragging fixed slot B to a new time must NOT touch A or create a ghost session.
    const tP01={...P.scheduled({...P.blank(),title:'双重安排',color:0},'2026-12-23T10:00','2026-12-23T11:00'),extendable:false};
    const sessA={id:'sess-a',title:'',day:'2026-12-22',items:[{taskId:tP01.id,progress:'旧进度A'}]};
    // P0-②: ordinary day-only task carrying preserved task.progress
    const tP02={...P.blank(),title:'保留进度',color:1,extendable:false,progress:'做到第 5 题'};
    const sessP02={id:'sess-p02',title:'',day:'2026-12-22',items:[{taskId:tP02.id}]};
    // P1-③: ordinary day-only task (with red X) opening "一起安排" + another ordinary day-only task picked into group
    const tP13a=P.withOutcome({...P.blank(),title:'普通红叉当天',color:2,extendable:false},'incomplete');
    const sessP13a={id:'sess-p13a',title:'',day:'2026-12-22',items:[{taskId:tP13a.id}]};
    const tP13b={...P.blank(),title:'被选入普通当天',color:1,extendable:false};
    const sessP13b={id:'sess-p13b',title:'',day:'2026-12-23',items:[{taskId:tP13b.id}]};
    // P1-⑤ & P1-⑦ & P2-10a: early-morning parallel session with progress & occurrence red X
    const tNightA={...P.blank(),title:'熬夜甲',color:0};
    const tNightB={...P.blank(),title:'熬夜乙',color:2};
    const sessNight={id:'sess-night',title:'',start:'2026-12-23T01:00',end:'2026-12-23T02:00',
      items:[{taskId:tNightA.id,progress:'推进到第 4 步',incomplete:true},{taskId:tNightB.id}]};
    // P2-10a: timed extendable session
    const tFlex={...P.blank(),title:'弹性卡片',color:0};
    const sessFlex={id:'sess-flex',title:'',start:'2026-12-24T10:00',end:'2026-12-24T11:00',items:[{taskId:tFlex.id}]};

    await setPlan(page,{
      ...P.initial(),
      tasks:[tP01,tP02,tP13a,tP13b,tNightA,tNightB,tFlex],
      sessions:[sessA,sessP02,sessP13a,sessP13b,sessNight,sessFlex]
    });

    // Test P0-①: drag fixed card B down by 1 hour (10:00->11:00 to 11:00->12:00)
    const cardB=$('.event[data-id="'+tP01.id+'"]');
    const boxB=await cardB.boundingBox();
    await page.mouse.move(boxB.x+boxB.width/2,boxB.y+boxB.height/2);
    await page.mouse.down();
    await page.mouse.move(boxB.x+boxB.width/2,boxB.y+boxB.height/2+60,{steps:8});
    await page.mouse.up();
    await page.waitForTimeout(160);
    let data=await read();
    assert.equal(data.tasks.find(t=>t.id===tP01.id).start,'2026-12-23T11:00');
    const p01Sessions=data.sessions.filter(s=>s.items.some(i=>i.taskId===tP01.id));
    assert.equal(p01Sessions.length,1,'不得生成多余幽灵 session 或删掉原当天 A');
    assert.equal(p01Sessions[0].id,'sess-a');
    assert.equal(p01Sessions[0].items[0].progress,'旧进度A');

    // Test P0-②: reopen ordinary day-only task, edit title only, save -> task.progress must remain
    await $('.day-list[data-session="sess-p02"]').click();
    await $('#editor[open]').waitFor();
    await $('#titleField').fill('保留进度已改名');
    await $('#editForm .primary').click();
    await $('#editor').waitFor({state:'hidden'});
    data=await read();
    assert.equal(data.tasks.find(t=>t.id===tP02.id).progress,'做到第 5 题');
    assert.equal(data.tasks.find(t=>t.id===tP02.id).extendable,false);

    // Test P1-③: ordinary day-only task with red X -> check extendable -> click "一起安排" -> pick tP13b -> save
    await $('.day-list[data-session="sess-p13a"]').click();
    await $('#editor[open]').waitFor();
    await $('#extendable').check();
    await $('#newSession').click();
    await $('#sessionForm').waitFor();
    await $('#sessionChoices [data-pick="'+tP13b.id+'"]').click();
    await $('#sessionForm .primary').click();
    await $('#editor').waitFor({state:'hidden'});
    data=await read();
    const saved13a=data.tasks.find(t=>t.id===tP13a.id);
    const saved13b=data.tasks.find(t=>t.id===tP13b.id);
    assert.equal(Object.hasOwn(saved13a,'extendable'),false,'一起安排保存后主项不得残留 extendable:false');
    assert.equal(Object.hasOwn(saved13b,'extendable'),false,'被选入共用组项不得残留 extendable:false');
    assert.equal(P.outcome(saved13a),'unmarked','顶层红叉应迁至单次安排');
    assert.equal(data.sessions.find(s=>s.id==='sess-p13a').items.find(i=>i.taskId===tP13a.id).incomplete,true);

    // Test P1-⑤ & P1-⑦: open early-morning parallel session -> toggle day -> time (date must stay 2026-12-23)
    // And detach member with progress (confirm dialog appears), then re-add (progress & incomplete restored)
    const nightCard=$('.event[data-session="sess-night"]');
    await nightCard.scrollIntoViewIfNeeded();
    await nightCard.hover();
    await nightCard.locator('.session-edit').click();
    await $('#sessionForm').waitFor();
    assert.equal(await $('#startDate').inputValue(),'2026-12-23');
    await $('[data-slot="day"]').click();
    assert.equal(await $('#sessionDay').inputValue(),'2026-12-22');
    await $('[data-slot="time"]').click();
    assert.equal(await $('#startDate').inputValue(),'2026-12-23','凌晨并列组切只定日期再切回指定时段不得提前一天');
    assert.equal(await $('#startTime').inputValue(),'01:00');
    // Detach 熬夜甲 (has progress -> requires confirm), confirm, then re-add from choices
    await $('[data-detach="0"]').click();
    await $('#confirmBox[open]').waitFor();
    await $('#confirmBox .primary').click();
    await $('#confirmBox').waitFor({state:'hidden'});
    assert.equal(await $('#sessionRows .session-row').count(),1);
    await $('#sessionChoices [data-pick="'+tNightA.id+'"]').click();
    assert.equal(await $('#sessionRows .session-row').count(),2);
    assert.equal(await $('#sessionRows .progress-input').nth(1).inputValue(),'推进到第 4 步');
    assert.match(await $('#sessionRows .session-row').nth(1).innerText(),/没完成/);
    await $('#sessionForm .primary').click();
    await $('#editor').waitFor({state:'hidden'});
    data=await read();
    const savedNight=data.sessions.find(s=>s.id==='sess-night');
    assert.equal(savedNight.start,'2026-12-23T01:00');
    const savedNightA=savedNight.items.find(i=>i.taskId===tNightA.id);
    assert.equal(savedNightA.progress,'推进到第 4 步');
    assert.equal(savedNightA.incomplete,true);

    // Test P2-10a: drag extendable card and drop back onto original slot -> undo button stays disabled
    await page.reload();
    assert.ok(await $('#undo').isDisabled());
    const flexCard=$('.event[data-session="sess-flex"]');
    const flexBox=await flexCard.boundingBox();
    await page.mouse.move(flexBox.x+flexBox.width/2,flexBox.y+flexBox.height/2);
    await page.mouse.down();
    await page.mouse.move(flexBox.x+flexBox.width/2+8,flexBox.y+flexBox.height/2+2,{steps:4});
    await page.mouse.move(flexBox.x+flexBox.width/2,flexBox.y+flexBox.height/2,{steps:4});
    await page.mouse.up();
    await page.waitForTimeout(160);
    assert.ok(await $('#undo').isDisabled(),'拖弹性卡片落回原时段不应压入无效撤销记录');

    console.log('PASS 桌面端全部审计回归测试（P0-①、P0-②、P1-③、P1-⑤、P1-⑦、P2-10a）');
    await page.close();

    // 2. Mobile E2E regressions
    const phone={...devices['iPhone 13'],viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:1};
    const mPage=await browser.newPage(phone);
    mPage.setDefaultTimeout(5000);
    mPage.on('pageerror',e=>errors.push('mobile: '+e.message));
    await mPage.clock.setFixedTime(new Date(2026,11,22,10,0));
    await mPage.goto(mobileUrl);

    const mP02={...P.blank(),title:'手机保留进度',color:1,extendable:false,progress:'做到第 8 题'};
    const mSessP02={id:'m-p02',title:'',day,items:[{taskId:mP02.id}]};
    const mP13a=P.withOutcome({...P.blank(),title:'手机普通红叉',color:2,extendable:false},'incomplete');
    const mSessP13a={id:'m-p13a',title:'',day,items:[{taskId:mP13a.id}]};
    const mP13b={...P.blank(),title:'手机同伴普通',color:0,extendable:false};
    const mSessP13b={id:'m-p13b',title:'',day:'2026-12-23',items:[{taskId:mP13b.id}]};
    // P2-10b: same-day day-only + timed session, and fixed slot + later session
    const mContSame={...P.blank(),title:'同日续排',color:0};
    const mContSameDay={id:'m-same-day',title:'',day,items:[{taskId:mContSame.id}]};
    const mContSameTime={id:'m-same-time',title:'',start:day+'T14:00',end:day+'T15:00',items:[{taskId:mContSame.id}]};
    const mContFixed=P.scheduled({...P.blank(),title:'固定后续',color:1},day+'T09:00',day+'T10:00');
    const mContFixedFollow={id:'m-fixed-follow',title:'',start:day+'T16:00',end:day+'T17:00',items:[{taskId:mContFixed.id}]};
    // P2-10d: marker at 15:10 + deadline at 15:30 + deadline at 16:20 (must NOT be swallowed) + marker at 15:30
    const mDue1={...P.blank(),title:'截止甲',color:2,deadline:day+'T15:30'};
    const mDue2={...P.blank(),title:'截止乙',color:2,deadline:day+'T16:20'};
    const mMark1={id:'mm1',title:'时间点前',at:day+'T15:10',color:'#7d4ec2'};
    const mMark2={id:'mm2',title:'同刻时间点',at:day+'T15:30',color:'#1f8a7d'};

    await setPlan(mPage,{
      ...P.initial(),
      tasks:[mP02,mP13a,mP13b,mContSame,mContFixed,mDue1,mDue2],
      sessions:[mSessP02,mSessP13a,mSessP13b,mContSameDay,mContSameTime,mContFixedFollow],
      markers:[mMark1,mMark2]
    });

    // Test P2-10b: both timed continuations show 续 badge in mobile agenda list
    const sameTimeCard=mPage.locator('[data-edit="'+mContSame.id+'"][data-slot="m-same-time"]');
    assert.match(await sameTimeCard.innerText(),/续/,'同日只定日期+定时续排应显示续标记');
    const fixedFollowCard=mPage.locator('[data-edit="'+mContFixed.id+'"][data-slot="m-fixed-follow"]');
    assert.match(await fixedFollowCard.innerText(),/续/,'固定时段+后续续排应显示续标记');

    // Test P2-10d: in timeline view, all 4 labels (2 markers + 2 deadlines 50min apart) are rendered & non-overlapping
    await mPage.locator('[data-display="grid"]').tap();
    const mLabels=await mPage.locator('#timeline .due-label,#timeline .marker-label').evaluateAll(els=>
      els.map(el=>({text:el.textContent.trim(),top:el.offsetTop,bottom:el.offsetTop+el.offsetHeight})).sort((a,b)=>a.top-b.top)
    );
    assert.equal(mLabels.length,4,'50 分钟后的第二个截止标签不应被误折叠: '+JSON.stringify(mLabels));
    for(let i=1;i<mLabels.length;i++){
      assert.ok(mLabels[i].top>=mLabels[i-1].bottom,'手机端时间点与截止标签不应重叠: '+JSON.stringify(mLabels));
    }

    // Back to list view to test P0-② and P1-③
    await mPage.locator('[data-display="list"]').tap();
    await mPage.locator('[data-edit="'+mP02.id+'"]').tap();
    await mPage.locator('#titleField').fill('手机保留进度已改名');
    await mPage.locator('#sheetSave').tap();
    await mPage.locator('#sheet').waitFor({state:'hidden'});
    let mData=await mPage.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
    assert.equal(mData.tasks.find(t=>t.id===mP02.id).progress,'做到第 8 题');
    assert.equal(mData.tasks.find(t=>t.id===mP02.id).extendable,false);

    // P1-③ mobile: ordinary day-only with red X -> enable extendable -> "一起安排" -> pick mP13b -> save
    await mPage.locator('[data-edit="'+mP13a.id+'"]').tap();
    await mPage.locator('#extendable').tap();
    await mPage.locator('#newSession').tap();
    await mPage.locator('#teChoices [data-pick="'+mP13b.id+'"]').tap();
    await mPage.locator('#sheetSave').tap();
    await mPage.locator('#sheet').waitFor({state:'hidden'});
    mData=await mPage.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
    const mSaved13a=mData.tasks.find(t=>t.id===mP13a.id);
    const mSaved13b=mData.tasks.find(t=>t.id===mP13b.id);
    assert.equal(Object.hasOwn(mSaved13a,'extendable'),false);
    assert.equal(Object.hasOwn(mSaved13b,'extendable'),false);
    assert.equal(P.outcome(mSaved13a),'unmarked');
    assert.equal(mData.sessions.find(s=>s.id==='m-p13a').items.find(i=>i.taskId===mP13a.id).incomplete,true);

    console.log('PASS 手机端全部审计回归测试（P0-②、P1-③、P2-10b、P2-10d）');
    assert.deepEqual(errors,[]);
  }finally{
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exit(1);});
