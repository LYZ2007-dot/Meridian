import {bearer,check,clean,day,digest,email,fail,fields,iso,minute,requireBootstrap,secret,utf8,uuid} from './common.js';
import {constraint,first,guarded,ipKey,rate,rejected} from './database.js';
import {invalidate,newPassword,publicUser} from './auth.js';

export const paths=['invites/create','invites/list','invites/revoke','users/list','users/disable',
  'users/enable','users/reset-password','users/rotate-recovery'];
const publicInvite=i=>({id:i.id,maxUses:i.max_uses,used:i.used,expiresAt:iso(i.expires_at),note:i.note,
  bootstrap:!!i.bootstrap,boundEmail:i.bound_email,revokedAt:i.revoked_at===null?null:iso(i.revoked_at)});
const adminUser=u=>({...publicUser(u),disabled:u.disabled_at!==null,legacyOwner:u.space_id==='personal-plan',createdAt:iso(u.created_at)});

async function createInvite(o,b){
  fields(b,['maxUses','expiresAt','note','bootstrap'],b?.bootstrap===true?['boundEmail']:[]);
  const {maxUses,expiresAt,note,bootstrap}=b;
  if(bootstrap)requireBootstrap(o);
  const expiry=Date.parse(expiresAt);
  check(Number.isSafeInteger(expiry)&&iso(expiry)===expiresAt&&clean(note)&&Array.from(note).length<=120);
  check(Number.isInteger(maxUses)&&maxUses>=1&&maxUses<=(bootstrap?1:100));
  const bound=bootstrap&&b.boundEmail?email(b.boundEmail):null;
  if(bootstrap)check(bound,'invalid_email');
  const id=crypto.randomUUID(), inviteCode=secret('mi_');
  const hash=await digest(inviteCode), time=o.now();
  check(expiry>time&&expiry-time<=(bootstrap?30*minute:365*day));
  const conditions=bootstrap?[["NOT EXISTS(SELECT 1 FROM users WHERE space_id='personal-plan')"]]:[['1']];
  try{
    await guarded(o.db,conditions,[[`INSERT INTO invites(id,code_hash,max_uses,expires_at,created_at,note,bootstrap,bound_email)
      VALUES(?,?,?,?,?,?,?,?)`,id,hash,maxUses,expiry,time,note,Number(bootstrap),bound]]);
  }catch(e){
    if(bootstrap&&(rejected(e)||constraint(e,/UNIQUE constraint failed: invites\.bootstrap/i)))fail(409,'bootstrap_unavailable');
    throw e;
  }
  return {invite:{id,maxUses,used:0,expiresAt,note,bootstrap,boundEmail:bound,revokedAt:null},inviteCode};
}
export async function admin(o,req,path,b){
  const supplied=await digest(bearer(req)||''), expected=await digest(o.adminSecret);
  if(!o.timingSafeEqual(utf8(supplied),utf8(expected))){
    await rate(o,'admin','ip',ipKey(o.ip),30,15*minute);
    fail(403,'admin_forbidden');
  }
  await rate(o,'admin','key','admin',120,minute);
  if(path==='invites/create')return createInvite(o,b);
  if(path.endsWith('/list')){
    fields(b,[],['after']);
    if(b.after!==undefined)check(uuid(b.after));
    const invites=path==='invites/list';
    const rows=await o.db.all(`SELECT * FROM ${invites?'invites':'users'} WHERE id>? ORDER BY id LIMIT 51`,b.after??'');
    return {items:rows.slice(0,50).map(invites?publicInvite:adminUser),next:rows.length>50?rows[49].id:null};
  }
  const reset=path==='users/reset-password';
  fields(b,reset?['id','newPassword']:['id']);
  check(uuid(b.id));
  if(path==='invites/revoke'){
    if(!await first(o.db,'UPDATE invites SET revoked_at=COALESCE(revoked_at,?) WHERE id=? RETURNING id',o.now(),b.id))
      fail(404,'not_found');
    return {ok:true};
  }
  const user=await first(o.db,'SELECT * FROM users WHERE id=?',b.id);
  if(!user)fail(404,'not_found');
  if(path==='users/enable'){
    if(user.disabled_at!==null&&!await first(o.db,`UPDATE users SET disabled_at=NULL,updated_at=?
        WHERE id=? AND disabled_at=? AND auth_version=? RETURNING id`,o.now(),b.id,user.disabled_at,user.auth_version))
      fail(409,'state_changed');
    return {ok:true};
  }
  if(path==='users/disable'){
    if(user.disabled_at===null)await invalidate(o,user,{admin:true,disable:true});
    return {ok:true};
  }
  const recoveryCode=secret('mr_');
  await invalidate(o,user,{admin:true,recovery:await digest(recoveryCode),
    credentials:reset?await newPassword(o,b.newPassword):undefined});
  return {ok:true,recoveryCode};
}
