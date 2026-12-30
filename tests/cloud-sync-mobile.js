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
// Check the committed bytes independently of the app's in-memory state.
async function diskSnapshot(k){
  const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open('meridian-auth-v2',2);
    request.onupgradeneeded=()=>{
      if(!request.result.objectStoreNames.contains('sessions'))request.result.createObjectStore('sessions',{keyPath:'profileKey'});
      request.result.createObjectStore('copies');
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
  try{
    const store=db.transaction('copies').objectStore('copies');
    const [parked,previous,base]=await Promise.all([k,k+'.previous',k+'.cloud'].map(name=>new Promise((resolve,reject)=>{
      const request=store.get(name);
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    })));
    const settings=JSON.parse(localStorage.getItem(k+'.cloud'));
    if(settings?.baseRef){
      if(settings.baseRef!==base?.baseRef||settings.syncBase!==null)throw Error('Mismatched sync base');
      delete settings.baseRef;
      settings.syncBase=JSON.parse(base.text);
    }else if(base)throw Error('Leaked baseline');
    const plan=localStorage.getItem(k);
    if(parked!==undefined&&(plan!==null||previous!==undefined||base))throw Error('Leaked inactive profile data');
    return [plan??parked??null,localStorage.getItem(k+'.previous')??previous??null,settings&&JSON.stringify(settings)];
  }finally{db.close();}
}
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
// Hold a real read/write lock or a completed HTTP response at an exact
// boundary. Neither helper needs to inspect bearer tokens or recovery codes.
const holdProfileLock=page=>page.evaluate(()=>new Promise(ready=>{
  navigator.locks.request('meridian-profiles-v2',()=>new Promise(release=>{
    window.releaseProfileLock=release;
    ready();
  }));
}));
const holdResponse=(page,path)=>page.evaluate(path=>{
  const original=window.fetch;
  window.fetch=async(url,options)=>{
    if(new URL(url).pathname!==path)return original(url,options);
    window.fetch=original;
    const response=await original(url,options);
    await new Promise(release=>window.deliver=()=>{delete window.deliver;release();});
    return response;
  };
},path);
const sessionRows=page=>page.evaluate(async()=>{
  const req=indexedDB.open('meridian-auth-v2');
  const db=await new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=reject;});
  const query=db.transaction('sessions').objectStore('sessions').getAll();
  const values=await new Promise((resolve,reject)=>{query.onsuccess=()=>resolve(query.result);query.onerror=reject;});
  db.close();
  return values.map(x=>({keys:Object.keys(x).sort(),valid:/^ms_[\w-]{43}$/.test(x.token),
    origin:x.serverUrl===location.origin,id:x.profileKey}));
});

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
  const read=async k=>{
    const name=k.replace(/\.(previous|cloud)$/,'');
    return (await page.evaluate(diskSnapshot,name))[k===name?0:k.endsWith('.cloud')?2:1];
  };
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
  const sessions=()=>sessionRows(page);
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
  // The offline root and its copy in B would exceed WebKit's LS quota together.
  const fixtures=require('../scripts/perf/profiles.cjs');
  const offline=fixtures.grow({...P.initial(),tasks:[task('仅在离线根','08')],
    memos:fixtures.profile('1-year').memos},1700000,0,true);
  assert.ok(P.serialize(offline).length>1310720);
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
    assert.equal(await $('#auth-password').getAttribute('placeholder'),null);
    await tap('#authRegister');
    assert.match(await $('#auth-password').getAttribute('placeholder'),/至少 8 位字符/);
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
    const code=mailer.messages[0].code;
    assert.equal(await $('#auth-code').getAttribute('inputmode'),'numeric');
    const wrong=code==='000123'?'000124':'000123';
    const checkError=async(pattern,expectedCode,expectedPassword)=>{
      await tap('#authSubmit');
      await $('#authNotice[role=alert]').filter({hasText:pattern}).waitFor();
      assert.ok(await $('#authNotice').evaluate(el=>{
        const r=el.getBoundingClientRect(),panel=document.querySelector('#sheetBody').getBoundingClientRect();
        return document.activeElement===el&&r.top>=panel.top-1&&r.bottom<=panel.bottom+1&&
          el.nextElementSibling.id==='authSubmit'&&document.querySelector('#authSend').disabled;
      }));
      for(const [field,value] of Object.entries({username,email,inviteCode:invite,code:expectedCode,password:expectedPassword}))
        assert.ok(await $('#auth-'+field).inputValue()===value,field+' was cleared');
    };
    await fill('code','001');
    const short='🌊'.repeat(7);
    await fill('password',short);
    await checkError(/6 位数字/,'001',short);
    await fill('code',wrong);
    await checkError(/新密码.*8/,wrong,short);
    assert.ok(!calls.includes('POST /api/auth/register'));
    await fill('password',password);
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>{
        if(!url.endsWith('/api/auth/register'))return original(url,options);
        window.fetch=original;
        return Promise.reject(new TypeError());
      };
    });
    await checkError(/无法确认注册结果/,wrong,password);
    await page.setViewportSize(mobile.viewport);
    assert.ok(await $('#auth-code').evaluate(el=>el.value.startsWith('000')));
    await checkError(/验证码有误/,wrong,password);
    await fill('code',code);await tap('#authSubmit');
    await $('#recoveryCode').waitFor();
    assert.equal(await $('#sheetForm').evaluate(form=>form.noValidate),false);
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

    // A direct checkbox has no sheet close event to drain a pending GET.
    await holdResponse(page,'/api/plan');
    await push('勾选期间的远端修改',phone.id);
    await page.waitForFunction(()=>!!window.deliver);
    await holdProfileLock(page);
    await tap('[data-check="'+desk.id+'"]');
    await page.waitForFunction(()=>Mobile.busy);
    await page.evaluate(()=>window.deliver());
    await page.waitForFunction(()=>Mobile.busy&&Mobile.sync.status.kind==='pending');
    await page.evaluate(()=>window.releaseProfileLock());
    await seen('勾选期间的远端修改');await ready();
    snapshot=await remote(a.token).sync();
    assert.equal(snapshot.plan.tasks.find(t=>t.id===desk.id).done,true);
    assert.deepEqual(snapshot.plan,await data());
    await push('勾选后继续同步');
    await seen('勾选后继续同步');await ready();
    console.log('PASS checkbox save drains a concurrent GET, uploads the check and keeps receiving WS updates');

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
    assert.deepEqual(JSON.parse(backup),P.wire(await data()));
    await tap('#cloudLater');
    await settings();
    await tap('#logout');await tap('#confirmOK');
    await $('#cloudConfigError').filter({hasText:/冲突/}).waitFor();
    await tap('#cloudReview');await tap('#cloudUseRemote');
    await seen('另一设备的修改');await ready();
    const copy=await read(aKey);
    const checkRevoked=async()=>{
      await disconnected();
      await status('error');
      assert.equal(JSON.parse(await read(aKey+'.cloud')).needsLogin,true);
      assert.deepEqual(await sessions(),[]);
      const requests=calls.length;
      assert.equal(await page.evaluate(()=>Mobile.sync.request('me').catch(e=>e.code)),'missing_token');
      await page.evaluate(()=>dispatchEvent(new Event('pageshow')));
      await page.waitForTimeout(1200);
      assert.equal(calls.length,requests);
      await page.reload();await settings();
      await status('error');
      assert.equal((await active()).profileKey,aID);
      assert.equal(await read(aKey),copy);
      assert.equal(await page.evaluate(()=>Mobile.sync.settings.needsLogin),true);
      assert.equal(await $('#cloudEnabled').isEnabled(),false);
      assert.deepEqual(await sessions(),[]);
      await page.waitForTimeout(1200);
      assert.equal(calls.length,requests);
    };
    // Server invalidates the connected session, not just a mocked ticket request.
    await createAuthClient({baseUrl:origin,token:a.token}).logoutAll();
    await page.waitForFunction(()=>Mobile.sync.settings.needsLogin);
    assert.ok(await page.evaluate(()=>closes.includes(4401)));
    await checkRevoked();
    await login(email,password);
    assert.equal(await $('#copyOffline').count(),0);
    await activate(username);
    assert.equal(await read(aKey),copy);
    assert.notEqual((await active()).profileEpoch,initial.profileEpoch);
    assert.equal((await sessions())[0]?.id,aID);
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>url.endsWith('/api/plan')?
        Promise.resolve(new Response('{"error":"unauthorized"}',{status:401})):original(url,options);
    });
    await $('#cloudEnabled').check();
    await page.waitForFunction(()=>Mobile.sync.settings.needsLogin);
    await checkRevoked();
    console.log('PASS account pause/resume, 429 recovery, conflict, WS 4401 and HTTP 401 clear IDB and stay offline after reload');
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
    await other.locator('#confirmBody').filter({hasText:/1 件事项.*另一个账号.*摘要/}).waitFor();
    await other.locator('#confirmCancel').tap();
    assert.equal((await active()).profileKey,aID);
    await other.locator('#copyOffline').tap();
    await other.locator('#confirmOK').tap();
    await other.locator('#accountName').filter({hasText:b.user.username}).waitFor();
    assert.equal(await other.locator('#cloudEnabled').isChecked(),false);
    const bID=(await active()).profileKey;
    assert.notEqual(bID,aID);
    assert.equal(await read('shiyu.planner.v2.'+bID),P.serialize(offline));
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
    assert.match(await $('#auth-newPassword').getAttribute('placeholder'),/至少 8 位字符/);
    const replacement=randomBytes(20).toString('hex');
    await fill('identifier',email);await fill('recoveryCode',recovery);await fill('newPassword',replacement);
    await tap('#authSubmit');await $('#recoveryCode').waitFor();
    assert.ok((await $('#recoveryCode').textContent())!==recovery);
    await tap('#authSubmit');
    await fill('identifier',username);await fill('password',replacement);await tap('#authSubmit');
    await activate(username);
    assert.equal(await read(aKey),copy);
    await tap('#changePassword');
    assert.match(await $('#auth-newPassword').getAttribute('placeholder'),/至少 8 位字符/);
    assert.equal(await $('#auth-currentPassword').getAttribute('placeholder'),null);
    await fill('currentPassword',replacement);await fill('newPassword',password);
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
    assert.match(await page.locator('#auth-newPassword').getAttribute('placeholder'),/至少 8 位字符/);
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
    await page.locator('#profileNotice').filter({hasText:/本机已退出，远端注销未确认/}).waitFor();
    await page.goto(origin);
    await tap('#settings');
    assert.ok(await page.locator('#cloudToken').isVisible());
    console.log('PASS IDB lock fallback and abort, no-mail registration, later verification, email reset and candidate expiry');

    const other=await createAuthClient({baseUrl:origin}).login({identifier:email,password:newPassword});
    const remote=createClient({baseUrl:origin,token:other.token});
    assert.ok((await remote.sync({local:{...P.initial(),tasks:[task('云端原件','09')]}})).ok);
    const draft=P.validate({...P.initial(),tasks:[task('保留在账号下的冲突稿','10')]});
    for(const code of [4401,4403]){
      await tap('#useAccount');
      await fill('identifier',email);await fill('password',newPassword);
      await tap('#authSubmit');await tap('#activateAccount');await page.locator('#accountName').waitFor();
      if(code===4401)assert.ok(await page.evaluate(plan=>Mobile.change(plan),draft));
      else assert.deepEqual(await page.evaluate(()=>Mobile.data),draft);
      const accountId=await page.evaluate(()=>MobileProfiles.id);
      await page.evaluate(()=>{
        const Socket=WebSocket;
        window.WebSocket=class extends Socket{
          constructor(...args){super(...args);this.addEventListener('close',e=>window.closedWith=e.code);}
        };
      });
      await page.locator('#cloudEnabled').check();
      await page.locator('#cloudConflict[open]').waitFor();
      await until(()=>server.meridian.socketCount()===1,'missing socket during conflict');
      if(code===4401)await createAuthClient({baseUrl:origin,token:other.token}).logoutAll();
      else{
        const disabled=await fetch(origin+'/api/admin/users/disable',{method:'POST',headers:{
          Authorization:'Bearer '+adminSecret,'Content-Type':'application/json'
        },body:JSON.stringify({id:other.user.id})});
        assert.equal(disabled.status,200);
      }
      await page.waitForFunction(code=>window.closedWith===code&&Mobile.sync.settings.needsLogin,code);
      const snapshot=()=>page.evaluate(diskSnapshot,'shiyu.planner.v2.'+accountId);
      const before=await snapshot();
      assert.equal(JSON.parse(before[2]).conflict.code,'Conflict');
      await tap('#logout');await tap('#confirmOK');
      await page.locator('#confirmBody').filter({hasText:/冲突副本.*原账号/}).waitFor();
      await tap('#confirmCancel');
      assert.deepEqual(await sessionRows(page),[]);
      assert.equal(await page.evaluate(()=>MobileProfiles.current()),true);
      await tap('#logout');await tap('#confirmOK');await tap('#confirmOK');
      await page.locator('#cloudToken').waitFor();
      assert.deepEqual(await sessionRows(page),[]);
      assert.equal(await page.evaluate(()=>MobileProfiles.id),null);
      const after=await snapshot();
      assert.equal(after[0],before[0]);assert.equal(after[1],null);
      assert.deepEqual(JSON.parse(after[2]).conflict,JSON.parse(before[2]).conflict);
      assert.equal(JSON.parse(after[2]).syncBase,null);
      assert.deepEqual(JSON.parse(before[0]),P.wire(draft));
      console.log('PASS WS '+code+' with unresolved conflict requires two confirmations and preserves the account copy');
    }
    assert.deepEqual(errors,[]);
  }finally{
    await context.close();await server?.meridian.shutdown();
    await fs.rm(dataDir,{recursive:true,force:true});
  }
}

