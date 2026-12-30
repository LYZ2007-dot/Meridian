'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const P = require('../../src/model');
const D = require('../../src/desktop-sync');

const seed = 0x2122026;
const now = '2026-12-18T06:30:00.000Z';
const today = now.slice(0,10);
const specs = {
  'new-user': [10,12,1,5,2,1],
  '1-year': [400,900,60,500,250,12],
  '3-year': [1200,2800,180,1800,800,36],
  'heavy-limit': [1400,3500,210,2150,1200,42]
};
const courses = ['模电','线代','概率论','电磁学','程序设计','英语','机器人','读书会'];
const date = n => new Date(Date.parse(now)-n*86400000).toISOString();
const day = n => date(n).slice(0,10);
const clock = h => 'T'+String(h).padStart(2,'0')+':00';
const paragraph = '实验中重新核对了测量条件和每一步推导。下次先检查电路，再比较误差，把还没弄懂的地方留给周五讨论。';
const size = p => Buffer.byteLength(P.serialize(p));
const digest = p => createHash('sha256').update(P.serialize(p)).digest('hex');

// Spread extra text over existing notes. Separate halves make merge deltas exactly additive.
function grow(plan, target, side=0, ascii=false) {
  const next=structuredClone(plan);
  let remaining=target-size(next);
  assert.ok(remaining>=0,'fixture already has '+size(next)+' bytes, target '+target);
  const sample=ascii?'Lab report: align the sensors before taking another reading. ':paragraph;
  for(let i=side; remaining>0 && i<next.memos.length; i+=2){
    const memo=next.memos[i];
    const n=Math.min(ascii?15000:3000,Math.floor(remaining/(ascii?1:3)));
    const extra=sample.repeat(Math.ceil(n/sample.length)).slice(0,n);
    remaining-=Buffer.byteLength(extra);
    const tail=remaining<3?remaining:0;
    memo.body='x'.repeat(tail)+extra+memo.body;
    remaining-=tail;
  }
  assert.equal(size(next),target);
  return P.validate(next);
}

