'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {version}=require('./mcp/package.json');
const read=name=>fs.readFileSync(path.join(__dirname,'src',name),'utf8');
const css=['layout.css','dialogs.css','themes.css','sessions.css'].map(read).join('\n')
  .replace('PAPER_RULE64',Buffer.from(read('paper-rule.svg')).toString('base64'));
const js=['icons.js','academic-weeks.js','model.js','festivals.js','desktop-sync.js','cloud-sync.js','app.js','dialogs.js','settings.js','sessions.js','groups.js','interactions.js'].map(read).join('\n');
const html=read('template.html').replace('/*APP_STYLE*/',()=>css)
  .replace('/*APP_SCRIPT*/',()=>js)
  .replace('<!--APP_VERSION-->',()=>`<meta name="meridian-version" content="${version}">`)
  .replaceAll('LOGO64',Buffer.from(read('logo.svg')).toString('base64'))
  .replace('</html>',()=>'\n<!--\n'+read('LICENSE-lucide.txt').replaceAll('--','==')+'\n-->\n</html>');
fs.writeFileSync(path.join(__dirname,'Meridian.html'),html);
console.log('Standalone planner built.');
