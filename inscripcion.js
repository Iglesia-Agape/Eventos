// Si el logo no carga, se oculta (antes era un atributo onerror; la CSP no permite manejadores dentro del HTML)
(function () {
  const logo = document.getElementById('logo');
  if (!logo) return;
  const hide = () => { logo.style.display = 'none'; };
  logo.addEventListener('error', hide);
  if (logo.complete && logo.naturalWidth === 0) hide();
})();

// ---- Configuración (misma fuente que el panel: config.js) ----
const cfg = window.APP_CONFIG || {};
const WEBHOOK_URL = (cfg.WEBHOOK_URL || '').trim();
const SB_URL = (cfg.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
const SB_KEY = (cfg.SUPABASE_ANON_KEY || '').trim();
const MAX_FILE = 10 * 1024 * 1024;

const $ = (id) => document.getElementById(id);
let sb = null, evt = null, myPass = null, myPasses = [];

function show(name) { ['st-loading', 'st-msg', 'st-form', 'st-pass', 'st-lookup'].forEach(n => $(n).classList.toggle('hidden', n !== name)); window.scrollTo(0, 0); }
function showMsg(icon, title, text, lookup) { $('msg-icon').textContent = icon; $('msg-title').textContent = title; $('msg-text').textContent = text; $('msg-lookup').classList.toggle('hidden', !lookup); show('st-msg'); }
function fmtDate(d) { const x = new Date(d); return isNaN(x) ? d : x.toLocaleDateString('es-ES', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }); }
function newCode() { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = new Uint8Array(6); crypto.getRandomValues(r); return Array.from(r, v => a[v % a.length]).join(''); }
function formError(msg) { const e = $('form-error'); e.textContent = msg || ''; e.classList.toggle('hidden', !msg); }
const passKey = () => 'eventsync_mypass_' + evt.id;          // formato anterior (un solo pase)
const passesKey = () => 'eventsync_mypasses_' + evt.id;      // lista de pases inscritos desde este dispositivo
function loadPasses() {
  let list = [];
  try { const a = JSON.parse(localStorage.getItem(passesKey())); if (Array.isArray(a)) list = a.filter(x => x && x.code && x.name); } catch (e) {}
  try { const old = JSON.parse(localStorage.getItem(passKey())); if (old && old.code && !list.some(x => x.code === old.code)) list.unshift(old); } catch (e) {}
  return list;
}
function savePasses() { try { localStorage.setItem(passesKey(), JSON.stringify(myPasses.slice(-30))); } catch (e) {} }

// ---- Inicio ----
document.addEventListener('DOMContentLoaded', async () => {
  const id = new URLSearchParams(location.search).get('evento');
  if (!id) return showMsg('🔗', 'Enlace incompleto', 'Pide a la iglesia el enlace de inscripción del evento.');
  if (!SB_URL || !SB_KEY || !window.supabase) return showMsg('⚠️', 'Servicio no disponible', 'No pudimos conectar. Intenta de nuevo en unos minutos.');
  sb = window.supabase.createClient(SB_URL, SB_KEY);

  // Solo se descarga ESTE evento (nunca la lista de inscritos)
  const COLS = 'id,title,date,capacity,is_paid,price,bank_info,description,drive_folder_id';
  // Se prueban de más a menos columnas, por si alguna (imagen, cierre de inscripciones, campos) aún no existe en la base
  let data = null, error = null;
  for (const extra of [',image_url,registration_open,auto_close,registration_deadline,form_fields,group_registration', ',image_url,registration_open,auto_close,registration_deadline,form_fields', ',image_url,registration_open,auto_close,registration_deadline', ',image_url,registration_open,auto_close', ',image_url', '']) {
    ({ data, error } = await sb.from('events').select(COLS + extra).eq('id', id).maybeSingle());
    if (!error) break;
  }
  if (error || !data) return showMsg('🔍', 'Evento no encontrado', 'El enlace es inválido o el evento ya no está disponible.');
  evt = { id: data.id, title: data.title, date: data.date, capacity: data.capacity, isPaid: data.is_paid, price: parseFloat(data.price) || 0, description: data.description, driveFolderId: data.drive_folder_id, imageUrl: data.image_url || '', registrationOpen: data.registration_open !== false, autoClose: !!data.auto_close, registrationDeadline: data.registration_deadline || '', groupRegistration: data.group_registration === true, formFields: (window.FormFields ? FormFields.normalizeFormFields(data.form_fields) : []) };

  myPasses = loadPasses(); myPass = myPasses.length ? myPasses[myPasses.length - 1] : null;
  // La imagen del evento empieza a descargarse YA, mientras se consultan los cupos (antes esperaba a que terminara esa consulta)
  if (isSafeImage(evt.imageUrl)) setEventImage(evt.imageUrl);
  const spots = await remainingSpots();
  const closed = isClosedNow();
  const full = spots !== null && spots <= 0;
  if (closed || full) {
    // Quien ya se inscribió puede seguir viendo su pase aunque se hayan cerrado o llenado las inscripciones
    if (myPass) { $('btn-another').classList.add('hidden'); return showPass(myPass); }
    return closed ? showClosed() : showMsg('😔', 'Cupos agotados', 'Este evento alcanzó su capacidad máxima. Gracias por tu interés.', true);
  }
  await loadOccupancy();
  renderEvent(spots);
  $('btn-mypass').textContent = myPasses.length > 1 ? 'Ya inscribiste a ' + myPasses.length + ' personas: ver mis pases' : 'Ya te inscribiste: ver mi pase';
  $('btn-mypass').classList.toggle('hidden', !myPass);
  show('st-form');
});

