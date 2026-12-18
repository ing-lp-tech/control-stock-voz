// Página de cada tienda (/t/<dirección>) con la vista previa para compartir: al mandar el link por WhatsApp,
// Instagram o Facebook se ve el nombre, la descripción y una foto. Esas apps no ejecutan JavaScript, así que
// los datos se escriben acá en el HTML. El catálogo en sí lo arma tienda.js en el navegador, como siempre.
import { CONFIG } from '../js/config.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function meta(slug) {
  const key = CONFIG.SUPABASE_ANON_KEY;
  const headers = { 'Content-Type': 'application/json', apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) };
  const r = await fetch(`${CONFIG.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/sv_store_meta`, { method: 'POST', headers, body: JSON.stringify({ p_slug: slug }) });
  return r.ok ? r.json() : null;
}

export default async function handler(req, res) {
  const slug = String(req.query?.slug || '').toLowerCase();
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const origin = `${req.headers['x-forwarded-proto'] || 'https'}://${host}`;
  try {
    const valid = /^[a-z0-9-]{3,40}$/.test(slug);
    const [tpl, m] = await Promise.all([
      fetch(`${origin}/tienda`).then(r => (r.ok ? r.text() : Promise.reject(new Error('plantilla')))),
      valid ? meta(slug).catch(() => null) : null,
    ]);
    let html = tpl;
    if (m?.ok) {
      const url = `${origin}/t/${slug}`;
      const desc = m.about || `Catálogo de ${m.name}. Consultas y pedidos por WhatsApp.`;
      const img = m.image ? `${origin}/api/img?id=${encodeURIComponent(m.image)}` : '';
      const tags = [
        `<meta property="og:type" content="website">`,
        `<meta property="og:site_name" content="${esc(m.name)}">`,
        `<meta property="og:title" content="${esc(m.name)}">`,
        `<meta property="og:description" content="${esc(desc)}">`,
        `<meta property="og:url" content="${esc(url)}">`,
        img ? `<meta property="og:image" content="${esc(img)}">` : '',
        `<meta name="twitter:card" content="${img ? 'summary_large_image' : 'summary'}">`,
        `<link rel="canonical" href="${esc(url)}">`,
      ].filter(Boolean).join('\n');
      html = html
        .replace(/<title>[^<]*<\/title>/, `<title>${esc(m.name)}</title>`)
        .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`)
        .replace('</head>', `${tags}\n</head>`);
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // Vercel la guarda 2 minutos: los cambios de nombre o descripción se ven enseguida y Supabase casi no trabaja.
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=120, stale-while-revalidate=600');
    res.end(html);
  } catch {
    // Si algo falla, la tienda igual se abre (sin vista previa).
    res.statusCode = 302;
    res.setHeader('Location', `/tienda?t=${encodeURIComponent(slug)}`);
    res.end();
  }
}
