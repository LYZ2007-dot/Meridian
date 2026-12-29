'use strict';
// Run after node build-ios.js. Set SHIYU_BROWSER=webkit to use Playwright WebKit.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {once,EventEmitter}=require('node:events');
const path=require('node:path');
const os=require('node:os');
const {chromium,webkit,devices}=require('playwright');
const {createServer,createMemoryMailer}=require('../sync-server/node-server.cjs');
const P=require('../src/model');

const assetsDir=path.resolve(__dirname,'../ios/Zhaomu/Web');
const token='meridian-mobile-test-secret';
const key='shiyu.planner.v1';
const cloudKey=key+'.cloud';
const day='2026-12-24';
const task=(title,hour)=>({...P.blank(),title,start:day+'T'+hour+':00',end:day+'T'+hour+':30',duration:30});
const replaceTitle=(plan,id,title)=>({...plan,tasks:plan.tasks.map(t=>t.id===id?{...t,title}:t)});
const planPath=url=>new URL(url).pathname==='/api/plan';
const isStream=url=>new URL(url).searchParams.has('ticket');


const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const {createAuthClient,createClient,parseSocketMessage}=require('../src/cloud-sync.js');
const {createHash,randomBytes}=require('node:crypto');

async function until(check,message,ms=8000){
  const end=Date.now()+ms;
  while(!await check()){
    assert.ok(Date.now()<end,message);
    await new Promise(resolve=>setTimeout(resolve,35));
  }
}
async function accountScenarios(browser,mobile,engine,screenshots){
  const f=await startAuthFixture({assetsDir});
  const {origin,server,mailer}=f;
  const context=await browser.newContext({...mobile,reducedMotion:'reduce'});
  const page=await context.newPage();
  const errors=[],calls=[],tickets=new Set();
  let sockets=0,updates=0,pongs=0;
  const seeErrors=p=>{
    p.setDefaultTimeout(8000);
    p.on('pageerror',()=>errors.push('page error'));
    p.on('console',m=>{
      if(m.type()!=='error'||/Failed to load resource/i.test(m.text()))return;
      const issue=m.text().replace(/(?:https?|wss?):\S+/g,'[URL]').replace(/(?:m[iswr]_[\w-]+|\d{6})/g,'[masked]');
      errors.push(issue.slice(0,150)+' at '+calls.at(-1));
    });
    p.on('response',r=>{
      if(new URL(r.url()).pathname.startsWith('/api/')&&r.fromServiceWorker())errors.push('cached API response');
    });
    p.on('request',r=>{
      const url=new URL(r.url());
      if(url.pathname.startsWith('/api/')){
        calls.push(r.method()+' '+url.pathname);
        if(url.search||url.origin!==origin)errors.push('unexpected API target');
      }
    });
  };
  seeErrors(page);
  page.on('websocket',ws=>{
    const url=new URL(ws.url());
    const ticket=url.searchParams.get('ticket');
    if(url.pathname!=='/api/ws'||url.protocol!=='ws:'||url.host!==new URL(origin).host||
       !/^mw_[\w-]{43}$/.test(ticket)||tickets.has(ticket)||url.searchParams.size!==1)errors.push('bad ticket');
    tickets.add(ticket);sockets++;
    ws.on('framereceived',({payload})=>{
      const msg=parseSocketMessage(payload);
      if(msg?.type==='plan_updated')updates++;
      else if(msg?.type==='pong')pongs++;
      else errors.push('invalid socket message');
    });
  });
  const $=s=>page.locator(s);
  const tap=s=>$(s).first().tap();
  const fill=(name,value)=>$('#auth-'+name).fill(value);
  const settings=async()=>{if(!await $('#cloudEnabled').isVisible())await tap('#settings');};
  const active=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v2.active')));
  const read=k=>page.evaluate(k=>localStorage.getItem(k),k);
  const data=()=>page.evaluate(()=>Mobile.data);
  // A warm profile can already display the previous successful timestamp.
  // Wait for this handshake before deliberately going offline or reloading.
  const ready=()=>page.waitForFunction(()=>window.socketReady?.()&&Mobile.sync.status.kind==='ready');
  const count=()=>server.meridian.socketCount();
  const connected=n=>until(()=>count()===1&&sockets>n,'missing real WS upgrade');
  const disconnected=()=>until(()=>count()===0,'socket still connected');
  const status=kind=>$('#cloudStatus[data-kind="'+kind+'"]').waitFor();
  const openLogin=async()=>{
    await settings();
    await tap('#useAccount');
    await $('#auth-identifier').waitFor();
  };
  const login=async(identifier,password)=>{
    await openLogin();
    await fill('identifier',identifier);
    await fill('password',password);
    await tap('#authSubmit');
    await $('#candidateName').waitFor();
  };
  const activate=async (name,selector='#activateAccount')=>{
    await tap(selector);
    await $('#accountName').filter({hasText:name}).waitFor();
    await status('off');
    assert.equal(await $('#cloudEnabled').isChecked(),false);
    assert.equal(await $('#cloudToken').count(),0);
  };
  const logout=async(action='logout')=>{
    await settings();await tap('#'+action);await tap('#confirmOK');
    await $('#cloudToken').waitFor();await status('off');
  };
  const sessions=()=>page.evaluate(async()=>{
    const req=indexedDB.open('meridian-auth-v2');
    const db=await new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=reject;});
    const query=db.transaction('sessions').objectStore('sessions').getAll();
    const values=await new Promise((resolve,reject)=>{query.onsuccess=()=>resolve(query.result);query.onerror=reject;});
    db.close();
    return values.map(x=>({keys:Object.keys(x).sort(),valid:/^ms_[\w-]{43}$/.test(x.token),
      origin:x.serverUrl===location.origin,id:x.profileKey}));
  });
  async function shot(name){
    const panel=name==='conflict'?'#cloudConflict':'#sheetBody';
    for(const [width,height] of [[390,844],[320,568],[844,390]]){
      await page.setViewportSize({width,height});
      await page.emulateMedia({colorScheme:width===320?'dark':'light'});
      const selector={register:'#authSend',signed:'#accountName',conflict:'#cloudKeepLocal'}[name]||'#authSubmit';
      if(name==='signed')await $('.cloud-settings').evaluate(el=>el.scrollIntoView({block:'start'}));
      else await $(selector).scrollIntoViewIfNeeded();
      await page.waitForTimeout(120);
      assert.ok(await $(panel).evaluate(node=>{
        const r=node.getBoundingClientRect();
        return node.scrollWidth<=node.clientWidth+1&&r.left>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;
      }),name+' overflow at '+width);
      await page.screenshot({path:path.join(screenshots,'account-'+engine+'-'+name+'-'+width+'.png'),
        animations:'disabled',mask:[$('#recoveryCode,input[type=password],#auth-code')],maskColor:'#897e73'});
      for(const button of await $(panel+' button:visible').all()){
        await button.scrollIntoViewIfNeeded();
        assert.ok(await button.evaluate(el=>{
          const r=el.getBoundingClientRect();
          return r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;
        }),name+' button outside viewport at '+width);
      }
    }
    await page.setViewportSize(mobile.viewport);
    await page.emulateMedia({colorScheme:'light'});
  }
  const username='MeridianMobileAccountLongName123',email='phone@example.test';
  const password=randomBytes(18).toString('hex');
  const offline=P.validate({...P.initial(),tasks:[task('仅在离线根','08')]});
  const auth=createAuthClient({baseUrl:origin});
  const remote=token=>createClient({baseUrl:origin,token});
  try{
    await fs.mkdir(screenshots,{recursive:true});
    await page.addInitScript(()=>{
      // Shorten only the ping interval. The server still processes real text frames.
      const interval=window.setInterval;
      window.closes=[];
      const Socket=window.WebSocket;
      window.WebSocket=class extends Socket{
        constructor(...args){
          super(...args);
          window.socketReady=()=>this.readyState===Socket.OPEN;
          this.addEventListener('close',e=>window.closes.push(e.code));
        }
      };
      window.setInterval=(fn,ms,...args)=>interval(fn,ms===25000?300:ms===300000?400:ms,...args);
    });
    await page.goto(origin);
    if(engine!=='webkit')await page.waitForFunction(()=>navigator.serviceWorker.controller);
    assert.ok(await page.evaluate(plan=>Mobile.change(plan),offline));
    const original=await read(key);
    await settings();
    assert.equal(calls.length,0);
    await openLogin();
    assert.deepEqual(calls,['GET /api/health']);
    await shot('login');
    await tap('#authRegister');
    await fill('username',username);
    await fill('email',email);
    const invite=await f.invite();
    await fill('inviteCode',invite);
    await tap('#authSend');
    await $('#authSend:disabled').filter({hasText:/秒后重发/}).waitFor();
    await server.meridian.drainMail();
    assert.equal(mailer.messages.length,1);
    await shot('register');
    // Reduce the visual space available to the sheet as a software keyboard
    // would. Focus must leave both the input and submit reachable by scrolling.
    await page.setViewportSize({width:320,height:275});
    await $('#auth-code').focus();
    for(const selector of ['#auth-code','#authSubmit']){
      await $(selector).scrollIntoViewIfNeeded();
      assert.ok(await $(selector).evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.top>=document.querySelector('#sheetBody').getBoundingClientRect().top-1&&r.bottom<=innerHeight+1;
      }));
    }
    await page.setViewportSize(mobile.viewport);
    const code=mailer.messages[0].code;
    assert.equal(await $('#auth-code').getAttribute('inputmode'),'numeric');
    await fill('code',code==='000123'?'000124':'000123');
    assert.ok(await $('#auth-code').evaluate(el=>el.value.startsWith('000')));
    await fill('password',password);
    await tap('#authSubmit');
    await $('#authNotice').filter({hasText:/验证码有误/}).waitFor();
    assert.equal(await $('#auth-username').inputValue(),username);
    await fill('code',code);await tap('#authSubmit');
    await $('#recoveryCode').waitFor();
    const recovery=await $('#recoveryCode').textContent();
    assert.ok(/^mr_[\w-]{32}$/.test(recovery));
    await shot('recovery');
    await page.keyboard.press('Escape');
    assert.equal(await $('#recoveryCode').count(),1);
    await tap('#authSubmit');
    await $('#candidateName').waitFor();
    assert.equal(await $('#recoveryCode').count(),0);
    assert.equal(await active(),null);
    assert.equal(calls.filter(r=>r.endsWith('/plan')).length,0);
    // Abort localStorage's final pointer write. Candidate is still usable, IDB rolled back.
    await page.evaluate(()=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        if(k==='shiyu.planner.v2.active'){
          Storage.prototype.setItem=set;
          throw new DOMException('full','QuotaExceededError');
        }
        return set.call(this,k,v);
      };
    });
    await tap('#activateAccount');
    await $('#authNotice').filter({hasText:/空间/}).waitFor();
    assert.equal(await active(),null);
    assert.equal(await read(key),original);
    assert.deepEqual(await sessions(),[]);
    assert.ok(await page.evaluate(()=>!Object.keys(localStorage).some(k=>k.startsWith('shiyu.planner.v2.'))));
    await activate(username);
    await shot('signed');
    const a=await auth.login({identifier:email,password});
    const aID=createHash('sha256').update(JSON.stringify([origin,a.user.id])).digest('hex');
    const aKey='shiyu.planner.v2.'+aID;
    const initial=await active();
    assert.equal(initial.profileKey,aID);
    assert.match(initial.profileEpoch,/^[0-9a-f]{32}$/);
    assert.deepEqual(await sessions(),[{keys:['profileKey','serverUrl','token','userId','username'],valid:true,origin:true,id:aID}]);
    assert.ok(await page.evaluate(secrets=>{
      const text=JSON.stringify(localStorage)+JSON.stringify(sessionStorage)+document.body.textContent;
      return !/ms_[\w-]{43}/.test(text)&&!secrets.some(s=>text.includes(s))&&!('token' in Mobile.sync.settings);
    },[password,recovery,invite]));
    assert.equal((await data()).tasks.length,0);
    assert.equal(await read(key),original);
    assert.equal(calls.filter(r=>r.endsWith('/plan')).length,0);
    assert.equal(count(),0);
    await $('#cloudEnabled').check();
    await ready();
    await connected(0);
    await until(()=>pongs>0,'real heartbeat not observed');
    assert.equal(calls.filter(r=>r==='PUT /api/plan').length,0);
    assert.equal((await remote(a.token).sync()).rev,null);
    const phone=task('账号日程','09'),desk=task('另一设备','10');
    let snapshot=await remote(a.token).sync({local:{...P.initial(),tasks:[phone,desk]}});
    const push=async (title,taskId=desk.id)=>{
      snapshot=await remote(a.token).sync({base:snapshot.plan,baseRev:snapshot.rev,
        local:replaceTitle(snapshot.plan,taskId,title)});
      assert.ok(snapshot.ok);
    };
    const seen=title=>page.waitForFunction(title=>Mobile.data.tasks.some(t=>t.title===title),title);
    await seen(desk.title);
    assert.ok(updates>0);
    await ready();
    const prior=await read(aKey),previousPlan=await read(aKey+'.previous');
    const priorBase=await read(aKey+'.cloud');
    await page.evaluate(k=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(name,value){
        if(name===k)throw new DOMException('full','QuotaExceededError');
        return set.call(this,name,value);
      };
      window.restoreSpace=()=>Storage.prototype.setItem=set;
    },aKey+'.cloud');
    await push('基准写入失败');
    await status('error');
    assert.equal(await read(aKey),prior);
    assert.equal(await read(aKey+'.previous'),previousPlan);
    assert.equal(await read(aKey+'.cloud'),priorBase);
    await page.evaluate(()=>{restoreSpace();Mobile.sync.retry();});
    await seen('基准写入失败');await ready();
    await tap('#sheetCancel');await tap('[data-tab="tasks"]');
    await tap('[data-edit="'+phone.id+'"]');await $('#titleField').fill('本机未保存草稿');
    await push('第一条广播');
    await page.waitForFunction(()=>Mobile.sync.status.kind==='pending');
    const beforeUpdate=updates;
    await push('第二条广播');
    await until(()=>updates>beforeUpdate,'missing second broadcast');
    assert.equal(await $('#titleField').inputValue(),'本机未保存草稿');
    assert.equal(await page.evaluate(()=>Mobile.sync.request('logout').catch(e=>e.code)),'draft');
    await tap('#sheetSave');
    await seen('第二条广播');await seen('本机未保存草稿');await ready();
    snapshot=await remote(a.token).sync();
    assert.ok(snapshot.plan.tasks.some(t=>t.title==='本机未保存草稿'));
    console.log('PASS account registration, masked recovery, failed activation rollback, isolated IDB and real WS draft merge');

    let before=sockets;
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
      dispatchEvent(new Event('pagehide'));
    });
    await disconnected();
    await push('后台更新');
    await page.evaluate(()=>{
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
      dispatchEvent(new Event('pageshow'));
    });
    await connected(before);await seen('后台更新');
    before=sockets;
    await context.setOffline(true);await disconnected();
    await push('断网时更新');
    await context.setOffline(false);
    await connected(before);await seen('断网时更新');await ready();
    // Refuse the next three ticket requests, including one explicit Retry-After.
    before=sockets;
    await page.evaluate(()=>{
      const original=window.fetch;
      window.ticketAttempts=[];
      window.fetch=(url,options)=>{
        if(url.endsWith('/api/plan')&&ticketAttempts.length===3&&options.headers['If-None-Match'])window.polled=true;
        if(!url.endsWith('/api/ws-ticket'))return original(url,options);
        ticketAttempts.push(Date.now());
        if(ticketAttempts.length===4){window.fetch=original;return original(url,options);}
        return Promise.resolve(new Response('{"error":"rate_limited"}',
          {status:429,headers:{'Retry-After':'2'}}));
      };
    });
    server.meridian.disconnectSockets();
    await page.waitForFunction(()=>Mobile.sync.status.text.includes('实时连接不可用'),null,{timeout:15000});
    await until(()=>count()===1&&sockets>before,'ticket retry did not recover',12000);
    assert.ok(await page.evaluate(()=>ticketAttempts.length===4&&ticketAttempts.slice(1).every((t,i)=>t-ticketAttempts[i]>=1950)));
    await ready();
    assert.ok(await page.evaluate(()=>window.polled));
    await tap('[data-edit="'+phone.id+'"]');
    await $('#titleField').fill('保留我的冲突稿');
    await push('另一设备的修改',phone.id);
    await page.waitForFunction(()=>Mobile.sync.status.kind==='pending');
    // A real callback can run after localStorage has changed but before
    // IDB's complete event. Check the snapshot in precisely that window.
    await page.evaluate(()=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        set.call(this,k,v);
        if(/^shiyu\.planner\.v2\.[a-f0-9]{64}$/.test(k)){
          Storage.prototype.setItem=set;
          queueMicrotask(()=>{window.snapshotMatched=Mobile.currentOnDisk();});
        }
      };
    });
    await tap('#sheetSave');
    await page.waitForFunction(()=>window.snapshotMatched!==undefined);
    assert.equal(await page.evaluate(()=>window.snapshotMatched),true);
    await $('#cloudConflict[open]').waitFor();
    await shot('conflict');
    const download=page.waitForEvent('download');
    await tap('#cloudExport');
    const backup=await fs.readFile(await (await download).path(),'utf8');
    assert.ok(!backup.includes(origin)&&!backup.includes(aID)&&!backup.includes(username)&&!/ms_[\w-]{43}/.test(backup));
    assert.deepEqual(JSON.parse(backup),await data());
    await tap('#cloudLater');
    await settings();
    await tap('#logout');await tap('#confirmOK');
    await $('#cloudConfigError').filter({hasText:/冲突/}).waitFor();
    await tap('#cloudReview');await tap('#cloudUseRemote');
    await seen('另一设备的修改');await ready();
    const copy=await read(aKey);
    // Server invalidates the connected session, not just a mocked ticket request.
    await createAuthClient({baseUrl:origin,token:a.token}).logoutAll();
    await disconnected();
    await page.waitForFunction(()=>Mobile.sync.settings.needsLogin);
    await status('error');
    assert.ok(await page.evaluate(()=>closes.includes(4401)));
    const requests=calls.length;
    await page.evaluate(()=>dispatchEvent(new Event('pageshow')));
    await page.waitForTimeout(1200);
    assert.equal(calls.length,requests);
    assert.equal(await read(aKey),copy);
    assert.equal((await active()).profileKey,aID);
    await login(email,password);
    assert.equal(await $('#copyOffline').count(),0);
    await activate(username);
    assert.equal(await read(aKey),copy);
    assert.notEqual((await active()).profileEpoch,initial.profileEpoch);
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>url.endsWith('/api/plan')?
        Promise.resolve(new Response('{"error":"unauthorized"}',{status:401})):original(url,options);
    });
    await $('#cloudEnabled').check();
    await page.waitForFunction(()=>Mobile.sync.settings.needsLogin);
    assert.equal(JSON.parse(await read(aKey+'.cloud')).needsLogin,true);
    await disconnected();
    await page.reload();await settings();
    await status('error');
    assert.equal(await read(aKey),copy);
    assert.equal(await $('#cloudEnabled').isEnabled(),false);
    console.log('PASS account pause/resume, 429 fallback and recovery, conflict, server revocation and persistent HTTP 401');
    await logout();
    assert.deepEqual(await sessions(),[]);
    assert.equal((await active()).profileKey,null);
    assert.equal(await read(key),original);
    await page.reload();await settings();
    assert.deepEqual(await data(),offline);
    await login(username,password);await activate(username);
    assert.equal(await read(aKey),copy);
    assert.equal(await page.evaluate(()=>Mobile.canUndo),false);
    const b=await f.register({username:'另一个账号',email:'second@example.test',password,inviteCode:await f.invite()});
    await $('#cloudEnabled').check();
    await ready();
    await until(()=>count()===1,'missing socket after re-login');
    // Hold one tab's old GET across a second tab's switch, with the old editor open.
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        if(!url.endsWith('/api/plan'))return original(url,options);
        window.fetch=original;
        const result=await original(url,options);
        window.oldSignal=options.signal;
        await new Promise(resolve=>window.releaseGet=resolve);
        return result;
      };
      Mobile.sync.retry();
    });
    await page.waitForFunction(()=>!!window.releaseGet);
    await tap('#sheetCancel');await tap('[data-tab="tasks"]');
    await tap('[data-edit="'+phone.id+'"]');
    await $('#titleField').fill('另一个标签中的草稿');
    const other=await context.newPage();
    seeErrors(other);
    await other.goto(origin);
    await until(()=>count()>=1,'second tab not connected');
    await other.locator('#settings').tap();
    await other.locator('#useAccount').tap();
    await other.locator('#auth-identifier').fill(b.user.username);
    await other.locator('#auth-password').fill(password);
    await other.locator('#authSubmit').tap();
    await other.locator('#copyOffline').tap();
    assert.match(await other.locator('#confirmBody').innerText(),/1 件事项.*另一个账号.*摘要/);
    await other.locator('#confirmCancel').tap();
    assert.equal((await active()).profileKey,aID);
    await other.locator('#copyOffline').tap();
    await other.locator('#confirmOK').tap();
    await other.locator('#accountName').filter({hasText:b.user.username}).waitFor();
    assert.equal(await other.locator('#cloudEnabled').isChecked(),false);
    const bID=(await active()).profileKey;
    assert.notEqual(bID,aID);
    assert.equal(await read('shiyu.planner.v2.'+bID),original);
    assert.equal((await remote(b.token).sync()).rev,null);
    await page.evaluate(()=>window.releaseGet());
    await page.waitForFunction(()=>window.oldSignal.aborted);
    await page.bringToFront();
    await tap('#sheetSave');
    await $('#toast').filter({hasText:/刷新/}).waitFor();
    assert.equal(await $('#titleField').inputValue(),'另一个标签中的草稿');
    assert.equal(await read(key),original);
    assert.equal(await read(aKey),copy);
    await other.bringToFront();
    await other.locator('#cloudEnabled').check();
    await other.waitForFunction(()=>Mobile.sync.status.kind==='ready');
    await until(()=>count()===1,'second tab did not reconnect as new account');
    assert.deepEqual((await remote(b.token).sync()).plan,offline);
    await other.close();
    await page.reload();await settings();await ready();
    await logout('logoutAll');
    assert.equal(await read(key),original);
    console.log('PASS root preserved, re-login restored account copy, explicit copy from root only and stale cross-tab response/form blocked');
    await openLogin();await tap('#authReset');await tap('#authRecovery');
    const replacement=randomBytes(20).toString('hex');
    await fill('identifier',email);await fill('recoveryCode',recovery);await fill('newPassword',replacement);
    await tap('#authSubmit');await $('#recoveryCode').waitFor();
    assert.ok((await $('#recoveryCode').textContent())!==recovery);
    await tap('#authSubmit');
    await fill('identifier',username);await fill('password',replacement);await tap('#authSubmit');
    await activate(username);
    assert.equal(await read(aKey),copy);
    await tap('#changePassword');await fill('currentPassword',replacement);await fill('newPassword',password);
    await tap('#authSubmit');await $('#cloudToken').waitFor();
    await login(email,password);await activate(username);
    await $('#cloudEnabled').check();await ready();
    await page.evaluate(async()=>{
      const req=indexedDB.open('meridian-auth-v2');
      const db=await new Promise(resolve=>req.onsuccess=()=>resolve(req.result));
      const tx=db.transaction('sessions','readwrite');
      tx.objectStore('sessions').clear();
      await new Promise(resolve=>tx.oncomplete=resolve);
      db.close();
    });
    const previous=calls.length;
    await page.reload();await settings();
    await page.waitForFunction(()=>Mobile.sync.settings.needsLogin);
    assert.equal(await read(aKey),copy);
    assert.equal(await $('#cloudEnabled').isChecked(),false);
    assert.equal(calls.length,previous);
    if(engine!=='webkit')assert.ok(await page.evaluate(async()=>{
      const keys=await caches.keys();
      for(const k of keys){
        const entries=await (await caches.open(k)).keys();
        if(entries.some(r=>/^\/api(\/|$)/.test(new URL(r.url).pathname)))return false;
      }
      return keys.length>0;
    }));
    assert.equal(calls.some(r=>r.includes('/events')),false);
    await page.evaluate(()=>localStorage.setItem('shiyu.planner.v2.active','{"profileKey":"../legacy"}'));
    await page.reload();
    await $('#readError').waitFor();
    assert.equal(await page.evaluate(()=>Mobile.change(Planner.initial(),'',{restore:true})),false);
    assert.equal(await read(key),original);
    assert.equal(await read(aKey),copy);
    assert.equal(calls.length,previous);
    assert.deepEqual(errors,[]);
    console.log('PASS recovery reset, change password, all-device sign-out, missing credentials disabled and no account SSE');
  }finally{await context.close();await f.close();}
}


