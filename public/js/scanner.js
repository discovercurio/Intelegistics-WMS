// Full-screen camera scanner. Native BarcodeDetector where it exists (Android Chrome),
// ZXing WebAssembly fallback elsewhere (iPhone) — same approach as the Slibuy receiving log.
//   kind 'item'     — sliBuy Auction ID (Code 128)
//   kind 'location' — location label (Code 128, e.g. LOC00001)
//   kind 'hd'       — Home Depot return label: any barcode on it "locks on", then OCR reads the 100… SKU
import { icon } from './icons.js?v=1.3.2';
import { prepareOcr, readSku, anglesFor, ocrState } from './ocr.js?v=1.3.2';

const POLYFILL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3.2.5/dist/es/ponyfill.js';
export const FORMATS = {
  item: ['code_128'],
  location: ['code_128'],
  hd: ['code_128', 'code_39', 'itf', 'upc_a', 'ean_13', 'codabar']
};

const $ = id => document.getElementById(id);
const el = $('scanner'), video = $('scanVideo'), guide = $('scanGuide');
const ui = { title: $('scanTitle'), hint: $('scanHint'), close: $('scanClose'), torch: $('scanTorch'), zoomRow: $('scanZoomRow'),
  zoom: $('scanZoom'), zoomVal: $('scanZoomVal'), photo: $('scanPhoto'), photoLbl: $('scanPhotoLbl'), type: $('scanType'), help: $('scanHelp'), read: $('scanRead') };
ui.close.innerHTML = icon('close');
ui.torch.innerHTML = icon('flash');
ui.photoLbl.innerHTML = icon('camera') + 'Photo';
ui.type.innerHTML = icon('keyboard') + 'Type it';
ui.read.innerHTML = icon('scan') + 'Read label';

/* ---------------- detector ---------------- */
const detectors = new Map();
function getDetector(formats) {
  const key = formats.join(',');
  if (detectors.has(key)) return detectors.get(key);
  const p = (async () => {
    if ('BarcodeDetector' in window) {
      try {
        const have = await window.BarcodeDetector.getSupportedFormats();
        if (formats.every(f => have.includes(f))) return new window.BarcodeDetector({ formats });
      } catch { /* fall through */ }
    }
    const mod = await import(POLYFILL);
    return new mod.BarcodeDetector({ formats });
  })();
  p.catch(() => detectors.delete(key));
  detectors.set(key, p);
  return p;
}
/** Preload what the current scanner mode needs so the first scan is quick. */
export const warmUp = (mode = 'slibuy') => {
  getDetector(FORMATS.item).catch(() => {});
  if (mode === 'homedepot') { getDetector(FORMATS.hd).catch(() => {}); prepareOcr().catch(() => {}); }
};

/* ---------------- feedback ---------------- */
let audioCtx;
function beep(ok = true) {
  try {
    if (audioCtx) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'square'; o.frequency.value = ok ? 1760 : 330; g.gain.value = 0.05;
      o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + (ok ? 0.08 : 0.18));
    }
  } catch { /* no audio */ }
  navigator.vibrate?.(ok ? 60 : [40, 60, 40]);
}

/* ---------------- state ---------------- */
let active = null, stream = null, track = null, scanning = false, loopTimer = null, busy = false, pushed = false;
let lastBad = { code: '', t: 0 };
const ocr = { busy: false, lock: 0, votes: new Map(), angle: null, lastEnd: 0, signal: { cancelled: false }, opened: 0 };
const crop = document.createElement('canvas');
const cropCtx = crop.getContext('2d', { willReadFrequently: true });
const prefs = (() => { try { return JSON.parse(localStorage.getItem('wms.scanPrefs')) || {}; } catch { return {}; } })();
const savePrefs = () => { try { localStorage.setItem('wms.scanPrefs', JSON.stringify(prefs)); } catch { /* private mode */ } };

/**
 * Opens the scanner. Resolves { code, format, verified? } on a good read, { type: true } if the user chose to type it,
 * or null if closed.  opts: { title, hint, kind, validate(code) -> true | 'message' | { msg, quiet: true } }
 */
