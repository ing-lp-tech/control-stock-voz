// Fotos de productos para la tienda (plan Tienda).
// · Antes de subirla, el comerciante la encuadra (js/framer.js): producto 4:5 vertical, portada 16:9 horizontal.
//   Así en la tienda se ve completa y sin recortes sorpresa, en el celular y en la computadora.
// · Se achican en el teléfono: WebP de 768 × 960 px y ~60 KB (JPEG si el navegador no sabe hacer WebP).
// · Se guardan en la nube aparte del inventario, así sincronizar sigue siendo liviano.
// · En el teléfono quedan guardadas (IndexedDB): cada foto se descarga una sola vez.
import { rpc, getSession, applyAccount } from './cloud.js';
import { bufToB64 } from './utils.js';

const PHOTO_MAX = 150 * 1024;
// Tamaño final según el uso. w × h: medida exacta en la que queda guardada (producto y portada se encuadran).
// Logo: sin encuadre; se recortan los bordes transparentes y se respeta su forma.
export const PHOTO_KINDS = {
  product: { w: 768, h: 960, target: 60 * 1024 },
  hero: { w: 1600, h: 900, target: 120 * 1024 },
  logo: { long: 800, short: 400, target: 40 * 1024, alpha: true, trim: true },
};
// Medidas recomendadas para mostrar en la app (lo que conviene que suba el comerciante).
export const PHOTO_GUIDE = {
  product: { ratio: '4:5', ideal: '1080 × 1350', min: '800 × 1000' },
  hero: { ratio: '16:9', ideal: '1920 × 1080', min: '1280 × 720' },
  logo: { ratio: '4:1', ideal: '800 × 200', min: '400 × 100' },
};
const FILE_MAX = 30 * 1024 * 1024;

// ---------- Compresión ----------
const toBlob = (canvas, type, q) => new Promise(res => canvas.toBlob(res, type, q));

export async function loadImage(file) {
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
// Logo: recorta los bordes transparentes (así queda centrado y del tamaño justo en el encabezado).
function trimAlpha(src) {
  if (src.width * src.height > 8e6) return src; // imágenes enormes: no se recorta (sería lento en el teléfono)
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(src, 0, 0);
  let data;
  try { data = x.getImageData(0, 0, c.width, c.height).data; } catch { return src; }
  let top = c.height, left = c.width, right = -1, bottom = -1;
  for (let y = 0; y < c.height; y++) {
    for (let k = 0; k < c.width; k++) {
      if (data[(y * c.width + k) * 4 + 3] > 8) { if (y < top) top = y; if (y > bottom) bottom = y; if (k < left) left = k; if (k > right) right = k; }
    }
  }
  if (right < 0 || (left === 0 && top === 0 && right === c.width - 1 && bottom === c.height - 1)) return src;
  const pad = Math.round(Math.max(right - left, bottom - top) * 0.02);
  left = Math.max(0, left - pad); top = Math.max(0, top - pad); right = Math.min(c.width - 1, right + pad); bottom = Math.min(c.height - 1, bottom + pad);
  const out = document.createElement('canvas');
  out.width = right - left + 1; out.height = bottom - top + 1;
  out.getContext('2d').drawImage(c, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

function resize(src, w, h, alpha = false) {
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
  if (!alpha) { x.fillStyle = '#ffffff'; x.fillRect(0, 0, w, h); } // fondo blanco para las imágenes con transparencia
  x.imageSmoothingQuality = 'high';
  x.drawImage(cur, 0, 0, w, h);
  return out;
}

// input: un archivo, o el lienzo ya encuadrado (js/framer.js) con la medida final.
// Devuelve { blob, width, height }: WebP (o JPEG) liviano.
export async function compressPhoto(input, kind = 'product') {
  const k = PHOTO_KINDS[kind] || PHOTO_KINDS.product;
  const framed = typeof input?.getContext === 'function';
  const raw = framed ? input : await loadImage(input);
  const src = !framed && k.trim ? trimAlpha(raw) : raw;
  const w0 = src.width, h0 = src.height;
  if (!w0 || !h0) throw new Error('No se pudo leer la imagen.');
  let scale = framed ? 1 : k.long ? Math.min(1, k.long / Math.max(w0, h0), k.short / Math.min(w0, h0)) : Math.min(1, k.w / w0, k.h / h0);
  let best = null;
  try {
    for (let round = 0; round < 4 && !(best && best.blob.size <= k.target); round++, scale *= 0.8) {
      const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
      const canvas = resize(src, w, h, k.alpha);
      for (const q of [0.85, 0.75, 0.65, 0.55]) {
        let blob = await toBlob(canvas, 'image/webp', q);
        if (!blob || blob.type !== 'image/webp') {
          // Sin WebP (Safari viejo): JPEG, que no tiene transparencia → fondo blanco.
          const c = k.alpha ? resize(src, w, h, false) : canvas;
          blob = await toBlob(c, 'image/jpeg', q);
        }
        if (!blob) continue;
        if (!best || blob.size < best.blob.size) best = { blob, width: w, height: h };
        if (blob.size <= k.target) break;
      }
    }
  } finally { if (!framed) raw.close?.(); }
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

// Sube una foto de un producto (o '__logo' / '__hero' de la tienda). Devuelve { id, url, bytes, width, height }.
// file: archivo o lienzo encuadrado.
export async function uploadPhoto(itemId, file, kind = 'product') {
  const token = getSession()?.token;
  if (!token) throw new Error('Para subir fotos tenés que ingresar con tu cuenta.');
  const { blob, width, height } = await compressPhoto(file, kind);
  const b64 = bufToB64(await blob.arrayBuffer());
  const r = await rpc('sv_photo_add', { p_token: token, p_item: itemId, p_mime: blob.type, p_data: b64 });
  const url = `data:${blob.type};base64,${b64}`;
  mem.set(r.id, url); cachePut(r.id, url);
  applyAccount(r.account);
  return { id: r.id, url, bytes: blob.size, width, height };
}

export async function deletePhoto(id) {
  const token = getSession()?.token;
  if (!token) throw new Error('Para borrar fotos tenés que ingresar con tu cuenta.');
  const r = await rpc('sv_photo_del', { p_token: token, p_id: id });
  mem.delete(id); cacheDel(id);
  applyAccount(r.account);
}
