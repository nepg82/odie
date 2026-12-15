importScripts('version.js');
const C = 'odie-' + self.BUILD;
const SHELL = ['fonts/UbuntuMono.ttf', './', 'index.html', 'style.css', 'app.js', 'version.js', 'manifest.json',
  'app-icons/app-icon-192.png', 'app-icons/app-icon-512.png'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(C)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting())
));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then(r => {
        if (r.ok) { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
