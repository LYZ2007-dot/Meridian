'use strict';
// Keep raw samples in results.json, including failed edits, frame gaps and phase timings.
const q=(values,p=.5)=>{
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return sorted[Math.ceil(p*sorted.length)-1];
};
const fmt=(v,n=1)=>Number.isFinite(v)?v.toFixed(n):'—';
const median=(v,n)=>fmt(q(v),n);
const pair=(v,n=1)=>median(v,n)+' / '+fmt(q(v,.95),n);
function table(head,rows){
  return ['',head,head.map(()=> '---'),...rows].map(r=>r?'| '+r.join(' | ')+' |':'').join('\n')+'\n';
}
const labels={desktop:'桌面 Edge',edge:'手机 Edge',webkit:'手机 WebKit'};
const keys=['move','resize','check','month','memos','week','scroll','filter','walk','related','cached','all'];
const pick=(x,path)=>path.split('.').reduce((a,k)=>a?.[k],x);
const timings=(r,...paths)=>paths.map(path=>median(r.map(x=>pick(x,path))));
const sum=v=>v.reduce((a,b)=>a+b,0);
const sample=(rows,op)=>op==='queries'?rows.flatMap(r=>r.queries):rows.map(r=>r[op]);
const firstFailure=row=>row.attempts[0].failed?.split('.').at(-1)||'通过';
module.exports=function tables(report){
  const profiles=Object.entries(report.profiles);
  const cards=profiles.map(([k,p])=>[k,p.summary]);
  const byEngine=Object.keys(labels).flatMap(t=>profiles.filter(([,p])=>p[t]).map(([k,p])=>[labels[t],k,p[t],t]));
  const nodes=profiles.filter(([,p])=>p.node).map(([k,p])=>[k,p.node]);
  let output='';
  function add(title,head,rows){
    if(rows.length)output+='### '+title+'\n'+table(head.split(' '),rows)+'\n';
  }
  function describe(title,head,keys){
    add(title,'档案 '+head,cards.map(([k,s])=>[k,...keys.split(' ').map(key=>s[key])]));
  }
  describe('档案大小与事项','UTF-8字节 码元 事项 未结案 待安排 普通时段 弹性或日期时段 安排项次',
    'bytes units tasks open free fixed sessions occurrences');
  describe('安排细分','续排 并列时段 只定日期 重叠时段 有进度 时间点 截止线',
    'continuations shared dayOnly overlaps progress markers deadlines');
  describe('长期记录','月份 月计划 随心记 批注 引用 归档 最长正文码元',
    'months goals memos annotations refs archived longest');
  describe('档案指纹','规范JSON的SHA-256','hash');
  function ui(title,head,get){
    add(title,'端 档案 '+head,byEngine.map(([label,k,r,t])=>[label,k,...get(r,t)]));
  }
  ui('冷启动各节点（ms）','取值 解析校验 DOM就绪 load FCP 双帧 空闲',
    r=>timings(r,'start.read','start.phases.parse','start.dom','start.load','start.fcp','start.paint','start.idle'));
  ui('移动、改时长与完成（ms）','移动 改时长 完成 月视图 随心记 返回日程',
    (r,t)=>keys.slice(0,6).map(op=>{
      const v=sample(r,op), failed=v.filter(x=>x.failure).length;
      return median(v.map(x=>t==='desktop'&&x.drop?x.drop:x.elapsed))+(failed?'（失败 '+failed+'）':'');
    }));
  ui('随心记（ms）','滚动总时长 滚动最坏帧 标签筛选 漫步 首次相关 缓存相关',
    r=>[...timings(r,'scroll.elapsed'),fmt(Math.max(...r.map(x=>x.scroll.worst))),
      ...timings(r,'filter.elapsed','walk.elapsed','related.elapsed','cached.elapsed')]);
  ui('全部事项与搜索（ms）','打开后元素 打开同步处理 打开至双帧 过滤同步处理p50/p95 过滤至双帧p50/p95',
    r=>[median(r.map(x=>x.all.elements),0),...timings(r,'all.sync','all.elapsed'),
      ...['sync','elapsed'].map(key=>pair(sample(r,'queries').map(x=>x[key])))]);
  const groups=[keys.slice(0,3),keys.slice(3,6),['scroll'],['filter','walk'],['related','cached'],['all'],['queries']];
  ui('长任务次数 / 超过50ms帧数 / 最坏帧ms','排期编辑 视图 滚动 标签漫步 相关 打开全部 过滤',r=>groups.map(group=>{
    const v=group.flatMap(op=>sample(r,op));
    return [v[0].long===null?'—':sum(v.map(x=>x.long)),sum(v.map(x=>x.over50)),fmt(Math.max(...v.map(x=>x.worst)))].join('/');
  }));
  ui('同步处理段超过50ms的次数（含不支持 Long Tasks API 的引擎）','排期编辑 视图 滚动 标签漫步 相关 打开全部 过滤',
    r=>groups.map(group=>group.flatMap(op=>sample(r,op)).filter(x=>x.sync>50).length));
  ui('内存与 DOM','启动堆 启动节点 滚动后堆 滚动后节点 相关后堆 相关后节点',(r,t)=>
    ['initial','scrolled','indexed'].flatMap(name=>[
      t==='webkit'?'—':['used','live'].map(k=>median(r.map(x=>x[name][k]/1048576))).join('/'),
      [median(r.map(x=>x[name].elements),0),median(r.map(x=>x[name].nodes),0)].join('/')]));
  const desktop=byEngine.filter(([, , ,t])=>t==='desktop');
  add('桌面启动分解（ms）','档案 渲染合计 侧栏 周表 节日 标题分词 对齐列',desktop.map(([,k,r])=>[k,
    ...timings(r,...['render','renderSide','timeGrid','festivals','titleHtml','alignDayColumns'].map(x=>'start.phases.'+x))]));
  add('桌面勾选分解（ms）','档案 处理合计 提交 渲染合计 侧栏 周表 对齐列',desktop.map(([,k,r])=>[k,
    ...timings(r,'check.sync','check.phases.commit','check.phases.render','check.phases.renderSide',
      'check.phases.timeGrid','check.phases.alignDayColumns')]));
  add('Node 序列化与 MCP 引擎','档案 wire微秒 serialize毫秒 planBytes毫秒 parse毫秒 事项p50/p95毫秒 随心记p50/p95毫秒',
    nodes.map(([k,n])=>[k,median(n.wire.map(x=>x*1000),3),...['serialize','bytes','parse'].map(x=>median(n[x],3)),
      pair(n.tasks,3),pair(n.memos,3)]));
  add('桌面与 MCP 存储（ms）','档案 桌面读 桌面写 Writer读 Writer写 含存储查询p50/p95 含存储提交',
    nodes.map(([k,n])=>[k,...[n.disk.read,n.disk.write,n.writerRead,n.writerWrite].map(x=>median(x,2)),
      pair(n.storageQuery),median(n.storageCommit)]));
  add('回环同步（ms）','档案 GET字节 PUT字节 GET PUT 三方合并 409重试全程',
    nodes.map(([k,n])=>[k,...n.payload.map(x=>x.bytes),...[n.get,n.put,n.merge,n.cas].map(x=>median(x,2))]));
  const engines=['edge','webkit'].filter(t=>report[t]?.limits?.quota);
  for(const t of engines){
    const {rows}=report[t].limits.quota;
    add(labels[t]+' 旧三副本对照与当前实写','档案 UTF-8字节 单份码元 旧三份总码元 旧UTF-16字节 旧试写ms 旧实写结果 有基线编辑 当前总码元 恢复上一版 PUT状态',
      Object.entries(rows).map(([name,row])=>[name,row.bytes,row.units,row.total,row.utf16,
        median(row.attempts.map(x=>x.elapsed)),firstFailure(row),
        row.edit?.saved?'成功':'—',row.edit?.units??'—',row.edit?.restored?'成功':'—',row.edit?.puts.join('→')??'—']));
  }
  return output;
};
