/* =====================================================================
 * PaintMix — mobile paint-mixing assistant
 * All client-side. No backend. Paints persist in localStorage.
 *
 * Pipeline:
 *   sRGB swatch colors  ->  linear reflectance  ->  Kubelka-Munk K/S
 *   mix is linear in K/S weighted by concentration (single-constant KM)
 *   predicted reflectance -> sRGB -> Lab, matched to target via CIEDE2000
 *   weights optimized on the probability simplex (projected gradient + restarts)
 * ===================================================================== */

'use strict';

/* ----------------------------- Color math ----------------------------- */

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function srgbToLinear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function linearToSrgb(c) {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clamp(Math.round(v * 255), 0, 255);
}

// Kubelka-Munk single-constant: K/S = (1-R)^2 / (2R)
function reflToKS(R) {
  R = clamp(R, 0.005, 0.995);
  return (1 - R) * (1 - R) / (2 * R);
}
function ksToRefl(ks) {
  // invert K/S = (1-R)^2/(2R)  ->  R = 1 + ks - sqrt(ks^2 + 2ks)
  return 1 + ks - Math.sqrt(ks * ks + 2 * ks);
}

// Per-paint KS triplet (linear-light channels treated as reflectance)
function rgbToKS(rgb) {
  return [
    reflToKS(srgbToLinear(rgb[0])),
    reflToKS(srgbToLinear(rgb[1])),
    reflToKS(srgbToLinear(rgb[2])),
  ];
}

// Mix paints by concentration weights (KM is linear in K/S), return sRGB
function mixKS(ksList, weights) {
  let kr = 0, kg = 0, kb = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i];
    if (w <= 0) continue;
    kr += w * ksList[i][0];
    kg += w * ksList[i][1];
    kb += w * ksList[i][2];
  }
  return [
    linearToSrgb(ksToRefl(kr)),
    linearToSrgb(ksToRefl(kg)),
    linearToSrgb(ksToRefl(kb)),
  ];
}

