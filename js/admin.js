// Panel de administración: aprobar cuentas, planes, claves, avisos por WhatsApp y clave de administrador.
import { CONFIG } from './config.js';
import { rpc, isConfigured, sealPassword } from './cloud.js';
import {
  byId, $$, esc, icon, hydrateIcons, toast, ask, fmt, txt, busy, flashDone, shake, initInteractions, relTime, initials, waLink, animateNumber,
  bufToB64, b64ToBuf, PLANS, planName, makePassword, passwordRules,
} from './utils.js';

const TOKEN_KEY = 'stockvoz_admin';
const DB_LIMIT = 500 * 1048576; // plan gratuito de Supabase
const DAY_MS = 86400000;
let token = sessionStorage.getItem(TOKEN_KEY);
let data = { users: [] };
const view = { status: 'pending', plan: 'all', q: '', selected: new Set(), open: new Set() };
const STATUS = { pending: ['Pendiente', 'badge-warn'], approved: ['Aprobado', 'badge-success'], disabled: ['Deshabilitado', 'badge-danger'] };
// La clave de admin y la llave de la caja fuerte viven solo en la memoria de esta pestaña (nunca se guardan).
let adminPass = null, vaultPriv = null;

function show(id) { ['loginView', 'mustChangeView', 'panelView', 'notConfiguredView'].forEach(v => { byId(v).hidden = v !== id; }); }
const fmtDate = iso => (iso ? new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const mb = b => `${fmt(b / 1048576, 1)} MB`;
const appUrl = () => new URL('./', location.href).href;
// En la PC de prueba (python -m http.server) no existe /t/: se usa tienda.html?t=.
const storeUrl = slug => (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? new URL(`./tienda.html?t=${slug}`, location.href).href : new URL(`/t/${slug}`, location.href).href);
const daysLeft = iso => Math.ceil((new Date(iso) - Date.now()) / DAY_MS);
const isOwnerRow = u => !u.owner_id;
// Plan vencido o que vence en 7 días o menos (solo dueños con fecha de vencimiento).
const expiring = u => isOwnerRow(u) && u.plan_expires_at && daysLeft(u.plan_expires_at) <= 7;

async function call(fn, args = {}) {
  try { return await rpc(fn, { p_token: token, ...args }); }
  catch (e) {
    if (e.code === 'admin_session_invalid') { logout(false); toast(e.message, 'warn'); }
    else if (e.code === 'must_change_password') show('mustChangeView');
    throw e;
  }
}

function logout(callServer = true) {
  if (callServer && token) rpc('sv_logout', { p_token: token }).catch(() => {});
  token = null; adminPass = null; vaultPriv = null;
  sessionStorage.removeItem(TOKEN_KEY);
  show('loginView');
  setTimeout(() => byId('adminPass').focus(), 50);
}

async function load() {
  const btn = byId('refreshBtn');
  busy(btn, true);
  try {
    data = await call('sv_admin_overview');
    show('panelView');
    render();
  } catch (e) { if (e.code !== 'admin_session_invalid' && e.code !== 'must_change_password') toast(e.message, 'error'); }
  finally { busy(btn, false); }
}

// ---------- Lista: cada dueño con sus empleados debajo ----------
function render() {
  const users = data.users || [];
  const owners = users.filter(isOwnerRow);
  const count = s => users.filter(u => u.status === s).length;
  animateNumber(byId('kPending'), count('pending'));
  animateNumber(byId('kApproved'), count('approved'));
  animateNumber(byId('kTotal'), users.length);
  byId('kDisabled').textContent = `${count('disabled')} deshabilitados`;
  byId('kDb').textContent = mb(data.db_bytes || 0);
  byId('kDbFoot').textContent = `de 500 MB gratis · datos de stock: ${mb(data.data_bytes || 0)}${data.photo_bytes ? ` · fotos: ${mb(data.photo_bytes)}` : ''}`;
  byId('kDbMeter').style.width = `${Math.min(100, (data.db_bytes || 0) / DB_LIMIT * 100)}%`;
  byId('cPending').textContent = count('pending'); byId('cApproved').textContent = count('approved');
  byId('cDisabled').textContent = count('disabled'); byId('cAll').textContent = users.length;
  byId('pStock').textContent = owners.filter(u => u.plan_eff === 'stock').length;
  byId('pPrecios').textContent = owners.filter(u => u.plan_eff === 'precios').length;
  byId('pTienda').textContent = owners.filter(u => u.plan_eff === 'tienda').length;
  byId('pExpiring').textContent = owners.filter(expiring).length;
  byId('approveAllBtn').disabled = !count('pending');
  $$('#statusFilters .chip').forEach(c => c.classList.toggle('active', c.dataset.s === view.status));
  $$('#planFilters .chip').forEach(c => c.classList.toggle('active', c.dataset.p === view.plan));
  byId('notifyPhone').value = data.notify_phone || '';
  const nb = byId('notifyBadge');
  nb.className = `badge ${data.notify_ready ? 'badge-success' : ''}`;
  nb.textContent = data.notify_ready ? 'Activo' : 'Sin configurar';
  renderAlerts();
  renderSecurity();

  for (const id of view.selected) if (!users.some(u => u.id === id)) view.selected.delete(id);
  const q = view.q.toLocaleLowerCase('es-AR');
  const hit = u => !q || [u.username, u.full_name, u.business, u.phone].some(v => String(v || '').toLocaleLowerCase('es-AR').includes(q));
  const team = id => users.filter(e => e.owner_id === id);
  const planOk = u => view.plan === 'all' || (view.plan === 'expiring' ? expiring(u) : u.plan_eff === view.plan);
  const rows = [];
  for (const o of owners) {
    if (!(view.status === 'all' || o.status === view.status) || !planOk(o)) continue;
    const emps = team(o.id), empHits = q ? emps.filter(hit) : [];
    if (!hit(o) && !empHits.length) continue;
    rows.push(userRow(o, emps.length));
    const shown = view.open.has(o.id) ? emps : empHits;
    for (const e of shown) rows.push(userRow(e));
  }
  byId('userList').innerHTML = rows.length
    ? `<div class="user-row head"><span></span><span>Usuario</span><span>Contacto</span><span>Datos</span><span>Estado</span><span style="text-align:right">Acciones</span></div>${rows.join('')}`
    : `<div class="empty"><span class="empty-icon">${icon(view.status === 'pending' ? 'check' : 'users')}</span><strong>${view.status === 'pending' ? 'No hay solicitudes pendientes' : 'Sin usuarios en esta lista'}</strong><span>${view.status === 'pending' ? 'Cuando alguien se registre, aparece acá.' : 'Probá con otro filtro.'}</span></div>`;
  renderBulk();
}

const planBadge = p => `<span class="badge plan-badge p-${esc(p)}">${icon(PLANS[p]?.icon || 'box', 'sm')}${esc(planName(p))}</span>`;
function planTags(u) {
  const tags = [planBadge(u.plan_eff)];
  if (u.status === 'pending' && u.plan_requested) tags.push(`<span class="badge badge-warn">Pidió: ${esc(planName(u.plan_requested))}</span>`);
  if (u.trial_until && new Date(u.trial_until) > Date.now()) tags.push(`<span class="badge badge-info">${icon('sparkles', 'sm')}Prueba hasta ${fmtDate(u.trial_until)}</span>`);
  if (u.plan_expires_at) {
    const d = daysLeft(u.plan_expires_at);
    tags.push(d < 0 ? `<span class="badge badge-danger">${icon('clock', 'sm')}${esc(planName(u.plan))} vencido</span>`
      : `<span class="badge ${d <= 7 ? 'badge-warn' : ''}">${icon('clock', 'sm')}Vence ${fmtDate(u.plan_expires_at)}</span>`);
  }
  if (u.plan_eff === 'tienda' || u.photo_items) tags.push(`<span class="badge" title="Productos con fotos · espacio que ocupan">${icon('image', 'sm')}${u.photo_items || 0}/${u.photo_limit ?? 20} con fotos${u.photo_bytes ? ` · ${mb(u.photo_bytes)}` : ''}</span>`);
  if (u.plan_eff === 'tienda' && u.store_slug) tags.push(`<span class="badge">/t/${esc(u.store_slug)}${u.store_paused ? ' · pausada' : ''}</span>`);
  return tags.join('');
}

function userRow(u, teamCount = 0) {
  const [label, cls] = STATUS[u.status] || STATUS.pending;
  const emp = !isOwnerRow(u), sel = view.selected.has(u.id);
  const phone = String(u.phone || '').replace(/\D/g, '');
  const welcome = `Hola ${u.full_name || u.username}, tu cuenta de StockVoz (usuario "${u.username}") ya está aprobada con el plan ${planName(u.plan_eff)}. Ya podés ingresar en ${appUrl()}`;
  const expMsg = u.plan_expires_at && (daysLeft(u.plan_expires_at) < 0
    ? `Hola ${u.full_name || u.username}, tu plan ${planName(u.plan)} de StockVoz venció el ${fmtDate(u.plan_expires_at)}. Tus datos están guardados: si lo renovás, vuelve todo como estaba.`
    : `Hola ${u.full_name || u.username}, te aviso que tu plan ${planName(u.plan)} de StockVoz vence el ${fmtDate(u.plan_expires_at)}. ¿Lo renovamos?`);
  const actions = [
    u.status !== 'approved' ? `<button class="btn btn-success btn-sm" type="button" data-act="approved">${icon('check', 'sm')}Aprobar</button>` : '',
    u.status === 'approved' ? `<button class="btn btn-ghost btn-sm" type="button" data-act="disabled">${icon('lock', 'sm')}Deshabilitar</button>` : '',
    !emp ? `<button class="btn btn-ghost btn-sm" type="button" data-act="plan">${icon('layers', 'sm')}Plan</button>` : '',
    u.status === 'approved' && phone && !emp ? `<a class="icon-btn" href="${waLink(phone, welcome)}" target="_blank" rel="noopener noreferrer" title="Avisarle por WhatsApp que fue aprobado" style="color:var(--wa)">${icon('whatsapp')}</a>` : '',
    expiring(u) && phone ? `<a class="icon-btn" href="${waLink(phone, expMsg)}" target="_blank" rel="noopener noreferrer" title="Avisarle el vencimiento por WhatsApp" style="color:var(--warn)">${icon('clock')}</a>` : '',
    `<button class="icon-btn" type="button" data-act="reveal" title="${u.has_vault ? 'Ver su contraseña' : 'Su contraseña se guarda cuando vuelva a ingresar'}"${u.has_vault ? '' : ' style="opacity:.45"'}>${icon('eye')}</button>`,
    `<button class="icon-btn" type="button" data-act="newpass" title="Generar clave nueva y enviarla por WhatsApp">${icon('key')}</button>`,
    `<button class="icon-btn" type="button" data-act="username" title="Cambiar el usuario">${icon('edit')}</button>`,
    `<button class="icon-btn danger" type="button" data-act="delete" title="Eliminar cuenta y datos">${icon('trash')}</button>`,
  ].join('');
  const sub = emp
    ? `<div class="u-tags"><span class="badge badge-info">${icon('users', 'sm')}Empleado de @${esc(u.owner_username || '')}</span></div>`
    : `<div class="u-tags">${planTags(u)}${teamCount ? `<button class="team-toggle" type="button" data-act="team">${view.open.has(u.id) ? 'Ocultar' : 'Ver'} ${teamCount} empleado${teamCount === 1 ? '' : 's'}</button>` : ''}</div>`;
  const contact = emp
    ? `<span class="muted">Sin teléfono propio${u.owner_phone ? ' · avisos al dueño' : ''}</span>`
    : phone ? `<a href="${waLink(phone, `Hola ${u.full_name || ''}, te escribo por tu cuenta de StockVoz.`)}" target="_blank" rel="noopener noreferrer">${esc(u.phone)}</a>` : '<span class="muted">Sin teléfono</span>';
  return `<div class="user-row${emp ? ' is-employee' : ''}${sel ? ' selected' : ''}" data-id="${esc(u.id)}" style="${sel ? 'background:var(--primary-soft)' : ''}">
    <label class="check"><input type="checkbox" data-act="select" ${sel ? 'checked' : ''} aria-label="Seleccionar ${esc(u.username)}"><span></span></label>
    <div class="who"><span class="avatar">${esc(initials(u.full_name || u.username))}</span><div><strong>${esc(u.full_name || u.username)}</strong><span class="mono">@${esc(u.username)}${u.business && !emp ? ` · ${esc(u.business)}` : ''}</span>${sub}</div></div>
    <div class="u-meta small">${contact}<div class="muted">Alta ${fmtDate(u.created_at)}</div></div>
    <div class="u-data small">${emp ? '' : `<strong>${fmt(u.items)} productos</strong>`}<div class="muted">${u.last_login_at ? `Ingresó ${relTime(u.last_login_at)}` : 'Nunca ingresó'}${emp ? '' : ` · ${fmt((u.bytes || 0) / 1024, 0)} KB`}</div></div>
    <div class="u-status"><span class="badge ${cls}">${label}</span></div>
    <div class="user-actions">${actions}</div></div>`;
}

function renderAlerts() {
  const box = byId('adminAlerts'), used = (data.db_bytes || 0) / DB_LIMIT, alerts = [];
  if (used >= 0.8) alerts.push(`<div class="notice ${used >= 0.95 ? 'danger' : 'warn'} admin-alert">${icon('database')}<span><b>La base de datos está al ${fmt(used * 100, 0)} %</b> de los 500 MB gratis. Revisá qué cuentas ocupan más (columna Datos) o considerá pasar a un plan pago de Supabase.</span></div>`);
  const exp = (data.users || []).filter(expiring);
  if (exp.length) alerts.push(`<div class="notice warn admin-alert">${icon('clock')}<span><b>${exp.length} cuenta${exp.length === 1 ? '' : 's'}</b> con el plan vencido o por vencer en 7 días. Filtrá por "Por vencer o vencidos" para avisarles.</span></div>`);
  box.innerHTML = alerts.join('');
}

function renderBulk() {
  const n = view.selected.size;
  byId('bulkBar').hidden = !n;
  byId('bulkCount').textContent = `${n} seleccionado${n === 1 ? '' : 's'}`;
}

async function setStatus(ids, status) {
  const r = await call('sv_admin_set_status', { p_ids: ids, p_status: status });
  toast(status === 'approved' ? `${r.count} cuenta${r.count === 1 ? '' : 's'} aprobada${r.count === 1 ? '' : 's'}` : `${r.count} cuenta${r.count === 1 ? '' : 's'} deshabilitada${r.count === 1 ? '' : 's'}`);
  view.selected.clear();
  await load();
}
async function deleteUsers(ids) {
  const names = data.users.filter(u => ids.includes(u.id)).map(u => '@' + u.username).join(', ');
  if (!(await ask({ title: `¿Eliminar ${ids.length} cuenta${ids.length === 1 ? '' : 's'}?`, message: `${names}\nSe borran la cuenta y su inventario en la nube (y sus empleados, si es dueño). No se puede deshacer.`, confirm: 'Eliminar definitivamente', danger: true }))) return;
  const r = await call('sv_admin_delete_users', { p_ids: ids });
  toast(`${r.count} cuenta${r.count === 1 ? '' : 's'} eliminada${r.count === 1 ? '' : 's'}`);
  view.selected.clear();
  await load();
}

async function changeUsername(u) {
  const warn = !isOwnerRow(u) ? '\nSus movimientos anteriores quedan con el usuario viejo.' : '';
  const v = prompt(`Nuevo usuario para @${u.username}:\n(3 a 30 caracteres: minúsculas, números, punto, guion o guion bajo)${warn}`, u.username);
  if (v === null) return;
  const name = txt(v).toLowerCase();
  if (name === u.username) return;
  if (!/^[a-z0-9._-]{3,30}$/.test(name)) return toast('El usuario debe tener de 3 a 30 caracteres: letras minúsculas, números, punto, guion o guion bajo.', 'warn');
  await call('sv_admin_set_username', { p_id: u.id, p_username: name });
  toast(`Usuario cambiado: @${u.username} → @${name}. Avisale para que ingrese con el nuevo.`);
  await load();
}

// ---------- Claves: generar, enviar por WhatsApp y ver ----------
// A quién se le manda la clave: al dueño a su teléfono; la de un empleado, al teléfono de su dueño.
function secretMessage(u, pass, isNew) {
  const owner = isOwnerRow(u);
  const phone = String((owner ? u.phone : u.owner_phone) || '').replace(/\D/g, '');
  const text = owner
    ? `Hola ${u.full_name || u.username}! ${isNew ? 'Tu nueva clave' : 'Tu clave'} de StockVoz:\nUsuario: ${u.username}\nClave: ${pass}\nIngresá en ${appUrl()}`
    : `Hola ${u.owner_full_name || ''}! ${isNew ? 'La nueva clave' : 'La clave'} de tu empleado en StockVoz:\nUsuario: ${u.username}\nClave: ${pass}\nPara entrar: ${appUrl()}`;
  return { phone, text };
}
function showSecret(u, pass, { isNew = false, at = null } = {}) {
  byId('sdTitle').textContent = isNew ? `Clave nueva de @${u.username}` : `Clave de @${u.username}`;
  byId('sdSub').textContent = isNew ? 'La anterior dejó de funcionar y se cerraron sus sesiones.' : at ? `Guardada ${relTime(at)}` : '';
  byId('sdPass').textContent = pass;
  const m = secretMessage(u, pass, isNew), wa = byId('sdWa');
  wa.hidden = !m.phone;
  if (m.phone) wa.href = waLink(m.phone, m.text);
  byId('sdHint').textContent = m.phone
    ? (isOwnerRow(u) ? `Se envía a su WhatsApp: ${m.phone}.` : `Es un empleado: se envía al WhatsApp de su dueño (@${u.owner_username}).`)
    : 'No hay un teléfono cargado: copiala y pasásela por otro medio.';
  byId('sdCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(pass); flashDone(byId('sdCopy')); toast('Clave copiada'); }
    catch { toast('No se pudo copiar. Seleccioná la clave y copiala a mano.', 'warn'); }
  };
  byId('secretDialog').showModal();
}
async function sealForVault(pass) {
  if (!data.vault_ready) return null;
  try { const v = await call('sv_admin_vault_get'); return await sealPassword(pass, v.pub); } catch { return null; }
}
// Clave nueva: se propone una que cumple las reglas, pero se puede escribir otra. Se guarda recién al confirmar.
let npUser = null;
function renderPassRules() {
  const rules = passwordRules(byId('npPass').value, npUser?.username);
  byId('npRules').innerHTML = rules.map(r => `<li class="${r.ok ? 'ok' : ''}">${icon(r.ok ? 'check' : 'x', 'sm')}<span>${esc(r.text)}</span></li>`).join('');
  byId('npSave').disabled = !rules.every(r => r.ok);
}
function newPassword(u) {
  npUser = u;
  byId('npTitle').textContent = `Clave nueva para @${u.username}`;
  byId('npPass').value = makePassword();
  renderPassRules();
  byId('npDialog').showModal();
  setTimeout(() => { const i = byId('npPass'); i.focus(); i.select(); }, 60);
}
async function saveNewPassword(e) {
  e.preventDefault();
  const u = npUser, pass = byId('npPass').value;
  if (!u || !passwordRules(pass, u.username).every(r => r.ok)) return;
  const btn = byId('npSave');
  busy(btn, true);
  try {
    await call('sv_admin_reset_password', { p_id: u.id, p_password: pass, p_vault: await sealForVault(pass) });
    byId('npDialog').close();
    showSecret(u, pass, { isNew: true });
    load();
  } finally { busy(btn, false); }
}
async function revealPassword(u) {
  if (!data.vault_ready) return toast('Primero activá la caja fuerte de claves (más abajo, en "Caja fuerte de claves").', 'warn');
  if (!u.has_vault) return toast(`Todavía no hay copia de la clave de @${u.username}: se guarda sola la próxima vez que ingrese. Si la necesitás ya, generale una nueva con la llave.`, 'info');
  const priv = await unlockVault();
  if (!priv) return;
  const r = await call('sv_admin_reveal', { p_id: u.id });
  try {
    const pass = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, priv, b64ToBuf(r.vault)));
    showSecret(u, pass, { at: r.at });
  } catch { toast('No se pudo abrir esa clave (se guardó con una caja fuerte anterior). Generale una nueva.', 'warn'); }
}

