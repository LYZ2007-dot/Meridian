'use strict';
// Capture the real touch interface with fictional records. No live planner data is accessed.
const fs=require('node:fs');
const path=require('node:path');
const {webkit}=require('playwright');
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
  const browser=await webkit.launch();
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
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