// Inscripciones cerradas: a mano por el administrador, o solas al comenzar el evento.
// Esta es solo la comprobación visual; la base de datos también la aplica, así que no se puede saltar.
const HN_OFFSET_H = 6;   // Honduras = UTC-6, sin horario de verano
function autoCloseTime(e) {
  if (!e.autoClose) return null;
  const m = String(e.date || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + HN_OFFSET_H, +m[5]) : null;
}
// La fecha límite vence a las 00:00 del día siguiente (hora de Honduras)
function deadlineEnd(e) {
  const m = String(e.registrationDeadline || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3] + 1, HN_OFFSET_H, 0) : null;
}
function closeAtMs(e) {
  const c = [autoCloseTime(e), deadlineEnd(e)].filter(t => t !== null);
  return c.length ? Math.min(...c) : null;
}
const hnDayKey = (ms) => new Date(ms - HN_OFFSET_H * 3600000).toISOString().slice(0, 10);
function isClosedNow() {
  if (evt.registrationOpen === false) return true;
  const t = closeAtMs(evt);
  return t !== null && Date.now() >= t;
}
// Días que faltan para que se cierren las inscripciones ('' si no hay cierre programado)
function closeCountdownText() {
  const t = closeAtMs(evt);
  if (t === null || Date.now() >= t) return '';
  const last = hnDayKey(t - 1);
  const days = Math.round((Date.parse(last) - Date.parse(hnDayKey(Date.now()))) / 86400000);
  const lastTxt = new Date(Date.parse(last)).toLocaleDateString('es-HN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  if (days <= 0) return '⏳ Último día para inscribirse (hoy)';
  return '⏳ ' + (days === 1 ? 'Queda 1 día' : 'Quedan ' + days + ' días') + ' para inscribirse · hasta el ' + lastTxt;
}
function showClosed() { return showMsg('🔒', 'Inscripciones cerradas', 'Este evento ya no recibe nuevas inscripciones. Si necesitas inscribirte, comunícate con la iglesia.', true); }
async function registrationsOpen() {
  try {
    const { data, error } = await sb.rpc('event_accepts_registrations', { p_event_id: evt.id });
    return (error || typeof data !== 'boolean') ? null : data;
  } catch (e) { return null; }
}

// Cupos disponibles: usa la función SQL opcional; si no existe aún, simplemente no se muestra
async function remainingSpots() {
  try {
    const { data, error } = await sb.rpc('event_registration_count', { p_event_id: evt.id });
    if (error || typeof data !== 'number') return null;
    return evt.capacity - data;
  } catch (e) { return null; }
}

// Solo se muestran imágenes alojadas en el almacenamiento de Supabase (https)
function isSafeImage(u) { try { const x = new URL(u); return x.protocol === 'https:' && x.hostname.endsWith('.supabase.co'); } catch (e) { return false; } }
// Las imágenes nuevas se guardan en dos tamaños (-w1200 y -w800): el celular descarga solo la que necesita.
// Las imágenes antiguas (sin ese sufijo) se cargan como siempre.
function setEventImage(url) {
  const img = $('ev-image');
  if (img.dataset.url === url) return;
  img.dataset.url = url;
  if (/-w1200\.jpg$/.test(url)) {
    img.sizes = '(min-width: 576px) 544px, calc(100vw - 32px)';
    img.srcset = url.replace(/-w1200\.jpg$/, '-w800.jpg') + ' 800w, ' + url + ' 1200w';
  }
  img.src = url;
}
// Si la versión ligera no existe, se usa la grande; si tampoco carga, se oculta la imagen
$('ev-image').addEventListener('error', () => {
  const img = $('ev-image');
  if (img.hasAttribute('srcset')) { img.removeAttribute('srcset'); img.removeAttribute('sizes'); img.src = evt.imageUrl; return; }
  img.classList.add('hidden');
});

function renderEvent(spots) {
  $('ev-title').textContent = evt.title;
  if (isSafeImage(evt.imageUrl)) { setEventImage(evt.imageUrl); $('ev-image').classList.remove('hidden'); } else { $('ev-image').classList.add('hidden'); }
  $('ev-desc').textContent = evt.description || 'Te esperamos para vivir este evento juntos.';
  $('ev-date').textContent = evt.date ? fmtDate(evt.date) : 'Fecha por confirmar';
  const p = $('ev-price');
  if (evt.isPaid) {
    const pricedEvt = !!(window.FormFields && FormFields.hasPricing(evt.formFields));
    p.textContent = pricedEvt
      ? (evt.price > 0 ? 'Inscripción: L. ' + evt.price.toFixed(2) + ' + extras opcionales' : 'Inscripción gratuita · extras con costo')
      : 'Inscripción: L. ' + evt.price.toFixed(2);
    p.className = 'px-3 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold';
  } else {
    p.textContent = '✓ Evento 100% gratuito';
    p.className = 'px-3 py-1 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 font-bold';
  }
  if (spots !== null && spots <= 20) { $('ev-spots').textContent = 'Quedan ' + spots + ' cupos'; $('ev-spots').classList.remove('hidden'); }
  const cd = closeCountdownText();
  $('ev-countdown').textContent = cd;
  $('ev-countdown').classList.toggle('hidden', !cd);
  if (window.FormFields) FormFields.renderFormFields($('dyn-fields'), evt.formFields, { prefix: 'f-', occupancy });
  formShownAt = Date.now();
  $('group-box').classList.toggle('hidden', !evt.groupRegistration);
  renumberCompanions();
  updateTotals();
}

// Eventos con precio por opción (almuerzo, camisa...): el total cambia según lo que se elija
// Cupo por opción (talleres, almuerzos limitados): cuántas personas ya eligieron cada opción
let occupancy = {};
async function loadOccupancy() {
  if (!(evt && window.FormFields && FormFields.hasLimits(evt.formFields))) { occupancy = {}; return; }
  try {
    const { data, error } = await sb.rpc('ocupacion_opciones', { p_event_id: evt.id });
    if (!error && data && typeof data === 'object') occupancy = data;
  } catch (e) { /* si falla, la base de datos igual impide pasarse del cupo */ }
}
function fullChoices(extraData) {
  const out = [];
  FormFields.normalizeFormFields(evt.formFields).forEach(f => {
    if (f.key !== 'extra' || !f.limits) return;
    const a = extraData[f.id];
    if (!a || !f.limits[a]) return;
    const used = (occupancy[f.id] && occupancy[f.id][a]) || 0;
    if (used >= f.limits[a]) out.push(a);
  });
  return out;
}
const cupoMsg = (opt) => 'El cupo de «' + opt + '» se llenó. Elige otra opción para continuar.';
const priced = () => !!(evt && window.FormFields && FormFields.hasPricing(evt.formFields));
// ---- Grupo: la persona principal ('f-') + acompañantes ('g1-', 'g2-'...) ----
const MAX_GROUP = 10;
let companionN = 0;
const prefixes = () => ['f-'].concat(Array.from(document.querySelectorAll('#companions [data-prefix]')).map(d => d.dataset.prefix));
const totalOf = (px) => FormFields.computeTotal(evt.formFields, evt.price, FormFields.readAnswers(evt.formFields, px));
const totalNow = () => {
  const pxs = prefixes(), multi = pxs.length > 1;
  let total = 0, base = 0; const lines = [];
  pxs.forEach((px, i) => {
    const t = totalOf(px); total += t.total; base += t.base;
    t.lines.forEach(l => lines.push({ label: (multi ? 'Persona ' + (i + 1) + ' · ' : '') + l.label, amount: l.amount }));
  });
  return { base, total: Math.round(total * 100) / 100, lines };
};
// ¿Hay que pagar ahora? En eventos con precios por opción, solo si el total es mayor que 0
// Cada persona paga y sube su propio comprobante (px = 'f-' para quien inscribe, 'g1-'... para acompañantes)
const payFor = (px) => !!evt && evt.isPaid && (!priced() || totalOf(px).total > 0);
const proofMethod = (m) => ['BAC Credomatic', 'PayPal'].includes(m);
const payNow = () => payFor('f-');
const needsProof = () => payNow() && proofMethod($('f-method').value);
const fmtL = (n) => 'L. ' + Number(n).toLocaleString('es-HN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function updateTotals() {
  const box = $('total-box');
  const showBox = !!evt && evt.isPaid && (priced() || prefixes().length > 1);
  box.classList.toggle('hidden', !showBox);
  if (showBox) {
    const t = totalNow();
    const lines = $('total-lines');
    lines.innerHTML = '';
    const add = (label, amount) => {
      const d = document.createElement('div');
      d.className = 'flex items-center justify-between gap-3';
      const a = document.createElement('span'); a.textContent = label;
      const b = document.createElement('span'); b.className = 'font-mono whitespace-nowrap'; b.textContent = amount;
      d.appendChild(a); d.appendChild(b); lines.appendChild(d);
    };
    if (t.base > 0) add(prefixes().length > 1 ? 'Inscripción (' + prefixes().length + ' personas)' : 'Inscripción', fmtL(t.base));
    t.lines.forEach(l => add(l.label, '+ ' + fmtL(l.amount)));
    if (!t.lines.length && t.base === 0) add('Elige las opciones que quieras: las que tienen costo se suman aquí.', '');
    $('total-amount').textContent = fmtL(t.total);
  }
  const pay = payNow(), anyPay = prefixes().some(payFor);
  $('pay-channels').classList.toggle('hidden', !anyPay);
  $('pay-section').classList.toggle('hidden', !pay);
  $('btn-submit').textContent = anyPay ? 'Completar inscripción y obtener pase QR' : 'Confirmar asistencia y obtener pase QR';
  document.querySelectorAll('#companions [data-prefix]').forEach(w => {
    const px = w.dataset.prefix, box = w.querySelector('[data-pay]');
    if (!box) return;
    box.classList.toggle('hidden', !payFor(px));
    const m = $(px + 'method');
    w.querySelector('[data-proof]').classList.toggle('hidden', !(m && proofMethod(m.value)));
  });
  toggleProof();
}
function toggleProof() { $('proof-box').classList.toggle('hidden', !needsProof()); }
$('f-method').addEventListener('change', toggleProof);
$('dyn-fields').addEventListener('change', updateTotals);
$('companions').addEventListener('change', updateTotals);
$('f-proof').addEventListener('change', (e) => { const f = e.target.files[0]; $('proof-name').textContent = f ? '✓ ' + f.name + ' (' + Math.round(f.size / 1024) + ' KB)' : 'Máximo 10 MB. Se guarda de forma segura.'; });
$('btn-copy').addEventListener('click', () => { navigator.clipboard.writeText($('bac-acc').textContent).then(() => { $('btn-copy').textContent = '¡Copiado!'; setTimeout(() => $('btn-copy').textContent = 'Copiar', 2000); }); });
$('btn-mypass').addEventListener('click', () => myPass && showPass(myPass));

// ---- Acompañantes (inscripción en grupo) ----
function renumberCompanions() {
  document.querySelectorAll('#companions [data-prefix]').forEach((w, i) => { w.querySelector('[data-title]').textContent = 'Persona ' + (i + 2); });
  $('btn-add-person').classList.toggle('hidden', !evt || !evt.groupRegistration || prefixes().length >= MAX_GROUP);
}
function addCompanion() {
  if (prefixes().length >= MAX_GROUP) return;
  const n = ++companionN, px = 'g' + n + '-';
  const wrap = document.createElement('div');
  wrap.className = 'rounded-xl border border-slate-700 p-3 space-y-3';
  wrap.dataset.prefix = px;
  const head = document.createElement('div');
  head.className = 'flex items-center justify-between';
  const title = document.createElement('span'); title.setAttribute('data-title', ''); title.className = 'text-xs font-bold text-indigo-300';
  const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'text-xs text-rose-300 underline'; rm.textContent = 'Quitar';
  rm.addEventListener('click', () => { wrap.remove(); renumberCompanions(); updateTotals(); });
  head.appendChild(title); head.appendChild(rm); wrap.appendChild(head);
  const inner = document.createElement('div'); inner.className = 'space-y-4'; wrap.appendChild(inner);
  // Pago individual: cada acompañante elige su forma de pago y sube su propio comprobante
  const payBox = document.createElement('div'); payBox.setAttribute('data-pay', ''); payBox.className = 'hidden space-y-3 pt-3 border-t border-slate-800';
  const ml = document.createElement('label'); ml.className = 'block text-xs font-medium text-slate-300 mb-1'; ml.htmlFor = px + 'method'; ml.textContent = '¿Cómo pagará esta persona? *';
  const ms = document.createElement('select'); ms.id = px + 'method'; ms.className = $('f-method').className; ms.innerHTML = $('f-method').innerHTML;
  const pf = document.createElement('div'); pf.setAttribute('data-proof', ''); pf.className = 'hidden';
  const pl = document.createElement('label'); pl.className = 'block text-xs font-medium text-slate-300 mb-1'; pl.htmlFor = px + 'proof'; pl.textContent = 'Comprobante de esta persona *';
  const pi = document.createElement('input'); pi.type = 'file'; pi.id = px + 'proof'; pi.accept = 'image/*,.pdf'; pi.className = 'w-full text-xs text-slate-300';
  pf.appendChild(pl); pf.appendChild(pi);
  payBox.appendChild(ml); payBox.appendChild(ms); payBox.appendChild(pf); wrap.appendChild(payBox);
  $('companions').appendChild(wrap);
  FormFields.renderFormFields(inner, evt.formFields, { prefix: px, occupancy });
  // Para ahorrar tiempo: el celular de quien inscribe se copia (se puede cambiar)
  const mp = $('f-phone'), cp = $(px + 'phone');
  if (mp && cp && mp.value) cp.value = mp.value;
  renumberCompanions(); updateTotals();
  const first = inner.querySelector('input,select,textarea'); if (first) first.focus();
}
function clearCompanions() { $('companions').innerHTML = ''; companionN = 0; renumberCompanions(); }
$('btn-add-person').addEventListener('click', addCompanion);

// ---- Google Apps Script (misma comunicación que el panel) ----
async function postToGoogleScript(payload) {
  if (!WEBHOOK_URL) return { success: false, error: 'Webhook no configurado' };
  try {
    const res = await fetch(WEBHOOK_URL, { method: 'POST', mode: 'cors', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
    return await res.json();
  } catch (err) { return { success: false, error: err.message || String(err) }; }
}

// Inscripción repetida (mismo nombre y celular en este evento). La función SQL es opcional:
// si no existe se omite, y la base de datos igual impide el duplicado.
const DUP_MSG = 'Ya existe una inscripción con este nombre y celular en este evento. Si necesitas tu pase, toca «Recupéralo aquí» debajo del formulario.';
async function alreadyRegistered(name, phone) {
  try {
    const { data, error } = await sb.rpc('inscripcion_duplicada', { p_event_id: evt.id, p_name: name, p_phone: phone });
    return !error && data === true;
  } catch (e) { return false; }
}

// Compresión de fotos en el navegador (igual que antes)
function compressImageFile(file, maxWidth = 1600, quality = 0.8) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      if (!file.type.startsWith('image/')) return resolve(reader.result.split(',')[1]);
      const img = new Image();
      img.src = event.target.result;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let w = img.width, h = img.height;
        if (w > maxWidth) { h = Math.round(h * maxWidth / w); w = maxWidth; }
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality).split(',')[1]);
      };
      img.onerror = () => resolve(event.target.result.split(',')[1]);
    };
  });
}

