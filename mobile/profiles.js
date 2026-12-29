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

  let connection;
  function database(){
    if(!connection)connection=new Promise((resolve,reject)=>{
      const request=indexedDB.open('meridian-auth-v2',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('sessions',{keyPath:'profileKey'});
      request.onerror=request.onblocked=()=>reject(fail('storage'));
      request.onsuccess=()=>{
        const db=request.result;
        db.onversionchange=()=>{db.close();connection=null;};
        resolve(db);
      };
    }).catch(error=>{connection=null;throw error;});
    return connection;
  }

  // All mutators are synchronous. With no Web Locks, the readwrite transaction
  // itself serializes the pointer check and localStorage writes across tabs.
  // Publish the pointer last. Roll back earlier writes on quota/IDB failure.
  function run(work,{credentials=!!id,verify}={}){
    const execute=async()=>{
      const before=new Map(),after=new Map(),rollback=[];
      function set(name,value){
        if(!before.has(name))before.set(name,localStorage.getItem(name));
        if(value===null)localStorage.removeItem(name);
        else localStorage.setItem(name,value);
        after.set(name,value);
      }
      function commit(store,session){
        if(!current())throw fail('stale');
        const result=work({store,session,set,onAbort:fn=>rollback.push(fn)});
        if(result?.then)throw fail('invalid_state');
        return result;
      }
      try{
        // Verify external IDB state under the same Web Lock, before opening
        // the short session transaction. Its mutator must stay synchronous.
        if(verify&&navigator.locks&&!await verify())return false;
        if(!credentials&&navigator.locks)return commit();
        const db=await database();
        return await new Promise((resolve,reject)=>{
          const tx=db.transaction('sessions','readwrite');
          const store=tx.objectStore('sessions');
          const get=store.get(id||'root');
          let result,error;
          const finish=()=>{
            try{result=commit(store,get.result);}
            catch(e){error=e;tx.abort();}
          };
          get.onsuccess=()=>{
            if(!verify||navigator.locks)return finish();
            // Without Web Locks, config replacements and generated notes
            // share this readwrite transaction as a mutex. Keep it open only
            // for the short, separate AI database operation (never network).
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
          tx.oncomplete=()=>resolve(result);
          tx.onabort=()=>reject(error||fail('storage'));
        });
      }catch(error){
        for(const [name,value] of [...after].reverse())try{
          if(localStorage.getItem(name)!==value)continue;
          const old=before.get(name);
          if(old===null)localStorage.removeItem(name);
          else localStorage.setItem(name,old);
        }catch{/* A partially prepared destination is always disabled. */}
        for(const restore of rollback.reverse())restore();
        throw error;
      }
    };
    return navigator.locks?navigator.locks.request('meridian-profiles-v2',execute):execute();
  }

  function snapshot(target){
    const name=keyFor(target);
    return [name,name+'.previous',name+'.cloud'].map(k=>localStorage.getItem(k));
  }
  async function offline(){
    const source=localStorage.getItem(root);
    if(!source)return null;
    const plan=DesktopSync.parse(source);
    if(new TextEncoder().encode(source).length>Planner.MAX_SYNC_BYTES||Planner.planBytes(plan)>Planner.MAX_SYNC_BYTES)throw fail('payload_too_large');
    return {source,count:plan.tasks.length,goals:plan.monthlyGoals.length,memos:plan.memos.length,
      notes:plan.memos.reduce((sum,m)=>sum+m.annotations.length,0),summary:(await digest(source)).slice(0,12)};
  }
  function activate({set,store},session,preview,copy,config){
    const target=session?.profileKey??null;
    const next={profileKey:target,profileEpoch:epoch()};
    if(session){
      const name=keyFor(target);
      if(!DesktopSync.same(snapshot(target),preview))throw fail('state_changed');
      if(copy&&(preview.some(v=>v!==null)||localStorage.getItem(root)!==copy.source))throw fail('state_changed');
      store.put(session);
      set(name+'.cloud',JSON.stringify({...config,syncBase:config.syncBase&&Planner.wire(config.syncBase),enabled:false,needsLogin:false,sessionEpoch:next.profileEpoch}));
      if(preview[0]===null)set(name,Planner.serialize(copy?DesktopSync.parse(copy.source):Planner.initial()));
    }
    if(id&&id!==target)store.delete(id);
    if(!id||!target){
      // Never resume the old key automatically when returning from an account.
      const legacy=localStorage.getItem(root+'.cloud');
      if(legacy!==null){
        const old=JSON.parse(legacy);
        if(old.enabled||old.token)set(root+'.cloud',JSON.stringify({...old,enabled:false,token:''}));
      }
    }
    set(pointer,JSON.stringify(next));
  }
  return {key,keyFor,id,version,invalid,current,run,identity,offline,activate,snapshot,pointer,fail};
})();
