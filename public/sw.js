// Keeps a copy of the app's own files so it still opens without a connection. Family data is never stored here.
const CACHE = 'dimbledime-shell';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// Addresses change with each version (/app.js?v=...), so drop the older copy of the same file.
async function keep(request, response) {
  const c = await caches.open(CACHE), path = new URL(request.url).pathname;
  await c.put(request, response);
  for (const k of await c.keys()) if (k.url !== request.url && new URL(k.url).pathname === path) await c.delete(k);
}
// A bookmark may have something after the ?, which the page itself doesn't use.
const stored = (q) => caches.match(q, { ignoreSearch: q.mode === 'navigate' });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || /^\/(api|oauth|mcp|\.well-known)(\/|$)/.test(u.pathname) || u.pathname === '/health') return;
  e.respondWith(fetch(e.request).then(async (r) => {
    // While the app is stopped, a proxy or tunnel answers with an error page. Open the app instead, which explains it.
    if ([502, 503, 504, 530].includes(r.status) || (r.status >= 520 && r.status <= 527)) return (await stored(e.request)) || r;
    // Never keep a proxy's sign-in page.
    if (r.ok && !r.redirected && r.type === 'basic') { const copy = r.clone(); e.waitUntil(keep(e.request, copy)); }
    return r;
  }).catch(async () => (await stored(e.request)) || Response.error()));
});