export function scanCode(opts = {}) {
  if (active) finish(null);
  return new Promise(resolve => {
    active = { kind: 'item', ...opts, resolve };
    const isOcr = active.kind === 'hd';
    try { audioCtx ??= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume?.(); } catch { /* ok */ }
    ui.title.textContent = opts.title || 'Scan barcode';
    ui.help.hidden = true;
    ui.read.hidden = !isOcr;
    el.classList.toggle('ocr', isOcr);
    el.classList.remove('hit', 'reading');
    Object.assign(ocr, { busy: false, lock: 0, votes: new Map(), angle: null, anchor: null, lastEnd: 0, signal: { cancelled: false }, opened: Date.now() });
    setHint(opts.hint || (isOcr ? 'Fit the whole Home Depot label in the box'
      : active.kind === 'item' ? 'Line up the Auction ID barcode in the box' : 'Line up the location barcode in the box'));
    if (isOcr && ocrState.status !== 'ready') {
      prepareOcr(p => { if (active && active.kind === 'hd' && p.status !== 'ready' && !ocr.busy) setHint(`Loading the label reader… ${Math.round((p.progress || 0) * 100)}%`); })
        .then(() => { if (active && active.kind === 'hd' && !ocr.busy) setHint(opts.hint || 'Fit the whole Home Depot label in the box'); })
        .catch(() => { if (active) setHint('Couldn’t load the label reader — check your connection, or Type it.'); });
    }
    el.hidden = false;
    document.body.style.overflow = 'hidden';
    history.pushState({ wmsScanner: 1 }, ''); pushed = true;
    start();
  });
}

function setHint(t) { ui.hint.textContent = t; }

function finish(result) {
  stop();
  ocr.signal.cancelled = true;
  el.hidden = true;
  el.classList.remove('reading');
  document.body.style.overflow = '';
  const a = active; active = null;
  if (pushed) {
    // Pop the history entry we added (so Android's back button closes the scanner), and only
    // hand the result back once that navigation has settled — otherwise a route change could be undone.
    pushed = false;
    new Promise(r => {
      const done = () => { clearTimeout(t); window.removeEventListener('popstate', done); r(); };
      const t = setTimeout(done, 400);
      window.addEventListener('popstate', done);
      history.back();
    }).then(() => a?.resolve(result));
  } else a?.resolve(result);
}

window.addEventListener('popstate', () => { if (active) { pushed = false; finish(null); } });
ui.close.onclick = () => finish(null);
ui.type.onclick = () => finish({ type: true });
ui.read.onclick = () => readNow();
document.addEventListener('visibilitychange', () => { if (document.hidden && active) finish(null); });

/* ---------------- camera ---------------- */
async function start() {
  const env = envInfo();
  if (!window.isSecureContext || env.noApi || env.framed) { showHelp(null); return; }
  try {
    // labels need more pixels than a barcode: ask for a 4:3 frame (more of the sensor) in Home Depot mode
    const want = active.kind === 'hd' ? { width: { ideal: 1920 }, height: { ideal: 1440 } } : { width: { ideal: 1920 }, height: { ideal: 1080 } };
    if (prefs.deviceId) want.deviceId = { exact: prefs.deviceId }; else want.facingMode = { ideal: 'environment' };
    try { stream = await navigator.mediaDevices.getUserMedia({ video: want, audio: false }); }
    catch (e) {
      if (!prefs.deviceId) throw e;
      prefs.deviceId = ''; savePrefs();
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: want.width, height: want.height }, audio: false });
    }
    if (!active) { stop(); return; }
    track = stream.getVideoTracks()[0];
    video.srcObject = stream;
    await video.play().catch(() => {});
    try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch { /* not supported */ }
    trackControls();
    scanning = true;
    const det = await getDetector(FORMATS[active.kind] || FORMATS.location);
    loop(det);
  } catch (e) {
    stop();
    if (active) showHelp(e);
  }
}

function stop() {
  scanning = false;
  clearTimeout(loopTimer);
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; track = null; video.srcObject = null;
  ui.torch.hidden = true; ui.torch.classList.remove('on'); ui.zoomRow.hidden = true;
}

