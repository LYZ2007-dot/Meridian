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
    current = JSON.parse(await fs.readFile(file,'utf8'));
    if(typeof current?.body!=='string'||!/^"[0-9a-f-]{36}:[1-9][0-9]*"$/.test(current?.rev))
      throw new Error('Invalid sync snapshot.');
  }catch(error){
    if(error.code!=='ENOENT')throw error;
  }
  return {
    read:()=>current,
    async write(plan){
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

async function createServer({token,dataDir=path.join(__dirname,'data'),
  assetsDir=path.join(__dirname,'dist')}={}) {
  if(!token||!/^[^\s,]+$/.test(token))throw new Error('Set SYNC_TOKEN to a non-empty token without spaces.');
  const {createPlanService,internalError,isApi,route} = await import('./src/protocol.js');
  const root = await fs.realpath(assetsDir);
  const directory = path.resolve(dataDir);
  if(inside(root,directory))throw new Error('Set SYNC_DATA_DIR outside the static assets directory.');
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const resolved = await fs.realpath(directory);
  if(inside(root,resolved))throw new Error('Set SYNC_DATA_DIR outside the static assets directory.');
  const service = createPlanService(await openStore(resolved));

  return http.createServer(async(req,res)=>{
    const abort = new AbortController();
    res.on('close',()=>abort.abort());
    let outgoing;
    try{
      const url = new URL(`http://localhost${req.url}`);
      const hasBody = !['GET','HEAD'].includes(req.method);
      const request = new Request(url,{
        method:req.method, headers:req.headers, signal:abort.signal,
        ...(hasBody?{body:incomingBody(req),duplex:'half'}:{})
      });
      outgoing = isApi(url.pathname)?await route(request,{token,timingSafeEqual,dispatch:service.fetch}):await staticAsset(request,root);
    }catch{
      outgoing = internalError();
    }
    req.resume();
    if(res.destroyed){await outgoing.body?.cancel();return;}
    res.writeHead(outgoing.status,Object.fromEntries(outgoing.headers));
    res.flushHeaders();
    if(!outgoing.body||req.method==='HEAD'){res.end();return;}
    try{await pipeline(Readable.fromWeb(outgoing.body),res);}
    catch{res.destroy();}
  });
}

if(require.main===module){
  const {SYNC_TOKEN:token,SYNC_DATA_DIR:dataDir,SYNC_ASSETS_DIR:assetsDir,HOST='127.0.0.1',PORT='8787'} = process.env;
  createServer({token,dataDir,assetsDir}).then(server=>{
    server.on('error',error=>{console.error(error.message);process.exitCode=1;});
    server.listen(Number(PORT),HOST,()=>console.log(`Meridian sync listening on ${HOST}:${server.address().port}`));
  }).catch(error=>{console.error(error.message);process.exitCode=1;});
}

module.exports = {createServer};
