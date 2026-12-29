'use strict';
// Isolated profiles: neither side reads the user's installed Windows app or browser profile.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium,webkit}=require('playwright');
const P=require('../src/model');
const {weekPlan,setPlan}=require('./week-plan');
const url=file=>pathToFileURL(path.resolve(__dirname,'..',file)).href;
const read=page=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v1')));
const click=(page,selector)=>page.locator(selector).first().click();
async function backup(page,button){
  const [download]=await Promise.all([page.waitForEvent('download'),click(page,button)]);
  const filename=await download.path();
  return {name:'Meridian备份.json',mimeType:'application/json',buffer:await fs.readFile(filename)};
}
async function run(){
  const desktop=await chromium.launch({channel:'msedge'});
  let phone;
  try{
    phone=process.env.SHIYU_BROWSER==='msedge'?await chromium.launch({channel:'msedge'}):await webkit.launch();
    const pc=await desktop.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    const ios=await phone.newPage({viewport:{width:375,height:812},hasTouch:true,isMobile:true,locale:'zh-CN'});
    const errors=[];
    for(const page of [pc,ios]){
      page.setDefaultTimeout(4000);
      page.on('pageerror',err=>errors.push(err.message));
      await page.clock.setFixedTime(new Date(2026,11,18,10));
    }
    const plan=weekPlan(),[first,second,third]=plan.tasks;
    first.starred=true;
    first.notes='\n理论课 · 复习\r\n带上习题集';
    second.deadline='2026-12-18T15:30';
    third.incomplete=true;
    plan.groups.reverse();
    plan.sessions=[
      {id:'old',title:'',day:'2026-12-17',items:[{taskId:first.id,progress:'第一章'}]},
      {id:'late',title:'一起复习',start:'2026-12-18T23:30',end:'2026-12-19T01:00',
        items:[{taskId:first.id,progress:'第二章'},{taskId:second.id}]}
    ];
    await pc.goto(url('Meridian.html'));
    await setPlan(pc,plan);
    await click(pc,'#settingsBtn');
    const original=await backup(pc,'#export');
    assert.deepEqual(JSON.parse(original.buffer),P.wire(P.validate(plan)));

    await ios.goto(url('ios/Zhaomu/Web/index.html'));
    await click(ios,'#settings');
    await ios.locator('#importFile').setInputFiles(original);
    await click(ios,'#confirmOK');
    assert.deepEqual(await read(ios),P.wire(P.validate(plan)));
    await click(ios,'[data-edit="'+first.id+'"][data-slot="late"]');
    await ios.locator('#taskProgress').fill('已读到第三章');
    await click(ios,'#sheetSave');
    await ios.locator('#titleField').waitFor({state:'hidden'});
    plan.sessions[1].items[0].progress='已读到第三章';
    await click(ios,'#settings');
    const edited=await backup(ios,'[data-action=export]');
    assert.deepEqual(JSON.parse(edited.buffer),P.wire(P.validate(plan)));

    await pc.locator('#importFile').setInputFiles(edited);
    await click(pc,'#confirmBox .primary');
    await pc.reload();
    assert.deepEqual(await read(pc),P.wire(P.validate(plan)));
    assert.deepEqual(errors,[]);
    console.log('PASS 桌面网页导出 → 手机导入并改动跨夜共用时段 → 桌面导入重启，逐字段核对通过');
  }finally{
    await phone?.close();await desktop.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
