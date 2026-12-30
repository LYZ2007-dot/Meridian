'use strict';
const {blank,shift,stamp,toPoint,scheduled,initial}=require('../src/model');

function weekPlan(week='2026-12-14') {
  function entry(title, color, place, day, start, minutes) {
    const task = {...blank(), title, location:place, color, duration:minutes};
    if(day==null) return task;
    const date = shift(week,day);
    return {...scheduled(task,stamp(date,start),toPoint(date,start+minutes)), done:day<2 && start<720};
  }
  return {...initial(),tasks:[
    entry('弄懂条件概率',0,'图书馆',null,0,60),
    entry('复习矩阵求逆',0,'',null,0,60),
    entry('取快递',1,'校园驿站',null,0,30),
    entry('给家里打电话',1,'',null,0,30),
    entry('完成物理实验报告',2,'',null,0,90),
    entry('整理小组汇报材料',2,'',null,0,60),
    entry('高等数学',0,'教学楼 201',0,540,105),
    entry('小组讨论',2,'图书馆',0,840,90),
    entry('整理实验数据',2,'实验室',1,600,120),
    entry('羽毛球',1,'体育馆',1,960,90),
    entry('英语课',0,'教学楼 102',2,510,90),
    entry('午餐',1,'一食堂',2,720,60),
    entry('读书分享会',0,'',2,900,90),
    entry('课程实验',2,'实验楼 302',3,810,150),
    entry('组会',0,'会议室',3,900,120),
    entry('项目例会',0,'会议室 A',4,570,90),
    entry('写课程论文',2,'图书馆',4,870,120),
    entry('骑行',1,'滨江步道',5,600,120),
    entry('阅读文献',0,'',6,840,120)
  ]};
}

async function setPlan(page,plan=weekPlan()){
  await page.evaluate(value=>localStorage.setItem('shiyu.planner.v1',JSON.stringify(value)),plan);
  await page.reload();
}

// The standalone page may still be waiting for a Web Lock after keyup.
async function undoAndWait(page){
  await page.keyboard.press('Control+z');
  await page.waitForFunction(()=>!pendingWrite);
}

// Frozen v2.0 wire shape. Do not derive expected fields from today's validator.
function upgradeSamples(){
  const {legacy,sized}=require('./helpers/v21-fixtures.cjs');
  const task={id:'old',title:'修收音机',location:'实验室',notes:'保留缩进\n  焊接',
    start:null,end:null,duration:60,color:0,done:false};
  const {version,groups,showOverdue,zoom,theme,titleSize,step,startHour}=legacy();
  const plan={version,tasks:[
    {...task,starred:true,deadline:'2026-12-20T17:00'},
    {...task,id:'parts',title:'整理元件',color:1},
    {...task,id:'log',title:'记录进度',color:2}],
    sessions:[{id:'day',title:'',day:'2026-12-17',items:[{taskId:'parts',incomplete:true}]},
      {id:'late',title:'小组实验',start:'2026-12-18T23:30',end:'2026-12-19T01:00',
        items:[{taskId:'parts',progress:'第二次'},{taskId:'log',done:true}]}],
    markers:[{id:'bell',title:'收工',at:'2026-12-19T00:50',color:'#1f8a7d'}],
    groups,showOverdue,zoom,theme,doneStyle:'slash',academicCalendar:{enabled:true,terms:[
      {name:'秋季',startDate:'2026-09-07',weeks:17,type:'term'}]},
    titleSize,step,startHour};
  const full=structuredClone(plan);
  for(let i=0;i<13;i++)full.tasks.push({...task,id:'filler'+i,notes:'文'.repeat(50000)});
  const last={...task,id:'last',notes:''};
  full.tasks.push(last);
  const left=2097152-Buffer.byteLength(JSON.stringify(full));
  last.notes='文'.repeat(Math.floor(left/3))+'x'.repeat(left%3);
  // v2.0 desktop used two-space indentation, mobile exported compact JSON.
  return {desktop:JSON.stringify(plan,null,2),legacy:JSON.stringify(plan),
    empty:JSON.stringify({...plan,monthlyGoals:[],memos:[]},null,2),
    legacyLimit:JSON.stringify(full),limit:JSON.stringify(sized(2097152))};
}

module.exports={weekPlan,setPlan,undoAndWait,upgradeSamples};
