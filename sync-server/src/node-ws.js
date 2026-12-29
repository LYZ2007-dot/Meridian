import {createHash} from 'node:crypto';
import {error,route} from './protocol.js';
import {recheck} from './database.js';
import {checkAccepted,requireCapacity,revalidatePeers,socketLimit,validClose} from './realtime.js';

const magic='258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const decode=buffer=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer);
const max=8192;
function frame(opcode,payload){
  const data=Buffer.from(payload);
  const header=Buffer.alloc(data.length<126?2:4);
  header[0]=128|opcode;
  header[1]=data.length<126?data.length:126;
  if(header.length===4)header.writeUInt16BE(data.length,2);
  return Buffer.concat([header,data]);
}

// Retain only a header and one bounded frame across TCP reads. A fragmented
// text message has its own bounded buffer so control frames can interleave.
export function parser(send,close){
  const header=Buffer.alloc(14), message=Buffer.alloc(max);
  let used=0, needed=2, length=0, offset=0, payload, opcode, fin;
  let fragmented=false, total=0;
  function begin(){
    opcode=header[0]&15;
    fin=!!(header[0]&128);
    const control=opcode>=8;
    const size=header[1]&127;
    if(header[0]&112||!(header[1]&128)||![0,1,2,8,9,10].includes(opcode)||
      control&&(!fin||size>125)||!control&&(opcode===0)!==fragmented)return 1002;
    let n=BigInt(size);
    if(size===126)n=BigInt(header.readUInt16BE(2));
    if(size===127)n=header.readBigUInt64BE(2);
    if(size===126&&n<126n||size===127&&(n<=65535n||n>=1n<<63n))return 1002;
    if(!control&&n>BigInt(max-total))return 1009;
    if(opcode===2)return 1003;
    length=Number(n);
    payload=control?Buffer.alloc(length):message.subarray(total,total+length);
    offset=0;
  }
  function finish(){
    if(opcode===8){
      if(length===1)return 1002;
      if(!length)return 1000;
      const code=payload.readUInt16BE(0);
      if(!validClose(code))return 1002;
      decode(payload.subarray(2));
      return code;
    }
    if(opcode===9)send(10,payload);
    if(opcode>=8)return;
    total+=length;
    fragmented=!fin;
    if(fin){
      const text=decode(message.subarray(0,total));
      total=0;
      if(text!=='ping')return 1008;
      send(1,'pong');
    }
  }
  return chunk=>{
    let pos=0;
    while(pos<chunk.length){
      if(used<needed){
        const count=Math.min(chunk.length-pos,needed-used);
        chunk.copy(header,used,pos,pos+count);
        pos+=count;
        used+=count;
        if(used<needed)return;
        if(needed===2){
          const size=header[1]&127;
          needed=6+(size===127?8:size===126?2:0);
          if(!(header[1]&128)||header[0]&112||(header[0]&8)&&size>125)return close(1002);
          continue;
        }
        const code=begin();
        if(code)return close(code);
      }
      const end=Math.min(length,offset+chunk.length-pos);
      while(offset<end){
        payload[offset]=chunk[pos++]^header[needed-4+(offset&3)];
        offset++;
      }
      if(offset<length)return;
      let code;
      try{code=finish();}catch{return close(1007);}
      if(code)return close(code);
      used=0;
      needed=2;
    }
  };
}

