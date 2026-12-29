'use strict';
// Run after build.ps1 -Verify. No live server, real email, or user workspace.
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const {createAuthClient}=require('../src/cloud-sync.js');
const {revisionOf}=require('../mcp/storage.cjs');
const P=require('../src/model.js');
const {spawn}=require('node:child_process');
const http=require('node:http');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

async function run(){
  const {profile,connect,cache}=require('./mcp-client.cjs');
  const {id,dir}=profile(),file=(...parts)=>path.join(dir,...parts);
  const read=(...parts)=>JSON.parse(fs.readFileSync(file(...parts),'utf8'));
  const signal=name=>fs.writeFileSync(file(name),'ok');
  fs.mkdirSync(file('public'),{recursive:true});
  const fixture=await startAuthFixture({assetsDir:file('public')});
  const {origin,server}=fixture;
  let redirects=0,trapHits=0,redirect=false;
  const trap=http.createServer((req,res)=>res.writeHead(400).end());
  trap.on('upgrade',(_,socket)=>socket.destroy());
  trap.on('connection',()=>trapHits++);
  trap.listen(0,'127.0.0.1');
  await once(trap,'listening');
  let output='',app,requests=0,tickets=0,upgrades=0,puts=0,gets=0,held,hold=false;
  let oldSession,releaseLogout,loggedOut=false;
  let failTickets=false,denyTicket=false,checkedStatus=false;
  const failures=[];
  const {client,call,raw}=await connect(id,{},bytes=>output+=bytes);
  const auth=token=>createAuthClient({baseUrl:origin,token});
  const password='desktop test long password';
  const sockets=()=>server.meridian.socketCount();
  const noSecrets=text=>assert.ok(!/ms_[\w-]{43}|mw_[\w-]{43}|m[ri]_[\w-]{32}|@example|desktop test long password|Bearer |encryptedToken|profileKey|userId|profileEpoch/i.test(text),'private data in output');
  async function wait(name,condition=()=>fs.existsSync(file(name))){
    for(let i=0;i<560;i++){
      try{if(condition())return;}
      catch(e){if(!['EBUSY','ENOENT'].includes(e.code))throw e;}
      if(app?.exitCode!=null)break;
      await delay(25);
    }
    const report=fs.readFileSync(path.join(cache,'verify.txt'),'utf8');
    const safe=/^System\.Exception: ([\w .-]+)/.exec(report)?.[1]||'';
    throw Error(name+' timed out. '+safe+' requests='+requests+' tickets='+tickets+' upgrades='+upgrades+' sockets='+sockets());
  }
  const plan=(token,options={})=>fetch(origin+'/api/plan',{...options,headers:{Authorization:'Bearer '+token,...options.headers}});
  try{
    const {task}=await call('create_task',{title:'离线来源'});
    const {marker,revision}=await call('create_marker',{title:'本机标记',at:'2026-12-30T13:00'});
    const root=fs.readFileSync(file('plan.json'),'utf8');
    const invite=await fixture.invite();
    const recovery=await fixture.register({username:'DeskReset',email:'reset@example.test',password,inviteCode:await fixture.invite()});
    const second=await fixture.register({username:'DeskTwo',email:'two@example.test',password,inviteCode:await fixture.invite()});
    const requestHandlers=server.listeners('request');
    server.removeAllListeners('request');
    server.on('request',(req,res)=>{
      // The first login is a malformed error probe before the recovery flow.
      if(req.url==='/api/auth/login'&&!checkedStatus){
        checkedStatus=true;
        req.resume();
        res.writeHead(503,{'Content-Type':'application/json'}).end('{"error":"invalid_credentials"}');
        return;
      }
      if(denyTicket&&req.url==='/api/ws-ticket'){
        res.writeHead(401,{'Content-Length':2*1024*1024+1}).flushHeaders();
        return;
      }
      const serve=()=>{for(const handle of requestHandlers)handle.call(server,req,res);};
      if(oldSession&&req.url==='/api/auth/logout'&&!releaseLogout){
        // Keep the old session live until the new WebView has loaded.
        res.once('finish',()=>{loggedOut=true;});
        releaseLogout=()=>{
          assert.equal(req.method,'POST');
          assert.ok(!res.destroyed,'profile reload cancelled the logout request');
          serve();
        };
        return;
      }
      serve();
    });
    server.prependListener('request',(req,res)=>{
      requests++;
      if(req.url==='/api/ws-ticket'){
        tickets++;
        if(failTickets){
          failures.push(Date.now());
          req.url='/api/unavailable';
        }
      }
      if(req.url!=='/api/plan')return;
      if(req.method==='PUT')puts++;
      else{
        gets++;
        if(hold&&!held){
          // This is the desktop's renewed session, distinct from the test client's.
          oldSession=auth(req.headers.authorization.slice('Bearer '.length));
          delete req.headers['if-none-match'];
          const end=res.end.bind(res);
          res.end=(...args)=>{held=()=>end(...args);return res;};
        }
      }
    });
    const upgradeHandlers=server.listeners('upgrade');
    server.removeAllListeners('upgrade');
    server.on('upgrade',(req,socket,head)=>{
      assert.ok(!req.headers.authorization&&!req.headers.cookie&&/^\/api\/ws\?ticket=mw_[\w-]{43}$/.test(req.url));
      if(redirect){
        redirect=false;
        redirects++;
        socket.end('HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:'+trap.address().port+
          '/trap\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
        return;
      }
      upgrades++;
      for(const handle of upgradeHandlers)handle.call(server,req,socket,head);
    });
    app=spawn(path.join(cache,'verify.exe'),[id,'auth',String(new URL(origin).port)],{windowsHide:true,stdio:'pipe'});
    for(const stream of [app.stdout,app.stderr])stream.on('data',chunk=>output+=chunk);
    app.stdin.on('error',()=>{});
    await wait('idle');
    assert.equal(requests,0);
    app.stdin.write(invite+'\n'+recovery.recoveryCode+'\n');
    signal('register');
    await wait('code');
    await server.meridian.drainMail();
    const code=fixture.mailer.messages.find(m=>m.to==='one@example.test')?.code;
    assert.ok(code);
    app.stdin.end(code+'\n');
    await wait('candidate');
    assert.ok(checkedStatus);
    assert.equal(fs.existsSync(file('active-profile.json')),false);
    await assert.rejects(auth(recovery.token).me(),e=>e.httpStatus===401);
    assert.ok(!output.includes(recovery.recoveryCode));
    signal('activate');
    await wait('activated');
    const ptr=read('active-profile.json');
    const first=await auth().login({identifier:'DeskOne',password});
    const key=user=>revisionOf(JSON.stringify([origin,user.id]));
    assert.ok(ptr.profileKey===key(first.user)&&/^[0-9a-f]{32}$/.test(ptr.profileEpoch));
    const state=user=>read('profiles',key(user),'sync-state.json');
    assert.ok(state(first.user).encryptedToken&&!state(first.user).enabled);
    assert.equal(puts+gets+tickets,0);
    assert.equal((await call('get_sync_status')).username,'DeskOne');
    signal('enable');
    await wait('empty');
    await wait('real WS',()=>upgrades===1&&sockets()===1);
    assert.equal(puts,0);
    assert.equal((await plan(first.token)).status,404);
    const put=async(title,rev)=>{
      const res=await plan(first.token,{method:'PUT',headers:{'Content-Type':'application/json',
        ...(rev?{'If-Match':rev}:{'If-None-Match':'*'})},body:JSON.stringify({...P.initial(),tasks:[{...P.blank(),title}]})});
      assert.equal(res.status,200);
      return res.headers.get('etag');
    };
    const rev=await put('异端写入');
    await wait('pushed');
    console.log('PASS native verification, recovery, separate activation, empty account, .NET WS upgrade and DOM update');
    const beforeRedirect=tickets;
    redirect=true;
    server.meridian.disconnectSockets();
    await wait('WS reconnect',()=>upgrades===2&&sockets()===1);
    assert.equal(redirects,1);
    assert.equal(trapHits,0,'the Framework followed the WebSocket redirect');
    assert.equal(tickets,beforeRedirect+2,'reconnect must obtain a fresh one-time ticket');
    console.log('PASS real 302 WebSocket handshake, zero connections to the loopback trap, fresh ticket on reconnect');
    signal('minimize');
    await wait('WS suspended',()=>sockets()===0);
    const before=gets;
    await put('唤醒补查',rev);
    await delay(500);
    assert.equal(gets,before);
    signal('restore');
    await wait('resumed');
    await wait('WS restored',()=>sockets()===1);
    await wait('saved baseline',()=>state(first.user).remoteRev!==rev);
    failTickets=true;
    signal('failTickets');
    server.meridian.disconnectSockets();
    await wait('fallback');
    assert.equal(failures.length,3);
    assert.ok(failures[1]-failures[0]>=450&&failures[2]-failures[1]>=950);
    failTickets=false;
    await wait('WS reconnect after fallback',()=>sockets()===1);
    signal('revoke');
    await auth(first.token).changePassword({currentPassword:password,newPassword:password});
    await wait('revoked');
    assert.ok(state(first.user).needsLogin&&state(first.user).lastError==='Unauthorized'&&!state(first.user).encryptedToken);
    const beforeReauth=tickets;
    await delay(1450);
    assert.equal(tickets,beforeReauth);
    assert.equal(sockets(),0);
    console.log('PASS disconnection, reconnect, minimize, wake, change-password revocation and no automatic retry');
    signal('again');
    await wait('activeAgain');
    await wait('login socket',()=>sockets()===1);
    await delay(420);
    hold=true;
    signal('startRead');
    await wait('delayed GET',()=>held);
    assert.ok((await oldSession.me()).user.id===first.user.id);
    signal('switch');
    await wait('copied');
    await wait('old session logout',()=>releaseLogout);
    releaseLogout();
    await wait('old session revoked',()=>loggedOut);
    await assert.rejects(oldSession.me(),e=>e.httpStatus===401);
    console.log('PASS account switch completes before logout responds and the old desktop session returns 401');
    hold=false;
    held();
    await delay(300);
    assert.equal(sockets(),0);
    assert.equal((await plan(second.token)).status,404);
    assert.equal(fs.readFileSync(file('profiles',key(second.user),'plan.json'),'utf8'),root);
    assert.equal(state(second.user).remoteRev,null);
    assert.equal(fs.existsSync(file('profiles',key(second.user),'sync-base.json')),false);
    assert.ok(!state(first.user).encryptedToken);
    assert.ok((await raw('update_task',{taskId:task.id,revision,title:'禁止跨档案'})).isError);
    assert.equal((await call('list_tasks')).revision,revision);
    assert.ok((await raw('undo_last_change',{revision})).isError);
    // A rejected undo invalidates the session's observation even when the
    // copied plan is byte-identical. Re-read before arming a fresh preview.
    const stale=await raw('delete_marker',{markerId:marker.id,revision});
    assert.ok(stale.isError);
    assert.match(stale.content[0].text,/重新查询当前档案/);
    assert.equal((await call('list_tasks')).revision,revision);
    assert.ok((await call('delete_marker',{markerId:marker.id,revision})).requiresConfirmation);
    signal('leave');
    await wait('root');
    assert.equal(read('active-profile.json').profileKey,null);
    assert.ok(!state(second.user).encryptedToken);
    assert.ok((await raw('delete_marker',{markerId:marker.id,revision,confirmTitle:marker.title})).isError);
    assert.equal(fs.readFileSync(file('plan.json'),'utf8'),root);
    const copy=file('profiles',key(second.user),'plan.json');
    const offlinePointer=read('active-profile.json');
    fs.writeFileSync(copy,'{"version":1,"tasks":[{}]}');
    signal('badTarget');
    await wait('targetRefused');
    assert.deepEqual(read('active-profile.json'),offlinePointer);
    assert.ok(!state(second.user).encryptedToken);
    fs.writeFileSync(copy,root);
    signal('back');
    await wait('owned');
    await wait('second WS',()=>sockets()===1);
    noSecrets(fs.readFileSync(file('export.json'),'utf8'));
    assert.deepEqual(await (await plan(second.token)).json(),JSON.parse(root));
    const prior=puts;
    assert.equal((await call('create_task',{title:'MCP在线'})).syncStatus,'desktop');
    await wait('single desktop push',()=>puts===prior+1);
    await delay(350);
    assert.equal(puts,prior+1);
    await wait('online');
    const beforeLogout=tickets;
    await auth(second.token).logoutAll();
    await wait('allRevoked');
    await delay(1300);
    assert.equal(tickets,beforeLogout);
    assert.equal(sockets(),0);
    denyTicket=true;
    const beforeDeniedTicket=tickets;
    signal('renew');
    await wait('ticketDenied');
    await delay(1200);
    assert.equal(tickets,beforeDeniedTicket+1);
    assert.ok(state(second.user).needsLogin&&!state(second.user).enabled&&!state(second.user).encryptedToken);
    denyTicket=false;
    signal('renewAgain');
    await wait('renewed');
    const config=file('profiles',key(second.user),'sync-state.json');
    const accountPlan=fs.readFileSync(copy,'utf8');
    const priorDamage=requests;
    fs.writeFileSync(config,'{');
    fs.writeFileSync(copy,'{');
    signal('damaged');
    await wait('escaped');
    assert.equal(requests,priorDamage);
    assert.equal(read('active-profile.json').profileKey,null);
    assert.equal(fs.readFileSync(file('plan.json'),'utf8'),root);
    assert.equal(fs.readFileSync(copy,'utf8'),'{');
    const corrupt=fs.readdirSync(path.dirname(config)).filter(name=>/^(sync-state\.json\.|s-).+\.corrupt$/.test(name));
    assert.equal(corrupt.length,1);
    assert.equal(fs.readFileSync(path.join(path.dirname(config),corrupt[0]),'utf8'),'{');
    fs.writeFileSync(copy,accountPlan);
    signal('recover');
    await wait('passed');
    if(app.exitCode===null)await once(app,'exit');
    assert.equal(app.exitCode,0);
    const current=await auth().login({identifier:'DeskTwo',password});
    console.log('PASS invalid target rejected, corrupt active configuration isolated on logout, offline root and re-login preserved');
    const valid=state(second.user);
    const tampered=Buffer.from(valid.encryptedToken,'base64');
    tampered[0]^=1;
    const beforeTamper=requests;
    fs.writeFileSync(config,JSON.stringify({...valid,encryptedToken:tampered.toString('base64')}));
    assert.equal((await call('get_sync_status')).lastError,'InvalidState');
    assert.equal((await call('list_tasks')).total,2);
    assert.equal(requests,beforeTamper);
    fs.writeFileSync(config,JSON.stringify(valid));
    assert.equal((await call('create_task',{title:'MCP关闭后'})).syncStatus,'synced');
    assert.equal((await (await plan(current.token)).json()).tasks[0].title,'MCP关闭后');
    const priorStatus=requests;
    const status=await raw('get_sync_status');
    noSecrets(JSON.stringify(status));
    assert.equal(requests,priorStatus);
    assert.equal(status.structuredContent.username,'DeskTwo');
    assert.equal(status.structuredContent.desktopRunning,false);
    await auth(current.token).logoutAll();
    assert.equal((await call('create_task',{title:'吊销后离线'})).syncStatus,'unauthorized');
    const stopped=requests;
    const rejected=await call('get_sync_status');
    assert.ok(rejected.needsLogin&&!rejected.enabled&&rejected.lastError==='Unauthorized');
    assert.equal((await call('list_tasks')).tasks[0].title,'吊销后离线');
    assert.equal(requests,stopped);
    assert.equal(fs.readFileSync(file('plan.json'),'utf8'),root);
    noSecrets(output);
    assert.ok(!output.includes(invite)&&!output.includes(code));
    console.log('PASS explicit offline copy, delayed response discarded, logout, account watcher, MCP ownership, DPAPI, 401 and privacy');
  }finally{
    trap.close();
    trap.closeAllConnections();
    if(app&&app.exitCode===null){app.kill();await once(app,'exit');}
    await client.close();
    await fixture.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:8});
  }
}
// Optional layout check. The native path above tests networking. This fixture
// supplies only display-safe fields and masks the single recovery label.
async function visual(){
  const {chromium}=require('playwright');
  const {pathToFileURL}=require('node:url');
  const folder=fs.mkdtempSync(path.join(process.env.SHIYU_TEST||require('node:os').tmpdir(),'meridian-account-ui-'));
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{
    for(const colorScheme of ['light','dark']){
      const page=await browser.newPage({viewport:{width:1100,height:900},colorScheme});
      const errors=[];
      page.on('pageerror',()=>errors.push('pageerror'));
      page.on('console',event=>{if(event.type()==='error')errors.push('console');});
      await page.addInitScript(()=>{
        window.__SHIYU_DESKTOP__=true;
        let text='',listener;
        window.registerCalls=0;
        window.chrome.webview={
          hostObjects:{sync:{planStore:{Read:()=>text,CompareWrite:(_,next)=>{text=next;return true;}}}},
          addEventListener:(_,fn)=>listener=fn,postMessage:message=>{
            const {id,action}=JSON.parse(message.slice(6));
            const data={health:{authMode:'account',emailVerification:true},sendRegisterCode:{retryAfter:60},
              register:{candidateId:'sample',username:'MeridianLab',emailVerified:true,recoveryCode:'•'.repeat(35)}}[action];
            let value={ok:true,data};
            if(action==='register'){
              const error=['invalid_code','network_error'][window.registerCalls++];
              if(error)value={ok:false,error,httpStatus:error==='invalid_code'?400:0};
            }
            setTimeout(()=>listener({data:{cloudReply:id,value}}),30);
          }
        };
      });
      async function capture(name,selector='#accountDialog'){
        const dialog=page.locator(selector);
        for(const width of [320,1100]){
          await page.setViewportSize({width,height:900});
          assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),name+' overflow at '+width);
          await dialog.screenshot({path:path.join(folder,colorScheme+'-'+name+'-'+width+'.png'),
            mask:[page.locator('#recoveryDisplay')],maskColor:'#71857a'});
        }
      }
      await page.goto(pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href);
      await page.evaluate(()=>openSettings());
      await page.click('#accountUse');
      await page.fill('#accountForm input','http://127.0.0.1:8123');
      await page.click('#accountForm .primary');
      await capture('login');
      assert.equal(await page.locator('[name=password]').getAttribute('placeholder'),null);
      await page.click('[data-auth=forgot]');
      assert.match(await page.locator('[name=newPassword]').getAttribute('placeholder'),/至少 8 位字符/);
      await page.click('[data-auth=recovery]');
      assert.match(await page.locator('[name=newPassword]').getAttribute('placeholder'),/至少 8 位字符/);
      await page.click('[data-auth=login]');
      await page.click('[data-auth=register]');
      assert.match(await page.locator('[name=password]').getAttribute('placeholder'),/至少 8 位字符/);
      await page.click('[data-auth=send]');
      await page.waitForFunction(()=>document.querySelector('[data-auth=send]').disabled);
      await capture('register');
      await page.setViewportSize({width:1000,height:640});
      const fields={username:'MeridianLab',email:'test@example.test',inviteCode:'demo',code:'012345',password:'短'.repeat(7)};
      const fill=(key,value)=>page.fill('#accountForm [name='+key+']',value);
      for(const [key,value] of Object.entries(fields))await fill(key,value);
      async function retry(expected,calls){
        await page.click('#accountForm .primary');
        await page.locator('#accountHint[role=alert]').filter({hasText:expected}).waitFor();
        assert.ok(await page.evaluate(({fields,calls})=>{
          const form=document.querySelector('#accountForm'),hint=document.querySelector('#accountHint');
          const r=hint.getBoundingClientRect(),d=form.closest('dialog').getBoundingClientRect();
          return !form.closest('dialog').inert&&document.activeElement===hint&&
            r.top>=d.top&&r.bottom<=d.bottom&&hint.nextElementSibling.type==='submit'&&
            form.querySelector('[data-auth=send]').disabled&&window.registerCalls===calls&&
            Object.entries(fields).every(([name,value])=>form.elements.namedItem(name).value===value);
        },{fields,calls}));
      }
      await retry(/新密码.*8/,0);
      fields.password='合'.repeat(7)+'🌊';
      await fill('password',fields.password);
      await retry(/验证码错误/,1);
      await retry(/无法确认注册结果/,2);
      await page.click('#accountForm .primary');
      await page.waitForSelector('#recoveryDisplay');
      assert.equal(await page.locator('#accountForm input[type=password]').count(),0);
      await capture('recovery');
      await page.evaluate(()=>{
        document.querySelector('#accountDialog').close();
        cloudMessage({cloudState:{enabled:false,serverUrl:'http://127.0.0.1:8123',authMode:'account',
          username:'MeridianLab'.padEnd(32,'x'),hasToken:true}});
      });
      await capture('account','#settings');
      assert.deepEqual(errors,[]);
      await page.close();
    }
    console.log('PASS light and dark layouts at 320 and 1100 px. Masked captures in '+folder);
  }finally{await browser.close();}
}
(process.argv.includes('--visual')?visual():run()).catch(error=>{console.error(error);process.exitCode=1;});
