'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {createHash,randomBytes,randomUUID,pbkdf2Sync}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const path=require('node:path'), fs=require('node:fs/promises'), os=require('node:os');
const {createServer,createMemoryMailer}=require('../sync-server/node-server.cjs');
const {main}=require('../sync-server/admin.cjs');
const Cloud=require('../src/cloud-sync.js');
const key=()=>randomBytes(32).toString('base64url');
const hour=3600000, day=24*hour;
const password='测试 unicode 🐚 口令 123456789';
const email='test+01@example.test';
const sample={username:'Alice',email,password};
const other={username:'Bob',email:'bob@example.test',password};
const bearer=token=>({Authorization:'Bearer '+token});
const hash=s=>createHash('sha256').update(s).digest('hex');
const bad=(promise,code,extra={})=>assert.rejects(promise,{code,...extra});
const wrong=code=>code==='000000'?'111111':'000000';
const accepted={ok:true,retryAfter:60};
const authPath='/api/auth/';

async function setup(t,options={}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'meridian-account-'));
  const dataDir=path.join(root,'private'),assetsDir=path.join(root,'public');
  await fs.mkdir(assetsDir);
  const adminSecret=key(), authPepper=key(), token=key();
  let time=Date.now(), server,origin,db;
  const mailer=createMemoryMailer();
  const base={dataDir,assetsDir,adminSecret,authPepper,token,authMode:'account',mailer,now:()=>time,...options};
  async function stop(){
    if(db){db.close();db=null;}
    await server?.meridian.shutdown();
  }
  t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
  async function start(overrides={}){
    await stop();
    const opts={...base,...overrides};
    server=await createServer(opts);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
    if(opts.authMode!=='token')db=new DatabaseSync(path.join(dataDir,'auth.sqlite'));
  }
  const request=(url,init)=>fetch(origin+url,init);
  const post=(url,body,headers={})=>request(url,{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json',...headers}});
  async function admin(route,data={},status=200){
    const r=await post('/api/admin/'+route,data,bearer(adminSecret));
    assert.equal(r.status,status);
    return r.json();
  }
  const create=(opts={},status=201)=>admin('invites/create',{
    maxUses:1,note:'',bootstrap:false,expiresAt:new Date(time+20*60000).toISOString(),...opts
  },status);
  const invite=async opts=>(await create(opts)).inviteCode;
  const auth=token=>Cloud.createAuthClient({baseUrl:origin,token});
  const drain=()=>server.meridian.drainMail();
  async function code(purpose,address=email){
    await drain();
    const message=mailer.messages.findLast(m=>m.purpose===purpose&&m.to===address);
    assert.ok(message);
    return message.code;
  }
  async function registration(user=sample,inviteCode){
    const data={...user,inviteCode:inviteCode||await invite()};
    if((await auth().health()).emailVerification){
      await auth().sendRegisterCode({email:user.email,inviteCode:data.inviteCode});
      data.code=await code('register',user.email.trim().toLowerCase());
    }
    return data;
  }
  const register=async(...args)=>auth().register(await registration(...args));
  await start();
  return {auth,mailer,token,adminSecret,authPepper,dataDir,assetsDir,request,post,start,stop,admin,create,invite,code,drain,
    register,registration,advance:ms=>{time+=ms;},get time(){return time;},get server(){return server;},
    get origin(){return origin;},get db(){return db;},
    one:(sql,...params)=>db.prepare(sql).get(...params),exec:sql=>db.exec(sql)};
}

test('migrations, flags, mode errors, no implicit legacy fallback or admin access',async t=>{
  const f=await setup(t,{mailer:null});
  assert.equal(f.one('SELECT count(*) n FROM schema_migrations').n,3);
  assert.equal(f.one("SELECT count(*) n FROM sqlite_schema WHERE type='table'").n,9);
  for(const params of [{requireEmail:'true'},{resendApiKey:key()},{authPepper:''},{adminSecret:'weak'},
    {authMode:'hybrid',token:'ms_'+key()},{authMode:'hybrid',legacyAccess:'invalid'},{publicOrigin:'http://public.invalid'}]){
    await f.start(params);
    await bad(f.auth().health(),'unavailable',{httpStatus:503});
    assert.equal((await f.request('/api/plan',{headers:bearer(f.token)})).status,503);
    await bad(f.auth().register({}),'unavailable');
  }
  await f.start({requireEmail:'false',planMaintenance:'false',adminSecret:undefined});
  assert.equal((await f.auth().health()).emailVerification,false);
  assert.equal((await f.post('/api/admin/users/list',{})).status,404);
  for(const flag of ['requireEmail','planMaintenance'])await assert.rejects(f.start({[flag]:'yes'}));
  await assert.rejects(f.start({authMode:'token'}));
  const {default:worker}=await import('../sync-server/src/worker.js');
  for(const env of [{},{AUTH_MODE:'account',SYNC_TOKEN:f.token},{AUTH_MODE:'token',AUTH_DB:{},SYNC_TOKEN:f.token}]){
    const r=await worker.fetch(new Request('https://test.invalid/api/health'),{...env,PLANS:{}});
    assert.equal(r.status,503);
  }
});

test('all server credentials are distinct even when dormant, at Node startup and per Worker request',async t=>{
  const f=await setup(t,{authMode:'token'});
  const {default:worker}=await import('../sync-server/src/worker.js');
  const secrets={token:f.token,adminSecret:f.adminSecret,authPepper:f.authPepper,resendApiKey:key()};
  const names=Object.keys(secrets);
  const cases=[];
  for(const [i,a] of names.entries()){
    for(const b of names.slice(i+1))cases.push({...secrets,[b]:secrets[a]});
  }
  cases.push({...secrets,adminSecret:hash(f.token)},{...secrets,token:hash(f.authPepper).toUpperCase()},
    {...secrets,adminSecret:f.token+'\ud800',authPepper:f.token+'\ud801'}); // different strings, identical UTF-8
  const env={PLANS:{},AUTH_KDF:{},MAIL_FROM:'noreply@example.test'};
  const checkWorker=async values=>{
    Object.assign(env,{SYNC_TOKEN:values.token,ADMIN_SECRET:values.adminSecret,
      AUTH_PEPPER:values.authPepper,RESEND_API_KEY:values.resendApiKey});
    return worker.fetch(new Request('https://test.invalid/api/health'),env,{waitUntil(){}});
  };
  for(const authMode of ['token','hybrid','account']){
    env.AUTH_MODE=authMode;
    if(authMode!=='token')env.AUTH_DB={prepare:()=>({all:()=>({results:[]})})};
    assert.equal((await checkWorker(secrets)).status,200);
    for(const values of cases){
      const wr=await checkWorker(values);
      assert.equal(wr.status,503);
      assert.deepEqual(await wr.json(),{error:'unavailable'});
      await f.start({authMode,...values});
      await bad(f.auth().health(),'unavailable',{httpStatus:503});
      const r=await f.post('/api/admin/users/list',{},bearer(values.token));
      assert.equal(r.status,503);
      assert.deepEqual(await r.json(),{error:'unavailable'});
      assert.equal((await f.request('/api/plan',{headers:bearer(values.token)})).status,503);
    }
    assert.equal((await checkWorker(secrets)).status,200);
  }
});

test('token HTTP and Upgrade trust only loopback, TLS or a direct proxy declaring HTTPS',async t=>{
  const f=await setup(t,{authMode:'token'});
  const remote='192.0.2.30';
  const probe=(address,{proto,encrypted=false,upgrade=false}={})=>new Promise((resolve,reject)=>{
    // Exercise the real listener without binding a test server to an external interface.
    f.server.prependOnceListener('connection',socket=>{
      Object.defineProperties(socket,{remoteAddress:{value:address},encrypted:{value:encrypted}});
    });
    const headers={...bearer(f.token),'X-Real-IP':'127.0.0.1','X-Forwarded-For':'127.0.0.1'};
    if(proto)headers['X-Forwarded-Proto']=proto;
    if(upgrade)Object.assign(headers,{Connection:'Upgrade',Upgrade:'websocket',
      'Sec-WebSocket-Version':'13','Sec-WebSocket-Key':randomBytes(16).toString('base64')});
    require('node:http').get(f.origin+(upgrade?'/api/ws':'/api/plan'),{agent:false,headers},res=>{
      let body='';
      res.setEncoding('utf8').on('data',chunk=>{body+=chunk;});
      res.on('end',()=>resolve([res.statusCode,JSON.parse(body).error]));
    }).on('error',reject);
  });
  const allowed=[404,'empty'],denied=[403,'forbidden_origin'];
  for(const local of ['127.0.0.1','::1','::ffff:127.0.0.1','localhost'])assert.deepEqual(await probe(local),allowed);
  assert.deepEqual(await probe(remote),denied);
  assert.deepEqual(await probe(remote,{upgrade:true}),denied);
  assert.deepEqual(await probe(remote,{proto:'https'}),denied);
  assert.deepEqual(await probe(remote,{encrypted:true}),allowed);
  await f.start({trustedProxy:remote,publicOrigin:'https://proxy.example.test'});
  for(const proto of [undefined,'http','https, http',['https','https']])assert.deepEqual(await probe(remote,{proto}),denied);
  assert.deepEqual(await probe('192.0.2.31',{proto:'https'}),denied);
  assert.deepEqual(await probe(remote,{proto:'https'}),allowed);
});

test('strict same-origin, request shapes, UTF-8 and streaming 16 KiB boundary',async t=>{
  const f=await setup(t),url=authPath+'login';
  for(const Origin of ['null','https://example.test',f.origin+', '+f.origin,f.origin+'/']){
    const r=await f.post(url,{}, {Origin,'X-Forwarded-Host':'example.test'});
    assert.equal(r.status,403);
  }
  assert.equal((await f.request('/api/health',{headers:{Origin:f.origin}})).status,200);
  assert.equal((await f.post('/api/admin/users/list',{}, {...bearer(f.adminSecret),Origin:f.origin})).status,403);
  assert.equal((await f.request('/api/health?x=1')).status,400);
  const method=await f.request(url);
  assert.equal(method.status,405);
  assert.equal(method.headers.get('allow'),'POST');
  for(const [body,status,code,headers] of [
    [Buffer.from([0xff]),400,'invalid_json'],['{',400,'invalid_json'],['null',400,'invalid_request'],
    ['[]',400,'invalid_request'],['{}',415,'unsupported_media_type',{'Content-Encoding':'gzip'}],
    ['{}',415,'unsupported_media_type',{'Content-Type':'text/plain'}],
    ['{}'+' '.repeat(16382),400,'invalid_request'],['{}'+' '.repeat(16383),413,'payload_too_large']
  ]){
    const r=await f.request(url,{method:'POST',body,headers:{'Content-Type':'application/json',...headers}});
    assert.equal(r.status,status);
    assert.deepEqual(await r.json(),{error:code});
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.headers.get('x-content-type-options'),'nosniff');
  }
  const stream=new ReadableStream({start(c){c.enqueue(Buffer.alloc(16384,32));c.enqueue(Buffer.of(32));c.close();}});
  assert.equal((await f.request(url,{method:'POST',headers:{'Content-Type':'application/json'},duplex:'half',body:stream})).status,413);
  for(const b of [{identifier:null,password},{identifier:'abc',password,spaceId:'personal-plan'},{identifier:'abc',password:1}])
    await bad(f.auth().login(b),'invalid_request');
  await bad(f.auth().resetPassword({method:'email',email,newPassword:password,code:'012345',identifier:'abc'}),'invalid_request');
  await bad(f.auth().resetPassword({method:'invalid'}),'invalid_request');
});

