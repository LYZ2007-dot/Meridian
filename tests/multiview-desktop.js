'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const fs=require('node:fs');
const {legacy,mixed,expected,sized}=require('./helpers/v21-fixtures.cjs');
const P=require('../src/model');
const url=pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const out=process.env.SHIYU_TEST||require('node:os').tmpdir();
const dimensions=[[830,590],[940,680],[980,720],[1024,768],[1180,800],[1231,820],[1440,920],[390,844],[320,650]];
const key='shiyu.planner.v1';
async function run(){
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:1440,height:920}});
  const errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',e=>{if(e.type()==='error')errors.push(e.text().slice(0,100));});
  page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.method());});
  await page.route('https://**/*',r=>r.abort());
  await page.route('http://**/*',r=>r.abort());
  page.setDefaultTimeout(4200);
  await page.clock.setFixedTime(new Date(expected().now));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{
      if(window.deny)throw Error('denied');
      window.copied=s;
    }}});
  });
  const $=s=>page.locator(s),click=s=>$(s).first().click();
  const view=v=>click('[data-main-view='+v+']');
  const plan=()=>page.evaluate(()=>data);
  const load=async(value,view='week')=>{
    await page.evaluate(([key,text,view])=>{
      localStorage.setItem(key,text);
      localStorage.setItem('meridian.view.v21',JSON.stringify({view,metric:'minutes'}));
    },[key,typeof value==='string'?value:JSON.stringify(value),view]);
    await page.reload();
    await page.waitForFunction(()=>window.__MERIDIAN_READY__);
  };
  const close=()=>page.keyboard.press('Escape');
  const check=async label=>{
    const issues=await page.evaluate(()=>{
      const errors=[];
      for(const e of document.querySelectorAll('html,#app,.bar,.mv:not([hidden]),.mv-dialog[open],.memo-stream,.memo-rail,.mv-month,.mv-goals,#mainViews button')){
        if(e.getBoundingClientRect().width&&e.scrollWidth>e.clientWidth+1)errors.push([e.id||e.className||e.tagName,e.scrollWidth,e.clientWidth]);
      }
      const rect=s=>document.querySelector(s)?.getBoundingClientRect();
      const intersect=(a,b)=>a&&b&&Math.min(a.right,b.right)>Math.max(a.left,b.left)+1&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)+1;
      for(const [a,b] of [['#mainViews','.date-cluster'],['#mainViews','#windowControls'],['#undo','.nav'],['#newTask','#windowControls']])
        if(intersect(rect(a),rect(b)))errors.push(a+' / '+b);
      const btns=[...document.querySelectorAll('#mainViews button')];
      for(const b of btns)if(b.scrollHeight>b.clientHeight||b.getBoundingClientRect().right>innerWidth)errors.push(b.textContent);
      if(mainView==='week'&&document.querySelectorAll('.column').length!==dayCount)errors.push('week columns');
      for(const e of document.querySelectorAll('.mv-date small,#academicWeek')){
        if(e.clientWidth&&e.scrollWidth>e.clientWidth+1)errors.push([e.className,e.clientWidth,e.scrollWidth]);
      }
      for(const h of document.querySelectorAll('.date-head')){
        const bound=h.getBoundingClientRect();
        for(const child of h.querySelectorAll('.date-head-main>*')){
          const r=child.getBoundingClientRect();
          if(r.left<bound.left-1||r.right>bound.right+1)errors.push('weekday overflow');
        }
      }
      return errors;
    });
    assert.deepEqual(issues,[],label+' '+JSON.stringify(issues));
  };
  let count=0;
  async function shot(scene){
    await page.evaluate(()=>document.fonts.ready);
    const {width,height}=page.viewportSize();
    const name=await page.evaluate(()=>document.documentElement.dataset.theme+'-'+(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'));
    const label='desktop-msedge-'+width+'x'+height+'-'+name+'-'+scene;
    await check(label);
    await page.screenshot({path:path.join(out,label+'.png'),animations:'disabled'});
    count++;
  }
  try{
    await page.goto(url);
    assert.equal(await $('meta[http-equiv=Content-Security-Policy]').getAttribute('content'),
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
    const old=JSON.stringify({...legacy(),monthlyGoals:[],memos:[]},null,2);
    await load(old);
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),old);
    await load({...legacy(),unknown:true});
    assert.ok(await page.evaluate(()=>readFailed));
    await load(legacy(),'month');await shot('empty-month');
    await view('memos');await shot('empty-memos');
    const grouping=mixed();
    grouping.monthlyGoals[0].groupId=1;
    await load(grouping);
    await click('#manageGroups');await click('[data-entry="1"] [data-action=remove]');
    assert.match(await $('#groupManager').innerText(),/0 条事项、1 条月计划/);
    await $('#transferTo').selectOption('2');await click('#removeGroup');
    assert.equal((await plan()).monthlyGoals[0].groupId,2);
    await close();
    await load(mixed());
    await page.keyboard.press('Alt+2');
    assert.equal(await $('[data-month-day]').count(),42);
    const cell='[data-month-day="2026-12-18"]';
    assert.match(await $(cell).getAttribute('aria-label'),/4 安排项次，50%/);
    await $('[data-month-metric]').selectOption('completion');
    await page.reload();
    assert.equal(await $('[data-month-metric]').inputValue(),'completion');
    await $(cell).focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
    assert.ok(await page.evaluate(()=>mainView==='week'&&weekDay==='2026-12-19'));
    await view('month');
    await click('[data-month-add]');
    await $('.mv-goal-editor input[name=title]').fill('一条新目标');
    await page.keyboard.press('Alt+3');
    assert.equal(await page.evaluate(()=>mainView),'month');
    await click('[data-month-save]');
    assert.equal((await plan()).monthlyGoals.length,2);
    await click('[data-month-goal] input');assert.ok((await plan()).monthlyGoals.some(g=>g.doneAt));
    await click('#undo');
    const drop=async shift=>{
      const a=await $('[data-month-goal=goal] [data-month-handle]').boundingBox(),b=await $(cell).boundingBox();
      await page.mouse.move(a.x+5,a.y+6);
      await page.mouse.down();
      if(shift)await page.keyboard.down('Shift');
      await page.mouse.move(b.x+15,b.y+15,{steps:7});
      await page.mouse.up();
      if(shift)await page.keyboard.up('Shift');
      await page.waitForTimeout(200);
    };
    await drop(false);
    assert.equal((await plan()).sessions.at(-1).day,'2026-12-18');
    await click('#undo');await drop(true);
    assert.equal(await $('.mv-dialog select[name=mode]').inputValue(),'time');
    await close();
    assert.equal((await plan()).tasks.length,4);
    await click('[data-month-plan]');await click('.mv-dialog .mv-accent');
    assert.equal((await plan()).tasks[0].extendable,false);
    await click('#undo');await click('#undo');
    await view('memos');
    const input=$('#memoBody');
    await input.fill('草稿 #学');
    await input.press('ArrowDown');await input.press('Enter');
    assert.equal(await input.inputValue(),'草稿 #学习/模电 ');
    await input.press('Alt+1');assert.equal(await page.evaluate(()=>mainView),'memos');
    await input.dispatchEvent('compositionstart');await input.press('Control+Enter');
    assert.equal((await plan()).memos.length,4);
    await input.dispatchEvent('compositionend');
    await view('week');await view('memos');assert.equal(await input.inputValue(),'草稿 #学习/模电 ');
    await input.press('Control+Enter');assert.equal((await plan()).memos.length,5);
    await click('#undo');
    const cur='[data-memo-id=current] ';
    await click('[data-memo-year]');
    assert.ok(await $('.memo-heat button').count()>=365);
    await click('[data-memo-date="2026-12-18"]');
    assert.equal(await $('.memo-card').count(),1);
    await click('[data-memo-date=""]');await click('[data-memo-year]');
    await click(cur+'[data-memo-related]');
    await click(cur+'[data-memo-ref=old]');
    assert.deepEqual((await plan()).memos.find(m=>m.id==='current').refs,['old','private']);
    await click(cur+'[data-memo-notes]');await click(cur+'[data-memo-write]');
    await $('.mv-dialog textarea').fill('一起慢慢来');await click('[data-memo-save]');
    await $('#memoQuery').fill('慢慢来');assert.equal(await $('.memo-card').count(),1);
    await $('#memoQuery').fill('');
    await click('[data-memo-walk]');
    const first=await $('.memo-card').getAttribute('data-memo-id');
    await click('[data-memo-next]');assert.notEqual(await $('.memo-card').getAttribute('data-memo-id'),first);
    await click('[data-memo-return]');
    await click(cur+'[data-memo-insight]');
    assert.ok(await $('#aiGenerate').isHidden());
    assert.equal(await $('#aiReply').inputValue(),'');
    for(const [i,preset] of expected().presets.entries()){
      await $('#aiAngle').selectOption(preset.id);
      if(i===4)await click('[data-ai-all]');
      if(i===5){
        await click('[data-ai-only]');await click('[data-ai-related]');
        await $('#aiCustom').fill('想聊聊一起听雨的那十分钟。');
      }
      await click('#aiCopy');
      assert.equal(await page.evaluate(()=>window.copied),expected().prompts[i].clipboardText);
    }
    await page.evaluate(()=>window.deny=true);await click('#aiCopy');
    assert.ok(await $('#aiPreview textarea').isVisible());
    await $('#aiReply').fill('回应'.repeat(5001));await click('#aiAppend');
    assert.equal((await $('#aiReply').inputValue()).length,10002);
    await shot('long-reply');
    await $('#aiCustom').fill('换个角度聊聊。');
    assert.ok(await $('[data-ai-review]').isVisible());
    await $('#aiReply').fill('');
    assert.ok(await $('[data-ai-review]').isHidden());
    await $('#aiReply').fill('我在听。');await click('#aiAppend');
    assert.equal((await plan()).memos.find(m=>m.id==='current').annotations.at(-1).perspective,'custom');
    await click('[data-memo-id=old] [data-memo-menu]');
    await click('[data-memo-id=old] [data-memo-delete]');
    assert.match(await $('#confirmBox').innerText(),/1 条入链/);
    await click('#confirmBox .primary');
    assert.deepEqual((await plan()).memos.find(m=>m.id==='current').refs,['private']);
    await click('#undo');
    await click('#viewSettings');
    await click('#aiSettings summary');
    assert.equal(await $('#aiSettings input[type=password]').count(),0);
    await close();
    await page.evaluate(()=>{
      Storage.prototype.setItem=function(){throw Error('quota');};
    });
    await input.fill('保存失败不丢草稿');await input.press('Control+Enter');
    assert.equal(await input.inputValue(),'保存失败不丢草稿');
    await shot('save-failure');
    await page.reload();
    await load(mixed(),'memos');
    await click(cur+'[data-memo-menu]');await click(cur+'[data-memo-edit]');
    await $('.mv-dialog textarea').fill('本地正文草稿');
    await page.evaluate(k=>{
      const external=Planner.updateMemo(data,'current',{body:'另一窗口的正文'}).plan;
      const newValue=Planner.serialize(external);
      localStorage.setItem(k,newValue);
      dispatchEvent(new StorageEvent('storage',{key:k,newValue}));
    },key);
    await click('[data-memo-save]');
    assert.equal(await $('.mv-dialog textarea').inputValue(),'本地正文草稿');
    assert.equal(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).memos.find(m=>m.id==='current').body,key),'另一窗口的正文');
    await close();
    await page.reload();
    await load(sized(P.MAX_SYNC_BYTES),'memos');
    await page.evaluate(()=>cloudState.enabled=true);
    await input.fill('超出限制');await input.press('Control+Enter');
    assert.equal(await input.inputValue(),'超出限制');
    assert.ok(await page.evaluate(()=>saveFailure.includes('字节')));
    console.log('PASS standalone editing, capacity, drag and Shift, IME, references, walk, 6 golden prompts, clipboard fallback');
    await page.reload();
    const lists=require('./helpers/paged-lists.cjs');
    await load(lists.manyTasks(mixed()));
    await page.keyboard.press('Control+k');
    await lists.tasks(page,true);
    await close();
    const dense=mixed();
    dense.monthlyGoals[0].title+=' · '+'设计'.repeat(90);
    dense.memos.push(...Array.from({length:40},(_,i)=>({...dense.memos[1],id:'card'+i,body:'A'.repeat(600)})));
    await load(dense,'memos');
    assert.equal(await $('.memo-card').count(),30);
    await lists.cards(page,true);
    assert.equal(await page.evaluate(async()=>DesktopMemos.index({...data})),null);
    await click('[data-memo-more]');assert.equal(await $('.memo-card').count(),43);
    await shot('long-text');
    await load(mixed());
    await page.evaluate(()=>{
      window.__SHIYU_DESKTOP__=true;
      document.documentElement.classList.add('desktop');
      $('#windowControls').hidden=false;
    });
    for(const [width,height] of dimensions){
      await page.setViewportSize({width,height});
      const matrix=width===830||width===1440;
      for(const theme of matrix?['paper','clear','focus','blue']:['paper']){
        for(const colorScheme of matrix?['light','dark']:['light']){
          await page.emulateMedia({colorScheme,reducedMotion:'reduce'});
          await page.evaluate(({theme,width})=>{
            document.documentElement.classList.toggle('desktop',width>=760);
            $('#windowControls').hidden=width<760;
            data={...data,theme};render();
          },{theme,width});
          for(const v of ['week','month','memos']){
            await view(v);await shot(v);
            if(v==='month'&&matrix){await click('[data-month-add]');await shot('goal');await close();}
          }
          await click(cur+'[data-memo-insight]');await $('#aiReply').waitFor();
          await shot('insight');await close();
        }
      }
    }
    assert.deepEqual(requests,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS Edge '+browser.version()+', '+count+' screenshots, zero external requests, no console or geometry errors. '+out);
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
