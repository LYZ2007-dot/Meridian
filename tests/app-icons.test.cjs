'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {once}=require('node:events');
const AppIcons=require('../src/app-icons.js');
const {createServer}=require('../sync-server/node-server.cjs');

const root=path.resolve(__dirname,'..');
const file=(...parts)=>path.join(root,...parts);
const expectedIds=['sundial','sunbeam','linen','washi'];

function readPngInfo(p){
  const buf=fs.readFileSync(p);
  assert.equal(buf.subarray(0,8).toString('hex'),'89504e470d0a1a0a',p+' PNG signature');
  return {
    width:buf.readUInt32BE(16),
    height:buf.readUInt32BE(20),
    bitDepth:buf[24],
    colorType:buf[25]
  };
}

function readIcoFrames(p){
  const buf=fs.readFileSync(p);
  assert.equal(buf.readUInt16LE(0),0,'ICO reserved');
  assert.equal(buf.readUInt16LE(2),1,'ICO type');
  const count=buf.readUInt16LE(4);
  const frames=[];
  for(let i=0;i<count;i++){
    const off=6+i*16;
    const width=buf[off]||256;
    const height=buf[off+1]||256;
    const size=buf.readUInt32LE(off+8);
    const ptr=buf.readUInt32LE(off+12);
    const sig=buf.subarray(ptr,ptr+8).toString('hex');
    frames.push({width,height,size,isPng:sig==='89504e470d0a1a0a'});
  }
  return frames;
}

test('AppIcons catalog, default, labels and strict whitelist',()=>{
  assert.equal(AppIcons.DEFAULT,'sundial');
  assert.deepEqual([...AppIcons.IDS],expectedIds);
  assert.deepEqual(AppIcons.LIST.map(x=>[x.id,x.name,x.isDefault]),[
    ['sundial','陶釉日晷',true],
    ['sunbeam','正午光窗',false],
    ['linen','烫金手账',false],
    ['washi','和纸朝暮',false]
  ]);
  for(const id of expectedIds)assert.equal(AppIcons.normalize(id),id);
  for(const bad of [null,undefined,'','amber','flip','03','06','__proto__','toString','../sundial']){
    assert.equal(AppIcons.normalize(bad),'sundial');
  }
});

test('Template CSP remains verbatim untouched',()=>{
  const html=fs.readFileSync(file('src','template.html'),'utf8');
  assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">`));
});

test('Windows multi-size ICOs, 128px thumbnails, and no retired icons',()=>{
  const files=fs.readdirSync(file('src','icons'));
  for(const name of files){
    assert.ok(!/amber|flip|03|06/i.test(name),'Retired icon found: '+name);
  }
  for(const id of expectedIds){
    assert.ok(fs.existsSync(file('src','icons',id+'.jpg')),id+'.jpg');
    const thumb=fs.statSync(file('src','icons',id+'-128.jpg'));
    assert.ok(thumb.size>1000&&thumb.size<=12288,id+'-128.jpg size='+thumb.size);
    const frames=readIcoFrames(file('src','icons',id+'.ico'));
    assert.deepEqual(frames.map(f=>f.width),[16,24,32,48,64,128,256],id+'.ico sizes');
    assert.ok(frames.every(f=>f.height===f.width&&f.isPng),id+'.ico PNG frames');
  }
  assert.ok(fs.readFileSync(file('src','Shiyu.ico')).equals(fs.readFileSync(file('src','icons','sundial.ico'))));
});

test('iOS native AppIcons and Info.plist alternate icon config are 100% opaque squares',()=>{
  const sets=[
    ['AppIcon','sundial'],
    ['AppIcon-Sunbeam','sunbeam'],
    ['AppIcon-Linen','linen'],
    ['AppIcon-Washi','washi']
  ];
  for(const [setName] of sets){
    const pngPath=file('ios','Zhaomu','Assets.xcassets',setName+'.appiconset','AppIcon.png');
    const info=readPngInfo(pngPath);
    assert.equal(info.width,1024,setName+' width');
    assert.equal(info.height,1024,setName+' height');
    assert.equal(info.colorType,2,setName+' must be 24-bit opaque RGB PNG without alpha channel');
    const contents=JSON.parse(fs.readFileSync(file('ios','Zhaomu','Assets.xcassets',setName+'.appiconset','Contents.json'),'utf8'));
    assert.equal(contents.images[0].filename,'AppIcon.png');
  }
  const plist=fs.readFileSync(file('ios','Zhaomu','Info.plist'),'utf8');
  assert.ok(plist.includes('<key>CFBundleAlternateIcons</key>'));
  for(const alt of ['AppIcon-Sunbeam','AppIcon-Linen','AppIcon-Washi']){
    assert.ok(plist.includes(`<key>${alt}</key>`),alt+' in Info.plist');
  }
});