// ---- Envío (una persona o un grupo) ----
let formShownAt = Date.now();
const digitsOf = (v) => String(v || '').replace(/\D/g, '');
// Cupo por opción sumando a todo el grupo
function groupFull(people) {
  const out = [], cnt = {};
  people.forEach(p => Object.keys(p.extraData || {}).forEach(fid => { const k = fid + '\u0000' + p.extraData[fid]; cnt[k] = (cnt[k] || 0) + 1; }));
  FormFields.normalizeFormFields(evt.formFields).forEach(f => {
    if (f.key !== 'extra' || !f.limits) return;
    Object.keys(f.limits).forEach(opt => {
      const n = cnt[f.id + '\u0000' + opt] || 0; if (!n) return;
      const used = (occupancy[f.id] && occupancy[f.id][opt]) || 0;
      if (used + n > f.limits[opt]) out.push(opt);
    });
  });
  return out;
}
function refreshAllOccupancy() {
  FormFields.refreshOccupancy($('dyn-fields'), evt.formFields, 'f-', occupancy, false, true);
  document.querySelectorAll('#companions [data-prefix]').forEach(w => FormFields.refreshOccupancy(w, evt.formFields, w.dataset.prefix, occupancy, false, true));
  updateTotals();
}
// Traduce un error de la base de datos a una frase corta
function regErrorText(error) {
  const m = String((error && error.message) || '');
  if (m.includes('uq_registrations_event_name_phone')) return { text: 'ya estaba inscrita', stop: false };
  if (m.includes('DEMASIADAS_SOLICITUDES')) return { text: 'hay demasiadas inscripciones desde esta conexión; espera unos minutos', stop: true };
  const mc = /CUPO_LLENO\|([^|]*)\|(.*)$/.exec(m);
  if (mc) return { text: 'se llenó el cupo de «' + mc[2].trim() + '»', stop: false, cupo: true };
  return { text: 'no se pudo completar', stop: false };
}