// Restart the same isolated account database with mail enabled. This models a
// deployment that originally had no mailer, without exposing a code endpoint.
async function verificationScenarios(browser,mobile){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'meridian-mobile-verify-'));
  const adminSecret=randomBytes(32).toString('hex'),authPepper=randomBytes(32).toString('hex');
  const context=await browser.newContext(mobile);
  const page=await context.newPage();
  let now=Date.now(),server,port=0;
  const errors=[];
  page.on('pageerror',()=>errors.push('page error'));
  page.setDefaultTimeout(8000);
  const tap=s=>page.locator(s).first().tap();
  const fill=(name,value)=>page.locator('#auth-'+name).fill(value);
  const start=async mailer=>{
    server=await createServer({assetsDir,dataDir,authMode:'account',adminSecret,authPepper,mailer,now:()=>now});
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    port=server.address().port;
  };
  try{
    await start(null);
    const origin='http://127.0.0.1:'+port;
    const res=await fetch(origin+'/api/admin/invites/create',{method:'POST',headers:{
      Authorization:'Bearer '+adminSecret,'Content-Type':'application/json'
    },body:JSON.stringify({maxUses:1,expiresAt:new Date(now+600000).toISOString(),note:'',bootstrap:false})});
    assert.equal(res.status,201);
    const {inviteCode}=await res.json();
    const username='早期用户',email='unverified@example.test',password=randomBytes(18).toString('hex');
    await page.addInitScript(()=>Object.defineProperty(navigator,'locks',{value:undefined}));
    await page.goto(origin);
    await tap('#settings');await tap('#useAccount');await tap('#authRegister');
    assert.equal(await page.locator('#auth-code').count(),0);
    await fill('username',username);await fill('email',email);await fill('inviteCode',inviteCode);
    await fill('password',password);
    await tap('#authSubmit');await page.locator('#recoveryCode').waitFor();
    await tap('#authSubmit');await page.locator('#candidateName').waitFor();
    // Simulate an IDB commit abort after the synchronous localStorage writes.
    await page.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        IDBObjectStore.prototype.put=put;
        const req=put.apply(this,args);
        req.onsuccess=()=>this.transaction.abort();
        return req;
      };
    });
    await tap('#activateAccount');
    await page.locator('#authNotice').filter({hasText:/空间/}).waitFor();
    assert.ok(await page.evaluate(()=>!Object.keys(localStorage).some(k=>k.startsWith('shiyu.planner.v2.'))));
    await tap('#activateAccount');
    await page.locator('#verifyAccount').waitFor();
    await tap('#verifyAccount');await page.locator('#cloudConfigError').filter({hasText:/未开启/}).waitFor();
    await server.meridian.shutdown();
    const mailer=createMemoryMailer();
    await start(mailer);
    await tap('#verifyAccount');await tap('#authSend');
    await page.locator('#authSend').filter({hasText:/重发/}).waitFor();
    await server.meridian.drainMail();
    assert.equal(mailer.messages.at(-1)?.purpose,'verify');
    await fill('code',mailer.messages.at(-1).code);await tap('#authSubmit');
    await page.locator('.account-identity').filter({hasText:/邮箱已验证/}).waitFor();
    await tap('#logout');await tap('#confirmOK');await page.locator('#cloudToken').waitFor();
    now+=61000;
    await tap('#useAccount');await tap('#authReset');await fill('email',email);
    await tap('#authSend');
    await page.locator('#authNotice').filter({hasText:/如该邮箱可用于找回/}).waitFor();
    await server.meridian.drainMail();
    assert.equal(mailer.messages.at(-1)?.purpose,'reset');
    const newPassword=randomBytes(18).toString('hex');
    await fill('code',mailer.messages.at(-1).code);await fill('newPassword',newPassword);await tap('#authSubmit');
    await page.locator('#recoveryCode').waitFor();await tap('#authSubmit');
    await fill('identifier',email);await fill('password',newPassword);await tap('#authSubmit');
    await page.locator('#candidateName').waitFor();
    await page.evaluate(()=>{const time=Date.now();Date.now=()=>time+300001;});
    await tap('#activateAccount');await page.locator('#authNotice').filter({hasText:/过期/}).waitFor();
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('shiyu.planner.v2.active')).profileKey),null);
    await page.reload();await tap('#settings');await tap('#useAccount');
    await fill('identifier',username);await fill('password',newPassword);await tap('#authSubmit');await tap('#activateAccount');
    await page.locator('#accountName').waitFor();
    await page.evaluate(()=>{
      const fetch=window.fetch;
      window.fetch=(url,options)=>url.endsWith('/auth/logout')?Promise.reject(new TypeError()):fetch(url,options);
    });
    await tap('#logout');await tap('#confirmOK');
    await page.locator('#profileNotice').filter({hasText:/尚未确认/}).waitFor();
    await page.goto(origin);
    await tap('#settings');
    assert.ok(await page.locator('#cloudToken').isVisible());
    assert.deepEqual(errors,[]);
    console.log('PASS IDB lock fallback and abort, no-mail registration, later verification, email reset and candidate expiry');
  }finally{
    await context.close();await server?.meridian.shutdown();
    await fs.rm(dataDir,{recursive:true,force:true});
  }
}

