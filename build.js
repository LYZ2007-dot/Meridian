'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {version}=require('./mcp/package.json');
const read=name=>fs.readFileSync(path.join(__dirname,'src',name),'utf8');
const icon64=id=>fs.readFileSync(path.join(__dirname,'src','icons',id+'-128.jpg')).toString('base64');
const injectIcons=text=>['sundial','sunbeam','linen','washi'].reduce(
  (acc,id)=>acc.replaceAll('APP_ICON_'+id.toUpperCase()+'_64',icon64(id)),text
);
const css=['layout.css','dialogs.css','themes.css','sessions.css','month.css','memos.css'].map(read).join('\n')
  .replace('PAPER_RULE64',Buffer.from(read('paper-rule.svg')).toString('base64'));
const js=['icons.js','app-icons.js','academic-weeks.js','memo-utils.js','model.js','festivals.js','month-utils.js','ai-prompts.js','desktop-sync.js','cloud-sync.js','list-ui.js','app.js','dialogs.js','settings.js','sessions.js','groups.js','ai.js','month.js','memos.js','interactions.js'].map(read).join('\n');
const html=injectIcons(read('template.html').replace('/*APP_STYLE*/',()=>css)
  .replace('/*APP_SCRIPT*/',()=>js)
  .replace('<!--APP_VERSION-->',()=>`<meta name="meridian-version" content="${version}">`)
  .replace('</html>',()=>'\n<!--\n'+read('LICENSE-lucide.txt').replaceAll('--','==')+'\n-->\n</html>'));
fs.writeFileSync(path.join(__dirname,'Meridian.html'),html);
console.log('Standalone planner built.');