export function peer(socket,peers,p,o){
  let waiting,missedUpdate,replaying=false,closing=false;
  function remove(){
    peers.delete(ws);
    clearTimeout(waiting);
    missedUpdate=undefined;
    closing=true;
  }
  function close(code){
    if(closing)return;
    remove();
    const data=Buffer.alloc(2);
    data.writeUInt16BE(validClose(code)?code:1002);
    socket.end(frame(8,data));
    setTimeout(()=>socket.destroy(),2000).unref();
  }
  function send(opcode,data){
    if(closing)return;
    if(!socket.write(frame(opcode,data))&&!waiting)waiting=setTimeout(()=>close(1013),5000);
    if(socket.writableLength>65536)close(1013);
  }
  const ws={
    deserializeAttachment:()=>p,
    get readyState(){return closing||socket.destroyed||socket.writableEnded?3:1;},
    send(text){
      if(closing)return;
      if(waiting||replaying)missedUpdate=text;
      else send(1,text);
    },
    close
  };
  peers.add(ws);
  socket.on('drain',async()=>{
    clearTimeout(waiting);
    waiting=null;
    if(closing||replaying||!missedUpdate)return;
    replaying=true;
    try{
      if(await checkAccepted(o,p,ws)&&!waiting&&!closing){
        const latest=missedUpdate;
        missedUpdate=undefined;
        send(1,latest);
      }
    }catch{close(1011);}
    finally{replaying=false;}
  });
  for(const event of ['error','end','close'])socket.once(event,remove);
  socket.once('end',()=>{if(!socket.writableEnded)socket.end();});
  const read=parser(send,close);
  const receive=data=>{if(!closing)read(data);};
  socket.on('data',receive);
  return {ws,receive};
}

function validate(req){
  const h=req.headers;
  if(req.method!=='GET')return error('method_not_allowed',405,{Allow:'GET'});
  if(req.headersDistinct.origin?.length>1)return error('forbidden_origin',403);
  try{new URL('http://'+h.host);}catch{return error('invalid_upgrade',400);}
  if(req.httpVersion!=='1.1'||req.url.includes('#')||!h.host||/[\s,\/\\@?#]/.test(h.host)||req.url.split('?')[0]!=='/api/ws'||
    ['host','connection','upgrade','origin','sec-websocket-key','sec-websocket-version',
      'sec-websocket-protocol','content-length'].some(name=>req.headersDistinct[name]?.length>1)||
    h['transfer-encoding']!==undefined||h['content-length']!==undefined&&h['content-length']!=='0'||
    h.upgrade?.toLowerCase()!=='websocket'||!h.connection?.toLowerCase().split(',').some(v=>v.trim()==='upgrade'))
    return error('invalid_upgrade',400);
  if(h['sec-websocket-version']!=='13')return error('upgrade_required',426,{'Sec-WebSocket-Version':'13'});
  const key=h['sec-websocket-key']??'';
  if(!/^[a-zA-Z0-9+/]{22}==$/.test(key)||Buffer.from(key,'base64').toString('base64')!==key)
    return error('invalid_upgrade',400);
}
async function reject(socket,res){
  const body=await res.text();
  const headers=Array.from(res.headers,([k,v])=>k+': '+v);
  socket.end([`HTTP/1.1 ${res.status} Error`,...headers,'Connection: close','Content-Length: '+Buffer.byteLength(body),'',body].join('\r\n'));
}
export async function upgrade(req,socket,head,o,getPeers,secure){
  socket.pause();
  socket.on('error',()=>socket.destroy());
  const deadline=setTimeout(()=>socket.destroy(),10000);
  socket.once('close',()=>clearTimeout(deadline));
  const invalid=validate(req);
  if(invalid)return reject(socket,invalid);
  if(!secure)return reject(socket,error('forbidden_origin',403));
  const request=new Request('http://localhost'+req.url,{headers:req.headers});
  const result=await route(request,{...o,allowWebSocket:true,dispatch:async(_,p)=>{
    const peers=getPeers(p.spaceId);
    if(!await recheck(o,p))return error('invalid_ticket',401);
    if(peers.size>=socketLimit)await revalidatePeers(o,peers,p.spaceId);
    requireCapacity(peers);
    if(socket.destroyed)return;
    const accept=createHash('sha1').update(req.headers['sec-websocket-key']+magic).digest('base64');
    socket.write(['HTTP/1.1 101 Switching Protocols','Upgrade: websocket','Connection: Upgrade',
      'Sec-WebSocket-Accept: '+accept,'',''].join('\r\n'));
    clearTimeout(deadline);
    const {ws,receive}=peer(socket,peers,p,o);
    await checkAccepted(o,p,ws);
    receive(head);
    socket.resume();
  }});
  if(result&&!socket.destroyed)return reject(socket,result);
}
