// Funciones extra del panel (index.html): trabajar sin internet, eventos de varios días,
// duplicar evento, gafetes, visitas nuevas, comparativo y estadísticas de QR.
// Usa las variables y funciones globales del panel (state, supabaseClient, esc, showToast...).
(function () {
  'use strict';

  var HN_OFFSET_H = 6;   // Honduras = UTC-6
  var QUEUE_KEY = 'eventsync_queue';
  var PX = window.PX = {};

  function $(id) { return document.getElementById(id); }
  function curEvent() { return state.events.find(function (e) { return e.id === state.currentEventId; }); }
  function el(tag, css, text) { var n = document.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; }

  // ------------------------------------------------------------------
  // Ventana emergente sencilla (con estilos propios, sin depender de Tailwind)
  // ------------------------------------------------------------------
  function modal(title, wide) {
    var ov = el('div', 'position:fixed;inset:0;background:rgba(2,6,23,.85);z-index:60;display:flex;align-items:center;justify-content:center;padding:16px');
    ov.setAttribute('data-px-modal', '');
    var box = el('div', 'background:#0f172a;border:1px solid #1e293b;border-radius:16px;width:100%;max-width:' + (wide ? '860px' : '560px') + ';max-height:90vh;overflow:auto;padding:20px;color:#e2e8f0;font-size:13px');
    var head = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px');
    head.appendChild(el('h3', 'font-size:16px;font-weight:700;color:#fff;margin:0', title));
    var x = el('button', 'background:#1e293b;color:#cbd5e1;border:0;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:12px', 'Cerrar');
    x.type = 'button';
    head.appendChild(x);
    box.appendChild(head);
    var body = el('div', '');
    box.appendChild(body);
    ov.appendChild(box);
    function close() { ov.remove(); }
    x.addEventListener('click', close);
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.body.appendChild(ov);
    return { body: body, close: close };
  }
  function btn(text, primary) {
    var b = el('button', 'border-radius:8px;padding:7px 14px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid ' + (primary ? '#6366f1' : '#334155') + ';background:' + (primary ? '#4f46e5' : '#1e293b') + ';color:#fff', text);
    b.type = 'button';
    return b;
  }
  var INPUT_CSS = 'background:#020617;border:1px solid #334155;border-radius:8px;padding:6px 10px;color:#fff;font-size:12px;';

  // ------------------------------------------------------------------
  // Fechas y eventos de varios días
  // ------------------------------------------------------------------
  function hnToday() { return new Date(Date.now() - HN_OFFSET_H * 3600000).toISOString().slice(0, 10); }
  function dayDiff(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
  PX.today = hnToday;
  PX.isMulti = function (evt) {
    return !!(evt && evt.endDate && evt.date && String(evt.date).slice(0, 10) < evt.endDate);
  };
  PX.totalDays = function (evt) { return PX.isMulti(evt) ? dayDiff(String(evt.date).slice(0, 10), evt.endDate) + 1 : 1; };
  PX.dayNumber = function (evt) {
    if (!PX.isMulti(evt)) return 1;
    return Math.min(PX.totalDays(evt), Math.max(1, dayDiff(String(evt.date).slice(0, 10), hnToday()) + 1));
  };
  PX.dayLabel = function (evt) { return 'Día ' + PX.dayNumber(evt) + ' de ' + PX.totalDays(evt); };
  PX.attendedToday = function (reg) { return (reg.attendedDays || []).indexOf(hnToday()) !== -1; };
  PX.setToday = function (reg, on) {
    var t = hnToday();
    var days = (reg.attendedDays || []).filter(function (d) { return d !== t; });
    if (on) days.push(t);
    reg.attendedDays = days;
    reg.attended = days.length > 0;
  };

  // ------------------------------------------------------------------
  // Trabajar sin internet: cola de cambios de asistencia/pago
  // ------------------------------------------------------------------
  PX.isNetworkError = function (e) {
    var m = String((e && (e.message || e.details)) || e || '');
    return /failed to fetch|networkerror|network request failed|load failed|network error|fetch/i.test(m);
  };
  PX.cachedRole = function () { try { return localStorage.getItem('eventsync_role') || null; } catch (e) { return null; } };
  function readQueue() { try { var q = JSON.parse(localStorage.getItem(QUEUE_KEY)); return q && typeof q === 'object' ? q : {}; } catch (e) { return {}; } }
  function writeQueue(q) { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) {} paintBanner(); }
  PX.pendingCount = function () { return Object.keys(readQueue()).length; };

  PX.attendancePayload = function (reg) {
    var p = { attended: !!reg.attended, payment_status: reg.paymentStatus };
    var evt = state.events.find(function (e) { return e.id === reg.eventId; });
    if (PX.isMulti(evt) || (reg.attendedDays && reg.attendedDays.length)) p.attended_days = reg.attendedDays || [];
    return p;
  };
  PX.enqueue = function (regId, payload) {
    var q = readQueue(); q[regId] = payload; writeQueue(q);
    showToast('Sin conexión: el cambio quedó guardado en este dispositivo y se enviará solo al volver el internet.', 'warning');
  };
  PX.reapplyQueue = function () {
    var q = readQueue();
    Object.keys(q).forEach(function (id) {
      var r = state.registrations.find(function (x) { return x.id === id; });
      if (!r) return;
      var p = q[id];
      if ('attended' in p) r.attended = p.attended;
      if ('payment_status' in p) r.paymentStatus = p.payment_status;
      if ('attended_days' in p) r.attendedDays = p.attended_days;
    });
  };
  var flushing = false;
  PX.flushQueue = async function (silent) {
    if (flushing || !supabaseClient || !navigator.onLine) return;
    var q = readQueue(), ids = Object.keys(q);
    if (!ids.length) return;
    flushing = true;
    var sent = 0, rejected = 0;
    try {
      for (var i = 0; i < ids.length; i++) {
        var res;
        try { res = await supabaseClient.from('registrations').update(q[ids[i]]).eq('id', ids[i]).select('id'); }
        catch (ex) { res = { error: ex }; }
        if (res.error && PX.isNetworkError(res.error)) break;       // se reintenta luego
        delete q[ids[i]];
        if (res.error || !res.data || !res.data.length) rejected++; else sent++;
        writeQueue(q);
      }
    } finally { flushing = false; }
    if (!silent || sent || rejected) {
      if (sent) showToast(sent + (sent === 1 ? ' cambio hecho sin internet ya se envió.' : ' cambios hechos sin internet ya se enviaron.'), 'success');
      if (rejected) showToast(rejected + ' cambio(s) hechos sin internet no se pudieron guardar (sin permiso o la inscripción ya no existe).', 'error');
    }
  };

  var banner = null;
  function paintBanner() {
    if (!banner) {
      banner = el('div', 'position:fixed;left:50%;transform:translateX(-50%);bottom:12px;z-index:70;padding:8px 16px;border-radius:999px;font-size:12px;font-weight:600;box-shadow:0 4px 20px rgba(0,0,0,.4);display:none');
      banner.id = 'px-offline';
      document.body.appendChild(banner);
    }
    var n = PX.pendingCount(), off = !navigator.onLine;
    if (!off && !n) { banner.style.display = 'none'; return; }
    banner.style.display = 'block';
    banner.style.background = off ? '#b45309' : '#0369a1';
    banner.style.color = '#fff';
    banner.textContent = (off ? 'Sin conexión · el escáner sigue funcionando' : 'Enviando cambios…') + (n ? ' · ' + n + ' sin enviar' : '');
  }
  PX.enterOffline = function () {
    var dot = $('status-dot'), txt = $('status-text');
    if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-400 inline-block';
    if (txt) txt.innerText = 'Sin conexión (datos guardados)';
    var b = $('badge-connection'); if (b) b.classList.remove('hidden');
    var l = $('btn-logout'); if (l) l.classList.remove('hidden');
    PX.reapplyQueue();
    enterAdminPanel();
    paintBanner();
    return true;
  };
  window.addEventListener('offline', paintBanner);
  window.addEventListener('online', async function () {
    paintBanner();
    await PX.flushQueue(false);
    if (supabaseClient && userRole) { try { await fetchAllDataFromSupabase(); } catch (e) {} }
    var dot = $('status-dot'), txt = $('status-text');
    if (userRole && dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-400 inline-block animate-pulse';
    if (userRole && txt) txt.innerText = isStaffRole() ? 'Conectado (Voluntario)' : 'Supabase Conectado';
    paintBanner();
  });
  setInterval(function () { if (PX.pendingCount() && navigator.onLine) PX.flushQueue(true); }, 15000);
  document.addEventListener('DOMContentLoaded', paintBanner);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  // ------------------------------------------------------------------
  // Duplicar evento
  // ------------------------------------------------------------------
  PX.duplicateEvent = function () {
    var evt = curEvent();
    if (!evt) return showToast('Primero selecciona un evento.', 'warning');
    if (typeof editingEventId !== 'undefined' && editingEventId) exitEditMode();
    switchTab('create');
    $('create-event-form').reset();
    $('new-title').value = evt.title || '';
    $('new-capacity').value = evt.capacity;
    $('new-is-paid').value = evt.isPaid ? 'true' : 'false';
    togglePaidOptions();
    $('new-price').value = evt.price != null ? evt.price : 0;
    $('new-bank-info').value = evt.bankInfo || '';
    $('new-desc').value = evt.description || '';
    $('new-auto-close').checked = !!evt.autoClose;
    $('new-group-reg').checked = !!evt.groupRegistration;
    draftFormFields = JSON.parse(JSON.stringify(FormFields.normalizeFormFields(evt.formFields)));
    renderFieldsEditor();
    var d = $('new-date'); if (d) d.focus();
    showToast('Copia lista: elige la nueva fecha y hora y toca «Crear Evento». (La imagen de portada no se copia.)', 'info');
  };

  // ------------------------------------------------------------------
  // Gafetes imprimibles
  // ------------------------------------------------------------------
  var printStyleAdded = false;
  function ensurePrintStyle() {
    if (printStyleAdded) return; printStyleAdded = true;
    var st = document.createElement('style');
    st.textContent = '#px-print{display:none}' +
      '@media print{body.px-printing>*:not(#px-print){display:none!important}body.px-printing #px-print{display:block!important;background:#fff}' +
      '@page{size:A4;margin:10mm}}';
    document.head.appendChild(st);
  }
  PX.openBadges = function () {
    var evt = curEvent();
    if (!evt) return showToast('Primero selecciona un evento.', 'warning');
    var regs = state.registrations.filter(function (r) { return r.eventId === evt.id; });
    if (!regs.length) return showToast('Este evento todavía no tiene inscritos.', 'warning');
    var m = modal('Gafetes: ' + evt.title);
    m.body.appendChild(el('p', 'color:#94a3b8;margin:0 0 12px', 'Se imprimen 8 por hoja (A4), con nombre grande y el QR del pase para escanear en la entrada. Recórtalos por la línea punteada.'));
    var sel = el('select', INPUT_CSS + 'width:100%;margin-bottom:12px');
    [['all', 'Todos los inscritos (' + regs.length + ')'], ['pending', 'Solo los que aún no han llegado'], ['paid', 'Solo con pago confirmado o exentos']].forEach(function (o) {
      var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op);
    });
    m.body.appendChild(sel);
    var go = btn('Imprimir gafetes', true);
    m.body.appendChild(go);
    go.addEventListener('click', function () {
      var list = regs.slice();
      if (sel.value === 'pending') list = list.filter(function (r) { return !r.attended; });
      if (sel.value === 'paid') list = list.filter(function (r) { return isPaymentSettled(r); });
      if (!list.length) return showToast('No hay nadie en esa selección.', 'warning');
      list.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'es'); });
      printBadges(evt, list);
      m.close();
    });
  };
  function printBadges(evt, list) {
    ensurePrintStyle();
    var old = $('px-print'); if (old) old.remove();
    var root = el('div', ''); root.id = 'px-print';
    var page = null;
    list.forEach(function (r, i) {
      if (i % 8 === 0) {
        page = el('div', 'display:grid;grid-template-columns:1fr 1fr;grid-template-rows:repeat(4,1fr);gap:0;width:190mm;height:277mm;page-break-after:always;break-after:page');
        root.appendChild(page);
      }
      var cell = el('div', 'border:1px dashed #94a3b8;padding:5mm;display:flex;align-items:center;gap:4mm;overflow:hidden;color:#000;font-family:Arial,sans-serif;box-sizing:border-box');
      var info = el('div', 'flex:1;min-width:0');
      info.appendChild(el('div', 'font-size:9pt;color:#444;text-transform:uppercase;letter-spacing:.5px', evt.title));
      var nm = String(r.name || '');
      info.appendChild(el('div', 'font-size:' + (nm.length > 26 ? '15' : nm.length > 18 ? '19' : '24') + 'pt;font-weight:800;line-height:1.1;margin:3mm 0;overflow-wrap:anywhere', nm));
      info.appendChild(el('div', 'font-family:monospace;font-size:10pt;font-weight:700', 'EVT-' + r.code));
      if (PX.isMulti(evt)) info.appendChild(el('div', 'font-size:8pt;color:#444', 'Válido todos los días'));
      info.appendChild(el('div', 'font-size:7pt;color:#666;margin-top:2mm', 'Ministerio Internacional Ágape'));
      cell.appendChild(info);
      try {
        var c = makeQrCanvas('EVT-' + r.code, 240);
        if (c) { var img = document.createElement('img'); img.src = c.toDataURL('image/png'); img.style.cssText = 'width:30mm;height:30mm;flex:none'; cell.appendChild(img); }
      } catch (e) {}
      page.appendChild(cell);
    });
    document.body.appendChild(root);
    document.body.classList.add('px-printing');
    var done = function () { document.body.classList.remove('px-printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(function () { window.print(); }, 250);
  }

  // ------------------------------------------------------------------
  // Visitas nuevas: seguimiento
  // ------------------------------------------------------------------
  function phoneKey(p) { return String(p || '').replace(/\D/g, '').replace(/^504(\d{8})$/, '$1'); }
  PX.firstTimers = function (evt) {
    var attendedElsewhere = {};
    state.registrations.forEach(function (r) {
      if (r.eventId === evt.id || !r.attended) return;
      var k = phoneKey(r.phone); if (k) attendedElsewhere[k] = true;
    });
    var seen = {}, out = [];
    state.registrations.forEach(function (r) {
      if (r.eventId !== evt.id || !r.attended) return;
      var k = phoneKey(r.phone);
      if (!k || attendedElsewhere[k] || seen[k]) return;
      seen[k] = true; out.push({ key: k, name: r.name, phone: r.phone });
    });
    return out.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'es'); });
  };
  var STATUS = [['pendiente', 'Pendiente'], ['contactado', 'Contactado'], ['integrado', 'Integrado'], ['no_contactar', 'No contactar']];
  PX.openFollowUp = async function () {
    var evt = curEvent();
    if (!evt) return showToast('Primero selecciona un evento.', 'warning');
    var m = modal('Visitas nuevas: ' + evt.title, true);
    var people = PX.firstTimers(evt);
    var tplKey = 'px_wa_tpl';
    var defTpl = '¡Hola {nombre}! Gracias por acompañarnos en {evento} en el Ministerio Internacional Ágape. Nos dio mucho gusto verte. ¿Cómo la pasaste? Si necesitas algo o quieres que oremos por ti, aquí estamos.';
    var tpl = defTpl; try { tpl = localStorage.getItem(tplKey) || defTpl; } catch (e) {}
    m.body.appendChild(el('p', 'color:#94a3b8;margin:0 0 10px', 'Personas que llegaron a este evento y que no habían llegado antes a ningún otro (se reconocen por el celular). Aquí marcas a quién ya contactaste.'));
    if (!people.length) { m.body.appendChild(el('p', 'color:#fff', 'Todavía no hay visitas nuevas con asistencia marcada en este evento.')); return; }
    m.body.appendChild(el('label', 'display:block;font-size:11px;color:#94a3b8;margin-bottom:4px', 'Mensaje de WhatsApp ({nombre} y {evento} se reemplazan solos)'));
    var ta = el('textarea', INPUT_CSS + 'width:100%;min-height:64px;margin-bottom:12px'); ta.value = tpl;
    ta.addEventListener('change', function () { try { localStorage.setItem(tplKey, ta.value); } catch (e) {} });
    m.body.appendChild(ta);
    var status = {};
    var sum = el('p', 'color:#cbd5e1;margin:0 0 8px;font-weight:600');
    var list = el('div', 'display:flex;flex-direction:column;gap:8px');
    m.body.appendChild(sum); m.body.appendChild(list);
    var res = await supabaseClient.from('person_follow_up').select('*');
    if (res.error) {
      list.appendChild(el('p', 'color:#fca5a5', 'No se pudo cargar el seguimiento: ' + res.error.message + ' (¿ya ejecutaste migracion_mejoras_v3.sql?)'));
      return;
    }
    (res.data || []).forEach(function (r) { status[r.phone_key] = r; });
    function paintSum() {
      var done = people.filter(function (p) { var s = status[p.key]; return s && s.status !== 'pendiente'; }).length;
      sum.textContent = people.length + ' visita' + (people.length === 1 ? '' : 's') + ' nueva' + (people.length === 1 ? '' : 's') + ' · ' + done + ' ya atendida' + (done === 1 ? '' : 's');
    }
    paintSum();
    people.forEach(function (p) {
      var cur = status[p.key] || { status: 'pendiente', note: '' };
      var row = el('div', 'background:#020617;border:1px solid #1e293b;border-radius:12px;padding:10px;display:flex;flex-wrap:wrap;gap:8px;align-items:center');
      var who = el('div', 'flex:1;min-width:160px');
      who.appendChild(el('div', 'color:#fff;font-weight:600', p.name));
      who.appendChild(el('div', 'color:#94a3b8;font-family:monospace;font-size:11px', p.phone));
      row.appendChild(who);
      var s = el('select', INPUT_CSS);
      STATUS.forEach(function (o) { var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; if (o[0] === cur.status) op.selected = true; s.appendChild(op); });
      var note = el('input', INPUT_CSS + 'flex:1;min-width:140px'); note.type = 'text'; note.placeholder = 'Nota (opcional)'; note.maxLength = 300; note.value = cur.note || '';
      var wa = el('a', 'text-decoration:none;background:#059669;color:#fff;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:600', 'WhatsApp');
      wa.target = '_blank'; wa.rel = 'noopener';
      function link() {
        var first = String(p.name || '').split(' ')[0];
        var txt = ta.value.replace(/\{nombre\}/g, first).replace(/\{evento\}/g, evt.title);
        var num = phoneKey(p.phone);
        wa.href = 'https://wa.me/504' + num + '?text=' + encodeURIComponent(txt);
      }
      link(); ta.addEventListener('input', link);
      async function save() {
        var email = ''; try { var u = await supabaseClient.auth.getUser(); email = (u.data && u.data.user && u.data.user.email) || ''; } catch (e) {}
        var row2 = { phone_key: p.key, name: p.name, status: s.value, note: note.value.trim() || null, updated_by: email, updated_at: new Date().toISOString() };
        var r2 = await supabaseClient.from('person_follow_up').upsert(row2, { onConflict: 'phone_key' });
        if (r2.error) return showToast('No se pudo guardar: ' + r2.error.message, 'error');
        status[p.key] = row2; paintSum();
        showToast('Seguimiento de ' + p.name + ' guardado.', 'success');
      }
      s.addEventListener('change', save); note.addEventListener('change', save);
      row.appendChild(s); row.appendChild(note); row.appendChild(wa);
      list.appendChild(row);
    });
  };

  // ------------------------------------------------------------------
  // Comparativo entre eventos
  // ------------------------------------------------------------------
  PX.openCompare = function () {
    if (!state.events.length) return showToast('Todavía no hay eventos.', 'warning');
    var m = modal('Comparar eventos', true);
    var rows = state.events.map(function (e) {
      var regs = state.registrations.filter(function (r) { return r.eventId === e.id; });
      var att = regs.filter(function (r) { return r.attended; }).length;
      var money = e.isPaid ? regs.filter(function (r) { return r.paymentStatus === 'Pagado'; }).reduce(function (a, r) { return a + regAmountOf(r); }, 0) : 0;
      return { e: e, n: regs.length, att: att, money: money };
    }).sort(function (a, b) { return String(b.e.date || '').localeCompare(String(a.e.date || '')); });

    // Gráfica de barras: inscritos vs. asistieron (más reciente a la izquierda)
    var shown = rows.slice(0, 12).reverse();
    var max = Math.max.apply(null, shown.map(function (r) { return Math.max(r.n, r.att); }).concat([1]));
    var W = Math.max(480, shown.length * 70), H = 200, pad = 28, bw = 18;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + (H + 44)); svg.style.cssText = 'width:100%;height:auto;max-height:280px';
    function sEl(t, a, txt) { var n = document.createElementNS(ns, t); Object.keys(a).forEach(function (k) { n.setAttribute(k, a[k]); }); if (txt != null) n.textContent = txt; svg.appendChild(n); return n; }
    sEl('line', { x1: pad, y1: H, x2: W - 4, y2: H, stroke: '#334155' });
    shown.forEach(function (r, i) {
      var x = pad + i * ((W - pad - 8) / shown.length) + 6;
      var h1 = r.n / max * (H - 22), h2 = r.att / max * (H - 22);
      sEl('rect', { x: x, y: H - h1, width: bw, height: h1, rx: 3, fill: '#6366f1' });
      sEl('rect', { x: x + bw + 3, y: H - h2, width: bw, height: h2, rx: 3, fill: '#34d399' });
      sEl('text', { x: x + bw / 2, y: H - h1 - 4, 'text-anchor': 'middle', 'font-size': 10, fill: '#cbd5e1' }, r.n);
      sEl('text', { x: x + bw + 3 + bw / 2, y: H - h2 - 4, 'text-anchor': 'middle', 'font-size': 10, fill: '#cbd5e1' }, r.att);
      var t = String(r.e.title || ''); if (t.length > 11) t = t.slice(0, 10) + '…';
      sEl('text', { x: x + bw + 1, y: H + 14, 'text-anchor': 'middle', 'font-size': 10, fill: '#94a3b8' }, t);
      sEl('text', { x: x + bw + 1, y: H + 27, 'text-anchor': 'middle', 'font-size': 9, fill: '#64748b' }, String(r.e.date || '').slice(5, 10).split('-').reverse().join('/'));
    });
    var legend = el('div', 'display:flex;gap:16px;font-size:11px;color:#cbd5e1;margin:0 0 6px');
    [['#6366f1', 'Inscritos'], ['#34d399', 'Asistieron']].forEach(function (l) {
      var s = el('span', 'display:inline-flex;align-items:center;gap:6px');
      s.appendChild(el('span', 'width:10px;height:10px;border-radius:2px;background:' + l[0])); s.appendChild(document.createTextNode(l[1])); legend.appendChild(s);
    });
    m.body.appendChild(legend); m.body.appendChild(svg);

    // Personas distintas / que repiten
    var perEvt = {};
    state.registrations.forEach(function (r) { if (!r.attended) return; var k = phoneKey(r.phone); if (!k) return; (perEvt[k] = perEvt[k] || {})[r.eventId] = 1; });
    var ppl = Object.keys(perEvt), rep = ppl.filter(function (k) { return Object.keys(perEvt[k]).length > 1; }).length;
    m.body.appendChild(el('p', 'color:#cbd5e1;margin:12px 0', ppl.length + ' personas distintas han asistido a algún evento; ' + rep + ' han venido a más de uno (' + (ppl.length ? Math.round(rep / ppl.length * 100) : 0) + '%).'));

    var tbl = el('table', 'width:100%;border-collapse:collapse;font-size:12px');
    var th = el('tr', 'color:#94a3b8;text-align:left');
    ['Evento', 'Fecha', 'Inscritos', 'Cupo', 'Asistieron', '% asistencia', 'Recaudado'].forEach(function (h, i) { th.appendChild(el('th', 'padding:6px 8px;border-bottom:1px solid #1e293b;' + (i > 1 ? 'text-align:right' : ''), h)); });
    tbl.appendChild(th);
    rows.forEach(function (r) {
      var tr = el('tr', 'border-bottom:1px solid #1e293b');
      var d = String(r.e.date || '').slice(0, 10);
      [[r.e.title, 0], [d, 0], [r.n, 1], [r.e.capacity, 1], [r.att, 1], [r.n ? Math.round(r.att / r.n * 100) + '%' : '—', 1], [r.e.isPaid ? fmtL(r.money) : 'Gratis', 1]].forEach(function (c) {
        tr.appendChild(el('td', 'padding:6px 8px;' + (c[1] ? 'text-align:right;font-variant-numeric:tabular-nums' : ''), c[0]));
      });
      tbl.appendChild(tr);
    });
    m.body.appendChild(tbl);
  };

  // ------------------------------------------------------------------
  // Escaneos por día de un QR dinámico
  // ------------------------------------------------------------------
  PX.qrStats = async function (code) {
    var box = $('qrs-stats-' + code);
    if (!box) return;
    if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    box.textContent = 'Cargando…';
    var res = await supabaseClient.rpc('qr_stats', { p_code: code, p_days: 30 });
    box.textContent = '';
    if (res.error) {
      box.appendChild(el('p', 'color:#fca5a5;font-size:11px', 'No se pudieron cargar las estadísticas: ' + res.error.message + ' (¿ya ejecutaste migracion_mejoras_v3.sql?)'));
      return;
    }
    var data = res.data || [], total = data.reduce(function (a, r) { return a + r.scans; }, 0);
    var peak = data.reduce(function (a, r) { return r.scans > a.scans ? r : a; }, { scans: 0, day: '' });
    box.appendChild(el('p', 'font-size:11px;font-weight:600;color:#cbd5e1;margin:0 0 6px', 'Últimos 30 días: ' + total + ' escaneos' + (peak.scans ? ' · el día con más: ' + peak.day.slice(8) + '/' + peak.day.slice(5, 7) + ' (' + peak.scans + ')' : '')));
    if (!total) { box.appendChild(el('p', 'font-size:11px;color:#94a3b8;margin:0', 'Aún no hay escaneos registrados en este período (se empiezan a contar por día desde que ejecutaste la migración v3).')); return; }
    var ns = 'http://www.w3.org/2000/svg', W = 300, H = 70, max = Math.max.apply(null, data.map(function (r) { return r.scans; }).concat([1]));
    var svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + (H + 16)); svg.style.cssText = 'width:100%;height:auto';
    var bw = W / data.length;
    data.forEach(function (r, i) {
      var h = r.scans / max * H;
      var rc = document.createElementNS(ns, 'rect');
      rc.setAttribute('x', i * bw + 1); rc.setAttribute('y', H - h); rc.setAttribute('width', Math.max(bw - 2, 1)); rc.setAttribute('height', Math.max(h, r.scans ? 1 : 0)); rc.setAttribute('rx', 1.5); rc.setAttribute('fill', '#6366f1');
      var tt = document.createElementNS(ns, 'title'); tt.textContent = r.day.slice(8) + '/' + r.day.slice(5, 7) + ': ' + r.scans; rc.appendChild(tt);
      svg.appendChild(rc);
      if (i % 7 === 0 || i === data.length - 1) {
        var t = document.createElementNS(ns, 'text'); t.setAttribute('x', i * bw + bw / 2); t.setAttribute('y', H + 12); t.setAttribute('font-size', 8); t.setAttribute('fill', '#94a3b8'); t.setAttribute('text-anchor', 'middle'); t.textContent = r.day.slice(8) + '/' + r.day.slice(5, 7);
        svg.appendChild(t);
      }
    });
    box.appendChild(svg);
  };
})();
