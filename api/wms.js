/**
 * POST /api/wms  { action, data, gps:{lat,lng,acc,at}, client:{standalone,touch} }
 * Signed-in only. Adds who/where/device to every call and forwards it to the Google Sheets backend.
 * "lookup" also fetches the product in parallel:
 *   10-digit SKU starting with 100  -> Home Depot  (lib/homedepot.js)
 *   anything else                   -> sliBuy auction (lib/slibuy.js)
 */
const { send, fail, readJson, context, header, HttpError } = require('../lib/http');
const { requireUser } = require('../lib/session');
const { callGas } = require('../lib/gas');
const slibuy = require('../lib/slibuy');
const homedepot = require('../lib/homedepot');

const ACTIONS = new Set(['lookup', 'summary', 'inventory', 'receive', 'move', 'dispose', 'list', 'sell', 'scrap',
  'locations', 'locationSave', 'locationDelete', 'locationItems', 'nextCode', 'sales']);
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

    // Receiving (or closing out an item that was never received) needs the product details for the new row.
    if (!data.item && (action === 'receive' || (CREATES.has(action) && data.create))) {
      data.item = await snapshot(data.id).catch(() => undefined);
    }
    return send(res, 200, { ok: true, data: await callGas(action, data, ctx) });
  } catch (err) { fail(res, err); }
};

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
