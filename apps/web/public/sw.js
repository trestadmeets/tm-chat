/*
 * Trestad Meets service worker. Gör två saker:
 *  1. Tar emot pushnotiser och visar dem, även när appen är stängd.
 *  2. Öppnar rätt sida när man trycker på en notis.
 * Ingenting cachas: chatten är krypterad och allt annat ska alltid vara aktuellt.
 * Notisens innehåll är krypterat hela vägen från servern (Web Push), så pushtjänsten kan inte läsa det.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const safePath = (u) => (typeof u === 'string' && u.startsWith('/') && !u.startsWith('//') ? u : '/');

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = typeof data.title === 'string' ? data.title.slice(0, 120) : 'Trestad Meets';
  const body = typeof data.body === 'string' ? data.body.slice(0, 300) : '';
  const url = safePath(data.url);
  event.waitUntil((async () => {
    // Är appen öppen och i förgrunden på samma sida behövs ingen notis för ett chattmeddelande.
    if (data.kind === 'meddelande') {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (wins.some((w) => w.focused && new URL(w.url).pathname === url)) return;
    }
    await self.registration.showNotification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      renotify: data.kind === 'polis' || data.kind === 'plats',
      requireInteraction: data.kind === 'polis',
      data: { url },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = safePath(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        await w.focus();
        if ('navigate' in w) await w.navigate(url).catch(() => w.postMessage({ type: 'oppna', url }));
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

// Webbläsaren byter ibland ut prenumerationen. Appen registrerar den nya nästa gång den öppnas.
self.addEventListener('pushsubscriptionchange', () => {});
