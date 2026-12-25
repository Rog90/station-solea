// Service worker : permet à l'application installée de s'ouvrir sans réseau.
// Réseau d'abord (les mises à jour arrivent tout de suite), copie enregistrée en secours.
const CACHE = 'solea-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('solea-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const path = url.pathname === '/index.html' ? '/' : url.pathname;
  if (!SHELL.includes(path)) return; // les données en direct ne sont jamais mises en cache
  e.respondWith(caches.open(CACHE).then(cache => fetch(e.request).then(res => {
    if (res.ok) { cache.put(path, res.clone()); return res; }
    return cache.match(path).then(old => old || res);
  }).catch(() => cache.match(path))));
});
