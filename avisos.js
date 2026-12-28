// Botón "Activar avisos": anota este teléfono para recibir notificaciones.
(function () {
  var PUBLICA = 'BO8cal32xPMhcyVpswgWJ_I-rB10tzhmsY0uXuHZ_S3IjF-Y4vmY3iAQqbxyHbbybbmftvLpDZ93ThFH_NkRlBg';
  var cfg = window.AW_CONFIG || {};
  var boton = document.getElementById('avisos'), ayuda = document.getElementById('ayuda-avisos');
  if (!boton || !cfg.url || !('serviceWorker' in navigator)) return;
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  function decir(t) { ayuda.textContent = t; ayuda.hidden = !t; }
  function estado(activo) { boton.textContent = activo ? '🔔 Avisos activados' : '🔔 Activar avisos'; boton.setAttribute('aria-pressed', activo); }
  function bytes(t) {
    var s = atob(t.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, function (c) { return c.charCodeAt(0); });
  }
  async function anotar(s) {
    var r = await fetch(cfg.url + '/rest/v1/suscripciones', { method: 'POST', headers: { apikey: cfg.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: s.endpoint, datos: s.toJSON() }) });
    if (!r.ok && r.status !== 409) throw new Error(r.status); // 409 = ya estaba anotado
  }
  if (!('PushManager' in window) || !('Notification' in window)) {
    if (!ios) return;
    estado(false); boton.hidden = false;
    boton.onclick = function () { decir('En iPhone primero instale la app (botón Compartir > "Agregar a inicio"), ábrala desde el ícono y active los avisos ahí.'); };
    return;
  }
  estado(false); boton.hidden = false;
  navigator.serviceWorker.ready.then(async function (reg) {
    var s = await reg.pushManager.getSubscription();
    if (s && Notification.permission === 'granted') { estado(true); anotar(s).catch(function () {}); }
  });
  boton.onclick = async function () {
    boton.disabled = true; decir('');
    try {
      // El permiso se pide primero, justo al tocar el botón (así lo exige iPhone)
      var permiso = await Notification.requestPermission();
      var reg = await navigator.serviceWorker.ready;
      var s = await reg.pushManager.getSubscription();
      if (boton.getAttribute('aria-pressed') === 'true') {
        if (s) await s.unsubscribe();
        estado(false); decir('Avisos desactivados en este teléfono.');
      } else if (permiso !== 'granted') {
        decir('Las notificaciones están bloqueadas. Actívelas en los ajustes del teléfono para esta app.');
      } else {
        s = s || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(PUBLICA) });
        await anotar(s);
        estado(true); decir('Listo. Este teléfono recibirá los avisos.');
      }
    } catch (e) { decir('No se pudo cambiar los avisos. Revise su internet e intente de nuevo.'); }
    boton.disabled = false;
  };
})();
