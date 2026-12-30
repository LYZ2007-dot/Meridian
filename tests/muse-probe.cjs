'use strict';
// Windows integration test. Real Muse CLI and stdio MCP, scripted loopback
// Responses API. No model account, existing workspace or real plan is needed.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {execFile} = require('node:child_process');
const {once} = require('node:events');
const {promisify} = require('node:util');

const readOnly = process.argv.includes('--read-only');
function museBinary() {
  const binary = process.argv.slice(2).find(arg=>arg!=='--read-only');
  if (binary) return fs.realpathSync(binary);
  // Avoid triggering the auto-updating muse.cmd launcher.
  const dir = path.join(process.env.LOCALAPPDATA,'Programs','muse');
  const version = fs.readFileSync(path.join(dir,'.muse-version'),'utf8').trim();
  assert.match(version,/^[\w.-]+$/);
  return path.join(dir,'muse-bin-'+version+'.exe');
}

function sandbox(root,runId) {
  const env = {
    HOME:root, USERPROFILE:root, APPDATA:path.join(root,'roaming'),
    LOCALAPPDATA:path.join(root,'local'), TMP:path.join(root,'tmp'), TEMP:path.join(root,'tmp'),
    XDG_CONFIG_HOME:path.join(root,'config'), XDG_DATA_HOME:path.join(root,'data'),
    XDG_CACHE_HOME:path.join(root,'cache')
  };
  for (const dir of Object.values(env)) fs.mkdirSync(dir,{recursive:true});
  // No inherited provider keys or session variables. Only use the loopback API.
  for (const k of ['SystemRoot','SYSTEMDRIVE','COMSPEC','Path','PATHEXT','WINDIR',
    'ProgramFiles','ProgramFiles(x86)','PROCESSOR_ARCHITECTURE','ProgramData','NUMBER_OF_PROCESSORS','NODE_PATH']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  env.ALL_PROXY = env.HTTPS_PROXY = env.HTTP_PROXY = 'http://127.0.0.1:9';
  env.NO_PROXY = '127.0.0.1,localhost';
  const config = path.join(env.XDG_CONFIG_HOME,'muse');
  fs.mkdirSync(config);
  const args = [path.join(__dirname,'..','mcp','server.cjs'),'--verify',runId];
  const server = {type:'stdio',command:process.execPath,args,
    ...(process.env.NODE_PATH ? {env:{NODE_PATH:process.env.NODE_PATH}} : {})};
  fs.writeFileSync(path.join(config,'settings.json'),JSON.stringify({
    schema_version:1, mcpServers:{zhaomu:server}
  }));
  return env;
}

const model = 'muse-mock';
const title = 'Muse调用验证';
const calls = readOnly ? [['list_tasks',{}]] : [['create_task',{title}],['list_tasks',{query:title}]];
function reply(res,step) {
  const fn = calls[step];
  const item = fn
    ? {type:'function_call',id:'fc_'+step,name:'mcp__zhaomu.'+fn[0],call_id:'call_'+step,
       arguments:JSON.stringify(fn[1]),status:'completed'}
    : {type:'message',id:'msg_2',role:'assistant',status:'completed',
       content:[{type:'output_text',text:'ok',annotations:[]}]};
  const response = {id:'resp_'+step,object:'response',created_at:Math.floor(Date.now()/1000),model};
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
  let i = 0;
  function event(type,data) {
    res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:++i,...data})+'\n\n');
  }
  event('response.created',{response:{...response,output:[],status:'in_progress'}});
  event('response.output_item.done',{output_index:0,item});
  event('response.completed',{response:{...response,output:[item],status:'completed',
    usage:{input_tokens:20,output_tokens:5,total_tokens:25}}});
  res.end();
}

test('Muse discovers the Windows MCP tools and '+(readOnly?'queries an empty profile':'writes then reads an isolated task'),async t=>{
  const exe = museBinary(), runId = randomUUID().replaceAll('-','');
  const temp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp,'zhaomu-muse-'));
  const cwd = path.join(root,'workspace');
  const env = sandbox(root,runId);
  fs.mkdirSync(cwd);
  let step = 0, created, failure;
  const api = http.createServer(async (req,res)=>{
    if (req.method==='GET' && req.url==='/muse-code/models') {
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({object:'list',data:[{id:model,object:'model',owned_by:'local'}]}));
    }
    if (req.method!=='POST' || req.url!=='/v1/responses') return res.writeHead(404).end();
    try {
      req.setEncoding('utf8');
      let body = '';
      for await (const chunk of req) body += chunk;
      const {tools,input} = JSON.parse(body);
      if (step===0) {
        const names = tools.find(s=>s.name==='mcp__zhaomu')?.tools.map(t=>t.name) || [];
        assert.equal(names.length,30,'MCP catalog incomplete');
        assert.deepEqual(names.slice().sort(),[...require('../mcp/tools.cjs').tools.map(t=>t.name),'undo_last_change'].sort());
        for (const [name] of calls) assert.ok(names.includes(name),name);
        for (const extra of ['get_sync_status','list_markers','create_marker','update_marker','delete_marker','get_academic_calendar','update_academic_calendar']) {
          assert.ok(names.includes(extra),extra);
        }
        t.diagnostic('Muse discovered '+names.length+' tools');
      } else {
        const output = input.find(i=>i.type==='function_call_output' && i.call_id==='call_'+(step-1));
        const value = JSON.parse(output.output);
        if (readOnly) {
          assert.equal(value.total,0);
        } else if (step===1) {
          assert.equal(value.changed,true);
          assert.equal(value.task.title,title);
          assert.ok(value.task.id && value.revision);
          created = value;
        } else {
          assert.equal(step,2);
          assert.equal(value.total,1);
          assert.equal(value.tasks[0].id,created.task.id);
          assert.deepEqual(value.tasks[0].placements,created.task.placements);
          assert.equal(value.tasks[0].title,title);
          assert.equal(value.revision,created.revision);
        }
      }
      reply(res,step++);
    } catch(error) {
      failure ??= error;
      reply(res,calls.length);
    }
  });
  try {
    api.listen(0,'127.0.0.1');
    await once(api,'listening');
    // The headless test can only receive the fixed requests above. Its
    // approval flags apply to this process, never to the user's Muse settings.
    const args = ['exec','--provider','meta','--model',model,'--api-key-stdin',
      '--base-url','http://127.0.0.1:'+api.address().port+'/v1','--max-model-steps','4',
      '--trust-workspace','--disable-shell','--disable-write','--no-foreign-personal-context',
      '--no-session-log','--disable-web-tools','--disable-reminders','--approval-judge','off',
      '--approval-mode','never','Local MCP integration probe'];
    const run = promisify(execFile)(exe,args,{cwd,env,windowsHide:true,timeout:45000});
    run.child.stdin.end('local-probe-only\n');
    await run;
    if (failure) throw failure;
    assert.equal(step,calls.length+1);
    const file = path.join(env.TEMP,'ShiyuPlanner-build-1218','verify-'+runId,'plan.json');
    if (readOnly) assert.equal(fs.existsSync(file),false);
    else assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).tasks[0].id,created.task.id);
  } finally {
    api.close();
    api.closeAllConnections();
    if (path.dirname(root)===temp && path.basename(root).startsWith('zhaomu-muse-') &&
        fs.realpathSync(root)===root) fs.rmSync(root,{recursive:true,maxRetries:4});
  }
});
