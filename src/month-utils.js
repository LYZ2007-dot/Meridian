'use strict';
const MonthUtils = ((P,F,A)=>{
  const validMonth=month=>typeof month==='string'&&P.validDate(month+'-01');
  function shiftMonth(month,delta){
    if(!validMonth(month)||!Number.isSafeInteger(delta))return null;
    const n=Number(month.slice(0,4))*12+Number(month.slice(5))-1+delta;
    return n<1900*12||n>=2200*12?null:Math.floor(n/12)+'-'+String(n%12+1).padStart(2,'0');
  }
  function lunarLabel(date){
    const lunar=F.toLunar(date);
    if(!lunar)return null;
    const {day,month,isLeap}=lunar;
    if(day===1)return (isLeap?'闰':'')+['正','二','三','四','五','六','七','八','九','十','冬','腊'][month-1]+'月';
    if(day===10)return '初十';
    if(day===20)return '二十';
    if(day===30)return '三十';
    return ['初','十','廿'][Math.floor(day/10)]+'一二三四五六七八九'[day%10-1];
  }
  function level(metric,{completion:c,busyMinutes:m}){
    if(metric==='completion')return c===null?0:c<0.25?1:c<0.5?2:c<1?3:4;
    if(metric==='minutes')return m===0?0:m<120?1:m<240?2:m<360?3:4;
    return 0;
  }
  const counts=()=>({busyMinutes:0,total:0,done:0,incomplete:0,unmarked:0,completion:null,ddlCount:0,markerCount:0});
  const rate=row=>row.total?row.done/row.total:null;
  const cmp=(a,b)=>a<b?-1:a>b?1:0;
  function grid(plan,month,{today=P.columnDate(),metric='minutes'}={}){
    if(!validMonth(month)||!['minutes','completion','off'].includes(metric))throw Error('请检查月份与热力图选项。');
    const from=P.monday(month+'-01'),before=P.shift(from,42);
    const tasks=new Map(plan.tasks.map(t=>[t.id,t]));
    const cells=new Map();
    for(let i=0;i<42;i++)cells.set(P.shift(from,i),{blocks:[],...counts()});
    for(const t of plan.tasks){
      if(t.deadline&&P.outcome(t)==='unmarked'){
        const cell=cells.get(P.columnDate(P.deadlineAt(t.deadline)));
        if(cell)cell.ddlCount++;
      }
    }
    for(const m of plan.markers||[]){
      const cell=cells.get(P.columnDate(m.at));
      if(cell)cell.markerCount++;
    }
    for(const block of P.scheduledBlocks(plan)){
      if(block.day){
        cells.get(block.day)?.blocks.push({block,start:-1,end:0});
        continue;
      }
      const first=P.columnDate(block.start);
      for(let d=first<from?from:first;d<before&&P.columnPoint(d,0)<block.end;d=P.shift(d,1)){
        cells.get(d).blocks.push({block,start:Math.max(0,P.columnOffset(block.start,d)),
          end:Math.min(1440,P.columnOffset(block.end,d))});
      }
    }
    const totals=counts();
    function day(date){
      const valid=P.validDate(date),inMonth=date.startsWith(month+'-'),previews=[];
      const {blocks,...row}=valid?cells.get(date):{blocks:[],...counts()};
      let until=0;
      for(const {block,start,end} of blocks.sort((a,b)=>a.start-b.start||cmp(a.block.id,b.block.id))){
        row.busyMinutes+=Math.max(0,end-Math.max(start,until));
        until=Math.max(until,end);
        for(const item of block.items||[null]){
          const task=item?tasks.get(item.taskId):block;
          const outcome=P.itemOutcome(task,item);
          row.total++;
          row[outcome]++;
          if(previews.length<2)previews.push({taskId:task.id,placementId:block.id,title:task.title,groupId:task.color,outcome});
        }
      }
      row.completion=rate(row);
      if(inMonth)for(const key of Object.keys(totals))if(key!=='completion')totals[key]+=row[key];
      return {...row,date,valid,inMonth,today:valid&&date===today,level:level(metric,row),
        marks:F.forDate(date).items.map(item=>({...item})),lunar:lunarLabel(date),previews};
    }
    const weeks=Array.from({length:6},(_,i)=>{
      const monday=P.shift(from,i*7);
      return {monday,academic:A.getAcademicWeek(monday,plan),days:Array.from({length:7},(_,j)=>day(P.shift(monday,j)))};
    });
    totals.completion=rate(totals);
    return {month,metric,from,before,weeks,totals};
  }
  return {validMonth,shiftMonth,grid};
})(typeof module==='object'?require('./model'):Planner,
   typeof module==='object'?require('./festivals'):Festivals,
   typeof module==='object'?require('./academic-weeks'):AcademicWeeks);
if(typeof module==='object')module.exports=MonthUtils;
