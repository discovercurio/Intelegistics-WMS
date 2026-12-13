/**
 * Intelegistics WMS — Google Sheets backend (Apps Script web app)
 * ------------------------------------------------------------------------------------------
 * The Vercel app (api/wms.js) is the only caller. Every request carries API_SECRET plus the
 * signed-in username, IP address, GPS fix and device, so the Log tab records who did what,
 * where and when. This script owns three tabs:
 *
 *   Inventory — one row per sliBuy Auction ID or Home Depot SKU (100…): photo, status, location, prices, MSRP, net …
 *   Locations — short name, long name, Code 128 value, barcode image (recreated from it), address
 *   Log       — every action: time, user, action, auction, from → to, amount, IP, city, GPS, device
 *
 * Statuses: Stocked · Listed · Sold · Destroyed · Scrapped   ("Not Added" = no row yet)
 * Columns are found by their header text, so you can reorder columns or add your own.
 *
 * SETUP (once)
 *   1. Open the Google Sheet > Extensions > Apps Script. Replace Code.gs with this file. Save.
 *   2. Project Settings (gear) > Time zone: (GMT-06:00) Central Time — Chicago.
 *   3. Reload the sheet. Menu: Intelegistics WMS > 1. Set up / repair tabs  (approve access).
 *   4. Deploy > New deployment > type Web app > Execute as: Me · Who has access: Anyone > Deploy.
 *      Copy the Web app URL (…/exec)  →  Vercel env var GAS_URL
 *   5. Menu: Intelegistics WMS > 2. Show API secret  →  Vercel env var GAS_SECRET
 *   After editing this code later: Deploy > Manage deployments > Edit (pencil) > Version: New version.
 * ------------------------------------------------------------------------------------------
 */

const TAB = { inv: 'Inventory', loc: 'Locations', log: 'Log' };
const STATUSES = ['Stocked', 'Listed', 'Sold', 'Destroyed', 'Scrapped'];
const ACTIVE = ['Stocked', 'Listed'];
const CLOSED = ['Sold', 'Destroyed', 'Scrapped'];
const SLIBUY_SEARCH = 'https://www.slibuy.com/search?searchbar=';
const HD_SITE = 'https://www.homedepot.com';
const COL_ID = 'Auction ID/SKU', COL_LINK = 'Link';
const SCHEMA_VERSION = '4';   // bump when columns change: the next request runs setup_() once
// Older header names, renamed in place by setup_() and understood until then
const RENAMES = {
  Inventory: { 'Auction ID': COL_ID, 'sliBuy Link': COL_LINK },
  Locations: { 'UPC': 'Code 128' },
  Log: { 'Auction ID': COL_ID }
};
const isHd_ = id => /^100\d{7}$/.test(String(id));

const DATE_FMT = 'ddd m/d/yy h:mm AM/PM';
const MONEY = '$#,##0.00';
const MONEY_NEG = '$#,##0.00;[Red]-$#,##0.00';
const NAVY = '#0d131b', RED = '#ef2b2d';

// [header, width, number format, note]
const INV_COLS = [
  [COL_ID, 115, '@', 'sliBuy Auction ID (Code 128 barcode on the sliBuy label) or Home Depot store SKU (10 digits starting with 100, read off the return label).'],
  ['Photo', 84, null, 'sliBuy photo. Rebuild from the menu if photos go missing.'],
  ['Status', 100, null, 'Stocked · Listed · Sold · Destroyed · Scrapped. Pick from the dropdown to change it by hand — the change is logged and the app uses it right away.'],
  ['Location', 105, '@', 'Short name from the Locations tab.'],
  ['Sold Price', 95, MONEY, 'Sale amount (Sell), scrap amount (Scrapped) or $0 (Destroyed).'],
  ['Purchase Price', 110, MONEY, 'What you paid. sliBuy: the winning bid at Receive (editable in the app). Home Depot: left blank.'],
  ['MSRP', 90, MONEY, 'sliBuy: from the title or listing. Home Depot: the homedepot.com price at Receive.'],
  ['Net', 90, MONEY_NEG, 'Sold Price − Purchase Price (blank until the item is closed out).'],
  ['List Price', 90, MONEY, 'Asking price when Listed (optional).'],
  ['Title', 360, null, null],
  ['Condition', 120, null, 'sliBuy: from the auction. Home Depot: picked in the app at Receive.'],
  ['Received', 140, DATE_FMT, null],
  ['Received By', 100, null, null],
  ['Closed', 140, DATE_FMT, 'When it was Sold, Scrapped or Destroyed. Sales reports use this date.'],
  ['Last Action', 100, null, null],
  ['Updated', 140, DATE_FMT, null],
  ['Updated By', 100, null, null],
  ['Notes', 220, null, null],
  [COL_LINK, 80, null, 'Opens the item on sliBuy or homedepot.com.'],
  ['sliBuy Price', 95, MONEY, 'Last price seen on sliBuy (winning bid once the auction ended).'],
  ['Product ID', 90, '@', 'sliBuy product ID, or the Home Depot Internet #. Lets the app find the item again later.'],
  ['Image URL', 160, null, null],
  ['sliBuy Pickup', 140, null, 'sliBuy pickup location shown on the auction.'],
  ['Description', 300, null, 'Home Depot: model, UPC, description and highlights from homedepot.com.'],
  ['Source', 95, null, 'sliBuy or Home Depot.']
];
const LOC_COLS = [
  ['Short Name', 110, '@', 'Unique code shown in the app, e.g. A-01.'],
  ['Long Name', 220, null, null],
  ['Code 128', 130, '@', 'Code 128 value on the location label, e.g. LOC00001 (scanned in the app, or generated).'],
  ['Barcode', 210, null, 'Code 128 barcode recreated from the Code 128 column.'],
  ['Address', 260, null, null],
  ['Items Here', 90, '0', 'Stocked + Listed items at this location.'],
  ['Created', 140, DATE_FMT, null],
  ['Created By', 100, null, null],
  ['Updated', 140, DATE_FMT, null],
  ['Notes', 200, null, null]
];
const LOG_COLS = [
  ['Timestamp', 150, 'm/d/yy h:mm:ss AM/PM', null],
  ['User', 100, null, null],
  ['Action', 105, null, null],
  [COL_ID, 105, '@', null],
  ['Details', 320, null, null],
  ['From', 100, null, null],
  ['To', 100, null, null],
  ['Amount', 85, MONEY, null],
  ['Result', 70, null, null],
  ['IP', 120, null, null],
  ['City', 110, null, 'From the IP address (Vercel).'],
  ['Region', 70, null, null],
  ['Country', 70, null, null],
  ['Latitude', 95, '0.000000', 'Phone GPS at the time of the action (blank if location was not allowed).'],
  ['Longitude', 95, '0.000000', null],
  ['GPS ± m', 70, '0', 'GPS accuracy radius in meters.'],
  ['Map', 60, null, null],
  ['Device', 220, null, null],
  ['Source', 70, null, 'App = the web app, Sheet = a hand edit in this spreadsheet.']
];

/* ======================================== MENU ======================================== */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Intelegistics WMS')
    .addItem('1. Set up / repair tabs', 'setupTabs')
    .addItem('2. Show API secret (for Vercel)', 'showSecret')
    .addSeparator()
    .addItem('Rebuild photos, links & barcodes', 'rebuildFormulas')
    .addItem('Generate a new API secret', 'rotateSecret')
    .addToUi();
}

