import {Failure,unauthorized,check,day,encode,email,fail,hmac,hour,minute,random,requireBootstrap,utf8} from './common.js';
import {activeSession,recheck,bucket,claimSlot,first,guarded,limited,rate,rejected} from './database.js';

const subjects={register:'Meridian 注册验证码',reset:'Meridian 重置密码验证码',verify:'Meridian 邮箱验证码'};
class ResendFailure extends Failure {
  constructor(status){
    super(503,'unavailable');
    this.providerStatus=status;
  }
}
function failureCode(error){
  if(error instanceof ResendFailure)return 'http_'+error.providerStatus;
  // Never log arbitrary provider messages, exception names or response bodies.
  const name=error?.name;
  return ['TypeError','TimeoutError','AbortError'].includes(name)?name:'Error';
}
export function resend(apiKey,from){
  if(!apiKey)return null;
  const address=/^(?:[^<>\r\n]*<([^<>]+)>|([^<>]+))$/.exec(from||'');
  if(!address||/[\r\n]/.test(from)||!email(address[1]||address[2])||/\s/.test(apiKey))fail(503,'unavailable');
  return {async send({to,purpose,code,challengeId}){
    check(Object.hasOwn(subjects,purpose));
    const subject=subjects[purpose];
    const response=await fetch('https://api.resend.com/emails',{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+apiKey,'User-Agent':'Meridian/2.0','Content-Type':'application/json','Idempotency-Key':challengeId},
      body:JSON.stringify({from,to:[to],subject,text:`${subject}为 ${code}，10 分钟内有效。如非本人操作，请忽略此邮件。`})
    });
    await response.body?.cancel();
    if(!response.ok)throw new ResendFailure(response.status);
  }};
}

export function inviteTest(invite,time){
  return [`EXISTS(SELECT 1 FROM invites WHERE id=? AND code_hash=? AND revoked_at IS NULL
    AND used<max_uses AND expires_at>? AND bootstrap=? AND bound_email IS ?
    AND (bootstrap=0 OR NOT EXISTS(SELECT 1 FROM users WHERE space_id='personal-plan')))`,
    invite.id,invite.code_hash,time,invite.bootstrap,invite.bound_email];
}
export async function invitation(o,hash,address){
  const row=await first(o.db,`SELECT * FROM invites WHERE code_hash=? AND revoked_at IS NULL AND used<max_uses
    AND expires_at>? AND (bootstrap=0 OR (bound_email=? AND NOT EXISTS(SELECT 1 FROM users WHERE space_id='personal-plan')))`,
    hash,o.now(),address);
  if(!row)fail(403,'invalid_invite');
  if(row.bootstrap)requireBootstrap(o);
  return row;
}

export function digits(){
  let n;
  do{n=crypto.getRandomValues(new Uint32Array(1))[0];}while(n>=4294000000);
  return String(n%1000000).padStart(6,'0');
}
const codeHash=(o,row,code)=>hmac(o.authPepper,[row.purpose,row.email,row.invite_id,row.id,row.salt,code]);
const live=`status='sent' AND attempts<5 AND consumed_at IS NULL AND expires_at>?`;
export const codeTest=(row,time)=>[`EXISTS(SELECT 1 FROM email_codes WHERE id=? AND email=? AND purpose=?
  AND invite_id IS ? AND user_id IS ? AND auth_version IS ? AND code_hash=? AND ${live})`,
  row.id,row.email,row.purpose,row.invite_id,row.user_id,row.auth_version,row.code_hash,time];
export const spend=(row,time)=>["UPDATE email_codes SET status='spent',consumed_at=? WHERE id=?",time,row.id];

export async function verify(o,purpose,address,code,invite,user){
  const row=await first(o.db,'SELECT * FROM email_codes WHERE email=? AND purpose=?',address,purpose);
  const candidate=await codeHash(o,row||{purpose,email:address,id:'',invite_id:null,salt:''},code??'');
  const equal=o.timingSafeEqual(utf8(candidate),utf8(row?.code_hash??'0'.repeat(64)));
  const time=o.now();
  if(row&&row.status==='sent'&&row.attempts<5&&row.consumed_at===null&&row.expires_at>time&&
    row.invite_id===(invite?.id??null)&&row.user_id===(user?.id??null)&&row.auth_version===(user?.auth_version??null)){
    if(equal&&typeof code==='string'&&/^\d{6}$/.test(code))return row;
    await o.db.all(`UPDATE email_codes SET attempts=attempts+1,
      status=CASE WHEN attempts=4 THEN 'spent' ELSE status END,
      consumed_at=CASE WHEN attempts=4 THEN ? ELSE NULL END WHERE id=? AND ${live} RETURNING attempts`,time,row.id,time);
  }
  fail(400,purpose==='reset'?'invalid_reset':'invalid_code');
}

const budgets=(purpose,time)=>[
  [time-day,90,''],[time-31*day,2700,''],
  ...(purpose==='register'?[[time-day,60," AND purpose='register'"]]:[])
];
const coolTest=(key,time)=>['NOT EXISTS(SELECT 1 FROM auth_rate_limits WHERE bucket=? AND reset_at>?)',key,time];
const coolWrite=(key,time)=>[`INSERT INTO auth_rate_limits(bucket,count,reset_at) VALUES(?,1,?)
  ON CONFLICT(bucket) DO UPDATE SET count=1,reset_at=excluded.reset_at`,key,time+minute];
