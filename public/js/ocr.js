// Reads the Home Depot store SKU (10 digits starting with 100) off a return label, on the phone.
// Tesseract.js (WebAssembly) is loaded from the jsDelivr CDN the first time (~6 MB), then cached.
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.esm.min.js';

let workerP = null, progressFn = null;
export const ocrState = { status: 'idle', progress: 0 };   // idle | loading | ready | error

/** Loads the OCR engine once. onProgress({ status, progress 0..1 }) while downloading. */
export function prepareOcr(onProgress) {
  if (onProgress) progressFn = onProgress;
  if (workerP) return workerP;
  ocrState.status = 'loading';
  workerP = (async () => {
    const mod = await import(TESSERACT);
    const T = mod.default || mod;   // the ESM build exports one default object
    const w = await T.createWorker('eng', 1, {
      logger: m => {
        if (m && typeof m.progress === 'number' && /load|initializ/i.test(m.status || '')) {
          ocrState.progress = m.progress;
          progressFn?.({ status: m.status, progress: m.progress });
        }
      }
    });
    await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });   // 6 = one block of text: best on these labels in testing
    ocrState.status = 'ready'; ocrState.progress = 1;
    progressFn?.({ status: 'ready', progress: 1 });
    return w;
  })();
  workerP.catch(() => { workerP = null; ocrState.status = 'error'; });
  return workerP;
}

/* ---------------- finding the SKU in OCR text ---------------- */
const CONFUSABLE = { '°': '1', O: '0', o: '0', D: '0', Q: '0', U: '0', I: '1', l: '1', i: '1', '|': '1', '!': '1', L: '1', Z: '2', z: '2', S: '5', s: '5', B: '8', G: '6', b: '6', T: '7', g: '9', q: '9' };
const fix = t => t.split('').map(c => CONFUSABLE[c] ?? c).join('');
const digitsIn = t => (t.match(/\d/g) || []).length;

/** All 100xxxxxxx candidates in the text (tolerates a misread letter or a split number). */
export function findSkus(text) {
  const out = [];
  const tokens = String(text || '').split(/[^0-9A-Za-z|!°]+/).filter(Boolean);
  const test = raw => {
    if (raw.length !== 10 || digitsIn(raw) < 8) return;
    const v = fix(raw);
    if (/^100\d{7}$/.test(v)) out.push(v);
  };
  tokens.forEach((t, i) => {
    test(t);
    if (i < tokens.length - 1 && t.length + tokens[i + 1].length === 10) test(t + tokens[i + 1]);   // "100 1624010"
  });
  return [...new Set(out)];
}

/* ---------------- image prep ---------------- */
/** Average colour along the image border — used to fill the corners a rotation exposes, so they don't skew thresholds. */
function borderColor(src) {
  const t = document.createElement('canvas'), n = 32;
  t.width = n; t.height = n;
  const g = t.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data;
  let r = 0, gr = 0, b = 0, k = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (x && y && x < n - 1 && y < n - 1) continue;
    const i = (y * n + x) * 4; r += d[i]; gr += d[i + 1]; b += d[i + 2]; k++;
  }
  return `rgb(${Math.round(r / k)},${Math.round(gr / k)},${Math.round(b / k)})`;
}

/** Draws src rotated by deg (around its centre) into a new canvas, scaled so its longest side is maxSide
 *  (small camera crops are enlarged up to 2×: Tesseract reads best when letters are 20–40 px tall). */
function rotated(src, deg, maxSide) {
  const w = src.width, h = src.height, r = deg * Math.PI / 180;
  const cos = Math.abs(Math.cos(r)), sin = Math.abs(Math.sin(r));
  const W = w * cos + h * sin, H = w * sin + h * cos;
  const k = Math.min(2, maxSide / Math.max(W, H));
  const c = document.createElement('canvas');
  c.width = Math.round(W * k); c.height = Math.round(H * k);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = borderColor(src); g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2); g.rotate(r); g.scale(k, k);
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, -w / 2, -h / 2);
  return c;
}

