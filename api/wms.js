/**
 * POST /api/wms  { action, data, gps:{lat,lng,acc,at}, client:{standalone,touch} }
 * Signed-in only. Adds who/where/device to every call and forwards it to the Google Sheets backend.
 * "lookup" also fetches the product in parallel:
 *   10-digit SKU starting with 100  -> Home Depot  (lib/homedepot.js)
 *   anything else                   -> sliBuy auction (lib/slibuy.js)
 * "pending" and "sell" also notify the phones that asked for it (lib/push.js; devices on the sheet's Devices tab).
 */
const { send, fail, readJson, context, header, HttpError } = require('../lib/http');
const { requireUser } = require('../lib/session');
const { callGas } = require('../lib/gas');
const slibuy = require('../lib/slibuy');
const homedepot = require('../lib/homedepot');
const push = require('../lib/push');

const ACTIONS = new Set(['lookup', 'summary', 'inventory', 'receive', 'move', 'moveMany', 'locationAddMany', 'locationDeleteMany', 'dispose', 'list', 'sell', 'scrap',
  'pending', 'unpend', 'pushKey', 'pushSave', 'pushDelete', 'pushTest', 'locations', 'locationSave', 'locationDelete', 'locationItems', 'nextCode', 'sales']);
const CREATES = new Set(['dispose', 'list', 'sell', 'scrap']);

module.exports = async function handler(req, res) {
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    if (!/application\/json/i.test(header(req, 'content-type'))) throw new HttpError(415, 'Send JSON.');
    const user = requireUser(req);
    const body = await readJson(req);
    const action = String(body.action || '');
    if (!ACTIONS.has(action)) throw new HttpError(400, 'Unknown action.');
    const data = body.data && typeof body.data === 'object' ? body.data : {};
    const ctx = context(req, user, body);
    if (data.bulk === true) ctx.source = 'Bulk';   // Log tab shows these came from Admin › Bulk receive

    if (action === 'lookup') return send(res, 200, { ok: true, data: await lookup(data, ctx) });
    if (action === 'moveMany') return send(res, 200, { ok: true, data: await moveMany(data, ctx) });
    if (action === 'locationAddMany') return send(res, 200, { ok: true, data: await locationAddMany(data, ctx) });
    if (action === 'locationDeleteMany') return send(res, 200, { ok: true, data: await locationDeleteMany(data, ctx) });
    if (action === 'pushKey') return send(res, 200, { ok: true, data: { publicKey: push.configured() ? push.publicKey() : '' } });
    if (action === 'pushTest') return send(res, 200, { ok: true, data: await pushTest(data, ctx) });
    if (action === 'pushSave') {
      const sub = push.clean(data.subscription);
      if (!sub) throw new HttpError(400, 'The browser didn’t give a usable push address.');
      const keep = !Array.isArray(data.topics);   // renewal from the service worker: keep this device's choices
      return send(res, 200, { ok: true, data: await callGas('pushSave', { ...sub, oldEndpoint: data.oldEndpoint || '', device: ctx.device, ...(keep ? {} : { topics: data.topics, own: !!data.own }) }, ctx) });
    }

    // Receiving (or closing out an item that was never received) needs the product details for the new row.
    if (!data.item && (action === 'receive' || (CREATES.has(action) && data.create))) {
      data.item = await snapshot(data.id).catch(() => undefined);
    }
    const out = await callGas(action, data, ctx);
    if (out && out.notify) await notify(out, action, data, ctx, body);
    return send(res, 200, { ok: true, data: out });
  } catch (err) { fail(res, err); }
};

/**
 * Pending / Sold: push a message to every device that asked for that event, except the phone that made the change
 * (unless that phone ticked "my own changes too"). The device list never goes back to the browser.
 */
