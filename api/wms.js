/**
 * POST /api/wms  { action, data, gps:{lat,lng,acc,at}, client:{standalone,touch} }
 * Signed-in only. Adds who/where/device to every call and forwards it to the Google Sheets backend.
 * "lookup" also asks sliBuy for the auction (title, photo, current/sold price, MSRP) in parallel.
 */
const { send, fail, readJson, context, header, HttpError } = require('../lib/http');
const { requireUser } = require('../lib/session');
const { callGas } = require('../lib/gas');
const slibuy = require('../lib/slibuy');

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

    if (action === 'lookup') return send(res, 200, { ok: true, data: await lookup(data, ctx) });

    // Receiving (or closing out an item that was never received) needs the sliBuy details for the new row.
    if (!data.item && (action === 'receive' || (CREATES.has(action) && data.create))) {
      data.item = await snapshot(data.id).catch(() => undefined);
    }
    return send(res, 200, { ok: true, data: await callGas(action, data, ctx) });
  } catch (err) { fail(res, err); }
};

async function lookup(data, ctx) {
  const id = String(data.id || '').replace(/\D/g, '');
  if (!id || id.length > 12) throw new HttpError(400, 'Enter a numeric Auction ID.');
  const sheetJob = callGas('lookup', { id, quiet: !!data.quiet }, ctx);
  const sliJob = data.sheetOnly ? Promise.resolve(null) : slibuy.lookup(id, '').catch(e => ({ ok: false, id, error: e.message }));
  const [sheet, first] = await Promise.all([sheetJob, sliJob]);
  let sli = first;
  // Ended auctions can drop out of sliBuy search; the product ID saved in the sheet still finds the sold price.
  const pid = sheet.item && sheet.item.productId;
  if (sli && !sli.found && pid) sli = await slibuy.lookup(id, pid).catch(e => ({ ok: false, id, error: e.message }));
  return { id, slibuy: sli, item: sheet.item, history: sheet.history };
}

async function snapshot(id) {
  const s = await slibuy.lookup(String(id || '').replace(/\D/g, ''), '');
  if (!s || !s.found) return undefined;
  return { title: s.title, condition: s.condition, msrp: s.msrp, price: s.price, image: s.image, productId: s.productId, location: s.location };
}
