/**
 * Home Depot lookup by store SKU (the 10-digit 100… number on Home Depot return labels), from the Vercel function.
 * It asks the same questions homedepot.com's own pages ask:
 *   A. search API   POST apionline.homedepot.com/federation-gateway/graphql?opname=searchModel  { keyword: <sku> }
 *                   -> the item with that store SKU: Internet #, title, price, photo, model, UPC
 *   B. search page  GET  www.homedepot.com/s/<sku>?NCNI-5  -> 302 to /p/<slug>/<Internet #>
 *   then the product query (opname=productClientOnlyProduct) for description, highlights, all photos and rating,
 *   or the product page's schema.org Product block if that query isn't answered.
 *
 * Home Depot runs Akamai bot protection and may refuse requests from cloud servers. When it does, the lookup says
 * so ({ ok:false, blocked:true }) and the app lets you receive the item by SKU and type the title and MSRP yourself.
 * Prices are store-specific: HD_STORE_ID / HD_ZIP (default store 6505, ZIP 75165 from the HAR).
 *
 * lookup(sku, { itemId }) -> { ok, found, status, source, sku, itemId, title, brand, model, upc, price, image, images[],
 *                              description, highlights[], url, rating, reviews, buyable, discontinued, via[],
 *                              trace[] (every request: step, HTTP status, redirect, page title, start of reply) }
 */
const crypto = require('crypto');
const { PRODUCT_QUERY } = require('./homedepot-query');

const SITE = 'https://www.homedepot.com';
const GQL = op => `https://apionline.homedepot.com/federation-gateway/graphql?opname=${op}`;
const STORE = () => process.env.HD_STORE_ID || '6505';
const ZIP = () => process.env.HD_ZIP || '75165';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BROWSER = {
  'User-Agent': UA,
  'Accept-Language': 'en-US,en;q=0.9',
  'sec-ch-ua': '"Chromium";v="131", "Not_A Brand";v="24", "Google Chrome";v="131"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"'
};
const isSku = s => /^100\d{7}$/.test(String(s || ''));

/* Search query as homedepot.com's search page sends it (trimmed to the fields used here). */
const SEARCH_QUERY = 'query searchModel($storeId:String,$startIndex:Int,$pageSize:Int,$orderBy:ProductSort,$filter:ProductFilter,' +
  '$isBrandPricingPolicyCompliant:Boolean,$keyword:String,$navParam:String,$storefilter:StoreFilter=ALL,$channel:Channel=DESKTOP,' +
  '$additionalSearchParams:AdditionalParams){searchModel(keyword:$keyword,navParam:$navParam,storefilter:$storefilter,' +
  'isBrandPricingPolicyCompliant:$isBrandPricingPolicyCompliant,storeId:$storeId,channel:$channel,additionalSearchParams:$additionalSearchParams)' +
  '{searchReport{totalProducts}products(startIndex:$startIndex,pageSize:$pageSize,orderBy:$orderBy,filter:$filter){itemId ' +
  'identifiers{brandName modelNumber canonicalUrl productLabel storeSkuNumber itemId upc}' +
  'pricing(storeId:$storeId,isBrandPricingPolicyCompliant:$isBrandPricingPolicyCompliant){value original}' +
  'availabilityType{type discontinued buyable status}media{images{url type}}}}}';

class Blocked extends Error { constructor(msg) { super(msg); this.blocked = true; } }

const BLOCK_RX = /Access Denied|px-captcha|_pxCaptcha|Please verify you are a human|Reference #\d|sec-if-cpt|bm-verify|challenge-platform|Pardon Our Interruption|errors\.edgesuite\.net/i;
const looksBlocked = (status, body) => status === 403 || status === 429 || BLOCK_RX.test(body || '') ||
  (status === 200 && (body || '').length < 20000 && /_abck|bm_sz|ak_bmsc|akam\/\d/i.test(body || '') && !/application\/ld\+json/i.test(body || ''));

/* ------------------------------------------------------------------ requests ------------------------------------------------------------------ */

async function send(url, { method = 'GET', headers = {}, body, timeout = 12000 } = {}) {
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, { method, headers, body, redirect: 'manual', signal: ctrl.signal });
    const h = new Map(); r.headers.forEach((v, k) => h.set(k.toLowerCase(), v));
    const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean);
    const text = await r.text();
    return { status: r.status, text, cookies, header: n => h.get(n.toLowerCase()) || '' };
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'Home Depot took too long to answer' : 'Couldn’t reach Home Depot: ' + e.message);
  } finally { clearTimeout(t); }
}

