// Amajing Cantik service worker: app shell + cache pendeteksi wajah (CDN & model) agar bisa offline setelah pertama kali dipakai
const V = 'cantik-v2';
const SHELL = ['./', './index.html', './style.css', './js/app.js', './js/beauty.js', './js/body.js', './manifest.json', './brand/ikon.svg', './brand/logo-kecil.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
// Cache Storage dipakai bersama semua aplikasi di origin ini: hapus hanya cache lama milik sendiri
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => /^cantik-v\d+$/.test(k) && k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const ext = u.host === 'cdn.jsdelivr.net' || u.host === 'storage.googleapis.com';
  if (ext) { // versi terkunci → cache dulu
    e.respondWith(caches.open(V).then(async (c) => (await c.match(e.request)) || fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; })));
  } else if (u.origin === location.origin) { // jaringan dulu, cadangan cache
    e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open(V).then((c) => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true, cacheName: V })));
  }
});
