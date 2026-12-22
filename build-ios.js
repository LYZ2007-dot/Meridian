'use strict';
// The Xcode target bundles Web as a folder. Rebuild on any OS with plain Node.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dir = path.join(__dirname,'ios/Zhaomu/Web');
const read = name => fs.readFileSync(path.join(__dirname,name),'utf8');
const join = names => names.map(read).join('\n');
const css = join(['mobile/app.css','mobile/agenda.css','mobile/lists.css','mobile/editor.css']);
const js = join(['src/icons.js','src/academic-weeks.js','src/model.js','src/festivals.js','mobile/core.js','mobile/agenda.js','mobile/lists.js',
  'mobile/settings.js','mobile/editor.js','mobile/app.js']);
const html = read('mobile/index.html')
  .replace('/*STYLES*/',()=>css)
  .replace('/*SCRIPTS*/',()=>js)
  .replace('</html>',()=> '\n<!--\n'+read('src/LICENSE-lucide.txt').replaceAll('--','==')+'\n-->\n</html>');
fs.mkdirSync(dir,{recursive:true});
fs.writeFileSync(path.join(dir,'index.html'),html);
fs.writeFileSync(path.join(dir,'manifest.webmanifest'),read('mobile/manifest.webmanifest'));
const sw=read('mobile/sw.js');
const version=crypto.createHash('sha256').update(sw);
for(const name of ['index.html','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png'])
  version.update(fs.readFileSync(path.join(dir,name)));
fs.writeFileSync(path.join(dir,'sw.js'),sw.replace('BUILD_ID',version.digest('hex').slice(0,16)));
console.log('Meridian iOS · '+path.join(dir,'index.html'));
