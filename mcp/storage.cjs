'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const P = require('../src/model.js');
const CloudSync = require('../src/cloud-sync.js');
const revisionOf = text => createHash('sha256').update(text).digest('hex');
const writer = path.join(__dirname, 'PlanWriter.exe');
const maxChars = 20 * 1024 * 1024;
const maxSyncBytes = 2 * 1024 * 1024;
const syncLimitMessage = '已开启云同步，单份日程不能超过 2 MiB（UTF-8）。请精简内容后重试，原文件未修改。';

function parse(text) {
  let original;
  try { original = text === '' ? P.initial() : JSON.parse(text); }
  catch { throw Error('Meridian 日程不是有效 JSON，已停止操作并保留原文件。'); }
  const plan = P.validate(original);
  // validate() normalizes older documents and strips unknown fields. Never
  // let a stale server silently downgrade files written by a future version.
  return {plan, writable:isDeepStrictEqual(original,plan), revision:revisionOf(text)};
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
  const folder = root.stdout;
  function readFile(name) {
    try {
      const target = path.join(folder,name);
      if (fs.statSync(target).size > 4 * maxChars) throw Error();
      const text = new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(target));
      if (!text || text.length > maxChars) throw Error();
      return text;
    } catch {
      throw Error('无法安全读取 Meridian 的 '+name+'，已停止操作。');
    }
  }
  function previous(revision) {
    const entry = readFile('mcp-history.log').trimEnd().split('\n').pop().split('\t');
    const [,action,before,after] = entry;
    if (action === 'undo_last_change' || revision !== after) throw Error('没有可以安全撤销的最后一次 MCP 操作。');
    const text = before === revisionOf('') ? '' : readFile('plan.previous.json');
    const old = parse(text);
    if (!old.writable || before !== old.revision) throw Error('备份已改变，不能安全撤销。');
    return {plan:old.plan,result:{undone:action}};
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
      if(state.serverUrl)serverOrigin=new URL(state.serverUrl).origin;
    }catch{desktopRunning=ipc('--desktop');state={lastError:'InvalidState'};}
    const lastError=['Conflict','Incompatible','Offline','Unauthorized','TooLarge','InvalidState'].includes(state.lastError)
      ?state.lastError:null;
    const lastSyncedAt=typeof state.lastSyncedAt==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/.test(state.lastSyncedAt)
      ?state.lastSyncedAt:null;
    return {enabled:state.enabled===true,desktopRunning,serverOrigin,lastSyncedAt,pendingOffline:lastError==='Offline',lastError};
  }
  // Bound the whole child (including proxy discovery, DNS and body reads).
  // The native transport only accepts CAS headers and a fixed plan operation.
  function planRequest(generation,{body,headers,signal}){
    return new Promise((resolve,reject)=>{
      const failed=()=>reject(Error('同步请求失败。'));
      const child=execFile(writer,[...args,'--sync-request'],{
        windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024,timeout:4000,signal
      },(error,stdout)=>{
        if(error)return failed();
        try{
          const response=JSON.parse(stdout);
          resolve({status:response.status,headers:{get:()=>response.rev},text:async()=>response.text});
        }catch{failed();}
      });
      child.stdin.on('error',failed);
      child.stdin.end(JSON.stringify({generation,body,match:headers['If-Match'],none:headers['If-None-Match']}));
    });
  }
  async function synchronize(force){
    try{
      // Read settings under the same lock as atomic state/base replacements.
      if(!fs.existsSync(path.join(folder,'sync-state.json')))return {};
      const {desktopRunning,state}=ipc('--sync-info');
      if(!state.enabled)return {};
      if(desktopRunning)return {syncStatus:'desktop'};
      if(!force&&Date.now()-Date.parse(state.lastSyncedAt)<3000)return {};
      const snapshot=ipc('--sync-snapshot','snapshot\n');
      if(!snapshot)return {syncStatus:'desktop'};
      const {generation,revision,local,baseline,remoteRev}=snapshot;
      const client=CloudSync.createClient({token:'native',fetchImpl:(_,options)=>planRequest(generation,options)});
      const result=await client.sync({base:baseline?JSON.parse(baseline):null,baseRev:remoteRev,
        local:local?JSON.parse(local):P.initial(),signal:AbortSignal.timeout(8000)});
      const error=result.ok?null:['Conflict','Incompatible','InvalidState'].includes(result.code)?result.code:
        result.code==='InvalidResponse'?'InvalidState':[401,403].includes(result.httpStatus)?'Unauthorized':result.httpStatus===413?'TooLarge':'Offline';
      const plan=result.ok&&result.rev?JSON.stringify(result.plan):null;
      if(!ipc('--sync-finish',JSON.stringify({generation,revision,plan,rev:result.rev,error})))
        return {syncStatus:'pending_retry'};
      if(error)return {syncStatus:({Offline:'pending_offline',Conflict:'conflict',Incompatible:'incompatible',
        Unauthorized:'unauthorized',TooLarge:'too_large'})[error]||'invalid_state'};
      return {syncStatus:'synced',revision:plan?revisionOf(plan):revision};
    }catch{
      return {syncStatus:'invalid_state'};
    }
  }
  async function read(){
    const {syncStatus}=await synchronize(false);
    // Keep stdio responsive during lock contention. Only a missing plan yields ''.
    const text=await new Promise((resolve,reject)=>{
      execFile(writer,[...args,'--read-plan'],{
        windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:64*1024*1024
      },(error,stdout)=>error?reject(Error('无法安全读取 Meridian 的 plan.json，已停止操作。')):resolve(stdout));
    });
    return {...parse(text),syncStatus};
  }
  async function commit(action,base,plan) {
    if (!base.writable) throw Error('文件包含其他版本的字段。请先核对 Meridian 与 MCP 版本，以免丢失数据。');
    const text = JSON.stringify(P.validate(plan));
    if (text.length > maxChars) throw Error('日程超过桌面版容量限制。');
    const revision = revisionOf(text);
    if (base.revision === revision) return {revision,changed:false};
    if (Buffer.byteLength(text,'utf8') > maxSyncBytes && ipc('--sync-info').state.enabled)
      throw Error(syncLimitMessage);
    const res = run([],action+'\n'+base.revision+'\n'+text);
    switch (res.status) {
      case 0: return {revision,changed:true,...await synchronize(true)};
      case 5: return {revision,changed:true,warning:'日程已保存，但操作日志未写入。请勿重复操作。',...await synchronize(true)};
      case 3: throw Error('保存期间日程已变化。请重新查询后再操作。');
      case 4: throw Error('请先退出不支持同步的旧版 Meridian（或朝暮）。');
      case 6: throw Error(syncLimitMessage);
      default: throw Error('无法确认写入结果。请先重新查询，检查存储目录和权限。');
    }
  }
  return {read,commit,previous,status};
}
module.exports = {storage,revisionOf};
