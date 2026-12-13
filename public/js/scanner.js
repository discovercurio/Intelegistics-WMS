// Full-screen camera scanner. Native BarcodeDetector where it exists (Android Chrome),
// ZXing WebAssembly fallback elsewhere (iPhone) — same approach as the Slibuy receiving log.
import { icon } from './icons.js?v=1.0.0';

const POLYFILL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3.2.5/dist/es/ponyfill.js';
export const FORMATS = {
  item: ['code_128'],
  location: ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128', 'code_39', 'qr_code', 'itf']
};

const $ = id => document.getElementById(id);
const el = $('scanner'), video = $('scanVideo'), guide = $('scanGuide');
const ui = { title: $('scanTitle'), hint: $('scanHint'), close: $('scanClose'), torch: $('scanTorch'), zoomRow: $('scanZoomRow'),
  zoom: $('scanZoom'), zoomVal: $('scanZoomVal'), photo: $('scanPhoto'), photoLbl: $('scanPhotoLbl'), type: $('scanType'), help: $('scanHelp') };
ui.close.innerHTML = icon('close');
ui.torch.innerHTML = icon('flash');
ui.photoLbl.innerHTML = icon('camera') + 'Photo';
ui.type.innerHTML = icon('keyboard') + 'Type it';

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
export const warmUp = () => { getDetector(FORMATS.item).catch(() => {}); };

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
const crop = document.createElement('canvas');
const cropCtx = crop.getContext('2d', { willReadFrequently: true });
const prefs = (() => { try { return JSON.parse(localStorage.getItem('wms.scanPrefs')) || {}; } catch { return {}; } })();
const savePrefs = () => { try { localStorage.setItem('wms.scanPrefs', JSON.stringify(prefs)); } catch { /* private mode */ } };

/**
 * Opens the scanner. Resolves { code } on a good read, { type: true } if the user chose to type it, or null if closed.
 * opts: { title, hint, kind: 'item' | 'location', validate(code) -> true | 'message' | { msg, quiet: true } }
 */
export function scanCode(opts = {}) {
  if (active) finish(null);
  return new Promise(resolve => {
    active = { kind: 'item', ...opts, resolve };
    try { audioCtx ??= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume?.(); } catch { /* ok */ }
    ui.title.textContent = opts.title || 'Scan barcode';
    setHint(opts.hint || (active.kind === 'item' ? 'Line up the Auction ID barcode in the box' : 'Line up the location barcode in the box'));
    ui.help.hidden = true;
    el.classList.remove('hit');
    el.hidden = false;
    document.body.style.overflow = 'hidden';
    history.pushState({ wmsScanner: 1 }, ''); pushed = true;
    start();
  });
}

function setHint(t) { ui.hint.textContent = t; }

function finish(result) {
  stop();
  el.hidden = true;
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
document.addEventListener('visibilitychange', () => { if (document.hidden && active) finish(null); });

/* ---------------- camera ---------------- */
async function start() {
  const env = envInfo();
  if (!window.isSecureContext || env.noApi || env.framed) { showHelp(null); return; }
  try {
    const want = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    if (prefs.deviceId) want.deviceId = { exact: prefs.deviceId }; else want.facingMode = { ideal: 'environment' };
    try { stream = await navigator.mediaDevices.getUserMedia({ video: want, audio: false }); }
    catch (e) {
      if (!prefs.deviceId) throw e;
      prefs.deviceId = ''; savePrefs();
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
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

const dist = (bb, cx, cy) => Math.hypot(bb.x + bb.width / 2 - cx, bb.y + bb.height / 2 - cy);
const clean = raw => String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();

async function loop(det) {
  if (!scanning) return;
  if (!busy && video.readyState >= 2 && video.videoWidth) {
    busy = true;
    try {
      const r = guideRect();
      crop.width = Math.round(r.w); crop.height = Math.round(r.h);
      cropCtx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, crop.width, crop.height);
      const codes = await det.detect(crop);
      if (scanning && codes.length) {
        const cx = crop.width / 2, cy = crop.height / 2;
        codes.sort((a, b) => dist(a.boundingBox, cx, cy) - dist(b.boundingBox, cx, cy));
        accept(clean(codes[0].rawValue), codes[0].format);
      }
    } catch { /* a bad frame is fine */ }
    busy = false;
  }
  if (scanning) loopTimer = setTimeout(() => loop(det), 80);
}

function accept(code, format) {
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
  setTimeout(() => finish({ code, format }), 140);
  return true;
}

/* ---------------- photo fallback ---------------- */
ui.photo.onchange = async () => {
  const file = ui.photo.files?.[0];
  ui.photo.value = '';
  if (!file || !active) return;
  setHint('Reading photo…');
  try {
    const [det, img] = await Promise.all([getDetector(FORMATS[active.kind] || FORMATS.location), loadImage(file)]);
    const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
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