test('NFKC, email and Unicode validation, duplicate privacy, digests only and exact absolute expiry',async t=>{
  const f=await setup(t,{mailer:null});
  const inviteCode=await f.invite({maxUses:10}),a=f.auth();
  const user=await a.register({...sample,username:' ＡliＣＥ ',email:' Test+01@Example.TEST ',inviteCode:' '+inviteCode+' '});
  assert.deepEqual(user.user,{id:user.user.id,username:'AliCE',email,emailVerified:false});
  assert.deepEqual(Object.keys(user).sort(),['recoveryCode','token','user']);
  const dbUser=f.one('SELECT * FROM users');
  assert.ok(dbUser.password_hash===pbkdf2Sync(password,Buffer.from(dbUser.password_salt,'base64url'),100000,32,'sha256').toString('hex'));
  assert.ok(dbUser.recovery_hash===hash(user.recoveryCode));
  assert.ok(f.one('SELECT code_hash FROM invites').code_hash===hash(inviteCode));
  assert.ok(f.one('SELECT token_hash FROM sessions').token_hash===hash(user.token));
  assert.equal(dbUser.space_id,'user:'+dbUser.id);
  for(const duplicate of [{...other,username:'alice'}, {...other,email:email.toUpperCase()}])
    await bad(a.register({...duplicate,inviteCode}),'registration_unavailable');
  assert.equal(f.one('SELECT used FROM invites').used,1);
  for(const identifier of ['alice',' ALICE ',' Test+01@Example.test '])
    assert.equal((await a.login({identifier,password})).user.id,user.user.id);
  for(const identifier of ['a','ghost','a@b'])await bad(a.login({identifier,password}),'invalid_credentials');
  const logged=f.auth(user.token),expiry=(await logged.me()).expiresAt;
  assert.equal(Date.parse(expiry),f.time+30*day);
  f.advance(30*day-1);
  assert.equal((await logged.me()).expiresAt,expiry);
  f.advance(1);
  await bad(logged.me(),'unauthorized');
  await bad(a.me(),'missing_token');
});