// sRGB -> CIE Lab (D65)
function rgbToLab(rgb) {
  const r = srgbToLinear(rgb[0]), g = srgbToLinear(rgb[1]), b = srgbToLinear(rgb[2]);
  let x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  let y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 1.0;
  let z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = t => t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116);
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// CIEDE2000 perceptual difference
function ciede2000(lab1, lab2) {
  const [L1, a1, b1] = lab1, [L2, a2, b2] = lab2;
  const avgL = (L1 + L2) / 2;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const avgC = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Math.pow(avgC, 7) / (Math.pow(avgC, 7) + Math.pow(25, 7))));
  const a1p = a1 * (1 + G), a2p = a2 * (1 + G);
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const avgCp = (C1p + C2p) / 2;
  const h = (x, y) => { let d = Math.atan2(y, x) * 180 / Math.PI; return d < 0 ? d + 360 : d; };
  const h1p = h(a1p, b1), h2p = h(a2p, b2);
  let dhp;
  if (C1p * C2p === 0) dhp = 0;
  else { dhp = h2p - h1p; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360; }
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(dhp * Math.PI / 360);
  let avghp;
  if (C1p * C2p === 0) avghp = h1p + h2p;
  else { avghp = (Math.abs(h1p - h2p) > 180) ? (h1p + h2p + 360) / 2 : (h1p + h2p) / 2; }
  const T = 1 - 0.17 * Math.cos((avghp - 30) * Math.PI / 180)
    + 0.24 * Math.cos((2 * avghp) * Math.PI / 180)
    + 0.32 * Math.cos((3 * avghp + 6) * Math.PI / 180)
    - 0.20 * Math.cos((4 * avghp - 63) * Math.PI / 180);
  const Sl = 1 + (0.015 * (avgL - 50) ** 2) / Math.sqrt(20 + (avgL - 50) ** 2);
  const Sc = 1 + 0.045 * avgCp;
  const Sh = 1 + 0.015 * avgCp * T;
  const dTheta = 30 * Math.exp(-(((avghp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Math.pow(avgCp, 7) / (Math.pow(avgCp, 7) + Math.pow(25, 7)));
  const Rt = -Rc * Math.sin(2 * dTheta * Math.PI / 180);
  return Math.sqrt(
    (dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh)
  );
}

function rgbToHex(rgb) {
  return '#' + rgb.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}

/* --------------------------- Mixing solver --------------------------- */

// Project a vector onto the probability simplex (sum=1, all >= 0). Duchi 2008.
function projectSimplex(v) {
  const n = v.length;
  const u = [...v].sort((a, b) => b - a);
  let css = 0, rho = 0, theta = 0;
  for (let i = 0; i < n; i++) {
    css += u[i];
    if (u[i] - (css - 1) / (i + 1) > 0) { rho = i + 1; theta = (css - 1) / (i + 1); }
  }
  return v.map(x => Math.max(x - theta, 0));
}

// Optimize concentration weights over a subset of paints to match target Lab.
// Returns { weights, lab, rgb, de }.
function optimizeSubset(ksSubset, targetLab) {
  const n = ksSubset.length;
  const cost = w => ciede2000(rgbToLab(mixKS(ksSubset, w)), targetLab);

  let best = null;
  const restarts = n <= 2 ? 4 : 8;
  for (let r = 0; r < restarts; r++) {
    // random start on simplex (Dirichlet-ish)
    let w = Array.from({ length: n }, () => -Math.log(Math.random() + 1e-9));
    const s = w.reduce((a, b) => a + b, 0);
    w = w.map(x => x / s);

    let step = 0.25;
    let cur = cost(w);
    for (let it = 0; it < 120; it++) {
      // numerical gradient
      const g = new Array(n);
      const eps = 1e-3;
      for (let i = 0; i < n; i++) {
        const wp = [...w]; wp[i] += eps;
        g[i] = (cost(wp) - cur) / eps;
      }
      const cand = projectSimplex(w.map((x, i) => x - step * g[i]));
      const cc = cost(cand);
      if (cc < cur) { w = cand; cur = cc; }
      else { step *= 0.6; if (step < 1e-3) break; }
    }
    if (!best || cur < best.de) best = { weights: w, de: cur };
  }

  const rgb = mixKS(ksSubset, best.weights);
  return { weights: best.weights, rgb, lab: rgbToLab(rgb), de: best.de };
}

// k-combinations of indices [0..n-1]
function combinations(n, k) {
  const out = [];
  const combo = [];
  (function rec(start) {
    if (combo.length === k) { out.push([...combo]); return; }
    for (let i = start; i < n; i++) { combo.push(i); rec(i + 1); combo.pop(); }
  })(n);
  return out;
}

// Main entry: find best recipes from `paints` to match targetRgb.
function findRecipes(paints, targetRgb, maxPaints) {
  const targetLab = rgbToLab(targetRgb);
  const ksAll = paints.map(p => rgbToKS(p.rgb));
  const results = [];
  const maxK = Math.min(maxPaints, paints.length);

  for (let k = 1; k <= maxK; k++) {
    for (const combo of combinations(paints.length, k)) {
      const ksSub = combo.map(i => ksAll[i]);
      const sol = optimizeSubset(ksSub, targetLab);
      // prune negligible components and renormalize
      const parts = [];
      let tot = 0;
      combo.forEach((paintIdx, j) => {
        if (sol.weights[j] >= 0.03) { parts.push({ paintIdx, w: sol.weights[j] }); tot += sol.weights[j]; }
      });
      if (!parts.length) continue;
      parts.forEach(p => p.w /= tot);
      results.push({ de: sol.de, rgb: sol.rgb, parts, k: parts.length });
    }
  }

  // Sort by match quality, then prefer simpler mixes when nearly tied.
  results.sort((a, b) => (a.de - b.de) || (a.k - b.k));

  // Deduplicate near-identical recipes (same paint set).
  const seen = new Set();
  const unique = [];
  for (const r of results) {
    const key = r.parts.map(p => p.paintIdx).sort((a, b) => a - b).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
    if (unique.length >= 4) break;
  }
  return unique;
}

/* ----------------------------- App state ----------------------------- */

const store = {
  paints: [],
  target: null,
  load() {
    try { this.paints = JSON.parse(localStorage.getItem('paintmix.paints') || '[]'); }
    catch { this.paints = []; }
  },
  save() { localStorage.setItem('paintmix.paints', JSON.stringify(this.paints)); },
};

const $ = sel => document.querySelector(sel);
const $$ = sel => document.querySelectorAll(sel);

/* ------------------------- Canvas picker setup ------------------------ */
// Reusable eyedropper bound to a canvas. Renders a magnifier loupe and
// reports sampled colors via onSample callback.

function setupPicker(canvas, loupeEl, onSample, onPick) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let imgData = null;

  function loadImage(file, cb) {
    const img = new Image();
    img.onload = () => {
      // Cap to keep memory sane on phones.
      const maxDim = 1600;
      let w = img.width, h = img.height;
      if (Math.max(w, h) > maxDim) { const s = maxDim / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
      canvas.width = w; canvas.height = h;
      ctx.drawImage(img, 0, 0, w, h);
      imgData = ctx.getImageData(0, 0, w, h);
      cb && cb();
    };
    img.src = URL.createObjectURL(file);
  }

  function sampleAt(cx, cy) {
    // average a small region for stability
    let r = 0, g = 0, b = 0, n = 0;
    const rad = 2;
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const x = clamp(cx + dx, 0, canvas.width - 1);
        const y = clamp(cy + dy, 0, canvas.height - 1);
        const i = (y * canvas.width + x) * 4;
        r += imgData.data[i]; g += imgData.data[i + 1]; b += imgData.data[i + 2]; n++;
      }
    }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  }

  function eventToCanvas(e) {
    const rect = canvas.getBoundingClientRect();
    const pt = e.touches ? e.touches[0] : e;
    const sx = canvas.width / rect.width, sy = canvas.height / rect.height;
    return {
      cx: Math.round((pt.clientX - rect.left) * sx),
      cy: Math.round((pt.clientY - rect.top) * sy),
      px: pt.clientX - rect.left, py: pt.clientY - rect.top,
    };
  }

  function showLoupe(p) {
    if (!imgData) return;
    const zoom = 6;
    const rect = canvas.getBoundingClientRect();
    loupeEl.classList.remove('hidden');
    loupeEl.style.left = p.px + 'px';
    loupeEl.style.top = p.py + 'px';
    const bgSize = canvas.width * zoom * (rect.width / canvas.width);
    loupeEl.style.backgroundImage = `url(${canvas.toDataURL()})`;
    loupeEl.style.backgroundSize = `${bgSize}px auto`;
    loupeEl.style.backgroundPosition =
      `${-(p.px * zoom) + 48}px ${-(p.py * zoom) + 48}px`;
  }

  let lastRGB = null;
  function move(e) {
    if (!imgData) return;
    e.preventDefault();
    const p = eventToCanvas(e);
    lastRGB = sampleAt(p.cx, p.cy);
    showLoupe(p);
    onSample && onSample(lastRGB);
  }
  function end() {
    loupeEl.classList.add('hidden');
    if (lastRGB && onPick) onPick(lastRGB);
  }

  canvas.addEventListener('mousedown', move);
  canvas.addEventListener('mousemove', e => { if (e.buttons) move(e); });
  canvas.addEventListener('mouseup', end);
  canvas.addEventListener('touchstart', move, { passive: false });
  canvas.addEventListener('touchmove', move, { passive: false });
  canvas.addEventListener('touchend', end);

  return { loadImage };
}

