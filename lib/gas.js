/**
 * Calls the Google Sheets backend (apps-script/Code.gs deployed as a web app).
 *   GAS_URL     the web app URL ending in /exec
 *   GAS_SECRET  the API secret shown by the sheet menu "Intelegistics WMS > 2. Show API secret"
 */
const { HttpError } = require('./http');

async function callGas(action, data, ctx, { timeoutMs = 50000 } = {}) {
  const url = (process.env.GAS_URL || '').trim(), secret = (process.env.GAS_SECRET || '').trim();
  if (!url || !secret) throw new HttpError(500, 'GAS_URL / GAS_SECRET are not set in Vercel yet.');
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res, text;
  try {
    // Apps Script answers a POST with a 302 to googleusercontent.com; fetch follows it as a GET (what Google expects).
    res = await fetch(url, {
      method: 'POST', redirect: 'follow', signal: ctrl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret, action, data: data || {}, user: ctx && ctx.user, ctx })
    });
    text = await res.text();
  } catch (e) {
    throw new HttpError(504, e.name === 'AbortError' ? 'Google Sheets took too long to answer. Try again.' : 'Couldn’t reach Google Sheets: ' + e.message);
  } finally { clearTimeout(timer); }

  let body;
  try { body = JSON.parse(text); } catch {
    throw new HttpError(502, res.status >= 400
      ? `Google Sheets backend error (HTTP ${res.status}). Check GAS_URL.`
      : 'Google Sheets sent a web page instead of data. Deploy the Apps Script as a Web app with access "Anyone" and use the /exec URL.');
  }
  if (!body.ok) throw new HttpError(body.code === 401 ? 502 : 400, body.error || 'Google Sheets backend error.');
  return body.data;
}

module.exports = { callGas };
