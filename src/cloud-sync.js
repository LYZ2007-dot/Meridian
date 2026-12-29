'use strict';

const CloudSync = ((desktop,model)=>{
  class InvalidResponse extends Error {}
  const validRev=rev=>typeof rev==='string'&&/^"[\x21\x23-\x7e]+"$/.test(rev);
  const normalize=plan=>desktop.parse(JSON.stringify(plan));
  const failure=(code,message,context)=>({ok:false,code,message,...context});


  const apiErrors=new Map([
    [400,['invalid_json','invalid_request','invalid_username','invalid_email','weak_password','invalid_code',
      'invalid_reset','invalid_plan','invalid_precondition','invalid_upgrade']],
    [401,['unauthorized','invalid_credentials','invalid_ticket']],
    [403,['invalid_invite','forbidden_origin','legacy_read_only','realtime_forbidden','admin_forbidden']],
    [404,['not_found','empty']],
    [405,['method_not_allowed']],
    [409,['registration_unavailable','email_disabled','already_verified','bootstrap_unavailable','state_changed']],
    [413,['payload_too_large']],
    [415,['unsupported_media_type']],
    [426,['upgrade_required']],
    [428,['precondition_required']],
    [429,['rate_limited']],
    [500,['internal_error']],
    [503,['unavailable','too_many_streams']]
  ]);
  function apiFailure(code,httpStatus=0,retryAfter=null){
    return Object.assign(new Error(code),{code,httpStatus,retryAfter});
  }
  function origin(baseUrl){
    try{
      const value=baseUrl||globalThis.location?.origin;
      const url=new URL(value);
      if(value===url.origin||value===url.origin+'/'){
        if(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))
          return url.origin;
      }
    }catch{/* Do not include an invalid endpoint in an error. */}
    throw apiFailure('invalid_request');
  }
  const exact=(object,...keys)=>object&&typeof object==='object'&&!Array.isArray(object)&&
    Object.keys(object).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(object,k));
  const iso=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
  function validAddress(value){
    if(typeof value!=='string'||value.length>254)return false;
    const [local,domain,...extra]=value.split('@');
    return !extra.length&&/^[a-z0-9._%+-]{1,64}$/.test(local)&&!/^\.|\.\.|\.$/.test(local)&&
      domain?.includes('.')&&domain.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
  }
  // Both registration forms use the server's Unicode rules. HTML minlength
  // counts UTF-16 units and would accept some passwords shorter than 8.
  function registrationError({username,email,inviteCode,code,password}){
    if(!/^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿_-]{2,31}$/.test(username.trim().normalize('NFKC')))return 'invalid_username';
    if(/[^\x00-\x7f]/.test(email.trim())||!validAddress(email.trim().toLowerCase()))return 'invalid_email';
    if(!inviteCode.trim())return 'invalid_invite';
    if(code!==undefined&&!/^[0-9]{6}$/.test(code))return 'code_format';
    const size=Array.from(password).length;
    if(size<8||size>128||!password.trim()||/[\p{Cs}\p{Cc}]/u.test(password))return 'weak_password';
    return null;
  }
  const validUser=u=>exact(u,'id','username','email','emailVerified')&&typeof u.id==='string'&&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(u.id)&&
    typeof u.username==='string'&&/^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿_-]{2,31}$/.test(u.username)&&
    validAddress(u.email)&&typeof u.emailVerified==='boolean';
  const recovery=value=>typeof value==='string'&&/^mr_[\w-]{32}$/.test(value);
  function validResponse(path,v){
    if(!v||typeof v!=='object')return false;
    switch(path){
      case 'health':
        return v.ok===true&&v.service==='meridian-sync'&&(exact(v,'ok','service')||
          exact(v,'ok','service','protocolVersion','authMode','emailVerification','realtime')&&v.protocolVersion===2&&
          typeof v.emailVerification==='boolean'&&(v.authMode==='token'?v.realtime==='sse'&&!v.emailVerification:
            ['account','hybrid'].includes(v.authMode)&&v.realtime==='ws'));
      case 'ws-ticket':return exact(v,'ticket','expiresIn')&&v.expiresIn===30&&typeof v.ticket==='string'&&/^mw_[\w-]{42}[AEIMQUYcgkosw048]$/.test(v.ticket);
      case 'login':
      case 'register':return (path==='login'?exact(v,'user','token'):exact(v,'user','token','recoveryCode')&&recovery(v.recoveryCode))&&
        validUser(v.user)&&typeof v.token==='string'&&/^ms_[\w-]{42}[AEIMQUYcgkosw048]$/.test(v.token);
      case 'me':return exact(v,'user','expiresAt')&&validUser(v.user)&&iso(v.expiresAt);
      case 'verify-email':return exact(v,'user')&&validUser(v.user)&&v.user.emailVerified;
      case 'reset-password':return exact(v,'ok','recoveryCode')&&v.ok===true&&recovery(v.recoveryCode);
      default:return path.startsWith('send-')?exact(v,'ok','retryAfter')&&v.ok===true&&v.retryAfter===60:
        exact(v,'ok')&&v.ok===true;
    }
  }
  function authRequest(root,fetchImpl,token){
    return async(path,body,{signal}={})=>{
      const authorized=['me','logout','logout-all','change-password','send-verify-code','verify-email','ws-ticket'].includes(path);
      if(authorized&&(!token||typeof token!=='string'))throw apiFailure('missing_token');
      const endpoint=path==='health'||path==='ws-ticket'?path:'auth/'+path;
      const get=path==='health'||path==='me';
      const headers=authorized?{Authorization:'Bearer '+token}:{};
      let response;
      try{
        if(!get)headers['Content-Type']='application/json';
        response=await fetchImpl(root+'/api/'+endpoint,{
          method:get?'GET':'POST',headers,signal,cache:'no-store',credentials:'omit',redirect:'error',
          ...(get?{}:{body:JSON.stringify(body)})
        });
      }catch(e){throw apiFailure(signal?.aborted||e?.name==='AbortError'?'aborted':'network_error');}
      const status=response?.status??0;
      const header=response?.headers?.get?.('Retry-After');
      const retry=/^\d+$/.test(header)&&Number.isSafeInteger(Number(header))?Number(header):null;
      let value;
      try{value=await response.json();}
      catch(e){throw apiFailure(signal?.aborted||e?.name==='AbortError'?'aborted':'invalid_response',status,retry);}
      if(exact(value,'error')&&apiErrors.get(status)?.includes(value.error))throw apiFailure(value.error,status,retry);
      const expected=path==='register'?201:path.startsWith('send-')?202:200;
      if(status!==expected||!validResponse(path,value))throw apiFailure('invalid_response',status,retry);
      return value;
    };
  }
  function createAuthClient({baseUrl,fetchImpl=globalThis.fetch,token}={}){
    const request=authRequest(origin(baseUrl),fetchImpl,token);
    return {
      health:options=>request('health',null,options),
      sendRegisterCode:(body,options)=>request('send-register-code',body,options),
      register:(body,options)=>request('register',body,options),
      login:(body,options)=>request('login',body,options),
      me:options=>request('me',null,options),
      logout:options=>request('logout',{},options),
      logoutAll:options=>request('logout-all',{},options),
      changePassword:(body,options)=>request('change-password',body,options),
      sendResetCode:(body,options)=>request('send-reset-code',body,options),
      resetPassword:(body,options)=>request('reset-password',body,options),
      sendVerifyCode:options=>request('send-verify-code',{},options),
      verifyEmail:(body,options)=>request('verify-email',body,options)
    };
  }
  function parseSocketMessage(text){
    if(text==='pong')return {type:'pong'};
    if(typeof text!=='string'||text.length>8192||new TextEncoder().encode(text).length>8192)return null;
    try{
      const value=JSON.parse(text);
      if(exact(value,'type','rev','updatedAt')&&value.type==='plan_updated'&&typeof value.rev==='string'&&
        /^"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9]\d*"$/.test(value.rev)&&
        iso(value.updatedAt))return value;
    }catch{/* Ignore non-protocol messages. */}
    return null;
  }

  function createClient({baseUrl='',token,fetchImpl=globalThis.fetch}={}){
    if(typeof token!=='string'||!token)throw new TypeError('A sync token is required.');
    const root=baseUrl.replace(/\/$/,'');
    const request=(path,{headers,...options}={})=>fetchImpl(`${root}/api/${path}`,{
      ...options, headers:{...headers,Authorization:`Bearer ${token}`},
      cache:'no-store',credentials:'omit',redirect:'error'
    });

    // The caller owns the snapshots. Advance its base only after a successful result.
    async function sync({base=null,baseRev=null,local=null,signal}={}){
      const context={base,baseRev,local,remote:null,remoteRev:null};
      const fail=(code,message,extra)=>failure(code,message,{...context,...extra});
      const success=(plan,rev,status)=>({ok:true,plan,rev,status});
      const httpError=response=>fail('HTTP',`Sync server returned HTTP ${response.status}.`,{httpStatus:response.status});
      const sizeCheck=text=>{
        const bytes=new TextEncoder().encode(text).byteLength;
        if(bytes>model.MAX_SYNC_BYTES)throw new desktop.TooLarge(bytes);
      };
      async function readPlanText(response){
        let bytes;
        if(response.body?.getReader){
          const reader=response.body.getReader(),chunks=[];
          let length=0;
          try{
            while(true){
              const {done,value}=await reader.read();
              if(done)break;
              length+=value.byteLength;
              if(length>model.MAX_SYNC_BYTES){
                // A slow peer must not delay rejection by holding cancellation open.
                reader.cancel().catch(()=>{});
                throw new desktop.TooLarge(length);
              }
              if(value.byteLength)chunks.push(value);
            }
          }finally{reader.releaseLock();}
          bytes=new Uint8Array(length);
          let offset=0;
          for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
        }else if(response.arrayBuffer){
          bytes=await response.arrayBuffer();
          if(bytes.byteLength>model.MAX_SYNC_BYTES)throw new desktop.TooLarge(bytes.byteLength);
        }else if(token==='native'&&response.text){
          // The Windows bridges only expose strings. SyncHttp.Read already
          // bounds the raw stream and decodes with strict UTF-8 before IPC.
          const raw=await response.text();
          sizeCheck(raw);
          return raw;
        }else throw new InvalidResponse();
        try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
        catch{throw new InvalidResponse();}
      }
      async function readRemote(response){
        context.remoteRev=response.headers.get('ETag');
        context.remote=null;
        delete context.remoteText;
        const raw=await readPlanText(response);
        context.remoteText=raw;
        // Preserve the original BOM in remoteText and count it against the cap.
        context.remote=JSON.parse(raw.replace(/^\uFEFF/,''));
        if(!validRev(context.remoteRev))throw new InvalidResponse();
        try{
          const plan=desktop.parse(raw);
          sizeCheck(model.serialize(plan));
          return plan;
        }
        catch(error){
          if(error instanceof desktop.Incompatible||error instanceof desktop.TooLarge)throw error;
          throw new InvalidResponse();
        }
      }
      try{
        if((base===null)!==(baseRev===null)||(baseRev!==null&&!validRev(baseRev)))
          return fail('InvalidState','Pass the last synced plan and its exact ETag together.');
        const ancestor=base===null?null:normalize(base);
        const draft=local===null?ancestor:normalize(local);
        const unbound=ancestor===null;
        const emptyLocal=draft===null||desktop.same(draft,model.initial());
        const dirty=!desktop.same(draft,ancestor);
        let next=draft, expected=baseRev;

        // A bound dirty client can try CAS immediately. Other clients pull first.
        if(unbound||!dirty){
          const response=await request('plan',{signal,headers:baseRev===null?{}:{'If-None-Match':baseRev}});
          if(response.status===304&&baseRev!==null)return success(ancestor,baseRev,'unchanged');
          if(response.status===200){
            const remote=await readRemote(response);
            if(unbound&&!emptyLocal&&!desktop.same(draft,remote))
              return fail('Conflict','Both devices have plans but there is no shared baseline. Choose a plan before syncing.');
            return success(remote,context.remoteRev,'pulled');
          }
          if(response.status!==404)return httpError(response);
          if(!unbound)return fail('Conflict','The previously synced cloud plan is missing.');
          if(emptyLocal)return success(draft,null,'empty');
        }

        // One initial write plus up to three CAS retries. Rebase the original draft
        // each time so old remote changes cannot reappear after a newer write.
        for(let attempt=0;attempt<=3;attempt++){
          const body=model.serialize(next);
          sizeCheck(body);
          const response=await request('plan',{method:'PUT',signal,body,headers:{
            'Content-Type':'application/json',...(expected===null?{'If-None-Match':'*'}:{'If-Match':expected})
          }});
          if(response.status===200){
            const rev=response.headers.get('ETag');
            if(!validRev(rev))return fail('InvalidResponse','The sync server omitted a valid ETag.');
            return success(next,rev,attempt?'merged':'pushed');
          }
          if(response.status===404&&!unbound)
            return fail('Conflict','The previously synced cloud plan is missing.',{remote:null,remoteRev:null,remoteText:undefined});
          if(response.status!==409)return httpError(response);
          const remote=await readRemote(response);
          if(desktop.same(draft,remote))return success(remote,context.remoteRev,'pulled');
          if(unbound)return fail('Conflict','Another device initialized the cloud plan. Choose a plan before syncing.');
          next=desktop.merge(ancestor,draft,remote);
          if(desktop.same(next,remote))return success(remote,context.remoteRev,'pulled');
          expected=context.remoteRev;
        }
        return fail('RetryLimit','The cloud plan kept changing. Try again with the original draft.');
      }catch(error){
        if(error instanceof desktop.TooLarge)return httpError({status:413});
        if(error instanceof SyntaxError||error instanceof InvalidResponse)return fail('InvalidResponse','Invalid plan response.');
        if(error instanceof desktop.Conflict)return fail('Conflict',error.message);
        if(error instanceof desktop.Incompatible)return fail('Incompatible',error.message);
        return fail(signal?.aborted?'Aborted':'SyncError',error.message);
      }
    }

    const openEvents=({signal}={})=>request('events',{signal,headers:{Accept:'text/event-stream'}});
    async function eventSourceUrl({signal}={}){
      const response=await request('events',{signal,headers:{Accept:'application/json'}});
      if(!response.ok)throw Object.assign(new Error(`Sync server returned HTTP ${response.status}.`),{httpStatus:response.status});
      const {ticket}=await response.json();
      if(typeof ticket!=='string'||!ticket)throw new Error('The sync server omitted the SSE ticket.');
      return `${root}/api/events?ticket=${encodeURIComponent(ticket)}`;
    }
    async function webSocketUrl(options){
      const base=origin(baseUrl);
      const {ticket}=await authRequest(base,fetchImpl,token)('ws-ticket',{},options);
      return base.replace(/^http/,'ws')+'/api/ws?ticket='+encodeURIComponent(ticket);
    }
    return {sync,openEvents,eventSourceUrl,webSocketUrl};
  }

  // Feed decoded UTF-8 chunks. Handle comments, split CRLF and multiline data.
  function createEventParser({onEvent,onRetry=()=>{}}){
    let first=true, afterCR=false, line='', type='', id='', data=[];
    function finishLine(){
      if(!line){
        if(data.length)onEvent({type:type||'message',data:data.join('\n'),id});
        type=''; data=[];
        return;
      }
      const colon=line.indexOf(':');
      const name=colon<0?line:line.slice(0,colon);
      const value=colon<0?'':line.slice(colon+1).replace(/^ /,'');
      if(name==='data')data.push(value);
      if(name==='event')type=value;
      if(name==='id'&&!value.includes('\0'))id=value;
      if(name==='retry'&&/^\d+$/.test(value)&&Number.isSafeInteger(Number(value)))onRetry(Number(value));
      line='';
    }
    return {push(chunk){
      for(const char of chunk){
        if(first){first=false;if(char==='\uFEFF')continue;}
        if(afterCR&&char==='\n'){afterCR=false;continue;}
        afterCR=char==='\r';
        if(afterCR||char==='\n')finishLine();
        else line+=char;
      }
    }};
  }

  function reconnectDelay(attempt,{initialMs=1000,maxMs=30_000,random=Math.random}={}){
    const ceiling=Math.min(maxMs,initialMs*2**Math.max(0,attempt));
    return Math.round(ceiling*(0.5+0.5*random()));
  }
  return {createClient,createAuthClient,registrationError,parseSocketMessage,createEventParser,reconnectDelay};
})(typeof module==='object'?require('./desktop-sync'):DesktopSync,
   typeof module==='object'?require('./model'):Planner);
if(typeof module==='object')module.exports=CloudSync;
