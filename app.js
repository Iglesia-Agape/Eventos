// Modo sin internet e instalación en el teléfono.
(function () {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');

  // Guarda de una vez lo importante, aunque no se haya abierto cada sección
  var cfg = window.AW_CONFIG || {};
  function descargar() {
    if (!cfg.url || !navigator.serviceWorker.controller || !navigator.onLine) return;
    var rutas = ['canciones?select=*&order=titulo', 'contenido?select=*'];
    var hoy = new Date();
    [0, 1].forEach(function (mas) {
      var d = new Date(hoy.getFullYear(), hoy.getMonth() + mas, 1);
      var m = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      var fin = m + '-' + new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      rutas.push('agenda?select=*&fecha=gte.' + m + '-01&fecha=lte.' + fin, 'links?select=*&mes=eq.' + m);
    });
    rutas.forEach(function (r) { fetch(cfg.url + '/rest/v1/' + r, { headers: { apikey: cfg.key } }).catch(function () {}); });
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    if (navigator.serviceWorker.controller) descargar();
    else navigator.serviceWorker.addEventListener('controllerchange', descargar, { once: true });
  }

  var franja = document.createElement('p');
  franja.textContent = 'Sin internet: se muestra lo último guardado.';
  franja.setAttribute('role', 'status');
  franja.style.cssText = 'margin:0;padding:8px 16px;background:#ffb59a;border-bottom:2px solid #000;text-align:center;font-weight:700;font-size:14px';
  function senal() { franja.hidden = navigator.onLine; }
  document.body.prepend(franja); senal();
  window.addEventListener('online', function () { senal(); descargar(); });
  window.addEventListener('offline', senal);

  var boton = document.getElementById('instalar'), ayuda = document.getElementById('ayuda-instalar');
  if (!boton) return;
  var instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  var oferta = null;
  if (!instalada && (ios || /Android/.test(navigator.userAgent))) boton.hidden = false;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); oferta = e; if (!instalada) boton.hidden = false; });
  window.addEventListener('appinstalled', function () { boton.hidden = true; ayuda.hidden = true; });
  boton.onclick = function () {
    if (oferta) { oferta.prompt(); oferta = null; return; }
    ayuda.textContent = ios
      ? 'En iPhone o iPad: toque el botón Compartir (el cuadro con una flecha hacia arriba) y elija "Agregar a inicio".'
      : 'En Android: abra el menú ⋮ del navegador y elija "Instalar app" o "Agregar a la pantalla principal".';
    ayuda.hidden = !ayuda.hidden;
  };
})();