async function accountRaces(browser,mobile){
  const f=await startAuthFixture({assetsDir,emailVerification:false});
  const {origin,server}=f;
  const context=await browser.newContext({...mobile,reducedMotion:'reduce'});
  context.setDefaultTimeout(8000);
  const errors=[],requests=[],revocations=[];
  context.on('page',p=>p.on('pageerror',()=>errors.push('page error')));
  context.on('request',r=>{
    const path=new URL(r.url()).pathname;
    if(path==='/api/plan'||path==='/api/ws-ticket')requests.push(path);
    if(path.startsWith('/api/auth/logout'))revocations.push(path);
  });
  const page=await context.newPage(),$=s=>page.locator(s);
  const tap=s=>$(s).tap(),fill=(name,value)=>$('#auth-'+name).fill(value);
  const username='RaceAccount',email='race@example.test',password=randomBytes(18).toString('hex');
  const active=()=>page.evaluate(()=>JSON.parse(localStorage.getItem(MobileProfiles.pointer)));
  const openLogin=async()=>{
    if(!await $('#useAccount').isVisible())await tap('#settings');
    await tap('#useAccount');await $('#auth-identifier').waitFor();
  };
  const login=async()=>{
    await openLogin();
    await fill('identifier',email);await fill('password',password);
    await tap('#authSubmit');await tap('#activateAccount');await $('#accountName').waitFor();
    await $('#cloudEnabled').check();
    await $('#cloudStatus[data-kind=ready]').waitFor();
    await until(()=>server.meridian.socketCount()===1,'missing socket before sign-out');
  };
  const detached=async()=>{
    assert.equal((await active())?.profileKey??null,null);
    assert.deepEqual(await sessionRows(page),[]);
  };
  try{
    const peer=await context.newPage();
    await peer.goto(origin);await page.goto(origin);
    // Prepare the auth store through the app before checking that it stays empty.
    await peer.evaluate(()=>MobileProfiles.run(()=>{}));
    let recovery,offline;
    for(const action of ['register','reset-password']){
      await openLogin();
      if(action==='register'){
        await tap('#authRegister');await fill('username',username);await fill('email',email);
        await fill('inviteCode',await f.invite());await fill('password',randomBytes(18).toString('hex'));
      }else{
        await tap('#authReset');await fill('identifier',email);
        await fill('recoveryCode',recovery);await fill('newPassword',password);
      }
      await holdResponse(page,'/api/auth/'+action);
      await tap('#authSubmit');await page.waitForFunction(()=>!!window.deliver);
      offline=P.validate({...P.initial(),tasks:[task('另一窗口在 '+action+' 期间保存','09')]});
      assert.ok(await peer.evaluate(plan=>Mobile.change(plan),offline));
      await page.waitForFunction(()=>Mobile.sync.status.text.includes('另一窗口'));
      await page.evaluate(()=>window.deliver());
      await $('#recoveryCode').waitFor();
      const code=await $('#recoveryCode').textContent();
      assert.ok(/^mr_[\w-]{32}$/.test(code)&&code!==recovery);
      recovery=code;
      await page.keyboard.press('Escape');
      assert.ok(await $('#recoveryCode').isVisible());
      assert.ok(await $('#sheetCancel').isDisabled());
      await tap('#authSubmit');
      await $('#authNotice').filter({hasText:/刷新.*登录/}).waitFor();
      assert.equal(await $('#activateAccount,#recoveryCode').count(),0);
      assert.ok(await page.evaluate(code=>![document.body.textContent,JSON.stringify(localStorage),
        JSON.stringify(sessionStorage)].some(s=>s.includes(code)),code));
      assert.equal(await page.evaluate(()=>Mobile.sync.activateAccount(false).catch(e=>e.code)),'candidate_expired');
      await detached();
      await page.reload();
      assert.deepEqual(await page.evaluate(()=>Mobile.data),offline);
      console.log('PASS '+action+' retains the one-time code across a cross-tab change and rejects stale activation');
    }
    await peer.close();
    let copy;
    for(const action of ['logout','logoutAll']){
      await login();
      if(copy)assert.deepEqual(await page.evaluate(()=>Mobile.data),copy);
      const accountKey=await page.evaluate(()=>MobileProfiles.key);
      await context.setOffline(true);
      await $('#cloudStatus[data-kind=offline]').waitFor();
      copy=P.validate({...P.initial(),tasks:[task('本机待上传 '+action,'10')]});
      assert.ok(await page.evaluate(plan=>Mobile.change(plan),copy));
      const before=requests.length;
      await tap('#'+action);await tap('#confirmOK');
      await $('#profileNotice').filter({hasText:/本机已退出，远端注销未确认/}).waitFor();
      await detached();
      const [plan,,config]=await page.evaluate(diskSnapshot,accountKey);
      const saved=[JSON.parse(plan),JSON.parse(config)];
      assert.deepEqual(saved[0],P.wire(copy));assert.equal(saved[1].enabled,false);assert.equal(saved[1].dirty,true);
      await context.setOffline(false);
      await $('#cloudToken').waitFor();
      assert.deepEqual(await page.evaluate(()=>Mobile.data),offline);
      await page.reload();
      await page.waitForTimeout(350);
      assert.equal(requests.length,before);
      console.log('PASS offline '+action+' clears IDB and pointer, warns, preserves draft and stays signed out after reconnect');
    }

    await login();
    assert.deepEqual(await page.evaluate(()=>Mobile.data),copy);
    // Fail the IDB commit after pointer publication. The previous account,
    // its enabled flag and session must roll back before any revocation POST.
    const prior=await active(),attempts=revocations.length;
    await page.evaluate(()=>{
      const remove=IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete=function(...args){
        IDBObjectStore.prototype.delete=remove;
        const request=remove.apply(this,args);
        request.onsuccess=()=>this.transaction.abort();
        return request;
      };
    });
    await tap('#logout');await tap('#confirmOK');
    await $('#cloudConfigError').filter({hasText:/空间/}).waitFor();
    assert.deepEqual(await active(),prior);
    assert.equal((await sessionRows(page))[0].id,prior.profileKey);
    assert.ok(await page.evaluate(()=>Mobile.sync.settings.enabled&&Mobile.sync.currentOnDisk()));
    assert.equal(revocations.length,attempts);
    console.log('PASS failed sign-out transaction restores the pointer and credentials without remote revocation');

    const second=await context.newPage();
    await second.goto(origin);
    await second.waitForFunction(()=>Mobile.sync.status.kind==='ready');
    await holdResponse(page,'/api/auth/logout-all');
    await tap('#logoutAll');await tap('#confirmOK');
    await page.waitForFunction(()=>!!window.deliver);
    // The server response is still blocked. The pointer and IDB entry must
    // already be gone, and the other window must not write the old profile.
    await detached();
    await second.waitForFunction(()=>Mobile.sync.status.text.includes('另一窗口'));
    assert.equal(await second.evaluate(()=>Mobile.change(Planner.initial())),false);
    await page.evaluate(()=>window.deliver());
    await $('#profileNotice').filter({hasText:/已退出全部设备/}).waitFor();
    await second.close();

    // Reverse the ordering. The other window receives the real 4401 and
    // publishes needsLogin while this window has its logout prompt open.
    await login();await tap('#logout');
    await page.evaluate(()=>dispatchEvent(new Event('pagehide')));
    await until(()=>server.meridian.socketCount()===0,'old socket still closing');
    const listener=await context.newPage();
    await listener.goto(origin);
    await listener.waitForFunction(()=>Mobile.sync.status.kind==='ready');
    await until(()=>server.meridian.socketCount()===1,'missing second-window socket');
    const session=await createAuthClient({baseUrl:origin}).login({identifier:email,password});
    await createAuthClient({baseUrl:origin,token:session.token}).logoutAll();
    await listener.waitForFunction(()=>Mobile.sync.settings.needsLogin);
    await page.waitForFunction(()=>Mobile.sync.settings.needsLogin);
    assert.deepEqual(await sessionRows(page),[]);
    const beforeConfirm=revocations.length;
    await tap('#confirmOK');await $('#cloudToken').waitFor();
    assert.equal(revocations.length,beforeConfirm);
    await detached();
    assert.deepEqual(await page.evaluate(()=>Mobile.data),offline);
    console.log('PASS two-window sign-out commits before the response and handles a peer publishing 4401 first');
    await listener.close();
    await login();
    const change=probe=>page.evaluate(async probe=>{
      const original=window.fetch;
      if(probe)window.fetch=(url,options)=>url.endsWith('/api/auth/change-password')?
        Promise.resolve(Response.json({error:probe.error},{status:probe.status})):original(url,options);
      try{
        await Mobile.sync.request('changePassword',{currentPassword:'incorrect',newPassword:'unused new password'});
      }catch(e){return [e.httpStatus,e.code,Mobile.sync.settings.needsLogin];}
      finally{window.fetch=original;}
    },probe);
    assert.deepEqual(await change(null),[401,'invalid_credentials',false]);
    for(const [status,error] of [[403,'invalid_credentials'],[401,'unavailable']]){
      await until(()=>server.meridian.socketCount()===1,'missing socket before password probe');
      assert.deepEqual(await change({status,error}),[status,'invalid_response',true]);
      assert.deepEqual(await sessionRows(page),[]);
      await until(()=>server.meridian.socketCount()===0,'authorization rejection left a socket open');
      const stopped=requests.length;
      await page.reload();
      await page.waitForFunction(()=>Mobile.sync.settings.needsLogin);
      assert.equal(requests.length,stopped);
      assert.deepEqual(await page.evaluate(()=>Mobile.data),copy);
      if(status===403)await login();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS only a real wrong-password response preserves login. Mismatched 401/403 stop sync across reload');
  }finally{await context.close();await f.close();}
}

async function legacyRaces(browser,mobile,origin){
  const context=await browser.newContext({...mobile,reducedMotion:'reduce'});
  context.setDefaultTimeout(8000);
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',()=>errors.push('page error'));
  const $=selector=>page.locator(selector);
  const config=async()=>JSON.parse((await page.evaluate(diskSnapshot,key))[2]);
  const target='https://second.example.test';
  const planA=P.validate({...P.initial(),tasks:[task('旧来源 A','10')]}),
    planB=P.validate({...P.initial(),tasks:[task('新来源 B','11')]});
  try{
    await page.goto(origin);
    await page.evaluate(({target,planA,planB})=>{
      const original=window.fetch;
      window.calls=[];
      window.fetch=async(url,options)=>{
        const {origin,pathname}=new URL(url);
        if(!pathname.startsWith('/api/'))return original(url,options);
        const b=origin===target;
        calls.push({origin,pathname,method:options.method||'GET',
          credentialOK:options.headers.Authorization==='Bearer '+(b?'key-b':'key-a')});
        if(pathname!=='/api/plan')return new Response('',{status:503,headers:{'Retry-After':'60'}});
        if(!window.changing)return new Response('',{status:404});
        if(b)await new Promise(resolve=>window.finishB=resolve);
        return new Response(JSON.stringify(b?planB:planA),{headers:{ETag:b?'"rev-B"':'"rev-A"'}});
      };
    },{target,planA,planB});
    await $('#settings').tap();await $('#cloudToken').fill('key-a');
    await holdProfileLock(page);
    await $('#cloudEnabled').tap();
    await $('#cloudStatus').filter({hasText:/正在保存同步设置/}).waitFor();
    assert.ok(await $('#cloudEnabled').isDisabled());
    await page.evaluate(()=>{
      dispatchEvent(new Event('online'));
      document.querySelector('#cloudEnabled').click();
    });
    assert.ok(await $('#cloudEnabled').isChecked());
    assert.equal(await config(),null);
    await page.evaluate(()=>window.releaseProfileLock());
    await $('#cloudStatus[data-kind=ready]').waitFor();
    assert.equal((await config()).enabled,true);
    await $('#cloudEnabled').uncheck();
    await $('#cloudStatus[data-kind=off]').waitFor();
    assert.equal((await config()).enabled,false);
    assert.ok(!await $('#cloudEnabled').isChecked()&&await $('#cloudEnabled').isEnabled());
    console.log('PASS slow toggle visibly disables the control through commit and allows the next change');

    await $('#cloudEnabled').check();
    await $('#cloudStatus[data-kind=ready]').waitFor();
    await holdResponse(page,'/api/plan');
    await page.evaluate(()=>{window.changing=true;Mobile.sync.retry();});
    await page.waitForFunction(()=>!!window.deliver);
    const before=await page.evaluate(()=>calls.length);
    await holdProfileLock(page);
    await page.evaluate(serverUrl=>{
      window.swapped=Mobile.sync.configure({enabled:true,serverUrl,token:'key-b'});
    },target);
    await $('#confirmOK').tap();
    await page.evaluate(()=>{dispatchEvent(new Event('online'));dispatchEvent(new Event('pageshow'));});
    // Keep the configuration transaction queued past resume's 200 ms delay.
    await page.waitForTimeout(350);
    assert.equal((await config()).serverUrl,origin);
    await page.evaluate(()=>window.releaseProfileLock());
    assert.equal(await page.evaluate(()=>window.swapped),'');
    await page.waitForFunction(()=>!!window.finishB);
    // Deliver an old 200 even though the caller aborted. It must not supply
    // the new origin's plan, base, ETag, conflict or credentials.
    await page.evaluate(()=>window.deliver());
    const during=await config();
    assert.equal(during.serverUrl,target);assert.equal(during.remoteRev,null);
    assert.equal(during.syncBase,null);assert.equal(during.conflict,null);
    assert.deepEqual(await page.evaluate(()=>Mobile.data),P.initial());
    await page.evaluate(()=>window.finishB());
    await $('#cloudStatus[data-kind=ready]').waitFor();
    assert.deepEqual(await page.evaluate(()=>Mobile.data),planB);
    assert.deepEqual((await config()).syncBase,P.wire(planB));
    assert.equal((await config()).remoteRev,'"rev-B"');
    const after=await page.evaluate(n=>calls.slice(n),before);
    assert.ok(after.some(call=>call.pathname==='/api/plan'));
    assert.ok(after.every(call=>call.origin===target&&call.credentialOK&&call.method==='GET'));
    assert.deepEqual(errors,[]);
    console.log('PASS delayed A-to-B config lock blocks resume and drops a late A plan and baseline');
  }finally{await context.close();}
}

async function lanPreview(browser,mobile){
  const context=await browser.newContext(mobile);
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  const calls=[];
  try{
    // Serve the actual bundle at an insecure test origin without LAN traffic.
    await page.route('**/*',route=>{
      if(route.request().isNavigationRequest())return route.fulfill({
        path:path.join(assetsDir,'index.html'),contentType:'text/html; charset=utf-8'
      });
      if(new URL(route.request().url()).pathname.startsWith('/api/'))calls.push('API');
      return route.abort();
    });
    await page.goto('http://192.0.2.1/');
    assert.equal(await page.evaluate(()=>isSecureContext),false);
    for(const title of ['局域网首次保存','刷新后再次保存']){
      const plan=P.validate({...P.initial(),tasks:[task(title,'12')]});
      assert.ok(await page.evaluate(plan=>Mobile.change(plan),plan));
      assert.equal(await page.evaluate(()=>Mobile.sync.configure({enabled:false,serverUrl:'',token:''})),'');
      await page.reload();
      assert.deepEqual(await page.evaluate(()=>Mobile.data),plan);
      assert.equal(await page.evaluate(()=>Mobile.sync.status.kind),'off');
    }
    assert.equal(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).serverUrl,cloudKey),'');
    for(const url of ['', 'http://192.0.2.1','http://192.0.2.2']){
      const error=await page.evaluate(serverUrl=>Mobile.sync.configure({enabled:true,serverUrl,token:'blocked'}),url);
      assert.match(error,/HTTPS/);
    }
    assert.equal(await page.evaluate(()=>Mobile.sync.request('health').catch(e=>e.code)),'invalid_request');
    await page.evaluate(()=>dispatchEvent(new Event('online')));
    assert.deepEqual(calls,[]);
    console.log('PASS HTTP LAN preview persists blank offline settings and refuses insecure API destinations');
  }finally{await context.close();}
}

