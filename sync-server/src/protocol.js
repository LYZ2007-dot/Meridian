import {check,configOK,fail,Failure,readJSON,unauthorized} from './common.js';
import {checkSchema,cleanup,recheck} from './database.js';
import {account,actions,auth} from './auth.js';
import {admin,paths} from './admin.js';
import {consumeTicket} from './realtime.js';

const encoder = new TextEncoder();
const MAX_BODY = 2 * 1024 * 1024;
const TICKET_SECONDS = 30;
const MAX_STREAMS = 32;
const REV_PATTERN = /^"[0-9a-f-]{36}:[1-9][0-9]*"$/;

function response(body, status, headers) {
  return new Response(body, {status, headers:{
    'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', ...headers
  }});
}

function json(value, status=200, headers) {
  return response(JSON.stringify(value),status,{'Content-Type':'application/json; charset=utf-8',...headers});
}

export const error = (code,status,headers) => json({error:code},status,headers);
export const isApi = path => path==='/api'||path.startsWith('/api/');
export const internalError = () => error('internal_error',500);

async function bearerMatches(request, token, timingSafeEqual) {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('Authorization')||'');
  if(!bearer||!token)return false;
  const [supplied, expected] = await Promise.all([bearer[1],token].map(value=>
    crypto.subtle.digest('SHA-256',encoder.encode(value))
  ));
  return timingSafeEqual(new Uint8Array(supplied),new Uint8Array(expected));
}

const ticketKey = (token, usages) => crypto.subtle.importKey(
  'raw',encoder.encode(token),{name:'HMAC',hash:'SHA-256'},false,usages
);
const ticketPayload = value => encoder.encode(`meridian-sync:/api/events:${value}`);

async function issueTicket(token,time) {
  const expires = Math.floor(time/1000)+TICKET_SECONDS;
  const value = `${expires}.${crypto.randomUUID()}`;
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC',await ticketKey(token,['sign']),ticketPayload(value)));
  const hex = Array.from(signature,byte=>byte.toString(16).padStart(2,'0')).join('');
  return {ticket:`${value}.${hex}`,expiresIn:TICKET_SECONDS};
}

