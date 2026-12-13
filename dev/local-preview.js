/**
 * LOCAL PREVIEW — run the whole app on your computer without touching the real Google Sheet.
 *   npm run preview      then open http://localhost:3000   (log in as  alex / pass-alex  or  Larry / pass-larry)
 * Serves public/, runs the real api/*.js handlers, runs the real apps-script/Code.gs against an in-memory
 * sheet (behind a 302 redirect, like Apps Script), and answers sliBuy lookups with made-up demo items.
 * Data resets every time you restart it. Not used by Vercel.
 */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
Object.assign(process.env, {
  WMS_USER_1: 'alex', WMS_PASS_1: 'pass-alex', WMS_USER_2: 'Larry', WMS_PASS_2: 'pass-larry',
  SESSION_SECRET: 'test-secret-0123456789abcdef0123456789', GAS_URL: `http://127.0.0.1:${PORT}/__gas/exec`
});
const { loadGas } = require('./gas-shim');
const gas = loadGas(path.join(ROOT, 'apps-script/Code.gs'));
gas.ctx.setup_();
gas.svc.props.API_SECRET = 'gas-secret-xyz';
process.env.GAS_SECRET = 'gas-secret-xyz';
global.__gas = gas;

/* ---------- fake sliBuy ---------- */
const realFetch = global.fetch;
const CATALOG = {
  6038421: ['Dyson V8 Absolute Cordless Stick Vacuum - $499.99 MSRP', 'Factory Sealed', 112.5, 'sold', 1],
  6038422: ['KitchenAid Artisan 5qt Stand Mixer, Empire Red $449.99 MSRP', 'Appears New', 86, 'live', 2],
  6038430: ['DeWalt 20V MAX Cordless Drill Combo Kit $219.00 MSRP', 'Factory Sealed', 61.25, 'sold', 3],
  6038431: ['Sony WH-1000XM5 Noise Canceling Headphones $399.99 MSRP', 'Factory Sealed', 148, 'sold', 4],
  6038432: ['Ninja Air Fryer Max XL 5.5qt $129.99 MSRP', 'Appears New', 22, 'sold', 5],
  6038433: ['Samsung 32" Smart Monitor M7 $399.99 MSRP', 'Damaged Box', 71, 'sold', 6]
};
function item(id) {
  if (CATALOG[id]) return CATALOG[id];
  if (/9$/.test(id)) return null;
  return [`Mystery Lot #${id} Assorted Home Goods $${(Number(id) % 300) + 40}.00 MSRP`, 'Used', (Number(id) % 50) + 5, /7$/.test(id) ? 'live' : 'sold', (Number(id) % 6) + 1];
}
const siteDate = d => d.toString().replace(/ \(.*\)$/, '') + ' (Central Time)';
function card(id) {
  const it = item(id); if (!it) return '';
  const pid = String(4000000 + Number(id) % 100000), live = it[3] === 'live';
  const end = new Date(Date.now() + (live ? 1 : -1) * 2 * 86400000);
  return `<div class="rmwatch_${pid} card"><strong>Auction Id:</strong> ${id}<h3 id="ptitle_${pid}" class="t">${it[0]}</h3>
    <span class="pro_condition">${it[1]}</span><input type="hidden" id="tim${pid}" value="${siteDate(end)}">
    <span class="ftnbld bpsstext_${pid}">${live ? 'Current Bid' : 'Winning Bid'}:</span><span class="x masprice${pid} y">$${it[2].toFixed(2)}</span>
    <strong>Location:</strong><br>Dallas, TX<br><img class="magnifypopnew" src="x" onerror="onThumbnailError(this, 'http://localhost:${PORT}/icons/icon-192.png')"></div>`;
}
function detail(pid, id) {
  const it = item(id); if (!it) return '';
  const live = it[3] === 'live', end = new Date(Date.now() + (live ? 1 : -1) * 2 * 86400000);
  return `<div class="fb_title x"><span>${it[0]}</span></div><span class="cbidyn">${it[2].toFixed(2)}</span><span class="bpsstext_${pid}">${live ? 'Current Bid' : 'Winning Bid'}:</span>
    <a href="#">${(Number(id) % 7) + 1} Bids</a><script>targetDateq['${pid}'] = new Date('${siteDate(end)}'); setIntreval('${pid}','${live ? 'open' : 'closed'}')</script>
    <input type="hidden" id="fb_avatar" value="http://localhost:${PORT}/icons/icon-192.png">`;
}
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('homedepot.com')) {   // made-up Home Depot items for any 100… SKU
    await new Promise(r => setTimeout(r, 300));
    let m;
    if ((m = /\/s\/(\d+)/.exec(u))) return new Response('', { status: 302, headers: { location: `/p/Demo-Item-${m[1]}/3${m[1].slice(2)}` } });
    if (/graphql/.test(u)) {
      const id = JSON.parse(opts.body).variables.itemId;
      return new Response(JSON.stringify({ data: { product: { itemId: id, identifiers: { brandName: 'Husky', productLabel: `Demo Steel Wall Shelf ${id}`, itemId: id, modelNumber: 'DEMO-1', canonicalUrl: '/p/Demo/' + id },
        pricing: { value: 64.99 }, media: { images: [{ url: `http://localhost:${PORT}/icons/icon-512.png?s=<SIZE>`, sizes: ['1000'] }] },
        details: { description: 'Demo product from the local preview.', highlights: ['Powder-coated steel', 'Holds 75 lbs.'] }, availabilityType: { buyable: true } } } }), { status: 200 });
    }
    return new Response('', { status: 404 });
  }
  if (u.includes('slibuy.com')) {
    await new Promise(r => setTimeout(r, 250));
    if (u.includes('/searchprojects')) {
      const body = new URLSearchParams(opts.body);
      const id = body.get('searchbar') || body.get('auctionid');
      return new Response(JSON.stringify({ html: card(id) }), { status: 200 });
    }
    const m = /getprodetails\/(\d+)\/(\d+)/.exec(u);
    if (m) return new Response(JSON.stringify({ html: detail(m[1], m[2]) }), { status: 200 });
    return new Response('nope', { status: 404 });
  }
  return realFetch(url, opts);
};

