'use strict';
const {chromium,webkit,devices}=require('playwright');
const path=require('node:path');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {startAuthFixture}=require('./helpers/auth-fixture.cjs');
const {mixed,expected}=require('./helpers/v21-fixtures.cjs');

// Use the same desktop flag as Windows.cs so the host-only settings styles apply.
function desktopBridge(text){
  window.__SHIYU_DESKTOP__=true;
  let listener;
  window.chrome.webview={
    hostObjects:{sync:{planStore:{Read:()=>text}}},
    addEventListener:(_,fn)=>listener=fn,
    postMessage(message){
      const [kind]=message.split(':');
      const {id,action}=JSON.parse(message.slice(kind.length+1));
      const data=action==='health'?{authMode:'account',emailVerification:true}:{enabled:false,authMode:'none'};
      const response=kind==='cloud'?{cloudReply:id,value:{ok:true,data}}:
        kind==='ui'?{uiReply:id,ok:true}:{aiReply:id,ok:true,configVersion:'fixture',
          value:{baseUrl:'',configured:false,hasKey:false,customPerspectives:[],model:''}};
      queueMicrotask(()=>listener({data:response}));
    }
  };
}
function luminance(color){
  const srgb=color.startsWith('color(srgb');
  const channels=color.match(/[\d.]+/g).map(Number);
  assert.equal(channels.length,3,color);
  return channels.reduce((sum,c,i)=>{
    const s=srgb?c:c/255;
    return sum+[.2126,.7152,.0722][i]*(s<=.04045?s/12.92:((s+.055)/1.055)**2.4);
  },0);
}
async function check(browser,origin,mobile,theme,colorScheme){
  const page=await browser.newPage({
    ...(mobile?{...devices['iPhone 13'],deviceScaleFactor:1}:{viewport:{width:1440,height:920}}),
    locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce',colorScheme
  });
  page.setDefaultTimeout(6500);
  const plan={...mixed(),theme};
  await page.clock.setFixedTime(new Date(expected().now));
  if(mobile){
    await page.addInitScript(()=>localStorage.setItem('zhaomu.safari.ack','1'));
    await page.goto(origin);
    await page.waitForSelector('#app:not([inert])');
    assert.ok(await page.evaluate(p=>Mobile.change(p),plan));
  }else{
    await page.addInitScript(desktopBridge,JSON.stringify(plan));
    await page.goto(pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href);
    await page.waitForFunction(()=>window.__MERIDIAN_READY__);
  }
  const click=s=>page.locator(s).first().click();
  const view=name=>click('['+(mobile?'data-tab':'data-main-view')+'='+name+']');
  const prefix=[mobile?'mobile':'desktop',theme,colorScheme].join('-');
  assert.equal(await page.getAttribute('html','data-theme'),theme);
  assert.equal(await page.evaluate(()=>matchMedia('(prefers-color-scheme:dark)').matches),colorScheme==='dark');
  const palette={};
  const close=()=>mobile?click('#sheetCancel'):page.keyboard.press('Escape');
  async function sample(scene,desktop,phone){
    const selectors=mobile?phone:desktop;
    await page.mouse.move(0,0);
    for(const selector of selectors)await page.locator(selector).first().waitFor();
    const colors=await page.evaluate(selectors=>selectors.map(selector=>{
      const el=document.querySelector(selector),s=getComputedStyle(el);
      let bg=s.backgroundColor;
      for(let p=el.parentElement;p&&bg==='rgba(0, 0, 0, 0)';p=p.parentElement)bg=getComputedStyle(p).backgroundColor;
      // The blue primary button uses a two-stop gradient. Check both ends.
      const stops=s.backgroundImage.match(/rgb\([^)]+\)/g);
      return {selector,backgrounds:stops||[bg],ink:s.color,scheme:s.colorScheme,border:s.borderTopColor,
        placeholder:el.placeholder?getComputedStyle(el,'::placeholder').color:null};
    }),selectors);
    palette[scene]=colors;
    const base=palette.agenda[0];
    assert.ok(luminance(base.backgrounds[0])>luminance(base.ink),prefix);
    for(const {selector,backgrounds,ink,scheme,placeholder} of colors){
      const label=[prefix,scene,selector].join(' ');
      assert.match(scheme,/light/,label);
      for(const bg of backgrounds){
        for(const fg of [ink,placeholder].filter(Boolean)){
          const a=luminance(bg),b=luminance(fg);
          assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,label+' '+fg+' on '+bg);
        }
      }
    }
    assert.deepEqual(colors[0].backgrounds,base.backgrounds,prefix+' '+scene);
    assert.equal(colors[0].ink,base.ink,prefix+' '+scene);
    if(process.env.SHIYU_TEST&&theme==='paper'&&colorScheme==='dark'){
      await page.screenshot({path:path.join(process.env.SHIYU_TEST,prefix+'-'+scene+'.png'),animations:'disabled'});
    }
  }

  // Each scene starts with the main page or sheet. Its surface and ink must match the schedule.
  await sample('agenda',['#calendar','#sidebar','#mainViews'],['#app','#nav','.mv-schedule']);
  await view('month');
  const today='[data-month-day="'+expected().today+'"]';
  await sample('month',
    ['#monthView','.mv-goals','.mv-goals article','[data-month-metric]',today+' small',today+' strong'],
    ['#mvMonth','.mv-goal',today,'.mv-segment [aria-pressed=true]']);
  await click('[data-month-edit]');
  await sample('goal',['.mv-goal-editor'],['#sheetForm']);
  await close();
  await view('memos');
  await sample('memos',
    ['#memoView','.memo-rail','#memoComposer textarea','.memo-card','.memo-branch [data-memo-tag]','.memo-heat .heat-1'],
    ['#mvMemos','#memoComposer','.mv-card','.mv-tags [data-memo-tag]','.mv-heat [data-level="1"]']);
  await click('[data-memo-walk]');
  await sample('walk',['#memoView','.memo-card'],['#mvMemos','.mv-card']);
  await click(mobile?'[data-memo-exit]':'[data-memo-return]');
  const current='[data-memo-id=current] ';
  await click(current+'[data-memo-related]');
  await sample('related',['#memoView','.memo-note'],['#sheetForm','#memoFind']);
  if(mobile)await close();
  await click(current+(mobile?'[data-memo-ai]':'[data-memo-insight]'));
  await sample('insight',['.ai-panel','#aiReply','#aiCopy'],['#sheetForm','[data-ai-reply]','[data-ai-copy]']);
  await close();

  if(!mobile)await view('week');
  await click(mobile?'#settings':'#settingsBtn');
  await sample('settings',
    ['#settings','#appIconField [data-app-icon=sundial]','#appIconField [data-app-icon=sunbeam]','#cloudSection','#accountUse','#settings select'],
    ['#sheetForm','#appIconCard','#appIconCard [data-app-icon=sundial]','#appIconCard [data-app-icon=sunbeam]','#safariIconLink','.cloud-settings']);
  await click('#aiSettings summary');
  await page.locator('#aiSettings').evaluate(el=>el.scrollIntoView());
  await sample('config',['#settings','#aiSettings','#aiBase'],['#sheetForm','#aiSettings','[data-ai-url]']);
  await click(mobile?'#useAccount':'#accountUse');
  if(!mobile){
    await page.fill('#accountForm input','http://127.0.0.1:8123');
    await click('#accountForm .primary');
  }
  const account=scene=>sample(scene,
    ['#accountDialog','#accountForm [name=password]','#accountForm .primary'],
    ['#sheetForm','#accountForm','#auth-password','#authSubmit']);
  await account('login');
  await click(mobile?'#authRegister':'[data-auth=register]');
  await account('register');
  await click(mobile?'#sheetCancel':'[data-auth=login]');
  await click(mobile?'#authReset':'[data-auth=forgot]');
  await click(mobile?'#authRecovery':'[data-auth=recovery]');
  await sample('recovery',['#accountDialog','[name=newPassword]'],['#sheetForm','#auth-newPassword']);
  // Show the real conflict UI with an in-memory fixture, without starting sync.
  await page.evaluate(mobile=>{
    if(mobile)document.querySelector('#cloudConflict').showModal();
    else{cloudConflict={remoteRev:'fixture'};promptCloudConflict();}
  },mobile);
  await sample('conflict',['#cloudConflict','#cloudBackup'],['#cloudConflict','.cloud-choices']);
  console.log(prefix,palette.agenda[0].backgrounds[0],palette.agenda[0].ink);
  await page.close();
  return palette;
}
async function main(){
  const engine=process.env.SHIYU_BROWSER||'msedge';
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
  let fixture;
  try{
    fixture=await startAuthFixture({assetsDir:path.resolve(__dirname,'../ios/Zhaomu/Web')});
    for(const mobile of engine==='webkit'?[true]:[false,true])for(const theme of ['paper','clear','focus','blue']){
      const light=await check(browser,fixture.origin,mobile,theme,'light');
      const dark=await check(browser,fixture.origin,mobile,theme,'dark');
      assert.deepEqual(dark,light,theme+' '+(mobile?'mobile':'desktop'));
    }
    console.log('PASS '+engine+' '+browser.version()+' theme palettes in light and dark system modes');
  }finally{await browser.close();await fixture?.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
