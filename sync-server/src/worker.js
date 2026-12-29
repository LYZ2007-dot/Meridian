import {authorizeCommit,createPlanService,error,failure,isApi,route} from './protocol.js';
import {derive,fail,flag} from './common.js';
import {d1,recheck} from './database.js';
import {resend} from './mail.js';
import {broadcast,checkAccepted,closeSocket,evict,requireCapacity,revalidatePeers,socketLimit,validClose} from './realtime.js';

// Accessible exclusively through the AUTH_KDF binding. Wire layout is a
// 16-byte salt followed by raw UTF-8 password bytes, with no identity data.
export class AuthKdf {
  async fetch(request){
    if(request.method!=='POST'||new URL(request.url).pathname!=='/derive')return error('not_found',404);
    const input=new Uint8Array(await request.arrayBuffer());
    if(input.length<=16||input.length>528)return error('invalid_request',400);
    return new Response(await derive(input.subarray(16),input.subarray(0,16)));
  }
}
function options(env){
  const db=env.AUTH_DB&&d1(env.AUTH_DB);
  const authMode=env.AUTH_MODE??(db?'account':'token');
  return {authMode,db,token:env.SYNC_TOKEN,authPepper:env.AUTH_PEPPER,adminSecret:env.ADMIN_SECRET,
    now:Date.now,legacyAccess:env.LEGACY_ACCESS,publicOrigin:env.PUBLIC_ORIGIN,
    requireEmail:flag(env.REQUIRE_EMAIL),planMaintenance:flag(env.PLAN_MAINTENANCE),
    resendApiKey:env.RESEND_API_KEY,mailer:authMode==='token'?null:resend(env.RESEND_API_KEY,env.MAIL_FROM),
    kdf:env.AUTH_KDF&&asyncKdf(env.AUTH_KDF)};
}
function asyncKdf(binding){
  return async(password,salt)=>{
    const input=new Uint8Array(16+password.length);
    input.set(salt);
    input.set(password,16);
    const stub=binding.get(binding.idFromName('kdf-v1'));
    const result=await stub.fetch('https://internal.invalid/derive',{method:'POST',body:input});
    const hash=new Uint8Array(await result.arrayBuffer());
    if(!result.ok||hash.length!==32)fail(503,'unavailable');
    return hash;
  };
}

export class PlanSync {
  constructor(state,env={}) {
    this.ctx=state;
    this.env=env;
    this.o=options(env);
    if(state.setWebSocketAutoResponse)state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping','pong'));
    const {sql}=state.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS plan (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1), rev TEXT NOT NULL, body TEXT NOT NULL
    )`);
    this.service=createPlanService({
      read:()=>sql.exec('SELECT rev, body FROM plan WHERE singleton = 1').toArray()[0],
      async write({rev,body}){
        sql.exec(`INSERT INTO plan (singleton, rev, body) VALUES (1, ?, ?)
          ON CONFLICT(singleton) DO UPDATE SET rev = excluded.rev, body = excluded.body`,rev,body);
        await state.storage.sync();
      },
      authorizeCommit:p=>authorizeCommit(this.o,p),
      authorizeStream:async()=>!this.o.planMaintenance&&recheck(this.o,{kind:'token'}),
      notify:update=>broadcast(this.o,this.sockets(),this.space,update)
    });
  }
  sockets(){return this.ctx.getWebSockets?.()??[];}
  async fetch(request){
    try{
      const path=new URL(request.url).pathname;
      const p=JSON.parse(request.headers.get('X-Meridian-Principal')||'null');
      if(this.ctx.id){
        if(!p?.spaceId||String(this.env.PLANS.idFromName(p.spaceId))!==String(this.ctx.id))fail(401,'unauthorized');
      }
      this.space=p?.spaceId??'personal-plan';
      if(path==='/close'&&request.method==='POST'){
        const target=await request.json();
        evict(this.sockets(),this.space,target);
        if(target.code===4403)this.service.closeStreams();
        return new Response(null,{status:204});
      }
      if(this.o.planMaintenance||this.o.authMode==='account')this.service.closeStreams();
      if(path==='/api/ws'){
        if(this.o.planMaintenance)fail(503,'unavailable');
        if(p.kind!=='account'||!await recheck(this.o,p))fail(401,'invalid_ticket');
        const peers=this.sockets();
        if(peers.length>=socketLimit)await revalidatePeers(this.o,peers,this.space);
        requireCapacity(this.sockets());
        const [client,server]=Object.values(new WebSocketPair());
        const {spaceId,userId,sessionId,authVersion,expiresAtMs}=p;
        this.ctx.acceptWebSocket(server);
        server.serializeAttachment({spaceId,userId,sessionId,authVersion,expiresAtMs});
        await checkAccepted(this.o,p,server);
        return new Response(null,{status:101,webSocket:client});
      }
      if(path==='/api/events'&&(p?.kind!=='token'||this.o.planMaintenance||this.o.authMode==='account'))
        fail(403,'realtime_forbidden');
      return await this.service.fetch(request,p??{kind:'token',spaceId:this.space});
    }catch(e){return failure(e);}
  }
  webSocketMessage(ws,message){
    if(message==='ping'){
      try{ws.send('pong');}catch{closeSocket(ws,1011);}
    }else closeSocket(ws,typeof message==='string'?1008:1003);
  }
  webSocketClose(ws,code){closeSocket(ws,validClose(code)?code:1000);}
  webSocketError(ws){closeSocket(ws,1011);}
}

export default {
  async fetch(request,env,ctx){
    const url=new URL(request.url);
    if(!isApi(url.pathname))return env.ASSETS.fetch(request);
    try{
      const o=options(env);
      if(!env.PLANS)fail(503,'unavailable');
      if(url.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname))fail(403,'forbidden_origin');
      const plan=spaceId=>env.PLANS.get(env.PLANS.idFromName(spaceId));
      return await route(request,{
        ...o,publicOrigin:o.publicOrigin??(o.authMode==='token'?url.origin:undefined),
        ip:request.headers.get('CF-Connecting-IP'),
        timingSafeEqual:(a,b)=>crypto.subtle.timingSafeEqual(a,b),
        background:task=>ctx.waitUntil(Promise.resolve().then(task).catch(()=>{})),
        dispatch:(req,principal)=>plan(principal.spaceId).fetch(req),
        close:(spaceId,target)=>plan(spaceId).fetch('https://internal.invalid/close',{
          method:'POST',headers:{'X-Meridian-Principal':JSON.stringify({spaceId})},body:JSON.stringify(target)
        })
      });
    }catch(e){return failure(e);}
  }
};
