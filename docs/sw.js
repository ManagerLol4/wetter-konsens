/* Wetter-Konsens – Service Worker: Offline-Start, Hintergrund-Prüfung, Benachrichtigungen */
importScripts('core.js');

const SHELL = 'wk-shell-v51';
const FILES = ['./', 'index.html', 'app.js', 'core.js', 'map.js', 'extras.js', 'extras.css', 'water.js', 'water.css', 'atmo.js', 'atmo.css', 'mapx.js', 'mapx.css', 'obs.js', 'pegel.js', 'ausblick.js', 'skill.js', 'station.js', 'diag.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/badge-96.png'];

// Kartenbibliothek: groß und ändert sich fast nie, deshalb eigener Speicher, der neue App-Versionen überlebt
const LIB = 'wk-lib-4.7.1', LIBS = ['vendor/maplibre-gl.js', 'vendor/maplibre-gl.css'];

self.addEventListener('install', e => {
  // Neuere Chrome-Versionen liefern App-Dateien direkt aus dem Speicher, ohne diesen Dienst erst aufzuwecken (spart am Handy viel Zeit)
  if (e.addRoutes && !DEV) {
    const route = (f, cacheName) => { const u = new URL(f, location.href); return { condition: { urlPattern: new URLPattern({ protocol: u.protocol.slice(0, -1), hostname: u.hostname, port: u.port, pathname: u.pathname, search: '' }), requestMethod: 'GET' }, source: { cacheName } }; };
    try { e.waitUntil(Promise.resolve(e.addRoutes(FILES.map(f => route(f, SHELL)).concat(LIBS.map(f => route(f, LIB))))).catch(() => {})); } catch (err) { /* dann über fetch unten */ }
  }
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
  caches.open(LIB).then(c => Promise.all(LIBS.map(async f => (await c.match(f)) || c.add(f)))).catch(() => {}); // im Hintergrund, hält das Update nicht auf
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => (k.startsWith('wk-shell-') && k !== SHELL) || (k.startsWith('wk-lib-') && k !== LIB)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// App-Dateien: sofort aus dem Speicher, damit der Start nie auf das Netz wartet. Updates kommen über eine neue
// Versionsnummer oben: der Browser lädt dann alle FILES im Hintergrund, danach lädt sich die App einmal neu.
// Datendateien (data/): erst Netz, aber höchstens 8 s, sonst letzter Stand. Wetter-APIs laufen direkt übers Netz.
const DATA = 'wk-data', DEV = location.hostname === 'localhost' && !location.search.includes('live');
const inShell = new Set(FILES.map(f => new URL(f, location.href).pathname));
function net(req, ms) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  // no-cache: beim Server nachfragen, ob es eine neuere Fassung gibt
  return fetch(req.mode === 'navigate' ? req.url : req, { cache: 'no-cache', signal: ctl.signal }).finally(() => clearTimeout(t));
}
async function fromShell(req, path) {
  const c = await caches.open(SHELL), hit = () => c.match(path);
  if (DEV) return net(req, 15000).catch(async () => (await hit()) || Response.error());
  return (await hit()) || net(req, 15000);
}
async function fromLib(req, path) {
  const c = await caches.open(LIB), hit = await c.match(path);
  if (hit) return hit;
  const r = await net(req, 60000);
  if (r.ok) c.put(path, r.clone()).catch(() => {});
  return r;
}
async function fromData(req, path) {
  const c = await caches.open(DATA);
  try {
    const r = await net(req, 8000);
    if (r.ok) c.put(path, r.clone()).catch(() => {}); // ohne ?t=…, sonst sammelt sich jede Fassung an
    return r;
  } catch (e) { return (await c.match(path)) || Response.error(); }
}
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  if (inShell.has(url.pathname)) e.respondWith(fromShell(e.request, url.pathname));
  else if (url.pathname.includes('/vendor/')) e.respondWith(fromLib(e.request, url.pathname));
  else if (/\/data\/[^/]+\.json$/.test(url.pathname)) e.respondWith(fromData(e.request, url.pathname));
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
