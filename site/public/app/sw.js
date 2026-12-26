/* OpenTrafic PWA — cache de l'application pour l'usage hors ligne */
var CACHE = 'ot-app-1.44';
var ASSETS = [
  './', 'index.html', 'app.js', 'styles.css', 'manifest.webmanifest',
  'pwa/icon-180.png', 'pwa/icon-192.png', 'pwa/icon-512.png', 'pwa/icon-maskable-512.png', 'pwa/veille.mp4',
  'vendor/leaflet.js', 'vendor/leaflet.css',
  'vendor/images/layers.png', 'vendor/images/layers-2x.png',
  'vendor/images/marker-icon.png', 'vendor/images/marker-icon-2x.png', 'vendor/images/marker-shadow.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(ASSETS);
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) {
      return caches.delete(k);
    }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  // tuiles OSM, API, OSRM, Nominatim : réseau direct, jamais mis en cache ici
  if (url.origin !== self.location.origin) return;
  // réseau d'abord : la PWA est toujours à jour quand le téléphone a du réseau ;
  // le cache ne sert qu'en cas de coupure (mode hors ligne)
  e.respondWith(caches.open(CACHE).then(function (c) {
    return fetch(req).then(function (res) {
      if (res && res.ok) c.put(req, res.clone());
      return res;
    }).catch(function () {
      return c.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return c.match('index.html');
        throw new Error('hors ligne');
      });
    });
  }));
});
