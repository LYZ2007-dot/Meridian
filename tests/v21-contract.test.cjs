'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const os=require('node:os');
const F=require('./helpers/v21-fixtures.cjs');
const {openMock}=require('./helpers/mock-openai.cjs');
const modules={'academic-weeks':'AcademicWeeks','memo-utils':'MemoUtils',model:'Planner',festivals:'Festivals',
  'month-utils':'MonthUtils','ai-prompts':'AiPrompts','desktop-sync':'DesktopSync','cloud-sync':'CloudSync'};
const source=name=>fs.readFileSync(require.resolve('../src/'+name),'utf8');
const cjs=Object.fromEntries(Object.entries(modules).map(([name,id])=>[id,require('../src/'+name)]));
const browserSource=['icons',...Object.keys(modules)].map(source).join('\n;\n');
const {today,month}=F.expected();
const json=v=>JSON.parse(JSON.stringify(v));
test('依赖顺序、浏览器 VM 与 CommonJS 的导出、计算、提示、合并和实际字节完全一致',async()=>{
  const ctx=vm.createContext({URL,TextEncoder,TextDecoder,crypto:globalThis.crypto});
  const web=vm.runInContext(browserSource+'\n;({'+Object.values(modules).join(',')+'})',ctx);
  for(const [name,lib] of Object.entries(web))assert.deepEqual(Object.keys(lib),Object.keys(cjs[name]));
  async function exercise({Planner:P,MemoUtils:M,MonthUtils:Month,AiPrompts:AI,DesktopSync:D,CloudSync:C}){
    const p=D.parse(JSON.stringify(F.mixed())),index=M.buildIndex(p.memos);
    const a=P.updateMemo(p,'current',{body:'新正文 #测试'},F.expected().now).plan;
    const b=P.updateMemo(p,'current',{pinned:true},F.expected().now).plan;
    let sent;
    const cloud=C.createClient({token:'fixture',fetchImpl:async(_,o)=>{
      sent=o.body;return {status:200,headers:{get:()=>'"next"'}};
    }});
    const config={configured:true,hasKey:false,baseUrl:'http://localhost:80/v1/',model:'a',customPerspectives:[]};
    return json([D.merge(p,a,b),P.wire(P.initial()),P.serialize(p),P.planBytes(p),Month.grid(p,month,{today}),
      M.tagTree(p.memos),M.filter(p.memos,{tag:'学习'}),M.stats(p.memos,{today}),M.heatmap(p.memos,{today}),
      M.sample(p.memos,{random:()=>0}),M.related(index,'current'),AI.suggest(p,'current',{index}),
      F.scopes().map(scope=>AI.build(p,scope,{today,index})),AI.validatePublicConfig(config),
      F.urlCases().map(({input})=>{try{return AI.normalizeBaseUrl(input);}catch(e){return e.message;}}),
      await cloud.sync({local:a,base:p,baseRev:'"base"'}),sent]);
  }
  assert.deepEqual(await exercise(web),await exercise(cjs));
});
test('固定旧版键序、四主题、历史续排、校历、空集合与精确旧版容量',()=>{
  const {Planner:P,DesktopSync:D}=cjs;
  const raw=F.legacy();
  for(const theme of ['paper','clear','blue','focus']){
    const p=F.mixed();
    delete p.monthlyGoals;
    delete p.memos;
    p.theme=theme;
    const {titleSize,step,startHour,...head}=p;
    const plan={...head,doneStyle:'slash',academicCalendar:{enabled:false,terms:[]},titleSize,step,startHour};
    plan.sessions.push({id:'continued',title:'',start:'2026-12-20T23:00',end:'2026-12-21T02:00',items:[{taskId:'A'}]});
    const text=JSON.stringify(plan),normalized=D.parse(text);
    assert.equal(P.serialize(normalized),text);
    assert.deepEqual(P.validate({...plan,monthlyGoals:[],memos:[]}),normalized);
    assert.ok(P.isExtendable(p.tasks[0],P.sessionsFor(p,'A')));
  }
  raw.tasks=Array.from({length:14},(_,i)=>({id:'old'+i,title:'旧',location:'',notes:i===13?'':'文'.repeat(50000),
    start:null,end:null,duration:60,color:0,done:false}));
  const remaining=2097152-Buffer.byteLength(JSON.stringify(raw));
  raw.tasks[13].notes='文'.repeat(Math.floor(remaining/3))+'x'.repeat(remaining%3);
  const text=JSON.stringify(raw);
  assert.equal(Buffer.byteLength(text),2097152);
  assert.equal(P.serialize(D.parse(text)),text);
  assert.equal(P.planBytes(D.parse(text)),2097152);
});
test('回环 mock 逐字核验两条消息，拒绝篡改历史、周期材料和夹带私密字段',async t=>{
  const mock=await openMock();
  t.after(()=>mock.close());
  async function send({system,user}){
    mock.setScenario('ok');
    const messages=[{role:'system',content:system},{role:'user',content:user}];
    const res=await fetch(mock.baseUrl+'/chat/completions',{method:'POST',
      headers:{'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({model:'test-model',messages,stream:false})});
    await res.json();
    const counts=mock.counts();
    assert.ok(counts.shapeOK);
    return counts;
  }
  const {prompts}=F.expected(),{system,user}=prompts[4];
  for(const prompt of prompts){
    const counts=await send(prompt);
    assert.ok(counts.expectedContext&&!counts.unexpectedPrivate);
  }
  for(const pair of [
    {system:system+' ',user},{system:prompts[0].system,user},
    {system,user:user.replace('十分钟雨声','九分钟雨声')},
    {system,user:user.replace('终于睡好了','没有睡好')},
    {system,user:user.replace('"month":','"month": ')}
  ])assert.equal((await send(pair)).expectedContext,false);
  for(const extra of [{revision:'fake'},{refs:['private']},{profileKey:'fake'},{email:'user@example.test'},
    {body:'未选隐私哨兵'}]){
    const lines=user.split('\n');
    lines[2]=JSON.stringify({...JSON.parse(lines[2]),...extra});
    const counts=await send({system,user:lines.join('\n')});
    assert.equal(counts.expectedContext,false);
    assert.equal(counts.unexpectedPrivate,true);
  }
});
test('回环 mock 双端口、合成材料、无凭据、失败、重定向、跨域、超时和编码边界',async t=>{
  const mock=await openMock();
  t.after(()=>mock.close());
  const url=mock.baseUrl+'/chat/completions',origin='http://127.0.0.1:32123';
  assert.notEqual(new URL(url).origin,mock.redirectOrigin);
  const post=(scenario,options={})=>{
    mock.setScenario(scenario);
    const {system,user}=scenario==='test'?{system:'只回复 OK。',user:'连接测试'}:F.expected().prompts[0];
    return fetch(url,{method:'POST',redirect:'manual',headers:{Origin:origin,'Content-Type':'application/json',Accept:'application/json',
      ...(scenario==='no-key'?{}:{Authorization:'Bearer test-only-fake'})},body:JSON.stringify({model:'test-model',
        messages:[{role:'system',content:system},{role:'user',content:user}],stream:false}),...options});
  };
  for(const name of ['ok','no-key','test','cors-allow','cors-response-deny']){
    const res=await post(name);
    assert.ok((await res.json()).choices[0].message.content);
    assert.deepEqual(mock.counts(),{post:1,options:0,redirectTarget:0,authPresent:name!=='no-key',
      cookiePresent:false,shapeOK:true,expectedContext:true,unexpectedPrivate:false});
    assert.equal(res.headers.get('access-control-allow-origin'),name==='cors-response-deny'?null:origin);
  }
  for(const name of ['cors-allow','cors-deny']){
    mock.setScenario(name);
    const res=await fetch(url,{method:'OPTIONS',headers:{Origin:origin}});
    assert.equal(res.status,name==='cors-allow'?204:403);
    assert.equal(mock.counts().options,1);
    assert.equal(mock.counts().post,0);
  }
  for(const status of [302,307,308]){
    const res=await post('redirect'+status);
    assert.equal(res.status,status);
    assert.equal(new URL(res.headers.get('Location')).origin,mock.redirectOrigin);
    assert.equal(mock.counts().redirectTarget,0);
  }
  for(const name of ['auth401','forbidden403','limit429','fail500']){
    const res=await post(name);
    assert.equal(res.status,Number(name.slice(-3)));
    await res.body.cancel();
  }
  for(const name of ['at-limit','overflow','chunked-overflow']){
    const res=await post(name);
    const body=await res.arrayBuffer();
    assert.equal(body.byteLength,name==='at-limit'?524288:524289);
    assert.ok(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)).choices.length);
    assert.equal(res.headers.has('Content-Length'),name!=='chunked-overflow');
  }
  assert.equal((await post('html')).headers.get('Content-Type'),'text/html');
  await assert.rejects((await post('bad-json')).json());
  const malformed=await (await post('bad-utf8')).arrayBuffer();
  assert.throws(()=>new TextDecoder('utf-8',{fatal:true}).decode(malformed));
  const msg=async name=>(await (await post(name)).json()).choices[0].message;
  assert.ok((await msg('tools')).tool_calls);
  assert.equal((await msg('echo-key')).content,'Bearer test-only-fake');
  assert.equal((await msg('long-answer')).content.length,10001);
  for(const scenario of ['slow-header','slow-body','cancel','late']){
    await assert.rejects(async()=>{await (await post(scenario,{signal:AbortSignal.timeout(70)})).text();},
      e=>e.name==='TimeoutError'||e.name==='AbortError');
  }
});

// Run inside Node and, with MERIDIAN_V21_BENCH=1, isolated Edge desktop/touch contexts.
async function benchmark(M){
  const rows=Array.from({length:3000},(_,i)=>{
    const id='00000000-0000-4000-8000-'+String(i).padStart(12,'0');
    const stamp='2026-12-18T06:30:00.000Z';
    const body=Array.from({length:95},(_,j)=>String.fromCodePoint(0x4e00+((i*97+j*41)%20000))).join('')+' #学习';
    return {id,body,tags:['学习'],pinned:false,archived:false,annotations:[],refs:[],createdAt:stamp,updatedAt:stamp};
  });
  const start=performance.now(),it=M.buildIndex.steps(rows);
  let step,peak=0,cold=0;
  do{
    const t=performance.now();
    do{step=it.next();}while(!step.done&&performance.now()-t<5);
    const delta=performance.now()-t;
    peak=Math.max(delta,peak);
    cold+=delta;
    if(!step.done)await new Promise(resolve=>setTimeout(resolve,0));
  }while(!step.done);
  const elapsed=performance.now()-start;
  const index=step.value,hot=[];
  for(let i=0;i<100;i++){
    const t=performance.now(),matches=M.related(index,rows[i*29].id,{k:5});
    hot.push(performance.now()-t);
    if(matches.length!==5)throw Error('Missing matches');
  }
  hot.sort((a,b)=>a-b);
  const round=n=>Number(n.toFixed(3));
  return {bytes:new TextEncoder().encode(JSON.stringify(rows)).byteLength,cold:round(cold),elapsed:round(elapsed),
    peak:round(peak),median:round((hot[49]+hot[50])/2),p95:round(hot[94])};
}
test('3,000 张合成短卡、共同标签、稀疏词，100 次 Top 5',async t=>{
  const node=await benchmark(cjs.MemoUtils);
  assert.equal(node.bytes,1512001);
  t.diagnostic(os.cpus()[0].model+' / '+process.version+' ms '+JSON.stringify(node));
  if(process.env.MERIDIAN_V21_BENCH!=='1')return;
  const browser=await require('playwright').chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking']});
  try{
    for(const touch of [false,true]){
      const ctx=await browser.newContext({offline:true,hasTouch:touch,isMobile:touch,timeZoneId:'Asia/Shanghai',
        viewport:touch?{width:390,height:844}:{width:1440,height:920}});
      const page=await ctx.newPage();
      await page.addScriptTag({content:source('memo-utils')});
      const results=await page.evaluate('('+benchmark.toString()+')(MemoUtils)');
      assert.equal(results.bytes,node.bytes);
      t.diagnostic('Edge '+browser.version()+(touch?' touch':' desktop')+' ms '+JSON.stringify(results));
      await ctx.close();
    }
  }finally{await browser.close();}
});