test('new passwords count Unicode scalars and preserve spaces, no arbitrary ids or code when email is off',async t=>{
  const f=await setup(t,{mailer:null}),a=f.auth();
  const data={...sample,inviteCode:await f.invite()};
  for(const value of [' '.repeat(20),'a'.repeat(7),'🐚'.repeat(129),password+'\u007f',password+'\ud800']){
    assert.equal(Cloud.registrationError({...data,password:value}),'weak_password');
    await bad(a.register({...data,password:value}),'weak_password');
  }
  for(const extra of [{spaceId:'personal-plan'},{code:'012345'},{userId:randomUUID()}])
    await bad(a.register({...data,...extra}),'invalid_request');
  await bad(a.register({...data,username:'@bob'}),'invalid_username');
  const pwd=' '+'🐚'.repeat(7);
  assert.equal(Cloud.registrationError({...data,password:pwd}),null);
  await a.register({...data,password:pwd});
  await bad(a.login({identifier:email,password:pwd.trim()}),'invalid_credentials');
  await a.login({identifier:email,password:pwd});
  const {email:normalize}=await import('../sync-server/src/common.js');
  for(const raw of ['a..b@c.d','a.@c.d','.a@c.d','@a.b','a@@b.c','a@-b.c','a@a','a@域.名','a@a_.com',
    'a'.repeat(65)+'@a.b','a@'+'x'.repeat(64)+'.com'])assert.equal(normalize(raw),null);
});

test('8–128 Unicode code points also apply to password changes and both reset methods',async t=>{
  const f=await setup(t),user=await f.register(),a=f.auth(),active=f.auth(user.token);
  const seven='🍃'.repeat(7),eight=seven+'8';
  const change=newPassword=>active.changePassword({currentPassword:password,newPassword});
  await bad(change(seven),'weak_password');
  await change(eight);
  await a.login({identifier:email,password:eight});
  const recover=newPassword=>a.resetPassword({method:'recovery',identifier:email,recoveryCode:user.recoveryCode,newPassword});
  await bad(recover(seven),'weak_password');
  await recover('a'.repeat(8));
  f.advance(61000);
  await a.sendResetCode({email});
  const code=await f.code('reset');
  const reset=newPassword=>a.resetPassword({method:'email',email,code,newPassword});
  await bad(reset(seven),'weak_password');
  await reset(eight);
  const id=user.user.id;
  await f.admin('users/reset-password',{id,newPassword:seven},400);
  await f.admin('users/reset-password',{id,newPassword:'b'.repeat(8)});
  const last='🍃'.repeat(128);
  await f.auth((await a.login({identifier:email,password:'b'.repeat(8)})).token)
    .changePassword({currentPassword:'b'.repeat(8),newPassword:last});
  await a.login({identifier:email,password:last});
});

test('maintenance registration rejects a short password before checking the emailed code, then accepts a retry',async t=>{
  const origin='https://plan.example.com';
  const f=await setup(t,{authMode:'hybrid',legacyAccess:'readonly',planMaintenance:true,requireEmail:true,publicOrigin:origin});
  const inviteCode=await f.invite({bootstrap:true,boundEmail:email});
  const body=await f.registration(sample,inviteCode);
  const short={...body,password:'🌊'.repeat(7)};
  assert.equal(Cloud.registrationError(short),'weak_password');
  await bad(f.auth().register(short),'weak_password',{httpStatus:400});
  const bucket=f.one('SELECT count FROM auth_rate_limits WHERE reset_at=?',f.time+15*60000);
  assert.equal(bucket.count,1);
  assert.equal(f.one('SELECT COUNT(*) AS n FROM auth_rate_limits WHERE reset_at=?',f.time+15*60000).n,1);
  assert.equal(f.one('SELECT attempts FROM email_codes').attempts,0);
  assert.equal(f.one('SELECT used FROM invites').used,0);
  assert.equal(f.one('SELECT COUNT(*) AS n FROM users').n,0);
  body.password=short.password+' ';
  assert.equal(Cloud.registrationError(body),null);
  const reply=await f.post(authPath+'register',body,{Origin:origin});
  assert.equal(reply.status,201);
  const result=await reply.json();
  assert.ok(result.user.emailVerified&&/^mr_[\w-]{32}$/.test(result.recoveryCode));
  assert.equal(f.one('SELECT status FROM email_codes').status,'spent');
  assert.equal(f.one('SELECT used FROM invites').used,1);
  assert.equal(f.one('SELECT space_id FROM users').space_id,'personal-plan');
});

test('invalid and revoked invitations reserve nothing, expiry and unique bootstrap ownership',async t=>{
  const f=await setup(t,{planMaintenance:true}), a=f.auth();
  const bootstrap={bootstrap:true,boundEmail:email};
  const first=await f.create(bootstrap);
  await f.create(bootstrap,409);
  await f.create({...bootstrap,maxUses:2},400);
  await f.create({...bootstrap,expiresAt:new Date(f.time+1800001).toISOString()},400);
  await f.create({boundEmail:email},400);
  await f.create({expiresAt:new Date(f.time+365*day+1).toISOString()},400);
  for(const [inviteCode,target] of [[first.inviteCode,other.email],['mi_'+key(),email]])
    await bad(a.sendRegisterCode({email:target,inviteCode}),'invalid_invite');
  f.advance(20*60000);
  await bad(a.sendRegisterCode({email,inviteCode:first.inviteCode}),'invalid_invite');
  await f.create(bootstrap,409);
  for(let i=0;i<2;i++)await f.admin('invites/revoke',{id:first.invite.id});
  const next=await f.create(bootstrap);
  await f.admin('invites/revoke',{id:next.invite.id});
  await bad(a.sendRegisterCode({email,inviteCode:next.inviteCode}),'invalid_invite');
  assert.equal(f.mailer.messages.length,0);
  assert.equal(f.one('SELECT count(*) n FROM mail_reservations').n,0);
  assert.equal(f.one('SELECT count(*) n FROM email_codes').n,0);
  assert.equal(f.one('SELECT count(*) n FROM auth_rate_limits').n,2);
  const owner=await f.register(sample,await f.invite(bootstrap));
  await f.admin('users/disable',{id:owner.user.id});
  await f.create(bootstrap,409);
});