$('reg-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  formError('');
  // Anti-bots: el campo trampa invisible solo lo llenan los robots; y nadie llena un formulario en menos de 2 segundos
  if ($('f-website').value) return showMsg('✅', '¡Listo!', 'Recibimos tu solicitud.');
  if (Date.now() - formShownAt < 2500) return formError('Revisa tus datos y vuelve a tocar el botón.');

  const pxs = prefixes(), multi = pxs.length > 1;
  const people = [];
  for (let i = 0; i < pxs.length; i++) {
    const r = FormFields.readFormFields(evt.formFields, pxs[i], false);
    if (r.error) return formError((multi ? 'Persona ' + (i + 1) + ': ' : '') + r.error);
    people.push({ px: pxs[i], name: r.name, phone: r.phone, age: r.age, extraData: r.extraData, tot: priced() ? totalOf(pxs[i]) : null });
  }
  const seen = {};
  for (let i = 0; i < people.length; i++) {
    const k = people[i].name.toLowerCase().replace(/\s+/g, '') + '|' + digitsOf(people[i].phone);
    if (seen[k] !== undefined) return formError('Persona ' + (i + 1) + ' y persona ' + (seen[k] + 1) + ' tienen el mismo nombre y celular.');
    seen[k] = i;
  }
  for (let i = 0; i < people.length; i++) {
    const p = people[i], who = multi ? 'Persona ' + (i + 1) + ': ' : '';
    p.pay = payFor(p.px);
    p.method = p.pay ? $(p.px + 'method').value : 'Gratuito';
    p.proof = p.pay && proofMethod(p.method);
    p.file = p.proof ? $(p.px + 'proof').files[0] : null;
    p.status = p.pay ? (p.proof ? 'En Revisión' : (p.method === 'POS' ? 'Pendiente Pago (POS)' : p.method === 'Efectivo' ? 'Pendiente Pago (Efectivo)' : 'Pendiente Pago')) : 'Exento';
    if (p.proof) {
      if (!p.file) return formError(who + 'adjunta el comprobante o captura del pago.');
      if (!(p.file.type.startsWith('image/') || p.file.type === 'application/pdf')) return formError(who + 'el comprobante debe ser una foto o un PDF.');
      if (p.file.size > MAX_FILE) return formError(who + 'el archivo pesa más de 10 MB. Elige uno más liviano.');
    }
  }

  const btn = $('btn-submit'), prog = $('progress'), progText = $('progress-text');
  btn.disabled = true; prog.classList.remove('hidden');
  try {
    if ((await registrationsOpen()) === false) return showClosed();
    for (let i = 0; i < people.length; i++) {
      if (people[i].phone && await alreadyRegistered(people[i].name, people[i].phone)) {
        return formError((multi ? people[i].name + ': ' : '') + DUP_MSG);
      }
    }

    // Volver a revisar cupos justo antes de inscribir
    const spots = await remainingSpots();
    if (spots !== null && spots <= 0) return showMsg('😔', 'Cupos agotados', 'Este evento alcanzó su capacidad máxima.', true);
    if (spots !== null && spots < people.length) return formError('Solo quedan ' + spots + ' cupos y quieres inscribir a ' + people.length + ' personas. Quita a alguien del formulario.');

    // Cupo por opción: se vuelve a revisar justo antes de inscribir (y antes de subir el comprobante)
    if (FormFields.hasLimits(evt.formFields)) {
      await loadOccupancy();
      const full = groupFull(people);
      if (full.length) { refreshAllOccupancy(); return formError(cupoMsg(full[0])); }
    }

    const codes = people.map(() => newCode());

    progText.textContent = multi ? 'Inscribiendo al grupo...' : 'Generando tu pase digital...';
    const done = [], failed = [];
    let stopped = '';
    for (let i = 0; i < people.length; i++) {
      const p = people[i];
      if (stopped) { failed.push({ p, why: stopped }); continue; }
      if (multi) progText.textContent = 'Inscribiendo ' + (i + 1) + ' de ' + people.length + '...';
      let receiptUrl = '';
      if (p.proof) {
        progText.textContent = 'Subiendo comprobante' + (multi ? ' de ' + p.name : '') + '...';
        const base64Data = await compressImageFile(p.file);
        const up = await postToGoogleScript({
          action: 'upload_receipt', folderId: evt.driveFolderId || '', eventName: evt.title, fileDataBase64: base64Data,
          fileType: p.file.type.startsWith('image/') ? 'image/jpeg' : p.file.type,
          fileName: `EVT-${codes[i]} - ${p.name} - ${p.method}.${p.file.type === 'application/pdf' ? 'pdf' : 'jpg'}`
        });
        if (!up || !up.success) { failed.push({ p, why: 'no se pudo subir el comprobante' }); continue; }
        receiptUrl = up.fileUrl;
      }
      const row = {
        id: 'reg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), event_id: evt.id, code: codes[i], name: p.name, phone: p.phone || null,
        age: Number.isInteger(p.age) ? p.age : null, is_paid: evt.isPaid, payment_method: p.method, payment_status: p.status,
        receipt_url: receiptUrl, attended: false, created_at: new Date().toISOString(), extra_data: p.extraData
      };
      if (p.tot) row.amount = p.tot.total;   // la base de datos lo vuelve a calcular y es la que manda
      let { error } = await sb.from('registrations').insert([row]);
      if (error && String(error.message || '').includes('extra_data')) {
        delete row.extra_data;
        ({ error } = await sb.from('registrations').insert([row]));
      }
      if (error) {
        console.error(error);
        const r = regErrorText(error);
        if (r.cupo) await loadOccupancy();
        if (r.stop) stopped = r.text;
        else if (!r.cupo && !r.text.includes('inscrita') && (await registrationsOpen()) === false) stopped = 'las inscripciones se cerraron';
        failed.push({ p, why: r.text });
        continue;
      }
      done.push({ code: codes[i], name: p.name, phone: p.phone, age: p.age, isPaid: evt.isPaid, paymentMethod: p.method, paymentStatus: p.status, amount: p.tot ? p.tot.total : (evt.isPaid ? evt.price : 0) });
    }

    if (!done.length) {
      if (failed[0] && failed[0].why.includes('inscrita')) return formError(DUP_MSG);
      if (failed.some(f => f.why.includes('se cerraron'))) return showClosed();
      if (failed[0] && failed[0].why.includes('llenó el cupo')) { refreshAllOccupancy(); return formError('Se llenó una de las opciones: ' + failed[0].why.replace('se llenó el cupo de ', 'cupo de ') + '. Elige otra para continuar.'); }
      return formError(multi ? 'No pudimos completar la inscripción: ' + failed[0].why + '.' : 'No pudimos completar tu inscripción. Inténtalo de nuevo en un momento.');
    }

    done.forEach(d => myPasses.push(d)); savePasses();
    try { confetti({ particleCount: 70, spread: 60, origin: { y: 0.6 } }); } catch (e) {}
    showPass(done[0]);
    if (failed.length) {
      const n = $('pass-notice');
      n.textContent = 'Se inscribieron ' + done.length + ' de ' + people.length + '. Faltaron: ' + failed.map(f => f.p.name + ' (' + f.why + ')').join('; ') + '. Toca «Inscribir a otra persona» para intentarlo de nuevo con ellos.';
      n.classList.remove('hidden');
    }
    clearCompanions();
  } finally {
    btn.disabled = false; prog.classList.add('hidden');
  }
});


