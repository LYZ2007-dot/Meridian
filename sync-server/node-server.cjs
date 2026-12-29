'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {randomUUID,timingSafeEqual} = require('node:crypto');

const TYPES = {
  '.css':'text/css; charset=utf-8', '.html':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8', '.png':'image/png',
  '.svg':'image/svg+xml', '.webmanifest':'application/manifest+json; charset=utf-8'
};

function inside(parent, file) {
  const relative = path.relative(parent,file);
  return relative!=='..'&&!relative.startsWith(`..${path.sep}`)&&!path.isAbsolute(relative);
}

async function staticAsset(request, root) {
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  let pathname;
  try{pathname=decodeURIComponent(new URL(request.url).pathname);}
  catch{return new Response(null,{status:400});}
  if(pathname.includes('\\')||pathname.includes('\0')||pathname.split('/').some(part=>part.startsWith('.')))
    return new Response(null,{status:404});
  const file = path.resolve(root,'.'+pathname+(pathname.endsWith('/')?'index.html':''));
  try{
    const resolved = await fs.realpath(file);
    if(!inside(root,resolved))return new Response(null,{status:404});
    const stat = await fs.stat(resolved);
    if(!stat.isFile())return new Response(null,{status:404});
    if(pathname==='/index.html')return new Response(null,{status:307,headers:{Location:'/'}});
    return new Response(request.method==='HEAD'?null:await fs.readFile(resolved),{headers:{
      'Content-Type':TYPES[path.extname(file)]||'application/octet-stream', 'Content-Length':stat.size,
      'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'
    }});
  }catch(error){
    if(error.code==='ENOENT'||error.code==='ENOTDIR')return new Response(null,{status:404});
    throw error;
  }
}

function incomingBody(request) {
  const iterator = request.iterator({destroyOnReturn:false});
  return new ReadableStream({
    async pull(controller){
      const {done,value} = await iterator.next();
      if(done)controller.close();
      else controller.enqueue(value);
    },
    cancel(){return iterator.return();}
  },{highWaterMark:0});
}

async function openStore(directory) {
  const file = path.join(directory,'plan.json');
  let current;
  try{
    await privateFile(file);
    current = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(file)));
    const {validPlan}=await import('./src/protocol.js');
    if(typeof current?.body!=='string'||Buffer.byteLength(current.body)>2097152||!validPlan(current.body)||!/^"[0-9a-f-]{36}:[1-9][0-9]*"$/.test(current?.rev))
      throw new Error('Invalid sync snapshot.');
  }catch(error){
    if(error.code!=='ENOENT')throw error;
  }
  return {
    read:()=>current,
    async write(plan){
      await checkedDirectory(directory);
      await privateFile(file);
      const temporary = path.join(directory,`${randomUUID()}.writing`);
      try{
        await fs.writeFile(temporary,JSON.stringify(plan),{flag:'wx',mode:0o600,flush:true});
        await fs.rename(temporary,file);
        current = plan;
      }finally{
        await fs.rm(temporary,{force:true});
      }
    }
  };
}


