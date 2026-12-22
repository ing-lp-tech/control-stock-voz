// Comprobante compartido por link (/c/<token>): lo abre el cliente desde WhatsApp, sin cuenta.
// Muestra la venta o el remito y deja descargar (o compartir) el PDF, igual al que arma la app.
import { CONFIG } from './config.js';
import { esc, moneyIn } from './utils.js';
import { buildRemitoPDF, remitoFileName } from './remito.js';
import { remitoCode, remitoCurrency, PAYMENTS, PRICE_PER } from './store.js';

const $ = id => document.getElementById(id);
const money = (r, n) => moneyIn(n, remitoCurrency(r));
const num = n => Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 });

async function rpc(fn, args) {
  const key = CONFIG.SUPABASE_ANON_KEY;
  const headers = { 'Content-Type': 'application/json', apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) };
  const r = await fetch(`${CONFIG.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`Error ${r.status}`);
  return r.json();
}
const linkFromUrl = () => location.pathname.match(/\/c\/([A-Za-z0-9_-]+)\/?$/)?.[1] || new URLSearchParams(location.search).get('c') || '';

function state(title, text) {
  $('cpCard').className = 'cp-card cp-state';
  $('cpCard').innerHTML = `<h1>${esc(title)}</h1><p>${esc(text)}</p>`;
}

function render(data) {
  const r = data.remito, d = data.doc || {}, name = d.name || data.business || 'Comprobante';
  const priced = !!r.priced, entrada = r.kind === 'entrada';
  const kind = priced ? (entrada ? 'Compra' : 'Comprobante de venta') : entrada ? 'Remito de entrada' : 'Remito';
  const date = new Date(r.at);
  const units = r.lines.reduce((s, l) => s + (Number(l.units) || 0), 0);
  const details = [d.taxId && `CUIT: ${d.taxId}`, d.address, d.phone && `Tel: ${d.phone}`, d.email].filter(Boolean);
  document.title = `${kind} ${remitoCode(r)} · ${name}`;
  $('cpCard').className = 'cp-card';
  $('cpCard').innerHTML = `
    <header class="cp-head">
      <div class="cp-biz">${/^data:image\/(png|jpeg);base64,/.test(d.logo || '') ? `<img class="cp-logo" src="${d.logo}" alt="${esc(name)}">` : ''}<h1>${esc(name)}</h1>
        ${details.length ? `<p class="cp-muted">${details.map(esc).join(' · ')}</p>` : ''}</div>
      <div class="cp-code"><span>${esc(kind)}</span><b>${esc(remitoCode(r))}</b><small>${esc(date.toLocaleDateString('es-AR'))} ${esc(date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }))}</small></div>
    </header>
    ${r.voided ? '<p class="cp-void">Este comprobante fue anulado.</p>' : ''}
    <section class="cp-client"><span class="cp-muted">${entrada ? 'Proveedor' : 'Cliente'}</span><b>${esc(r.contact?.name || 'Consumidor final')}</b></section>
    <ul class="cp-lines">${r.lines.map(l => `<li>
        <div><b>${esc(l.name || l.sku)}</b><small class="cp-muted">Cód. ${esc(l.sku)} · ${esc(num(l.qty))} ${esc(l.unit || '')}${priced && l.price ? ` × ${esc(money(r, l.price))} ${esc(PRICE_PER[l.per] || '')}` : ''}</small></div>
        ${priced ? `<span>${esc(money(r, l.amount))}</span>` : `<span>${esc(num(l.units))} u.</span>`}</li>`).join('')}</ul>
    <div class="cp-totals">
      <p class="cp-muted">${esc(num(units))} unidades (${esc(num(units / 12))} docenas) · ${r.lines.length} artículo${r.lines.length === 1 ? '' : 's'}</p>
      ${priced && r.discount ? `<p><span>Subtotal</span><span>${esc(money(r, r.subtotal))}</span></p><p><span>Descuento ${esc(num(r.discount))} %</span><span>− ${esc(money(r, r.subtotal - r.total))}</span></p>` : ''}
      ${priced ? `<p class="cp-total"><span>Total</span><span>${esc(money(r, r.total))}</span></p>` : ''}
      ${priced && r.payment ? `<p><span>Forma de pago</span><span>${esc(PAYMENTS[r.payment] || '')}</span></p>` : ''}
    </div>
    ${r.note ? `<p class="cp-note">${esc(r.note)}</p>` : ''}
    ${d.footer ? `<p class="cp-footer">${esc(d.footer)}</p>` : ''}
    <div class="cp-actions"><button class="cp-btn" type="button" id="cpPdf">Descargar PDF</button>${navigator.share ? '<button class="cp-btn is-ghost" type="button" id="cpShare">Compartir</button>' : ''}</div>
    <p class="cp-muted cp-legal">Documento no válido como factura.</p>`;
  const opts = { business: data.business || '', owner: data.owner || '', doc: d };
  const pdf = async () => new File([await buildRemitoPDF(r, opts)], remitoFileName(r), { type: 'application/pdf' });
  $('cpPdf').onclick = async e => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Preparando…';
    try {
      const f = await pdf(), url = URL.createObjectURL(f), a = document.createElement('a');
      a.href = url; a.download = f.name; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { alert('No se pudo armar el PDF. Probá de nuevo.'); }
    finally { b.disabled = false; b.textContent = 'Descargar PDF'; }
  };
  if ($('cpShare')) $('cpShare').onclick = async () => {
    try {
      const f = await pdf();
      if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: document.title });
      else await navigator.share({ title: document.title, url: location.href });
    } catch { /* cancelado */ }
  };
}

async function init() {
  const link = linkFromUrl();
  if (!link) { state('Comprobante no encontrado', 'Revisá el link.'); return; }
  let r;
  try { r = await rpc('sv_receipt_get', { p_link: link }); }
  catch { state('No se pudo cargar', 'Revisá tu conexión y volvé a intentar.'); return; }
  if (!r?.ok) { state('Comprobante no encontrado', 'El link no es válido o el comprobante ya no está disponible.'); return; }
  render(r);
}
init();