function setupTabs() {
  setup_();
  PropertiesService.getScriptProperties().setProperty('SCHEMA', SCHEMA_VERSION);
  secret_(); // make sure one exists
  SpreadsheetApp.getActive().toast('Inventory, Locations and Log are ready. Next: Deploy as a web app, then menu > 2. Show API secret.', 'Intelegistics WMS', 8);
}

function showSecret() {
  const ui = SpreadsheetApp.getUi();
  const html = HtmlService.createHtmlOutput(
    '<div style="font-family:Arial,sans-serif;font-size:13px;line-height:1.5">' +
    '<p>Put these in Vercel → Project → Settings → Environment Variables, then redeploy:</p>' +
    '<p><b>GAS_SECRET</b><br><input style="width:100%;font-family:monospace;padding:6px" readonly onclick="this.select()" value="' + secret_() + '"></p>' +
    '<p><b>GAS_URL</b><br>Deploy → Manage deployments → copy the <b>Web app</b> URL (ends in <code>/exec</code>).</p>' +
    '<p style="color:#666">Anyone with this secret and the URL can write to the sheet. Keep both only in Vercel. ' +
    'If it leaks: menu → Generate a new API secret, and update Vercel.</p></div>').setWidth(460).setHeight(300);
  ui.showModalDialog(html, 'API secret');
}

