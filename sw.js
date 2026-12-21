// Desa l'eina i el model al mòbil perquè funcioni sense connexió.
const CACHE = 'calibre-bolets-v13';
const FILES = ['./', 'index.html', 'app.js', 'lots.js', 'analysis.js', 'ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm', 'jspdf.umd.min.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== 'calibre-bolets-v1').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Primer la xarxa per a l'eina (així s'actualitza), i la còpia desada si no hi ha connexió.
// El model (model.b64.*) ja el desa l'app mateixa a 'calibre-bolets-v1'.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok && !/model(\.b64|_\d)/.test(e.request.url)) { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match(e.request.url.replace(/[^/]*$/, '') + 'index.html'))));
});