async function run(){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'meridian-mobile-sync-'));
  const screenshots=process.env.SHIYU_TEST||dir;
  const server=await createServer({token,assetsDir,dataDir:path.join(dir,'data')});
  const streams=new Set();
  const traffic=new EventEmitter();
  server.prependListener('request',(req,res)=>{
    if(req.url==='/api/plan')res.on('finish',()=>traffic.emit('plan',req,res.statusCode));
    if(!req.url.startsWith('/api/events?ticket='))return;
    streams.add(res);
    res.on('close',()=>streams.delete(res));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const engine=process.env.SHIYU_BROWSER||'msedge';
  let browser;
  try{
    browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
    const mobile={...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,
      locale:'zh-CN',timezoneId:'Asia/Shanghai',acceptDownloads:true};
    await verificationScenarios(browser,mobile);
    await accountScenarios(browser,mobile,engine,screenshots);
    const context=await browser.newContext(mobile);
    const page=await context.newPage();
    page.setDefaultTimeout(6000);
    const requests=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/'))requests.push(request);});
    await page.clock.setFixedTime(new Date(day+'T09:00:00+08:00'));
    const $=selector=>page.locator(selector);
    const status=kind=>$('#cloudStatus[data-kind="'+kind+'"]').waitFor();
    const conflict=()=>$('#cloudConflict[open]').waitFor();
    const waitRev=rev=>page.waitForFunction(({cloudKey,rev})=>{
      return JSON.parse(localStorage.getItem(cloudKey))?.remoteRev===rev;
    },{cloudKey,rev});
    const local=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),key);
    const remote=async()=>{
      const res=await fetch(origin+'/api/plan',{headers:{Authorization:'Bearer '+token}});
      assert.equal(res.status,200);
      return {plan:await res.json(),rev:res.headers.get('ETag')};
    };
    const put=async(plan,rev=null,{raw=false}={})=>{
      const res=await fetch(origin+'/api/plan',{method:'PUT',headers:{
        Authorization:'Bearer '+token,'Content-Type':'application/json',
        ...(rev?{'If-Match':rev}:{'If-None-Match':'*'})
      },body:JSON.stringify(raw?plan:P.validate(plan))});
      assert.equal(res.status,200);
      return res.headers.get('ETag');
    };
    const edit=async(id,title)=>{
      await $('[data-edit="'+id+'"]').first().tap();
      await $('#titleField').fill(title);
    };
    const save=async()=>{
      await $('#sheetSave').tap();
      await $('#titleField').waitFor({state:'hidden'});
    };
    const watchStream=()=>page.waitForResponse(res=>isStream(res.url())&&res.ok());
    const denyPlan=code=>page.evaluate(code=>{
      const original=window.fetch;
      window.restoreFetch=()=>{window.fetch=original;};
      window.denials=0;
      window.fetch=(url,options)=>{
        if(new URL(url,location.href).pathname!=='/api/plan')return original(url,options);
        window.denials++;
        return Promise.resolve(new Response('',{status:code}));
      };
    },code);
    const expectDisconnected=async()=>{
      for(let n=0;n<60&&streams.size;n++)await page.waitForTimeout(25);
      assert.equal(streams.size,0,'Rejected plan left SSE running');
    };
    const closed=()=>page.evaluate(()=>dispatchEvent(new Event('pagehide')));
    const open=()=>page.evaluate(()=>dispatchEvent(new Event('pageshow')));
    const conditional=rev=>new Promise((resolve,reject)=>{
      const signal=AbortSignal.timeout(6000);
      const check=(req,status)=>{
        if(status!==304||req.headers['if-none-match']!==rev)return;
        traffic.off('plan',check);
        resolve();
      };
      traffic.on('plan',check);
      signal.addEventListener('abort',()=>{
        traffic.off('plan',check);
        reject(new Error('Server did not return 304 for '+rev));
      },{once:true});
    });
    const verifyFits=async(selector)=>{
      await page.waitForFunction(selector=>{
        const node=document.querySelector(selector);
        return node.getBoundingClientRect().width<=window.innerWidth;
      },selector);
      const dimensions=await $(selector).evaluate(node=>({
        w:node.getBoundingClientRect().width,v:window.innerWidth,
        content:node.scrollWidth,inner:node.clientWidth
      }));
      assert.ok(dimensions.w<=dimensions.v&&dimensions.content===dimensions.inner,
        selector+' should fit on screen: '+JSON.stringify(dimensions));
    };

    const phoneTask=task('手机事项','10'),desktopTask=task('电脑事项','11');
    const initial={...P.initial(),tasks:[phoneTask,desktopTask]};
    const rev1=await put(initial);
    await page.goto(origin);
    if(engine!=='webkit')await page.waitForFunction(()=>navigator.serviceWorker.controller);
    await $('#settings').tap();
    assert.equal(await $('#cloudServer').inputValue(),origin);
    assert.equal(await $('#cloudToken').getAttribute('type'),'password');
    await status('off');
    await $('#cloudToken').fill('ms_'+'A'.repeat(43));
    await $('#cloudEnabled').click();
    await $('#cloudConfigError').filter({hasText:/会话/}).waitFor();
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),cloudKey),null);
    await closed();
    await open();
    await page.waitForTimeout(400);
    assert.equal(requests.length,0);
    console.log('PASS sync disabled by default and same-origin address prefilled');

    const firstStream=watchStream();
    await $('#cloudToken').fill(token);
    await $('#cloudEnabled').check();
    await waitRev(rev1);
    const eventResponse=await firstStream;
    assert.equal(await eventResponse.request().headerValue('authorization'),null);
    assert.ok(!eventResponse.url().includes(token));
    assert.equal(eventResponse.fromServiceWorker(),false);
    await status('ready');
    await fs.mkdir(screenshots,{recursive:true});
    await verifyFits('.cloud-settings');
    await page.screenshot({path:path.join(screenshots,'meridian-cloud-settings-'+engine+'.png')});
    await page.setViewportSize({width:320,height:650});
    await verifyFits('.cloud-settings');
    await page.setViewportSize(mobile.viewport);
    const beforeImport=await local();
    const newerBackup={...beforeImport,tasks:beforeImport.tasks.map(t=>({...t,futureField:1}))};
    await $('#importFile').setInputFiles({name:'newer.json',mimeType:'application/json',
      buffer:Buffer.from('\uFEFF'+JSON.stringify(newerBackup))});
    await $('#toast').filter({hasText:/请更新 Meridian/}).waitFor();
    assert.ok(await $('#prompt').isHidden());
    assert.deepEqual(await local(),beforeImport);
    assert.equal((await remote()).rev,rev1);
    console.log('PASS unknown v1 backup field prevents replacement while sync is enabled');
    await $('#sheetCancel').tap();
    await page.getByText(phoneTask.title,{exact:true}).first().waitFor();
    console.log('PASS authenticated first sync and ticket SSE without credentials in the URL');

    // Rotate credentials only on the plan endpoint while the original SSE is live.
    for(const code of [401,403]){
      assert.equal(streams.size,1);
      await denyPlan(code);
      await page.evaluate(()=>Mobile.sync.retry());
      await page.waitForFunction(()=>Mobile.sync.status.kind==='error');
      await expectDisconnected();
      await open();
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(()=>window.denials),1);
      assert.equal(streams.size,0);
      const recovered=watchStream();
      await page.evaluate(()=>{window.restoreFetch();Mobile.sync.retry();});
      await recovered;
      await page.waitForFunction(()=>Mobile.sync.status.kind==='ready');
    }
    console.log('PASS active SSE stops after plan 401/403, stays stopped on pageshow and resumes on retry');

    const newTask=task('电脑新增日程','12');
    const marker={...P.blankMarker(day+'T12:45'),title:'电脑新增时间点'};
    const ssePull=page.waitForResponse(res=>planPath(res.url())&&res.status()===200);
    let rev2=await put({...initial,tasks:[...initial.tasks,newTask],markers:[marker]},rev1);
    assert.equal((await ssePull).fromServiceWorker(),false);
    await page.getByText(newTask.title,{exact:true}).first().waitFor({timeout:1200});
    await page.getByText(marker.title,{exact:true}).first().waitFor();
    await waitRev(rev2);
    if(engine!=='webkit'){
      const cached=await page.evaluate(async()=>{
        const keys=await caches.keys();
        return (await Promise.all(keys.map(async key=>(await (await caches.open(key)).keys()).map(req=>req.url)))).flat();
      });
      assert.ok(cached.length>0&&cached.every(url=>!new URL(url).pathname.startsWith('/api/')));
    }
    console.log('PASS foreground SSE pulls task and marker with API outside the service worker cache');

    assert.equal(streams.size,1);
    const close=once([...streams][0],'close');
    await closed();
    await close;
    const restart=watchStream();
    const unchanged=conditional(rev2);
    await open();
    await unchanged;
    await restart;
    const reconnect=watchStream();
    for(const stream of streams)stream.destroy();
    await reconnect;
    console.log('PASS pagehide closes SSE, pageshow checks ETag, and a broken stream reconnects');

    const visibility=hidden=>page.evaluate(hidden=>{
      if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});
      else delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },hidden);
    // Simulate a WebKit request whose promise stays frozen after pagehide.
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>{
        if(new URL(url,location.href).pathname!=='/api/plan')return original(url,options);
        window.fetch=original;
        window.frozenSignal=options.signal;
        return new Promise(()=>{});
      };
      Mobile.sync.retry();
    });
    await page.waitForFunction(()=>window.frozenSignal);
    const hiddenStreamClosed=once([...streams][0],'close');
    await closed();
    await visibility(true);
    await hiddenStreamClosed;
    assert.equal(await page.evaluate(()=>window.frozenSignal.aborted),true);
    const background=await remote();
    rev2=await put({...background.plan,markers:[...background.plan.markers,
      {...P.blankMarker(day+'T15:00'),title:'后台新增时间点'}]},background.rev);
    assert.equal(await page.getByText('后台新增时间点',{exact:true}).count(),0);
    const visibleStream=watchStream();
    await visibility(false);
    await visibleStream;
    await waitRev(rev2);
    await page.getByText('后台新增时间点',{exact:true}).first().waitFor();
    console.log('PASS pagehide aborts a frozen request and visibility alone restores sync and SSE');

    await $('[data-edit="'+phoneTask.id+'"]').first().tap();
    const firstUpdate=page.waitForResponse(res=>planPath(res.url())&&res.status()===200);
    const beforePair=await remote();
    const interim=replaceTitle(beforePair.plan,desktopTask.id,'连存第一版');
    const firstRev=await put(interim,rev2);
    await firstUpdate;
    await page.waitForFunction(()=>Mobile.sync.status.kind==='pending');
    rev2=await put(replaceTitle(interim,desktopTask.id,'连存第二版'),firstRev);
    await page.waitForTimeout(350);
    assert.equal(await $('#titleField').inputValue(),phoneTask.title);
    await $('#sheetCancel').tap();
    await waitRev(rev2);
    await page.getByText('连存第二版',{exact:true}).first().waitFor();
    console.log('PASS second SSE revision queued while first result waits for editor dismissal');

    // Delay returning the first GET until the second SSE debounce fires.
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=async(url,options)=>{
        if(new URL(url,location.href).pathname!=='/api/plan')return original(url,options);
        window.fetch=original;
        const response=await original(url,options);
        await new Promise(resolve=>{window.releasePull=resolve;});
        return response;
      };
    });
    const slow=await remote();
    const editA=replaceTitle(slow.plan,desktopTask.id,'请求中第一版');
    const revA=await put(editA,slow.rev);
    await page.waitForFunction(()=>!!window.releasePull);
    rev2=await put(replaceTitle(editA,desktopTask.id,'请求中第二版'),revA);
    await page.waitForTimeout(350);
    await page.evaluate(()=>window.releasePull());
    await waitRev(rev2);
    await page.getByText('请求中第二版',{exact:true}).first().waitFor();
    console.log('PASS second SSE revision queued while the first GET is in flight');

    await context.setOffline(true);
    await edit(phoneTask.id,'手机离线修改');
    await save();
    assert.equal((await local()).tasks.find(t=>t.id===phoneTask.id).title,'手机离线修改');
    await $('#settings').tap();
    await status('offline');
    await $('#sheetCancel').tap();
    const beforeMerge=await remote();
    const desktopRev=await put(replaceTitle(beforeMerge.plan,desktopTask.id,'电脑并行修改'),beforeMerge.rev);
    if(engine!=='webkit')await page.reload();
    const stalePut=page.waitForResponse(res=>planPath(res.url())&&res.request().method()==='PUT'&&res.status()===409);
    const mergedPut=page.waitForResponse(res=>planPath(res.url())&&res.request().method()==='PUT'&&res.status()===200);
    const firstAfterOffline=page.waitForRequest(req=>planPath(req.url()));
    await context.setOffline(false);
    assert.equal((await firstAfterOffline).method(),'PUT');
    assert.equal(await (await stalePut).request().headerValue('if-match'),rev2);
    assert.equal(await (await mergedPut).request().headerValue('if-match'),desktopRev);
    await page.getByText('电脑并行修改',{exact:true}).first().waitFor();
    const merged=await remote();
    await waitRev(merged.rev);
    assert.equal(merged.plan.tasks.find(t=>t.id===phoneTask.id).title,'手机离线修改');
    console.log('PASS offline edits merge against a concurrent remote edit after 409'+(engine==='webkit'?'':' and survive offline reload'));

    await edit(phoneTask.id,'手机冲突草稿');
    const draftPull=page.waitForResponse(res=>planPath(res.url())&&res.status()===200);
    const conflictRev=await put(replaceTitle(merged.plan,phoneTask.id,'电脑冲突修改'),merged.rev);
    await draftPull;
    assert.equal(await $('#titleField').inputValue(),'手机冲突草稿');
    assert.equal(await $('#cloudConflict').evaluate(dialog=>dialog.open),false);
    await save();
    await conflict();
    assert.equal((await local()).tasks.find(t=>t.id===phoneTask.id).title,'手机冲突草稿');
    await verifyFits('#cloudConflict');
    await page.screenshot({path:path.join(screenshots,'meridian-cloud-conflict-'+engine+'.png')});
    await page.setViewportSize({width:320,height:650});
    await verifyFits('#cloudConflict');
    await page.setViewportSize(mobile.viewport);
    for(const button of ['#cloudKeepLocal','#cloudUseRemote','#cloudExport'])
      assert.ok(await $(button).isEnabled());
    const download=page.waitForEvent('download');
    await $('#cloudExport').tap();
    const backup=await fs.readFile(await (await download).path(),'utf8');
    assert.ok(!backup.includes(token)&&!backup.includes(origin));
    assert.ok(!Object.hasOwn(JSON.parse(backup),'serverUrl')&&!Object.hasOwn(JSON.parse(backup),'token'));
    assert.equal(JSON.parse(backup).tasks.find(t=>t.id===phoneTask.id).title,'手机冲突草稿');
    assert.equal((await remote()).rev,conflictRev);
    assert.equal(streams.size,1);
    await denyPlan(403);
    await $('#cloudKeepLocal').tap();
    await $('#cloudConflictError').filter({hasText:/密钥/}).waitFor();
    await expectDisconnected();
    assert.equal((await remote()).rev,conflictRev);
    await page.evaluate(()=>window.restoreFetch());
    const resolvedStream=watchStream();
    await $('#cloudUseRemote').tap();
    await $('#cloudConflict[open]').waitFor({state:'hidden'});
    await resolvedStream;
    await waitRev(conflictRev);
    assert.equal((await local()).tasks.find(t=>t.id===phoneTask.id).title,'电脑冲突修改');
    console.log('PASS editor draft survives SSE conflict; export excludes credentials; adopting remote works');

    // A second browser has an existing, unrelated local plan on first bind.
    const second=await browser.newContext(mobile);
    const newcomer=await second.newPage();
    const newcomerPlan=P.validate({...P.initial(),tasks:[task('另一台手机原有事项','14')]});
    newcomer.on('pageerror',error=>errors.push(error.message));
    await newcomer.addInitScript(({key,plan})=>localStorage.setItem(key,JSON.stringify(plan)),{key,plan:newcomerPlan});
    await newcomer.goto(origin);
    await newcomer.locator('#settings').tap();
    await newcomer.locator('#cloudToken').fill(token);
    await newcomer.locator('#cloudEnabled').check();
    await newcomer.locator('#cloudConflict[open]').waitFor();
    const changedRev=await put(replaceTitle((await remote()).plan,phoneTask.id,'等待确认期间电脑又改动'),conflictRev);
    await newcomer.locator('#cloudKeepLocal').tap();
    await newcomer.getByText('云端日程在处理期间有更新，请重新选择。').waitFor();
    assert.equal((await remote()).rev,changedRev);
    await newcomer.locator('#cloudKeepLocal').tap();
    await newcomer.locator('#cloudConflict[open]').waitFor({state:'hidden'});
    assert.deepEqual((await remote()).plan,newcomerPlan);
    await second.close();
    console.log('PASS first-bind divergence protects local data and overwrite requires the exact confirmed revision');

    await $('#settings').tap();
    await status('ready');
    for(const code of [401,403]){
      await closed();
      await page.evaluate(code=>{
        const original=window.fetch;
        window.restoreFetch=()=>{window.fetch=original;};
        window.denials=0;
        window.fetch=(url,options)=>{
          const parsed=new URL(url,location.href);
          if(parsed.pathname==='/api/events'&&parsed.searchParams.has('ticket')===(code===403)){
            window.denials++;
            return Promise.resolve(new Response('',{status:code}));
          }
          return original(url,options);
        };
      },code);
      await open();
      await status('error');
      await closed();
      await open();
      await page.waitForTimeout(1250);
      assert.equal(await page.evaluate(()=>window.denials),1);
      await page.evaluate(()=>window.restoreFetch());
      const recovered=watchStream();
      await $('#cloudNow').tap();
      await recovered;
      await status('ready');
    }
    await $('#sheetCancel').tap();
    console.log('PASS ticket 401 and stream 403 stop reconnects until manual retry');

    const lastGood=await remote();
    await waitRev(lastGood.rev);
    const future={...lastGood.plan,version:2,futureField:'must survive'};
    const incompatibleRev=await put(future,lastGood.rev,{raw:true});
    await conflict();
    await page.getByText(/此版本无法读取/).waitFor();
    await $('#cloudUseRemote').tap();
    await page.getByText('请更新 Meridian 后再采用这份云端日程。').waitFor();
    assert.deepEqual(await remote(),{plan:future,rev:incompatibleRev});
    assert.deepEqual(await local(),lastGood.plan);
    await $('#cloudLater').tap();
    await $('#settings').tap();
    await status('conflict');
    await $('#cloudToken').fill(token+'-changed');
    await $('#cloudNow').waitFor();
    assert.ok(await $('#cloudNow').isEnabled());
    await $('#cloudToken').fill(token);
    await $('#cloudReview').tap();
    await conflict();
    console.log('PASS incompatible remote snapshot is protected and a dismissed conflict can be reopened');
    await $('#cloudLater').tap();
    await $('#cloudEnabled').uncheck();
    await status('off');
    const disabledCount=requests.length;
    await closed();
    await open();
    await page.waitForTimeout(400);
    assert.equal(requests.length,disabledCount);
    console.log('PASS disabling sync closes the connection and subsequent foregrounding makes no API requests');
    assert.deepEqual(errors,[]);
    console.log('Screenshots at '+screenshots);
  }finally{
    await browser?.close();
    server.close();
    server.closeAllConnections();
    await fs.rm(path.join(dir,'data'),{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
