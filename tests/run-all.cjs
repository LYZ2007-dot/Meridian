'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.dirname(__dirname);
const mode = process.argv[2] ?? '--fast';
const modes = ['--fast','--ui','--desktop','--muse','--full'];
if(process.argv.length>3 || !modes.includes(mode)){
  console.error('Usage: node tests/run-all.cjs ['+modes.join(' | ')+']');
  process.exit(mode==='--help' ? 0 : 2);
}

// Node checks local packages first. Pass fallback paths to child processes
// (including stdio MCP) without installing packages or linking worktrees.
function modulePath(){
  const dirs = [path.join(root,'mcp','node_modules'),...(process.env.NODE_PATH||'').split(path.delimiter)];
  const git = spawnSync('git',['worktree','list','--porcelain','-z'],{cwd:root,encoding:'utf8',windowsHide:true});
  const main = git.stdout?.split('\0')[0].match(/^worktree (.+)$/)?.[1];
  if(main && path.resolve(main)!==root){
    dirs.push(path.join(main,'node_modules'),path.join(main,'mcp','node_modules'));
  }
  // The dedicated Windows browser install can live outside every worktree.
  // Use the per-user location even with an isolated TEMP for verify.exe.
  if(process.platform==='win32' && process.env.LOCALAPPDATA){
    const browser = path.join(process.env.LOCALAPPDATA,'Temp','meridian-mobile-playwright','node_modules');
    if(fs.existsSync(path.join(browser,'playwright','package.json'))) dirs.push(browser);
  }
  return [...new Set(dirs.filter(dir=>dir && fs.existsSync(dir)).map(dir=>path.resolve(dir)))].join(path.delimiter);
}

const env = {...process.env,NODE_PATH:modulePath()};
const files = fs.readdirSync(__dirname).sort();
const dualEngine = new Set([
  'mobile.js','cloud-sync-mobile.js','mobile-preview.js','mobile-roundtrip.js',
  'multiview-mobile.js','ai-mobile.js','v21-roundtrip.js','settings-version.js','theme-consistency.js','app-icons.js'
]);
const results = [];
const started = performance.now();
function run(label,args,command=process.execPath,extra={}){
  console.log('\n▶ '+label);
  const start = performance.now();
  const child = spawnSync(command,args,{cwd:root,env:{...env,...extra},stdio:'inherit',windowsHide:true});
  const seconds = ((performance.now()-start)/1000).toFixed(2);
  const status = child.status===0 ? 'PASS' : 'FAIL';
  if(child.error) console.error(child.error.message);
  results.push({label,status,seconds});
  console.log(status+' '+label+' ('+seconds+'s)');
  return child.status===0;
}
function build(flag){
  return run('build.ps1 '+flag,['-NoProfile','-ExecutionPolicy','Bypass','-File','build.ps1',flag],'powershell.exe');
}
function fast(){
  const writer = build('-WriterOnly');
  for(const file of files.filter(name=>/\.test\.[cm]?js$/.test(name))){
    if(!writer && file==='mcp-server.test.cjs'){
      console.error('Cannot run '+file+' without a current PlanWriter.exe');
      results.push({label:file,status:'FAIL',seconds:'0.00'});
      continue;
    }
    run(file,['--test',path.join(__dirname,file)]);
  }
}
function ui(){
  if(!run('build.js',['build.js']) || !run('build-ios.js',['build-ios.js'])) return;
  const shots = process.env.SHIYU_TEST || fs.mkdtempSync(path.join(os.tmpdir(),'meridian-ui-'));
  fs.mkdirSync(shots,{recursive:true});
  console.log('Screenshots: '+shots);
  run('auth-desktop.cjs --visual',['tests/auth-desktop.cjs','--visual'],process.execPath,{SHIYU_TEST:shots});
  for(const file of dualEngine)if(!files.includes(file))throw Error('Missing UI test '+file);
  for(const file of files){
    if(!file.endsWith('.js') || file.endsWith('.test.js')) continue;
    const script = path.join(__dirname,file);
    if(!dualEngine.has(file)&&!/\brequire\(['"]playwright['"]\)/.test(fs.readFileSync(script,'utf8'))) continue;
    const engines = dualEngine.has(file) ? ['msedge','webkit'] : [null];
    for(const engine of engines){
      const folder = engine ? path.join(shots,engine) : shots;
      fs.mkdirSync(folder,{recursive:true});
      run(file+(engine?' ('+engine+')':''),[script],process.execPath,{SHIYU_TEST:folder,SHIYU_BROWSER:engine||'msedge'});
    }
  }
}
function desktop(){
  // The three-client test serves the actual PWA, including the shared client.
  if(mode==='--desktop' && !run('build-ios.js',['build-ios.js'])) return false;
  if(!build('-Verify')) return false;
  for(const file of files.filter(name=>name.endsWith('-desktop.cjs'))) run(file,[path.join(__dirname,file)]);
  return true;
}
function muse(){
  run('muse-probe.cjs',['tests/muse-probe.cjs','--read-only']);
}

if(mode==='--fast' || mode==='--full') fast();
if(mode==='--ui' || mode==='--full') ui();
if(mode==='--desktop' || mode==='--full'){
  const verified = desktop();
  if(verified && mode==='--full') muse();
}
if(mode==='--muse' && build('-WriterOnly')) muse();

console.table(results);
const failed = results.filter(row=>row.status==='FAIL').length;
console.log((results.length-failed)+' passed, '+failed+' failed in '+((performance.now()-started)/1000).toFixed(2)+'s');
if(failed){
  console.error('Check Windows/.NET, npm ci --prefix mcp --ignore-scripts, Playwright (Edge + WebKit), and Muse CLI as applicable. Set NODE_PATH for external dependencies.');
  process.exitCode = 1;
}