test('bootstrap issue and redemption require maintenance without legacy writes, then lock both PUT gates',async t=>{
  const f=await setup(t,{authMode:'hybrid',mailer:null});
  const bootstrap={bootstrap:true,boundEmail:email};
  const readwrite={authMode:'hybrid',legacyAccess:'readwrite'};
  const {authorizeCommit}=await import('../sync-server/src/protocol.js');
  const commit=()=>authorizeCommit({...readwrite,db:{all:(sql,...args)=>f.db.prepare(sql).all(...args)}},
    {kind:'token',spaceId:'personal-plan'});
  const put=(token,rev)=>f.request('/api/plan',{method:'PUT',body:'{"version":1,"tasks":[]}',
    headers:{...bearer(token),...(rev?{'If-Match':rev}:{'If-None-Match':'*'})}});
  await f.start(readwrite);
  const before=await put(f.token);
  assert.equal(before.status,200);
  const rev=before.headers.get('etag');
  assert.equal(await commit(),undefined);
  const closed=[readwrite,{...readwrite,planMaintenance:true},{authMode:'hybrid'},{authMode:'account'},
    {authMode:'account',planMaintenance:true,legacyAccess:'readwrite'}];
  for(const opts of closed){
    await f.start(opts);
    assert.deepEqual(await f.create(bootstrap,409),{error:'bootstrap_unavailable'});
  }
  assert.equal(f.one('SELECT count(*) n FROM invites').n,0);
  await f.start({authMode:'account',planMaintenance:true});
  const inviteCode=await f.invite(bootstrap);
  for(const opts of closed){
    await f.start(opts);
    await bad(f.auth().register({...sample,inviteCode}),'bootstrap_unavailable',{httpStatus:409});
  }
  assert.equal(f.one('SELECT used FROM invites').used,0);
  assert.equal(f.one('SELECT count(*) n FROM users').n,0);
  f.advance(15*60000);
  await f.start({planMaintenance:true});
  const owner=await f.register(sample,inviteCode);
  await f.start(readwrite);
  for(const response of [await put(f.token,rev),await commit(),
    await f.request('/api/plan',{method:'PUT',headers:bearer(f.token)})]){
    assert.equal(response.status,403);
    assert.deepEqual(await response.json(),{error:'legacy_read_only'});
  }
  assert.equal((await f.request('/api/plan',{headers:bearer(f.token)})).headers.get('etag'),rev);
  assert.equal((await put(owner.token,rev)).status,200);
});

test('leading zero rejection sampling, resend, 60 s cooldown, exact expiry and 5 attempts',async t=>{
  const f=await setup(t),a=f.auth(),inviteCode=await f.invite({maxUses:3});
  const real=crypto.getRandomValues.bind(crypto);
  const draws=[4294000000,1234,1234,5678];
  t.mock.method(crypto,'getRandomValues',array=>{
    if(array instanceof Uint32Array&&draws.length){array[0]=draws.shift();return array;}
    return real(array);
  });
  const send=()=>a.sendRegisterCode({email,inviteCode});
  await send();
  const code=await f.code('register');
  assert.ok(code==='001234');
  const old=f.one('SELECT * FROM email_codes');
  assert.equal(old.code_hash.length,64);
  assert.equal(old.attempts,0);
  f.advance(59999);
  await bad(send(),'rate_limited',{retryAfter:1});
  f.advance(1);
  await send();
  const next=await f.code('register');
  assert.ok(next==='005678');
  const data={...sample,inviteCode,code};
  for(let i=0;i<5;i++)await bad(a.register(data),'invalid_code');
  const spent=f.one('SELECT * FROM email_codes');
  assert.equal(spent.status,'spent');
  assert.equal(spent.attempts,5);
  assert.equal(spent.consumed_at,f.time);
  assert.notEqual(old.salt,spent.salt);
  f.advance(15*60000);
  // Use a fresh long-lived invite to isolate the challenge boundary.
  const long=await f.invite({expiresAt:new Date(f.time+day).toISOString()});
  const later=await f.registration(sample,long);
  f.advance(600000);
  await bad(a.register(later),'invalid_code');
  assert.equal(f.one('SELECT attempts FROM email_codes').attempts,0);
});

