/* Wetter-Konsens – Service Worker: Offline-Start, Hintergrund-Prüfung, Benachrichtigungen */
importScripts('core.js');

const SHELL = 'wk-shell-v33';
const FILES = ['./', 'index.html', 'app.js', 'core.js', 'map.js', 'extras.js', 'extras.css', 'water.js', 'water.css', 'atmo.js', 'atmo.css', 'mapx.js', 'mapx.css', 'obs.js', 'pegel.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/badge-96.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('wk-shell-') && k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// App-Dateien: erst Netz (damit Updates ankommen), sonst Cache. Wetter-APIs laufen direkt übers Netz.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  e.respondWith(
    // no-cache: beim Server nachfragen, ob es eine neuere Fassung gibt (sonst liefert der Browser bis zu 10 Min. alte Dateien)
    fetch(e.request.mode === 'navigate' ? e.request.url : e.request, { cache: 'no-cache' }).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(SHELL).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});

self.addEventListener('periodicsync', e => {
  if (e.tag === 'wetter-check') e.waitUntil(WK.checkAndNotify(self.registration));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const loc = e.notification.data && e.notification.data.loc;
  const target = new URL(loc ? './?loc=' + loc : './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) { c.navigate(target); return c.focus(); }
    return self.clients.openWindow(target);
  }));
});
