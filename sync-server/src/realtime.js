import {check,digest,fail,validSecret} from './common.js';
import {first,principal,sameSession,session,subscribers,ticketDelete} from './database.js';

export const invalidTicket=()=>fail(401,'invalid_ticket');
export async function consumeTicket(o,request,url){
  if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket')
    fail(426,'upgrade_required',{'Sec-WebSocket-Version':'13'});
  if(['Authorization','Cookie','Sec-WebSocket-Protocol'].some(name=>request.headers.has(name)))
    fail(400,'invalid_upgrade');
  check([...url.searchParams].length<=1&&[...url.searchParams.keys()].every(name=>name==='ticket'));
  const ticket=url.searchParams.get('ticket');
  if(!o.db||!validSecret(ticket,'mw_'))invalidTicket();
  const hash=await digest(ticket);
  const row=await first(o.db,...ticketDelete(hash,o.now()));
  if(!row)invalidTicket();
  const p=principal(await session(o,row.session_id,true));
  if(!p||p.spaceId!==row.space_id)invalidTicket();
  return p;
}
export function closeSocket(ws,code){
  try{ws.close(code);}catch{/* An already closed peer is harmless. */}
}
export const validClose=code=>(code>=1000&&code<=1014&&![1004,1005,1006].includes(code))||(code>=3000&&code<5000);

export const socketLimit=32;
// Count again synchronously immediately before accepting. Other upgrades
// can complete while we await D1, and a closing DO socket can remain listed.
export function requireCapacity(peers){
  let open=0;
  for(const ws of peers){
    if(ws.readyState===1&&++open>=socketLimit)fail(503,'too_many_streams',{'Retry-After':'30'});
  }
}
function sockets(peers,space){
  const entries=[];
  for(const ws of peers){
    if(ws.readyState!==1){closeSocket(ws,1001);continue;}
    try{
      const p=ws.deserializeAttachment();
      if(p?.spaceId===space&&p.sessionId){entries.push([ws,p]);continue;}
    }catch{/* Missing or unreadable attachment. */}
    closeSocket(ws,4401);
  }
  return entries;
}
export function evict(peers,space,target){
  for(const [ws,p] of sockets(peers,space)){
    if(target.sessionId?p.sessionId===target.sessionId:p.userId===target.userId&&p.authVersion<=target.through)
      closeSocket(ws,target.code);
  }
}
function invalidated(row,p,time){
  if(row?.disabled_at!=null)return 4403;
  if(!row||row.revoked_at!==null||row.version!==row.auth_version||
    !sameSession(p,principal(row))||p.expiresAtMs<=time)return 4401;
}
export async function checkAccepted(o,p,ws){
  try{
    const [row]=await subscribers(o,[p.sessionId]);
    const code=invalidated(row,p,o.now());
    if(!code)return ws.readyState===1;
    closeSocket(ws,code);
  }catch{closeSocket(ws,1011);}
  return false;
}
export async function revalidatePeers(o,peers,space,message){
  const entries=sockets(peers,space);
  if(!entries.length)return;
  const ids=[...new Set(entries.map(([,p])=>p.sessionId))];
  let rows;
  try{rows=await subscribers(o,ids);}
  catch(e){
    for(const [ws] of entries)closeSocket(ws,1011);
    throw e;
  }
  for(const [ws,p] of entries){
    try{
      const row=rows.find(r=>r.session_id===p.sessionId);
      const code=invalidated(row,p,o.now());
      if(code)closeSocket(ws,code);
      else if(message&&ws.readyState===1)ws.send(message);
    }catch{closeSocket(ws,1011);}
  }
}
export function broadcast(o,peers,space,update){
  const message=JSON.stringify({type:'plan_updated',rev:update.rev,updatedAt:update.updatedAt});
  return revalidatePeers(o,peers,space,message);
}