test('competing last-use registrations, injected mid-transaction failure and CAS conflicts never partially consume',async t=>{
  const f=await setup(t),a=f.auth(),inviteCode=await f.invite();
  const candidates=await Promise.all([sample,other].map(user=>f.registration(user,inviteCode)));
  f.exec("CREATE TRIGGER fault BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'injected'); END;");
  await bad(a.register(candidates[0]),'unavailable');
  assert.equal(f.one('SELECT count(*) n FROM users').n,0);
  assert.equal(f.one('SELECT used FROM invites').used,0);
  assert.equal(f.one("SELECT count(*) n FROM email_codes WHERE status='sent'").n,2);
  assert.equal(f.one('SELECT count(*) n FROM tx_guard').n,0);
  f.exec('DROP TRIGGER fault');
  const results=await Promise.allSettled(candidates.map(user=>a.register(user)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'invalid_invite');
  assert.equal(f.one('SELECT count(*) n FROM users').n,1);
  assert.equal(f.one('SELECT used FROM invites').used,1);
  assert.equal(f.one("SELECT count(*) n FROM email_codes WHERE status='spent'").n,1);
});

test('change-password, current/all logout and racing recovery reset rotate exactly the right credentials',async t=>{
  const f=await setup(t,{mailer:null}),a=f.auth(),registered=await f.register(),active=f.auth(registered.token);
  const login=(pass=password)=>a.login({identifier:email,password:pass});
  const second=f.auth((await login()).token);
  await active.logout();
  await bad(active.me(),'unauthorized');
  await second.me();
  const third=f.auth((await login()).token);
  await second.logoutAll();
  for(const c of [second,third])await bad(c.me(),'unauthorized');
  const current=f.auth((await login()).token),newPassword=password+'!';
  await bad(current.changePassword({currentPassword:'wrong',newPassword}),'invalid_credentials');
  const salt=f.one('SELECT password_salt FROM users').password_salt;
  await current.changePassword({currentPassword:password,newPassword});
  await bad(login(),'invalid_credentials');
  await bad(current.me(),'unauthorized');
  assert.notEqual(f.one('SELECT password_salt FROM users').password_salt,salt);
  const newer=f.auth((await login(newPassword)).token);
  const reset=()=>a.resetPassword({method:'recovery',identifier:'Alice',recoveryCode:' '+registered.recoveryCode+' ',newPassword:password});
  const results=await Promise.allSettled([reset(),reset()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'invalid_reset');
  await bad(reset(),'invalid_reset');
  await bad(newer.me(),'unauthorized');
  await login();
});

test('mail disabled, later verification, no recovery before verification, stale codes and atomic email reset',async t=>{
  const f=await setup(t,{mailer:null});
  const {token,recoveryCode}=await f.register();
  const old=f.auth(token);
  for(const fn of [()=>old.sendVerifyCode(),()=>old.verifyEmail({code:'012345'}),()=>old.sendResetCode({email}),
    ()=>old.sendRegisterCode({}),()=>old.resetPassword({method:'email',email,code:'012345',newPassword:password})])
    await bad(fn(),'email_disabled');
  await f.start({mailer:f.mailer});
  const a=f.auth(token);
  assert.deepEqual(await a.sendResetCode({email}),accepted);
  await f.drain();
  assert.equal(f.mailer.messages.length,0);
  await bad(a.sendVerifyCode(),'rate_limited',{retryAfter:60});
  f.advance(60000);
  await a.sendVerifyCode();
  const code=await f.code('verify');
  const reset=value=>a.resetPassword({method:'email',email,code:value,newPassword:password+'!'});
  await bad(reset(code),'invalid_reset');
  await bad(a.verifyEmail({code:wrong(code)}),'invalid_code');
  assert.equal((await a.verifyEmail({code})).user.emailVerified,true);
  await bad(a.sendVerifyCode(),'already_verified');
  f.advance(60000);
  await a.sendResetCode({email});
  const stale=await f.code('reset');
  await a.changePassword({currentPassword:password,newPassword:password});
  await bad(reset(stale),'invalid_reset');
  f.advance(60000);
  await a.sendResetCode({email});
  const latest=await f.code('reset');
  const results=await Promise.allSettled([reset(latest),reset(latest)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'invalid_reset');
  await bad(a.resetPassword({method:'recovery',identifier:email,recoveryCode,newPassword:password}),'invalid_reset');
  await a.login({identifier:email,password:password+'!'});
});

test('reset privacy never waits for delivery, hides cooldown, missing users, disabled users and provider failures',{timeout:6000},async t=>{
  const f=await setup(t), {user}=await f.register(),a=f.auth();
  f.advance(60000);
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  f.mailer.send=async()=>{started.resolve();await gate.promise;throw Error('provider offline');};
  const request=async target=>{
    const r=await f.post(authPath+'send-reset-code',{email:target});
    assert.equal(r.status,202);
    assert.equal(r.headers.get('retry-after'),null);
    assert.deepEqual(await r.json(),accepted);
    return ['content-type','cache-control','x-content-type-options'].map(k=>r.headers.get(k));
  };
  const headers=await request(email);
  await started.promise;
  assert.deepEqual(await request(email),headers);
  for(let i=0;i<6;i++)assert.deepEqual(await request('unknown@example.test'),headers);
  gate.resolve();
  await f.drain();
  assert.equal(f.one("SELECT status FROM email_codes WHERE purpose='reset'").status,'failed');
  f.advance(60000);
  await f.admin('users/disable',{id:user.id});
  assert.deepEqual(await request(email),headers);
  await f.drain();
  assert.equal(f.one("SELECT count(*) n FROM mail_reservations WHERE purpose='reset'").n,1);
  await bad(a.login({identifier:email,password}),'invalid_credentials');
});

test('a delayed reset reservation cannot replace or send over a newer cooldown generation',{timeout:6000},async t=>{
  const f=await setup(t),a=f.auth();
  await f.register();
  f.advance(60000);
  const held=Promise.withResolvers(),resume=Promise.withResolvers(),delivered=Promise.withResolvers();
  const sign=crypto.subtle.sign.bind(crypto.subtle),send=f.mailer.send;
  let first=true;
  t.mock.method(crypto.subtle,'sign',async(algorithm,key,data)=>{
    if(first&&new TextDecoder().decode(data).startsWith('["reset",')){
      first=false;
      held.resolve();
      await resume.promise;
    }
    return sign(algorithm,key,data);
  });
  f.mailer.send=async message=>{await send(message);delivered.resolve(message);};
  let newer;
  try{
    assert.deepEqual(await a.sendResetCode({email}),accepted);
    await held.promise;
    f.advance(60000);
    assert.deepEqual(await a.sendResetCode({email}),accepted);
    newer=await delivered.promise;
  }finally{resume.resolve();}
  await f.drain();
  assert.equal(f.mailer.messages.filter(m=>m.purpose==='reset').length,1);
  assert.equal(f.one("SELECT count(*) n FROM mail_reservations WHERE purpose='reset'").n,1);
  assert.equal(f.one("SELECT id FROM email_codes WHERE purpose='reset' AND status='sent'").id,newer.challengeId);
  assert.equal((await a.resetPassword({method:'email',email,code:newer.code,newPassword:password+'!'})).ok,true);
});

test('late delivery cannot mark a replacement sent and provider failure costs a reservation',async t=>{
  const f=await setup(t),a=f.auth(),inviteCode=await f.invite();
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  f.mailer.send=async m=>{
    if(!f.mailer.messages.length){f.mailer.messages.push(m);started.resolve();await gate.promise;}
    else throw Error('test');
  };
  await a.sendRegisterCode({email,inviteCode});
  await started.promise;
  const first=f.one('SELECT id FROM email_codes');
  f.advance(60000);
  await a.sendRegisterCode({email,inviteCode});
  gate.resolve();
  await f.drain();
  const next=f.one('SELECT * FROM email_codes');
  assert.notEqual(first.id,next.id);
  assert.equal(next.status,'failed');
  assert.equal(f.one('SELECT count(*) n FROM mail_reservations').n,2);
  await bad(a.register({...sample,inviteCode,code:f.mailer.messages[0].code}),'invalid_code');
  await bad(a.sendRegisterCode({email,inviteCode}),'rate_limited',{retryAfter:60});
});

test('budget reservation is exclusive at 60 registrations, 90 daily and 2700 monthly with rolling reset',async t=>{
  const f=await setup(t),a=f.auth(),inviteCode=await f.invite({maxUses:50,expiresAt:new Date(f.time+7*day).toISOString()});
  const insert=f.db.prepare('INSERT INTO mail_reservations VALUES(?,?,?)');
  const fill=(count,purpose,age=0)=>{f.exec('BEGIN');for(let i=0;i<count;i++)insert.run(randomUUID(),purpose,f.time-age);f.exec('COMMIT');};
  const send=target=>a.sendRegisterCode({email:target,inviteCode});
  fill(59,'register');
  const result=await Promise.allSettled([send(email),send(other.email)]);
  assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(result.find(r=>r.status==='rejected').reason.retryAfter,86400);
  await f.drain();
  assert.equal(f.one('SELECT count(*) n FROM mail_reservations').n,60);
  f.advance(day);
  fill(90,'reset');
  await bad(send(email),'rate_limited',{retryAfter:86400});
  assert.deepEqual(await a.sendResetCode({email:other.email}),accepted);
  await f.drain();
  f.exec('DELETE FROM mail_reservations');
  fill(2700,'reset',30*day);
  await bad(send(email),'rate_limited',{retryAfter:86400});
  f.advance(day);
  await send(email);
  await f.drain();
  assert.equal(f.mailer.messages.length,2);
});

test('independent HMAC buckets for IP, email, invitation and user alias; rejecting does not slide',async t=>{
  const f=await setup(t),a=f.auth();
  const {ipKey}=await import('../sync-server/src/database.js');
  assert.equal(ipKey('::ffff:127.0.0.1'),ipKey('127.0.0.1'));
  assert.equal(ipKey('2001:db8::10'),ipKey('2001:0db8:0:0:abcd::123'));
  const inviteCode=await f.invite({maxUses:20,expiresAt:new Date(f.time+7*day).toISOString()});
  const send=target=>a.sendRegisterCode({email:target,inviteCode});
  for(let i=0;i<5;i++){await send(email);await f.drain();f.advance(60000);}
  await bad(send(email),'rate_limited',{retryAfter:3300});
  for(let i=0;i<5;i++)await send('user'+i+'@example.test');
  await bad(send(other.email),'rate_limited',{retryAfter:3300});
  for(let i=0;i<3;i++)await a.sendResetCode({email:'missing'+i+'@example.test'});
  await bad(a.sendResetCode({email}),'rate_limited',{retryAfter:3300});
  f.advance(3300000);
  await send(email);
  await f.drain();
  const code=await f.code('register');
  await a.register({...sample,inviteCode,code});
  for(let i=0;i<10;i++)await bad(a.login({identifier:'Alice',password:'bad'}),'invalid_credentials');
  await bad(a.login({identifier:'alice',password}),'rate_limited',{retryAfter:900});
  await bad(a.login({identifier:email,password}),'invalid_credentials');
  f.advance(900000);
  await a.login({identifier:'ALICE',password});
  assert.ok(f.db.prepare('SELECT bucket FROM auth_rate_limits').all().every(r=>/^[a-f0-9]{64}$/.test(r.bucket)));
});

test('malformed identifiers cannot exhaust the login or reset bucket of username Invalid',async t=>{
  const f=await setup(t,{mailer:null}),a=f.auth();
  const {user,recoveryCode}=await f.register({...sample,username:'Invalid'});
  const malformed=()=>a.login({identifier:'!',password});
  for(let i=0;i<10;i++)await bad(malformed(),'invalid_credentials');
  await bad(malformed(),'rate_limited');
  assert.equal((await a.login({identifier:'INVALID',password})).user.id,user.id);
  const reset=identifier=>a.resetPassword({method:'recovery',identifier,recoveryCode,newPassword:password+'!'});
  for(let i=0;i<8;i++)await bad(reset('!'),'invalid_reset');
  await bad(reset('!'),'rate_limited');
  assert.equal((await reset('Invalid')).ok,true);
});

test('Resend adapter uses fixed HTTPS endpoint, safe template, idempotency and no redirects',async t=>{
  const {resend}=await import('../sync-server/src/mail.js');
  const apiKey=key(),from='Meridian <no-reply@example.test>',mailer=resend(apiKey,from);
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push({url,options});
    return new Response(null,{status:calls.length===3?302:202});
  });
  for(const purpose of ['register','reset','verify']){
    const challengeId=randomUUID();
    const promise=mailer.send({purpose,to:email,challengeId,code:'012345',expiresIn:600});
    if(purpose==='verify')await assert.rejects(promise);
    else await promise;
    const {url,options}=calls.at(-1);
    assert.equal(url,'https://api.resend.com/emails');
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'manual');
    assert.equal(options.headers['User-Agent'],'Meridian/2.0');
    assert.ok(options.headers.Authorization==='Bearer '+apiKey);
    assert.equal(options.headers['Idempotency-Key'],challengeId);
    assert.ok(options.signal instanceof AbortSignal);
    const body=JSON.parse(options.body);
    assert.deepEqual(Object.keys(body).sort(),['from','subject','text','to']);
    assert.deepEqual(body.to,[email]);
    assert.ok(body.text.includes('012345')&&body.text.includes('10 分钟')&&!body.text.includes(challengeId));
  }
});

