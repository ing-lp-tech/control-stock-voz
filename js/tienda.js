// Tienda online pública de cada comercio: /t/<dirección> (en la PC de prueba: tienda.html?t=<dirección>).
// Catálogo con fotos, filtros por categoría, stock al día y pedidos por WhatsApp. No hay pago online.
import { CONFIG } from './config.js';
import { esc, fmt, moneyIn } from './utils.js';
import { fetchBlue } from './fx.js';

const $ = id => document.getElementById(id);
const NEW_PICK = '__new', SALE_PICK = '__sale';
const view = { cat: '', sub: '', q: '', sort: '' };
let shop = null; // datos de la tienda
let items = [];
let rate = null; // dólar para mostrar en pesos (si el comercio cobra en pesos con precios en dólares)

// ---------- Datos ----------
async function rpc(fn, args) {
  const key = CONFIG.SUPABASE_ANON_KEY;
  const headers = { 'Content-Type': 'application/json', apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) };
  const r = await fetch(`${CONFIG.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`Error ${r.status}`);
  return r.json();
}
// Estadísticas: una visita por persona y día; cada producto se cuenta una vez por visita.
// Las vistas previas de estilo (?estilo=) no cuentan: son del mismo comerciante.
const preview = () => new URLSearchParams(location.search).has('estilo');
const seen = new Set();
function hit(kind, item = null) {
  if (!shop?.slug || preview()) return;
  try {
    if (kind === 'visit') {
      const k = `stockvoz_visita_${shop.slug}`, today = new Date().toDateString();
      if (localStorage.getItem(k) === today) return;
      localStorage.setItem(k, today);
    } else if (kind === 'view') {
      if (seen.has(item)) return;
      seen.add(item);
    }
  } catch { /* sin almacenamiento: se cuenta igual */ }
  rpc('sv_store_hit', { p_slug: shop.slug, p_kind: kind, p_item: item }).catch(() => {});
}
const slugFromUrl = () => {
  const m = location.pathname.match(/\/t\/([a-z0-9-]+)\/?$/i);
  return (m?.[1] || new URLSearchParams(location.search).get('t') || '').toLowerCase();
};
const isLocal = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.port === '8000';
const storeUrl = slug => (isLocal() ? `${location.origin}${location.pathname}?t=${slug}` : `${location.origin}/t/${slug}`);

// ---------- Precios (misma lógica que la app) ----------
const settings = () => shop?.settings || {};
const pricesOn = () => !!settings().prices;
const baseCur = () => (settings().currency === 'USD' ? 'USD' : 'ARS');
const chargeArs = () => baseCur() === 'USD' && !!settings().ars;
const storeCur = () => (chargeArs() ? 'ARS' : baseCur());
const perOf = i => (i.pricePer === 'dozen' && (i.unitName || 'unidades') === 'unidades' ? 'dozen' : 'unit');
const perFactor = per => (per === 'dozen' ? 12 : 1);
function roundArs(n) {
  const r = [0, 10, 100, 500, 1000].includes(Number(settings().arsRound)) ? Number(settings().arsRound) : 100;
  return r > 0 ? Math.max(r, Math.round(n / r) * r) : Math.round(n);
}
// { price, cur, per, before? } o null (sin precio: "Consultar precio").
function priceOf(i) {
  if (!pricesOn()) return null;
  const per = perOf(i);
  let base = null, cur = storeCur();
  if (chargeArs()) {
    if (i.priceArs > 0) base = i.priceArs;
    else if (i.price > 0 && rate) base = roundArs(i.price * rate);
    else if (i.price > 0) { base = i.price; cur = 'USD'; } // sin cotización: se muestra en dólares
  } else if (i.price > 0) base = i.price;
  const o = i.offer?.price > 0 && i.offer.cur === cur ? i.offer.price : null;
  if (o && (!base || o < base)) return { price: o, cur, per, before: base };
  return base ? { price: base, cur, per } : null;
}
const money = (n, cur) => moneyIn(n, cur);
const perText = per => (per === 'dozen' ? 'la docena' : 'c/u');

// ---------- Producto ----------
const cap = s => { const t = String(s || '').trim().toLocaleLowerCase('es-AR'); return t ? t[0].toLocaleUpperCase('es-AR') + t.slice(1) : ''; };
const titleOf = i => cap(i.type) || i.sku || 'Producto';
const isNew = i => !!i.newUntil && Date.parse(i.newUntil) > Date.now();
const pieces = i => (i.unitName || 'unidades') === 'unidades';
const byDozen = i => pieces(i) && i.displayUnit === 'dozen';
const UNIT_NAMES = { unidades: 'unidades', cajas: 'cajas', paquetes: 'paquetes', pares: 'pares', rollos: 'rollos', kg: 'kg', g: 'g', m: 'metros', l: 'litros', otra: 'unidades' };
// Aviso de stock: Agotado / Últimas… (no se muestra el número exacto si hay de sobra).
function stockOf(i) {
  const u = Number(i.units) || 0;
  if (u <= 0) return { out: true, text: 'Agotado' };
  if (byDozen(i)) { const dz = Math.floor(u / 12); return u <= 36 ? { low: true, text: dz >= 1 ? `Últimas ${dz} docena${dz === 1 ? '' : 's'}` : 'Últimas unidades' } : null; }
  if (pieces(i) && u <= 5) return { low: true, text: u === 1 ? 'Última unidad' : `Últimas ${fmt(u)} unidades` };
  return null;
}
const catOf = id => shop.categories.find(c => c.id === id) || null;
const mainCatOf = i => { const c = catOf(i.cat); return c ? c.parent || c.id : ''; };
const catPath = id => { const c = catOf(id); if (!c) return ''; const p = c.parent ? catOf(c.parent) : null; return p ? `${p.name} › ${c.name}` : c.name; };

// ---------- Fotos ----------
// En Vercel: /api/img (queda guardada en su red). Si no responde (p. ej. en la PC de prueba), se pide a Supabase.
const photoSrc = id => `/api/img?id=${encodeURIComponent(id)}`;
async function photoFallback(img) {
  if (img.dataset.fb) {
    if (img.classList.contains('st-logo')) img.replaceWith(document.createTextNode(shop?.name || ''));
    img.closest('.st-ph')?.classList.add('is-missing');
    return;
  }
  img.dataset.fb = '1';
  try {
    const r = await rpc('sv_store_photo', { p_id: img.dataset.id });
    if (r.ok) img.src = `data:${r.mime};base64,${r.data}`; else img.closest('.st-ph')?.classList.add('is-missing');
  } catch { img.closest('.st-ph')?.classList.add('is-missing'); }
}
const imgTag = (id, alt, eager = false) => `<img src="${photoSrc(id)}" data-id="${esc(id)}" alt="${esc(alt)}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">`;
document.addEventListener('error', e => { if (e.target?.tagName === 'IMG' && e.target.dataset.id) photoFallback(e.target); }, true);

// ---------- WhatsApp ----------
function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length === 10) d = `549${d}`;
  if (d.length === 12 && d.startsWith('54') && !d.startsWith('549')) d = `549${d.slice(2)}`;
  return d.length >= 10 ? d : '';
}
const wa = text => { const n = waNumber(shop.phone); return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : ''; };
const productUrl = i => `${storeUrl(shop.slug)}#p=${encodeURIComponent(i.id)}`;
const askText = i => (shop.store.productMessage || 'Hola! Quiero consultar por {producto}.').replace('{producto}', `${titleOf(i)}${i.brand ? ` ${cap(i.brand)}` : ''} (cód. ${i.sku})`) + `\n${productUrl(i)}`;

// ---------- Pedido (carrito) ----------
const cartKey = () => `stockvoz_pedido_${shop.slug}`;
let cart = [];
const loadCart = () => { try { cart = (JSON.parse(localStorage.getItem(cartKey())) || []).filter(l => items.some(i => i.id === l.id) && l.qty > 0); } catch { cart = []; } };
const saveCart = () => { try { localStorage.setItem(cartKey(), JSON.stringify(cart)); } catch { /* sin almacenamiento */ } renderCartButton(); };
const modeLabel = (i, mode, n = 2) => (mode === 'dozen' ? (n === 1 ? 'docena' : 'docenas') : pieces(i) ? (n === 1 ? 'unidad' : 'unidades') : UNIT_NAMES[i.unitName] || 'unidades');
function lineAmount(i, l) {
  const p = priceOf(i);
  if (!p) return null;
  const units = l.qty * (l.mode === 'dozen' ? 12 : 1);
  return { amount: (units / perFactor(p.per)) * p.price, cur: p.cur };
}
function addToCart(id, qty, mode) {
  const l = cart.find(x => x.id === id && x.mode === mode);
  if (l) l.qty += qty; else cart.push({ id, qty, mode });
  saveCart();
  toast(`Agregado: ${qty} ${modeLabel(items.find(i => i.id === id), mode, qty)}`);
}
function renderCartButton() {
  const n = cart.length;
  $('stCartCount').hidden = !n;
  $('stCartCount').textContent = n;
  const fab = $('stCartFab');
  fab.hidden = !n || !!vacation();
  fab.innerHTML = `<span>Ver pedido</span><b>${n} producto${n === 1 ? '' : 's'}</b>`;
}

// ---------- Interfaz ----------
let toastT;
function toast(msg) {
  const t = $('stToast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2200);
}
function rows() {
  const q = view.q.toLocaleLowerCase('es-AR').normalize('NFD').replace(/[̀-ͯ]/g, '');
  let list = items.filter(i => {
    if (view.cat === NEW_PICK && !isNew(i)) return false;
    if (view.cat === SALE_PICK && !priceOf(i)?.before) return false;
    if (view.cat && view.cat !== NEW_PICK && view.cat !== SALE_PICK && mainCatOf(i) !== view.cat) return false;
    if (view.sub && i.cat !== view.sub) return false;
    if (!q) return true;
    return [i.sku, i.brand, i.type, i.desc, catPath(i.cat)].some(v => String(v || '').toLocaleLowerCase('es-AR').normalize('NFD').replace(/[̀-ͯ]/g, '').includes(q));
  });
  const unitPrice = i => { const p = priceOf(i); return p ? p.price / perFactor(p.per) : Infinity; };
  const sorts = {
    new: (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
    asc: (a, b) => unitPrice(a) - unitPrice(b),
    desc: (a, b) => (unitPrice(b) === Infinity ? -1 : unitPrice(b)) - (unitPrice(a) === Infinity ? -1 : unitPrice(a)),
    az: (a, b) => titleOf(a).localeCompare(titleOf(b), 'es'),
    '': (a, b) => (isNew(b) - isNew(a)) || (!!priceOf(b)?.before - !!priceOf(a)?.before) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
  };
  list = list.sort(sorts[view.sort] || sorts['']);
  // Los agotados van al final.
  return [...list.filter(i => !stockOf(i)?.out), ...list.filter(i => stockOf(i)?.out)];
}
// Precio con descuento por transferencia (si el comercio lo configuró).
const transferPct = () => { const n = Number(shop?.store?.transferPct); return n > 0 && n <= 50 ? n : 0; };
function priceHtml(i, big = false) {
  const p = priceOf(i);
  if (!p) return `<span class="st-price-ask">Consultar precio</span>`;
  const t = transferPct(), tp = t ? (p.cur === 'ARS' ? Math.round(p.price * (1 - t / 100)) : Math.round(p.price * (1 - t / 100) * 100) / 100) : 0;
  return `<span class="st-price${big ? ' is-big' : ''}">${p.before ? `<s>${money(p.before, p.cur)}</s>` : ''}<b>${money(p.price, p.cur)}</b><small>${perText(p.per)}</small></span>${t ? `<span class="st-transfer">${money(tp, p.cur)} con transferencia</span>` : ''}`;
}
// Modo vacaciones: la tienda se ve, pero no toma pedidos.
function vacation() {
  const v = shop?.store?.vacation;
  if (!v?.on) return null;
  if (v.until && new Date(`${v.until}T23:59:59`) < new Date()) return null;
  return v;
}
function badges(i) {
  const p = priceOf(i), s = stockOf(i), out = [];
  if (s?.out) out.push('<span class="st-badge is-out">Agotado</span>');
  if (p?.before) out.push(`<span class="st-badge is-sale">Oferta −${fmt((1 - p.price / p.before) * 100, 0)}%</span>`);
  if (isNew(i)) out.push('<span class="st-badge is-new">Nuevo</span>');
  return out.length ? `<div class="st-badges">${out.join('')}</div>` : '';
}
// Con mouse: al pasar por arriba se ve la segunda foto (en el celular no se descarga).
const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
function card(i, k) {
  const s = stockOf(i), ph = i.photos?.[0], alt = canHover ? i.photos?.[1] : null;
  return `<article class="st-card${s?.out ? ' is-out' : ''}">
    <button class="st-card-link" type="button" data-open="${esc(i.id)}" aria-label="Ver ${esc(titleOf(i))}">
      <div class="st-ph${alt ? ' has-alt' : ''}">${ph ? imgTag(ph, titleOf(i), k < 4) : '<span class="st-ph-empty">Sin foto</span>'}${alt ? imgTag(alt, '').replace('<img ', '<img class="st-ph-alt" ') : ''}${badges(i)}</div>
      <div class="st-card-body">
        ${i.brand ? `<span class="st-card-brand">${esc(i.brand)}</span>` : ''}
        <h3 class="st-card-title">${esc(titleOf(i))}</h3>
        <span class="st-card-sku">Cód. ${esc(i.sku)}</span>
        ${priceHtml(i)}
        <span class="st-card-meta">${byDozen(i) ? 'Venta por docena' : pieces(i) ? 'Venta por unidad' : `Por ${esc(UNIT_NAMES[i.unitName] || 'unidad')}`}${s && !s.out ? ` · <em>${esc(s.text)}</em>` : ''}</span>
      </div>
    </button>
    ${s?.out || vacation() ? '' : `<button class="st-add" type="button" data-quick="${esc(i.id)}" aria-label="Agregar ${esc(titleOf(i))} al pedido">Agregar</button>`}
  </article>`;
}
function renderChips() {
  const tops = shop.categories.filter(c => !c.parent && items.some(i => mainCatOf(i) === c.id));
  const extra = [items.some(isNew) ? [NEW_PICK, 'Nuevos ingresos'] : null, items.some(i => priceOf(i)?.before) ? [SALE_PICK, 'Ofertas'] : null].filter(Boolean);
  const chips = [['', 'Todo'], ...extra, ...tops.map(c => [c.id, c.name])];
  $('stChips').innerHTML = chips.length > 1 ? chips.map(([id, n]) => `<button type="button" class="st-chip${view.cat === id ? ' is-on' : ''}" data-cat="${esc(id)}">${esc(n)}</button>`).join('') : '';
  const subs = view.cat && view.cat !== NEW_PICK && view.cat !== SALE_PICK ? shop.categories.filter(c => c.parent === view.cat && items.some(i => i.cat === c.id)) : [];
  $('stSubChips').hidden = !subs.length;
  $('stSubChips').innerHTML = subs.length ? [['', 'Todo'], ...subs.map(c => [c.id, c.name])].map(([id, n]) => `<button type="button" class="st-chip is-sub${view.sub === id ? ' is-on' : ''}" data-sub="${esc(id)}">${esc(n)}</button>`).join('') : '';
}
function renderNav() {
  const tops = shop.categories.filter(c => !c.parent && items.some(i => mainCatOf(i) === c.id));
  const links = [
    ...(tops.length ? [`<div class="st-nav-drop"><button type="button" class="st-nav-link" data-cat="" aria-haspopup="true">Productos <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><div class="st-nav-menu">${tops.map(c => `<button type="button" data-cat="${esc(c.id)}">${esc(c.name)}</button>`).join('')}</div></div>`] : [`<button type="button" class="st-nav-link" data-cat="">Productos</button>`]),
    ...(items.some(isNew) ? [`<button type="button" class="st-nav-link" data-cat="${NEW_PICK}">Nuevos ingresos</button>`] : []),
    ...(items.some(i => priceOf(i)?.before) ? [`<button type="button" class="st-nav-link" data-cat="${SALE_PICK}">Ofertas</button>`] : []),
    `<a class="st-nav-link" href="#contacto">Contacto</a>`,
  ];
  $('stNav').innerHTML = links.join('');
  $('stDrawerPanel').innerHTML = `<div class="st-drawer-head"><b>${esc(shop.name)}</b><button class="st-icon" type="button" data-drawer-close aria-label="Cerrar menú"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    <button type="button" data-cat="">Todos los productos</button>
    ${items.some(isNew) ? `<button type="button" data-cat="${NEW_PICK}">Nuevos ingresos</button>` : ''}
    ${items.some(i => priceOf(i)?.before) ? `<button type="button" data-cat="${SALE_PICK}">Ofertas</button>` : ''}
    ${tops.map(c => `<button type="button" data-cat="${esc(c.id)}">${esc(c.name)}</button>${shop.categories.filter(s => s.parent === c.id && items.some(i => i.cat === s.id)).map(s => `<button type="button" class="is-sub" data-cat="${esc(c.id)}" data-sub="${esc(s.id)}">${esc(s.name)}</button>`).join('')}`).join('')}
    <a href="#contacto" data-drawer-close>Contacto</a>`;
}
function renderGrid() {
  const list = rows();
  const title = view.cat === NEW_PICK ? 'Nuevos ingresos' : view.cat === SALE_PICK ? 'Ofertas' : view.sub ? catPath(view.sub) : view.cat ? catOf(view.cat)?.name : 'Productos';
  $('stTitle').textContent = title || 'Productos';
  $('stCount').textContent = items.length ? `${fmt(list.length)} producto${list.length === 1 ? '' : 's'}${view.q ? ` para “${view.q}”` : ''}` : '';
  $('stGrid').innerHTML = list.length ? list.map(card).join('')
    : `<div class="st-empty">${items.length ? 'No hay productos con ese filtro.' : 'Todavía no hay productos publicados. ¡Volvé pronto!'}</div>`;
  renderChips();
}
const SOCIAL_ICONS = {
  instagram: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".6" fill="currentColor"/></svg>',
  tiktok: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5"/><path d="M14 3c.5 2.6 2.4 4.4 5 4.6"/></svg>',
  facebook: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 8h-2a2 2 0 0 0-2 2v11"/><path d="M8 13h6"/><rect x="3" y="3" width="18" height="18" rx="4"/></svg>',
};
const defaultWaMsg = () => shop.store.waMessage || `Hola ${shop.name}! Vi tu tienda y quiero hacer una consulta.`;
function renderFooter() {
  const st = shop.store || {}, n = waNumber(shop.phone);
  const socials = [['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['facebook', 'Facebook']].filter(([k]) => /^https:\/\//.test(st[k] || ''));
  const map = st.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(st.address)}` : '';
  $('stFooter').innerHTML = `<div><h2>${esc(shop.name)}</h2>${st.about ? `<p class="st-about">${esc(st.about)}</p>` : '<p>Consultas y pedidos por WhatsApp.</p>'}
      ${socials.length ? `<div class="st-socials">${socials.map(([k, l]) => `<a href="${esc(st[k])}" target="_blank" rel="noopener noreferrer" aria-label="${l}">${SOCIAL_ICONS[k]}</a>`).join('')}</div>` : ''}</div>
    <div class="st-footer-links">
      ${n ? `<a href="${wa(defaultWaMsg())}" target="_blank" rel="noopener noreferrer">WhatsApp: +${esc(n)}</a>` : ''}
      ${st.hours ? `<span><b>Horario:</b> ${esc(st.hours)}</span>` : ''}
      ${st.address ? `<a href="${map}" target="_blank" rel="noopener noreferrer">${esc(st.address)} · Ver mapa</a>` : ''}
    </div>
    <p class="st-mark" aria-hidden="true">${esc(shop.name)}</p>`;
  const f = $('stWaFloat');
  f.hidden = !n || st.waFloat === false;
  if (n) f.href = wa(defaultWaMsg());
}
// Encabezado: logo (o el nombre), portada con fotos que pasan solas, beneficios y aviso de vacaciones.
const BENEFIT_SVG = {
  truck: '<path d="M3 6h11v10H3z"/><path d="M14 9h4l3 3v4h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  card: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h3"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 21v-5h-5"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
};
let heroTimer = null;
function renderTop() {
  const st = shop.store || {};
  $('stName').innerHTML = st.logo ? `<img class="st-logo" src="${photoSrc(st.logo)}" data-id="${esc(st.logo)}" alt="${esc(shop.name)}">` : esc(shop.name);
  const hero = Array.isArray(st.hero) ? st.hero.slice(0, 3) : [];
  const h = $('stHero');
  h.hidden = !hero.length;
  if (hero.length) {
    // La foto se ve entera (16:9). En el celular el título va debajo; en la computadora, encima.
    h.classList.toggle('has-text', !!(st.heroTitle || st.heroText));
    h.innerHTML = `<div class="st-hero-media"><div class="st-hero-track" id="stHeroTrack">${hero.map((id, k) => `<div class="st-hero-slide st-ph">${imgTag(id, k ? '' : (st.heroTitle || shop.name), k === 0)}</div>`).join('')}</div>
      ${hero.length > 1 ? `<div class="st-dots st-hero-dots">${hero.map((_, k) => `<button type="button" data-hero-dot="${k}" aria-label="Foto ${k + 1}"${k ? '' : ' aria-current="true"'}></button>`).join('')}</div>` : ''}</div>
      ${st.heroTitle || st.heroText ? `<div class="st-hero-text">${st.heroTitle ? `<h2>${esc(st.heroTitle)}</h2>` : ''}${st.heroText ? `<p>${esc(st.heroText)}</p>` : ''}<a class="st-btn" href="#productos">Ver productos</a></div>` : ''}`;
    const track = $('stHeroTrack');
    const go = k => track.scrollTo({ left: track.clientWidth * k, behavior: 'smooth' });
    track.addEventListener('scroll', () => {
      const k = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
      h.querySelectorAll('[data-hero-dot]').forEach((b, j) => b.toggleAttribute('aria-current', j === k));
    }, { passive: true });
    h.addEventListener('click', e => { const d = e.target.closest('[data-hero-dot]'); if (d) go(Number(d.dataset.heroDot)); });
    clearInterval(heroTimer);
    if (hero.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      heroTimer = setInterval(() => {
        if (document.hidden || h.matches(':hover')) return;
        const k = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
        go((k + 1) % hero.length);
      }, 5000);
    }
  }
  const ben = (Array.isArray(st.benefits) ? st.benefits : []).filter(b => b?.text).slice(0, 4);
  $('stBenefits').hidden = !ben.length;
  $('stBenefits').innerHTML = ben.length ? `<div class="st-benefits-in">${ben.map(b => `<div class="st-benefit"><svg viewBox="0 0 24 24" aria-hidden="true">${BENEFIT_SVG[b.icon] || BENEFIT_SVG.star}</svg><span>${esc(b.text)}</span></div>`).join('')}</div>` : '';
  const v = vacation();
  let vb = $('stVacation');
  if (v && !vb) { vb = document.createElement('div'); vb.id = 'stVacation'; vb.className = 'st-vacation'; $('stMain').prepend(vb); }
  if (vb) {
    vb.hidden = !v;
    if (v) vb.innerHTML = `<b>Estamos de vacaciones${v.until ? ` hasta el ${new Date(`${v.until}T12:00:00`).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' })}` : ''}.</b> ${esc(v.message || 'Podés mirar el catálogo y escribirnos: te respondemos a la vuelta.')}`;
  }
}

// ---------- Detalle del producto ----------
function qtyControls(i, mode) {
  const modes = byDozen(i) ? ['dozen', 'unit'] : pieces(i) ? ['unit', 'dozen'] : ['unit'];
  return `<div class="st-buy">
    ${modes.length > 1 ? `<div class="st-seg" role="radiogroup" aria-label="Cómo lo querés">${modes.map(m => `<button type="button" role="radio" aria-checked="${m === mode}" data-mode="${m}">${m === 'dozen' ? 'Por docena' : 'Por unidad'}</button>`).join('')}</div>` : ''}
    <div class="st-qty"><button type="button" data-step="-1" aria-label="Uno menos">−</button><input id="spQty" type="number" inputmode="numeric" min="1" value="1" aria-label="Cantidad"><button type="button" data-step="1" aria-label="Uno más">+</button><span id="spUnit">${esc(modeLabel(i, mode))}</span></div>
  </div>`;
}
function openProduct(id, push = true) {
  const i = items.find(x => x.id === id);
  if (!i) return;
  const s = stockOf(i), photos = i.photos || [], mode = byDozen(i) ? 'dozen' : 'unit', ask = wa(askText(i));
  $('stProductBody').innerHTML = `<button class="st-icon st-close" type="button" data-close aria-label="Cerrar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    <div class="st-gallery">
      <div class="st-gallery-track" id="spTrack">${photos.length ? photos.map((p, k) => `<div class="st-ph">${imgTag(p, `${titleOf(i)} · foto ${k + 1}`, k === 0)}</div>`).join('') : '<div class="st-ph"><span class="st-ph-empty">Sin foto</span></div>'}</div>
      ${photos.length > 1 ? `<div class="st-dots" id="spDots">${photos.map((_, k) => `<button type="button" data-dot="${k}" aria-label="Foto ${k + 1}"${k ? '' : ' aria-current="true"'}></button>`).join('')}</div>` : ''}
      ${badges(i)}
    </div>
    <div class="st-detail">
      ${i.brand ? `<span class="st-card-brand">${esc(i.brand)}</span>` : ''}
      <h2 id="spTitle">${esc(titleOf(i))}</h2>
      <p class="st-code">Código ${esc(i.sku)}${i.cat ? ` · ${esc(catPath(i.cat))}` : ''}</p>
      ${priceHtml(i, true)}
      ${s ? `<p class="st-stock${s.out ? ' is-out' : ''}">${esc(s.text)}</p>` : ''}
      ${i.desc ? `<p class="st-desc">${esc(i.desc)}</p>` : ''}
      ${s?.out || vacation() ? '' : qtyControls(i, mode)}
      <div class="st-detail-actions">
        ${s?.out || vacation() ? '' : `<button class="st-btn" type="button" id="spAdd" data-id="${esc(i.id)}" data-mode="${mode}">Agregar al pedido</button>`}
        ${ask ? `<a class="st-btn is-wa" href="${ask}" target="_blank" rel="noopener noreferrer">Consultar por WhatsApp</a>` : ''}
        <button class="st-btn is-ghost" type="button" id="spShare">Compartir</button>
      </div>
    </div>`;
  const d = $('stProduct');
  if (!d.open) d.showModal();
  $('spTrack').scrollLeft = 0;
  hit('view', i.id);
  if (push && location.hash !== `#p=${i.id}`) history.pushState({ p: i.id }, '', `#p=${encodeURIComponent(i.id)}`);
}
function onProductClick(e) {
  const d = $('stProduct');
  if (e.target === d || e.target.closest('[data-close]')) { d.close(); return; }
  const dot = e.target.closest('[data-dot]');
  if (dot) { const t = $('spTrack'); t.scrollTo({ left: t.clientWidth * Number(dot.dataset.dot), behavior: 'smooth' }); return; }
  const m = e.target.closest('[data-mode][role="radio"]');
  if (m) {
    const i = items.find(x => x.id === $('spAdd').dataset.id);
    $('spAdd').dataset.mode = m.dataset.mode;
    d.querySelectorAll('[role="radio"]').forEach(b => b.setAttribute('aria-checked', b === m));
    $('spUnit').textContent = modeLabel(i, m.dataset.mode);
    return;
  }
  const step = e.target.closest('[data-step]');
  if (step) { const q = $('spQty'); q.value = Math.max(1, (parseInt(q.value, 10) || 1) + Number(step.dataset.step)); return; }
  if (e.target.closest('#spAdd')) {
    const b = $('spAdd');
    addToCart(b.dataset.id, Math.max(1, parseInt($('spQty').value, 10) || 1), b.dataset.mode);
    d.close();
    return;
  }
  if (e.target.closest('#spShare')) {
    const i = items.find(x => x.id === $('spAdd')?.dataset.id) || items.find(x => location.hash.includes(x.id));
    if (i) share(titleOf(i), productUrl(i));
  }
}
async function share(title, url) {
  try {
    if (navigator.share) { await navigator.share({ title, url }); return; }
    await navigator.clipboard.writeText(url);
    toast('Link copiado');
  } catch { /* se canceló */ }
}

// ---------- Pedido ----------
function openCart() {
  renderCart();
  $('stCart').showModal();
}
function renderCart() {
  const lines = cart.map(l => ({ l, i: items.find(x => x.id === l.id) })).filter(x => x.i);
  const totals = {};
  let unknown = false;
  for (const { l, i } of lines) { const a = lineAmount(i, l); if (a) totals[a.cur] = (totals[a.cur] || 0) + a.amount; else unknown = true; }
  const totalTxt = Object.entries(totals).map(([c, n]) => money(n, c)).join(' + ');
  const n = waNumber(shop.phone);
  $('stCartBody').innerHTML = `<div class="st-cart-head"><h2 id="scTitle">Tu pedido</h2><button class="st-icon" type="button" data-close aria-label="Cerrar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    ${lines.length ? `<ul class="st-lines">${lines.map(({ l, i }, k) => {
      const a = lineAmount(i, l);
      return `<li><div class="st-line-ph">${i.photos?.[0] ? imgTag(i.photos[0], '') : ''}</div>
        <div class="st-line-info"><b>${esc(titleOf(i))}</b><small>Cód. ${esc(i.sku)}${a ? ` · ${money(a.amount, a.cur)}` : ''}</small>
          <div class="st-qty sm"><button type="button" data-line="${k}" data-step="-1" aria-label="Uno menos">−</button><span>${fmt(l.qty)} ${esc(modeLabel(i, l.mode, l.qty))}</span><button type="button" data-line="${k}" data-step="1" aria-label="Uno más">+</button></div></div>
        <button class="st-icon" type="button" data-remove="${k}" aria-label="Quitar ${esc(titleOf(i))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></li>`;
    }).join('')}</ul>
    ${totalTxt ? `<p class="st-total">Total estimado: <b>${totalTxt}</b>${unknown ? '<small> + productos a consultar</small>' : ''}</p>` : ''}
    <label class="st-field">Tu nombre (opcional)<input id="scName" autocomplete="name" maxlength="60" value="${esc(localStorage.getItem('stockvoz_pedido_nombre') || '')}"></label>
    <label class="st-field">Comentario (opcional)<textarea id="scNote" rows="2" maxlength="300" placeholder="Ej.: retiro por el local / envío a…"></textarea></label>
    ${vacation() ? `<p class="st-empty">Estamos de vacaciones: por ahora no tomamos pedidos.</p>` : n ? '<button class="st-btn is-wa" type="button" id="scSend">Enviar pedido por WhatsApp</button>' : '<p class="st-empty">Este comercio todavía no cargó su WhatsApp.</p>'}
    <p class="st-hint">Se abre WhatsApp con el pedido escrito. El comercio te confirma precio final, stock y entrega.</p>`
    : '<p class="st-empty">Tu pedido está vacío. Tocá “Agregar” en los productos que te interesan.</p>'}`;
}
function cartText(number = null) {
  const name = $('scName')?.value.trim(), note = $('scNote')?.value.trim();
  const totals = {};
  const lines = cart.map(l => {
    const i = items.find(x => x.id === l.id);
    if (!i) return '';
    const a = lineAmount(i, l);
    if (a) totals[a.cur] = (totals[a.cur] || 0) + a.amount;
    return `• ${fmt(l.qty)} ${modeLabel(i, l.mode, l.qty)} — ${titleOf(i)}${i.brand ? ` ${cap(i.brand)}` : ''} (cód. ${i.sku})${a ? ` — ${money(a.amount, a.cur)}` : ''}`;
  }).filter(Boolean);
  const total = Object.entries(totals).map(([c, n]) => money(n, c)).join(' + ');
  const tail = [total ? `Total estimado: ${total}` : null, name ? `Nombre: ${name}` : null, note ? `Comentario: ${note}` : null].filter(Boolean);
  return [`Hola ${shop.name}! Quiero hacer este pedido${number ? ` (pedido N.º ${number})` : ''}:`, '', ...lines, '', ...tail, ...(tail.length ? [''] : []), '(Pedido desde la tienda online)'].join('\n');
}
// El pedido queda registrado en la app del comercio (sección Pedidos) y después se abre WhatsApp.
// Si no se puede registrar (sin conexión), igual se manda por WhatsApp.
async function sendOrder(btn) {
  const name = $('scName').value.trim(), note = $('scNote').value.trim();
  try { localStorage.setItem('stockvoz_pedido_nombre', name); } catch { /* sin almacenamiento */ }
  // La ventana se abre ya (dentro del toque); si se abriera después de esperar al servidor, el navegador la bloquea.
  const w = window.open('', '_blank');
  if (w) w.opener = null;
  btn.disabled = true; btn.textContent = 'Enviando…';
  const lines = cart.map(l => {
    const i = items.find(x => x.id === l.id), p = i && priceOf(i), a = i && lineAmount(i, l);
    return { id: l.id, qty: l.qty, mode: l.mode, ...(p && a ? { price: p.price, per: p.per, cur: a.cur, amount: Math.round(a.amount * 100) / 100 } : {}) };
  });
  let number = null;
  try {
    const r = await Promise.race([rpc('sv_order_add', { p_slug: shop.slug, p_lines: lines, p_name: name, p_note: note }), new Promise((_, no) => setTimeout(() => no(new Error('tiempo')), 6000))]);
    if (r?.ok) number = r.number;
  } catch { /* se manda igual por WhatsApp */ }
  const url = wa(cartText(number));
  if (w && !w.closed) w.location.href = url; else location.href = url;
  if (number) {
    cart = []; saveCart();
    $('stCartBody').innerHTML = `<div class="st-cart-head"><h2 id="scTitle">¡Pedido enviado!</h2><button class="st-icon" type="button" data-close aria-label="Cerrar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <div class="st-done"><span class="st-done-n">N.º ${esc(number)}</span><p>Tu pedido le llegó a <b>${esc(shop.name)}</b>. Si no se abrió WhatsApp, <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">tocá acá para mandarlo</a>.</p><p class="st-hint">El comercio te confirma precio final, stock y entrega.</p></div>
      <button class="st-btn is-ghost" type="button" data-close>Seguir mirando</button>`;
  } else { btn.disabled = false; btn.textContent = 'Enviar pedido por WhatsApp'; }
}
function onCartClick(e) {
  const d = $('stCart');
  if (e.target === d || e.target.closest('[data-close]')) { d.close(); return; }
  const step = e.target.closest('[data-step]');
  if (step) { const l = cart[Number(step.dataset.line)]; if (l) { l.qty = Math.max(1, l.qty + Number(step.dataset.step)); saveCart(); renderCart(); } return; }
  const rm = e.target.closest('[data-remove]');
  if (rm) { cart.splice(Number(rm.dataset.remove), 1); saveCart(); renderCart(); return; }
  if (e.target.closest('#scSend')) sendOrder(e.target.closest('#scSend'));
}

// ---------- Estados ----------
function showState(title, text) {
  document.body.classList.remove('is-loading');
  document.body.classList.add('is-state');
  document.title = title;
  $('stName').textContent = shop?.name || 'Tienda';
  $('stMain').innerHTML = `<section class="st-state"><h1>${esc(title)}</h1><p>${esc(text)}</p></section>`;
  $('stHeader').querySelector('.st-header-actions').hidden = true;
  $('stMenuBtn').hidden = true;
}

// ---------- Inicio ----------
// Color de texto que se lee sobre el color principal (negro o blanco).
function inkFor(hex) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 160 ? '#111111' : '#ffffff';
}
// Cada estilo trae sus letras (Google Fonts, solo las del estilo elegido) y algunos textos propios.
const THEMES = {
  clasico: { fonts: 'family=Manrope:wght@400;500;600;700;800', eyebrow: 'Catálogo', name: 'Clásico' },
  urbano: { fonts: 'family=Archivo+Black&family=Archivo:wght@400;500;600;700', eyebrow: 'Shop', name: 'Urbano' },
  boutique: { fonts: 'family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500;1,600&family=Jost:wght@300;400;500;600', eyebrow: 'Colección', name: 'Boutique' },
  recreo: { fonts: 'family=Baloo+2:wght@600;700;800&family=Nunito:wght@500;600;700;800', eyebrow: '¡Mirá todo!', name: 'Recreo' },
  noche: { fonts: 'family=Playfair+Display:ital,wght@0,500;0,600;1,500&family=Inter:wght@400;500;600', eyebrow: 'Selección', name: 'Noche' },
  natural: { fonts: 'family=Fraunces:ital,opsz,wght@0,9..144,500;0,9..144,600;1,9..144,500&family=DM+Sans:wght@400;500;600;700', eyebrow: 'Hecho con cuidado', name: 'Natural' },
  deportivo: { fonts: 'family=Barlow+Condensed:ital,wght@0,600;0,700;0,800;1,700;1,800&family=Barlow:wght@400;500;600;700', eyebrow: 'Equipate', name: 'Deportivo' },
  mayorista: { fonts: 'family=Inter:wght@400;500;600;700;800', eyebrow: 'Lista de productos', name: 'Mayorista' },
};
function loadFonts(theme) {
  const href = `https://fonts.googleapis.com/css2?${THEMES[theme].fonts}&display=swap`;
  if (document.querySelector(`link[data-fonts="${theme}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = href; l.dataset.fonts = theme;
  document.head.append(l);
}
function apply() {
  const st = shop.store || {};
  // ?estilo=urbano: el comerciante prueba un estilo desde "Mi tienda" antes de guardarlo.
  const tryTheme = new URLSearchParams(location.search).get('estilo');
  const theme = THEMES[tryTheme] ? tryTheme : THEMES[st.theme] ? st.theme : 'clasico';
  document.body.className = `theme-${theme}`;
  loadFonts(theme);
  $('stEyebrow').textContent = THEMES[theme].eyebrow;
  if (THEMES[tryTheme] && !$('stTry')) {
    const p = document.createElement('div');
    p.id = 'stTry'; p.className = 'st-try';
    p.innerHTML = `Vista previa del estilo <b>${esc(THEMES[theme].name)}</b> · para usarlo, elegilo en Mi tienda y guardá`;
    document.body.append(p);
  }
  if (/^#[0-9a-f]{6}$/i.test(st.accent || '') && !THEMES[tryTheme]) {
    document.documentElement.style.setProperty('--accent', st.accent);
    document.documentElement.style.setProperty('--accent-ink', inkFor(st.accent));
  }
  document.title = shop.name;
  const desc = st.about || `Catálogo de ${shop.name}. Consultas y pedidos por WhatsApp.`;
  document.querySelector('meta[name="description"]').content = desc;
  renderTop();
  if (st.promo && st.promoOn !== false) {
    const parts = String(st.promo).split('|').map(s => s.trim()).filter(Boolean);
    $('stPromoTrack').innerHTML = [...parts, ...parts, ...parts, ...parts].map(p => `<span>${esc(p)}</span>`).join('');
    $('stPromo').hidden = false;
  }
  renderNav();
  renderFooter();
  renderGrid();
  renderCartButton();
}
function pick(cat, sub = '') {
  view.cat = cat; view.sub = sub;
  renderGrid();
  closeDrawer();
  document.getElementById('productos').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function closeDrawer() { $('stDrawer').hidden = true; $('stMenuBtn').setAttribute('aria-expanded', 'false'); document.body.classList.remove('no-scroll'); }
function bind() {
  document.addEventListener('click', e => {
    const open = e.target.closest('[data-open]');
    if (open) { openProduct(open.dataset.open); return; }
    const quick = e.target.closest('[data-quick]');
    if (quick) { const i = items.find(x => x.id === quick.dataset.quick); if (i) addToCart(i.id, 1, byDozen(i) ? 'dozen' : 'unit'); return; }
    const c = e.target.closest('[data-cat]');
    if (c && !e.target.closest('dialog')) { pick(c.dataset.cat, c.dataset.sub || ''); return; }
    const s = e.target.closest('[data-sub]');
    if (s && !e.target.closest('dialog')) { view.sub = s.dataset.sub; renderGrid(); return; }
    if (e.target.closest('[data-drawer-close]') || e.target === $('stDrawer')) closeDrawer();
  });
  // Toques en los botones de WhatsApp (consultas). Los pedidos se cuentan aparte.
  document.addEventListener('click', e => { if (e.target.closest('a[href^="https://wa.me/"]')) hit('wa'); }, true);
  $('stMenuBtn').onclick = () => { $('stDrawer').hidden = false; $('stMenuBtn').setAttribute('aria-expanded', 'true'); document.body.classList.add('no-scroll'); };
  $('stBrand').onclick = e => { e.preventDefault(); view.q = ''; $('stSearchInput').value = ''; pick(''); scrollTo({ top: 0, behavior: 'smooth' }); };
  $('stSearchBtn').onclick = () => { const s = $('stSearch'); s.hidden = !s.hidden; if (!s.hidden) $('stSearchInput').focus(); };
  let t;
  $('stSearchInput').oninput = e => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value.trim(); renderGrid(); }, 180); };
  $('stSort').onchange = e => { view.sort = e.target.value; renderGrid(); };
  $('stCartBtn').onclick = openCart;
  $('stCartFab').onclick = openCart;
  $('stProduct').addEventListener('click', onProductClick);
  $('stProduct').addEventListener('close', () => { if (location.hash.startsWith('#p=')) history.replaceState(null, '', location.pathname + location.search); });
  $('stCart').addEventListener('click', onCartClick);
  // Fotos del detalle: el punto activo sigue al deslizamiento.
  $('stProduct').addEventListener('scroll', e => {
    if (e.target.id !== 'spTrack') return;
    const k = Math.round(e.target.scrollLeft / Math.max(1, e.target.clientWidth));
    document.querySelectorAll('#spDots button').forEach((b, j) => b.toggleAttribute('aria-current', j === k));
  }, true);
  addEventListener('popstate', () => {
    const m = location.hash.match(/^#p=(.+)$/);
    if (m) openProduct(decodeURIComponent(m[1]), false); else if ($('stProduct').open) $('stProduct').close();
  });
}
async function init() {
  const slug = slugFromUrl();
  if (!slug) { showState('Tienda no encontrada', 'Revisá la dirección.'); return; }
  let r;
  try { r = await rpc('sv_store_get', { p_slug: slug }); }
  catch { showState('No se pudo cargar la tienda', 'Revisá tu conexión y volvé a intentar.'); return; }
  if (r.redirect) { location.replace(storeUrl(r.redirect) + location.hash); return; }
  if (!r.ok) {
    shop = { name: r.name || 'Tienda' };
    if (r.error === 'store_paused') showState(`${r.name || 'La tienda'} está en pausa`, 'Volvemos pronto. Mientras tanto podés escribirnos por WhatsApp.');
    else if (r.error === 'store_unavailable') showState('Tienda no disponible', 'Esta tienda no está disponible por ahora.');
    else showState('Tienda no encontrada', 'No encontramos una tienda con esa dirección.');
    return;
  }
  shop = { ...r, store: r.store || {}, settings: r.settings || {}, categories: r.categories || [] };
  items = (r.items || []).filter(i => i && i.id);
  if (chargeArs()) rate = Number(settings().fxFixed) > 0 ? Number(settings().fxFixed) : null;
  loadCart();
  document.body.classList.remove('is-loading');
  apply();
  bind();
  hit('visit');
  const m = location.hash.match(/^#p=(.+)$/);
  if (m) openProduct(decodeURIComponent(m[1]), false);
  // Con precios en dólares y cobro en pesos: se busca el dólar blue y se actualizan los precios.
  if (chargeArs() && !rate) {
    const fx = await fetchBlue();
    if (fx?.rate > 0) { rate = fx.rate; renderGrid(); renderNav(); }
  }
}
init();