// ---- Recuperar un pase ya existente (nombre completo + celular) ----
let lookupFrom = 'st-form';
function lookupError(msg) { const e = $('lk-error'); e.textContent = msg || ''; e.classList.toggle('hidden', !msg); }
function openLookup(from) {
  lookupFrom = from;
  $('lookup-form').reset();
  lookupError('');
  show('st-lookup');
}
$('btn-lookup-open').addEventListener('click', () => openLookup('st-form'));
$('msg-lookup').addEventListener('click', () => openLookup('st-msg'));
$('btn-lookup-back').addEventListener('click', () => show(lookupFrom));
$('lookup-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  lookupError('');
  const name = $('lk-name').value.replace(/\s+/g, ' ').trim();
  const phone = $('lk-phone').value.trim();
  if (name.length < 3) return lookupError('Escribe tu nombre completo.');
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return lookupError('Escribe tu número de celular (8 dígitos).');
  const btn = $('btn-lookup');
  btn.disabled = true; btn.textContent = 'Buscando...';
  try {
    const { data, error } = await sb.rpc('buscar_mi_pase', { p_event_id: evt.id, p_name: name, p_phone: phone });
    if (error) {
      console.error(error);
      return lookupError('Por ahora no se puede recuperar el pase desde aquí. Comunícate con la iglesia.');
    }
    if (!data || !data.code) {
      return lookupError('No encontramos una inscripción con ese nombre y celular. Revisa que estén escritos igual que al inscribirte, o comunícate con la iglesia.');
    }
    const p = { code: data.code, name: data.name, phone: data.phone, age: data.age, isPaid: !!data.is_paid, paymentMethod: data.payment_method, paymentStatus: data.payment_status, amount: data.amount != null ? Number(data.amount) : null };
    const i = myPasses.findIndex(x => x.code === p.code);
    if (i >= 0) myPasses[i] = p; else myPasses.push(p);
    savePasses();
    // Si las inscripciones están cerradas o llenas no se ofrece inscribir a otra persona
    $('btn-another').classList.toggle('hidden', lookupFrom === 'st-msg');
    showPass(p);
  } catch (e) {
    lookupError('No pudimos buscar tu pase. Revisa tu conexión e inténtalo de nuevo.');
  } finally {
    btn.disabled = false; btn.textContent = 'Buscar mi pase';
  }
});