test('Resend redirects and exceptions fail delivery with only sanitized diagnostics',async t=>{
  const f=await setup(t,{mailer:null,resendApiKey:key(),mailFrom:'Meridian <no-reply@example.test>'});
  const a=f.auth(),inviteCode=await f.invite();
  const calls=[],logs=[];
  t.mock.method(console,'error',(...args)=>logs.push(args));
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push([url,options.redirect]);
    if(calls.length===1)return new Response('private response',{status:302,headers:{Location:'https://redirect.invalid/'}});
    if(calls.length===2)throw new TypeError(options.body);
    if(calls.length===3)throw new DOMException(options.body,'TimeoutError');
    throw Object.assign(new Error(options.body),{name:options.headers.Authorization});
  });
  for(const [i,code] of ['http_302','TypeError','TimeoutError','Error'].entries()){
    assert.deepEqual(await a.sendRegisterCode({email,inviteCode}),accepted);
    await f.drain();
    assert.equal(f.one('SELECT status FROM email_codes').status,'failed');
    assert.equal(calls.length,i+1);
    assert.deepEqual(calls[i],['https://api.resend.com/emails','manual']);
    assert.deepEqual(logs.splice(0),[['meridian_mail_failed','register',code]]);
    f.advance(60000);
  }
});

test('all admin CLI commands, bootstrap confirmation, idempotence, pagination and TTY-only issuance',async t=>{
  const f=await setup(t,{mailer:null,planMaintenance:true});
  const env={ADMIN_ORIGIN:f.origin,ADMIN_SECRET:f.adminSecret};
  const expires=new Date(f.time+600000).toISOString();
  async function cli(args,expected=0,extra={}){
    const output=[],errors=[];
    const exit=await main(args,{env,tty:true,read:async()=>password,write:s=>output.push(s),warn:s=>errors.push(s),...extra});
    assert.equal(exit,expected);
    assert.equal(output.length,exit?0:1);
    assert.equal(errors.length,exit?1:0);
    assert.ok(!output.join('').includes(f.adminSecret));
    return output.length?JSON.parse(output[0]):errors[0];
  }
  const create=['invite-create','--expires-at',expires];
  await cli(create,2,{tty:false});
  await cli(['invite-create'],2);
  await cli([...create,'--bootstrap','--bound-email',email],2,{read:async()=>other.email});
  const bootstrap=await cli([...create,'--bootstrap','--bound-email',email],0,{read:async()=>email});
  for(let i=0;i<2;i++)await cli(['invite-revoke','--id',bootstrap.id]);
  const {inviteCode}=await cli([...create,'--max-uses','2','--note','testing']);
  const {user,token,recoveryCode}=await f.register(sample,inviteCode);
  const id=['--id',user.id];
  const list=await cli(['user-list']);
  assert.equal(list.items[0].legacyOwner,false);
  assert.deepEqual(Object.keys(list.items[0]).sort(),['createdAt','disabled','email','emailVerified','id','legacyOwner','username']);
  for(let i=0;i<2;i++)await cli(['user-disable',...id]);
  await bad(f.auth(token).me(),'unauthorized');
  for(let i=0;i<2;i++)await cli(['user-enable',...id]);
  await bad(f.auth(token).me(),'unauthorized');
  const a=f.auth((await f.auth().login({identifier:email,password})).token);
  await cli(['user-reset',...id,'--new-password','disallowed'],2);
  const reset=await cli(['user-reset',...id]);
  await bad(a.me(),'unauthorized');
  const logged=f.auth((await f.auth().login({identifier:email,password})).token);
  const rotated=await cli(['user-recovery',...id]);
  await bad(logged.me(),'unauthorized');
  assert.ok(reset.recoveryCode!==rotated.recoveryCode&&recoveryCode!==rotated.recoveryCode);
  await bad(logged.resetPassword({method:'recovery',identifier:email,recoveryCode:reset.recoveryCode,newPassword:password}),'invalid_reset');
  assert.equal(await cli(['user-recovery','--id',randomUUID()],1),'not_found');
  assert.equal(await cli(['user-list'],1,{env:{...env,ADMIN_SECRET:token}}),'admin_forbidden');
  await cli(['user-list'],2,{env:{...env,ADMIN_ORIGIN:'http://example.test'}});
  for(let i=0;i<49;i++)await f.invite();
  const page=await cli(['invite-list']);
  assert.equal(page.items.length,50);
  assert.equal(page.next,page.items[49].id);
  assert.equal((await cli(['invite-list','--after',page.next])).items.length,1);
  assert.ok(!JSON.stringify(page).includes(inviteCode));
});