test('PWA icons, manifests, and Safari install pages are complete and opaque',()=>{
  const webDir=file('ios','Zhaomu','Web');
  const iconsDir=path.join(webDir,'icons');
  for(const sz of [180,192,512]){
    const rootPng=path.join(webDir,`icon-${sz}.png`);
    const sundialPng=path.join(iconsDir,`sundial-${sz}.png`);
    assert.ok(fs.readFileSync(rootPng).equals(fs.readFileSync(sundialPng)),`root icon-${sz}.png matches sundial`);
  }
  for(const id of expectedIds){
    for(const sz of [180,192,512]){
      const info=readPngInfo(path.join(iconsDir,`${id}-${sz}.png`));
      assert.equal(info.width,sz,`${id}-${sz} width`);
      assert.equal(info.height,sz,`${id}-${sz} height`);
      assert.equal(info.colorType,2,`${id}-${sz} must be opaque RGB PNG`);
    }
    const manifest=JSON.parse(fs.readFileSync(path.join(iconsDir,`${id}.webmanifest`),'utf8'));
    assert.equal(manifest.start_url,'/');
    assert.equal(manifest.scope,'/');
    assert.equal(manifest.display,'standalone');
    assert.deepEqual(manifest.icons.map(i=>i.src),[`/icons/${id}-192.png`,`/icons/${id}-512.png`]);

    const html=fs.readFileSync(path.join(iconsDir,`${id}.html`),'utf8');
    assert.ok(html.includes(`<link rel="apple-touch-icon" href="/icons/${id}-180.png">`));
    assert.ok(html.includes(`<link rel="manifest" href="/icons/${id}.webmanifest">`));
    assert.ok(html.includes(`location.replace('/')`));
    assert.ok(html.includes(`href="/"`));
    // All internal asset links in guide pages must be root-absolute so Cloudflare Assets
    // 307 redirects (/icons/<id>.html -> /icons/<id>) resolve identically.
    for(const [,href] of html.matchAll(/\b(?:href|src)="([^"]+)"/g)){
      assert.ok(href.startsWith('/'),`${id}.html link must be root-absolute: ${href}`);
    }
  }
});

test('Native iOS Swift bridge wires strict whitelist, setAlternateIconName and startup injection',()=>{
  const bridge=fs.readFileSync(file('ios','Zhaomu','PlannerBridge.swift'),'utf8');
  const app=fs.readFileSync(file('ios','Zhaomu','ZhaomuApp.swift'),'utf8');
  assert.ok(bridge.includes('"sundial": nil'));
  assert.ok(bridge.includes('"sunbeam": "AppIcon-Sunbeam"'));
  assert.ok(bridge.includes('"linen": "AppIcon-Linen"'));
  assert.ok(bridge.includes('"washi": "AppIcon-Washi"'));
  assert.ok(bridge.includes('UIApplication.shared.supportsAlternateIcons'));
  assert.ok(bridge.includes('UIApplication.shared.setAlternateIconName'));
  assert.ok(bridge.includes('case "getAppIcon":'));
  assert.ok(bridge.includes('case "setAppIcon":'));
  assert.ok(app.includes('window.__MERIDIAN_ICON__'));
  assert.ok(app.includes('PlannerBridge.currentAppIconId()'));
});

test('Static sync-server routes /icons/* with 200 without interfering with /api/health',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'meridian-icons-srv-'));
  const server=await createServer({token:'test-icon-token',dataDir,assetsDir:file('ios','Zhaomu','Web')});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    await server.meridian.shutdown();
    fs.rmSync(dataDir,{recursive:true,force:true});
  });
  const origin='http://127.0.0.1:'+server.address().port;
  const health=await fetch(origin+'/api/health');
  assert.equal(health.status,200);
  for(const id of expectedIds){
    const page=await fetch(`${origin}/icons/${id}.html`);
    assert.equal(page.status,200,`/icons/${id}.html`);
    assert.match(page.headers.get('content-type')||'',/^text\/html/);
    const mf=await fetch(`${origin}/icons/${id}.webmanifest`);
    assert.equal(mf.status,200,`/icons/${id}.webmanifest`);
    assert.match(mf.headers.get('content-type')||'',/^application\/manifest\+json/);
    const png=await fetch(`${origin}/icons/${id}-180.png`);
    assert.equal(png.status,200,`/icons/${id}-180.png`);
    assert.equal(png.headers.get('content-type'),'image/png');
  }
});
