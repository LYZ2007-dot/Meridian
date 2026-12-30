'use strict';
const DesktopAI=(()=>{
  const pending=new Map();
  let sequence=0,network=0,dirty=false,disposed=false;
  const errors={
    not_configured:'可复制提示词，在常用 AI 中使用',unsupported:'可复制提示词，在常用 AI 中使用',
    invalid_config:'请检查接口地址、模型或选中的内容',invalid_request:'请检查接口地址、模型或选中的内容',
    key_unavailable:'无法读取本机配置，请重新设置或清除',storage:'无法读取本机配置，请重新设置或清除',
    unauthorized:'接口拒绝授权，请核对密钥和模型权限',forbidden:'接口拒绝授权，请核对密钥和模型权限',
    rate_limited:'接口请求太频繁，请稍后手动重试',
    redirect:'接口发生跳转或请求失败，请核对最终地址',http_error:'接口发生跳转或请求失败，请核对最终地址',
    network:'连接失败，请检查网络。浏览器也可能受跨域或本地网络权限限制',
    timeout:'请求已超时',too_large:'回复过大',invalid_response:'回复格式不受支持',
    busy:'已有请求进行中',cancelled:'已取消',stale:'页面或配置已变化，请重新核对'
  };
  const errorText=e=>errors[e.code]||errors.invalid_config;
  const failure=(code,configVersion)=>Object.assign(Error(),{code,configVersion});
  function settle(id,msg){
    const item=pending.get(id);
    if(!item||item.ui!==(msg.uiReply!=null))return;
    clearTimeout(item.timer);pending.delete(id);
    if(network===id)network=0;
    if(msg.ok)item.resolve(msg);
    else item.reject(failure(msg.error,msg.configVersion));
  }
  function receive(msg){settle(msg.aiReply??msg.uiReply,msg);}
  function call(action,payload={},ui=false){
    return new Promise((resolve,reject)=>{
      if(disposed||!nativeStore)return reject(failure('unsupported'));
      const request=['test','analyze'].includes(action);
      if(network&&request)return reject(failure('busy'));
      const id=++sequence;
      if(request)network=id;
      const timer=['saveConfig','clearConfig','copyInsight','setAppIcon'].includes(action)?null:setTimeout(()=>{
        settle(id,{...(ui?{uiReply:id}:{}),error:'timeout'});
        if(request)call('cancel',{targetId:id}).catch(()=>{});
      },request?50000:5000);
      pending.set(id,{resolve,reject,timer,ui});
      try{window.chrome.webview.postMessage((ui?'ui:':'ai:')+JSON.stringify({id,action,payload}));}
      catch{settle(id,{...(ui?{uiReply:id}:{}),error:'unsupported'});}
    });
  }
  const ui=(action,payload)=>call(action,payload,true);
  function cancel(){
    if(network)call('cancel',{targetId:network}).catch(()=>{});
  }
  function dispose(){
    cancel();disposed=true;dirty=false;
    for(const [id,item] of pending)settle(id,{...(item.ui?{uiReply:id}:{}),error:'stale'});
  }
  function settings(root){
    const host=$('[data-ai-settings]',root),box=root.closest('dialog');
    dirty=false;
    if(!nativeStore){host.textContent='独立 HTML 可在洞察面板临时自定义视角，复制提示词并回填。';return;}
    let config,v,busy=false;
    const status=msg=>{$('[data-ai-status]',root).textContent=msg;};
    function custom(p={id:Planner.id(),title:'',prompt:''}){
      const el=document.createElement('div');
      el.className='ai-custom';el.dataset.aiCustom=p.id;
      el.innerHTML='<input placeholder="视角名称" aria-label="视角名称"><textarea rows="2" placeholder="想聊些什么？" aria-label="视角指令"></textarea><button>删除视角</button>';
      $('input',el).value=p.title;$('textarea',el).value=p.prompt;
      $('button',el).onclick=()=>{el.remove();modified();};
      $('[data-ai-list]',root).append(el);
    }
    function modified(){
      dirty=true;
      $('#aiTest').disabled=true;
      status('先保存修改，再测试。');
    }
    function show(reply){
      v=reply.configVersion;
      config=AiPrompts.validatePublicConfig(reply.value);
      dirty=false;
      host.innerHTML=`<div class="mv-form"><p>密钥仅保存在本机，备份不含接口设置。请只连接信任的服务。测试和生成可能消耗服务额度。</p>
        <label>接口地址<input id="aiBase" autocomplete="off" placeholder="https://api.example.com/v1"></label>
        <label>模型<input id="aiModel" autocomplete="off" placeholder="填写模型标识"></label>
        <label>密钥 · ${config.hasKey?'已保存':'未设置'}<select id="aiKeyAction"><option value="keep">${config.hasKey?'保留现有密钥':'无密钥（仅回环）'}</option>
          <option value="prompt">输入 / 更换密钥（原生窗口）</option><option value="remove">移除密钥</option></select></label>
        <div data-ai-list></div><button id="aiAdd">＋ 自定义视角</button>
        <div class="mv-actions"><button class="mv-accent" id="aiSave">保存配置</button>
        <button id="aiTest">测试连接</button><button id="aiCancel" hidden>取消测试</button><button id="aiClear">清除本机配置</button></div>
        <small role="status" data-ai-status></small></div>`;
      $('#aiBase').value=config.baseUrl;$('#aiModel').value=config.model;
      config.customPerspectives.forEach(custom);
      $('#aiTest').disabled=!config.configured;
      host.oninput=modified;
      $('#aiAdd').onclick=()=>{
        if($$('[data-ai-custom]',host).length===10)return status('最多保存 10 个视角');
        custom();modified();
      };
      $('#aiSave').onclick=()=>apply('saveConfig');
      $('#aiTest').onclick=()=>apply('test');
      $('#aiCancel').onclick=cancel;
      $('#aiClear').onclick=()=>apply('clearConfig');
    }
    async function apply(action){
      if(busy)return;
      busy=true;
      try{
        let payload={v};
        if(action==='saveConfig'){
          const baseUrl=$('#aiBase').value,model=$('#aiModel').value,keyAction=$('#aiKeyAction').value;
          const customPerspectives=$$('[data-ai-custom]',host).map(el=>({id:el.dataset.aiCustom,title:$('input',el).value,prompt:$('textarea',el).value}));
          const info=AiPrompts.validatePublicConfig({configured:!!baseUrl,hasKey:keyAction==='prompt'||keyAction==='keep'&&config.hasKey,baseUrl,model,customPerspectives});
          payload={v,config:{baseUrl:info.baseUrl,model,customPerspectives:info.customPerspectives},keyAction};
        }
        if(action==='test')$('#aiCancel').hidden=false;
        status(action==='test'?'正在测试…':'请核对并确认…');
        for(const control of $$('button:not(#aiCancel),input,textarea,select',host))control.disabled=true;
        const reply=await call(action,payload);
        if(!root.isConnected||!box.open)return;
        if(action!=='test')show(reply);
        status(action==='test'?'连接成功':'本机设置已更新');
      }catch(e){status(errorText(e));}
      finally{
        busy=false;
        for(const control of $$('button,input,textarea,select',host))control.disabled=false;
        if($('#aiCancel',host))$('#aiCancel',host).hidden=true;
        if($('#aiTest',host))$('#aiTest',host).disabled=dirty||!config.configured;
      }
    }
    root.ontoggle=async()=>{
      if(!root.open||host.childNodes.length)return;
      host.textContent='正在读取本机设置…';
      try{
        const reply=await call('getConfig');
        if(root.isConnected&&box.open)show(reply);
      }catch(e){
        host.innerHTML='<small data-ai-status></small>';status(errorText(e));
        if(e.configVersion==='corrupt'){
          v='corrupt';
          const clear=document.createElement('button');
          clear.textContent='清除损坏配置';clear.onclick=()=>apply('clearConfig');host.append(clear);
        }
      }
    };
    function closing(e){
      if((e.type==='cancel'||e.target.closest('[data-close]'))&&dirty&&!confirm('放弃尚未保存的接口设置和自定义视角？')){
        e.stopPropagation();e.preventDefault();
      }
    }
    box.addEventListener('click',closing,true);
    box.addEventListener('cancel',closing);
    box.addEventListener('close',()=>{
      box.removeEventListener('click',closing,true);
      box.removeEventListener('cancel',closing);
      dirty=false;cancel();host.replaceChildren();
    },{once:true});
  }
  function review(month){
    const box=mvDialog('复盘本月',`<p>请选择一条记录作为批注的落点，或新建复盘卡。</p>
      <div class="mv-actions"><input type="search" aria-label="搜索记录" maxlength="300" placeholder="查找随心记">
      <button class="mv-accent" data-ai-create>新建复盘卡</button></div><div data-ai-target></div>`);
    const input=$('input',box);
    input.oninput=()=>{
      $('[data-ai-target]',box).innerHTML=MemoUtils.filter(data.memos,{query:input.value}).slice(0,30)
        .map(m=>`<button data-ai-anchor="${m.id}">${MemoUtils.localDay(m.createdAt)} · ${esc(m.body.slice(0,60))}</button>`).join('');
    };
    input.oninput();
    $('[data-ai-target]',box).onclick=e=>{
      const id=e.target.dataset.aiAnchor;
      if(id){box.close();open(id,month);}
    };
    $('[data-ai-create]',box).onclick=async()=>{
      let id;
      if(await mvSave(()=>{
        const result=Planner.createMemo(data,{body:month.replace('-','年')+'月复盘'});
        id=result.memo.id;return result.plan;
      },'已新建复盘卡')){box.close();open(id,month);}
    };
  }
  async function open(memoId,month){
    if($('.ai-panel[open]'))return;
    const plan=data,source=plan.memos.find(m=>m.id===memoId);
    if(!source)return;
    const box=mvDialog('AI 洞察','<p role="status">正在本机查找相关旧记…</p>','ai-panel');
    const base=lastSaved,index=await DesktopMemos.index(plan);
    if(!index||!box.open||disposed)return;
    const card=id=>plan.memos.find(m=>m.id===id);
    const suggestions=AiPrompts.suggest(plan,memoId,{index,month});
    let request=0,config,version,result,bound,changed=false;
    const q=s=>$(s,box),values=s=>$$(s+':checked',box).map(el=>el.value);
    box.innerHTML=titleBar('AI 洞察')+`<p class="ai-source mv-body">${esc(source.body.slice(0,220))}</p>
      <div class="mv-form">
      <fieldset>
        <label>这次想聊的角度<select id="aiAngle">${AiPrompts.presets.map(p=>`<option value="${p.id}">${p.label}</option>`).join('')}</select></label>
        <select id="aiSavedAngle" aria-label="本机视角" hidden></select>
        <textarea id="aiCustom" placeholder="写下这次想聊的角度" hidden></textarea>
        <div class="mv-actions"><b data-ai-count></b><button data-ai-only>只用本条</button></div>
        ${suggestions.related.map(r=>{
          const m=card(r.memoId);
          return `<div><label><input type="checkbox" data-ai-related checked value="${r.memoId}"> ${MemoUtils.localDay(m.createdAt)} · ${esc(r.reason)}</label>
            <details><summary>查看原文</summary><p class="mv-body">${esc(m.body)}</p></details></div>`;
        }).join('')}
        <details id="aiPeriod"><summary>按月补充材料</summary>
          <div class="mv-actions"><input type="month" min="1900-01" max="2199-12" aria-label="材料月份" value="${suggestions.month}">
          <button data-ai-all>纳入本月材料</button></div>
          <div data-ai-options></div>
        </details>
      </fieldset>
      <small data-ai-used></small>
      <details id="aiPreview"><summary>查看完整提示词</summary><textarea readonly rows="6" aria-label="完整提示词"></textarea></details>
      <small>只复制你选中的材料，粘给外部 AI 前请检查隐私。剪贴板可能跨设备共享，自动隐藏无法识别所有敏感文字。</small>
      <div class="mv-actions"><button class="mv-accent" id="aiCopy">${nativeStore?'复制洞察提示词…':'一键复制洞察提示词'}</button>
        <button id="aiGenerate" hidden>在此生成</button><button id="aiStop" hidden>取消生成</button>
        <small data-ai-provider></small></div>
      <div role="status" data-ai-feedback></div>
      <label>把 AI 回复粘贴到这里<textarea id="aiReply" rows="4" placeholder="把 AI 回复粘贴到这里"></textarea></label>
      <div data-mv-size></div>
      <div class="mv-actions"><button class="mv-accent" id="aiAppend">存为洞察批注</button><button data-ai-review hidden>复核更改</button></div>
      <div data-mv-error class="danger" role="alert"></div></div>`;
    const angle=q('#aiAngle'),reply=q('#aiReply'),preview=q('#aiPreview textarea'),period=q('#aiPeriod'),ym=q('input[type=month]');
    angle.value=month?'review':'comfort';period.open=!!month;
    const feedback=s=>{q('[data-ai-feedback]').textContent=s;};
    function bindReply(text){
      bound=text;changed=false;q('[data-ai-review]').hidden=true;
    }
    function options(clear=false){
      const history=values('[data-ai-related]');
      const old=clear?[]:values('[data-ai-period]');
      const workload=!clear&&q('[data-ai-density]')?.checked;
      const el=q('[data-ai-options]');
      if(!MonthUtils.validMonth(ym.value)){el.replaceChildren();return;}
      const selected=AiPrompts.suggest(plan,memoId,{index,month:ym.value});
      const ids=MemoUtils.filter(plan.memos).filter(m=>m.id!==memoId&&!history.includes(m.id)&&MemoUtils.localDay(m.createdAt).startsWith(ym.value))
        .sort((a,b)=>MemoUtils.localDay(a.createdAt).localeCompare(MemoUtils.localDay(b.createdAt))||(a.id<b.id?-1:1)).map(m=>m.id);
      const list=ids.length>8?Array.from({length:8},(_,i)=>ids[Math.floor(i*(ids.length-1)/7)]):ids;
      const row=(id,kind,text)=>`<label><input type="checkbox" value="${id}" data-ai-period data-ai-${kind} ${old.includes(id)?'checked':''}> ${esc(text)}</label>`;
      el.innerHTML=`<b>本月随心记</b>${list.map(id=>row(id,'memo',card(id).body.slice(0,80))).join('')||'暂无'}
        <b>目标进度</b>${selected.goals.map(id=>row(id,'goal',plan.monthlyGoals.find(g=>g.id===id).title)).join('')||'暂无'}
        <label><input type="checkbox" data-ai-density ${workload?'checked':''}> 日程密度（仅汇总）</label>`;
    }
    function scope(){
      const relatedIds=values('[data-ai-related]');
      return {memoId,perspective:angle.value,month:ym.value,
        ...(angle.value==='custom'?{customPrompt:q('#aiCustom').value}:{}),
        ...(relatedIds.length?{related:'selected',relatedIds}:{related:'none'}),
        includeWorkload:!!q('[data-ai-density]')?.checked,periodMemoIds:values('[data-ai-memo]'),goalIds:values('[data-ai-goal]')};
    }
    function build(){
      const selection=scope();
      q('[data-ai-count]').textContent='本卡 + '+(selection.relatedIds?.length||0)+' 条相关旧记';
      q('#aiCustom').hidden=angle.value!=='custom';
      q('#aiSavedAngle').hidden=angle.value!=='custom'||!config?.customPerspectives.length;
      try{
        result=AiPrompts.build(plan,selection,{index});
        preview.value=result.clipboardText;
        const u=result.used;
        q('[data-ai-used]').textContent=`实际选入 ${u.relatedIds.length} 条旧记、${u.periodMemoIds.length} 条月记、${u.goalIds.length} 个目标${u.includeWorkload?'和日程汇总':''}。${result.truncated.length?'部分材料已缩短或省略。':''}${preview.value.includes('[已隐藏]')?'检测到敏感片段，已隐藏。':''}`;
      }catch{
        result=null;preview.value='';q('[data-ai-used]').textContent='请检查视角、月份和材料。';
      }
      q('#aiCopy').disabled=q('#aiGenerate').disabled=!result||!!request;
      changed=!!reply.value&&bound!==result?.clipboardText;
      q('[data-ai-review]').hidden=!changed;
      if(changed)feedback('选材或视角已变更，请复核后再保存。');
      return result;
    }
    options();build();
    q('fieldset').oninput=e=>{
      if(e.target===angle)period.open=angle.value==='review';
      if(e.target===q('#aiSavedAngle'))q('#aiCustom').value=config.customPerspectives.find(p=>p.id===e.target.value)?.prompt||'';
      if(e.target===ym||e.target.matches('[data-ai-related]'))options(e.target===ym);
      build();
    };
    q('[data-ai-all]').onclick=()=>{for(const c of $$('input[type=checkbox]',period))c.checked=true;build();};
    q('[data-ai-only]').onclick=()=>{for(const c of $$('input[type=checkbox]',box))c.checked=false;options(true);build();};
    if(nativeStore)call('getConfig').then(r=>{
      if(!box.open)return;
      config=AiPrompts.validatePublicConfig(r.value);version=r.configVersion;
      const select=q('#aiSavedAngle');
      select.innerHTML='<option value="">临时输入</option>'+config.customPerspectives.map(p=>`<option value="${p.id}">${esc(p.title)}</option>`).join('');
      select.hidden=angle.value!=='custom'||!config.customPerspectives.length;
      if(config.configured){
        q('#aiGenerate').hidden=false;
        q('[data-ai-provider]').textContent=config.baseUrl+' · '+config.model+' · 可能消耗额度';
      }
    }).catch(e=>feedback(errorText(e)));
    q('#aiCopy').onclick=async e=>{
      if(!build())return;
      try{
        if(nativeStore){
          if(!e.isTrusted||!navigator.userActivation.isActive)throw Error();
          await ui('copyInsight',{text:preview.value});
        }else await navigator.clipboard.writeText(preview.value);
        feedback('已复制');
      }catch(e){
        if(e.code==='cancelled')return feedback('已取消复制。');
        q('#aiPreview').open=true;preview.focus();preview.select();
        feedback('请按 Ctrl+C 手动复制上方全文。');
      }
    };
    function busy(active){
      q('fieldset').disabled=active;
      q('#aiStop').hidden=!active;q('#aiGenerate').disabled=active;
      q('#aiCopy').disabled=active;q('#aiAppend').disabled=active;
    }
    function currentMaterials(prompt){
      if(changingProfile||disposed||!box.open)return false;
      try{
        // The native Read checks the active profile epoch under plan.lock.
        const text=nativeStore.Read();
        if(text===base)return true;
        const fresh=DesktopSync.parse(text),used=prompt.used;
        const memos=new Map(fresh.memos.map(m=>[m.id,m]));
        for(const id of [memoId,...used.relatedIds,...used.periodMemoIds]){
          const m=card(id),now=memos.get(id);
          if(!now||m.createdAt!==now.createdAt||m.body!==now.body||m.archived!==now.archived)return false;
        }
        if(!used.includeWorkload&&!used.goalIds.length)return true;
        // Keep the original, explicitly selected history. Only the requested
        // goals and workload aggregate can make a schedule edit relevant.
        return AiPrompts.build({...fresh,memos:plan.memos},scope(),{index}).clipboardText===prompt.clipboardText;
      }catch{return false;}
    }
    q('#aiGenerate').onclick=async()=>{
      const prompt=build(),old=reply.value;
      if(!prompt||request||!config?.configured)return;
      if(old&&!confirm('使用生成结果替换现有回复？'))return;
      if(!currentMaterials(prompt))return feedback('选中的材料已更新，请重新打开面板核对。');
      const token=request=Planner.id();
      busy(true);feedback('正在生成。取消无法收回服务商已收到的材料。');
      try{
        const response=await call('analyze',{v:version,system:prompt.system,user:prompt.user});
        if(!box.open||token!==request||disposed)return;
        if(response.configVersion!==version||reply.value!==old||!currentMaterials(prompt)||build()?.clipboardText!==prompt.clipboardText)
          return feedback(errors.stale);
        reply.value=response.value.text;
        bindReply(prompt.clipboardText);updateSize();
        feedback('请核对回复，保存后才会写入计划。');
      }catch(e){if(token===request)feedback(errorText(e));}
      finally{if(token===request){request=0;busy(false);}}
    };
    function keepReply(e){
      if((e.type==='cancel'||e.target.closest('[data-close]'))&&reply.value&&!confirm('放弃这条尚未保存的回复？')){
        e.stopPropagation();e.preventDefault();
      }
    }
    box.addEventListener('cancel',keepReply);
    box.addEventListener('click',keepReply,true);
    const stop=()=>{if(request){request=0;cancel();busy(false);feedback(errors.cancelled);}};
    q('#aiStop').onclick=stop;
    box.addEventListener('close',stop,{once:true});
    const project=()=>Planner.addMemoAnnotation(data,memoId,{source:'ai',text:reply.value,perspective:angle.value}).plan;
    const updateSize=watchCapacity(box,project);
    reply.oninput=()=>{if(!changed||!reply.value)bindReply(result?.clipboardText);};
    q('[data-ai-review]').onclick=()=>{
      if(build()&&confirm('确认这段回复对应当前所选材料和视角？')){
        bindReply(result.clipboardText);feedback('已复核。');
      }
    };
    q('#aiAppend').onclick=async()=>{
      if(request||!build()||changed)return;
      let approvedBody=source.body;
      try{
        const text=(nativeStore||browserStore).Read();
        if(text!==base){
          const fresh=DesktopSync.parse(text),current=fresh.memos.find(m=>m.id===memoId);
          if(!current)return feedback('原记录已删除，请复制回复草稿。');
          if(current.body!==source.body&&!confirm('原记录已更改，请复核新正文后确认追加批注。\n'+current.body))return;
          approvedBody=current.body;
        }
      }catch{return feedback('无法核对原记录，请先复制回复草稿。');}
      const check=text=>{
        const current=text&&DesktopSync.parse(text).memos.find(m=>m.id===memoId);
        if(!current||current.body!==approvedBody)
          throw new DesktopSync.Conflict('原记录正文已变化，请重新复核。回复草稿已保留。');
      };
      if(await mvSave(project,'已存为洞察批注',check))box.close();
    };
  }
  return {receive,call,ui,open,settings,review,dispose,hasDraft:()=>dirty||!!network};
})();