function rotateSecret() {
  const ui = SpreadsheetApp.getUi();
  if (ui.alert('Generate a new API secret?', 'The app stops working until you paste the new secret into Vercel (GAS_SECRET) and redeploy.', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  PropertiesService.getScriptProperties().setProperty('API_SECRET', newSecret_());
  showSecret();
}

/** Re-writes the Photo / Net / Link formulas on Inventory and the Barcode / Items Here formulas on Locations. */
function rebuildFormulas() {
  setup_();
  let origin = PropertiesService.getScriptProperties().getProperty('APP_ORIGIN') || '';
  const ui = SpreadsheetApp.getUi();
  const ans = ui.prompt('App address', 'Address of the WMS web app, used for barcode images' + (origin ? ' (currently ' + origin + ')' : '') +
    '.\nLeave blank to keep it.', ui.ButtonSet.OK_CANCEL);
  if (ans.getSelectedButton() !== ui.Button.OK) return;
  const typed = ans.getResponseText().trim().replace(/\/+$/, '');
  if (typed) { origin = /^https?:\/\//.test(typed) ? typed : 'https://' + typed; PropertiesService.getScriptProperties().setProperty('APP_ORIGIN', origin); }

  // Inventory: one write per formula column (fast even with thousands of rows)
  const inv = tab_(TAB.inv), n = Math.max(0, inv.getLastRow() - 1), h = hdr_(inv);
  if (n) {
    const vals = inv.getRange(2, 1, n, inv.getLastColumn()).getValues();
    const cols = { 'Photo': [], 'Net': [], [COL_LINK]: [] };
    vals.forEach((v, i) => {
      const it = itemFromValues_(h, v, i + 2), f = it.id ? itemFormulas_(inv, i + 2, it.id, it.image, it.productId) : {};
      Object.keys(cols).forEach(k => cols[k].push([f[k] || '']));
    });
    Object.keys(cols).forEach(k => { if (h[k]) inv.getRange(2, h[k], n, 1).setFormulas(cols[k]); });
  }
  const loc = tab_(TAB.loc), m = Math.max(0, loc.getLastRow() - 1), lh = hdr_(loc);
  if (m) {
    const vals = loc.getRange(2, 1, m, loc.getLastColumn()).getValues();
    const cols = { 'Barcode': [], 'Items Here': [] };
    vals.forEach((v, i) => {
      const l = locFromValues_(lh, v, i + 2), f = l.short ? locationFormulas_(loc, i + 2, l.code, origin) : {};
      Object.keys(cols).forEach(k => cols[k].push([f[k] || '']));
    });
    Object.keys(cols).forEach(k => { if (lh[k]) loc.getRange(2, lh[k], m, 1).setFormulas(cols[k]); });
  }
  SpreadsheetApp.getActive().toast('Rebuilt ' + n + ' inventory rows and ' + m + ' locations.', 'Intelegistics WMS', 6);
}

/* ======================================== WEB APP ======================================== */

function doGet() {
  return json_({ ok: true, service: 'Intelegistics WMS backend', time: new Date().toISOString() });
}

function doPost(e) {
  let req = {}, ctx = {};
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (x) { return json_({ ok: false, error: 'Bad request body.' }); }
  const secret = PropertiesService.getScriptProperties().getProperty('API_SECRET');
  if (!secret || req.secret !== secret) return json_({ ok: false, code: 401, error: 'Backend rejected the API secret. Check GAS_SECRET in Vercel.' });

  try {
    ctx = req.ctx || {};
    ctx.user = String(req.user || ctx.user || '').slice(0, 60);
    rememberOrigin_(ctx.origin);
    ensureTabs_();
    const fn = ACTIONS[req.action];
    if (!fn) throw new Error('Unknown action: ' + req.action);
    return json_({ ok: true, data: fn(req.data || {}, ctx) });
  } catch (err) {
    const msg = String((err && err.message) || err);
    try {
      const d = req.data || {};
      if (req.action !== 'log') log_(ctx, { action: label_(req.action), id: d.id || '', details: msg, result: 'Error' });
    } catch (ignore) { /* logging must never hide the real error */ }
    return json_({ ok: false, error: msg });
  }
}

const ACTIONS = {
  ping: () => ({ time: new Date().toISOString(), tabs: [TAB.inv, TAB.loc, TAB.log] }),
  summary: summary_,
  lookup: lookup_,
  receive: receive_,
  move: move_,
  moveMany: moveMany_,
  locationAddMany: locationAddMany_,
  locationDeleteMany: locationDeleteMany_,
  dispose: (d, ctx) => closeOut_(d, ctx, 'Destroyed', 'Dispose', 0),
  sell: (d, ctx) => closeOut_(d, ctx, 'Sold', 'Sell', amount_(d.amount, 'sale amount')),
  scrap: (d, ctx) => closeOut_(d, ctx, 'Scrapped', 'Scrap', amount_(d.amount, 'scrap amount')),
  list: list_,
  inventory: inventory_,
  locations: () => ({ locations: locations_() }),
  locationSave: locationSave_,
  locationDelete: locationDelete_,
  locationItems: locationItems_,
  nextCode: () => ({ code: nextCode_() }),
  sales: sales_,
  log: (d, ctx) => { log_(ctx, { action: String(d.action || 'Event').slice(0, 40), id: d.id || '', details: String(d.details || '').slice(0, 500), result: d.result || 'OK' }); return { logged: true }; }
};

function label_(action) {
  return ({ dispose: 'Dispose', sell: 'Sell', scrap: 'Scrap', list: 'List', receive: 'Receive', move: 'Move', lookup: 'Lookup',
    locationSave: 'Location Save', locationDelete: 'Location Delete', sales: 'Sales Report', inventory: 'Inventory', summary: 'Home', nextCode: 'Generate barcode' })[action] || String(action || '');
}

/* ======================================== ACTIONS ======================================== */

function lookup_(d, ctx) {
  const id = cleanId_(d.id), sh = tab_(TAB.inv);
  const r = findRow_(sh, id);
  const item = r ? readItem_(sh, r) : null;
  const history = history_(id, 15);
  if (!d.quiet) log_(ctx, { action: 'Lookup', id: id, details: item ? item.status + (item.location ? ' @ ' + item.location : '') : 'Not Added' });
  return { item: item, history: history };
}

function receive_(d, ctx) {
  return withLock_(() => {
    const id = cleanId_(d.id), sh = tab_(TAB.inv), now = new Date();
    const loc = d.location ? locationByShort_(d.location) : null;
    if (d.location && !loc) throw new Error('Location "' + d.location + '" doesn\'t exist. Add it under Admin › Locations.');
    const s = d.item || {};
    const price = numOrNull_(d.purchasePrice);
    let r = findRow_(sh, id);
    const before = r ? readItem_(sh, r) : null;

    const f = { 'Last Action': 'Receive', 'Updated': now, 'Updated By': ctx.user };
    Object.assign(f, productFields_(s, id));
    if (d.condition) f['Condition'] = text_(d.condition).slice(0, 60);
    if (loc) f['Location'] = loc.short;
    if (price !== null) f['Purchase Price'] = price;
    let details = text_(s.title || (before && before.title) || '').slice(0, 90);

    if (!before) {
      if (isHd_(id) && !d.condition) throw new Error('Pick a condition for this Home Depot item.');
      Object.assign(f, { [COL_ID]: id, 'Status': 'Stocked', 'Received': now, 'Received By': ctx.user });
      if (d.notes) f['Notes'] = note_('', d.notes, ctx.user, now);
      r = appendRow_(sh, f);
    } else {
      if (!ACTIVE.includes(before.status)) {
        f['Status'] = 'Stocked';
        if (CLOSED.includes(before.status)) {
          f['Closed'] = ''; f['Sold Price'] = '';
          details = 'Re-received (was ' + before.status + (before.soldPrice !== null ? ' ' + money_(before.soldPrice) : '') + ') · ' + details;
        }
      }
      if (!before.received) { f['Received'] = now; f['Received By'] = ctx.user; }
      if (d.notes) f['Notes'] = note_(before.notes, d.notes, ctx.user, now);
      updateRow_(sh, r, f);
    }
    updateRow_(sh, r, itemFormulas_(sh, r, id, s.image || (before && before.image), s.productId || (before && before.productId)));
    const item = readItem_(sh, r);
    log_(ctx, { action: 'Receive', id: id, details: details, from: before ? before.location : '', to: item.location, amount: item.purchasePrice });
    return { item: item, created: !before };
  });
}

function move_(d, ctx) {
  return withLock_(() => {
    const id = cleanId_(d.id), sh = tab_(TAB.inv), now = new Date();
    const to = locationByShort_(d.to);
    if (!to) throw new Error('Pick a destination location' + (d.to ? ' — "' + d.to + '" doesn\'t exist.' : '.'));
    const r = findRow_(sh, id);
    if (!r) throw new Error(id + ' isn\'t in inventory. Receive it first.');
    const before = readItem_(sh, r);
    if (CLOSED.includes(before.status) && !d.force) throw new Error(id + ' is ' + before.status + '. Confirm to move it anyway.');
    if (before.location && before.location.toLowerCase() === to.short.toLowerCase()) {
      return { item: before, unchanged: true };
    }
    updateRow_(sh, r, { 'Location': to.short, 'Last Action': 'Move', 'Updated': now, 'Updated By': ctx.user });
    const item = readItem_(sh, r);
    log_(ctx, { action: 'Move', id: id, details: text_(item.title).slice(0, 90), from: before.location || '(none)', to: to.short });
    return { item: item };
  });
}

/**
 * Move screen: moves several items to one location in one step. Reads the Inventory tab once, writes the four
 * changed columns once (over the span of rows involved) and adds all the Log rows at once.
 * Skips items that aren't on the tab, are Sold/Destroyed/Scrapped, or are already there.
 */
function moveMany_(d, ctx) {
  return withLock_(() => {
    const sh = tab_(TAB.inv), now = new Date();
    const to = locationByShort_(d.to);
    if (!to) throw new Error('Pick a destination location' + (d.to ? ' — "' + d.to + '" doesn\'t exist.' : '.'));
    const ids = [];
    (Array.isArray(d.ids) ? d.ids : []).forEach(v => { const id = cleanId_(v); if (id && ids.indexOf(id) < 0) ids.push(id); });
    if (!ids.length) throw new Error('Tick at least one item to move.');
    if (ids.length > 1000) throw new Error('Move up to 1,000 items at a time.');

    const byId = {};
    allItems_().forEach(it => { if (!byId[it.id]) byId[it.id] = it; });
    const moving = [], skipped = [];
    ids.forEach(id => {
      const it = byId[id];
      if (!it) skipped.push({ id: id, reason: 'not in inventory' });
      else if (CLOSED.includes(it.status)) skipped.push({ id: id, reason: it.status });
      else if (it.location.toLowerCase() === to.short.toLowerCase()) skipped.push({ id: id, reason: 'already at ' + to.short });
      else moving.push(it);
    });

    if (moving.length) {
      const hit = {};
      moving.forEach(it => { hit[it.row] = true; });
      const rows = moving.map(it => it.row), first = Math.min.apply(null, rows), n = Math.max.apply(null, rows) - first + 1;
      const set = { 'Location': to.short, 'Last Action': 'Move', 'Updated': now, 'Updated By': ctx.user || '' };
      Object.keys(set).forEach(name => {
        const rng = sh.getRange(first, col_(sh, name), n, 1);
        const vals = rng.getValues().map((v, i) => [hit[first + i] ? cell_(set[name]) : cell_(v[0])]);
        rng.setValues(vals);
      });
      logMany_(ctx, moving.map(it => ({ action: 'Move', id: it.id, details: text_(it.title).slice(0, 90), from: it.location || '(none)', to: to.short })));
    }
    return { to: to.short, moved: moving.map(it => ({ id: it.id, from: it.location })), skipped: skipped };
  });
}

function closeOut_(d, ctx, status, action, amount) {
  return withLock_(() => {
    const id = cleanId_(d.id), sh = tab_(TAB.inv), now = new Date();
    let r = findRow_(sh, id), created = false;
    if (!r) {
      if (!d.create) throw new Error(id + ' isn\'t in inventory. Receive it first.');
      const f = Object.assign({ [COL_ID]: id, 'Status': status }, productFields_(d.item || {}, id));
      f['Notes'] = note_('', 'Added at ' + action + ' (never received)', ctx.user, now);
      r = appendRow_(sh, f);
      updateRow_(sh, r, itemFormulas_(sh, r, id, (d.item || {}).image, (d.item || {}).productId));
      created = true;
    }
    const before = readItem_(sh, r);
    const f = { 'Status': status, 'Sold Price': amount, 'Closed': now, 'Last Action': action, 'Updated': now, 'Updated By': ctx.user };
    if (d.notes) f['Notes'] = note_(before.notes, (action === 'Dispose' ? 'Disposed: ' : '') + d.notes, ctx.user, now);
    updateRow_(sh, r, f);
    updateRow_(sh, r, itemFormulas_(sh, r, id, before.image, before.productId));
    const item = readItem_(sh, r);
    let details = text_(item.title).slice(0, 90);
    if (!created && CLOSED.includes(before.status)) details = 'Overwrote ' + before.status + (before.soldPrice !== null ? ' ' + money_(before.soldPrice) : '') + ' · ' + details;
    if (d.notes) details += ' · ' + text_(d.notes).slice(0, 120);
    log_(ctx, { action: action, id: id, details: details, from: created ? 'Not Added' : before.status, to: status, amount: amount });
    return { item: item, created: created };
  });
}

function list_(d, ctx) {
  return withLock_(() => {
    const id = cleanId_(d.id), sh = tab_(TAB.inv), now = new Date();
    let r = findRow_(sh, id), created = false;
    if (!r) {
      if (!d.create) throw new Error(id + ' isn\'t in inventory. Receive it first.');
      const f = Object.assign({ [COL_ID]: id, 'Status': 'Listed' }, productFields_(d.item || {}, id));
      f['Notes'] = note_('', 'Added at List (never received)', ctx.user, now);
      r = appendRow_(sh, f);
      updateRow_(sh, r, itemFormulas_(sh, r, id, (d.item || {}).image, (d.item || {}).productId));
      created = true;
    }
    const before = readItem_(sh, r);
    const listPrice = numOrNull_(d.listPrice);
    const f = { 'Status': 'Listed', 'Last Action': 'List', 'Updated': now, 'Updated By': ctx.user };
    if (listPrice !== null) f['List Price'] = listPrice;
    if (CLOSED.includes(before.status)) { f['Closed'] = ''; f['Sold Price'] = ''; }
    if (d.notes) f['Notes'] = note_(before.notes, d.notes, ctx.user, now);
    updateRow_(sh, r, f);
    const item = readItem_(sh, r);
    log_(ctx, { action: 'List', id: id, details: text_(item.title).slice(0, 90), from: created ? 'Not Added' : before.status, to: 'Listed', amount: listPrice === null ? '' : listPrice });
    return { item: item, created: created };
  });
}

/* ---------- Inventory list ---------- */

/** Rows of the Inventory tab for the app's Inventory screen. status: Stocked | Listed | Sold | Destroyed | Scrapped | All (default). */
function inventory_(d) {
  const items = allItems_(), counts = { All: items.length };
  STATUSES.forEach(s => counts[s] = 0);
  items.forEach(it => { if (counts[it.status] !== undefined) counts[it.status]++; });
  const want = STATUSES.includes(d.status) ? d.status : 'All';
  const list = (want === 'All' ? items : items.filter(it => it.status === want)).map(it => ({
    id: it.id, status: it.status, location: it.location, title: it.title, condition: it.condition, image: it.image,
    purchasePrice: it.purchasePrice, soldPrice: it.soldPrice, msrp: it.msrp, listPrice: it.listPrice,
    net: it.net !== null ? it.net : it.soldPrice !== null && it.purchasePrice !== null ? round_(it.soldPrice - it.purchasePrice) : null,
    received: it.received, receivedBy: it.receivedBy, closed: it.closed, updated: it.updated, updatedBy: it.updatedBy, source: it.source
  }));
  return { status: want, counts: counts, items: list };
}

/* ---------- Locations ---------- */

function locations_() {
  const sh = tab_(TAB.loc), out = [];
  const counts = activeCounts_();
  const last = sh.getLastRow();
  if (last < 2) return out;
  const h = hdr_(sh), vals = sh.getRange(2, 1, last - 1, sh.getLastColumn()).getValues();
  vals.forEach((v, i) => {
    const l = locFromValues_(h, v, i + 2);
    if (!l.short) return;
    l.count = counts[l.short.toLowerCase()] || 0;
    out.push(l);
  });
  out.sort((a, b) => a.short.localeCompare(b.short, undefined, { numeric: true, sensitivity: 'base' }));
  return out;
}

function locationSave_(d, ctx) {
  return withLock_(() => {
    const sh = tab_(TAB.loc), now = new Date();
    const short = String(d.short || '').trim().replace(/\s+/g, ' ');
    if (!short) throw new Error('Short name is required.');
    if (short.length > 24) throw new Error('Keep the short name to 24 characters or fewer.');
    const code = normCode_(d.code);
    if (code) {
      if (/[^\x20-\x7e]/.test(code)) throw new Error('Barcode values can only use plain letters, digits and symbols (Code 128).');
      if (code.length > 40) throw new Error('Keep the barcode value to 40 characters or fewer.');
      if (/^\d{5,12}$/.test(code)) throw new Error('A location barcode can\'t be a plain 5–12 digit number — that reads as an Auction ID or SKU. Use something like LOC00001.');
    }
    const all = locations_();
    const original = String(d.original || '').trim();
    const existing = original ? all.find(l => l.short.toLowerCase() === original.toLowerCase()) : null;
    if (original && !existing) throw new Error('Location "' + original + '" no longer exists.');
    const clash = all.find(l => l.short.toLowerCase() === short.toLowerCase() && l !== existing);
    if (clash) throw new Error('There is already a location called "' + clash.short + '".');
    if (code) {
      const dupe = all.find(l => l.code && codesMatch_(l.code, code) && l !== existing);
      if (dupe) throw new Error('Barcode ' + code + ' is already used by ' + dupe.short + '.');
    }
    const f = { 'Short Name': short, 'Long Name': text_(d.long || ''), 'Code 128': code, 'Address': text_(d.address || ''), 'Notes': text_(d.notes || ''), 'Updated': now };
    let r;
    if (existing) {
      r = existing.row;
      updateRow_(sh, r, f);
      if (existing.short !== short) renameInventoryLocation_(existing.short, short);
    } else {
      f['Created'] = now; f['Created By'] = ctx.user;
      r = appendRow_(sh, f, 48);
    }
    updateRow_(sh, r, locationFormulas_(sh, r, code, origin_()));
    const loc = readLocation_(sh, r);
    loc.count = activeCounts_()[loc.short.toLowerCase()] || 0;
    const changes = existing ? diff_(existing, loc, ['short', 'long', 'code', 'address']) : '';
    log_(ctx, { action: existing ? 'Location Edit' : 'Location Add', details: loc.short + (loc.long ? ' — ' + loc.long : '') + (changes ? ' · ' + changes : '') + (code ? ' · barcode ' + code : ' · no barcode yet'), to: loc.short, from: existing ? existing.short : '' });
    return { location: loc, locations: locations_() };
  });
}

/**
 * Admin › Locations › Bulk add: several locations at one address, written in one step.
 * d = { locations: [{ short, long, code }], address, notes, codes }. A location's own code is used as given; without
 * one, codes (default true) gives it the next free LOC number. Locations whose name already exists, repeats in the
 * list or is too long, or whose code is invalid or already used, are skipped and reported.
 */
function locationAddMany_(d, ctx) {
  return withLock_(() => {
    const sh = tab_(TAB.loc), now = new Date(), origin = origin_();
    const list = Array.isArray(d.locations) ? d.locations : [];
    if (!list.length) throw new Error('Add at least one location name.');
    if (list.length > 300) throw new Error('Add up to 300 locations at a time.');
    const existing = locations_(), taken = {}, added = {}, usedCodes = {};
    let next = 0;
    existing.forEach(l => {
      taken[l.short.toLowerCase()] = true;
      if (l.code) usedCodes[normCode_(l.code).toLowerCase()] = l.short;
      const m = /^LOC(\d+)$/i.exec(l.code); if (m) next = Math.max(next, Number(m[1]));
    });
    // Codes typed in the list are reserved first, so a generated LOC number never repeats one of them.
    list.forEach(x => { const c = normCode_(x && x.code); if (c && !usedCodes[c.toLowerCase()]) usedCodes[c.toLowerCase()] = null; });
    const nextFree = () => { let c; do { c = 'LOC' + String(++next).padStart(5, '0'); } while (usedCodes[c.toLowerCase()] !== undefined); usedCodes[c.toLowerCase()] = true; return c; };
    const codeProblem = c => {
      if (/[^\x20-\x7e]/.test(c)) return 'barcode can only use plain letters, digits and symbols';
      if (c.length > 40) return 'barcode longer than 40 characters';
      if (/^\d{5,12}$/.test(c)) return 'barcode is a plain 5–12 digit number (reads as an Auction ID)';
      return '';
    };
    const claimed = {};
    const address = text_(d.address || ''), notes = text_(d.notes || '');
    const adding = [], skipped = [];
    list.forEach(x => {
      const short = String((x && x.short) || '').trim().replace(/\s+/g, ' ');
      if (!short) return;
      const key = short.toLowerCase();
      const own = normCode_(x && x.code), ownKey = own.toLowerCase();
      if (short.length > 24) skipped.push({ short: short, reason: 'longer than 24 characters' });
      else if (added[key]) skipped.push({ short: short, reason: 'listed twice' });
      else if (taken[key]) skipped.push({ short: short, reason: 'already exists' });
      else if (own && codeProblem(own)) skipped.push({ short: short, reason: codeProblem(own) });
      else if (own && (claimed[ownKey] || usedCodes[ownKey])) skipped.push({ short: short, reason: 'barcode ' + own + ' is already used by ' + (claimed[ownKey] || usedCodes[ownKey]) });
      else {
        added[key] = true;
        if (own) claimed[ownKey] = short;
        adding.push({ short: short, long: text_((x && x.long) || ''), code: own || (d.codes === false ? '' : nextFree()) });
      }
    });
    if (adding.length) {
      const h = hdr_(sh), n = sh.getLastColumn(), first = sh.getLastRow() + 1, end = first + adding.length - 1;
      if (end > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), end - sh.getMaxRows() + 50);
      const cache = { h: h, ih: hdr_(tab_(TAB.inv)) };
      const rows = adding.map((a, i) => {
        const out = new Array(n).fill('');
        const f = { 'Short Name': a.short, 'Long Name': a.long, 'Code 128': a.code, 'Address': address, 'Notes': notes, 'Updated': now, 'Created': now, 'Created By': ctx.user || '' };
        Object.keys(f).forEach(k => { if (h[k]) out[h[k] - 1] = cell_(f[k], true); });
        const fx = locationFormulas_(sh, first + i, a.code, origin, cache);
        Object.keys(fx).forEach(k => { if (h[k]) out[h[k] - 1] = fx[k]; });
        return out;
      });
      sh.getRange(first, 1, rows.length, n).setValues(rows);
      sh.setRowHeights(first, rows.length, 48);
      logMany_(ctx, adding.map(a => ({ action: 'Location Add', to: a.short,
        details: a.short + (a.long ? ' — ' + a.long : '') + (a.code ? ' · barcode ' + a.code : ' · no barcode yet') + ' · bulk add' })));
    }
    const locations = locations_(), byKey = {};
    locations.forEach(l => { byKey[l.short.toLowerCase()] = l; });
    return { added: adding.map(a => byKey[a.short.toLowerCase()]).filter(Boolean), skipped: skipped, locations: locations };
  });
}

/**
 * Admin › Locations › Select › Delete: several locations at once. Locations that still have items in stock are
 * skipped. Rows are removed bottom-up in runs, with one Log row each.
 */
function locationDeleteMany_(d, ctx) {
  return withLock_(() => {
    const sh = tab_(TAB.loc);
    const wanted = {};
    (Array.isArray(d.shorts) ? d.shorts : []).forEach(v => { const k = String(v || '').trim().toLowerCase(); if (k) wanted[k] = true; });
    if (!Object.keys(wanted).length) throw new Error('Tick at least one location to delete.');
    const all = locations_(), gone = [], skipped = [], found = {};
    all.forEach(l => {
      const k = l.short.toLowerCase();
      if (!wanted[k]) return;
      found[k] = true;
      if (l.count > 0) skipped.push({ short: l.short, reason: l.count + ' item' + (l.count === 1 ? '' : 's') + ' still here' });
      else gone.push(l);
    });
    Object.keys(wanted).forEach(k => { if (!found[k]) skipped.push({ short: k, reason: 'not found' }); });
    const rows = gone.map(l => l.row).sort((a, b) => b - a);
    for (let i = 0; i < rows.length;) {
      let j = i;
      while (j + 1 < rows.length && rows[j + 1] === rows[j] - 1) j++;
      sh.deleteRows(rows[j], j - i + 1);
      i = j + 1;
    }
    logMany_(ctx, gone.map(l => ({ action: 'Location Delete', from: l.short,
      details: l.short + (l.long ? ' — ' + l.long : '') + (l.code ? ' · barcode ' + l.code : '') + ' · bulk delete' })));
    return { deleted: gone.map(l => l.short), skipped: skipped, locations: locations_() };
  });
}

function locationDelete_(d, ctx) {
  return withLock_(() => {
    const sh = tab_(TAB.loc), short = String(d.short || '').trim();
    const l = locations_().find(x => x.short.toLowerCase() === short.toLowerCase());
    if (!l) throw new Error('Location "' + short + '" not found.');
    if (l.count > 0) throw new Error(l.short + ' still has ' + l.count + ' item' + (l.count === 1 ? '' : 's') + '. Move them out first.');
    sh.deleteRow(l.row);
    log_(ctx, { action: 'Location Delete', details: l.short + (l.long ? ' — ' + l.long : '') + (l.code ? ' · barcode ' + l.code : ''), from: l.short });
    return { locations: locations_() };
  });
}

function locationItems_(d) {
  const short = String(d.short || '').trim().toLowerCase();
  return { items: allItems_().filter(it => ACTIVE.includes(it.status) && it.location.toLowerCase() === short)
    .sort((a, b) => String(b.updated).localeCompare(String(a.updated))) };
}

/** Next unused location barcode: LOC + 5-digit sequence (LOC00001, LOC00002 …), printed as Code 128. */
function nextCode_() {
  let max = 0;
  locations_().forEach(l => { const m = /^LOC(\d+)$/i.exec(l.code); if (m) max = Math.max(max, Number(m[1])); });
  return 'LOC' + String(max + 1).padStart(5, '0');
}

function renameInventoryLocation_(from, to) {
  const sh = tab_(TAB.inv), last = sh.getLastRow();
  if (last < 2) return;
  const c = col_(sh, 'Location'), rng = sh.getRange(2, c, last - 1, 1), vals = rng.getValues();
  let changed = false;
  vals.forEach(v => { if (String(v[0]).toLowerCase() === from.toLowerCase()) { v[0] = to; changed = true; } });
  if (changed) rng.setValues(vals);
}

/* ---------- Reports ---------- */

function summary_() {
  const items = allItems_();
  const counts = {}; STATUSES.forEach(s => counts[s] = 0);
  let stockCost = 0, stockMsrp = 0, unassigned = 0;
  items.forEach(it => {
    if (counts[it.status] !== undefined) counts[it.status]++;
    if (ACTIVE.includes(it.status)) {
      stockCost += it.purchasePrice || 0; stockMsrp += it.msrp || 0;
      if (!it.location) unassigned++;
    }
  });
  const week = windowStats_(items, 7).current;
  return { counts: counts, onHand: counts.Stocked + counts.Listed, stockCost: round_(stockCost), stockMsrp: round_(stockMsrp),
    unassigned: unassigned, week: week, recent: recentLog_(8), locations: Math.max(0, tab_(TAB.loc).getLastRow() - 1) };
}

/** Gross = Sold + Scrapped amounts closed in the window. Net = Gross − purchase cost of everything closed in the window (incl. Destroyed). */
function sales_(d) {
  const days = [7, 30, 90].includes(Number(d.days)) ? Number(d.days) : 30;
  const items = allItems_();
  const w = windowStats_(items, days);
  const recent = w.rows.sort((a, b) => b.closedMs - a.closedMs).slice(0, 40).map(it => ({
    id: it.id, title: it.title, status: it.status, soldPrice: it.soldPrice, purchasePrice: it.purchasePrice,
    net: it.soldPrice !== null ? round_((it.soldPrice || 0) - (it.purchasePrice || 0)) : null, closed: it.closed, image: it.image, closedBy: it.updatedBy }));
  return { days: days, from: w.fromKey, to: w.toKey, current: w.current, previous: w.previous, daily: w.daily, recent: recent };
}

function windowStats_(items, days) {
  const tz = tz_(), now = new Date();
  const toKey = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const keyAdd = (key, n) => Utilities.formatDate(new Date(Date.parse(key + 'T12:00:00Z') + n * 86400000), 'UTC', 'yyyy-MM-dd');
  const fromKey = keyAdd(toKey, -(days - 1)), prevFrom = keyAdd(fromKey, -days);
  const blank = () => ({ gross: 0, cogs: 0, net: 0, sold: 0, scrapped: 0, destroyed: 0, count: 0 });
  const cur = blank(), prev = blank(), daily = {}, rows = [];
  for (let i = 0; i < days; i++) daily[keyAdd(fromKey, i)] = { gross: 0, net: 0, count: 0 };
  items.forEach(it => {
    if (!CLOSED.includes(it.status) || !it.closed) return;
    const ms = Date.parse(it.closed);
    if (isNaN(ms)) return;
    const key = Utilities.formatDate(new Date(ms), tz, 'yyyy-MM-dd');
    const bucket = key >= fromKey && key <= toKey ? cur : key >= prevFrom && key < fromKey ? prev : null;
    if (!bucket) return;
    const sale = it.soldPrice || 0, cost = it.purchasePrice || 0;
    bucket.gross += sale; bucket.cogs += cost; bucket.count++;
    bucket[{ Sold: 'sold', Scrapped: 'scrapped', Destroyed: 'destroyed' }[it.status]]++;
    if (bucket === cur) {
      daily[key].gross += sale; daily[key].net += sale - cost; daily[key].count++;
      it.closedMs = ms; rows.push(it);
    }
  });
  [cur, prev].forEach(b => { b.gross = round_(b.gross); b.cogs = round_(b.cogs); b.net = round_(b.gross - b.cogs); });
  return { fromKey: fromKey, toKey: toKey, current: cur, previous: prev, rows: rows,
    daily: Object.keys(daily).map(k => ({ date: k, gross: round_(daily[k].gross), net: round_(daily[k].net), count: daily[k].count })) };
}

function recentLog_(n) {
  const sh = tab_(TAB.log), last = sh.getLastRow();
  if (last < 2) return [];
  const k = Math.min(n, last - 1), h = hdr_(sh);
  const vals = sh.getRange(last - k + 1, 1, k, sh.getLastColumn()).getValues();
  return vals.reverse().map(v => logFromValues_(h, v));
}

function history_(id, n) {
  const sh = tab_(TAB.log), last = sh.getLastRow();
  if (last < 2) return [];
  const h = hdr_(sh), c = col_(sh, COL_ID);
  const hits = sh.getRange(2, c, last - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findAll();
  return hits.slice(-n).reverse().map(rg => logFromValues_(h, sh.getRange(rg.getRow(), 1, 1, sh.getLastColumn()).getValues()[0]));
}

/* ======================================== LOG ======================================== */

function log_(ctx, e) {
  const sh = tab_(TAB.log);
  sh.appendRow(logRow_(sh, hdr_(sh), ctx, e));
}

/** Several Log rows in one write (bulk actions). */
function logMany_(ctx, list) {
  if (!list.length) return;
  const sh = tab_(TAB.log), h = hdr_(sh), rows = list.map(e => logRow_(sh, h, ctx, e));
  const start = sh.getLastRow() + 1, end = start + rows.length - 1;
  if (end > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), end - sh.getMaxRows() + 50);
  sh.getRange(start, 1, rows.length, rows[0].length).setValues(rows);
}

function logRow_(sh, h, ctx, e) {
  const row = new Array(sh.getLastColumn()).fill('');
  const put = (name, v, raw) => { if (h[name]) row[h[name] - 1] = v === undefined || v === null ? '' : raw ? v : cell_(v); };
  const lat = numOrNull_(ctx.lat), lng = numOrNull_(ctx.lng);
  put('Timestamp', new Date());
  put('User', ctx.user || '');
  put('Action', e.action || '');
  put(COL_ID, e.id ? String(e.id) : '');
  put('Details', text_(e.details || ''));
  put('From', text_(e.from || ''));
  put('To', text_(e.to || ''));
  put('Amount', e.amount === '' || e.amount === undefined || e.amount === null ? '' : Number(e.amount));
  put('Result', e.result || 'OK');
  put('IP', ctx.ip || '');
  put('City', text_(ctx.city || ''));
  put('Region', ctx.region || '');
  put('Country', ctx.country || '');
  put('Latitude', lat === null ? '' : lat);
  put('Longitude', lng === null ? '' : lng);
  put('GPS ± m', numOrNull_(ctx.acc) === null ? '' : Math.round(ctx.acc));
  put('Map', lat !== null && lng !== null ? '=HYPERLINK("https://maps.google.com/?q=' + lat + ',' + lng + '","Map")' : '', true);
  put('Device', text_(ctx.device || ''));
  put('Source', ctx.source || 'App');
  return row;
}

/* ======================================== SHEET HELPERS ======================================== */

const HDR_CACHE = {};

function ensureTabs_() {
  const ss = SpreadsheetApp.getActive(), props = PropertiesService.getScriptProperties();
  if (!ss.getSheetByName(TAB.inv) || !ss.getSheetByName(TAB.loc) || !ss.getSheetByName(TAB.log) || props.getProperty('SCHEMA') !== SCHEMA_VERSION) {
    withLock_(() => { setup_(); props.setProperty('SCHEMA', SCHEMA_VERSION); });
  }
}

/** Creates the three tabs (or adds any missing columns to existing ones) and formats them. Never deletes data. */
function setup_() {
  const ss = SpreadsheetApp.getActive();
  [[TAB.inv, INV_COLS, 64], [TAB.loc, LOC_COLS, 48], [TAB.log, LOG_COLS, 21]].forEach(spec => {
    const name = spec[0], cols = spec[1];
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name, [TAB.inv, TAB.loc, TAB.log].indexOf(name));
    const lastCol = Math.max(1, sh.getLastColumn());
    let have = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(v => String(v).trim());
    const ren = RENAMES[name] || {};
    Object.keys(ren).forEach(old => {
      const i = have.indexOf(old);
      if (i > -1 && have.indexOf(ren[old]) === -1) { sh.getRange(1, i + 1).setValue(ren[old]); have[i] = ren[old]; }
    });
    let next = have.filter(String).length ? lastCol + 1 : 1;
    cols.forEach(c => {
      if (have.indexOf(c[0]) > -1) return;
      if (next > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), next - sh.getMaxColumns());
      sh.getRange(1, next).setValue(c[0]);
      next++;
    });
    delete HDR_CACHE[name];
    const h = hdr_(sh), width = sh.getLastColumn(), rows = Math.max(1, sh.getMaxRows() - 1);
    sh.getRange(1, 1, 1, width).setFontWeight('bold').setBackground(NAVY).setFontColor('#ffffff').setVerticalAlignment('middle');
    sh.setRowHeight(1, 30);
    sh.setFrozenRows(1);
    cols.forEach(c => {
      const ci = h[c[0]];
      sh.setColumnWidth(ci, c[1]);
      if (c[2]) sh.getRange(2, ci, rows, 1).setNumberFormat(c[2]);
      if (c[3]) sh.getRange(1, ci).setNote(c[3]);
    });
    if (name !== TAB.log) sh.getRange(2, 1, rows, width).setVerticalAlignment('middle');
    if (name === TAB.inv) {
      sh.setFrozenColumns(1);
      sh.getRange(2, h['Status'], rows, 1).setDataValidation(SpreadsheetApp.newDataValidation()
        .requireValueInList(STATUSES, true).setAllowInvalid(false).build());
      sh.getRange(2, h['Photo'], rows, 1).setHorizontalAlignment('center');
      sh.getRange(2, h['Title'], rows, 1).setWrap(true);
      const area = sh.getRange(2, h['Status'], rows, 1);
      const colors = { Stocked: ['#dbeafe', '#1e40af'], Listed: ['#fef3c7', '#92400e'], Sold: ['#dcfce7', '#166534'], Destroyed: ['#e5e7eb', '#374151'], Scrapped: ['#ede9fe', '#5b21b6'] };
      sh.setConditionalFormatRules(STATUSES.map(s => SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(s)
        .setBackground(colors[s][0]).setFontColor(colors[s][1]).setBold(true).setRanges([area]).build()));
    }
    if (name === TAB.loc) sh.getRange(2, h['Barcode'], rows, 1).setHorizontalAlignment('center');
    if (name === TAB.log) sh.getRange(2, h['Details'], rows, 1).setWrap(false);
  });
  const def = ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 3) ss.deleteSheet(def);
}

