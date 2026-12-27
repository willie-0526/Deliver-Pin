const BUILD_ASSETS = /*__BUILD_ASSETS__*/[];
const BUILD_VERSION = /*__BUILD_VERSION__*/'dev';
const SHELL_CACHE = `deliverpin-shell-${BUILD_VERSION}`;
const TILE_CACHE = 'deliverpin-map-tiles-v1';

const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/assets/branding/deliverpin_icon_192.png',
  '/assets/branding/deliverpin_icon_512.png',
  '/assets/branding/apple-touch-icon.png',
  '/assets/branding/favicon-32x32.png',
];

function isImmutableHashedAsset(pathname) {
  return pathname.startsWith('/assets/') && /\.(?:js|css|woff2?)$/i.test(pathname);
}

self.addEventListener('install', (event) => {
  const urlsToCache = Array.from(new Set(APP_SHELL.concat(BUILD_ASSETS)));
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        // Resilient per-asset precaching so a single optional icon hiccup never
        // prevents built JS/CSS chunks from being stored for offline use.
        Promise.allSettled(
          urlsToCache.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined)
          )
        )
      )
      .then(() => {
        // Activate immediately only on fresh installs with no existing controller.
        // When upgrading an already-controlled tab, wait until reload (or explicit
        // SKIP_WAITING message) so live tabs never lose their older lazy-loaded chunks.
        if (!self.registration.active) {
          return self.skipWaiting();
        }
        return undefined;
      })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== TILE_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Cache OpenStreetMap tiles for offline map viewing (display only; does NOT provide offline routing graph)
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response.ok) {
            cache.put(request, response.clone()).catch(() => undefined);
          }
          return response;
        } catch {
          return new Response('', { status: 503, statusText: 'Tile unavailable offline' });
        }
      })
    );
    return;
  }

  // Do not cache Firebase Auth/Firestore APIs or OSRM/Nominatim endpoints
  if (
    url.hostname.includes('googleapis.com') ||
    url.hostname.includes('firebaseio.com') ||
    url.hostname.includes('firestore.googleapis.com') ||
    url.hostname.includes('project-osrm.org') ||
    url.hostname.includes('nominatim.openstreetmap.org')
  ) {
    return;
  }

  // App shell navigation: network-first, caching only healthy HTML responses
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('text/html')) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() => caches.match('/index.html', { ignoreVary: true }).then((cached) => cached || Response.error()))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    // Pure cache-first for content-hashed immutable JS/CSS/font chunks (avoids redundant background refetches)
    if (isImmutableHashedAsset(url.pathname)) {
      event.respondWith(
        caches.match(request, { ignoreVary: true }).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
            }
            return res;
          });
        })
      );
      return;
    }

    // Stale-while-revalidate for mutable same-origin assets (icons, manifest, etc.)
    event.respondWith(
      caches.match(request, { ignoreVary: true }).then((cached) => {
        const fetchPromise = fetch(request)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
            }
            return res;
          })
          .catch(() => cached);
        return cached || fetchPromise;
      })
    );
  }
});