async function notify(out, action, data, ctx, body) {
  const { topic, devices = [] } = out.notify;
  delete out.notify;
  if (!push.configured()) { out.notified = { sent: 0, note: 'Notifications aren’t set up on the server.' }; return; }
  const self = String((body.client && body.client.push) || '');
  const targets = devices.filter(d => d.endpoint !== self || d.own);
  const it = out.item || {};
  const title = it.title || `Item ${it.id || data.id}`;
  const amount = action === 'sell' ? it.soldPrice : out.amount;
  const money = v => (typeof v === 'number' && isFinite(v) ? '$' + v.toFixed(2) : '');
  const message = {
    title: topic === 'Sold' ? `Sold: ${title}` : `Pending sale: ${title}`,
    body: [money(amount), it.location ? 'at ' + it.location : '', 'by ' + ctx.user, out.notes || ''].filter(Boolean).join(' · '),
    url: `/#/lookup/${encodeURIComponent(it.id || data.id)}`,
    tag: `item-${it.id || data.id}`,
    image: /^https:\/\//.test(it.image || '') ? it.image : undefined,
    topic
  };
  const r = await push.sendAll(targets, message, { origin: ctx.origin });
  out.notified = { sent: r.sent, failed: r.failed };
  if (r.gone.length) await callGas('pushDelete', { endpoints: r.gone }, ctx).catch(() => {});
  if (r.errors.length) console.log('[push]', action, data.id, JSON.stringify(r.errors.slice(0, 5)));
}

/** Settings › Send a test: only to the device that asked. */
async function pushTest(data, ctx) {
  if (!push.configured()) throw new HttpError(400, 'Notifications aren’t set up on the server yet (VAPID keys missing).');
  const sub = push.clean(data.subscription);
  if (!sub) throw new HttpError(400, 'This device isn’t subscribed.');
  const r = await push.sendAll([sub], { title: 'Intelegistics WMS', body: `Test notification for ${ctx.user}. Notifications work on this device.`, url: '/#/settings', tag: 'test', topic: 'Test' }, { origin: ctx.origin, ttl: 600 });
  if (r.gone.length) throw new HttpError(410, 'The push service says this device’s subscription is gone. Turn notifications off and on again.');
  if (!r.sent) throw new HttpError(502, 'The push service refused the message: ' + (r.errors[0] || 'unknown error'));
  return { sent: r.sent };
}

const cleanId = v => String(v || '').replace(/\D/g, '');

async function lookup(data, ctx) {
  const id = cleanId(data.id);
  if (!id || id.length > 12) throw new HttpError(400, 'Enter a numeric Auction ID or Home Depot SKU.');
  const sheetJob = callGas('lookup', { id, quiet: !!data.quiet }, ctx);

  if (homedepot.isSku(id)) {
    const hdJob = data.sheetOnly ? Promise.resolve(null) : homedepot.lookup(id).catch(e => ({ ok: false, sku: id, error: e.message }));
    const [sheet, first] = await Promise.all([sheetJob, hdJob]);
    let hd = first;
    // If the SKU search was blocked or empty, the Internet # saved in the sheet can still find the product.
    const known = sheet.item && sheet.item.productId;
    if (hd && !hd.found && known) hd = await homedepot.lookup(id, { itemId: known }).catch(e => ({ ok: false, sku: id, error: e.message }));
    return { id, source: 'Home Depot', hd, item: sheet.item, history: sheet.history };
  }

  const sliJob = data.sheetOnly ? Promise.resolve(null) : slibuy.lookup(id, '').catch(e => ({ ok: false, id, error: e.message }));
  const [sheet, first] = await Promise.all([sheetJob, sliJob]);
  let sli = first;
  // Ended auctions can drop out of sliBuy search; the product ID saved in the sheet still finds the sold price.
  const pid = sheet.item && sheet.item.productId;
  if (sli && !sli.found && pid) sli = await slibuy.lookup(id, pid).catch(e => ({ ok: false, id, error: e.message }));
  return { id, source: 'sliBuy', slibuy: sli, item: sheet.item, history: sheet.history };
}

/**
 * Move screen: all ticked items to one location. Apps Script v1.5.0+ does it in one step; an older script gets
 * one move per item (slower, and stops after ~45 s so the function doesn't time out).
 */
