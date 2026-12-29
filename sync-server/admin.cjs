'use strict';

const readline=require('node:readline');
const commands=new Map([
  ['invite-create','invites/create'],['invite-list','invites/list'],['invite-revoke','invites/revoke'],
  ['user-list','users/list'],['user-disable','users/disable'],['user-enable','users/enable'],
  ['user-reset','users/reset-password'],['user-recovery','users/rotate-recovery']
]);
const issued=new Set(['invite-create','user-reset','user-recovery']);
function hidden(prompt){
  const {stdin,stderr}=process;
  if(!stdin.isTTY||!stderr.isTTY)throw Error();
  stderr.write(prompt);
  readline.emitKeypressEvents(stdin);
  const raw=!!stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve,reject)=>{
    let value='';
    function keypress(text,key){
      if(key?.ctrl||['return','enter'].includes(key?.name)){
        stdin.off('keypress',keypress);
        stdin.setRawMode(raw);
        stdin.pause();
        stderr.write('\n');
        if(key?.ctrl)reject(Error());
        else resolve(value);
      }else if(key?.name==='backspace')value=Array.from(value).slice(0,-1).join('');
      else if(text&&!key?.meta&&!/[\p{Cc}]/u.test(text))value+=text;
    }
    stdin.on('keypress',keypress);
  });
}

async function parse(command,args,read){
  const {check,email,iso,uuid,clean,password}=await import('./src/common.js');
  const create=command==='invite-create',list=command.endsWith('-list');
  const options=create?['--max-uses','--expires-at','--note','--bootstrap','--bound-email']:list?['--after']:['--id'];
  const values=new Map();
  for(let i=0;i<args.length;i++){
    const name=args[i];
    check(options.includes(name)&&!values.has(name));
    if(name==='--bootstrap')values.set(name,true);
    else{
      check(i+1<args.length&&!args[i+1].startsWith('--'));
      values.set(name,args[++i]);
    }
  }
  if(create){
    const expiresAt=values.get('--expires-at'),bootstrap=!!values.get('--bootstrap'),note=values.get('--note')??'';
    const maxUses=values.get('--max-uses')??'1';
    check(/^(?:[1-9]\d?|100)$/.test(maxUses)&&(!bootstrap||maxUses==='1'));
    check(clean(note)&&Array.from(note).length<=120&&iso(Date.parse(expiresAt))===expiresAt);
    check(values.has('--bound-email')===bootstrap);
    const body={maxUses:Number(maxUses),expiresAt,note,bootstrap};
    if(bootstrap){
      body.boundEmail=email(values.get('--bound-email'));
      check(body.boundEmail&&await read('请再次输入绑定邮箱 '+body.boundEmail+' 以确认旧空间归属 ')===body.boundEmail);
    }
    return body;
  }
  if(list){
    const after=values.get('--after');
    if(after===undefined)return {};
    check(uuid(after));
    return {after};
  }
  const id=values.get('--id');
  check(uuid(id));
  if(command!=='user-reset')return {id};
  const newPassword=await read('新密码 ');
  check(password(newPassword));
  return {id,newPassword};
}

// IO injection is only for in-process tests. The executable always checks
// the real terminal before requesting a one-time secret.
async function main(argv,io={}){
  const {env=process.env,read=hidden,tty=process.stdout.isTTY===true,
    write=s=>process.stdout.write(s+'\n'),warn=s=>process.stderr.write(s+'\n')}=io;
  const [command,...args]=argv;
  const {originOK,validSecret}=await import('./src/common.js');
  const origin=env.ADMIN_ORIGIN;
  let body,secret;
  try{
    if(!commands.has(command)||!originOK(origin)||issued.has(command)&&!tty)throw Error();
    body=await parse(command,args,read);
    secret=env.ADMIN_SECRET??await read('管理密钥 ');
    if(!secret||/[\s,]/.test(secret))throw Error();
  }catch{warn('invalid_request');return 2;}
  try{
    const response=await fetch(origin+'/api/admin/'+commands.get(command),{
      method:'POST',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    const data=await response.json();
    if(!response.ok){
      const allowed=['not_found','admin_forbidden','rate_limited','unavailable','bootstrap_unavailable','state_changed',
        'invalid_request','invalid_email','weak_password','internal_error','forbidden_origin','invalid_json'];
      warn(allowed.includes(data?.error)?data.error:'invalid_response');
      return 1;
    }
    if(issued.has(command)){
      const invite=command==='invite-create';
      const code=invite?data.inviteCode:data.recoveryCode;
      if(!validSecret(code,invite?'mi_':'mr_'))throw Error();
      write(JSON.stringify(invite?{id:data.invite.id,inviteCode:code}:{ok:true,recoveryCode:code}));
    }else if(command.endsWith('-list')){
      const keys=command==='user-list'?['id','username','email','emailVerified','disabled','legacyOwner','createdAt']:
        ['id','maxUses','used','expiresAt','note','bootstrap','boundEmail','revokedAt'];
      write(JSON.stringify(data,[...keys,'items','next']));
    }else if(data.ok===true)write('{"ok":true}');
    else throw Error();
    return 0;
  }catch{warn('network_error');return 1;}
}
if(require.main===module)main(process.argv.slice(2)).then(code=>{process.exitCode=code;});
module.exports={main};
