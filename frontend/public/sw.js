const CACHE = 'examcore-app-v12-offline';
const IMAGE_CACHE = 'examcore-images-v6';
const APP_CACHE_PREFIX = 'examcore-app-';
const IMAGE_CACHE_PREFIX = 'examcore-images-';
const CORE = ['/', '/index.html', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(CORE);
    const response = await fetch('/index.html');
    if (!response.ok) throw new Error(`Could not cache app shell (${response.status})`);
    await cache.put('/index.html', response.clone());
    const html = await response.text();
    const assets = Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g))
      .map((match) => match[1])
      .filter((url) => url.startsWith('/') && !url.startsWith('/api'));
    await Promise.all(assets.map((url) => cache.add(url).catch(() => undefined)));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(APP_CACHE_PREFIX) && key !== CACHE
        || key.startsWith(IMAGE_CACHE_PREFIX) && key !== IMAGE_CACHE)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// Automatic background downloading: Background Sync / Periodic Background
// Sync wake this worker up when the device is back online. A service worker
// cannot write to the app's Dexie stores or use its cross-origin,
// cookie-authenticated API by itself, so the worker's job is to wake any
// running client, which then performs the incremental sync (see
// src/offline/autosync.ts). If no client is running, the download completes
// on the next foreground run — browsers control background execution, and
// guaranteed downloads while the app is fully closed would require a
// native Android implementation (WorkManager).
async function notifyClientsAboutBackgroundSync(tag) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    client.postMessage({ type: 'EXAMCORE_BACKGROUND_SYNC', tag });
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'examcore-background-sync') {
    event.waitUntil(notifyClientsAboutBackgroundSync(event.tag));
  }
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'examcore-periodic-sync') {
    event.waitUntil(notifyClientsAboutBackgroundSync(event.tag));
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api')) return;

  if (request.destination === 'image' || /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(IMAGE_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok || response.type === 'opaque') await cache.put(request, response.clone());
        return response;
      } catch {
        return cached || Response.error();
      }
    })());
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE);
          void cache.put('/index.html', response.clone());
        }
        return response;
      } catch {
        const cache = await caches.open(CACHE);
        return await cache.match('/index.html') || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok) void cache.put(request, response.clone());
      return response;
    } catch {
      return await cache.match(request) || Response.error();
    }
  })());
});
