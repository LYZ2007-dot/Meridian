'use strict';
// A document owns exactly one profile. Only a reload may change its keys,
// in-memory plan, undo history and editing surface.
const MobileProfiles=(()=>{
  const root='shiyu.planner.v1',prefix='shiyu.planner.v2.',pointer=prefix+'active';
  const defaults={profileKey:null,profileEpoch:'0'.repeat(32)};
  const keyFor=id=>id===null?root:prefix+id;
  const hex=bytes=>Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('');
  const epoch=()=>hex(crypto.getRandomValues(new Uint8Array(16)));
  const digest=async text=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
  const identity=userId=>digest(JSON.stringify([location.origin,userId]));
  const fail=code=>Object.assign(new Error(code),{code});
  const web=!window.__ZHAOMU_IOS__&&!window.webkit?.messageHandlers?.planner&&/^https?:$/.test(location.protocol);
  let raw=null,profile=defaults,invalid=false;
  if(web)try{
    raw=localStorage.getItem(pointer);
    if(raw!==null){
      const value=JSON.parse(raw);
      if(!value||Object.keys(value).length!==2||
         !(value.profileKey===null||typeof value.profileKey==='string'&&/^[a-f0-9]{64}$/.test(value.profileKey))||
         typeof value.profileEpoch!=='string'||!/^[a-f0-9]{32}$/.test(value.profileEpoch))throw fail('invalid_state');
      profile=value;
    }
  }catch{invalid=true;}
  const {profileKey:id,profileEpoch:version}=profile;
  const key=keyFor(id);
  function current(){
    try{return !invalid&&(!web||localStorage.getItem(pointer)===raw);}
    catch{return false;}
  }

  const pending='meridian.profiles.pending',journal='!undo';
  const profileName=k=>k===root||/^shiyu\.planner\.v2\.[a-f0-9]{64}$/.test(k);
  const get=k=>localStorage.getItem(k);
  const write=(k,v)=>v===null?localStorage.removeItem(k):localStorage.setItem(k,v);
  const exclusive=fn=>navigator.locks?navigator.locks.request('meridian-profiles-v2',fn):fn();
  let connection;
  function database(){
    if(!connection)connection=new Promise((resolve,reject)=>{
      const request=indexedDB.open('meridian-auth-v2',2);
      let stopped=false;
      const stop=()=>{stopped=true;clearTimeout(timer);reject(fail('storage'));};
      const timer=setTimeout(stop,6000);
      request.onupgradeneeded=()=>{
        const db=request.result;
        if(!db.objectStoreNames.contains('sessions'))db.createObjectStore('sessions',{keyPath:'profileKey'});
        db.createObjectStore('copies');
      };
      request.onerror=request.onblocked=stop;
      request.onsuccess=()=>{
        clearTimeout(timer);
        const db=request.result;
        if(stopped){db.close();return;}
        db.onversionchange=db.onclose=()=>{db.close();connection=null;};
        resolve(db);
      };
    }).catch(error=>{connection=null;throw error;});
    return connection;
  }

  // Sessions, parked plans, previous versions and sync bases share a commit.
  // Keep the no-Web-Locks mutex alive for the separate AI configuration check.
  async function transaction(keys,work,verify){
    const db=await database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['sessions','copies'],'readwrite',{durability:'strict'});
      const store=tx.objectStore('sessions'),copies=tx.objectStore('copies');
      const reads=keys.map(k=>[k,copies.get(k)]);
      // With the Web Lock and no session or cold reads, queue the writes
      // immediately. Without it the first read must still acquire the mutex.
      const direct=!id&&navigator.locks&&!keys.length&&!verify;
      const session=direct?null:store.get(id||'root');
      let result,error;
      const timeout=setTimeout(()=>{try{tx.abort();}catch{}},10000);
      const finish=()=>{
        try{
          const values=new Map(reads.map(([k,r])=>[k,r.result]));
          result=work({store,copies,values,session:session?.result});
          if(result?.then)throw fail('invalid_state');
          if(direct)tx.commit?.();
        }catch(e){error=e;tx.abort();}
      };
      if(direct)finish();
      else session.onsuccess=()=>{
        if(!verify)return finish();
        let valid;
        verify().then(ok=>{valid=!!ok;},e=>{error=e;valid=false;});
        function resume(){
          if(valid===undefined)store.getKey('root').onsuccess=resume;
          else if(error)tx.abort();
          else if(valid)finish();
          else result=false;
        }
        resume();
      };
      tx.oncomplete=()=>{clearTimeout(timeout);resolve(result);};
      tx.onabort=()=>{clearTimeout(timeout);reject(error||fail('storage'));};
    });
  }

  // localStorage cannot participate in an IDB transaction. Persist an undo
  // image first, mark publication in LS and delete the image atomically with
  // the cold writes. A crash with just the marker means IDB already committed.
  function restore(entries){
    // Free the new active plan before bringing a large parked plan back.
    for(const [name,value] of entries)if(value===null)write(name,null);
    for(const [name,value] of entries)if(value!==null&&get(name)!==value)write(name,value);
  }
  async function recover(){
    if(!web||!get(pending))return;
    await exclusive(()=>transaction([journal],({values,copies})=>{
      const marker=get(pending);
      if(!marker)return;
      const undo=values.get(journal);
      if(undo){
        if(undo.token!==marker)throw fail('storage');
        restore(undo.entries);
        copies.delete(journal);
      }
      write(pending,null);
    }));
    if(!current()){location.reload();throw fail('stale');}
  }
  function run(work,{verify,read=[],writes=[]}={}){
    return exclusive(async()=>{
      if(verify&&navigator.locks&&!await verify())return false;
      const rollback=[],before=new Map();
      let publishing=false;
      const token=writes.length?epoch():null;
      if(token){
        await transaction([],({copies})=>{
          if(!current()||get(pending))throw fail('stale');
          for(const k of writes)before.set(k,get(k));
          copies.put({token,entries:[...before]},journal);
        });
      }
      const set=(name,value)=>{
        if(!before.has(name))throw fail('invalid_state');
        if(!publishing){write(pending,token);publishing=true;}
        write(name,value);
      };
      try{
        const checkOwner=token&&!navigator.locks;
        const result=await transaction(checkOwner?[journal,...read]:read,ctx=>{
          if(!current()||get(pending))throw fail('stale');
          // A competing tab without Web Locks may have prepared a newer image.
          if(token){
            if(checkOwner&&ctx.values.get(journal)?.token!==token)throw fail('stale');
            for(const [k,v] of before)if(get(k)!==v)throw fail('stale');
            ctx.copies.delete(journal);
          }
          return work({...ctx,set,onAbort:fn=>rollback.push(fn)});
        },navigator.locks?null:verify);
        if(publishing)write(pending,null);
        return result;
      }catch(error){
        try{
          if(token&&get(pending)===token){
            restore([...before]);
            write(pending,null);
          }
        }finally{for(const fn of rollback.reverse())fn();}
        throw error;
      }
    });
  }

  // Copy old values durably before reclaiming their space. Interrupted
  // migrations can be repeated even when LS has no room for another key.
  function collectMoves(){
    const names=new Set([key]);
    for(const k of Object.keys(localStorage)){
      const name=k.replace(/\.(previous|cloud)$/,'');
      if(profileName(name))names.add(name);
    }
    const moves=[];
    for(const name of names){
      const prev=get(name+'.previous'),raw=get(name+'.cloud');
      if(prev!==null)moves.push([name+'.previous',prev,null,prev]);
      if(raw){
        let value;
        try{value=JSON.parse(raw);}catch{/* Leave malformed settings for protected reading. */}
        if(value?.syncBase&&typeof value.syncBase==='object'&&!value.baseRef){
          const {syncBase,...settings}=value;
          const baseRef='migrated:'+settings.remoteRev;
          moves.push([name+'.cloud',raw,JSON.stringify({...settings,syncBase:null,baseRef}),
            {baseRef,text:JSON.stringify(syncBase)}]);
        }
      }
      if(name!==key&&get(name)!==null)moves.push([name,get(name),null,get(name)]);
    }
    return moves;
  }
  async function migrate(){
    if(!collectMoves().length)return;
    await exclusive(async()=>{
      // Another tab may have finished migrating while we waited for the lock.
      const moves=collectMoves();
      if(!moves.length)return;
      await transaction([],({copies})=>{
        if(!current()||get(pending))throw fail('stale');
        for(const [k,old,value,copy] of moves){
          // A peer's last storage update can arrive while IndexedDB opens.
          const raw=get(k);
          if(raw===value)continue;
          if(raw!==old)throw fail('stale');
          copies.put(copy,k);
        }
      });
      for(const [k,old,value] of moves){
        if(!current())throw fail('stale');
        if(get(k)===value)continue;
        if(get(k)!==old)throw fail('stale');
        write(k,value);
      }
    });
  }
  function hydrate(raw,base){
    if(!raw)return raw;
    const settings=JSON.parse(raw);
    if(!Object.hasOwn(settings,'baseRef'))return raw;
    if(!settings.baseRef||settings.baseRef!==base?.baseRef||settings.syncBase!==null)throw fail('storage');
    settings.syncBase=JSON.parse(base.text);
    return JSON.stringify(settings);
  }
  async function loadSettings(){
    await migrate();
    const name=key+'.cloud',raw=get(name);
    if(!raw||!JSON.parse(raw)?.baseRef)return {raw,text:raw};
    return run(({values})=>{
      if(get(name)!==raw)throw fail('stale');
      return {raw,text:hydrate(raw,values.get(name))};
    },{read:[name]});
  }
  const previous=()=>run(({values})=>values.get(key+'.previous')??null,{read:[key+'.previous']});
  const plan=(ctx,name)=>name===key?get(name):ctx.values.get(name)??null;
  const exists=target=>get(keyFor(target)+'.cloud')!==null||get(keyFor(target))!==null;
  async function offline(){
    const source=await run(ctx=>plan(ctx,root),{read:[root]});
    if(!source)return null;
    const value=DesktopSync.parse(source);
    if(new TextEncoder().encode(source).length>Planner.MAX_SYNC_BYTES||Planner.planBytes(value)>Planner.MAX_SYNC_BYTES)throw fail('payload_too_large');
    return {source,count:value.tasks.length,goals:value.monthlyGoals.length,memos:value.memos.length,
      notes:value.memos.reduce((sum,m)=>sum+m.annotations.length,0),summary:(await digest(source)).slice(0,12)};
  }
  function switchKeys(target){
    const name=keyFor(target);
    return {read:[name,name+'.cloud',root],writes:[key,key+'.cloud',name,name+'.cloud',pointer]};
  }
  function activate(ctx,session,copy,decode,initial){
    const {set,store,copies,values}=ctx,target=session?.profileKey??null;
    const next={profileKey:target,profileEpoch:epoch()},name=keyFor(target);
    const dest=plan(ctx,name);
    if(session){
      const raw=get(name+'.cloud');
      if(copy&&(dest!==null||raw!==null||plan(ctx,root)!==copy.source))throw fail('state_changed');
      if((dest===null)!==(raw===null))throw fail('invalid_state');
      if(dest!==null)DesktopSync.parse(dest);
      const config=raw?decode(hydrate(raw,values.get(name+'.cloud')),true):initial;
      store.put(session);
      set(name+'.cloud',JSON.stringify({...config,syncBase:null,enabled:false,needsLogin:false,sessionEpoch:next.profileEpoch,
        username:session.username,emailVerified:initial.emailVerified,lastError:''}));
    }
    if(id!==target){
      const old=get(key),cloud=get(key+'.cloud');
      if(old!==null)copies.put(old,key);
      else copies.delete(key);
      if(id)store.delete(id);
      if(cloud!==null){
        const {baseRef,...settings}=JSON.parse(cloud);
        // Keep only the account's last ETag. On re-login it can identify
        // the exact ancestor of an offline draft without retaining its body.
        const paused=id?{resumeRev:settings.remoteRev??settings.resumeRev}:{token:''};
        set(key+'.cloud',JSON.stringify({...settings,enabled:false,syncBase:null,remoteRev:null,lastSyncedAt:null,...paused}));
      }
      copies.delete(key+'.previous');copies.delete(key+'.cloud');
      set(key,null);
      set(name,dest??(session?Planner.serialize(copy?DesktopSync.parse(copy.source):Planner.initial()):null));
      copies.delete(name);
    }
    if(!target&&get(root+'.cloud')){
      // A pre-upgrade parked root must never reactivate an old token.
      const legacy=JSON.parse(get(root+'.cloud'));
      if(legacy.enabled||legacy.token)set(root+'.cloud',JSON.stringify({...legacy,enabled:false,token:''}));
    }
    set(pointer,JSON.stringify(next));
  }
  return {key,keyFor,id,version,invalid,current,run,identity,offline,activate,exists,switchKeys,pointer,fail,
    web,recover,loadSettings,previous,epoch};
})();