function checkPermissions(stat){
  if(process.platform!=='win32'&&(stat.mode&0o077)!==0){
    throw Object.assign(new Error('Unsafe private permissions. Restrict directories to 0700 and files to 0600.'),
      {code:'UNSAFE_PERMISSIONS'});
  }
}
async function privateFile(file){
  try{
    const st=await fs.lstat(file);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('Unsafe private file.');
    checkPermissions(st);
  }catch(e){if(e.code!=='ENOENT')throw e;}
}
async function checkedDirectory(dir){
  const st=await fs.lstat(dir);
  const real=await fs.realpath(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||path.relative(real,dir)!=='')throw new Error('Unsafe private directory.');
  checkPermissions(st);
  return real;
}
async function privateDirectory(dir){
  await fs.mkdir(dir,{mode:0o700,recursive:true});
  return checkedDirectory(dir);
}
async function checkSpaces(directory,uuid){
  const root=path.join(directory,'spaces');
  try{await checkedDirectory(root);}
  catch(e){if(e.code==='ENOENT')return;throw e;}
  for(const id of await fs.readdir(root)){
    if(!uuid(id))continue;
    const space=await checkedDirectory(path.join(root,id));
    await privateFile(path.join(space,'plan.json'));
  }
}
async function identity(directory){
  let DatabaseSync;
  try{({DatabaseSync}=require('node:sqlite'));}
  catch{throw Object.assign(new Error('Account mode requires node:sqlite with DatabaseSync (Node >=22.13).'),{code:'SQLITE_REQUIRED'});}
  const file=path.join(directory,'auth.sqlite');
  for(const suffix of ['','-journal','-wal','-shm'])await privateFile(file+suffix);
  const handle=await fs.open(file,'a',0o600);
  await handle.close();
  const db=new DatabaseSync(file);
  function transaction(work){
    db.exec('BEGIN IMMEDIATE');
    try{
      const result=work();
      db.exec('COMMIT');
      return result;
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  try{
    db.exec('PRAGMA foreign_keys = ON; CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY)');
    for(const name of ['0001_identity.sql','0002_challenges.sql','0003_ws.sql']){
      const version=parseInt(name,10);
      const sql=await fs.readFile(path.join(__dirname,'migrations',name),'utf8');
      transaction(()=>{
        if(db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(version))return;
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations VALUES(?)').run(version);
      });
    }
    const all=(sql,...args)=>db.prepare(sql).all(...args);
    return {all,batch:queries=>transaction(()=>queries.map(query=>all(...query))),close:()=>db.close()};
  }catch{db.close();throw new Error('Identity database migration failed.');}
}

const memoryJobs=new WeakMap();
function createMemoryMailer(){
  const messages=[], pending=new Set();
  const mailer={
    messages,
    async send(message){messages.push({...message});},
    async drain(){while(pending.size)await Promise.all(pending);}
  };
  memoryJobs.set(mailer,pending);
  return mailer;
}

async function createServer({token,dataDir=path.join(__dirname,'data'),assetsDir,
  authMode='token',adminSecret,authPepper,mailer,legacyAccess='readonly',publicOrigin,now=Date.now,
  requireEmail=false,planMaintenance=false,resendApiKey,mailFrom,trustedProxy}={}){
  const {authorizeCommit,createPlanService,error,internalError,isApi,route}=await import('./src/protocol.js');
  const {derive,distinctSecretDigests,flag,uuid}=await import('./src/common.js');
  const {broadcast,evict}=await import('./src/realtime.js');
  const {recheck}=await import('./src/database.js');
  const {resend}=await import('./src/mail.js');
  const {upgrade}=await import('./src/node-ws.js');
  requireEmail=flag(requireEmail);
  planMaintenance=flag(planMaintenance);
  if(!['account','hybrid','token'].includes(authMode))throw new Error('Invalid AUTH_MODE.');
  if(authMode==='token'&&(!token||!/^[^\s,]+$/.test(token)))throw new Error('Set SYNC_TOKEN to a non-empty token without spaces.');
  const secretsValid=await distinctSecretDigests({token,adminSecret,authPepper,resendApiKey});
  const root=assetsDir===undefined&&authMode!=='token'?null:await fs.realpath(assetsDir??path.join(__dirname,'dist'));
  const directory=path.resolve(dataDir);
  if(root&&(inside(root,directory)||inside(directory,root)))throw new Error('Separate SYNC_DATA_DIR and the static assets directory.');
  const resolved=await privateDirectory(directory);
  if(root&&(inside(root,resolved)||inside(resolved,root)))throw new Error('Separate SYNC_DATA_DIR and the static assets directory.');
  if(process.platform!=='win32')await checkSpaces(resolved,uuid);
  if(authMode==='token'){
    try{
      await fs.lstat(path.join(resolved,'auth.sqlite'));
      throw new Error('Set AUTH_MODE explicitly for an existing identity database.');
    }catch(e){if(e.code!=='ENOENT')throw e;}
  }
  const personal=await openStore(resolved);
  let db=null;
  if(authMode!=='token'&&secretsValid){
    try{db=await identity(resolved);}
    catch(e){
      if(e.code==='SQLITE_REQUIRED'||e.code==='UNSAFE_PERMISSIONS')throw e;
      // Keep the selected mode. The common configuration check returns a
      // sanitized 503 for every API when the identity store cannot open.
    }
  }
  try{if(db&&!mailer)mailer=resend(resendApiKey,mailFrom);}
  catch{requireEmail=true;mailer=null;}
  const services=new Map(), sockets=new Map(), jobs=new Set(), upgraded=new Set();
  const peers=space=>{
    if(!sockets.has(space))sockets.set(space,new Set());
    return sockets.get(space);
  };
  function background(fn){
    const job=new Promise(resolve=>setImmediate(resolve)).then(fn).catch(()=>{});
    jobs.add(job);
    const pending=memoryJobs.get(mailer);
    pending?.add(job);
    job.finally(()=>{jobs.delete(job);pending?.delete(job);});
  }
  async function drainMail(){while(jobs.size)await Promise.all(jobs);}
  const options={authMode,token,adminSecret,authPepper,mailer,legacyAccess,now,db,kdf:derive,
    secretsValid,resendApiKey,requireEmail,planMaintenance,background,timingSafeEqual,
    async close(space,target){
      evict(peers(space),space,target);
      if(target.code===4403)(await services.get(space))?.closeStreams();
    },
    async dispatch(request,p){
      const space=p.spaceId;
      if(!services.has(space)){
        services.set(space,makeService(space).catch(e=>{services.delete(space);throw e;}));
      }
      return (await services.get(space)).fetch(request,p);
    }
  };
  async function makeService(space){
    let store=personal;
    if(space!=='personal-plan'){
      const id=space.slice(5);
      if(!space.startsWith('user:')||!uuid(id))throw new Error('Invalid space.');
      const spaces=await privateDirectory(path.join(resolved,'spaces'));
      store=await openStore(await privateDirectory(path.join(spaces,id)));
    }
    return createPlanService({...store,authorizeCommit:p=>authorizeCommit(options,p),
      notify:notice=>broadcast(options,peers(space),space,notice),
      authorizeStream:async()=>!planMaintenance&&recheck(options,{kind:'token'})});
  }
  function trustedTransport({socket,headersDistinct}){
    if(socket.encrypted===true||['127.0.0.1','::1','::ffff:127.0.0.1','localhost'].includes(socket.remoteAddress))return true;
    const proto=headersDistinct['x-forwarded-proto'];
    return trustedProxy&&trustedProxy===socket.remoteAddress&&publicOrigin?.startsWith('https://')&&
      proto?.length===1&&proto[0].toLowerCase()==='https';
  }
  function requestOptions(req){
    const {remoteAddress,localAddress,localPort}=req.socket;
    const direct=localAddress?.replace(/^::ffff:/,'');
    const local=['127.0.0.1','::1'].includes(direct)?`http://${direct==='::1'?'[::1]':direct}:${localPort}`:undefined;
    const proxyIP=trustedProxy&&trustedProxy===remoteAddress&&req.headers['x-real-ip'];
    const ip=proxyIP&&require('node:net').isIP(proxyIP)?proxyIP:remoteAddress;
    return {...options,ip,publicOrigin:publicOrigin??local,allowWebSocket:false};
  }
  let closing=false,stopping;
  const active=new Set();
  function track(task,socket){
    const pending=task.catch(()=>socket.destroy());
    active.add(pending);
    pending.finally(()=>active.delete(pending));
  }
  async function handleRequest(req,res){
    const abort=new AbortController();
    res.on('close',()=>abort.abort());
    let outgoing;
    try{
      const url=new URL('http://localhost'+req.url);
      if(!trustedTransport(req)){
        outgoing=error('forbidden_origin',403);
      }else if(!req.url.startsWith('/')||req.url.split('?')[0]!==url.pathname||url.hash||
        ['authorization','origin','host','content-type'].some(key=>req.headersDistinct[key]?.length>1)){
        outgoing=error(req.headersDistinct.origin?.length>1?'forbidden_origin':'invalid_request',req.headersDistinct.origin?.length>1?403:400);
      }else if(['TRACE','TRACK','CONNECT'].includes(req.method)){
        outgoing=error('method_not_allowed',405,{Allow:url.pathname==='/api/plan'?'GET, PUT':'GET'});
      }else{
        const hasBody=!['GET','HEAD'].includes(req.method);
        const request=new Request(url,{method:req.method,headers:req.headers,signal:abort.signal,
          ...(hasBody?{body:incomingBody(req),duplex:'half'}:{})});
        outgoing=isApi(url.pathname)?await route(request,requestOptions(req)):
          root?await staticAsset(request,root):error('not_found',404);
      }
    }catch{outgoing=internalError();}
    req.resume();
    if(res.destroyed){await outgoing.body?.cancel();return;}
    res.writeHead(outgoing.status,Object.fromEntries(outgoing.headers));
    res.flushHeaders();
    if(!outgoing.body||req.method==='HEAD'){res.end();return;}
    try{await pipeline(Readable.fromWeb(outgoing.body),res);}
    catch{res.destroy();}
  }
  const server=http.createServer((req,res)=>{
    if(closing)return req.socket.destroy();
    track(handleRequest(req,res),req.socket);
  });
  server.on('upgrade',(req,socket,head)=>{
    if(closing)return socket.destroy();
    upgraded.add(socket);
    socket.once('close',()=>upgraded.delete(socket));
    const secure=trustedTransport(req);
    track(upgrade(req,socket,head,requestOptions(req),peers,secure),socket);
  });
  function disconnectSockets(){
    for(const group of sockets.values())for(const ws of group)ws.close(1001);
  }
  server.meridian={
    drainMail,disconnectSockets,
    socketCount:()=>Array.from(sockets.values()).reduce((count,set)=>count+set.size,0),
    shutdown:()=>stopping??=(async()=>{
      closing=true;
      const closed=server.listening?new Promise(resolve=>server.close(resolve)):Promise.resolve();
      // Abort body readers and SSE pipelines before waiting on their handlers.
      // closeAllConnections does not include sockets in the Upgrade handshake.
      server.closeAllConnections();
      disconnectSockets();
      for(const socket of upgraded)socket.destroy();
      await Promise.all(active);
      for(const service of services.values())(await service).closeStreams();
      await closed;
      await drainMail();
      db?.close();
    })()
  };
  return server;
}

if(require.main===module){
  const {SYNC_TOKEN:token,SYNC_DATA_DIR:dataDir,SYNC_ASSETS_DIR:assetsDir,HOST='127.0.0.1',PORT='8787',
    AUTH_MODE:authMode,ADMIN_SECRET:adminSecret,AUTH_PEPPER:authPepper,LEGACY_ACCESS:legacyAccess,
    PUBLIC_ORIGIN:publicOrigin,REQUIRE_EMAIL:requireEmail,PLAN_MAINTENANCE:planMaintenance,
    RESEND_API_KEY:resendApiKey,MAIL_FROM:mailFrom,TRUSTED_PROXY:trustedProxy}=process.env;
  createServer({token,dataDir,assetsDir:assetsDir??path.join(__dirname,'dist'),authMode,adminSecret,authPepper,legacyAccess,
    publicOrigin,requireEmail,planMaintenance,resendApiKey,mailFrom,trustedProxy}).then(server=>{
    server.on('error',()=>{console.error('unavailable');process.exitCode=1;});
    server.listen(Number(PORT),HOST,()=>console.log(`Meridian sync listening on ${HOST}:${server.address().port}`));
  }).catch(e=>{console.error(['SQLITE_REQUIRED','UNSAFE_PERMISSIONS'].includes(e.code)?e.message:'unavailable');process.exitCode=1;});
}

module.exports={createServer,createMemoryMailer};
