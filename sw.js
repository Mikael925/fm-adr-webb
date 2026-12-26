// Offline: alla filer sparas i telefonen. Alla filer byts samtidigt, så att gamla och nya regler inte blandas.
// Slutet av CACHE är en kontrollsumma som tools/filer.mjs skriver. Då märker telefonen varje ändring.
const CACHE = 'fmadr-v0.14.3-6b6be272';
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
// Appens filer: alltid den sparade, hela versionen. En ny version hämtas i bakgrunden (install ovan) och sidan laddas om.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.includes('/apk/') || u.searchParams.has('u')) return; // APK sparas inte. ?u= är Uppdatera-knappen, som hämtar från nätet.
  e.respondWith((async () => (await (await caches.open(CACHE)).match(e.request, { ignoreSearch: true })) || fetch(e.request))());
});
