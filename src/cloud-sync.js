'use strict';

const CloudSync = ((desktop,model)=>{
  class InvalidResponse extends Error {}
  const validRev=rev=>typeof rev==='string'&&/^"[\x21\x23-\x7e]+"$/.test(rev);
  const normalize=plan=>desktop.parse(JSON.stringify(plan));
  const failure=(code,message,context)=>({ok:false,code,message,...context});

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
      async function readRemote(response){
        context.remoteRev=response.headers.get('ETag');
        const raw=await response.text();
        context.remote=null;
        context.remoteText=raw;
        context.remote=JSON.parse(raw);
        if(!validRev(context.remoteRev))throw new InvalidResponse();
        try{return desktop.parse(raw);}
        catch(error){
          if(error instanceof desktop.Incompatible)throw error;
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
          const response=await request('plan',{method:'PUT',signal,body:JSON.stringify(next),headers:{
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
    return {sync,openEvents,eventSourceUrl};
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
  return {createClient,createEventParser,reconnectDelay};
})(typeof module==='object'?require('./desktop-sync'):DesktopSync,
   typeof module==='object'?require('./model'):Planner);
if(typeof module==='object')module.exports=CloudSync;
