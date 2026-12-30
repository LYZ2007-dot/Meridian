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
