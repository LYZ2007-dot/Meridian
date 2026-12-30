'use strict';
// The Xcode target bundles Web as a folder. Rebuild on any OS with plain Node.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {version} = require('./mcp/package.json');
const iosWeb = path.join(__dirname,'ios/Zhaomu/Web');
const dir = process.argv[2]?path.resolve(process.argv[2]):iosWeb;
const read = name => fs.readFileSync(path.join(__dirname,name),'utf8');
const join = names => names.map(read).join('\n');
const iconList = [
  {id:'sundial',name:'陶釉日晷',subtitle:'默认主图标 · 暖陶素瓷与黄铜指针'},
  {id:'sunbeam',name:'正午光窗',subtitle:'正午阳光穿过拱门落于陶墙'},
  {id:'linen',name:'烫金手账',subtitle:'亚麻书封、丝带书签与烫金刻纹'},
  {id:'washi',name:'和纸朝暮',subtitle:'温润和纸剪影与朝暮地平线'}
];
const icon64 = id => fs.readFileSync(path.join(__dirname,'src','icons',id+'-128.jpg')).toString('base64');
const injectIcons = text => iconList.reduce(
  (acc,{id})=>acc.replaceAll('APP_ICON_'+id.toUpperCase()+'_64',icon64(id)),text
);
const css = join(['mobile/app.css','mobile/agenda.css','mobile/lists.css','mobile/editor.css','mobile/cloud.css','mobile/month.css','mobile/memos.css']);
const js = join(['src/icons.js','src/app-icons.js','src/academic-weeks.js','src/memo-utils.js','src/model.js','src/festivals.js',
  'src/month-utils.js','src/ai-prompts.js','src/desktop-sync.js','src/cloud-sync.js','src/list-ui.js',
  'mobile/profiles.js','mobile/core.js','mobile/cloud.js','mobile/agenda.js','mobile/lists.js',
  'mobile/account-ui.js','mobile/ai.js','mobile/settings.js','mobile/editor.js','mobile/month.js','mobile/memos.js','mobile/app.js']);
const html = injectIcons(read('mobile/index.html')
  .replace('/*STYLES*/',()=>css)
  .replace('/*SCRIPTS*/',()=>js)
  .replace('<!--APP_VERSION-->',()=>`<meta name="meridian-version" content="${version}">`)
  .replace('</html>',()=> '\n<!--\n'+read('src/LICENSE-lucide.txt').replaceAll('--','==')+'\n-->\n</html>'));