function tab_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) { setup_(); return SpreadsheetApp.getActive().getSheetByName(name); }
  return sh;
}

function hdr_(sh) {
  const k = sh.getName();
  if (HDR_CACHE[k]) return HDR_CACHE[k];
  const m = {}, n = sh.getLastColumn();
  if (n > 0) sh.getRange(1, 1, 1, n).getValues()[0].forEach((v, i) => { const s = String(v).trim(); if (s && !m[s]) m[s] = i + 1; });
  const ren = RENAMES[k] || {};   // sheets set up with older header names
  Object.keys(ren).forEach(old => { if (!m[ren[old]] && m[old]) m[ren[old]] = m[old]; });
  HDR_CACHE[k] = m;
  return m;
}

function col_(sh, name) {
  const c = hdr_(sh)[name];
  if (!c) throw new Error('Column "' + name + '" is missing on ' + sh.getName() + '. Run Intelegistics WMS › Set up / repair tabs.');
  return c;
}

function letter_(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

function findRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const hit = sh.getRange(2, col_(sh, COL_ID), last - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findNext();
  return hit ? hit.getRow() : 0;
}

/** Writes only the named fields of one row; formulas in other cells are preserved. */
function updateRow_(sh, row, fields) {
  const keys = Object.keys(fields || {});
  if (!keys.length) return;
  const h = hdr_(sh), n = sh.getLastColumn(), rng = sh.getRange(row, 1, 1, n);
  const vals = rng.getValues()[0], forms = rng.getFormulas()[0];
  const out = vals.map((v, i) => forms[i] ? forms[i] : cell_(v));
  keys.forEach(k => { if (h[k]) out[h[k] - 1] = fields[k] === null || fields[k] === undefined ? '' : cell_(fields[k], true); });
  rng.setValues([out]);
}

function appendRow_(sh, fields, height) {
  const h = hdr_(sh), n = sh.getLastColumn(), out = new Array(n).fill('');
  Object.keys(fields).forEach(k => { if (h[k]) out[h[k] - 1] = cell_(fields[k], true); });
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
  sh.getRange(row, 1, 1, n).setValues([out]);
  sh.setRowHeight(row, height || 64);
  return row;
}

/** Text that starts with = + - @ is stored as text, not a formula (unless it is one of our own formulas). */
function cell_(v, ours) {
  if (typeof v !== 'string') return v;
  if (ours && /^=(IMAGE|HYPERLINK|IF|COUNTIFS)\(/.test(v)) return v;
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function itemFormulas_(sh, r, id, image, productId) {
  const h = hdr_(sh), f = {};
  if (h['Photo']) f['Photo'] = image ? '=IMAGE("' + String(image).replace(/"/g, '""') + '")' : '';
  if (h['Net'] && h['Sold Price'] && h['Purchase Price']) {
    const s = letter_(h['Sold Price']) + r, p = letter_(h['Purchase Price']) + r;
    f['Net'] = '=IF(OR(' + s + '="",' + p + '=""),"",' + s + '-' + p + ')';
  }
  if (h[COL_LINK]) {
    const pid = String(productId || '').replace(/\D/g, '');
    const url = isHd_(id) ? HD_SITE + (pid ? '/p/' + pid : '/s/' + id) : SLIBUY_SEARCH + id;
    f[COL_LINK] = '=HYPERLINK("' + url + '","Open")';
  }
  return f;
}

function locationFormulas_(sh, r, code, origin, cache) {
  const h = cache ? cache.h : hdr_(sh), ih = cache ? cache.ih : hdr_(tab_(TAB.inv)), f = {};
  if (h['Barcode']) f['Barcode'] = code && origin ? '=IMAGE("' + origin + '/api/barcode?code=' + encodeURIComponent(code).replace(/"/g, '%22') + '&format=png")' : '';
  if (h['Items Here'] && ih['Location'] && ih['Status']) {
    const L = 'Inventory!$' + letter_(ih['Location']) + ':$' + letter_(ih['Location']);
    const S = 'Inventory!$' + letter_(ih['Status']) + ':$' + letter_(ih['Status']);
    const me = '$' + letter_(h['Short Name']) + r;
    f['Items Here'] = '=COUNTIFS(' + L + ',' + me + ',' + S + ',"Stocked")+COUNTIFS(' + L + ',' + me + ',' + S + ',"Listed")';
  }
  return f;
}

/** Product details from sliBuy or Home Depot -> Inventory columns (both sources share the same columns). */
function productFields_(s, id) {
  const f = { 'Source': isHd_(id) ? 'Home Depot' : 'sliBuy' };
  if (!s) return f;
  if (s.title) f['Title'] = text_(s.title);
  if (s.condition) f['Condition'] = text_(s.condition);
  if (numOrNull_(s.msrp) !== null) f['MSRP'] = Number(s.msrp);
  if (numOrNull_(s.price) !== null) f['sliBuy Price'] = Number(s.price);
  if (s.productId) f['Product ID'] = String(s.productId).replace(/\D/g, '');
  if (s.image) f['Image URL'] = String(s.image);
  if (s.location || s.pickup) f['sliBuy Pickup'] = text_(s.location || s.pickup);
  if (s.description) f['Description'] = String(s.description).replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 3000);
  return f;
}

/* ---------- reading rows ---------- */

function readItem_(sh, row) {
  const h = hdr_(sh), v = sh.getRange(row, 1, 1, sh.getLastColumn()).getValues()[0];
  return itemFromValues_(h, v, row);
}

function itemFromValues_(h, v, row) {
  const g = n => (h[n] ? v[h[n] - 1] : '');
  return {
    row: row, id: String(g(COL_ID)).replace(/\.0+$/, '').trim(), status: String(g('Status') || '').trim(),
    location: String(g('Location') || '').trim(), soldPrice: numOrNull_(g('Sold Price')), purchasePrice: numOrNull_(g('Purchase Price')),
    msrp: numOrNull_(g('MSRP')), net: numOrNull_(g('Net')), listPrice: numOrNull_(g('List Price')), title: String(g('Title') || ''),
    condition: String(g('Condition') || ''), received: iso_(g('Received')), receivedBy: String(g('Received By') || ''),
    closed: iso_(g('Closed')), lastAction: String(g('Last Action') || ''), updated: iso_(g('Updated')), updatedBy: String(g('Updated By') || ''),
    notes: String(g('Notes') || ''), slibuyPrice: numOrNull_(g('sliBuy Price')), productId: String(g('Product ID') || ''),
    image: String(g('Image URL') || ''), pickup: String(g('sliBuy Pickup') || ''),
    description: String(g('Description') || ''), source: String(g('Source') || '') || (isHd_(String(g(COL_ID))) ? 'Home Depot' : 'sliBuy')
  };
}

function allItems_() {
  const sh = tab_(TAB.inv), last = sh.getLastRow();
  if (last < 2) return [];
  const h = hdr_(sh);
  return sh.getRange(2, 1, last - 1, sh.getLastColumn()).getValues()
    .map((v, i) => itemFromValues_(h, v, i + 2)).filter(it => it.id);
}

function activeCounts_() {
  const c = {};
  allItems_().forEach(it => { if (ACTIVE.includes(it.status) && it.location) { const k = it.location.toLowerCase(); c[k] = (c[k] || 0) + 1; } });
  return c;
}

function readLocation_(sh, row) {
  return locFromValues_(hdr_(sh), sh.getRange(row, 1, 1, sh.getLastColumn()).getValues()[0], row);
}

function locFromValues_(h, v, row) {
  const g = n => (h[n] ? v[h[n] - 1] : '');
  return { row: row, short: String(g('Short Name') || '').trim(), long: String(g('Long Name') || ''), code: String(g('Code 128') || '').trim(),
    address: String(g('Address') || ''), notes: String(g('Notes') || ''), created: iso_(g('Created')), createdBy: String(g('Created By') || '') };
}

function locationByShort_(short) {
  const s = String(short || '').trim().toLowerCase();
  if (!s) return null;
  return locations_().find(l => l.short.toLowerCase() === s) || null;
}

function logFromValues_(h, v) {
  const g = n => (h[n] ? v[h[n] - 1] : '');
  return { at: iso_(g('Timestamp')), user: String(g('User') || ''), action: String(g('Action') || ''), id: String(g(COL_ID) || ''),
    details: String(g('Details') || ''), from: String(g('From') || ''), to: String(g('To') || ''), amount: numOrNull_(g('Amount')),
    result: String(g('Result') || ''), source: String(g('Source') || '') };
}

/* ======================================== SMALL HELPERS ======================================== */

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function cleanId_(v) {
  const id = String(v === undefined || v === null ? '' : v).replace(/\.0+$/, '').replace(/\D/g, '');
  if (!id || id.length > 12) throw new Error('Enter a numeric Auction ID or Home Depot SKU.');
  return id;
}

function amount_(v, what) {
  const n = numOrNull_(v);
  if (n === null || n < 0) throw new Error('Enter the ' + what + ' (0 or more).');
  return round_(n);
}

function numOrNull_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return isNaN(n) ? null : n;
}

function round_(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function money_(n) { return '$' + round_(n).toFixed(2); }
function iso_(v) { return v instanceof Date && !isNaN(v) ? v.toISOString() : (v ? String(v) : ''); }
function text_(v) { return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 1000); }
function tz_() { return SpreadsheetApp.getActive().getSpreadsheetTimeZone() || Session.getScriptTimeZone() || 'America/Chicago'; }

function note_(existing, add, user, now) {
  const stamp = Utilities.formatDate(now, tz_(), 'M/d') + ' ' + (user || '') + ': ' + text_(add);
  return existing ? String(existing) + ' | ' + stamp : stamp;
}

function diff_(a, b, keys) {
  return keys.filter(k => String(a[k] || '') !== String(b[k] || '')).map(k => k + ': ' + (a[k] || '—') + ' → ' + (b[k] || '—')).join(', ');
}

/** Barcode text as stored: control characters removed, trimmed. */
function normCode_(v) {
  return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64);
}
function codesMatch_(a, b) { return normCode_(a).toLowerCase() === normCode_(b).toLowerCase(); }

