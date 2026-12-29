/* ==========================================================================
   WorkoutHub — Service Worker (Network-First + Instant Offline Fallback)
   ========================================================================== */

const CACHE_NAME = 'workouthub-v16';
const NETWORK_TIMEOUT_MS = 2500;

const APP_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './audio/whistle.m4a',
  './css/tokens.css',
  './css/base.css',
  './css/components.css',
  './css/views.css',
  './icons/icon-192.svg',
  './icons/icon-512.svg',
  './js/app.js',
  './js/audio.js',
  './js/drive-workouts.js',
  './js/models.js',
  './js/parser.js',
  './js/player-flow.js',
  './js/store.js',
  './js/timer.js',
  './js/utils.js',
];

function fetchWithTimeout(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Network timeout')), timeoutMs);
    fetch(request)
      .then((response) => {
        clearTimeout(timer);
        resolve(response);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_ASSETS.map((asset) =>
          fetch(new Request(asset, { cache: 'reload' }))
            .then((response) => {
              if (response && response.ok) {
                return cache.put(asset, response);
              }
              return null;
            })
            .catch(() => cache.add(asset).catch(() => null))
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: network-first (with timeout) and cached index.html fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetchWithTimeout(new Request(request, { cache: 'no-cache' }), NETWORK_TIMEOUT_MS)
        .then((response) => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', clone));
          }
          return response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Static app assets: network-first with 2.5s timeout so online updates arrive immediately,
  // while offline or weak Sportplatz signal falls back seamlessly to cached assets.
  event.respondWith(
    fetchWithTimeout(new Request(request, { cache: 'no-cache' }), NETWORK_TIMEOUT_MS)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
