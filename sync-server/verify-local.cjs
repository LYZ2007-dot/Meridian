'use strict';

// Run directly after npm ci. Only a temporary copy of the example is used.
// Never invoke wrangler in the deployment directory, or pass secrets via argv.
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {randomBytes,randomUUID,pbkdf2Sync}=require('node:crypto');
const {once}=require('node:events');
const {createServer}=require('node:http');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const Cloud=require('../src/cloud-sync');
const key=()=>randomBytes(32).toString('base64url');
let stage='setup';

// Run the real worker with maintenance enabled before instrumenting the copy
// for the WebSocket tests. PUBLIC_ORIGIN is only a header/virtual browser
// origin. Every HTTP request, including the mail adapter, goes to loopback.
async function verifyBootstrap({entry,config,persistTo,adminSecret,readCode}){
  const origin=process.env.MERIDIAN_TEST_ORIGIN||'https://plan.example.com';
  assert.ok(/^https:\/\/[a-z0-9.-]+$/.test(origin));
  const settings=(await fs.readFile(config,'utf8')).replace('http://127.0.0.1',origin)
    .replace('AUTH_MODE = "account"','AUTH_MODE = "hybrid"')
    .replace('# LEGACY_ACCESS','LEGACY_ACCESS').replace('# MAIL_FROM','MAIL_FROM')
    .replace('REQUIRE_EMAIL = "false"','REQUIRE_EMAIL = "true"')
    .replace('PLAN_MAINTENANCE = "false"','PLAN_MAINTENANCE = "true"');
  const maintenance=path.resolve('maintenance.toml');
  await fs.writeFile(maintenance,settings);
  await fs.writeFile('.dev.vars','ADMIN_SECRET='+adminSecret+'\nAUTH_PEPPER='+key()+
    '\nSYNC_TOKEN='+key()+'\nRESEND_API_KEY='+key()+'\n',{mode:0o600});
  const engine=process.env.SHIYU_BROWSER;
  if(engine)await fs.cp(path.join(__dirname,'../ios/Zhaomu/Web'),'dist',{recursive:true});
  const worker=await require('wrangler').unstable_dev(entry,{config:maintenance,local:true,port:0,logLevel:'none',persistTo,
    experimental:{forceLocal:true,disableDevRegistry:true,disableExperimentalWarning:true,watch:false}});
  let browser;
  try{
    const baseUrl='http://127.0.0.1:'+worker.port,email='owner@example.test';
    const client=Cloud.createAuthClient({baseUrl,fetchImpl:(url,opts)=>fetch(url,{...opts,headers:{...opts.headers,Origin:origin}})});
    const health=await client.health();
    assert.ok(health.authMode==='hybrid'&&health.emailVerification);
    const invite=await fetch(baseUrl+'/api/admin/invites/create',{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+adminSecret,'Content-Type':'application/json'},
      body:JSON.stringify({bootstrap:true,boundEmail:email,maxUses:1,note:'',expiresAt:new Date(Date.now()+600000).toISOString()})});
    assert.equal(invite.status,201);
    const {inviteCode}=await invite.json();
    const fields={username:'Owner',email,inviteCode,password:key().slice(0,8)};
    if(engine){
      const {chromium,webkit,devices}=require('playwright');
      browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:'msedge'});
      const page=await browser.newPage({...devices['iPhone 13'],serviceWorkers:'block',reducedMotion:'reduce'});
      page.setDefaultTimeout(10000);
      const calls=[];
      await page.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.origin!==origin)return route.abort();
        if(url.pathname.startsWith('/api/')){
          if(request.method()==='POST'&&await request.headerValue('origin')!==origin)return route.abort();
          calls.push(url.pathname);
        }
        const response=await route.fetch({url:baseUrl+url.pathname,maxRedirects:0});
        await route.fulfill({response});
      });
      await page.goto(origin);
      for(const id of ['settings','useAccount','authRegister'])await page.tap('#'+id);
      for(const [name,value] of Object.entries(fields))await page.fill('#auth-'+name,value);
      await page.tap('#authSend');
      await page.locator('#authSend:disabled').filter({hasText:/秒后重发/}).waitFor();
      await page.fill('#auth-code',await readCode());
      await page.tap('#authSubmit');
      await page.locator('#recoveryCode').waitFor();
      assert.ok(/^mr_[\w-]{32}$/.test(await page.textContent('#recoveryCode')));
      assert.deepEqual(calls,['/api/health','/api/auth/send-register-code','/api/auth/register']);
    }else{
      await client.sendRegisterCode({email,inviteCode});
      const result=await client.register({...fields,code:await readCode()});
      assert.ok(result.user.emailVerified&&result.recoveryCode);
    }
    console.log('workerd hybrid readonly maintenance: verified bootstrap registration and recovery ('+(engine||'Node')+')');
  }finally{
    await browser?.close();
    await worker.stop();
  }
}

