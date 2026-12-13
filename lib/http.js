/** Small request/response helpers shared by the API routes (plain Node, no dependencies). */

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

function fail(res, err) {
  const status = (err && err.status) || 500;
  if (status >= 500) console.error(err);
  send(res, status, { ok: false, error: (err && err.message) || 'Something went wrong.' });
}

/** JSON body whether or not the platform already parsed it. */
async function readJson(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    try { return JSON.parse(String(req.body) || '{}'); } catch { throw new HttpError(400, 'Bad JSON.'); }
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 200000) throw new HttpError(413, 'Request too large.'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Bad JSON.'); }
}

function query(req) {
  return req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
}

const header = (req, name) => { const v = req.headers[name]; return Array.isArray(v) ? v[0] : v || ''; };

function clientIp(req) {
  return (header(req, 'x-forwarded-for').split(',')[0] || header(req, 'x-real-ip') || req.socket?.remoteAddress || '').trim();
}

function origin(req) {
  const host = header(req, 'x-forwarded-host') || header(req, 'host');
  const proto = (header(req, 'x-forwarded-proto') || 'https').split(',')[0];
  return host ? `${proto}://${host}` : '';
}

/** "iOS 18.2 · Safari · Home Screen app" from the user agent + what the page reported. */
function deviceLabel(ua, client = {}) {
  ua = String(ua || '');
  let os = '';
  let m;
  if ((m = /iPhone OS (\d+)[_.](\d+)/.exec(ua))) os = `iPhone iOS ${m[1]}.${m[2]}`;
  else if ((m = /iPad.*OS (\d+)[_.](\d+)/.exec(ua))) os = `iPad iOS ${m[1]}.${m[2]}`;
  else if ((m = /Android (\d+(?:\.\d+)?)/.exec(ua))) os = `Android ${m[1]}`;
  else if (/Windows NT/.test(ua)) os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = client.touch ? 'iPad' : 'Mac';
  else if (/Linux/.test(ua)) os = 'Linux';
  const browser = /EdgA?\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /CriOS|Chrome\//.test(ua) ? 'Chrome'
    : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  const mode = client.standalone ? 'Home Screen app' : 'browser tab';
  const model = client.model ? String(client.model).slice(0, 40) : '';
  return [model || os, model ? os : '', browser, mode].filter(Boolean).join(' · ').slice(0, 120);
}

/** Who / where / what device — passed to the Apps Script so every Log row is complete. */
function context(req, user, body = {}) {
  const gps = body.gps || {};
  const num = v => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
  const dec = v => { try { return decodeURIComponent(v); } catch { return v; } };
  return {
    user,
    ip: clientIp(req),
    city: dec(header(req, 'x-vercel-ip-city')),
    region: header(req, 'x-vercel-ip-country-region'),
    country: header(req, 'x-vercel-ip-country'),
    lat: num(gps.lat), lng: num(gps.lng), acc: num(gps.acc), gpsAt: gps.at || null,
    device: deviceLabel(header(req, 'user-agent'), body.client || {}),
    origin: origin(req),
    source: 'App'
  };
}

module.exports = { HttpError, send, fail, readJson, query, header, clientIp, origin, context, deviceLabel };
