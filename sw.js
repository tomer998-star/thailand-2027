// שומר את קבצי הדף לשימוש בלי אינטרנט. הנתונים עצמם לא עוברים כאן.
const NAME = 'shell-2', FILES = ['./', 'index.html', 'style.css', 'merge.js', 'app.js', 'manifest.json', 'icon.png'];
addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== NAME).map(n => caches.delete(n)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.open(NAME).then(async cache => {
    try {
      const fresh = await fetch(e.request, { cache: 'no-cache', signal: AbortSignal.timeout(4000) });
      if (fresh.ok) cache.put(url.pathname, fresh.clone());
      return fresh;
    } catch {
      return await cache.match(url.pathname) || await cache.match('index.html') || Response.error();
    }
  }));
});
