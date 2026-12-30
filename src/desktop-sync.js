'use strict';
// A desktop edit is based on the exact file the editor saw. Never write a
// merged plan unless that version of the external changes is still current.
const DesktopSync = (model=>{
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  class Conflict extends Error {}
  class TooLarge extends Error {
    constructor(bytes){
      super('已开启云同步，单份日程不能超过 2 MiB（UTF-8）。请精简内容后重试，原文件未修改。');
      this.bytes=bytes;
      this.limit=model.MAX_SYNC_BYTES;
    }
  }
  class Incompatible extends Error {
    constructor(){super('日程含有当前版本不支持的数据，已保护原文件。请更新 Meridian。');}
  }
  function parse(text){
    const input=JSON.parse(text.replace(/^\uFEFF/,''));
    // Look for future keys before validation can normalize a newer record.
    const object=row=>row&&typeof row==='object'&&!Array.isArray(row);
    const rows=value=>Array.isArray(value)?value.filter(object):[];
    const known=(row,keys)=>{if(Object.keys(row).some(k=>!keys.includes(k)))throw new Incompatible();};
    if(object(input))known(input,[...Object.keys(model.initial()),'sessions','markers','doneStyle','academicCalendar']);
    for(const g of rows(input?.groups))known(g,['id','name','tone','icon']);
    for(const t of rows(input?.tasks))known(t,['id','title','location','notes','start','end','duration','color','done',
      'sample','incomplete','starred','extendable','progress','deadline']);
    for(const s of rows(input?.sessions)){
      known(s,['id','title','day','start','end','items']);
      for(const i of rows(s.items))known(i,['taskId','progress','done','incomplete']);
    }
    for(const m of rows(input?.markers))known(m,['id','title','at','color']);
    if(object(input?.academicCalendar)){
      known(input.academicCalendar,['enabled','terms']);
      for(const t of rows(input.academicCalendar.terms))known(t,['name','startDate','weeks','type']);
    }
    for(const g of rows(input?.monthlyGoals))
      known(g,['id','month','title','groupId','notes','progress','done','doneAt','createdAt','updatedAt']);
    for(const m of rows(input?.memos)){
      known(m,['id','body','tags','pinned','archived','annotations','refs','createdAt','updatedAt']);
      for(const a of rows(m.annotations)){
        known(a,['id','text','source','perspective','createdAt']);
        if(typeof a.source==='string'&&!['user','ai'].includes(a.source)||
          typeof a.perspective==='string'&&!['comfort','meaning','question','small_step','review','custom'].includes(a.perspective))
          throw new Incompatible();
      }
    }
    if(input?.version>model.initial().version)throw new Incompatible();
    if(input?.doneStyle!==undefined&&!['check','slash'].includes(input.doneStyle))throw new Incompatible();
    if(input?.academicCalendar!==undefined&&Array.isArray(input.academicCalendar?.terms)&&
      input.academicCalendar.terms.some(t=>typeof t?.type==='string'&&!['term','break'].includes(t.type)))
      throw new Incompatible();
    const plan=model.validate(input);
    // Keep the existing v1 migrations (including removal of old "sample"
    // flags), but don't normalize away fields added by a newer application.
    function check(row,normalized,optional=[]){
      if(Object.keys(row).some(key=>!Object.hasOwn(normalized,key)&&!optional.includes(key)))
        throw new Incompatible();
    }
    check(input,plan,['sessions','markers','doneStyle','academicCalendar']);
    if(input.academicCalendar!==undefined){
      check(input.academicCalendar,{enabled:true,terms:[]});
      input.academicCalendar.terms.forEach(t=>check(t,{name:'',startDate:'',weeks:1,type:'term'}));
    }
    input.groups?.forEach((g,i)=>check(g,plan.groups[i]));
    input.tasks.forEach((t,i)=>check(t,plan.tasks[i],['sample','incomplete','starred','extendable','progress','deadline']));
    input.sessions?.forEach((s,i)=>{
      check(s,plan.sessions[i],['start','end']);
      s.items.forEach((item,j)=>check(item,plan.sessions[i].items[j],['progress','done','incomplete']));
    });
    input.markers?.forEach((m,i)=>check(m,plan.markers[i]));
    return plan;
  }
  function choose(base,local,disk){
    if(same(local,base))return disk;
    if(same(disk,base)||same(local,disk))return local;
    throw new Conflict('同一处内容已在其他应用中修改。');
  }
  function fields(base,local,disk,bundles=[]){
    const keys=new Set([...Object.keys(base),...Object.keys(local),...Object.keys(disk)]);
    const result={};
    for(const group of bundles){
      const pick=row=>group.map(key=>row[key]);
      const values=choose(pick(base),pick(local),pick(disk));
      group.forEach((key,i)=>{keys.delete(key);result[key]=values[i];});
    }
    for(const key of keys)result[key]=choose(base[key],local[key],disk[key]);
    return result;
  }
  function rows(base=[],local=[],disk=[],kind='session'){
    const index=list=>new Map(list.map(row=>[kind==='item'?row.taskId:row.id,row]));
    const a=index(base), b=index(local), c=index(disk);
    // Desktop creates tasks at the top and appends new sessions/markers at the end.
    const first=kind==='task'?[...b.keys()].filter(id=>!a.has(id)):[];
    const ids=new Set([...first,...c.keys(),...b.keys()]);
    const bundles=kind==='task'
      ?[['done','incomplete'],['start','end','duration','extendable','progress']]
      :kind==='session'?[['day','start','end']]
      :kind==='item'?[['done','incomplete']]:[];
    const result=[];
    for(const id of ids){
      const before=a.get(id), mine=b.get(id), theirs=c.get(id);
      // An edit vs. a deletion must never resurrect a deleted item, nor delete
      // someone else's edits. A range and an outcome each change as one unit.
      let row;
      if(before&&mine&&theirs&&kind==='session'){
        const {items:original,...beforeSlot}=before, {items:localItems,...localSlot}=mine,
          {items:diskItems,...diskSlot}=theirs;
        row=fields(beforeSlot,localSlot,diskSlot,bundles);
        row.items=rows(original,localItems,diskItems,'item');
      }else{
        row=before&&mine&&theirs?fields(before,mine,theirs,bundles):choose(before,mine,theirs);
      }
      if(row)result.push(row);
    }
    if(kind==='group'||kind==='item'){
      const surviving=id=>a.has(id)&&b.has(id)&&c.has(id);
      const order=map=>[...map.keys()].filter(surviving);
      const selected=choose(order(a),order(b),order(c));
      const diskUnchanged=same([...a.keys()],[...c.keys()]);
      const ordered=diskUnchanged||!same(selected,order(c))?b:c;
      const merged=index(result);
      return [...new Set([...ordered.keys(),...merged.keys()])].filter(id=>merged.has(id)).map(id=>merged.get(id));
    }
    return result;
  }
  function snapshot(plan){
    return {tasks:new Map(plan.tasks.map(t=>[t.id,t])),slots:model.indexSessions(plan),sessions:plan.sessions};
  }
  // Both clients can independently move a fixed time into history or
  // assign an ordinary date. Prefer the persisted ID for equivalent rows.
  function mergeConversions(next,base,local,disk){
    const dropped=new Set(), replacements=new Map();
    const conflict=()=>{throw new Conflict('同一事项的日程安排在其他应用中已有修改，无法自动合并。');};
    for(const t of next.tasks){
      const original=base.tasks.get(t.id), mine=local.tasks.get(t.id), theirs=disk.tasks.get(t.id);
      const migrated=original?.start&&!mine?.start&&!theirs?.start;
      if(!migrated&&(t.extendable!==false||t.start))continue;
      const known=new Set((base.slots.get(t.id)||[]).map(s=>s.id));
      const added=side=>(side.slots.get(t.id)||[]).filter(s=>!known.has(s.id));
      const left=added(local), right=added(disk);
      if(!left.length||!right.length){
        if(migrated&&left.length!==right.length)conflict();
        continue;
      }
      const a=left[0], b=right[0];
      if(left.length!==1||right.length!==1||a.items.length!==1||b.items.length!==1)conflict();
      if(!migrated&&!(mine?.extendable===false&&theirs?.extendable===false&&a.day&&b.day))conflict();
      const {id:aId,...aRest}=a, {id:bId,...bRest}=b;
      if(!same(aRest,bRest)){
        if(!migrated||!model.sameRange(a,original)||!model.sameRange(b,original)||a.title!==b.title)conflict();
        const item=model.fixedItem(original,model.outcome(original));
        const merged=fields(item,a.items[0],b.items[0],[['done','incomplete']]);
        replacements.set(bId,{...b,items:[merged]});
      }
      if(aId!==bId)dropped.add(aId);
    }
    return next.sessions.filter(s=>!dropped.has(s.id)).map(s=>replacements.get(s.id)||s);
  }
  function mergeRecords(base=[],local=[],disk=[],combine){
    const index=rows=>new Map(rows.map(r=>[r.id,r]));
    const a=index(base),b=index(local),c=index(disk),result=[],added=[];
    for(const original of base){
      const mine=b.get(original.id),theirs=c.get(original.id);
      if(!mine||!theirs){
        const survivor=mine||theirs;
        if(survivor&&!same({...survivor,updatedAt:original.updatedAt},original))
          throw new Conflict('删除与修改发生冲突。');
        continue;
      }
      if(original.createdAt!==mine.createdAt||original.createdAt!==theirs.createdAt)
        throw new Conflict('记录的创建时间有冲突。');
      const row=combine(original,mine,theirs);
      result.push(original.updatedAt?{...row,updatedAt:[original.updatedAt,mine.updatedAt,theirs.updatedAt].sort()[2]}:row);
    }
    for(const id of new Set([...b.keys(),...c.keys()])){
      if(!a.has(id))added.push(choose(undefined,b.get(id),c.get(id)));
    }
    const cmp=(x,y)=>x<y?-1:x>y?1:0;
    return result.concat(added.sort((x,y)=>cmp(x.createdAt,y.createdAt)||cmp(x.id,y.id)));
  }
  const mergeAnnotations=(...sides)=>mergeRecords(...sides,choose);
  function mergeGoals(...sides){
    return mergeRecords(...sides,(a,b,c)=>{
      const normal=({updatedAt,done,doneAt,...row})=>row;
      const state=({done,doneAt})=>({done,doneAt});
      const outcome=!a.done&&b.done&&c.done?state(b.doneAt<c.doneAt?b:c):choose(state(a),state(b),state(c));
      return {...fields(normal(a),normal(b),normal(c)),...outcome};
    });
  }
  function mergeMemos(...sides){
    return mergeRecords(...sides,(a,b,c)=>{
      // Tags are derived only after body selection. validate() rebuilds them.
      const normal=({updatedAt,tags,annotations,refs,...row})=>row;
      const refs=[...new Set([...a.refs,...b.refs,...c.refs])].filter(id=>
        choose(a.refs.includes(id),b.refs.includes(id),c.refs.includes(id))).sort();
      return {...fields(normal(a),normal(b),normal(c)),refs,
        annotations:mergeAnnotations(a.annotations,b.annotations,c.annotations)};
    });
  }
  function mergePlans(base,local,disk){
    const settings=({tasks,sessions,markers,groups,monthlyGoals,memos,...rest})=>rest;
    const next=fields(settings(base),settings(local),settings(disk));
    const groups=plan=>plan.groups===undefined?model.initial().groups:plan.groups;
    next.groups=rows(groups(base),groups(local),groups(disk),'group');
    next.tasks=rows(base.tasks,local.tasks,disk.tasks,'task');
    const [before,mine,theirs]=[base,local,disk].map(snapshot);
    // Normalize inherited results on all three sides so independent
    // unchecks do not restore each other's materialized marks.
    const reopened=new Set();
    for(const t of next.tasks){
      const original=before.tasks.get(t.id);
      if(model.outcome(original)==='unmarked'||model.outcome(t)!=='unmarked')continue;
      const slots=before.slots.get(t.id);
      if(slots.length&&!model.isOrdinarySingle(original,slots))reopened.add(t.id);
    }
    const expanded=side=>reopened.size
      ?model.expandInherited(side.sessions,id=>reopened.has(id)?side.tasks.get(id):null)
      :side.sessions;
    next.sessions=rows(expanded(before),expanded(mine),expanded(theirs),'session');
    next.markers=rows(base.markers,local.markers,disk.markers,'marker');
    next.monthlyGoals=mergeGoals(base.monthlyGoals,local.monthlyGoals,disk.monthlyGoals);
    next.memos=mergeMemos(base.memos,local.memos,disk.memos);
    next.sessions=mergeConversions(next,before,mine,theirs);
    // A concurrent group removal or session edit can break a reference even
    // when no single field conflicted.
    try{return model.validate(next);}
    catch{throw new Conflict('分组、事项、共用时段、时间点、月计划或随心记有冲突，无法自动合并。');}
  }
  function merge(base,local,remote){
    // Public callers may supply legacy snapshots or plans from a newer client.
    return mergePlans(...[base,local,remote].map(plan=>parse(JSON.stringify(plan))));
  }
  function commit(store,raw,local,replace=false,{syncEnabled=false}={}){
    let expected=raw, next=local, disk;
    for(let attempt=0;attempt<3;attempt++){
      const text=model.serialize(next);
      if(syncEnabled){
        const bytes=new TextEncoder().encode(text).byteLength;
        if(bytes>model.MAX_SYNC_BYTES)throw new TooLarge(bytes);
      }
      if(store.CompareWrite(expected,text))return {text,next,disk};
      if(replace)throw new Conflict('确认恢复期间日程有更新，请检查最新内容后再导入。');
      expected=store.Read();
      disk=parse(expected);
      // Rebase the original edit, never the output of a previous attempt.
      next=mergePlans(raw?parse(raw):model.initial(),local,disk);
    }
    throw new Conflict('其他应用正在连续更新，请稍后重试。');
  }
  return {commit,parse,Conflict,Incompatible,TooLarge,same,merge};
})(typeof module==='object'?require('./model'):Planner);
if(typeof module==='object')module.exports=DesktopSync;
