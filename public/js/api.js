// Talks to the Vercel API. Every call carries the phone's latest GPS fix so the Log tab knows where it happened.

export const client = {
  standalone: window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  touch: navigator.maxTouchPoints > 1,
  push: (() => { try { return localStorage.getItem('wms.pushEndpoint') || ''; } catch { return ''; } })()   // this device's push address: not notified about its own changes
};

/* ---------------- GPS ---------------- */
let fix = null, watchId = null;
export const gps = { state: 'off' };   // off | waiting | on | denied | unavailable
const gpsListeners = new Set();
export const onGps = fn => { gpsListeners.add(fn); fn(gps, fix); };
const emitGps = () => gpsListeners.forEach(fn => fn(gps, fix));

export function startGps() {
  if (!('geolocation' in navigator)) { gps.state = 'unavailable'; return emitGps(); }
  if (watchId !== null) return;
  if (gps.state !== 'on') gps.state = 'waiting';
  emitGps();
  watchId = navigator.geolocation.watchPosition(
    p => { fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() }; gps.state = 'on'; emitGps(); },
    e => { gps.state = e.code === 1 ? 'denied' : (fix ? 'on' : 'unavailable'); if (e.code === 1) stopGps(); emitGps(); },
    { enableHighAccuracy: true, maximumAge: 20000, timeout: 30000 }
  );
}
export function stopGps() { if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null; }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopGps();
  else if (gps.state !== 'denied' && authed) startGps();
});

function gpsPayload() {
  if (!fix) return null;
  return { lat: +fix.lat.toFixed(6), lng: +fix.lng.toFixed(6), acc: Math.round(fix.acc), at: new Date(fix.at).toISOString(), ageSec: Math.round((Date.now() - fix.at) / 1000) };
}
// If the first fix is still coming, give it a moment so the log row gets coordinates.
async function waitForFix(ms) {
  if (fix || gps.state !== 'waiting') return;
  const t0 = Date.now();
  while (!fix && gps.state === 'waiting' && Date.now() - t0 < ms) await new Promise(r => setTimeout(r, 150));
}

/* ---------------- HTTP ---------------- */
let authed = false;
export const authEvents = new EventTarget();

async function post(url, body, { timeout = 60000 } = {}) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST', credentials: 'same-origin', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'X-WMS-Client': '1' },
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'That took too long. Check your signal and try again.' : (navigator.onLine ? 'Couldn’t reach the server. Try again.' : 'You’re offline.'));
  } finally { clearTimeout(timer); }
  let json = {};
  try { json = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401 && url !== '/api/auth') { authed = false; authEvents.dispatchEvent(new Event('signedout')); }
  if (!res.ok || json.ok === false) { const err = new Error(json.error || `Server error (${res.status})`); err.status = res.status; throw err; }
  return json;
}

export async function call(action, data = {}) {
  await waitForFix(1500);
  const r = await post('/api/wms', { action, data, gps: gpsPayload(), client });
  return r.data;
}

export async function me() {
  try {
    const res = await fetch('/api/auth', { credentials: 'same-origin', headers: { 'X-WMS-Client': '1' } });
    if (!res.ok) return null;
    const j = await res.json();
    authed = !!j.user;
    return j.user || null;
  } catch { return undefined; } // offline / server down
}

export async function login(username, password) {
  await waitForFix(1200);
  const r = await post('/api/auth', { op: 'login', username, password, gps: gpsPayload(), client });
  authed = true;
  return r.user;
}

export async function logout() {
  try { await post('/api/auth', { op: 'logout', gps: gpsPayload(), client }, { timeout: 8000 }); } catch { /* signed out locally anyway */ }
  authed = false;
}
