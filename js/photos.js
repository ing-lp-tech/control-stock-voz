// Fotos de productos para la tienda (plan Tienda).
// · Se achican en el teléfono antes de subirlas: WebP de hasta 640 × 800 px y ~50 KB
//   (JPEG si el navegador no sabe hacer WebP). Una foto de 4 MB queda en unos 40 KB.
// · Se guardan en la nube aparte del inventario, así sincronizar sigue siendo liviano.
// · En el teléfono quedan guardadas (IndexedDB): cada foto se descarga una sola vez.
import { rpc, getSession, applyAccount } from './cloud.js';
import { bufToB64 } from './utils.js';

export const PHOTO_BOX = { long: 800, short: 640 };
export const PHOTO_TARGET = 50 * 1024;
const PHOTO_MAX = 150 * 1024;
const FILE_MAX = 30 * 1024 * 1024;

// ---------- Compresión ----------
const toBlob = (canvas, type, q) => new Promise(res => canvas.toBlob(res, type, q));

async function decode(file) {
  if (file.size > FILE_MAX) throw new Error('La imagen pesa más de 30 MB. Elegí otra.');
  if (file.type && !file.type.startsWith('image/')) throw new Error('El archivo no es una imagen.');
  if (/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name || '')) {
    // iPhone: el selector de fotos ya la convierte a JPG; si llega como HEIC, solo Safari la puede leer.
    try { return await createImageBitmap(file); } catch { throw new Error('Esa foto está en formato HEIC. Sacala de nuevo o compartila como JPG.'); }
  }
  try {
    if ('createImageBitmap' in window) return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch { /* se prueba con <img> */ }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c;
  } catch {
    throw new Error('No se pudo leer la imagen. Probá con una foto JPG, PNG o WebP.');
  } finally { URL.revokeObjectURL(url); }
}

// Achica de a mitades (se ve mucho mejor que un solo salto grande) hasta el tamaño final.
function resize(src, w, h) {
  let cur = src, cw = src.width, ch = src.height;
  while (cw / 2 >= w && ch / 2 >= h) {
    const c = document.createElement('canvas');
    c.width = Math.round(cw / 2); c.height = Math.round(ch / 2);
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, c.width, c.height);
    cur = c; cw = c.width; ch = c.height;
  }
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const x = out.getContext('2d');
  x.fillStyle = '#ffffff'; // fondo blanco para las imágenes con transparencia
  x.fillRect(0, 0, w, h);
  x.imageSmoothingQuality = 'high';
  x.drawImage(cur, 0, 0, w, h);
  return out;
}

// Devuelve { blob, width, height }: WebP (o JPEG) de ~50 KB.
export async function compressPhoto(file) {
  const src = await decode(file);
  const w0 = src.width, h0 = src.height;
  if (!w0 || !h0) throw new Error('No se pudo leer la imagen.');
  let scale = Math.min(1, PHOTO_BOX.long / Math.max(w0, h0), PHOTO_BOX.short / Math.min(w0, h0));
  let best = null;
  try {
    for (let round = 0; round < 4 && !(best && best.blob.size <= PHOTO_TARGET); round++, scale *= 0.8) {
      const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
      const canvas = resize(src, w, h);
      for (const q of [0.8, 0.7, 0.6, 0.5]) {
        let blob = await toBlob(canvas, 'image/webp', q);
        if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', q);
        if (!blob) continue;
        if (!best || blob.size < best.blob.size) best = { blob, width: w, height: h };
        if (blob.size <= PHOTO_TARGET) break;
      }
    }
  } finally { src.close?.(); }
  if (!best || best.blob.size > PHOTO_MAX) throw new Error('No se pudo achicar la foto lo suficiente. Probá con otra.');
  return best;
}

// ---------- Caché en el teléfono ----------
const mem = new Map();
let dbp = null;
function db() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  dbp ??= new Promise(res => {
    try {
      const r = indexedDB.open('stockvoz_photos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('p');
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
async function idb(mode, fn) {
  const d = await db();
  if (!d) return null;
  return new Promise(res => {
    try {
      const tx = d.transaction('p', mode), req = fn(tx.objectStore('p'));
      tx.oncomplete = () => res(req?.result ?? null);
      tx.onerror = tx.onabort = () => res(null);
    } catch { res(null); }
  });
}
const cacheGet = id => idb('readonly', s => s.get(id));
const cachePut = (id, url) => idb('readwrite', s => s.put(url, id));
const cacheDel = id => idb('readwrite', s => s.delete(id));

// Direcciones (data:) de las fotos pedidas: { id: url }. Las que no existen más no vienen.
export async function photoUrls(ids) {
  const out = {}, missing = [];
  for (const id of new Set(ids || [])) {
    if (mem.has(id)) { out[id] = mem.get(id); continue; }
    const c = await cacheGet(id);
    if (c) { mem.set(id, c); out[id] = c; } else missing.push(id);
  }
  const token = getSession()?.token;
  for (let k = 0; token && k < missing.length; k += 24) {
    const r = await rpc('sv_photos_get', { p_token: token, p_ids: missing.slice(k, k + 24) });
    for (const p of r.photos || []) {
      const url = `data:${p.mime};base64,${p.data}`;
      mem.set(p.id, url); out[p.id] = url; cachePut(p.id, url);
    }
  }
  return out;
}

// Sube una foto de un producto. Devuelve { id, url, bytes }.
export async function uploadPhoto(itemId, file) {
  const token = getSession()?.token;
  if (!token) throw new Error('Para subir fotos tenés que ingresar con tu cuenta.');
  const { blob } = await compressPhoto(file);
  const b64 = bufToB64(await blob.arrayBuffer());
  const r = await rpc('sv_photo_add', { p_token: token, p_item: itemId, p_mime: blob.type, p_data: b64 });
  const url = `data:${blob.type};base64,${b64}`;
  mem.set(r.id, url); cachePut(r.id, url);
  applyAccount(r.account);
  return { id: r.id, url, bytes: blob.size };
}

export async function deletePhoto(id) {
  const token = getSession()?.token;
  if (!token) throw new Error('Para borrar fotos tenés que ingresar con tu cuenta.');
  const r = await rpc('sv_photo_del', { p_token: token, p_id: id });
  mem.delete(id); cacheDel(id);
  applyAccount(r.account);
}