async function moveMany(data, ctx) {
  try { return await callGas('moveMany', data, ctx); }
  catch (e) {
    if (!/Unknown action/i.test(e.message)) throw e;
  }
  const ids = [...new Set((Array.isArray(data.ids) ? data.ids : []).map(cleanId).filter(Boolean))];
  const moved = [], skipped = [], started = Date.now();
  for (const id of ids) {
    if (Date.now() - started > 45000) { skipped.push({ id, reason: 'not run yet' }); continue; }
    try {
      const r = await callGas('move', { id, to: data.to }, ctx);
      if (r.unchanged) skipped.push({ id, reason: 'already at ' + data.to });
      else moved.push({ id, from: '' });
    } catch (err) { skipped.push({ id, reason: err.message }); }
  }
  return { to: data.to, moved, skipped, slow: true };
}

/**
 * Admin › Locations › Bulk add. Apps Script v1.6.0+ adds them all in one step; an older script gets one
 * locationSave per location (slower; stops after ~45 s and reports the rest as not run yet).
 */
async function locationAddMany(data, ctx) {
  try { return await callGas('locationAddMany', data, ctx); }
  catch (e) {
    if (!/Unknown action/i.test(e.message)) throw e;
  }
  const list = (Array.isArray(data.locations) ? data.locations : []).slice(0, 300);
  const added = [], skipped = [], started = Date.now();
  let next = 0;
  if (data.codes !== false) next = Number((/^LOC(\d+)$/i.exec((await callGas('nextCode', {}, ctx)).code || '') || [])[1]) || 1;
  let locations = null;
  for (const x of list) {
    const short = String((x && x.short) || '').trim();
    if (!short) continue;
    if (Date.now() - started > 45000) { skipped.push({ short, reason: 'not run yet' }); continue; }
    try {
      const own = String((x && x.code) || '').trim();
      const code = own || (data.codes === false ? '' : 'LOC' + String(next).padStart(5, '0'));
      const r = await callGas('locationSave', { short, long: (x && x.long) || '', code, address: data.address || '', notes: data.notes || '' }, ctx);
      added.push(r.location); locations = r.locations;
      if (code && !own) next++;
    } catch (err) { skipped.push({ short, reason: err.message }); }
  }
  return { added, skipped, locations: locations || (await callGas('locations', {}, ctx)).locations, slow: true };
}

/** Admin › Locations › Select › Delete. Apps Script v1.7.0+ does it in one step; an older script gets one delete each. */
async function locationDeleteMany(data, ctx) {
  try { return await callGas('locationDeleteMany', data, ctx); }
  catch (e) {
    if (!/Unknown action/i.test(e.message)) throw e;
  }
  const shorts = [...new Set((Array.isArray(data.shorts) ? data.shorts : []).map(v => String(v || '').trim()).filter(Boolean))];
  const deleted = [], skipped = [], started = Date.now();
  let locations = null;
  for (const short of shorts) {
    if (Date.now() - started > 45000) { skipped.push({ short, reason: 'not run yet' }); continue; }
    try { const r = await callGas('locationDelete', { short }, ctx); deleted.push(short); locations = r.locations; }
    catch (err) { skipped.push({ short, reason: err.message }); }
  }
  return { deleted, skipped, locations: locations || (await callGas('locations', {}, ctx)).locations, slow: true };
}

/** Product details for a new Inventory row (same fields either source fills). */
async function snapshot(raw) {
  const id = cleanId(raw);
  if (homedepot.isSku(id)) {
    const h = await homedepot.lookup(id);
    return h && h.found ? hdSnapshot(h) : { source: 'Home Depot' };
  }
  const s = await slibuy.lookup(id, '');
  if (!s || !s.found) return undefined;
  return { source: 'sliBuy', title: s.title, condition: s.condition, msrp: s.msrp, price: s.price, image: s.image, productId: s.productId, location: s.location };
}

function hdSnapshot(h) {
  const facts = [h.model ? 'Model ' + h.model : '', h.upc ? 'UPC ' + h.upc : ''].filter(Boolean).join(' · ');
  const description = [facts, h.description, ...(h.highlights || []).map(x => '• ' + x)].filter(Boolean).join('\n');
  return { source: 'Home Depot', title: h.title, msrp: h.price, image: h.image, productId: h.itemId, description, link: h.url };
}

module.exports.hdSnapshot = hdSnapshot;
