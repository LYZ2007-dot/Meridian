'use strict';
// Run after building both bundles. SHIYU_TEST controls the screenshot directory.
const assert=require('node:assert/strict');
const {mkdir}=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium,webkit,devices}=require('playwright');
const {version}=require('../mcp/package.json');

const bundle=file=>pathToFileURL(path.resolve(__dirname,'..',file)).href;
const engine=process.env.SHIYU_BROWSER;
const dest=process.env.SHIYU_TEST||os.tmpdir();
const pageOptions={locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'};
const versionTag='meta[name="meridian-version"]';

async function checkVersion(page,container){
  assert.equal(await page.locator(versionTag).getAttribute('content'),version);
  const label=container.locator(':scope > .settings-version:last-child');
  await label.scrollIntoViewIfNeeded();
  assert.equal(await label.textContent(),'Meridian v'+version);
  assert.equal(await label.isVisible(),true);
  return label;
}

async function checkFallback(page,container,open,close){
  await close.click();
  await page.locator(versionTag).evaluate(el=>el.remove());
  await open.click();
  assert.equal(await container.locator('.settings-version').textContent(),'Meridian');
}

async function testDesktop(){
  const browser=engine==='webkit'?await webkit.launch():await chromium.launch({channel:engine||'msedge'});
  try{
    for(const theme of ['paper','clear','focus','blue']){
      const page=await browser.newPage({...pageOptions,viewport:{width:1440,height:1120}});
      const plan=JSON.stringify({version:1,tasks:[],theme});
      await page.addInitScript(plan=>{
        window.__SHIYU_DESKTOP__=true;
        let saved=plan;
        const planStore={
          Read:()=>saved,
          CompareWrite(expected,next){
            if(saved!==expected)return false;
            saved=next;
            return true;
          }
        };
        window.chrome??={};
        window.chrome.webview={
          hostObjects:{sync:{planStore}},
          addEventListener(){},
          postMessage(){}
        };
      },plan);
      await page.goto(bundle('Meridian.html'));
      const open=page.locator('#settingsBtn');
      const dialog=page.locator('dialog#settings');
      await open.click();
      assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
      await checkVersion(page,dialog);
      await dialog.screenshot({path:path.join(dest,`settings-desktop-${theme}.png`)});
      if(theme==='paper')await checkFallback(page,dialog,open,dialog.locator('.primary'));
      await page.close();
    }
  }finally{await browser.close();}
}

async function testMobile(){
  const browser=engine==='msedge'?await chromium.launch({channel:engine}):await webkit.launch();
  try{
    for(const width of [320,390]){
      const page=await browser.newPage({...devices['iPhone 13'],...pageOptions,
        viewport:{width,height:width===320?568:844},deviceScaleFactor:1});
      await page.goto(bundle('ios/Zhaomu/Web/index.html'));
      const open=page.locator('#settings');
      const body=page.locator('#sheetBody');
      await open.tap();
      const label=await checkVersion(page,body);
      const bounds=await label.boundingBox();
      assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width,'Version label overflows the viewport');
      assert.equal(await page.evaluate(()=>innerWidth),width);
      assert.ok(await body.evaluate(el=>el.scrollWidth<=el.clientWidth),'Settings body overflows horizontally');
      await page.screenshot({path:path.join(dest,`settings-mobile-${width}.png`)});
      if(width===390)await checkFallback(page,body,open,page.locator('#sheetCancel'));
      await page.close();
    }
  }finally{await browser.close();}
}

async function run(){
  await mkdir(dest,{recursive:true});
  await testDesktop();
  await testMobile();
  console.log(`PASS Meridian v${version} in desktop and mobile settings. Screenshots: ${dest}`);
}
run().catch(error=>{console.error(error);process.exitCode=1;});