async function explainLimit(o,purpose,key){
  const time=o.now();
  const row=await first(o.db,'SELECT reset_at FROM auth_rate_limits WHERE bucket=?',key);
  let wait=(row?.reset_at??time)-time;
  for(const [start,max,condition] of budgets(purpose,time)){
    const full=await first(o.db,`SELECT created_at FROM mail_reservations WHERE created_at>?${condition}
      ORDER BY created_at DESC LIMIT 1 OFFSET ?`,start,max-1);
    if(full)wait=Math.max(wait,full.created_at-start);
  }
  if(wait>0)limited(wait);
  fail(409,'state_changed');
}
const ownerTest=(user,purpose)=>[`EXISTS(SELECT 1 FROM users WHERE id=? AND email=? AND auth_version=?
  AND disabled_at IS NULL AND email_verified_at IS ${purpose==='reset'?'NOT ':''}NULL)`,user.id,user.email,user.auth_version];

async function reserve(o,purpose,address,{key,invite,user,p,resetAt}){
  const row={id:crypto.randomUUID(),purpose,email:address,invite_id:invite?.id??null,salt:encode(random(16))};
  const code=digits();
  const hash=await codeHash(o,row,code);
  if(!user&&!invite)return; // Reset for an unknown address performs the same HMAC.
  const time=o.now();
  const tests=now=>[
    invite?inviteTest(invite,now):ownerTest(user,purpose),
    ...(p?[activeSession(p,now)]:[]),
    // Check the foreground claim both in tx_guard and just before delivery.
    ...(purpose==='reset'?[['EXISTS(SELECT 1 FROM auth_rate_limits WHERE bucket=? AND reset_at=?)',key,resetAt]]:[])
  ];
  const conditions=tests(time);
  const writes=[];
  if(purpose!=='reset'){
    conditions.push(coolTest(key,time));
    writes.push(coolWrite(key,time));
  }
  for(const [start,max,condition] of budgets(purpose,time))
    conditions.push([`(SELECT count(*) FROM mail_reservations WHERE created_at>?${condition})<?`,start,max]);
  writes.push(['INSERT INTO mail_reservations(id,purpose,created_at) VALUES(?,?,?)',row.id,purpose,time],
    [`INSERT INTO email_codes(id,email,purpose,invite_id,user_id,auth_version,salt,code_hash,created_at,expires_at,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,'pending') ON CONFLICT(email,purpose) DO UPDATE SET
      id=excluded.id,invite_id=excluded.invite_id,user_id=excluded.user_id,auth_version=excluded.auth_version,
      salt=excluded.salt,code_hash=excluded.code_hash,created_at=excluded.created_at,expires_at=excluded.expires_at,
      status='pending',attempts=0,consumed_at=NULL`,
    row.id,address,purpose,row.invite_id,user?.id??null,user?.auth_version??null,row.salt,hash,time,time+10*minute]);
  try{await guarded(o.db,conditions,writes);}
  catch(e){
    if(!rejected(e))throw e;
    if(purpose==='reset')return;
    if(invite)await invitation(o,invite.code_hash,address);
    if(p&&!await recheck(o,p))unauthorized();
    if(p&&await first(o.db,'SELECT 1 FROM users WHERE id=? AND email_verified_at IS NOT NULL',p.userId))fail(409,'already_verified');
    await explainLimit(o,purpose,key);
  }
  return async()=>{
    const now=o.now(), checks=tests(now);
    const ready=await first(o.db,`SELECT 1 FROM email_codes WHERE id=? AND status='pending' AND expires_at>?
      AND ${checks.map(c=>c[0]).join(' AND ')}`,row.id,now,...checks.flatMap(c=>c.slice(1)));
    let status='failed';
    if(ready){
      try{
        await o.mailer.send({to:address,purpose,code,challengeId:row.id,expiresIn:600});
        status='sent';
      }catch(error){
        console.error('meridian_mail_failed',purpose,failureCode(error));
      }
    }
    await o.db.all("UPDATE email_codes SET status=? WHERE id=? AND status='pending' RETURNING id",status,row.id);
  };
}

export async function sendCode(o,purpose,address,invite,user,p){
  const reset=purpose==='reset';
  if(!await rate(o,'send','email',address,5,hour,reset))return;
  if(invite)await rate(o,'send','invite',invite.id,10,hour);
  const key=await bucket(o,'send','cooldown',address);
  if(reset){
    const claim=await claimSlot(o.db,key,o.now(),1,minute);
    if(!claim)return;
    o.background(async()=>{
      const owner=await first(o.db,'SELECT * FROM users WHERE email=? AND disabled_at IS NULL AND email_verified_at IS NOT NULL',address);
      const send=await reserve(o,purpose,address,{key,user:owner,resetAt:claim.reset_at});
      if(send)await send();
    });
  }else{
    const send=await reserve(o,purpose,address,{key,invite,user,p});
    o.background(send);
  }
}