function profile(name) {
  const [tasks,count,goals,memos,notes,months]=specs[name];
  let state=seed;
  const rand=n=>Math.floor(n*((state=(Math.imul(state,1664525)+1013904223)>>>0)/2**32));
  const p={...P.initial(),sessions:[],markers:[]};
  const span=months*30;
  const repeated=[];
  let fixed=0;
  for(let i=0;i<tasks;i++){
    const age=i<4?0:Math.floor(i*span/tasks);
    const t={id:'t'+i,title:courses[i%8]+['复习','实验','汇报','作业'][rand(4)]+' '+i,
      location:['图书馆','教学楼','宿舍','活动室'][rand(4)],notes:i%4?'':'整理课堂问题后发给组员',
      start:null,end:null,duration:60,color:i%3,done:age>10 && i%9!==0};
    if(i%7===0)t.deadline=day(age)+'T21:30';
    if(i%19===0)t.starred=true;
    if(i%8===1)t.done=false; // unscheduled
    else if(i%8===0 || i%8===2){
      const h=i===0?9:i===2?11:8+rand(12);
      t.start=day(age)+clock(h);
      t.end=day(age)+clock(h+1);
      fixed++;
    }else repeated.push({t,age});
    p.tasks.push(t);
  }
  let last;
  for(let k=0;k<count-fixed;k++){
    const {t,age}=repeated[k%repeated.length];
    const round=Math.floor(k/repeated.length);
    const d=day(k===2?0:age+round*2), h=k<2?14:k===2?15:8+rand(12);
    const item={taskId:t.id};
    if(k%3!==2)item.progress='第'+(round+1)+'次，核对到第'+(1+rand(12))+'页';
    if(round||age>7){
      if(k%8===0)item.incomplete=true;
      else if(k%6!==1)item.done=true;
    }
    if(k%8===1)last.items.push(item);
    else {
      const range=k%15===5?{day:d}:{start:d+clock(h),end:d+clock(h+2)};
      last={id:'s'+k,title:'',...range,items:[item]};
      p.sessions.push(last);
    }
  }
  for(let i=0;i<months*3;i++)p.markers.push({id:'p'+i,title:'答疑开始',at:day(i*10)+'T15:30',color:'#7d4ec2'});
  for(let i=0;i<goals;i++){
    const createdAt=new Date(Date.UTC(2026,11-Math.floor(i/5),1)).toISOString();
    const done=i>4&&i%6!==0;
    p.monthlyGoals.push({id:'g'+i,month:createdAt.slice(0,7),title:courses[i%8]+'阶段复盘',groupId:i%3,
      notes:'每周一次',progress:'整理了两章',done,doneAt:done?createdAt:null,createdAt,updatedAt:createdAt});
  }
  for(let i=0;i<memos;i++){
    const createdAt=date(Math.floor(i*span/memos));
    const topic=courses[i%8], prefix=['学习','校园','项目'][i%3];
    const body=topic+'第'+i+'次记录。'+['课后再做一遍例题。','和室友交流了新的解法。','晚上讨论了实验误差。'][rand(3)]
      +' #'+prefix+'/'+topic+' #复盘/周记'+(i%29===0?'\n'+paragraph.repeat(4):'');
    p.memos.push({id:'m'+i,body,pinned:i%173===0,archived:i%6===4,annotations:[],
      refs:i%2===0&&i+2<memos?['m'+(i+2)]:[],createdAt,updatedAt:createdAt});
  }
  for(let i=0;i<notes;i++){
    const m=p.memos[Math.floor(i/2)*3];
    m.annotations.push({id:'a'+i,text:'复查第'+(1+rand(12))+'题的推导，补上单位。',
      ...(i%5?{source:'user'}:{source:'ai',perspective:'review'}),createdAt:m.createdAt});
  }
  let plan=P.validate(p);
  if(name==='heavy-limit')plan=grow(plan,1992294);
  assert.equal(P.serialize(D.parse(P.serialize(plan))),P.serialize(plan));
  assert.equal(describe(plan).occurrences,count);
  assert.ok(size(plan)<=P.MAX_SYNC_BYTES);
  return plan;
}

function describe(p){
  const ss=p.sessions, items=ss.flatMap(s=>s.items);
  const ranges=[...ss,...p.tasks].filter(t=>t.start).sort((a,b)=>a.start.localeCompare(b.start));
  let end='', overlaps=0;
  for(const r of ranges){
    if(r.start<end)overlaps++;
    if(r.end>end)end=r.end;
  }
  const unique=new Set(items.map(i=>i.taskId)).size;
  const fixed=p.tasks.filter(t=>t.start).length;
  return {tasks:p.tasks.length,open:p.tasks.filter(t=>!t.done).length,free:p.tasks.length-unique-fixed,
    fixed,sessions:ss.length,shared:ss.filter(s=>s.items.length>1).length,dayOnly:ss.filter(s=>s.day).length,
    occurrences:fixed+items.length,continuations:items.length-unique,overlaps,progress:items.filter(i=>i.progress).length,
    markers:p.markers.length,deadlines:p.tasks.filter(t=>t.deadline).length,goals:p.monthlyGoals.length,
    months:new Set(p.monthlyGoals.map(g=>g.month)).size,memos:p.memos.length,
    annotations:p.memos.flatMap(m=>m.annotations).length,refs:p.memos.flatMap(m=>m.refs).length,
    archived:p.memos.filter(m=>m.archived).length,longest:Math.max(...p.memos.map(m=>m.body.length)),
    bytes:size(p),units:P.serialize(p).length,hash:digest(p)};
}

function boundaries(){
  const limit=P.MAX_SYNC_BYTES, half=1468006;
  const base=grow(profile('1-year'),2*half-(limit+1));
  const local=grow(base,half), remote=grow(base,half,1);
  const merged=D.merge(base,local,remote);
  assert.equal(size(merged),limit+1);
  return {base,local,remote,below:grow(base,limit-1),above:grow(base,limit+1)};
}
module.exports={seed,now,today,specs,profile,describe,boundaries,grow,size};
