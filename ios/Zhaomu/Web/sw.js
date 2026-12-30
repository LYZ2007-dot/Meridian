'use strict';
// Only cache this app's assets. Personal plans never enter the HTTP cache.
const scope = self.registration.scope;
const prefix = 'zhaomu:' + scope + ':';
const name = prefix + 'db65bd9c98244491';
const assets = ['./','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png']
  .map(path => new URL(path, scope).href);
// A login page, including a 200 response from an access gateway, must never
// replace a working offline copy of the planner.
async function download(url){
  const res=await fetch(url,{credentials:'same-origin',redirect:'error',cache:'reload'});
  if(!res.ok||res.redirected||res.url!==url)throw Error('Unexpected response');
  if(url===scope){
    const html=await res.clone().text();
    if(!res.headers.get('content-type')?.includes('text/html')||
       !html.includes('id="phone"')||!html.includes('window.Mobile ='))throw Error('Not the planner');
  }else if(url.endsWith('.webmanifest')){
    const manifest=await res.clone().json();
    if(manifest.short_name!=='Meridian'||manifest.display!=='standalone')throw Error('Invalid manifest');
  }else{
    const bytes=new Uint8Array(await res.clone().arrayBuffer());
    if(bytes.length<24||bytes[0]!==137||bytes[1]!==80||bytes[2]!==78||bytes[3]!==71)throw Error('Invalid icon');
  }
  return res;
}
async function install(){
  const responses=await Promise.all(assets.map(download));
  const cache=await caches.open(name);
  await Promise.all(responses.map((res,i)=>cache.put(assets[i],res)));
  await self.skipWaiting();
}
self.addEventListener('install',event=>event.waitUntil(install()));
self.addEventListener('message',event=>{
  if(event.data?.action!=='offlineStatus'||!event.ports[0])return;
  const port=event.ports[0];
  event.waitUntil((async()=>{
    let ready=false;
    try{
      const cache=await caches.open(name);
      const entries=await Promise.all(assets.map(url=>cache.match(url,{ignoreVary:true})));
      ready=entries.every(r=>r?.ok);
    }finally{port.postMessage({ready});}
  })());
});
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys()) if(key.startsWith(prefix)&&key!==name) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET'||event.request.headers.has('Authorization'))return;
  const address=new URL(event.request.url);
  if(address.origin!==self.location.origin||address.pathname==='/api'||address.pathname.startsWith('/api/'))return;
  address.search='';
  const url=address.href===new URL('index.html',scope).href?scope:address.href;
  if(assets.includes(url))event.respondWith(caches.open(name).then(async cache=>
    (await cache.match(url,{ignoreVary:true}))||fetch(event.request)
  ));
});
