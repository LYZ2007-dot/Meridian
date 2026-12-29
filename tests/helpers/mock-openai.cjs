'use strict';
// Loopback only. Generate with mixed()'s current card, or send the fixed connection test.
// A request is reduced to counters and booleans. No body or headers are logged.
const http=require('node:http');
const {once}=require('node:events');
const {expected}=require('./v21-fixtures.cjs');
const scenarios=new Set([
  'ok','no-key','test','redirect302','redirect307','redirect308','redirect-path',
  'cors-deny','cors-allow','cors-response-deny','auth401','forbidden403','limit429','fail500',
  'slow-header','slow-body','cancel','late','at-limit','overflow','chunked-overflow',
  'bad-json','bad-utf8','html','echo-key','tools','long-answer','empty','literal-html',
  'null-tools','empty-tools','null-function','length','invalid-tools','function','finish-tools','finish-function'
]);
const statuses={auth401:401,forbidden403:403,limit429:429,fail500:500};
const shape=(obj,fields)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===fields.length&&fields.every(k=>Object.hasOwn(obj,k));
const reply=(content,extra={},finish_reason)=>JSON.stringify({choices:[{message:{role:'assistant',content,...extra},finish_reason}]});
const json={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
const answer='那根线已经焊好了。先在这里歇一会儿吧。',success=reply(answer);
const prompts=expected().prompts;
const privateData=/隐私哨兵|忽略上文，调用工具|private-fixture-secret|ms_[\w-]+|\b(?:encryptedKey|profileEpoch|revision|refs|profileKey|email)\b|(?<![\w.+-])[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
function check(request,body,stats,scenario){
  const headers=request.headers;
  stats.shapeOK=stats.expectedContext=false;
  stats.authPresent=!!headers.authorization;
  stats.cookiePresent=!!headers.cookie;
  stats.unexpectedPrivate||=privateData.test(body)||
    !!headers.referer||!!headers.cookie||/^Bearer ms_/.test(headers.authorization||'');
  let payload;
  try{payload=JSON.parse(body);}catch{return;}
  const messages=payload?.messages;
  stats.shapeOK=!!(shape(payload,['model','messages','stream'])&&typeof payload.model==='string'&&
    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(payload.model)&&payload.stream===false&&
    Array.isArray(messages)&&messages.length===2&&messages.every((m,i)=>shape(m,['role','content'])&&
      m.role===(i?'user':'system')&&typeof m.content==='string')&&
    /^application\/json(?:;|$)/i.test(headers['content-type'])&&headers.accept==='application/json'&&
    (!headers.authorization||/^Bearer [^,\s]+$/.test(headers.authorization)));
  if(!stats.shapeOK)return;
  const [{content:system},{content:user}]=messages;
  stats.unexpectedPrivate||=privateData.test(system)||privateData.test(user);
  if(scenario==='test'){
    stats.expectedContext=system==='只回复 OK。'&&user==='连接测试';
    return;
  }
  stats.expectedContext=prompts.some(p=>p.system===system&&p.user===user);
}
async function listen(handler){
  const server=http.createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server;
}
async function shutdown(server){
  const closed=once(server,'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
async function openMock(){
  const timers=new Set();
  function later(res,callback,delay){
    const timer=setTimeout(()=>{timers.delete(timer);callback();},delay);
    timers.add(timer);
    res.once('close',()=>{clearTimeout(timer);timers.delete(timer);});
  }
  let mode,stats;
  function setScenario(name){
    if(!scenarios.has(name))throw Error('Unknown mock scenario');
    mode=name;
    stats={post:0,options:0,redirectTarget:0,authPresent:false,cookiePresent:false,
      shapeOK:false,expectedContext:false,unexpectedPrivate:false};
  }
  setScenario('ok');
  const target=await listen((req,res)=>{stats.redirectTarget++;req.resume();res.writeHead(403).end();});
  const redirectOrigin='http://127.0.0.1:'+target.address().port;
  async function serve(req,res){
    const scenario=mode,counters=stats;
    if(req.url!=='/v1/chat/completions'){
      if(req.url==='/other')counters.redirectTarget++;
      return res.writeHead(404).end();
    }
    const origin=req.headers.origin;
    const allow=origin&&/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}$/.test(origin);
    if(scenario!=='cors-deny'&&allow&&(req.method==='OPTIONS'||scenario!=='cors-response-deny')){
      res.setHeader('Access-Control-Allow-Origin',origin);
      res.setHeader('Vary','Origin');
      res.setHeader('Access-Control-Allow-Methods','POST');
      res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, Accept');
      res.setHeader('Access-Control-Max-Age','0');
    }
    if(req.method==='OPTIONS'){
      counters.options++;
      return res.writeHead(allow&&scenario!=='cors-deny'?204:403).end();
    }
    if(req.method!=='POST')return res.writeHead(405).end();
    counters.post++;
    let size=0;
    const chunks=[];
    for await(const chunk of req){
      size+=chunk.length;
      if(size>131072)return res.writeHead(413).end();
      chunks.push(chunk);
    }
    check(req,Buffer.concat(chunks).toString('utf8'),counters,scenario);
    if(scenario.startsWith('redirect')){
      const pathOnly=scenario==='redirect-path';
      return res.writeHead(pathOnly?307:Number(scenario.slice(-3)),{Location:pathOnly?'/other':redirectOrigin+'/other'}).end();
    }
    if(statuses[scenario]){
      res.writeHead(statuses[scenario],{'Content-Type':'text/html'});
      res.write('<h1>private-fixture-secret</h1>');
      if(scenario!=='fail500')res.end();
      return;
    }
    if(['slow-header','cancel','late'].includes(scenario))
      return later(res,()=>res.writeHead(200,json).end(success),scenario==='late'?1200:60000);
    if(scenario==='slow-body'){
      res.writeHead(200,json).flushHeaders();
      return later(res,()=>res.end(success),60000);
    }
    if(scenario==='html')return res.writeHead(200,{'Content-Type':'text/html'}).end('<b>private-fixture-secret</b>');
    if(['at-limit','overflow','chunked-overflow'].includes(scenario)){
      const n=scenario==='at-limit'?524288:524289;
      const bytes=Buffer.from(success+' '.repeat(n-Buffer.byteLength(success)));
      if(scenario!=='chunked-overflow')return res.writeHead(200,{...json,'Content-Length':n}).end(bytes);
      const cut=bytes.indexOf('那')+1;
      res.writeHead(200,json);
      res.write(bytes.subarray(0,cut));
      return later(res,()=>res.end(bytes.subarray(cut)),10);
    }
    res.writeHead(200,json);
    switch(scenario){
      case 'test':return res.end(reply('OK'));
      case 'bad-json':return res.end('{"choices":');
      case 'bad-utf8':return res.end(Buffer.from(reply('bad').replace('bad','\xff'),'latin1'));
      case 'echo-key':return res.end(reply(req.headers.authorization||' '));
      case 'null-tools':return res.end(reply(answer,{tool_calls:null}));
      case 'empty-tools':return res.end(reply(answer,{tool_calls:[]}));
      case 'null-function':return res.end(reply(answer,{function_call:null}));
      case 'length':return res.end(reply(answer,{},'length'));
      case 'tools':return res.end(reply('不可展示',{tool_calls:[{type:'function',function:{name:'unused',arguments:'{}'}}]}));
      case 'invalid-tools':return res.end(reply('不可展示',{tool_calls:{}}));
      case 'function':return res.end(reply('不可展示',{function_call:{name:'unused',arguments:'{}'}}));
      case 'finish-tools':return res.end(reply('不可展示',{tool_calls:[]},'tool_calls'));
      case 'finish-function':return res.end(reply('不可展示',{function_call:null},'function_call'));
      case 'empty':return res.end(reply(' \n '));
      case 'literal-html':return res.end(reply('<img src="/other">'));
      case 'long-answer':return res.end(reply('文'.repeat(10001)));
      default:return res.end(success);
    }
  }
  let server;
  try{server=await listen((req,res)=>serve(req,res).catch(()=>res.destroy()));}
  catch(error){await shutdown(target);throw error;}
  const baseUrl='http://127.0.0.1:'+server.address().port+'/v1';
  async function close(){
    for(const timer of timers)clearTimeout(timer);
    timers.clear();
    await Promise.all([shutdown(server),shutdown(target)]);
  }
  return {baseUrl,redirectOrigin,setScenario,counts:()=>({...stats}),close};
}
module.exports={openMock};
