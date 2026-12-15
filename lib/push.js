/**
 * Phone notifications (Web Push). The browser on each phone gives the app a push address + keys when someone taps
 * Settings › Notifications › Turn on; those are kept on the sheet's Devices tab. When an item is marked Pending or
 * Sold, Apps Script returns the devices that want that event and this sends each one an encrypted message through
 * the browser's push service (Google's, for Chrome on Android).
 *
 * Env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (the app's key pair; Settings can generate one), VAPID_SUBJECT (optional,
 * mailto: or https: contact for the push service; defaults to the app's own address).
 */
const webpush = require('web-push');

const publicKey = () => (process.env.VAPID_PUBLIC_KEY || '').trim();
const configured = () => !!(publicKey() && (process.env.VAPID_PRIVATE_KEY || '').trim());

let ready = '';
function setup(origin) {
  const subject = (process.env.VAPID_SUBJECT || '').trim() || (/^https:\/\//.test(origin || '') ? origin : 'mailto:admin@intelegistics.com');
  const key = publicKey() + '|' + subject;
  if (ready === key) return;
  webpush.setVapidDetails(subject, publicKey(), process.env.VAPID_PRIVATE_KEY.trim());
  ready = key;
}

/** A subscription as the browser gives it, checked. */
function clean(sub) {
  const endpoint = String((sub && sub.endpoint) || '');
  const keys = (sub && sub.keys) || {};
  if (!/^https:\/\/\S{20,}$/.test(endpoint) || endpoint.length > 1000) return null;
  if (!/^[A-Za-z0-9_-]{40,120}$/.test(String(keys.p256dh || '')) || !/^[A-Za-z0-9_-]{10,40}$/.test(String(keys.auth || ''))) return null;
  return { endpoint, keys: { p256dh: String(keys.p256dh), auth: String(keys.auth) } };
}

/**
 * Sends one message to many devices at once. Returns { sent, failed, gone: [endpoints the push service says no
 * longer exist — remove them] }. Never throws; each device gets 6 s.
 */
async function sendAll(devices, message, { origin, ttl = 6 * 3600 } = {}) {
  const out = { sent: 0, failed: 0, gone: [], errors: [] };
  if (!configured() || !devices.length) return out;
  setup(origin);
  const payload = JSON.stringify(message);
  await Promise.all(devices.map(async d => {
    const sub = clean(d);
    if (!sub) { out.failed++; return; }
    try {
      await webpush.sendNotification(sub, payload, { TTL: ttl, urgency: 'high', timeout: 6000 });
      out.sent++;
    } catch (e) {
      out.failed++;
      if (e.statusCode === 404 || e.statusCode === 410) out.gone.push(sub.endpoint);
      else out.errors.push(String(e.statusCode || '') + ' ' + String(e.body || e.message || '').slice(0, 120));
    }
  }));
  return out;
}

module.exports = { configured, publicKey, clean, sendAll };