fs.mkdirSync(dir,{recursive:true});
const icons=['icon-180.png','icon-192.png','icon-512.png'];
if(dir!==iosWeb)for(const name of icons)fs.copyFileSync(path.join(iosWeb,name),path.join(dir,name));
const iconsDir=path.join(dir,'icons');
fs.mkdirSync(iconsDir,{recursive:true});
for(const item of iconList){
  if(dir!==iosWeb){
    for(const size of [180,192,512]){
      const png=`${item.id}-${size}.png`;
      fs.copyFileSync(path.join(iosWeb,'icons',png),path.join(iconsDir,png));
    }
  }
  const manifest=JSON.stringify({
    name:'Meridian · 随身时间表',
    short_name:'Meridian',
    lang:'zh-CN',
    display:'standalone',
    scope:'/',
    start_url:'/',
    theme_color:'#faf7ef',
    background_color:'#faf7ef',
    icons:[
      {src:`/icons/${item.id}-192.png`,sizes:'192x192',type:'image/png'},
      {src:`/icons/${item.id}-512.png`,sizes:'512x512',type:'image/png'}
    ]
  },null,2)+'\n';
  fs.writeFileSync(path.join(iconsDir,`${item.id}.webmanifest`),manifest);
  const switcher=iconList.map(other=>`<a class="pill${other.id===item.id?' active':''}" href="/icons/${other.id}.html"${other.id===item.id?' aria-current="page"':''}>${other.name}</a>`).join('');
  const guideHtml=`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="theme-color" content="#faf7ef">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Meridian">
<title>Meridian · ${item.name}</title>
<link rel="apple-touch-icon" href="/icons/${item.id}-180.png">
<link rel="icon" type="image/png" href="/icons/${item.id}-192.png">
<link rel="manifest" href="/icons/${item.id}.webmanifest">
<script>if(window.navigator.standalone===true||window.matchMedia('(display-mode: standalone)').matches){location.replace('/');}</script>
<style>
:root{
  --paper:#faf7ef;--surface:#fffdf8;--ink:#332d27;--muted:#6e6356;--line:#dfd6c8;
  --accent:#a84c30;--tint:#f5e7dd;
  --sans:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei UI",sans-serif;
  --serif:"Iowan Old Style","Baskerville",Georgia,"Songti SC","STSong","SimSun",serif;
  color-scheme:only light;
}
*{box-sizing:border-box}
body{
  margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px 18px;
  background:var(--paper);color:var(--ink);font:16px/1.55 var(--sans);
  -webkit-text-size-adjust:100%;
}
.card{
  width:min(420px,100%);background:var(--surface);border:1px solid var(--line);
  border-radius:22px;padding:28px 22px 24px;text-align:center;
  box-shadow:0 12px 32px rgba(60,41,28,.08);
}
.icon-wrap{
  width:104px;height:104px;margin:0 auto 16px;border-radius:24px;overflow:hidden;
  box-shadow:0 10px 24px rgba(56,34,18,.18),0 0 0 1px rgba(56,34,18,.1);
}
.icon-wrap img{display:block;width:100%;height:100%;object-fit:cover}
.eyebrow{font-size:12.5px;letter-spacing:.08em;color:var(--accent);font-weight:600;margin:0 0 4px}
h1{font:700 24px/1.25 var(--serif);margin:0 0 6px;letter-spacing:.02em}
.sub{font-size:13.5px;color:var(--muted);margin:0 0 20px}
.steps{
  list-style:none;margin:0 0 22px;padding:14px 15px;text-align:left;
  background:var(--paper);border:1px solid var(--line);border-radius:14px;
  display:grid;gap:12px;
}
.steps li{display:flex;align-items:flex-start;gap:10px;font-size:14.5px;line-height:1.5}
.num{
  flex:none;width:24px;height:24px;border-radius:50%;background:var(--accent);color:#fffdf8;
  display:grid;place-items:center;font-size:13px;font-weight:650;margin-top:1px;
}
.steps strong{color:var(--ink)}
.enter{
  display:flex;align-items:center;justify-content:center;width:100%;min-height:46px;
  border-radius:12px;background:var(--accent);color:#fffdf8;text-decoration:none;
  font-weight:620;font-size:15.5px;letter-spacing:.02em;
}
.enter:active{opacity:.82}
.switcher{
  margin-top:18px;padding-top:16px;border-top:1px solid var(--line);
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;
}
.pill{
  display:flex;align-items:center;justify-content:center;
  padding:6px 4px;border-radius:999px;border:1px solid var(--line);
  background:var(--paper);color:var(--muted);text-decoration:none;font-size:12px;white-space:nowrap;
}
.pill.active{border-color:var(--accent);background:var(--tint);color:var(--accent);font-weight:600}
</style>
</head>
<body>
<main class="card">
  <div class="icon-wrap"><img src="/icons/${item.id}-180.png" alt="${item.name}" width="104" height="104"></div>
  <p class="eyebrow">MERIDIAN · 主屏幕图标</p>
  <h1>${item.name}</h1>
  <p class="sub">${item.subtitle}</p>
  <ol class="steps">
    <li><span class="num">1</span><span>在 Safari 底部点<strong>「共享」</strong>按钮（方框向上箭头）。</span></li>
    <li><span class="num">2</span><span>选择<strong>「添加到主屏幕」</strong>，确认图标为「${item.name}」后点<strong>「添加」</strong>即可。</span></li>
  </ol>
  <a class="enter" href="/">直接进入 Meridian</a>
  <nav class="switcher" aria-label="切换其他图标">${switcher}</nav>
</main>
</body>
</html>
`;
  fs.writeFileSync(path.join(iconsDir,`${item.id}.html`),guideHtml);
}
fs.writeFileSync(path.join(dir,'index.html'),html);
fs.writeFileSync(path.join(dir,'manifest.webmanifest'),read('mobile/manifest.webmanifest'));
const sw=read('mobile/sw.js');
const cacheHash=crypto.createHash('sha256').update(sw);
for(const name of ['index.html','manifest.webmanifest',...icons])
  cacheHash.update(fs.readFileSync(path.join(dir,name)));
fs.writeFileSync(path.join(dir,'sw.js'),sw.replace('BUILD_ID',cacheHash.digest('hex').slice(0,16)));
console.log((dir===iosWeb?'Meridian iOS · ':'Meridian Web · ')+path.join(dir,'index.html'));