const gray = (d, n) => { const y = new Uint8Array(n); for (let i = 0, j = 0; j < n; i += 4, j++) y[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; return y; };

/** Grayscale + contrast stretch (2nd–98th percentile) in place — helps faded thermal labels. */
function enhance(c) {
  const g = c.getContext('2d', { willReadFrequently: true });
  const img = g.getImageData(0, 0, c.width, c.height), d = img.data, n = d.length / 4;
  const y = gray(d, n), hist = new Uint32Array(256);
  for (let j = 0; j < n; j++) hist[y[j]]++;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.02) { hi = v; break; } }
  const span = Math.max(24, hi - lo);
  for (let i = 0, j = 0; j < n; i += 4, j++) d[i] = d[i + 1] = d[i + 2] = Math.max(0, Math.min(255, ((y[j] - lo) * 255) / span));
  g.putImageData(img, 0, 0);
  return c;
}

/** Local (adaptive) threshold: each pixel is compared with the average of its neighbourhood, so text comes out
 *  black on white whatever the label colour, background or lighting. Integral image, O(pixels). */
function binarize(c) {
  const W = c.width, H = c.height, g = c.getContext('2d', { willReadFrequently: true });
  const img = g.getImageData(0, 0, W, H), d = img.data, y = gray(d, W * H);
  const S = new Float64Array((W + 1) * (H + 1));
  for (let yy = 0; yy < H; yy++) {
    let row = 0;
    for (let x = 0; x < W; x++) { row += y[yy * W + x]; S[(yy + 1) * (W + 1) + x + 1] = S[yy * (W + 1) + x + 1] + row; }
  }
  const r = Math.max(8, Math.round(Math.min(W, H) / 40)), C = 12;
  for (let yy = 0; yy < H; yy++) {
    const y0 = Math.max(0, yy - r), y1 = Math.min(H, yy + r + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
      const sum = S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0];
      const v = y[yy * W + x] * (x1 - x0) * (y1 - y0) < (sum - C * (x1 - x0) * (y1 - y0)) ? 0 : 255;
      const i = (yy * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/**
 * How far the label is tilted, from the image itself: text lines and barcode bars make strong edges, so the
 * gradient directions (folded into 0–90°) pile up at the tilt. Returns the rotation (−45…45°) that squares them up,
 * or null when there isn't enough structure. Works with or without a barcode.
 */
export function skewOf(src) {
  const n = 360, k = Math.min(1, n / Math.max(src.width, src.height));
  const W = Math.max(8, Math.round(src.width * k)), H = Math.max(8, Math.round(src.height * k));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0, W, H);
  const y = gray(g.getImageData(0, 0, W, H).data, W * H);
  const hist = new Float64Array(180);   // half-degree bins over 0–90°
  let total = 0;
  for (let r = 1; r < H - 1; r++) for (let x = 1; x < W - 1; x++) {
    const i = r * W + x;
    const gx = y[i - W + 1] + 2 * y[i + 1] + y[i + W + 1] - y[i - W - 1] - 2 * y[i - 1] - y[i + W - 1];
    const gy = y[i + W - 1] + 2 * y[i + W] + y[i + W + 1] - y[i - W - 1] - 2 * y[i - W] - y[i - W + 1];
    const m = Math.abs(gx) + Math.abs(gy);
    if (m < 120) continue;
    let a = Math.atan2(gy, gx) * 180 / Math.PI;   // −180…180
    a = ((a % 90) + 90) % 90;                      // fold: lines at φ and φ+90 count together
    hist[Math.min(179, Math.floor(a * 2))] += m; total += m;
  }
  if (!total) return null;
  let best = 0, bestV = -1;
  for (let i = 0; i < 180; i++) {   // smooth over ±2° (wrapping)
    let v = 0;
    for (let d = -4; d <= 4; d++) v += hist[(i + d + 180) % 180];
    if (v > bestV) { bestV = v; best = i; }
  }
  if (bestV < total * 0.06) return null;          // no dominant direction
  const tilt = best / 2;                          // 0–90
  return -(tilt > 45 ? tilt - 90 : tilt);         // canvas rotation that straightens it
}

const norm = v => ((v + 540) % 360) - 180;
const angDist = (a, b) => Math.abs(norm(a - b));
const uniq = list => list.filter((v, i) => list.findIndex(u => angDist(u, v) < 8) === i);

/** Rotations implied by a barcode's corner points [start-top, end-top, end-bottom, start-bottom]. */
function barcodeAngles(corners) {
  const deg = (p, q) => Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI;
  const read = deg(corners[0], corners[1]);
  const len = (p, q) => Math.hypot(q.x - p.x, q.y - p.y);
  // ZXing (iPhone) reports its scan line as the first edge; the side edge follows the bars when it is long enough
  const dirs = corners.length >= 3 && len(corners[1], corners[2]) > 0.15 * len(corners[0], corners[1]) ? [deg(corners[1], corners[2]) - 90, read] : [read];
  return uniq(dirs.flatMap(t => [-t, -t - 90, -t + 90, -t + 180].map(norm)));
}

/**
 * Rotation order to try. The fine angle comes from the image (skewOf); the barcode, when there is one, says which
 * of the four ways up to try first. Without either: the four upright orientations.
 */
export function anglesFor(corners, canvas) {
  const sk = canvas ? skewOf(canvas) : null;
  const fromCode = corners && corners.length >= 2 ? barcodeAngles(corners) : null;
  if (sk === null) return fromCode || [0, 90, -90, 180];
  const four = [sk, sk + 90, sk - 90, sk + 180].map(norm);
  if (fromCode) four.sort((x, y) => Math.min(...fromCode.slice(0, 2).map(b => angDist(x, b))) - Math.min(...fromCode.slice(0, 2).map(b => angDist(y, b))));
  return uniq(four);
}

const copyOf = c => { const d = document.createElement('canvas'); d.width = c.width; d.height = c.height; d.getContext('2d').drawImage(c, 0, 0); return d; };

/**
 * Reads the SKU from an image/canvas. For each angle it tries a black-and-white (adaptive threshold) version, then a
 * contrast-boosted one — they fail on different labels — and stops at the first 100… number. It then reads the same
 * view with the other variant: if both agree the result is `verified`; if not, the caller should check or retry.
 * -> { sku, angle, variant, verified, alt, text } or null.   signal: { cancelled } stops between passes.
 */
export async function readSku(src, { angles = [0, 90, -90, 180], maxSide = 1700, signal = {}, variants = ['adaptive', 'enhanced'], verify = true } = {}) {
  const w = await prepareOcr();
  const make = (base, v) => (v === 'adaptive' ? binarize(copyOf(base)) : v === 'enhanced' ? enhance(copyOf(base)) : base);
  const read = async (base, a, v) => {
    const c = make(base, v);
    const { data } = await w.recognize(c);
    const cands = findSkus(data.text);
    globalThis.__wmsOcr = { angle: a, variant: v, size: [c.width, c.height], text: data.text, candidates: cands, at: Date.now() };   // for troubleshooting
    return { cands, text: data.text };
  };
  for (const a of angles) {
    const base = rotated(src, a, maxSide);
    for (const v of variants) {
      if (signal.cancelled) return null;
      const first = await read(base, a, v);
      if (!first.cands.length) continue;
      const hit = { sku: first.cands[0], angle: a, variant: v, verified: false, alt: '', text: first.text };
      if (!verify) return hit;
      // Read the same view with the other image versions: any number two of them agree on is verified.
      const votes = new Map([[hit.sku, 1]]);
      for (const other of ['adaptive', 'enhanced', 'plain'].filter(x => x !== v)) {
        if (signal.cancelled) return hit;
        const next = await read(base, a, other);
        for (const c of next.cands) {
          const n = (votes.get(c) || 0) + 1;
          votes.set(c, n);
          if (n >= 2) return { ...hit, sku: c, variant: other, verified: true, alt: c === hit.sku ? '' : hit.sku };
        }
        if (next.cands.length && !hit.alt) hit.alt = next.cands[0];
      }
      return hit;
    }
  }
  return null;
}
