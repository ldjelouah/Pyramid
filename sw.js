/* Pyramid — service worker.
 * Réseau d'abord : en ligne, on sert toujours la dernière version publiée et on met le cache à jour ;
 * hors ligne, on retombe sur la copie en cache. Le cache HTTP du navigateur est contourné pour que
 * GitHub Pages (max-age de 10 minutes) ne puisse pas servir une ancienne version. */
const VERSION = '24';
const CACHE = `pyramid-v${VERSION}`;
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './sync.js',
  './app.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './fonts/inter.woff2',
  './fonts/inter-tight.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request, { cache: 'no-cache' })
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true })
        .then((cached) => cached || (request.mode === 'navigate' ? caches.match('./index.html') : undefined))
        .then((res) => res || Response.error()))
  );
});
