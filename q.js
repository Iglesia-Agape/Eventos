// Redirección de los códigos QR dinámicos.
// El QR impreso apunta a  q.html?c=CODIGO . Aquí se consulta a Supabase (función qr_resolve)
// a dónde debe ir ese código y se redirige. Para cambiar el destino no hay que reimprimir
// nada: se edita desde el panel de administración (botón "QR dinámicos").
(function () {
  'use strict';

  var cfg = window.APP_CONFIG || {};
  var TIMEOUT_MS = 8000;

  function $(id) { return document.getElementById(id); }

  // Código: ?c=bienvenida  (o, si algún día se configura la dirección corta, /q/bienvenida)
  function readCode() {
    var c = new URLSearchParams(window.location.search).get('c');
    if (!c) {
      var m = window.location.pathname.match(/\/q\/([^\/?#]+)\/?$/i);
      if (m) c = decodeURIComponent(m[1]);
    }
    c = String(c || '').trim().toLowerCase();
    return /^[a-z0-9][a-z0-9_-]{1,39}$/.test(c) ? c : '';
  }

  function showMessage(title, text, canRetry) {
    $('msg-title').textContent = title;
    $('msg-text').textContent = text || '';
    $('msg-retry').classList.toggle('hidden', !canRetry);
    $('st-loading').classList.add('hidden');
    $('st-msg').classList.remove('hidden');
  }

  function showLoading() {
    $('st-msg').classList.add('hidden');
    $('st-loading').classList.remove('hidden');
  }

  // Solo se redirige a http(s): nunca javascript: ni otros esquemas.
  function isSafeUrl(u) {
    try {
      var x = new URL(String(u), window.location.href);
      return x.protocol === 'https:' || x.protocol === 'http:';
    } catch (e) { return false; }
  }

  async function resolve(code) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);
    try {
      var res = await fetch(String(cfg.SUPABASE_URL).replace(/\/+$/, '') + '/rest/v1/rpc/qr_resolve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': cfg.SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + cfg.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ p_code: code }),
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();   // texto con el destino, o null si no existe / está apagado
    } finally {
      clearTimeout(timer);
    }
  }

  async function go() {
    showLoading();
    var code = readCode();
    if (!code) {
      showMessage('Código no válido', 'Este enlace está incompleto. Pídele a quien te lo compartió que lo revise.', false);
      return;
    }
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      showMessage('Configuración incompleta', 'Falta la configuración del sitio (config.js).', false);
      return;
    }
    try {
      var url = await resolve(code);
      if (typeof url === 'string' && isSafeUrl(url)) {
        $('fallback-link').href = url;
        window.location.replace(url);
        return;
      }
      showMessage('Este código QR no está disponible', 'Puede que el evento haya terminado o que el enlace aún no esté activo. Consulta con el equipo de la iglesia.', false);
    } catch (e) {
      console.error('qr_resolve falló', e);
      showMessage('No pudimos abrir el enlace', 'Revisa tu conexión a internet e inténtalo de nuevo.', true);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('msg-retry').addEventListener('click', go);
    go();
  });
})();