// ---------- Caja fuerte: llave privada cifrada con la clave de admin (PBKDF2 + AES-GCM) ----------
async function passKey(pass, saltB64) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64ToBuf(saltB64), iterations: 250000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function wrapPriv(pkcs8, pass, salt) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await passKey(pass, salt), pkcs8));
  const out = new Uint8Array(iv.length + ct.length); out.set(iv); out.set(ct, iv.length);
  return bufToB64(out);
}
async function openPriv(wrapped, pass, salt) { // devuelve los bytes pkcs8; falla si la clave es incorrecta
  const b = b64ToBuf(wrapped);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, await passKey(pass, salt), b.slice(12));
}
const importPriv = pkcs8 => crypto.subtle.importKey('pkcs8', pkcs8, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);

function promptAdminPass(message) {
  return new Promise(resolve => {
    const d = byId('apDialog'), f = byId('apForm');
    byId('apMsg').textContent = message;
    byId('apPass').value = '';
    let value = null;
    f.onsubmit = e => { e.preventDefault(); value = byId('apPass').value || null; d.close(); };
    d.addEventListener('close', () => { byId('apPass').value = ''; resolve(value); }, { once: true });
    d.showModal();
    setTimeout(() => byId('apPass').focus(), 60);
  });
}
// Confirma que la clave de admin es la correcta (abre y cierra una sesión de prueba).
async function checkAdminPass(pass) {
  const r = await rpc('sv_admin_login', { p_password: pass });
  rpc('sv_logout', { p_token: r.token }).catch(() => {});
}
async function unlockVault() {
  if (vaultPriv) return vaultPriv;
  const v = await call('sv_admin_vault_get');
  let pass = adminPass;
  for (let i = 0; i < 3; i++) {
    pass ||= await promptAdminPass('Para ver contraseñas, ingresá tu clave de administrador. Se pide una vez por sesión.');
    if (!pass) return null;
    try { vaultPriv = await importPriv(await openPriv(v.priv, pass, v.salt)); adminPass = pass; return vaultPriv; }
    catch { toast(adminPass === pass ? 'La caja fuerte no se abre con tu clave actual. Si cambiaste la clave desde Supabase, creá una caja nueva.' : 'Clave de administrador incorrecta.', 'error'); if (adminPass === pass) return null; pass = null; }
  }
  return null;
}
async function setupVault(reset = false) {
  if (!globalThis.crypto?.subtle) return toast('Este navegador no permite cifrar. Abrí el panel desde https.', 'error');
  if (reset && !(await ask({ title: '¿Crear una caja fuerte nueva?', message: 'Las copias de claves guardadas se descartan. Se vuelven a guardar solas cuando cada usuario ingrese, o cuando le generes una clave nueva.', confirm: 'Crear caja nueva', danger: true }))) return;
  let pass = adminPass || await promptAdminPass('La caja fuerte se va a abrir con tu clave de administrador. Confirmala.');
  if (!pass) return;
  try { await checkAdminPass(pass); } catch (e) { return toast(e.code === 'invalid_credentials' ? 'Clave de administrador incorrecta.' : e.message, 'error'); }
  const kp = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  const pub = bufToB64(await crypto.subtle.exportKey('spki', kp.publicKey));
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
  const salt = bufToB64(crypto.getRandomValues(new Uint8Array(16)));
  await call('sv_admin_vault_save', { p_pub: pub, p_priv: await wrapPriv(pkcs8, pass, salt), p_salt: salt, p_reset: reset });
  adminPass = pass; vaultPriv = await importPriv(pkcs8);
  toast(reset ? 'Caja fuerte nueva creada.' : 'Caja fuerte activada. Las claves se van guardando a medida que cada usuario ingresa.');
  await load();
}
function renderSecurity() {
  const ready = !!data.vault_ready, b = byId('vaultBadge');
  b.className = `badge ${ready ? 'badge-success' : ''}`;
  b.textContent = ready ? 'Activa' : 'Sin activar';
  byId('vaultSetup').hidden = ready;
  byId('vaultReset').hidden = !ready;
  const users = data.users || [], saved = users.filter(u => u.has_vault).length;
  byId('vaultHint').textContent = ready ? `${saved} de ${users.length} claves guardadas.` : 'Mientras no la actives, podés generar claves nuevas pero no ver las actuales.';
  byId('oldPassField').hidden = !ready;
  const lim = data.limits || {};
  for (const [id, k] of [['limStock', 'stock'], ['limPrecios', 'precios'], ['limTienda', 'tienda']]) if (document.activeElement !== byId(id)) byId(id).value = lim[k] ?? '';
}