function secret_() {
  const p = PropertiesService.getScriptProperties();
  let s = p.getProperty('API_SECRET');
  if (!s) { s = newSecret_(); p.setProperty('API_SECRET', s); }
  return s;
}
function newSecret_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }

function origin_() { return PropertiesService.getScriptProperties().getProperty('APP_ORIGIN') || ''; }
function rememberOrigin_(o) {
  if (!o || !/^https:\/\/[^\s/]+$/.test(o) || /localhost|127\.0\.0\.1/.test(o)) return;
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty('APP_ORIGIN') !== o) p.setProperty('APP_ORIGIN', o);
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ======================================== HAND EDITS ======================================== */

/**
 * Simple trigger: a hand edit of Status, Location or a price on the Inventory tab is logged
 * (Source = Sheet) and stamps Updated / Closed. Picking "Listed" in the dropdown simply overwrites the status.
 */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const sh = e.range.getSheet();
    if (sh.getName() !== TAB.inv || e.range.getLastRow() < 2) return;
    const h = hdr_(sh), watched = ['Status', 'Location', 'Sold Price', 'Purchase Price', 'List Price'];
    const c0 = e.range.getColumn(), c1 = e.range.getLastColumn();
    const touched = watched.filter(n => h[n] && h[n] >= c0 && h[n] <= c1);
    if (!touched.length) return;
    let who = '';
    try { who = (e.user && e.user.getEmail && e.user.getEmail()) || Session.getActiveUser().getEmail(); } catch (x) { /* consumer accounts may hide it */ }
    who = who || 'Sheet user';
    const now = new Date(), r0 = Math.max(2, e.range.getRow()), r1 = Math.min(e.range.getLastRow(), r0 + 199);
    const single = r0 === r1 && c0 === c1;
    for (let r = r0; r <= r1; r++) {
      const it = readItem_(sh, r);
      if (!it.id) continue;
      const f = { 'Updated': now, 'Updated By': who, 'Last Action': 'Sheet edit' };
      if (touched.includes('Status')) {
        if (CLOSED.includes(it.status) && !it.closed) f['Closed'] = now;
        if (!CLOSED.includes(it.status) && it.closed) f['Closed'] = '';
        if (it.status === 'Destroyed' && it.soldPrice === null) f['Sold Price'] = 0;
      }
      updateRow_(sh, r, f);
      log_({ user: who, source: 'Sheet', device: 'Google Sheets' }, {
        action: touched.includes('Status') ? 'Status (sheet)' : 'Sheet Edit', id: it.id,
        details: touched.join(', ') + ' changed by hand' + (touched.includes('Status') ? ' → ' + (it.status || '(blank)') : ''),
        from: single && e.oldValue !== undefined ? String(e.oldValue) : '',
        to: single ? String(e.value !== undefined ? e.value : e.range.getDisplayValue()) : ''
      });
    }
  } catch (err) { console.error(err); }
}