test('admin CLI rejects malformed successes without echoing data to a pipe or terminal',async t=>{
  const env={ADMIN_ORIGIN:'https://example.test',ADMIN_SECRET:key()};
  const id=randomUUID(),date=new Date(Date.now()+60000).toISOString(),privateText=key();
  const invite={id,maxUses:1,used:0,expiresAt:date,note:'',bootstrap:false,boundEmail:null,revokedAt:null};
  const user={id,username:'Alice',email,emailVerified:true,disabled:false,legacyOwner:false,createdAt:date};
  const list=['user-list'],create=['invite-create','--expires-at',date];
  let response;
  t.mock.method(globalThis,'fetch',async()=>response);
  for(const [args,data,status=200] of [
    [list,privateText],[list,null],[list,[privateText]],[list,{items:privateText,next:null}],
    [list,{items:[{...user,disabled:0}],next:null}],[list,{items:[user],next:privateText}],
    [list,{items:[],next:null,unexpected:privateText}],[list,{items:[],next:null},202],
    [['invite-list'],{items:[{...invite,maxUses:'1'}],next:null}],
    [['invite-revoke','--id',id],{ok:'true'}],[['user-enable','--id',id],{ok:true,extra:privateText}],
    [create,{invite:privateText,inviteCode:'mi_'+'A'.repeat(32)},201],
    [create,{invite,inviteCode:'mi_'+'A'.repeat(32)}],[create,{invite,inviteCode:privateText},201],
    [['user-recovery','--id',id],{ok:false,recoveryCode:'mr_'+'A'.repeat(32)}],
    [['user-reset','--id',id],{ok:true,recoveryCode:123}],[list,undefined]
  ]){
    response=data===undefined?new Response('{'):Response.json(data,{status});
    const output=[],errors=[];
    const exit=await main(args,{env,tty:!args[0].endsWith('-list'),read:async()=>password,
      write:s=>output.push(s),warn:s=>errors.push(s)});
    assert.equal(exit,1);
    assert.equal(output.length,0);
    assert.deepEqual(errors,['invalid_response']);
  }
});

test('token → readonly maintenance → account → rollback → restart preserves exact personal snapshot and ETag',async t=>{
  const f=await setup(t,{authMode:'token',mailer:null});
  const body=' {\r\n  "version": 1,\n "tasks": [], "未知": "🐚\\u3000" }\n';
  const put=(token,rev)=>f.request('/api/plan',{method:'PUT',body,headers:{...bearer(token),...(rev?{'If-Match':rev}:{'If-None-Match':'*'})}});
  await bad(f.auth().login({}),'not_found');
  const oldGet=(token=f.token)=>f.request('/api/plan',{headers:bearer(token)});
  const issue=()=>f.request('/api/events',{headers:{...bearer(f.token),Accept:'application/json'}});
  const rev=(await put(f.token)).headers.get('etag');
  assert.ok(rev);
  const original=await fs.readFile(path.join(f.dataDir,'plan.json'));
  const ticket=(await (await issue()).json()).ticket;
  const hybrid={authMode:'hybrid',planMaintenance:true};
  await f.start(hybrid);
  assert.equal((await put(f.token,rev)).status,503);
  assert.equal((await issue()).status,503);
  const owner=await f.register(sample,await f.invite({bootstrap:true,boundEmail:email}));
  const regular=await f.register(other);
  const verify=async()=>{
    const r=await oldGet(owner.token);
    assert.equal(r.headers.get('etag'),rev);
    const text=await r.text();
    assert.equal(hash(text),hash(body));
    assert.equal(Buffer.byteLength(text),Buffer.byteLength(body));
    assert.equal((await f.request('/api/plan',{headers:{...bearer(owner.token),'If-None-Match':rev}})).status,304);
    assert.equal((await oldGet(regular.token)).status,404);
    assert.ok(original.equals(await fs.readFile(path.join(f.dataDir,'plan.json'))));
  };
  await verify();
  assert.equal((await put(owner.token,rev)).status,503);
  await bad(Cloud.createClient({baseUrl:f.origin,token:owner.token}).webSocketUrl(),'unavailable');
  await f.start({authMode:'account',planMaintenance:true});
  assert.equal((await oldGet()).status,401);
  assert.equal((await issue()).status,401);
  assert.equal((await f.request('/api/events?ticket='+ticket)).status,401);
  await verify();
  await f.start({authMode:'hybrid'});
  assert.equal((await oldGet()).status,200);
  assert.equal((await put(f.token,rev)).status,403);
  await f.admin('users/disable',{id:owner.user.id});
  assert.equal((await oldGet()).status,401);
  await f.admin('users/enable',{id:owner.user.id});
  await f.start({authMode:'account',token:undefined});
  owner.token=(await f.auth().login({identifier:email,password})).token;
  await verify();
});

test('every guarded workflow rolls back at the final statement, preserving budget, challenges, identity and sessions',async t=>{
  const f=await setup(t),a=f.auth();
  const fault=()=>f.exec("CREATE TRIGGER fault BEFORE DELETE ON tx_guard BEGIN SELECT RAISE(ABORT,'fault'); END;");
  const recover=()=>{f.exec('DROP TRIGGER fault');assert.equal(f.one('SELECT count(*) n FROM tx_guard').n,0);};
  fault();
  await f.create({},503);
  assert.equal(f.one('SELECT count(*) n FROM invites').n,0);
  recover();
  const inviteCode=await f.invite();
  fault();
  await bad(a.sendRegisterCode({email,inviteCode}),'unavailable');
  assert.equal(f.one('SELECT count(*) n FROM mail_reservations').n,0);
  assert.equal(f.one('SELECT count(*) n FROM email_codes').n,0);
  recover();
  const fields=await f.registration(sample,inviteCode);
  fault();
  await bad(a.register(fields),'unavailable');
  assert.equal(f.one('SELECT used FROM invites').used,0);
  assert.equal(f.one('SELECT status FROM email_codes').status,'sent');
  assert.equal(f.one('SELECT count(*) n FROM sessions').n,0);
  recover();
  const {user,token,recoveryCode}=await a.register(fields),active=f.auth(token);
  const before=f.one('SELECT * FROM users');
  f.advance(60000);
  await active.sendResetCode({email});
  const code=await f.code('reset');
  fault();
  await bad(active.changePassword({currentPassword:password,newPassword:password+'xx'}),'unavailable');
  await bad(active.logoutAll(),'unavailable');
  await bad(a.resetPassword({method:'email',email,code,newPassword:password}),'unavailable');
  await bad(a.resetPassword({method:'recovery',identifier:email,recoveryCode,newPassword:password}),'unavailable');
  for(const path of ['disable','rotate-recovery','reset-password'])
    await f.admin('users/'+path,{id:user.id,...(path==='reset-password'?{newPassword:password}:{})},503);
  assert.ok(JSON.stringify(before)===JSON.stringify(f.one('SELECT * FROM users')));
  assert.equal(f.one("SELECT status FROM email_codes WHERE purpose='reset'").status,'sent');
  assert.equal((await active.me()).user.id,user.id);
  recover();
  await f.start({mailer:null});
  const unverified=await f.register(other);
  await f.start();
  const verify=f.auth(unverified.token);
  await verify.sendVerifyCode();
  const verifyCode=await f.code('verify',other.email);
  fault();
  await bad(verify.verifyEmail({code:verifyCode}),'unavailable');
  assert.equal((await verify.me()).user.emailVerified,false);
  assert.equal(f.one("SELECT status FROM email_codes WHERE purpose='verify'").status,'sent');
  recover();
  assert.equal((await verify.verifyEmail({code:verifyCode})).user.emailVerified,true);
});

