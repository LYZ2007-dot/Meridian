'use strict';
// Run after building the iPhone bundle. Use SHIYU_BROWSER=webkit to test with Playwright WebKit.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const {once}=require('node:events');
const path=require('node:path');
const os=require('node:os');
const {pathToFileURL}=require('node:url');
const {chromium,webkit,devices}=require('playwright');
const P=require('../src/model');
const {setPlan}=require('./week-plan');
const bundle=path.resolve(__dirname,'../ios/Zhaomu/Web');
const url=pathToFileURL(path.join(bundle,'index.html')).href;
const engine=process.env.SHIYU_BROWSER||'msedge';
const dir=process.env.SHIYU_TEST||os.tmpdir();
const today='2026-12-14',tomorrow='2026-12-15';
const key='shiyu.planner.v1';
const at=(day,hour)=>new Date(day+'T'+hour+':00+08:00');
const phone={...devices['iPhone 13'],viewport:{width:390,height:844},
  locale:'zh-CN',timezoneId:'Asia/Shanghai',deviceScaleFactor:1};

// Verify the controlling service worker on loopback. WebKit does not expose fromServiceWorker().
async function offline(page){
  const types={'index.html':'text/html; charset=utf-8','manifest.webmanifest':'application/manifest+json',
    'sw.js':'application/javascript','icon-180.png':'image/png','icon-192.png':'image/png','icon-512.png':'image/png'};
  const server=http.createServer(async(req,res)=>{
    const file=req.url==='/phone/'?'index.html':req.url.slice('/phone/'.length);
    if(!req.url.startsWith('/phone/')||!Object.hasOwn(types,file))return res.writeHead(404).end();
    const bytes=await fs.readFile(path.join(bundle,file));
    res.writeHead(200,{'Content-Type':types[file],'Cache-Control':'no-store'}).end(bytes);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try{
    const scope='http://127.0.0.1:'+server.address().port+'/phone/';
    await page.goto(scope+'icon-180.png');
    await page.evaluate(async scope=>{
      const old=await caches.open('zhaomu:'+scope+':legacy');
      await old.put(scope,new Response('outdated'));
    },scope);
    await page.goto(scope);
    await page.waitForFunction(()=>navigator.serviceWorker.controller);
    assert.ok(await page.evaluate(async scope=>{
      const keys=await caches.keys();
      return keys.length===1&&keys[0].startsWith('zhaomu:'+scope+':')&&!keys[0].endsWith(':legacy');
    },scope));
    await page.locator('[data-tab="tasks"]').tap();
    await page.locator('#add').tap();
    await page.locator('#titleField').fill('离线记录');
    await page.locator('#sheetSave').tap();
    await page.locator('#titleField').waitFor({state:'hidden'});
    await page.context().setOffline(true);
    // Stop the HTTP listener too. A WebKit transport which ignores the
    // simulated offline flag still cannot fetch a replacement document.
    server.close();server.closeAllConnections();
    const response=await page.reload();
    if(engine!=='webkit')assert.ok(response.fromServiceWorker());
    assert.ok(await page.evaluate(()=>!!navigator.serviceWorker.controller));
    await page.locator('[data-tab="tasks"]').tap();
    await page.getByText('离线记录',{exact:true}).first().waitFor();
    console.log('PASS 主屏幕网页在子路径缓存后可断网重载，保留同源本地日程');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function run(){
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
  const errors=[];
  let page;
  async function open(){
    page=await browser.newPage(phone);
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.clock.setFixedTime(at(today,'09:00'));
  }
  const $=s=>page.locator(s);
  const shot=name=>page.screenshot({path:path.join(dir,'mobile-'+engine+'-'+name+'.png')});
  const read=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
  const tap=s=>$(s).first().tap();
  const tab=name=>tap((['tasks','all'].includes(name)?'#top':'#nav')+' [data-tab="'+name+'"]');
  const day=d=>tap('[data-day="'+d+'"]');
  const edit=id=>'[data-edit="'+id+'"]';
  const check=id=>'[data-check="'+id+'"]';
  const fill=(id,v)=>$('#'+id).fill(v);
  async function save(){
    await tap('#sheetSave');
    await $('#sheet').waitFor({state:'hidden'});
  }
  async function fits(){
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'页面横向溢出');
    const section=await $('#sheetForm').isVisible()?'#sheetBody':'#view';
    assert.ok(await $(section).evaluate(e=>e.scrollWidth<=e.clientWidth+1),section+' 横向溢出');
  }
  try{
    await open();
    await page.goto(url);
    await tap('#settings');
    assert.equal(await $('#useAccount,#cloudEnabled,#cloudToken').count(),0);
    assert.equal(await page.evaluate(()=>!!Mobile.sync),false);
    await tap('#sheetCancel');
    await tab('tasks');
    assert.equal(await $('[data-edit]').count(),0);
    for(const g of P.initial().groups)assert.ok((await $('#view').innerText()).includes(g.name));
    await tap('#add');
    const title='概率作业 <x> & "y"';
    await fill('titleField',title);
    await tap('#highlight');
    await $('#color').selectOption('2');
    await fill('location','图书馆');
    await fill('notes','带上讲义');
    await tap('#addDeadline');
    await fill('deadlineDate','2026-12-16');
    await fits();
    await save();
    await page.reload();
    await tab('tasks');
    const first=(await read()).tasks[0],id=first.id;
    assert.deepEqual([first.title,first.color,first.start,first.starred,first.deadline],
      [title,2,null,true,'2026-12-16']);
    assert.ok((await $(edit(id)).first().innerText()).includes(title));
    assert.equal(await $('x').count(),0);
    console.log('PASS 空白起步、待办、重点、分组、纯日期截止、标题转义及重启');

    await tap(edit(id));
    await tap('[data-mode="time"]');
    await fill('startDate',today);
    await fill('startTime','23:30');
    await fill('endDate',tomorrow);
    await fill('endTime','01:30');
    await fits();
    await shot('editor');
    await save();
    const fixed=(await read()).tasks[0];
    assert.deepEqual([fixed.start,fixed.end,fixed.duration,fixed.deadline],
      [today+'T23:30',tomorrow+'T01:30',120,first.deadline]);
    await tab('agenda');
    await day(today);
    assert.ok(await $(edit(id)).first().isVisible());
    await day(tomorrow);
    assert.equal(await $(edit(id)).count(),0);
    await tap('#nextWeek');
    await day('2026-12-22');
    await tap('#prevWeek');
    await tap('#pickMonth');
    await tap('#monthNext');
    await tap('[data-pick="2027-01-02"]');
    assert.equal(await $('[data-day="2027-01-02"]').getAttribute('aria-pressed'),'true');
    await tap('#today');
    assert.ok(await $(edit(id)).first().isVisible());
    await page.clock.setFixedTime(at(tomorrow,'05:59'));
    await page.reload();
    await $(edit(id)).first().waitFor();
    assert.equal((await read()).tasks[0].incomplete,undefined);
    await page.clock.setFixedTime(at(tomorrow,'06:00'));
    await page.reload();
    await tap('#today');
    assert.equal(await $(edit(id)).count(),0);
    console.log('PASS 待办排期、跨夜、选择日期、切换周、06:00 换日、过时不自动标记');

    await tab('tasks');
    await tap(check(id));
    assert.equal((await read()).tasks[0].done,true);
    assert.equal(await $(edit(id)).count(),0);
    await tab('all');
    await fill('search','不存在的内容');
    assert.equal(await $(edit(id)).count(),0);
    await fill('search','带上讲义');
    await tap('[data-filter="unmarked"]');
    assert.equal(await $(edit(id)).count(),0);
    for(const filter of ['done','star','due','any']){
      await tap('[data-filter="'+filter+'"]');
      assert.equal(await $(edit(id)).count(),1);
    }
    await tap(edit(id));
    await tap('[data-outcome="incomplete"]');
    await save();
    assert.equal(P.outcome((await read()).tasks[0]),'incomplete');
    await tab('all');
    await tap(edit(id));
    await tap('[data-outcome="unmarked"]');
    await tap('[data-mode="none"]');
    await save();
    assert.deepEqual((await read()).tasks,[{...first,duration:120}]);
    await tap('[data-filter="due"]');
    await tap('[data-jump="2026-12-17T00:00"]');
    assert.equal(await $('[data-day="2026-12-16"]').getAttribute('aria-pressed'),'true');
    assert.match(await $('.due .time-col').innerText(),/24:00/);
    await tab('tasks');
    assert.ok(await $(edit(id)).first().isVisible());
    console.log('PASS 勾选隐藏、搜索与筛选、清除状态、取消排期保留时长、截止日定位到 24:00');

    await page.clock.setFixedTime(at(today,'09:00'));
    await tab('agenda');
    await day(today);
    await tap('#add');
    await fill('titleField','实验汇报');
    await fill('startTime','13:00');
    await fill('endTime','14:30');
    await save();
    const backup=P.wire(P.validate(await read()));
    assert.equal(backup.tasks.find(t=>t.title==='实验汇报').start,today+'T13:00');
    await tap('#settings');
    const [download]=await Promise.all([page.waitForEvent('download'),tap('[data-action="export"]')]);
    const file=await download.path();
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),backup);
    await setPlan(page,P.initial());
    await tap('#settings');
    await $('#importFile').setInputFiles(file);
    await tap('#confirmOK');
    await page.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).tasks.length===2,key);
    assert.deepEqual(await read(),backup);
    await page.reload();
    await tap('#settings');
    await $('#importFile').setInputFiles({name:'bad.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({...backup,tasks:[first,first]}))});
    await page.getByText(/事项格式或时间有误/).first().waitFor();
    assert.deepEqual(await read(),backup);
    await page.evaluate(k=>localStorage.setItem(k,'{bad json'),key);
    await page.reload();
    await $('#readError').waitFor();
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),'{bad json');
    await tap('#readError');
    await $('#importFile').setInputFiles(file);
    await tap('#confirmOK');
    await $('#readError').waitFor({state:'hidden'});
    assert.deepEqual(await read(),backup);
    console.log('PASS 日程新增、导出完整 JSON、导入还原、拒绝损坏备份、读取失败后恢复');

    const a={...P.blank(),title:'复习矩阵求逆',color:0,deadline:today+'T15:20'};
    const b={...P.blank(),title:'取快递',color:1,deadline:today+'T15:25'};
    const past={id:'past',title:'',day:'2026-12-13',items:[{taskId:a.id,progress:'做到第 3 题'}]};
    const both={id:'both',title:'',start:today+'T13:30',end:today+'T15:00',
      items:[{taskId:a.id,progress:'做到第 5 题'},{taskId:b.id}]};
    const desktop={...backup,tasks:[...backup.tasks,a,b],sessions:[past,both]};
    await setPlan(page,desktop);
    await $(edit(a.id)).first().waitFor();
    await fits();
    await shot('agenda');
    assert.match(await $('.clash').first().innerText(),/13:30–14:30/);
    await tap('[data-display="grid"]');
    assert.equal(await $('#timeline .block').count(),2);
    assert.equal(await $('#timeline .conflict-range').count(),1);
    await tap('#timeline [data-joint="both"]');
    assert.equal(await $('[data-progress]').count(),2);
    await tap('#sheetCancel');
    await tap('#timeline [data-dues]');
    assert.equal(await $('[data-due-item]').count(),2);
    await tap('[data-due-item="'+b.id+'"]');
    assert.equal(await $('#titleField').inputValue(),b.title);
    await tap('#sheetCancel');
    await tap('[data-display="list"]');
    await page.setViewportSize({width:320,height:568});
    await fits();
    await tap(edit(a.id));
    assert.equal(await $('#taskProgress').inputValue(),'做到第 5 题');
    await fill('taskProgress','做到第 7 题');
    await fits();
    await save();
    const changed=await read();
    assert.deepEqual(changed.sessions,[past,{...both,items:[{taskId:a.id,progress:'做到第 7 题'},both.items[1]]}]);
    await tap(edit(a.id));
    await tap('#cancelOccurrence');
    await tap('#confirmOK');
    assert.deepEqual((await read()).sessions,[past,{...both,items:[both.items[1]]}]);
    await tap('#settings');
    await tap('[data-action="undo"]');
    assert.deepEqual(await read(),changed);
    console.log('PASS 重叠时段、相邻截止线定位、小屏编辑、桌面共用时段、进度、只取消一次与撤销');

    await tab('tasks');
    await tap('#add');
    await fill('titleField','撰写摘要');
    await tap('[data-mode="day"]');
    assert.ok(!await $('#extendable').isChecked());
    await tap('#extendable');
    await fill('startDate',today);
    await fill('taskProgress','完成提纲');
    await tap('#newSession');
    await tap('[data-pick="'+id+'"]');
    await tap('#saveAndContinue');
    await $('#titleField').waitFor({state:'hidden'});
    assert.equal(await $('#startDate').inputValue(),tomorrow);
    await save();
    const continued=await read();
    const abstract=continued.tasks.find(t=>t.title==='撰写摘要');
    const slots=continued.sessions.filter(s=>s.items.some(i=>i.taskId===abstract.id));
    assert.deepEqual(slots.map(s=>s.day),[today,tomorrow]);
    assert.deepEqual(slots[0].items,[{taskId:abstract.id,progress:'完成提纲'},{taskId:id}]);
    assert.deepEqual(slots[1].items,[{taskId:abstract.id},{taskId:id}]);
    console.log('PASS 只定日期、合并已有待办、保存并续排、进度独立');

    await tap('#settings');
    await $('[data-pref="theme"]').selectOption('focus');
    await $('[data-pref="doneStyle"]').selectOption('slash');
    assert.equal(await page.getAttribute('html','data-done-style'),'slash');
    await tap('#sheetForm [data-action="groups"]');
    await tap('[data-action="newGroup"]');
    const longName='TEST'.repeat(7);
    await fill('groupName',longName);
    await tap('#sheetSave');
    const group=(await read()).groups.find(g=>g.name===longName);
    await tap('[data-config="2"]');
    await $('#destination').selectOption(String(group.id));
    await tap('[data-action="deleteGroup"]');
    await tap('#confirmOK');
    await page.reload();
    const merged=await read();
    assert.equal(merged.theme,'focus');
    assert.equal(merged.doneStyle,'slash');
    assert.equal(await page.getAttribute('html','data-done-style'),'slash');
    assert.equal(merged.tasks.find(t=>t.id===id).color,group.id);
    assert.deepEqual(merged.sessions,continued.sessions);
    await tab('agenda');
    await day(today);
    await tap(check(merged.tasks.find(t=>t.title==='实验汇报').id));
    assert.ok(await $('.agenda-item.done .done-stamp').first().evaluate(e=>getComputedStyle(e).backgroundImage.includes('45deg')));
    await tap('[data-display="grid"]');
    assert.ok(await $('.block.done .done-stamp').first().evaluate(e=>getComputedStyle(e).backgroundImage.includes('45deg')));
    await tap('#settings');
    await $('[data-pref="doneStyle"]').selectOption('check');
    await tap('#sheetCancel');
    assert.equal(await page.getAttribute('html','data-done-style'),'check');
    assert.equal(await $('.block.done svg.done-stamp path').count(),1);
    await tap('[data-display="list"]');
    assert.equal(await $('.agenda-item.done svg.done-stamp path').count(),1);
    assert.equal(Object.hasOwn(await read(),'doneStyle'),false);
    await tap(check(merged.tasks.find(t=>t.title==='实验汇报').id));
    await tab('tasks');
    await tap(edit(id));
    assert.equal(await $('#color').inputValue(),String(group.id));
    await fits();
    await tap('#sheetCancel');
    console.log('PASS 外观与完成样式切换持久化、创建分组、删除前转移、长组名小屏编辑、共用安排保留');

    const fixedRange={start:today+'T09:00',end:today+'T10:00'};
    const mixed={...P.initial(),tasks:[a,{...b,...fixedRange,progress:'第一次记录'}],
      sessions:[...Array.from({length:12},(_,i)=>({id:'list'+i,title:'',day:today,items:[{taskId:a.id}]})),
        {id:'same',title:'',...fixedRange,items:[{taskId:b.id,progress:'第二次记录'}]}]};
    await setPlan(page,mixed);
    await tab('all');
    await tap('[data-jump="'+fixedRange.start+'"]');
    const inView=await $(edit(b.id)).first().evaluate(el=>{
      const view=document.querySelector('#view').getBoundingClientRect(),target=el.getBoundingClientRect();
      return target.top>=view.top&&target.bottom<=view.bottom;
    });
    assert.ok(inView,'跳转到较长的当天清单下方');
    await tap('[data-slot="same"]');
    await tap('#extendable');
    await tap('#sheetSave');
    await $('#toast').getByText(/已有同一事项/).waitFor();
    assert.deepEqual(await read(),mixed);
    await tap('#sheetCancel');
    await tap('#confirmOK');
    await tab('tasks');
    await tap('[data-plan="'+b.id+'"]');
    assert.equal(await $('#startTime').inputValue(),'10:00');
    await fill('startTime','09:00');
    await tap('#sheetSave');
    await tap('#confirmCancel');
    assert.deepEqual(await read(),mixed);
    console.log('PASS 长清单跳转、旧版同一事项两条进度保护、续排避让及重复确认');

    const redTask=P.scheduled({...P.blank(),title:'手机单次红叉',color:0},today+'T10:00',today+'T11:00');
    await setPlan(page,{...P.initial(),tasks:[P.withOutcome(redTask,'incomplete')]});
    await tab('tasks');
    assert.equal(await $(edit(redTask.id)).count(),0);
    await tab('agenda');
    await day(today);
    await tap(edit(redTask.id));
    await tap('#extendable');
    await save();
    await tab('tasks');
    assert.equal(await $(edit(redTask.id)).count(),1);
    assert.equal(await $('[data-plan="'+redTask.id+'"]').innerText(),'续排');
    await tap('[data-plan="'+redTask.id+'"]');
    await fill('startDate',tomorrow);
    await fill('startTime','14:00');
    await fill('endDate',tomorrow);
    await fill('endTime','15:00');
    await save();
    const afterCont=await read();
    assert.equal(afterCont.sessions.length,2);
    assert.equal(afterCont.sessions[0].items[0].incomplete,true);
    assert.equal(afterCont.sessions[1].items[0].incomplete,undefined);
    await tab('agenda');
    await day(tomorrow);
    assert.equal(await $('.agenda-item.incomplete').count(),0);
    await tap(edit(redTask.id));
    await tap('#cancelOccurrence');
    await tap('#confirmOK');
    await tab('tasks');
    assert.equal(await $(edit(redTask.id)).count(),1);
    assert.equal(await $('[data-plan="'+redTask.id+'"]').innerText(),'续排');
    await tab('agenda');
    await day(today);
    assert.equal(await $('.agenda-item.incomplete').count(),1);
    console.log('PASS 手机端红叉开可延长回待办、续排不带红叉、取消续排仍留在待办并保留原红叉');

    // Mobile per-occurrence done E2E: Saturday + Sunday continuation, check/slash styles, editor & todo whole-task close.
    const proj={...P.blank(),title:'数电 project',color:2};
    const peer={...P.blank(),title:'模电复习',color:0};
    const satSlot={id:'m-sat',title:'',start:today+'T14:00',end:today+'T17:00',items:[{taskId:proj.id},{taskId:peer.id}]};
    const sunSlot={id:'m-sun',title:'',start:tomorrow+'T14:00',end:tomorrow+'T17:00',items:[{taskId:proj.id}]};
    await setPlan(page,{...P.initial(),tasks:[proj,peer],sessions:[satSlot,sunSlot]});
    await tab('agenda');
    await day(today);
    await tap('[data-check="'+proj.id+'"][data-slot="m-sat"]');
    let mState=await read();
    assert.equal(mState.tasks.find(t=>t.id===proj.id).done,false);
    assert.equal(mState.sessions.find(s=>s.id==='m-sat').items[0].done,true);
    assert.equal(Object.hasOwn(mState.sessions.find(s=>s.id==='m-sun').items[0],'done'),false);
    assert.equal(await $('.agenda-item.done').count(),1);
    // Switch to tomorrow (Sunday) -> still unmarked in both list and timeline!
    await day(tomorrow);
    assert.equal(await $('.agenda-item.done').count(),0);
    await tap('[data-display="grid"]');
    assert.equal(await $('.block.done').count(),0);
    // Mark peer done on Saturday too -> whole parallel card on Saturday renders done in both check and slash styles!
    await day(today);
    await tap('[data-display="list"]');
    await tap('[data-check="'+peer.id+'"][data-slot="m-sat"]');
    await tap('[data-display="grid"]');
    assert.equal(await $('.block.done svg.done-stamp').count(),1);
    await tap('#settings');
    await $('[data-pref="doneStyle"]').selectOption('slash');
    await tap('#sheetCancel');
    assert.ok(await $('.block.done .done-stamp').first().evaluate(e=>getComputedStyle(e).backgroundImage.includes('45deg')));
    await day(tomorrow);
    assert.equal(await $('.block.done').count(),0);
    await tap('#settings');
    await $('[data-pref="doneStyle"]').selectOption('check');
    await tap('#sheetCancel');
    await tap('[data-display="list"]');
    // Task still remains in Todo tab; open Sunday editor -> see "本次安排状态" & "整项已完成"
    await tab('tasks');
    assert.equal(await $(edit(proj.id)).count(),1);
    await tap(edit(proj.id));
    assert.ok(await $('#teOutcomeHead').isVisible());
    assert.match(await $('#teOutcomeScope').innerText(),/本次安排状态/);
    assert.ok(await $('#completeWholeTask').isVisible());
    await tap('#completeWholeTask');
    await $('#sheet').waitFor({state:'hidden'});
    assert.equal(await $(edit(proj.id)).count(),0);
    assert.equal((await read()).tasks.find(t=>t.id===proj.id).done,true);
    console.log('PASS 手机端周六+周天续排单次完成不影响周天、对勾与斜线双模式、编辑页整项已完成闭环');

    await open();
    await page.addInitScript(()=>{window.__ZHAOMU_IOS__=true;});
    await page.goto(url);
    await $('#readError').waitFor();
    assert.equal(await page.evaluate(()=>!!Mobile.sync),false);
    await tab('tasks');
    await tap('#add');
    await fill('titleField','不得存入临时浏览器');
    await tap('#sheetSave');
    await $('#toast').getByText(/无法连接本机存储/).waitFor();
    assert.equal(await read(),null);
    assert.equal(await $('#titleField').inputValue(),'不得存入临时浏览器');
    console.log('PASS 原生存储通道缺失时保护未保存草稿，禁止退回临时网页存储');

    // Exercise the WebKit message protocol without opening the user's native data store.
    await open();
    await page.addInitScript(({value,key})=>{
      localStorage.setItem(key,'unrelated browser data');
      const planner={postMessage:async ({action,value:next})=>{
        if(action==='read')return sessionStorage.getItem('plan')||value;
        if(action==='import')return value;
        if(action==='write'){
          if(sessionStorage.failWrite)throw new Error('No space');
          sessionStorage.setItem('plan',next);
          return 'ok';
        }
        if(action==='export'){sessionStorage.setItem('export',next);return 'ok';}
        throw new Error('Unexpected native action '+action);
      }};
      window.webkit={messageHandlers:{planner}};
    },{value:JSON.stringify(backup),key});
    await page.goto(url);
    await tab('tasks');
    await page.evaluate(()=>sessionStorage.setItem('failWrite','yes'));
    await tap(check(id));
    await page.getByText(/未保存/).first().waitFor();
    assert.ok(await $(edit(id)).first().isVisible());
    await page.evaluate(()=>sessionStorage.removeItem('failWrite'));
    await tap(check(id));
    await page.waitForFunction(()=>sessionStorage.getItem('plan'));
    await page.reload();
    await tab('tasks');
    assert.equal(await $(edit(id)).count(),0);
    await tap('#settings');
    assert.equal(await $('#useAccount,#cloudEnabled,#cloudToken').count(),0);
    assert.equal(await page.evaluate(()=>!!Mobile.sync),false);
    await tap('[data-action="export"]');
    const [local,plan,exported]=await page.evaluate(k=>[localStorage.getItem(k),
      sessionStorage.getItem('plan'),sessionStorage.getItem('export')],key);
    assert.equal(local,'unrelated browser data');
    assert.equal(JSON.parse(plan).tasks.find(t=>t.id===id).done,true);
    assert.deepEqual(JSON.parse(exported),JSON.parse(plan));
    await page.reload();
    await tap('#settings');
    await tap('[data-action="import"]');
    await tap('#confirmCancel');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('plan')),plan);
    await tap('[data-action="import"]');
    await tap('#confirmOK');
    assert.deepEqual(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('plan'))),backup);
    console.log('PASS 模拟 iOS 读写、失败重试、重启、导出、取消与确认导入，独立于浏览器存储');
    const newer=JSON.stringify({...backup,futureFlag:true});
    await page.evaluate(text=>sessionStorage.setItem('plan',text),newer);
    await page.reload();
    await $('#readError').filter({hasText:/请更新 Meridian/}).waitFor();
    assert.equal(await page.evaluate(()=>Mobile.locked),true);
    assert.equal(await page.evaluate(()=>Mobile.change(Planner.initial())),false);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('plan')),newer);
    console.log('PASS 原生 iOS 启动发现 v1 未知字段时提示升级并拒绝写入');
    await open();
    await offline(page);
    assert.deepEqual(errors,[]);
  } catch(e){
    if(page)await shot('failure');
    if(errors.length)console.error(errors);
    throw e;
  } finally{
    await browser.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