// ---------- Plan, vencimiento y tienda ----------
let editing = null, pdPlan = 'precios';
const toDateInput = iso => (iso ? new Date(iso).toLocaleDateString('sv-SE') : '');
const suggestSlug = u => (u.business || u.full_name || u.username).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
function setPdPlan(p) {
  pdPlan = p;
  $$('#pdPlan button').forEach(b => b.classList.toggle('active', b.dataset.v === p));
  byId('pdPlanHint').textContent = PLANS[p].desc;
  syncPdStore();
}
function syncPdStore() {
  const trial = byId('pdTrial').value, trialOn = trial ? Number(trial) > 0 : editing?.trial_until && new Date(editing.trial_until) > Date.now();
  byId('pdStore').hidden = !(pdPlan === 'tienda' || trialOn);
  const slug = txt(byId('pdSlug').value).toLowerCase();
  byId('pdSlugHint').innerHTML = slug ? `Link: <a class="mono link" href="${esc(storeUrl(slug))}" target="_blank" rel="noopener">${esc(storeUrl(slug))}</a><br>Si la cambiás, la dirección vieja sigue funcionando y lleva a la nueva.` : 'Elegí la dirección pública de su tienda.';
}
function openPlan(u) {
  editing = u;
  byId('pdTitle').textContent = `Plan de @${u.username}`;
  byId('pdSub').textContent = [u.full_name, u.business].filter(Boolean).join(' · ') + (u.plan_requested && u.status === 'pending' ? ` · pidió ${planName(u.plan_requested)}` : '');
  byId('pdExpires').value = toDateInput(u.plan_expires_at);
  byId('pdTrial').value = '';
  byId('pdTrialHint').textContent = u.trial_until && new Date(u.trial_until) > Date.now() ? `Tiene prueba de Tienda hasta el ${fmtDate(u.trial_until)}.` : 'Durante la prueba usa todo lo del plan Tienda; al terminar vuelve a su plan.';
  byId('pdLimit').value = u.photo_limit ?? 20;
  byId('pdSlug').value = u.store_slug || suggestSlug(u);
  byId('pdPaused').checked = !!u.store_paused;
  setPdPlan(u.plan || 'precios');
  byId('planDialog').showModal();
}
async function savePlan(e) {
  e.preventDefault();
  const u = editing, btn = byId('pdSave');
  if (!u) return;
  const patch = {};
  if (pdPlan !== u.plan) patch.plan = pdPlan;
  const exp = byId('pdExpires').value;
  if (exp !== toDateInput(u.plan_expires_at)) patch.expires_at = exp ? new Date(`${exp}T23:59:59`).toISOString() : '';
  if (byId('pdTrial').value !== '') patch.trial_days = Number(byId('pdTrial').value);
  if (!byId('pdStore').hidden) {
    const lim = Math.round(Number(byId('pdLimit').value));
    if (!Number.isFinite(lim) || lim < 0 || lim > 1000) { shake(btn); return toast('El cupo debe ser un número entre 0 y 1000.', 'warn'); }
    if (lim !== u.photo_limit) patch.photo_limit = lim;
    const slug = txt(byId('pdSlug').value).toLowerCase();
    if (slug !== (u.store_slug || '')) patch.store_slug = slug;
    if (byId('pdPaused').checked !== !!u.store_paused) patch.store_paused = byId('pdPaused').checked;
  }
  if (!Object.keys(patch).length) { byId('planDialog').close(); return; }
  busy(btn, true);
  try {
    await call('sv_admin_update_account', { p_id: u.id, p_patch: patch });
    byId('planDialog').close();
    toast(`Plan de @${u.username} actualizado. Lo ve en su app en la próxima sincronización.`);
    await load();
  } catch (err) { shake(btn); toast(err.message, 'error'); }
  finally { busy(btn, false); }
}
function addMonths(m) {
  if (!m) { byId('pdExpires').value = ''; return; }
  const cur = byId('pdExpires').value, base = cur && new Date(`${cur}T12:00:00`) > Date.now() ? new Date(`${cur}T12:00:00`) : new Date();
  base.setMonth(base.getMonth() + m);
  byId('pdExpires').value = base.toLocaleDateString('sv-SE');
}