/* A tiny cookie jar, so cookies Home Depot sets on one request go back on the next (as a browser would). */
function keepCookies(r, jar) { for (const c of r.cookies || []) { const m = /^\s*([^=;\s]+)=([^;]*)/.exec(c); if (m) jar.set(m[1], m[2]); } }
const cookieHeader = jar => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
const withCookies = (h, jar) => (jar && jar.size ? { ...h, Cookie: cookieHeader(jar) } : h);
const titleOf = html => ((/<title[^>]*>([^<]{0,140})/i.exec(html || '') || [])[1] || '').trim();
const snip = (s, n) => String(s || '').slice(0, n).replace(/\s+/g, ' ');

function apiHeaders(experience, currentUrl, jar) {
  return withCookies({
    ...BROWSER, Accept: '*/*', 'Content-Type': 'application/json', Origin: SITE, Referer: SITE + '/',
    'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'same-site',
    'x-experience-name': experience, 'x-current-url': currentUrl, 'x-debug': 'false', 'x-hd-dc': 'origin',
    'x-api-cookies': JSON.stringify({ 'x-user-id': crypto.randomUUID() })
  }, jar);
}
const pageHeaders = (jar, hop) => withCookies({
  ...BROWSER, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': hop ? 'same-origin' : 'none', 'sec-fetch-user': '?1',
  'upgrade-insecure-requests': '1', ...(hop ? { Referer: SITE + '/' } : {})
}, jar);

/** Read a GraphQL reply, or say why it isn't one. */
function apiJson(r, what) {
  if (r.status === 206) throw new Blocked(`Home Depot refused the ${what} (HTTP 206).`);
  if (looksBlocked(r.status, r.text)) throw new Blocked(`Home Depot blocked the ${what} (HTTP ${r.status}).`);
  try { return JSON.parse(r.text); } catch { throw new Error(`Home Depot ${what} answered HTTP ${r.status} without data.`); }
}

/* ------------------------------------------------------------------ questions ------------------------------------------------------------------ */

/** A. The search API: finds the item whose store SKU matches. */
async function searchApi(sku, trace, jar) {
  const body = JSON.stringify({
    operationName: 'searchModel',
    variables: { keyword: sku, storeId: STORE(), startIndex: 0, pageSize: 24, storefilter: 'ALL', channel: 'DESKTOP', isBrandPricingPolicyCompliant: false },
    query: SEARCH_QUERY
  });
  const r = await send(GQL('searchModel'), { method: 'POST', body, headers: apiHeaders('general-merchandise', `/s/${sku}?NCNI-5`, jar) });
  keepCookies(r, jar);
  const step = { step: 'search api', status: r.status, bytes: r.text.length, akamai: !!r.header('akamai-grn'), snippet: snip(r.text, 240) };
  trace.push(step);
  const j = apiJson(r, 'search API');
  const sm = j && j.data && j.data.searchModel;
  if (!sm) throw new Error('Home Depot search API: ' + ((j && j.errors && j.errors[0] && j.errors[0].message) || 'no search results in the reply'));
  const list = sm.products || [];
  const skuOf = p => String(((p && p.identifiers) || {}).storeSkuNumber || '');
  const match = list.find(p => skuOf(p) === sku) || (list.length === 1 && !skuOf(list[0]) ? list[0] : null);
  step.note = `${list.length} result${list.length === 1 ? '' : 's'}${match ? ', SKU matched' : ', none with this SKU'}`;
  delete step.snippet;
  return match ? { product: fromGraphql(match, match.itemId) } : { none: true };
}

/** B. The search page: /s/<sku> redirects to the product page, whose URL ends in the Internet #. */
async function searchPage(sku, trace, jar) {
  let url = `${SITE}/s/${sku}?NCNI-5`;
  for (let hop = 0; hop < 6; hop++) {
    const r = await send(url, { headers: pageHeaders(jar, hop) });
    keepCookies(r, jar);
    const loc = r.header('location');
    const step = { step: 'search page', url: url.replace(SITE, ''), status: r.status, location: loc.replace(SITE, ''), akamai: !!r.header('akamai-grn') };
    trace.push(step);
    if (r.status >= 300 && r.status < 400 && loc) {
      const next = new URL(loc, url).toString();
      const id = itemIdFromUrl(next);
      if (id) return { itemId: id, path: new URL(next).pathname };
      if (!/homedepot\.com$/i.test(new URL(next).hostname)) { step.note = 'redirected off homedepot.com'; return {}; }
      url = next;
      continue;
    }
    const html = r.text;
    Object.assign(step, { bytes: html.length, title: titleOf(html), snippet: snip(html, 400) });
    if (looksBlocked(r.status, html)) throw new Blocked(`Home Depot blocked the search page (HTTP ${r.status}${step.title ? ' “' + step.title + '”' : ''}).`);
    if (r.status >= 400 || !r.status) { step.note = 'error page'; return {}; }
    const found = itemIdFromHtml(html, sku);
    if (found) { step.note = 'Internet # found in the page'; return { ...found, html: itemIdFromUrl(url) || productLd(html) ? html : '' }; }
    step.note = 'no product in the page';
    return { none: true };
  }
  trace.push({ step: 'search page', note: 'too many redirects' });
  return {};
}

