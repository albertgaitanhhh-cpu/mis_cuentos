/* Guarda la app para usarla sin internet. Con conexión, siempre trae la versión más nueva. */
const CACHE = 'mis-cuentos-v4';
const FILES = ['./','index.html','edge-tts.js','audio-store.js','listen.js','voices.js','manifest.webmanifest','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>{
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET' || new URL(e.request.url).origin!==location.origin) return;
  e.respondWith(
    fetch(e.request,{cache:'no-cache'}).then(res=>{
      if(res.ok){ const copy = res.clone(); caches.open(CACHE).then(c=>c.put(e.request,copy)) }
      return res;
    }).catch(()=>caches.match(e.request,{ignoreSearch:true}))
  );
});
