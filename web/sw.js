const CACHE_SHELL = 'drivecam-shell-v15';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_SHELL).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_SHELL && k !== 'drivecam-clip-cache-v3')
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never intercept cross-origin requests (Google OAuth, Google APIs, CDNs, Camera Hub)
  if (url.origin !== self.location.origin) {
    return;
  }

  // Never cache live camera streams, API auth endpoints, or shared users config
  if (
    url.pathname.includes('/api/') ||
    url.pathname.endsWith('users-config.json') ||
    url.pathname.includes('/panel/')
  ) {
    return;
  }

  const fetchOpts = (req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/'))
    ? { cache: 'no-cache' }
    : undefined;

  event.respondWith(
    fetch(req, fetchOpts)
      .then((res) => {
        if (res && res.status === 200 && url.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE_SHELL).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('./index.html')))
  );
});