/** The product query: everything shown on the product page. */
async function productQuery(itemId, pagePath, trace, jar) {
  const body = JSON.stringify({
    operationName: 'productClientOnlyProduct',
    variables: { skipInstallServices: true, skipFavoriteCount: false, skipSubscribeAndSave: false, skipPaintDetails: true,
      skipSpecificationGroup: false, skipKPF: false, isBrandPricingPolicyCompliant: false, itemId: String(itemId),
      loyaltyMembershipInput: null, storeId: STORE(), zipCode: ZIP() },
    query: PRODUCT_QUERY
  });
  const r = await send(GQL('productClientOnlyProduct'), { method: 'POST', body, headers: { ...apiHeaders('fusion-gm-pip-desktop', pagePath || `/p/${itemId}`, jar), 'x-thd-customer-token': '' } });
  keepCookies(r, jar);
  trace.push({ step: 'product query', status: r.status, bytes: r.text.length, akamai: !!r.header('akamai-grn'), snippet: r.status === 200 ? undefined : snip(r.text, 200) });
  const j = apiJson(r, 'product query');
  const p = j && j.data && j.data.product;
  return p ? fromGraphql(p, itemId) : null;
}

/** The product page's schema.org Product block (when the product query is refused). */
async function productPage(itemId, pagePath, html, trace, jar) {
  if (!html) {
    const r = await send(SITE + (pagePath || `/p/${itemId}`), { headers: pageHeaders(jar, 1), timeout: 15000 });
    keepCookies(r, jar);
    html = r.text;
    trace.push({ step: 'product page', status: r.status, bytes: html.length, title: titleOf(html), akamai: !!r.header('akamai-grn') });
    if (looksBlocked(r.status, html)) throw new Blocked(`Home Depot blocked the product page (HTTP ${r.status}).`);
  }
  const ld = productLd(html);
  if (!ld) return null;
  const imgs = [].concat(ld.image || []).map(u => String(u).replace(/_(\d+)\.(jpg|jpeg|png|webp)$/i, '_1000.$2'));
  const offer = [].concat(ld.offers || [])[0] || {};
  const brand = typeof ld.brand === 'object' ? ld.brand && ld.brand.name : ld.brand;
  return {
    itemId: String(ld.productID || itemId), sku: String(ld.sku || ''), brand: brand || '', label: '', title: clean(ld.name || ''),
    model: ld.model || '', upc: ld.gtin13 || ld.gtin12 || '', price: num(offer.price), originalPrice: null, unit: '',
    image: imgs[0] || '', images: imgs, description: clean(ld.description || ''), highlights: [],
    url: SITE + (pagePath || `/p/${itemId}`), rating: num(ld.aggregateRating && ld.aggregateRating.ratingValue), reviews: num(ld.aggregateRating && ld.aggregateRating.reviewCount),
    buyable: true, discontinued: false
  };
}

/* ------------------------------------------------------------------ parsing ------------------------------------------------------------------ */