async function concurrentMigration(browser,mobile,origin){
  const context=await browser.newContext(mobile);
  try{
    const gate=await context.newPage();
    await gate.route(origin+'/seed',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
    await gate.goto(origin+'/seed');
    const plan=P.serialize({...P.initial(),zoom:84}),previous=P.serialize({...P.initial(),zoom:90});
    const settings={enabled:false,dirty:true,syncBase:P.wire(P.initial()),remoteRev:'"old"',
      lastError:'',conflict:null,lastSyncedAt:null,token:'',serverUrl:''};
    await gate.evaluate(({key,plan,previous,settings})=>{
      localStorage.setItem(key,plan);
      localStorage.setItem(key+'.previous',previous);
      localStorage.setItem(key+'.cloud',JSON.stringify(settings));
    },{key,plan,previous,settings});
    // Both tabs must see the legacy keys before either can start migrating.
    await holdProfileLock(gate);
    const tabs=[await context.newPage(),await context.newPage()];
    await Promise.all(tabs.map(tab=>tab.goto(origin)));
    await until(()=>gate.evaluate(async()=>(await navigator.locks.query()).pending
      .filter(lock=>lock.name==='meridian-profiles-v2').length===2),'both migrations must queue');
    await gate.evaluate(()=>window.releaseProfileLock());
    for(const tab of tabs){
      await tab.waitForSelector('#app:not([inert])');
      assert.deepEqual(await tab.evaluate(async()=>[Mobile.sync.stale,Mobile.sync.status.kind,
        Planner.serialize(Mobile.data),await Mobile.previous()]),[false,'off',plan,previous]);
    }
    assert.deepEqual(await gate.evaluate(k=>[localStorage.getItem(k+'.previous'),
      JSON.parse(localStorage.getItem(k+'.cloud')).syncBase],key),[null,null]);
    const [current,backup,cloud]=await gate.evaluate(diskSnapshot,key);
    assert.deepEqual([current,backup,JSON.parse(cloud)],[plan,previous,settings]);
    console.log('PASS two tabs migrate legacy copies concurrently without blocking either profile');
  }finally{await context.close();}
}

async function collections(browser,mobile){
  const {sized,mixed,legacy}=require('./helpers/v21-fixtures.cjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mv-phone-'));
  const server=await createServer({token,assetsDir,dataDir:dir});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  let puts=0;
  server.prependListener('request',req=>{if(req.method==='PUT')puts++;});
  const pages=[];
  async function open(){
    const p=await browser.newPage(mobile);
    pages.push(p);
    p.setDefaultTimeout(10000);
    await p.goto(origin);await p.waitForSelector('#app:not([inert])');
    return p;
  }
  const enable=p=>p.evaluate(token=>Mobile.sync.configure({enabled:true,serverUrl:location.origin,token}),token);
  const saved=p=>p.evaluate(diskSnapshot,key);
  const ready=p=>p.waitForFunction(()=>Mobile.sync.status.kind==='ready');
  async function mergedLimit(deferred){
    const client=createClient({baseUrl:origin,token});
    const {plan:base,rev:baseRev}=await client.sync();
    const extra=sized(1150000).memos.filter(m=>m.id.startsWith('fill-'));
    const side=prefix=>P.validate({...base,memos:base.memos.concat(extra.map(m=>({...m,id:prefix+m.id})))});
    const local=side('phone-'),cloud=side('desk-');
    assert.ok(P.planBytes(local)<=P.MAX_SYNC_BYTES&&P.planBytes(cloud)<=P.MAX_SYNC_BYTES);
    assert.ok(P.planBytes(require('../src/desktop-sync').merge(base,local,cloud))>P.MAX_SYNC_BYTES);
    const phone=await open();
    assert.equal(await enable(phone),'');await ready(phone);
    if(deferred){
      await phone.evaluate(()=>Mobile.openInsight('current'));
      await phone.waitForSelector('[data-ai-copy]:enabled');
    }else await phone.context().setOffline(true);
    assert.ok((await client.sync({base,baseRev,local:cloud})).ok);
    if(deferred)await phone.waitForFunction(()=>Mobile.sync.pendingMemo('current',Mobile.data.memos.find(m=>m.id==='current').body)==='same');
    assert.ok(await phone.evaluate(plan=>Mobile.change(plan),local));
    const n=puts;
    if(deferred)await phone.click('#sheetCancel');
    else await phone.context().setOffline(false);
    await phone.waitForFunction(()=>Mobile.sync.status.copies===true);
    await phone.click('#settings');
    await phone.locator('#cloudStatus').filter({hasText:/合并后.*2 MiB.*暂停/}).waitFor();
    const snapshot=await saved(phone);
    assert.ok(snapshot[0]===P.serialize(local));
    assert.equal(JSON.parse(snapshot[2]).remoteRev,baseRev);
    assert.ok(!snapshot[2].includes('desk-fill-'));
    for(const [button,name,expected] of [['Local','local',local],['Remote','cloud',cloud]]){
      const download=phone.waitForEvent('download');
      await phone.click('#cloudExport'+button);
      const file=await download,raw=await fs.readFile(await file.path(),'utf8');
      assert.ok(file.suggestedFilename().startsWith('Meridian-'+name+'-'));
      assert.ok(!raw.includes(token)&&raw===P.serialize(expected));
    }
    await phone.waitForTimeout(450);
    assert.equal(puts,n+(deferred?0:1)); // At most one pre-merge CAS, never the oversized retry.
    assert.ok(JSON.stringify(await saved(phone))===JSON.stringify(snapshot));
    const trimmed=P.createMemo(base,{body:'手机已精简'}).plan;
    assert.ok(await phone.evaluate(plan=>Mobile.change(plan),trimmed));
    await ready(phone);
    assert.ok(await phone.locator('#cloudCopies').isHidden());
    const synced=await client.sync();
    assert.ok(synced.plan.memos.some(m=>m.body==='手机已精简')&&synced.plan.memos.some(m=>m.id.startsWith('desk-fill-')));
    await phone.close();
    assert.ok((await client.sync({base:synced.plan,baseRev:synced.rev,local:base})).ok);
    console.log('PASS',deferred?'deferred pull':'409 retry','oversized merge pauses, both exact copies export and trimming resumes sync');
  }
  try{
    const a=await open(),b=await open();
    assert.ok(await a.evaluate(plan=>Mobile.change(plan),mixed()));
    assert.equal(await enable(a),'');await ready(a);
    assert.equal(await enable(b),'');await ready(b);
    assert.deepEqual(await b.evaluate(()=>Mobile.data),P.validate(mixed()));
    await b.evaluate(()=>{Mobile.state.tab='memos';Mobile.render();});
    await b.click('[data-memo-id=current] [data-memo-notes]');
    await b.fill('#memoNote','同卡的手机批注');
    assert.ok(await a.evaluate(()=>{
      const {plan}=Planner.addMemoAnnotation(Mobile.data,'current',{source:'user',text:'另一端的批注'});
      return Mobile.change(Planner.updateMonthlyGoal(plan,'goal',{progress:'新的进度'}).plan);
    }));
    await b.waitForFunction(()=>Mobile.sync.status.kind==='pending');
    assert.equal(await b.inputValue('#memoNote'),'同卡的手机批注');
    await b.click('#sheetSave');
    for(const p of [a,b]){
      await p.waitForFunction(()=>Mobile.data.memos.find(m=>m.id==='current').annotations.length===4&&
        Mobile.data.monthlyGoals[0].progress==='新的进度'&&Mobile.sync.status.kind==='ready');
      const snapshot=await saved(p);
      assert.deepEqual(JSON.parse(snapshot[0]),JSON.parse(snapshot[2]).syncBase);
    }
    console.log('PASS two isolated phones sync monthly goals and concurrent annotations on the same memo');

    await b.click('[data-memo-id=current] [data-memo-ai]');
    await b.waitForSelector('[data-ai-copy]:enabled');
    await b.fill('[data-ai-reply]','只撤销这一条洞察');
    assert.ok(await a.evaluate(()=>{
      const {plan}=Planner.addMemoAnnotation(Mobile.data,'current',{source:'user',text:'云端追加必须保留'});
      return Mobile.change(Planner.updateMonthlyGoal(plan,'goal',{progress:'保留这次外部更新'}).plan);
    }));
    await b.waitForFunction(()=>Mobile.sync.pendingMemo('current',Mobile.data.memos.find(m=>m.id==='current').body)==='same');
    await b.click('[data-ai-save]');
    await b.waitForFunction(()=>Mobile.data.monthlyGoals[0].progress==='保留这次外部更新'&&
      Mobile.data.memos.find(m=>m.id==='current').annotations.length===6);
    assert.ok(await b.evaluate(()=>Mobile.canUndo));
    await b.locator('#toast button').filter({hasText:'撤销'}).click();
    for(const p of [a,b]){
      await p.waitForFunction(()=>{
        const notes=Mobile.data.memos.find(m=>m.id==='current').annotations;
        return notes.length===5&&notes.some(n=>n.text==='云端追加必须保留')&&!notes.some(n=>n.text==='只撤销这一条洞察')&&
          Mobile.data.monthlyGoals[0].progress==='保留这次外部更新'&&Mobile.sync.status.kind==='ready';
      });
    }
    await a.close();await b.close();
    console.log('PASS insight undo survives a pending cloud merge and keeps concurrent notes and goal edits');
    await mergedLimit(false);
    await mergedLimit(true);

    const p=await open();await p.context().setOffline(true);
    assert.equal(await enable(p),'');
    const count=puts,change=bytes=>p.evaluate(plan=>Mobile.change(plan),sized(bytes));
    for(const bytes of [P.MAX_SYNC_BYTES-1,P.MAX_SYNC_BYTES]){
      assert.ok(await change(bytes));
      assert.equal(Buffer.byteLength((await saved(p))[0]),bytes);
    }
    const before=await saved(p);
    assert.equal(await change(P.MAX_SYNC_BYTES+1),false);
    assert.ok((await p.innerText('#toast')).includes('2097153'));
    assert.ok(JSON.stringify(before)===JSON.stringify(await saved(p)));
    assert.equal(await p.evaluate(plan=>Mobile.sync.writePlan(Planner.serialize(plan),{backup:true,track(){}}),sized(P.MAX_SYNC_BYTES+1)),false);
    assert.ok(JSON.stringify(before)===JSON.stringify(await saved(p)));
    assert.equal(puts,count);
    assert.equal(await p.evaluate(token=>Mobile.sync.configure({enabled:false,serverUrl:location.origin,token}),token),'');
    assert.ok(await change(P.MAX_SYNC_BYTES+1));
    assert.match(await enable(p),/2 MiB/);
    assert.equal(await p.evaluate(()=>Mobile.sync.enabled),false);
    await p.close();
    console.log('PASS 2097151 / 2097152 / 2097153 byte UTF-8 writes, lock recheck, offline opt-out and enable guard');

    const cold=await open();
    await cold.evaluate(({key,plan})=>{
      localStorage.setItem(key,JSON.stringify(plan));
      localStorage.setItem(key+'.previous',Planner.serialize({...Planner.initial(),zoom:90}));
      localStorage.setItem(key+'.cloud',JSON.stringify({enabled:false,dirty:false,syncBase:plan,remoteRev:'"old"',
        lastError:'',conflict:null,lastSyncedAt:null,token:'',serverUrl:''}));
    },{key,plan:legacy()});
    const raw=await saved(cold);await cold.reload();await cold.waitForSelector('#app:not([inert])');
    const migrated=await saved(cold);
    assert.deepEqual(migrated.slice(0,2),raw.slice(0,2));
    assert.deepEqual(JSON.parse(migrated[2]),JSON.parse(raw[2]));
    assert.deepEqual(await cold.evaluate(()=>Mobile.data),P.initial());
    assert.ok(await cold.evaluate(()=>Mobile.change({...Mobile.data,zoom:84})));
    assert.deepEqual(JSON.parse((await saved(cold))[2]).syncBase,legacy());
    assert.equal(await cold.evaluate(k=>localStorage.getItem(k+'.previous'),key),null);
    assert.equal(await cold.evaluate(()=>Mobile.previous()),raw[0]);
    await cold.click('#settings');await cold.click('[data-action=previous]');await cold.click('#confirmOK');
    await cold.waitForFunction(()=>!Mobile.busy&&Mobile.data.zoom===Planner.initial().zoom);
    assert.equal(JSON.parse(await cold.evaluate(()=>Mobile.previous())).zoom,84);
    console.log('PASS embedded legacy base and previous migrate, restore and rotate without rewriting the original on load');

    const committed=await saved(cold);
    // Crash after LS publication, before the IDB commit. The durable undo
    // image is the only source from which the next page can roll back.
    await cold.evaluate(async k=>{
      const token='a'.repeat(32);
      await MobileProfiles.run(({copies})=>copies.put({token,entries:[[k,localStorage.getItem(k)]]},'!undo'));
      localStorage.setItem('meridian.profiles.pending',token);
      localStorage.setItem(k,'interrupted');
    },key);
    await cold.reload();await cold.waitForSelector('#app:not([inert])');
    assert.deepEqual(await saved(cold),committed);
    // The IDB transaction completed before the marker was cleared.
    await cold.evaluate(()=>localStorage.setItem('meridian.profiles.pending','b'.repeat(32)));
    await cold.reload();await cold.waitForSelector('#app:not([inert])');
    assert.deepEqual(await saved(cold),committed);
    assert.equal(await cold.evaluate(()=>localStorage.getItem('meridian.profiles.pending')),null);
    await cold.addInitScript(()=>Object.defineProperty(window,'indexedDB',{value:null}));
    await cold.reload();await cold.waitForSelector('#app:not([inert])');
    assert.equal(await cold.evaluate(()=>Mobile.change({...Mobile.data,zoom:84})),false);
    assert.match(await cold.innerText('#toast'),/未保存.*导出/);
    assert.equal(await cold.evaluate(k=>localStorage.getItem(k),key),committed[0]);
    await cold.click('#settings');
    const [download]=await Promise.all([cold.waitForEvent('download'),cold.click('[data-action=export]')]);
    assert.equal(await fs.readFile(await download.path(),'utf8'),committed[0]);
    console.log('PASS interrupted publication recovery, committed marker cleanup and read-only export with IDB blocked');
  }finally{
    for(const page of pages)if(!page.isClosed())await page.close();
    server.close();server.closeAllConnections();await fs.rm(dir,{recursive:true,force:true});
  }
}
async function manualConflict(browser,mobile,origin){
  const {sized}=require('./helpers/v21-fixtures.cjs');
  for(const kind of ['bom','utf8','disconnect','abort']){
    const page=await browser.newPage(mobile);
    try{
      await page.addInitScript(({key,token,kind,body})=>{
        localStorage.setItem(key,body);
        localStorage.setItem(key+'.cloud',JSON.stringify({enabled:true,serverUrl:'',token,
          syncBase:null,remoteRev:null,dirty:true,conflict:{code:'Conflict',rev:'"first"'}}));
        window.puts=0;
        window.fetch=async(url,options)=>{
          if(options.method!=='PUT')return new Response(null,{status:503});
          window.puts++;
          const stream=new ReadableStream({
            start(c){
              if(kind==='abort')return c.error(new DOMException('abort','AbortError'));
              if(kind==='disconnect')return c.error(new TypeError('connection lost'));
              if(kind==='bom'){
                c.enqueue(new Uint8Array([239,187,191]));
                c.enqueue(new TextEncoder().encode(body));
              }else{
                const bytes=new TextEncoder().encode(body);
                bytes[body.indexOf('paper')]=255;
                c.enqueue(bytes);c.close();
              }
            },
            cancel(){window.cancelled=true;}
          });
          return new Response(stream,{status:409,headers:{ETag:'"other"'}});
        };
      },{key,token,kind,body:P.serialize(kind==='bom'?sized(P.MAX_SYNC_BYTES-2):P.initial())});
      await page.goto(origin);
      await page.locator('#cloudKeepLocal').click();
      await page.locator('#cloudConflictError').waitFor();
      const blocked=kind==='bom'||kind==='utf8';
      assert.equal(await page.locator('#cloudKeepLocal').isDisabled(),blocked);
      assert.equal(await page.evaluate(()=>window.puts),1);
      if(kind==='bom')assert.ok(await page.evaluate(()=>window.cancelled));
      const conflict=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).conflict,cloudKey);
      assert.deepEqual(conflict,blocked?{code:'Incompatible',rev:'"other"'}:{code:'Conflict',rev:'"first"'});
    }finally{await page.context().close();}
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
    await concurrentMigration(browser,mobile,origin);
    await manualConflict(browser,mobile,origin);
    await collections(browser,mobile);
    await lanPreview(browser,mobile);
    await legacyRaces(browser,mobile,origin);
    await accountRaces(browser,mobile);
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
      },body:raw?JSON.stringify(plan):P.serialize(P.validate(plan))});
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
    assert.deepEqual((await remote()).plan,P.wire(newcomerPlan));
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
    assert.ok(await $('#cloudKeepLocal').isDisabled());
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
