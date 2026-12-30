'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');
const {pathToFileURL}=require('node:url');
const {chromium,webkit,devices}=require('playwright');
const {createServer}=require('../sync-server/node-server.cjs');

const engine=process.env.SHIYU_BROWSER||'msedge';
const desktopUrl=pathToFileURL(path.resolve(__dirname,'../Meridian.html')).href;
const assetsDir=path.resolve(__dirname,'../ios/Zhaomu/Web');
const ids=['sundial','sunbeam','linen','washi'];

async function testDesktop(browser){
  const page=await browser.newPage({viewport:{width:1440,height:920},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.goto(desktopUrl);
    await page.waitForFunction(()=>window.__MERIDIAN_READY__);
    const planBefore=await page.evaluate(()=>localStorage.getItem('shiyu.planner.v1'));
    assert.equal(await page.getAttribute('html','data-app-icon'),'sundial');
    await page.click('#settingsBtn');
    assert.equal(await page.locator('#appIconField [data-app-icon]').count(),4);
    assert.equal(await page.locator('#appIconField [data-app-icon="sundial"]').getAttribute('aria-pressed'),'true');
    for(const id of ['sunbeam','linen','washi','linen']){
      await page.click(`#appIconField [data-app-icon="${id}"]`);
      const state=await page.evaluate(expected=>({
        attr:document.documentElement.dataset.appIcon,
        brand:document.querySelector('#brandIcon').src===AppIcons.dataUri(expected),
        fav:document.querySelector('#appFavicon').href===AppIcons.dataUri(expected),
        stored:localStorage.getItem(AppIcons.STORAGE_KEY),
        pressed:document.querySelector(`#appIconField [data-app-icon="${expected}"]`).getAttribute('aria-pressed')
      }),id);
      assert.deepEqual(state,{attr:id,brand:true,fav:true,stored:id,pressed:'true'});
    }
    assert.equal(await page.evaluate(()=>localStorage.getItem('shiyu.planner.v1')),planBefore,'Switching app icon must not mutate plan.json');
    await page.reload();
    await page.waitForFunction(()=>window.__MERIDIAN_READY__);
    assert.equal(await page.getAttribute('html','data-app-icon'),'linen');
    await page.evaluate(()=>localStorage.setItem('meridian.appIcon.v1','../invalid'));
    await page.reload();
    await page.waitForFunction(()=>window.__MERIDIAN_READY__);
    assert.equal(await page.getAttribute('html','data-app-icon'),'sundial');
    assert.deepEqual(errors,[]);
  }finally{await page.close();}

  // Desktop host bridge failure rollback + recovery test.
  const hostPage=await browser.newPage({viewport:{width:1440,height:920},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  hostPage.setDefaultTimeout(6500);
  const hostErrors=[];
  hostPage.on('pageerror',e=>hostErrors.push(e.message));
  try{
    const initialPlan=JSON.stringify({version:1,tasks:[]});
    await hostPage.addInitScript(planText=>{
      window.__SHIYU_DESKTOP__=true;
      window.__MERIDIAN_ICON__='linen';
      window.__failSetIcon__=true;
      window.__sentIcons__=[];
      let saved=planText, listener;
      window.chrome={webview:{
        hostObjects:{sync:{planStore:{
          Read:()=>saved,
          CompareWrite(exp,next){if(saved!==exp)return false;saved=next;return true;}
        }}},
        addEventListener:(_,fn)=>{listener=fn;},
        postMessage(msg){
          if(!msg.includes(':'))return;
          const [kind]=msg.split(':');
          const req=JSON.parse(msg.slice(kind.length+1));
          let reply;
          if(kind==='ui'&&req.action==='setAppIcon'){
            window.__sentIcons__.push(req.payload.icon);
            reply=window.__failSetIcon__?{uiReply:req.id,ok:false,error:'storage'}:{uiReply:req.id,ok:true};
          }else if(kind==='ui'){
            reply={uiReply:req.id,ok:true};
          }else if(kind==='cloud'){
            reply={cloudReply:req.id,value:{enabled:false,authMode:'none'}};
          }else{
            reply={aiReply:req.id,ok:true,configVersion:'fixture',value:{baseUrl:'',configured:false,hasKey:false,customPerspectives:[],model:''}};
          }
          queueMicrotask(()=>listener({data:reply}));
        }
      }};
    },initialPlan);
    await hostPage.goto(desktopUrl);
    await hostPage.waitForFunction(()=>window.__MERIDIAN_READY__);
    assert.equal(await hostPage.getAttribute('html','data-app-icon'),'linen');
    await hostPage.click('#settingsBtn');
    await hostPage.click('#appIconField [data-app-icon="washi"]');
    await hostPage.locator('#appIconError').filter({hasText:/切换应用图标失败/}).waitFor();
    assert.deepEqual(await hostPage.evaluate(()=>({
      attr:document.documentElement.dataset.appIcon,
      injected:window.__MERIDIAN_ICON__,
      brand:document.querySelector('#brandIcon').src===AppIcons.dataUri('linen'),
      fav:document.querySelector('#appFavicon').href===AppIcons.dataUri('linen'),
      linenPressed:document.querySelector('#appIconField [data-app-icon="linen"]').getAttribute('aria-pressed'),
      washiPressed:document.querySelector('#appIconField [data-app-icon="washi"]').getAttribute('aria-pressed'),
      sent:window.__sentIcons__
    })),{attr:'linen',injected:'linen',brand:true,fav:true,linenPressed:'true',washiPressed:'false',sent:['washi']});
    await hostPage.evaluate(()=>{window.__failSetIcon__=false;});
    await hostPage.click('#appIconField [data-app-icon="washi"]');
    await hostPage.waitForFunction(()=>window.__MERIDIAN_ICON__==='washi');
    assert.equal(await hostPage.locator('#appIconError').textContent(),'');
    assert.equal(await hostPage.getAttribute('html','data-app-icon'),'washi');
    assert.deepEqual(hostErrors,[]);
  }finally{await hostPage.close();}

  // Desktop slow-reply test: a host setAppIcon reply arriving after >5s must not time out or roll back.
  const slowPage=await browser.newPage({viewport:{width:1440,height:920},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  slowPage.setDefaultTimeout(6500);
  const slowErrors=[];
  slowPage.on('pageerror',e=>slowErrors.push(e.message));
  try{
    await slowPage.clock.install();
    const initialPlan=JSON.stringify({version:1,tasks:[]});
    await slowPage.addInitScript(planText=>{
      window.__SHIYU_DESKTOP__=true;
      window.__MERIDIAN_ICON__='sundial';
      window.__pendingIconReply__=null;
      let saved=planText, listener;
      window.chrome={webview:{
        hostObjects:{sync:{planStore:{
          Read:()=>saved,
          CompareWrite(exp,next){if(saved!==exp)return false;saved=next;return true;}
        }}},
        addEventListener:(_,fn)=>{listener=fn;},
        postMessage(msg){
          if(!msg.includes(':'))return;
          const [kind]=msg.split(':');
          const req=JSON.parse(msg.slice(kind.length+1));
          if(kind==='ui'&&req.action==='setAppIcon'){
            window.__pendingIconReply__=()=>listener({data:{uiReply:req.id,ok:true}});
            return;
          }
          const reply=kind==='ui'?{uiReply:req.id,ok:true}:
            kind==='cloud'?{cloudReply:req.id,value:{enabled:false,authMode:'none'}}:
            {aiReply:req.id,ok:true,configVersion:'fixture',value:{baseUrl:'',configured:false,hasKey:false,customPerspectives:[],model:''}};
          queueMicrotask(()=>listener({data:reply}));
        }
      }};
    },initialPlan);
    await slowPage.goto(desktopUrl);
    await slowPage.waitForFunction(()=>window.__MERIDIAN_READY__);
    await slowPage.click('#settingsBtn');
    await slowPage.click('#appIconField [data-app-icon="sunbeam"]');
    await slowPage.waitForFunction(()=>typeof window.__pendingIconReply__==='function');
    // Advance virtual clock beyond the 5s default IPC timeout while host is still flushing shortcuts.
    await slowPage.clock.fastForward(6500);
    assert.deepEqual(await slowPage.evaluate(()=>({
      attr:document.documentElement.dataset.appIcon,
      err:document.querySelector('#appIconError').textContent,
      pressed:document.querySelector('#appIconField [data-app-icon="sunbeam"]').getAttribute('aria-pressed')
    })),{attr:'sunbeam',err:'',pressed:'true'});
    // Now deliver the delayed host reply and verify clean completion without rollback.
    await slowPage.evaluate(()=>{window.__pendingIconReply__();window.__pendingIconReply__=null;});
    await slowPage.waitForFunction(()=>window.__MERIDIAN_ICON__==='sunbeam');
    assert.equal(await slowPage.locator('#appIconError').textContent(),'');
    assert.equal(await slowPage.getAttribute('html','data-app-icon'),'sunbeam');
    assert.deepEqual(slowErrors,[]);
  }finally{await slowPage.close();}
}

async function testMobile(browser,origin){
  const page=await browser.newPage({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,
    locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.addInitScript(()=>localStorage.setItem('zhaomu.safari.ack','1'));
    await page.goto(origin);
    await page.waitForSelector('#app:not([inert])');
    const planBefore=await page.evaluate(()=>localStorage.getItem('shiyu.planner.v1'));
    assert.equal(await page.getAttribute('html','data-app-icon'),'sundial');
    await page.locator('#settings').tap();
    assert.equal(await page.locator('#appIconCard [data-app-icon]').count(),4);
    assert.equal(await page.locator('#safariIconLink').getAttribute('href'),'./icons/sundial.html');
    for(const id of ['sunbeam','washi','sunbeam']){
      await page.locator(`#appIconCard [data-app-icon="${id}"]`).tap();
      const state=await page.evaluate(expected=>({
        attr:document.documentElement.dataset.appIcon,
        brand:document.querySelector('#brandIcon').src===AppIcons.dataUri(expected),
        fav:document.querySelector('#appFavicon').href===AppIcons.dataUri(expected),
        stored:localStorage.getItem(AppIcons.STORAGE_KEY),
        link:document.querySelector('#safariIconLink').getAttribute('href')
      }),id);
      assert.deepEqual(state,{attr:id,brand:true,fav:true,stored:id,link:`./icons/${id}.html`});
    }
    assert.equal(await page.evaluate(()=>localStorage.getItem('shiyu.planner.v1')),planBefore,'Mobile icon switch must not touch plan');
    await page.reload();
    await page.waitForSelector('#app:not([inert])');
    assert.equal(await page.getAttribute('html','data-app-icon'),'sunbeam');
    await page.evaluate(()=>localStorage.setItem('meridian.appIcon.v1','06-retired'));
    await page.reload();
    await page.waitForSelector('#app:not([inert])');
    assert.equal(await page.getAttribute('html','data-app-icon'),'sundial');

    // Verify all 4 Safari install pages render cleanly with correct meta & images.
    for(const id of ids){
      const res=await page.goto(`${origin}/icons/${id}.html`);
      assert.equal(res.status(),200);
      const meta=await page.evaluate(()=>({
        apple:document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
        manifest:document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
        enter:document.querySelector('a.enter')?.getAttribute('href'),
        imgW:document.querySelector('.icon-wrap img')?.naturalWidth,
        overflow:document.documentElement.scrollWidth>innerWidth+1
      }));
      assert.deepEqual(meta,{
        apple:`/icons/${id}-180.png`,
        manifest:`/icons/${id}.webmanifest`,
        enter:'/',
        imgW:180,
        overflow:false
      });
    }

    // Verify standalone mode immediately redirects to '/'.
    const standalonePage=await browser.newPage({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1});
    try{
      await standalonePage.addInitScript(()=>{
        Object.defineProperty(window.navigator,'standalone',{configurable:true,get:()=>true});
      });
      await standalonePage.goto(`${origin}/icons/washi.html`);
      await standalonePage.waitForURL(origin+'/');
      await standalonePage.waitForSelector('#phone');
    }finally{await standalonePage.close();}
    assert.deepEqual(errors,[]);
  }finally{await page.close();}

  // Simulated native iOS bridge: reads __MERIDIAN_ICON__ (not localStorage), hides Safari guide,
  // calls native setAppIcon, and rolls back with toast on failure.
  const iosPage=await browser.newPage({...devices['iPhone 13'],viewport:{width:390,height:844},deviceScaleFactor:1,
    locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  iosPage.setDefaultTimeout(6500);
  const iosErrors=[];
  iosPage.on('pageerror',e=>iosErrors.push(e.message));
  try{
    await iosPage.addInitScript(()=>{
      localStorage.setItem('meridian.appIcon.v1','washi');
      window.__ZHAOMU_IOS__=true;
      window.__MERIDIAN_ICON__='linen';
      window.__iosIconCalls__=[];
      window.__failIosIcon__=false;
      window.webkit={messageHandlers:{planner:{
        async postMessage(msg){
          if(msg.action==='read')return '';
          if(msg.action==='setAppIcon'){
            window.__iosIconCalls__.push(msg.icon);
            if(window.__failIosIcon__)throw new Error('系统拒绝更改图标');
            return msg.icon;
          }
          throw new Error('Unexpected action '+msg.action);
        }
      }}};
    });
    await iosPage.goto(pathToFileURL(path.join(assetsDir,'index.html')).href);
    await iosPage.waitForSelector('#app:not([inert])');
    assert.equal(await iosPage.getAttribute('html','data-app-icon'),'linen');
    await iosPage.locator('#settings').tap();
    assert.equal(await iosPage.locator('#safariIconLink').count(),0,'Native iOS must hide Safari home screen button');
    assert.ok(!(await iosPage.locator('#appIconCard').innerText()).includes('Safari'));
    await iosPage.locator('#appIconCard [data-app-icon="sunbeam"]').tap();
    await iosPage.waitForFunction(()=>window.__MERIDIAN_ICON__==='sunbeam');
    assert.deepEqual(await iosPage.evaluate(()=>({
      attr:document.documentElement.dataset.appIcon,
      brand:document.querySelector('#brandIcon').src===AppIcons.dataUri('sunbeam'),
      pressed:document.querySelector('#appIconCard [data-app-icon="sunbeam"]').getAttribute('aria-pressed'),
      calls:window.__iosIconCalls__
    })),{attr:'sunbeam',brand:true,pressed:'true',calls:['sunbeam']});
    await iosPage.evaluate(()=>{window.__failIosIcon__=true;});
    await iosPage.locator('#appIconCard [data-app-icon="washi"]').tap();
    await iosPage.locator('#toast').filter({hasText:/系统拒绝更改图标/}).waitFor();
    assert.deepEqual(await iosPage.evaluate(()=>({
      attr:document.documentElement.dataset.appIcon,
      injected:window.__MERIDIAN_ICON__,
      sunbeamPressed:document.querySelector('#appIconCard [data-app-icon="sunbeam"]').getAttribute('aria-pressed'),
      washiPressed:document.querySelector('#appIconCard [data-app-icon="washi"]').getAttribute('aria-pressed')
    })),{attr:'sunbeam',injected:'sunbeam',sunbeamPressed:'true',washiPressed:'false'});
    assert.deepEqual(iosErrors,[]);
  }finally{await iosPage.close();}
}

async function main(){
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine});
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'meridian-icons-ui-'));
  let server;
  try{
    server=await createServer({token:'test-icon-ui-token',dataDir,assetsDir});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    if(engine!=='webkit')await testDesktop(browser);
    await testMobile(browser,origin);
    console.log('PASS '+engine+' app icon switcher, persistence, whitelist fallback, Safari guide & standalone redirect');
  }finally{
    await browser.close();
    if(server)await server.meridian.shutdown();
    fs.rmSync(dataDir,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
