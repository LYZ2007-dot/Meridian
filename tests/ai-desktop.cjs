'use strict';
const {profile,cache,connect}=require('./mcp-client.cjs');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {once}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {openMock}=require('./helpers/mock-openai.cjs');
const {mixed}=require('./helpers/v21-fixtures.cjs');
const {serialize}=require('../src/model');
const scenarios=['ok','test','redirect302','redirect307','redirect308','redirect-path','auth401','forbidden403','limit429','fail500',
  'null-tools','empty-tools','null-function','length','invalid-tools','function','finish-tools','finish-function',
  'at-limit','overflow','chunked-overflow','bad-json','bad-utf8','html','echo-key','tools','long-answer','empty','literal-html',
  'cancel','late','slow-header','slow-body','no-key'];
async function run(){
  const {id,dir}=profile(),mock=await openMock();
  const file=name=>path.join(dir,name),report=path.join(cache,'verify.txt');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file('plan.json'),serialize(mixed()));
  let child,mcp;
  async function wait(name,ms=20000){
    const deadline=Date.now()+ms;
    while(!fs.existsSync(file(name))){
      if(child.exitCode!==null||Date.now()>deadline){
        const reason=fs.readFileSync(report,'utf8');
        throw Error(name+' failed '+(reason.match(/^(?:System\.Exception: )?[A-Za-z][a-zA-Z0-9 _-]{1,75}/)?.[0]||'native failure'));
      }
      await delay(35);
    }
  }
  try{
    for(const phase of ['suite','first','second']){
      fs.writeFileSync(report,'Pending');
      mock.setScenario('ok');
      child=spawn(path.join(cache,'verify.exe'),[id,'ai',new URL(mock.baseUrl).port,phase],{windowsHide:true,stdio:'pipe'});
      const exit=once(child,'exit');
      let output=0;
      for(const stream of [child.stdout,child.stderr])stream.on('data',b=>output+=b.length);
      if(phase==='suite'){
        await wait('offline');
        assert.equal(mock.counts().post,0);
        assert.equal(mock.counts().options,0);
        mcp=await connect(id);
        for(const scenario of scenarios){
          mock.setScenario(scenario==='ok'?'late':scenario);
          const start=Date.now();
          fs.writeFileSync(file('go-'+scenario),'ok');
          if(scenario==='ok'){
            while(!mock.counts().post&&Date.now()-start<5000)await delay(10);
            assert.equal(mock.counts().post,1);
            const added=await mcp.call('create_task',{title:'洞察期间的无关日程'});
            await wait('answer-kept');
            await mcp.call('undo_last_change',{revision:added.revision});
            console.log('PASS live MCP write during generation preserves the native reply');
          }
          const slow=scenario.startsWith('slow-');
          await wait('done-'+scenario,slow?54000:10000);
          const elapsed=Date.now()-start;
          if(slow)assert.ok(elapsed>=44000&&elapsed<51000);
          if(scenario==='fail500')assert.ok(elapsed<5000);
          assert.deepEqual(mock.counts(),{post:1,options:0,redirectTarget:0,authPresent:scenario!=='no-key',
            cookiePresent:false,shapeOK:true,expectedContext:true,unexpectedPrivate:false},scenario);
          console.log('PASS native '+scenario+' '+elapsed+' ms');
        }
      }
      await wait('done-'+phase);
      const timer=setTimeout(()=>child.kill(),5000);
      try{assert.equal((await exit)[0],0);}finally{clearTimeout(timer);}
      assert.equal(output,0);
      if(phase!=='suite')assert.equal(mock.counts().post,0);
      const folder=path.join(dir,'profiles',JSON.parse(fs.readFileSync(file('active-profile.json'),'utf8')).profileKey);
      const config=JSON.parse(fs.readFileSync(path.join(folder,'ai-config.json'),'utf8'));
      assert.deepEqual(Object.keys(config).sort(),['baseUrl','configVersion','customPerspectives','encryptedKey','model','schema']);
      for(const target of ['plan.json','plan.previous.json','export.json','view-state.json','sync-base.json','sync-state.json','mcp-history.log']){
        for(const directory of [dir,folder]){
          const candidate=path.join(directory,target);
          if(fs.existsSync(candidate))assert.ok(!fs.readFileSync(candidate,'utf8').includes(config.encryptedKey));
        }
      }
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(file('export.json'),'utf8')),mixed());
    console.log('PASS native isolation, protected settings, zero automatic POST, two view restarts');
  }finally{
    if(child&&child.exitCode===null)child.kill();
    if(mcp)await mcp.client.close();
    await mock.close();
  }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
