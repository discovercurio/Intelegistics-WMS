// Phone notifications (Web Push) for this device: turn on/off, which events, test. The server keeps the list of
// devices on the sheet's Devices tab and sends a notification when an item is marked Pending or Sold.
import { call, client } from './api.js?v=1.8.1';

export const TOPICS = [['Pending', 'Pending sale'], ['Sold', 'Sold']];
export const pushState = { supported: false, permission: 'default', subscribed: false, publicKey: null, endpoint: '' };

const KEY_PREFS = 'wms.pushPrefs';
export const prefs = () => {
  try { return { topics: ['Pending', 'Sold'], own: false, ...JSON.parse(localStorage.getItem(KEY_PREFS) || '{}') }; }
  catch { return { topics: ['Pending', 'Sold'], own: false }; }
};
const savePrefs = p => { try { localStorage.setItem(KEY_PREFS, JSON.stringify(p)); } catch { /* private mode */ } };
const remember = endpoint => {
  pushState.endpoint = endpoint || '';
  client.push = endpoint || '';
  try { endpoint ? localStorage.setItem('wms.pushEndpoint', endpoint) : localStorage.removeItem('wms.pushEndpoint'); } catch { /* private mode */ }
};

const b64urlToBytes = s => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
};
const bytesToB64url = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sameKey = (buf, key) => { if (!buf || !key) return false; const a = new Uint8Array(buf), b = b64urlToBytes(key); return a.length === b.length && a.every((v, i) => v === b[i]); };

/** Reads where this device stands (support, permission, server key, subscription). */
export async function refreshPush() {
  pushState.supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  pushState.permission = pushState.supported ? Notification.permission : 'unsupported';
  if (!pushState.supported) return pushState;
  if (pushState.publicKey === null) {
    try { pushState.publicKey = (await call('pushKey')).publicKey || ''; } catch { pushState.publicKey = null; }
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  pushState.subscribed = !!(sub && pushState.permission === 'granted' && (!pushState.publicKey || sameKey(sub.options && sub.options.applicationServerKey, pushState.publicKey)));
  remember(pushState.subscribed ? sub.endpoint : '');
  return pushState;
}

/** Ask permission (must come from a tap), subscribe, and register this device with the server. */
export async function turnOn(p = prefs()) {
  if (!pushState.publicKey) throw new Error('Notifications aren’t set up on the server yet.');
  const perm = await Notification.requestPermission();
  pushState.permission = perm;
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for this app. Allow them in the phone’s settings, then try again.' : 'Notifications weren’t allowed.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const old = sub ? sub.endpoint : '';
  if (sub && !sameKey(sub.options && sub.options.applicationServerKey, pushState.publicKey)) { await sub.unsubscribe().catch(() => {}); sub = null; }
  sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(pushState.publicKey) });
  await call('pushSave', { subscription: sub.toJSON(), topics: p.topics, own: p.own, oldEndpoint: old && old !== sub.endpoint ? old : '' });
  savePrefs(p);
  pushState.subscribed = true;
  remember(sub.endpoint);
}

/** Change which events this device hears about. */
export async function savePush(p) {
  savePrefs(p);
  if (!pushState.subscribed) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) await call('pushSave', { subscription: sub.toJSON(), topics: p.topics, own: p.own });
}

export async function turnOff() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await call('pushDelete', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  pushState.subscribed = false;
  remember('');
}

export async function testPush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) throw new Error('This device isn’t subscribed.');
  return call('pushTest', { subscription: sub.toJSON() });
}

/** At sign-in: if the browser renewed this device's push address, tell the server (quietly). */
export async function syncPush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    const known = (() => { try { return localStorage.getItem('wms.pushEndpoint') || ''; } catch { return ''; } })();
    if (sub && known && sub.endpoint !== known) {
      const p = prefs();
      await call('pushSave', { subscription: sub.toJSON(), topics: p.topics, own: p.own, oldEndpoint: known });
      remember(sub.endpoint);
    }
  } catch { /* best effort */ }
}

/** A new key pair for the server (Settings shows it once when the server has none). Same format as web-push. */
export async function makeVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = await crypto.subtle.exportKey('raw', kp.publicKey);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return { publicKey: bytesToB64url(pub), privateKey: jwk.d };
}