function trackControls() {
  let caps = {};
  try { caps = track.getCapabilities?.() || {}; } catch { /* ok */ }
  if (caps.torch) {
    let on = false;
    ui.torch.hidden = false;
    ui.torch.onclick = async () => { on = !on; try { await track.applyConstraints({ advanced: [{ torch: on }] }); ui.torch.classList.toggle('on', on); } catch { on = !on; } };
  }
  if (caps.zoom && caps.zoom.max > caps.zoom.min) {
    const z = ui.zoom, st = track.getSettings?.() || {};
    z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 8); z.step = caps.zoom.step || 0.1;
    z.value = prefs.zoom && prefs.zoom <= z.max ? prefs.zoom : st.zoom || caps.zoom.min;
    if (prefs.zoom) track.applyConstraints({ advanced: [{ zoom: +z.value }] }).catch(() => {});
    ui.zoomVal.textContent = `${(+z.value).toFixed(1)}×`;
    ui.zoomRow.hidden = false;
    z.oninput = () => { ui.zoomVal.textContent = `${(+z.value).toFixed(1)}×`; prefs.zoom = +z.value; savePrefs(); track?.applyConstraints({ advanced: [{ zoom: +z.value }] }).catch(() => {}); };
  }
}

// The on-screen guide box, in video pixels (video is object-fit: cover)
function guideRect() {
  const vw = video.videoWidth, vh = video.videoHeight, cw = el.clientWidth, ch = el.clientHeight;
  const s = Math.max(cw / vw, ch / vh), ox = (vw * s - cw) / 2, oy = (vh * s - ch) / 2;
  const g = guide.getBoundingClientRect(), b = el.getBoundingClientRect();
  const pad = 24;
  const x = Math.max(0, (g.left - b.left - pad + ox) / s), y = Math.max(0, (g.top - b.top - pad + oy) / s);
  return { x, y, w: Math.min(vw - x, (g.width + pad * 2) / s), h: Math.min(vh - y, (g.height + pad * 2) / s) };
}
function grabFrame() {
  const r = guideRect();
  crop.width = Math.round(r.w); crop.height = Math.round(r.h);
  cropCtx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, crop.width, crop.height);
  return crop;
}
function copyCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

const dist = (bb, cx, cy) => Math.hypot(bb.x + bb.width / 2 - cx, bb.y + bb.height / 2 - cy);
const clean = raw => String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
const span = code => { const p = code.cornerPoints || []; return p.length >= 2 ? Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y) : code.boundingBox.width; };

async function loop(det) {
  if (!scanning) return;
  if (!busy && video.readyState >= 2 && video.videoWidth) {
    busy = true;
    try {
      const frame = grabFrame();
      const codes = await det.detect(frame);
      if (scanning && active) {
        if (active.kind === 'hd') onLabelFrame(codes, frame);
        else if (codes.length) {
          const cx = frame.width / 2, cy = frame.height / 2;
          codes.sort((a, b) => dist(a.boundingBox, cx, cy) - dist(b.boundingBox, cx, cy));
          accept(clean(codes[0].rawValue), codes[0].format);
        }
      }
    } catch { /* a bad frame is fine */ }
    busy = false;
  }
  if (scanning) loopTimer = setTimeout(() => loop(det), 80);
}

/* ---------------- Home Depot labels: barcode lock -> OCR ---------------- */
function onLabelFrame(codes, frame) {
  if (ocr.busy) return;
  if (!codes.length) {
    ocr.lock = 0;
    if (Date.now() - ocr.opened > 6000 && !ocr.votes.size && ocrState.status === 'ready') setHint('No barcode in view yet — fit the label in the box, or tap Read label');
    return;
  }
  if (++ocr.lock < 2 || Date.now() - ocr.lastEnd < 500) return;   // the barcode has to hold for 2 frames
  const anchor = codes.slice().sort((a, b) => span(b) - span(a))[0];   // the longest barcode gives the best angle
  ocr.anchor = { corners: anchor.cornerPoints, at: Date.now() };
  globalThis.__wmsAnchor = { value: anchor.rawValue, format: anchor.format, corners: anchor.cornerPoints, frame: [frame.width, frame.height] };   // for troubleshooting
  const snap = copyCanvas(frame);
  const fresh = anglesFor(anchor.cornerPoints, snap);
  const angles = ocr.angle !== null ? [ocr.angle, ...fresh.filter(a => Math.abs(((a - ocr.angle + 540) % 360) - 180) > 8)] : fresh;
  runOcr(snap, angles, 'auto');
}

