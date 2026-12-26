'use strict';
// A desktop edit is based on the exact file the editor saw. Never write a
// merged plan unless that version of the external changes is still current.
const DesktopSync = (model=>{
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  class Conflict extends Error {}
  class Incompatible extends Error {
    constructor(){super('日程含有当前版本不支持的数据，已保护原文件。请更新 Meridian。');}
  }
  function parse(text){
    const input=JSON.parse(text);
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
  function mergePlans(base,local,disk){
    const settings=({tasks,sessions,markers,groups,...rest})=>rest;
    const next=fields(settings(base),settings(local),settings(disk));
    const groups=plan=>plan.groups===undefined?model.initial().groups:plan.groups;
    next.groups=rows(groups(base),groups(local),groups(disk),'group');
    next.tasks=rows(base.tasks,local.tasks,disk.tasks,'task');
    // When a task reopens from inherited task-level done/incomplete to unmarked,
    // normalize unmarked session items to their effective outcome on any snapshot
    // that still carries the inherited top-level outcome so concurrent per-occurrence
    // unchecks merge cleanly instead of re-adding each other's materialized marks.
    const taskMap=plan=>new Map(plan.tasks.map(t=>[t.id,t]));
    const baseTasks=taskMap(base), localTasks=taskMap(local), diskTasks=taskMap(disk);
    const reopened=new Set();
    for(const t of next.tasks){
      const bt=baseTasks.get(t.id);
      if(!bt||model.outcome(bt)==='unmarked'||model.outcome(t)!=='unmarked')continue;
      const baseSlots=(base.sessions||[]).filter(s=>s.items.some(i=>i.taskId===t.id));
      const ordinarySingle=bt.extendable===false&&!bt.start&&baseSlots.length===1&&baseSlots[0].items.length===1;
      if(!ordinarySingle&&baseSlots.length)reopened.add(t.id);
    }
    const expandInherited=(plan,tasksById)=>!reopened.size?plan.sessions:(plan.sessions||[]).map(s=>{
      let changed=false;
      const items=s.items.map(i=>{
        if(!reopened.has(i.taskId)||i.done||i.incomplete)return i;
        const owner=tasksById.get(i.taskId);
        const inherited=owner?model.outcome(owner):'unmarked';
        if(inherited==='unmarked')return i;
        changed=true;
        return {...i,[inherited]:true};
      });
      return changed?{...s,items}:s;
    });
    next.sessions=rows(expandInherited(base,baseTasks),expandInherited(local,localTasks),expandInherited(disk,diskTasks),'session');
    next.markers=rows(base.markers,local.markers,disk.markers,'marker');
    // Two offline clients can concurrently convert the same unscheduled task into an
    // ordinary date-only task (or concurrently migrate the same fixed task.start into a
    // session) with different generated session IDs. Deduplicate/merge identical migrations
    // (preferring the persisted disk ID) and flag conflicting concurrent conversions.
    const dropSessionIds=new Set();
    const replaceSessions=new Map();
    for(const t of next.tasks){
      const baseTask=baseTasks.get(t.id), localTask=localTasks.get(t.id), diskTask=diskTasks.get(t.id);
      const baseIds=new Set((base.sessions||[]).filter(s=>s.items.some(i=>i.taskId===t.id)).map(s=>s.id));
      const localAdded=(local.sessions||[]).filter(s=>!baseIds.has(s.id)&&s.items.some(i=>i.taskId===t.id));
      const diskAdded=(disk.sessions||[]).filter(s=>!baseIds.has(s.id)&&s.items.some(i=>i.taskId===t.id));
      if(baseTask?.start&&!localTask?.start&&!diskTask?.start){
        if(!localAdded.length&&!diskAdded.length)continue;
        if(!localAdded.length||!diskAdded.length)
          throw new Conflict('同一事项的日程安排在其他应用中已有修改，无法自动合并。');
        if(localAdded.length===1&&diskAdded.length===1){
          const a=localAdded[0], b=diskAdded[0];
          const {id:aId,...aRest}=a, {id:bId,...bRest}=b;
          if(a.items.length===1&&b.items.length===1){
            if(same(aRest,bRest)){
              if(aId!==bId)dropSessionIds.add(aId);
              continue;
            }
            if(!a.day&&!b.day&&a.start===baseTask.start&&a.end===baseTask.end&&
               b.start===baseTask.start&&b.end===baseTask.end&&a.title===b.title){
              const baseItem={taskId:t.id,...(baseTask.progress?{progress:baseTask.progress}:{}),
                ...(baseTask.done?{done:true}:{}),...(baseTask.incomplete?{incomplete:true}:{})};
              const mergedItem=fields(baseItem,a.items[0],b.items[0],[['done','incomplete']]);
              replaceSessions.set(bId,{...b,items:[mergedItem]});
              if(aId!==bId)dropSessionIds.add(aId);
              continue;
            }
          }
        }
        throw new Conflict('同一事项的日程安排在其他应用中已有修改，无法自动合并。');
      }
      if(t.extendable!==false||t.start)continue;
      if(!localAdded.length||!diskAdded.length)continue;
      if(localAdded.length===1&&diskAdded.length===1){
        const a=localAdded[0],b=diskAdded[0];
        const {id:aId,...aRest}=a,{id:bId,...bRest}=b;
        const bothPlain=localTask?.extendable===false&&diskTask?.extendable===false;
        if(bothPlain&&a.day&&b.day&&a.items.length===1&&b.items.length===1&&same(aRest,bRest)){
          if(aId!==bId)dropSessionIds.add(aId);
          continue;
        }
      }
      throw new Conflict('同一事项的日程安排在其他应用中已有修改，无法自动合并。');
    }
    if(replaceSessions.size)next.sessions=next.sessions.map(s=>replaceSessions.get(s.id)||s);
    if(dropSessionIds.size)next.sessions=next.sessions.filter(s=>!dropSessionIds.has(s.id));
    // A concurrent group removal or session edit can break a reference even
    // when no single field conflicted.
    try{return model.validate(next);}
    catch{throw new Conflict('分组、事项、共用时段或时间点有冲突，无法自动合并。');}
  }
  function merge(base,local,remote){
    // Public callers may supply legacy snapshots or plans from a newer client.
    return mergePlans(...[base,local,remote].map(plan=>parse(JSON.stringify(plan))));
  }
  function commit(store,raw,local,replace=false){
    let expected=raw, next=local, disk;
    for(let attempt=0;attempt<3;attempt++){
      const text=JSON.stringify(next);
      if(store.CompareWrite(expected,text))return {text,next,disk};
      if(replace)throw new Conflict('确认恢复期间日程有更新，请检查最新内容后再导入。');
      expected=store.Read();
      disk=parse(expected);
      // Rebase the original edit, never the output of a previous attempt.
      next=mergePlans(raw?parse(raw):model.initial(),local,disk);
    }
    throw new Conflict('其他应用正在连续更新，请稍后重试。');
  }
  return {commit,parse,Conflict,Incompatible,same,merge};
})(typeof module==='object'?require('./model'):Planner);
if(typeof module==='object')module.exports=DesktopSync;
