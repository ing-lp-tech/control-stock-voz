// Fotos de la tienda online: /api/img?id=<id de la foto>
// Vercel guarda cada foto en su red (las fotos nunca cambian: una foto nueva tiene otro id), así que
// Supabase la entrega una sola vez y no se gasta el tráfico del plan gratuito con cada visita.
import { CONFIG } from '../js/config.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  const id = String(req.query?.id || '');
  if (!ID.test(id)) { res.statusCode = 400; res.end('id inválido'); return; }
  try {
    const key = CONFIG.SUPABASE_ANON_KEY;
    const headers = { 'Content-Type': 'application/json', apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) };
    const r = await fetch(`${CONFIG.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/sv_store_photo`, { method: 'POST', headers, body: JSON.stringify({ p_id: id }) });
    const data = r.ok ? await r.json() : null;
    if (!data?.ok || !/^image\/(webp|jpeg)$/.test(data.mime || '')) {
      res.statusCode = 404;
      res.setHeader('Cache-Control', 'public, s-maxage=60');
      res.end('no encontrada');
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', data.mime);
    // En el navegador: 1 día. En la red de Vercel: 1 año (si se despublica, deja de aparecer en la tienda igual).
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=31536000, immutable');
    res.end(Buffer.from(data.data, 'base64'));
  } catch {
    res.statusCode = 502;
    res.end('error');
  }
}