/** Read label button: read this frame (at the angle of a barcode seen in the last 2 s, if any), then double-check. */
async function readNow() {
  if (!active || ocr.busy || !video.videoWidth) return;
  const snap = copyCanvas(grabFrame());
  const recent = ocr.anchor && Date.now() - ocr.anchor.at < 2000 ? ocr.anchor.corners : null;
  const base = ocr.angle !== null ? [ocr.angle] : [];
  const angles = [...base, ...anglesFor(recent, snap)].filter((a, i, l) => l.findIndex(b => Math.abs(((b - a + 540) % 360) - 180) < 8) === i);
  runOcr(snap, angles, 'manual');
}

async function runOcr(canvas, angles, mode) {
  ocr.busy = true;
  el.classList.add('reading');
  setHint(ocrState.status === 'ready' ? 'Label found — reading the SKU…' : 'Loading the label reader…');
  const signal = ocr.signal;
  try {
    let r = await readSku(canvas, { angles, signal });
    if (!active || signal.cancelled) return;
    if (!r) {
      if (mode !== 'auto') { beep(false); setHint('Couldn’t find a 100… number. Move closer so the label fills the box, keep it sharp, and try again.'); }
      else setHint('Reading… hold steady, or tap Read label');
      return;
    }
    ocr.angle = r.angle;
    if (r.verified) return accept(r.sku, 'ocr', { verified: true });   // two image versions agree
    if (mode === 'manual') {
      // one more try on a fresh frame at the angle that worked
      setHint(`Read ${r.sku} — double-checking…`);
      await new Promise(res => setTimeout(res, 120));
      if (!active || signal.cancelled) return;
      const r2 = await readSku(copyCanvas(grabFrame()), { angles: [r.angle], signal });
      if (!active || signal.cancelled) return;
      if (r2 && r2.verified) return accept(r2.sku, 'ocr', { verified: true });
      return accept(r.sku, 'ocr', { verified: r2 && r2.sku === r.sku });
    }
    // live: keep reading new frames until two image versions agree (or the same number shows up 3 times)
    const votes = (ocr.votes.get(r.sku) || 0) + 1;
    ocr.votes.set(r.sku, votes);
    if (votes >= 3) return accept(r.sku, 'ocr', { verified: false });
    setHint(`Read ${r.sku} — double-checking…`);
  } catch (e) {
    if (active) setHint('The label reader hit a problem: ' + (e.message || e) + '. Try again or Type it.');
  } finally {
    ocr.busy = false; ocr.lastEnd = Date.now();
    el.classList.remove('reading');
  }
}

function accept(code, format, extra = {}) {
  if (!code || !active) return false;
  const verdict = active.validate ? active.validate(code, format) : true;
  if (verdict !== true) {
    const msg = typeof verdict === 'object' && verdict ? verdict.msg : verdict, quiet = !!(verdict && verdict.quiet);
    if (code !== lastBad.code || Date.now() - lastBad.t > 2500) { if (!quiet) beep(false); setHint(msg || `Not usable: ${code}`); }
    lastBad = { code, t: Date.now() };
    return false;
  }
  beep(true);
  el.classList.add('hit');
  scanning = false;
  setTimeout(() => finish({ code, format, ...extra }), 140);
  return true;
}

