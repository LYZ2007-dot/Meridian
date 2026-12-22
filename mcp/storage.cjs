'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const P = require('../src/model.js');
const revisionOf = text => createHash('sha256').update(text).digest('hex');
const writer = path.join(__dirname, 'PlanWriter.exe');
const maxChars = 20 * 1024 * 1024;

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
    windowsHide:true, encoding:'utf8', timeout:15000, input
  });
  // Environment.SpecialFolder is authoritative, even if Muse filters env vars.
  const root = run(['--folder']);
  if (root.status !== 0 || !path.isAbsolute(root.stdout)) throw Error('请在 Windows 上运行 build.ps1，重新生成 PlanWriter.exe。');
  const folder = root.stdout;
  function readFile(name,optional=false) {
    try {
      const target = path.join(folder,name);
      if (fs.statSync(target).size > 4 * maxChars) throw Error();
      const text = new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(target));
      if (!text || text.length > maxChars) throw Error();
      return text;
    } catch(e) {
      if (optional && e.code === 'ENOENT') return '';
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
  function commit(action,base,plan) {
    if (!base.writable) throw Error('文件包含其他版本的字段。请先核对 Meridian 与 MCP 版本，以免丢失数据。');
    const text = JSON.stringify(P.validate(plan));
    if (text.length > maxChars) throw Error('日程超过桌面版容量限制。');
    const revision = revisionOf(text);
    if (base.revision === revision) return {revision,changed:false};
    const res = run([],action+'\n'+base.revision+'\n'+text);
    switch (res.status) {
      case 0: return {revision,changed:true};
      case 5: return {revision,changed:true,warning:'日程已保存，但操作日志未写入。请勿重复操作。'};
      case 3: throw Error('保存期间日程已变化。请重新查询后再操作。');
      case 4: throw Error('请先退出不支持同步的旧版 Meridian（或朝暮）。');
      default: throw Error('无法确认写入结果。请先重新查询，检查存储目录和权限。');
    }
  }
  return {read:()=>parse(readFile('plan.json',true)), commit, previous};
}
module.exports = {storage,revisionOf};
