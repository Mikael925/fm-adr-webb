// Offline: alla filer sparas i telefonen. Med internet hämtas alltid senaste versionen först.
const CACHE = 'fmadr-v0.10.0';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.json', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'data/adr.json', 'data/info.json', 'data/amkat.csv', 'data/en_names.json'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())));
// Nätet först (max 4 s), sedan sparad kopia. Ny kopia sparas varje gång.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (new URL(e.request.url).pathname.includes('/apk/')) return; // APK sparas inte i cachen
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    const timeout = new Promise(res => setTimeout(res, 4000));
    try { const r = await Promise.race([net, timeout]); if (r) return r; } catch (err) { /* offline */ }
    return (await cache.match(e.request, { ignoreSearch: true })) || net;
  })());
});
