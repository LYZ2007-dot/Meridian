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

module.exports={weekPlan,setPlan};