async function verify(){
  const temp=process.cwd();
  let worker,ws,provider;
  const idle=[];
  try{
    for(const name of Object.keys(process.env)){
      if(/^(CLOUDFLARE|CF_|WRANGLER|RESEND|SYNC_|AUTH_|ADMIN_|MAIL_)/.test(name))delete process.env[name];
    }
    Object.assign(process.env,{WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:path.join(temp,'logs'),
      XDG_CONFIG_HOME:temp,WRANGLER_HOME:temp,WRANGLER_LOG:'none'});
    const config=path.join(temp,'local.toml'),persistTo=path.join(temp,'state');
    const source=await fs.readFile(path.join(__dirname,'wrangler.toml.example'),'utf8');
    assert.match(source,/^compatibility_date = "2025-04-07"$/m);
    await fs.writeFile(config,source.replace(/^routes =.*$/m,'').replace('meridian-sync','meridian-verify')
      .replace('https://plan.example.com','http://127.0.0.1').replace('<站长实际 ID>',randomUUID()));
    for(const dir of ['src','migrations'])await fs.cp(path.join(__dirname,dir),dir,{recursive:true});
    await fs.mkdir('dist');
    await fs.writeFile('dist/index.html','local test');
    const cli=(...args)=>{
      const run=spawnSync(process.execPath,[path.join(__dirname,'node_modules/wrangler/bin/wrangler.js'),...args,
        '--config',config],{cwd:temp,input:'y\n',encoding:'utf8',timeout:60000,windowsHide:true});
      if(run.status!==0)throw new Error('Wrangler failed');
    };
    stage='D1 migrations';
    cli('d1','migrations','apply','AUTH_DB','--local','--persist-to',persistTo);
    stage='dry-run';
    cli('deploy','--dry-run','--outdir','bundle');
    console.log('Local D1 migrations and dry-run passed');

    // Keep workerd's real fetch and redirect handling, but send only to loopback.
    const deliveries=[];
    let ownerCode;
    provider=createServer((req,res)=>{
      deliveries.push([req.method,req.url,req.headers['user-agent']]);
      let body='';
      req.setEncoding('utf8');
      req.on('data',chunk=>body+=chunk);
      req.on('end',()=>{
        const mail=JSON.parse(body);
        if(mail.to[0]==='owner@example.test')ownerCode=/\d{6}/.exec(mail.text)?.[0];
        if(deliveries.length===2)res.writeHead(302,{Location:'/must-not-follow'});
        res.end();
      });
    });
    provider.listen(0,'127.0.0.1');
    await once(provider,'listening');
    const mail=path.join(temp,'src','mail.js');
    const adapter=await fs.readFile(mail,'utf8');
    const endpoint='https://api.resend.com/emails';
    assert.ok(adapter.includes(endpoint));
    await fs.writeFile(mail,adapter.replaceAll(endpoint,'http://127.0.0.1:'+provider.address().port+'/emails'));

    const entry=path.join(temp,'src','worker.js'),adminSecret=key();
    const {DatabaseSync}=require('node:sqlite');
    const dir=path.join(persistTo,'v3/d1/miniflare-D1DatabaseObject');
    const file=(await fs.readdir(dir)).find(file=>/^[a-f0-9]+\.sqlite$/.test(file));
    const dbPath=path.join(dir,file);
    stage='maintenance bootstrap registration';
    await verifyBootstrap({entry,config,persistTo,adminSecret,readCode:async()=>{
      const db=new DatabaseSync(dbPath,{readOnly:true});
      try{
        const challenge=db.prepare("SELECT status FROM email_codes WHERE purpose='register' AND email='owner@example.test'");
        for(let i=0;i<100&&challenge.get()?.status!=='sent';i++)await delay(50);
        assert.ok(ownerCode&&challenge.get()?.status==='sent');
        return ownerCode;
      }finally{db.close();}
    }});
    deliveries.length=0;

    // Test-only instrumentation on the disposable source copy. A constructor
    // nonce distinguishes genuine wake-up from a warm socket. Check D1 CHECK
    // rollback after an earlier successful write in the same batch.
    const code=await fs.readFile(entry,'utf8');
    await fs.writeFile(entry,code.replace('this.ctx=state;', 'this.ctx=state; this.instance=crypto.randomUUID();')
      .replace('return await this.service.fetch(request,p??{kind:\'token\',spaceId:this.space});',
        `const response=await this.service.fetch(request,p);
        response.headers.set('X-Test-Instance',this.instance);
        return response;`)
      .replace('const o=options(env);',`const o=options(env);
      if(url.pathname==='/api/auth/send-register-code')
        o.mailer=resend('local-test-only','Meridian <no-reply@example.test>');
      if(url.pathname==='/api/health'){
        if(request.headers.get('X-Test-Expire')==='idle')
          await o.db.all('UPDATE sessions SET expires_at=created_at+1 WHERE revoked_at IS NULL');
        let rejected=false;
        try{await o.db.batch([['INSERT INTO tx_guard VALUES(1)'],['INSERT INTO tx_guard VALUES(0)']]);}
        catch{rejected=true;}
        if(!rejected||(await o.db.all('SELECT * FROM tx_guard')).length)throw Error();
      }`));
    await fs.writeFile('.dev.vars','ADMIN_SECRET='+adminSecret+'\nAUTH_PEPPER='+key()+'\n',{mode:0o600});
    stage='local dev';
    worker=await require('wrangler').unstable_dev(entry,{config,local:true,port:0,logLevel:'none',persistTo,
      experimental:{forceLocal:true,disableDevRegistry:true,disableExperimentalWarning:true,watch:false}});
    const baseUrl='http://127.0.0.1:'+worker.port;
    const client=Cloud.createAuthClient({baseUrl});
    stage='D1 guard rollback and health';
    assert.equal((await client.health()).authMode,'account');
    stage='invite';
    const response=await fetch(baseUrl+'/api/admin/invites/create',{method:'POST',
      headers:{Authorization:'Bearer '+adminSecret,'Content-Type':'application/json'},
      body:JSON.stringify({bootstrap:false,note:'',maxUses:1,expiresAt:new Date(Date.now()+300000).toISOString()})});
    assert.equal(response.status,201);
    const {inviteCode}=await response.json();
    stage='workerd Resend delivery and redirect refusal';
    const mailDb=new DatabaseSync(dbPath,{readOnly:true});
    try{
      const readStatus=mailDb.prepare("SELECT status FROM email_codes WHERE purpose='register' AND email=?");
      for(const [i,status] of ['sent','failed'].entries()){
        const email='delivery'+i+'@example.test';
        await client.sendRegisterCode({email,inviteCode});
        for(let j=0;j<100&&readStatus.get(email)?.status==='pending';j++)await delay(50);
        assert.equal(readStatus.get(email)?.status,status);
        assert.equal(deliveries.length,i+1);
        assert.deepEqual(deliveries[i],['POST','/emails','Meridian/2.0']);
      }
    }finally{mailDb.close();}
    console.log('workerd 2025-04-07 Resend: 200 sent, 302 failed without following redirect');
    stage='AuthKdf and concurrent redeem';
    const password=key();
    const results=await Promise.allSettled(['Alice','Carol'].map(username=>client.register({
      username,email:username+'@example.test',password,inviteCode
    })));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.find(r=>r.status==='rejected').reason.code,'invalid_invite');
    const {token,user}=results.find(r=>r.status==='fulfilled').value;
    assert.equal((await client.login({identifier:user.username,password})).user.id,user.id);
    console.log('D1 CHECK rollback, invite CAS and AuthKdf login passed');
    const headers={Authorization:'Bearer '+token};
    const get=()=>fetch(baseUrl+'/api/plan',{headers});
    const before=await get();
    assert.equal(before.status,404);
    const instance=before.headers.get('x-test-instance');
    assert.ok(instance);
    stage='ticket and concurrent upgrade';
    const url=await Cloud.createClient({baseUrl,token}).webSocketUrl();
    const peers=[new WebSocket(url),new WebSocket(url)];
    const opened=await Promise.all(peers.map(conn=>new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Upgrade timed out')),5000);
      conn.onopen=()=>{clearTimeout(timer);resolve(true);};
      conn.onerror=()=>{clearTimeout(timer);resolve(false);};
    })));
    assert.equal(opened.filter(Boolean).length,1);
    ws=peers[opened.indexOf(true)];
    const next=async()=>(await once(ws,'message',{signal:AbortSignal.timeout(5000)}))[0].data;
    stage='auto pong';
    const pong=next();
    ws.send('ping');
    assert.equal(await pong,'pong');
    console.log('D1 one-use upgrade and automatic pong passed');
    stage='hibernation wake and notification';
    await delay(16000);
    const event=next();
    const put=await fetch(baseUrl+'/api/plan',{method:'PUT',headers:{...headers,'If-None-Match':'*'},
      body:JSON.stringify({version:1,tasks:[]})});
    assert.equal(put.status,200);
    const update=Cloud.parseSocketMessage(await event);
    assert.equal(update?.rev,put.headers.get('etag'));
    assert.equal(update.type,'plan_updated');
    const after=put.headers.get('x-test-instance');
    assert.ok(after);
    assert.notEqual(instance,after);
    console.log('PlanSync cold wake and notification passed');
    stage='direct revoke';
    const end=once(ws,'close',{signal:AbortSignal.timeout(5000)});
    await Cloud.createAuthClient({baseUrl,token}).logout();
    assert.equal((await end)[0].code,4401);
    console.log('Targeted 4401 passed');
    stage='idle WebSocket capacity';
    const login=async()=>Cloud.createClient({baseUrl,token:(await client.login({identifier:user.username,password})).token});
    const open=async account=>{
      const socket=new WebSocket(await account.webSocketUrl());
      await once(socket,'open',{signal:AbortSignal.timeout(5000)});
      return socket;
    };
    let account;
    for(let i=0;i<32;i++){
      stage='opening idle WebSocket '+(i+1);
      if(i%12===0)account=await login();
      idle.push(await open(account));
    }
    assert.ok(idle.every(socket=>socket.readyState===WebSocket.OPEN));
    // Expire the test sessions without delivering a close notification.
    stage='expiring idle WebSockets';
    const expired=await fetch(baseUrl+'/api/health',{headers:{'X-Test-Expire':'idle'}});
    assert.equal(expired.status,200);
    const fresh=await login();
    stage='upgrading past expired sockets';
    // A close frame can precede the local runtime's final close event by
    // a hibernation interval. The fresh socket must work throughout.
    const closed=Promise.all(idle.map(socket=>once(socket,'close',{signal:AbortSignal.timeout(30000)})));
    ws=await open(fresh);
    stage='ping after reclaiming sockets';
    const ready=next();
    ws.send('ping');
    assert.equal(await ready,'pong');
    stage='closing expired peers';
    assert.ok((await closed).every(([event])=>event.code===4401));
    const checked=next();
    ws.send('ping');
    assert.equal(await checked,'pong');
    console.log('PlanSync reclaimed 32 expired sockets for a fresh login');
    stage='independent PBKDF2 verification';
    const local=new DatabaseSync(dbPath,{readOnly:true});
    try{
      const row=local.prepare('SELECT password_hash,password_salt,iterations FROM users WHERE id=?').get(user.id);
      assert.equal(row.iterations,100000);
      const salt=Buffer.from(row.password_salt,'base64url');
      assert.equal(salt.length,16);
      assert.ok(pbkdf2Sync(password,salt,100000,32,'sha256').toString('hex')===row.password_hash);
    }finally{local.close();}
    console.log('Independent 100000-iteration PBKDF2 comparison passed');
  }finally{
    provider?.close();
    for(const socket of idle)if(socket.readyState===1)socket.close();
    if(ws?.readyState===1)ws.close();
    await worker?.stop();
  }
}

// Windows keeps the directory handle while Wrangler's build services live.
// Let the isolated child exit before cleaning its working directory.
async function run(){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'meridian-workerd-'));
  try{
    const result=spawnSync(process.execPath,[__filename,'--local-child'],{
      cwd:temp,stdio:'inherit',windowsHide:true,timeout:180000
    });
    if(result.status!==0)process.exitCode=1;
  }finally{await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:300});}
}
const child=process.argv[2]==='--local-child'&&path.dirname(process.cwd())===os.tmpdir()&&
  /^meridian-workerd-[a-zA-Z0-9]{6}$/.test(path.basename(process.cwd()));
if(process.argv[2]&&!child)throw Error('Invalid verification directory');
(child?verify():run()).catch(e=>{
  console.error('Failed during '+stage,Number(e.httpStatus)||'',e.name,e.code,e.stack?.split('\n').slice(1).filter(l=>l.startsWith('    at ')).slice(0,4));
  process.exitCode=1;
});
