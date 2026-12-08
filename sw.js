// Service worker del panel: permite abrirlo e instalarlo sin internet.
// - Archivos propios: primero la red; si no hay internet, la última copia guardada.
// - Librerías externas (versiones fijas): se guardan la primera vez y se reutilizan.
// - NUNCA toca Supabase ni Google Apps Script: los datos siempre vienen de la red.
const V = 'agape-panel-v1';
const SHELL = ['./', 'index.html', 'estilos.css', 'config.js', 'form-fields.js?v=5', 'panel-extras.js?v=1', 'Logo.png', 'manifest.webmanifest', 'icono-192.png'];
const CDN = [
  'https://unpkg.com/lucide@0.469.0',
  'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js',
  'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4',
  'https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.2/dist/confetti.browser.min.js'
];
const CDN_HOSTS = ['unpkg.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    await Promise.allSettled(SHELL.map((u) => c.add(u)));
    await Promise.allSettled(CDN.map((u) => c.add(new Request(u, { mode: 'no-cors' }))));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== V).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(V);
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      try { c.put(req, res.clone()); } catch (err) {}
      return res;
    })());
    return;
  }

  if (url.origin !== self.location.origin) return;   // Supabase, Google, etc.: sin intervenir

  e.respondWith((async () => {
    const c = await caches.open(V);
    try {
      const res = await fetch(req);
      if (res && res.ok) c.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await c.match(req);
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const home = await c.match('index.html') || await c.match('./');
        if (home) return home;
      }
      throw err;
    }
  })());
});
