'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../src/memo-utils');
const F=require('./helpers/v21-fixtures.cjs');
const memo=(id,body,day=1,archived=false)=>({id,body,tags:M.parseTags(body),archived,pinned:false,annotations:[],
  createdAt:'2026-12-'+String(day).padStart(2,'0')+'T08:00:00.000Z'});
test('完整标签、颜色歧义、URL、层数、全角和坏斜线',()=>{
  assert.deepEqual(M.parseTags('#学习/模电/期末 #AI_lab-2 #42 https://x.example/#错 #ff00aa #ai_LAB-2'),
    ['学习/模电/期末','ai_lab-2','42']);
  assert.deepEqual(M.parseTags('##甲 C#乙 \\#丙 a#b /#d #f//d #f/ #/y #-- #a/- #2026 #f0A #ffff #FF00AA00 '+
    'www.site/path?#x ftp://foo/;#错 hi@site.io,#错。#年/2026「#ＡＩ_１【#例子，#二/三'),
    ['年/2026','ai_1','例子','二/三']);
  assert.equal(M.normalizeTag('#２０２６'),'2026');
  assert.equal(M.normalizeTag('Ａ/B'),'a/b');
  for(const x of ['#','#a/','#a//b','x y','a/-','x'.repeat(33),'a/'.repeat(8)+'b'])assert.throws(()=>M.normalizeTag(x));
  assert.throws(()=>M.parseTags('#a/b/c/d/e/f/g/h/i'));
  assert.throws(()=>M.parseTags(Array.from({length:65},(_,i)=>'#tag'+i).join(' ')));
  assert.throws(()=>M.parseTags('#'+'a'.repeat(32)+'/'+'b'.repeat(32)));
});
test('树按父前缀去重，筛选取交集，置顶和归档独立',()=>{
  const rows=[memo('a','#学习 #学习/模电 #学习/物理 #constructor'),memo('b','#学习/模电 #__proto__',2),memo('c','#学习法',3,true)];
  rows[0].pinned=true;
  rows[1].annotations.push({text:'ＡＩ 实验'});
  const active=M.filter(rows);
  assert.deepEqual(active.map(m=>m.id),['a','b']);
  const tree=M.tagTree(active);
  assert.equal(tree[0].count,2);
  assert.equal(tree[0].directCount,1);
  assert.equal(tree[0].children[0].path,'学习/模电');
  assert.deepEqual(tree.slice(1).map(t=>t.path),['__proto__','constructor']);
  assert.deepEqual(M.filter(rows,{query:' Ai ',tag:'#学习',from:'2026-12-02',before:'2026-12-03',pinned:false}),[rows[1]]);
  assert.equal(M.filter(rows,{tag:'学习',archived:'all'}).length,2);
  assert.deepEqual(M.filter(rows,{memoId:'c'}),[rows[2]]);
  assert.equal(M.filter(rows,{archived:'archived'}).length,1);
  assert.throws(()=>M.filter(rows,{from:'2026-02-29'}));
  assert.throws(()=>M.filter(rows,{from:'2026-01-01',before:'2026-01-01'}));
});
test('本地零点、DST、昨日延续、未来记录、周一补位与闰年 54 周',()=>{
  const old=process.env.TZ;
  try{
    for(const [zone,day] of [['Asia/Shanghai','2026-03-08'],['UTC','2026-03-08'],['America/New_York','2026-03-07']]){
      process.env.TZ=zone;
      assert.equal(M.localDay('2026-03-08T04:30:00.000Z'),day);
      const days=M.heatmap([],{today:'2026-03-09'}).days;
      assert.equal(days.length,84);
      assert.equal(new Set(days.map(d=>d.date)).size,84);
    }
  }finally{if(old)process.env.TZ=old;else delete process.env.TZ;}
  const rows=[1,2,3,4,6,7].flatMap((n,d)=>Array.from({length:n},(_,i)=>memo(d+'_'+i,'#学习',d+1)));
  const today='2026-12-07';
  assert.deepEqual(M.stats(rows.concat(memo('future','#学习',8)),{today}),{total:24,recordDays:7,streak:6,tagCount:1});
  const heat=M.heatmap(rows,{today,weeks:2});
  assert.equal(heat.from,'2026-11-30');
  assert.equal(heat.before,'2026-12-08');
  assert.deepEqual(heat.days.slice(0,8).map(d=>d.level),[0,1,2,2,3,3,4,0]);
  assert.ok(heat.days.slice(8).every(d=>!d.inRange&&!d.count));
  assert.equal(M.heatmap([],{today,year:2012}).days.length,54*7);
  assert.equal(M.heatmap([],{today,year:2199}).before,'2200-01-01');
  assert.throws(()=>M.heatmap([],{today,weeks:2,year:2026}));
});
test('漫步穷尽前不重复，穷尽后先释放最久未见项，稳定 ID 序且不改原数组',()=>{
  const rows=F.mixed().memos,random=()=>0;
  let recentIds=[];
  for(const expected of ['current','old','period','current','old']){
    const result=M.sample(rows,{recentIds,random});
    assert.deepEqual(result.ids,[expected]);
    recentIds=result.recentIds;
  }
  assert.deepEqual(M.sample(rows,{count:10,random,recentIds}).ids,['period','current','old']);
  assert.equal(M.sample(rows,{count:10,random,includeArchived:true}).ids.length,4);
  assert.deepEqual(M.sample(rows,{tag:'秘密'}),{ids:[],recentIds:[]});
  assert.deepEqual(rows,F.mixed().memos);
});
test('倒排索引按标签权重与词向量评分，双语、时间与归档范围独立',()=>{
  const rows=[memo('a','电路 研究 Test board #学习/模电',2),memo('b','电路 研究 test board #学习/模电'),
    memo('c','#学习/物理'),memo('d','没关系'),memo('e','电路 #学习/模电',1,true),memo('f','电路',3)];
  const index=M.buildIndex(rows);
  const top=M.related(index,'a',{olderOnly:true});
  assert.deepEqual(top.map(x=>x.memoId),['b','c']);
  assert.equal(top[0].score,1);
  assert.equal(top[0].reason,'同属 #学习/模电');
  assert.ok(top[0].keywords.includes('test board'));
  assert.deepEqual(top[1],{memoId:'c',score:0.11,sharedTags:['学习'],keywords:[],reason:'同属 #学习'});
  assert.ok(M.related(index,'a',{includeArchived:true}).some(r=>r.memoId==='e'));
  assert.deepEqual(M.related(index,'a'),M.related(M.buildIndex(rows.filter(r=>!r.archived)),'a'));
  assert.ok(M.related(index,'a').find(r=>r.memoId==='f').reason.includes('电路'));
  const empty=M.buildIndex([memo('a','https://x.test/abc #A'),memo('b','https://x.test/abc #B')]);
  assert.deepEqual(M.related(empty,'a'),[]);
  assert.throws(()=>M.related(index,'missing'));
});
