'use strict';
const assert=require('node:assert/strict');
function manyTasks(plan){
  return {...plan,tasks:Array.from({length:125},(_,i)=>({...plan.tasks[0],id:'page'+i,title:'分页'+i})),sessions:[]};
}
async function composition(page,selector,value){
  await page.locator(selector).evaluate((el,text)=>{
    el.dispatchEvent(new CompositionEvent('compositionstart'));
    el.value=text;
    el.dispatchEvent(new InputEvent('input',{isComposing:true,bubbles:true}));
  },value);
}
async function end(page,selector){
  await page.locator(selector).evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend')));
}
async function tasks(page,desktop){
  const input=desktop?'#query':'#search',rows=page.locator(desktop?'#results .result':'.results .task-row');
  const count=page.locator(desktop?'#libraryCount':'#resultCount'),more=page.locator('[data-task-more]');
  assert.equal(await count.textContent(),'125 项');
  assert.equal(await rows.count(),60);
  assert.match(await more.textContent(),/剩余 65 条/);
  await more.press('Enter');
  assert.equal(await rows.count(),120);
  assert.ok(await rows.nth(60).evaluate(el=>el.contains(document.activeElement)));
  await more.click();
  assert.equal(await rows.count(),125);
  await composition(page,input,'分页124');
  assert.equal(await rows.count(),125);
  await end(page,input);
  assert.equal(await rows.count(),1);
  assert.equal(await count.textContent(),'1 项');
  await page.locator(input).fill('');
  assert.equal(await rows.count(),60);
}
async function cards(page,desktop){
  const first=page.locator('[data-memo-id]:has([data-memo-expand])').first();
  if(desktop)await first.locator('[data-memo-notes]').click();
  else await page.evaluate(()=>document.querySelector('#memoOverview').open=false);
  const saved=await page.evaluateHandle(()=>Array.from(document.querySelectorAll('[data-memo-id]')));
  await first.locator('[data-memo-expand]').click();
  await page.locator('[data-memo-more]').click();
  assert.ok(await page.evaluate(nodes=>nodes.length===30&&nodes.every(n=>n.isConnected),saved));
  assert.equal(await first.locator('[data-memo-expand]').getAttribute('aria-expanded'),'true');
  if(desktop)assert.ok(await first.locator('[data-memo-panel]').isVisible());
  const heat=desktop?null:await page.locator('#memoHeat').evaluateHandle(el=>el.firstChild);
  await composition(page,'#memoQuery','不存在的筛选字串');
  assert.ok(await page.evaluate(nodes=>nodes.every(n=>n.isConnected),saved));
  await end(page,'#memoQuery');
  assert.equal(await page.locator('[data-memo-id]').count(),0);
  if(heat)assert.ok(await page.evaluate(n=>n.isConnected,heat));
  await page.locator('#memoQuery').fill('');
}
module.exports={manyTasks,tasks,cards};
