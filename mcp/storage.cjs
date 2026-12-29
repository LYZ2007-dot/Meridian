'use strict';
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const P = require('../src/model.js');
const DesktopSync = require('../src/desktop-sync.js');
const CloudSync = require('../src/cloud-sync.js');
const revisionOf = text => createHash('sha256').update(text).digest('hex');
const writer = path.join(__dirname, 'PlanWriter.exe');
const maxChars = 20 * 1024 * 1024;
const maxSyncBytes = P.MAX_SYNC_BYTES;
const syncLimitMessage = '已开启云同步，单份日程不能超过 2 MiB（UTF-8）。请精简内容后重试，原文件未修改。';

function parse(text) {
  let original;
  try { original = text === '' ? P.initial() : JSON.parse(text); }
  catch { throw Error('Meridian 日程不是有效 JSON，已停止操作并保留原文件。'); }
  const plan = P.validate(original);
  // validate() normalizes older documents and strips unknown fields. Never
  // let a stale server silently downgrade files written by a future version.
  return {plan, writable:isDeepStrictEqual({monthlyGoals:[],memos:[],...original},plan), revision:revisionOf(text)};
}

function storage(args) {
  if (args.length && !(args.length === 2 && args[0] === '--verify' && /^[a-f0-9]{32}$/.test(args[1]))) {
    throw Error('参数无效。测试必须指定独立的 --verify ID。');
  }
  const run = (extra,input) => spawnSync(writer,[...args,...extra],{
    windowsHide:true, encoding:'utf8', timeout:15000, maxBuffer:64*1024*1024, input
  });
  // Environment.SpecialFolder is authoritative, even if Muse filters env vars.
  const root = run(['--folder']);
  if (root.status !== 0 || !path.isAbsolute(root.stdout)) throw Error('请在 Windows 上运行 build.ps1，重新生成 PlanWriter.exe。');
  const restores=new WeakMap();
  function previous({profileEpoch,revision}) {
    let old,action,restoreText;
    try{
      const item=ipc('--previous',JSON.stringify({profileEpoch,revision}));
      old=parse(item.text);
      action=item.action;
      if(item.text.startsWith('{')&&item.text.endsWith('}'))restoreText=item.text;
    }catch{throw Error('没有可以安全撤销的最后一次 MCP 操作。');}
    if(!old.writable)throw Error('备份已改变，不能安全撤销。');
    if(restoreText)restores.set(old.plan,{restoreText,revision,profileEpoch});
    return {plan:old.plan,result:{undone:action},restoreText};
  }
  function ipc(command,input) {
    const child=run([command],input);
    if(child.status!==0)throw Error('无法获取本机同步状态。');
    // Never forward the pipe, process errors or raw server responses.
    try{return JSON.parse(child.stdout);}
    catch{throw Error('无法解析本机同步状态。');}
  }
  function status(){
    let desktopRunning,state,serverOrigin=null;
    try{
      ({desktopRunning,state}=ipc('--sync-info'));
      if(state.serverUrl){
        const url=new URL(state.serverUrl);
        if(!url.username&&!url.password&&(url.protocol==='https:'||
           url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))serverOrigin=url.origin;
      }
    }catch{desktopRunning=false;state={lastError:'InvalidState'};}
    const authMode=['account','token'].includes(state.authMode)?state.authMode:'none';
    const username=authMode==='account'&&typeof state.username==='string'&&
      /^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿_-]{2,31}$/.test(state.username)?state.username:null;
    const lastError=['Conflict','Incompatible','Offline','Unauthorized','TooLarge','InvalidState'].includes(state.lastError)
      ?state.lastError:null;
    const lastSyncedAt=typeof state.lastSyncedAt==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/.test(state.lastSyncedAt)
      &&Number.isFinite(Date.parse(state.lastSyncedAt))?state.lastSyncedAt:null;
    return {enabled:state.enabled===true,desktopRunning:desktopRunning===true,serverOrigin,lastSyncedAt,pendingOffline:lastError==='Offline',lastError,
      authMode,username,needsLogin:state.needsLogin===true};
  }
  // Bound the whole child (including proxy discovery, DNS and body reads).
  // The native transport only accepts CAS headers and a fixed plan operation.
  function planRequest({generation,profileEpoch,revision},{body,headers,signal}){
    return new Promise((resolve,reject)=>{
      const failed=()=>reject(Error('同步请求失败。'));
      const child=execFile(writer,[...args,'--sync-request'],{
        windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024,timeout:4000,signal
      },(error,stdout)=>{
        if(error)return failed();
        try{
          const response=JSON.parse(stdout);
          if(response.stale||response.invalidState)return resolve(response);
          resolve({status:response.status,headers:{get:()=>response.rev},text:async()=>response.text});
        }catch{failed();}
      });
      child.stdin.on('error',failed);
      child.stdin.end(JSON.stringify({generation,profileEpoch,revision,body,match:headers['If-Match'],none:headers['If-None-Match']}));
    });
  }
  async function synchronize(force,profileEpoch){
    try{
      // Read settings under the same lock as atomic state/base replacements.
      const {desktopRunning,state}=ipc('--sync-info');
      if(state.needsLogin)return {syncStatus:'unauthorized'};
      if(state.lastError==='InvalidState'&&!state.enabled)return {syncStatus:'invalid_state'};
      if(!state.enabled)return {};
      if(desktopRunning)return {syncStatus:'desktop'};
      if(!force&&Date.now()-Date.parse(state.lastSyncedAt)<3000)return {};
      const snapshot=ipc('--sync-snapshot','snapshot\n');
      if(!snapshot)return {syncStatus:'desktop'};
      if(snapshot.profileEpoch!==profileEpoch)return {syncStatus:'pending_retry'};
      const {generation,revision,local,baseline,remoteRev}=snapshot;
      // Never let the automatic sync path normalize a protected local file.
      const disk=parse(local);
      if(!disk.writable)return {syncStatus:'incompatible'};
      let interrupted;
      const client=CloudSync.createClient({token:'native',fetchImpl:async(_,options)=>{
        const response=await planRequest(snapshot,options);
        if(response.stale||response.invalidState){
          interrupted=response.stale?'pending_retry':'invalid_state';
          throw Error('本机同步状态已变化。');
        }
        return response;
      }});
      // The original text can exceed the Writer limit even if its compact
      // upload would fit. Reject it before sending a PUT we cannot finish.
      const result=Buffer.byteLength(local,'utf8')>maxSyncBytes?{ok:false,httpStatus:413}:
        await client.sync({base:baseline?JSON.parse(baseline):null,baseRev:remoteRev,
          local:disk.plan,signal:AbortSignal.timeout(8000)});
      if(interrupted)return {syncStatus:interrupted};
      if([401,403].includes(result.httpStatus))return {syncStatus:'unauthorized'}; // Writer verified the stop.
      const error=result.ok?null:['Conflict','Incompatible','InvalidState'].includes(result.code)?result.code:
        result.code==='InvalidResponse'?'InvalidState':result.httpStatus===413?'TooLarge':'Offline';
      // Finish compares bytes. A 304, an equivalent pull or a successful
      // upload (notably after undo) must not rotate the previous file.
      let plan=null;
      if(result.ok&&result.rev)
        plan=local&&DesktopSync.same(disk.plan,result.plan)?local:P.serialize(result.plan);
      if(!ipc('--sync-finish',JSON.stringify({generation,profileEpoch,revision,plan,rev:result.rev,error})))
        return {syncStatus:'pending_retry'};
      if(error)return {syncStatus:({Offline:'pending_offline',Conflict:'conflict',Incompatible:'incompatible',
        TooLarge:'too_large'})[error]||'invalid_state'};
      // Both callers re-read the locked context after Finish, which returns
      // only a boolean and can preserve a different spelling of the same plan.
      return {syncStatus:'synced'};
    }catch{
      return {syncStatus:'invalid_state'};
    }
  }
  function readContext(){
    // Capture the profile before any async synchronization, including for a
    // create without a revision. Never redirect that operation after a switch.
    return new Promise((resolve,reject)=>{
      const fail=()=>reject(Error('无法安全读取 Meridian 当前档案，请检查活动档案指针和日程文件。'));
      const child=execFile(writer,[...args,'--read-context'],{
        windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:128*1024*1024
      },(error,stdout)=>{
        if(error)return fail();
        try{resolve(JSON.parse(stdout));}catch{fail();}
      });
      child.stdin.on('error',fail);
      child.stdin.end('{}');
    });
  }
  async function read(){
    const first=await readContext();
    const {syncStatus}=await synchronize(false,first.profileEpoch);
    // A disabled target or a cooldown can return no syncStatus at all.
    const {text,profileEpoch}=await readContext();
    if(profileEpoch!==first.profileEpoch)throw Error('当前档案已切换，请重新查询。');
    return {...parse(text),profileEpoch,syncStatus};
  }
  async function commit(action,base,plan,restoreText) {
    if (!base.writable) throw Error('文件包含其他版本的字段。请先核对 Meridian 与 MCP 版本，以免丢失数据。');
    const normalized=P.validate(plan);
    if((action==='update_monthly_goal'||action==='update_memo')&&isDeepStrictEqual(base.plan,normalized))
      return {revision:base.revision,changed:false,syncStatus:base.syncStatus};
    if(restoreText!==undefined){
      const proof=restores.get(plan);
      restores.delete(plan);
      if(action!=='undo_last_change'||proof?.restoreText!==restoreText||proof.revision!==base.revision||
         proof.profileEpoch!==base.profileEpoch||!isDeepStrictEqual(parse(restoreText).plan,normalized))
        throw Error('备份已改变，不能安全撤销。');
    }
    const text = restoreText??P.serialize(normalized);
    if (text.length > maxChars) throw Error('日程超过桌面版容量限制。');
    const revision = revisionOf(text);
    if (base.revision === revision) return {revision,changed:false};
    if (Buffer.byteLength(text,'utf8') > maxSyncBytes && ipc('--sync-info').state.enabled)
      throw Error(syncLimitMessage);
    const res = run([],action+'\n'+base.revision+'\n'+base.profileEpoch+'\n'+text);
    switch (res.status) {
      case 0:
      case 5: {
        const sync=await synchronize(true,base.profileEpoch);
        const current=await readContext();
        if(current.profileEpoch!==base.profileEpoch)
          throw Error('本机操作已保存，但当前档案已切换。请重新查询，勿重复操作。');
        const warning=res.status===5?{warning:'日程已保存，但操作日志未写入。请勿重复操作。'}:{};
        return {revision:sync.syncStatus==='synced'?revisionOf(current.text):revision,changed:true,...warning,...sync};
      }
      case 3: throw Error('保存期间日程已变化。请重新查询后再操作。');
      case 4: throw Error('请先退出不支持同步的旧版 Meridian（或朝暮）。');
      case 6: throw Error(syncLimitMessage);
      default: throw Error('无法确认写入结果。请先重新查询，检查存储目录和权限。');
    }
  }
  return {read,commit,previous,status};
}
module.exports = {storage,revisionOf};