test('fifth wrong attempt racing a correct code cannot bypass final CAS or spend an expired invitation',async t=>{
  const f=await setup(t);
  const fields=await f.registration();
  f.exec('UPDATE email_codes SET attempts=4');
  const attempt=data=>f.auth().register(data);
  const [right,invalid]=await Promise.allSettled([attempt(fields),attempt({...fields,code:wrong(fields.code)})]);
  assert.equal(invalid.reason.code,'invalid_code');
  const result=f.one('SELECT attempts,status FROM email_codes');
  assert.equal(result.status,'spent');
  assert.equal(f.one('SELECT used FROM invites').used,right.status==='fulfilled'?1:0);
  assert.equal(f.one('SELECT count(*) n FROM users').n,result.attempts===5?0:1);
  if(right.status==='rejected')assert.equal(right.reason.code,'invalid_code');
  const later=await f.registration(other);
  const invite=f.one('SELECT invite_id FROM email_codes WHERE email=?',other.email);
  await f.admin('invites/revoke',{id:invite.invite_id});
  await bad(attempt(later),'invalid_invite');
  assert.equal(f.one('SELECT status FROM email_codes WHERE email=?',other.email).status,'sent');
});

test('long PUT loses authorization after logout, disabled owner terminates SSE and no partial snapshot appears',async t=>{
  const f=await setup(t,{mailer:null,authMode:'hybrid',planMaintenance:true});
  const {token,user}=await f.register(sample,await f.invite({bootstrap:true,boundEmail:email}));
  await f.start({planMaintenance:false});
  const sse=await f.request('/api/events',{headers:bearer(f.token)});
  const stream=sse.body.getReader();
  await stream.read();
  const gate=Promise.withResolvers(), ready=Promise.withResolvers();
  const body=new ReadableStream({async start(controller){
    controller.enqueue(Buffer.from('{"version":1,'));
    ready.resolve();
    await gate.promise;
    controller.enqueue(Buffer.from('"tasks":[]}'));
    controller.close();
  }});
  const pending=f.request('/api/plan',{method:'PUT',headers:{...bearer(token),'If-None-Match':'*'},body,duplex:'half'});
  await ready.promise;
  await f.auth(token).logout();
  gate.resolve();
  assert.equal((await pending).status,401);
  assert.equal((await f.request('/api/plan',{headers:bearer(f.token)})).status,404);
  await f.admin('users/disable',{id:user.id});
  assert.equal((await stream.read()).done,true);
  assert.equal((await f.request('/api/events',{headers:bearer(f.token)})).status,401);
});

test('data and asset roots are disjoint in both directions, directory links and corrupt snapshots fail closed',async t=>{
  const f=await setup(t,{mailer:null});
  await f.stop();
  await assert.rejects(createServer({token:f.token,dataDir:path.join(f.assetsDir,'data'),assetsDir:f.assetsDir}));
  await assert.rejects(createServer({token:f.token,dataDir:path.dirname(f.assetsDir),assetsDir:f.assetsDir}));
  await f.start();
  const {token}=await f.register();
  const linked=path.join(f.dataDir,'spaces');
  await fs.symlink(f.assetsDir,linked,'junction');
  const put=()=>f.request('/api/plan',{method:'PUT',headers:{...bearer(token),'If-None-Match':'*'},body:'{"version":1,"tasks":[]}'});
  assert.equal((await put()).status,503);
  assert.equal((await fs.readdir(f.assetsDir)).length,0);
  await fs.unlink(linked);
  assert.equal((await put()).status,200);
  await f.stop();
  await fs.writeFile(path.join(f.dataDir,'plan.json'),'{');
  await assert.rejects(f.start());
});

test('POSIX startup rejects group or other access to existing directories, SQLite and snapshots',async t=>{
  const f=await setup(t,{authMode:'hybrid',legacyAccess:'readwrite',mailer:null});
  const {user,token}=await f.register();
  for(const credential of [f.token,token]){
    const r=await f.request('/api/plan',{method:'PUT',headers:{...bearer(credential),'If-None-Match':'*'},
      body:'{"version":1,"tasks":[]}'});
    assert.equal(r.status,200);
  }
  await f.stop();
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  const windows=process.platform==='win32',lstat=fs.lstat;
  let target,bits;
  if(windows){
    // Windows has no POSIX mode bits. Model those lstat results only in this
    // isolated test process. On POSIX the same test changes real permissions.
    t.mock.method(fs,'lstat',async(file,...args)=>{
      const st=await lstat(file,...args);
      st.mode=(st.mode&~0o077)|(file===target?bits:0);
      return st;
    });
    Object.defineProperty(process,'platform',{value:'linux'});
  }
  try{
    const spaces=path.join(f.dataDir,'spaces'),space=path.join(spaces,user.id);
    for(target of [f.dataDir,spaces,space,path.join(f.dataDir,'plan.json'),path.join(space,'plan.json'),
      path.join(f.dataDir,'auth.sqlite')]){
      const mode=(await lstat(target)).isDirectory()?0o700:0o600;
      for(bits of [0o040,0o001]){
        if(!windows)await fs.chmod(target,mode|bits);
        await assert.rejects(f.start(),{code:'UNSAFE_PERMISSIONS'});
      }
      if(!windows)await fs.chmod(target,mode);
    }
    target=null;
    await f.start();
    assert.equal((await f.auth().health()).authMode,'hybrid');
  }finally{
    if(windows)Object.defineProperty(process,'platform',platform);
  }
});

test('a failed migration leaves hybrid unavailable to both old and new credentials and never recreates tables',async t=>{
  const f=await setup(t,{authMode:'hybrid',mailer:null});
  const {token}=await f.register();
  f.exec('DELETE FROM schema_migrations WHERE version=2');
  await f.start();
  await bad(f.auth().health(),'unavailable',{httpStatus:503});
  for(const credential of [f.token,token]){
    assert.equal((await f.request('/api/plan',{headers:bearer(credential)})).status,503);
  }
  assert.equal(f.one('SELECT count(*) n FROM users').n,1);
  assert.equal(f.one('SELECT count(*) n FROM schema_migrations').n,2);
});
