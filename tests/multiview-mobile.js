'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium,webkit,devices}=require('playwright');
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const F=require('./helpers/v21-fixtures.cjs');
const P=require('../src/model');
const engine=process.env.SHIYU_BROWSER||'msedge',assetsDir=path.resolve(__dirname,'../ios/Zhaomu/Web');
async function run(){
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
  const f=await startAuthFixture({assetsDir});
  const page=await browser.newPage({...devices['iPhone 13'],timezoneId:'Asia/Shanghai',locale:'zh-CN',deviceScaleFactor:1,reducedMotion:'reduce'});
  const errors=[],out=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,120));});
  page.on('request',r=>{if(!r.url().startsWith(f.origin+'/')||r.url().includes('/api/'))out.push(r.method());});
  page.setDefaultTimeout(5500);
  const $=s=>page.locator(s),tap=s=>$(s).first().tap(),fill=(s,v)=>$(s).fill(v);
  const data=()=>page.evaluate(()=>Mobile.data);
  const tab=name=>tap('#nav [data-tab='+name+']');
  const save=async()=>{await tap('#sheetSave');await $('#sheet').waitFor({state:'hidden'});};
  const close=()=>tap('#sheetCancel');
  const card=id=>'[data-memo-id="'+id+'"] ';
  const current=card('current');
  const menu=async action=>{await tap(current+'[data-memo-menu]');await tap('[data-memo-act='+action+']');};
  const ready=()=>$('#app:not([inert])').waitFor();
  try{
    console.log(engine,browser.version());
    await page.clock.install({time:new Date(F.expected().now)});
    await page.addInitScript(raw=>{
      if(!localStorage.getItem('shiyu.planner.v1'))localStorage.setItem('shiyu.planner.v1',raw);
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{if(window.deny)throw Error();window.copy=text;}}});
    },P.serialize(F.mixed()));
    await page.goto(f.origin);await ready();
    assert.deepEqual(await $('#nav [data-tab]').allTextContents(),['日程','月视图','随心记']);
    await tap('#top [data-tab=tasks]');await $('[data-fold]').first().waitFor();
    const lists=require('./helpers/paged-lists.cjs');
    assert.ok(await page.evaluate(plan=>Mobile.change(plan),lists.manyTasks(F.mixed())));
    await tap('#top [data-tab=all]');
    await lists.tasks(page,false);
    assert.ok(await page.evaluate(plan=>Mobile.change(plan),F.mixed()));
    await fill('#search','A');
    await tap('[data-schedule-home]');await tap('[data-display=grid]');
    await tab('month');
    assert.equal(await $('#top [data-tab]').count(),0);
    assert.equal(await $('[data-month-day]').count(),42);
    assert.match(await $('.mv-totals').innerText(),/180 分钟.*4 安排项次.*50%/);
    const day='[data-month-day="2026-12-18"]';
    assert.equal(await $(day).getAttribute('data-level'),'2');
    await tap('[data-month-metric=completion]');
    assert.equal(await $(day).getAttribute('data-level'),'3');
    await $(day).focus();await page.keyboard.press('ArrowDown');
    assert.match(await $('#mvFocus').innerText(),/2026-12-25/);
    await page.keyboard.press('PageUp');assert.match(await $('#mvFocus').innerText(),/2026-11-25/);
    await tap('[data-month-step="0"]');await page.reload();await ready();
    assert.equal(await $(day).getAttribute('data-level'),'3');
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('meridian.view.v21.offline'))),{view:'month',metric:'completion'});
    await tap(day);
    assert.equal(await page.evaluate(()=>Mobile.state.day),F.expected().today);
    await tab('month');await tap('#add');await fill('#goalTitle','目标 ABC');
    await fill('#goalNotes','\n  保留缩进\n');await fill('#goalProgress','已经开始');await save();
    let goal=(await data()).monthlyGoals.at(-1);
    assert.equal(goal.notes,'\n  保留缩进\n');
    const target='[data-month-goal="'+goal.id+'"] ';
    await tap(target+'[data-month-done]');await page.waitForFunction(()=>!Mobile.busy);assert.ok((await data()).monthlyGoals.at(-1).doneAt);
    await tap(target+'[data-month-edit]');await fill('#goalMonth','2027-01');await save();
    await tap(target+'[data-month-plan]');await fill('#goalDate','2027-02-01');await save();
    const plan=await data(),slot=plan.sessions.at(-1);
    assert.equal(slot.day,'2027-02-01');assert.equal(plan.tasks[0].extendable,false);assert.equal(plan.tasks[0].done,false);
    await tap(target+'[data-month-plan]');await $('#goalMode').selectOption('time');
    await fill('#goalStart','2027-01-03T01:00');await fill('#goalEnd','2027-01-03T02:00');
    assert.match(await $('#goalColumn').innerText(),/01-02/);await save();
    assert.equal((await data()).tasks[0].start,'2027-01-03T01:00');
    await $(target+'[data-month-task]').dblclick();await page.waitForFunction(()=>!Mobile.busy);assert.equal((await data()).tasks.length,7);
    await tap('#settings');await tap('[data-action=groups]');await tap('[data-config="0"]');
    assert.match(await $('.delete-group').innerText(),/2 个月计划/);
    await $('#destination').selectOption('1');await tap('[data-action=deleteGroup]');await tap('#confirmOK');
    await $('[data-config="1"]').waitFor();await close();
    assert.ok((await data()).monthlyGoals.every(g=>g.groupId===1));
    await tap(target+'[data-month-delete]');await tap('#confirmCancel');await tap(target+'[data-month-delete]');await tap('#confirmOK');await page.waitForFunction(()=>Mobile.data.monthlyGoals.length===1);
    assert.equal((await data()).monthlyGoals.length,1);assert.equal((await data()).tasks.length,7);
    await tap('[data-month-step="0"]');await tap('[data-month-review]');await tap('[data-month-review-id=current]');
    await $('[data-ai-copy]:enabled').waitFor();assert.equal(await $('[data-ai-view]').inputValue(),'review');await close();
    console.log('PASS primary tabs, schedule navigation, heat, keyboard, preferences, goal edits, migration, date/time copies, double-click, review');

    await tab('memos');await tap('#add');
    await fill('#memoComposer','原标签 #学');
    await $('[data-memo-option="0"]').waitFor();
    await page.keyboard.press('Home');
    assert.equal(await $('#memoComposer').evaluate(el=>el.selectionStart),0);
    await page.keyboard.press('Enter');
    assert.equal(await $('#memoComposer').inputValue(),'原标签 #学');
    assert.equal(await $('[data-memo-option]').count(),0);
    await fill('#memoComposer','保留选区 #学');
    await $('#memoComposer').evaluate(el=>el.setSelectionRange(1,3));
    await tap('[data-memo-option="0"]');
    assert.equal(await $('#memoComposer').inputValue(),'保留选区 #学');
    assert.equal(await $('[data-memo-option]').count(),0);
    await fill('#memoComposer','保留后文 #学');
    await tap('[data-memo-option="1"]');
    assert.equal(await $('#memoComposer').inputValue(),'保留后文 #学习/模电 ');
    await $('#memoComposer').evaluate(el=>{
      el.focus();el.setSelectionRange(1,3);window.original=el;
      el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    });
    await page.keyboard.press('Control+Enter');
    await page.clock.fastForward(65000);
    assert.ok(await page.evaluate(()=>{
      Mobile.renderSynced();
      return document.activeElement===window.original&&window.original.selectionStart===1&&window.original.selectionEnd===3;
    }));
    assert.equal((await data()).memos.length,4);
    await $('#memoComposer').dispatchEvent('compositionend');
    await tab('agenda');await tab('memos');
    assert.match(await $('#memoComposer').inputValue(),/保留/);
    await $('#memoComposer').focus();await page.keyboard.press('Meta+Enter');
    await page.waitForFunction(()=>Mobile.data.memos.length===5);
    await fill('#memoComposer','第二条记录 #学习/模电');await page.keyboard.press('Control+Enter');
    await page.waitForFunction(()=>Mobile.data.memos.length===6);
    await tap('[data-memo-tree]');await tap('.mv-tree [data-memo-tag="学习"]');
    await tap('[data-memo-date="2026-12-10"]');assert.equal(await $('[data-memo-id]').count(),1);
    await tap('#memoDay button');await tap('[data-memo-year="2026"]');assert.ok(await $('.mv-heat button').count()>=365);
    await fill('#memoDate','2026-12-12');await $('#memoDate').dispatchEvent('change');
    await $('.mv-empty').waitFor();await tap('#memoDay button');
    await tap('[data-memo-year="0"]');await fill('#memoQuery','批注隐私');
    assert.equal(await $('[data-memo-id]').count(),1);
    await $('#view').evaluate(el=>el.scrollTop=130);
    const y=await $('#view').evaluate(el=>el.scrollTop);
    await tap('[data-memo-walk]');await tap('[data-memo-scope="学习"]');
    const id=await $('[data-memo-id]').getAttribute('data-memo-id');
    await tap('[data-memo-next]');assert.notEqual(await $('[data-memo-id]').getAttribute('data-memo-id'),id);
    await tap('[data-memo-notes]');await close();
    await tap('[data-memo-exit]');
    assert.equal(await $('#view').evaluate(el=>el.scrollTop),y);
    await fill('#memoQuery','');await tap('#memoFilters [data-memo-tag=""]');
    await tap(current+'[data-memo-notes]');await fill('#memoNote','保留批注');await close();await tap('#confirmCancel');
    assert.equal(await $('#memoNote').inputValue(),'保留批注');await save();
    await tap(current+'[data-memo-related]');
    await $('#memoMatches [data-memo-read=old]').waitFor();
    assert.match(await $('#memoRefs').innerText(),/已归档/);
    await tap('#memoMatches [data-memo-read=old]');await close();
    await tap('#memoMatches [data-memo-ref=old]');await $('#memoRefs [data-memo-ref=old]').waitFor();
    await tap('#memoRefs [data-memo-ref=old]');await $('#memoRefs [data-memo-ref=old]').waitFor({state:'hidden'});
    await tap('#memoMatches [data-memo-ref=old]');await $('#memoRefs [data-memo-ref=old]').waitFor();await close();
    await menu('task');await ready();assert.equal((await data()).tasks[0].notes,F.mixed().memos[2].body);
    await menu('goal');await ready();assert.equal((await data()).monthlyGoals.at(-1).month,'2026-12');
    await menu('pinned');await ready();await tap('[data-memo-pin]');assert.equal(await $('[data-memo-id]').count(),1);
    await menu('archived');await ready();await tap('[data-memo-archive]');await menu('archived');await ready();await tap('[data-memo-active]');
    await tap(card('old')+'[data-memo-menu]');await tap('[data-memo-act=delete]');
    assert.match(await $('#confirmBody').innerText(),/1 条入链/);await tap('#confirmOK');await ready();
    assert.deepEqual((await data()).memos.find(m=>m.id==='current').refs,['private']);
    console.log('PASS IME, minute tick, retained selection, tag suggestions, heat filters, search, walk, annotation, refs and conversion');

    await page.context().setOffline(true);
    await tap(current+'[data-memo-ai]');await tap('[data-ai-copy]');
    assert.ok((await page.evaluate(()=>window.copy)).includes('meridian_data'));
    await page.evaluate(()=>window.deny=true);await tap('[data-ai-copy]');
    await $('[data-ai-preview]').waitFor();assert.equal(await $('[data-ai-preview]').inputValue(),await page.evaluate(()=>window.copy));
    await fill('[data-ai-reply]','文'.repeat(10001));await tap('[data-ai-save]');
    assert.equal((await $('[data-ai-reply]').inputValue()).length,10001);
    await fill('[data-ai-reply]','<img src="/api/test"> 离线回应');await tap('[data-ai-save]');await ready();
    assert.equal((await data()).memos.find(m=>m.id==='current').annotations.at(-1).source,'ai');
    await page.context().setOffline(false);
    const before=await data();
    await page.evaluate(()=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        if(k===MobileProfiles.key){Storage.prototype.setItem=set;throw new DOMException('full','QuotaExceededError');}
        return set.call(this,k,v);
      };
    });
    await fill('#memoComposer','保留这份失败草稿');await tap('[data-memo-post]');
    await $('#toast').filter({hasText:/未保存/}).waitFor();
    assert.equal(await $('#memoComposer').inputValue(),'保留这份失败草稿');
    assert.deepEqual(await data(),before);
    await tap('[data-memo-post]');await page.waitForFunction(()=>!document.querySelector('#memoComposer').value);
    assert.ok(await page.evaluate(()=>{
      let plan=Mobile.data;
      for(let i=0;i<40;i++)plan=Planner.createMemo(plan,{body:'分页 '+i+'长'.repeat(600)}).plan;
      return Mobile.change(plan);
    }));
    await lists.cards(page,false);
    assert.equal(await $('[data-memo-id]').count(),30);await tap('[data-memo-more]');assert.ok(await $('[data-memo-id]').count()>30);
    console.log('PASS offline prompt, denied clipboard fallback, untruncated paste, explicit annotation, quota rollback, pagination and no API requests');

    assert.ok(await page.evaluate(plan=>Mobile.change(plan),F.mixed()));
    await tap('#memoFilters [data-memo-tag="学习"]');
    await tap('[data-memo-walk]');await tap('[data-memo-scope="学习"]');
    for(const action of ['archived','delete']){
      const previous=await $('[data-memo-id]').getAttribute('data-memo-id');
      await tap('[data-memo-menu]');await tap('[data-memo-act='+action+']');
      if(action==='delete')await tap('#confirmOK');
      await ready();
      const remaining=await $('[data-memo-id]').getAttribute('data-memo-id');
      assert.equal(remaining,previous==='old'?'current':'old');
      assert.ok(await $('[data-memo-next]').isDisabled());
      assert.equal(await $('#memoFeed .mv-empty').count(),0);
      if(action==='archived'){
        assert.ok(await page.evaluate(()=>Mobile.undo()));
        assert.ok(await $('[data-memo-next]').isEnabled());
      }
    }
    await tap('[data-memo-menu]');await tap('[data-memo-act=archived]');await ready();
    await $('#memoFeed .mv-empty').waitFor();await tap('[data-memo-exit]');
    console.log('PASS stale Home/Enter and non-collapsed tag selections, scoped walk after archive/delete down to zero');

    // Give the first and last rows identical titles. Locate by the new task
    // inside its own date-only session, even when the first row is offscreen.
    const crowded=F.mixed(),date=F.expected().today;
    let many=crowded;
    for(let i=0;i<14;i++)many=P.makeTask(many,{goalId:'goal'},{day:date}).plan;
    assert.ok(await page.evaluate(plan=>Mobile.change(plan),many));
    const viewNew=async()=>{
      const id=(await data()).tasks[0].id;
      await $('#toast button').filter({hasText:'查看'}).tap();
      const item=$('.agenda-target');
      assert.equal(await item.getAttribute('data-edit'),id);
      assert.ok(await item.evaluate(el=>{
        const box=el.getBoundingClientRect(),view=document.querySelector('#view').getBoundingClientRect();
        return document.activeElement===el&&box.top>=view.top-1&&box.bottom<=view.bottom+1&&
          getComputedStyle(el).outlineStyle==='solid';
      }));
    };
    await tab('month');await tap('[data-month-step="0"]');
    await tap('[data-month-goal=goal] [data-month-plan]');await fill('#goalDate',date);await save();await viewNew();
    assert.equal(await $('.loose .joint:last-child .agenda-target').count(),1);
    await tap('[data-display=grid]');await tab('month');
    await tap('[data-month-goal=goal] [data-month-plan]');await $('#goalMode').selectOption('time');
    await fill('#goalStart','2026-12-19T01:00');await fill('#goalEnd','2026-12-19T02:00');await save();await viewNew();
    assert.equal(await page.evaluate(()=>Mobile.state.day),date);
    assert.equal(await $('.block.agenda-target').count(),1);
    assert.deepEqual(out,[]);assert.deepEqual(errors,[]);
    console.log('PASS exact goal copy highlighted in a crowded day list and after-midnight timeline');
  }catch(error){
    console.error(errors,await page.evaluate(()=>[Mobile.state.tab,document.querySelector('#toast').textContent,document.querySelector('#sheetTitle').textContent]));
    throw error;
  }finally{await browser.close();await f.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
