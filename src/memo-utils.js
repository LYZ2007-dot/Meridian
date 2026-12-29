'use strict';
const MemoUtils = (()=>{
  const cmp=(a,b)=>a<b?-1:a>b?1:0;
  const fold=s=>s.normalize('NFKC').toLowerCase();
  const invalid=()=>{throw Error('请检查标签、筛选范围或随心记参数。');};
  const clean=s=>typeof s==='string'&&!/[\0\p{Cs}]/u.test(s);
  const id=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(s);
  function bounded(n,min,max){
    if(!Number.isInteger(n)||n<min||n>max)invalid();
  }

  // Scan whole candidates, including invalid separators, before accepting any prefix.
  const link=/(?<![\w.+-])(?:[a-z][a-z0-9+.-]*:\/\/|www\.|[\w.+-]+@)[^\s，。！？、；：]+/gi;
  const candidate=/(^|[\s，。！？、；：,;!?(（\[【「『“‘])#([\p{L}\p{N}_/-]+)/gu;
  function pathOf(raw){
    const parts=raw.split('/').map(fold);
    if(parts.some(p=>!/^[\p{L}\p{N}_-]+$/u.test(p)||!/[\p{L}\p{N}]/u.test(p)))return null;
    const path=parts.join('/');
    if(parts.length>8||parts.some(p=>p.length>32)||path.length>64||raw.length>64)
      throw Error('标签最多 8 层，每层最多 32 个字符，完整路径最多 64 个字符。');
    return path;
  }
  function normalizeTag(value){
    if(!clean(value)||value.length>65)invalid();
    return pathOf(value.replace(/^#/,''))||invalid();
  }
  function parseTags(body){
    if(!clean(body))invalid();
    const tags=new Set();
    for(const [, ,raw] of body.replace(link,' ').matchAll(candidate)){
      const tag=pathOf(raw);
      if(tag&&!/^(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/.test(tag))tags.add(tag);
      if(tags.size>64)throw Error('每条随心记最多使用 64 个不同标签。');
    }
    return [...tags];
  }
  function tagTree(memos){
    const roots=new Map();
    for(const m of memos){
      const seen=new Set();
      for(const tag of new Set(m.tags)){
        let siblings=roots,path='';
        for(const name of tag.split('/')){
          path=path?path+'/'+name:name;
          if(!siblings.has(name))siblings.set(name,{path,name,count:0,directCount:0,children:new Map()});
          const node=siblings.get(name);
          if(!seen.has(path))node.count++;
          seen.add(path);
          if(tag===path)node.directCount++;
          siblings=node.children;
        }
      }
    }
    const list=map=>[...map.values()].sort((a,b)=>b.count-a.count||cmp(a.path,b.path))
      .map(node=>({...node,children:list(node.children)}));
    return list(roots);
  }

  const pad=n=>String(n).padStart(2,'0');
  const dateKey=d=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
  const localDay=createdAt=>dateKey(new Date(createdAt));
  const noon=day=>new Date(day+'T12:00:00');
  function shift(day,delta){
    const d=noon(day);
    d.setDate(d.getDate()+delta);
    return dateKey(d);
  }
  const monday=d=>shift(d,-((noon(d).getDay()+6)%7));
  const valid=d=>typeof d==='string'&&/^(19|20|21)\d\d-\d\d-\d\d$/.test(d)&&dateKey(noon(d))===d;
  const tagged=(m,path)=>!path||m.tags.some(t=>t===path||t.startsWith(path+'/'));
  function filter(memos,{memoId,tag,query='',from,before,archived=memoId===undefined?'active':'all',pinned}={}){
    if((memoId!==undefined&&!id(memoId))||!['active','archived','all'].includes(archived)||
       (pinned!==undefined&&typeof pinned!=='boolean')||!clean(query)||query.length>300||
       (from!==undefined&&!valid(from))||(before!==undefined&&before!=='2200-01-01'&&!valid(before))||
       (from&&before&&from>=before))invalid();
    const path=tag===undefined?null:normalizeTag(tag),q=fold(query.trim());
    return memos.filter(m=>{
      if((memoId&&m.id!==memoId)||(archived!=='all'&&m.archived!==(archived==='archived'))||
         (pinned!==undefined&&m.pinned!==pinned)||!tagged(m,path))return false;
      if(from||before){
        const d=localDay(m.createdAt);
        if((from&&d<from)||(before&&d>=before))return false;
      }
      return !q||fold(m.body).includes(q)||m.annotations.some(a=>fold(a.text).includes(q));
    }).sort((a,b)=>b.pinned-a.pinned||cmp(b.createdAt,a.createdAt)||cmp(a.id,b.id));
  }
  function stats(memos,{today}){
    if(!valid(today))invalid();
    const days=new Set(memos.map(m=>localDay(m.createdAt)));
    let day=days.has(today)?today:shift(today,-1),streak=0;
    while(days.has(day)){streak++;day=shift(day,-1);}
    return {total:memos.length,recordDays:days.size,streak,tagCount:new Set(memos.flatMap(m=>m.tags)).size};
  }
  function heatmap(memos,{today,weeks,year}){
    if(!valid(today)||(weeks!==undefined&&year!==undefined))invalid();
    if(year!==undefined)bounded(year,1900,2199);
    else bounded(weeks===undefined?12:weeks,1,53);
    const from=year?year+'-01-01':shift(monday(today),-7*((weeks??12)-1));
    const before=year?(year+1)+'-01-01':shift(today,1);
    const end=shift(monday(shift(before,-1)),7);
    const counts=new Map(),days=[];
    for(const m of memos){
      const d=localDay(m.createdAt);
      counts.set(d,(counts.get(d)||0)+1);
    }
    for(let date=monday(from);date<end;date=shift(date,1)){
      const inRange=date>=from&&date<before&&valid(date);
      const count=inRange?(counts.get(date)||0):0;
      days.push({date,count,level:count>=7?4:count>=4?3:count>=2?2:count,inRange});
    }
    return {from,before,days};
  }
  function sample(memos,{tag,includeArchived=false,recentIds=[],count=1,random=Math.random}={}){
    bounded(count,1,10);
    if(!Array.isArray(recentIds)||!recentIds.every(id)||typeof includeArchived!=='boolean')invalid();
    const path=tag===undefined?null:normalizeTag(tag);
    const pool=new Set(memos.filter(m=>(includeArchived||!m.archived)&&tagged(m,path)).map(m=>m.id));
    const recent=[...new Set(recentIds.slice().reverse().filter(x=>pool.has(x)))].slice(0,20).reverse();
    for(const x of recent)pool.delete(x);
    const choices=[...pool].sort(), ids=[];
    for(let i=0;i<Math.min(count,choices.length);i++){
      const j=i+Math.floor(random()*(choices.length-i));
      [choices[i],choices[j]]=[choices[j],choices[i]];
      ids.push(choices[i]);
    }
    ids.push(...recent.slice(0,count-ids.length));
    return {ids,recentIds:recent.filter(x=>!ids.includes(x)).concat(ids).slice(-20)};
  }

  const stop=new Set('的,了,和,是,我,在,就,一个,今天,这个,the,and,to,of,in,is'.split(','));
  const byWeight=([a,x],[b,y])=>y-x||cmp(a,b);
  function terms(body){
    const counts=new Map();
    const add=w=>{if(!stop.has(w))counts.set(w,(counts.get(w)||0)+1);};
    const text=fold(body.slice(0,4096).replace(link,' ').replace(candidate,' '));
    let prev;
    for(const [word] of text.matchAll(/\p{Script=Han}+|[a-z0-9]+/gu)){
      if(/^[a-z0-9]/.test(word)){
        if(word.length<2||word.length>32||stop.has(word)){prev=null;continue;}
        add(word);
        if(prev)add(prev+' '+word);
        prev=word;
      }else{
        prev=null;
        const chars=[...word];
        if(chars.length===1)add(word);
        for(let i=1;i<chars.length;i++)add(chars[i-1]+chars[i]);
      }
    }
    return [...counts].sort(byWeight).slice(0,256);
  }
  function tagWeights(tags){
    const vec=new Map();
    for(let path of tags){
      let weight=1;
      while(path){
        vec.set(path,Math.max(weight,vec.get(path)||0));
        weight/=2;
        path=path.substring(0,path.lastIndexOf('/'));
      }
    }
    return vec;
  }
  // Retain only the indexed values. Strings are immutable, and the private
  // snapshot never aliases a mutable memo or tag array, even across yields.
  const snapshots=new WeakMap();
  // Yield between documents for frame-budgeted construction. Both modes share
  // postings, but the active corpus has its own document frequencies and norms.
  function* indexSteps(memos){
    const docs=[],byId=new Map(),tags=new Map(),words=new Map();
    const snapshot=[];
    let active=0;
    for(const {id,body,createdAt,updatedAt,archived,tags:paths} of memos){
      snapshot.push({id,body,createdAt,updatedAt,archived,tags:paths.slice()});
      if(!archived)active++;
      const weights=tagWeights(paths);
      const doc={id,createdAt,archived,number:docs.length,tags:weights,mass:0,terms:[]};
      docs.push(doc);
      byId.set(id,doc);
      for(const [path,w] of weights){
        if(!tags.has(path))tags.set(path,[]);
        tags.get(path).push({doc,w});
        doc.mass+=w;
      }
      for(const [word,tf] of terms(body)){
        if(!words.has(word))words.set(word,{word,posts:[],active:0});
        const term=words.get(word),entry={doc,term,tf:1+Math.log(tf),all:0,active:0};
        if(!archived)term.active++;
        term.posts.push(entry);
        doc.terms.push(entry);
      }
      yield;
    }
    for(const doc of docs){
      let allNorm=0,activeNorm=0;
      for(const e of doc.terms){
        e.all=e.tf*(1+Math.log((docs.length+1)/(e.term.posts.length+1)));
        e.active=e.tf*(1+Math.log((active+1)/(e.term.active+1)));
        allNorm+=e.all**2;
        activeNorm+=e.active**2;
      }
      allNorm=Math.sqrt(allNorm);
      activeNorm=Math.sqrt(activeNorm);
      for(const e of doc.terms){
        e.all/=allNorm;
        e.active/=activeNorm;
      }
      yield;
    }
    const index={docs,byId,tags};
    snapshots.set(index,snapshot);
    return index;
  }
  function buildIndex(memos){
    const it=indexSteps(memos);
    let step;
    do{step=it.next();}while(!step.done);
    return step.value;
  }
  buildIndex.steps=indexSteps;
  buildIndex.matches=(index,memos)=>{
    const snapshot=snapshots.get(index);
    return snapshot?.length===memos.length&&snapshot.every((row,i)=>{
      const m=memos[i];
      return row.id===m.id&&row.body===m.body&&row.createdAt===m.createdAt&&row.updatedAt===m.updatedAt&&
        row.archived===m.archived&&row.tags.length===m.tags.length&&row.tags.every((t,j)=>t===m.tags[j]);
    });
  };
  function related({docs,byId,tags},memoId,{k=5,olderOnly=false,includeArchived=false}={}){
    bounded(k,1,10);
    const src=byId.get(memoId);
    if(!src)throw Error('找不到这条随心记，请重新查询。');
    const field=includeArchived?'all':'active';
    const dots=new Float64Array(docs.length),overlap=new Float64Array(docs.length),hits=[];
    for(const [path,weight] of src.tags){
      for(const {doc,w} of tags.get(path)){
        if(!overlap[doc.number])hits.push(doc);
        overlap[doc.number]+=Math.min(weight,w);
      }
    }
    for(const e of src.terms){
      const weight=e[field];
      for(const other of e.term.posts){
        const i=other.doc.number;
        if(!dots[i]&&!overlap[i])hits.push(other.doc);
        dots[i]+=weight*other[field];
      }
    }
    const top=[];
    const rank=(a,b)=>b.score-a.score||cmp(b.doc.createdAt,a.doc.createdAt)||cmp(a.doc.id,b.doc.id);
    for(const doc of hits){
      if(doc===src||(!includeArchived&&doc.archived)||(olderOnly&&doc.createdAt>=src.createdAt))continue;
      const common=overlap[doc.number],cosine=dots[doc.number];
      if(!common&&cosine<0.12)continue;
      const score=0.55*(common?common/(src.mass+doc.mass-common):0)+0.45*cosine;
      const hit={doc,score};
      if(top.length===k&&rank(top[k-1],hit)<=0)continue;
      top.push(hit);
      top.sort(rank);
      if(top.length>k)top.pop();
    }
    // Reasons require individual contributions only for the winning documents.
    const weights=new Map(src.terms.map(e=>[e.term,e[field]]));
    const best=entries=>entries.sort(byWeight).slice(0,3).map(([name])=>name);
    return top.map(({doc,score})=>{
      const sharedTags=best([...doc.tags].filter(([path])=>src.tags.has(path))
        .map(([path,w])=>[path,Math.min(w,src.tags.get(path))]));
      const keywords=best(doc.terms.filter(e=>weights.has(e.term)).map(e=>[e.term.word,e[field]*weights.get(e.term)]));
      const reason=sharedTags.length?'同属 #'+sharedTags[0]:'都写到了'+keywords.join('、');
      return {memoId:doc.id,score:Number(score.toFixed(4)),sharedTags,keywords,reason};
    });
  }
  return {parseTags,normalizeTag,tagTree,localDay,filter,stats,heatmap,sample,buildIndex,related};
})();
if(typeof module==='object')module.exports=MemoUtils;
