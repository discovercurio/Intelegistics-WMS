/**
 * Login + signed session cookie. No database: the accounts live in Vercel environment variables
 *   WMS_USER_1 / WMS_PASS_1   and   WMS_USER_2 / WMS_PASS_2      (up to 5 pairs are read)
 *   SESSION_SECRET            32+ random characters, signs the cookie
 * Changing a password (or SESSION_SECRET) in Vercel signs that account out everywhere.
 */
const crypto = require('crypto');
const { HttpError, header } = require('./http');

const COOKIE = 'wms_session';
const MAX_AGE = 30 * 24 * 3600; // 30 days, so the home-screen app stays signed in

function secret() {
  const s = process.env.SESSION_SECRET || '';
  if (s.length < 16) throw new HttpError(500, 'SESSION_SECRET is missing in Vercel (use 32+ random characters).');
  return s;
}

function accounts() {
  const out = [];
  for (let i = 1; i <= 5; i++) {
    const name = (process.env[`WMS_USER_${i}`] || '').trim(), pass = process.env[`WMS_PASS_${i}`] || '';
    if (name && pass) out.push({ name, pass });
  }
  return out;
}

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const b64u = buf => Buffer.from(buf).toString('base64url');
const sign = data => b64u(crypto.createHmac('sha256', secret()).update(data).digest());
const passMark = acct => b64u(sha(secret() + '|' + acct.name.toLowerCase() + '|' + acct.pass)).slice(0, 12);

/** Constant-time check of every account (so timing doesn't reveal which usernames exist). */
function checkLogin(username, password) {
  const list = accounts();
  if (!list.length) throw new HttpError(500, 'No accounts configured. Add WMS_USER_1 / WMS_PASS_1 in Vercel.');
  const u = String(username || '').trim().toLowerCase(), p = String(password || '');
  let match = null;
  for (const a of list) {
    const okU = crypto.timingSafeEqual(sha(a.name.toLowerCase()), sha(u));
    const okP = crypto.timingSafeEqual(sha(a.pass), sha(p));
    if (okU && okP && !match) match = a;
  }
  return match;
}

function issue(acct) {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(JSON.stringify({ u: acct.name, pm: passMark(acct), iat: now, exp: now + MAX_AGE }));
  return payload + '.' + sign(payload);
}

/** Returns the signed-in username, or null. */
function currentUser(req) {
  const raw = header(req, 'cookie');
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)').exec(raw);
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  const expect = Buffer.from(sign(payload)), got = Buffer.from(sig);
  if (expect.length !== got.length || !crypto.timingSafeEqual(expect, got)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
  if (!data || data.exp < Date.now() / 1000) return null;
  const acct = accounts().find(a => a.name.toLowerCase() === String(data.u).toLowerCase());
  if (!acct || passMark(acct) !== data.pm) return null;
  return acct.name;
}

function cookie(req, value, maxAge) {
  const secure = /^https/.test(header(req, 'x-forwarded-proto')) || process.env.VERCEL ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
const setCookie = (req, res, token) => res.setHeader('Set-Cookie', cookie(req, token, MAX_AGE));
const clearCookie = (req, res) => res.setHeader('Set-Cookie', cookie(req, '', 0));

function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new HttpError(401, 'Please sign in.');
  return u;
}

/* Best-effort brute-force brake (per server instance): 8 misses per IP per 15 minutes. */
const misses = new Map();
function tooManyMisses(ip) {
  const now = Date.now(), list = (misses.get(ip) || []).filter(t => now - t < 15 * 60000);
  misses.set(ip, list);
  return list.length >= 8;
}
function noteMiss(ip) { const list = misses.get(ip) || []; list.push(Date.now()); misses.set(ip, list); }

module.exports = { checkLogin, issue, currentUser, requireUser, setCookie, clearCookie, tooManyMisses, noteMiss, accounts };
