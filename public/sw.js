// Cache only the app shell. Never cache photos, API calls or sign-in pages.
const CACHE='zest-plan-12'
const SHELL=['/','/index.html','/styles.css?plan=12','/trends.css','/trends.js','/app.js?plan=12','/chat.css','/chat.js','/chat-data.js','/markdown.js','/markdown-it.min.js','/sync.js','/icons.js','/data.js','/foods.js','/dm-sans.woff2','/fraunces.woff2','/citrus.png','/illustrations.png','/manifest.webmanifest','/zest.svg','/apple-touch-icon.png','/icon-192.png','/icon-512.png']
self.addEventListener('install',ev=>ev.waitUntil((async()=>{
 const cache=await caches.open(CACHE)
 await Promise.all(SHELL.map(async path=>{
  const res=await fetch(path,{cache:'reload',redirect:'error'})
  if(!res.ok||res.redirected)throw Error('Unavailable asset')
  await cache.put(path,res)
 }))
 await self.skipWaiting()
})()))
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 for(const k of await caches.keys())if(k.startsWith('zest-')&&k!==CACHE)await caches.delete(k)
 await self.clients.claim()
})()))
self.addEventListener('fetch',e=>{
 const url=new URL(e.request.url)
 if(e.request.method!=='GET'||url.origin!==self.location.origin||!SHELL.includes(url.pathname+url.search))return
 e.respondWith(caches.open(CACHE).then(cache=>cache.match(url.pathname+url.search)).then(r=>r||fetch(e.request)))
})
