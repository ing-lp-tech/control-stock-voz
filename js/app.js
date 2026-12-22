// StockVoz · interfaz principal: navegación, vistas y eventos.
import { CONFIG } from './config.js';
import {
  byId, $, $$, esc, icon, hydrateIcons, toast, ask, fmt, txt, upper, num, debounce, relTime, busy, flashDone, shake,
  beep, vibrate, initInteractions, animateNumber, readJSON, writeJSON, initials, waLink, money, moneyIn, parseMoney, round2, setMoneyCurrency,
  PLANS, planName,
} from './utils.js';
import { fetchBlue, fetchBlueHistory } from './fx.js';
import * as S from './store.js';
import * as cloud from './cloud.js';
import * as P from './photos.js';
import { frameImage } from './framer.js';
import { parseSpeech, createRecognizer } from './voice.js';
import { initHardwareScanner, startCamera } from './scanner.js';
import * as L from './labels.js';
import * as IO from './io.js';
import * as R from './reports.js';
import { shareRemito, sharePdfFile, downloadRemito, buildRemitoPDF, waNumber } from './remito.js';

const { state } = S;

// ---------- Preferencias del dispositivo ----------
const PREFS_KEY = 'stockvoz_prefs';
const prefs = {
  task: 'inventario', formOp: 'sumar', scanOp: 'sumar', scanQty: 1, scanUnknown: 'ask', sound: true, voiceAutoSave: true, voiceSpeak: true,
  lblKind: 'barcode', lblSize: 'r50x25', lblCopies: 1, lblByStock: false, lblShowName: true, lblHeader: '',
  lblMode: 'product', lblQtyMode: 'stock', lblFixed: 1, lblList: '', lblRestart: false, lblShowPrice: false,
  saleOut: true, buyIn: false, // con precios activados: las salidas son ventas y las entradas no son compras (se puede cambiar)
  ...readJSON(PREFS_KEY, {}),
};
const savePrefs = () => writeJSON(PREFS_KEY, prefs);

const CREATOR = {
  name: 'Ingeniero Emprendedor',
  photo: 'assets/creador.jpg',
  message: 'Hola, vengo de la app de stock y quiero recibir más información sobre tus servicios. Me interesa conocer más sobre apps, pizarras digitalizadoras, plotters e innovaciones para el área textil.',
};

const VIEWS = {
  panel: ['Panel', 'Resumen de tu inventario'],
  cargar: ['Cargar productos', 'Por voz o a mano, un producto por vez'],
  escanear: ['Escanear', 'Salidas, entradas y conteos con la pistola'],
  inventario: ['Inventario', 'Todos tus productos'],
  etiquetas: ['Etiquetas', 'Códigos de barras y QR para imprimir'],
  historial: ['Historial', 'Todos los movimientos registrados'],
  datos: ['Datos y respaldos', 'Exportar, importar y copias de seguridad'],
  cuenta: ['Cuenta y nube', 'Respaldo, sincronización y apariencia'],
  clientes: ['Clientes y proveedores', 'Contactos y remitos'],
  reportes: ['Reportes', 'Ventas, ingresos, equipo y control de faltantes'],
  kiosco: ['Modo mostrador', 'Pantalla simple para escanear'],
  precios: ['Consultar precio', 'Escaneá o buscá un producto y mirá cuánto sale'],
  ayuda: ['Ayuda', 'Manual de uso paso a paso'],
  tienda: ['Mi tienda', 'Cómo se ve tu tienda online'],
  pedidos: ['Pedidos de la tienda', 'Pedidos, visitas y consultas de tu tienda online'],
};
const MORE_VIEWS = ['pedidos', 'tienda', 'precios', 'etiquetas', 'historial', 'datos', 'cuenta', 'clientes', 'reportes', 'kiosco', 'ayuda'];
// Solo la dueña: el historial y los reportes (los empleados ni siquiera los descargan).
const OWNER_VIEWS = ['historial', 'reportes'];
let currentView = 'panel';

const sound = kind => { if (prefs.sound) { beep(kind); vibrate(kind === 'ok' ? 35 : [80, 60, 80]); } };
const productName = i => [i.brand, i.type].filter(Boolean).join(' · ');

// =========================================================
// Navegación
// =========================================================
function route() {
  const [name, query] = location.hash.replace(/^#\/?/, '').split('?');
  let view = VIEWS[name] ? name : 'panel';
  if (OWNER_VIEWS.includes(view) && !canManage()) { toast('El historial y los reportes son solo para la dueña de la cuenta.', 'warn'); view = 'panel'; history.replaceState(null, '', '#/panel'); }
  // Sin precios activados, la consulta de precios no existe.
  if (view === 'precios' && !S.pricesOn()) { view = 'panel'; history.replaceState(null, '', '#/panel'); }
  // Mi tienda: solo el dueño con el plan Tienda.
  if ((view === 'tienda' || view === 'pedidos') && !shopOn()) { toast(cloud.getSession() ? 'Mi tienda es del plan Tienda. Pedilo desde Cuenta.' : 'Para tener tienda online, ingresá con tu cuenta.', 'warn'); view = 'panel'; history.replaceState(null, '', '#/panel'); }
  if (currentView === 'tienda' && view !== 'tienda' && msDirty) toast('Quedaron cambios sin guardar en Mi tienda.', 'warn');
  showView(view, new URLSearchParams(query || ''));
}

function showView(view, params = new URLSearchParams()) {
  const changed = view !== currentView;
  currentView = view;
  document.body.classList.toggle('kiosk-mode', view === 'kiosco');
  $$('.view').forEach(v => v.classList.toggle('active', v.dataset.view === view));
  $$('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === view));
  byId('moreBtn').classList.toggle('active', MORE_VIEWS.includes(view));
  byId('viewTitle').textContent = VIEWS[view][0];
  byId('viewSubtitle').textContent = VIEWS[view][1];
  document.title = `${VIEWS[view][0]} · StockVoz`;
  closeSheet();
  if (changed) window.scrollTo({ top: 0, behavior: 'instant' });
  onEnter[view]?.(params);
}

const onEnter = {
  panel: renderPanel,
  precios: () => { renderPriceLookup(); setTimeout(() => byId('plInput').focus({ preventScroll: true }), 60); },
  cargar: params => { if (params.get('voz') && recog && !recog.active) toggleMic(); },
  escanear: params => {
    renderScanSession();
    // Accesos directos del Panel: #/escanear?op=restar abre directo en Salida.
    const op = params.get('op');
    if (op) { history.replaceState(null, '', '#/escanear'); if (op !== prefs.scanOp) { chooseScanOp(op); return; } }
    focusScan();
  },
  inventario: params => { if (params.get('f')) setInvFilter(params.get('f')); renderInventory(); },
  etiquetas: () => { renderLabelList(); renderLabelPreview(); },
  historial: renderHistory,
  datos: renderStorageInfo,
  cuenta: () => { renderAccount(); renderDocSettings(); },
  tienda: renderMyStore,
  pedidos: () => renderOrdersView(),
  clientes: renderContacts,
  reportes: renderReports,
  kiosco: enterKiosk,
  ayuda: params => {
    const t = params.get('s') && byId(`m-${params.get('s')}`);
    if (t) { t.open = true; setTimeout(() => t.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60); }
  },
};

function openSheet() { byId('moreSheet').classList.add('open'); byId('sheetBackdrop').hidden = false; }
function closeSheet() { byId('moreSheet').classList.remove('open'); byId('sheetBackdrop').hidden = true; }

// =========================================================
// Selects, tarea y segmentados
// =========================================================
function fillSelects(root = document) {
  const sources = {
    stockTypes: Object.entries(S.STOCK_TYPES),
    inputUnits: Object.entries(S.INPUT_UNITS).map(([k, v]) => [k, v.label]),
    stockUnits: Object.entries(S.STOCK_UNIT_NAMES),
  };
  $$('select[data-options]', root).forEach(sel => {
    sel.innerHTML = sources[sel.dataset.options].map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
  });
  if (root === document) byId('lblSize').innerHTML = Object.entries(L.LABEL_SIZES).map(([k, s]) => `<option value="${k}">${esc(s.name)}</option>`).join('');
}

function segmented(el, value) {
  el.querySelectorAll('[data-v]').forEach(b => { const on = b.dataset.v === value; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); });
}
function onSegment(el, fn) { el.addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) fn(b.dataset.v); }); }

function setTask(v) {
  prefs.task = S.STOCK_TYPES[v] ? v : 'inventario';
  savePrefs();
  $$('.task-select').forEach(s => { s.value = prefs.task; });
  if (prefs.task === 'salida') { setFormOp('restar'); setScanOp('restar'); }
  else if (prefs.task === 'entrada') { setFormOp('sumar'); setScanOp('sumar'); }
}

// Botones +/− de los campos numéricos
document.addEventListener('click', e => {
  const b = e.target.closest('.stepper [data-step]');
  if (!b) return;
  const input = b.parentElement.querySelector('input');
  const min = input.min === '' ? 0 : Number(input.min);
  input.value = Math.max(min, Math.round((num(input.value) + Number(b.dataset.step)) * 100) / 100);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

// =========================================================
// Plantillas compartidas
// =========================================================
const KIND_ICON = { in: 'arrow-in', out: 'arrow-out', count: 'equal', edit: 'edit', delete: 'trash', import: 'upload', fix: 'undo' };
// Cantidad legible de un movimiento: "−1 docena" (12 unidades), "+5 unidades", "= 240 unidades".
const plural = (n, one, many) => `${fmt(n)} ${Number(n) === 1 ? one : many}`;
const UNIT_WORDS = { unidades: ['unidad', 'unidades'], docenas: ['docena', 'docenas'], cajas: ['caja', 'cajas'], paquetes: ['paquete', 'paquetes'], pares: ['par', 'pares'], rollos: ['rollo', 'rollos'] };
const unitWords = (n, unit) => (UNIT_WORDS[unit] ? plural(n, ...UNIT_WORDS[unit]) : `${fmt(n)} ${unit || ''}`.trim());
function movementQty(h) {
  const k = S.historyKind(h);
  if (!['in', 'out', 'count'].includes(k)) return null;
  if (k === 'count') return { main: `= ${unitWords(h.after, h.unit || 'unidades')}`, sub: 'conteo físico' };
  const sign = k === 'out' ? '−' : '+', e = S.enteredOf(h);
  if (e?.unit === 'docenas') return { main: `${sign}${unitWords(e.qty, 'docenas')}`, sub: unitWords(h.quantity, 'unidades') };
  return { main: `${sign}${unitWords(h.quantity ?? e?.qty, e?.unit || h.unit || 'unidades')}`, sub: '' };
}
const timeOf = iso => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
const dateTimeOf = iso => new Date(iso).toLocaleString('es-AR', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// Permisos: en modo local o como dueño se puede todo; los empleados no pueden corregir ni borrar.
const canManage = () => cloud.isOwner();
function ownerOnly(what) {
  if (canManage()) return true;
  toast(`Solo el dueño de la cuenta puede ${what}.`, 'warn');
  return false;
}
const canFix = h => canManage() && !h.voided && ['in', 'out', 'count'].includes(S.historyKind(h)) && h.before != null && h.after != null && !!S.findByCode(h.sku);

// =========================================================
// Precios (opcional): con el ajuste apagado la app es solo control de stock y no muestra nada de esto.
// =========================================================
// Cobrar en pesos: en una venta el precio es el de pesos (fijo o dólares × blue); en una compra, el costo guardado.
const salePrice = (item, kind = 'venta') => (kind === 'venta' && S.chargeArs() ? S.arsPriceFor(item) : S.priceFor(item, kind));
const saleCur = (kind = 'venta') => (kind === 'venta' && S.chargeArs() ? 'ARS' : S.currency());
const remMoney = (r, n) => moneyIn(n, S.remitoCurrency(r));
const repMoney = n => moneyIn(n, S.reportCurrency());
// Importe de un comprobante en la moneda de los reportes (una venta en pesos y una compra en dólares se pueden sumar).
const remitoIn = (r, n = r.total) => S.convert(num(n), S.remitoCurrency(r), S.reportCurrency(), r.fx?.rate) ?? 0;
// "US$ 92,45 · $ 144.700 c/docena": con cobro en pesos se ven las dos monedas.
const priceText = (item, kind = 'venta') => {
  const p = S.priceFor(item, kind), a = kind === 'venta' ? S.arsPriceFor(item) : null;
  if (!p && !a) return '';
  return `${p ? money(p.price) : ''}${p && a ? ' · ' : ''}${a ? `${moneyIn(a.price, 'ARS')}${a.fixed ? ' fijo' : ''}` : ''} ${S.PRICE_PER[(p || a).per]}`;
};
// ¿Lo que se escanea ahora es una venta o una compra? (null = solo stock)
const saleKind = () => (!S.pricesOn() ? null : prefs.scanOp === 'restar' && prefs.saleOut ? 'venta' : prefs.scanOp === 'sumar' && prefs.buyIn ? 'compra' : null);
// Al prender o apagar los precios (acá o desde otro dispositivo) se redibuja todo lo que pudo quedar
// con precios a la vista: el recuadro de la última lectura, el mostrador, la lista y los avisos de Escanear.
let pricesWereOn = null;
function onPricesChanged() {
  feedPriceEdit = null;
  slEditing = false;
  byId('scanLast').innerHTML = '';
  const k = byId('kResult');
  k.className = 'kiosk-result';
  k.innerHTML = '<p class="kiosk-hint">Listo. Disparale a la etiqueta con la pistola.</p>';
  closeMa();
  setScanOp(prefs.scanOp);
}
function applyPricesUI() {
  const on = S.pricesOn();
  const flipped = pricesWereOn !== null && pricesWereOn !== on;
  pricesWereOn = on;
  if (flipped) onPricesChanged();
  document.body.classList.toggle('prices-on', on);
  const allowed = cloud.planAllows('precios');
  byId('pricesOn').checked = on;
  byId('pricesOn').disabled = !canManage() || !allowed;
  byId('pricesHint').textContent = !allowed
    ? 'Tu plan es Stock: los precios, ventas, compras y reportes de ganancias están en el plan Stock + Precios (lo podés pedir desde Cuenta). Si ya cargaste precios, quedan guardados.'
    : on
    ? 'Activado: podés cargar precios en los productos y registrar ventas y compras. Si lo apagás, los precios se ocultan pero no se borran.'
    : 'Apagado: la app funciona solo como control de stock. Encendelo si además querés registrar precios, ventas y compras.';
  if (allowed && !canManage()) byId('pricesHint').textContent += ' Solo el dueño de la cuenta puede cambiarlo.';
  setMoneyCurrency(S.currency());
  byId('setCurrency').value = priceMode();
  renderArsSettings();
  renderFxChip();
  const m = S.marginPct(), withCost = state.items.filter(i => i.cost > 0).length, manual = S.manualPriceCount();
  if (document.activeElement !== byId('setMargin')) byId('setMargin').value = m ?? '';
  byId('marginHint').innerHTML = m == null
    ? 'Escribí un porcentaje y el precio de venta se calcula solo: <b>costo + ganancia</b>. Cualquier producto se puede corregir a mano desde Editar.'
    : `Precio de venta = costo + ${fmt(m)} % (ej.: costo ${money(100)} → venta ${money(S.autoPrice({ cost: 100 }))}). ${fmt(withCost)} producto${withCost === 1 ? '' : 's'} con costo${manual ? ` · ${fmt(manual)} con precio a mano (no cambian)` : ''}.`;
}

// Cobro en pesos: cotización del blue, redondeo y cotización fija.
function renderArsSettings() {
  const usd = S.currency() === 'USD', on = S.chargeArs(), fx = S.fxNow(), live = S.fxLiveInfo();
  byId('arsBox').hidden = !usd || !on;
  byId('arsRound').value = String(S.arsRound());
  if (document.activeElement !== byId('fxFixed')) byId('fxFixed').value = S.fxFixed() ? fmt(S.fxFixed()) : '';
  byId('arsDetails').hidden = !on;
  const ex = S.marginPct() != null ? S.autoPrice({ cost: 100 }) : 100;
  byId('fxStatus').innerHTML = !fx
    ? `<span class="warn">Todavía no hay cotización. Revisá la conexión y tocá Actualizar, o escribí una cotización fija.</span>`
    : `${S.fxFixed() ? 'Cotización fija' : 'Dólar blue (venta)'}: <b>${moneyIn(fx.rate, 'ARS')}</b>${!S.fxFixed() && live ? ` · ${esc(live.source)} · ${relTime(live.fetchedAt || live.at)}` : ''}${S.fxFixed() && live ? ` · el blue está a ${moneyIn(live.rate, 'ARS')}` : ''}<br>Ej.: ${S.marginPct() != null ? `costo ${moneyIn(100, 'USD')} + ${fmt(S.marginPct())} % = ` : ''}${moneyIn(ex, 'USD')} × ${moneyIn(fx.rate, 'ARS')} = <b>${moneyIn(S.roundArs(ex * fx.rate), 'ARS')}</b>${S.arsRound() ? ` (redondeado a ${moneyIn(S.arsRound(), 'ARS')})` : ''}`;
}
// Cotización a la vista: arriba de todo, cuando los precios están en dólares.
function renderFxChip() {
  const fx = S.fxNow(), chip = byId('fxChip');
  chip.hidden = !S.pricesOn() || S.currency() !== 'USD' || !fx;
  if (chip.hidden) return;
  chip.innerHTML = `${icon('cash')}<b>${fx.fixed ? 'Dólar fijo' : 'Dólar blue'} ${moneyIn(fx.rate, 'ARS')}</b>`;
}
// Consulta el blue (al abrir, cada 30 minutos y con el botón). quiet: sin avisos si falla.
let fxBusy = false;
async function refreshFx(quiet = true) {
  // Con precios en pesos también se consulta: cada venta guarda el blue del momento (ganancia real en dólares).
  if (fxBusy || !S.pricesOn()) return;
  fxBusy = true;
  busy(byId('fxRefresh'), true);
  const fx = await fetchBlue();
  fxBusy = false;
  busy(byId('fxRefresh'), false);
  if (fx) { S.setLiveFx(fx); if (!quiet) toast(`Dólar blue: ${moneyIn(fx.rate, 'ARS')} (${fx.source})`, 'success'); }
  else if (!quiet) toast('No se pudo consultar el dólar blue. Se sigue usando la última cotización guardada.', 'warn');
}
const fxStale = () => { const l = S.fxLiveInfo(); return !l || Date.now() - new Date(l.fetchedAt || l.at).getTime() > 30 * 60000; };
// Ventas sin el blue de su día (viejas, cargadas con fecha pasada o hechas sin internet): se completan solas con
// el blue (venta) publicado para esa fecha. Solo en el dispositivo de la dueña: la nube no deja que un empleado
// modifique una venta ya subida. Si un día no tiene cotización publicada, se usa la del día anterior más cercano.
let blueHist = null, blueTriedAt = 0, blueBusy = false, blueTimer = 0;
function scheduleSalesBlue() { clearTimeout(blueTimer); blueTimer = setTimeout(fillSalesBlue, 1500); }
async function fillSalesBlue() {
  if (blueBusy || !S.pricesOn() || !canManage()) return;
  S.fillSalesBlue(); // las cobradas en pesos con el blue del momento no necesitan internet
  if (blueHist) S.fillSalesBlue(rateOfDay);
  // Lo que falta (p. ej. un día todavía sin publicar) se vuelve a descargar como mucho cada 30 minutos.
  if (!S.salesWithoutBlue().length || !navigator.onLine || Date.now() - blueTriedAt < 30 * 60000) return;
  blueBusy = true;
  blueTriedAt = Date.now();
  const map = await fetchBlueHistory();
  blueBusy = false;
  if (!map) return; // sin respuesta: se vuelve a probar más tarde
  blueHist = { map, days: [...map.keys()].sort() };
  S.fillSalesBlue(rateOfDay);
}
// Blue (venta) de un día: el publicado o el del día anterior más cercano (hasta 7 días antes).
function rateOfDay(day) {
  if (!blueHist) return null;
  if (blueHist.map.has(day)) return blueHist.map.get(day);
  const { days } = blueHist;
  if (!days.length || day > days[days.length - 1]) return null; // todavía no se publicó
  let lo = 0, hi = days.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (days[mid] <= day) lo = mid; else hi = mid - 1; }
  const prev = days[lo];
  return prev <= day && (new Date(day) - new Date(prev)) / 86400000 <= 7 ? blueHist.map.get(prev) : null;
}

// Ganancia general sobre el costo: se aplica a todos los productos con costo, menos a los de precio a mano.
async function applyMargin() {
  if (!ownerOnly('cambiar la ganancia general')) return;
  const raw = txt(byId('setMargin').value).replace(',', '.'), m = raw === '' ? null : Number(raw);
  if (m !== null && !(m >= 0 && m <= 1000)) { toast('Escribí un porcentaje entre 0 y 1000, por ejemplo 40.', 'error'); shake(byId('setMarginBtn')); return; }
  let overrideManual = false;
  const manual = S.manualPriceCount();
  if (m !== null && manual) {
    const v = await ask({
      title: `¿Aplicar ${fmt(m)} % de ganancia?`,
      message: `${manual} producto${manual === 1 ? ' tiene' : 's tienen'} un precio de venta escrito a mano. ¿Quedan como están o también les aplicás la ganancia general?`,
      choices: [{ label: 'Dejar los precios a mano (recomendado)', value: 'keep', primary: true }, { label: `Aplicar a todos (se reemplazan ${manual} precio${manual === 1 ? '' : 's'} a mano)`, value: 'all' }],
      cancel: 'Cancelar',
    });
    if (!v) return;
    overrideManual = v === 'all';
  }
  const r = S.setMargin(m, { overrideManual });
  if (!r.ok) { toast(r.error, 'error'); return; }
  toast(m === null ? 'Ganancia general quitada: los precios quedan como están.' : `Ganancia ${fmt(m)} % aplicada: ${fmt(r.changed)} precio${r.changed === 1 ? '' : 's'} de venta actualizado${r.changed === 1 ? '' : 's'}.`, { action: () => { if (S.undo()) toast('Cambio deshecho', 'info'); } });
}
// Moneda de los precios: BLUE = costos y precios en dólares y se cobra en pesos con el dólar blue (venta);
// USD = todo en dólares; ARS = todo en pesos.
const priceMode = () => (S.chargeArs() ? 'BLUE' : S.currency());
const PRICE_MODES = { BLUE: 'pesos con el dólar blue', USD: 'dólares (US$)', ARS: 'pesos ($)' };
async function changeCurrency(mode) {
  if (!ownerOnly('cambiar la moneda')) { byId('setCurrency').value = priceMode(); return; }
  if (mode === priceMode()) return;
  const base = mode === 'ARS' ? 'ARS' : 'USD';
  const priced = state.items.some(i => i.price || i.cost);
  if (base !== S.currency() && priced && !(await ask({
    title: base === 'USD' ? '¿Tus costos y precios están en dólares?' : '¿Tus costos y precios están en pesos?',
    message: `Los importes ya cargados no se convierten: se toman como ${base === 'USD' ? 'dólares' : 'pesos'}.${mode === 'BLUE' ? ' En pesos se muestran multiplicados por el dólar blue venta.' : ''}`,
    confirm: 'Sí, cambiar',
  }))) { byId('setCurrency').value = priceMode(); return; }
  S.setCurrency(base, mode === 'BLUE');
  toast(mode === 'BLUE' ? 'Precios en pesos con el dólar blue: (costo en US$ + ganancia) × blue venta.' : `Precios en ${PRICE_MODES[mode]}.`, 'success');
}
// Total en pesos de lo escaneado (con los precios actuales de cada producto).
function sessionMoney() {
  const k = saleKind();
  if (!k) return null;
  let total = 0;
  const missing = new Set(), cur = saleCur(k);
  for (const f of liveFeed()) {
    const p = linePrice(f, k);
    if (p) total += S.lineAmount(f.amount, p.price, p.per); else missing.add(f.sku);
  }
  // Con cobro en pesos se muestra también cuánto es en dólares (igual que al cerrar la venta).
  const rate = cur !== S.currency() ? S.fxRate() : null;
  return { total: round2(total), cur, usd: rate ? round2(total / rate) : null, missing: missing.size, kind: k };
}

// Productos que se cargan y se ven en docenas (la cuenta interna sigue en unidades).
const isDozenItem = i => i?.unitName === 'unidades' && i.displayUnit === 'dozen';
const stockWords = (i, units) => (isDozenItem(i) ? unitWords(units / 12, 'docenas') : unitWords(units, S.unitLabel(i.unitName)));
// Cuánto se movió en la sesión: en docenas si hay productos en docenas.
function sessionQty(live) {
  const units = live.reduce((s, f) => s + f.amount, 0), dz = live.some(f => f.dz), value = dz ? units / 12 : units;
  return { units, value, label: dz ? (value === 1 ? 'docena' : 'docenas') : (value === 1 ? 'unidad' : 'unidades'), short: dz ? 'doc.' : 'u.' };
}
const sessionMoneyText = sm => `${moneyIn(sm.total, sm.cur)}${sm.usd ? ` · ${moneyIn(sm.usd, 'USD')}` : ''}`;

// opts.time: mostrar la hora (en listas agrupadas por día) en lugar de "hace 5 min".
function historyRow(h, opts = {}) {
  const k = S.historyKind(h), si = S.serialInfo(h.serial), src = S.sourceOf(h);
  let q = movementQty(h);
  if (h.corrected && q) {
    const to = h.corrected.to, sign = k === 'out' ? '−' : k === 'in' ? '+' : '= ';
    q = { main: `${sign}${unitWords(k === 'count' ? to.after : to.qty, k === 'count' ? (h.unit || 'unidades') : to.unit)}`, sub: `antes: ${q.main}` };
  }
  const change = h.before != null && h.after != null ? `stock ${fmt(h.before)} → ${fmt(h.after)}${h.unit ? ' ' + esc(h.unit) : ''}` : '';
  const who = [src && `por ${esc(src)}`, h.by && `@${esc(h.by)}`].filter(Boolean).join(' ');
  const party = h.contact ? `${h.contact.kind === 'proveedor' ? 'de' : 'para'} <b>${esc(h.contact.name)}</b>` : '';
  const sub = [esc([h.brand, h.type].filter(Boolean).join(' · ')), change, party, who].filter(Boolean).join(' · ');
  const fixNote = h.voided ? `Anulado${h.voided.by ? ` por @${esc(h.voided.by)}` : ''} el ${esc(dateTimeOf(h.voided.at))} · ${esc(h.voided.reason)}`
    : h.corrected ? `Corregido${h.corrected.by ? ` por @${esc(h.corrected.by)}` : ''} el ${esc(dateTimeOf(h.corrected.at))} · ${esc(h.corrected.reason)}` : '';
  const fixBtn = !opts.select && canFix(h) ? `<button type="button" class="icon-btn tl-fix-btn" data-fix="${esc(h.id)}" title="Corregir o anular este movimiento" aria-label="Corregir movimiento">${icon('edit')}</button>` : '';
  const sel = opts.select && opts.selected?.has(h.id);
  const check = opts.select ? `<span class="check tl-check" aria-hidden="true"><input type="checkbox" tabindex="-1" ${sel ? 'checked' : ''}><span></span></span>` : '';
  return `<div class="tl-item tl-${k} ${h.voided ? 'is-voided' : ''} ${sel ? 'selected' : ''}" data-move="${esc(h.id)}" ${h.sku ? `data-sku="${esc(h.sku)}"` : ''} tabindex="0" ${opts.select ? `role="checkbox" aria-checked="${sel ? 'true' : 'false'}" title="Tocá para elegirlo"` : 'title="Ver el detalle"'}>${check}<span class="tl-icon">${icon(KIND_ICON[k] || 'edit')}</span>
    <div class="tl-body"><div class="tl-title"><strong class="mono">${esc(h.sku) || '—'}</strong> <span>${esc(h.action)}</span>${si ? ` <span class="badge badge-primary">${icon('tag')}${esc(si.label)}</span>` : ''}${h.voided ? ' <span class="badge badge-danger">Anulado</span>' : h.corrected ? ' <span class="badge badge-warn">Corregido</span>' : ''}</div>
    <div class="tl-sub">${sub || esc(S.cleanSource(h.note))}</div>${fixNote ? `<div class="tl-note">${icon('info', 'sm')} ${fixNote}</div>` : ''}${k === 'fix' && h.note ? `<div class="tl-note">${esc(h.note)}</div>` : ''}</div>
    <div class="tl-side">${q ? `<strong class="delta">${q.main}</strong>${q.sub ? `<span class="delta-sub">${q.sub}</span>` : ''}` : ''}<span class="tl-side-row">${fixBtn}<span class="tl-time" title="${esc(dateTimeOf(h.at))}">${opts.time ? timeOf(h.at) : relTime(h.at)}</span></span></div></div>`;
}
// Una venta, compra o remito como una sola fila: el cliente, cuánto se llevó y el total.
function remitoRow(r, opts = {}) {
  const isIn = r.kind === 'entrada', priced = r.priced && S.pricesOn();
  const kind = r.priced ? (isIn ? 'Compra' : 'Venta') : isIn ? 'Remito de entrada' : 'Remito';
  const units = r.lines.reduce((s, l) => s + num(l.units), 0), dz = r.lines.every(l => /^docena/.test(l.unit));
  const sign = isIn ? '+' : '−', main = `${sign}${dz ? unitWords(units / 12, 'docenas') : unitWords(units, 'unidades')}`;
  const side = priced ? remMoney(r, r.total) : dz ? unitWords(units, 'unidades') : '';
  const skus = r.lines.map(l => l.sku), list = skus.slice(0, 4).join(', ') + (skus.length > 4 ? ` y ${skus.length - 4} más` : '');
  const sub = [`${r.lines.length} artículo${r.lines.length === 1 ? '' : 's'}: ${esc(list)}`, r.by && `@${esc(r.by)}`].filter(Boolean).join(' · ');
  return `<div class="tl-item tl-sale tl-${isIn ? 'in' : 'out'} ${r.voided ? 'is-voided' : ''}" data-remito-row="${esc(r.id)}" tabindex="0" title="Ver todo lo que se llevó">
    <span class="tl-icon">${icon('file')}</span>
    <div class="tl-body"><div class="tl-title"><strong>${esc(r.contact?.name || (isIn ? 'Sin proveedor' : 'Sin cliente'))}</strong> <span>${kind} ${esc(S.remitoCode(r))}</span>${r.voided ? ' <span class="badge badge-danger">Anulado</span>' : ''}</div>
    <div class="tl-sub">${sub}</div></div>
    <div class="tl-side"><strong class="delta">${main}</strong>${side ? `<span class="delta-sub">${side}</span>` : ''}<span class="tl-side-row"><span class="tl-time" title="${esc(dateTimeOf(r.at))}">${opts.time ? timeOf(r.at) : relTime(r.at)}</span></span></div></div>`;
}
// Comprobante de cada movimiento (para agrupar las lecturas de una misma venta).
function remitoIndex() {
  const m = new Map();
  for (const r of state.extra.remitos) for (const id of r.entryIds || []) if (!m.has(id)) m.set(id, r);
  return m;
}
// Agrupa movimientos por día, con la hora de cada uno. opts.select: con casillas para elegir varios.
// opts.group: los movimientos de una misma venta (comprobante) se muestran juntos en una sola fila.
function historyByDay(rows, opts = {}) {
  let html = '', day = '';
  const rem = opts.group && !opts.select ? remitoIndex() : null, done = new Set();
  for (const h of rows) {
    const r = rem?.get(h.id);
    if (r && done.has(r.id)) continue;
    const date = new Date(h.at), d = date.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (d !== day) {
      const key = date.toDateString(), all = opts.select && rows.filter(x => new Date(x.at).toDateString() === key).every(x => opts.selected.has(x.id));
      html += `<div class="tl-day">${opts.select ? `<span>${esc(d.charAt(0).toUpperCase() + d.slice(1))}</span>` : esc(d)}${opts.select ? `<button type="button" class="link tl-day-sel" data-hsel-day="${esc(key)}">${all ? 'Quitar el día' : 'Elegir todo el día'}</button>` : ''}</div>`;
      day = d;
    }
    if (r) { done.add(r.id); html += remitoRow(r, { time: true }); }
    else html += historyRow(h, { time: true, ...opts });
  }
  return html;
}
const emptyState = (ic, title, text, action = '') => `<div class="empty"><span class="empty-icon">${icon(ic)}</span><strong>${esc(title)}</strong><span>${esc(text)}</span>${action}</div>`;

function creatorCard() {
  return `<section class="creator" aria-label="Creador de la app">
    <div class="creator-top">
      <div class="creator-photo"><img src="${CREATOR.photo}" alt="Foto de ${CREATOR.name}" width="96" height="96" loading="lazy"></div>
      <div style="flex:1;min-width:220px">
        <div class="creator-eyebrow">Tecnología, textil e innovación</div>
        <h2>Hecho por <span>${CREATOR.name}</span></h2>
        <p class="creator-lead">Soluciones tecnológicas pensadas para negocios reales: del taller textil a la gestión digital.</p>
      </div>
    </div>
    <div class="creator-services">
      <div class="creator-service">${icon('grid')}<strong>Apps y sistemas</strong><small>Aplicaciones a medida para ordenar y hacer crecer tu negocio.</small></div>
      <div class="creator-service">${icon('edit')}<strong>Pizarras digitalizadoras</strong><small>Digitalizá moldes y modernizá el trabajo.</small></div>
      <div class="creator-service">${icon('print')}<strong>Plotters</strong><small>Equipos, puesta en marcha y soporte técnico.</small></div>
      <div class="creator-service">${icon('sparkles')}<strong>Innovación textil</strong><small>Automatización y soluciones para la producción.</small></div>
    </div>
    <div class="creator-bottom">
      <div><strong>¿Tenés un proyecto o necesitás asesoramiento?</strong><span>Escribile al creador de StockVoz y conversemos.</span></div>
      <a class="btn btn-wa btn-lg" href="${waLink(CONFIG.ADMIN_WHATSAPP, CREATOR.message)}" target="_blank" rel="noopener noreferrer">${icon('whatsapp')}Contactar por WhatsApp</a>
    </div>
  </section>`;
}
function renderCreator() {
  byId('sideCreator').innerHTML = `<a class="creator-mini" href="${waLink(CONFIG.ADMIN_WHATSAPP, CREATOR.message)}" target="_blank" rel="noopener noreferrer" title="Contactar al creador">
    <img src="${CREATOR.photo}" alt="" width="40" height="40"><span><small>Creado por</small><strong>${CREATOR.name}</strong></span>${icon('whatsapp')}</a>`;
  byId('panelCreator').innerHTML = creatorCard();
  byId('accountCreator').innerHTML = creatorCard();
}

// =========================================================
// Panel
// =========================================================
function renderPanel() {
  const items = state.items;
  const units = items.filter(i => i.unitName === 'unidades').reduce((s, i) => s + i.units, 0);
  const today = new Date().toDateString();
  const todays = state.history.filter(h => new Date(h.at).toDateString() === today);
  const ins = todays.filter(h => S.historyKind(h) === 'in').length, outs = todays.filter(h => S.historyKind(h) === 'out').length;
  const alerts = items.filter(i => i.units <= 0 || S.isLow(i));

  animateNumber(byId('kpiItems'), items.length);
  animateNumber(byId('kpiUnits'), units);
  animateNumber(byId('kpiToday'), todays.length);
  animateNumber(byId('kpiLow'), alerts.length);
  byId('kpiItemsFoot').textContent = `${fmt(items.filter(i => i.units > 0).length)} con stock`;
  byId('kpiUnitsFoot').textContent = `${fmt(units / 12)} docenas`;
  byId('kpiTodayFoot').textContent = todays.length ? `${ins} ingresos · ${outs} salidas` : 'Todavía sin movimientos';

  const name = cloud.getSession()?.fullName?.split(' ')[0];
  const h = new Date().getHours();
  byId('greeting').textContent = `${h < 12 ? 'Buen día' : h < 20 ? 'Buenas tardes' : 'Buenas noches'}${name ? ', ' + name : ''}`;
  byId('todayLabel').textContent = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  // Inicio de actividad: primer ingreso de mercadería y primera venta (o salida).
  const a = S.activityStart(), first = a.firstIn ? R.sinceText(a.firstIn) : null, sale = S.pricesOn() && a.firstSale ? ['Primera venta', a.firstSale] : a.firstOut ? ['Primera salida', a.firstOut] : null;
  byId('panelSince').hidden = !first && !sale;
  byId('panelSince').innerHTML = [first && `${icon('arrow-in', 'sm')}<span>Primer ingreso de mercadería: <b>${esc(first.date)}</b> (${esc(first.ago)})</span>`,
    sale && `${icon('cash', 'sm')}<span>${sale[0]}: <b>${esc(R.sinceText(sale[1]).date)}</b> (${esc(R.sinceText(sale[1]).ago)})</span>`].filter(Boolean).map(x => `<span class="since-item">${x}</span>`).join('');

  renderPanelSales();
  byId('recentList').innerHTML = state.history.length
    ? state.history.slice(0, 6).map(historyRow).join('')
    : emptyState('history', 'Sin actividad todavía', 'Tus ingresos, salidas y conteos aparecen acá.');
  byId('alertList').innerHTML = alerts.length
    ? alerts.slice(0, 6).map(i => `<a class="alert-row" href="#/inventario?f=alert"><span class="tl-icon" style="background:var(--${i.units <= 0 ? 'danger' : 'warn'}-soft);color:var(--${i.units <= 0 ? 'danger' : 'warn'})">${icon('alert')}</span><span class="grow" style="min-width:0"><strong class="mono">${esc(i.sku)}</strong><div class="tl-sub">${esc(productName(i) || 'Sin datos')}</div></span><span class="badge ${i.units <= 0 ? 'badge-danger' : 'badge-warn'}">${i.units <= 0 ? 'Sin stock' : `${fmt(i.units)} / mín. ${fmt(i.minStock)}`}</span></a>`).join('')
    : emptyState('check', 'Todo en orden', 'Te avisamos cuando un producto se quede sin stock o baje del mínimo.');
  renderBanners();
}

// Ventas de hoy, de los últimos 7 días y del mes (solo dueño y con precios activados).
function renderPanelSales() {
  const box = byId('panelSales');
  if (!S.pricesOn() || !canManage()) { box.innerHTML = ''; return; }
  const sales = state.extra.remitos.filter(r => r.priced && !r.voided && r.kind !== 'entrada');
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const w0 = new Date(d0); w0.setDate(w0.getDate() - 6);
  const m0 = new Date(d0.getFullYear(), d0.getMonth(), 1);
  const sum = from => { const l = sales.filter(r => new Date(r.at) >= from); return { total: l.reduce((s, r) => s + remitoIn(r), 0), n: l.length }; };
  const tile = (label, s) => `<div><span>${label}</span><strong>${repMoney(s.total)}</strong><small>${s.n ? `${fmt(s.n)} venta${s.n === 1 ? '' : 's'}` : 'Sin ventas'}</small></div>`;
  box.innerHTML = `<div class="card sales-strip">${tile('Ventas de hoy', sum(d0))}${tile('Últimos 7 días', sum(w0))}${tile('Este mes', sum(m0))}<a class="link" href="#/reportes">Reportes ${icon('chevron-right', 'sm')}</a></div>`;
}

function renderBanners() {
  const out = [];
  const st = cloud.getStatus();
  if (S.hasStorageError()) out.push(`<div class="banner warn"><span class="card-icon">${icon('alert')}</span><div class="banner-text"><strong>No se pudo guardar en este dispositivo</strong><span>El almacenamiento del navegador está lleno o bloqueado. Descargá una copia ahora.</span></div><button class="btn btn-primary" data-act="backup" type="button">${icon('download')}Descargar copia</button></div>`);
  if (st.configured && !st.session) {
    out.push(`<div class="banner"><span class="card-icon">${icon('cloud')}</span><div class="banner-text"><strong>Guardá tu stock en la nube</strong><span>Creá tu usuario: tus datos quedan respaldados y disponibles en todos tus dispositivos.</span></div><a class="btn btn-primary" href="#/cuenta">Crear cuenta</a></div>`);
  }
  if (!st.session && state.items.length) {
    const days = state.lastBackupAt ? (Date.now() - new Date(state.lastBackupAt)) / 86400000 : Infinity;
    if (days >= 7) out.push(`<div class="banner warn"><span class="card-icon">${icon('shield')}</span><div class="banner-text"><strong>${state.lastBackupAt ? `Hace ${Math.floor(days)} días que no hacés una copia` : 'Todavía no hiciste una copia de seguridad'}</strong><span>Tus datos están solo en este dispositivo. Descargá una copia JSON.</span></div><button class="btn btn-ghost" data-act="backup" type="button">${icon('download')}Descargar copia</button></div>`);
  }
  byId('panelBanners').innerHTML = out.join('');
}

// =========================================================
// Cargar: voz + formulario
// =========================================================
const F = { sku: byId('fSku'), brand: byId('fBrand'), type: byId('fType'), qty: byId('fQty'), unit: byId('fUnit'), min: byId('fMin'), barcode: byId('fBarcode') };
let formSource = 'manual';

function setFormOp(op) {
  prefs.formOp = S.OPERATIONS[op] ? op : 'sumar';
  savePrefs();
  segmented(byId('opSeg'), prefs.formOp);
  byId('saveLabel').textContent = { sumar: 'Sumar al stock', restar: 'Restar del stock', establecer: 'Establecer stock' }[prefs.formOp];
  updateContactLabels();
  updateFormNotice();
}

// Si el código ya existe, el formulario se reduce a código + cantidad: marca y prenda ya están guardadas.
function renderFormProduct(sku, it) {
  const card = byId('formProduct');
  byId('productForm').classList.toggle('is-existing', !!it);
  card.hidden = !sku;
  if (!sku) return;
  if (it) {
    const d = S.displayQty(it);
    card.className = 'span-2 product-card';
    card.innerHTML = `<span class="card-icon">${icon('check')}</span><div class="grow"><strong>Ya cargado: ${esc(it.sku)}</strong><span>${esc(productName(it) || 'Sin marca ni prenda')} · stock ${fmt(d.value)} ${esc(d.unit)}. Solo indicá la cantidad.</span></div><button type="button" class="btn btn-ghost btn-sm" data-edit-product>${icon('edit', 'sm')}Editar datos</button>`;
  } else {
    const sims = S.similarCodes(sku);
    card.className = `span-2 product-card is-new${sims.length ? ' is-similar' : ''}`;
    card.innerHTML = sims.length
      ? `<span class="card-icon">${icon('alert')}</span><div class="grow"><strong>¿${esc(sku)} ya está cargado con otro código?</strong><span>Hay productos con código parecido. Si es uno de estos, tocalo para no cargarlo dos veces:</span>
        <div class="similar-list">${sims.map(s => `<button type="button" class="similar-opt" data-use-sku="${esc(s.item.sku)}"><b class="mono">${esc(s.item.sku)}</b><span>${esc(productName(s.item) || 'Sin marca ni prenda')} · stock ${fmt(S.displayQty(s.item).value)} ${esc(S.displayQty(s.item).unit)}</span><small>${esc(s.reason)}</small></button>`).join('')}</div>
        <span>Si es otro producto, completá marca y prenda y guardá.</span></div>`
      : `<span class="card-icon">${icon('sparkles')}</span><div class="grow"><strong>Producto nuevo: ${esc(sku)}</strong><span>Completá marca y prenda: se guardan una sola vez. La próxima vez alcanza con el código y la cantidad.</span></div>`;
  }
}

// Cambia el código del formulario por el de un producto ya cargado (sugerencia de código parecido).
// Se borran marca, prenda y demás datos de alta para no pisar los del producto existente.
function useExistingCode(sku, preferProduct = true) {
  F.sku.value = sku;
  ['brand', 'type', 'min', 'barcode'].forEach(k => { F[k].value = ''; });
  byId('fPrice').value = '';
  syncUnitWithProduct(preferProduct);
  highlight(F.sku);
}

// Antes de dar de alta un código nuevo se ofrece usar un producto con código casi igual (8008 / GT8008).
// Devuelve el producto elegido, 'new' para crearlo igual, null si se cancela, o undefined si no hay parecidos.
async function confirmSimilar(code, { allowNew = true } = {}) {
  const sims = S.similarCodes(code).filter(s => s.strong);
  if (!sims.length) return undefined;
  sound('warn');
  const one = sims.length === 1;
  const v = await ask({
    title: `¿${code} es ${one ? sims[0].item.sku : 'alguno de estos productos'}?`,
    message: `${code} no está cargado, pero ya ${one ? 'hay un producto' : 'hay productos'} con código parecido (${sims.map(s => `${s.item.sku}: ${s.reason}`).join(' · ')}). Si es el mismo, usalo para no tenerlo dos veces en el stock.`,
    choices: [
      ...sims.map((s, n) => ({ label: `Sí, es ${s.item.sku}${productName(s.item) ? ` · ${productName(s.item)}` : ''}`, value: s.item.id, primary: n === 0 })),
      ...(allowNew ? [{ label: `No, ${code} es otro producto`, value: 'new' }] : []),
    ],
    cancel: 'Cancelar',
  });
  if (v === 'new') return 'new';
  return v ? S.findById(v) : null;
}

function updateFormNotice() {
  const sku = upper(F.sku.value).replace(/\s+/g, ''), it = S.findByCode(sku), qty = num(F.qty.value), u = S.inputUnit(F.unit.value);
  renderFormProduct(sku, it);
  byId('fPriceLabel').textContent = `Precio de venta ${F.unit.value === 'dozen' ? 'por docena' : 'por unidad'} (opcional)`;
  const msgs = [];
  if (it && it.unitName !== u.stock) msgs.push(['warn', 'alert', `${it.sku} se controla en ${S.unitLabel(it.unitName)}. Cambiá la unidad para no mezclar medidas.`]);
  if (sku && qty > 0 && (!it || it.unitName === u.stock)) {
    const amount = qty * u.factor, before = it?.units || 0;
    const after = prefs.formOp === 'establecer' ? amount : prefs.formOp === 'restar' ? before - amount : before + amount;
    const unitName = S.unitLabel(it?.unitName || u.stock);
    if (prefs.formOp === 'restar' && !it) msgs.push(['danger', 'alert', 'No se puede restar: el producto no existe todavía.']);
    else if (after < 0) msgs.push(['danger', 'alert', `Stock insuficiente: hay ${fmt(before)} ${unitName}.`]);
    else msgs.push(['info', 'info', `Stock: ${fmt(before)} → ${fmt(after)} ${unitName}${u.factor !== 1 ? ` (${fmt(qty)} ${u.short} = ${fmt(amount)} unidades)` : ''}`]);
  }
  byId('formNotice').innerHTML = msgs.map(([t, ic, m]) => `<div class="notice ${t}">${icon(ic)}<span>${esc(m)}</span></div>`).join('');
}

// preferProduct: al escribir o escanear el código, proponer la unidad habitual del producto (p. ej. docenas).
// Al dictar se respeta la unidad dicha, salvo que no sea compatible.
function syncUnitWithProduct(preferProduct = false) {
  // Si se escanea una etiqueta numerada (1015D0003) en el campo de código, se carga 1 docena / 1 unidad del 1015.
  const res = S.resolveCode(F.sku.value);
  if (res?.pack) {
    F.sku.value = res.item.sku;
    F.unit.value = res.pack === 'D' ? 'dozen' : (res.item.unitName === 'unidades' ? 'unit' : S.inputUnitFor(res.item));
    if (!num(F.qty.value)) F.qty.value = 1;
    highlight(F.sku, F.unit, F.qty);
  }
  const it = S.findByCode(F.sku.value);
  if (it && (S.inputUnit(F.unit.value).stock !== it.unitName || (preferProduct && F.unit.value === 'unit'))) F.unit.value = S.inputUnitFor(it);
  updateFormNotice();
}

function resetForm() {
  ['sku', 'brand', 'type', 'qty', 'min', 'barcode'].forEach(k => { F[k].value = ''; });
  byId('fPrice').value = '';
  F.unit.value = 'unit';
  formSource = 'manual';
  updateFormNotice();
}

function highlight(...els) { els.forEach(el => { el.classList.remove('just-filled'); void el.offsetWidth; el.classList.add('just-filled'); }); }

function interpret() {
  const text = txt(byId('transcript').value);
  if (!text) { toast('Primero dictá o escribí un producto.', 'warn'); return; }
  const p = parseSpeech(text);
  const filled = [];
  if (p.sku) { F.sku.value = p.sku; filled.push(F.sku); }
  if (p.brand) { F.brand.value = upper(p.brand); filled.push(F.brand); }
  if (p.type) { F.type.value = upper(p.type); filled.push(F.type); }
  if (p.qty != null) { F.qty.value = p.qty; filled.push(F.qty); }
  F.unit.value = p.unit; filled.push(F.unit);
  if (p.price != null && S.pricesOn() && canManage() && !S.findByCode(p.sku)) { byId('fPrice').value = fmt(p.price); filled.push(byId('fPrice')); }
  const op = prefs.task === 'salida' ? 'restar' : prefs.task === 'entrada' ? 'sumar' : (p.operation || prefs.formOp);
  setFormOp(op);
  formSource = 'voz';
  syncUnitWithProduct();
  highlight(...filled);
  const existing = p.sku && S.findByCode(p.sku);
  const missing = !p.sku ? F.sku : p.qty == null ? F.qty : null;
  if (missing) {
    missing.focus();
    toast(`No entendí ${missing === F.sku ? 'el código' : 'la cantidad'}. Completalo a mano.`, 'warn');
    if (prefs.voiceSpeak) say(missing === F.sku ? 'No entendí el código.' : 'No entendí la cantidad.');
  } else if (existing && prefs.voiceAutoSave) {
    byId('productForm').requestSubmit(); // producto conocido: se guarda sin tocar nada (se puede deshacer)
    return;
  } else if (!existing && S.similarCodes(p.sku).length) {
    const sim = S.similarCodes(p.sku)[0].item;
    toast(`${p.sku} no está cargado, pero se parece a ${sim.sku}. Si es el mismo, tocalo en la lista de abajo del código.`, 'warn');
    if (prefs.voiceSpeak) say(`${spell(p.sku)} no está cargado. ¿Es ${spell(sim.sku)}?`);
  } else if (!existing) {
    if (!txt(F.brand.value)) F.brand.focus(); else byId('saveProduct').focus({ preventScroll: true });
    toast(`${p.sku} es un producto nuevo. Completá marca y prenda y tocá Guardar.`, 'info');
    if (prefs.voiceSpeak) say(`${spell(p.sku)} es nuevo. Completá marca y prenda.`);
  } else {
    byId('saveProduct').focus({ preventScroll: true });
    toast('Revisá los datos y tocá Guardar.', 'info');
  }
  if (innerWidth < 900) byId('productForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Confirmación hablada (lectura en voz alta del navegador).
function say(text) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const m = new SpeechSynthesisUtterance(text);
  m.lang = 'es-AR';
  m.rate = 1.05;
  speechSynthesis.speak(m);
}
// "N115" se lee mejor como "N 115".
const spell = code => String(code).replace(/([A-Z]+)(\d)/g, '$1 $2').replace(/(\d)([A-Z])/g, '$1 $2');

async function saveProduct(e) {
  e.preventDefault();
  const btn = byId('saveProduct');
  if (!S.findByCode(F.sku.value) && prefs.formOp !== 'restar' && num(F.qty.value) > 0) {
    const code = upper(F.sku.value).replace(/\s+/g, ''), pick = await confirmSimilar(code);
    if (pick === null) { F.sku.focus(); return; }
    if (pick && pick !== 'new') {
      const unit = F.unit.value;
      useExistingCode(pick.sku, false);
      if (F.unit.value !== unit) { toast(`${pick.sku} se controla en ${S.unitLabel(pick.unitName)}. Revisá la cantidad y guardá.`, 'warn'); F.qty.focus(); return; }
    }
  }
  // Precio opcional, solo para productos nuevos (los existentes se editan desde Inventario).
  const isNew = !S.findByCode(F.sku.value), priceRaw = byId('fPrice').value, price = isNew && S.pricesOn() && canManage() ? parseMoney(priceRaw) : null;
  if (isNew && S.pricesOn() && txt(priceRaw) && price == null) { toast('El precio no es un número válido. Ej.: 12500 o 12.500', 'error'); shake(btn); return; }
  const r = S.applyMovement({
    price, pricePer: F.unit.value === 'dozen' ? 'dozen' : 'unit',
    sku: F.sku.value, brand: F.brand.value, type: F.type.value, qty: F.qty.value, unit: F.unit.value, stockType: prefs.task,
    operation: prefs.formOp, minStock: F.min.value, barcode: F.barcode.value, source: formSource, contact: prefs.formOp === 'establecer' ? null : resolveContact(byId('fContact').value, prefs.formOp),
  });
  if (!r.ok) {
    toast(r.error, 'error'); shake(btn); sound('error');
    if (formSource === 'voz' && prefs.voiceSpeak) say(r.error);
    return;
  }
  flashDone(btn);
  sound('ok');
  const savedContact = prefs.formOp === 'establecer' ? '' : txt(byId('fContact').value);
  if (savedContact) toast(`${r.item.sku}: ${fmt(r.before)} → ${fmt(r.after)} ${S.unitLabel(r.item.unitName)} · ${savedContact}`, { actionLabel: 'Hacer remito', duration: 8000, action: () => openRemito({ kind: r.op === 'sumar' ? 'entrada' : 'salida', moves: [{ sku: r.item.sku, units: r.amount, entryId: r.entryId }], contactName: savedContact }) });
  else toast(`${r.item.sku}: ${fmt(r.before)} → ${fmt(r.after)} ${S.unitLabel(r.item.unitName)}`, { action: () => { if (S.undo()) toast('Movimiento deshecho', 'info'); } });
  if (formSource === 'voz' && prefs.voiceSpeak) {
    const u = S.inputUnit(F.unit.value), qty = fmt(num(F.qty.value));
    const what = r.op === 'establecer' ? `queda en ${qty} ${u.short}` : `${r.op === 'restar' ? 'menos' : 'más'} ${qty} ${u.short}`;
    say(`${spell(r.item.sku)}, ${what}. Stock: ${fmt(r.after)} ${S.unitLabel(r.item.unitName)}.`);
  }
  byId('transcript').value = '';
  resetForm();
  F.sku.focus();
}

// Micrófono: cada estado del dictado se muestra para que siempre se sepa qué está pasando.
const MIC_STATES = {
  listening: ['live', 'Micrófono abierto. Hablá ahora…'],
  sound: ['live', 'Llega sonido del micrófono…'],
  speech: ['live', 'Te escucho… tocá ✕ cuando termines'],
  nospeech: ['warn', 'No detecto voz. Hablá más cerca del micrófono.'],
  nosound: ['warn', 'No llega sonido del micrófono. Revisá que no esté silenciado y que Chrome use el micrófono correcto: tocá el ícono del micrófono a la derecha de la barra de direcciones.'],
  retry: ['warn', 'Reconectando el dictado…'],
};
const MIC_ERRORS = {
  'not-allowed': 'Chrome bloqueó el micrófono. Tocá el ícono del candado o del micrófono en la barra de direcciones → Micrófono → Permitir, y recargá la página.',
  'service-not-allowed': 'Este navegador no permite el dictado. Usá Google Chrome.',
  'audio-capture': 'No se encontró ningún micrófono. Conectalo o elegilo en Windows: Configuración → Sistema → Sonido → Entrada.',
  'network': 'El servicio de dictado de Google no responde. Revisá internet, desactivá VPN o bloqueadores, y usá Google Chrome (Brave, Opera y algunos Edge no permiten dictar).',
  'language-not-supported': 'Este navegador no reconoce el español para dictado. Usá Google Chrome.',
  'loop': 'El dictado se corta solo. Recargá la página o probá con Google Chrome.',
};
function micStatus(kind, text) {
  const st = byId('micStatus');
  st.className = `mic-status ${kind}`;
  st.textContent = text;
}
const recog = createRecognizer({
  onState: (s, err) => {
    if (s === 'error') {
      const msg = MIC_ERRORS[err] || `El dictado se detuvo (${err}). Probá de nuevo o escribí el producto.`;
      micStatus('error', msg);
      toast(msg, { type: 'error', duration: 8000 });
      return;
    }
    setMic(true);
    micStatus(...MIC_STATES[s]);
  },
  onText: t => { byId('transcript').value = t; },
  onEnd: () => {
    setMic(false);
    if (byId('micStatus').classList.contains('live')) micStatus('', 'Tocá el micrófono y hablá con claridad');
    if (txt(byId('transcript').value)) interpret();
  },
});
function setMic(on) {
  const b = byId('micBtn');
  if (b.classList.contains('listening') === on) return;
  b.classList.toggle('listening', on);
  b.innerHTML = icon(on ? 'x' : 'mic');
  b.setAttribute('aria-label', on ? 'Detener dictado' : 'Iniciar dictado');
}
function toggleMic() {
  if (!recog) return toast('Este navegador no admite dictado. Probá con Google Chrome o escribí el producto.', 'warn');
  if (recog.active) { recog.stop(); return; }
  try {
    if ('speechSynthesis' in window) speechSynthesis.cancel(); // que la app no se escuche a sí misma
    micStatus('live', 'Abriendo el micrófono…');
    setMic(true);
    recog.start(byId('transcript').value);
  } catch {
    setMic(false);
    micStatus('warn', 'El micrófono todavía se está cerrando. Esperá un segundo y tocá de nuevo.');
  }
}

function speakForm() {
  if (!('speechSynthesis' in window)) return toast('La lectura en voz alta no está disponible.', 'warn');
  const u = S.inputUnit(F.unit.value);
  speechSynthesis.cancel();
  const msg = new SpeechSynthesisUtterance(`${S.OPERATIONS[prefs.formOp]}. Código ${F.sku.value || 'sin código'}, marca ${F.brand.value || 'sin marca'}, ${F.type.value || ''}, cantidad ${F.qty.value || 'cero'} ${u.short}.`);
  msg.lang = 'es-AR';
  speechSynthesis.speak(msg);
}

// =========================================================
// Escáner
// =========================================================
// prices: precio de un producto solo para esta venta (itemId → precio, en la moneda y unidad de precio del producto).
const session = { reads: 0, units: 0, products: new Set(), counted: new Set(), serials: new Set(), aliases: new Map(), prices: new Map(), feed: [], contactName: '' };
let lastScan = { code: '', at: 0 };
// Unidad de un precio que se escribe para un producto sin precio: por docena si el producto se carga en docenas.
const newPricePer = it => (it && !(it.price > 0) && !(it.priceArs > 0) && !(it.cost > 0) && isDozenItem(it) ? 'dozen' : S.pricePerOf(it));
// Cambiar el precio de venta desde una venta: la dueña lo deja fijo en el producto al momento;
// un empleado solo lo cambia para esta venta (los precios fijos los pone la dueña).
// Si es igual al sugerido (costo + ganancia), el producto vuelve a seguir el sugerido.
function setSaleItemPrice(item, value) {
  const base = salePrice(item, 'venta'), sug = S.suggestedPrice(item), per = base?.per || newPricePer(item);
  if (!canManage()) {
    if (value == null || (base && value === base.price)) session.prices.delete(item.id); else session.prices.set(item.id, value);
    return value == null ? 'same' : 'session';
  }
  session.prices.delete(item.id);
  const toSuggested = value == null || (sug && value === sug.price);
  if (!toSuggested && base && value === base.price && S.hasFixedPrice(item)) return 'same';
  const r = S.setSalePrice(item.id, toSuggested ? null : value, per);
  if (!r.ok) { toast(r.error, 'error'); return 'error'; }
  return toSuggested ? 'suggested' : 'fixed';
}
function priceSavedToast(item, how) {
  const p = salePrice(item, 'venta'), cur = saleCur('venta'), sug = S.suggestedPrice(item), per = S.PRICE_PER[p?.per || newPricePer(item)];
  if (how === 'fixed') toast(`${item.sku}: precio fijo ${moneyIn(p.price, cur)} ${per}${sug ? ` (sugerido ${moneyIn(sug.price, cur)})` : ''}`, { action: () => { if (S.undo()) { renderScanSession(); toast('Precio anterior restaurado', 'info'); } } });
  else if (how === 'suggested') toast(`${item.sku}: usa el precio sugerido${p ? ` ${moneyIn(p.price, cur)} ${per}` : ''}`, 'info');
  else if (how === 'session') toast(`${item.sku}: precio solo para esta venta (los precios fijos los pone la dueña)`, 'info');
}
// "Sugerido $ X · fijo": para mostrar al lado del precio.
function priceNote(item, shown) {
  const sug = S.suggestedPrice(item), cur = saleCur('venta');
  if (!sug) return S.hasFixedPrice(item) ? 'precio fijo' : '';
  if (shown != null && shown === sug.price) return 'sugerido';
  return `${S.hasFixedPrice(item) ? 'fijo · ' : ''}sugerido ${moneyIn(sug.price, cur)}`;
}
// Venta como carrito: lo escaneado se reserva y el stock se descuenta recién al confirmar la venta.
const cartMode = () => prefs.scanOp === 'restar' && saleKind() === 'venta';
const cartPending = () => liveFeed().filter(f => f.pending);
// Precio de una lectura: el cambiado para esta venta o el del producto.
function linePrice(f, k = saleKind()) {
  const it = S.findById(f.itemId), p = k && salePrice(it, k);
  if (k === 'venta' && session.prices.has(f.itemId)) return { price: session.prices.get(f.itemId), per: p?.per || newPricePer(it), custom: true };
  return p || null;
}
let feedPriceEdit = null;

// Textos de cada modo de escaneo: el aviso de color, el botón de terminar y la lista.
const SCAN_MODES = {
  restar: { name: 'salida', tone: 'danger', icon: 'arrow-out', short: 'Cada código se <b>resta</b> del stock.', banner: 'Cada código que escanees se <b>RESTA</b> del stock.', hint: 'Te muestra el resumen y podés mandar el remito por WhatsApp.' },
  sumar: { name: 'entrada', tone: 'success', icon: 'arrow-in', short: 'Cada código se <b>suma</b> al stock.', banner: 'Cada código que escanees se <b>SUMA</b> al stock.', hint: 'Te muestra el resumen y podés guardar el remito de entrada.' },
  establecer: { name: 'conteo', tone: 'info', icon: 'equal', short: 'La primera lectura <b>reinicia</b> el stock; las demás suman.', banner: 'La primera lectura de cada producto <b>reinicia</b> su stock y las siguientes suman.', hint: 'Cierra el conteo y deja la lista vacía para el próximo.' },
};
// Con precios activados, una salida puede ser una venta y una entrada una compra.
const SALE_TEXT = {
  venta: { short: 'Escaneá los productos: se suman a la venta. <b>El stock se descuenta al confirmar.</b>', banner: 'Cada código que escanees <b>se suma a la venta</b> con su precio. El stock se descuenta <b>recién cuando confirmás</b> la venta al terminar.', hint: 'Te muestra el total; podés cambiar precios, poner descuento, forma de pago, la fecha (si la venta fue otro día) y un WhatsApp para mandarle el detalle. Al confirmar se descuenta del stock.' },
  compra: { short: 'Se <b>suma</b> al stock y registra el <b>costo</b>.', banner: 'Cada código que escanees se <b>SUMA</b> al stock y registra su <b>costo</b>.', hint: 'Te muestra el total de la compra y podés guardar el remito de entrada.' },
};
const scanMode = () => { const base = SCAN_MODES[prefs.scanOp], k = saleKind(); return k ? { ...base, name: k, ...SALE_TEXT[k] } : base; };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

function setScanOp(op) {
  prefs.scanOp = S.OPERATIONS[op] ? op : 'sumar';
  savePrefs();
  const m = scanMode();
  segmented(byId('scanOpSeg'), prefs.scanOp);
  segmented(byId('kOp'), prefs.scanOp);
  const banner = `${icon(m.icon)}<span><b>${cap(m.name)}</b> · ${m.banner}</span>`;
  for (const id of ['scanModeBanner', 'kModeBanner']) byId(id).className = `mode-banner ${m.tone}`;
  // En el celular se ve la versión corta del aviso.
  byId('scanModeBanner').innerHTML = `${icon(m.icon)}<span class="hide-sm">${banner.replace(/^.*?<span>|<\/span>$/g, '')}</span><span class="show-sm"><b>${cap(m.name)}</b> · ${m.short}</span>`;
  byId('kModeBanner').innerHTML = `${icon(m.icon)}<span><b>${cap(m.name)}</b> · ${m.short}</span>`;
  byId('scanHero').dataset.mode = prefs.scanOp;
  byId('scanFinishTitle').textContent = `Terminá ${prefs.scanOp === 'establecer' ? 'el conteo' : `la ${m.name}`}`;
  byId('scanFinishHint').textContent = m.hint;
  byId('sessionTitle').textContent = prefs.scanOp === 'establecer' ? 'Productos contados' : `Productos de esta ${m.name}`;
  // Sin paso de cliente en el conteo: los pasos se renumeran.
  byId('scanStepScan').textContent = prefs.scanOp === 'establecer' ? '2' : '3';
  byId('scanStepFinish').textContent = prefs.scanOp === 'establecer' ? '3' : '4';
  // Interruptor "Es una venta" / "Es una compra" (no aplica al conteo).
  const sk = prefs.scanOp === 'restar' ? 'venta' : prefs.scanOp === 'sumar' ? 'compra' : null;
  byId('scanSaleWrap').hidden = byId('kSaleWrap').hidden = !sk;
  byId('scanSale').checked = byId('kSale').checked = sk === 'venta' ? !!prefs.saleOut : !!prefs.buyIn;
  byId('scanSaleLabel').innerHTML = sk === 'venta' ? 'Es una venta<span class="hide-sm">: sumar precios y mostrar el total</span>' : 'Es una compra<span class="hide-sm">: registrar el costo</span>';
  byId('kSaleLabel').textContent = sk === 'venta' ? 'Venta' : 'Compra';
  updateContactLabels();
  renderScanSession();
}
async function setSale(on) {
  // Apagar la venta con productos sin confirmar los descartaría: primero se pregunta.
  if (!on && cartPending().length) {
    const n = cartPending().length;
    const ok = await ask({ title: 'Tenés una venta sin confirmar', message: `Hay ${n} lectura${n === 1 ? '' : 's'} en la venta (todavía no se descontó nada). Si la apagás, se descarta.`, confirm: 'Descartar la venta', cancel: 'Seguir con la venta', danger: true });
    if (!ok) { byId('scanSale').checked = byId('kSale').checked = true; focusKioskOrScan(); return; }
    resetSession();
  }
  if (prefs.scanOp === 'restar') prefs.saleOut = on; else if (prefs.scanOp === 'sumar') prefs.buyIn = on;
  savePrefs();
  setScanOp(prefs.scanOp);
  focusKioskOrScan();
}
// Cambiar de modo con lecturas sin terminar mezclaría una salida con una entrada: primero se pregunta.
async function chooseScanOp(op) {
  if (op === prefs.scanOp) return;
  const pending = liveFeed().length;
  if (pending) {
    const cur = scanMode().name, next = SCAN_MODES[op]?.name || '';
    const v = await ask({
      title: `Tenés una ${cur} sin terminar`,
      message: cartPending().length
        ? `Hay ${pending} lectura${pending === 1 ? '' : 's'} en la ${cur} sin confirmar (todavía no se descontó nada). Terminala para confirmarla, o cambiá igual y se descarta.`
        : `Hay ${pending} lectura${pending === 1 ? '' : 's'} de ${cur} (ya descontada${pending === 1 ? '' : 's'} del stock). Terminala para hacer el remito, o cambiá igual y empezá una lista nueva.`,
      choices: [{ label: `Terminar la ${cur}`, value: 'finish', primary: true }, { label: `Cambiar a ${next} igual`, value: 'switch' }],
      cancel: `Seguir con la ${cur}`,
    });
    if (v === 'finish') { segmented(byId('scanOpSeg'), prefs.scanOp); segmented(byId('kOp'), prefs.scanOp); finishScan(); return; }
    if (v !== 'switch') { segmented(byId('scanOpSeg'), prefs.scanOp); segmented(byId('kOp'), prefs.scanOp); focusKioskOrScan(); return; }
    resetSession();
  }
  setScanOp(op);
  toast(`Modo ${scanMode().name}: ${scanMode().banner.replace(/<[^>]+>/g, '').toLowerCase()}`, prefs.scanOp === 'restar' ? 'warn' : 'info');
  focusKioskOrScan();
}
const focusKioskOrScan = () => (currentView === 'kiosco' ? byId('kInput').focus({ preventScroll: true }) : focusScan());
function focusScan() {
  if (currentView !== 'escanear' || document.querySelector('dialog[open]')) return;
  byId('scanInput').focus({ preventScroll: true });
}
function setScanReady() {
  const ready = currentView === 'escanear' && document.activeElement === byId('scanInput');
  byId('scanHero').classList.toggle('ready', ready);
  byId('scanStatusText').textContent = ready ? 'Listo para escanear' : 'Lector activo en toda la app';
}
function scanFeedback(ok, html) {
  const hero = byId('scanHero');
  hero.classList.remove('ok', 'bad'); void hero.offsetWidth; hero.classList.add(ok ? 'ok' : 'bad');
  byId('scanLast').innerHTML = html;
  if (currentView === 'kiosco') {
    const k = byId('kResult');
    k.className = `kiosk-result ${ok ? 'ok' : 'bad'}`;
    k.innerHTML = html;
  }
  sound(ok ? 'ok' : 'error');
}
function scanFail(code, msg) {
  scanFeedback(false, `<div class="scan-result bad"><span class="big">${icon('x', 'lg')}</span><div><strong class="mono">${esc(code)}</strong><div class="small">${esc(msg)}</div></div></div>`);
  toast(msg, 'error');
}

function askNewProduct(code, qty) {
  return new Promise(resolve => {
    const d = byId('newDialog');
    byId('nCode').textContent = code;
    ['nBrand', 'nType', 'nMin', 'nPrice'].forEach(id => { byId(id).value = ''; });
    byId('nQty').value = qty;
    byId('nUnit').value = 'unit';
    byId('newForm').onsubmit = e => {
      e.preventDefault();
      const price = S.pricesOn() && canManage() ? parseMoney(byId('nPrice').value) : null;
      resolve({ brand: byId('nBrand').value, type: byId('nType').value, qty: byId('nQty').value, unit: byId('nUnit').value, minStock: byId('nMin').value, price, pricePer: byId('nUnit').value === 'dozen' ? 'dozen' : 'unit' });
      d.close();
    };
    d.addEventListener('close', () => resolve(null), { once: true });
    d.showModal();
    setTimeout(() => byId('nBrand').focus(), 60);
  });
}

// opts (carga a mano): { qty, unit: 'dozen' | 'unit' }. Sin opts, cada lectura mueve la "Cantidad por lectura".
// Devuelve true si se registró.
async function handleScan(raw, source = 'escáner', opts = {}) {
  const code = upper(raw).replace(/\s+/g, '');
  if (!code) return;
  const t = Date.now();
  if (source === 'cámara' && code === lastScan.code && t - lastScan.at < 1800) return; // la cámara repite lecturas
  lastScan = { code, at: t };
  if (currentView !== 'escanear' && currentView !== 'kiosco') location.hash = '#/escanear';

  const op = prefs.scanOp, qty = num(opts.qty) || num(prefs.scanQty) || 1;
  let resolved = S.resolveCode(code);
  // Código desconocido parecido a uno cargado (8008 / GT8008): se pregunta una vez y se recuerda en esta sesión.
  if (!resolved) {
    let alias = S.findById(session.aliases.get(code));
    if (!alias) {
      const pick = await confirmSimilar(code, { allowNew: op !== 'restar' && prefs.scanUnknown !== 'reject' });
      focusScan();
      if (pick === null) return scanFail(code, 'Lectura cancelada: no se registró.');
      if (pick && pick !== 'new') { alias = pick; session.aliases.set(code, pick.id); }
    }
    if (alias) resolved = { item: alias, pack: null };
  }
  const item = resolved?.item || null;
  const pack = resolved?.pack ? S.PACKS[resolved.pack] : null;
  let r, scanUnit = null;
  if (!item) {
    if (op === 'restar') return scanFail(code, `${code} no existe en el inventario; no se descontó nada.`);
    if (prefs.scanUnknown === 'reject') return scanFail(code, `${code} no está en el inventario.`);
    let data = { qty, unit: opts.unit || 'unit' };
    if (prefs.scanUnknown === 'ask') {
      sound('warn');
      data = await askNewProduct(code, qty);
      focusScan();
      if (!data) return scanFail(code, 'Lectura cancelada.');
    }
    scanUnit = data.unit;
    const at = scanAt();
    if (at === false) return scanFail(code, 'Revisá la fecha: no puede ser futura.');
    r = S.applyMovement({ ...data, sku: code, stockType: prefs.task, operation: op, source: `${source} · alta`, contact: sessionContact(), at: at || undefined });
  } else {
    // Cada lectura mueve la cantidad en la unidad en que se carga el producto: si está en docenas, 1 = una docena.
    // A mano se puede elegir docenas o unidades.
    let unit = item.unitName !== 'unidades' ? S.inputUnitFor(item) : opts.unit ? (opts.unit === 'dozen' ? 'dozen' : 'unit') : (isDozenItem(item) ? 'dozen' : 'unit'), amount = qty, note = source;
    if (pack) {
      // Etiqueta numerada: mueve exactamente una docena o una unidad, y no se puede registrar dos veces por error.
      amount = 1;
      // La etiqueta manda: la de docena mueve 12 y la de unidad 1, sin importar cómo se vende el producto.
      unit = resolved.pack === 'D' ? 'dozen' : item.unitName === 'unidades' ? 'unit' : S.inputUnitFor(item);
      const label = `${pack.label.toLowerCase()} N.º ${String(resolved.number).padStart(4, '0')}`;
      note = `${source} · ${label}`;
      if (op === 'establecer' && session.serials.has(code)) return scanFail(code, `Esta ${label} ya se contó en esta sesión.`);
      if (cartMode() && session.serials.has(code)) return scanFail(code, `Esta ${label} ya está en esta venta.`);
      const last = S.lastSerialEvent(code);
      const repeated = last && ((op === 'restar' && last.kind === 'out') || (op === 'sumar' && last.kind === 'in'));
      if (repeated) {
        sound('warn');
        const ok = await ask({
          title: `La ${label} de ${item.sku} ya ${op === 'restar' ? 'salió' : 'ingresó'}`,
          message: `Se registró el ${new Date(last.at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}. ¿Puede ser que la estés escaneando dos veces?`,
          confirm: 'Registrar igual', cancel: 'No registrar',
        });
        focusScan();
        if (!ok) return scanFail(code, `Lectura repetida de la ${label}: no se registró.`);
      }
    }
    const operation = op === 'establecer' && session.counted.has(item.id) ? 'sumar' : op;
    scanUnit = unit;
    if (cartMode()) {
      // Venta: se reserva sin tocar el stock. Se controla que alcance contando lo que ya está en la venta.
      const units = round2(amount * S.inputUnit(unit).factor), reserved = cartPending().filter(f => f.itemId === item.id).reduce((s, f) => s + f.amount, 0);
      const free = round2(item.units - reserved);
      if (free < units) return scanFail(code, `Stock insuficiente de ${item.sku}: ${reserved ? `quedan ${stockWords(item, free)} (ya hay ${stockWords(item, reserved)} en esta venta)` : `hay ${stockWords(item, item.units)}`}.`);
      r = { ok: true, item, before: free, after: round2(free - units), amount: units, entryId: null, created: false, pending: true, qty: amount, unitIn: unit, note };
      if (pack) session.serials.add(code);
    } else {
      const at = scanAt();
      if (at === false) return scanFail(code, 'Revisá la fecha: no puede ser futura.');
      r = S.applyMovement({ sku: item.sku, qty: amount, unit, stockType: prefs.task, operation, source: note, keepDisplay: true, serial: pack ? code : undefined, contact: sessionContact(), at: at || undefined });
    }
  }
  if (!r.ok) return scanFail(code, r.error);

  if (op === 'establecer') { session.counted.add(r.item.id); if (pack) session.serials.add(code); }
  session.reads++;
  session.units += r.amount;
  session.products.add(r.item.id);
  const serialTag = pack ? `${pack.label} N.º ${String(resolved.number).padStart(4, '0')}` : '';
  const feedId = Date.now() + Math.random();
  session.lastId = feedId;
  slEditing = false;
  session.feed.unshift({ id: feedId, entryId: r.entryId, itemId: r.item.id, sku: r.item.sku, name: serialTag || productName(r.item), serial: pack ? code : '', op, amount: r.amount, before: r.before, after: r.after, unit: S.unitLabel(r.item.unitName), dz: isDozenItem(r.item), at: new Date().toISOString(), undone: false, ...(r.pending ? { pending: true, qty: r.qty, unitIn: r.unitIn, note: r.note } : {}) });
  if (session.feed.length > 200) session.feed.length = 200;
  const sign = op === 'restar' ? '−' : op === 'establecer' ? '=' : '+';
  // Texto claro de lo que se movió: "−1 docena (12 unidades)" o "+1 unidad".
  // Producto en docenas (leído o cargado a mano): "−2 docenas (24 unidades)".
  const dz = !pack && scanUnit === 'dozen' && r.item.unitName === 'unidades' && op !== 'establecer';
  const moved = op === 'establecer' ? `= ${isDozenItem(r.item) ? unitWords(r.after / 12, 'docenas') : unitWords(r.after, S.unitLabel(r.item.unitName))}`
    : resolved?.pack === 'D' ? `${sign}1 docena` : dz ? `${sign}${unitWords(r.amount / 12, 'docenas')}` : `${sign}${unitWords(r.amount, S.unitLabel(r.item.unitName))}`;
  const movedSub = (resolved?.pack === 'D' || dz) && op !== 'establecer' ? ` (${unitWords(r.amount, 'unidades')})` : '';
  const sk = saleKind(), pr = sk && linePrice({ itemId: r.item.id }, sk);
  const priceInfo = !sk || sk === 'venta' ? '' : pr ? ` · <b>${moneyIn(S.lineAmount(r.amount, pr.price, pr.per), saleCur(sk))}</b>` : ' · <span class="warn">sin costo: completalo al terminar</span>';
  scanFeedback(true, `<div class="scan-result ok"><span class="big">${moved}</span><div><strong class="mono">${esc(r.item.sku)}</strong>${serialTag ? ` <span class="badge badge-primary">${esc(serialTag)}</span>` : ''}${r.created ? ' <span class="badge badge-success">Nuevo</span>' : ''}<div class="small">${r.pending ? 'En la venta' : op === 'restar' ? 'Salida' : op === 'establecer' ? 'Conteo' : 'Ingreso'}${movedSub} · ${esc(productName(r.item) || 'Sin marca')} · stock ${esc(stockWords(r.item, r.after))}${r.pending ? ' al confirmar' : ''}${priceInfo}</div></div></div>`);
  renderLastPrice();
  renderScanSession();
  focusScan();
  return true;
}

// Precio de la última lectura (en una venta): se ve y se cambia acá mismo, en el recuadro de la lectura.
let slEditing = false;
function renderLastPrice() {
  const box = byId('scanLast'), f = session.feed.find(x => String(x.id) === String(session.lastId));
  box.querySelector('.sl-price')?.remove();
  if (!f || f.undone || saleKind() !== 'venta') return;
  const it = S.findById(f.itemId);
  if (!it) return;
  const cur = saleCur('venta'), pr = linePrice(f, 'venta'), per = pr?.per || newPricePer(it), sug = S.suggestedPrice(it);
  const amount = pr ? S.lineAmount(f.amount, pr.price, pr.per) : null;
  const note = pr?.custom ? 'solo esta venta' : priceNote(it, pr?.price);
  const html = slEditing
    ? `<div class="sl-price editing"><label for="slPriceInput">Precio ${S.PRICE_PER[per]}</label>
        <input id="slPriceInput" class="input money" inputmode="decimal" enterkeyhint="done" value="${pr ? fmt(pr.price) : ''}" placeholder="${sug ? `Sugerido ${fmt(sug.price)}` : 'Escribí el precio'}" aria-label="Precio de ${esc(it.sku)}">
        <button type="button" class="btn btn-primary btn-sm" data-sl-save>Guardar</button>
        <button type="button" class="btn btn-ghost btn-sm" data-sl-cancel>Cancelar</button>
        ${sug ? `<button type="button" class="link" data-sl-suggest>Usar sugerido ${moneyIn(sug.price, cur)}</button>` : ''}</div>`
    : `<div class="sl-price"><span>${pr ? `Precio <b>${moneyIn(pr.price, cur)}</b> ${S.PRICE_PER[per]}${amount !== pr.price ? ` · importe <b>${moneyIn(amount, cur)}</b>${priceMath(f.amount, pr, cur)}` : ''}` : '<b class="warn">Sin precio</b>'}</span>
        ${note ? `<span class="badge ${pr?.custom || S.hasFixedPrice(it) ? 'badge-warn' : ''}">${esc(note)}</span>` : ''}
        <button type="button" class="btn btn-ghost btn-sm" data-sl-edit>${icon('edit', 'sm')}${pr ? 'Cambiar precio' : 'Poner precio'}</button></div>`;
  box.insertAdjacentHTML('beforeend', html);
  if (slEditing) { const el = byId('slPriceInput'); el.focus(); el.select(); }
}
function saveLastPrice(useSuggested = false) {
  const f = session.feed.find(x => String(x.id) === String(session.lastId)), it = f && S.findById(f.itemId);
  if (!it) return;
  let how = 'same';
  if (useSuggested) how = setSaleItemPrice(it, null);
  else {
    const raw = txt(byId('slPriceInput')?.value), v = parseMoney(raw), cur = linePrice(f, 'venta');
    if (raw && v == null) { toast('Escribí el precio como número, por ejemplo 120000 o 120.000.', 'error'); byId('slPriceInput').focus(); return; }
    if (v != null && v !== cur?.price) how = setSaleItemPrice(it, v);
  }
  slEditing = false;
  renderScanSession();
  renderLastPrice();
  priceSavedToast(it, useSuggested && how === 'same' ? 'suggested' : how);
  focusScan();
}

// =========================================================
// Consultar precio: escanear o buscar y ver cuánto sale (no registra nada)
// =========================================================
// Precio por unidad a partir del de la docena (o al revés), para contestar rápido cualquiera de las dos.
const perUnitOf = (p, it) => (p.per === 'dozen' ? p.price / 12 : p.price);
function priceCard(it, big = false) {
  const cur = saleCur('venta'), p = salePrice(it, 'venta'), usd = S.chargeArs() ? S.priceFor(it, 'venta') : null, sug = S.suggestedPrice(it), m = S.marginPct();
  const dozen = it.unitName === 'unidades', per = p?.per || newPricePer(it);
  const unitP = p && dozen ? perUnitOf(p, it) : null, dozenP = p && dozen ? (p.per === 'dozen' ? p.price : p.price * 12) : null;
  const main = !p ? '<span class="pl-none">Sin precio</span>'
    : dozen ? `${moneyIn(dozenP, cur)} <small>la docena</small>` : `${moneyIn(p.price, cur)} <small>${S.PRICE_PER[per]}</small>`;
  const sub = [
    unitP != null ? `${moneyIn(cur === 'ARS' ? Math.round(unitP) : round2(unitP), cur)} c/u` : '',
    usd ? `${moneyIn(usd.price, 'USD')} ${S.PRICE_PER[usd.per]}` : '',
  ].filter(Boolean).join(' · ');
  // Las dos referencias: el precio configurado (costo + ganancia) y el último puesto a mano.
  const fixed = S.hasFixedPrice(it);
  const lm = it.lastManual || (fixed && p ? { price: p.price, cur, per: p.per } : null);
  const unitTxt = (price, c, per) => (dozen && per === 'dozen' ? ` · ${moneyIn(c === 'ARS' ? Math.round(price / 12) : round2(price / 12), c)} c/u` : '');
  const source = !p ? '' : fixed ? 'Se cobra el precio puesto a mano' : sug && sug.price === p.price ? 'Se cobra el precio configurado' : 'Precio de venta';
  const ref = (title, body, active) => `<div class="pl-ref ${active ? 'active' : ''}"><span>${title}${active ? ' · <b>se cobra</b>' : ''}</span>${body}</div>`;
  const refs = [
    ref(`Configurado${m != null ? ` (ganancia ${fmt(m)} %)` : ''}`, sug
      ? `<b>${moneyIn(sug.price, cur)}</b><small>${S.PRICE_PER[sug.per]}${unitTxt(sug.price, cur, sug.per)}</small>`
      : `<small>${m == null ? 'Sin ganancia general configurada' : 'Sin costo cargado'}</small>`, !fixed && !!sug && p?.price === sug.price),
    ref('Último a mano', lm
      ? `<b>${moneyIn(lm.price, lm.cur)}</b><small>${S.PRICE_PER[lm.per]}${unitTxt(lm.price, lm.cur, lm.per)}${lm.at ? ` · ${esc(relTime(lm.at))}` : ''}${lm.by ? ` · @${esc(lm.by)}` : ''}</small>`
      : '<small>Nunca se cambió a mano</small>', fixed),
  ].join('');
  return `<div class="pl-item ${big ? 'big' : ''}">
    <div class="pl-head"><div><b class="mono">${esc(it.sku)}</b> <span>${esc(productName(it) || 'Sin marca ni prenda')}</span></div><span class="pl-stock ${it.units <= 0 ? 'is-zero' : ''}">${it.units <= 0 ? 'Sin stock' : `stock ${esc(qtyText(it))}`}</span></div>
    ${source ? `<div class="pl-source">${source}</div>` : ''}
    <div class="pl-price">${main}</div>
    ${sub ? `<div class="pl-sub">${sub}</div>` : ''}
    <div class="pl-refs">${refs}</div>
  </div>`;
}
function renderPriceLookup() {
  if (currentView !== 'precios') return;
  const q = byId('plInput').value, exact = txt(q) && (S.findByCode(maCode(q)) || S.resolveCode(maCode(q))?.item);
  const list = exact ? [exact] : maMatches(q);
  const fx = S.chargeArs() && S.fxNow();
  byId('plHint').innerHTML = `${fx ? `Dólar ${fx.fixed ? 'fijo' : 'blue'} ${moneyIn(fx.rate, 'ARS')} · ` : ''}${S.marginPct() != null ? `ganancia general ${fmt(S.marginPct())} % · ` : ''}solo consulta: no registra ventas`;
  byId('plResults').innerHTML = !txt(q)
    ? emptyState('search', 'Escaneá o escribí un producto', 'Con la pistola, la cámara o escribiendo parte del código, la marca o la prenda.')
    : list.length ? list.map((it, k) => priceCard(it, list.length === 1 || (exact && k === 0))).join('')
    : emptyState('search', 'No encontramos ese producto', 'Probá con otra parte del código, la marca o la prenda.');
}
// La pistola en esta pantalla busca el precio (no registra nada).
function priceLookup(code) {
  byId('plInput').value = upper(code);
  renderPriceLookup();
  sound('ok');
  byId('plInput').select();
}

// =========================================================
// Carga a mano en Escanear (sin pistola): buscar el producto, cantidad y docenas o unidades
// =========================================================
let maPick = null;
// La unidad de la fila arranca en la del producto (docenas o unidades); si se cambia a mano, vale solo para esta carga.
let maUnitTouched = false;
const maDefaultUnit = it => (it.unitName === 'unidades' && it.displayUnit === 'dozen' ? 'dozen' : 'unit');
const maCode = v => upper(v).replace(/\s+/g, '');
function maMatches(q) {
  const code = maCode(q), words = txt(q).toLocaleLowerCase('es-AR').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hay = i => [i.sku, i.barcode, i.brand, i.type, ...(i.aliases || [])].join(' ').toLocaleLowerCase('es-AR');
  return state.items.filter(i => words.every(w => hay(i).includes(w)))
    .map(i => ({ i, rank: i.sku === code ? 0 : i.sku.startsWith(code) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank || a.i.sku.localeCompare(b.i.sku, 'es', { numeric: true }))
    .slice(0, 8).map(x => x.i);
}
function renderMaResults() {
  const q = byId('scanInput').value, box = byId('maResults');
  if (maPick && maPick.sku !== maCode(q)) maPick = null;
  // Código exacto: el producto queda elegido solo (sin mover el cursor, por si se sigue escribiendo).
  const exact = !maPick && state.items.find(i => i.sku === maCode(q));
  if (exact) maSelect(exact, { focus: false });
  const list = maPick ? [] : maMatches(q);
  box.hidden = !list.length || document.activeElement !== byId('scanInput') && !byId('scanForm').contains(document.activeElement);
  byId('scanInput').setAttribute('aria-expanded', String(!box.hidden));
  box.innerHTML = list.map(i => { const p = S.pricesOn() ? priceText(i) : ''; return `<button type="button" class="ma-opt" role="option" data-ma="${esc(i.id)}"><b class="mono">${esc(i.sku)}</b><span>${esc(productName(i) || 'Sin marca ni prenda')}</span><small>stock ${esc(qtyText(i))}${p ? ` · ${esc(p)}` : ''}</small></button>`; }).join('');
  renderMaHint();
}
// En una venta, el campo Precio muestra el del producto (o el ya cambiado para esta venta) y se puede editar.
function fillMaPrice() {
  const it = maPick, f = byId('maPriceField'), sale = !!it && saleKind() === 'venta';
  f.hidden = !sale;
  if (!sale) { delete f.dataset.item; return; }
  if (f.dataset.item === it.id) return; // no pisar lo que se está escribiendo
  f.dataset.item = it.id;
  const pr = linePrice({ itemId: it.id }, 'venta'), cur = saleCur('venta'), per = pr?.per || newPricePer(it);
  byId('maPrice').value = pr ? fmt(pr.price) : '';
  const sug = S.suggestedPrice(it);
  byId('maPrice').placeholder = sug ? `Sugerido ${fmt(sug.price)}` : 'Sin precio: escribilo';
  byId('maPriceLabel').textContent = `Precio ${S.PRICE_PER[per]} (${cur === 'USD' ? 'US$' : '$'})`;
}
// Lo que se va a registrar: producto, stock y, en una venta, el importe con el precio que se ve en el campo.
// Cuenta del importe cuando la cantidad no va en la misma unidad que el precio: "(125.000 ÷ 12 × 3 unidades)".
function priceMath(units, pr, cur) {
  if (pr.per !== 'dozen' || units % 12 === 0) return '';
  return ` <span class="muted">(${moneyIn(pr.price, cur)} c/docena ÷ 12 × ${unitWords(units, 'unidades')})</span>`;
}
function renderMaHint() {
  // Siempre el producto actual: si se editó o llegó una versión nueva de la nube, la fila no queda con datos viejos.
  if (maPick) maPick = S.findById(maPick.id) || S.findByCode(maPick.sku) || null;
  fillMaPrice();
  const it = maPick, qty = num(byId('maQty').value);
  byId('manualAdd').hidden = !it;
  if (!it) { byId('maHint').textContent = ''; return; }
  // Si se cambió cómo se vende el producto (Inventario → Editar), la fila lo sigue mientras no se haya tocado.
  if (!maUnitTouched && it.unitName === 'unidades') byId('maUnit').value = maDefaultUnit(it);
  const unit = byId('maUnit').value, verb = prefs.scanOp === 'sumar' ? 'entra' : prefs.scanOp === 'establecer' ? 'se cuenta' : 'sale';
  byId('maUnitLabel').textContent = `${cap(verb)} en`;
  const other = it.unitName === 'unidades' && unit !== maDefaultUnit(it)
    ? ` · <b class="warn">${verb} ${unit === 'unit' ? 'por unidad suelta' : 'por docena'} (el producto va ${maDefaultUnit(it) === 'dozen' ? 'por docena' : 'por unidad'})</b>` : '';
  const units = qty * (unit === 'dozen' && it.unitName === 'unidades' ? 12 : 1), sk = saleKind(), base = sk && salePrice(it, sk);
  const typed = sk === 'venta' ? parseMoney(byId('maPrice').value) : null, per = base?.per || newPricePer(it);
  const pr = typed != null ? { price: typed, per } : linePrice({ itemId: it.id }, sk);
  const changed = sk === 'venta' && typed != null && (!base || typed !== base.price);
  byId('maHint').innerHTML = `<b class="mono">${esc(it.sku)}</b> · ${esc(productName(it) || 'Sin marca ni prenda')} · stock ${esc(qtyText(it))}${qty > 0 && pr ? ` · importe <b>${moneyIn(S.lineAmount(units, pr.price, pr.per), saleCur(sk))}</b>${priceMath(units, pr, saleCur(sk))}` : ''}${changed ? ` · <b class="warn">${canManage() ? 'queda como precio fijo del producto' : 'precio solo de esta venta'}</b>` : ''}${other}${dozenMismatch(it) && canManage() ? `<br><span class="warn">Tiene precio por docena pero se vende por unidad.</span> <button type="button" class="link" data-ma-dozen>Pasar el producto a docenas</button>` : ''}`;
  // Precio sugerido (costo + ganancia) siempre a la vista, con "Usar sugerido".
  const sug = sk === 'venta' && S.suggestedPrice(it), shown = typed ?? base?.price;
  byId('maSuggest').innerHTML = sug ? `Sugerido <b>${moneyIn(sug.price, saleCur(sk))}</b>${shown !== sug.price ? ` <button type="button" class="link" data-ma-suggest>Usar sugerido</button>` : ''}` : '';
}
function maSelect(item, { focus = true } = {}) {
  // Producto nuevo: la cantidad arranca en la "Cantidad por lectura" (1 docena si el producto va en docenas).
  if (maPick?.id !== item.id) { byId('maQty').value = num(prefs.scanQty) || 1; maUnitTouched = false; }
  maPick = item;
  byId('scanInput').value = item.sku;
  byId('maResults').hidden = true;
  byId('scanInput').setAttribute('aria-expanded', 'false');
  byId('maUnit').disabled = item.unitName !== 'unidades';
  if (!maUnitTouched) byId('maUnit').value = maDefaultUnit(item);
  delete byId('maPriceField').dataset.item;
  renderMaHint();
  if (!focus) return;
  byId('maQty').focus();
  byId('maQty').select();
}
// Cierra la fila del producto elegido (y las sugerencias).
function closeMa() {
  maPick = null;
  maUnitTouched = false;
  byId('maResults').hidden = true;
  byId('maUnit').disabled = false;
  delete byId('maPriceField').dataset.item;
  renderMaHint();
}
// source: 'escáner' si se confirmó con Enter en el campo (pistola o código escrito), 'manual' si con la fila.
async function maAdd(source = 'manual') {
  const raw = txt(byId('scanInput').value), qty = num(byId('maQty').value);
  if (!raw) { toast('Escribí o elegí un producto.', 'warn'); byId('scanInput').focus(); return; }
  if (!(qty > 0)) { toast('La cantidad tiene que ser mayor que cero.', 'warn'); byId('maQty').focus(); return; }
  const list = maMatches(raw), item = maPick || S.findByCode(raw) || (list.length === 1 ? list[0] : null);
  if (!item && list.length > 1) { toast('Hay varios productos que coinciden: elegí uno de la lista.', 'warn'); renderMaResults(); byId('scanInput').focus(); return; }
  // Precio escrito en el campo: queda fijo en el producto (un empleado: solo esta venta).
  if (item && !byId('maPriceField').hidden) {
    const raw = txt(byId('maPrice').value), v = parseMoney(raw), cur = linePrice({ itemId: item.id }, 'venta');
    if (raw && v == null) { toast('Escribí el precio como número, por ejemplo 120000 o 120.000.', 'error'); byId('maPrice').focus(); return; }
    if (v != null && v !== cur?.price) priceSavedToast(item, setSaleItemPrice(item, v));
  }
  const ok = await handleScan(item ? item.sku : raw, source, { qty, unit: item?.unitName === 'unidades' || !item ? byId('maUnit').value : 'unit' });
  if (ok) { byId('scanInput').value = ''; closeMa(); }
  byId('scanInput').focus();
}

function renderScanSession() {
  renderKiosk();
  renderMaHint();
  byId('ssReads').textContent = fmt(session.reads);
  const sq = sessionQty(liveFeed());
  byId('ssUnits').textContent = fmt(sq.value);
  byId('ssUnits').nextElementSibling.textContent = sq.label;
  byId('ssProducts').textContent = fmt(new Set(liveFeed().map(f => f.itemId)).size); // sin contar lo revertido
  const sm = sessionMoney(), sk = saleKind();
  byId('ssMoneyBox').hidden = !sm;
  if (sm) byId('ssMoney').textContent = sessionMoneyText(sm);
  // En una venta cada producto tiene "Cambiar precio": vale solo para esta venta.
  const lineMoney = f => {
    if (!sk || f.undone) return '';
    const pr = linePrice(f, sk), cur = saleCur(sk), per = pr?.per || newPricePer(S.findById(f.itemId));
    const it = S.findById(f.itemId), sug = sk === 'venta' && S.suggestedPrice(it);
    if (sk === 'venta' && feedPriceEdit === f.itemId) return `<div class="feed-money"><span class="feed-price-edit"><input class="input money feed-price" data-feed-price="${esc(f.itemId)}" inputmode="decimal" value="${pr ? fmt(pr.price) : ''}" placeholder="${sug ? `Sugerido ${fmt(sug.price)}` : `${cur === 'USD' ? 'US$' : '$'} 0`}" aria-label="Precio de ${esc(f.sku)}"> <small>${S.PRICE_PER[per]} · Enter para guardar</small></span>${sug ? ` <button type="button" class="link" data-use-suggest="${esc(f.itemId)}">Usar sugerido ${moneyIn(sug.price, cur)}</button>` : ''}</div>`;
    const amount = pr ? `<b>${moneyIn(S.lineAmount(f.amount, pr.price, pr.per), cur)}</b>` : `<span class="warn">sin ${sk === 'venta' ? 'precio' : 'costo'}</span>`;
    const note = sk === 'venta' && it ? (pr?.custom ? 'precio solo de esta venta' : priceNote(it, pr?.price)) : '';
    return `<div class="feed-money">${amount}${pr ? ` <small>(${moneyIn(pr.price, cur)} ${S.PRICE_PER[per]})</small>` : ''}${note ? ` <span class="badge ${pr?.custom || S.hasFixedPrice(it) ? 'badge-warn' : ''}">${esc(note)}</span>` : ''}</div>`;
  };
  byId('scanFeed').innerHTML = session.feed.length
    ? session.feed.map(f => `<div class="feed-item tl-${f.op === 'restar' ? 'out' : f.op === 'establecer' ? 'count' : 'in'} ${f.undone ? 'undone' : ''}" ${f.entryId ? `data-move="${esc(f.entryId)}"` : ''}>
        <span class="tl-icon">${icon(f.op === 'restar' ? 'arrow-out' : f.op === 'establecer' ? 'equal' : 'arrow-in')}</span>
        <div class="tl-body"><div class="tl-title"><strong class="mono">${esc(f.sku)}</strong> <span>${esc(f.name)}</span></div><div class="tl-sub"><b>${f.op === 'restar' ? '−' : f.op === 'establecer' ? '=' : '+'}${S.serialInfo(f.serial)?.pack === 'D' ? `1 docena (${unitWords(f.amount, 'unidades')})` : f.dz ? (f.op === 'establecer' ? unitWords(f.after / 12, 'docenas') : `${unitWords(f.amount / 12, 'docenas')} (${unitWords(f.amount, 'unidades')})`) : unitWords(f.op === 'establecer' ? f.after : f.amount, f.unit)}</b><span class="fd-extra"> · stock ${f.dz ? `${fmt(f.before / 12)} → ${fmt(f.after / 12)} docenas` : `${fmt(f.before)} → ${fmt(f.after)} ${esc(f.unit)}`}${f.pending ? ' al confirmar' : ''} · ${new Date(f.at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span></div>${lineMoney(f)}</div>
        ${f.undone ? '<span class="badge">Revertido</span>' : `<button class="btn btn-ghost btn-sm" type="button" data-revert="${f.id}" aria-label="Revertir esta lectura de ${esc(f.sku)}">${icon('undo', 'sm')}<span class="hide-sm">Revertir</span></button>`}</div>`).join('')
    : emptyState('scan', 'Sin lecturas todavía', 'Escaneá un código con la pistola o la cámara para empezar.');
}

function revertScan(id) {
  const f = session.feed.find(x => String(x.id) === String(id));
  if (!f || f.undone) return;
  // Revertir una lectura de esta sesión es anularla (queda registrado quién y por qué). Lo puede hacer quien la hizo.
  // Si todavía estaba solo en la venta (sin confirmar), se saca de la lista: el stock no se había tocado.
  const r = f.pending ? { ok: true } : f.entryId
    ? S.fixMovement(f.entryId, { remove: true, reason: 'Lectura revertida desde la sesión de escaneo' })
    : { ok: false, error: 'No se encontró la lectura en el historial.' };
  if (!r.ok) return toast(r.error, 'error');
  f.undone = true;
  if (f.serial) session.serials.delete(f.serial);
  session.reads = Math.max(0, session.reads - 1);
  session.units = Math.max(0, session.units - f.amount);
  renderScanSession();
  // El recuadro de la última lectura ya no puede mostrarla como registrada.
  const html = `<div class="scan-result reverted"><span class="big">${icon('undo', 'lg')}</span><div><strong class="mono">${esc(f.sku)}</strong><div class="small">Lectura revertida: ${f.pending ? 'se sacó de la venta' : 'se devolvió al stock'}. ${liveFeed().length ? `Quedan ${liveFeed().length} en la lista.` : 'La lista quedó vacía.'}</div></div></div>`;
  byId('scanLast').innerHTML = html;
  const k = byId('kResult');
  k.className = 'kiosk-result';
  k.innerHTML = html;
  toast(`Lectura de ${f.sku} revertida`, 'info');
}

// Cámara (lecturas continuas en Escanear, una sola lectura para un campo)
let stopCam = null;
async function openCamera({ onCode, continuous = false }) {
  const d = byId('cameraDialog'), status = byId('cameraStatus');
  status.className = 'camera-status';
  status.textContent = 'Preparando la cámara…';
  d.showModal();
  try {
    stopCam = await startCamera(byId('cameraVideo'), code => {
      if (!continuous) { closeCamera(); onCode(code); return; }
      status.className = 'camera-status ok';
      status.textContent = `Leído: ${code}`;
      onCode(code);
    });
    if (d.open) status.textContent = continuous ? 'Cámara lista. Cada código se registra automáticamente.' : 'Cámara lista. Centrá el código.';
    else closeCamera();
  } catch (e) {
    closeCamera();
    toast(e?.name === 'NotAllowedError' ? 'Permití el acceso a la cámara en el navegador.' : (e?.message || 'No se pudo abrir la cámara.'), 'error');
  }
}
function closeCamera() {
  if (stopCam) { stopCam(); stopCam = null; }
  if (byId('cameraDialog').open) byId('cameraDialog').close();
}

// =========================================================
// Inventario
// =========================================================
const inv = { q: '', filter: 'all', sort: 'sku', selected: new Set(), limit: 150 };

// Productos con precio por docena que se venden por unidad: casi siempre quedaron así por error al cargarlos.
const dozenMismatch = i => i.unitName === 'unidades' && i.displayUnit !== 'dozen' && i.pricePer === 'dozen';
function setInvFilter(f) {
  inv.filter = ['all', 'alert', 'zero', 'dozen', 'shop'].includes(f) ? f : 'all';
  $$('#invFilters .chip').forEach(c => c.classList.toggle('active', c.dataset.f === inv.filter));
}

function invRows() {
  const q = inv.q.toLocaleLowerCase('es-AR');
  let rows = state.items.filter(i => !q || [i.sku, i.barcode, i.brand, i.type, ...(i.aliases || []), i.cat ? S.categoryPath(i.cat) : ''].some(v => String(v || '').toLocaleLowerCase('es-AR').includes(q)));
  if (inv.filter === 'alert') rows = rows.filter(i => i.units <= 0 || S.isLow(i));
  if (inv.filter === 'zero') rows = rows.filter(i => i.units <= 0);
  if (inv.filter === 'dozen') rows = rows.filter(dozenMismatch);
  if (inv.filter === 'shop') rows = rows.filter(i => i.shop);
  const by = {
    sku: (a, b) => a.sku.localeCompare(b.sku, 'es', { numeric: true }),
    brand: (a, b) => a.brand.localeCompare(b.brand, 'es') || a.sku.localeCompare(b.sku, 'es', { numeric: true }),
    desc: (a, b) => b.units - a.units, asc: (a, b) => a.units - b.units,
    price: (a, b) => (b.price || 0) / S.perFactor(S.pricePerOf(b)) - (a.price || 0) / S.perFactor(S.pricePerOf(a)),
    recent: (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)),
  };
  return rows.sort((inv.sort === 'price' && !S.pricesOn() ? null : by[inv.sort]) || by.sku);
}

function itemRow(i) {
  const d = S.displayQty(i), low = S.isLow(i), zero = i.units <= 0, sel = inv.selected.has(i.id);
  const sub = i.displayUnit === 'dozen' && i.unitName === 'unidades' ? `${fmt(i.units)} unidades` : i.unitName === 'unidades' && i.units >= 12 ? `${fmt(i.units / 12)} docenas` : '';
  return `<div class="inv-row ${sel ? 'selected' : ''}" data-id="${esc(i.id)}">
    <label class="check" title="Seleccionar"><input type="checkbox" data-act="select" ${sel ? 'checked' : ''} aria-label="Seleccionar ${esc(i.sku)}"><span></span></label>
    <div class="inv-product" data-act="edit"><div class="inv-sku mono">${esc(i.sku)}</div><div class="inv-meta">${esc(productName(i) || 'Sin marca ni prenda')}${i.barcode ? ` · ${esc(i.barcode)}` : ''}</div></div>
    <div class="inv-stock"><div class="qty ${zero ? 'is-zero' : low ? 'is-low' : ''}">${fmt(d.value)} <small>${esc(d.unit)}</small></div>${sub ? `<div class="qty-sub">${sub}</div>` : ''}${S.pricesOn() && priceText(i) ? `<div class="qty-sub price-tag">${esc(priceText(i))}</div>${S.hasFixedPrice(i) && S.suggestedPrice(i) && S.suggestedPrice(i).price !== salePrice(i)?.price ? `<div class="qty-sub muted">sugerido ${esc(moneyIn(S.suggestedPrice(i).price, saleCur()))}</div>` : ''}` : ''}</div>
    <div class="inv-tags">${zero ? '<span class="badge badge-danger">Sin stock</span>' : low ? '<span class="badge badge-warn">Bajo mínimo</span>' : ''}${shopBadge(i)}<span class="badge">${esc(S.stockTypeLabel(i.stockType))}</span></div>
    <div class="inv-actions">
      <div class="stepper sm"><button type="button" data-act="minus" title="Restar 1" aria-label="Restar 1">${icon('minus')}</button><button type="button" data-act="plus" title="Sumar 1" aria-label="Sumar 1">${icon('plus')}</button></div>
      <button class="icon-btn owner-only" type="button" data-act="history" title="Ver todos sus movimientos">${icon('history')}</button>
      <button class="icon-btn" type="button" data-act="label" title="Imprimir etiqueta">${icon('tag')}</button>
      <button class="icon-btn" type="button" data-act="edit" title="Editar">${icon('edit')}</button>
    </div></div>`;
}

// En la tienda: se muestra · cuántas fotos tiene · categoría (solo con el plan Tienda).
function shopBadge(i) {
  if (!tiendaPlan() || !(i.shop || i.photos?.length)) return '';
  const bits = [i.shop ? 'Tienda' : 'Oculto', i.photos?.length ? `${i.photos.length} foto${i.photos.length === 1 ? '' : 's'}` : '', S.offerFor(i)?.valid && S.pricesOn() ? 'oferta' : '', S.isNewItem(i) ? 'nuevo' : ''].filter(Boolean);
  return `<span class="badge ${i.shop ? 'badge-info' : ''}" title="${esc(i.cat ? S.categoryPath(i.cat) : 'Sin categoría')}">${icon('store')}${esc(bits.join(' · '))}</span>`;
}

function renderInventory() {
  const all = state.items;
  byId('cntAll').textContent = all.length;
  byId('cntAlert').textContent = all.filter(i => i.units <= 0 || S.isLow(i)).length;
  byId('cntZero').textContent = all.filter(i => i.units <= 0).length;
  const mismatch = all.filter(dozenMismatch).length;
  byId('cntDozen').textContent = mismatch;
  byId('chipDozen').hidden = !mismatch && inv.filter !== 'dozen';
  byId('cntShop').textContent = all.filter(i => i.shop).length;
  byId('chipShop').hidden = !tiendaPlan() && inv.filter !== 'shop';
  for (const id of inv.selected) if (!S.findById(id)) inv.selected.delete(id);
  if (currentView !== 'inventario') { renderBulkBar(); return; }

  renderInvValue();
  const rows = invRows(), shown = rows.slice(0, inv.limit);
  const allSel = rows.length > 0 && rows.every(i => inv.selected.has(i.id));
  const someSel = rows.some(i => inv.selected.has(i.id));
  const dozenNote = inv.filter === 'dozen' && rows.length
    ? `<div class="notice warn" style="margin-bottom:12px;flex-wrap:wrap;align-items:center">${icon('alert')}<span class="grow" style="flex:1 1 220px">Estos productos tienen el <b>precio por docena</b> pero se venden <b>por unidad</b>: al escanearlos se descuenta 1 unidad en vez de 1 docena. ${canManage() ? 'Pasalos a docenas (el stock no cambia) o editá cada uno.' : 'Pedile al dueño que los pase a docenas.'}</span>${canManage() ? `<button class="btn btn-primary btn-sm" type="button" data-act="fix-dozens">Pasar ${rows.length === 1 ? 'a docenas' : `los ${fmt(rows.length)} a docenas`}</button>` : ''}</div>`
    : '';
  byId('invList').innerHTML = dozenNote + (!all.length
    ? `<div class="card">${emptyState('box', 'Tu inventario está vacío', 'Cargá tu primer producto por voz, con la pistola lectora o a mano.', `<div class="row center" style="margin-top:8px"><a class="btn btn-primary" href="#/cargar">${icon('plus')}Cargar producto</a><a class="btn btn-ghost" href="#/escanear">${icon('scan')}Escanear</a></div>`)}</div>`
    : !rows.length
      ? `<div class="card">${emptyState('search', 'Sin resultados', 'Probá con otra búsqueda o filtro.')}</div>`
      : `<div class="inv-list"><div class="inv-head"><label class="check" title="Seleccionar todos"><input type="checkbox" data-act="select-all" ${allSel ? 'checked' : ''} aria-label="Seleccionar todos"><span></span></label><span>Producto</span><span>Stock</span><span>Estado</span><span style="text-align:right">Acciones</span></div>
        ${shown.map(itemRow).join('')}</div>
        ${rows.length > shown.length ? `<div class="list-more"><button class="btn btn-ghost" type="button" data-act="more">Mostrar más (${rows.length - shown.length} restantes)</button></div>` : ''}`);
  const head = $('#invList [data-act="select-all"]');
  if (head) head.indeterminate = someSel && !allSel;
  renderBulkBar();
}

// Cuánto vale lo que hay en stock, a precio de venta y al costo (solo dueño, con precios activados).
function renderInvValue() {
  const box = byId('invValue');
  if (!S.pricesOn() || !canManage() || !state.items.length) { box.innerHTML = ''; return; }
  let sale = 0, cost = 0, noPrice = 0, saleArs = 0;
  for (const i of state.items) {
    if (i.units <= 0) continue;
    const per = S.pricePerOf(i), a = S.arsPriceFor(i);
    if (a) saleArs += S.lineAmount(i.units, a.price, per);
    if (i.price) sale += S.lineAmount(i.units, i.price, per); else noPrice++;
    if (i.cost) cost += S.lineAmount(i.units, i.cost, per);
  }
  const m = S.marginPct(), noCost = state.items.filter(i => !(i.cost > 0)).length;
  box.innerHTML = `<div class="inv-value">${icon('cash')}<span class="grow">Valor del stock: <b>${money(sale)}</b>${S.chargeArs() && saleArs ? ` (<b>${moneyIn(saleArs, 'ARS')}</b>)` : ''} a precio de venta${cost ? ` · <b>${money(cost)}</b> al costo` : ''}${noPrice ? ` · <span class="muted">${fmt(noPrice)} producto${noPrice === 1 ? '' : 's'} con stock sin precio</span>` : ''}
    <br><span class="muted small">${m != null ? `Ganancia general: ${fmt(m)} % sobre el costo` : 'Sin ganancia general'}${noCost ? ` · ${fmt(noCost)} sin costo` : ''}${S.currency() === 'USD' && S.fxRate() ? ` · dólar ${S.fxFixed() ? 'fijo' : 'blue'} ${moneyIn(S.fxRate(), 'ARS')}` : ''}</span></span>
    <span class="inv-value-actions"><button class="btn btn-ghost btn-sm" type="button" data-cost-import>${icon('upload', 'sm')}Importar costos</button><a class="btn btn-ghost btn-sm" href="#/cuenta">${icon('settings', 'sm')}Ganancia y moneda</a></span></div>`;
}

function renderBulkBar() {
  const n = inv.selected.size;
  byId('bulkBar').hidden = !n;
  byId('bulkCount').textContent = `${n} seleccionado${n === 1 ? '' : 's'}`;
}

function flashRow(id) { requestAnimationFrame(() => $(`.inv-row[data-id="${CSS.escape(id)}"]`)?.classList.add('flash')); }

function onInventoryClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'more') { inv.limit += 150; renderInventory(); return; }
  if (act === 'fix-dozens') {
    if (!ownerOnly('cambiar cómo se venden los productos')) return;
    const n = S.bulkSet(invRows().map(i => i.id), 'displayUnit', 'dozen');
    setInvFilter('all'); renderInventory();
    toast(`${fmt(n)} producto${n === 1 ? '' : 's'} pasado${n === 1 ? '' : 's'} a docenas: cada lectura descuenta 1 docena`, { action: () => S.undo() });
    return;
  }
  if (act === 'select-all') {
    const rows = invRows();
    if (el.checked) rows.forEach(i => inv.selected.add(i.id)); else rows.forEach(i => inv.selected.delete(i.id));
    renderInventory();
    return;
  }
  const id = el.closest('.inv-row')?.dataset.id, item = id && S.findById(id);
  if (!item) return;
  if (act === 'select') { el.checked ? inv.selected.add(id) : inv.selected.delete(id); el.closest('.inv-row').classList.toggle('selected', el.checked); renderBulkBar(); return; }
  if (act === 'edit') return openEdit(item);
  if (act === 'label') { labelsFor([id]); return; }
  if (act === 'history') { openProductHistory(item.sku); return; }
  if (act === 'plus' || act === 'minus') {
    const r = S.adjust(id, act === 'plus' ? 1 : -1);
    if (!r.ok) { toast(r.error, 'warn'); sound('warn'); return; }
    flashRow(id);
  }
}

// Edición individual
let editingId = null;
// touched: se escribió el precio de venta; auto: se pidió volver al precio automático (costo + ganancia general).
let editPrice = { touched: false, auto: false };
function openEdit(i) {
  editingId = i.id;
  editPrice = { touched: false, auto: false };
  byId('editSub').textContent = `Última modificación ${relTime(i.updatedAt)}${i.aliases?.length ? ` · códigos anteriores: ${i.aliases.join(', ')}` : ''}`;
  byId('eSku').value = i.sku; byId('eBarcode').value = i.barcode || ''; byId('eBrand').value = i.brand; byId('eType').value = i.type;
  byId('eUnits').value = i.units; byId('eUnitName').value = i.unitName; byId('eMin').value = i.minStock || ''; byId('eStockType').value = i.stockType;
  // Los empleados pueden editar datos del producto, pero no cambiar el stock a mano.
  byId('eUnits').disabled = !canManage(); byId('eUnitName').disabled = !canManage(); byId('eDisplay').disabled = !canManage();
  byId('eUnits').title = canManage() ? '' : 'Solo el dueño puede cambiar el stock a mano';
  byId('eDisplay').value = i.displayUnit === 'dozen' ? 'dozen' : 'unit';
  renderEditUnits();
  // Precios: el empleado ve el de venta pero no lo cambia; el de costo es solo del dueño.
  byId('ePrice').value = i.price ? fmt(i.price) : '';
  byId('eCost').value = i.cost ? fmt(i.cost) : '';
  byId('ePer').value = S.pricePerOf(i);
  byId('ePerField').hidden = i.unitName !== 'unidades';
  byId('ePrice').disabled = byId('ePer').disabled = byId('ePriceArs').disabled = !canManage();
  byId('ePriceArsField').hidden = !S.chargeArs();
  byId('ePriceArs').value = i.priceArs ? fmt(i.priceArs) : '';
  const sign = S.currency() === 'USD' ? 'US$' : '$';
  $('label[for="ePrice"]').textContent = `Precio de venta (${sign})`;
  $('label[for="eCost"]').textContent = `Precio de costo (${sign})`;
  renderMargin();
  renderShopEdit(i);
  byId('editDialog').showModal();
}
// Prendas: elegir si se venden por docena o por unidad, y ver el stock en docenas.
function renderEditUnits() {
  const pieces = byId('eUnitName').value === 'unidades', dozen = pieces && byId('eDisplay').value === 'dozen', u = num(byId('eUnits').value);
  byId('eDisplayField').hidden = !pieces;
  byId('eUnitsLabel').textContent = pieces ? 'Stock actual (en unidades)' : 'Stock actual';
  byId('eUnitsHint').textContent = dozen ? `= ${unitWords(u / 12, 'docenas')}${u % 12 ? ' (no es un número exacto de docenas)' : ''}` : '';
}
// Ganancia por unidad o docena según precio de venta y costo.
function renderMargin(e) {
  if (e?.target?.id === 'ePrice') editPrice = { touched: true, auto: false };
  const item = S.findById(editingId), cost = parseMoney(byId('eCost').value), m = S.marginPct();
  const auto = canManage() && m != null && cost ? S.autoPrice(item, cost) : null;
  // Si el precio sigue la ganancia general y no se tocó, acompaña al costo mientras se escribe.
  if (auto && !editPrice.touched && (!item?.priceManual || editPrice.auto)) byId('ePrice').value = fmt(auto);
  const price = parseMoney(byId('ePrice').value), per = byId('ePer').value === 'dozen' && !byId('ePerField').hidden ? 'dozen' : 'unit';
  const el = byId('eMargin');
  if (!canManage()) { el.textContent = price ? 'Solo el dueño puede cambiar los precios.' : ''; return; }
  const parts = [];
  if (price && cost) { const gain = price - cost; parts.push(`Ganancia ${per === 'dozen' ? 'por docena' : 'por unidad'}: <b class="${gain < 0 ? 'danger-text' : ''}">${money(gain)}</b> (${fmt((gain / cost) * 100, 1)} % sobre el costo)`); }
  if (auto) parts.push(price && price !== auto ? `Precio a mano: no sigue la ganancia general (con ${fmt(m)} % sería ${money(auto)}). <a href="#" class="link" data-price-auto>Usar el automático</a>` : `Precio automático: costo ${money(cost)} + ${fmt(m)} % = <b>${money(auto)}</b>${S.currency() === 'ARS' ? ' (redondeado a pesos)' : ''}.`);
  // En pesos: el precio fijo escrito, o el de dólares por la cotización (se muestra como sugerencia).
  if (S.chargeArs()) {
    const fixed = parseMoney(byId('ePriceArs').value), rate = S.fxRate(), calc = price && rate ? S.roundArs(price * rate) : null;
    const sugUsd = m != null && cost ? S.autoPrice(item, cost) : null, sug = sugUsd && rate ? S.roundArs(sugUsd * rate) : null;
    byId('ePriceArs').placeholder = sug ? `Sugerido ${fmt(sug)}` : calc ? `${fmt(calc)} (según el dólar)` : 'Según el dólar';
    const sugText = sug ? `Precio sugerido: <b>${moneyIn(sug, 'ARS')}</b> (${money(sugUsd)} × dólar ${moneyIn(rate, 'ARS')}).` : '';
    parts.push(fixed ? `Precio fijo en pesos: <b>${moneyIn(fixed, 'ARS')}</b> (no cambia con el dólar). ${sugText}${sug && sug !== fixed ? ' <a href="#" class="link" data-ars-suggest>Usar el sugerido</a>' : ''}`
      : sug && calc === sug ? `En pesos: ${sugText} Si no te gusta, escribí un precio fijo.`
      : calc ? `En pesos: ${money(price)} × dólar ${moneyIn(rate, 'ARS')} = <b>${moneyIn(calc, 'ARS')}</b>. ${sugText}${sug ? ' <a href="#" class="link" data-ars-suggest>Usar el sugerido</a>' : ''}` : '');
  }
  el.innerHTML = parts.filter(Boolean).join('<br>');
}
function saveEdit(e) {
  e.preventDefault();
  const item = S.findById(editingId);
  let prices = {};
  if (S.pricesOn() && canManage()) {
    const bad = ['ePrice', 'eCost'].find(id => txt(byId(id).value) && parseMoney(byId(id).value) == null);
    if (bad) { toast('Revisá el precio: escribí solo el número, por ejemplo 12500 o 12.500.', 'error'); byId(bad).focus(); shake(byId('eSave')); return; }
    // Con ganancia general, el precio solo se manda si se escribió (así queda "a mano"); si no, sigue al costo.
    const price = editPrice.auto ? { priceAuto: true } : editPrice.touched || S.marginPct() == null ? { price: parseMoney(byId('ePrice').value) } : {};
    prices = { ...price, cost: parseMoney(byId('eCost').value), pricePer: byId('ePer').value, ...(S.chargeArs() ? { priceArs: parseMoney(byId('ePriceArs').value) } : {}) };
  }
  const shopErr = shopError();
  if (shopErr) { toast(shopErr, 'error'); byId('eOffer').focus(); shake(byId('eSave')); return; }
  const r = S.saveItem(editingId, {
    sku: byId('eSku').value, barcode: byId('eBarcode').value, brand: byId('eBrand').value, type: byId('eType').value,
    units: canManage() ? byId('eUnits').value : item?.units, unitName: canManage() ? byId('eUnitName').value : item?.unitName,
    displayUnit: canManage() ? byId('eDisplay').value : item?.displayUnit,
    minStock: byId('eMin').value, stockType: byId('eStockType').value, ...prices, ...shopPatch(),
  });
  if (!r.ok) { toast(r.error, 'error'); shake(byId('eSave')); return; }
  byId('editDialog').close();
  toast('Producto actualizado', { action: () => S.undo() });
  flashRow(r.item.id);
}
async function deleteEditing() {
  if (!ownerOnly('eliminar productos')) return;
  const i = S.findById(editingId);
  if (!i) return;
  if (!(await ask({ title: `¿Eliminar ${i.sku}?`, message: 'Se quita del inventario. Podés deshacerlo enseguida.', confirm: 'Eliminar', danger: true }))) return;
  S.deleteItems([i.id]);
  byId('editDialog').close();
  toast(`${i.sku} eliminado`, { action: () => S.undo() });
}

// =========================================================
// Tienda: fotos, categorías, descripción y oferta de cada producto (plan Tienda, solo el dueño)
// =========================================================
let shopEdit = null; // { id, busy }
const tiendaPlan = () => !!cloud.getSession() && cloud.account()?.plan === 'tienda';
// Link público de la tienda (en la PC de prueba, tienda.html?t=).
const storeLink = slug => (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? new URL(`./tienda.html?t=${slug}`, location.href).href : new URL(`/t/${slug}`, location.href).href);
const shopOn = () => tiendaPlan() && canManage();
const curSign = c => (c === 'USD' ? 'US$' : '$');

function renderShopEdit(i) {
  const box = byId('eShopBox');
  box.hidden = !shopOn();
  if (box.hidden) { shopEdit = null; return; }
  shopEdit = { id: i.id, busy: false };
  byId('eShopOn').checked = !!i.shop;
  byId('eDesc').value = i.desc || '';
  fillCatSelects(i.cat);
  const cur = S.storeCurrency(), o = i.offer?.cur === cur ? i.offer.price : null;
  byId('eOffer').value = o ? fmt(o) : '';
  byId('eOfferLabel').textContent = `Precio de oferta (${curSign(cur)})`;
  byId('eNew').checked = S.isNewItem(i);
  const slug = cloud.account()?.store_slug;
  byId('eShopLink').hidden = !slug;
  if (slug) byId('eShopLink').href = `${storeLink(slug)}#p=${encodeURIComponent(i.id)}`;
  renderShopHints();
  renderPhotos();
}
// Precio de venta que queda en el formulario (en la moneda en que se cobra), para comparar con la oferta.
function formSalePrice() {
  const p = parseMoney(byId('ePrice').value);
  if (!S.chargeArs()) return p;
  const fixed = parseMoney(byId('ePriceArs').value), rate = S.fxRate();
  return fixed || (p && rate ? S.roundArs(p * rate) : null);
}
function renderShopHints() {
  if (!shopEdit) return;
  const len = byId('eDesc').value.length;
  byId('eDescCount').textContent = `${len}/${S.DESC_MAX}`;
  const offer = parseMoney(byId('eOffer').value), base = formSalePrice(), cur = S.storeCurrency();
  const per = byId('ePer').value === 'dozen' && !byId('ePerField').hidden ? ' por docena' : '';
  const hint = byId('eOfferHint');
  hint.classList.toggle('danger-text', !!(offer && base && offer >= base));
  hint.textContent = !offer ? 'Se muestra con la etiqueta OFERTA y el precio anterior tachado.'
    : !base ? `Se muestra ${moneyIn(offer, cur)}${per} con la etiqueta OFERTA.`
    : offer >= base ? `Tiene que ser menor que el precio de venta (${moneyIn(base, cur)}).`
    : `Antes ${moneyIn(base, cur)}, ahora ${moneyIn(offer, cur)}${per} (${fmt((1 - offer / base) * 100, 0)} % menos).`;
  const item = S.findById(shopEdit.id);
  byId('eNewHint').textContent = !byId('eNew').checked ? 'Aparece en "Nuevos ingresos" de la tienda.'
    : S.isNewItem(item) ? `Se muestra como nuevo hasta el ${new Date(item.newUntil).toLocaleDateString('es-AR')}.`
    : `Se muestra como nuevo por ${S.NEW_DAYS} días.`;
}
function shopPatch() {
  if (!shopEdit || byId('eShopBox').hidden) return {};
  return {
    shop: byId('eShopOn').checked, desc: byId('eDesc').value, cat: selectedCat(), isNew: byId('eNew').checked,
    ...(S.pricesOn() ? { offer: parseMoney(byId('eOffer').value) } : {}),
  };
}
// Revisa la oferta antes de guardar. Devuelve el mensaje de error o ''.
function shopError() {
  if (!shopEdit || byId('eShopBox').hidden || !S.pricesOn()) return '';
  const raw = byId('eOffer').value, offer = parseMoney(raw), base = formSalePrice();
  if (txt(raw) && offer == null) return 'Revisá el precio de oferta: escribí solo el número.';
  if (offer && base && offer >= base) return 'La oferta tiene que ser menor que el precio de venta.';
  return '';
}

// ---------- Categorías (selects del producto) ----------
function selectedCat() {
  const sub = byId('eSub').value, cat = byId('eCat').value;
  return sub && sub !== '__new' && !byId('eSubField').hidden ? sub : cat && cat !== '__new' ? cat : '';
}
function fillCatSelects(catId) {
  const c = S.findCategory(catId), main = c ? c.parent || c.id : '', sub = c?.parent ? c.id : '';
  byId('eCat').innerHTML = `<option value="">Sin categoría</option>${S.categories().map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}<option value="__new">＋ Nueva categoría…</option>`;
  byId('eCat').value = main;
  byId('eCat').dataset.prev = main;
  fillSubSelect(sub);
}
function fillSubSelect(sub = '') {
  const main = byId('eCat').value, ok = main && main !== '__new';
  byId('eSubField').hidden = !ok;
  if (!ok) { byId('eSub').innerHTML = ''; return; }
  byId('eSub').innerHTML = `<option value="">Ninguna</option>${S.subcategories(main).map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}<option value="__new">＋ Nueva subcategoría…</option>`;
  byId('eSub').value = S.findCategory(sub)?.parent === main ? sub : '';
}
function onCatChange() {
  if (byId('eCat').value === '__new') {
    const prev = byId('eCat').dataset.prev || '';
    byId('eCat').value = prev;
    openCategories({ pick: true });
    return;
  }
  byId('eCat').dataset.prev = byId('eCat').value;
  fillSubSelect();
}
function onSubChange() {
  if (byId('eSub').value !== '__new') return;
  byId('eSub').value = '';
  openCategories({ parent: byId('eCat').value, pick: true });
}

// ---------- Diálogo de categorías ----------
let catCtx = { pick: false, last: null, editing: null };
function openCategories({ parent = '', pick = false } = {}) {
  if (!ownerOnly('editar las categorías')) return;
  catCtx = { pick, last: null, editing: null };
  byId('catName').value = '';
  renderCatParent(parent);
  renderCatList();
  byId('catDialog').showModal();
  setTimeout(() => byId('catName').focus(), 60);
}
function renderCatParent(sel = byId('catParent').value) {
  byId('catParent').innerHTML = `<option value="">Categoría principal</option>${S.categories().map(c => `<option value="${esc(c.id)}">Subcategoría de ${esc(c.name)}</option>`).join('')}`;
  byId('catParent').value = S.findCategory(sel) && !S.findCategory(sel).parent ? sel : '';
  byId('catName').placeholder = byId('catParent').value ? 'Ej.: Oversize' : 'Ej.: Remeras';
}
function catRow(c, sub = false) {
  const n = S.categoryCount(c.id);
  if (catCtx.editing === c.id) {
    return `<form class="cat-row${sub ? ' is-sub' : ''}" data-cat-form="${esc(c.id)}" novalidate><input class="input" name="name" maxlength="40" value="${esc(c.name)}" aria-label="Nuevo nombre"><button class="icon-btn" type="submit" title="Guardar" aria-label="Guardar">${icon('check')}</button><button class="icon-btn" type="button" data-cat-cancel title="Cancelar" aria-label="Cancelar">${icon('x')}</button></form>`;
  }
  return `<div class="cat-row${sub ? ' is-sub' : ''}"><span class="cat-name">${esc(c.name)}</span><span class="cat-count">${fmt(n)} prod.</span>
    ${sub ? '' : `<button class="icon-btn" type="button" data-cat-sub="${esc(c.id)}" title="Agregar una subcategoría" aria-label="Agregar una subcategoría a ${esc(c.name)}">${icon('plus')}</button>`}
    <button class="icon-btn" type="button" data-cat-edit="${esc(c.id)}" title="Cambiar el nombre" aria-label="Cambiar el nombre de ${esc(c.name)}">${icon('edit')}</button>
    <button class="icon-btn danger-text" type="button" data-cat-del="${esc(c.id)}" title="Borrar" aria-label="Borrar ${esc(c.name)}">${icon('trash')}</button></div>`;
}
function renderCatList() {
  const cats = S.categories();
  byId('catList').innerHTML = cats.length
    ? `<div class="cat-list">${cats.map(c => `<div class="cat-item">${catRow(c)}${S.subcategories(c.id).map(s => catRow(s, true)).join('')}</div>`).join('')}</div>`
    : emptyState('layers', 'Todavía no hay categorías', 'Creá la primera arriba: por ejemplo Remeras, Buzos o Accesorios. Después podés agregarles subcategorías.');
}
function addCategory(e) {
  e.preventDefault();
  const r = S.saveCategory({ name: byId('catName').value, parent: byId('catParent').value || null });
  if (!r.ok) { toast(r.error, 'error'); shake(byId('catAdd')); return; }
  catCtx.last = r.category.id;
  byId('catName').value = '';
  renderCatParent();
  renderCatList();
  toast(`${r.category.parent ? 'Subcategoría' : 'Categoría'} ${r.category.name} agregada`);
  byId('catName').focus();
}
async function onCatListClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.catSub) { byId('catParent').value = b.dataset.catSub; renderCatParent(b.dataset.catSub); byId('catName').focus(); return; }
  if (b.dataset.catEdit) { catCtx.editing = b.dataset.catEdit; renderCatList(); $('#catList [data-cat-form] input')?.select(); return; }
  if (b.hasAttribute('data-cat-cancel')) { catCtx.editing = null; renderCatList(); return; }
  if (b.dataset.catDel) {
    const c = S.findCategory(b.dataset.catDel);
    if (!c) return;
    const n = S.categoryCount(c.id), subs = c.parent ? 0 : S.subcategories(c.id).length;
    const what = [subs ? `sus ${subs} subcategoría${subs === 1 ? '' : 's'}` : '', n ? `${n} producto${n === 1 ? ' queda' : 's quedan'} sin categoría (no se borran)` : ''].filter(Boolean).join(' y ');
    if (!(await ask({ title: `¿Borrar ${c.name}?`, message: what ? `Se borra${subs ? 'n también' : ''} ${what}.` : 'No tiene productos.', confirm: 'Borrar', danger: true }))) return;
    S.deleteCategory(c.id);
    renderCatParent(); renderCatList();
    toast(`${c.name} borrada`, { action: () => { S.undo(); renderCatParent(); renderCatList(); } });
  }
}
function renameCategory(e) {
  const f = e.target.closest('[data-cat-form]');
  if (!f) return;
  e.preventDefault();
  const r = S.saveCategory({ id: f.dataset.catForm, name: f.elements.name.value });
  if (!r.ok) { toast(r.error, 'error'); return; }
  catCtx.editing = null;
  renderCatParent(); renderCatList();
}
// Al cerrar: si se abrió desde "Nueva categoría", queda elegida la última que se creó.
function onCatDialogClose() {
  if (!byId('editDialog').open || !shopEdit) return;
  fillCatSelects(catCtx.pick && catCtx.last ? catCtx.last : selectedCat());
  byId('eCat').dataset.prev = byId('eCat').value;
}

// ---------- Fotos ----------
async function renderPhotos() {
  if (!shopEdit) return;
  const id = shopEdit.id, item = S.findById(id), ids = item?.photos || [];
  const acc = cloud.account() || {}, used = acc.photo_used ?? S.photoItems(), limit = acc.photo_limit ?? 20;
  const full = !ids.length && used >= limit;
  const q = byId('eShopQuota');
  q.textContent = `Productos con fotos: ${fmt(used)} de ${fmt(limit)}`;
  q.classList.toggle('is-full', used >= limit);
  const tiles = ids.map((pid, k) => `<div class="photo-tile" data-photo="${esc(pid)}"><div class="photo-img"><div class="photo-missing">Cargando…</div></div>${k === 0 ? '<span class="photo-main">Principal</span>' : ''}
    <div class="photo-btns"><button type="button" data-photo-del="${esc(pid)}" title="Quitar foto" aria-label="Quitar foto ${k + 1}">${icon('trash')}</button>${k ? `<button type="button" data-photo-main="${esc(pid)}" title="Usar como principal" aria-label="Usar la foto ${k + 1} como principal">${icon('star')}</button>` : ''}</div></div>`);
  if (ids.length < S.MAX_PHOTOS) {
    tiles.push(`<button type="button" class="photo-add${shopEdit.busy ? ' is-loading' : ''}" id="ePhotoAdd" ${full || shopEdit.busy ? 'disabled' : ''}>${icon(full ? 'lock' : 'camera')}<span>${shopEdit.busy ? 'Subiendo…' : full ? 'Sin cupo' : 'Agregar foto'}</span></button>`);
  }
  byId('ePhotos').innerHTML = tiles.join('');
  byId('ePhotoHint').innerHTML = full
    ? `Llegaste al máximo de <b>${fmt(limit)}</b> productos con fotos. Quitale las fotos a otro producto o <a class="link" href="${waLink(CONFIG.ADMIN_WHATSAPP, `Hola, soy @${cloud.getSession()?.username}. Quiero más cupo de productos con fotos en mi tienda.`)}" target="_blank" rel="noopener noreferrer">pedí más cupo</a>.`
    : `Medida ideal: <b>vertical 4:5</b>, ${P.PHOTO_GUIDE.product.ideal} px (la foto vertical del celular también sirve). Al subirla la encuadrás: <b>Completa</b> la muestra entera; <b>Llenar</b> ocupa todo el cuadro. Producto centrado, fondo liso y buena luz.`;
  if (!ids.length) return;
  let urls = {};
  try { urls = await P.photoUrls(ids); } catch { /* sin conexión: se muestra el aviso */ }
  if (shopEdit?.id !== id) return;
  for (const pid of ids) {
    const box = $(`#ePhotos [data-photo="${CSS.escape(pid)}"] .photo-img`);
    if (box) box.innerHTML = urls[pid] ? `<img src="${urls[pid]}" alt="" decoding="async">` : `<div class="photo-missing">${navigator.onLine ? 'No se encontró la foto' : 'Sin conexión'}</div>`;
  }
}
async function addPhotos(files) {
  if (!shopEdit || !files.length || shopEdit.busy) return;
  const id = shopEdit.id;
  let added = 0;
  try {
    for (const [n, f] of files.entries()) {
      const item = S.findById(id);
      if (!item || (item.photos?.length || 0) >= S.MAX_PHOTOS) break;
      // Primero se encuadra (4:5, como se ve en la tienda); después se achica y se sube.
      const framed = await frameImage(f, 'product', { n: n + 1, total: files.length });
      if (!framed || shopEdit?.id !== id) continue;
      shopEdit.busy = true;
      renderPhotos();
      const r = await P.uploadPhoto(id, framed, 'product');
      S.setItemPhotos(id, [...(S.findById(id)?.photos || []), r.id], 'Foto agregada');
      added++;
      shopEdit.busy = false;
      renderPhotos();
    }
    if (added) toast(added === 1 ? 'Foto guardada' : `${added} fotos guardadas`);
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    if (shopEdit?.id === id) { shopEdit.busy = false; renderPhotos(); }
  }
}
async function removePhoto(pid) {
  if (!shopEdit) return;
  if (!(await ask({ title: '¿Quitar esta foto?', message: 'Se borra de la tienda y no se puede deshacer.', confirm: 'Quitar', danger: true }))) return;
  const id = shopEdit.id;
  shopEdit.busy = true;
  renderPhotos();
  try {
    await P.deletePhoto(pid);
    S.setItemPhotos(id, (S.findById(id)?.photos || []).filter(x => x !== pid), 'Foto quitada');
    toast('Foto quitada');
  } catch (e) { toast(e.message, 'error'); }
  finally { if (shopEdit?.id === id) { shopEdit.busy = false; renderPhotos(); } }
}
function mainPhoto(pid) {
  const item = shopEdit && S.findById(shopEdit.id);
  if (!item?.photos?.includes(pid)) return;
  S.setItemPhotos(item.id, [pid, ...item.photos.filter(x => x !== pid)], 'Foto principal cambiada');
  renderPhotos();
}
function initShopEdit() {
  byId('ePhotos').addEventListener('click', e => {
    const del = e.target.closest('[data-photo-del]'), main = e.target.closest('[data-photo-main]');
    if (del) { removePhoto(del.dataset.photoDel); return; }
    if (main) { mainPhoto(main.dataset.photoMain); return; }
    if (e.target.closest('#ePhotoAdd')) byId('ePhotoFile').click();
  });
  byId('ePhotoFile').multiple = true;
  byId('ePhotoFile').addEventListener('change', e => {
    const item = shopEdit && S.findById(shopEdit.id), room = S.MAX_PHOTOS - (item?.photos?.length || 0);
    const files = [...(e.target.files || [])].slice(0, Math.max(0, room));
    e.target.value = '';
    addPhotos(files);
  });
  // Al publicar un producto por primera vez, se marca como "Nuevo ingreso" (se puede apagar).
  byId('eShopOn').addEventListener('change', e => {
    const item = shopEdit && S.findById(shopEdit.id);
    if (e.target.checked && item && !item.shop && !item.newUntil) { byId('eNew').checked = true; renderShopHints(); }
  });
  ['eDesc', 'eOffer', 'ePrice', 'ePriceArs', 'ePer'].forEach(id => byId(id).addEventListener('input', renderShopHints));
  byId('eNew').addEventListener('change', renderShopHints);
  byId('eCat').addEventListener('change', onCatChange);
  byId('eSub').addEventListener('change', onSubChange);
  byId('eCatEdit').onclick = () => openCategories({ parent: '' });
  byId('catAddForm').addEventListener('submit', addCategory);
  byId('catParent').addEventListener('change', () => renderCatParent());
  byId('catList').addEventListener('click', onCatListClick);
  byId('catList').addEventListener('submit', renameCategory);
  byId('catDialog').addEventListener('close', onCatDialogClose);
  byId('editDialog').addEventListener('close', () => { shopEdit = null; });
}

// =========================================================
// Mi tienda (plan Tienda, solo el dueño): cómo se ve la tienda online
// =========================================================
const THEME_ACCENT = { clasico: '#16171a', urbano: '#111111', boutique: '#8c4f5d', recreo: '#ff6b35', noche: '#c9a96e', natural: '#5b7553', deportivo: '#0d1117', mayorista: '#1d4ed8' };
const BENEFIT_HINTS = [['truck', 'Ej.: Envíos a todo el país'], ['box', 'Ej.: Venta por mayor y menor'], ['card', 'Ej.: Todos los medios de pago'], ['chat', 'Ej.: Atención por WhatsApp']];
const SOCIAL_BASE = { instagram: 'https://instagram.com/', tiktok: 'https://www.tiktok.com/@', facebook: 'https://facebook.com/' };
let msDirty = false, msBusy = false, msThemeValue = 'clasico';

function setMsDirty(on) {
  msDirty = on;
  byId('msDirty').textContent = on ? 'Tenés cambios sin guardar' : 'Sin cambios';
  byId('msDirty').classList.toggle('warn-text', on);
}
// "@usuario" o "instagram.com/usuario" → link completo.
function socialUrl(kind, v) {
  let s = txt(v);
  if (!s) return '';
  if (/^@?[\w.]{1,60}$/.test(s)) return SOCIAL_BASE[kind] + s.replace(/^@/, '');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s.replace(/^http:\/\//i, 'https://');
}
const shareStore = async (url, name) => {
  try { if (navigator.share) { await navigator.share({ title: name, text: `Mirá el catálogo de ${name}`, url }); return; } } catch { return; }
  window.open(`https://wa.me/?text=${encodeURIComponent(`Mirá el catálogo de ${name}: ${url}`)}`, '_blank', 'noopener');
};

function renderMsTop() {
  const acc = cloud.account() || {}, s = cloud.getSession() || {}, st = S.storeConfig();
  const n = state.items.filter(i => i.shop).length, name = s.business || s.fullName || s.username || 'Mi tienda';
  const notes = [];
  if (acc.store_paused) notes.push(`<div class="notice warn">${icon('alert')}<span>El administrador <b>pausó tu tienda</b>: por ahora no se ve. Escribile para reactivarla.</span></div>`);
  if (st.vacation?.on) notes.push(`<div class="notice info">${icon('clock')}<span>Modo vacaciones activado: la tienda se ve, pero no toma pedidos.</span></div>`);
  if (!n) notes.push(`<div class="notice info">${icon('info')}<span>Todavía no publicaste productos. En <a class="link" href="#/inventario">Inventario</a>, editá un producto y activá <b>Mostrar en la tienda</b>.</span></div>`);
  if (!acc.store_slug) {
    byId('msTop').innerHTML = `<div class="ms-top-row"><span class="card-icon">${icon('store')}</span><div class="grow"><strong>Tu tienda todavía no tiene dirección</strong><small class="muted">Pedile al administrador que te la active. Mientras, ya podés dejar todo configurado.</small></div>
      <a class="btn btn-wa btn-sm" href="${waLink(CONFIG.ADMIN_WHATSAPP, planMsg(s, 'Quiero activar la dirección de mi tienda online.'))}" target="_blank" rel="noopener noreferrer">${icon('whatsapp', 'sm')}Pedir dirección</a></div>${notes.join('')}`;
    return;
  }
  const url = storeLink(acc.store_slug);
  byId('msTop').innerHTML = `<div class="ms-top-row"><span class="card-icon">${icon('store')}</span><div class="grow"><strong>Tu tienda online</strong><a class="link mono small" href="${esc(url)}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\//, ''))}</a>
      <small class="muted">${fmt(n)} producto${n === 1 ? '' : 's'} publicado${n === 1 ? '' : 's'} · <a class="link" href="#/inventario?f=shop">ver en Inventario</a></small></div></div>
    <div class="ms-top-actions"><a class="btn btn-primary btn-sm" href="${esc(url)}" target="_blank" rel="noopener">${icon('external', 'sm')}Ver mi tienda</a>
      <button class="btn btn-ghost btn-sm" type="button" data-store-copy="${esc(url)}">${icon('file', 'sm')}Copiar link</button>
      <button class="btn btn-ghost btn-sm" type="button" id="msShare">${icon('send', 'sm')}Compartir</button>
      <button class="btn btn-ghost btn-sm" type="button" id="msQr">${icon('qr', 'sm')}Descargar QR</button></div>${notes.join('')}`;
  byId('msShare').onclick = () => shareStore(url, name);
  byId('msQr').onclick = () => downloadStoreQr(url, name, acc.store_slug);
}

// QR listo para imprimir (cartel del local, bolsas, tarjetas): PNG con el nombre del negocio abajo.
async function downloadStoreQr(url, name, slug) {
  try { await L.ensureLibs('qr'); } catch { toast('No se pudo cargar el generador de QR. Revisá la conexión.', 'error'); return; }
  const qr = window.qrcode(0, 'M');
  qr.addData(url); qr.make();
  const n = qr.getModuleCount(), cell = 14, margin = cell * 4, size = n * cell + margin * 2;
  const c = document.createElement('canvas');
  c.width = size; c.height = size + 130;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) x.fillRect(margin + k * cell, margin + r * cell, cell, cell);
  x.textAlign = 'center';
  x.font = 'bold 38px system-ui, sans-serif';
  x.fillText(name, size / 2, size + 30, size - 40);
  x.fillStyle = '#555'; x.font = '26px system-ui, sans-serif';
  x.fillText('Escaneá y mirá el catálogo', size / 2, size + 80, size - 40);
  c.toBlob(b => {
    if (!b) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = `qr-tienda-${slug}.png`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('QR descargado');
  }, 'image/png');
}

function renderMsThemes() {
  byId('msThemes').innerHTML = Object.entries(S.STORE_THEMES).map(([k, t]) => `<button type="button" class="ms-theme t-${k}" role="radio" aria-checked="${k === msThemeValue}" data-theme="${k}">
    <span class="ms-prev" aria-hidden="true"><i class="p-bar"></i><i class="p-head"><b></b><em></em></i><i class="p-hero"><u>${esc(t.sample)}</u></i><i class="p-grid"><b></b><b></b><b></b></i></span>
    <strong>${esc(t.name)}</strong><small>${esc(t.desc)}</small></button>`).join('');
  // "Probar": abre la tienda con el estilo elegido, sin guardarlo (solo lo ve quien abre ese link).
  const slug = cloud.account()?.store_slug, a = byId('msTry');
  a.hidden = !slug;
  if (slug) { const u = new URL(storeLink(slug)); u.searchParams.set('estilo', msThemeValue); a.href = u.href; }
  const ph = byId('msLogo').querySelector('.ms-phone');
  if (ph) ph.className = `ms-phone t-${msThemeValue}`;
}
function setAccent(v) {
  const inp = byId('msAccent');
  inp.dataset.custom = v ? '1' : '';
  inp.value = v || THEME_ACCENT[msThemeValue] || '#16171a';
  byId('msAccentTxt').textContent = v ? v.toUpperCase() : 'El del estilo';
  byId('msAccentReset').hidden = !v;
}
function renderMsBenefits(list) {
  const icons = Object.entries(S.BENEFIT_ICONS);
  byId('msBenefits').innerHTML = [0, 1, 2, 3].map(k => {
    const b = list?.[k], ic = b?.icon || BENEFIT_HINTS[k][0];
    return `<div class="ms-ben"><select class="input" data-ben-icon="${k}" aria-label="Ícono del beneficio ${k + 1}">${icons.map(([v, l]) => `<option value="${v}"${v === ic ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <input class="input" data-ben-text="${k}" maxlength="50" value="${esc(b?.text || '')}" placeholder="${esc(BENEFIT_HINTS[k][1])}" aria-label="Texto del beneficio ${k + 1}"></div>`;
  }).join('');
}

// ---------- Logo y portada: se guardan apenas se suben ----------
async function msPhotoUrls(ids) {
  try { return await P.photoUrls(ids); } catch { return {}; }
}
// Vista previa del encabezado de la tienda en un celular (tamaño real), con el estilo elegido.
const phoneHead = inner => `<div class="ms-phone t-${msThemeValue}" aria-hidden="true"><i class="ms-phone-bar"></i><div class="ms-phone-head">
    <span class="ms-ph-ic">${icon('grid', 'sm')}</span><span class="ms-ph-brand">${inner}</span><span class="ms-ph-ic">${icon('search', 'sm')}</span><span class="ms-ph-ic">${icon('store', 'sm')}</span></div></div>`;
async function renderMsLogo() {
  const st = S.storeConfig(), box = byId('msLogo');
  const name = cloud.getSession()?.business || cloud.getSession()?.fullName || 'Tu negocio';
  box.innerHTML = `${phoneHead(st.logo ? '<span class="muted small">Cargando…</span>' : `<b>${esc(name)}</b>`)}
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px"><button class="btn btn-ghost btn-sm${msBusy ? ' is-loading' : ''}" type="button" id="msLogoUp" ${msBusy ? 'disabled' : ''}>${icon('upload', 'sm')}${st.logo ? 'Cambiar logo' : 'Subir logo'}</button>${st.logo ? `<button class="btn btn-ghost btn-sm danger-text" type="button" id="msLogoDel">${icon('trash', 'sm')}Quitar</button>` : ''}</div>`;
  if (!st.logo) return;
  const urls = await msPhotoUrls([st.logo]);
  if (S.storeConfig().logo !== st.logo) return;
  box.querySelectorAll('.ms-ph-brand').forEach(el => { el.innerHTML = urls[st.logo] ? `<img src="${urls[st.logo]}" alt="Logo">` : '<span class="muted small">No se encontró el logo</span>'; });
}
async function renderMsHero() {
  const ids = S.storeConfig().hero || [];
  byId('msHero').innerHTML = ids.map((id, k) => `<div class="photo-tile ms-hero-tile" data-photo="${esc(id)}"><div class="photo-img"><div class="photo-missing">Cargando…</div></div>${k === 0 ? '<span class="photo-main">1.ª</span>' : ''}
    <div class="photo-btns"><button type="button" data-hero-del="${esc(id)}" title="Quitar" aria-label="Quitar foto ${k + 1}">${icon('trash')}</button>${k ? `<button type="button" data-hero-first="${esc(id)}" title="Poner primera" aria-label="Poner primera la foto ${k + 1}">${icon('star')}</button>` : ''}</div></div>`).join('')
    + (ids.length < 3 ? `<button type="button" class="photo-add ms-hero-tile${msBusy ? ' is-loading' : ''}" id="msHeroAdd" ${msBusy ? 'disabled' : ''}>${icon('image')}<span>${msBusy ? 'Subiendo…' : 'Agregar foto'}</span></button>` : '');
  if (!ids.length) return;
  const urls = await msPhotoUrls(ids);
  for (const id of ids) {
    const b = $(`#msHero [data-photo="${CSS.escape(id)}"] .photo-img`);
    if (b) b.innerHTML = urls[id] ? `<img src="${urls[id]}" alt="">` : '<div class="photo-missing">No se encontró</div>';
  }
}
async function msUpload(kind, files) {
  if (msBusy || !files.length) return;
  msBusy = true;
  kind === 'logo' ? renderMsLogo() : renderMsHero();
  try {
    if (kind === 'logo') {
      const old = S.storeConfig().logo;
      const r = await P.uploadPhoto('__logo', files[0], 'logo');
      S.saveStoreConfig({ logo: r.id });
      if (old) P.deletePhoto(old).catch(() => {});
      toast(r.width / r.height < 1.6 ? 'Logo guardado. Tip: uno más ancho que alto se ve más grande.' : 'Logo guardado');
    } else {
      let n = 0;
      const list = files.slice(0, 3 - (S.storeConfig().hero || []).length);
      for (const [k, f] of list.entries()) {
        if ((S.storeConfig().hero || []).length >= 3) break;
        // Se encuadra en 16:9: así se ve entera en el celular y en la computadora.
        const framed = await frameImage(f, 'hero', { n: k + 1, total: list.length });
        if (!framed) continue;
        const r = await P.uploadPhoto('__hero', framed, 'hero');
        S.saveStoreConfig({ hero: [...(S.storeConfig().hero || []), r.id] });
        n++;
        renderMsHero();
      }
      if (n) toast(n === 1 ? 'Foto de portada guardada' : `${n} fotos de portada guardadas`);
    }
    cloud.pushNow();
  } catch (e) { toast(e.message, 'error'); }
  finally { msBusy = false; renderMsLogo(); renderMsHero(); }
}
async function msRemove(kind, id) {
  if (!(await ask({ title: kind === 'logo' ? '¿Quitar el logo?' : '¿Quitar esta foto de portada?', message: kind === 'logo' ? 'La tienda va a mostrar el nombre del negocio.' : 'No se puede deshacer.', confirm: 'Quitar', danger: true }))) return;
  try {
    await P.deletePhoto(id);
    if (kind === 'logo') S.saveStoreConfig({ logo: null }); else S.saveStoreConfig({ hero: (S.storeConfig().hero || []).filter(x => x !== id) });
    cloud.pushNow();
    toast(kind === 'logo' ? 'Logo quitado' : 'Foto quitada');
  } catch (e) { toast(e.message, 'error'); }
  renderMsLogo(); renderMsHero();
}

function renderMyStore() {
  if (!shopOn()) return;
  const st = S.storeConfig();
  renderMsTop();
  msThemeValue = S.STORE_THEMES[st.theme] ? st.theme : 'clasico';
  renderMsThemes();
  setAccent(st.accent || '');
  byId('msHeroTitle').value = st.heroTitle || '';
  byId('msHeroText').value = st.heroText || '';
  const promo = String(st.promo || '').split('|');
  [0, 1, 2].forEach(k => { byId(`msPromo${k}`).value = promo[k] || ''; });
  byId('msPromoOn').checked = st.promoOn ?? !!st.promo;
  renderMsBenefits(st.benefits);
  byId('msWhatsapp').value = st.whatsapp || '';
  byId('msWaMessage').value = st.waMessage || '';
  byId('msProductMessage').value = st.productMessage || '';
  byId('msWaFloat').checked = st.waFloat !== false;
  for (const k of ['instagram', 'tiktok', 'facebook']) byId(`ms${k[0].toUpperCase()}${k.slice(1)}`).value = st[k] || '';
  byId('msAbout').value = st.about || '';
  byId('msHours').value = st.hours || '';
  byId('msAddress').value = st.address || '';
  byId('msTransfer').value = st.transferPct || '';
  byId('msVacOn').checked = !!st.vacation?.on;
  byId('msVacUntil').value = st.vacation?.until || '';
  byId('msVacMsg').value = st.vacation?.message || '';
  renderMsLogo();
  renderMsHero();
  setMsDirty(false);
}
function saveMyStore(e) {
  e.preventDefault();
  const pct = num(byId('msTransfer').value);
  if (pct < 0 || pct > 50) { toast('El descuento por transferencia tiene que ser de 0 a 50 %.', 'error'); byId('msTransfer').focus(); return; }
  const wa = byId('msWhatsapp').value.replace(/\D/g, '');
  if (wa && wa.length < 8) { toast('Revisá el número de WhatsApp: tiene que tener el código de área.', 'error'); byId('msWhatsapp').focus(); return; }
  const socials = {};
  for (const k of ['instagram', 'tiktok', 'facebook']) {
    const el = byId(`ms${k[0].toUpperCase()}${k.slice(1)}`), url = socialUrl(k, el.value);
    if (el.value.trim() && !/^https:\/\/[^\s<>"']+\.[^\s<>"']+$/i.test(url)) { toast(`Revisá el link de ${k[0].toUpperCase()}${k.slice(1)}.`, 'error'); el.focus(); return; }
    socials[k] = url;
  }
  const accent = byId('msAccent').dataset.custom ? byId('msAccent').value : '';
  S.saveStoreConfig({
    theme: msThemeValue, accent,
    heroTitle: byId('msHeroTitle').value, heroText: byId('msHeroText').value,
    promoOn: byId('msPromoOn').checked, promo: [0, 1, 2].map(k => byId(`msPromo${k}`).value),
    benefits: [0, 1, 2, 3].map(k => ({ icon: $(`[data-ben-icon="${k}"]`).value, text: $(`[data-ben-text="${k}"]`).value })),
    whatsapp: byId('msWhatsapp').value, waMessage: byId('msWaMessage').value, productMessage: byId('msProductMessage').value, waFloat: byId('msWaFloat').checked,
    ...socials,
    about: byId('msAbout').value, hours: byId('msHours').value, address: byId('msAddress').value,
    transferPct: pct,
    vacation: { on: byId('msVacOn').checked, until: byId('msVacUntil').value, message: byId('msVacMsg').value },
  });
  cloud.pushNow();
  renderMyStore();
  toast('Tienda guardada. Los cambios se ven en tu tienda en unos segundos.');
  flashDone(byId('msSave'));
}
function initMyStore() {
  const form = byId('msForm');
  form.addEventListener('submit', saveMyStore);
  form.addEventListener('input', e => { if (!e.target.matches('input[type="file"]')) setMsDirty(true); });
  form.addEventListener('change', e => { if (!e.target.matches('input[type="file"]')) setMsDirty(true); });
  byId('msThemes').addEventListener('click', e => {
    const b = e.target.closest('[data-theme]');
    if (!b) return;
    msThemeValue = b.dataset.theme;
    renderMsThemes();
    if (!byId('msAccent').dataset.custom) setAccent('');
    setMsDirty(true);
  });
  byId('msAccent').addEventListener('input', e => setAccent(e.target.value));
  byId('msAccentReset').onclick = () => { setAccent(''); setMsDirty(true); };
  byId('msLogo').addEventListener('click', e => {
    if (e.target.closest('#msLogoUp')) byId('msLogoFile').click();
    if (e.target.closest('#msLogoDel')) msRemove('logo', S.storeConfig().logo);
  });
  byId('msLogoFile').addEventListener('change', e => { const f = [...(e.target.files || [])]; e.target.value = ''; msUpload('logo', f); });
  byId('msHero').addEventListener('click', e => {
    const del = e.target.closest('[data-hero-del]'), first = e.target.closest('[data-hero-first]');
    if (del) { msRemove('hero', del.dataset.heroDel); return; }
    if (first) { const h = S.storeConfig().hero || []; S.saveStoreConfig({ hero: [first.dataset.heroFirst, ...h.filter(x => x !== first.dataset.heroFirst)] }); cloud.pushNow(); renderMsHero(); return; }
    if (e.target.closest('#msHeroAdd')) byId('msHeroFile').click();
  });
  byId('msHeroFile').addEventListener('change', e => { const f = [...(e.target.files || [])]; e.target.value = ''; msUpload('hero', f); });
  addEventListener('beforeunload', e => { if (msDirty && currentView === 'tienda') { e.preventDefault(); e.returnValue = ''; } });
}

// =========================================================
// Pedidos de la tienda y estadísticas (plan Tienda, solo el dueño)
// Los pedidos llegan desde la tienda online (sv_order_add) y nunca tocan el stock solos:
// "Hacer la venta" abre el remito con todo cargado y descuenta al guardar o enviar.
// =========================================================
const od = { list: null, filter: 'new', days: 30, stats: null, err: '', loading: false };
const ORDER_STATUS = { new: ['Pendiente', 'badge-warn'], done: ['Vendido', 'badge-success'], cancelled: ['Cancelado', ''] };
const odToken = () => cloud.getSession()?.token;

// Aviso en el menú: cantidad de pedidos pendientes (viene con cada sincronización, cada minuto).
let lastOrdersNew = null;
function renderOrdersBadge() {
  const n = shopOn() ? Number(cloud.account()?.orders_new) || 0 : 0;
  for (const id of ['navOrders', 'sheetOrders']) { byId(id).hidden = !n; byId(id).textContent = n > 99 ? '99+' : n; }
  byId('moreOrders').hidden = !n;
  if (lastOrdersNew !== null && n > lastOrdersNew) {
    const k = n - lastOrdersNew;
    toast(k === 1 ? 'Llegó un pedido nuevo de tu tienda' : `Llegaron ${k} pedidos nuevos de tu tienda`, { actionLabel: 'Ver', duration: 8000, action: () => { location.hash = '#/pedidos'; } });
    if (currentView === 'pedidos') renderOrdersView(true);
  }
  lastOrdersNew = n;
}

async function renderOrdersView(force = false) {
  if (!shopOn()) return;
  segmented(byId('odRange'), String(od.days));
  segmented(byId('odFilter'), od.filter);
  if (od.list) { renderOrderList(); renderStoreStats(); }
  if (od.loading || (!force && od.list && Date.now() - od.at < 20000)) return;
  od.loading = true;
  if (!od.list) { byId('odList').innerHTML = '<p class="muted small">Cargando pedidos…</p>'; byId('odChart').innerHTML = ''; }
  try {
    const [o, st] = await Promise.all([
      cloud.rpc('sv_orders_list', { p_token: odToken() }),
      cloud.rpc('sv_store_stats_get', { p_token: odToken(), p_days: od.days }),
    ]);
    od.list = o.orders || []; od.stats = st; od.err = ''; od.at = Date.now();
    cloud.applyAccount(o.account);
  } catch (e) {
    od.err = e.code === 'schema_missing' ? 'Falta actualizar la base de datos: corré supabase/schema.sql en Supabase.' : e.message;
  } finally { od.loading = false; }
  renderOrderList(); renderStoreStats();
}

const orderTotal = o => Object.entries(o.totals || {}).map(([c, n]) => moneyIn(n, c)).join(' + ');
const orderItem = l => S.findById(l.id) || S.findByCode(l.sku);
const qtyWords = l => `${fmt(l.qty)} ${l.mode === 'dozen' ? (l.qty === 1 ? 'docena' : 'docenas') : l.qty === 1 ? 'unidad' : 'unidades'}`;
function renderOrderList() {
  const box = byId('odList');
  if (od.err && !od.list) { box.innerHTML = `<div class="notice warn">${icon('alert')}<span>${esc(od.err)}</span></div>`; return; }
  const all = od.list || [], list = od.filter === 'all' ? all : all.filter(o => o.status === od.filter);
  const counts = { new: 0, done: 0, cancelled: 0 };
  for (const o of all) counts[o.status]++;
  byId('odFilter').querySelectorAll('[data-v]').forEach(b => {
    const n = b.dataset.v === 'all' ? all.length : counts[b.dataset.v];
    b.innerHTML = `${{ new: 'Pendientes', done: 'Vendidos', cancelled: 'Cancelados', all: 'Todos' }[b.dataset.v]}${n ? ` <span class="od-n">${fmt(n)}</span>` : ''}`;
  });
  if (!list.length) {
    box.innerHTML = od.filter === 'new'
      ? emptyState('send', 'No hay pedidos pendientes', 'Cuando alguien arme un pedido en tu tienda y lo mande por WhatsApp, también aparece acá.')
      : emptyState('send', 'Nada por acá', 'No hay pedidos con este filtro.');
    return;
  }
  box.innerHTML = list.map(o => {
    const [label, cls] = ORDER_STATUS[o.status] || ORDER_STATUS.new;
    const rem = o.remito_id && state.extra.remitos.find(r => r.id === o.remito_id);
    const lines = o.lines.map(l => {
      const it = orderItem(l), short = o.status === 'new' && (!it || it.units < l.units);
      return `<li class="${short ? 'is-short' : ''}"><span class="od-qty">${esc(qtyWords(l))}</span><span class="grow"><b>${esc(it ? productName(it) || it.sku : l.title || l.sku)}</b><small class="muted"> · ${esc(l.sku)}</small>
        ${short ? `<small class="od-warn">${icon('alert', 'sm')}${it ? `Hay ${esc(stockWords(it, it.units))}` : 'Ya no está en el inventario'}</small>` : ''}</span>${l.amount ? `<span class="od-amt">${moneyIn(l.amount, l.cur)}</span>` : ''}</li>`;
    }).join('');
    const total = orderTotal(o);
    return `<article class="od-card is-${o.status}" data-order="${esc(o.id)}">
      <header><strong>N.º ${fmt(o.number)}</strong><span class="grow">${esc(o.name || 'Sin nombre')}</span><span class="badge ${cls}">${label}</span></header>
      <p class="od-when muted small">${esc(relTime(o.created_at))} · ${new Date(o.created_at).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
      <ul class="od-lines">${lines}</ul>
      ${total ? `<p class="od-total">Total estimado <b>${total}</b></p>` : ''}
      ${o.note ? `<p class="od-note">${icon('info', 'sm')}<span>${esc(o.note)}</span></p>` : ''}
      <div class="od-actions">${o.status === 'new'
        ? `<button class="btn btn-primary btn-sm" type="button" data-od="sale">${icon('cash', 'sm')}Hacer la venta</button><button class="btn btn-ghost btn-sm" type="button" data-od="cancel">${icon('x', 'sm')}Cancelar</button>`
        : `${rem ? `<button class="btn btn-ghost btn-sm" type="button" data-open-remito="${esc(rem.id)}">${icon('file', 'sm')}${esc(S.remitoCode(rem))}</button>` : ''}<button class="btn btn-ghost btn-sm" type="button" data-od="reopen">${icon('undo', 'sm')}Volver a pendiente</button>`}</div>
    </article>`;
  }).join('');
}

async function setOrderStatus(id, status, remitoId = null, quiet = false) {
  try {
    const r = await cloud.rpc('sv_order_set', { p_token: odToken(), p_id: id, p_status: status, p_remito: remitoId });
    const o = od.list?.find(x => x.id === id);
    if (o) Object.assign(o, { status, remito_id: status === 'done' ? remitoId || o.remito_id : status === 'new' ? null : o.remito_id });
    cloud.applyAccount(r.account);
    if (currentView === 'pedidos') renderOrderList();
    if (!quiet) toast(status === 'cancelled' ? 'Pedido cancelado' : status === 'new' ? 'El pedido volvió a pendientes' : 'Pedido marcado como vendido');
  } catch (e) { toast(`No se pudo actualizar el pedido: ${e.message}`, 'error'); }
}

// Abre el remito/venta con el pedido cargado: cliente, productos, cantidades y el precio que mostró la tienda.
async function orderToSale(o) {
  const rows = o.lines.map(l => ({ l, it: orderItem(l) }));
  const gone = rows.filter(r => !r.it), short = rows.filter(r => r.it && r.it.units < r.l.units);
  if (gone.length === rows.length) { toast('Ningún producto del pedido está en el inventario.', 'error'); return; }
  if (gone.length || short.length) {
    const names = [...gone.map(r => `${r.l.sku} (ya no está)`), ...short.map(r => `${r.it.sku} (hay ${stockWords(r.it, r.it.units)})`)].join(', ');
    const ok = await ask({ title: 'No alcanza para todo el pedido', message: `${names}.\nPodés vender lo que hay (esos productos van con lo que queda en stock) o cargar stock primero.`, confirm: 'Vender lo que hay' });
    if (!ok) return;
  }
  const cur = saleCur('venta');
  const moves = rows.filter(r => r.it).map(({ l, it }) => {
    const units = Math.min(l.units, Math.max(0, it.units));
    const sp = salePrice(it, 'venta'), per = sp?.per || newPricePer(it);
    let price = l.price && l.cur === cur ? l.price : null;
    if (price && l.per && l.per !== per) price = l.per === 'dozen' ? price / 12 : price * 12;
    return { sku: it.sku, units, ...(price ? { price: round2(price) } : {}) };
  }).filter(m => m.units > 0);
  if (!moves.length) { toast('No hay stock de ninguno de los productos del pedido.', 'error'); return; }
  openRemito({ kind: 'salida', moves, contactName: o.name, priced: true, order: { id: o.id, number: o.number } });
  byId('rmNote').value = `Pedido N.º ${o.number} de la tienda${o.note ? ` · ${o.note}` : ''}`;
}

function onOrdersClick(e) {
  const rv = e.target.closest('[data-open-remito]');
  if (rv) { openRemitoView(rv.dataset.openRemito); return; }
  const b = e.target.closest('[data-od]'), card = e.target.closest('[data-order]');
  if (!b || !card) return;
  const o = od.list?.find(x => x.id === card.dataset.order);
  if (!o) return;
  if (b.dataset.od === 'sale') orderToSale(o);
  else if (b.dataset.od === 'cancel') ask({ title: `¿Cancelar el pedido N.º ${o.number}?`, message: 'No se toca el stock. Lo podés volver a pendientes después.', confirm: 'Cancelar pedido', cancel: 'Volver', danger: true }).then(ok => ok && setOrderStatus(o.id, 'cancelled'));
  else if (b.dataset.od === 'reopen') setOrderStatus(o.id, 'new');
}

// ---------- Estadísticas ----------
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function statsSeries() {
  const rows = new Map((od.stats?.days || []).map(r => [r.day, r]));
  const from = od.stats?.from ? new Date(`${od.stats.from}T12:00:00`) : new Date(Date.now() - (od.days - 1) * 864e5);
  const days = [];
  for (let k = 0; k < od.days; k++) {
    const d = new Date(from); d.setDate(from.getDate() + k);
    const r = rows.get(dayKey(d)) || {};
    days.push({ d, visits: r.visits || 0, views: r.views || 0, wa: r.wa || 0, orders: r.orders || 0, items: r.items || {} });
  }
  // 90 días: por semana, así cada barra se puede tocar en el celular.
  if (od.days <= 30) return { unit: 'día', bars: days.map(x => ({ ...x, label: x.d.toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'numeric' }), short: String(x.d.getDate()) })), days };
  const bars = [];
  for (let k = 0; k < days.length; k += 7) {
    const w = days.slice(k, k + 7);
    bars.push({ d: w[0].d, visits: w.reduce((s, x) => s + x.visits, 0), label: `Semana del ${w[0].d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}`, short: w[0].d.toLocaleDateString('es-AR', { day: 'numeric', month: 'numeric' }) });
  }
  return { unit: 'semana', bars, days };
}
const niceMax = n => { if (n <= 5) return 5; const p = 10 ** Math.floor(Math.log10(n)), f = n / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
function renderStoreStats() {
  if (!od.stats) { byId('odKpis').innerHTML = ''; return; }
  const { unit, bars, days } = statsSeries();
  const sum = k => days.reduce((s, x) => s + x[k], 0);
  const visits = sum('visits'), views = sum('views'), wa = sum('wa'), orders = sum('orders');
  const pct = (a, b) => (b ? `${fmt((a / b) * 100, 1)} % de las visitas` : '—');
  const kpi = (label, v, foot) => `<div class="kpi"><div class="kpi-top"><span class="kpi-label">${label}</span></div><div class="kpi-value">${fmt(v)}</div><div class="kpi-foot">${foot}</div></div>`;
  byId('odKpis').innerHTML = kpi('Visitas', visits, `${fmt(visits / od.days, 1)} por día`) + kpi('Productos vistos', views, visits ? `${fmt(views / visits, 1)} por visita` : '—')
    + kpi('Consultas por WhatsApp', wa, pct(wa, visits)) + kpi('Pedidos', orders, pct(orders, visits));
  byId('odChartSub').textContent = `Por ${unit} · últimos ${od.days} días`;
  // Columnas: una sola serie (visitas). Tocá o pasá el mouse para ver el número; la tabla tiene todo.
  const max = niceMax(Math.max(1, ...bars.map(b => b.visits))), top = bars.reduce((a, b) => (b.visits > a.visits ? b : a), bars[0]);
  const every = Math.ceil(bars.length / 8);
  byId('odChart').innerHTML = `<div class="odc" role="img" aria-label="Visitas por ${unit}: ${fmt(visits)} en total, máximo ${fmt(top.visits)} (${esc(top.label)})">
      <div class="odc-y" aria-hidden="true"><span>${fmt(max)}</span><span>${fmt(max / 2)}</span><span>0</span></div>
      <div class="odc-plot"><i class="odc-grid" style="bottom:50%"></i><i class="odc-grid" style="bottom:100%"></i>
        <div class="odc-bars" style="--n:${bars.length}">${bars.map((b, k) => `<button type="button" class="odc-col" data-k="${k}" aria-label="${esc(b.label)}: ${fmt(b.visits)} visitas">
          <i class="odc-bar" style="height:${(b.visits / max) * 100}%"></i>${b === top && b.visits ? `<b class="odc-top" style="bottom:${(b.visits / max) * 100}%">${fmt(b.visits)}</b>` : ''}</button>`).join('')}</div>
        <div class="odc-tip" hidden></div>
      </div>
      <div class="odc-x" aria-hidden="true" style="--n:${bars.length}">${bars.map((b, k) => `<span>${k % every === 0 ? esc(b.short) : ''}</span>`).join('')}</div>
    </div>`;
  const tip = byId('odChart').querySelector('.odc-tip');
  const show = col => {
    const b = bars[Number(col.dataset.k)];
    tip.replaceChildren(Object.assign(document.createElement('b'), { textContent: `${fmt(b.visits)} visita${b.visits === 1 ? '' : 's'}` }), Object.assign(document.createElement('span'), { textContent: b.label }));
    tip.hidden = false;
    const pr = col.parentElement.getBoundingClientRect(), cr = col.getBoundingClientRect();
    tip.style.left = `${Math.min(Math.max(cr.left - pr.left + cr.width / 2, 60), pr.width - 60)}px`;
  };
  byId('odChart').querySelectorAll('.odc-col').forEach(c => {
    c.addEventListener('pointerenter', () => show(c));
    c.addEventListener('focus', () => show(c));
    c.addEventListener('click', () => show(c));
  });
  byId('odChart').querySelector('.odc-plot').addEventListener('pointerleave', () => { tip.hidden = true; });
  byId('odTable').innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>${unit === 'día' ? 'Día' : 'Semana'}</th><th class="num">Visitas</th></tr></thead><tbody>${[...bars].reverse().map(b => `<tr><td>${esc(b.label)}</td><td class="num">${fmt(b.visits)}</td></tr>`).join('')}</tbody></table></div>`;
  // Productos más vistos en el período.
  const seenBy = {};
  for (const x of days) for (const [id, n] of Object.entries(x.items)) seenBy[id] = (seenBy[id] || 0) + n;
  const topItems = Object.entries(seenBy).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const tmax = topItems[0]?.[1] || 1;
  byId('odTop').innerHTML = topItems.length ? `<ol class="od-top">${topItems.map(([id, n]) => {
    const it = S.findById(id);
    return `<li><span class="grow"><b>${esc(it ? productName(it) || it.sku : 'Producto borrado')}</b>${it ? `<small class="muted"> · ${esc(it.sku)}</small>` : ''}<i class="od-meter"><i style="width:${(n / tmax) * 100}%"></i></i></span><span class="od-amt">${fmt(n)}</span></li>`;
  }).join('')}</ol>` : '<p class="muted small">Todavía no hay datos. Compartí el link de tu tienda para empezar a recibir visitas.</p>';
}

function initOrders() {
  onSegment(byId('odRange'), v => { od.days = Number(v) || 30; renderOrdersView(true); });
  onSegment(byId('odFilter'), v => { od.filter = v; segmented(byId('odFilter'), v); renderOrderList(); });
  byId('odReload').onclick = () => renderOrdersView(true);
  byId('odList').addEventListener('click', onOrdersClick);
  renderOrdersBadge();
}

// =========================================================
// Datos del comprobante (Cuenta): encabezado y pie del PDF de ventas y remitos
// =========================================================
let docLogoTmp; // undefined = sin cambios · null = quitar · 'data:…' = logo nuevo
const docForm = () => ({ name: byId('docName').value, taxId: byId('docTax').value, address: byId('docAddress').value, phone: byId('docPhone').value,
  whatsapp: byId('docWa').value, instagram: byId('docIg').value, tiktok: byId('docTt').value,
  email: byId('docEmail').value, footer: byId('docFooter').value, signature: byId('docSign').checked, legal: byId('docLegal').checked,
  logo: docLogoTmp === undefined ? S.docSettings().logo : docLogoTmp });
function renderDocSettings() {
  const d = S.docSettings();
  byId('docName').value = d.name || cloud.getSession()?.business || '';
  byId('docTax').value = d.taxId || '';
  byId('docAddress').value = d.address || '';
  byId('docPhone').value = d.phone || '';
  byId('docEmail').value = d.email || '';
  // Si nunca se guardaron, WhatsApp y redes arrancan con los de Mi tienda.
  const st = S.storeConfig(), fresh = k => !(k in d);
  byId('docWa').value = fresh('whatsapp') ? (st.whatsapp || '') : d.whatsapp || '';
  byId('docIg').value = fresh('instagram') ? S.socialHandle(st.instagram) : d.instagram || '';
  byId('docTt').value = fresh('tiktok') ? S.socialHandle(st.tiktok) : d.tiktok || '';
  byId('docLegal').checked = !!d.legal;
  byId('docFooter').value = d.footer || '';
  byId('docSign').checked = d.signature !== false;
  docLogoTmp = undefined;
  renderDocLogo();
}
function renderDocLogo() {
  const src = docLogoTmp === undefined ? S.docSettings().logo : docLogoTmp, store = shopOn() && S.storeConfig().logo;
  byId('docLogo').innerHTML = `<span class="label">Logo <small class="muted">· opcional · horizontal, PNG con fondo transparente o JPG con fondo blanco</small></span>
    <div class="doc-logo-prev">${src ? `<img src="${src}" alt="Logo del comprobante">` : '<span class="muted small">Sin logo: arriba se ve solo el nombre</span>'}</div>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn btn-ghost btn-sm" type="button" id="docLogoUp">${icon('upload', 'sm')}${src ? 'Cambiar logo' : 'Subir logo'}</button>
      ${store && !src ? `<button class="btn btn-ghost btn-sm" type="button" id="docLogoStore">${icon('store', 'sm')}Usar el de mi tienda</button>` : ''}
      ${src ? `<button class="btn btn-ghost btn-sm danger-text" type="button" id="docLogoDel">${icon('trash', 'sm')}Quitar</button>` : ''}</div>`;
}
// El logo se guarda chico (máx. 600 × 200 px) dentro de los datos de la cuenta: PNG si tiene transparencia, si no JPG.
async function logoDataUrl(source) {
  const img = await P.loadImage(source);
  const k = Math.min(1, 600 / img.width, 200 / img.height), w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, w, h);
  img.close?.();
  let url = c.toDataURL('image/png');
  if (url.length > 80000) {
    const j = document.createElement('canvas');
    j.width = w; j.height = h;
    const y = j.getContext('2d');
    y.fillStyle = '#fff'; y.fillRect(0, 0, w, h); y.drawImage(c, 0, 0);
    url = j.toDataURL('image/jpeg', 0.85);
  }
  if (url.length > 88000) throw new Error('El logo es muy pesado. Probá con uno más simple o más chico.');
  return url;
}
async function docLogoFrom(source) {
  try { docLogoTmp = await logoDataUrl(source); renderDocLogo(); toast('Logo listo: tocá Guardar para usarlo en los comprobantes.', 'info'); }
  catch (e) { toast(e.message || 'No se pudo leer la imagen.', 'error'); }
}
async function saveDocSettings(e) {
  e.preventDefault();
  const f = docForm(), s = cloud.getSession();
  S.saveDocSettings(f);
  docLogoTmp = undefined;
  // El nombre también es el de la cuenta: se ve en la tienda online y en la app de los empleados.
  const name = txt(f.name);
  if (s?.token && cloud.isOwner() && name && name !== s.business) {
    try { await cloud.setBusiness(name); }
    catch (er) { toast(`Los comprobantes ya usan el nombre nuevo, pero no se pudo cambiar en la nube (${er.message}).`, 'warn'); }
  }
  cloud.pushNow();
  renderDocSettings();
  toast('Datos del comprobante guardados');
  flashDone(byId('docSave'));
}
// PDF de ejemplo con lo que está escrito (aunque todavía no se haya guardado).
async function previewDocPdf() {
  const w = window.open('', '_blank');
  const last = state.extra.remitos.find(r => !r.voided && r.kind !== 'entrada');
  const sample = last || { id: 'ejemplo', number: (state.extra.remitoSeq || 0) + 1, kind: 'salida', at: new Date().toISOString(), priced: S.pricesOn(), currency: saleCur('venta'),
    contact: { name: 'Cliente de ejemplo', phone: '11 2345 6789' }, payment: '', discount: 0, subtotal: 24000, total: 24000, note: 'Ejemplo: así se ve tu comprobante',
    lines: [{ sku: 'REM001', name: 'Remera oversize', qty: 2, unit: 'unidades', units: 2, price: 12000, per: 'unit', amount: 24000 }] };
  try {
    const blob = await buildRemitoPDF(sample, { ...remitoOpts(), doc: { ...docForm(), name: txt(byId('docName').value) } });
    const url = URL.createObjectURL(blob);
    if (w && !w.closed) w.location.href = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (er) { w?.close(); toast(er.message || 'No se pudo generar el PDF.', 'error'); }
}
function initDocSettings() {
  byId('docForm').addEventListener('submit', saveDocSettings);
  byId('docPreview').onclick = previewDocPdf;
  byId('docLogo').addEventListener('click', async e => {
    if (e.target.closest('#docLogoUp')) byId('docLogoFile').click();
    if (e.target.closest('#docLogoDel')) { docLogoTmp = null; renderDocLogo(); }
    if (e.target.closest('#docLogoStore')) {
      const id = S.storeConfig().logo, urls = await P.photoUrls([id]).catch(() => ({}));
      if (!urls[id]) { toast('No se pudo cargar el logo de la tienda.', 'error'); return; }
      const blob = await (await fetch(urls[id])).blob();
      docLogoFrom(new File([blob], 'logo.webp', { type: blob.type }));
    }
  });
  byId('docLogoFile').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) docLogoFrom(f); });
}

// Acciones masivas
const BULK_FIELDS = { brand: 'Marca', type: 'Prenda / tipo', stockType: 'Tipo de stock', minStock: 'Stock mínimo', unitName: 'Unidad de stock', displayUnit: 'Se vende por docena o por unidad' };
function openBulkEdit() {
  byId('bulkSub').textContent = `${inv.selected.size} productos seleccionados`;
  const fields = { ...BULK_FIELDS, ...(S.pricesOn() && canManage() ? { price: 'Precio de venta', cost: 'Precio de costo', pricePer: 'Precio por unidad o por docena' } : {}), ...(shopOn() ? { shop: 'Mostrar en la tienda', cat: 'Categoría de la tienda' } : {}) };
  const cur = byId('bulkField').value;
  byId('bulkField').innerHTML = Object.entries(fields).map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
  if (fields[cur]) byId('bulkField').value = cur;
  renderBulkValue();
  byId('bulkDialog').showModal();
}
function renderBulkValue() {
  const f = byId('bulkField').value;
  const opts = f === 'stockType' ? 'stockTypes' : f === 'unitName' ? 'stockUnits' : null;
  if (f === 'price' || f === 'cost') {
    byId('bulkValueWrap').innerHTML = `<label for="bulkValue">Nuevo ${f === 'price' ? 'precio de venta' : 'precio de costo'}</label><input id="bulkValue" class="input money" inputmode="decimal" placeholder="Vacío = quitar el precio"><p class="hint">Se aplica por unidad o por docena según cómo esté cargado cada producto.</p>`;
    return;
  }
  if (f === 'displayUnit') {
    byId('bulkValueWrap').innerHTML = `<label for="bulkValue">Se carga y se vende</label><select id="bulkValue" class="input"><option value="dozen">Por docena (cada lectura descuenta 12)</option><option value="unit">Por unidad (cada lectura descuenta 1)</option></select><p class="hint">No cambia el stock: 192 unidades siguen siendo 192 (= 16 docenas). Solo aplica a productos que se controlan en unidades.</p>`;
    return;
  }
  if (f === 'shop') {
    byId('bulkValueWrap').innerHTML = `<label for="bulkValue">En la tienda</label><select id="bulkValue" class="input"><option value="1">Mostrar</option><option value="0">Ocultar</option></select><p class="hint">No cambia las fotos ni los demás datos de la tienda.</p>`;
    return;
  }
  if (f === 'cat') {
    const opts = S.categories().map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>${S.subcategories(c.id).map(x => `<option value="${esc(x.id)}">${esc(c.name)} › ${esc(x.name)}</option>`).join('')}`).join('');
    byId('bulkValueWrap').innerHTML = `<label for="bulkValue">Categoría</label><select id="bulkValue" class="input"><option value="">Sin categoría</option>${opts}</select>${opts ? '' : '<p class="hint">Todavía no hay categorías: creálas desde Editar producto → Tienda.</p>'}`;
    return;
  }
  if (f === 'pricePer') {
    byId('bulkValueWrap').innerHTML = `<label for="bulkValue">Los precios son</label><select id="bulkValue" class="input"><option value="unit">Por unidad</option><option value="dozen">Por docena</option></select><p class="hint">Solo cambia cómo se interpreta el precio (no lo convierte). Los productos que no se controlan en unidades quedan por unidad.</p>`;
    return;
  }
  byId('bulkValueWrap').innerHTML = `<label for="bulkValue">Nuevo valor</label>${opts ? `<select id="bulkValue" class="input" data-options="${opts}"></select>` : `<input id="bulkValue" class="input" ${f === 'minStock' ? 'type="number" min="0" step="any"' : ''}>`}`
    + (f === 'unitName' ? '<p class="hint">Cambia solo la unidad, no convierte las cantidades.</p>' : '');
  if (opts) fillSelects(byId('bulkValueWrap'));
}
function applyBulk(e) {
  e.preventDefault();
  const field = byId('bulkField').value;
  let value = byId('bulkValue').value;
  if (field === 'price' || field === 'cost') {
    if (txt(value) && parseMoney(value) == null) { toast('Escribí solo el número, por ejemplo 12500 o 12.500.', 'error'); return; }
    value = parseMoney(value);
  }
  const n = S.bulkSet([...inv.selected], field, value);
  byId('bulkDialog').close();
  toast(`${n} productos actualizados`, { action: () => S.undo() });
}
async function bulkDelete() {
  if (!ownerOnly('eliminar productos')) return;
  const n = inv.selected.size;
  if (!(await ask({ title: `¿Eliminar ${n} productos?`, message: 'Podés deshacerlo enseguida con el botón Deshacer.', confirm: 'Eliminar', danger: true }))) return;
  S.deleteItems([...inv.selected]);
  inv.selected.clear();
  toast(`${n} productos eliminados`, { action: () => S.undo() });
}

// =========================================================
// Importar costos (archivo de tandas o Excel) y relacionarlos con el inventario
// =========================================================
let costImp = null;
const COST_MODES = { last: 'El de la tanda más nueva', avg: 'El promedio de las tandas (según docenas)' };

function openCostImport() {
  if (!ownerOnly('cargar costos')) return;
  if (!S.pricesOn()) { toast('Primero activá Precios y ventas en Cuenta y nube.', 'warn'); return; }
  costImp = null;
  renderCostImport();
  byId('costDialog').showModal();
}
async function loadCostFile(file) {
  try {
    const r = await IO.readCostFile(file);
    if (!r.entries.some(e => e.cost > 0)) { toast('No encontré costos en ese archivo. Tiene que tener una columna CÓDIGO y otra COSTO.', 'error'); return; }
    costImp = { name: file.name, ...r, per: r.per || 'dozen', mode: 'last', choice: new Map() };
    renderCostImport();
  } catch (err) { toast(`No se pudo leer el archivo: ${err.message}`, 'error'); }
}
// Agrupa el archivo por código, elige el costo y busca el producto: primero el código exacto, después uno casi igual.
function costPlan() {
  const groups = new Map();
  for (const e of costImp.entries) { if (!groups.has(e.code)) groups.set(e.code, []); groups.get(e.code).push(e); }
  const list = [...groups].map(([code, es]) => {
    const priced = es.filter(e => e.cost > 0).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const doz = priced.reduce((t, e) => t + e.dozens, 0);
    const cost = !priced.length ? null : costImp.mode === 'avg'
      ? round2(doz > 0 ? priced.reduce((t, e) => t + e.cost * e.dozens, 0) / doz : priced.reduce((t, e) => t + e.cost, 0) / priced.length)
      : round2(priced[0].cost);
    return { code, es, priced, cost, info: priced[0] || es[0] };
  });
  const taken = new Set(), rows = [], missing = [], noCost = list.filter(g => !g.cost), repeated = [];
  for (const g of list) {
    if (!g.cost) continue;
    const it = S.findByCode(g.code);
    if (!it) continue;
    if (taken.has(it.id)) { repeated.push(g); continue; }
    taken.add(it.id); g.item = it; g.exact = true;
  }
  // Parecidos: si dos códigos del archivo apuntan al mismo producto, gana el más parecido (YT-4012 antes que 4012).
  const cands = list.filter(g => g.cost && !g.item && !repeated.includes(g))
    .flatMap(g => S.similarCodes(g.code, 5).filter(x => x.strong).map(x => ({ g, ...x })))
    .sort((a, b) => a.score - b.score);
  for (const c of cands) {
    if (c.g.item || taken.has(c.item.id)) continue;
    taken.add(c.item.id); Object.assign(c.g, { item: c.item, reason: c.reason, score: c.score });
  }
  missing.push(...list.filter(g => g.cost && !g.item && !repeated.includes(g)));
  for (const g of list) {
    if (!g.item) continue;
    const t = S.costFor(g.item, g.cost, costImp.per);
    g.target = t;
    g.unchanged = g.item.cost === t.cost && S.pricePerOf(g.item) === t.per;
    // Los parecidos solo se marcan solos si es el mismo código con otro formato (GT-8008 / GT8008).
    g.on = costImp.choice.has(g.code) ? costImp.choice.get(g.code) : g.exact || g.score === 0;
    if (!g.unchanged) rows.push(g);
  }
  rows.sort((a, b) => Number(!!a.exact) - Number(!!b.exact) || a.code.localeCompare(b.code, 'es', { numeric: true }));
  return { rows, missing, noCost, repeated, unchanged: list.filter(g => g.unchanged) };
}
function renderCostImport() {
  const body = byId('costBody'), save = byId('costSave');
  if (!costImp) {
    body.innerHTML = `${noticeHtml('info', 'info', 'Elegí el <b>archivo de tandas</b> (.json) o un <b>Excel / CSV</b> con una columna <b>CÓDIGO</b> y otra <b>COSTO</b> (también sirve COSTO USD o PRECIO DE COSTO). Antes de cargar nada vas a ver qué producto de tu inventario recibe cada costo.')}
      <div><label class="btn btn-primary">${icon('upload')}Elegir archivo<input type="file" id="costFile" accept=".json,.xlsx,.xls,.csv" hidden></label></div>`;
    save.disabled = true; save.lastElementChild.textContent = 'Cargar costos';
    return;
  }
  const p = costPlan(), cur = S.currency(), m = S.marginPct(), fc = costImp.currency;
  const curName = c => (c === 'USD' ? 'dólares' : 'pesos');
  const tile = (n, label, tone = '') => `<div class="cost-tile ${tone}"><strong>${fmt(n)}</strong><span>${label}</span></div>`;
  const suggest = p.rows.filter(r => !r.exact).length;
  const row = g => {
    const it = g.item, t = g.target, sale = m != null ? (it.priceManual && it.price ? `${money(it.price)} <small>a mano</small>` : money(S.autoPrice(it, t.cost))) : '';
    return `<tr class="${g.exact ? '' : 'is-suggest'}"><td><input type="checkbox" data-cost-pick="${esc(g.code)}" ${g.on ? 'checked' : ''} aria-label="Cargar el costo de ${esc(g.code)}"></td>
      <td><b class="mono">${esc(g.code)}</b><small>${esc([g.info.name, g.info.brand].filter(Boolean).join(' · '))}</small></td>
      <td><b class="mono">${esc(it.sku)}</b>${g.exact ? '' : ` <span class="badge badge-warn">${esc(g.reason)}</span>`}<small>${esc(productName(it) || 'Sin marca ni prenda')}</small></td>
      <td class="num">${it.cost ? `${money(it.cost)} <small>${S.PRICE_PER[S.pricePerOf(it)]}</small>` : '—'}</td>
      <td class="num"><b>${money(t.cost)}</b> <small>${S.PRICE_PER[t.per]}${g.priced.length > 1 ? ` · ${g.priced.length} tandas` : ''}</small></td>
      ${m != null ? `<td class="num">${sale}</td>` : ''}</tr>`;
  };
  const codes = gs => gs.map(g => `<span class="chip-code mono" title="${esc([g.info.name, g.info.brand, g.info.reason].filter(Boolean).join(' · '))}">${esc(g.code)}</span>`).join(' ');
  body.innerHTML = `
    ${fc && fc !== cur ? noticeHtml('warn', 'alert', `El archivo está en <b>${curName(fc)}</b> y la app muestra los precios en <b>${curName(cur)}</b>. <a href="#" class="link" data-cost-currency="${fc}">Mostrar los precios en ${curName(fc)}</a>`) : ''}
    <div class="form-grid">
      <div class="field"><label for="costPer">Los costos del archivo son</label><select id="costPer" class="input"><option value="dozen">Por docena</option><option value="unit">Por unidad</option></select></div>
      <div class="field"><label for="costMode">Si un código está en varias tandas, usar</label><select id="costMode" class="input">${Object.entries(COST_MODES).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
    </div>
    <div class="cost-tiles">${tile(p.rows.length - suggest, 'con el mismo código', 'ok')}${tile(suggest, 'parecidos: revisalos', suggest ? 'warn' : '')}${tile(p.unchanged.length, 'ya tenían ese costo')}${tile(p.missing.length, 'no están en tu inventario')}${tile(p.noCost.length, 'sin costo en el archivo')}</div>
    ${noticeHtml('info', 'info', m != null ? `El precio de venta se calcula con la ganancia general (<b>${fmt(m)} %</b> sobre el costo), salvo en los productos con precio a mano.` : 'Todavía no hay ganancia general: solo se carga el costo. Después podés ponerla en <b>Cuenta y nube → Precios y ventas</b> y los precios de venta se calculan solos.')}
    ${p.rows.length ? `<div class="table-wrap cost-table"><table class="table"><thead><tr><th></th><th>En el archivo</th><th>Producto en la app</th><th class="num">Costo actual</th><th class="num">Costo nuevo</th>${m != null ? '<th class="num">Venta</th>' : ''}</tr></thead><tbody>${p.rows.map(row).join('')}</tbody></table></div>` : noticeHtml('success', 'check', 'Todos los productos que coinciden ya tienen estos costos. No hay nada para cargar.')}
    ${p.missing.length ? `<details class="cost-more"><summary>${fmt(p.missing.length)} código${p.missing.length === 1 ? '' : 's'} del archivo no están en tu inventario</summary><p class="small muted">No se cargan. Si alguno sí está con otro código, editá el código del producto o uní los duplicados, y volvé a importar.</p><div class="chip-codes">${codes(p.missing)}</div></details>` : ''}
    ${p.noCost.length ? `<details class="cost-more"><summary>${fmt(p.noCost.length)} código${p.noCost.length === 1 ? '' : 's'} sin costo en el archivo</summary><div class="chip-codes">${codes(p.noCost)}</div></details>` : ''}
    ${p.repeated.length ? `<details class="cost-more"><summary>${fmt(p.repeated.length)} código${p.repeated.length === 1 ? '' : 's'} apuntan a un producto que ya recibe otro costo</summary><div class="chip-codes">${codes(p.repeated)}</div></details>` : ''}`;
  byId('costPer').value = costImp.per;
  byId('costMode').value = costImp.mode;
  byId('costSub').textContent = `${costImp.name} · ${fmt(costImp.entries.length)} renglones`;
  updateCostSave(p);
}
function updateCostSave(p = costPlan()) {
  const n = p.rows.filter(r => r.on).length, save = byId('costSave');
  save.disabled = !n;
  save.lastElementChild.textContent = n ? `Cargar ${fmt(n)} costo${n === 1 ? '' : 's'}` : 'Cargar costos';
}
function onCostBody(e) {
  const t = e.target;
  if (t.id === 'costFile' && t.files?.[0]) { loadCostFile(t.files[0]); return; }
  if (!costImp) return;
  if (t.id === 'costPer' || t.id === 'costMode') { costImp[t.id === 'costPer' ? 'per' : 'mode'] = t.value; renderCostImport(); return; }
  if (t.dataset.costPick) { costImp.choice.set(t.dataset.costPick, t.checked); updateCostSave(); }
}
function saveCostImport(e) {
  e.preventDefault();
  const sel = costPlan().rows.filter(r => r.on);
  const r = S.importCosts(sel.map(g => ({ id: g.item.id, cost: g.cost, per: costImp.per })), costImp.name);
  if (!r.ok) { toast(r.error, 'error'); return; }
  byId('costDialog').close();
  sound('ok');
  toast(`Costos cargados en ${fmt(r.count)} producto${r.count === 1 ? '' : 's'}${r.priced ? ` · ${fmt(r.priced)} precio${r.priced === 1 ? '' : 's'} de venta calculado${r.priced === 1 ? '' : 's'} con la ganancia general` : ''}`, { duration: 9000, action: () => { if (S.undo()) toast('Importación deshecha', 'info'); } });
}

// =========================================================
// Productos duplicados: buscarlos y unirlos en uno
// =========================================================
let merge = { ids: [], keep: null, fromDups: false };
const qtyText = i => { const d = S.displayQty(i); return `${fmt(d.value)} ${d.unit}`; };
const noticeHtml = (tone, ic, html) => `<div class="notice ${tone}">${icon(ic)}<span>${html}</span></div>`;

function openDuplicates() {
  if (!ownerOnly('unir productos')) return;
  renderDuplicates();
  if (!byId('dupDialog').open) byId('dupDialog').showModal();
}
function renderDuplicates() {
  const groups = S.duplicateGroups();
  byId('dupSub').textContent = groups.length ? `${groups.length} grupo${groups.length === 1 ? '' : 's'} para revisar. Uní solo los que de verdad son el mismo producto.` : 'Revisamos todo el inventario.';
  byId('dupBody').innerHTML = groups.length
    ? `<div class="dup-list">${groups.map(g => `<div class="dup-group">
        <div class="dup-items">${g.items.map(i => `<div><b class="mono">${esc(i.sku)}</b><span>${esc(productName(i) || 'Sin marca ni prenda')} · stock ${esc(qtyText(i))}</span></div>`).join('')}</div>
        <div class="dup-foot"><small>${esc(g.reasons.join(' · '))}</small><button type="button" class="btn btn-sm btn-primary" data-merge="${esc(g.items.map(i => i.id).join(','))}">${icon('layers', 'sm')}Unir…</button></div></div>`).join('')}</div>`
    : emptyState('check', 'No hay duplicados a la vista', 'No encontramos productos con códigos casi iguales. Si sabés de dos que son el mismo, marcalos en el Inventario y tocá Unir.');
}

function openMerge(ids, fromDups = false) {
  if (!ownerOnly('unir productos')) return;
  const items = ids.map(S.findById).filter(Boolean);
  if (items.length < 2) { toast('Marcá al menos dos productos para unirlos.', 'warn'); return; }
  merge = { ids: items.map(i => i.id), keep: items[0].id, fromDups };
  renderMerge();
  byId('mergeDialog').showModal();
}
function renderMerge() {
  const items = merge.ids.map(S.findById).filter(Boolean), keep = S.findById(merge.keep) || items[0], rest = items.filter(i => i !== keep);
  const mixed = new Set(items.map(i => i.unitName)).size > 1, total = items.reduce((t, i) => t + i.units, 0);
  const codes = rest.map(i => `<b>${esc(i.sku)}</b>`).join(', ');
  const differs = rest.filter(i => (i.brand && keep.brand && i.brand !== keep.brand) || (i.type && keep.type && i.type !== keep.type));
  byId('mergeBody').innerHTML = `<div><p class="small" style="margin-bottom:8px"><b>¿Qué código queda?</b> ${rest.length === 1 ? 'El otro se borra' : 'Los demás se borran'} y su stock pasa a ese.</p>
    <div class="merge-list">${items.map(i => { const n = S.movementCount(i); return `<label class="merge-opt ${i === keep ? 'active' : ''}"><input type="radio" name="mergeKeep" value="${esc(i.id)}" ${i === keep ? 'checked' : ''}><b class="mono">${esc(i.sku)}</b><span>${esc(productName(i) || 'Sin marca ni prenda')} · stock ${fmt(i.units)} ${esc(S.unitLabel(i.unitName))} · ${fmt(n)} movimiento${n === 1 ? '' : 's'}</span>${items.length > 2 && i !== keep ? `<button type="button" class="btn btn-ghost btn-sm" data-merge-drop="${esc(i.id)}" title="No unir este producto">${icon('x', 'sm')}Quitar</button>` : ''}</label>`; }).join('')}</div></div>
    ${mixed
      ? noticeHtml('danger', 'alert', `No se pueden unir: se controlan en unidades distintas (${esc(items.map(i => `${i.sku} en ${S.unitLabel(i.unitName)}`).join(', '))}). Primero cambiá la unidad de uno desde Editar.`)
      : noticeHtml('success', 'check', `Queda <b>${esc(keep.sku)}</b> con <b>${fmt(total)} ${esc(S.unitLabel(keep.unitName))}</b> (${items.map(i => fmt(i.units)).join(' + ')}).`)}
    ${differs.length ? noticeHtml('warn', 'alert', `Se mantienen la marca y la prenda de <b>${esc(keep.sku)}</b> (${esc(productName(keep))}). ${differs.map(i => `${esc(i.sku)} decía ${esc(productName(i))}`).join(' · ')}. Si no es el mismo producto, no los unas.`) : ''}
    ${noticeHtml('info', 'info', `Si alguien escanea o escribe ${codes}, la app lo lleva a <b>${esc(keep.sku)}</b>. Las etiquetas impresas se siguen leyendo y el historial queda junto.`)}`;
  byId('mergeSave').disabled = mixed;
}
function saveMerge(e) {
  e.preventDefault();
  const r = S.mergeItems(merge.keep, merge.ids);
  if (!r.ok) { toast(r.error, 'error'); sound('error'); return; }
  byId('mergeDialog').close();
  inv.selected.clear();
  sound('ok');
  flashRow(r.item.id);
  toast(`${r.merged.join(', ')} unido${r.merged.length === 1 ? '' : 's'} a ${r.item.sku}: stock ${fmt(r.before)} → ${fmt(r.after)} ${S.unitLabel(r.item.unitName)}`, { duration: 8000, action: () => { if (S.undo()) toast('Unión deshecha', 'info'); } });
  if (merge.fromDups && S.duplicateGroups().length) openDuplicates();
}

// =========================================================
// Etiquetas
// =========================================================
const lbl = { selected: new Set(), custom: [], q: '' };

function labelsFor(ids) {
  lbl.selected = new Set(ids);
  location.hash = '#/etiquetas';
}

const LBL_MODE_HINTS = {
  product: 'Todas las etiquetas del producto llevan el mismo código (ej. 1015). Al escanearla se descuenta según cómo se vende el producto (Inventario → Editar → "Se carga y se vende"): 1 docena o 1 unidad.',
  D: 'Cada docena lleva su propio número: 1015D0001, 1015D0002… Al escanearla se mueven 12 unidades, y la app avisa si esa docena ya se registró.',
  U: 'Cada unidad lleva su propio número: 1015U0001, 1015U0002… Al escanearla se mueve 1 unidad, y la app avisa si esa unidad ya se registró.',
};
function setLblMode(mode) {
  prefs.lblMode = ['product', 'D', 'U'].includes(mode) ? mode : 'product';
  savePrefs();
  segmented(byId('lblMode'), prefs.lblMode);
  byId('lblModeHint').textContent = LBL_MODE_HINTS[prefs.lblMode];
  byId('lblProductOpts').hidden = prefs.lblMode !== 'product';
  byId('lblSerialOpts').hidden = prefs.lblMode === 'product';
  setLblQtyMode(prefs.lblQtyMode);
}

const LBL_QTY_HINTS = {
  stock: 'Una etiqueta por cada {u} que hay hoy en stock. Continúa la numeración desde la última impresa.',
  fixed: 'Imprime solo la cantidad que elijas por cada producto (ideal cuando entra mercadería nueva). Continúa la numeración.',
  list: 'Imprime exactamente los números que escribas, por ejemplo para reimprimir etiquetas.',
};
function setLblQtyMode(mode) {
  prefs.lblQtyMode = ['stock', 'fixed', 'list'].includes(mode) ? mode : 'stock';
  savePrefs();
  segmented(byId('lblQtyMode'), prefs.lblQtyMode);
  const unit = prefs.lblMode === 'D' ? 'docena' : 'unidad';
  byId('lblQtyHint').textContent = LBL_QTY_HINTS[prefs.lblQtyMode].replace('{u}', unit);
  byId('lblFixedField').hidden = prefs.lblQtyMode !== 'fixed';
  byId('lblListField').hidden = prefs.lblQtyMode !== 'list';
  byId('lblRestartWrap').hidden = prefs.lblQtyMode === 'list';
  syncLblChips();
  renderLabelPreview();
}
function syncLblChips() {
  $$('#lblFixedChips .chip').forEach(c => c.classList.toggle('active', Number(c.dataset.n) === Number(prefs.lblFixed)));
  $$('#lblCopiesChips .chip').forEach(c => c.classList.toggle('active', Number(c.dataset.n) === Number(prefs.lblCopies) && !prefs.lblByStock));
  $$('#lblListChips .chip').forEach(c => c.classList.toggle('active', c.dataset.list === txt(prefs.lblList)));
}

// "1-7, 10, 15" (o "1 a 7") → [1,2,3,4,5,6,7,10,15]. Devuelve también las partes que no se entendieron.
function parseNumberList(text) {
  const nums = new Set(), bad = [];
  const clean = String(text || '').toLowerCase().replace(/\s*(?:-|–|a|al|hasta)\s*(?=\d)/g, '-');
  for (const part of clean.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) { bad.push(part); continue; }
    let a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a > b) [a, b] = [b, a];
    for (let n = Math.max(1, a); n <= b && nums.size < L.MAX_LABELS; n++) nums.add(n);
  }
  return { numbers: [...nums].sort((x, y) => x - y), bad };
}
// [1,2,3,4,7,10,11] → "0001–0004, 0007, 0010–0011"
function formatRanges(numbers) {
  const pad = n => String(n).padStart(4, '0'), out = [];
  for (let i = 0; i < numbers.length; i++) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++;
    out.push(i === j ? pad(numbers[i]) : `${pad(numbers[i])}–${pad(numbers[j])}`);
    i = j;
  }
  return out.length > 6 ? `${out.slice(0, 6).join(', ')}…` : out.join(', ');
}

// Arma la lista de etiquetas a imprimir. En modo docena/unidad cada una lleva su número de serie.
// plan: qué numeración usa cada producto (se guarda al confirmar que se imprimió).
function labelEntries() {
  const items = state.items.filter(i => lbl.selected.has(i.id)).sort((a, b) => a.sku.localeCompare(b.sku, 'es', { numeric: true }));
  const out = [], plan = [], skipped = [];
  let truncated = false;
  const push = e => { if (out.length >= L.MAX_LABELS) { truncated = true; return false; } out.push(e); return true; };

  if (prefs.lblMode === 'product') {
    const base = [...items.map(i => ({ code: i.sku, name: productName(i), units: i.units, price: labelPrice(i, null) })), ...lbl.custom.map(c => ({ code: c, name: '', units: 1 }))];
    for (const e of base) {
      const n = prefs.lblByStock ? Math.max(1, Math.ceil(e.units)) : Math.max(1, Math.floor(num(prefs.lblCopies)) || 1);
      for (let k = 0; k < n; k++) if (!push(e)) break;
    }
    return { out, truncated, products: base.length, plan, skipped };
  }

  const pack = prefs.lblMode, info = S.PACKS[pack];
  const listed = prefs.lblQtyMode === 'list' ? parseNumberList(prefs.lblList) : null;
  for (const i of items) {
    if (!S.packAllowed(i, pack)) { skipped.push(i); continue; }
    let numbers;
    if (listed) numbers = listed.numbers;
    else {
      const count = prefs.lblQtyMode === 'fixed' ? Math.max(1, Math.floor(num(prefs.lblFixed)) || 1) : Math.floor(i.units / info.factor);
      const start = prefs.lblRestart ? 1 : (i.serials?.[pack] || 0) + 1;
      numbers = Array.from({ length: Math.min(count, L.MAX_LABELS) }, (_, k) => start + k);
    }
    if (!numbers.length) { if (!listed) skipped.push(i); continue; }
    const printed = [];
    for (const n of numbers) {
      const tag = `${info.label} N.º ${String(n).padStart(4, '0')}${pack === 'D' ? ' · 12 u.' : ''}`;
      if (!push({ code: S.serialCode(i.sku, pack, n), name: productName(i), tag, price: labelPrice(i, pack) })) break;
      printed.push(n);
    }
    if (printed.length) plan.push({ id: i.id, sku: i.sku, pack, numbers: printed, start: printed[0], last: printed.at(-1), count: printed.length, restart: !listed && prefs.lblRestart, current: i.serials?.[pack] || 0 });
    if (truncated) break;
  }
  return { out, truncated, products: items.length, plan, skipped, bad: listed?.bad || [] };
}

// Precio impreso en la etiqueta: el de lo que identifica (una docena, una unidad o el producto como está cargado).
function labelPrice(i, pack) {
  const p = S.pricesOn() && prefs.lblShowPrice ? salePrice(i) : null;
  if (!p) return '';
  const m = n => moneyIn(n, saleCur());
  if (pack === 'D') return `${m(p.per === 'dozen' ? p.price : p.price * 12)} la docena`;
  if (pack === 'U') return m(p.per === 'dozen' ? p.price / 12 : p.price);
  return `${m(p.price)}${p.per === 'dozen' ? ' la docena' : ''}`;
}

function renderLabelPlan({ plan, skipped, bad }) {
  const box = byId('lblPlan');
  if (prefs.lblMode === 'product') { box.innerHTML = ''; return; }
  const info = S.PACKS[prefs.lblMode];
  const rows = plan.slice(0, 5).map(p => {
    const stockNow = Math.floor((S.findById(p.id)?.units || 0) / info.factor);
    const printedBefore = p.current ? ` · ya impresas hasta la N.º ${String(p.current).padStart(4, '0')}` : '';
    return `<div class="notice info">${icon('tag')}<span><b class="mono">${esc(p.sku)}</b>: ${info.plural} N.º ${formatRanges(p.numbers)} (${fmt(p.count)} etiqueta${p.count === 1 ? '' : 's'})<br><span class="small muted">Hay ${fmt(stockNow)} ${info.plural} en stock${printedBefore}</span></span></div>`;
  });
  if (plan.length > 5) rows.push(`<div class="notice">${icon('info')}<span>y ${plan.length - 5} productos más.</span></div>`);
  if (bad?.length) rows.push(`<div class="notice warn">${icon('alert')}<span>No entendí: <b class="mono">${esc(bad.join(', '))}</b>. Usá números y rangos, por ejemplo <span class="mono">1-7, 10, 15</span>.</span></div>`);
  if (prefs.lblQtyMode === 'list' && !txt(prefs.lblList)) rows.push(`<div class="notice">${icon('info')}<span>Escribí qué números querés imprimir o tocá un atajo.</span></div>`);
  if (skipped.length) {
    const why = prefs.lblMode === 'D' ? 'no se controlan en unidades o tienen menos de una docena' : 'no tienen stock';
    rows.push(`<div class="notice warn">${icon('alert')}<span>Se omiten ${skipped.slice(0, 4).map(i => esc(i.sku)).join(', ')}${skipped.length > 4 ? '…' : ''}: ${why}. Usá "Cantidad fija" si igual querés etiquetas.</span></div>`);
  }
  if (!plan.length && !skipped.length && !lbl.selected.size) rows.push(`<div class="notice">${icon('info')}<span>Elegí productos para ver la numeración.</span></div>`);
  box.innerHTML = rows.join('');
}

function renderLabelList() {
  for (const id of lbl.selected) if (!S.findById(id)) lbl.selected.delete(id);
  const q = lbl.q.toLocaleLowerCase('es-AR');
  const rows = state.items.filter(i => !q || [i.sku, i.brand, i.type].some(v => String(v || '').toLocaleLowerCase('es-AR').includes(q)))
    .sort((a, b) => a.sku.localeCompare(b.sku, 'es', { numeric: true })).slice(0, 400);
  byId('lblList').innerHTML = rows.length
    ? rows.map(i => `<label class="check-item ${lbl.selected.has(i.id) ? 'on' : ''}"><span class="check"><input type="checkbox" value="${esc(i.id)}" ${lbl.selected.has(i.id) ? 'checked' : ''}><span></span></span><span class="grow"><div><strong class="mono">${esc(i.sku)}</strong></div><div class="small muted">${esc(productName(i) || 'Sin datos')} · ${fmt(i.units)} ${esc(S.unitLabel(i.unitName))}</div></span></label>`).join('')
    : emptyState('box', state.items.length ? 'Sin resultados' : 'No hay productos', state.items.length ? 'Probá otra búsqueda.' : 'Podés crear etiquetas para códigos nuevos abajo.');
  byId('lblCustomList').innerHTML = lbl.custom.map(c => `<span class="badge badge-primary mono">${esc(c)}<button type="button" class="toast-close" data-remove="${esc(c)}" aria-label="Quitar ${esc(c)}">${icon('x')}</button></span>`).join('');
  const n = lbl.selected.size + lbl.custom.length;
  byId('lblSelInfo').textContent = n ? `${n} producto${n === 1 ? '' : 's'} seleccionado${n === 1 ? '' : 's'}` : 'Ninguno seleccionado';
}

let previewToken = 0;
const renderLabelPreview = debounce(async () => {
  if (currentView !== 'etiquetas') return;
  const token = ++previewToken, box = byId('lblPreview');
  const entries = labelEntries(), { out, truncated } = entries;
  renderLabelPlan(entries);
  const pages = L.pageCount(out.length, prefs.lblSize);
  byId('lblTotal').textContent = `${fmt(out.length)} etiqueta${out.length === 1 ? '' : 's'} · ${fmt(pages)} página${pages === 1 ? '' : 's'}${truncated ? ` (máx. ${fmt(L.MAX_LABELS)})` : ''}`;
  byId('lblPrint').disabled = !out.length;
  const opts = { kind: prefs.lblKind, size: prefs.lblSize, showName: prefs.lblShowName, header: txt(prefs.lblHeader) };
  const examplePrice = S.pricesOn() && prefs.lblShowPrice ? moneyIn(prefs.lblMode === 'D' ? 30000 : 2500, saleCur()) : '';
  const example = prefs.lblMode === 'product' ? { code: 'EJEMPLO123', name: 'MARCA · PRENDA', price: examplePrice }
    : { code: `1015${prefs.lblMode}0001`, name: 'MARCA · PRENDA', tag: `${S.PACKS[prefs.lblMode].label} N.º 0001${prefs.lblMode === 'D' ? ' · 12 u.' : ''}`, price: examplePrice };
  const sample = out.length ? [...new Map(out.map(e => [e.code, e])).values()].slice(0, 6) : [example];
  box.innerHTML = '<div class="skeleton" style="width:190px;height:95px"></div>';
  try {
    await L.ensureLibs(opts.kind);
    if (token !== previewToken) return;
    box.innerHTML = sample.map(e => L.labelHTML(e, opts)).join('');
    if (!out.length) box.firstElementChild.style.opacity = '.55';
  } catch (e) {
    box.innerHTML = `<div class="notice warn">${icon('alert')}<span>${esc(e.message)}</span></div>`;
  }
}, 120);

async function printLabelsNow() {
  const { out, truncated, plan } = labelEntries();
  if (!out.length) return toast('Elegí al menos un producto o código.', 'warn');
  if (truncated) toast(`Se imprimen como máximo ${fmt(L.MAX_LABELS)} etiquetas por vez.`, 'warn');
  const btn = byId('lblPrint');
  busy(btn, true);
  try { await L.printLabels(out, { kind: prefs.lblKind, size: prefs.lblSize, showName: prefs.lblShowName, header: txt(prefs.lblHeader) }); }
  catch (e) { toast(e.message || 'No se pudieron generar las etiquetas.', 'error'); busy(btn, false); return; }
  busy(btn, false);
  if (!plan.length) return;
  // Solo se avanza la numeración si se imprimió bien; si no, se pueden reimprimir los mismos números.
  // Reimprimir números que ya existían no cambia la numeración: no hace falta preguntar.
  if (plan.every(p => !p.restart && p.last <= p.current)) { toast('Etiquetas enviadas a la impresora. La numeración no cambia.', 'info'); return; }
  const p0 = plan[0], next = (p0.restart ? p0.last : Math.max(p0.current, p0.last)) + 1;
  const ok = await ask({
    title: '¿Se imprimieron bien las etiquetas?',
    message: `Si confirmás, la próxima tanda sigue desde el número siguiente (por ejemplo ${p0.sku}: N.º ${String(next).padStart(4, '0')}). Si hubo un problema, elegí "Volver a imprimir" y se usan los mismos números.`,
    confirm: 'Sí, guardar numeración', cancel: 'Volver a imprimir',
  });
  if (!ok) return;
  S.reserveSerials(plan);
  if (prefs.lblRestart) { prefs.lblRestart = false; savePrefs(); byId('lblRestart').checked = false; }
  toast('Numeración guardada. La próxima tanda continúa desde el número siguiente.');
  renderLabelPreview();
}

// =========================================================
// Historial
// =========================================================
const hist = { q: '', kind: 'all', code: '', brand: '', type: '', period: 'all', limit: 100, select: false, selected: new Set() };
const kindMatches = (h, kind) => kind === 'all' || S.historyKind(h) === kind || (kind === 'edit' && ['delete', 'import', 'fix'].includes(S.historyKind(h)));
function periodStart(p) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (p === 'today') return [d, null];
  if (p === 'yesterday') { const y = new Date(d); y.setDate(y.getDate() - 1); return [y, d]; }
  if (p === '7' || p === '30') { d.setDate(d.getDate() - Number(p) + 1); return [d, null]; }
  return [null, null];
}
function filteredHistory() {
  const q = hist.q.toLocaleLowerCase('es-AR'), code = upper(hist.code).replace(/\s+/g, '');
  const [from, to] = periodStart(hist.period);
  return state.history.filter(h => kindMatches(h, hist.kind)
    && (!code || h.sku === code || String(h.sku).includes(code) || h.serial === code)
    && (!hist.brand || h.brand === hist.brand)
    && (!hist.type || h.type === hist.type)
    && (!from || new Date(h.at) >= from) && (!to || new Date(h.at) < to)
    && (!q || [h.sku, h.brand, h.type, h.note, h.action, h.serial, S.serialInfo(h.serial)?.label].some(v => String(v || '').toLocaleLowerCase('es-AR').includes(q))));
}
// Totales de una lista de movimientos (ingresos, salidas, neto), en unidades y docenas.
function movementTotals(rows) {
  let ins = 0, outs = 0;
  for (const h of rows) { const k = S.historyKind(h); if (k === 'in') ins += S.effectiveQty(h); else if (k === 'out') outs += S.effectiveQty(h); }
  const dz = n => `${fmt(n / 12)} docenas`;
  return { ins, outs, net: ins - outs, dz };
}
function renderHistSummary(rows) {
  const t = movementTotals(rows);
  const anyFilter = hist.q || hist.code || hist.brand || hist.type || hist.period !== 'all' || hist.kind !== 'all';
  const code = upper(hist.code).replace(/\s+/g, ''), item = code && (S.findByCode(code) || S.resolveCode(code)?.item);
  byId('histSummary').innerHTML = `
    <div class="sum-tile"><span>Movimientos${anyFilter ? ' (filtrados)' : ''}</span><strong>${fmt(rows.length)}</strong><small>${item ? `<a href="#" class="link" data-open-product="${esc(item.sku)}">Ver ficha de ${esc(item.sku)} ${icon('chevron-right', 'sm')}</a>` : '&nbsp;'}</small></div>
    <div class="sum-tile in"><span>Ingresó</span><strong>+${fmt(t.ins)} u.</strong><small>${t.dz(t.ins)}</small></div>
    <div class="sum-tile out"><span>Salió</span><strong>−${fmt(t.outs)} u.</strong><small>${t.dz(t.outs)}</small></div>
    <div class="sum-tile"><span>Diferencia</span><strong>${t.net >= 0 ? '+' : '−'}${fmt(Math.abs(t.net))} u.</strong><small>${t.dz(Math.abs(t.net))}</small></div>`;
}
function fillHistSelects() {
  const uniq = k => [...new Set([...state.items.map(i => i[k]), ...state.history.map(h => h[k])].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
  for (const [id, key, all] of [['histBrand', 'brand', 'Todas'], ['histType', 'type', 'Todas']]) {
    const sel = byId(id), current = hist[key];
    sel.innerHTML = `<option value="">${all}</option>` + uniq(key).map(v => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('');
  }
}
function renderHistory() {
  if (currentView !== 'historial') return;
  fillHistSelects();
  $$('#histFilters .chip').forEach(c => c.classList.toggle('active', c.dataset.k === hist.kind));
  const rows = filteredHistory(), shown = rows.slice(0, hist.limit);
  renderHistSummary(rows);
  const filtered = hist.q || hist.code || hist.brand || hist.type || hist.period !== 'all' || hist.kind !== 'all';
  if (hist.select && !canManage()) hist.select = false;
  const ids = new Set(state.history.map(h => h.id));
  for (const id of hist.selected) if (!ids.has(id)) hist.selected.delete(id);
  byId('histList').classList.toggle('selecting', hist.select);
  // Buscando un código se ve cada movimiento suelto; si no, cada venta es una sola fila con su cliente.
  byId('histList').innerHTML = historyByDay(shown, hist.select ? { select: true, selected: hist.selected } : { group: !hist.code }) || emptyState('history', 'Sin movimientos', filtered ? 'No hay resultados para estos filtros.' : 'Cuando cargues productos, vas a ver cada movimiento acá.');
  byId('histMore').hidden = rows.length <= shown.length;
  byId('histMore').textContent = `Ver más (${rows.length - shown.length})`;
  renderHistBulk(rows);
}

// =========================================================
// Elegir varios movimientos para anularlos o borrarlos juntos (solo el dueño)
// =========================================================
function renderHistBulk(rows = filteredHistory()) {
  const n = hist.selected.size, all = rows.length > 0 && rows.every(h => hist.selected.has(h.id));
  byId('histSelect').setAttribute('aria-pressed', String(hist.select));
  byId('histBulkBar').hidden = !hist.select;
  byId('histBulkCount').textContent = n ? `${fmt(n)} seleccionado${n === 1 ? '' : 's'}` : 'Tocá los movimientos';
  byId('histBulkAll').textContent = all ? 'Quitar todos' : `Todos (${fmt(rows.length)})`;
  byId('histBulkAll').disabled = !rows.length;
  byId('histBulkDelete').disabled = !n;
}
function setHistSelect(on) {
  if (on && !ownerOnly('eliminar movimientos')) return;
  hist.select = on;
  if (!on) hist.selected.clear();
  renderHistory();
}
function toggleHistRow(row) {
  const id = row.dataset.move, on = !hist.selected.has(id);
  if (on) hist.selected.add(id); else hist.selected.delete(id);
  row.classList.toggle('selected', on);
  row.setAttribute('aria-checked', String(on));
  const cb = row.querySelector('.tl-check input');
  if (cb) cb.checked = on;
  // Sin volver a dibujar la lista (no se pierde el foco): solo la barra y los botones de cada día.
  const rows = filteredHistory();
  $$('#histList [data-hsel-day]').forEach(b => {
    const key = b.dataset.hselDay;
    b.textContent = rows.filter(h => new Date(h.at).toDateString() === key).every(h => hist.selected.has(h.id)) ? 'Quitar el día' : 'Elegir todo el día';
  });
  renderHistBulk(rows);
}
const hb = { ids: [], mode: 'void', plan: null };
function openHistBulk() {
  if (!ownerOnly('eliminar movimientos')) return;
  hb.ids = [...hist.selected];
  if (!hb.ids.length) return;
  hb.plan = S.planVoid(hb.ids);
  const n = hb.ids.length;
  byId('hbTitle').textContent = `Eliminar ${fmt(n)} movimiento${n === 1 ? '' : 's'}`;
  byId('hbMode').querySelector('[data-v="void"]').disabled = !hb.plan.ok;
  byId('hbReason').value = '';
  byId('hbReason').classList.remove('has-error');
  byId('hbError').hidden = true;
  $$('#hbReasons .chip').forEach(c => c.classList.remove('active'));
  setHbMode(hb.plan.ok ? 'void' : 'delete');
  byId('histBulkDialog').showModal();
}
function setHbMode(mode) {
  hb.mode = mode;
  segmented(byId('hbMode'), mode);
  const plan = hb.plan, n = hb.ids.length, moves = hb.ids.map(id => state.history.find(h => h.id === id)).filter(Boolean);
  const pl = (x, one, many) => `${fmt(x)} ${x === 1 ? one : many}`;
  const inRemito = moves.filter(h => { const r = S.remitoOfEntry(h.id); return r && !r.voided; }).length;
  byId('hbReasonField').hidden = mode !== 'void';
  const notes = [];
  if (mode === 'void') {
    notes.push(`<div class="notice info">${icon('info')}<span>El stock vuelve a como estaba antes de estos movimientos. <b>No se borran:</b> quedan tachados en el historial con tu usuario y el motivo, y dejan de contar en los reportes.</span></div>`);
    if (plan.skipped.length) notes.push(`<div class="notice warn">${icon('alert')}<span>${pl(plan.skipped.length, 'no se puede anular', 'no se pueden anular')} (ya anulado${plan.skipped.length === 1 ? '' : 's'}, ediciones, importaciones o productos borrados): se deja${plan.skipped.length === 1 ? '' : 'n'} como está${plan.skipped.length === 1 ? '' : 'n'}.</span></div>`);
    if (plan.blocked.length) notes.push(`<div class="notice danger">${icon('alert')}<span>${pl(plan.blocked.length, 'no se puede anular', 'no se pueden anular')} porque el stock quedaría negativo: ${[...new Set(plan.blocked.map(h => h.sku))].map(s => `<b class="mono">${esc(s)}</b>`).join(', ')}.</span></div>`);
    if (inRemito) notes.push(`<div class="notice">${icon('file')}<span>${pl(inRemito, 'es parte', 'son parte')} de un remito o venta: el comprobante sigue vigente. Para anularlo, abrí el movimiento y tocá el comprobante.</span></div>`);
  } else {
    const stockMoves = moves.filter(h => !h.voided && ['in', 'out', 'count'].includes(S.historyKind(h))).length;
    notes.push(`<div class="notice warn">${icon('trash')}<span>Se quitan del historial y de los reportes. <b>El stock actual no cambia.</b> Sirve para limpiar pruebas o registros que sobran. Podés deshacerlo enseguida con «Deshacer».</span></div>`);
    if (stockMoves) notes.push(`<div class="notice">${icon('info')}<span>${pl(stockMoves, 'de estos sumó o restó', 'de estos sumaron o restaron')} stock. Si querés que el stock vuelva atrás, elegí <b>«Anular y corregir el stock»</b>.</span></div>`);
  }
  byId('hbInfo').innerHTML = notes.join('');
  if (mode === 'void' && plan.skus.length) {
    const max = 8, list = plan.skus.slice(0, max).map(s => `<span><b class="mono">${esc(s.item.sku)}</b>: ${fmt(s.before)} → <b>${fmt(s.after)}</b> ${esc(S.unitLabel(s.item.unitName))}</span>`).join('');
    byId('hbPreview').innerHTML = `<div class="notice success">${icon('check')}<span>Así queda el stock:<span class="hb-list">${list}${plan.skus.length > max ? `<span class="muted">y ${pl(plan.skus.length - max, 'código más', 'códigos más')}</span>` : ''}</span></span></div>`;
  } else byId('hbPreview').innerHTML = '';
  byId('hbSave').innerHTML = mode === 'void'
    ? `${icon('undo')}Anular ${pl(plan.ok, 'movimiento', 'movimientos')}`
    : `${icon('trash')}Borrar ${pl(n, 'movimiento', 'movimientos')}`;
  byId('hbSave').disabled = mode === 'void' && !plan.ok;
}
function saveHistBulk(e) {
  e.preventDefault();
  if (hb.mode === 'void') {
    const reason = txt(byId('hbReason').value);
    if (!reason) {
      byId('hbError').innerHTML = `${icon('alert')}Escribí el motivo o tocá uno de los botones de arriba.`;
      byId('hbError').hidden = false;
      byId('hbReason').classList.add('has-error');
      byId('hbReason').focus();
      shake(byId('hbSave'));
      return;
    }
    const r = S.voidMovements(hb.ids, reason);
    if (!r.ok) { byId('hbError').innerHTML = `${icon('alert')}${esc(r.error)}`; byId('hbError').hidden = false; shake(byId('hbSave')); return; }
    byId('histBulkDialog').close();
    setHistSelect(false);
    const left = hb.ids.length - r.done;
    toast(`${fmt(r.done)} movimiento${r.done === 1 ? '' : 's'} anulado${r.done === 1 ? '' : 's'} y stock corregido${left ? ` · ${fmt(left)} quedaron sin cambios` : ''}`, { type: left ? 'warn' : 'success', action: () => S.undo(), duration: 7000 });
    return;
  }
  const n = S.deleteMovements(hb.ids);
  byId('histBulkDialog').close();
  setHistSelect(false);
  toast(`${fmt(n)} movimiento${n === 1 ? '' : 's'} borrado${n === 1 ? '' : 's'} del historial`, { action: () => S.undo(), duration: 7000 });
}

// =========================================================
// Corregir o anular un movimiento (solo el dueño)
// =========================================================
const fix = { id: null, mode: 'edit' };
function openFix(id) {
  if (!ownerOnly('corregir o anular movimientos')) return;
  const h = state.history.find(x => x.id === id);
  if (!h || !canFix(h)) return toast('Este movimiento no se puede corregir.', 'warn');
  fix.id = id;
  const k = S.historyKind(h), item = S.findByCode(h.sku), e = S.enteredOf(h), q = movementQty(h);
  const current = h.corrected ? h.corrected.to : null;
  byId('fixInfo').innerHTML = `<div class="notice info">${icon(KIND_ICON[k])}<span><b>${esc(h.action)} de <span class="mono">${esc(h.sku)}</span></b>${h.serial ? ` · ${esc(S.serialInfo(h.serial)?.label || h.serial)}` : ''}<br>
    ${q ? `<b>${q.main}</b>${q.sub ? ` (${q.sub})` : ''} · ` : ''}${esc(dateTimeOf(h.at))}${S.sourceOf(h) ? ` · por ${esc(S.sourceOf(h))}` : ''}${h.by ? ` @${esc(h.by)}` : ''}</span></div>`;
  byId('fixQtyLabel').textContent = k === 'count' ? 'Cantidad contada correcta' : k === 'out' ? 'Cantidad que realmente salió' : 'Cantidad que realmente ingresó';
  const unitKey = Object.keys(S.INPUT_UNITS).find(u => S.INPUT_UNITS[u].short === (current?.unit || e?.unit)) || S.inputUnitFor(item);
  byId('fixUnit').value = S.inputUnit(unitKey).stock === item.unitName ? unitKey : S.inputUnitFor(item);
  byId('fixQty').value = k === 'count' ? (current?.after ?? h.after) : (current?.qty ?? e?.qty ?? h.quantity);
  byId('fixReason').value = '';
  byId('fixReason').classList.remove('has-error');
  byId('fixError').hidden = true;
  $$('#fixReasons .chip').forEach(c => c.classList.remove('active'));
  // Las etiquetas numeradas mueven siempre lo mismo: solo se pueden anular.
  setFixMode(h.serial ? 'remove' : 'edit');
  byId('fixMode').querySelector('[data-v="edit"]').disabled = !!h.serial;
  byId('fixDialog').showModal();
  setTimeout(() => (h.serial ? byId('fixReason') : byId('fixQty')).focus(), 60);
}
function setFixMode(mode) {
  fix.mode = mode;
  segmented(byId('fixMode'), mode);
  byId('fixQtyFields').hidden = mode === 'remove';
  byId('fixSave').innerHTML = `${icon(mode === 'remove' ? 'x' : 'check')}${mode === 'remove' ? 'Anular movimiento' : 'Guardar corrección'}`;
  byId('fixSave').className = `btn ${mode === 'remove' ? 'btn-danger' : 'btn-primary'}`;
  renderFixPreview();
}
// Muestra cómo va a quedar el stock antes de confirmar.
function renderFixPreview() {
  const h = state.history.find(x => x.id === fix.id), item = h && S.findByCode(h.sku);
  if (!h || !item) return;
  const k = S.historyKind(h), current = h.corrected ? h.corrected.to : { quantity: h.quantity, after: h.after };
  const oldDelta = k === 'count' ? num(current.after ?? h.after) - h.before : (k === 'out' ? -1 : 1) * num(current.quantity);
  let newDelta = 0;
  if (fix.mode === 'edit') {
    const amount = num(byId('fixQty').value) * S.inputUnit(byId('fixUnit').value).factor;
    newDelta = k === 'count' ? amount - h.before : (k === 'out' ? -amount : amount);
  }
  const after = item.units + newDelta - oldDelta, unit = S.unitLabel(item.unitName);
  byId('fixPreview').innerHTML = after < 0
    ? `<div class="notice danger">${icon('alert')}<span>No se puede: el stock de ${esc(item.sku)} quedaría negativo.</span></div>`
    : `<div class="notice ${fix.mode === 'remove' ? 'warn' : 'success'}">${icon('info')}<span>El stock actual de <b class="mono">${esc(item.sku)}</b> pasa de <b>${fmt(item.units)}</b> a <b>${fmt(after)}</b> ${esc(unit)}.${fix.mode === 'remove' ? ' El movimiento queda tachado en el historial.' : ''}</span></div>`;
}
function saveFix(e) {
  e.preventDefault();
  const r = S.fixMovement(fix.id, fix.mode === 'remove'
    ? { remove: true, reason: byId('fixReason').value }
    : { qty: byId('fixQty').value, unit: byId('fixUnit').value, reason: byId('fixReason').value });
  if (!r.ok) {
    // El error se muestra dentro de la ventana, al lado del motivo (no detrás).
    const missingReason = !txt(byId('fixReason').value);
    byId('fixError').innerHTML = `${icon('alert')}${esc(missingReason ? 'Escribí el motivo o tocá uno de los botones de arriba.' : r.error)}`;
    byId('fixError').hidden = false;
    byId('fixReason').classList.toggle('has-error', missingReason);
    if (missingReason) byId('fixReason').focus();
    shake(byId('fixSave'));
    return;
  }
  byId('fixDialog').close();
  toast(`${fix.mode === 'remove' ? 'Movimiento anulado' : 'Movimiento corregido'}: el stock de ${r.item.sku} pasó de ${fmt(r.before)} a ${fmt(r.after)} ${S.unitLabel(r.item.unitName)}`, { duration: 6000 });
}

// =========================================================
// Detalle completo de un movimiento (en el celular las filas muestran un resumen)
// =========================================================
let viewingMove = null;
const KIND_NAMES = { in: 'Ingreso', out: 'Salida', count: 'Conteo físico', edit: 'Edición', delete: 'Eliminación', import: 'Importación', fix: 'Corrección' };
function openMove(id) {
  const h = state.history.find(x => x.id === id);
  if (!h) return toast('No se encontró el movimiento.', 'warn');
  viewingMove = id;
  const k = S.historyKind(h), q = movementQty(h), si = S.serialInfo(h.serial), item = S.findByCode(h.sku);
  const row = (label, value) => (value === '' || value == null ? '' : `<dt>${label}</dt><dd>${value}</dd>`);
  const full = iso => esc(new Date(iso).toLocaleString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const target = h.fixOf ? state.history.find(x => x.id === h.fixOf) : null;
  const corr = h.corrected, tone = k === 'out' ? 'danger' : k === 'in' ? 'success' : k === 'count' ? 'info' : 'warn';
  byId('mvTitle').textContent = `${h.action || KIND_NAMES[k] || 'Movimiento'} · ${h.sku || '—'}`;
  byId('mvSub').textContent = new Date(h.at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  byId('mvBody').innerHTML = `
    ${q ? `<div class="detail-head"><strong class="delta" style="color:var(--${tone})${h.voided ? ';text-decoration:line-through;opacity:.6' : ''}">${corr ? `${k === 'out' ? '−' : k === 'in' ? '+' : '= '}${unitWords(k === 'count' ? corr.to.after : corr.to.qty, k === 'count' ? (h.unit || 'unidades') : corr.to.unit)}` : q.main}</strong>${q.sub ? `<span class="delta-sub">${q.sub}</span>` : ''}</div>` : ''}
    <dl class="detail-kv">
      ${row('Tipo', esc(KIND_NAMES[k] || h.action))}
      ${row('Código', `<span class="code">${esc(h.sku || '—')}</span>`)}
      ${row('Producto', esc([h.brand, h.type].filter(Boolean).join(' · ') || (item ? productName(item) : '')))}
      ${row('Etiqueta escaneada', si ? `${esc(si.label)} <span class="muted">(${esc(h.serial)})</span>` : '')}
      ${row('Cantidad cargada', S.enteredOf(h) && k !== 'count' ? esc(unitWords(S.enteredOf(h).qty, S.enteredOf(h).unit)) : '')}
      ${row('Unidades movidas', h.quantity != null ? `${fmt(h.quantity)}` : '')}
      ${row('Stock', h.before != null && h.after != null ? `${fmt(h.before)} → ${fmt(h.after)} ${esc(h.unit || '')}` : '')}
      ${row(h.contact?.kind === 'proveedor' ? 'Proveedor' : 'Cliente', h.contact ? esc(h.contact.name) : '')}
      ${(rem => row('Comprobante', rem ? `<a href="#" class="link" data-open-remito="${esc(rem.id)}">${esc(S.remitoCode(rem))}${rem.priced && S.pricesOn() ? ` · ${rem.kind === 'entrada' ? 'compra' : 'venta'} ${remMoney(rem, rem.total)}` : ''}</a>${rem.voided ? ' <span class="badge badge-danger">Anulado</span>' : ''}` : ''))(S.remitoOfEntry(h.id))}
      ${row('Registrado por', h.by ? `@${esc(h.by)}` : 'Sin usuario (modo local)')}
      ${row('Cómo', esc(S.sourceOf(h)))}
      ${row('Tarea', h.stockType ? esc(S.stockTypeLabel(h.stockType)) : '')}
      ${row('Fecha y hora', full(h.at))}
      ${row('Cargado', h.recordedAt ? `${full(h.recordedAt)} <span class="muted">(con otra fecha)</span>` : '')}
      ${row('Nota', h.note && k !== 'fix' ? esc(S.cleanSource(h.note)) : '')}
      ${row('Corrige a', target ? `<a href="#" class="link" data-goto-move="${esc(target.id)}">${esc(target.action)} del ${esc(dateTimeOf(target.at))}</a>` : '')}
      ${row('Motivo', k === 'fix' && h.note ? esc(h.note.replace(/^.*?:\s(?=[^:]*$)/, '')) : '')}
    </dl>
    ${h.voided ? `<div class="notice danger detail-status">${icon('x')}<span><b>Anulado</b>${h.voided.by ? ` por @${esc(h.voided.by)}` : ''} el ${full(h.voided.at)}<br>Motivo: ${esc(h.voided.reason)}</span></div>` : ''}
    ${corr ? `<div class="notice warn detail-status">${icon('edit')}<span><b>Corregido</b>${corr.by ? ` por @${esc(corr.by)}` : ''} el ${full(corr.at)}: de ${esc(unitWords(corr.from?.qty ?? h.quantity, corr.from?.unit || 'unidades'))} a ${esc(k === 'count' ? unitWords(corr.to.after, h.unit || 'unidades') : unitWords(corr.to.qty, corr.to.unit))}.<br>Motivo: ${esc(corr.reason)}</span></div>` : ''}`;
  byId('mvFix').hidden = !canFix(h);
  byId('mvProduct').hidden = !h.sku || !canManage();
  if (!byId('moveDialog').open) byId('moveDialog').showModal();
}

let viewingRemito = null;
// Dólar blue del día de la venta y lo que fue en dólares (ganancia real). Con precios en dólares no hace falta.
function blueRow(r) {
  if (!S.isSale(r) || S.remitoCurrency(r) === 'USD') return '';
  if (!r.blue?.rate) return `<dt>Dólar blue</dt><dd class="muted">Todavía sin cotización: se completa sola al abrir la app con internet.</dd>`;
  const usd = r.fx?.rate === r.blue.rate ? '' : ` · ${moneyIn(S.toUsd(r, r.total), 'USD')}`;
  return `<dt>Dólar blue</dt><dd>${moneyIn(r.blue.rate, 'ARS')} (venta)${usd} <span class="muted">· ${r.blue.src === 'venta' ? 'al momento de la venta' : `del ${esc(new Date(r.at).toLocaleDateString('es-AR'))}`}</span></dd>`;
}
function openRemitoView(id) {
  const r = state.extra.remitos.find(x => x.id === id);
  if (!r) return;
  viewingRemito = id;
  const units = r.lines.reduce((s, l) => s + num(l.units), 0), priced = r.priced && S.pricesOn();
  // Movimientos de la venta: tocando un producto se abre el suyo (para verlo o corregirlo).
  const entries = new Set(r.entryIds || []), mine = state.history.filter(h => entries.has(h.id));
  const moveOf = sku => mine.find(h => h.sku === sku)?.id;
  byId('rvTitle').textContent = `${S.remitoCode(r)} · ${priced ? (r.kind === 'entrada' ? 'Compra' : 'Venta') : r.kind === 'entrada' ? 'Entrada' : 'Salida'}`;
  byId('rvVoid').hidden = !!r.voided || !canManage();
  byId('rvSub').textContent = `${r.contact?.name || 'Sin cliente'} · ${dateTimeOf(r.at)}`;
  byId('rvBody').innerHTML = `
    <dl class="detail-kv" style="margin-bottom:14px">
      <dt>${r.kind === 'entrada' ? 'Proveedor' : 'Cliente'}</dt><dd>${esc(r.contact?.name || 'Sin cliente')}</dd>
      ${r.contact?.doc ? `<dt>CUIT / DNI</dt><dd>${esc(r.contact.doc)}</dd>` : ''}
      ${r.phone || r.contact?.phone ? `<dt>WhatsApp</dt><dd>${esc(r.phone || r.contact.phone)}</dd>` : ''}
      ${r.recordedAt ? `<dt>Cargada</dt><dd>${esc(dateTimeOf(r.recordedAt))} <span class="muted">(con fecha del ${esc(new Date(r.at).toLocaleDateString('es-AR'))})</span></dd>` : ''}
      ${r.contact?.address ? `<dt>Dirección</dt><dd>${esc(r.contact.address)}</dd>` : ''}
      <dt>${priced ? 'Mercadería' : 'Total'}</dt><dd>${fmt(units)} unidades (${fmt(units / 12)} docenas)</dd>
      ${priced ? `<dt>Subtotal</dt><dd>${remMoney(r, r.subtotal)}</dd>${r.discount ? `<dt>Descuento</dt><dd>${fmt(r.discount)} % (−${remMoney(r, r.subtotal - r.total)})</dd>` : ''}<dt>Total</dt><dd><b>${remMoney(r, r.total)}</b>${r.fx?.rate ? ` <span class="muted">(${moneyIn(r.total / r.fx.rate, 'USD')})</span>` : ''}</dd>${r.fx?.rate ? `<dt>Cotización</dt><dd>${moneyIn(r.fx.rate, 'ARS')} por dólar${r.fx.source ? ` · ${esc(r.fx.source)}` : ''}</dd>` : ''}${blueRow(r)}${r.payment ? `<dt>Forma de pago</dt><dd>${esc(S.PAYMENTS[r.payment] || r.payment)}</dd>` : ''}` : ''}
      ${r.by ? `<dt>Preparado por</dt><dd>@${esc(r.by)}</dd>` : ''}
      ${r.note ? `<dt>Observaciones</dt><dd>${esc(r.note)}</dd>` : ''}
    </dl>
    ${r.voided ? `<div class="notice danger" style="margin-bottom:14px">${icon('x')}<span><b>Anulado</b>${r.voided.by ? ` por @${esc(r.voided.by)}` : ''} el ${esc(dateTimeOf(r.voided.at))}<br>Motivo: ${esc(r.voided.reason)}</span></div>` : ''}
    <div class="table-wrap"><table class="table rv-lines${priced ? ' rm-priced' : ''}"><thead><tr><th>Código</th><th>Producto</th><th class="num">Cantidad</th>${priced ? '<th class="num">Precio</th><th class="num">Importe</th>' : ''}</tr></thead><tbody>
      ${r.lines.map(l => `<tr ${moveOf(l.sku) ? `data-rv-move="${esc(moveOf(l.sku))}" tabindex="0" title="Ver o corregir este movimiento"` : ''}><td><b class="code">${esc(l.sku)}</b></td><td style="white-space:normal">${esc(l.name || '—')}${l.serials?.length ? `<div class="small muted">${l.serials.length} etiqueta${l.serials.length === 1 ? '' : 's'} numerada${l.serials.length === 1 ? '' : 's'}</div>` : ''}</td><td class="num">${fmt(l.qty)} ${esc(l.unit)}<div class="small muted">${fmt(l.units)} u.</div></td>${priced ? `<td class="num">${l.price ? `${remMoney(r, l.price)}<div class="small muted">${S.PRICE_PER[l.per] || ''}</div>` : '—'}</td><td class="num">${remMoney(r, l.amount)}</td>` : ''}</tr>`).join('')}
    </tbody></table></div>
    ${mine.length ? '<p class="hint" style="margin-top:8px">Tocá un producto para ver o corregir su movimiento.</p>' : ''}`;
  // El número se puede cambiar para mandarlo a otra persona; arranca con el del cliente.
  byId('rvPhone').value = r.phone || r.contact?.phone || '';
  const share = canSharePdf();
  byId('rvSendHint').textContent = `Se abre el chat con el detalle y un link para ver y descargar el PDF.${share ? ' Para mandar el archivo PDF, tocá "Compartir".' : ''}`;
  byId('rvShare').hidden = !share;
  byId('remitoView').showModal();
}
// En el celular se puede mandar el archivo PDF con el menú de compartir del teléfono.
const canSharePdf = () => { try { return matchMedia('(pointer: coarse)').matches && !!navigator.canShare?.({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] }); } catch { return false; } };
// Manda el comprobante al número escrito (puede ser otro distinto al del cliente).
async function sendRemitoTo(e) {
  e?.preventDefault();
  const r = state.extra.remitos.find(x => x.id === viewingRemito);
  if (!r) return;
  const raw = txt(byId('rvPhone').value), phone = waNumber(raw);
  if (!raw) { toast('Escribí el número de WhatsApp al que querés mandarlo.', 'warn'); byId('rvPhone').focus(); return; }
  if (!phone) { toast('Revisá el número: escribilo con característica, por ejemplo 11 2345 6789.', 'error'); byId('rvPhone').focus(); shake(byId('rvWa')); return; }
  // Si el cliente no tenía número, queda guardado para la próxima.
  const c = r.contact?.id && S.findContact(r.contact.id);
  if (c && !c.phone) S.saveContact({ ...c, phone: raw });
  const btn = byId('rvWa');
  busy(btn, true);
  try {
    const how = await shareRemito({ ...r, phone }, remitoOpts());
    sentToast(r, how);
  } catch (er) { toast(er.message || 'No se pudo generar el PDF.', 'error'); }
  finally { busy(btn, false); }
}

// =========================================================
// Clientes y proveedores
// =========================================================
const kindForOp = op => (op === 'sumar' ? 'proveedor' : 'cliente');
// Busca el contacto por nombre; si no existe, lo crea (así se carga rápido desde la pistola o la voz).
function resolveContact(name, op) {
  const n = txt(name);
  if (!n) return null;
  const kind = kindForOp(op);
  const found = S.findContactByName(n, kind) || S.findContactByName(n);
  if (found) return found;
  const r = S.saveContact({ name: n, kind });
  if (r.ok) toast(`${S.CONTACT_KINDS[kind]} nuevo: ${r.contact.name}. Podés completar sus datos en Clientes.`, 'info');
  return r.ok ? r.contact : null;
}
const sessionContact = () => (prefs.scanOp === 'establecer' ? null : resolveContact(session.contactName, prefs.scanOp));
function updateContactLabels() {
  const f = prefs.formOp, s = prefs.scanOp;
  byId('fContactField').hidden = f === 'establecer';
  byId('fContactLabel').textContent = f === 'sumar' ? 'Proveedor (de quién entra)' : 'Cliente (a quién sale)';
  byId('fContact').placeholder = f === 'sumar' ? 'Elegí o escribí un proveedor (opcional)' : 'Elegí o escribí un cliente (opcional)';
  byId('scanContactField').hidden = s === 'establecer';
  byId('scanContactLabel').textContent = s === 'sumar' ? '¿De qué proveedor viene?' : '¿Para qué cliente es?';
  byId('scanContact').placeholder = s === 'sumar' ? 'Escribí o elegí el proveedor' : 'Escribí o elegí el cliente';
  byId('kContact').placeholder = s === 'sumar' ? 'Proveedor (opcional)' : 'Cliente (opcional)';
}
function setSessionContact(name, from) {
  session.contactName = name;
  if (from !== 'scan') byId('scanContact').value = name;
  if (from !== 'kiosk') byId('kContact').value = name;
}

// Diálogo de contacto: devuelve el contacto guardado (o null si se cancela).
let contactResolve = null, editingContact = null;
function openContact(contact = null, kind = 'cliente', preset = '') {
  editingContact = contact;
  const k = contact?.kind || kind;
  segmented(byId('ctdKind'), k);
  byId('ctdKind').dataset.value = k;
  byId('ctdTitle').textContent = contact ? `Editar ${S.CONTACT_KINDS[k].toLowerCase()}` : `Nuevo ${S.CONTACT_KINDS[k].toLowerCase()}`;
  byId('ctdName').value = contact?.name || preset;
  byId('ctdPhone').value = contact?.phone || '';
  byId('ctdDoc').value = contact?.doc || '';
  byId('ctdAddress').value = contact?.address || '';
  byId('ctdNote').value = contact?.note || '';
  byId('ctdDelete').hidden = !contact;
  byId('contactDialog').showModal();
  setTimeout(() => byId('ctdName').focus(), 60);
  return new Promise(res => { contactResolve = res; });
}
function saveContactForm(e) {
  e.preventDefault();
  const r = S.saveContact({ id: editingContact?.id, kind: byId('ctdKind').dataset.value, name: byId('ctdName').value, phone: byId('ctdPhone').value, doc: byId('ctdDoc').value, address: byId('ctdAddress').value, note: byId('ctdNote').value });
  if (!r.ok) { toast(r.error, 'error'); shake(byId('ctdSave')); return; }
  const res = contactResolve; contactResolve = null;
  byId('contactDialog').close();
  toast(`${S.CONTACT_KINDS[r.contact.kind]} guardado: ${r.contact.name}`);
  res?.(r.contact);
}

const ct = { kind: 'cliente', q: '', filter: null };
function contactStats(c) {
  let units = 0, moves = 0, last = null;
  for (const h of state.history) {
    if (h.contact?.id !== c.id || h.voided) continue;
    moves++; units += S.effectiveQty(h); if (!last || h.at > last) last = h.at;
  }
  const mine = state.extra.remitos.filter(r => r.contact?.id === c.id);
  return { units, moves, last, remitos: mine.length, amount: mine.filter(r => r.priced && !r.voided).reduce((s, r) => s + remitoIn(r), 0) };
}
function renderContacts() {
  if (currentView !== 'clientes') return;
  segmented(byId('ctKind'), ct.kind);
  const q = ct.q.toLocaleLowerCase('es-AR');
  const list = S.contacts(ct.kind).filter(c => !q || [c.name, c.phone, c.doc, c.address].some(v => String(v || '').toLocaleLowerCase('es-AR').includes(q)));
  byId('ctList').innerHTML = list.length ? list.map(c => {
    const st = canManage() ? contactStats(c) : null, phone = waNumber(c.phone);
    return `<div class="contact-row ${ct.filter === c.id ? 'on' : ''}" data-contact="${esc(c.id)}">
      <span class="avatar">${esc(initials(c.name))}</span>
      <div class="grow"><strong>${esc(c.name)}</strong><span>${esc([c.phone, c.doc && `CUIT/DNI ${c.doc}`].filter(Boolean).join(' · ') || 'Sin datos de contacto')}</span>
        ${st ? `<span class="contact-stat">${st.moves ? `${fmt(st.units)} u. ${c.kind === 'proveedor' ? 'recibidas' : 'vendidas'}${S.pricesOn() && st.amount ? ` · ${repMoney(st.amount)} en ${c.kind === 'proveedor' ? 'compras' : 'ventas'}` : ''} · ${st.remitos} remito${st.remitos === 1 ? '' : 's'} · último ${relTime(st.last)}` : 'Sin movimientos todavía'}</span>` : ''}</div>
      ${phone ? `<a class="icon-btn" href="${waLink(phone, `Hola ${c.name}`)}" target="_blank" rel="noopener noreferrer" title="Escribir por WhatsApp">${icon('whatsapp')}</a>` : ''}
      <button class="icon-btn" type="button" data-ct="remitos" title="Ver sus remitos">${icon('file')}</button>
      <button class="icon-btn" type="button" data-ct="edit" title="Editar">${icon('edit')}</button></div>`;
  }).join('') : emptyState('users', ct.q ? 'Sin resultados' : `Todavía no hay ${ct.kind === 'cliente' ? 'clientes' : 'proveedores'}`, ct.q ? 'Probá otra búsqueda.' : 'Creálos acá o escribí un nombre al registrar una salida o un ingreso.');
  renderRemitosList();
}
function renderRemitosList() {
  const c = ct.filter && S.findContact(ct.filter);
  const list = state.extra.remitos.filter(r => !c || r.contact?.id === c.id).slice(0, 60);
  byId('ctRemitosSub').innerHTML = c ? `De <b>${esc(c.name)}</b> · <a href="#" class="link" data-ct-all>ver todos</a>` : 'Los últimos remitos emitidos';
  byId('ctRemitos').innerHTML = list.length ? list.map(r => {
    const units = r.lines.reduce((s, l) => s + num(l.units), 0);
    const kind = r.priced ? (r.kind === 'entrada' ? 'Compra' : 'Venta') : r.kind === 'entrada' ? 'Entrada' : 'Salida';
    return `<div class="remito-row ${r.voided ? 'is-voided' : ''}" data-remito="${esc(r.id)}"><div class="grow"><strong>${esc(S.remitoCode(r))} · ${esc(r.contact?.name || 'Sin cliente')}${r.priced && S.pricesOn() ? ` · ${remMoney(r, r.total)}` : ''}${r.voided ? ' <span class="badge badge-danger">Anulado</span>' : ''}</strong>
      <span>${kind} · ${fmt(units)} u. en ${r.lines.length} artículo${r.lines.length === 1 ? '' : 's'}${r.payment ? ` · ${esc(S.PAYMENTS[r.payment] || '')}` : ''} · ${esc(dateTimeOf(r.at))}${r.by ? ` · @${esc(r.by)}` : ''}</span></div>
      <button class="icon-btn" type="button" data-rm="pdf" title="Descargar PDF">${icon('download')}</button>
      <button class="icon-btn" type="button" data-rm="wa" title="Enviar por WhatsApp">${icon('whatsapp')}</button></div>`;
  }).join('') : emptyState('file', 'Sin remitos', 'Se generan desde Escanear, el modo mostrador o al registrar una salida con cliente.');
}

// =========================================================
// Remitos
// =========================================================
const remitoOpts = () => { const s = cloud.getSession(); return { business: s?.business || '', owner: s?.owner?.full_name || s?.fullName || '', doc: S.docSettings(), link: receiptLink }; };
// Link público para ver y descargar el PDF del comprobante (/c/<token>). null si no hay sesión o conexión.
const receiptUrl = k => (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? new URL(`./comprobante.html?c=${k}`, location.href).href : new URL(`/c/${k}`, location.href).href);
async function receiptLink(r) {
  const token = cloud.getSession()?.token;
  if (!token) return null;
  const { entryIds, ...snap } = r;
  const res = await Promise.race([cloud.rpc('sv_receipt_link', { p_token: token, p_remito: snap }), new Promise(ok => setTimeout(() => ok(null), 6000))]);
  return res?.link ? receiptUrl(res.link) : null;
}
// Después de abrir el chat con el link: en el celular se puede mandar además el PDF como archivo.
function sentToast(remito, how) {
  const code = S.remitoCode(remito);
  const msg = how === 'chat-link' ? `${code}: se abrió WhatsApp con el detalle y el link del PDF`
    : how === 'chat' ? `${code}: se abrió WhatsApp con el detalle (sin conexión no se pudo crear el link del PDF)`
    : how === 'downloaded' ? `${code} descargado. Adjuntalo en el chat de WhatsApp que se abrió.` : `${code} compartido`;
  const file = (how === 'chat-link' || how === 'chat') && canSharePdf();
  toast(msg, file ? { actionLabel: 'Mandar PDF', duration: 9000, action: () => sharePdfFile(remito, remitoOpts()).catch(er => toast(er.message || 'No se pudo generar el PDF.', 'error')) } : 'info');
}
// Agrupa lecturas por código: una línea por producto, con las etiquetas numeradas que se escanearon.
function linesFromMoves(moves) {
  const map = new Map();
  for (const m of moves) {
    const it = S.findByCode(m.sku);
    const l = map.get(m.sku) || { sku: m.sku, name: it ? productName(it) : '', units: 0, serials: [], stock: it?.unitName || 'unidades' };
    l.units += num(m.units);
    if (m.price != null) l.price = m.price; // precio cambiado solo para esta venta
    if (m.serial) l.serials.push(m.serial);
    map.set(m.sku, l);
  }
  return [...map.values()].map(l => {
    const dozens = l.stock === 'unidades' && l.units >= 12 && l.units % 12 === 0;
    const qty = dozens ? l.units / 12 : l.units;
    const unit = dozens ? (qty === 1 ? 'docena' : 'docenas') : l.stock === 'unidades' ? (qty === 1 ? 'unidad' : 'unidades') : S.unitLabel(l.stock);
    return { sku: l.sku, name: l.name, serials: l.serials, units: l.units, qty, unit, ...(l.price != null ? { price: l.price } : {}) };
  });
}
const feedMoves = op => session.feed.filter(f => !f.undone && f.op === op && (f.entryId || f.pending)).map(f => ({ sku: f.sku, units: f.amount, serial: f.serial, entryId: f.entryId, price: session.prices.get(f.itemId) }));
const liveFeed = () => session.feed.filter(f => !f.undone);

function resetSession() {
  Object.assign(session, { reads: 0, units: 0, products: new Set(), counted: new Set(), serials: new Set(), aliases: new Map(), prices: new Map(), feed: [] });
  feedPriceEdit = null;
  setSessionContact('');
  byId('scanDate').value = todayKey(); // la próxima vuelve a hoy, para no cargar otro día sin querer
  renderScanDate();
  byId('scanLast').innerHTML = '';
  const k = byId('kResult');
  k.className = 'kiosk-result';
  k.innerHTML = '<p class="kiosk-hint">Listo. Disparale a la etiqueta con la pistola.</p>';
  renderScanSession();
}
// Paso 4: terminar la salida/entrada (resumen + remito) o el conteo.
async function finishScan() {
  const live = liveFeed(), m = scanMode();
  if (!live.length) return toast('Todavía no escaneaste nada.', 'warn');
  const units = live.reduce((s, f) => s + f.amount, 0), products = new Set(live.map(f => f.itemId)).size;
  if (prefs.scanOp === 'establecer') {
    const ok = await ask({ title: 'Terminar el conteo', message: `Contaste ${fmt(products)} producto${products === 1 ? '' : 's'} en ${fmt(live.length)} lectura${live.length === 1 ? '' : 's'}. El stock ya quedó actualizado.`, confirm: 'Terminar conteo', cancel: 'Seguir contando' });
    if (ok) { resetSession(); toast(`Conteo terminado: ${fmt(products)} producto${products === 1 ? '' : 's'}`); }
    focusKioskOrScan();
    return;
  }
  // En el comprobante, los productos van en el orden en que se escanearon (la lista de la pantalla va al revés).
  openRemito({ kind: prefs.scanOp === 'sumar' ? 'entrada' : 'salida', moves: feedMoves(prefs.scanOp).reverse(), contactName: session.contactName, priced: !!saleKind(), finish: { name: m.name, reads: live.length, units, products } });
}
// Cierra la sesión después de terminar y deja todo listo para la próxima.
function endScanSession(remito) {
  const f = pendingRemito?.finish;
  if (!f) return;
  pendingRemito.finish = null;
  resetSession();
  toast(`${cap(f.name)} terminada: ${fmt(f.reads)} lectura${f.reads === 1 ? '' : 's'} · ${fmt(f.units)} unidades${remito ? ` · ${S.remitoCode(remito)}` : ''}${remito?.priced ? ` · ${remMoney(remito, remito.total)}` : ''}`);
  setTimeout(focusKioskOrScan, 200);
}

let pendingRemito = null;
// priced: con precios (venta si es salida, compra si es entrada). Se puede cambiar dentro del diálogo.
// order: { id, number } cuando la venta sale de un pedido de la tienda (el stock se descuenta al guardar o enviar).
function openRemito({ kind, moves, contactName = '', finish = null, priced = null, order = null }) {
  if (!moves.length) return toast('No hay productos para el remito.', 'warn');
  const pk = kind === 'entrada' ? 'compra' : 'venta';
  // Cada línea arranca con el precio guardado del producto; se puede cambiar solo para este comprobante.
  // Venta con cobro en pesos: cada línea arranca con el precio en pesos (fijo o dólares × blue) y se puede corregir.
  const cur = saleCur(pk), fx = cur !== S.currency() ? S.fxNow() : null;
  // En un pedido, el precio que mostró la tienda (puede ser de oferta) no se ofrece guardar como precio fijo.
  const lines = linesFromMoves(moves).map(l => { const it = S.findByCode(l.sku), p = salePrice(it, pk); return { ...l, per: p?.per || newPricePer(it), price: l.price ?? p?.price ?? null, stored: order && l.price != null ? l.price : p?.price ?? null }; });
  // Venta sin confirmar: el stock se descuenta al guardar o enviar el comprobante.
  const cart = finish && kind === 'salida' && cartPending().length > 0;
  pendingRemito = { kind, pk, cur, fx, lines, cart, entryIds: moves.map(m => m.entryId).filter(Boolean), created: null, finish, discount: 0, payment: '',
    order: order ? { ...order, applied: false } : null,
    priced: S.pricesOn() && (priced ?? (kind === 'entrada' ? prefs.buyIn : prefs.saleOut)) };
  byId('rmTitle').textContent = finish ? `Terminar ${finish.name}` : kind === 'entrada' ? 'Remito de entrada' : 'Remito de salida';
  byId('rmSub').textContent = `Comprobante ${S.remitoCode({ number: state.extra.remitoSeq + 1 })} · ${new Date().toLocaleDateString('es-AR')}`;
  byId('rmCancel').textContent = finish ? 'Seguir escaneando' : 'Cancelar';
  byId('rmContactLabel').textContent = kind === 'entrada' ? 'Proveedor' : 'Cliente';
  byId('rmContact').value = contactName;
  byId('rmNote').value = '';
  byId('rmPhone').value = '';
  delete byId('rmPhone').dataset.auto;
  fillRemitoPhone();
  // Fecha: se puede cambiar solo en una venta que todavía no descontó el stock (así la venta y sus salidas quedan
  // en ese día). Si el stock ya se movió, el comprobante lleva la fecha elegida en Escanear.
  byId('rmDateField').hidden = !pendingRemito.cart;
  byId('rmDate').max = todayKey();
  byId('rmDate').value = (finish && byId('scanDate').value) || todayKey();
  if (finish && !pendingRemito.cart) pendingRemito.at = scanAt() || null;
  renderRemitoDate();
  byId('rmPriced').checked = pendingRemito.priced;
  byId('rmPricedLabel').textContent = kind === 'entrada' ? 'Es una compra: registrar costos' : 'Es una venta: precios y total';
  renderRemitoLines();
  byId('remitoDialog').showModal();
}
// WhatsApp del cliente elegido: se completa solo, salvo que ya se haya escrito otro número.
function fillRemitoPhone() {
  const f = byId('rmPhone'), name = txt(byId('rmContact').value), c = name && (S.findContactByName(name, kindForOp(pendingRemito?.kind === 'entrada' ? 'sumar' : 'restar')) || S.findContactByName(name));
  if (txt(f.value) && !f.dataset.auto) return;
  f.value = c?.phone || '';
  if (f.value) f.dataset.auto = '1'; else delete f.dataset.auto;
}
const todayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Fecha elegida para la venta: null = ahora (hoy); false si no es válida.
// Fecha de un campo (AAAA-MM-DD) como momento del movimiento: null = hoy (ahora); false si es futura.
// Otro día: esa fecha con la hora actual, para que el orden dentro del día se mantenga.
function dateAt(input) {
  const v = input.value;
  if (!v || v === todayKey()) return null;
  if (v > todayKey()) { toast('La fecha no puede ser futura.', 'error'); input.focus(); return false; }
  const [y, m, d] = v.split('-').map(Number), now = new Date();
  return new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds()).toISOString();
}
const dayName = v => new Date(`${v}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'numeric' });
const saleAt = () => (byId('rmDateField').hidden ? null : dateAt(byId('rmDate')));
function renderRemitoDate() {
  const v = byId('rmDate').value, past = !byId('rmDateField').hidden && v && v < todayKey();
  byId('rmDateHint').textContent = past ? `Queda como venta del ${dayName(v)}. En el historial se ve que la cargaste hoy.` : '';
  const at = past ? new Date(`${v}T12:00:00`) : pendingRemito?.at ? new Date(pendingRemito.at) : new Date();
  byId('rmSub').textContent = `Comprobante ${S.remitoCode({ number: state.extra.remitoSeq + 1 })} · ${at.toLocaleDateString('es-AR')}`;
}
// Fecha de Escanear (paso 2): por defecto hoy. Si se elige otro día, las salidas/entradas quedan con esa fecha.
const scanAt = () => (prefs.scanOp === 'establecer' ? null : dateAt(byId('scanDate')));
function renderScanDate() {
  const f = byId('scanDate'), v = f.value, past = v && v < todayKey();
  f.max = todayKey();
  byId('scanDateWrap').classList.toggle('past', !!past);
  byId('scanDateHint').innerHTML = past ? `${icon('alert', 'sm')}Se registra con fecha del <b>${esc(dayName(v))}</b>` : '';
}
function renderRemitoLines() {
  const r = pendingRemito, priced = r.priced && S.pricesOn(), units = r.lines.reduce((s, l) => s + l.units, 0);
  byId('rmFinish').hidden = !r.finish && !priced && !r.order;
  byId('rmFinish').innerHTML = `${icon('check')}${r.cart ? `Confirmar ${r.pk} sin enviar` : priced ? `Guardar ${r.pk} sin enviar` : r.order ? 'Guardar remito sin enviar' : 'Terminar sin remito'}`;
  const serialNote = l => (l.serials.length ? `<div class="small muted">${l.serials.length} etiqueta${l.serials.length === 1 ? '' : 's'} numerada${l.serials.length === 1 ? '' : 's'}</div>` : '');
  byId('rmLines').innerHTML = priced
    ? `<div class="table-wrap"><table class="table rm-priced"><thead><tr><th>Código</th><th>Producto</th><th class="num">Cantidad</th><th class="num">Precio</th><th class="num">Importe</th></tr></thead><tbody>
      ${r.lines.map((l, i) => `<tr><td><b class="code">${esc(l.sku)}</b></td><td>${esc(l.name || '—')}${serialNote(l)}</td><td class="num">${fmt(l.qty)} ${esc(l.unit)}</td>
        <td class="num"><input class="input money rm-price ${l.price ? '' : 'has-error'}" data-line="${i}" inputmode="decimal" value="${l.price ? fmt(l.price) : ''}" placeholder="${r.cur === 'USD' ? 'US$' : '$'} 0" aria-label="Precio de ${esc(l.sku)} ${S.PRICE_PER[l.per]}"><div class="small muted">${S.PRICE_PER[l.per]}</div></td>
        <td class="num" id="rmAmt${i}"></td></tr>`).join('')}
      </tbody></table></div>`
    : `<div class="table-wrap"><table class="table"><thead><tr><th>Código</th><th>Producto</th><th class="num">Cantidad</th><th class="num">Unidades</th></tr></thead><tbody>
      ${r.lines.map(l => `<tr><td><b class="code">${esc(l.sku)}</b></td><td>${esc(l.name || '—')}${serialNote(l)}</td><td class="num">${fmt(l.qty)} ${esc(l.unit)}</td><td class="num">${fmt(l.units)}</td></tr>`).join('')}
      </tbody></table></div><p class="hint" style="text-align:right">Total: <b>${fmt(units)} unidades</b> (${fmt(units / 12)} docenas)</p>`;
  byId('rmTotals').innerHTML = priced
    ? `<div class="rm-totals">
        <div class="field"><label for="rmDiscount">Descuento %</label><input id="rmDiscount" class="input" inputmode="decimal" placeholder="0" value="${r.discount ? fmt(r.discount) : ''}"></div>
        <div class="field"><label for="rmPayment">Forma de pago</label><select id="rmPayment" class="input"><option value="">Sin indicar</option>${Object.entries(S.PAYMENTS).map(([v, l]) => `<option value="${v}" ${v === r.payment ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div class="rm-total"><span id="rmSubRow"></span><strong id="rmTotal"></strong></div>
      </div>
      <div id="rmPriceWarn"></div>
      <label class="switch" id="rmSavePricesWrap" hidden><input type="checkbox" id="rmSavePrices" checked><span class="track"></span><span>Guardar los precios cambiados como precio fijo del producto (si lo apagás, valen solo para esta venta)</span></label>`
    : '';
  updateRemitoTotals();
}
// Recalcula importes y total sin redibujar la tabla (para no perder el foco mientras se escribe).
function updateRemitoTotals() {
  const r = pendingRemito, priced = r?.priced && S.pricesOn();
  const finishSummary = f => `<b>${fmt(f.reads)} lectura${f.reads === 1 ? '' : 's'}</b> · ${fmt(f.units)} unidades de ${fmt(f.products)} producto${f.products === 1 ? '' : 's'}`;
  const orderNote = r.order && !r.order.applied ? `<b>Pedido N.º ${fmt(r.order.number)} de la tienda.</b> Todavía no se descontó nada: <b>al guardar o enviar</b> se descuenta del stock.` : '';
  if (!priced) {
    byId('rmSummary').innerHTML = orderNote ? `<div class="mode-banner danger">${icon('send')}<span>${orderNote}</span></div>` : r.finish ? `<div class="mode-banner ${r.kind === 'entrada' ? 'success' : 'danger'}">${icon(r.kind === 'entrada' ? 'arrow-in' : 'arrow-out')}<span>${finishSummary(r.finish)}. El stock ya está ${r.kind === 'entrada' ? 'sumado' : 'descontado'}; ahora elegí si querés el remito.</span></div>` : '';
    return;
  }
  let sub = 0, missing = 0, changed = 0;
  r.lines.forEach((l, i) => {
    const a = l.price ? S.lineAmount(l.units, l.price, l.per) : 0;
    sub += a;
    if (!l.price) missing++;
    if (l.price && l.price !== l.stored) changed++;
    const c = byId(`rmAmt${i}`);
    if (c) c.textContent = l.price ? moneyIn(a, r.cur) : '—';
  });
  sub = round2(sub);
  const total = round2(sub * (1 - r.discount / 100));
  const m = n => moneyIn(n, r.cur), usd = r.fx?.rate ? ` · ${moneyIn(total / r.fx.rate, 'USD')} (dólar a ${moneyIn(r.fx.rate, 'ARS')})` : '';
  byId('rmSubRow').innerHTML = r.discount ? `Subtotal ${m(sub)} · descuento ${fmt(r.discount)} % (−${m(sub - total)})` : 'Total';
  byId('rmTotal').textContent = m(total);
  byId('rmPriceWarn').innerHTML = missing ? `<div class="notice warn">${icon('alert')}<span>${missing === 1 ? 'Un producto no tiene' : `${missing} productos no tienen`} ${r.pk === 'compra' ? 'costo' : 'precio'}: escribilo en la tabla o se registra en $ 0.</span></div>` : '';
  byId('rmSavePricesWrap').hidden = !changed || !canManage();
  byId('rmSummary').innerHTML = `<div class="mode-banner ${r.kind === 'entrada' ? 'success' : 'danger'}">${icon('cash')}<span>${r.finish ? `${finishSummary(r.finish)} · ` : ''}<b>${cap(r.pk)} por ${m(total)}</b>${usd}. ${orderNote ? orderNote.replace(/^<b>[^<]*<\/b> /, '') : r.cart ? 'Todavía no se descontó nada: <b>al confirmar</b> (guardar o enviar) se descuenta del stock.' : r.finish ? `El stock ya está ${r.kind === 'entrada' ? 'sumado' : 'descontado'}.` : ''}</span></div>`;
}
// Confirma la venta: descuenta del stock todo lo reservado. Primero controla que alcance todo; si algo cambió
// (por ejemplo otra persona vendió lo mismo), no descuenta nada y avisa.
function commitCart(pr) {
  const list = cartPending();
  if (!list.length) return true;
  const at = saleAt();
  if (at === false) return false;
  const need = new Map();
  for (const f of list) need.set(f.itemId, (need.get(f.itemId) || 0) + f.amount);
  for (const [id, units] of need) {
    const it = S.findById(id);
    if (!it) { toast('Un producto de la venta ya no está en el inventario. Revertilo y volvé a confirmar.', 'error'); return false; }
    if (it.units < units) { toast(`Stock insuficiente de ${it.sku}: hay ${stockWords(it, it.units)} y la venta lleva ${stockWords(it, units)}. Corregí la venta antes de confirmar.`, 'error'); return false; }
  }
  const contact = resolveContact(byId('rmContact').value, 'restar');
  for (const f of [...list].reverse()) { // en el orden en que se escanearon
    const it = S.findById(f.itemId);
    const r = S.applyMovement({ sku: it.sku, qty: f.qty, unit: f.unitIn, stockType: prefs.task, operation: 'restar', source: f.note, keepDisplay: true, serial: f.serial || undefined, contact, at: at || undefined });
    if (!r.ok) { toast(r.error, 'error'); return false; }
    Object.assign(f, { pending: false, entryId: r.entryId, before: r.before, after: r.after });
  }
  pr.entryIds = feedMoves('restar').reverse().map(m => m.entryId).filter(Boolean);
  pr.cart = false;
  pr.at = at; // el comprobante lleva la misma fecha que las salidas
  return true;
}
function ensureRemito() {
  if (pendingRemito.created) return pendingRemito.created;
  const pr = pendingRemito, op = pr.kind === 'entrada' ? 'sumar' : 'restar';
  const phone = txt(byId('rmPhone').value);
  if (phone && !waNumber(phone)) { toast('Revisá el WhatsApp: escribilo con característica, por ejemplo 11 2345 6789.', 'error'); byId('rmPhone').focus(); return null; }
  if (pr.cart && !commitCart(pr)) return null;
  if (pr.order && !commitOrder(pr)) return null;
  // Venta/compra solo si hay precios activados y al menos un precio; si no, es un remito común.
  const sale = pr.priced && S.pricesOn() && pr.lines.some(l => l.price) ? { discount: pr.discount, payment: pr.payment } : null;
  const lines = pr.lines.map(({ stored, price, per, ...l }) => (sale ? { ...l, price, per } : l));
  const contact = resolveContact(byId('rmContact').value, op);
  // El número escrito queda guardado en el cliente si todavía no tenía uno.
  if (phone && contact && !contact.phone) S.saveContact({ ...contact, phone });
  const r = S.createRemito({ kind: pr.kind, contact, lines, note: byId('rmNote').value, entryIds: pr.entryIds, sale, currency: pr.cur, fx: pr.fx, at: pr.at || null, phone, blue: S.blueNow() });
  if (!r.ok) { toast(r.error, 'error'); return null; }
  pr.created = r.remito;
  if (pr.order) setOrderStatus(pr.order.id, 'done', r.remito.id, true);
  if (sale && canManage() && byId('rmSavePrices')?.checked && !byId('rmSavePricesWrap').hidden) {
    const field = pr.pk === 'compra' ? 'cost' : pr.cur !== S.currency() ? 'priceArs' : 'price';
    const n = S.setItemPrices(pr.lines.filter(l => l.price && l.price !== l.stored).map(l => ({ sku: l.sku, value: l.price, per: l.per })), field);
    if (n) toast(`${n} precio${n === 1 ? '' : 's'} guardado${n === 1 ? '' : 's'} en los productos`, 'info');
  }
  return r.remito;
}
// Pedido de la tienda: descuenta todo del stock recién al confirmar. Si algo no alcanza, no descuenta nada.
function commitOrder(pr) {
  if (pr.order.applied) return true;
  for (const l of pr.lines) {
    const it = S.findByCode(l.sku);
    if (!it) { toast(`${l.sku} ya no está en el inventario. Sacalo del pedido o volvé a cargarlo.`, 'error'); return false; }
    if (it.units < l.units) { toast(`Stock insuficiente de ${it.sku}: hay ${stockWords(it, it.units)} y el pedido lleva ${stockWords(it, l.units)}.`, 'error'); return false; }
  }
  const contact = resolveContact(byId('rmContact').value, 'restar'), ids = [];
  for (const l of pr.lines) {
    const it = S.findByCode(l.sku);
    const r = S.applyMovement({ sku: it.sku, qty: l.units, unit: it.unitName === 'unidades' ? 'unit' : S.inputUnitFor(it), stockType: prefs.task, operation: 'restar',
      source: `Pedido N.º ${pr.order.number} de la tienda`, keepDisplay: true, contact });
    if (!r.ok) { toast(r.error, 'error'); break; }
    ids.push(r.entryId);
  }
  pr.entryIds = ids;
  pr.order.applied = true;
  return ids.length > 0;
}
// Guardar la venta (o terminar sin remito) sin mandar ni descargar el PDF.
function finishWithoutSending() {
  const pr = pendingRemito;
  if (!pr) return;
  const sale = pr.priced && S.pricesOn();
  if (!sale && pr.cart && !commitCart(pr)) return;
  const rem = sale || pr.order ? ensureRemito() : pr.created;
  if ((sale || pr.order) && !rem) return;
  if (pr.finish) endScanSession(rem);
  else if (rem) toast(`${S.remitoCode(rem)} guardado${rem.priced ? ` · ${remMoney(rem, rem.total)}` : ''}`);
  byId('remitoDialog').close();
}
// Anular una venta, compra o remito (solo dueño). Opcionalmente revierte también la mercadería.
async function voidSale(id) {
  if (!ownerOnly('anular ventas o remitos')) return;
  const r = state.extra.remitos.find(x => x.id === id);
  if (!r || r.voided) return;
  const live = (r.entryIds || []).map(eid => state.history.find(h => h.id === eid)).filter(h => h && !h.voided);
  const what = r.priced ? (r.kind === 'entrada' ? 'la compra' : 'la venta') : 'el remito';
  const choice = await ask({
    title: `¿Anular ${what} ${S.remitoCode(r)}?`,
    message: `${r.priced ? `Total ${remMoney(r, r.total)}. Deja de sumar en los reportes. ` : ''}No se borra: queda tachado con tu usuario y el motivo.`,
    choices: [
      ...(live.length ? [{ label: r.kind === 'entrada' ? `Anular y sacar la mercadería del stock (${live.length} lectura${live.length === 1 ? '' : 's'})` : `Anular y devolver la mercadería al stock (${live.length} lectura${live.length === 1 ? '' : 's'})`, value: 'stock', primary: true }] : []),
      { label: live.length ? 'Anular solo el comprobante (el stock no cambia)' : 'Anular', value: 'only', primary: !live.length },
    ],
    cancel: 'No anular',
  });
  if (!choice) return;
  const reason = txt(prompt('Motivo de la anulación (por ejemplo: devolución, error de carga):', r.kind === 'entrada' ? 'Error de carga' : 'Devolución'));
  if (!reason) return toast('Para anular hay que escribir el motivo.', 'warn');
  let failed = 0;
  if (choice === 'stock') for (const h of live) if (!S.fixMovement(h.id, { remove: true, reason: `${reason} (${S.remitoCode(r)})` }).ok) failed++;
  const res = S.voidRemito(id, reason);
  if (!res.ok) return toast(res.error, 'error');
  byId('remitoView').close();
  toast(failed ? `${S.remitoCode(r)} anulado. ${failed} lectura${failed === 1 ? '' : 's'} no se pudo revertir (stock insuficiente): corregila desde el Historial.` : `${S.remitoCode(r)} anulado${choice === 'stock' ? ' y stock corregido' : ''}`, failed ? 'warn' : 'success');
}
async function sendRemito(e, mode) {
  e?.preventDefault();
  const btn = byId(mode === 'download' ? 'rmDownload' : 'rmSend'), remito = ensureRemito();
  if (!remito) return;
  busy(btn, true);
  try {
    if (mode === 'download') { await downloadRemito(remito, remitoOpts()); toast(`${S.remitoCode(remito)} descargado`); }
    else {
      const how = await shareRemito(remito, remitoOpts());
      // Si se canceló el envío, el diálogo queda abierto para reintentar (el remito ya está numerado).
      if (how === 'cancelled') { toast('Envío cancelado. Podés reintentar o descargar el PDF.', 'info'); return; }
      sentToast(remito, how);
    }
    endScanSession(remito);
    byId('remitoDialog').close();
  } catch (er) { toast(er.message || 'No se pudo generar el PDF.', 'error'); }
  finally { busy(btn, false); }
}
async function remitoAction(id, action) {
  const r = state.extra.remitos.find(x => x.id === id);
  if (!r) return;
  try {
    if (action === 'pdf') await downloadRemito(r, remitoOpts());
    else sentToast(r, await shareRemito(r, remitoOpts()));
  } catch (er) { toast(er.message || 'No se pudo generar el PDF.', 'error'); }
}

// =========================================================
// Reportes (solo la dueña)
// =========================================================
// period: hoy | ayer | 7 | 30 | 90 | mes | mes-ant | rango | 0 (todo) · from/to: "AAAA-MM-DD" si se eligen fechas
// group: cómo se agrupan las ventas (auto | day | month)
// open: productos con su historial de ventas desplegado.
const rp = { period: '30', from: '', to: '', user: '', group: 'auto', open: new Set() };
// Promedio por código en dólares: período propio, por defecto todas las ventas hasta hoy.
const rpAvg = { period: '0', from: '', to: '' };
const rpOpts = () => ({ ...R.periodRange(rp), user: rp.user, group: rp.group });
function renderReports() {
  if (currentView !== 'reportes' || !canManage()) return;
  byId('rpPeriod').value = rp.period;
  byId('rpRange').hidden = rp.period !== 'rango';
  if (rp.period === 'rango') { const { from, to } = R.periodRange(rp); byId('rpFrom').value = R.isoDay(from); byId('rpTo').value = R.isoDay(to - 1); }
  const users = [...new Set(state.history.map(h => h.by).filter(Boolean))].sort();
  byId('rpUser').innerHTML = `<option value="">Todo el equipo</option>${users.map(u => `<option value="${esc(u)}" ${u === rp.user ? 'selected' : ''}>@${esc(u)}</option>`).join('')}`;
  const r = R.computeReport(state, { ...rpOpts(), prices: S.pricesOn(), avg: rpAvg });
  byId('rpBody').innerHTML = state.history.length ? R.renderReport(r, { open: rp.open, avg: rpAvg, since: S.activityStart() }) : `<div class="card">${emptyState('layers', 'Todavía no hay datos', 'Los reportes se arman con los movimientos que registres.')}</div>`;
}

// =========================================================
// Modo mostrador: pantalla grande y simple para escanear
// =========================================================
function enterKiosk() {
  // El mostrador no hace conteos: si venía de un conteo con lecturas, se cierra antes.
  if (prefs.scanOp === 'establecer') { if (liveFeed().length) resetSession(); setScanOp('restar'); }
  segmented(byId('kOp'), prefs.scanOp);
  byId('kContact').value = session.contactName || '';
  renderKiosk();
  setTimeout(() => byId('kInput').focus({ preventScroll: true }), 80);
}
// Lista del mostrador: lo de esta venta (o salida/entrada) agrupado por producto, con importe y "Cambiar precio".
function renderKioskCart() {
  const live = liveFeed(), sk = saleKind(), cur = saleCur(sk || 'venta');
  byId('kCart').hidden = !live.length;
  byId('kiosk').classList.toggle('has-cart', live.length > 0);
  if (!live.length) { byId('kCartList').innerHTML = ''; return; }
  const groups = new Map();
  for (const f of live) { // la lista va de la última lectura a la primera
    const g = groups.get(f.itemId) || { f, units: 0 };
    g.units += f.amount;
    groups.set(f.itemId, g);
  }
  const name = scanMode().name;
  byId('kCartTitle').textContent = `Esta ${name}`;
  byId('kCartSub').innerHTML = cartPending().length ? `${icon('info', 'sm')}Todavía no se descontó nada: se descuenta al confirmar` : prefs.scanOp === 'restar' ? 'Ya descontado del stock' : prefs.scanOp === 'sumar' ? 'Ya sumado al stock' : 'Stock contado';
  byId('kCartList').innerHTML = [...groups.values()].map(({ f, units }) => {
    const it = S.findById(f.itemId), pr = sk ? linePrice(f, sk) : null, per = pr?.per || newPricePer(it);
    const qty = f.dz ? unitWords(units / 12, 'docenas') : unitWords(units, f.unit);
    const sug = sk === 'venta' && S.suggestedPrice(it);
    const edit = sk === 'venta' && feedPriceEdit === f.itemId
      ? `<span class="feed-price-edit"><input class="input money feed-price" data-feed-price="${esc(f.itemId)}" inputmode="decimal" value="${pr ? fmt(pr.price) : ''}" placeholder="${sug ? `Sugerido ${fmt(sug.price)}` : `${cur === 'USD' ? 'US$' : '$'} 0`}" aria-label="Precio de ${esc(f.sku)}"> <small>${S.PRICE_PER[per]}</small></span>${sug ? `<button type="button" class="link" data-use-suggest="${esc(f.itemId)}">Usar sugerido ${moneyIn(sug.price, cur)}</button>` : ''}`
      : sk === 'venta' ? `<button type="button" class="link feed-price-btn" data-price-edit="${esc(f.itemId)}">${icon('edit', 'sm')}Cambiar precio</button>` : '';
    return `<div class="kc-row">
      <div class="kc-info"><div><b class="mono">${esc(f.sku)}</b> <span>${esc(it ? productName(it) : f.name)}</span></div>
        <small>${esc(qty)}${pr ? ` · ${moneyIn(pr.price, cur)} ${S.PRICE_PER[per]}` : ''}${pr?.custom ? ' · <b class="warn">precio de esta venta</b>' : sk === 'venta' && it && priceNote(it, pr?.price) ? ` · ${esc(priceNote(it, pr?.price))}` : ''}</small>${edit}</div>
      <div class="kc-amt">${pr ? moneyIn(S.lineAmount(units, pr.price, pr.per), cur) : sk ? '<span class="warn">sin precio</span>' : ''}</div>
      <button type="button" class="icon-btn bordered" data-revert="${f.id}" title="Quitar una lectura" aria-label="Quitar una lectura de ${esc(f.sku)}">${icon('minus')}</button>
    </div>`;
  }).join('');
}
// Contadores del mostrador y botón "Terminar" (se comparten con Escanear).
function renderKiosk() {
  renderKioskCart();
  const live = liveFeed(), sq = sessionQty(live), m = scanMode();
  byId('kCount').textContent = fmt(live.length);
  byId('kUnits').textContent = fmt(sq.value);
  byId('kUnits').nextElementSibling.textContent = sq.label;
  byId('kUndo').disabled = !live.length;
  const verb = `Terminar ${m.name}`;
  byId('kRemito').disabled = byId('scanRemito').disabled = !live.length;
  byId('kFinishLabel').textContent = verb;
  const sm = sessionMoney();
  byId('kMoneyBox').hidden = !sm;
  if (sm) byId('kMoney').textContent = sessionMoneyText(sm);
  // Celular: barra fija con el total y el botón de terminar.
  byId('scanBar').hidden = !live.length;
  byId('scanBar').className = `scan-bar ${m.tone}`;
  byId('sbTotal').textContent = sm ? moneyIn(sm.total, sm.cur) : `${fmt(sq.value)} ${sq.label}`;
  byId('sbSub').textContent = `${fmt(live.length)} lectura${live.length === 1 ? '' : 's'}${sm?.usd ? ` · ${moneyIn(sm.usd, 'USD')}` : ''}${cartPending().length ? ' · sin confirmar' : ''}`;
  byId('sbLabel').textContent = verb;
  byId('scanSession').classList.toggle('is-empty', !live.length);
  byId('scanFinishLabel').textContent = live.length ? `${verb} (${fmt(live.length)} lectura${live.length === 1 ? '' : 's'} · ${sm ? moneyIn(sm.total, sm.cur) : `${fmt(sq.value)} ${sq.short}`})` : verb;
  byId('scanRemito').className = `btn btn-lg btn-block finish-btn ${m.tone}`;
  byId('kRemito').className = `btn btn-lg finish-btn ${m.tone}`;
}

// =========================================================
// Ficha de movimientos de un producto
// =========================================================
const pd = { sku: '', kind: 'all' };
function openProductHistory(sku) {
  pd.sku = upper(sku); pd.kind = 'all';
  renderProductHistory();
  const d = byId('productDialog');
  if (!d.open) d.showModal();
}
function renderProductHistory() {
  const item = S.findByCode(pd.sku), sku = item?.sku || pd.sku;
  if (!canManage()) {
    const d = item ? S.displayQty(item) : null;
    byId('pdTitle').textContent = sku; byId('pdSub').textContent = item ? productName(item) : '';
    byId('pdEdit').hidden = !item; byId('pdLabels').hidden = !item; byId('pdExport').hidden = true;
    byId('pdBody').innerHTML = `<div class="pd-stats mini-stats"><div><strong>${d ? fmt(d.value) : '—'}</strong><span>${d ? esc(d.unit) : ''} en stock</span></div></div><div class="notice info">${icon('lock')}<span>El historial de movimientos es solo para la dueña de la cuenta.</span></div>`;
    return;
  }
  byId('pdExport').hidden = false;
  const skus = new Set([sku, ...(item?.aliases || [])]);
  const all = state.history.filter(h => skus.has(h.sku));
  const rows = all.filter(h => kindMatches(h, pd.kind));
  const t = movementTotals(all);
  const lastIn = all.find(h => S.historyKind(h) === 'in'), lastOut = all.find(h => S.historyKind(h) === 'out');
  const d = item ? S.displayQty(item) : null;
  byId('pdTitle').textContent = `Movimientos de ${sku}`;
  byId('pdSub').textContent = item ? `${productName(item) || 'Sin marca ni prenda'}${item.aliases?.length ? ` · códigos anteriores: ${item.aliases.join(', ')}` : ''}` : 'Este producto ya no está en el inventario';
  byId('pdEdit').hidden = !item; byId('pdLabels').hidden = !item;

  // Estado de cada etiqueta numerada según su último movimiento.
  const serials = new Map();
  for (const h of [...all].reverse()) if (h.serial) serials.set(h.serial, h);
  const bySerial = { D: { out: [], in: [] }, U: { out: [], in: [] } };
  for (const [serial, h] of serials) {
    const si = S.serialInfo(serial), k = S.historyKind(h);
    if (si && (k === 'out' || k === 'in')) bySerial[si.pack][k].push({ n: si.number, at: h.at });
  }
  const chips = (list, cls) => list.sort((a, b) => a.n - b.n).map(x => `<span class="serial-chip ${cls}" title="${esc(dateTimeOf(x.at))}">N.º ${String(x.n).padStart(4, '0')}</span>`).join('');
  const serialBlock = ['D', 'U'].map(p => {
    const printed = item?.serials?.[p] || 0, b = bySerial[p];
    if (!printed && !b.out.length && !b.in.length) return '';
    const name = S.PACKS[p].plural;
    return `<div class="pd-section"><h4>${icon('tag')}Etiquetas por ${S.PACKS[p].label.toLowerCase()}</h4>
      <p class="small muted" style="margin-bottom:8px">${printed ? `Impresas: N.º 0001 a ${String(printed).padStart(4, '0')} · ` : ''}salieron ${fmt(b.out.length)} · ingresaron por escaneo ${fmt(b.in.length)}</p>
      ${b.out.length ? `<p class="small" style="margin-bottom:6px"><b>${name[0].toUpperCase() + name.slice(1)} que salieron</b> (pasá el mouse para ver fecha y hora):</p><div class="serial-chips">${chips(b.out, 'out')}</div>` : ''}
      ${b.in.length ? `<p class="small" style="margin:10px 0 6px"><b>${name[0].toUpperCase() + name.slice(1)} ingresadas por escaneo:</b></p><div class="serial-chips">${chips(b.in, 'in')}</div>` : ''}</div>`;
  }).join('');

  byId('pdBody').innerHTML = `
    <div class="pd-stats mini-stats">
      <div><strong>${d ? fmt(d.value) : '—'}</strong><span>${d ? `${esc(d.unit)} en stock${item.displayUnit === 'dozen' ? ` (${fmt(item.units)} u.)` : ''}` : 'sin stock'}</span></div>
      <div><strong style="color:var(--success)">+${fmt(t.ins)}</strong><span>unidades ingresadas · ${t.dz(t.ins)}</span></div>
      <div><strong style="color:var(--danger)">−${fmt(t.outs)}</strong><span>unidades salidas · ${t.dz(t.outs)}</span></div>
      <div><strong>${fmt(all.length)}</strong><span>movimientos</span></div>
    </div>
    <dl class="kv"><dt>Último ingreso</dt><dd>${lastIn ? esc(dateTimeOf(lastIn.at)) : '—'}</dd><dt>Última salida</dt><dd>${lastOut ? esc(dateTimeOf(lastOut.at)) : '—'}</dd></dl>
    ${serialBlock}
    <div class="pd-section"><h4>${icon('history')}Todos los movimientos</h4>
      <div class="chips" id="pdFilters" style="margin-bottom:6px">
        ${[['all', 'Todos'], ['in', 'Ingresos'], ['out', 'Salidas'], ['count', 'Conteos'], ['edit', 'Ediciones']].map(([k, l]) => `<button type="button" class="chip ${pd.kind === k ? 'active' : ''}" data-pk="${k}">${l} <span class="count">${all.filter(h => kindMatches(h, k)).length}</span></button>`).join('')}
      </div>
      <div class="timeline">${historyByDay(rows) || emptyState('history', 'Sin movimientos', 'No hay movimientos de este tipo para este código.')}</div>
    </div>`;
}

// =========================================================
// Datos
// =========================================================
let pendingImport = null;
async function handleImportFile(file) {
  if (!ownerOnly('importar datos')) return;
  if (!file) return;
  try {
    pendingImport = await IO.readImportFile(file);
    if (!pendingImport.rows.length) throw new Error('No se encontraron filas válidas. El archivo necesita una columna de código/SKU y otra de cantidad.');
    byId('importSummary').textContent = `${pendingImport.rows.length} productos válidos de ${pendingImport.total} filas leídas${pendingImport.history ? ` · incluye ${pendingImport.history.length} movimientos de historial` : ''}.`;
    byId('importPreview').innerHTML = `<div class="table-wrap" style="max-height:340px"><table class="table"><thead><tr><th>Código</th><th>Marca</th><th>Prenda</th><th>Unidad</th><th>Cantidad</th></tr></thead><tbody>${pendingImport.rows.slice(0, 50).map(i => `<tr><td class="mono">${esc(i.sku)}</td><td>${esc(i.brand)}</td><td>${esc(i.type)}</td><td>${esc(S.unitLabel(i.unitName))}</td><td>${fmt(i.units)}</td></tr>`).join('')}</tbody></table></div>${pendingImport.rows.length > 50 ? `<p class="hint">Se muestran 50 de ${pendingImport.rows.length}.</p>` : ''}`;
    byId('importDialog').showModal();
  } catch (e) { toast(e.message || 'No se pudo leer el archivo.', 'error'); }
}
async function commitImport(replace) {
  if (!ownerOnly('importar datos')) return;
  if (!pendingImport) return;
  if (replace && !(await ask({ title: '¿Reemplazar todo el inventario?', message: 'Los productos actuales se reemplazan por los del archivo. Podés deshacerlo enseguida.', confirm: 'Reemplazar', danger: true }))) return;
  S.importItems(pendingImport.rows, replace, replace ? pendingImport.history : null, replace ? pendingImport.extra : null);
  byId('importDialog').close();
  toast(`Importación aplicada: ${pendingImport.rows.length} productos`, { action: () => S.undo() });
  pendingImport = null;
}
function doBackup() { IO.backupJSON(); S.markBackup(); renderBanners(); renderStorageInfo(); toast('Copia de seguridad descargada'); }

function renderStorageInfo() {
  if (currentView !== 'datos') return;
  let bytes = 0;
  try { bytes = (localStorage.getItem('stockvoz_v5_state') || '').length * 2; } catch { /* sin acceso */ }
  const st = cloud.getStatus();
  byId('storageInfo').innerHTML = `
    <dt>Productos</dt><dd>${fmt(state.items.length)}</dd>
    <dt>Movimientos guardados</dt><dd>${fmt(state.history.length)}</dd>
    <dt>Espacio en este dispositivo</dt><dd>${fmt(bytes / 1024, 0)} KB</dd>
    <dt>Última copia JSON</dt><dd>${state.lastBackupAt ? relTime(state.lastBackupAt) : 'Nunca'}</dd>
    <dt>Nube</dt><dd>${!st.configured ? 'No configurada' : st.session ? `Sincronizada ${relTime(st.lastSyncAt)}` : 'Sin iniciar sesión'}</dd>
    <dt>Movimientos que se guardan en la nube</dt><dd>los últimos ${fmt(CONFIG.CLOUD_HISTORY_LIMIT)}</dd>`;
}

// =========================================================
// Cuenta y nube
// =========================================================
let authTab = 'login', pendingUser = null;

function syncLabel(st) {
  if (!st.session) return { ic: 'cloud-off', text: st.configured ? 'Solo local' : 'Modo local', tone: '' };
  if (!navigator.onLine || st.syncState === 'offline') return { ic: 'cloud-off', text: 'Sin conexión', tone: 'warn' };
  if (st.syncState === 'syncing') return { ic: 'refresh', text: 'Sincronizando', tone: 'busy' };
  if (st.syncState === 'error') return { ic: 'alert', text: 'Error de sincronización', tone: 'danger' };
  if (st.dirty) return { ic: 'cloud', text: 'Cambios por subir', tone: 'warn' };
  return { ic: 'cloud-check', text: 'En la nube', tone: 'success' };
}
function renderSync(st = cloud.getStatus()) {
  const s = syncLabel(st), chip = byId('syncChip');
  // Los empleados no ven los botones exclusivos del dueño.
  const wasEmployee = document.body.classList.contains('is-employee');
  document.body.classList.toggle('is-employee', !cloud.isOwner());
  document.body.classList.toggle('shop-on', shopOn());
  if (wasEmployee !== !cloud.isOwner()) renderAll();
  chip.className = `sync-chip ${s.tone}`;
  chip.innerHTML = `${icon(s.ic)}<span>${s.text}</span>`;
  chip.title = st.lastError || (st.session ? `Última sincronización: ${relTime(st.lastSyncAt)}` : 'Los datos se guardan en este dispositivo');
  const av = byId('avatarBtn');
  av.innerHTML = st.session ? esc(initials(st.session.fullName || st.session.username)) : icon('user');
  av.title = st.session ? `@${st.session.username}` : 'Cuenta';
  updateGate(st);
  if (currentView === 'cuenta') renderAccountStatusOnly(st);
}

function renderAccount() {
  const st = cloud.getStatus(), el = byId('accountArea');
  if (!st.configured) {
    el.innerHTML = `<div class="card auth-card"><div class="auth-head"><span class="auth-icon">${icon('database')}</span><div><h3>Nube no configurada</h3><p>Tus datos se guardan en este dispositivo. Para activar cuentas y respaldo en la nube, el administrador tiene que conectar Supabase.</p></div></div>
      <ol class="steps"><li>Ejecutar <code>supabase/schema.sql</code> en el SQL Editor de Supabase.</li><li>Completar <code>SUPABASE_URL</code> y <code>SUPABASE_ANON_KEY</code> en <code>js/config.js</code>.</li><li>Publicar los cambios en GitHub/Vercel.</li></ol></div>`;
    return;
  }
  if (st.session) {
    const emp = st.session.role === 'employee';
    const roleBadge = emp
      ? `<span class="badge badge-info">${icon('users')}Empleado de ${esc(st.session.business || '@' + (st.session.owner?.username || ''))}</span>`
      : `<span class="badge badge-success">${icon('check')}Dueño de la cuenta</span>`;
    el.innerHTML = `<div class="card auth-card"><div class="profile-head"><span class="avatar lg">${esc(initials(st.session.fullName || st.session.username))}</span><div><h3>${esc(st.session.fullName || st.session.username)}</h3><p class="muted">@${esc(st.session.username)} · ${roleBadge}</p></div></div>
      <div class="sync-box" id="accSync"></div>
      <div class="row"><button class="btn btn-primary" type="button" id="accSyncBtn">${icon('refresh')}<span>Sincronizar ahora</span></button><button class="btn btn-ghost" type="button" id="accLogout">${icon('logout')}<span>Cerrar sesión</span></button></div>
      <p class="hint" style="margin-top:14px">Para cuidar los recursos gratuitos, los cambios se agrupan y se suben ${Math.round(CONFIG.SYNC_DELAY_MS / 1000)} segundos después del último movimiento. Si no hay internet, se suben solos al reconectar.</p></div>`;
    renderAccountStatusOnly(st);
    byId('accSyncBtn').onclick = async e => {
      const b = e.currentTarget; busy(b, true);
      await cloud.syncNow({ force: true });
      busy(b, false);
      const s = cloud.getStatus();
      if (s.syncState === 'idle') { flashDone(b); toast('Datos sincronizados'); } else toast(s.lastError || 'No se pudo sincronizar.', 'error');
    };
    byId('accLogout').onclick = doLogout;
    const planCard = document.createElement('div');
    planCard.className = 'card';
    planCard.style.marginTop = '18px';
    planCard.id = 'planCard';
    el.append(planCard);
    renderPlanCard(planCard, st.session);
    const teamCard = document.createElement('div');
    teamCard.className = 'card';
    teamCard.style.marginTop = '18px';
    teamCard.id = 'teamCard';
    el.append(teamCard);
    if (emp) renderEmployeeInfo(teamCard, st.session); else renderTeam();
    return;
  }
  el.innerHTML = '';
  el.append(buildAuth());
}

// ---------- Plan de la cuenta ----------
const DAY_MS = 86400000;
const longDate = iso => new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });
// Estado del plan: prueba gratis, vencimiento cercano o vencido. tone: '' | info | warn | danger
function planStatus(acc) {
  const now = Date.now(), days = iso => Math.max(0, Math.ceil((new Date(iso) - now) / DAY_MS)), plural = n => `${n} día${n === 1 ? '' : 's'}`;
  if (acc.trial_until && new Date(acc.trial_until) > now) {
    return { tone: 'info', text: `Prueba gratis de Tienda: te quedan ${plural(days(acc.trial_until))} (hasta el ${longDate(acc.trial_until)}). Después tu cuenta vuelve a ${planName(acc.plan_base)}, sin perder nada.` };
  }
  if (!acc.expires_at) return { tone: '', text: 'Sin vencimiento.' };
  if (new Date(acc.expires_at) < now) return { tone: 'danger', text: `Tu plan ${planName(acc.plan_base)} venció el ${longDate(acc.expires_at)}. Mientras tanto la cuenta funciona como Stock: no se borró nada y vuelve todo al renovar.` };
  const d = days(acc.expires_at);
  if (d <= 7) return { tone: 'warn', text: `Tu plan ${planName(acc.plan_base)} vence en ${plural(d)} (el ${longDate(acc.expires_at)}). Renovalo para no perder las funciones.` };
  return { tone: '', text: `Vigente hasta el ${longDate(acc.expires_at)}.` };
}
const planMsg = (s, text) => `Hola, soy ${s.fullName || s.username} (usuario "${s.username}"${s.business ? `, ${s.business}` : ''} en StockVoz). ${text}`;
function renderPlanCard(card, s) {
  const acc = s.account, emp = s.role === 'employee';
  if (!acc) {
    card.innerHTML = `<div class="card-head"><div class="card-title"><span class="card-icon">${icon('layers')}</span><div><h3>Tu plan</h3><p>Se muestra después de sincronizar</p></div></div></div>`;
    return;
  }
  const cur = PLANS[acc.plan] || PLANS.stock, st = planStatus(acc);
  const rows = Object.entries(PLANS).map(([k, p]) => {
    const has = p.rank <= cur.rank, mine = k === acc.plan;
    const want = !has && !emp ? `<a class="btn btn-sm btn-wa" href="${waLink(CONFIG.ADMIN_WHATSAPP, planMsg(s, `Quiero pasar al plan ${p.name}.`))}" target="_blank" rel="noopener noreferrer">${icon('whatsapp', 'sm')}Quiero este plan</a>` : '';
    return `<div class="plan-row${mine ? ' is-current' : ''}${has ? '' : ' is-locked'}"><span class="card-icon">${icon(has ? p.icon : 'lock')}</span>
      <div class="grow"><strong>${esc(p.name)}${mine ? ' <span class="badge badge-success">Activo</span>' : has ? ` <span class="badge">${icon('check', 'sm')}Incluido</span>` : ''}</strong><small>${esc(p.desc)}</small></div>${want}</div>`;
  }).join('');
  const renew = !emp && acc.expires_at && (st.tone === 'warn' || st.tone === 'danger')
    ? `<a class="btn btn-wa" href="${waLink(CONFIG.ADMIN_WHATSAPP, planMsg(s, `Quiero renovar mi plan ${planName(acc.plan_base)}.`))}" target="_blank" rel="noopener noreferrer">${icon('whatsapp')}Renovar por WhatsApp</a>` : '';
  card.innerHTML = `<div class="card-head"><div class="card-title"><span class="card-icon">${icon(cur.icon)}</span><div><h3>${emp ? 'Plan de la cuenta' : 'Tu plan'}: ${esc(cur.name)}</h3><p>${emp ? 'Lo maneja el dueño de la cuenta' : 'Cada plan incluye todo lo del anterior'}</p></div></div></div>
    ${st.tone ? `<div class="notice ${st.tone}" style="margin-bottom:12px">${icon(st.tone === 'info' ? 'sparkles' : 'clock')}<span>${esc(st.text)}</span></div>` : `<p class="small muted" style="margin-bottom:12px">${esc(st.text)}</p>`}
    <div class="plan-list">${rows}</div>${acc.plan === 'tienda' ? storeBox(acc, s) : ''}${renew ? `<div class="row" style="margin-top:12px">${renew}</div>` : ''}`;
}
// Tu tienda online: link para ver, copiar y compartir, y el cupo de fotos.
function storeBox(acc, s) {
  const n = state.items.filter(i => i.shop).length;
  const quota = `${icon('image', 'sm')} Productos con fotos: <b>${fmt(acc.photo_used ?? S.photoItems())}</b> de <b>${fmt(acc.photo_limit ?? 20)}</b> · publicados: <b>${fmt(n)}</b>`;
  if (!acc.store_slug) {
    return `<div class="notice info" style="margin-top:12px;flex-wrap:wrap">${icon('store')}<span class="grow">Tu tienda todavía no tiene dirección. Pedísela al administrador.<br><small>${quota}</small></span>${s.role === 'employee' ? '' : `<a class="btn btn-sm btn-wa" href="${waLink(CONFIG.ADMIN_WHATSAPP, planMsg(s, 'Quiero activar la dirección de mi tienda online.'))}" target="_blank" rel="noopener noreferrer">${icon('whatsapp', 'sm')}Pedir dirección</a>`}</div>`;
  }
  const url = storeLink(acc.store_slug);
  return `<div class="store-box"><div class="grow"><strong>${icon('store', 'sm')} Tu tienda online${acc.store_paused ? ' <span class="badge badge-warn">En pausa</span>' : ''}</strong><a class="link mono small" href="${esc(url)}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\//, ''))}</a><small class="muted">${quota}</small></div>
    <div class="row"><a class="btn btn-primary btn-sm" href="${esc(url)}" target="_blank" rel="noopener">${icon('external', 'sm')}Ver mi tienda</a><button class="btn btn-ghost btn-sm" type="button" data-store-copy="${esc(url)}">${icon('file', 'sm')}Copiar link</button>${!n ? '' : `<a class="btn btn-ghost btn-sm" href="https://wa.me/?text=${encodeURIComponent(`Mirá mi catálogo: ${url}`)}" target="_blank" rel="noopener noreferrer">${icon('whatsapp', 'sm')}Compartir</a>`}</div>
    ${n ? '' : '<p class="hint" style="margin:0">Todavía no publicaste productos: en Inventario, editá un producto y activá <b>Mostrar en la tienda</b>.</p>'}</div>`;
}
// Aviso de vencimiento: como mucho una vez por día y solo al dueño.
function warnPlanOnce() {
  const acc = cloud.account();
  if (!acc || !cloud.isOwner()) return;
  const st = planStatus(acc);
  if (st.tone !== 'warn' && st.tone !== 'danger') return;
  const today = new Date().toDateString();
  if (readJSON('stockvoz_plan_warn', '') === today) return;
  writeJSON('stockvoz_plan_warn', today);
  toast(st.text, 'warn');
}

// ---------- Equipo: empleados que comparten el inventario ----------
const PERMS = `<div class="perm-list">
  <span class="yes">${icon('check', 'sm')}Cargar por voz y a mano</span><span class="yes">${icon('check', 'sm')}Escanear entradas y salidas</span>
  <span class="yes">${icon('check', 'sm')}Ver inventario e historial</span><span class="yes">${icon('check', 'sm')}Imprimir etiquetas</span>
  <span class="no">${icon('x', 'sm')}Corregir o anular movimientos</span><span class="no">${icon('x', 'sm')}Cambiar el stock a mano</span>
  <span class="no">${icon('x', 'sm')}Eliminar productos o el historial</span><span class="no">${icon('x', 'sm')}Importar datos</span></div>`;
function renderEmployeeInfo(card, s) {
  card.innerHTML = `<div class="card-head"><div class="card-title"><span class="card-icon">${icon('users')}</span><div><h3>Trabajás en ${esc(s.business || 'la cuenta de @' + (s.owner?.username || ''))}</h3><p>Dueño: ${esc(s.owner?.full_name || '')} (@${esc(s.owner?.username || '')})</p></div></div></div>
    <p class="small muted">Usás el mismo inventario que el resto del equipo. Cada movimiento queda registrado con tu usuario.</p>${PERMS}
    <p class="hint" style="margin-top:12px">Si cargaste algo mal, avisale al dueño: él puede corregirlo o anularlo. Una lectura recién escaneada podés revertirla desde la sesión de escaneo.</p>`;
}
let teamCache = null;
async function renderTeam() {
  const card = byId('teamCard');
  if (!card) return;
  card.innerHTML = `<div class="card-head"><div class="card-title"><span class="card-icon">${icon('users')}</span><div><h3>Equipo</h3><p>Empleados que usan tu mismo inventario</p></div></div>
    <button class="btn btn-primary btn-sm" type="button" id="teamAdd">${icon('plus', 'sm')}Agregar empleado</button></div>
    <div id="teamList">${teamCache ? '' : '<div class="skeleton" style="height:54px"></div>'}</div>
    <details class="tips"><summary>${icon('chevron-down')}Qué pueden hacer los empleados</summary>${PERMS}</details>`;
  byId('teamAdd').onclick = () => { ['mName', 'mUser', 'mPass'].forEach(id => { byId(id).value = ''; }); byId('memberDialog').showModal(); setTimeout(() => byId('mName').focus(), 60); };
  if (teamCache) drawTeam();
  try { teamCache = await cloud.team.list(); drawTeam(); }
  catch (e) { const l = byId('teamList'); if (l) l.innerHTML = `<div class="notice warn">${icon('alert')}<span>${esc(e.message)}</span></div>`; }
}
function drawTeam() {
  const list = byId('teamList');
  if (!list || !teamCache) return;
  const m = teamCache.members || [];
  byId('teamAdd').disabled = m.length >= teamCache.max;
  list.innerHTML = (m.length ? m.map(u => `<div class="team-row" data-member="${esc(u.id)}">
      <span class="avatar">${esc(initials(u.full_name || u.username))}</span>
      <div class="grow"><strong>${esc(u.full_name || u.username)}</strong><span class="mono">@${esc(u.username)} · ${u.last_login_at ? `entró ${relTime(u.last_login_at)}` : 'nunca entró'}</span></div>
      <span class="badge ${u.status === 'approved' ? 'badge-success' : 'badge-danger'}">${u.status === 'approved' ? 'Activo' : 'Deshabilitado'}</span>
      <button class="icon-btn" type="button" data-team="toggle" title="${u.status === 'approved' ? 'Deshabilitar' : 'Habilitar'}">${icon(u.status === 'approved' ? 'lock' : 'check')}</button>
      <button class="icon-btn" type="button" data-team="password" title="Cambiar contraseña">${icon('key')}</button>
      <button class="icon-btn danger" type="button" data-team="remove" title="Quitar del equipo">${icon('trash')}</button></div>`).join('')
    : emptyState('users', 'Todavía no agregaste empleados', 'Creales un usuario para que carguen y escaneen en tu mismo inventario.'))
    + `<p class="hint" style="margin-top:8px">${m.length} de ${teamCache.max} empleados.</p>`;
}
async function saveMember(e) {
  e.preventDefault();
  const btn = byId('mSave'), f = { fullName: txt(byId('mName').value), username: txt(byId('mUser').value).toLowerCase(), password: byId('mPass').value };
  if (!/^[a-z0-9._-]{3,30}$/.test(f.username)) { shake(btn); return toast('El usuario debe tener de 3 a 30 caracteres: letras minúsculas, números, punto, guion o guion bajo.', 'warn'); }
  if (f.password.length < 6) { shake(btn); return toast('La contraseña debe tener al menos 6 caracteres.', 'warn'); }
  busy(btn, true);
  try {
    await cloud.team.add(f);
    byId('memberDialog').close();
    toast(`Empleado @${f.username} creado. Pasale su usuario y contraseña.`);
    teamCache = await cloud.team.list(); drawTeam();
  } catch (er) { shake(btn); toast(er.message, 'error'); }
  finally { busy(btn, false); }
}
async function onTeamClick(e) {
  const b = e.target.closest('[data-team]');
  if (!b) return;
  const id = b.closest('[data-member]').dataset.member, u = teamCache?.members.find(x => x.id === id);
  if (!u) return;
  try {
    if (b.dataset.team === 'toggle') {
      await cloud.team.setStatus(id, u.status === 'approved' ? 'disabled' : 'approved');
      toast(u.status === 'approved' ? `@${u.username} deshabilitado: ya no puede entrar.` : `@${u.username} habilitado.`);
    } else if (b.dataset.team === 'password') {
      const p = prompt(`Nueva contraseña para @${u.username} (mínimo 6 caracteres):`);
      if (p === null) return;
      if (p.length < 6) return toast('La contraseña debe tener al menos 6 caracteres.', 'warn');
      await cloud.team.setPassword(id, p);
      toast(`Contraseña de @${u.username} cambiada. Su sesión se cerró en todos los dispositivos.`);
    } else if (b.dataset.team === 'remove') {
      if (!(await ask({ title: `¿Quitar a @${u.username} del equipo?`, message: 'Se borra su usuario. Sus movimientos quedan en el historial.', confirm: 'Quitar', danger: true }))) return;
      await cloud.team.remove(id);
      toast(`@${u.username} quitado del equipo.`);
    }
    teamCache = await cloud.team.list(); drawTeam();
  } catch (er) { toast(er.message, 'error'); }
}
function renderAccountStatusOnly(st) {
  const box = byId('accSync');
  if (!box) return;
  const s = syncLabel(st);
  box.innerHTML = `<span class="card-icon" style="${s.tone === 'success' ? 'background:var(--success-soft);color:var(--success)' : ''}">${icon(s.ic)}</span><div class="grow"><strong>${s.text}</strong><div class="small muted">${st.lastError ? esc(st.lastError) : `Última sincronización: ${relTime(st.lastSyncAt)}`}</div></div>`;
}

function buildAuth() {
  const wrap = document.createElement('div');
  wrap.className = 'card auth-card';
  const adminMsg = u => `Hola, me registré en StockVoz con el usuario "${u.username}"${u.fullName ? ` (${u.fullName}${u.business ? ', ' + u.business : ''})` : ''}${u.plan ? `. Quiero el plan ${planName(u.plan)}` : ''}. ¿Me das de alta, por favor?`;
  if (pendingUser) {
    wrap.innerHTML = `<div class="pending"><span class="pending-icon">${icon('clock')}</span><h3>Cuenta pendiente de aprobación</h3>
      <p>El usuario <b>${esc(pendingUser.username)}</b> fue creado. El administrador tiene que darte de alta: avisale por WhatsApp para que sea más rápido.</p>
      <a class="btn btn-wa btn-lg" href="${waLink(CONFIG.ADMIN_WHATSAPP, adminMsg(pendingUser))}" target="_blank" rel="noopener noreferrer">${icon('whatsapp')}Avisar al administrador</a>
      <button class="btn btn-ghost" type="button" data-to-login>Ya me aprobaron · Ingresar</button></div>`;
    wrap.querySelector('[data-to-login]').onclick = () => { authTab = 'login'; const u = pendingUser.username; pendingUser = null; rerenderAuth(); setTimeout(() => { const f = $('[data-form="login"] [name="username"]'); if (f) { f.value = u; $('[data-form="login"] [name="password"]')?.focus(); } }, 0); };
    return wrap;
  }
  const pwd = (name, label, auto) => `<div class="field"><label>${label}</label><div class="pwd"><input class="input" name="${name}" type="password" autocomplete="${auto}" required minlength="6" maxlength="72"><button type="button" class="icon-btn" data-eye aria-label="Mostrar contraseña">${icon('eye')}</button></div></div>`;
  wrap.innerHTML = `<div class="auth-head"><span class="auth-icon">${icon('cloud')}</span><div><h3>Guardá tu stock en la nube</h3><p>Respaldá tus datos y usalos en todos tus dispositivos. El administrador aprueba cada cuenta nueva.</p></div></div>
    <div class="segmented" data-tabs><button type="button" data-v="login">Ingresar</button><button type="button" data-v="register">Crear cuenta</button></div>
    <form class="auth-form" data-form="login" novalidate>
      <div class="field"><label>Usuario</label><input class="input" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
      ${pwd('password', 'Contraseña', 'current-password')}
      <button class="btn btn-primary btn-lg" type="submit">${icon('logout')}<span>Ingresar</span></button>
    </form>
    <form class="auth-form" data-form="register" novalidate>
      <div class="form-grid">
        <div class="field"><label>Nombre y apellido *</label><input class="input" name="fullName" autocomplete="name" required maxlength="80"></div>
        <div class="field"><label>Negocio</label><input class="input" name="business" autocomplete="organization" maxlength="80" placeholder="Opcional"></div>
        <div class="field span-2"><label>WhatsApp *</label><input class="input" name="phone" type="tel" autocomplete="tel" required placeholder="Ej.: 11 2345 6789"></div>
        <div class="field span-2"><label>Usuario *</label><input class="input" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required minlength="3" maxlength="30" placeholder="Ej.: tienda.centro"><p class="hint">3 a 30 caracteres: letras minúsculas, números, punto, guion o guion bajo.</p></div>
        ${pwd('password', 'Contraseña *', 'new-password')}
        ${pwd('password2', 'Repetir contraseña *', 'new-password')}
        <fieldset class="field span-2 plan-pick"><legend>¿Qué plan querés? *</legend>
          ${Object.entries(PLANS).map(([k, p]) => `<label class="plan-opt"><input type="radio" name="plan" value="${k}"><span class="plan-opt-box"><span class="card-icon">${icon(p.icon)}</span><span><strong>${esc(p.name)}</strong><small>${esc(p.desc)}</small></span></span></label>`).join('')}
          <p class="hint">Cada plan incluye todo lo del anterior. El administrador lo confirma al aprobar tu cuenta.</p>
        </fieldset>
        <div class="notice info span-2">${icon('info')}<span>El administrador puede ver tu contraseña para ayudarte si te la olvidás. Usá una que no uses en otros sitios (mail, banco, redes).</span></div>
        <label class="terms-line span-2"><input type="checkbox" name="terms"><span>Acepto los <a class="link" href="terminos.html" target="_blank" rel="noopener">términos y la política de privacidad</a></span></label>
      </div>
      <button class="btn btn-primary btn-lg" type="submit">${icon('send')}<span>Solicitar acceso</span></button>
    </form>`;
  const tabs = wrap.querySelector('[data-tabs]');
  const showTab = t => { authTab = t; segmented(tabs, t); wrap.querySelector('[data-form="login"]').hidden = t !== 'login'; wrap.querySelector('[data-form="register"]').hidden = t !== 'register'; };
  onSegment(tabs, showTab);
  showTab(authTab);
  wrap.addEventListener('click', e => {
    const eye = e.target.closest('[data-eye]');
    if (eye) { const inp = eye.previousElementSibling; inp.type = inp.type === 'password' ? 'text' : 'password'; }
  });

  wrap.querySelector('[data-form="login"]').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target), btn = e.target.querySelector('[type="submit"]');
    const username = txt(f.get('username')).toLowerCase(), password = String(f.get('password') || '');
    if (!username || !password) { shake(btn); return toast('Completá usuario y contraseña.', 'warn'); }
    busy(btn, true);
    try {
      const r = await cloud.login(username, password);
      if (r.status === 'approved') { flashDone(btn); toast(`¡Hola, ${cloud.getSession().fullName || username}! Tus datos están en la nube.`); rerenderAuth(); renderPanel(); }
      else if (r.status === 'pending') { pendingUser = { username }; rerenderAuth(); toast('Tu cuenta todavía está pendiente de aprobación.', 'warn'); }
      else toast('Tu cuenta está deshabilitada. Contactá al administrador.', 'error');
    } catch (err) { shake(btn); toast(err.message, 'error'); }
    finally { busy(btn, false); }
  };
  wrap.querySelector('[data-form="register"]').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target), btn = e.target.querySelector('[type="submit"]');
    const u = { fullName: txt(f.get('fullName')), business: txt(f.get('business')), phone: txt(f.get('phone')), username: txt(f.get('username')).toLowerCase(), password: String(f.get('password') || ''), plan: String(f.get('plan') || '') };
    const err = !u.fullName ? 'Ingresá tu nombre.' : u.phone.replace(/\D/g, '').length < 8 ? 'Ingresá un WhatsApp válido.'
      : !/^[a-z0-9._-]{3,30}$/.test(u.username) ? 'El usuario debe tener de 3 a 30 caracteres: letras minúsculas, números, punto, guion o guion bajo.'
      : u.password.length < 6 ? 'La contraseña debe tener al menos 6 caracteres.' : u.password !== f.get('password2') ? 'Las contraseñas no coinciden.'
      : !PLANS[u.plan] ? 'Elegí el plan que querés.' : !f.get('terms') ? 'Para crear la cuenta tenés que aceptar los términos y la política de privacidad.' : '';
    if (err) { shake(btn); return toast(err, 'warn'); }
    busy(btn, true);
    try {
      await cloud.register(u);
      pendingUser = u;
      rerenderAuth();
      toast('¡Cuenta creada! Ahora avisale al administrador.');
    } catch (er) { shake(btn); toast(er.message, 'error'); }
    finally { busy(btn, false); }
  };
  return wrap;
}
function rerenderAuth() {
  if (!byId('authGate').hidden) { const g = byId('gateAuth'); g.innerHTML = ''; if (!cloud.getSession()) g.append(buildAuth()); }
  if (currentView === 'cuenta') renderAccount();
}

function updateGate(st) {
  const lock = CONFIG.REQUIRE_LOGIN && st.configured && !st.session;
  const gate = byId('authGate');
  if (lock && gate.hidden) {
    gate.hidden = false;
    byId('gateAuth').innerHTML = ''; byId('gateAuth').append(buildAuth());
    byId('gateCreator').innerHTML = `<a class="creator-mini" href="${waLink(CONFIG.ADMIN_WHATSAPP, CREATOR.message)}" target="_blank" rel="noopener noreferrer"><img src="${CREATOR.photo}" alt="" width="40" height="40"><span><small>Creado por</small><strong>${CREATOR.name}</strong></span>${icon('whatsapp')}</a>`;
  } else if (!lock && !gate.hidden) gate.hidden = true;
}

async function doLogout() {
  const choice = await ask({
    title: '¿Cerrar sesión?', message: 'Tus datos ya están guardados en la nube. ¿Qué hacemos con la copia de este dispositivo?',
    choices: [{ label: 'Cerrar sesión y conservar los datos aquí', value: 'keep', primary: true }, { label: 'Cerrar sesión y borrar los datos de este dispositivo', value: 'wipe', danger: true }],
  });
  if (!choice) return;
  await cloud.logout();
  teamCache = null;
  if (choice === 'wipe') S.wipeLocal();
  toast('Sesión cerrada', 'info');
  renderAccount(); renderPanel();
}

async function askConflict(remote) {
  const choice = await ask({
    title: 'Hay datos en la nube y en este dispositivo',
    message: `Nube: ${remote.items?.length || 0} productos. Este dispositivo: ${state.items.length} productos.\n¿Cómo querés seguir?`,
    choices: [
      { label: 'Combinar ambos (recomendado)', value: 'merge', primary: true },
      { label: 'Usar solo los datos de la nube', value: 'cloud' },
      { label: 'Usar solo los de este dispositivo', value: 'local' },
    ],
    cancel: 'Decidir más tarde (combinar)',
  });
  return choice || 'merge';
}

// =========================================================
// Tema, instalación y atajos
// =========================================================
function setTheme(t) {
  const theme = t === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('stockvoz_theme', theme); } catch { /* sin almacenamiento */ }
  $('meta[name="theme-color"]').content = theme === 'light' ? '#f3f3f0' : '#0e0f11';
  byId('themeBtn').innerHTML = icon(theme === 'light' ? 'moon' : 'sun');
  segmented(byId('themeSeg'), theme);
}

let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; byId('installBtn').hidden = false; });

function onKeydown(e) {
  const editing = e.target.closest?.('input, textarea, select, [contenteditable]');
  if (e.key === 'F2') { e.preventDefault(); location.hash = '#/escanear'; focusScan(); return; }
  if (e.key === 'Escape') closeSheet();
  if (editing || document.querySelector('dialog[open]')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); }
  else if (e.key === '/' && !e.ctrlKey) { e.preventDefault(); location.hash = '#/inventario'; setTimeout(() => byId('invSearch').focus(), 50); }
}
function doUndo() { if (S.undo()) toast('Se deshizo el último cambio', 'info'); else toast('No hay nada para deshacer.', 'warn'); }

// =========================================================
// Render general y arranque
// =========================================================
function renderDatalists() {
  const uniq = k => [...new Set(state.items.map(i => i[k]).filter(Boolean))].sort().slice(0, 300);
  byId('brandList').innerHTML = uniq('brand').map(v => `<option value="${esc(v)}">`).join('');
  byId('typeList').innerHTML = uniq('type').map(v => `<option value="${esc(v)}">`).join('');
  byId('contactList').innerHTML = S.contacts().map(c => `<option value="${esc(c.name)}">${esc(S.CONTACT_KINDS[c.kind])}${c.phone ? ' · ' + esc(c.phone) : ''}</option>`).join('');
  byId('skuList').innerHTML = state.items.slice().sort((a, b) => a.sku.localeCompare(b.sku, 'es', { numeric: true })).slice(0, 1000)
    .map(i => `<option value="${esc(i.sku)}">${esc(productName(i))}</option>`).join('');
}
function renderAll() {
  applyPricesUI();
  byId('navCount').textContent = state.items.length;
  byId('undoBtn').disabled = !S.canUndo();
  if (currentView === 'panel') renderPanel();
  renderInventory();
  renderHistory();
  renderStorageInfo();
  if (currentView === 'etiquetas') { renderLabelList(); renderLabelPreview(); }
  if (currentView === 'cargar') updateFormNotice();
  if (currentView === 'clientes') renderContacts();
  if (currentView === 'reportes') renderReports();
  if (currentView === 'pedidos' && od.list) { renderOrderList(); renderStoreStats(); } // stock y nombres al día
  if (currentView === 'tienda' && !msDirty) renderMyStore(); // datos que llegaron de la nube (sin pisar cambios a medio hacer)
  renderDatalists();
  if (byId('productDialog').open) renderProductHistory();
  if (maPick) renderMaHint(); // fila del producto elegido en Escanear: con los datos actuales (stock, docena/unidad)
  // Si cambió el ajuste de precios (p. ej. lo cambió el dueño en otro dispositivo), se actualizan los textos de Escanear.
  if (renderAll.prices !== S.pricesOn()) { renderAll.prices = S.pricesOn(); setScanOp(prefs.scanOp); }
}

function bindEvents() {
  window.addEventListener('hashchange', route);
  document.addEventListener('keydown', onKeydown);
  byId('moreBtn').onclick = openSheet;
  byId('sheetBackdrop').onclick = closeSheet;
  byId('sheetUndo').onclick = () => { closeSheet(); doUndo(); };
  byId('undoBtn').onclick = doUndo;
  byId('themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  onSegment(byId('themeSeg'), setTheme);
  byId('syncChip').onclick = () => { location.hash = '#/cuenta'; };
  byId('installBtn').onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; byId('installBtn').hidden = true; };
  document.addEventListener('click', e => { if (e.target.closest('[data-act="backup"]')) doBackup(); });
  // Cerrar diálogos con sus botones [data-close]
  $$('dialog.modal').forEach(d => d.addEventListener('click', e => { if (e.target.closest('[data-close]') || e.target === d) d.close(); }));
  byId('cameraDialog').addEventListener('close', () => { closeCamera(); focusScan(); });

  // Tarea
  $$('.task-select').forEach(s => s.addEventListener('change', () => setTask(s.value)));

  // Cargar
  byId('micBtn').onclick = toggleMic;
  byId('interpretBtn').onclick = interpret;
  byId('clearTranscript').onclick = () => { byId('transcript').value = ''; byId('transcript').focus(); };
  onSegment(byId('opSeg'), setFormOp);
  byId('productForm').addEventListener('submit', saveProduct);
  byId('productForm').addEventListener('input', debounce(updateFormNotice, 80));
  F.sku.addEventListener('input', debounce(() => syncUnitWithProduct(true), 250));
  F.sku.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); syncUnitWithProduct(true); F.qty.focus(); F.qty.select(); } }); // pistola dentro del campo
  byId('fSkuGen').onclick = () => { F.sku.value = S.generateSku(F.brand.value, F.type.value); highlight(F.sku); updateFormNotice(); };
  byId('fSkuCam').onclick = () => openCamera({ onCode: c => { F.sku.value = upper(c); highlight(F.sku); syncUnitWithProduct(true); } });
  byId('resetForm').onclick = () => { resetForm(); F.sku.focus(); };
  byId('formProduct').addEventListener('click', e => {
    if (e.target.closest('[data-edit-product]')) { const it = S.findByCode(F.sku.value); if (it) openEdit(it); }
    const use = e.target.closest('[data-use-sku]');
    if (use) { const from = upper(F.sku.value); useExistingCode(use.dataset.useSku); toast(`Usando ${use.dataset.useSku} en lugar de ${from}.`, 'success'); F.qty.focus(); }
  });
  byId('voiceAutoSave').onchange = e => { prefs.voiceAutoSave = e.target.checked; savePrefs(); };
  byId('voiceSpeak').onchange = e => { prefs.voiceSpeak = e.target.checked; savePrefs(); };
  byId('speakForm').onclick = speakForm;

  // Escanear
  // Un solo campo: la pistola (o un código exacto + Enter) agrega al instante; escribiendo aparecen sugerencias
  // y al elegir un producto se abre la fila de cantidad y precio.
  byId('scanForm').addEventListener('submit', e => {
    e.preventDefault();
    const v = byId('scanInput').value;
    if (!txt(v)) return;
    if (maPick && maPick.sku === maCode(v)) { maAdd('escáner'); return; }
    const list = maMatches(v);
    if (S.resolveCode(maCode(v)) || !list.length) { byId('scanInput').value = ''; closeMa(); handleScan(v, 'escáner'); return; }
    if (list.length === 1) { maSelect(list[0]); return; }
    $('#maResults .ma-opt')?.focus();
  });
  byId('scanInput').addEventListener('input', renderMaResults);
  byId('scanInput').addEventListener('focus', renderMaResults);
  byId('scanInput').addEventListener('keydown', e => {
    const opts = $$('#maResults .ma-opt');
    if (e.key === 'ArrowDown' && opts.length) { e.preventDefault(); opts[0].focus(); }
    else if (e.key === 'Escape') { byId('scanInput').value = ''; closeMa(); }
  });
  byId('maClose').onclick = () => { byId('scanInput').value = ''; closeMa(); byId('scanInput').focus(); };
  byId('maResults').addEventListener('keydown', e => {
    const opts = $$('#maResults .ma-opt'), i = opts.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); opts[Math.min(i + 1, opts.length - 1)]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); (i <= 0 ? byId('scanInput') : opts[i - 1]).focus(); }
    if (e.key === 'Escape') { byId('maResults').hidden = true; byId('scanInput').focus(); }
  });
  byId('maResults').addEventListener('click', e => { const b = e.target.closest('[data-ma]'); if (b) maSelect(S.findById(b.dataset.ma)); });
  byId('scanForm').addEventListener('focusout', () => setTimeout(() => { if (!byId('scanForm').contains(document.activeElement)) byId('maResults').hidden = true; }, 120));
  byId('maUnit').addEventListener('input', () => { maUnitTouched = true; }); // antes de redibujar, para que no vuelva a la del producto
  ['maQty', 'maUnit', 'maPrice'].forEach(id => byId(id).addEventListener('input', renderMaHint));
  byId('maPrice').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); maAdd(); } });
  byId('maHint').addEventListener('click', e => {
    if (!e.target.closest('[data-ma-dozen]') || !maPick || !ownerOnly('cambiar cómo se vende el producto')) return;
    S.bulkSet([maPick.id], 'displayUnit', 'dozen');
    maUnitTouched = false;
    renderMaHint();
    toast(`${maPick.sku} ahora se vende por docena: cada lectura descuenta 12 unidades`, { action: () => S.undo() });
    byId('maQty').focus();
  });
  byId('maSuggest').addEventListener('click', e => { if (!e.target.closest('[data-ma-suggest]')) return; const s = maPick && S.suggestedPrice(maPick); if (s) { byId('maPrice').value = fmt(s.price); renderMaHint(); byId('maPrice').focus(); } });
  byId('maUnit').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); maAdd(); } });
  byId('maQty').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); maAdd(); } });
  byId('maAdd').onclick = () => maAdd(); // sin pasar el evento del clic como "origen"
  // Consultar precio
  byId('plInput').addEventListener('input', debounce(renderPriceLookup, 120));
  byId('plForm').addEventListener('submit', e => { e.preventDefault(); renderPriceLookup(); byId('plInput').select(); });
  byId('plCamera').onclick = () => openCamera({ onCode: c => priceLookup(c) });
  byId('scanInput').addEventListener('focus', setScanReady);
  byId('scanInput').addEventListener('blur', setScanReady);
  onSegment(byId('scanOpSeg'), chooseScanOp);
  byId('scanQty').addEventListener('input', () => { prefs.scanQty = num(byId('scanQty').value) || 1; savePrefs(); });
  byId('scanUnknown').onchange = e => { prefs.scanUnknown = e.target.value; savePrefs(); };
  byId('scanSound').onchange = e => { prefs.sound = e.target.checked; savePrefs(); };
  byId('scanSale').onchange = e => setSale(e.target.checked);
  byId('kSale').onchange = e => setSale(e.target.checked);
  byId('scanCamera').onclick = () => openCamera({ continuous: true, onCode: c => handleScan(c, 'cámara') });
  byId('scanNewSession').onclick = async () => {
    const n = cartPending().length;
    if (n && !(await ask({ title: '¿Descartar la venta sin confirmar?', message: `Hay ${n} lectura${n === 1 ? '' : 's'} en la venta. Todavía no se descontó nada del stock.`, confirm: 'Descartar', danger: true }))) return;
    resetSession();
    toast(n ? 'Venta descartada: no se descontó nada.' : 'Lista vacía. Lo escaneado antes ya quedó guardado en el stock.', 'info');
    focusScan();
  };
  // Una venta sin confirmar se pierde si se cierra la app: el navegador avisa antes.
  addEventListener('beforeunload', e => { if (cartPending().length) { e.preventDefault(); e.returnValue = ''; } });
  // Precio solo para esta venta
  const savePriceEdit = el => {
    const id = el.dataset.feedPrice, v = parseMoney(el.value), it = S.findById(id), cur = linePrice({ itemId: id }, 'venta');
    if (txt(el.value) && v == null) { toast('Escribí el precio como número, por ejemplo 120000 o 120.000.', 'error'); return; }
    feedPriceEdit = null;
    const how = v != null && v !== cur?.price ? setSaleItemPrice(it, v) : 'same';
    renderScanSession();
    priceSavedToast(it, how);
    if (currentView === 'kiosco') byId('kInput').focus({ preventScroll: true }); // lista para la próxima lectura
  };
  // La lista de Escanear y la del mostrador tienen las mismas acciones.
  for (const list of [byId('scanFeed'), byId('kCartList')]) {
    list.addEventListener('keydown', e => {
      const el = e.target.closest('[data-feed-price]');
      if (!el) return;
      if (e.key === 'Enter') { e.preventDefault(); savePriceEdit(el); }
      if (e.key === 'Escape') { feedPriceEdit = null; renderScanSession(); }
    });
    list.addEventListener('focusout', e => { const el = e.target.closest('[data-feed-price]'); if (el && feedPriceEdit) savePriceEdit(el); });
    list.addEventListener('click', e => {
      const pe = e.target.closest('[data-price-edit]');
      if (pe) {
        feedPriceEdit = pe.dataset.priceEdit;
        renderScanSession();
        const el = list.querySelector(`[data-feed-price="${CSS.escape(feedPriceEdit)}"]`);
        el?.focus(); el?.select();
        return;
      }
      const us = e.target.closest('[data-use-suggest]');
      if (us) { const it = S.findById(us.dataset.useSuggest); feedPriceEdit = null; const how = setSaleItemPrice(it, null); renderScanSession(); priceSavedToast(it, how === 'same' ? 'suggested' : how); return; }
      if (e.target.closest('[data-feed-price]')) return;
      const b = e.target.closest('[data-revert]');
      if (b) { revertScan(b.dataset.revert); if (list.id === 'kCartList') byId('kInput').focus({ preventScroll: true }); return; }
      const row = e.target.closest('[data-move]');
      if (row) openMove(row.dataset.move);
    });
  }
  // Clic en un espacio vacío: el cursor vuelve al campo de la pistola (no en campos ni listas, que si no se cierran).
  byId('scanHero').addEventListener('click', e => { if (!e.target.closest('button, input, select, textarea, label, a')) focusScan(); });
  // Precio de la última lectura
  byId('scanLast').addEventListener('click', e => {
    if (e.target.closest('[data-sl-edit]')) { slEditing = true; renderLastPrice(); }
    else if (e.target.closest('[data-sl-save]')) saveLastPrice();
    else if (e.target.closest('[data-sl-suggest]')) saveLastPrice(true);
    else if (e.target.closest('[data-sl-cancel]')) { slEditing = false; renderLastPrice(); focusScan(); }
  });
  byId('scanLast').addEventListener('keydown', e => {
    if (e.target.id !== 'slPriceInput') return;
    if (e.key === 'Enter') { e.preventDefault(); saveLastPrice(); }
    if (e.key === 'Escape') { slEditing = false; renderLastPrice(); focusScan(); }
  });

  // Inventario
  byId('invSearch').addEventListener('input', debounce(e => { inv.q = e.target.value; inv.limit = 150; renderInventory(); }, 120));
  byId('invSort').onchange = e => { inv.sort = e.target.value; renderInventory(); };
  byId('invFilters').addEventListener('click', e => { const c = e.target.closest('[data-f]'); if (c) { setInvFilter(c.dataset.f); inv.limit = 150; renderInventory(); } });
  byId('invList').addEventListener('click', onInventoryClick);
  byId('bulkClear').onclick = () => { inv.selected.clear(); renderInventory(); };
  byId('bulkLabels').onclick = () => labelsFor([...inv.selected]);
  byId('bulkEdit').onclick = openBulkEdit;
  byId('bulkDelete').onclick = bulkDelete;
  byId('bulkMerge').onclick = () => openMerge([...inv.selected]);
  byId('invDups').onclick = openDuplicates;
  byId('dupBody').addEventListener('click', e => { const b = e.target.closest('[data-merge]'); if (b) { byId('dupDialog').close(); openMerge(b.dataset.merge.split(','), true); } });
  byId('mergeBody').addEventListener('change', e => { if (e.target.name === 'mergeKeep') { merge.keep = e.target.value; renderMerge(); } });
  byId('mergeBody').addEventListener('click', e => { const b = e.target.closest('[data-merge-drop]'); if (b) { e.preventDefault(); merge.ids = merge.ids.filter(id => id !== b.dataset.mergeDrop); renderMerge(); } });
  byId('mergeForm').addEventListener('submit', saveMerge);
  document.addEventListener('click', e => { if (e.target.closest('[data-cost-import]')) openCostImport(); });
  byId('costBody').addEventListener('change', onCostBody);
  byId('costBody').addEventListener('click', e => { const c = e.target.closest('[data-cost-currency]'); if (c) { e.preventDefault(); changeCurrency(c.dataset.costCurrency).then(() => costImp && renderCostImport()); } });
  byId('costForm').addEventListener('submit', saveCostImport);
  byId('setMarginBtn').onclick = applyMargin;
  byId('setMargin').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyMargin(); } });
  byId('setCurrency').onchange = e => changeCurrency(e.target.value).then(() => refreshFx());
  byId('arsRound').onchange = e => { if (ownerOnly('cambiar el redondeo')) S.setArsSettings({ arsRound: e.target.value }); else renderArsSettings(); };
  byId('fxFixed').addEventListener('change', e => {
    if (!ownerOnly('fijar la cotización')) { renderArsSettings(); return; }
    const v = txt(e.target.value) ? parseMoney(e.target.value) : null;
    if (txt(e.target.value) && !v) { toast('Escribí la cotización como número, por ejemplo 1565.', 'error'); return; }
    S.setArsSettings({ fxFixed: v });
    toast(v ? `Cotización fija: ${moneyIn(v, 'ARS')} por dólar.` : 'Se vuelve a usar el dólar blue automático.', 'info');
  });
  byId('fxRefresh').onclick = () => refreshFx(false);
  byId('fxChip').onclick = () => refreshFx(false);
  // Cotización: al abrir, cada 30 minutos y al volver a la app.
  if (fxStale()) refreshFx();
  setInterval(() => { if (fxStale()) refreshFx(); scheduleSalesBlue(); }, 5 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && fxStale()) refreshFx(); });
  byId('eMargin').addEventListener('click', e => {
    if (e.target.closest('[data-ars-suggest]')) { e.preventDefault(); byId('ePriceArs').value = ''; editPrice = { touched: false, auto: true }; renderMargin(); return; }
    if (!e.target.closest('[data-price-auto]')) return;
    e.preventDefault();
    editPrice = { touched: false, auto: true };
    renderMargin();
  });
  byId('bulkField').onchange = renderBulkValue;
  byId('bulkForm').addEventListener('submit', applyBulk);
  byId('editForm').addEventListener('submit', saveEdit);
  ['ePrice', 'eCost', 'ePer', 'ePriceArs'].forEach(id => byId(id).addEventListener('input', renderMargin));
  ['eUnits', 'eUnitName', 'eDisplay'].forEach(id => byId(id).addEventListener('input', renderEditUnits));
  byId('eDelete').onclick = deleteEditing;
  byId('eLabel').onclick = () => { byId('editDialog').close(); labelsFor([editingId]); };
  initShopEdit();
  initMyStore();
  initOrders();
  initDocSettings();
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-store-copy]');
    if (!b) return;
    try { await navigator.clipboard.writeText(b.dataset.storeCopy); toast('Link de la tienda copiado'); }
    catch { toast(b.dataset.storeCopy, { duration: 8000 }); }
  });
  byId('eBarcodeCam').onclick = () => openCamera({ onCode: c => { byId('eBarcode').value = upper(c); } });

  // Etiquetas
  onSegment(byId('lblKind'), v => { prefs.lblKind = v; savePrefs(); segmented(byId('lblKind'), v); renderLabelPreview(); });
  byId('lblSize').onchange = e => { prefs.lblSize = e.target.value; savePrefs(); renderLabelPreview(); };
  byId('lblCopies').addEventListener('input', e => { prefs.lblCopies = Math.max(1, Math.floor(num(e.target.value)) || 1); savePrefs(); syncLblChips(); renderLabelPreview(); });
  byId('lblHeader').addEventListener('input', e => { prefs.lblHeader = e.target.value; savePrefs(); renderLabelPreview(); });
  byId('lblShowName').onchange = e => { prefs.lblShowName = e.target.checked; savePrefs(); renderLabelPreview(); };
  byId('lblShowPrice').onchange = e => { prefs.lblShowPrice = e.target.checked; savePrefs(); renderLabelPreview(); };
  byId('lblByStock').onchange = e => { prefs.lblByStock = e.target.checked; savePrefs(); byId('lblCopies').disabled = e.target.checked; syncLblChips(); renderLabelPreview(); };
  onSegment(byId('lblMode'), setLblMode);
  onSegment(byId('lblQtyMode'), setLblQtyMode);
  byId('lblFixed').addEventListener('input', e => { prefs.lblFixed = Math.max(1, Math.floor(num(e.target.value)) || 1); savePrefs(); syncLblChips(); renderLabelPreview(); });
  byId('lblFixedChips').addEventListener('click', e => { const c = e.target.closest('[data-n]'); if (!c) return; byId('lblFixed').value = c.dataset.n; byId('lblFixed').dispatchEvent(new Event('input', { bubbles: true })); });
  byId('lblCopiesChips').addEventListener('click', e => {
    const c = e.target.closest('[data-n]'); if (!c) return;
    if (prefs.lblByStock) { prefs.lblByStock = false; byId('lblByStock').checked = false; byId('lblCopies').disabled = false; }
    byId('lblCopies').value = c.dataset.n; byId('lblCopies').dispatchEvent(new Event('input', { bubbles: true }));
  });
  byId('lblNumbers').addEventListener('input', debounce(e => { prefs.lblList = e.target.value; savePrefs(); syncLblChips(); renderLabelPreview(); }, 200));
  byId('lblListChips').addEventListener('click', e => { const c = e.target.closest('[data-list]'); if (!c) return; byId('lblNumbers').value = c.dataset.list; prefs.lblList = c.dataset.list; savePrefs(); syncLblChips(); renderLabelPreview(); });
  byId('lblRestart').onchange = async e => {
    if (e.target.checked && !(await ask({ title: '¿Reiniciar la numeración?', message: 'Se van a imprimir números que quizás ya existen en otras etiquetas pegadas. Usalo solo si retiraste las etiquetas anteriores.', confirm: 'Reiniciar desde 1' }))) { e.target.checked = false; return; }
    prefs.lblRestart = e.target.checked; savePrefs(); renderLabelPreview();
  };
  byId('lblSearch').addEventListener('input', debounce(e => { lbl.q = e.target.value; renderLabelList(); }, 120));
  byId('lblList').addEventListener('change', e => {
    const cb = e.target.closest('input[type="checkbox"]');
    if (!cb) return;
    cb.checked ? lbl.selected.add(cb.value) : lbl.selected.delete(cb.value);
    cb.closest('.check-item').classList.toggle('on', cb.checked);
    renderLabelList(); renderLabelPreview();
  });
  byId('lblAll').onclick = () => { $$('#lblList input[type="checkbox"]').forEach(cb => lbl.selected.add(cb.value)); renderLabelList(); renderLabelPreview(); };
  byId('lblNone').onclick = () => { lbl.selected.clear(); lbl.custom = []; renderLabelList(); renderLabelPreview(); };
  byId('lblCustomGen').onclick = () => { byId('lblCustom').value = S.generateSku(); };
  byId('lblCustomForm').addEventListener('submit', e => {
    e.preventDefault();
    const c = upper(byId('lblCustom').value).replace(/\s+/g, '');
    if (!c) return toast('Escribí o generá un código.', 'warn');
    const existing = S.findByCode(c);
    if (existing) lbl.selected.add(existing.id); else if (!lbl.custom.includes(c)) lbl.custom.push(c);
    byId('lblCustom').value = '';
    renderLabelList(); renderLabelPreview();
  });
  byId('lblCustomList').addEventListener('click', e => { const b = e.target.closest('[data-remove]'); if (b) { lbl.custom = lbl.custom.filter(c => c !== b.dataset.remove); renderLabelList(); renderLabelPreview(); } });
  byId('lblPrint').onclick = printLabelsNow;

  // Historial
  byId('histSearch').addEventListener('input', debounce(e => { hist.q = e.target.value; hist.limit = 100; renderHistory(); }, 150));
  byId('histCode').addEventListener('input', debounce(e => { hist.code = e.target.value; hist.limit = 100; renderHistory(); }, 200));
  byId('histBrand').onchange = e => { hist.brand = e.target.value; hist.limit = 100; renderHistory(); };
  byId('histType').onchange = e => { hist.type = e.target.value; hist.limit = 100; renderHistory(); };
  byId('histPeriod').onchange = e => { hist.period = e.target.value; hist.limit = 100; renderHistory(); };
  byId('histReset').onclick = () => {
    Object.assign(hist, { q: '', kind: 'all', code: '', brand: '', type: '', period: 'all', limit: 100 });
    byId('histSearch').value = ''; byId('histCode').value = ''; byId('histPeriod').value = 'all';
    renderHistory();
  };
  // Tocar cualquier movimiento abre la ficha completa de ese código.
  const openFromRow = e => {
    if (!e.target?.closest) return; // eventos del documento (sin elemento): nada que abrir
    const fixBtn = e.target.closest('[data-fix]');
    if (fixBtn) { if (e.type === 'click') { e.stopPropagation(); openFix(fixBtn.dataset.fix); } return; }
    const link = e.target.closest('[data-open-product]');
    if (link) { e.preventDefault(); openProductHistory(link.dataset.openProduct); return; }
    const day = e.target.closest('[data-hsel-day]');
    if (day && e.type === 'click') {
      const rows = filteredHistory().filter(h => new Date(h.at).toDateString() === day.dataset.hselDay);
      const all = rows.every(h => hist.selected.has(h.id));
      rows.forEach(h => (all ? hist.selected.delete(h.id) : hist.selected.add(h.id)));
      renderHistory();
      return;
    }
    const sale = e.target.closest('.tl-item[data-remito-row]');
    if (sale) {
      if (e.type === 'keydown' && e.key !== 'Enter') return;
      openRemitoView(sale.dataset.remitoRow);
      return;
    }
    const row = e.target.closest('.tl-item[data-move]');
    if (!row) return;
    if (hist.select && row.closest('#histList')) {
      if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      toggleHistRow(row);
      return;
    }
    if (e.type === 'keydown' && e.key !== 'Enter') return;
    openMove(row.dataset.move);
  };
  document.addEventListener('click', openFromRow);
  document.addEventListener('keydown', openFromRow);
  onSegment(byId('fixMode'), setFixMode);
  byId('fixQty').addEventListener('input', renderFixPreview);
  byId('fixUnit').addEventListener('change', renderFixPreview);
  byId('fixReasons').addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (!c) return;
    byId('fixReason').value = c.textContent;
    $$('#fixReasons .chip').forEach(x => x.classList.toggle('active', x === c));
    byId('fixReason').classList.remove('has-error'); byId('fixError').hidden = true;
  });
  byId('fixReason').addEventListener('input', () => {
    byId('fixReason').classList.remove('has-error'); byId('fixError').hidden = true;
    $$('#fixReasons .chip').forEach(x => x.classList.toggle('active', x.textContent === byId('fixReason').value));
  });
  byId('fixForm').addEventListener('submit', saveFix);
  byId('memberForm').addEventListener('submit', saveMember);
  byId('accountArea').addEventListener('click', onTeamClick);
  byId('mPassGen').onclick = () => { byId('mPass').value = Math.random().toString(36).slice(2, 6) + Math.floor(1000 + Math.random() * 9000); };
  byId('pdBody').addEventListener('click', e => { const c = e.target.closest('[data-pk]'); if (c) { pd.kind = c.dataset.pk; renderProductHistory(); } });
  byId('pdExport').onclick = () => {
    const it = S.findByCode(pd.sku), skus = new Set([it?.sku || pd.sku, ...(it?.aliases || [])]);
    const rows = state.history.filter(h => skus.has(h.sku));
    if (!IO.exportHistoryCSV(rows, `StockVoz_movimientos_${pd.sku}_${new Date().toLocaleDateString('sv-SE')}.csv`)) toast('Este código no tiene movimientos.', 'warn');
  };
  byId('pdEdit').onclick = () => { const it = S.findByCode(pd.sku); if (it) { byId('productDialog').close(); openEdit(it); } };
  byId('pdLabels').onclick = () => { const it = S.findByCode(pd.sku); if (it) { byId('productDialog').close(); labelsFor([it.id]); } };
  byId('histFilters').addEventListener('click', e => { const c = e.target.closest('[data-k]'); if (c) { hist.kind = c.dataset.k; hist.limit = 100; renderHistory(); } });
  byId('histMore').onclick = () => { hist.limit += 100; renderHistory(); };
  byId('histSelect').onclick = () => setHistSelect(!hist.select);
  byId('histBulkClose').onclick = () => setHistSelect(false);
  byId('histBulkAll').onclick = () => {
    const rows = filteredHistory(), all = rows.every(h => hist.selected.has(h.id));
    rows.forEach(h => (all ? hist.selected.delete(h.id) : hist.selected.add(h.id)));
    renderHistory();
  };
  byId('histBulkDelete').onclick = openHistBulk;
  onSegment(byId('hbMode'), v => { if (!byId('hbMode').querySelector(`[data-v="${v}"]`).disabled) setHbMode(v); });
  byId('hbReasons').addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (!c) return;
    byId('hbReason').value = c.textContent;
    $$('#hbReasons .chip').forEach(x => x.classList.toggle('active', x === c));
    byId('hbReason').classList.remove('has-error'); byId('hbError').hidden = true;
  });
  byId('hbReason').addEventListener('input', () => {
    byId('hbReason').classList.remove('has-error'); byId('hbError').hidden = true;
    $$('#hbReasons .chip').forEach(x => x.classList.toggle('active', x.textContent === byId('hbReason').value));
  });
  byId('hbForm').addEventListener('submit', saveHistBulk);
  byId('histExport').onclick = () => { if (!IO.exportHistoryCSV(filteredHistory())) toast('No hay movimientos para exportar.', 'warn'); };
  byId('histClear').onclick = async () => { if (!ownerOnly('borrar el historial')) return; if (await ask({ title: '¿Borrar todo el historial?', message: 'El stock no cambia. Podés deshacerlo enseguida.', confirm: 'Borrar historial', danger: true })) { S.clearHistory(); toast('Historial borrado', { action: () => S.undo() }); } };

  // Datos
  byId('expXlsx').onclick = async e => {
    const b = e.currentTarget; busy(b, true);
    try { if (await IO.exportXLSX()) toast('Excel descargado'); else toast('No hay productos para exportar.', 'warn'); }
    catch (er) { toast(er.message || 'No se pudo generar el Excel. Probá con CSV.', 'error'); }
    finally { busy(b, false); }
  };
  byId('expCsv').onclick = () => { if (IO.exportInventoryCSV()) toast('CSV descargado'); else toast('No hay productos para exportar.', 'warn'); };
  byId('expJson').onclick = doBackup;
  byId('importInput').onchange = e => { handleImportFile(e.target.files[0]); e.target.value = ''; };
  const dz = byId('dropzone');
  dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('over'); handleImportFile(e.dataTransfer.files[0]); });
  byId('importReplace').onclick = () => commitImport(true);
  byId('importMerge').onclick = () => commitImport(false);
}

function bindExtras() {
  // Cliente / proveedor
  byId('fContactNew').onclick = async () => { const c = await openContact(null, kindForOp(prefs.formOp), byId('fContact').value); if (c) byId('fContact').value = c.name; };
  byId('scanContactNew').onclick = async () => { const c = await openContact(null, kindForOp(prefs.scanOp), byId('scanContact').value); if (c) setSessionContact(c.name); focusScan(); };
  byId('scanContact').addEventListener('change', e => setSessionContact(txt(e.target.value), 'scan'));
  byId('scanDate').value = todayKey();
  byId('scanDate').addEventListener('input', renderScanDate);
  renderScanDate();
  byId('kContact').addEventListener('change', e => { setSessionContact(txt(e.target.value), 'kiosk'); byId('kInput').focus(); });
  byId('contactForm').addEventListener('submit', saveContactForm);
  onSegment(byId('ctdKind'), v => { segmented(byId('ctdKind'), v); byId('ctdKind').dataset.value = v; });
  byId('contactDialog').addEventListener('close', () => { if (contactResolve) { contactResolve(null); contactResolve = null; } });
  byId('ctdDelete').onclick = async () => {
    if (!editingContact || !ownerOnly('eliminar clientes o proveedores')) return;
    if (!(await ask({ title: `¿Eliminar a ${editingContact.name}?`, message: 'Sus movimientos y remitos anteriores no se borran.', confirm: 'Eliminar', danger: true }))) return;
    S.deleteContact(editingContact.id); byId('contactDialog').close(); toast('Contacto eliminado');
  };
  // Vista Clientes
  onSegment(byId('ctKind'), v => { ct.kind = v; ct.filter = null; renderContacts(); });
  byId('ctSearch').addEventListener('input', debounce(e => { ct.q = e.target.value; renderContacts(); }, 150));
  byId('ctNew').onclick = () => openContact(null, ct.kind);
  byId('ctList').addEventListener('click', e => {
    const row = e.target.closest('[data-contact]'), b = e.target.closest('[data-ct]');
    if (!row || !b) return;
    const c = S.findContact(row.dataset.contact);
    if (b.dataset.ct === 'edit') openContact(c);
    else { ct.filter = ct.filter === c.id ? null : c.id; renderContacts(); }
  });
  byId('ctRemitos').addEventListener('click', e => {
    const row = e.target.closest('[data-remito]');
    if (!row) return;
    const b = e.target.closest('[data-rm]');
    if (b) remitoAction(row.dataset.remito, b.dataset.rm); else openRemitoView(row.dataset.remito);
  });
  byId('rvPdf').onclick = async () => {
    busy(byId('rvPdf'), true);
    await remitoAction(viewingRemito, 'pdf');
    busy(byId('rvPdf'), false);
  };
  // Compartir el PDF (celular): sin número, para elegir el chat en el menú del teléfono.
  byId('rvShare').onclick = async () => {
    const r = state.extra.remitos.find(x => x.id === viewingRemito);
    if (!r) return;
    try { await shareRemito({ ...r, phone: '', contact: r.contact && { ...r.contact, phone: '' } }, remitoOpts()); }
    catch (er) { toast(er.message || 'No se pudo generar el PDF.', 'error'); }
  };
  byId('rvSendForm').addEventListener('submit', sendRemitoTo);
  const rvMove = e => {
    const tr = e.target.closest('[data-rv-move]');
    if (!tr || (e.type === 'keydown' && e.key !== 'Enter')) return;
    byId('remitoView').close();
    setTimeout(() => openMove(tr.dataset.rvMove), 150);
  };
  byId('rvBody').addEventListener('click', rvMove);
  byId('rvBody').addEventListener('keydown', rvMove);
  byId('mvFix').onclick = () => { const id = viewingMove; byId('moveDialog').close(); setTimeout(() => openFix(id), 150); };
  byId('mvProduct').onclick = () => {
    const h = state.history.find(x => x.id === viewingMove);
    byId('moveDialog').close();
    if (h && !(byId('productDialog').open && pd.sku === upper(h.sku))) setTimeout(() => openProductHistory(h.sku), 150);
  };
  byId('mvBody').addEventListener('click', e => {
    const l = e.target.closest('[data-goto-move]');
    if (l) { e.preventDefault(); openMove(l.dataset.gotoMove); return; }
    const rm = e.target.closest('[data-open-remito]');
    if (rm) { e.preventDefault(); byId('moveDialog').close(); setTimeout(() => openRemitoView(rm.dataset.openRemito), 150); }
  });
  byId('ctRemitosSub').addEventListener('click', e => { if (e.target.closest('[data-ct-all]')) { e.preventDefault(); ct.filter = null; renderContacts(); } });
  // Remitos
  byId('scanRemito').onclick = finishScan;
  byId('sbFinish').onclick = () => finishScan();
  // Celular: las opciones de Escanear empiezan plegadas.
  if (matchMedia('(max-width: 960px)').matches) byId('scanOptions').open = false;
  byId('kRemito').onclick = finishScan;
  byId('rmFinish').onclick = finishWithoutSending;
  byId('rmPriced').onchange = e => { pendingRemito.priced = e.target.checked; renderRemitoLines(); };
  byId('rmContact').addEventListener('input', fillRemitoPhone);
  byId('rmPhone').addEventListener('input', e => { delete e.target.dataset.auto; });
  byId('rmDate').addEventListener('input', renderRemitoDate);
  byId('rmLines').addEventListener('input', e => {
    const inp = e.target.closest('.rm-price');
    if (!inp || pendingRemito.created) return;
    pendingRemito.lines[Number(inp.dataset.line)].price = parseMoney(inp.value);
    inp.classList.toggle('has-error', !parseMoney(inp.value));
    updateRemitoTotals();
  });
  byId('rmTotals').addEventListener('input', e => {
    if (pendingRemito.created) return;
    if (e.target.id === 'rmDiscount') pendingRemito.discount = Math.min(100, Math.max(0, num(e.target.value)));
    if (e.target.id === 'rmPayment') pendingRemito.payment = e.target.value;
    updateRemitoTotals();
  });
  byId('rvVoid').onclick = () => voidSale(viewingRemito);
  // Si el remito ya se numeró (p. ej. se canceló el envío) y se cierra el diálogo, la salida queda terminada.
  byId('remitoDialog').addEventListener('close', () => { if (pendingRemito?.finish && pendingRemito.created) endScanSession(pendingRemito.created); });
  byId('remitoForm').addEventListener('submit', e => sendRemito(e, 'wa'));
  byId('rmDownload').onclick = e => sendRemito(e, 'download');
  // Reportes
  byId('rpPeriod').onchange = e => {
    rp.period = e.target.value;
    // Al elegir fechas se arranca con las del período que se estaba viendo (o este mes).
    if (rp.period === 'rango' && !rp.from) { rp.from = R.isoDay(R.periodRange({ period: 'mes' }).from); rp.to = R.isoDay(Date.now()); }
    renderReports();
  };
  const setRange = () => { rp.from = byId('rpFrom').value; rp.to = byId('rpTo').value; renderReports(); };
  byId('rpFrom').onchange = setRange;
  byId('rpTo').onchange = setRange;
  byId('rpUser').onchange = e => { rp.user = e.target.value; renderReports(); };
  // Ventas: agrupar por día o mes, desplegar las ventas de un producto y abrir una venta.
  const onRpBody = e => {
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('[data-open-product]')) return; // lo abre el manejador general
    const b = e.target.closest('[data-rp-group] [data-v]');
    if (b) { if (e.type === 'click') { rp.group = b.dataset.v; renderReports(); } return; }
    const sale = e.target.closest('[data-rp-sale]');
    if (sale) { e.preventDefault(); openRemitoView(sale.dataset.rpSale); return; }
    const row = e.target.closest('[data-rp-sku]');
    if (!row) return;
    e.preventDefault();
    const k = row.dataset.rpSku;
    if (rp.open.has(k)) rp.open.delete(k); else rp.open.add(k);
    renderReports();
    byId('rpBody').querySelector(`[data-rp-sku="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
  };
  byId('rpBody').addEventListener('click', onRpBody);
  byId('rpBody').addEventListener('keydown', onRpBody);
  byId('rpBody').addEventListener('change', e => {
    const t = e.target;
    if (t.matches('[data-avg-period]')) { rpAvg.period = t.value; renderReports(); }
    else if (t.matches('[data-avg-from]')) { rpAvg.from = t.value; renderReports(); }
    else if (t.matches('[data-avg-to]')) { rpAvg.to = t.value; renderReports(); }
  });
  byId('rpExportSales').onclick = () => { const o = rpOpts(); if (!IO.exportSalesCSV(R.periodRemitos(state.extra.remitos, o), `StockVoz_ventas_${R.rangeTag(o)}.csv`)) toast('No hay ventas ni compras con precio en el período.', 'warn'); };
  byId('rpExport').onclick = () => { const o = rpOpts(); if (!IO.exportHistoryCSV(R.periodRows(state.history, o), `StockVoz_movimientos_${R.rangeTag(o)}.csv`)) toast('No hay movimientos en el período.', 'warn'); };
  R.bindChart(byId('rpBody'));
  // Modo mostrador
  onSegment(byId('kOp'), chooseScanOp);
  byId('kForm').addEventListener('submit', e => { e.preventDefault(); const v = byId('kInput').value; byId('kInput').value = ''; handleScan(v, 'mostrador'); });
  byId('kExit').onclick = () => { location.hash = '#/escanear'; };
  byId('kUndo').onclick = () => { const last = session.feed.find(f => !f.undone); if (last) revertScan(last.id); byId('kInput').focus(); };
  byId('kiosk').addEventListener('click', e => { if (!e.target.closest('button, input, a, .segmented')) byId('kInput').focus(); });
  // Precios y ventas (ajuste del negocio)
  byId('pricesOn').onchange = async e => {
    if (!ownerOnly('activar o desactivar los precios')) { e.target.checked = S.pricesOn(); return; }
    if (!cloud.planAllows('precios')) { e.target.checked = false; toast('Los precios están en el plan Stock + Precios. Pedilo desde Cuenta.', 'warn'); return; }
    // Una venta sin confirmar no puede quedar a medias: apagando los precios se descarta (no se descontó nada).
    const n = cartPending().length;
    if (!e.target.checked && n) {
      const ok = await ask({ title: 'Tenés una venta sin confirmar', message: `Hay ${n} lectura${n === 1 ? '' : 's'} en la venta (todavía no se descontó nada del stock). Si apagás los precios, la venta se descarta.`, confirm: 'Apagar y descartar la venta', cancel: 'Dejar los precios', danger: true });
      if (!ok) { e.target.checked = true; return; }
      resetSession();
    }
    S.setPricesEnabled(e.target.checked);
    toast(e.target.checked ? 'Precios y ventas activados. Cargá precios en Inventario y usá "Es una venta" al escanear salidas.' : 'Precios ocultos. Los que cargaste quedan guardados por si los volvés a activar.', 'info');
  };
  // Importes: al salir del campo se muestran con separador de miles (12.500).
  document.addEventListener('focusout', e => {
    if (!e.target.matches?.('input.money')) return;
    const v = parseMoney(e.target.value);
    if (txt(e.target.value) && v != null) e.target.value = fmt(v);
  });
  // Manual
  byId('manualOpenAll').onclick = () => { const all = $$('.manual-topic'), open = all.some(d => !d.open); all.forEach(d => { d.open = open; }); byId('manualOpenAll').lastChild.textContent = open ? 'Cerrar todo' : 'Abrir todo'; };
  byId('manualPrint').onclick = () => {
    $$('.manual-topic').forEach(d => { d.open = true; });
    // Se imprime siempre con el tema claro (texto negro sobre blanco) y después se vuelve al tema elegido.
    const theme = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = 'light';
    document.body.classList.add('print-manual');
    window.addEventListener('afterprint', () => { document.body.classList.remove('print-manual'); document.documentElement.dataset.theme = theme; }, { once: true });
    window.print();
  };
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'activated' && navigator.serviceWorker.controller) {
            toast('Hay una versión nueva de StockVoz.', { type: 'info', actionLabel: 'Actualizar', action: () => location.reload(), duration: 15000 });
          }
        });
      });
    } catch { /* sin modo offline */ }
  });
}

function init() {
  const loaded = S.load();
  if (!loaded.ok) toast('No se pudieron leer los datos locales. Podés restaurar una copia JSON en Datos.', 'error');
  else if (loaded.migrated) toast('Se recuperaron datos de una versión anterior. Te recomendamos descargar una copia.', 'warn');

  fillSelects();
  hydrateIcons();
  $$('[data-year]').forEach(el => { el.textContent = new Date().getFullYear(); });
  byId('appVersion').textContent = `v${CONFIG.VERSION}`;
  initInteractions();
  renderCreator();
  setTheme(document.documentElement.dataset.theme);
  applyPricesUI();
  setTask(prefs.task);
  setFormOp(prefs.formOp);
  setScanOp(prefs.scanOp);
  byId('scanQty').value = prefs.scanQty;
  byId('scanUnknown').value = prefs.scanUnknown;
  byId('scanSound').checked = prefs.sound;
  segmented(byId('lblKind'), prefs.lblKind);
  byId('lblSize').value = L.LABEL_SIZES[prefs.lblSize] ? prefs.lblSize : 'r50x25';
  byId('lblCopies').value = prefs.lblCopies;
  byId('lblCopies').disabled = prefs.lblByStock;
  byId('lblHeader').value = prefs.lblHeader;
  byId('lblShowName').checked = prefs.lblShowName;
  byId('lblShowPrice').checked = prefs.lblShowPrice;
  byId('lblByStock').checked = prefs.lblByStock;
  byId('lblFixed').value = prefs.lblFixed;
  byId('lblNumbers').value = prefs.lblList;
  prefs.lblRestart = false; // por seguridad, nunca arranca activado
  setLblMode(prefs.lblMode);
  setInvFilter('all');
  byId('voiceAutoSave').checked = prefs.voiceAutoSave;
  byId('voiceSpeak').checked = prefs.voiceSpeak;
  byId('voiceBadge').className =`badge ${recog ? 'badge-success' : 'badge-warn'}`;
  byId('voiceBadge').textContent = recog ? 'Disponible' : 'No disponible';
  if (!recog) { byId('micBtn').disabled = true; byId('micStatus').textContent = 'Este navegador no admite dictado. Escribí el producto o usá Chrome.'; }

  bindEvents();
  bindExtras();
  initHardwareScanner(code => (currentView === 'precios' ? priceLookup(code) : handleScan(code, 'pistola')));

  // Cambios de otra pestaña: solo se muestran (esa pestaña ya los sube a la nube).
  S.subscribe(reason => { renderAll(); if (reason !== 'tab') cloud.schedulePush(); if (reason !== 'blue' && reason !== 'fx') scheduleSalesBlue(); });
  S.watchOtherTabs();
  cloud.setHooks({
    conflict: askConflict,
    sessionLost: () => { toast('Tu sesión venció o tu cuenta fue deshabilitada. Ingresá de nuevo.', 'warn'); rerenderAuth(); },
    account: () => { renderAll(); document.body.classList.toggle('shop-on', shopOn()); renderOrdersBadge(); if (currentView === 'cuenta') renderAccount(); if (currentView === 'tienda') renderMsTop(); if (shopEdit && byId('editDialog').open) renderPhotos(); warnPlanOnce(); },
  });
  cloud.onStatus(st => { renderSync(st); if (currentView === 'datos') renderStorageInfo(); });
  renderSync();
  renderDatalists();
  byId('navCount').textContent = state.items.length;
  route();
  cloud.start();
  setTimeout(warnPlanOnce, 1500);
  scheduleSalesBlue();
  registerServiceWorker();
  setInterval(() => { if (currentView === 'panel') renderPanel(); renderSync(); }, 60000);
}

init();