// ---- Pase ----
function showPass(p) {
  myPass = p;
  $('pass-notice').classList.add('hidden');
  $('p-event').textContent = evt.title;
  $('p-code').textContent = 'EVT-' + p.code;
  $('p-name').textContent = p.name;
  const vis = window.FormFields ? FormFields.visibleFields(evt.formFields) : [];
  const phoneLab = ((vis.find(f => f.key === 'phone') || {}).label) || 'Cel';
  const ageLab = ((vis.find(f => f.key === 'age') || {}).label) || 'Edad';
  const bits = [];
  if (p.phone || p.dni) bits.push((p.phone ? phoneLab + ': ' + p.phone : 'DNI: ' + p.dni));
  if (p.age) bits.push(ageLab + ': ' + p.age);
  $('p-phone').textContent = bits.join(' • ');
  const st = $('p-status');
  const free = !p.isPaid || p.paymentStatus === 'Exento';
  const map = free ? ['✓ Acceso gratuito confirmado', 'indigo'] : p.paymentStatus === 'Pagado' ? ['✓ Pago aprobado', 'emerald'] : p.paymentStatus === 'En Revisión' ? ['⏳ Comprobante en revisión', 'amber'] : ['📍 Pagar en cafetería (' + p.paymentMethod + ')', 'sky'];
  st.textContent = map[0];
  st.className = 'inline-block text-xs font-semibold px-3 py-1 rounded-full border ' + { indigo: 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20', emerald: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20', amber: 'bg-amber-500/10 text-amber-400 border-amber-500/20', sky: 'bg-sky-500/10 text-sky-400 border-sky-500/20' }[map[1]];
  const amt = p.amount != null ? Number(p.amount) : (evt ? evt.price : 0);
  const pa = $('p-amount');
  pa.textContent = 'Total: ' + fmtL(amt);
  pa.classList.toggle('hidden', free || !(amt > 0));
  $('qr').innerHTML = '';
  new QRCode($('qr'), { text: 'EVT-' + p.code, width: 160, height: 160, colorDark: '#020617', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H });
  renderPassList();
  show('st-pass');
}

