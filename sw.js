// Saves the whole app on the first visit so it opens without internet.
// VERSION is filled in by `npm run stamp` and `npm run build-kb`.
const VERSION = 'a8d36efd5799';
const CACHE = `in4601-cache-v2-${VERSION}`;
const KB = './data/knowledge_base.json';
const SHELL = [
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/app.js',
  './js/db.js',
  './js/engine.js',
  './js/kb-format.js',
  './js/mcq.js',
  './js/results.js',
  './js/text.js',
  './vendor/minisearch.js',
  './icons/icon.svg',
  './icons/uom-logo.png',
  './icons/favicon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })));
    // The pre-built knowledge base is optional, so a missing file is fine.
    await cache.add(new Request(KB, { cache: 'reload' })).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if ((key.startsWith('in4601-cache-') || key.startsWith('in4430-cache-') || key.startsWith('study-assistant-')) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.href === new URL(KB, location).href) event.respondWith(newestKnowledgeBase(request));
  else event.respondWith(fromCache(request));
});

async function fromCache(request) {
  const cache = await caches.open(CACHE);
  const isHome = new URL(request.url).pathname === new URL('./', location).pathname;
  const hit = await cache.match(isHome ? './index.html' : request, { ignoreSearch: true });
  return hit ?? fetch(request);
}

// Uses a newer knowledge base when online, and the saved one when offline or slow.
async function newestKnowledgeBase(request) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(request.url, { cache: 'no-cache', signal: AbortSignal.timeout(5000) });
    if (fresh.ok) await cache.put(KB, fresh.clone());
    return fresh;
  } catch {
    return (await cache.match(KB)) ?? Response.error();
  }
}
