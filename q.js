// Redirección de los códigos QR dinámicos.
// El QR impreso apunta a  q.html?c=CODIGO . Aquí se consulta a Supabase (función qr_resolve)
// qué hacer con ese código y se actúa según la respuesta:
//   redirect -> ir a un enlace fijo
//   event    -> ir a la inscripción de un evento
//   list     -> mostrar los eventos con inscripciones abiertas
//   fallback -> mostrar un mensaje (no hay evento abierto, o el QR está apagado)
//   missing  -> el código no existe
// Para cambiar a dónde lleva un QR no hay que reimprimir nada: se edita desde el panel
// de administración (botón "QR dinámicos").
(function () {
  'use strict';

  var cfg = window.APP_CONFIG || {};
  var TIMEOUT_MS = 8000;
  var DEFAULT_FALLBACK_TEXT = 'Por ahora no hay inscripciones abiertas. ¡Pronto habrá nuevos eventos!';
  var DEFAULT_FALLBACK_URL = 'https://www.agapehn.org';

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

  // Carpeta del sitio (donde vive inscripcion.html), sea q.html?c=... o /q/codigo
  function siteBase() {
    var path = window.location.pathname.replace(/\/q\/[^\/]*\/?$/i, '/');
    return window.location.origin + path;
  }
  function eventUrl(id) {
    var u = new URL('inscripcion.html', siteBase());
    u.searchParams.set('evento', String(id));
    return u.href;
  }

  // Solo se redirige a http(s): nunca javascript: ni otros esquemas.
  function isSafeUrl(u) {
    try {
      var x = new URL(String(u), window.location.href);
      return x.protocol === 'https:' || x.protocol === 'http:';
    } catch (e) { return false; }
  }

  function hideAll() {
    $('st-loading').classList.add('hidden');
    $('st-msg').classList.add('hidden');
    $('st-list').classList.add('hidden');
  }

  function showLoading() {
    hideAll();
    $('st-loading').classList.remove('hidden');
  }

  function showMessage(title, text, canRetry, linkUrl, linkText) {
    hideAll();
    $('msg-title').textContent = title;
    $('msg-text').textContent = text || '';
    $('msg-retry').classList.toggle('hidden', !canRetry);
    var link = $('msg-link');
    if (linkUrl && isSafeUrl(linkUrl)) {
      link.href = linkUrl;
      link.textContent = linkText || 'Más información';
      link.classList.remove('hidden');
    } else {
      link.classList.add('hidden');
    }
    $('st-msg').classList.remove('hidden');
  }

  function formatDate(raw) {
    if (!raw) return '';
    var d = new Date(raw);
    if (isNaN(d.getTime())) return String(raw);
    return d.toLocaleString('es-HN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function showList(events) {
    var box = $('list-items');
    box.textContent = '';
    events.forEach(function (ev) {
      if (!ev || !ev.id) return;
      var a = document.createElement('a');
      a.href = eventUrl(ev.id);
      a.className = 'block w-full p-4 rounded-2xl bg-slate-900 border border-slate-800 hover:border-indigo-500 transition';
      var t = document.createElement('p');
      t.className = 'text-sm font-bold text-white';
      t.textContent = ev.title || 'Evento';
      a.appendChild(t);
      var when = formatDate(ev.date);
      if (when) {
        var d = document.createElement('p');
        d.className = 'text-xs text-slate-400 mt-1';
        d.textContent = when;
        a.appendChild(d);
      }
      box.appendChild(a);
    });
    hideAll();
    $('st-list').classList.remove('hidden');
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
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function goTo(url) {
    $('fallback-link').href = url;
    window.location.replace(url);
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
      var r = await resolve(code);
      if (typeof r === 'string') r = { type: 'redirect', url: r };   // respuesta de la versión anterior de qr_resolve
      r = r || { type: 'missing' };

      if (r.type === 'redirect' && isSafeUrl(r.url)) {
        goTo(r.url);
      } else if (r.type === 'event' && r.event_id) {
        goTo(eventUrl(r.event_id));
      } else if (r.type === 'list' && Array.isArray(r.events) && r.events.length) {
        showList(r.events);
      } else if (r.type === 'fallback') {
        showMessage('Aviso', r.message || DEFAULT_FALLBACK_TEXT, false,
                    r.url && isSafeUrl(r.url) ? r.url : DEFAULT_FALLBACK_URL,
                    r.url ? 'Más información' : 'Ir al sitio de la iglesia');
      } else {
        showMessage('Este código QR no está disponible', 'Puede que el evento haya terminado o que el enlace aún no esté activo. Consulta con el equipo de la iglesia.', false);
      }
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