// Si desde este dispositivo se inscribió a más de una persona, se muestran todas para elegir cuál pase ver
function renderPassList() {
  const box = $('pass-list-box'), list = $('pass-list');
  box.classList.toggle('hidden', myPasses.length < 2);
  list.innerHTML = '';
  if (myPasses.length < 2) return;
  $('pass-list-title').textContent = 'Pases inscritos desde este dispositivo (' + myPasses.length + '): toca un nombre para verlo';
  myPasses.forEach(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p.name;   // textContent: el nombre nunca se interpreta como HTML
    const on = p.code === myPass.code;
    b.className = 'max-w-[10rem] truncate px-3 py-1.5 text-xs font-semibold rounded-full border transition ' + (on ? 'bg-indigo-600 text-white border-indigo-500' : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700');
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.addEventListener('click', () => showPass(p));
    list.appendChild(b);
  });
}

$('btn-print').addEventListener('click', () => window.print());
$('btn-another').addEventListener('click', () => {
  $('reg-form').reset();
  clearCompanions();
  if (window.FormFields) FormFields.renderFormFields($('dyn-fields'), evt.formFields, { prefix: 'f-', occupancy });
  $('proof-name').textContent = 'Máximo 10 MB. Se guarda de forma segura.';
  formError('');
  formShownAt = Date.now();
  show('st-form');
});
$('btn-wa').addEventListener('click', () => {
  const t = `¡Hola! Aquí está mi pase para *${evt.title}* en Ministerio Internacional Ágape.\n\n👤 *Nombre:* ${myPass.name}\n🔑 *Código de Entrada:* EVT-${myPass.code}\n📱 *Celular:* ${myPass.phone || myPass.dni || '-'}${(myPass.isPaid && myPass.paymentStatus !== 'Exento') ? `\n💳 *Estado:* ${myPass.paymentStatus}${Number(myPass.amount) > 0 ? ' (' + fmtL(myPass.amount) + ')' : ''}` : ''}\n\nPresenta este código al ingresar.`;
  window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(t), '_blank');
});

