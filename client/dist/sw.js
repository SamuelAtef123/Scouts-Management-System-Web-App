/*
 * The app's service worker: lets phones install the app, shows a friendly page when there is no
 * internet, and shows phone notifications sent by the server.
 * It never stores the app's data: everything else always comes from the network.
 */
const CACHE = 'scouts-offline-v2';
const OFFLINE = ['/offline.html', '/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(OFFLINE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Pages: from the network; without internet, the offline page (and its logo).
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
  } else if (request.method === 'GET' && OFFLINE.includes(new URL(request.url).pathname)) {
    event.respondWith(fetch(request).catch(() => caches.match(new URL(request.url).pathname)));
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data && event.data.text() };
  }
  const ar = data.lang === 'ar';
  event.waitUntil(
    self.registration.showNotification(data.title || 'Light of the World Scouts', {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      tag: data.tag,
      lang: ar ? 'ar' : 'en',
      dir: ar ? 'rtl' : 'ltr',
      data: { url: data.url || '/' },
    })
  );
});

// Tapping a notification opens that page in the app (reusing an open window).
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const win = list.find((c) => c.url.startsWith(self.location.origin));
      if (win) return win.focus().then((w) => (w || win).navigate(url));
      return self.clients.openWindow(url);
    })
  );
});
