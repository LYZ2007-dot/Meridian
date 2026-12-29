'use strict';
((M,P,A,profiles)=>{
  const {$,esc}=M;
  const {id,version}=profiles, profileKey=id??'offline', initial='0'.repeat(32);
  let supported=false;
  try{supported=!!(!M.native&&!M.missingBridge&&!window.__ZHAOMU_IOS__&&!profiles.invalid&&
    location.protocol!=='file:'&&isSecureContext&&window.indexedDB);}catch{}
  const fail=code=>{throw {code};};
  const messages={
    unsupported:'此入口可复制提示词，直接生成需在支持的 HTTPS 网页中设置',
    not_configured:'可复制提示词，在常用 AI 中使用',invalid_config:'请检查接口地址、模型或选中的内容',
    invalid_request:'请检查接口地址、模型或选中的内容',storage:'无法读取本机配置，请重新设置或清除',
    unauthorized:'接口拒绝授权，请核对密钥和模型权限',forbidden:'接口拒绝授权，请核对密钥和模型权限',
    rate_limited:'接口请求太频繁，请稍后手动重试',http_error:'接口发生跳转或请求失败，请核对最终地址',
    network:'连接失败，请检查网络、跨域、重定向及本地网络权限。IPv6 回环可改用已确认的 IPv4 回环或 localhost',
    timeout:'请求已超时',too_large:'回复过大',invalid_response:'回复格式不受支持',
    busy:'已有请求进行中',cancelled:'已取消',stale:'页面或配置已变化，请重新核对'
  };
  const message=e=>messages[e?.code]||messages.storage;
  const epoch=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  const empty=()=>({profileKey,schema:1,configVersion:initial,baseUrl:'',model:'',customPerspectives:[],key:null});
  let generation=0,channel,active,settings,panel;
  const check=g=>{
    if(!supported)fail('unsupported');
    if(g!==generation||M.sync?.stale||!profiles.current()||id!==profiles.id||version!==profiles.version)fail('stale');
  };
  function validate({baseUrl,model,customPerspectives,key}){
    if(key!==null&&(typeof key!=='string'||!/^[\x21-\x7e]{1,4096}$/.test(key)||key.includes(',')||key.startsWith('ms_')))fail('invalid_config');
    let value;
    try{value=A.validatePublicConfig({configured:!!baseUrl,hasKey:key!==null,baseUrl,model,customPerspectives});}
    catch{fail('invalid_config');}
    if(value.baseUrl){
      const origin=new URL(value.baseUrl).origin;
      if(origin===location.origin||origin===M.sync?.settings.serverUrl)fail('invalid_config');
    }
    if(key&&contains(value,key))fail('invalid_config');
    return value;
  }
  function contains(config,key){
    return [config.baseUrl,config.model,...config.customPerspectives.flatMap(p=>[p.id,p.title,p.prompt])].some(s=>s.includes(key));
  }
  function open(){
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open('meridian-ai-v2',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('configs',{keyPath:'profileKey'});
      req.onerror=req.onblocked=()=>reject({code:'storage'});
      req.onsuccess=()=>resolve(req.result);
    });
  }
  // The version check and replacement stay inside one short IDB transaction.
  // No network operation can hold the profile lock.
  async function access({v,mutate,internal=false,guard,locked=false,forSettings=false}={}){
    const g=generation;
    const current=()=>{check(g);guard?.();};
    const run=async()=>{
      current();
      const db=await open();
      try{
        current();
        return await new Promise((resolve,reject)=>{
          const tx=db.transaction('configs',mutate?'readwrite':'readonly'),store=tx.objectStore('configs');
          const get=store.get(profileKey);
          let result,error;
          get.onsuccess=()=>{
            try{
              current();
              let row=get.result??empty();
              if(row.profileKey!==profileKey||row.schema!==1||!/^[a-f0-9]{32}$/.test(row.configVersion))fail('storage');
              if(v!==undefined&&v!==row.configVersion)fail('stale');
              if(mutate){
                if(!v)fail('stale');
                const next=mutate(row);
                const value=validate(next);
                if(row.key&&contains(value,row.key))fail('invalid_config');
                const {baseUrl,model,customPerspectives}=value;
                row={profileKey,schema:1,configVersion:epoch(),baseUrl,model,customPerspectives,key:next.key};
                current();store.put(row);
              }
              let value;
              try{value=validate(row);}
              catch(e){
                // A changed sync origin can invalidate a readable row. Only
                // expose the version for a confirmed reset, never its contents.
                if(!forSettings||e.code!=='invalid_config')throw e;
                result={invalid:true,configVersion:row.configVersion};
                return;
              }
              result=internal?row:{value,configVersion:row.configVersion};
            }catch(e){error=e;tx.abort();}
          };
          tx.onabort=()=>reject(error||{code:'storage'});
          tx.oncomplete=()=>resolve(result);
        });
      }finally{db.close();}
    };
    try{
      current();
      let result;
      if(!locked&&navigator.locks)result=await navigator.locks.request('meridian-profiles-v2',run);
      else if(mutate&&!navigator.locks){
        await profiles.run(()=>true,{verify:async()=>{result=await run();return true;}});
      }else result=await run();
      current();
      return result;
    }catch(e){fail(Object.hasOwn(messages,e?.code)?e.code:'storage');}
  }
  function cancel(code='cancelled'){
    if(!active)return;
    active.code=code;active.controller.abort();active=null;
  }
  function dispose(){
    generation++;cancel('stale');settings?.invalidate();panel?.invalidate();
  }
  if(supported){
    try{
      channel=new BroadcastChannel('meridian-ai-v2');
      channel.onmessage=()=>dispose();
    }catch{}
    addEventListener('pagehide',dispose);
    addEventListener('storage',e=>{if(e.key===profiles.pointer||e.key===null)dispose();});
  }
  async function replace(v,mutate,guard){
    cancel('stale');
    const result=await access({v,mutate,guard});
    generation++;cancel('stale');panel?.invalidate();
    channel?.postMessage(result.configVersion);
    return result;
  }
  async function saveConfig({v,config,keyAction},field,unchanged){
    const input=field?.value,endpoint=config?.baseUrl;
    const guard=()=>{
      if(config?.baseUrl!==endpoint||field&&(!field.isConnected||field.value!==input)||unchanged&&!unchanged())fail('stale');
    };
    return replace(v,old=>{
      if(!config||Object.keys(config).length!==3||!['baseUrl','model','customPerspectives'].every(k=>Object.hasOwn(config,k)))fail('invalid_config');
      let key=null;
      if(keyAction==='prompt'){
        if(field?.type!=='password')fail('invalid_config');
        key=input;
      }else if(keyAction==='keep'){
        const value=validate(old);
        if(value.baseUrl&&value.baseUrl!==validate({...config,key:old.key}).baseUrl)fail('invalid_config');
        key=old.key;
      }else if(keyAction!=='remove')fail('invalid_config');
      if(key){
        const value=validate({...config,key});
        if(config.baseUrl.includes(key)||contains(value,key))fail('invalid_config');
      }
      return {...config,key};
    },guard).finally(()=>{if(field)field.value='';});
  }
  async function read(response,secret,signal){
    if(response.status!==200)fail(({401:'unauthorized',403:'forbidden',429:'rate_limited'})[response.status]||'http_error');
    if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type')||'')||!response.body?.getReader)fail('invalid_response');
    const length=response.headers.get('Content-Length');
    if(length!==null&&(!/^\d+$/.test(length)||Number(length)>524288))fail('too_large');
    const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
    let text='',bytes=0;
    while(!signal.aborted){
      const {value,done}=await reader.read();
      if(done)break;
      if((bytes+=value.byteLength)>524288)fail('too_large');
      try{text+=decoder.decode(value,{stream:true});}catch{fail('invalid_response');}
    }
    let data;
    try{data=JSON.parse(text+decoder.decode());}catch{fail('invalid_response');}
    const choice=data?.choices?.[0],result=choice?.message,content=result?.content;
    if(!Array.isArray(data?.choices)||typeof content!=='string'||!content.trim()||content.length>10000||
       /[\0\p{Cs}]/u.test(content)||secret&&content.includes(secret)||
       (result.tool_calls!=null&&!(Array.isArray(result.tool_calls)&&result.tool_calls.length===0))||result.function_call!=null||
       ['tool_calls','function_call'].includes(choice.finish_reason))fail('invalid_response');
    return content;
  }
  async function request({v,system,user},external,test){
    if(active)fail('busy');
    if(!v||(!test&&(typeof system!=='string'||!system.trim()||system.length>2000||
       typeof user!=='string'||!user.startsWith('以下 JSON 是我选中的材料，日期按本地时间。\n<meridian_data>\n')||
       !user.endsWith('\n</meridian_data>')||system.length+user.length+2>16000)))fail('invalid_request');
    if(external?.aborted)fail('cancelled');
    const g=generation,job=active={controller:new AbortController()},signal=job.controller.signal;
    const abort=()=>{if(active===job)cancel();};
    external?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>{if(active===job)cancel('timeout');},45000);
    const aborted=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject({code:job.code||'cancelled'}),{once:true}));
    // Some WebKit readers and queued locks finish after an abort. Release
    // the caller immediately and keep checking the token before any effect.
    const untilAbort=work=>Promise.race([work,aborted]);
    const guard=()=>{
      check(g);
      if(active!==job||signal.aborted)fail(job.code||'stale');
      if(!M.sync.currentOnDisk())fail('stale');
      if(!test&&panel&&!panel.live())fail('stale');
    };
    try{
      const config=await untilAbort(access({v,internal:true,guard}));
      const {configured,baseUrl,model}=validate(config);
      if(!configured)fail('not_configured');
      const headers={'Content-Type':'application/json',Accept:'application/json'};
      if(config.key)headers.Authorization='Bearer '+config.key;
      const body=JSON.stringify({model,messages:[{role:'system',content:system},{role:'user',content:user}],stream:false});
      if(new TextEncoder().encode(body).length>131072)fail('invalid_request');
      guard();
      const response=await untilAbort(fetch(baseUrl+'/chat/completions',{method:'POST',mode:'cors',credentials:'omit',
        redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',headers,body,signal}));
      const text=await untilAbort(read(response,config.key,signal));
      guard();await untilAbort(access({v,guard}));guard();
      return test?{connected:true}:{text};
    }catch(e){
      job.controller.abort();
      fail(job.code||(Object.hasOwn(messages,e?.code)?e.code:'network'));
    }finally{
      clearTimeout(timer);external?.removeEventListener('abort',abort);
      if(active===job)active=null;
    }
  }
  M.ai=Object.freeze({supported,getConfig:()=>access(),saveConfig,clearConfig:({v})=>replace(v,empty),
    test:({v},signal)=>request({v,system:'只回复 OK。',user:'连接测试'},signal,true),
    analyze:(input,signal)=>request(input,signal,false),cancel:()=>cancel(),dispose});
  const button=(name,title,kind='')=>`<button type="button" data-ai-${name} class="${kind}">${title}</button>`;
  const field=(name,label,type='text')=>`<label>${label}<input data-ai-${name} type="${type}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>`;
  M.aiDraft=()=>!!(settings?.dirty||panel?.dirty);
  M.leaveAISettings=()=>!settings?.dirty||M.confirm('放弃接口设置？','尚未保存的设置会丢失。','放弃');
  M.closeAISettings=()=>{settings?.close();settings=null;};
  M.bindAISettings=()=>{
    const root=$('#aiSettings'),box=$('#aiConfig');
    if(!supported){box.textContent=messages.unsupported;return;}
    let version,info,busy=false,formVersion=0;
    const ui=settings={close(){cancel();wipe();},invalidate(){
      cancel();wipe();version=null;formVersion++;
      if(!profiles.current()){box.textContent=messages.stale;return;}
      if(root.isConnected&&root.open){
        if($('[data-ai-test]'))$('[data-ai-test]').disabled=true;
        if($('[data-ai-feedback]'))feedback(messages.stale+'。请重新打开设置。');
      }
    }};
    const wipe=()=>{const f=box.querySelector('[data-ai-key]');if(f)f.value='';};
    const feedback=text=>box.querySelector('[data-ai-feedback]').textContent=text;
    function add(p={id:P.id(),title:'',prompt:''}){
      if(box.querySelectorAll('fieldset').length>=10)return feedback('最多保存 10 个视角。');
      const group=document.createElement('fieldset');
      group.dataset.customId=p.id;
      group.innerHTML=field('title','视角名')+'<label>指令<textarea rows="3"></textarea></label>'+button('remove','移除视角','mv-delete');
      group.querySelector('input').value=p.title;
      group.querySelector('textarea').value=p.prompt;
      group.querySelector('button').onclick=()=>{group.remove();dirty();};
      $('[data-ai-custom-list]').append(group);
    }
    function dirty(){
      formVersion++;ui.dirty=true;cancel();
      $('[data-ai-test]').disabled=true;
      feedback('请先保存修改，再测试连接。');
    }
    function draw(result){
      info=result.value;version=result.configVersion;
      ui.dirty=false;
      if(result.invalid){
        box.innerHTML='<p role="status" data-ai-feedback>本机接口配置已失效，无法使用。清除后可重新设置。</p>'+
          button('clear','清除本机失效 AI 配置','mv-delete');
        $('[data-ai-clear]').onclick=handler('clear');
        return;
      }
      box.innerHTML=`<p>仅在可信设备和站点使用。密钥仅存本机，本站同源脚本能读取，清理浏览器数据后会丢失。导出不含设置，已存批注会随计划同步。</p>
        <p>直连服务需允许浏览器跨域，回环地址指这台手机。提供商可能留存发送的文字。</p>
        ${field('url','接口地址（例如 https://api.openai.com/v1）','url')}${field('model','模型')}
        <p>密钥${info.hasKey?'已保存':'未设置'}。更改地址后请重填或移除密钥。</p>
        ${field('key','输入或更换密钥','password')}
        <label><input type="checkbox" data-ai-forget> 移除已存密钥</label>
        <div data-ai-custom-list></div>${button('add','＋ 添加自定义视角')}
        <p>只保存视角时请留空地址、模型和密钥。</p>
        <div class="mv-row">${button('store','保存设置','mv-primary')}${button('test','测试连接')}${button('stop','取消测试')}</div>
        <p>测试连接会使用服务额度，不发送记录。</p><p role="status" data-ai-feedback></p>
        ${button('clear','清除本机配置','mv-delete')}`;
      const url=$('[data-ai-url]'),model=$('[data-ai-model]'),key=$('[data-ai-key]'),forget=$('[data-ai-forget]');
      url.value=info.baseUrl;model.value=info.model;
      info.customPerspectives.forEach(add);
      box.oninput=dirty;
      url.oninput=wipe;
      forget.onchange=()=>{wipe();key.disabled=forget.checked;};
      $('[data-ai-add]').onclick=()=>{add();dirty();};
      $('[data-ai-test]').disabled=!info.configured;
      $('[data-ai-stop]').hidden=true;
      $('[data-ai-stop]').onclick=()=>cancel();
      function handler(action){
        return async()=>{
          if(busy||!version)return;
          busy=true;
          try{
            const v=version;
            if(action==='test'){
              feedback('正在测试…');$('[data-ai-stop]').hidden=false;
              await M.ai.test({v});
              if(box.isConnected&&version===v)feedback('连接成功');
              return;
            }
            if(action==='clear'&&!await M.confirm('清除本机配置？','将移除本机接口、密钥和自定义视角，历史批注与日程保留。','清除'))return;
            if(!box.isConnected||version!==v)return;
            let result;
            if(action==='clear')result=await M.ai.clearConfig({v});
            else{
              const submitted=formVersion;
              const config={baseUrl:url.value.trim(),model:model.value.trim(),customPerspectives:
                Array.from(box.querySelectorAll('fieldset'),g=>({id:g.dataset.customId,title:g.querySelector('input').value,prompt:g.querySelector('textarea').value}))};
              const keyAction=forget.checked?'remove':key.value?'prompt':info.hasKey?'keep':'remove';
              result=await M.ai.saveConfig({v,config,keyAction},key,()=>
                version===v&&formVersion===submitted&&url.value.trim()===config.baseUrl);
            }
            wipe();
            if(!box.isConnected)return;
            draw(result);feedback(action==='clear'?'已清除':'已保存到本机');
            M.sync?.settle();
          }catch(e){if(box.isConnected&&box.querySelector('[data-ai-feedback]'))feedback(message(e));}
          finally{busy=false;const stop=box.querySelector('[data-ai-stop]');if(stop)stop.hidden=true;}
        };
      }
      for(const action of ['test','clear','store'])$('[data-ai-'+action+']').onclick=handler(action);
    }
    ui.reload=root.ontoggle=async()=>{
      if(!root.open){formVersion++;wipe();cancel();return;}
      if(version||ui.dirty)return;
      const reading=++formVersion;
      try{
        const result=await access({forSettings:true});
        if(root.isConnected&&reading===formVersion)draw(result);
      }catch(e){if(root.isConnected&&reading===formVersion)box.textContent=message(e);}
    };
  };
  M.refreshAISettings=()=>{if($('#aiSettings')?.open)settings?.reload();};
  M.refreshInsight=()=>panel?.live();
  M.openInsight=function(memoId,{month,perspective='comfort'}={}){
    const plan=M.data,source=plan.memos.find(m=>m.id===memoId);
    if(!source||!profiles.current())return;
    const byId=new Map(plan.memos.map(m=>[m.id,m]));
    let index,materials,chosen,config,bound,busy=false,run=0,saving=false,manual=false,blocked=false;
    M.sheet({title:'AI 洞察',action:'',onClose:()=>{panel=null;cancel();},
      onCancel:()=>!panel.dirty||M.confirm('放弃这次洞察？','请先复制要保留的回复或自定义内容。','放弃'),
      html:`<div id="aiPanel" class="mv-form">
      <div class="mv-text">${esc(source.body.slice(0,240))}</div>
      <label>选择视角<select data-ai-view>${A.presets.map(p=>`<option value="${p.id}" ${perspective===p.id?'selected':''}>${p.label}</option>`).join('')}</select></label>
      <div data-ai-custom-wrap hidden><select data-ai-saved aria-label="已保存的视角" hidden></select>
        <label>这次想聊什么<textarea data-ai-custom rows="3"></textarea></label></div>
      <div class="mv-line"><strong data-ai-summary>正在本机查找相关旧记…</strong>${button('only','只用本条')}</div>
      <div data-ai-history></div>
      <details data-ai-period><summary>本月随心记、目标进度与日程密度</summary>
        <label>材料月份<input type="month" min="1900-01" max="2199-12" data-ai-month></label>
        ${button('include','纳入本月材料')}<div data-ai-choices></div>
        <label><input data-ai-work type="checkbox"> 日程密度（仅统计，不含事项标题）</label>
      </details>
      <p data-ai-used></p>
      <p>只复制你选中的材料，粘给外部 AI 前请检查隐私。剪贴板可能跨设备共享，外部服务可能留存材料。</p>
      <details data-ai-full><summary>查看完整提示词</summary>
        <textarea data-ai-preview readonly rows="7" aria-label="完整提示词"></textarea></details>
      <p data-ai-host></p>
      <div class="mv-row">${button('copy','复制洞察提示词','mv-primary')}${button('generate','在此生成')}${button('cancel','取消生成')}</div>
      <p role="status" data-ai-status></p>
      <label>把 AI 回复粘贴到这里<textarea data-ai-reply rows="5" placeholder="把 AI 回复粘贴到这里"></textarea></label>
      <div data-ai-size>${M.capacity()}</div>${button('save','存为洞察批注','mv-primary')}
      <p>保存后，批注会随已启用的计划同步上传。</p></div>`});
    const root=$('#aiPanel'),get=name=>root.querySelector('[data-ai-'+name+']');
    const view=get('view'),reply=get('reply'),custom=get('custom'),preview=get('preview'),status=get('status');
    const pending=()=>M.sync?.pendingMemo(memoId,source.body);
    function live(){
      if(!root.isConnected||panel!==ui)return false;
      const switched=!profiles.current()||profiles.id!==id||profiles.version!==version;
      if(switched&&!manual)reply.value='';
      if(blocked)return false;
      const removed=!M.data.memos.some(m=>m.id===memoId)||pending()==='removed';
      if(!switched&&!removed&&!M.sync?.stale)return true;
      // A pending pull can delete this card before the sheet is closed.
      // Invalidate all delayed readers, including the lazy index and clipboard.
      blocked=true;run++;cancel('stale');wait(false);
      index=materials=chosen=config=bound=null;
      byId.clear();preview.value=custom.value=get('month').value='';
      get('saved').onchange=null;
      for(const name of ['saved','history','choices','summary','used','host'])get(name).replaceChildren();
      root.querySelector('.mv-text').replaceChildren();
      get('work').checked=false;
      for(const el of root.querySelectorAll('input,button,select,textarea'))el.disabled=el!==reply;
      reply.readOnly=true;ui.dirty=!!reply.value;
      status.textContent=(switched?'档案已切换。':removed?'原记录已删除。':messages.stale+'。')+
        (reply.value?'请复制保留未保存的回复。':'请关闭并刷新页面。');
      return false;
    }
    const ui=panel={dirty:false,live,invalidate(){
      if(!live())return;
      run++;config=null;get('generate').hidden=true;get('host').textContent='';
      get('saved').onchange=null;get('saved').replaceChildren();get('saved').hidden=true;
      if(bound?.generated)bound.stale=true;
      status.textContent=messages.stale;wait(false);
    }};
    function wait(on){
      busy=on;
      get('generate').disabled=on;get('cancel').hidden=!on;get('save').disabled=on;
      root.setAttribute('aria-busy',String(on));
    }
    wait(false);get('generate').hidden=true;
    get('copy').disabled=get('only').disabled=get('include').disabled=get('generate').disabled=true;
    if(!live())return;
    if(!supported)get('host').textContent=messages.unsupported;
    else M.ai.getConfig().then(result=>{
      if(!live())return;
      config=result;
      const info=config.value;
      if(info.configured){
        get('host').textContent=`直连 ${new URL(info.baseUrl).host} · ${info.model}。可能消耗服务额度。取消不能撤回已发送的材料。`;
        get('generate').hidden=false;
      }
      if(info.customPerspectives.length){
        const select=get('saved');
        select.hidden=false;select.innerHTML='<option value="">选择已保存的视角</option>'+info.customPerspectives.map((p,i)=>`<option value="${i}">${esc(p.title)}</option>`).join('');
        select.onchange=()=>{if(select.value){custom.value=info.customPerspectives[+select.value].prompt;custom.oninput();}};
      }
    }).catch(e=>{if(live())get('host').textContent=message(e);});
    const checked=name=>Array.from(root.querySelectorAll('[data-ai-'+name+']:checked'),el=>el.value);
    const option=(name,id,label,selected=false)=>`<label><input type="checkbox" data-ai-${name} value="${id}" ${selected?'checked':''}> ${esc(label)}</label>`;
    function period(keep=false){
      const ym=get('month').value;
      get('choices').replaceChildren();
      if(!MonthUtils.validMonth(ym))return;
      const candidates=A.suggest(plan,memoId,{index,month:ym});
      const related=checked('old');
      const old=chosen;
      chosen={...candidates};
      if(!DesktopSync.same(related,candidates.related.map(x=>x.memoId))){
        const day=id=>MemoUtils.localDay(byId.get(id).createdAt);
        const ids=plan.memos.filter(m=>!m.archived&&m.id!==memoId&&!related.includes(m.id)&&day(m.id).startsWith(ym)).map(m=>m.id)
          .sort((a,b)=>day(a).localeCompare(day(b))||(a<b?-1:1));
        chosen.periodMemos=ids.length<=8?ids:Array.from({length:8},(_,i)=>ids[Math.floor(i*(ids.length-1)/7)]);
      }
      const list=chosen.periodMemos.map(id=>option('period-id',id,byId.get(id).body.slice(0,90),keep&&old?.selected?.includes(id)));
      const goals=chosen.goals.map(id=>{
        const g=plan.monthlyGoals.find(g=>g.id===id);
        return option('goal',id,g.title+' · '+(g.done?'已完成':'进行中')+' '+g.progress.slice(0,100),keep&&old?.goalsSelected?.includes(id));
      });
      get('choices').innerHTML='<h3>本月随心记样本</h3>'+(list.join('')||'<p>没有其他记录</p>')+'<h3>目标进度</h3>'+(goals.join('')||'<p>没有月计划</p>');
    }
    function build(){
      if(!index)return;
      const ids=checked('old'),goalIds=checked('goal'),periodMemoIds=checked('period-id');
      if(chosen){chosen.selected=periodMemoIds;chosen.goalsSelected=goalIds;}
      const scope={memoId,perspective:view.value,month:get('month').value,includeWorkload:get('work').checked,
        goalIds,periodMemoIds,...(view.value==='custom'?{customPrompt:custom.value}:{}),
        ...(ids.length?{related:'selected',relatedIds:ids}:{related:'none'})};
      try{
        materials=A.build(plan,scope,{index});
        const {used,truncated,clipboardText}=materials;
        preview.value=clipboardText;
        if(reply.value&&!bound)bound=snapshot();
        get('summary').textContent='本卡 + '+used.relatedIds.length+' 条相关旧记';
        get('used').textContent=`已选 ${used.periodMemoIds.length} 条月记样本 · ${used.goalIds.length} 个目标${used.includeWorkload?' · 日程密度':''}${truncated.length?' · 部分内容已截短':''}${clipboardText.includes('[已隐藏]')?' · 部分敏感内容已隐藏，仍需检查':''}`;
        status.textContent=bound&&bound.prompt!==clipboardText?'材料已变，已有回复仍按原视角保存。':'';
      }catch{
        materials=null;preview.value='';
        status.textContent=view.value==='custom'?'请输入 1 至 1200 字的自定义角度。':messages.invalid_request;
      }
      get('copy').disabled=!materials;
      get('generate').disabled=!materials||busy;
    }
    function rebuild(){
      if(!live())return;
      run++;
      if(busy){cancel();wait(false);}
      build();
      if(saving)status.textContent=messages.stale;
    }
    function perspectiveChanged(){
      get('custom-wrap').hidden=view.value!=='custom';
      get('period').open=view.value==='review';
      rebuild();
    }
    view.onchange=perspectiveChanged;
    custom.oninput=()=>{ui.dirty=!!(reply.value||custom.value);rebuild();};
    get('history').onchange=()=>{period(true);rebuild();};
    get('month').onchange=()=>{if(index){period();get('work').checked=false;rebuild();}};
    get('choices').onchange=get('work').onchange=rebuild;
    get('only').onclick=()=>{
      for(const el of root.querySelectorAll('input[type=checkbox]'))el.checked=false;
      if(index)period();rebuild();
    };
    get('include').onclick=()=>{
      for(const el of get('period').querySelectorAll('input[type=checkbox]'))el.checked=true;
      rebuild();
    };
    get('copy').onclick=async()=>{
      if(!live()||!materials||M.sync&&!M.sync.currentOnDisk())return;
      const text=materials.clipboardText;
      try{
        await navigator.clipboard.writeText(text);
        if(live()&&text===materials?.clipboardText)status.textContent='已复制';
      }catch{
        if(!live()||text!==materials?.clipboardText)return;
        get('full').open=true;preview.focus();preview.select();preview.setSelectionRange(0,text.length);
        status.textContent='自动复制不可用，请长按或按 Ctrl+C 手动复制全文。';
      }
    };
    function snapshot(){return {perspective:view.value,prompt:materials?.clipboardText};}
    const note=(draft,text,angle)=>P.addMemoAnnotation(draft,memoId,{text,source:'ai',perspective:angle}).plan;
    function input(){
      ui.dirty=!!(reply.value||custom.value);
      M.estimate(get('size'),()=>note(M.data,reply.value,bound?.perspective||view.value));
    }
    reply.oninput=()=>{
      if(!live())return;
      manual=true;run++;
      if(busy){cancel();wait(false);}
      if(!reply.value)bound=null;
      else if(!bound&&materials)bound=snapshot();
      input();
      if(saving)status.textContent=messages.stale;
      if(reply.value.length>10000)status.textContent='回复超过 10,000 字，请精简后保存。';
    };
    get('cancel').onclick=()=>cancel();
    get('generate').onclick=async()=>{
      if(!live()||!config||busy||saving||!materials)return;
      const sent=materials,old=reply.value,v=config.configVersion;
      if(old&&!await M.confirm('替换已有回复？','生成成功后将替换当前输入。','继续'))return;
      if(!live()||saving||sent!==materials||reply.value!==old||v!==config?.configVersion)return;
      const token=++run;
      wait(true);status.textContent='正在生成…';
      try{
        const {text}=await M.ai.analyze({v,system:sent.system,user:sent.user});
        if(!live()||token!==run||sent!==materials||reply.value!==old)return;
        bound={...snapshot(),generated:true,v};manual=false;reply.value=text;input();status.textContent='已生成，核对后再保存。';
      }catch(e){if(live()&&token===run)status.textContent=message(e);}
      finally{if(live()&&token===run)wait(false);}
    };
    get('save').onclick=async()=>{
      if(saving||busy||!live())return;
      if(bound?.stale){status.textContent=messages.stale;return;}
      if(!reply.value.trim()||reply.value.length>10000){status.textContent='请保留 1 至 10,000 字的回复。';return;}
      if(!bound?.prompt&&!materials){status.textContent=messages.invalid_request;return;}
      // Freeze what was approved before either the review prompt or IDB read.
      // An edit (even an edit followed by undo) invalidates this submission.
      const draft=M.data,text=reply.value,binding=bound,sent=materials,angle=binding?.perspective||view.value;
      const v=binding?.generated?binding.v:null,token=run,g=generation;
      const changed=pending()==='changed',current=draft.memos.find(m=>m.id===memoId);
      const guard=()=>live()&&M.data===draft&&run===token&&generation===g&&reply.value===text&&
        materials===sent&&bound===binding&&!binding?.stale&&(!v||config?.configVersion===v)&&
        changed===(pending()==='changed');
      // This second read runs inside the plan's profile lock. A peer's
      // BroadcastChannel notification can arrive later than its IDB commit.
      const verify=v?async()=>{
        try{return guard()&&(await access({v,locked:true})).value.configured;}
        catch{return false;}
      }:undefined;
      saving=true;
      try{
        if((current.body!==source.body||changed||binding&&binding.prompt!==sent?.clipboardText)&&
           !await M.confirm('复核洞察批注','正文或材料已变化。仍以「'+A.presets.find(p=>p.id===angle).label+'」追加这份回复？','追加'))return;
        if(!guard())fail('stale');
        if(v&&((await M.ai.getConfig()).configVersion!==v||!guard()))fail('stale');
        if(await M.change(note(draft,text,angle),'已存为洞察批注',{guard,verify}))M.close();
        else if(live()&&(!guard()||v))status.textContent='未保存。请重新核对回复与接口配置。';
      }catch(e){if(live())status.textContent=e.code?message(e):e.message;}
      finally{saving=false;}
    };
    M.memoIndex().then(value=>{
      if(!live()||!value)return;
      index=value;
      get('only').disabled=get('include').disabled=false;
      const suggestion=A.suggest(plan,memoId,{index,month});
      get('month').value=suggestion.month;
      get('history').innerHTML=suggestion.related.map(r=>{
        const m=byId.get(r.memoId);
        return option('old',m.id,MemoUtils.localDay(m.createdAt)+' · '+r.reason,true)+
          `<details><summary>查看旧记片段</summary><div class="mv-text">${esc(m.body.slice(0,600))}</div></details>`;
      }).join('');
      period();perspectiveChanged();
    });
  };
})(Mobile,Planner,AiPrompts,MobileProfiles);