/* ----------------------------- Paints view ---------------------------- */

let currentPaintSample = null;

const paintPicker = setupPicker(
  $('#paintCanvas'), $('#paintLoupe'),
  rgb => {
    currentPaintSample = rgb;
    $('#paintSwatchPreview').style.backgroundColor = rgbToHex(rgb);
    $('#paintSwatchPreview').style.backgroundImage = 'none';
    $('#addPaintBtn').disabled = false;
  },
  null
);

$('#paintPhoto').addEventListener('change', e => {
  const f = e.target.files[0];
  if (!f) return;
  paintPicker.loadImage(f, () => $('#paintPickerWrap').classList.remove('hidden'));
});

$('#addPaintBtn').addEventListener('click', () => {
  if (!currentPaintSample) return;
  const name = ($('#paintName').value || '').trim() || `Paint ${store.paints.length + 1}`;
  store.paints.push({ name, rgb: currentPaintSample });
  store.save();
  $('#paintName').value = '';
  $('#addPaintBtn').disabled = true;
  currentPaintSample = null;
  $('#paintSwatchPreview').style.backgroundColor = '';
  renderPaints();
});

$('#manualAddBtn').addEventListener('click', () => {
  const hex = $('#manualColor').value;
  const rgb = [1, 3, 5].map(i => parseInt(hex.substr(i, 2), 16));
  const name = ($('#manualName').value || '').trim() || `Paint ${store.paints.length + 1}`;
  store.paints.push({ name, rgb });
  store.save();
  $('#manualName').value = '';
  renderPaints();
});

$('#clearPaintsBtn').addEventListener('click', () => {
  if (confirm('Remove all saved paints?')) { store.paints = []; store.save(); renderPaints(); }
});

