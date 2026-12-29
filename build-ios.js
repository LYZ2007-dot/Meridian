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
const css = join(['mobile/app.css','mobile/agenda.css','mobile/lists.css','mobile/editor.css','mobile/cloud.css','mobile/month.css','mobile/memos.css']);
const js = join(['src/icons.js','src/academic-weeks.js','src/memo-utils.js','src/model.js','src/festivals.js',
  'src/month-utils.js','src/ai-prompts.js','src/desktop-sync.js','src/cloud-sync.js',
  'mobile/profiles.js','mobile/core.js','mobile/cloud.js','mobile/agenda.js','mobile/lists.js',
  'mobile/account-ui.js','mobile/ai.js','mobile/settings.js','mobile/editor.js','mobile/month.js','mobile/memos.js','mobile/app.js']);
const html = read('mobile/index.html')
  .replace('/*STYLES*/',()=>css)
  .replace('/*SCRIPTS*/',()=>js)
  .replace('<!--APP_VERSION-->',()=>`<meta name="meridian-version" content="${version}">`)
  .replace('</html>',()=> '\n<!--\n'+read('src/LICENSE-lucide.txt').replaceAll('--','==')+'\n-->\n</html>');
fs.mkdirSync(dir,{recursive:true});
const icons=['icon-180.png','icon-192.png','icon-512.png'];
if(dir!==iosWeb)for(const name of icons)fs.copyFileSync(path.join(iosWeb,name),path.join(dir,name));
fs.writeFileSync(path.join(dir,'index.html'),html);
fs.writeFileSync(path.join(dir,'manifest.webmanifest'),read('mobile/manifest.webmanifest'));
const sw=read('mobile/sw.js');
const cacheHash=crypto.createHash('sha256').update(sw);
for(const name of ['index.html','manifest.webmanifest',...icons])
  cacheHash.update(fs.readFileSync(path.join(dir,name)));
fs.writeFileSync(path.join(dir,'sw.js'),sw.replace('BUILD_ID',cacheHash.digest('hex').slice(0,16)));
console.log((dir===iosWeb?'Meridian iOS · ':'Meridian Web · ')+path.join(dir,'index.html'));
