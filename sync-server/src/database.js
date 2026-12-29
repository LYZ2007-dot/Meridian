import {day,fail,hmac,uuid} from './common.js';

// Statements are [SQL, ...boundValues]. Node implements the same two primitives
// with DatabaseSync. No transaction crosses a network or await boundary there.
export function d1(binding){
  const prepare=([sql,...args])=>args.length?binding.prepare(sql).bind(...args):binding.prepare(sql);
  return {
    all:async(...query)=>(await prepare(query).all()).results,
    batch:queries=>binding.batch(queries.map(prepare))
  };
}
export const first=async(db,...query)=>(await db.all(...query))[0];
export async function guarded(db,conditions,statements){
  const tests=conditions.map(([sql])=>'('+sql+')').join(' AND ');
  await db.batch([
    [`INSERT INTO tx_guard(ok) SELECT CASE WHEN ${tests} THEN 1 ELSE 0 END`,...conditions.flatMap(q=>q.slice(1))],
    ...statements,
    ['DELETE FROM tx_guard']
  ]);
}
export function constraint(e,pattern){
  return pattern.test(String(e?.message)+' '+String(e?.cause?.message));
}
export const rejected=e=>constraint(e,/CHECK constraint failed:\s*ok\s*=\s*1/i);

export function checkSchema(db){
  // A missing migration must not leave a partially usable authentication API.
  return db.all(`SELECT 1 FROM invites,users,sessions,tx_guard,email_codes,
    auth_rate_limits,mail_reservations,ws_tickets LIMIT 0`);
}
export async function cleanup({db,now}){
  const time=now();
  for(const [table,column,cutoff] of [
    ['ws_tickets','expires_at',time],['sessions','expires_at',time],['email_codes','expires_at',time],
    ['auth_rate_limits','reset_at',time],['mail_reservations','created_at',time-31*day]
  ]){
    await db.all(`DELETE FROM ${table} WHERE rowid IN
      (SELECT rowid FROM ${table} WHERE ${column}<=? ORDER BY ${column} LIMIT 100)`,cutoff);
  }
}

export function ipKey(addr){
  if(!addr||addr.includes('%')||!/^[\da-f:.]+$/i.test(addr))return 'unknown';
  try{
    if(!addr.includes(':'))return new URL('http://'+addr).hostname;
    // URL canonicalizes IPv6, including the dotted suffix of v4-mapped IPs.
    const address=new URL('http://['+addr+']').hostname.slice(1,-1);
    const [left,right]=address.split('::');
    const head=left?left.split(':'):[], tail=right?right.split(':'):[];
    const parts=[...head,...Array(8-head.length-tail.length).fill('0'),...tail];
    if(parts.slice(0,6).join(':')==='0:0:0:0:0:ffff')
      return parts.slice(6).flatMap(x=>[parseInt(x,16)>>8,parseInt(x,16)&255]).join('.');
    return parts.slice(0,4).join(':')+'::/64';
  }catch{return 'unknown';}
}
export const bucket=(o,action,dimension,key)=>hmac(o.authPepper,[action,dimension,key]);
export function limited(ms){
  fail(429,'rate_limited',{'Retry-After':String(Math.max(1,Math.ceil(ms/1000)))});
}
export function claimSlot(db,name,time,max,duration){
  return first(db,`INSERT INTO auth_rate_limits(bucket,count,reset_at) VALUES(?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET
        count=CASE WHEN reset_at<=? THEN 1 ELSE count+1 END,
        reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END
      WHERE count<? OR reset_at<=? RETURNING reset_at`,name,time+duration,time,time,max,time);
}
export async function rate(o,action,dimension,key,max,duration,hidden=false){
  const name=await bucket(o,action,dimension,key);
  const time=o.now();
  if(await claimSlot(o.db,name,time,max,duration))return true;
  if(hidden)return false;
  const existing=await first(o.db,'SELECT reset_at FROM auth_rate_limits WHERE bucket=?',name);
  limited((existing?.reset_at??time)-o.now());
}

const join=`FROM sessions s JOIN users u ON u.id=s.user_id`;
const active=`s.revoked_at IS NULL AND s.expires_at>? AND u.disabled_at IS NULL AND u.auth_version=s.auth_version`;
export const activeSession=(p,time)=>[`EXISTS(SELECT 1 ${join} WHERE ${active}
  AND s.id=? AND u.id=? AND u.space_id=? AND u.auth_version=?)`,time,p.sessionId,p.userId,p.spaceId,p.authVersion];

export const sameSession=(p,r)=>p&&r&&p.userId===r.userId&&p.spaceId===r.spaceId&&
  p.sessionId===r.sessionId&&p.authVersion===r.authVersion&&p.expiresAtMs===r.expiresAtMs;
export function principal(row){
  if(!row||!uuid(row.id)||!uuid(row.session_id)||
     !['personal-plan','user:'+row.id].includes(row.space_id))return null;
  return {kind:'account',userId:row.id,sessionId:row.session_id,spaceId:row.space_id,
    authVersion:row.auth_version,expiresAtMs:row.expires_at};
}
export async function session(o,value,byId=false){
  return first(o.db,`SELECT u.*,s.id AS session_id,s.expires_at ${join}
    WHERE s.${byId?'id':'token_hash'}=? AND ${active}`,value,o.now());
}
export async function recheck(o,p,writing=false){
  if(p.kind==='token'){
    if(o.authMode==='account')return false;
    if(o.authMode==='token')return true;
    const owner=await first(o.db,"SELECT disabled_at FROM users WHERE space_id='personal-plan'");
    if(writing&&(owner||!o.planMaintenance&&o.legacyAccess!=='readwrite'))fail(403,'legacy_read_only');
    return owner?.disabled_at==null;
  }
  return sameSession(p,principal(await session(o,p.sessionId,true)))&&p.expiresAtMs>o.now();
}
export const ticketInsert=(p,hash,time)=>[`INSERT INTO ws_tickets(ticket_hash,session_id,space_id,created_at,expires_at)
  SELECT ?,s.id,u.space_id,?,? ${join} WHERE s.id=? AND u.space_id=? AND ${active} RETURNING session_id`,
  hash,time,time+30000,p.sessionId,p.spaceId,time];
export const ticketDelete=(hash,time)=>[`DELETE FROM ws_tickets WHERE ticket_hash=? AND expires_at>?
  AND EXISTS(SELECT 1 ${join} WHERE s.id=ws_tickets.session_id AND u.space_id=ws_tickets.space_id AND ${active})
  RETURNING space_id,session_id`,hash,time,time];
export function subscribers(o,ids){
  return o.db.all(`SELECT u.id,u.space_id,u.auth_version,u.disabled_at,s.id AS session_id,s.expires_at,s.revoked_at,
    s.auth_version AS version ${join} WHERE s.id IN (${ids.map(()=>'?').join(',')})`,...ids);
}
