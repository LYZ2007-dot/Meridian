'use strict';
((M,P,U)=>{
  const {$,esc,icon,state:S,dateTime}=M;
  const root=document.createElement('section');
  root.id='mvMemos';
  const find=id=>M.data.memos.find(m=>m.id===id);
  const today=()=>P.dateKey();
  const recent=new Map(),expanded=new Set();
  let compose,search,composing=false,posted=false,edited=false,indexJob,rendered;
  let candidates,sizeSource,filtered=[];
  let tag,date,archived='active',pinned,year,limit=30,walk,returnY=0,results=[],tree=[],suggestions=[],selected=0;
  function invalidateMemoIndex(){indexJob=null;}
  function memoIndex(){
    if(indexJob?.source===M.data.memos)return indexJob.ready;
    const source=M.data.memos,job=indexJob={source};
    const steps=U.buildIndex.steps(source);
    return job.ready=new Promise(resolve=>{
      function advance(){
        if(indexJob!==job)return resolve(null);
        const start=performance.now();
        do{
          const step=steps.next();
          if(step.done)return resolve(step.value);
        }while(performance.now()-start<8);
        requestAnimationFrame(advance);
      }
      advance();
    });
  }
  function hasViewDraft(){return !!(compose?.value||composing||posted||edited||M.aiDraft?.());}
  function discardViewEdit(){
    return !edited||M.confirm('放弃这次编辑？','尚未保存的内容会丢失。','放弃');
  }
  $('#sheetBody').addEventListener('input',e=>{if(e.target.closest('[data-view-editor]'))edited=true;});
  function disposeView({stale=false}={}){
    M.ai.dispose();invalidateMemoIndex();recent.clear();expanded.clear();
    // A stale tab still belongs to its original profile. Leave its unsaved
    // text selectable for recovery, but never let it submit to the new one.
    if(stale&&compose?.value){
      compose.readOnly=true;
      M.toast('档案已切换。请先复制未保存的速记，再刷新页面。');
    }else if(compose)compose.value='';
    if(search)search.value='';
    rendered=walk=tag=date=year=pinned=candidates=sizeSource=undefined;
    filtered=[];
    archived='active';tree=[];results=[];limit=30;
    if(!MobileProfiles.current()&&compose){
      suggestions=[];
      for(const section of root.querySelectorAll('#memoFeed,#memoWalk,#memoFilters,#memoSuggestions'))section.replaceChildren();
      root.querySelector('#memoBrowse').hidden=false;
    }
  }
  function flatten(nodes){return nodes.flatMap(n=>[n,...flatten(n.children)]);}
  const tagButton=n=>`<button type="button" data-memo-tag="${esc(n.path)}" aria-pressed="${tag===n.path}">#${esc(n.path)}${n.count?' · '+n.count:''}</button>`;
  function tags(){
    const branch=node=>node.children.length?`<details open><summary>${esc(node.name)} · ${node.count}</summary>
      ${tagButton(node)}<div>${node.children.map(branch).join('')}</div></details>`:tagButton(node);
    M.sheet({title:'全部标签',action:'',html:`<div class="mv-form mv-tree"><button type="button" data-memo-tag="">全部标签</button>${tree.map(branch).join('')||'<p>在速记中输入 #学习/读书 添加标签。</p>'}</div>`});
    $('.mv-tree').onclick=e=>{
      const b=e.target.closest('[data-memo-tag]');
      if(b){M.close();setTag(b.dataset.memoTag);}
    };
  }
  function setTag(value){tag=value||undefined;walk=null;refresh(true);}
  function heat(items){
    const {days}=U.heatmap(items,{today:today(),...(year?{year}:{weeks:12})});
    const grids=[];
    for(let i=0;i<days.length;i+=98){
      const slice=days.slice(i,i+98);
      const day=slice.find(d=>d.inRange);
      grids.push(`${year?'<small>'+day.date+' 起</small>':''}<div class="mv-heat" style="--weeks:${slice.length/7}">${slice.map(d=>
        `<button data-memo-date="${d.date}" aria-label="${d.date} · ${d.count} 条" title="${d.date} · ${d.count} 条"
          data-level="${d.level}" aria-pressed="${date===d.date}" ${d.inRange&&d.date<=today()?'':'disabled'}></button>`).join('')}</div>`);
    }
    const day=date||today();
    return `<div class="mv-row"><button data-memo-year="0" aria-pressed="${!year}">近 12 周</button>
      <button data-memo-year="${today().slice(0,4)}" aria-pressed="${!!year}">全年</button>
      ${year?`<button aria-label="上一年" data-memo-year="${year-1}" ${year<=1900?'disabled':''}>‹</button>${year}
      <button aria-label="下一年" data-memo-year="${year+1}" ${year>=+today().slice(0,4)?'disabled':''}>›</button>`:''}</div>
      ${grids.join('')}<div class="mv-legend">${['0','1','2–3','4–6','7+ 条'].map((s,i)=>`<span><i data-level="${i}"></i>${s}</span>`).join('')}</div>
      <div class="mv-line"><button data-memo-date="${P.shift(day,-1)}" aria-label="前一天" ${day==='1900-01-01'?'disabled':''}>${icon('ChevronLeft')}</button>
      <label class="mv-date-label">按日期<input id="memoDate" type="date" aria-label="按日期筛选" value="${date||''}" min="1900-01-01" max="${today()}"></label>
      <button data-memo-date="${P.shift(day,1)}" aria-label="后一天" ${day>=today()?'disabled':''}>${icon('ChevronRight')}</button></div>`;
  }
  function highlight(text){
    const q=search.value.trim();
    if(!q)return esc(text);
    const start=text.toLowerCase().indexOf(q.toLowerCase());
    if(start<0)return esc(text);
    return esc(text.slice(0,start))+'<mark>'+esc(text.slice(start,start+q.length))+'</mark>'+esc(text.slice(start+q.length));
  }
  const brief=m=>m.body.slice(0,260).split('\n').slice(0,6).join('\n')+'…';
  function card(m){
    const open=walk||expanded.has(m.id),long=m.body.length>260||m.body.split('\n').length>6;
    const short=!open&&long;
    const noteMatch=search.value.trim()&&m.annotations.find(a=>a.text.normalize('NFKC').toLowerCase().includes(search.value.trim().normalize('NFKC').toLowerCase()));
    return `<article class="mv-box mv-card" data-memo-id="${m.id}">
      <div class="mv-line"><small>${dateTime(m.createdAt)}${m.pinned?' · 置顶':''}${m.archived?' · 已归档':''}</small>
      <button data-memo-menu aria-label="更多操作">•••</button></div>
      <div class="mv-text">${highlight(short?brief(m):m.body)}</div>
      ${noteMatch?`<small>批注含「${esc(search.value.trim())}」</small>`:''}
      ${long&&!walk?`<button data-memo-expand aria-expanded="${!!open}">${open?'收起':'展开全文'}</button>`:''}
      <div class="mv-tags">${m.tags.map(path=>tagButton({path})).join('')}</div>
      <div class="mv-row mv-actions"><button data-memo-notes>批注 ${m.annotations.length}</button>
      <button data-memo-related>相关</button><button data-memo-ai>AI 洞察</button></div></article>`;
  }
  function show(){
    const list=walk?[find(walk.id)].filter(m=>m&&!m.archived):results.slice(0,limit);
    $('#memoFeed').innerHTML=list.map(card).join('')+(list.length?'':`<p class="mv-empty">${walk?'这里还没有可漫步的记录':date?'这一天没有符合条件的记录':'还没有符合条件的随心记'}</p>`)+
      (!walk&&results.length>limit?`<button data-memo-more>更多 · 还剩 ${results.length-limit} 条</button>`:'');
  }
  function refresh(reset=false){
    if(!root.isConnected||!MobileProfiles.current()){rendered=null;return;}
    rendered=M.data;
    if(reset)limit=30;
    $('[data-memo-walk]').hidden=!!walk;
    $('#memoBrowse').hidden=!!walk;
    $('#memoWalk').hidden=!walk;
    if(walk){
      const candidates=U.filter(M.data.memos,{tag:walk.tag}),count=candidates.length;
      if(!candidates.some(m=>m.id===walk.id))drawWalk(walk.tag);
      $('#memoWalk').innerHTML=`<div class="mv-line"><h2>随机漫步</h2><button data-memo-exit>退出漫步</button></div>
        <p class="mv-sub">范围不受搜索和日期影响。${count===1?'这里只有一条记录。':''}</p>
        <div class="mv-row"><button data-memo-scope="" aria-pressed="${!walk.tag}">全部未归档</button>
        ${tag?`<button data-memo-scope="${esc(tag)}" aria-pressed="${!!walk.tag}">当前标签 #${esc(tag)}</button>`:''}
        <button class="mv-primary" data-memo-next ${count<2?'disabled':''}>再来一条</button></div>`;
      show();return;
    }
    if(candidates?.source!==M.data.memos||candidates.archived!==archived){
      const all=U.filter(M.data.memos,{archived});
      tree=U.tagTree(all);
      candidates={source:M.data.memos,archived,all,tags:flatten(tree)};
    }
    filtered=U.filter(candidates.all,{archived,tag,pinned,query:search.value});
    const stats=U.stats(filtered,{today:today()});
    results=date?filtered.filter(m=>U.localDay(m.createdAt)===date):filtered;
    $('#memoFilters').innerHTML=`<div class="mv-row">
      <button data-memo-active aria-pressed="${archived==='active'&&!pinned}">未归档</button>
      <button data-memo-pin aria-pressed="${!!pinned}">置顶</button>
      <button data-memo-archive aria-pressed="${archived==='archived'}">已归档</button>
      <button data-memo-tree>全部标签</button></div>
      <div class="mv-tags">${tag?`<button data-memo-tag="" aria-pressed="true">#${esc(tag)} ×</button>`:tree.slice(0,3).map(tagButton).join('')}</div>`;
    $('#memoStats').textContent=`${stats.total} 条 · 连续 ${stats.streak} 天 · 累计 ${stats.recordDays} 天 · ${stats.tagCount} 个标签`;
    drawHeat();
    $('#memoDay').innerHTML=date?`${date} · ${results.length} 条 <button data-memo-date="">清除日期</button>`:'';
    if(sizeSource!==M.data){
      sizeSource=M.data;
      $('#memoSize').innerHTML=M.capacity();
    }
    show();
  }
  function drawHeat(){
    if(!root.isConnected||!$('#memoOverview').open)return;
    $('#memoHeat').innerHTML=heat(filtered);
    $('#memoDate').onchange=e=>{const d=e.target.value;if(!d||P.validDate(d)&&d<=today()){date=d;refresh(true);}};
  }
  function drawWalk(scope){
    const {ids,recentIds}=U.sample(M.data.memos,{tag:scope,recentIds:recent.get(scope)});
    recent.set(scope,recentIds);
    walk={tag:scope,id:ids[0]};
  }
  function wander(scope){
    if(!MobileProfiles.current())return;
    if(!walk)returnY=$('#view').scrollTop;
    drawWalk(scope);refresh();$('#view').scrollTop=0;
  }
  function exit(){
    walk=null;refresh();$('#view').scrollTop=returnY;
  }
  function tagAtCursor(){
    if(composing||compose.selectionStart!==compose.selectionEnd)return;
    const before=compose.value.slice(0,compose.selectionStart);
    const match=before.match(/(?:^|[\s，。！？、；：,;!?(（\[【「『“‘])#([\p{L}\p{N}_/-]*)$/u);
    if(!match)return;
    const q=match[1].normalize('NFKC').toLowerCase();
    const start=before.length-match[1].length-1;
    const end=before.length+compose.value.slice(before.length).match(/^[\p{L}\p{N}_/-]*/u)[0].length;
    return {start,end,q};
  }
  function dismissSuggestions(){
    suggestions=[];selected=0;$('#memoSuggestions').replaceChildren();
  }
  function suggest(){
    dismissSuggestions();
    const cursor=tagAtCursor();
    if(!cursor)return;
    const {start,end,q}=cursor;
    suggestions=(candidates?.tags||[]).filter(n=>n.path.startsWith(q)).slice(0,8).map(n=>({...n,start,end}));
    $('#memoSuggestions').innerHTML=suggestions.map((n,i)=>`<button data-memo-option="${i}" aria-pressed="${!i}">#${esc(n.path)} · ${n.count}</button>`).join('');
  }
  function accept(i){
    const entry=suggestions[i],cursor=tagAtCursor();
    if(!entry||!cursor||cursor.start!==entry.start||cursor.end!==entry.end||
       !entry.path.startsWith(cursor.q))return dismissSuggestions();
    compose.setRangeText('#'+entry.path+' ',entry.start,entry.end,'end');compose.focus();resize();
  }
  function resize(){
    compose.style.height='auto';compose.style.height=compose.scrollHeight+2+'px';
    $('#memoLength').textContent=compose.value.length>=16000?compose.value.length+' / 20000':'';
    suggest();
    if(!compose.value)M.sync?.settle();
    M.estimate($('#memoSize'),()=>P.createMemo(M.data,{body:compose.value}).plan);
  }
  async function post(){
    if(composing||posted||M.busy)return;
    if(!MobileProfiles.current())return M.toast('请先复制未保存的速记，再刷新页面。');
    const body=compose.value;
    posted=true;
    try{
      const {plan,memo}=P.createMemo(M.data,{body});
      if(!await M.change(plan,'已记录'))return;
      if(compose.value===body){compose.value='';resize();}
      compose.focus({preventScroll:true});
      $('#memoNew').hidden=results.slice(0,limit).some(m=>m.id===memo.id);
    }catch(error){M.toast(error.message);}
    finally{posted=false;M.sync?.settle();}
  }
  function setup(){
    root.innerHTML=`<div id="memoBrowse">
      <div class="mv-box mv-compose"><textarea id="memoComposer" rows="2" aria-label="随手记下" placeholder="此刻想记下什么？  #标签"></textarea>
        <div id="memoSuggestions"></div>
        <div class="mv-line"><div><small id="memoLength"></small><div id="memoSize"></div></div><button class="mv-primary" data-memo-post>记录</button></div>
      </div>
      <button id="memoNew" hidden>新记录在未归档中，清除筛选查看</button>
      <details open id="memoOverview"><summary id="memoStats"></summary><div id="memoHeat"></div></details>
      <div id="memoDay"></div>
      <input type="search" id="memoQuery" maxlength="300" aria-label="搜索正文或批注" placeholder="搜索正文或批注">
      <div id="memoFilters"></div>
    </div><div id="memoWalk" hidden></div><div id="memoFeed"></div>`;
    compose=$('#memoComposer');search=$('#memoQuery');
    compose.oninput=resize;
    compose.onclick=suggest;
    compose.addEventListener('compositionstart',()=>{composing=true;suggest();});
    compose.addEventListener('compositionend',()=>{composing=false;resize();});
    compose.onkeydown=e=>{
      if(composing||e.isComposing||e.keyCode===229)return;
      if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();if(!e.repeat)post();return;}
      if(!suggestions.length)return;
      if(e.key==='Enter'){e.preventDefault();accept(selected);}
      if(e.key==='Escape')dismissSuggestions();
      if(['ArrowDown','ArrowUp'].includes(e.key)){
        e.preventDefault();selected=(selected+(e.key==='ArrowDown'?1:-1)+suggestions.length)%suggestions.length;
        Array.from($('#memoSuggestions').children).forEach((b,i)=>b.setAttribute('aria-pressed',i===selected));
      }
    };
    $('#memoOverview').ontoggle=drawHeat;
    bindSearch(search,()=>refresh(true));
    root.onclick=actions;
  }
  function render(){
    $('#tools').innerHTML='<button data-memo-walk>随机漫步</button>';
    $('[data-memo-walk]').hidden=!!walk;
    $('[data-memo-walk]').onclick=()=>wander(undefined);
    $('#top').replaceChildren();
    if(!root.isConnected)$('#view').replaceChildren(root);
    if(!compose)setup();
    if(rendered!==M.data)refresh();
  }
  function focusMemoComposer(){
    if(walk)exit();
    $('#view').scrollTop=0;compose.focus();resize();
  }
  function actions(e){
    const b=e.target.closest('button');
    if(!b||b.disabled||M.busy)return;
    const d=b.dataset;
    if('memoOption' in d)return accept(+d.memoOption);
    if('memoPost' in d)return post();
    if('memoTree' in d)return tags();
    if('memoTag' in d)return setTag(d.memoTag);
    if('memoMore' in d){
      b.insertAdjacentHTML('beforebegin',results.slice(limit,limit+30).map(card).join(''));
      limit+=30;
      if(limit>=results.length)b.remove();
      else b.textContent='更多 · 还剩 '+(results.length-limit)+' 条';
      return;
    }
    if('memoScope' in d)return wander(d.memoScope||undefined);
    if('memoNext' in d)return wander(walk.tag);
    if('memoExit' in d)return exit();
    if('memoActive' in d){archived='active';pinned=undefined;}
    if('memoPin' in d)pinned=pinned?undefined:true;
    if('memoArchive' in d)archived=archived==='archived'?'active':'archived';
    if('memoDate' in d)date=d.memoDate===date?'':d.memoDate;
    if('memoYear' in d)year=+d.memoYear||undefined;
    if(b.id==='memoNew'){
      tag=pinned=date=undefined;archived='active';search.value='';b.hidden=true;
    }
    const m=find(b.closest('[data-memo-id]')?.dataset.memoId);
    if(!m)return refresh(true);
    if('memoExpand' in d){
      const open=!expanded.has(m.id);
      open?expanded.add(m.id):expanded.delete(m.id);
      b.closest('[data-memo-id]').querySelector('.mv-text').innerHTML=highlight(open?m.body:brief(m));
      b.setAttribute('aria-expanded',open);b.textContent=open?'收起':'展开全文';
    }
    if('memoMenu' in d)menu(m);
    if('memoNotes' in d)notes(m);
    if('memoRelated' in d)related(m);
    if('memoAi' in d)M.openInsight(m.id);
  }
  function menu(m){
    const button=(key,text)=>`<button type="button" data-memo-act="${key}">${text}</button>`;
    M.sheet({title:'随心记',action:'',html:`<div class="mv-form mv-options">
      <p class="mv-text">${esc(m.body.slice(0,160))}</p>
      ${button('pinned',m.pinned?'取消置顶':'置顶')}${button('archived',m.archived?'恢复到未归档':'归档')}
      ${button('edit','编辑正文')}${button('task','转待办')}${button('goal','转本月计划')}
      <p>转化会保留原记录，首行用作标题，完整正文放入说明。</p>
      ${button('delete','删除随心记')}</div>`});
    $('.mv-options').onclick=async e=>{
      const action=e.target.dataset.memoAct;
      if(!action||M.busy||find(m.id)!==m)return;
      if(action==='edit')return edit(m);
      if(action==='task'||action==='goal')return M.convert({memoId:m.id},null,true,action==='goal');
      if(action==='delete'){
        const links=M.data.memos.filter(x=>x.refs.includes(m.id)).length;
        const text=`${dateTime(m.createdAt)} 「${m.body.trim().slice(0,160)}」将删除 ${m.annotations.length} 条批注，解除 ${links} 条入链。已生成的事项和月计划会保留。`;
        if(await M.confirm('删除随心记？',text,'删除')&&find(m.id)===m&&await M.change(P.removeMemo(M.data,m.id),'已删除随心记'))M.close();
      }else if(await M.change(P.updateMemo(M.data,m.id,{[action]:!m[action]}).plan,'已更新随心记'))M.close();
    };
  }
  function edit(m){
    const build=()=>P.updateMemo(M.data,m.id,{body:$('#memoEdit').value}).plan;
    M.sheet({title:'编辑正文',onCancel:M.discardViewEdit,html:`<div class="mv-form" data-view-editor>
      <textarea id="memoEdit" rows="10" aria-label="随心记正文"></textarea><div id="memoEditSize">${M.capacity()}</div></div>`,
      onSubmit:async()=>{
        try{if(await M.change(build(),'已保存随心记')){
          M.close();$('[data-memo-id="'+m.id+'"]')?.scrollIntoView({block:'nearest'});
        }}catch(e){M.toast(e.message);}
      }});
    $('#memoEdit').value=m.body;$('#memoEdit').focus();
    $('#memoEdit').oninput=()=>M.estimate($('#memoEditSize'),build);
  }
  function notes(m){
    const build=()=>P.addMemoAnnotation(M.data,m.id,{text:$('#memoNote').value,source:'user'}).plan;
    M.sheet({title:'批注 · '+m.annotations.length,action:'追加',onCancel:M.discardViewEdit,html:`<div class="mv-form" data-view-editor>
      <p class="mv-text">${esc(m.body.slice(0,160))}</p>
      ${m.annotations.slice().sort((x,y)=>x.createdAt.localeCompare(y.createdAt)||(x.id<y.id?-1:1)).map(a=>`<div class="mv-note">
        <p>${dateTime(a.createdAt)} · ${a.source==='user'?'手写':'AI · '+AiPrompts.presets.find(p=>p.id===a.perspective).label}</p>
        <div class="mv-text">${highlight(a.text)}</div></div>`).join('')}
      <label>追加手写批注<textarea id="memoNote" required rows="4"></textarea></label><div id="memoNoteSize">${M.capacity()}</div></div>`,
      onSubmit:async()=>{
        try{if(await M.change(build(),'已追加批注'))M.close();}catch(error){M.toast(error.message);}
      }});
    $('#memoNote').oninput=()=>M.estimate($('#memoNoteSize'),build);
  }
  function related(m,query='',offset=0,target){
    const key=m.id;
    M.sheet({title:'相关与引用',action:'',html:`<div class="mv-form" id="memoLinks">
      <h3>本地相关</h3><div id="memoMatches" role="status">正在本机查找…</div>
      <h3>已引用 · ${m.refs.length} / 32</h3><div id="memoRefs"></div>
      <label>添加引用<input type="search" id="memoFind" maxlength="300" placeholder="搜索其他随心记" value="${esc(query)}"></label>
      <div id="memoChoices"></div></div>`});
    const box=$('#memoLinks'),input=$('#memoFind');
    const row=(x,reason='',remove=false)=>`<div class="mv-reference">
      <p>${esc(reason)}</p><button type="button" data-memo-read="${x.id}">${x.archived?'已归档 · 查看原卡':esc(x.body.slice(0,80))}</button>
      <button type="button" data-memo-ref="${x.id}" ${!remove&&(m.refs.includes(x.id)||m.refs.length>=32)?'disabled':''}>${remove?'解除引用':'添加引用'}</button></div>`;
    $('#memoRefs').innerHTML=m.refs.map(id=>row(find(id),'',true)).join('');
    function choices(){
      $('#memoChoices').innerHTML=U.filter(M.data.memos,{query:input.value}).filter(x=>x!==m).slice(0,15).map(x=>row(x)).join('');
    }
    input.oninput=choices;choices();
    M.memoIndex().then(index=>{
      if(!index||!box.isConnected)return;
      $('#memoMatches').innerHTML=U.related(index,key).map(x=>row(find(x.memoId),x.reason)).join('')||'<p>还没有相似记录。</p>';
      $('#sheetBody').scrollTop=offset;
      if(target)box.querySelector('[data-memo-read="'+target+'"]')?.focus({preventScroll:true});
    });
    box.onclick=async e=>{
      const {memoRead:id,memoRef:ref}=e.target.dataset;
      const scroll=$('#sheetBody').scrollTop;
      if(id){
        const x=find(id);
        M.sheet({title:'随心记详情',action:'',html:`<div class="mv-form"><p>${dateTime(x.createdAt)}</p><div class="mv-text">${esc(x.body)}</div></div>`,
          onCancel:()=>{related(m,input.value,scroll,id);return false;}});
        $('#sheetCancel').textContent='返回';
      }else if(ref&&!M.busy){
        const refs=m.refs.includes(ref)?m.refs.filter(x=>x!==ref):[...m.refs,ref];
        try{
          if(await M.change(P.updateMemo(M.data,key,{refs}).plan)&&box.isConnected)related(find(key),input.value,scroll);
        }catch(error){M.toast(error.message);}
      }
    };
  }
  Object.assign(M,{memos:render,focusMemoComposer,hasViewDraft,discardViewEdit,disposeView,
    refreshMemos:refresh,memoIndex,invalidateMemoIndex,resetViewEditor:()=>edited=false});
})(Mobile,Planner,MemoUtils);
