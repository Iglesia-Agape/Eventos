// Primero intenta la red (para ver siempre lo último) y, sin internet, usa la copia guardada.
var CACHE = 'aw-4';
var ARCHIVOS = ['./', 'index.html', 'canciones.html', 'config.js', 'datos.js', 'agenda.js', 'secuencias.js', 'timers.js', 'contenido.js', 'canciones.js', 'app.js', 'avisos.js',
  'logo.webp', 'anton-latin-400-normal.woff2', 'inter-latin-500-normal.woff2', 'inter-latin-700-normal.woff2', 'manifest.webmanifest', 'icon-192.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(ARCHIVOS.map(function (a) { return c.add(a).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (k) {
    return Promise.all(k.filter(function (n) { return n !== CACHE; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var p = e.request, u = new URL(p.url);
  var propio = u.origin === location.origin;
  // Canciones y listados públicos también se guardan. Nunca las peticiones con sesión del panel.
  var datos = /\/rest\/v1\/(canciones|agenda|contenido|links)$/.test(u.pathname) && !p.headers.has('authorization');
  if (p.method !== 'GET' || !(propio || datos)) return;
  var red = fetch(p).then(function (r) {
    if (!r.ok) return r;
    var copia = r.clone();
    return caches.open(CACHE).then(function (c) { return c.put(p, copia); }).catch(function () {}).then(function () { return r; });
  });
  e.waitUntil(red.catch(function () {}));
  function guardado() { return caches.match(p, { ignoreSearch: propio, ignoreVary: true }); }
  e.respondWith(new Promise(function (ok) {
    // Con señal débil no se queda esperando: a los 4 segundos usa la copia, si la hay
    var espera = setTimeout(function () { guardado().then(function (r) { if (r) ok(r); }); }, 4000);
    red.then(function (r) { clearTimeout(espera); ok(r); }).catch(function () {
      clearTimeout(espera);
      guardado().then(function (r) {
        return r || (p.mode === 'navigate' ? caches.match('index.html') : null);
      }).then(function (r) { ok(r || Response.error()); });
    });
  }));
});

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.titulo || 'Ágape Worship', {
    body: d.texto || 'Hay cambios en la app.', icon: 'icon-192.png', data: { url: d.url || './' }
  }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = new URL(e.notification.data.url, self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (v) {
    var abierta = v.find(function (c) { return c.url.indexOf(self.registration.scope) === 0 && c.url.indexOf('admin.html') < 0; });
    if (abierta) return abierta.focus().then(function (c) { return c.navigate(url); }).catch(function () {});
    return self.clients.openWindow(url);
  }));
});
