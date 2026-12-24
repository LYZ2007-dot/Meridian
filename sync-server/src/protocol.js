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

const error = (code,status,headers) => json({error:code},status,headers);
const unauthorized = () => error('unauthorized',401,{'WWW-Authenticate':'Bearer'});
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

async function issueTicket(token) {
  const expires = Math.floor(Date.now()/1000)+TICKET_SECONDS;
  const value = `${expires}.${crypto.randomUUID()}`;
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC',await ticketKey(token,['sign']),ticketPayload(value)));
  const hex = Array.from(signature,byte=>byte.toString(16).padStart(2,'0')).join('');
  return {ticket:`${value}.${hex}`,expiresIn:TICKET_SECONDS};
}

async function ticketMatches(ticket, token) {
  const parts = /^(\d{1,12})\.([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(ticket||'');
  const now = Math.floor(Date.now()/1000);
  if(!token||!parts||Number(parts[1])<=now||Number(parts[1])>now+TICKET_SECONDS+5)return false;
  const signature = Uint8Array.from(parts[3].match(/../g),hex=>parseInt(hex,16));
  return crypto.subtle.verify('HMAC',await ticketKey(token,['verify']),signature,ticketPayload(`${parts[1]}.${parts[2]}`));
}

// The outer route runs before the Worker calls the Durable Object. The Node
// server uses the same checks before dispatching to its local plan store.
export async function route(request, {token,timingSafeEqual,dispatch}) {
  const url = new URL(request.url);
  const {pathname} = url;
  if(pathname==='/api/health'){
    return request.method==='GET'?json({ok:true,service:'meridian-sync'}):error('method_not_allowed',405,{Allow:'GET'});
  }
  if(pathname!=='/api/plan'&&pathname!=='/api/events')return error('not_found',404);
  const bearer = await bearerMatches(request,token,timingSafeEqual);
  const events = pathname==='/api/events'&&request.method==='GET';
  const issue = events&&request.headers.get('Accept')==='application/json';
  if(!bearer&&(!events||issue||!await ticketMatches(url.searchParams.get('ticket'),token)))return unauthorized();
  if(issue)return json(await issueTicket(token));
  return dispatch(request);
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
    const plan = JSON.parse(body);
    // Keep the original bytes and permit future plan versions. Clients decide
    // which fields and versions they can safely edit.
    if(!Number.isSafeInteger(plan?.version)||plan.version<1||(plan.version===1&&!Array.isArray(plan.tasks)))
      return {error:error('invalid_plan',400)};
    return {body};
  }catch{
    return {error:error('invalid_plan',400)};
  }finally{
    void reader.cancel().catch(()=>{});
  }
}

export function createPlanService({read,write}) {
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
        const heartbeat = setInterval(()=>send(': heartbeat\n\n'),15_000);
        close = ()=>{
          listeners.delete(send);
          clearInterval(heartbeat);
          signal.removeEventListener('abort',close);
          try{controller.close();}catch{/* Already canceled. */}
        };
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

  async function put(request) {
    const match = request.headers.get('If-Match');
    const noneMatch = request.headers.get('If-None-Match');
    if(match===null&&noneMatch===null)return error('precondition_required',428);
    if(!(match===null&&noneMatch==='*')&&!(REV_PATTERN.test(match)&&noneMatch===null))
      return error('invalid_precondition',400);
    const input = await readPlan(request);
    if(input.error)return input.error;
    const operation = pending.then(async()=>{
      const current = await read();
      if(current&&current.rev!==match)return withPlan(current,409);
      if(!current&&match!==null)return error('empty',404);
      const [epoch,number] = current?current.rev.slice(1,-1).split(':'):[crypto.randomUUID(),'0'];
      const rev = `"${epoch}:${BigInt(number)+1n}"`;
      await write({rev,body:input.body});
      const frame = `event: plan_updated\ndata: ${JSON.stringify({rev,updatedAt:new Date().toISOString()})}\n\n`;
      for(const send of [...listeners])send(frame);
      return response(null,200,headers({rev}));
    });
    pending = operation.catch(()=>{});
    return operation;
  }

  return {async fetch(request){
    if(new URL(request.url).pathname==='/api/events'){
      return request.method==='GET'?stream(request.signal):error('method_not_allowed',405,{Allow:'GET'});
    }
    if(request.method==='PUT')return put(request);
    if(request.method!=='GET')return error('method_not_allowed',405,{Allow:'GET, PUT'});
    const plan = await read();
    if(!plan)return error('empty',404);
    if(plan.rev===request.headers.get('If-None-Match'))return response(null,304,headers(plan));
    return withPlan(plan,200);
  }};
}