/* ---------------- photo fallback ---------------- */
ui.photo.onchange = async () => {
  const file = ui.photo.files?.[0];
  ui.photo.value = '';
  if (!file || !active) return;
  setHint('Reading photo…');
  try {
    const kind = active.kind;
    const [det, img] = await Promise.all([getDetector(FORMATS[kind] || FORMATS.location), loadImage(file)]);
    const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    if (kind === 'hd') return await photoOcr(det, img, W, H);
    for (const max of [1600, 3000]) {
      const s = Math.min(1, max / Math.max(W, H)), c = document.createElement('canvas');
      c.width = Math.round(W * s); c.height = Math.round(H * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const codes = await det.detect(c);
      for (const k of codes) if (accept(clean(k.rawValue), k.format)) return;
      if (s === 1) break;
    }
    setHint('No barcode found in that photo. Get closer and keep it flat.');
  } catch { setHint('Couldn’t read that photo.'); }
};

async function photoOcr(det, img, W, H) {
  const s = Math.min(1, 2400 / Math.max(W, H)), c = document.createElement('canvas');
  c.width = Math.round(W * s); c.height = Math.round(H * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  let codes = [];
  try { codes = await det.detect(c); } catch { /* fine */ }
  const anchor = codes.slice().sort((a, b) => span(b) - span(a))[0];
  ocr.busy = true; el.classList.add('reading');
  setHint('Reading the SKU from the photo…');
  const signal = ocr.signal;
  try {
    const r = await readSku(c, { angles: anglesFor(anchor && anchor.cornerPoints, c), signal, maxSide: 2000 });
    if (!active || signal.cancelled) return;
    if (!r) { beep(false); setHint('No 100… number found in that photo. Fill the frame with the label and try again.'); return; }
    accept(r.sku, 'ocr', { verified: r.verified });
  } finally { ocr.busy = false; el.classList.remove('reading'); }
}

async function loadImage(file) {
  try { return await createImageBitmap(file); }
  catch {
    const url = URL.createObjectURL(file), im = new Image();
    im.src = url; await im.decode(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    return im;
  }
}

/* ---------------- camera help ---------------- */
function envInfo() {
  const ua = navigator.userAgent;
  const iOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let framed = false; try { framed = window.self !== window.top; } catch { framed = true; }
  const browser = iOS ? (/CriOS/.test(ua) ? 'Chrome' : /FxiOS/.test(ua) ? 'Firefox' : 'Safari') : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : 'Chrome';
  return { iOS, android: /Android/.test(ua), framed, browser, noApi: !navigator.mediaDevices?.getUserMedia,
    standalone: navigator.standalone === true || matchMedia('(display-mode: standalone)').matches };
}

function showHelp(err) {
  const env = envInfo(), name = err?.name || '';
  let title, body;
  if (!window.isSecureContext) { title = 'Camera needs https'; body = '<p>Open the app from its https:// address.</p>'; }
  else if (env.framed || env.noApi) { title = 'This view can’t use the camera'; body = '<p>Open the app directly in Safari or Chrome (not inside another app’s preview).</p>'; }
  else if (name === 'NotReadableError' || name === 'AbortError') { title = 'Camera is busy'; body = '<p>Close other apps using the camera, then try again.</p>'; }
  else if (name === 'NotFoundError' || name === 'OverconstrainedError') { title = 'No camera found'; body = '<p>Use <b>Photo</b> or <b>Type it</b>.</p>'; }
  else if (env.iOS) {
    title = 'Allow the camera';
    body = env.standalone
      ? '<ol><li>iPhone <b>Settings → Apps → Safari → Camera</b> → <b>Ask</b> or <b>Allow</b>.</li><li>Close the WMS app fully and open it again.</li></ol>'
      : '<ol><li>Tap <b>aA</b> in the address bar → <b>Website Settings</b> → <b>Camera</b> → <b>Allow</b>.</li><li>Reload and tap Scan.</li></ol>';
  } else {
    title = 'Allow the camera';
    body = `<ol><li>Tap the icon left of the address (or ⋮ → Site settings) → <b>Camera</b> → <b>Allow</b>.</li><li>If ${env.browser} itself is blocked: Android <b>Settings → Apps → ${env.browser} → Permissions → Camera</b>.</li></ol>`;
  }
  ui.help.innerHTML = `<h4>${title}</h4>${body}<p class="dim" style="margin:8px 0 0;font-size:12px">${name || 'no camera access'}</p>`;
  ui.help.hidden = false;
  setHint('You can still use Photo or Type it.');
}