async function ticketMatches(ticket,token,time) {
  const parts = /^(\d{1,12})\.([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(ticket||'');
  const now = Math.floor(time/1000);
  if(!token||!parts||Number(parts[1])<=now||Number(parts[1])>now+TICKET_SECONDS+5)return false;
  const signature = Uint8Array.from(parts[3].match(/../g),hex=>parseInt(hex,16));
  return crypto.subtle.verify('HMAC',await ticketKey(token,['verify']),signature,ticketPayload(`${parts[1]}.${parts[2]}`));
}


// Rebuild the request. No client-supplied routing metadata, cookies, ticket,
// bearer, Host or proxy headers may reach a space.
export function internal(request,p){
  const headers=new Headers({'X-Meridian-Principal':JSON.stringify(p)});
  for(const name of ['If-Match','If-None-Match','Content-Type','Content-Length','Upgrade']){
    const value=request.headers.get(name);
    if(value!==null)headers.set(name,value);
  }
  return new Request('https://internal.invalid'+new URL(request.url).pathname,{
    method:request.method,headers,signal:request.signal,
    ...(request.body?{body:request.body,duplex:'half'}:{})
  });
}
export function failure(e){
  return e instanceof Failure?error(e.message,e.status,e.headers):error('unavailable',503);
}
export async function authorizeCommit(o,p){
  if(o.planMaintenance)return error('unavailable',503);
  try{
    if(!await recheck(o,p))return error('unauthorized',401,{'WWW-Authenticate':'Bearer'});
    if(p.kind==='token'&&o.authMode==='hybrid'&&o.legacyAccess!=='readwrite')return error('legacy_read_only',403);
    if(o.planMaintenance)return error('unavailable',503);
  }catch{return error('unavailable',503);}
}
export async function route(request,options){
  try{
    const o={now:Date.now,authMode:options.db?'account':'token',...options};
    const url=new URL(request.url), path=url.pathname, method=request.method;
    const accounts=o.authMode!=='token';
    const adminPath=path.startsWith('/api/admin/')?path.slice(11):null;
    const action=path==='/api/ws-ticket'?'ws-ticket':
      path.startsWith('/api/auth/')&&path!=='/api/auth/ws-ticket'?path.slice(10):null;
    const ws=path==='/api/ws', events=path==='/api/events', plan=path==='/api/plan', health=path==='/api/health';
    const isAdmin=accounts&&o.adminSecret&&paths.includes(adminPath);
    const isAuth=accounts&&actions.includes(action);
    if(!health&&!ws&&!events&&!plan&&!isAdmin&&!isAuth&&action!=='ws-ticket')fail(404,'not_found');
    if(!configOK(o))fail(503,'unavailable');
    const origin=request.headers.get('Origin');
    if(origin!==null&&(isAdmin||origin!==o.publicOrigin))fail(403,'forbidden_origin');
    if(accounts)await checkSchema(o.db);
    if(o.db&&o.background&&crypto.getRandomValues(new Uint8Array(1))[0]===0)o.background(()=>cleanup(o));
    const post=isAdmin||action==='ws-ticket'||(isAuth&&action!=='me');
    const allow=plan?['GET','PUT']:post?['POST']:['GET'];
    if(!allow.includes(method))fail(405,'method_not_allowed',{Allow:allow.join(', ')});
    if(method==='GET')check(!request.body&&!Number(request.headers.get('Content-Length'))&&!request.headers.has('Transfer-Encoding'));
    if(!ws&&!events&&!plan)check(!url.search);
    if(health)return json({ok:true,service:'meridian-sync',protocolVersion:2,authMode:o.authMode,
      emailVerification:accounts&&!!o.mailer,realtime:accounts?'ws':'sse'});
    if(ws){
      if(o.planMaintenance)fail(503,'unavailable');
      if(o.allowWebSocket===false)fail(426,'upgrade_required',{'Sec-WebSocket-Version':'13'});
      const p=await consumeTicket(o,request,url);
      return await o.dispatch(internal(request,p),p);
    }
    const legacy=o.authMode==='account'?null:o.token;
    const tokenPrincipal={kind:'token',spaceId:'personal-plan'};
    if(isAdmin)return json(await admin(o,request,adminPath,await readJSON(request)),adminPath==='invites/create'?201:200);
    if(isAuth||action==='ws-ticket'){
      const body=method==='GET'?undefined:await readJSON(request);
      if(action==='ws-ticket'){
        if(await bearerMatches(request,legacy,o.timingSafeEqual)&&await recheck(o,tokenPrincipal))fail(403,'realtime_forbidden');
        if(!accounts)unauthorized();
      }
      const data=await auth(o,request,action,body);
      return json(data,action==='register'?201:action.startsWith('send-')?202:200);
    }
    const issue=events&&request.headers.get('Accept')==='application/json';
    let p;
    if(await bearerMatches(request,legacy,o.timingSafeEqual)||
      events&&!issue&&!request.headers.has('Authorization')&&await ticketMatches(url.searchParams.get('ticket'),legacy,o.now())){
      p=tokenPrincipal;
      if(!await recheck(o,p))unauthorized();
    }else if(accounts){
      p=(await account(o,request)).p;
      if(events)fail(403,'realtime_forbidden');
    }else unauthorized();
    if(plan)check(!url.search);
    if(events)check([...url.searchParams].length<=1&&[...url.searchParams.keys()].every(k=>k==='ticket'));
    if(o.planMaintenance&&(events||method==='PUT'))fail(503,'unavailable');
    if(method==='PUT'){
      if(p.kind==='token'&&o.authMode==='hybrid'&&o.legacyAccess!=='readwrite')fail(403,'legacy_read_only');
      if(request.headers.has('Content-Encoding'))fail(415,'unsupported_media_type');
    }
    if(issue)return json(await issueTicket(legacy,o.now()));
    return await o.dispatch(internal(request,p),p);
  }catch(e){return failure(e);}
}

export function validPlan(body){
  const plan=JSON.parse(body);
  return Number.isSafeInteger(plan?.version)&&plan.version>=1&&(plan.version!==1||Array.isArray(plan.tasks));
}

async function readPlan(request) {
  if(Number(request.headers.get('Content-Length'))>MAX_BODY)return {error:error('payload_too_large',413)};
  if(!request.body)return {error:error('invalid_plan',400)};
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let body = '', length = 0;
  try{
    for(;;){
      const {value,done} = await reader.read();
      if(done)break;
      length += value.byteLength;
      if(length>MAX_BODY)return {error:error('payload_too_large',413)};
      body += decoder.decode(value,{stream:true});
    }
    body += decoder.decode();
    // Keep the original bytes and permit future plan versions. Clients decide
    // which fields and versions they can safely edit.
    if(!validPlan(body))
      return {error:error('invalid_plan',400)};
    return {body};
  }catch{
    return {error:error('invalid_plan',400)};
  }finally{
    void reader.cancel().catch(()=>{});
  }
}

export function createPlanService({read,write,authorizeCommit,notify,authorizeStream}) {
  let pending = Promise.resolve();
  const listeners = new Set();
  const headers = plan => ({ETag:plan.rev,'Cache-Control':'no-store, no-transform'});
  const withPlan = (plan,status) => response(plan.body,status,{...headers(plan),'Content-Type':'application/json; charset=utf-8'});

  function stream(signal) {
    if(listeners.size>=MAX_STREAMS)return error('too_many_streams',503,{'Retry-After':'30'});
    let close;
    const body = new ReadableStream({
      start(controller){
        function send(frame){
          if(controller.desiredSize===null||controller.desiredSize<=-4){close();return;}
          try{controller.enqueue(encoder.encode(frame));}catch{close();}
        }
        const heartbeat = setInterval(()=>{
          if(!authorizeStream)send(': heartbeat\n\n');
          else authorizeStream().then(ok=>ok?send(': heartbeat\n\n'):close(),close);
        },15_000);
        close = ()=>{
          listeners.delete(send);
          clearInterval(heartbeat);
          signal.removeEventListener('abort',close);
          try{controller.close();}catch{/* Already canceled. */}
        };
        send.close=close;
        listeners.add(send);
        signal.addEventListener('abort',close,{once:true});
        if(signal.aborted)close();
        else send(': connected\n\n');
      },
      cancel(){close();}
    });
    return response(body,200,{'Content-Type':'text/event-stream; charset=utf-8',
      'Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no','Referrer-Policy':'no-referrer'});
  }

  async function put(request,principal) {
    const match = request.headers.get('If-Match');
    const noneMatch = request.headers.get('If-None-Match');
    if(match===null&&noneMatch===null)return error('precondition_required',428);
    if(!(match===null&&noneMatch==='*')&&!(REV_PATTERN.test(match)&&noneMatch===null))
      return error('invalid_precondition',400);
    const input = await readPlan(request);
    if(input.error)return input.error;
    const operation = pending.then(async()=>{
      const current = await read();
      const denied=await authorizeCommit?.(principal);
      if(denied)return denied;
      if(current&&current.rev!==match)return withPlan(current,409);
      if(!current&&match!==null)return error('empty',404);
      const [epoch,number] = current?current.rev.slice(1,-1).split(':'):[crypto.randomUUID(),'0'];
      const rev = `"${epoch}:${BigInt(number)+1n}"`;
      await write({rev,body:input.body});
      const update={rev,updatedAt:new Date().toISOString()};
      const frame = `event: plan_updated\ndata: ${JSON.stringify(update)}\n\n`;
      if(listeners.size&&authorizeStream&&!await authorizeStream().catch(()=>false))closeStreams();
      for(const send of [...listeners])send(frame);
      try{await notify?.(update);}catch{/* A notification failure cannot undo the commit. */}
      return response(null,200,headers({rev}));
    });
    pending = operation.catch(()=>{});
    return operation;
  }

  function closeStreams(){for(const send of [...listeners])send.close();}
  return {closeStreams,async fetch(request,principal){
    if(new URL(request.url).pathname==='/api/events'){
      return request.method==='GET'?stream(request.signal):error('method_not_allowed',405,{Allow:'GET'});
    }
    if(new URL(request.url).pathname!=='/api/plan')return error('not_found',404);
    if(request.method==='PUT')return put(request,principal);
    if(request.method!=='GET')return error('method_not_allowed',405,{Allow:'GET, PUT'});
    const plan = await read();
    if(!plan)return error('empty',404);
    if(plan.rev===request.headers.get('If-None-Match'))return response(null,304,headers(plan));
    return withPlan(plan,200);
  }};
}