const itemIdFromUrl = u => { const m = /\/p\/(?:[^/?#]+\/)?(\d{6,12})\/?(?:[?#]|$)/.exec(u || ''); return m ? m[1] : ''; };

/** Internet # from a page: canonical link, the Product JSON-LD, or the itemId next to this store SKU in the page data. */
function itemIdFromHtml(html, sku) {
  const canon = /<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i.exec(html);
  if (canon && itemIdFromUrl(canon[1])) return { itemId: itemIdFromUrl(canon[1]), path: canon[1].replace(/^https?:\/\/[^/]+/, '') };
  const ld = productLd(html);
  if (ld && String(ld.sku) === String(sku) && ld.productID) return { itemId: String(ld.productID), path: '' };
  for (const key of [`"storeSkuNumber":"${sku}"`, `"omsThdSku":"${sku}"`, `\\"storeSkuNumber\\":\\"${sku}\\"`]) {
    const at = html.indexOf(key);
    if (at < 0) continue;
    const win = html.slice(Math.max(0, at - 3000), at + 3000);
    const m = /\\?"itemId\\?"\s*:\s*\\?"(\d{6,12})/.exec(win);
    if (m) return { itemId: m[1], path: '' };
  }
  return null;
}

function fromGraphql(p, itemId) {
  const id = p.identifiers || {};
  const images = ((p.media && p.media.images) || [])
    .filter(i => i && i.url && !/video|spin|360|thumbnail/i.test(i.type || '') && !/\.(mp4|m3u8)(\?|$)/i.test(i.url))
    .map(i => {
      const sizes = (i.sizes || []).map(Number).filter(Boolean);
      const size = sizes.includes(1000) ? 1000 : sizes.length ? Math.max(...sizes) : 1000;
      return i.url.replace('<SIZE>', String(size));
    });
  const rr = (p.reviews && p.reviews.ratingsReviews) || {};
  const pr = p.pricing || {};
  return {
    itemId: String(id.itemId || p.itemId || itemId), sku: String(id.storeSkuNumber || ''), brand: id.brandName || '', label: id.productLabel || '',
    title: [id.brandName, id.productLabel].filter(Boolean).join(' '), model: id.modelNumber || '', upc: id.upc || id.upcGtin13 || '',
    price: num(pr.value), originalPrice: num(pr.original), unit: pr.unitOfMeasure || '',
    image: images[0] || '', images,
    description: clean((p.details && p.details.description) || ''), highlights: ((p.details && p.details.highlights) || []).map(clean).filter(Boolean),
    url: SITE + (id.canonicalUrl || `/p/${itemId}`),
    rating: num(rr.averageRating), reviews: num(rr.totalReviews),
    buyable: !!(p.availabilityType && p.availabilityType.buyable), discontinued: !!(p.availabilityType && p.availabilityType.discontinued)
  };
}

function productLd(html) {
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html || ''))) {
    try {
      const j = JSON.parse(m[1]);
      const list = Array.isArray(j) ? j : j['@graph'] || [j];
      const p = list.find(x => x && x['@type'] === 'Product');
      if (p) return p;
    } catch { /* not JSON */ }
  }
  return null;
}

/** Details from the product query win; the search result fills any gaps. */
function merge(base, more) {
  if (!more) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(more)) if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) out[k] = v;
  return out;
}

const num = v => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const clean = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/* ------------------------------------------------------------------ lookup ------------------------------------------------------------------ */

async function lookup(sku, { itemId: knownItemId = '' } = {}) {
  sku = String(sku || '').replace(/\D/g, '');
  const trace = [], jar = new Map();
  const out = { ok: true, found: false, source: 'Home Depot', sku, itemId: knownItemId, url: `${SITE}/s/${sku}`, via: [], trace,
    ranFrom: process.env.VERCEL_REGION || '', checkedAt: new Date().toISOString() };
  // Anything short of a product goes to Vercel's runtime logs with the trace.
  const done = o => { if (!o.found) console.log('[homedepot]', sku, JSON.stringify({ ok: o.ok, blocked: o.blocked, error: o.error, trace })); return o; };
  if (!isSku(sku)) return { ...out, ok: false, error: 'Home Depot SKUs are 10 digits starting with 100.' };

  let blocked = null;
  const errors = [];
  const ask = async (step, fn) => {
    try { return await fn(); } catch (e) {
      if (e.blocked) blocked = blocked || e; else errors.push(e.message);
      trace.push({ step, error: e.message });
      return null;
    }
  };
  const found = (p, via) => Object.assign(out, p, { sku, found: true, status: 'found', via });

  if (knownItemId) {
    const p = await ask('product query', () => productQuery(knownItemId, '', trace, jar));
    if (p) return found(p, ['saved Internet #', 'product query']);
  }
  const s = await ask('search api', () => searchApi(sku, trace, jar));
  if (s && s.product) {
    const more = await ask('product query', () => productQuery(s.product.itemId, s.product.url.replace(SITE, ''), trace, jar));
    return found(merge(s.product, more), more ? ['search api', 'product query'] : ['search api']);
  }
  const r = await ask('search page', () => searchPage(sku, trace, jar));
  if (r && r.itemId) {
    out.itemId = r.itemId;
    const p = await ask('product query', () => productQuery(r.itemId, r.path, trace, jar))
      || await ask('product page', () => productPage(r.itemId, r.path, r.html, trace, jar));
    if (p) return found(p, ['search page', 'product details']);
  }
  const apiNone = !!(s && s.none), pageNone = !!(r && r.none);
  if (pageNone || (apiNone && !blocked)) return done({ ...out, status: 'not-found' });
  if (apiNone) return done({ ...out, status: 'not-found', note: 'Home Depot’s search API has no item with this SKU; the search page couldn’t be checked.' });
  if (blocked) return done({ ...out, ok: false, blocked: true, error: blocked.message });
  if (errors.length) return done({ ...out, ok: false, error: errors[0] });
  return done({ ...out, status: 'not-found' });
}

module.exports = { lookup, isSku, fromGraphql, productLd, itemIdFromHtml, itemIdFromUrl, looksBlocked };