/* ---------- server ---------- */
const handlers = { auth: require(ROOT + '/api/auth.js'), wms: require(ROOT + '/api/wms.js'), barcode: require(ROOT + '/api/barcode.js') };
const results = new Map();
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.json': 'application/json' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  req.headers['x-forwarded-for'] = '203.0.113.7';
  req.headers['x-vercel-ip-city'] = 'Frisco';
  req.headers['x-vercel-ip-country-region'] = 'TX';
  req.headers['x-vercel-ip-country'] = 'US';
  try {
    if (url.pathname === '/__gas/exec' && req.method === 'POST') {
      let body = ''; for await (const c of req) body += c;
      const out = gas.ctx.doPost({ postData: { contents: body } }).getContent();
      const key = crypto.randomUUID(); results.set(key, out);
      res.writeHead(302, { Location: `http://127.0.0.1:${PORT}/__gas/echo?k=${key}` }); return res.end();
    }
    if (url.pathname === '/__gas/echo') { const out = results.get(url.searchParams.get('k')); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(out); }
    if (url.pathname === '/__sheet') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(gas.svc.sheets.map(s => ({ name: s.getName(), rows: s.rows.map(r => (r || []).map(x => x ? (x.f || x.v) : '')) })))); }
    const m = /^\/api\/(\w+)$/.exec(url.pathname);
    if (m && handlers[m[1]]) return await handlers[m[1]](req, res);
    let file = path.join(ROOT, 'public', decodeURIComponent(url.pathname));
    if (url.pathname === '/' || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'public/index.html');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(file));
  } catch (e) { console.error(e); res.writeHead(500); res.end(String(e)); }
}).listen(PORT, () => console.log(`Intelegistics WMS local preview: http://localhost:${PORT}  (alex / pass-alex)   sheet as JSON: /__sheet`));

/* ---------- optional demo data ---------- */
if (process.env.SEED !== '0') {
  const g = gas.ctx, post = (action, data, user = 'alex') => {
    const r = JSON.parse(g.doPost({ postData: { contents: JSON.stringify({ secret: 'gas-secret-xyz', action, data, user, ctx: { ip: '203.0.113.7', city: 'Frisco', region: 'TX', country: 'US', lat: 33.1507, lng: -96.8236, acc: 11, device: 'iPhone iOS 18.2 · Safari · Home Screen app' } }) } }).getContent());
    if (!r.ok) console.error(action, data.id || '', r.error); return r.data;
  };
  post('locationSave', { short: 'A-01', long: 'Aisle A · Shelf 1', code: 'LOC00001', address: '8501 Wade Blvd, Frisco TX 75034' });
  post('locationSave', { short: 'A-02', long: 'Aisle A · Shelf 2', code: 'LOC00002', address: '8501 Wade Blvd, Frisco TX 75034' });
  post('locationSave', { short: 'B-01', long: 'Aisle B · Floor pallets', code: 'LOC00003', address: '8501 Wade Blvd, Frisco TX 75034' });
  post('locationSave', { short: 'CAGE', long: 'High-value cage', code: '', address: '8501 Wade Blvd, Frisco TX 75034' }, 'Larry');
  const inv = g.tab_('Inventory');
  const ids = [];
  for (let i = 0; i < 26; i++) {
    const id = String(6037100 + i * 3);
    const s = { title: ['Keurig K-Elite Coffee Maker $189.99 MSRP', 'Shark Navigator Upright Vacuum $199.99 MSRP', 'Ring Video Doorbell 4 $219.99 MSRP', 'Instant Pot Duo 8qt $129.99 MSRP', 'Bose SoundLink Flex Speaker $149.00 MSRP', 'Milwaukee M18 Impact Driver $179.00 MSRP'][i % 6],
      condition: ['Factory Sealed', 'Appears New', 'Used'][i % 3], msrp: [189.99, 199.99, 219.99, 129.99, 149, 179][i % 6], price: 20 + (i * 7) % 60, image: `http://localhost:${PORT}/icons/icon-192.png`, productId: String(4100000 + i) };
    post('receive', { id, location: ['A-01', 'A-02', 'B-01', ''][i % 4], purchasePrice: s.price, item: s }, i % 3 ? 'alex' : 'Larry');
    ids.push(id);
  }
  ids.forEach((id, i) => {
    if (i % 5 === 4) return;                    // stays stocked
    const daysAgo = (i * 7) % 40;
    if (i % 9 === 0) post('dispose', { id, notes: 'Broken in transit' });
    else if (i % 7 === 0) post('scrap', { id, amount: 8 + i });
    else if (i % 4 === 1) post('list', { id, listPrice: 90 + i * 3 });
    else post('sell', { id, amount: 60 + (i * 13) % 140 });
    const r = g.findRow_(inv, id), it = g.readItem_(inv, r);
    if (it.closed) g.updateRow_(inv, r, { 'Closed': new Date(Date.now() - daysAgo * 86400000 - 3600000 * (i % 5)) });
  });
  console.log('seeded', ids.length, 'items');
}
