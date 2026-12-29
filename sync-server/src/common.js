export const minute=60000, hour=60*minute, day=24*hour;
export const utf8 = value => new TextEncoder().encode(value);
export const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
export const random = size => crypto.getRandomValues(new Uint8Array(size));
export const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
export const decode = value => Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
export const secret = prefix => prefix+encode(random(['mi_','mr_'].includes(prefix)?24:32));
export function validSecret(value,prefix){
  return typeof value==='string'&&value.startsWith(prefix)&&
    value.length===(['mi_','mr_'].includes(prefix)?35:46)&&
    /^[a-zA-Z0-9_-]+$/.test(value)&&encode(decode(value.slice(3)))===value.slice(3);
}
export const digest = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8(value))));
export async function hmac(pepper,parts){
  const key=await crypto.subtle.importKey('raw',utf8(pepper),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC',key,utf8(JSON.stringify(parts)))));
}
export async function derive(password,salt){
  const key=await crypto.subtle.importKey('raw',password,'PBKDF2',false,['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',iterations:100000,salt},key,256));
}

export class Failure extends Error {
  constructor(status,code,headers){
    super(code);
    this.status=status;
    this.headers=headers;
  }
}
export function fail(status,code,headers){throw new Failure(status,code,headers);}
export function check(ok,code='invalid_request'){if(!ok)fail(400,code);}
export function unauthorized(){fail(401,'unauthorized',{'WWW-Authenticate':'Bearer'});}
export const bearer = req => /^Bearer ([^\s,]+)$/i.exec(req.headers.get('Authorization')||'')?.[1];
export const iso = time => new Date(time).toISOString();
export const uuid = value => typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export function fields(value,required=[],optional=[]){
  check(value&&typeof value==='object'&&!Array.isArray(value));
  for(const key of required)check(Object.hasOwn(value,key));
  for(const [key,item] of Object.entries(value)){
    check(required.includes(key)||optional.includes(key));
    check(typeof item===(key==='maxUses'?'number':key==='bootstrap'?'boolean':'string'));
  }
}
export function username(value){
  const name=value.trim().normalize('NFKC');
  return /^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿_-]{2,31}$/.test(name)?name:null;
}
export function email(value){
  const s=value.trim();
  const [local,domain,...other]=s.split('@');
  if(s.length>254||other.length||!domain?.includes('.')||!/^[a-zA-Z0-9._%+-]{1,64}$/.test(local)||
    local.startsWith('.')||local.endsWith('.')||local.includes('..'))return null;
  return domain.split('.').every(part=>/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part))?s.toLowerCase():null;
}
export const identifier = value => value.includes('@')?email(value):username(value)?.toLowerCase();
export const clean = value => !/[\p{Cs}\p{Cc}]/u.test(value);
export function password(value,min=15){
  const size=Array.from(value).length;
  return size>=min&&size<=128&&clean(value)&&!!value.trim();
}
export function originOK(value){
  try{
    const u=new URL(value);
    return u.origin===value&&(u.protocol==='https:'||
      u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname));
  }catch{return false;}
}

export function flag(value){
  if(value===undefined||value===false||value==='false')return false;
  if(value===true||value==='true')return true;
  fail(503,'unavailable');
}

// Include dormant credentials. A mode change must never turn one server
// secret (or its stored SHA-256 hex digest) into a different credential.
const serverSecrets=o=>[o.authPepper,o.adminSecret,o.resendApiKey,o.token].filter(v=>v!=null&&v!=='');
export async function distinctSecretDigests(o){
  const values=serverSecrets(o);
  if(values.some(v=>typeof v!=='string'))return false;
  if(values.length<2)return true;
  const hashes=new Set(await Promise.all(values.map(digest)));
  return hashes.size===values.length&&!values.some(v=>hashes.has(v.toLowerCase()));
}

export function requireBootstrap(o){
  if(o.planMaintenance!==true||!['account','hybrid'].includes(o.authMode)||(o.legacyAccess??'readonly')!=='readonly')
    fail(409,'bootstrap_unavailable');
}

export function configOK(o){
  const {authMode:mode,db,token,adminSecret,authPepper,publicOrigin,legacyAccess='readonly'}=o;
  const secrets=serverSecrets(o);
  if(new Set(secrets).size!==secrets.length)return false;
  if(publicOrigin!==undefined&&!originOK(publicOrigin))return false;
  if(mode!=='account'&&(!token||!/^[^\s,]+$/.test(token)))return false;
  if(mode==='token')return !db&&!o.requireEmail;
  if(!['account','hybrid'].includes(mode)||!db||!o.kdf)return false;
  if(mode==='hybrid'&&(!['readonly','readwrite'].includes(legacyAccess)||/^ms_[\w-]{43}$/.test(token)))return false;
  if(typeof authPepper!=='string'||utf8(authPepper).length<32||
    adminSecret!==undefined&&(!/^[^\s,]+$/.test(adminSecret)||/^ms_[\w-]{43}$/.test(adminSecret)||utf8(adminSecret).length<32))return false;
  return !o.requireEmail||!!o.mailer;
}
export async function readJSON(request){
  const type=request.headers.get('Content-Type')||'';
  if(request.headers.has('Content-Encoding')||!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type))
    fail(415,'unsupported_media_type');
  const limit=16384;
  if(Number(request.headers.get('Content-Length'))>limit)fail(413,'payload_too_large');
  const reader=request.body?.getReader();
  if(!reader)fail(400,'invalid_json');
  let size=0, text='';
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit)fail(413,'payload_too_large');
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }catch(e){
    if(e instanceof Failure)throw e;
    fail(400,'invalid_json');
  }finally{void reader.cancel().catch(()=>{});}
}
