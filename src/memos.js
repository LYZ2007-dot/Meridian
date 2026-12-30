'use strict';
const DesktopMemos=(()=>{
  const root=$('#memoView'),M=MemoUtils,P=Planner;
  const memo=id=>data.memos.find(m=>m.id===id);
  const brief=(m,n=90)=>m.body.length>n?m.body.slice(0,n).replace(/[\uD800-\uDBFF]$/,'')+'…':m.body;
  const dateLabel=iso=>M.localDay(iso)+' '+new Date(iso).toTimeString().slice(0,5);
  const recent=new Map(),expanded=new Set(),closedTags=new Set();
  let query='',tag,day='',mode='active',year,limit=30,walk,composer,cache,tags=[],rows=[],mapOpen=true;
  let tagCache,displayed=[];
  let choices=[],cursor=0,composing=false,savedTop=0;
  function index(plan=data){
    if(cache?.plan===plan)return cache.promise;
    const it=M.buildIndex.steps(plan.memos);
    const job=cache={plan};
    return job.promise=new Promise(resolve=>{
      function step(){
        if(cache!==job||plan!==data)return resolve(null);
        const end=performance.now()+8;
        do{
          const res=it.next();
          if(res.done){resolve(res.value);return;}
        }while(performance.now()<end);
        requestAnimationFrame(step);
      }
      step();
    });
  }
  function reset(){
    recent.clear();expanded.clear();closedTags.clear();
    composer=walk=cache=tagCache=tag=year=undefined;
    displayed=[];
    rows=[];tags=[];choices=[];day=query='';limit=30;mode='active';
    root.replaceChildren();
  }
  function init(){
    root.innerHTML=`<section class="memo-rail">
      <h2>随心记</h2><input type="search" id="memoQuery" placeholder="搜索正文与批注" aria-label="搜索正文与批注" maxlength="300">
      <div class="mv-actions">${['全部','置顶','已归档'].map((s,i)=>`<button data-memo-mode="${['active','pinned','archived'][i]}">${s}</button>`).join('')}</div>
      <div id="memoStats"></div>
      <div class="mv-actions"><button data-memo-walk>随机漫步</button><select id="walkRange" aria-label="漫步范围"><option value="all">全部未归档</option><option value="tag">当前标签</option></select></div>
      <small>漫步不受搜索和日期限制</small>
      <h3>标签</h3><div id="memoTree"></div>
    </section><section class="memo-stream"><div class="memo-flow">
      <form id="memoComposer">
        <textarea rows="2" id="memoBody" placeholder="此刻，想记点什么？" aria-label="随心记正文"></textarea>
        <div id="memoSuggestions" role="listbox" hidden></div>
        <div class="mv-actions"><small data-memo-count># 标签 / 子标签</small><span class="grow"></span>
        <small>Ctrl / ⌘ + Enter</small><button class="mv-accent" data-memo-send>记录</button></div>
        <div data-mv-size></div>
      </form>
      <div id="memoFilters" class="mv-actions"></div><div id="memoCards"></div>
    </div></section>`;
    composer=$('#memoBody');
    composer.addEventListener('compositionstart',()=>{composing=true;hideSuggestions();});
    composer.addEventListener('compositionend',()=>{composing=false;suggestTags();});
    composer.oninput=()=>{
      composer.style.height='auto';
      composer.style.height=Math.min(280,composer.scrollHeight+2)+'px';
      $('[data-memo-count]').textContent=composer.value.length?composer.value.length+' / 20,000':'# 标签 / 子标签';
      suggestTags();
    };
    composer.onclick=suggestTags;
    composer.onblur=hideSuggestions;
    composer.onkeydown=e=>{
      if(composing||e.isComposing||e.keyCode===229)return;
      if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){
        e.preventDefault();$('#memoComposer').requestSubmit();return;
      }
      if(!choices.length)return;
      if(!candidate())return hideSuggestions();
      if(e.key==='Escape')hideSuggestions();
      if(e.key==='Enter'){e.preventDefault();acceptTag(cursor);}
      if(['ArrowDown','ArrowUp'].includes(e.key)){
        e.preventDefault();cursor=(cursor+(e.key==='ArrowDown'?1:-1)+choices.length)%choices.length;
        showSuggestions();
      }
    };
    $('#memoSuggestions').onpointerdown=e=>{if(e.target.closest('button'))e.preventDefault();};
    const create=()=>P.createMemo(data,{body:composer.value}).plan;
    const update=watchCapacity($('#memoComposer'),create);
    $('#memoComposer').onsubmit=async e=>{
      e.preventDefault();
      const submitted=composer.value;
      if(composing||!await mvSave(create,'已记录')||composer.value!==submitted)return;
      composer.value='';composer.oninput();update();composer.focus();
      if(mode!=='active'||tag||query||day||walk){
        toast('新记录在全部未归档中',true);
        const go=document.createElement('button');
        go.textContent='查看';go.onclick=()=>detail(data.memos.at(-1).id);
        $('#toast').append(go);
      }
    };
    bindSearch($('#memoQuery'),value=>{query=value;filter();});
  }
  function hideSuggestions(){choices=[];$('#memoSuggestions').hidden=true;}
  function candidate(){
    const prefix=composer.value.slice(0,composer.selectionStart);
    const match=/(?:^|[\s，。！？、；：,;!?(（\[【「『“‘])#([\p{L}\p{N}_/-]*)$/u.exec(prefix);
    // Same link boundaries as MemoUtils.parseTags, limited to the token at the caret.
    if(!match||/(?<![\w.+-])(?:[a-z][a-z0-9+.-]*:\/\/|www\.|[\w.+-]+@)[^\s，。！？、；：]+$/i.test(prefix))return null;
    return match;
  }
  function suggestTags(){
    const match=candidate();
    if(!match||composing||composer.selectionStart!==composer.selectionEnd)return hideSuggestions();
    choices=tags.filter(t=>t.path.startsWith(match[1].normalize('NFKC').toLowerCase())).slice(0,8);
    cursor=0;showSuggestions();
  }
  function showSuggestions(){
    const out=$('#memoSuggestions');
    out.hidden=!choices.length;
    out.innerHTML=choices.map((t,i)=>`<button type="button" data-memo-complete="${i}" role="option" aria-selected="${i===cursor}">#${esc(t.path)} · ${t.count}</button>`).join('');
    $('[aria-selected=true]',out)?.scrollIntoView({block:'nearest'});
  }
  function acceptTag(i){
    const match=candidate();
    if(match&&choices[i]){
      const pos=composer.selectionStart;
      const tail=tagTail(composer.value.slice(pos));
      composer.setRangeText(choices[i].path+' ',pos-match[1].length,pos+tail,'end');
      composer.focus();composer.dispatchEvent(new Event('input',{bubbles:true}));
    }
    hideSuggestions();
  }
  const tagTail=s=>s.match(/^[\p{L}\p{N}_/-]*/u)[0].length;
  function tree(nodes){
    return nodes.map(n=>{
      const name=esc(n.path),open=!closedTags.has(n.path);
      tags.push(n);
      const children=tree(n.children);
      return `<div class="memo-branch"><div>${children?`<button data-memo-fold="${name}" aria-expanded="${open}" aria-label="展开或折叠 ${name}">${open?'−':'+'}</button>`:''}
        <button data-memo-tag="${name}" aria-pressed="${n.path===tag}">#${esc(n.name)} <small>${n.count}</small></button></div>
        ${open?children:''}</div>`;
    }).join('');
  }
  function refreshStats(){
    if(!composer)return;
    const today=P.dateKey(),s=M.stats(rows,{today});
    const days=mapOpen?M.heatmap(rows,{today,year}).days:[];
    $('#memoStats').innerHTML=`<div class="memo-stats">记录 ${s.total} · 标签 ${s.tagCount}<br>连续 ${s.streak} 天 · 累计 ${s.recordDays} 天</div>
      <div class="mv-actions"><button data-memo-map aria-expanded="${mapOpen}">${mapOpen?'收起':'展开'}热力图</button>
      ${mapOpen?`<button data-memo-year>${year?'近 12 周':'全年'}</button>`:''}</div>
      ${mapOpen?`${year?`<div class="mv-actions"><button aria-label="上一年" data-memo-shift="-1" ${year<=1900?'disabled':''}>‹</button>${year} 年<button aria-label="下一年" data-memo-shift="1" ${year>=2199?'disabled':''}>›</button></div>`:''}
      <div class="memo-heat">${days.map((d,i)=>{
        const label=d.date+' · '+d.count+' 条';
        return `${i&&i%84===0?'</div><div class="memo-heat">':''}<button aria-label="${label}" title="${label}" data-memo-date="${d.date}" class="heat-${d.level}" aria-pressed="${day===d.date}" ${d.inRange&&d.date<=today?'':'disabled'}></button>`;
      }).join('')}</div>
      <div class="mv-actions">${heatLegend('0、1、2、4、7 条起')}<small>${year?'全年':'近 12 周'}</small></div>
      <div class="memo-date-controls"><button aria-label="前一天" data-memo-step="-1" ${day==='1900-01-01'?'disabled':''}>‹</button>
      <input type="date" aria-label="按日期查看" data-memo-picker min="1900-01-01" max="${today}" value="${day}">
      <button aria-label="后一天" data-memo-step="1" ${!day||day>=today?'disabled':''}>›</button></div>`:''}`;
    const picker=$('[data-memo-picker]');
    if(picker)picker.onchange=()=>{if(picker.validity.valid){day=picker.value;filter();}};
  }
  function render(){
    if(!composer)init();
    if(cache?.plan!==data)cache=null;
    const archived=mode==='archived'?'archived':'active';
    if(tagCache?.source!==data.memos||tagCache.archived!==archived){
      tagCache={source:data.memos,archived,nodes:M.tagTree(data.memos.filter(m=>m.archived===(mode==='archived')))};
    }
    if(!tagCache.drawn||tagCache.tag!==tag){
      tags=[];
      $('#memoTree').innerHTML=tree(tagCache.nodes)||'<small>用 # 添加第一个标签</small>';
      tagCache.drawn=true;tagCache.tag=tag;
    }
    for(const b of $$('[data-memo-mode]'))b.setAttribute('aria-pressed',b.dataset.memoMode===mode);
    $('#walkRange option[value=tag]').disabled=!tag;
    if(!tag)$('#walkRange').value='all';
    rows=M.filter(data.memos,{tag,query,archived,pinned:mode==='pinned'?true:undefined});
    refreshStats();cards();
  }
  function filter(){
    walk=null;limit=30;
    render();$('.memo-stream').scrollTop=0;
  }
  function wander(){
    const path=walk?walk.tag:$('#walkRange').value==='tag'?tag:undefined;
    if(!walk)savedTop=$('.memo-stream').scrollTop;
    const {ids,recentIds}=M.sample(data.memos,{tag:path,recentIds:recent.get(path)});
    recent.set(path,recentIds);
    walk={id:ids[0],tag:path};
    cards();$('.memo-stream').scrollTop=0;
  }
  function cards(){
    const all=walk?M.filter(data.memos,{tag:walk.tag}):day?M.filter(rows,{from:day,before:shift(day,1),archived:'all'}):rows;
    displayed=all;
    const list=walk?all.filter(m=>m.id===walk.id):all.slice(0,limit);
    $('#memoFilters').innerHTML=walk?
      `<b>随机漫步 · ${walk.tag?'#'+esc(walk.tag):'全部未归档'}</b><span class="grow"></span>
      ${all.length===1&&list.length?'<small>只有这一条</small>':all.length?'<button data-memo-next>再来一条</button>':''}<button data-memo-return>返回列表</button>`:
      `<small>${all.length} 条</small>${tag?`<button data-memo-tag="">#${esc(tag)} ×</button>`:''}
      ${day?`<button data-memo-date="">${day} · 清除日期</button>`:''}`;
    $('#memoCards').innerHTML=list.map(card).join('')||`<p class="memo-empty">${walk?'这里没有可漫步的记录':day?'这天没有符合条件的记录':tag||query||mode!=='active'?'没有符合条件的记录':'随手写一句，留给以后的自己。'}</p>`;
    if(!walk&&all.length>limit)$('#memoCards').insertAdjacentHTML('beforeend','<button data-memo-more>更多记录</button>');
  }
  function highlight(s){
    if(!query.trim()||walk)return esc(s);
    const rx=new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'ig');
    const hits=s.match(rx)||[];
    return s.split(rx).map(esc).reduce((out,part,i)=>out+(i?'<mark>'+esc(hits[i-1])+'</mark>':'')+part,'');
  }
  function card(m){
    const open=expanded.has(m.id);
    return `<article class="memo-card" data-memo-id="${m.id}">
      <div class="mv-actions"><time>${dateLabel(m.createdAt)} ${m.pinned?'· 置顶':''} ${m.archived?'· 已归档':''}</time><span class="grow"></span>
      <button aria-label="更多操作" aria-expanded="false" data-memo-menu>•••</button></div>
      <div class="mv-actions memo-menu" hidden>
        <button data-memo-pin>${m.pinned?'取消置顶':'置顶'}</button><button data-memo-archive>${m.archived?'恢复':'归档'}</button>
        <button data-memo-edit>编辑正文</button><button data-memo-todo>转待办</button>
        <button data-memo-goal>转本月计划</button><button data-memo-delete>删除</button>
      </div>
      <div class="mv-body">${highlight(open?m.body:brief(m,460))}</div>
      <div class="mv-actions">${m.body.length>460?`<button data-memo-expand aria-expanded="${open}">${open?'收起':'展开全文'}</button>`:''}
      ${m.tags.map(s=>`<button data-memo-tag="${esc(s)}">#${esc(s)}</button>`).join('')}</div>
      <div class="mv-actions memo-foot"><button data-memo-notes aria-expanded="false">批注 ${m.annotations.length}</button>
      <button data-memo-related aria-expanded="false">相关与引用</button><span class="grow"></span><button data-memo-insight>AI 洞察</button></div>
      <section hidden data-memo-panel></section></article>`;
  }
  function annotations(m){
    const notes=m.annotations.slice().sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||(a.id<b.id?-1:1));
    return notes.map(a=>`<div class="memo-note"><small>${dateLabel(a.createdAt)} · ${a.source==='user'?'手写':'AI · '+AiPrompts.presets.find(p=>p.id===a.perspective).label}</small>
      <div class="mv-body">${highlight(a.text)}</div></div>`).join('')+'<button data-memo-write>＋ 手写批注</button>';
  }
  function detail(id){
    const m=memo(id);
    if(!m)return;
    mvDialog('随心记 · '+dateLabel(m.createdAt),`<p class="mv-body">${esc(m.body)}</p>
      <div class="mv-actions"><button data-memo-detail-ai>AI 洞察</button></div>`).querySelector('button[data-memo-detail-ai]').onclick=()=>openInsight(id);
  }
  async function related(m,out){
    const plan=data;
    out.textContent='正在本机查找相关记录…';
    const idx=await index(plan);
    if(!idx||!out.isConnected||plan!==data||out.hidden||out.dataset.mode!=='related')return;
    const matches=M.related(idx,m.id);
    function row(other,reason='',add=false){
      const linked=m.refs.includes(other.id);
      return `<div class="memo-note"><small>${esc(reason)}</small>
        <button data-memo-detail="${other.id}">${other.archived?'已归档 · 查看':esc(brief(other))}</button>
        ${linked?`<button data-memo-unref="${other.id}">解除引用</button>`:add?`<button data-memo-ref="${other.id}" ${m.refs.length>=32?'disabled':''}>添加引用</button>`:''}</div>`;
    }
    out.innerHTML=`<h4>本机相关</h4>${matches.map(r=>row(memo(r.memoId),r.reason,true)).join('')||'<small>还没有相似记录</small>'}
      <h4>引用 · ${m.refs.length} / 32</h4>${m.refs.map(id=>row(memo(id))).join('')}
      ${data.memos.filter(o=>o.refs.includes(m.id)).map(o=>row(o,'引用了本条',true)).join('')}
      <input type="search" aria-label="查找引用" maxlength="300" placeholder="按关键词添加引用"><div data-memo-found></div>`;
    const input=$('input',out);
    input.oninput=()=>{
      $('[data-memo-found]',out).innerHTML=input.value.trim()?M.filter(data.memos,{query:input.value})
        .filter(o=>o.id!==m.id&&!m.refs.includes(o.id)).slice(0,12).map(o=>row(o,'',true)).join(''):'';
    };
  }
  function edit(m,note){
    const box=mvDialog(note?'手写批注':'编辑随心记',`<form class="mv-form">
      <textarea rows="8" aria-label="${note?'手写批注':'编辑正文'}" required autofocus></textarea>
      <div data-mv-size></div><button class="mv-accent" data-memo-save>保存</button></form>`);
    const input=$('textarea',box);
    if(!note)input.value=m.body;
    const project=()=>note?P.addMemoAnnotation(data,m.id,{text:input.value,source:'user'}).plan:P.updateMemo(data,m.id,{body:input.value}).plan;
    watchCapacity(box,project);
    $('form',box).onsubmit=async e=>{
      e.preventDefault();
      if(!await mvSave(project,note?'已追加手写批注':'已保存'))return;
      box.close();
      const el=$('[data-memo-id="'+m.id+'"]');
      if(note&&el)$('[data-memo-notes]',el).click();
      el?.scrollIntoView({block:'nearest'});
    };
  }
  function openInsight(id,month){return DesktopAI.open(id,month);}
  root.onclick=async e=>{
    const b=e.target.closest('button');
    if(!b||b.disabled||e.detail>1)return;
    const d=b.dataset,article=b.closest('[data-memo-id]'),id=article?.dataset.memoId,m=memo(id);
    if(d.memoComplete!=null)return acceptTag(+d.memoComplete);
    if(d.memoMode){mode=d.memoMode;return filter();}
    if(d.memoTag!=null){tag=d.memoTag||undefined;return filter();}
    if(d.memoFold){closedTags.has(d.memoFold)?closedTags.delete(d.memoFold):closedTags.add(d.memoFold);tagCache.drawn=false;return render();}
    if(d.memoStep){day=shift(day||dateKey(),+d.memoStep);return filter();}
    if(d.memoDate!=null){day=day===d.memoDate?'':d.memoDate;return filter();}
    if(d.memoMap!=null){mapOpen=!mapOpen;return refreshStats();}
    if(d.memoYear!=null){year=year?undefined:+dateKey().slice(0,4);return refreshStats();}
    if(d.memoShift){year+=+d.memoShift;return refreshStats();}
    if(d.memoMore!=null){
      b.insertAdjacentHTML('beforebegin',displayed.slice(limit,limit+30).map(card).join(''));
      limit+=30;
      if(limit>=displayed.length)b.remove();
      return;
    }
    if(d.memoWalk!=null||d.memoNext!=null)return wander();
    if(d.memoReturn!=null){walk=null;cards();$('.memo-stream').scrollTop=savedTop;return;}
    if(!m)return;
    const update=patch=>mvSave(()=>P.updateMemo(data,id,patch).plan,'已更新随心记');
    if(d.memoMenu!=null){
      const menu=$('.memo-menu',article);
      menu.hidden=!menu.hidden;b.setAttribute('aria-expanded',!menu.hidden);
    }else if(d.memoExpand!=null){
      const open=!expanded.has(id);
      open?expanded.add(id):expanded.delete(id);
      $('.mv-body',article).innerHTML=highlight(open?m.body:brief(m,460));
      b.setAttribute('aria-expanded',open);b.textContent=open?'收起':'展开全文';
    }else if(d.memoPin!=null)update({pinned:!m.pinned});
    else if(d.memoArchive!=null)update({archived:!m.archived});
    else if(d.memoEdit!=null||d.memoWrite!=null)edit(m,d.memoWrite!=null);
    else if(d.memoTodo!=null)convertRecord({memoId:id},null);
    else if(d.memoGoal!=null)convertRecord({memoId:id},null,columnDate().slice(0,7));
    else if(d.memoInsight!=null)openInsight(id);
    else if(d.memoDetail)detail(d.memoDetail);
    else if(d.memoRef||d.memoUnref){
      if(await update({refs:d.memoRef?[...m.refs,d.memoRef]:m.refs.filter(r=>r!==d.memoUnref)}))
        $('[data-memo-id="'+id+'"] [data-memo-related]')?.click();
    }else if(d.memoDelete!=null){
      const count=data.memos.filter(o=>o.refs.includes(id)).length,base=lastSaved;
      confirmAction('删除这条随心记？',`${dateLabel(m.createdAt)}「${brief(m)}」将删除 ${m.annotations.length} 条批注，解除 ${count} 条入链。已生成的事项与月计划会保留。`,'删除',()=>{
        if(viewCurrent(base))mvSave(()=>P.removeMemo(data,id),'已删除随心记');
      });
    }else if(d.memoNotes!=null||d.memoRelated!=null){
      const out=$('[data-memo-panel]',article);
      out.hidden=b.getAttribute('aria-expanded')==='true';
      for(const el of $$('.memo-foot [aria-expanded]',article))el.setAttribute('aria-expanded',el===b&&!out.hidden);
      if(!out.hidden){
        out.dataset.mode=d.memoNotes!=null?'notes':'related';
        if(d.memoNotes!=null)out.innerHTML=annotations(m);
        else related(m,out);
      }
    }
  };
  return {render,index,openInsight,refreshStats,reset,hasDraft:()=>!!composer?.value};
})();
