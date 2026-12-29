import {bearer,check,day,decode,digest,email,encode,fail,fields,hex,hour,identifier,iso,minute,
  password,random,secret,unauthorized,username,utf8,validSecret} from './common.js';
import {activeSession,constraint,first,guarded,ipKey,principal,rate,rejected,session,ticketInsert} from './database.js';
import {codeTest,invitation,inviteTest,sendCode,spend,verify} from './mail.js';

export const publicUser=u=>({id:u.id,username:u.username,email:u.email,emailVerified:u.email_verified_at!==null});
const sessionLife=30*day;
const ok={ok:true};
const accepted={ok:true,retryAfter:60};
export const actions=['send-register-code','register','login','me','logout','logout-all','change-password',
  'send-reset-code','reset-password','send-verify-code','verify-email','ws-ticket'];
const authenticated=['me','logout','logout-all','change-password','send-verify-code','verify-email','ws-ticket'];
const ipCaps={
  login:[30,15*minute],register:[12,15*minute],send:[15,hour],'reset-password':[15,15*minute],
  'change-password':[20,15*minute],'verify-email':[20,15*minute],'ws-ticket':[240,minute]
};
export async function account(o,req){
  const token=bearer(req);
  const row=validSecret(token,'ms_')&&await session(o,await digest(token));
  const p=principal(row);
  if(!p)unauthorized();
  return {p,user:row};
}
export async function newPassword(o,value){
  check(password(value),'weak_password');
  const salt=random(16);
  return {hash:hex(await o.kdf(utf8(value),salt)),salt:encode(salt)};
}
async function matches(o,user,value){
  const valid=password(value,1);
  const usable=user&&user.disabled_at===null;
  const hash=await o.kdf(utf8(valid?value:'invalid'),usable?decode(user.password_salt):new Uint8Array(16));
  return o.timingSafeEqual(utf8(hex(hash)),utf8(usable?user.password_hash:'0'.repeat(64)))&&valid&&usable;
}
const invalidCredentials=()=>fail(401,'invalid_credentials');
const invalidReset=()=>fail(400,'invalid_reset');
const invalidCode=()=>fail(400,'invalid_code');
async function find(o,value,action,max){
  const key=identifier(value);
  await rate(o,action,key?'identifier':'invalid_identifier',key||ipKey(o.ip),max,15*minute);
  const row=await first(o.db,`SELECT * FROM users WHERE ${value.includes('@')?'email':'username_key'}=?`,key||'');
  if(row&&!await rate(o,action,'user',row.id,max,15*minute,true)){
    if(action==='login')invalidCredentials();
    invalidReset();
  }
  return row;
}
async function login(o,b){
  fields(b,['identifier','password']);
  const row=await find(o,b.identifier,'login',10);
  if(!await matches(o,row,b.password))invalidCredentials();
  const token=secret('ms_'), hash=await digest(token), time=o.now();
  const created=await first(o.db,`INSERT INTO sessions(id,token_hash,user_id,auth_version,created_at,expires_at)
    SELECT ?,?,id,auth_version,?,? FROM users WHERE id=? AND disabled_at IS NULL AND auth_version=? AND password_hash=?
    RETURNING id`,crypto.randomUUID(),hash,time,time+sessionLife,row.id,row.auth_version,row.password_hash);
  if(!created)invalidCredentials();
  return {user:publicUser(row),token};
}
function addressOf(value){
  const address=email(value);
  check(address,'invalid_email');
  return address;
}
async function getInvite(o,value,address){
  const code=value.trim();
  if(!validSecret(code,'mi_'))fail(403,'invalid_invite');
  return invitation(o,await digest(code),address);
}
async function register(o,b){
  fields(b,['username','email','password','inviteCode'],o.mailer?['code']:[]);
  const name=username(b.username), address=addressOf(b.email);
  check(name,'invalid_username');
  check(password(b.password),'weak_password');
  await rate(o,'register','email',address,5,15*minute);
  const invite=await getInvite(o,b.inviteCode,address);
  await rate(o,'register','invite',invite.id,30,hour);
  const challenge=o.mailer&&await verify(o,'register',address,b.code,invite);
  const id=crypto.randomUUID(), space=invite.bootstrap?'personal-plan':'user:'+id;
  const {hash,salt}=await newPassword(o,b.password);
  const recoveryCode=secret('mr_'), token=secret('ms_');
  const recovery=await digest(recoveryCode), sessionHash=await digest(token);
  const time=o.now();
  const tests=[inviteTest(invite,time)], statements=[
    [`INSERT INTO users(id,username,username_key,email,email_verified_at,space_id,invite_id,
      password_hash,password_salt,recovery_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,name,name.toLowerCase(),address,challenge?time:null,space,invite.id,hash,salt,recovery,time,time],
    ['UPDATE invites SET used=used+1 WHERE id=?',invite.id]
  ];
  if(challenge){
    tests.push(codeTest(challenge,time));
    statements.push(spend(challenge,time));
  }
  statements.push([`INSERT INTO sessions(id,token_hash,user_id,auth_version,created_at,expires_at)
    VALUES(?,?,?,1,?,?)`,crypto.randomUUID(),sessionHash,id,time,time+sessionLife]);
  try{await guarded(o.db,tests,statements);}
  catch(e){
    if(constraint(e,/UNIQUE constraint failed: users\.(username_key|email)/i))fail(409,'registration_unavailable');
    if(!rejected(e))throw e;
    await invitation(o,invite.code_hash,address);
    if(challenge)invalidCode();
    fail(409,'registration_unavailable');
  }
  return {user:{id,username:name,email:address,emailVerified:!!challenge},token,recoveryCode};
}

export async function disconnect(o,spaceId,target){
  try{await o.close(spaceId,target);}catch{/* Broadcast authorization is independent of active eviction. */}
}

// All version changes share one CAS, including administrator actions. Re-read
// the precise session or challenge inside this transaction before spending it.
export async function invalidate(o,user,{p,credentials,recovery,oldRecovery,challenge,disable,admin}={}){
  const assignments=['auth_version=auth_version+1','updated_at=?'];
  const params=[];
  if(credentials){
    assignments.push('password_hash=?','password_salt=?');
    params.push(credentials.hash,credentials.salt);
  }
  if(recovery){
    assignments.push('recovery_hash=?');
    params.push(recovery);
  }
  const time=o.now();
  if(disable){assignments.push('disabled_at=?');params.push(time);}
  const tests=[[`EXISTS(SELECT 1 FROM users WHERE id=? AND auth_version=? AND disabled_at IS ?
    AND password_hash=? AND recovery_hash=? ${challenge?'AND email_verified_at IS NOT NULL':''})`,
    user.id,user.auth_version,admin?user.disabled_at:null,user.password_hash,oldRecovery??user.recovery_hash]];
  if(p)tests.push(activeSession(p,time));
  if(challenge)tests.push(codeTest(challenge,time));
  try{
    await guarded(o.db,tests,[
      [`UPDATE users SET ${assignments.join(',')} WHERE id=?`,time,...params,user.id],
      ...(challenge?[spend(challenge,time)]:[])
    ]);
  }catch(e){
    if(!rejected(e))throw e;
    if(admin)fail(409,'state_changed');
    if(p)unauthorized();
    invalidReset();
  }
  await disconnect(o,user.space_id,{userId:user.id,through:user.auth_version,code:disable?4403:4401});
}
async function reset(o,b){
  const byMail=b?.method==='email';
  check(byMail||b?.method==='recovery');
  fields(b,['method','newPassword',...(byMail?['email','code']:['identifier','recoveryCode'])]);
  if(byMail&&!o.mailer)fail(409,'email_disabled');
  check(password(b.newPassword),'weak_password');
  const row=await find(o,byMail?addressOf(b.email):b.identifier,'reset-password',8);
  let challenge,oldRecovery;
  if(byMail){
    challenge=await verify(o,'reset',email(b.email),b.code,null,row);
    if(row?.email_verified_at==null)invalidReset();
  }else{
    const code=b.recoveryCode.trim();
    oldRecovery=await digest(code);
    if(!o.timingSafeEqual(utf8(oldRecovery),utf8(row?.recovery_hash??'0'.repeat(64)))||!validSecret(code,'mr_'))invalidReset();
  }
  if(!row||row.disabled_at!==null)invalidReset();
  const credentials=await newPassword(o,b.newPassword), recoveryCode=secret('mr_');
  await invalidate(o,row,{credentials,recovery:await digest(recoveryCode),oldRecovery,challenge});
  return {ok:true,recoveryCode};
}
async function verifyAddress(o,user,p,b){
  fields(b,[],['code']);
  const challenge=await verify(o,'verify',user.email,b.code,null,user);
  const time=o.now();
  try{
    await guarded(o.db,[activeSession(p,time),codeTest(challenge,time),
      ['EXISTS(SELECT 1 FROM users WHERE id=? AND email_verified_at IS NULL AND email=?)',user.id,user.email]],
    [['UPDATE users SET email_verified_at=?,updated_at=? WHERE id=?',time,time,user.id],spend(challenge,time)]);
  }catch(e){
    if(!rejected(e))throw e;
    const current=await session(o,p.sessionId,true);
    if(!current)unauthorized();
    if(current.email_verified_at!==null)fail(409,'already_verified');
    invalidCode();
  }
  return {user:{...publicUser(user),emailVerified:true}};
}

export async function auth(o,req,action,b){
  const group=action.startsWith('send-')?'send':action;
  if(ipCaps[group])await rate(o,group,'ip',ipKey(o.ip),...ipCaps[group]);
  const {p,user}=authenticated.includes(action)?await account(o,req):{};
  if((group==='send'||action==='verify-email')&&!o.mailer)fail(409,'email_disabled');
  if(['send-verify-code','verify-email'].includes(action)&&user.email_verified_at!==null)fail(409,'already_verified');
  if(['change-password','verify-email'].includes(action))await rate(o,action,'user',user.id,5,15*minute);
  switch(action){
    case 'send-register-code':{
      fields(b,['email','inviteCode']);
      const address=addressOf(b.email);
      await sendCode(o,'register',address,await getInvite(o,b.inviteCode,address));
      return accepted;
    }
    case 'register':return register(o,b);
    case 'login':return login(o,b);
    case 'me':return {user:publicUser(user),expiresAt:iso(p.expiresAtMs)};
    case 'logout':{
      fields(b);
      const time=o.now();
      const [sql,...args]=activeSession(p,time);
      if(!await first(o.db,`UPDATE sessions SET revoked_at=? WHERE id=? AND ${sql} RETURNING id`,time,p.sessionId,...args))
        unauthorized();
      await disconnect(o,p.spaceId,{sessionId:p.sessionId,code:4401});
      return ok;
    }
    case 'logout-all':
      fields(b);
      await invalidate(o,user,{p});
      return ok;
    case 'change-password':
      fields(b,['currentPassword','newPassword']);
      check(password(b.newPassword),'weak_password');
      if(!await matches(o,user,b.currentPassword))invalidCredentials();
      await invalidate(o,user,{p,credentials:await newPassword(o,b.newPassword)});
      return ok;
    case 'send-reset-code':
      fields(b,['email']);
      await sendCode(o,'reset',addressOf(b.email));
      return accepted;
    case 'reset-password':return reset(o,b);
    case 'send-verify-code':
      fields(b);
      await sendCode(o,'verify',user.email,null,user,p);
      return accepted;
    case 'verify-email':return verifyAddress(o,user,p,b);
    case 'ws-ticket':{
      fields(b);
      if(o.planMaintenance)fail(503,'unavailable');
      await rate(o,'ws-ticket','session',p.sessionId,12,minute);
      const ticket=secret('mw_'), hash=await digest(ticket);
      if(!await first(o.db,...ticketInsert(p,hash,o.now())))unauthorized();
      return {ticket,expiresIn:30};
    }
  }
  fail(404,'not_found');
}
