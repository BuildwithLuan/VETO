const CACHE = 'veto-a7c0cb6371f7debe';
const ASSETS = ["assets/index-JdRsqrIK.js","assets/index-P1m3lh0a.css","icon.svg","index.html","manifest.webmanifest","sw.js"].map(path => new URL(path, self.registration.scope).href);
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('veto-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  const key = event.request.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : url.href;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(key)).then(response => response || fetch(event.request)));
});
