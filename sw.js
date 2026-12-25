// Offline: alla filer sparas i telefonen. Med internet hämtas alltid senaste versionen först.
const CACHE = 'fmadr-v0.12.0';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.json', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'data/adr.json', 'data/info.json', 'data/amkat.csv', 'data/en_names.json'];
// Installera bara om varje fil stämmer med filer.json. Annars behålls den gamla versionen, och telefonen försöker igen vid nästa start.
const load = async f => { const r = await fetch(f, { cache: 'reload' }); if (!r.ok) throw new Error(f); return r; };
self.addEventListener('install', e => e.waitUntil((async () => {
  const { files } = await (await load('filer.json')).json();
  const rs = await Promise.all(FILES.map(async f => {
    const r = await load(f), sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await r.clone().arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join('');
    if (sha !== files[f === './' ? 'index.html' : f]) throw new Error(f);
    return [f, r];
  }));
  const c = await caches.open(CACHE);
  for (const [f, r] of rs) await c.put(f, r);
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())));
// Nätet först (max 4 s), sedan sparad kopia. Ny kopia sparas varje gång.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (new URL(e.request.url).pathname.includes('/apk/')) return; // APK sparas inte i cachen
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const up = new URL(e.request.url).searchParams.has('u'); // Uppdatera-knappen sparar själv, först när alla filer är hämtade
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok && !up) cache.put(e.request, r.clone()); return r; });
    if (up) return net;
    const timeout = new Promise(res => setTimeout(res, 4000));
    try { const r = await Promise.race([net, timeout]); if (r) return r; } catch (err) { /* offline */ }
    const old = await cache.match(e.request, { ignoreSearch: true }); if (!old) return net;
    // Märk svar från offline-kopian. Uppdatera-knappen får inte tro att det är nya filer.
    const h = new Headers(old.headers); h.set('x-fmadr-cache', '1');
    return new Response(old.body, { status: old.status, statusText: old.statusText, headers: h });
  })());
});
