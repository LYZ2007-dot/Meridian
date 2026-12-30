'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {execute}=require('../../mcp/tools.cjs');
const P=require('../../src/model');
const D=require('../../src/desktop-sync');
const C=require('../../src/cloud-sync');

function sample(fn,n=5,loops=1){
  return Array.from({length:n},()=>{
    const start=performance.now();
    for(let i=0;i<loops;i++)fn();
    return (performance.now()-start)/loops;
  });
}
async function time(fn,output){
  const start=performance.now(), result=await fn();
  output.push(performance.now()-start);
  return result;
}

async function bench(plan,{temp,origin,serverState}){
  const raw=P.serialize(plan);
  const local=structuredClone(plan), remote=structuredClone(plan);
  local.tasks[0].title+='A';
  remote.memos[0].body='改'+remote.memos[0].body;
  const merged=D.merge(plan,local,remote);
  assert.equal(merged.tasks[0].title,local.tasks[0].title);
  assert.equal(merged.memos[0].body,remote.memos[0].body);
  const query=p=>execute('list_tasks',{query:'模电'},p).result.tasks;
  const memos=()=>execute('list_memos',{query:'模电'},plan).result.memos;
  assert.ok(query(plan).length&&memos().length);
  const out={
    wire:sample(()=>P.wire(plan),5,10000),serialize:sample(()=>P.serialize(plan),5,5),
    parse:sample(()=>D.parse(raw)),bytes:sample(()=>P.planBytes(plan)),merge:sample(()=>D.merge(plan,local,remote)),
    tasks:sample(()=>query(plan),20),memos:sample(memos,20),
    get:[],put:[],cas:[],writerRead:[],writerWrite:[],storageQuery:[],storageCommit:[]
  };
  const client=C.createClient({baseUrl:origin,token:'perf-fixture'});
  for(let i=0;i<5;i++){
    Object.assign(serverState,{raw,rev:'"server"',log:[]});
    const a=await time(()=>client.sync(),out.get);
    assert.equal(a.status,'pulled');
    const b=await time(()=>client.sync({base:local,local:plan,baseRev:a.rev}),out.put);
    assert.equal(b.status,'pushed');
    out.payload=serverState.log.slice();
    assert.deepEqual(out.payload.map(x=>x.bytes),[Buffer.byteLength(raw),Buffer.byteLength(raw)]);
    Object.assign(serverState,{raw:P.serialize(remote),rev:'"remote"',log:[]});
    const c=await time(()=>client.sync({base:plan,local,baseRev:'"ancestor"'}),out.cas);
    assert.equal(c.status,'merged');
    assert.deepEqual(serverState.log.map(x=>x.status),[409,200]);
    assert.equal(serverState.raw,P.serialize(merged));
  }

  const run=(exe,args,input)=>execFileSync(path.join(temp,exe),args,
    {cwd:temp,input,windowsHide:true,encoding:'utf8',maxBuffer:32*1024*1024});
  const files=[raw,P.serialize(local)].map((text,i)=>{
    const file=path.join(temp,'variant'+i+'.json');
    fs.writeFileSync(file,text);
    return file;
  });
  out.disk=JSON.parse(run('DiskProbe.exe',files));
  const id=randomUUID().replaceAll('-',''), verify=['--verify',id];
  const writer=(args,input)=>run('mcp/PlanWriter.exe',[...verify,...args],input);
  const folder=writer(['--folder']);
  assert.equal(path.resolve(folder),path.join(temp,'ShiyuPlanner-build-1218','verify-'+id));
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'plan.json'),raw);
  const {storage,revisionOf}=require(path.join(temp,'mcp/storage.cjs'));
  const store=storage(verify);
  const variants=[raw,P.serialize(local)];
  for(let i=0;i<5;i++){
    const before=await time(()=>writer(['--read-plan']),out.writerRead);
    assert.equal(before,variants[i%2]);
    const input='update_task\n'+revisionOf(before)+'\n'+variants[1-i%2];
    await time(()=>writer([],input),out.writerWrite);
  }
  for(let i=0;i<5;i++){
    let base;
    const rows=await time(async()=>{base=await store.read();return query(base.plan);},out.storageQuery);
    assert.ok(rows.length&&base.writable);
    assert.equal(base.revision,revisionOf(variants[1-i%2]));
    const result=await time(()=>store.commit('update_task',base,i%2?local:plan),out.storageCommit);
    assert.ok(result.changed);
    assert.equal(result.revision,revisionOf(variants[i%2]));
  }
  assert.equal(writer(['--read-plan']),raw);
  return out;
}
module.exports=bench;
