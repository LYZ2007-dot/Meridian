'use strict';
// Windows: node scripts/perf-baseline.cjs [node|desktop|edge|webkit] [profile|limits]
// Optional MERIDIAN_PERF_ROUNDS (default 3). Requires .NET Framework x64,
// Edge and Playwright + WebKit as in README. Outputs only in a fresh TEMP.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'meridian-perf-'));
Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp,TZ:'Asia/Shanghai'});
const F=require('./perf/profiles.cjs');
const {version}=require('../mcp/package.json');
const root=path.dirname(__dirname);
const [mode,one]=process.argv.slice(2);
const rounds=Number(process.env.MERIDIAN_PERF_ROUNDS||3);
const modes=['node','desktop','edge','webkit'];
const onlyLimits=one==='limits'&&modes.slice(1).includes(mode);
assert.ok((!mode||modes.includes(mode))&&(!one||onlyLimits||Object.hasOwn(F.specs,one))&&Number.isInteger(rounds)&&rounds>0);
const command=(file,args)=>execFileSync(file,args,{cwd:temp,windowsHide:true,encoding:'utf8'});
const revision=execFileSync('git',['rev-parse','HEAD'],{cwd:root,windowsHide:true,encoding:'utf8'}).trim();
const report={version,revision,seed:F.seed,now:F.now,rounds,started:new Date(),cpu:os.cpus()[0].model,
  cores:os.cpus().length,ram:os.totalmem(),system:os.version(),node:process.version,profiles:{}};
const save=()=>fs.writeFileSync(path.join(temp,'results.json'),JSON.stringify(report,null,2));
console.log(temp);
function prepare(){
  for(const item of ['src','mobile','ios/Zhaomu/Web','build.js','build-ios.js','mcp/storage.cjs','mcp/package.json']){
    fs.cpSync(path.join(root,item),path.join(temp,item),{recursive:true});
  }
  if(!mode||mode==='node'){
    for(const [exe,source] of [['mcp/PlanWriter.exe','mcp/PlanWriter.cs'],['DiskProbe.exe','scripts/perf/DiskProbe.cs']]){
      command(path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
        '/nologo','/optimize+','/codepage:65001','/target:exe','/platform:x64','/reference:System.Net.Http.dll',
        '/reference:System.Security.dll','/reference:System.Web.Extensions.dll','/out:'+path.join(temp,exe),
        path.join(temp,'src/PlanFiles.cs'),path.join(root,source)
      ]);
    }
  }
  if(mode!=='node'){
    command(process.execPath,['build.js']);
    command(process.execPath,['build-ios.js']);
  }
}
const state={log:[]};
const server=http.createServer(async(req,res)=>{
  const url=req.url.split('?')[0];
  res.setHeader('Cache-Control','no-store');
  if(url==='/api/plan' && state.raw){
    const parts=[];
    for await(const chunk of req)parts.push(chunk);
    const put=req.method==='PUT', match=req.headers['if-match'];
    const status=put?(match===state.rev?200:409):req.headers['if-none-match']===state.rev?304:200;
    if(put&&status===200){state.raw=Buffer.concat(parts).toString();state.rev='"updated"';}
    state.log.push({method:req.method,status,bytes:put?Buffer.concat(parts).length:Buffer.byteLength(state.raw)});
    res.writeHead(status,{'Content-Type':'application/json',ETag:state.rev});
    return res.end(put&&status===200?'':state.raw);
  }
  if(url==='/blank')return res.end('<!doctype html><title>fixture</title>');
  const name=url==='/'?'index.html':url.slice(1);
  if(!/^(icons\/)?[a-zA-Z0-9-]+\.(html|webmanifest|js|png)$/.test(name)){
    res.writeHead(404);return res.end();
  }
  const file=path.join(temp,name==='Meridian.html'?'':'ios/Zhaomu/Web',name);
  if(!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',({'.html':'text/html; charset=utf-8','.js':'application/javascript',
    '.png':'image/png','.webmanifest':'application/manifest+json'})[path.extname(file)]);
  res.end(fs.readFileSync(file));
});
async function run(){
  prepare();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const plans={};
  for(const key of onlyLimits?[]:one?[one]:Object.keys(F.specs)){
    const plan=plans[key]=F.profile(key), summary=F.describe(plan);
    assert.equal(F.describe(F.profile(key)).hash,summary.hash);
    report.profiles[key]={summary};
    console.log(key,summary.bytes,summary.hash);
  }
  const bounds=F.boundaries();
  report.boundaries=Object.fromEntries(Object.entries(bounds).map(([key,p])=>[key,F.size(p)]));
  save();
  for(const target of mode?[mode]:modes){
    let browser;
    if(target!=='node'){
      const main=execFileSync('git',['worktree','list','--porcelain','-z'],{cwd:root,encoding:'utf8',windowsHide:true})
        .split('\0')[0].slice(9);
      const paths=[root,path.join(root,'mcp'),main,path.join(main,'mcp'),
        path.join(process.env.LOCALAPPDATA,'Temp/meridian-mobile-playwright')];
      const pw=require(require.resolve('playwright',{paths}));
      report.playwright=require(require.resolve('playwright/package.json',{paths})).version;
      browser=target==='webkit'?await pw.webkit.launch():await pw.chromium.launch({channel:'msedge'});
      report[target]={version:browser.version()};
    }
    try{
      const opts={browser,target,temp,origin,serverState:state,rounds};
      for(const [key,plan] of Object.entries(plans)){
        console.log(target,key,new Date().toISOString());
        state.raw=null;
        report.profiles[key][target]=target==='node'?await require('./perf/node.cjs')(plan,opts)
          :await require('./perf/browser.cjs').bench(plan,opts);
        save();
      }
      if(browser&&(!one||onlyLimits)){
        console.log(target,'limits');
        report[target].limits=await require('./perf/browser.cjs').limits(bounds,opts);
        save();
      }
    }finally{await browser?.close();}
  }
  report.finished=new Date();
  save();
  fs.writeFileSync(path.join(temp,'tables.md'),require('./perf/tables.cjs')(report));
  console.log('PASS',path.join(temp,'results.json'));
}
run().catch(e=>{console.error(e,e.stdout);process.exitCode=1;}).finally(()=>server.close());
