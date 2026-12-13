/**
 * GET  /api/auth                                 -> { ok, user }  or 401
 * POST /api/auth { op:'login', username, password, gps, client }
 * POST /api/auth { op:'logout', gps, client }
 * Logins, failed logins and sign-outs are written to the Log tab.
 */
const { send, fail, readJson, context, clientIp, HttpError } = require('../lib/http');
const { checkLogin, issue, currentUser, setCookie, clearCookie, tooManyMisses, noteMiss } = require('../lib/session');
const { callGas } = require('../lib/gas');

const wait = ms => new Promise(r => setTimeout(r, ms));

async function logEvent(req, user, body, action, details, result = 'OK') {
  try {
    await callGas('log', { action, details, result }, context(req, user, body), { timeoutMs: 8000 });
  } catch (e) { console.warn('log failed:', e.message); } // never block sign-in on logging
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const user = currentUser(req);
      return user ? send(res, 200, { ok: true, user }) : send(res, 401, { ok: false, error: 'Please sign in.' });
    }
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const body = await readJson(req);

    if (body.op === 'logout') {
      const user = currentUser(req);
      clearCookie(req, res);
      if (user) await logEvent(req, user, body, 'Logout', 'Signed out');
      return send(res, 200, { ok: true });
    }

    if (body.op === 'login') {
      const ip = clientIp(req);
      if (tooManyMisses(ip)) throw new HttpError(429, 'Too many wrong passwords. Wait 15 minutes and try again.');
      const acct = checkLogin(body.username, body.password);
      if (!acct) {
        noteMiss(ip);
        await wait(700);
        await logEvent(req, '', body, 'Login Failed', 'Username tried: ' + String(body.username || '').slice(0, 40), 'Denied');
        throw new HttpError(401, 'Wrong username or password.');
      }
      setCookie(req, res, issue(acct));
      await logEvent(req, acct.name, body, 'Login', 'Signed in');
      return send(res, 200, { ok: true, user: acct.name });
    }
    throw new HttpError(400, 'Unknown request.');
  } catch (err) { fail(res, err); }
};
