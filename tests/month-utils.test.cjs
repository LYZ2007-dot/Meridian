'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const P=require('../src/model');
const Month=require('../src/month-utils');
const F=require('./helpers/v21-fixtures.cjs');
const {today,month,totals}=F.expected();
const cells=grid=>grid.weeks.flatMap(w=>w.days);
const find=(date,plan=P.initial(),metric='minutes')=>cells(Month.grid(plan,date.slice(0,7),{metric,today})).find(d=>d.date===date);

test('周一首格、月首周日、闰年、跨年和上界占位',()=>{
  for(const bad of ['2026-1','2026-13','1899-12','2200-01',null,{}])assert.equal(Month.validMonth(bad),false);
  assert.equal(Month.shiftMonth('1900-01',-1),null);
  assert.equal(Month.shiftMonth('2199-12',1),null);
  assert.equal(Month.shiftMonth('2027-01',-1),month);
  assert.equal(Month.shiftMonth('2024-02',12),'2025-02');
  const june=Month.grid(P.initial(),'2025-06');
  assert.equal(june.from,'2025-05-26');
  assert.equal(june.before,'2025-07-07');
  assert.equal(cells(june).length,42);
  assert.equal(cells(Month.grid(P.initial(),'2024-02')).filter(d=>d.inMonth).length,29);
  assert.equal(find('2026-02-17').lunar,'正月');
  assert.equal(find('2026-02-18').lunar,'初二');
  assert.equal(find('2025-07-25').lunar,'闰六月');
  assert.deepEqual(find('2026-06-21').marks,[{name:'父亲节',kind:'festival'},{name:'夏至',kind:'term'}]);
  const end=cells(Month.grid(P.initial(),'2199-12')).at(-1);
  assert.equal(end.valid,false);
  assert.equal(end.lunar,null);
  assert.equal(end.completion,null);
  assert.equal(find('1900-01-01').valid,true);
});
test('共用、覆盖整项的红叉、重叠、只定日期、凌晨标记与校历',()=>{
  const plan=F.mixed(),grid=Month.grid(plan,month,{today});
  assert.deepEqual(grid.totals,totals);
  assert.equal(grid.weeks[2].academic.week,14);
  const cell=find(today,plan);
  assert.ok(cell.today);
  assert.equal(cell.level,2);
  assert.deepEqual(cell.previews.map(p=>[p.taskId,p.placementId,p.outcome]),[['D','day','done'],['A','shared','done']]);
  assert.equal(find(today,plan,'completion').level,3);
  assert.equal(find(today,plan,'off').level,0);
  plan.academicCalendar={enabled:false,terms:[]};
  assert.ok(Month.grid(plan,month).weeks.every(w=>w.academic===null));
});
test('06:00 裁切、区间并集、空块和重复安排，月总计只加本月',()=>{
  const p=F.mixed();
  p.sessions.push({id:'boundary',title:'',start:'2027-01-01T05:30',end:'2027-01-01T06:30',items:[{taskId:'A'}]},
    {id:'overnight',title:'',start:'2026-12-31T23:59',end:'2027-01-01T00:01',items:[]},
    {id:'twice',title:'',day:'2026-12-31',items:[{taskId:'A'}]});
  p.tasks[0].deadline='2026-12-31';
  p.tasks[1].deadline='2026-12-31';
  p.markers.push({...p.markers[0],id:'edge',at:'2027-01-01T06:00'});
  const grid=Month.grid(P.validate(p),month);
  assert.equal(grid.totals.busyMinutes,212);
  assert.equal(grid.totals.total,6);
  assert.equal(grid.totals.ddlCount,2);
  assert.equal(grid.totals.markerCount,1);
  assert.equal(grid.totals.completion,2/6);
  const next=cells(grid).find(d=>d.date==='2027-01-01');
  assert.deepEqual([next.total,next.busyMinutes,next.markerCount],[1,30,1]);
});
test('两种日程热力阈值和夏令时按墙上分钟计',()=>{
  for(const [minutes,level] of [[1,1],[119,1],[120,2],[239,2],[240,3],[359,3],[360,4],[1440,4]]){
    const t=P.scheduled({...P.blank(),title:'时长'},P.columnPoint(today,0),P.columnPoint(today,minutes));
    assert.equal(find(today,{...P.initial(),tasks:[t]}).level,level);
  }
  for(const [done,level] of [[0,1],[1,2],[2,3],[3,3],[4,4]]){
    const p=F.mixed();
    p.tasks.forEach((t,i)=>t.done=i<done);
    p.sessions=[{id:'only',title:'',day:today,items:p.tasks.filter(t=>!t.start).map(t=>({taskId:t.id}))}];
    assert.equal(find(today,p,'completion').level,level);
  }
  const prior=process.env.TZ;
  try{
    for(const zone of ['Asia/Shanghai','UTC','America/New_York']){
      process.env.TZ=zone;
      for(const date of ['2026-03-07','2026-10-31']){
        const t=P.scheduled({...P.blank(),title:'跨日'},P.columnPoint(date,0),P.columnPoint(date,1440));
        assert.equal(find(date,{...P.initial(),tasks:[t]}).busyMinutes,1440);
      }
    }
  }finally{if(prior)process.env.TZ=prior;else delete process.env.TZ;}
});