async function onListClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const id = el.closest('.user-row')?.dataset.id, u = data.users.find(x => x.id === id);
  if (!u) return;
  const act = el.dataset.act;
  if (act === 'select') { el.checked ? view.selected.add(id) : view.selected.delete(id); render(); return; }
  if (act === 'team') { view.open.has(id) ? view.open.delete(id) : view.open.add(id); render(); return; }
  try {
    if (act === 'approved' || act === 'disabled') { busy(el, true); await setStatus([id], act); }
    else if (act === 'delete') await deleteUsers([id]);
    else if (act === 'plan') openPlan(u);
    else if (act === 'newpass') await newPassword(u);
    else if (act === 'reveal') await revealPassword(u);
    else if (act === 'username') await changeUsername(u);
  } catch (err) { toast(err.message, 'error'); busy(el, false); }
}

// Cambio de la clave de admin: si hay caja fuerte, se vuelve a cifrar su llave con la clave nueva.
async function changeAdminPassword(newPass, oldPass) {
  let pkcs8 = null, v = null;
  if (data.vault_ready) {
    v = await call('sv_admin_vault_get');
    try { pkcs8 = await openPriv(v.priv, oldPass, v.salt); }
    catch { throw new Error('La clave actual no es correcta (o no abre la caja fuerte).'); }
  }
  await call('sv_admin_change_password', { p_new: newPass });
  if (pkcs8) {
    const salt = bufToB64(crypto.getRandomValues(new Uint8Array(16)));
    try { await call('sv_admin_vault_save', { p_pub: v.pub, p_priv: await wrapPriv(pkcs8, newPass, salt), p_salt: salt, p_reset: false }); }
    catch { toast('La clave cambió, pero la caja fuerte no se pudo actualizar. Creá una caja nueva.', 'warn'); }
  }
  adminPass = newPass;
}