$('btn-save').addEventListener('click', () => {
  const qr = document.querySelector('#qr img') || document.querySelector('#qr canvas');
  const c = document.createElement('canvas'); c.width = 600; c.height = 800;
  const x = c.getContext('2d'), mid = c.width / 2;
  x.fillStyle = '#0f172a'; x.fillRect(0, 0, 600, 800);
  x.strokeStyle = '#334155'; x.lineWidth = 4; x.strokeRect(20, 20, 560, 760);
  x.fillStyle = '#6366f1'; x.fillRect(20, 20, 560, 100);
  x.textAlign = 'center'; x.fillStyle = '#fff'; x.font = 'bold 22px sans-serif'; x.fillText('MINISTERIO INTERNACIONAL ÁGAPE', mid, 60);
  x.fillStyle = '#e0e7ff'; x.font = '14px sans-serif'; x.fillText('PASE DIGITAL DE ACCESO', mid, 90);
  x.fillStyle = '#fff'; x.font = 'bold 24px sans-serif'; x.fillText(evt.title.substring(0, 36), mid, 170);
  if (qr) { x.fillStyle = '#fff'; x.fillRect(mid - 110, 210, 220, 220); x.drawImage(qr, mid - 95, 225, 190, 190); }
  x.fillStyle = '#34d399'; x.font = 'bold 32px monospace'; x.fillText('EVT-' + myPass.code, mid, 480);
  x.fillStyle = '#f8fafc'; x.font = 'bold 22px sans-serif'; x.fillText(myPass.name, mid, 530);
  x.fillStyle = '#94a3b8'; x.font = '16px monospace'; x.fillText('Cel: ' + (myPass.phone || myPass.dni || '-'), mid, 565);
  const freePass = !myPass.isPaid || myPass.paymentStatus === 'Exento';
  x.fillStyle = freePass ? '#38bdf8' : '#f59e0b'; x.font = 'bold 16px sans-serif'; x.fillText(freePass ? 'Acceso gratuito' : 'Estado: ' + myPass.paymentStatus, mid, 615);
  if (!freePass && Number(myPass.amount) > 0) { x.fillStyle = '#fbbf24'; x.font = 'bold 20px monospace'; x.fillText('Total: ' + fmtL(myPass.amount), mid, 650); }
  x.fillStyle = '#64748b'; x.font = '14px sans-serif'; x.fillText('Presenta este código en la entrada • www.agapehn.org', mid, 740);
  const a = document.createElement('a');
  a.download = 'Pase_' + myPass.name.replace(/\s+/g, '_') + '_EVT-' + myPass.code + '.png';
  a.href = c.toDataURL('image/png'); a.click();
});