function renderPaints() {
  const list = $('#paintList');
  list.innerHTML = '';
  store.paints.forEach((p, idx) => {
    const li = document.createElement('li');
    li.innerHTML = `
      <span class="chip" style="background:${rgbToHex(p.rgb)}"></span>
      <span class="pname">${escapeHtml(p.name)}</span>
      <span class="phex mono">${rgbToHex(p.rgb)}</span>
      <button class="del" aria-label="Delete">×</button>`;
    li.querySelector('.del').addEventListener('click', () => {
      store.paints.splice(idx, 1); store.save(); renderPaints();
    });
    list.appendChild(li);
  });
  $('#paintCount').textContent = store.paints.length;
  $('#paintsEmpty').classList.toggle('hidden', store.paints.length > 0);
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ----------------------------- Target view ---------------------------- */

const refPicker = setupPicker(
  $('#refCanvas'), $('#refLoupe'),
  rgb => { setTarget(rgb, false); },
  rgb => { setTarget(rgb, true); }
);

$('#refPhoto').addEventListener('change', e => {
  const f = e.target.files[0];
  if (!f) return;
  refPicker.loadImage(f, () => $('#refPickerWrap').classList.remove('hidden'));
});

function setTarget(rgb, committed) {
  store.target = rgb;
  $('#targetSwatch').style.backgroundColor = rgbToHex(rgb);
  $('#targetSwatch').style.backgroundImage = 'none';
  $('#targetHex').textContent = `${rgbToHex(rgb)}  ·  rgb(${rgb.join(', ')})`;
  $('#goMixBtn').disabled = false;
}

$('#goMixBtn').addEventListener('click', () => { switchView('mix'); computeMix(); });

/* ------------------------------ Mix view ------------------------------ */

$('#recomputeBtn').addEventListener('click', computeMix);
$('#maxPaints').addEventListener('change', computeMix);

function matchRating(de) {
  if (de < 2) return { cls: 'good', label: 'Excellent match' };
  if (de < 5) return { cls: 'good', label: 'Very close' };
  if (de < 10) return { cls: 'ok', label: 'Close — tweak by eye' };
  return { cls: 'poor', label: 'Approximate' };
}

function computeMix() {
  const results = $('#results');
  results.innerHTML = '';
  if (!store.target || store.paints.length === 0) {
    $('#mixEmpty').classList.remove('hidden');
    return;
  }
  $('#mixEmpty').classList.add('hidden');
  $('#mixTarget').style.backgroundColor = rgbToHex(store.target);
  $('#mixTarget').style.backgroundImage = 'none';

  // Yield to the UI, then crunch.
  results.innerHTML = '<p class="empty">Mixing…</p>';
  setTimeout(() => {
    const maxPaints = parseInt($('#maxPaints').value, 10);
    const recipes = findRecipes(store.paints, store.target, maxPaints);
    results.innerHTML = '';
    recipes.forEach((rec, i) => results.appendChild(renderRecipe(rec, i)));
  }, 30);
}

function renderRecipe(rec, i) {
  const rate = matchRating(rec.de);
  const el = document.createElement('div');
  el.className = 'recipe';

  // convert weights to friendly integer "parts"
  const minW = Math.min(...rec.parts.map(p => p.w));
  const parts = rec.parts
    .map(p => ({ ...p, parts: Math.max(1, Math.round(p.w / minW)) }))
    .sort((a, b) => b.w - a.w);

  const partsHtml = parts.map(p => {
    const paint = store.paints[p.paintIdx];
    const pct = Math.round(p.w * 100);
    return `
      <li>
        <span class="chip" style="background:${rgbToHex(paint.rgb)}"></span>
        <span class="pn">${escapeHtml(paint.name)}
          <div class="barwrap"><div class="bar" style="width:${pct}%"></div></div>
        </span>
        <span class="pv">${p.parts} ${p.parts === 1 ? 'part' : 'parts'} <small>(${pct}%)</small></span>
      </li>`;
  }).join('');

  el.innerHTML = `
    <div class="recipe-top">
      <div class="compare">
        <div style="background:${rgbToHex(store.target)}"></div>
        <div style="background:${rgbToHex(rec.rgb)}"></div>
      </div>
      <div class="recipe-meta">
        <div class="recipe-rank">${i === 0 ? '★ Best mix' : `Option ${i + 1}`}</div>
        <span class="match-badge ${rate.cls}">${rate.label} · ΔE ${rec.de.toFixed(1)}</span>
      </div>
    </div>
    <ul class="parts">${partsHtml}</ul>`;
  return el;
}

/* ------------------------------ Navigation ---------------------------- */

function switchView(name) {
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${name}`));
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  window.scrollTo(0, 0);
}
$$('.tab').forEach(t => t.addEventListener('click', () => switchView(t.dataset.view)));

$('#helpBtn').addEventListener('click', () => $('#helpDialog').showModal());

/* ------------------------------- Boot --------------------------------- */

store.load();
renderPaints();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