function bind() {
  byId('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]'), pass = byId('adminPass').value;
    if (!pass) { shake(btn); return; }
    busy(btn, true);
    try {
      const r = await rpc('sv_admin_login', { p_password: pass });
      token = r.token;
      adminPass = pass;
      sessionStorage.setItem(TOKEN_KEY, token);
      byId('adminPass').value = '';
      if (r.must_change) { show('mustChangeView'); byId('mcNew').focus(); }
      else await load();
    } catch (err) { shake(btn); toast(err.message, 'error'); }
    finally { busy(btn, false); }
  });
  byId('mustChangeForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]'), a = byId('mcNew').value, b = byId('mcNew2').value;
    if (a.length < 8) { shake(btn); return toast('Usá al menos 8 caracteres.', 'warn'); }
    if (a !== b) { shake(btn); return toast('Las claves no coinciden.', 'warn'); }
    busy(btn, true);
    try { await call('sv_admin_change_password', { p_new: a }); adminPass = a; toast('Clave actualizada. ¡Bienvenido!'); await load(); }
    catch (err) { toast(err.message, 'error'); }
    finally { busy(btn, false); }
  });
  byId('passForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]'), a = byId('newPass').value, b = byId('newPass2').value, old = byId('oldPass').value;
    if (data.vault_ready && !old) { shake(btn); return toast('Escribí tu clave actual.', 'warn'); }
    if (a.length < 8) { shake(btn); return toast('Usá al menos 8 caracteres.', 'warn'); }
    if (a !== b) { shake(btn); return toast('Las claves no coinciden.', 'warn'); }
    busy(btn, true);
    try { await changeAdminPassword(a, old); flashDone(btn); e.target.reset(); toast('Clave de administrador actualizada'); }
    catch (err) { shake(btn); toast(err.message, 'error'); }
    finally { busy(btn, false); }
  });
  byId('notifyForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]'), key = txt(byId('notifyKey').value);
    busy(btn, true);
    try { await call('sv_admin_save_notify', { p_phone: byId('notifyPhone').value, p_apikey: key || null }); byId('notifyKey').value = ''; flashDone(btn); toast('Configuración guardada'); await load(); }
    catch (err) { toast(err.message, 'error'); }
    finally { busy(btn, false); }
  });
  byId('notifyTest').onclick = async e => {
    const btn = e.currentTarget;
    busy(btn, true);
    try { await call('sv_admin_test_notify'); toast('Mensaje de prueba enviado. Revisá tu WhatsApp.'); }
    catch (err) { toast(err.message, 'error'); }
    finally { busy(btn, false); }
  };
  byId('limitsForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('[type="submit"]'), v = ['limStock', 'limPrecios', 'limTienda'].map(id => Math.round(Number(byId(id).value)));
    if (v.some(n => !Number.isFinite(n) || n < 0 || n > 100)) { shake(btn); return toast('Usá números de 0 a 100.', 'warn'); }
    busy(btn, true);
    try { await call('sv_admin_set_limits', { p_stock: v[0], p_precios: v[1], p_tienda: v[2] }); flashDone(btn); toast('Límites guardados'); await load(); }
    catch (err) { toast(err.message, 'error'); }
    finally { busy(btn, false); }
  });
  byId('vaultSetup').onclick = async e => { const b = e.currentTarget; busy(b, true); try { await setupVault(false); } catch (err) { toast(err.message, 'error'); } finally { busy(b, false); } };
  byId('vaultReset').onclick = async e => { const b = e.currentTarget; busy(b, true); try { await setupVault(true); } catch (err) { toast(err.message, 'error'); } finally { busy(b, false); } };
  byId('planForm').addEventListener('submit', savePlan);
  byId('pdPlan').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) setPdPlan(b.dataset.v); });
  byId('planDialog').addEventListener('click', e => {
    const ex = e.target.closest('[data-exp]'), li = e.target.closest('[data-limit]');
    if (ex) addMonths(Number(ex.dataset.exp));
    if (li) byId('pdLimit').value = li.dataset.limit;
  });
  byId('pdTrial').addEventListener('change', syncPdStore);
  byId('pdSlug').addEventListener('input', e => { e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''); syncPdStore(); });
  byId('refreshBtn').onclick = load;
  byId('logoutBtn').onclick = () => logout(true);
  byId('userSearch').addEventListener('input', e => { view.q = e.target.value; render(); });
  byId('statusFilters').addEventListener('click', e => { const c = e.target.closest('[data-s]'); if (c) { view.status = c.dataset.s; view.selected.clear(); render(); } });
  byId('planFilters').addEventListener('click', e => { const c = e.target.closest('[data-p]'); if (c) { view.plan = c.dataset.p; if (c.dataset.p !== 'all' && view.status === 'pending') view.status = 'all'; view.selected.clear(); render(); } });
  byId('userList').addEventListener('click', onListClick);
  byId('bulkClear').onclick = () => { view.selected.clear(); render(); };
  byId('bulkBar').addEventListener('click', async e => {
    const b = e.target.closest('[data-bulk]');
    if (!b) return;
    const ids = [...view.selected];
    try { if (b.dataset.bulk === 'delete') await deleteUsers(ids); else await setStatus(ids, b.dataset.bulk); }
    catch (err) { toast(err.message, 'error'); }
  });
  byId('approveAllBtn').onclick = async e => {
    const ids = data.users.filter(u => u.status === 'pending').map(u => u.id);
    if (!ids.length) return;
    if (!(await ask({ title: `¿Aprobar ${ids.length} cuenta${ids.length === 1 ? '' : 's'} pendiente${ids.length === 1 ? '' : 's'}?`, message: 'Van a poder ingresar con el plan que pidió cada una. Podés cambiarlo después con el botón Plan.', confirm: 'Aprobar todas' }))) return;
    const btn = e.currentTarget;
    busy(btn, true);
    try { await setStatus(ids, 'approved'); } catch (err) { toast(err.message, 'error'); } finally { busy(btn, false); }
  };
  document.addEventListener('click', e => {
    const eye = e.target.closest('[data-eye]');
    if (eye) { const inp = eye.previousElementSibling; inp.type = inp.type === 'password' ? 'text' : 'password'; }
  });
  $$('dialog.modal').forEach(d => d.addEventListener('click', e => { if (e.target.closest('[data-close]') || e.target === d) d.close(); }));
  byId('npForm').addEventListener('submit', e => saveNewPassword(e).catch(er => toast(er.message, 'error')));
  byId('npPass').addEventListener('input', renderPassRules);
  byId('npSuggest').onclick = () => { byId('npPass').value = makePassword(); renderPassRules(); byId('npPass').focus(); };
  byId('secretDialog').addEventListener('close', () => { byId('sdPass').textContent = ''; });
}

hydrateIcons();
initInteractions();
$$('[data-year]').forEach(el => { el.textContent = new Date().getFullYear(); });
bind();
if (!isConfigured()) show('notConfiguredView');
else if (token) load();
else logout(false);
document.title = `Administración · StockVoz ${CONFIG.VERSION}`;
