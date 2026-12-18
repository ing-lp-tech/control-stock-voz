// Encuadre de fotos antes de subirlas a la tienda.
// El comerciante ve la foto dentro del mismo marco que va a tener en la tienda (producto 4:5, portada 16:9)
// y elige: "Completa" (entra entera, con un fondo parejo alrededor) o "Llenar" (ocupa todo el marco).
// Puede moverla con el dedo, acercarla pellizcando o con la barra, y girarla. Lo que ve es lo que se sube.
import { esc, icon } from './utils.js';
import { loadImage, PHOTO_KINDS, PHOTO_GUIDE } from './photos.js';

const PREVIEW_MAX = 1400; // la vista previa usa una copia chica: mover y acercar es fluido en cualquier teléfono

// Copia achicada de a mitades (se ve mejor que un solo salto grande).
function shrink(src, maxW) {
  let cur = src, w = src.width, h = src.height;
  while (w / 2 >= maxW) {
    const c = document.createElement('canvas');
    c.width = Math.round(w / 2); c.height = Math.round(h / 2);
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, c.width, c.height);
    cur = c; w = c.width; h = c.height;
  }
  return cur;
}
function toCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
function rotate90(src) {
  const c = document.createElement('canvas');
  c.width = src.height; c.height = src.width;
  const x = c.getContext('2d');
  x.translate(c.width, 0); x.rotate(Math.PI / 2);
  x.drawImage(src, 0, 0);
  return c;
}
// Color del borde de la foto (el fondo del producto, casi siempre): se usa para completar el marco sin que se note.
function edgeColor(src) {
  try {
    const n = 24, c = document.createElement('canvas');
    c.width = n; c.height = n;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0, n, n);
    const d = x.getImageData(0, 0, n, n).data;
    let r = 0, g = 0, b = 0, a = 0, k = 0;
    for (let y = 0; y < n; y++) for (let i = 0; i < n; i++) {
      if (y > 1 && y < n - 2 && i > 1 && i < n - 2) continue;
      const p = (y * n + i) * 4;
      r += d[p]; g += d[p + 1]; b += d[p + 2]; a += d[p + 3]; k++;
    }
    if (a / k < 200) return '#ffffff'; // PNG con transparencia: fondo blanco
    const h = v => Math.round(v / k).toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`;
  } catch { return '#ffffff'; }
}

// Abre el encuadre. Devuelve el lienzo final (medida exacta del tipo) o null si se canceló.
// kind: 'product' | 'hero' · opts: { n, total } para "Foto 2 de 3".
export async function frameImage(file, kind = 'product', opts = {}) {
  const K = PHOTO_KINDS[kind] || PHOTO_KINDS.product, G = PHOTO_GUIDE[kind] || PHOTO_GUIDE.product;
  const ratio = K.w / K.h;
  const bmp = await loadImage(file);
  let full = bmp.close ? toCanvas(bmp) : bmp; // la original, para el resultado final
  bmp.close?.();
  let prev, ia, auto;
  const st = { s: 1, cx: 0, cy: 0, bg: 'auto' };
  const fitS = () => Math.min(1, ia / ratio); // entra entera
  const coverS = () => Math.max(1, ia / ratio); // ocupa todo el marco
  const minS = () => fitS();
  const maxS = () => Math.max(coverS() * 4, fitS() * 2);
  const setSource = src => {
    full = src; prev = shrink(src, PREVIEW_MAX); ia = src.width / src.height; auto = edgeColor(prev);
    // Si la forma de la foto es parecida al marco, la llena (recorta muy poco); si no, entra completa.
    const diff = Math.abs(ia - ratio) / ratio;
    st.s = diff < (kind === 'hero' ? 0.25 : 0.15) ? coverS() : fitS();
    st.cx = 0; st.cy = 0;
  };
  setSource(full);

  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'modal fr-dialog';
    const step = opts.total > 1 ? ` · foto ${opts.n} de ${opts.total}` : '';
    d.innerHTML = `<div class="modal-inner">
      <div class="modal-head"><div><h3>Encuadrá la foto${esc(step)}</h3><p class="muted">Así se va a ver en la tienda (${kind === 'hero' ? 'portada' : 'producto'} ${G.ratio}).</p></div>
        <button type="button" class="icon-btn" data-fr="cancel" aria-label="Cancelar">${icon('x')}</button></div>
      <div class="modal-body fr-body">
        <div class="fr-frame${kind === 'hero' ? ' is-wide' : ''}" style="--r:${ratio}" tabindex="0" aria-label="Foto: arrastrá para mover, usá + y − para acercar">
          <canvas class="fr-canvas"></canvas><i class="fr-grid" aria-hidden="true"></i>
        </div>
        <p class="notice warn fr-warn" hidden></p>
        <div class="fr-tools">
          <div class="segmented fr-mode" role="group" aria-label="Cómo entra la foto">
            <button type="button" data-fit="fit">${icon('image')}Completa</button>
            <button type="button" data-fit="cover">${icon('grid')}Llenar el marco</button>
          </div>
          <button type="button" class="icon-btn bordered" data-fr="rotate" title="Girar" aria-label="Girar la foto">${icon('refresh')}</button>
        </div>
        <label class="fr-zoom"><span aria-hidden="true">−</span><input type="range" min="0" max="1000" step="1" aria-label="Acercar o alejar"><span aria-hidden="true">+</span></label>
        <div class="fr-bg" role="group" aria-label="Color del fondo"><span class="muted small">Fondo</span>
          <button type="button" data-bg="auto" title="El color del borde de tu foto"><i class="fr-sw" style="background:${auto}"></i>Automático</button>
          <button type="button" data-bg="#ffffff"><i class="fr-sw" style="background:#fff"></i>Blanco</button>
          <button type="button" data-bg="#111111"><i class="fr-sw" style="background:#111"></i>Negro</button>
        </div>
        <p class="hint">Arrastrá para mover · pellizcá o usá la barra para acercar.${kind === 'hero' ? ' En el celular la portada se ve entera, igual que acá.' : ' La tienda muestra este cuadro tal cual, sin recortarlo.'}</p>
      </div>
      <div class="modal-actions"><button type="button" class="btn btn-ghost" data-fr="cancel">Cancelar</button><button type="button" class="btn btn-primary" data-fr="ok">${icon('check')}Usar esta foto</button></div>
    </div>`;
    document.body.append(d);
    const frame = d.querySelector('.fr-frame'), cv = d.querySelector('.fr-canvas'), zoom = d.querySelector('.fr-zoom input');
    const bgOf = () => (st.bg === 'auto' ? auto : st.bg);

    const clamp = () => {
      st.s = Math.min(maxS(), Math.max(minS(), st.s));
      const hx = (st.s - 1) / 2, hy = (st.s / ia - 1 / ratio) / 2;
      st.cx = Math.min(Math.abs(hx), Math.max(-Math.abs(hx), st.cx));
      st.cy = Math.min(Math.abs(hy), Math.max(-Math.abs(hy), st.cy));
    };
    // Dibuja en un lienzo de W × H con la foto dada (la chica para la vista previa, la original para el final).
    const paint = (ctx, W, H, src) => {
      ctx.fillStyle = bgOf(); ctx.fillRect(0, 0, W, H);
      const dw = st.s * W, dh = dw / ia;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, W / 2 + st.cx * W - dw / 2, H / 2 + st.cy * W - dh / 2, dw, dh);
    };
    const draw = () => {
      clamp();
      const r = frame.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      paint(cv.getContext('2d'), W, H, prev);
      const lo = minS(), hi = maxS();
      zoom.value = hi > lo ? Math.round((Math.log(st.s / lo) / Math.log(hi / lo)) * 1000) : 0;
      const isFit = Math.abs(st.s - fitS()) < 0.005, isCover = Math.abs(st.s - coverS()) < 0.005;
      d.querySelector('[data-fit="fit"]').classList.toggle('active', isFit);
      d.querySelector('[data-fit="cover"]').classList.toggle('active', isCover && !isFit);
      const gaps = st.s < coverS() - 0.005;
      d.querySelector('.fr-bg').hidden = !gaps;
      d.querySelectorAll('[data-bg]').forEach(b => b.classList.toggle('active', b.dataset.bg === st.bg));
      // Poca resolución: la foto se estira más que su tamaño real.
      const px = full.width / (st.s * K.w), warn = d.querySelector('.fr-warn');
      warn.hidden = px >= 0.6;
      if (!warn.hidden) warn.innerHTML = `${icon('alert')}<span>La foto tiene poca resolución para verse así: puede quedar borrosa. ${st.s > fitS() + 0.01 ? 'Alejala un poco o usá' : 'Usá'} una foto de al menos <b>${G.min} px</b>.</span>`;
    };
    // Acercar o alejar manteniendo quieto el punto (px, py) del marco (en unidades del ancho, desde el centro).
    const zoomTo = (s, px = 0, py = 0) => {
      const s0 = st.s;
      st.s = Math.min(maxS(), Math.max(minS(), s));
      const f = st.s / s0;
      st.cx = px + (st.cx - px) * f; st.cy = py + (st.cy - py) * f;
      draw();
    };
    const local = (e, r = frame.getBoundingClientRect()) => [(e.clientX - r.left - r.width / 2) / r.width, (e.clientY - r.top - r.height / 2) / r.width];

    // Mover con un dedo, acercar con dos.
    const ptrs = new Map();
    let pinch = null;
    frame.addEventListener('pointerdown', e => {
      frame.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), s: st.s };
      }
    });
    frame.addEventListener('pointermove', e => {
      const p = ptrs.get(e.pointerId);
      if (!p) return;
      const r = frame.getBoundingClientRect();
      if (ptrs.size === 1) {
        st.cx += (e.clientX - p.x) / r.width; st.cy += (e.clientY - p.y) / r.width;
        p.x = e.clientX; p.y = e.clientY;
        draw();
        return;
      }
      p.x = e.clientX; p.y = e.clientY;
      const [a, b] = [...ptrs.values()];
      if (pinch?.dist > 0) {
        const mid = { clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 };
        const [mx, my] = local(mid, r);
        zoomTo(pinch.s * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist), mx, my);
      }
    });
    const up = e => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; };
    frame.addEventListener('pointerup', up);
    frame.addEventListener('pointercancel', up);
    frame.addEventListener('wheel', e => {
      e.preventDefault();
      const [px, py] = local(e);
      zoomTo(st.s * Math.exp(-e.deltaY * 0.0015), px, py);
    }, { passive: false });
    frame.addEventListener('keydown', e => {
      const m = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key];
      if (m) { e.preventDefault(); st.cx += m[0]; st.cy += m[1]; draw(); }
      else if (e.key === '+' || e.key === '=') zoomTo(st.s * 1.08);
      else if (e.key === '-') zoomTo(st.s / 1.08);
    });
    zoom.addEventListener('input', () => {
      const lo = minS(), hi = maxS();
      zoomTo(lo * (hi / lo) ** (Number(zoom.value) / 1000));
    });

    let result = null;
    d.addEventListener('click', e => {
      const fit = e.target.closest('[data-fit]');
      if (fit) { st.s = fit.dataset.fit === 'fit' ? fitS() : coverS(); st.cx = 0; st.cy = 0; draw(); return; }
      const bg = e.target.closest('[data-bg]');
      if (bg) { st.bg = bg.dataset.bg; draw(); return; }
      const act = e.target.closest('[data-fr]')?.dataset.fr;
      if (act === 'rotate') {
        const keepFit = Math.abs(st.s - fitS()) < 0.005;
        setSource(rotate90(full));
        if (keepFit) st.s = fitS();
        d.querySelector('[data-bg="auto"] .fr-sw').style.background = auto;
        draw();
      } else if (act === 'ok') {
        const out = document.createElement('canvas');
        out.width = K.w; out.height = K.h;
        paint(out.getContext('2d'), K.w, K.h, shrink(full, Math.max(K.w, st.s * K.w)));
        result = out;
        d.close();
      } else if (act === 'cancel') d.close();
    });
    const ro = new ResizeObserver(() => draw());
    d.addEventListener('close', () => { ro.disconnect(); d.remove(); resolve(result); });
    d.showModal();
    ro.observe(frame);
    draw();
    d.querySelector('[data-fr="ok"]').focus();
  });
}
