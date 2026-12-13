/**
 * Home Depot lookup by store SKU (the 10-digit 100… number on Home Depot return labels).
 * Same calls homedepot.com makes in a browser (captured from a HAR):
 *   1. GET  https://www.homedepot.com/s/<sku>?NCNI-5 -> 302 to /p/<slug>/<itemId>  (store SKU -> Internet #).
 *        Redirects are followed one hop at a time with Home Depot's cookies; a 200 page that names the item also works.
 *   2. POST https://apionline.homedepot.com/federation-gateway/graphql?opname=productClientOnlyProduct
 *        { itemId, storeId, zipCode }               -> title, price, photos, description, model, UPC, rating
 *   3. Fallback: GET https://www.homedepot.com/p/<itemId> and read the page's schema.org Product (JSON-LD).
 * Prices are store-specific: set HD_STORE_ID / HD_ZIP in Vercel (default: store 6505, ZIP 75165 from the HAR).
 *
 * Home Depot runs bot protection (Akamai + PerimeterX). If it blocks requests from Vercel, lookups return
 * { ok:false, blocked:true } and the app still lets you receive the item by its SKU.
 *
 * lookup(sku, { itemId }) -> { ok, found, source, sku, itemId, title, brand, model, upc, price, image, images[],
 *                              description, highlights[], url, rating, reviews, buyable, discontinued, via[],
 *                              trace[] (each request: step, status, redirect, page title, start of the page) }
 */
const crypto = require('crypto');
const { PRODUCT_QUERY } = require('./homedepot-query');

const SITE = 'https://www.homedepot.com';
const GRAPHQL = 'https://apionline.homedepot.com/federation-gateway/graphql?opname=productClientOnlyProduct';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BROWSER = {
  'User-Agent': UA,
  'Accept-Language': 'en-US,en;q=0.9',
  'sec-ch-ua': '"Chromium";v="131", "Not_A Brand";v="24", "Google Chrome";v="131"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"'
};
const isSku = s => /^100\d{7}$/.test(String(s || ''));

class Blocked extends Error { constructor(msg) { super(msg); this.blocked = true; } }

async function get(url, opts = {}, ms = 12000) {
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? 'Home Depot took too long to answer' : 'Couldn’t reach Home Depot: ' + e.message); }
  finally { clearTimeout(t); }
}
const BLOCK_RX = /Access Denied|px-captcha|_pxCaptcha|Please verify you are a human|Reference #\d|sec-if-cpt|bm-verify|challenge-platform|Pardon Our Interruption|errors\.edgesuite\.net/i;
const looksBlocked = (status, body) => status === 403 || status === 429 || BLOCK_RX.test(body || '') ||
  (status === 200 && (body || '').length < 20000 && /_abck|bm_sz|ak_bmsc|akam\/\d/i.test(body || '') && !/application\/ld\+json/i.test(body || ''));

/* A tiny cookie jar, so cookies Home Depot sets on one hop go back on the next (as a browser would). */
function keepCookies(res, jar) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  for (const c of list) { const m = /^\s*([^=;\s]+)=([^;]*)/.exec(c); if (m) jar.set(m[1], m[2]); }
}
const cookieHeader = jar => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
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

/** Step 1: store SKU -> Internet # (itemId). Same URL the site's search box uses; redirects followed by hand. */
async function resolve(sku, trace, jar) {
  let url = `${SITE}/s/${sku}?NCNI-5`;
  for (let hop = 0; hop < 6; hop++) {
    const r = await get(url, {
      redirect: 'manual',
      headers: { ...BROWSER, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': hop ? 'same-origin' : 'none', 'sec-fetch-user': '?1',
        'upgrade-insecure-requests': '1', ...(hop ? { Referer: SITE + '/' } : {}), ...(jar.size ? { Cookie: cookieHeader(jar) } : {}) }
    });
    keepCookies(r, jar);
    const loc = r.headers.get('location') || '';
    const step = { step: 'search', url: url.replace(SITE, ''), status: r.status, location: loc.replace(SITE, ''), akamai: !!r.headers.get('akamai-grn'), server: r.headers.get('server') || '' };
    trace.push(step);
    if (r.status >= 300 && r.status < 400 && loc) {
      const next = new URL(loc, url).toString();
      const id = itemIdFromUrl(next);
      if (id) return { itemId: id, path: new URL(next).pathname };
      if (!/homedepot\.com$/i.test(new URL(next).hostname)) { step.note = 'redirected off homedepot.com'; return { itemId: '' }; }
      url = next;
      continue;
    }
    const html = await r.text();
    Object.assign(step, { bytes: html.length, title: ((/<title[^>]*>([^<]{0,140})/i.exec(html) || [])[1] || '').trim(), snippet: html.slice(0, 400).replace(/\s+/g, ' ') });
    if (looksBlocked(r.status, html)) throw new Blocked(`Home Depot blocked the lookup (HTTP ${r.status}${step.title ? ' “' + step.title + '”' : ''}).`);
    if (r.status >= 400) { step.note = 'error page'; return { itemId: '' }; }
    const found = itemIdFromHtml(html, sku);
    if (found) { step.note = 'Internet # found in the page'; return { ...found, html: itemIdFromUrl(url) ? html : '' }; }
    step.note = 'no product in the page';
    return { itemId: '' };
  }
  trace.push({ step: 'search', note: 'too many redirects' });
  return { itemId: '' };
}

/** Step 2: the site's own product query. */
async function graphql(itemId, path, trace, jar) {
  const body = JSON.stringify({
    operationName: 'productClientOnlyProduct',
    variables: { skipInstallServices: true, skipFavoriteCount: false, skipSubscribeAndSave: false, skipPaintDetails: true,
      skipSpecificationGroup: false, skipKPF: false, isBrandPricingPolicyCompliant: false, itemId: String(itemId),
      loyaltyMembershipInput: null, storeId: process.env.HD_STORE_ID || '6505', zipCode: process.env.HD_ZIP || '75165' },
    query: PRODUCT_QUERY
  });
  const r = await get(GRAPHQL, {
    method: 'POST', body,
    headers: { ...BROWSER, Accept: '*/*', 'Content-Type': 'application/json', Origin: SITE, Referer: SITE + '/',
      'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors', 'sec-fetch-site': 'same-site',
      'x-experience-name': 'fusion-gm-pip-desktop', 'x-current-url': path || `/p/${itemId}`, 'x-debug': 'false', 'x-hd-dc': 'origin',
      'x-thd-customer-token': '', 'x-api-cookies': JSON.stringify({ 'x-user-id': crypto.randomUUID() }), ...(jar && jar.size ? { Cookie: cookieHeader(jar) } : {}) }
  });
  const text = await r.text();
  if (trace) trace.push({ step: 'product query', status: r.status, bytes: text.length, snippet: text.slice(0, 200).replace(/\s+/g, ' ') });
  if (looksBlocked(r.status, text)) throw new Blocked(`Home Depot blocked the product query (HTTP ${r.status}).`);
  let j; try { j = JSON.parse(text); } catch { throw new Error(`Home Depot product query answered HTTP ${r.status} without data.`); }
  const p = j && j.data && j.data.product;
  return p ? fromGraphql(p, itemId) : null;
}

function fromGraphql(p, itemId) {
  const id = p.identifiers || {};
  const images = ((p.media && p.media.images) || []).filter(i => i && i.url).map(i => {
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

/** Step 3 (fallback): the product page's schema.org Product block. */
async function page(itemId, path, html, trace, jar) {
  if (!html) {
    const r = await get(SITE + (path || `/p/${itemId}`), {
      redirect: 'follow',
      headers: { ...BROWSER, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none',
        ...(jar && jar.size ? { Cookie: cookieHeader(jar) } : {}) }
    }, 15000);
    html = await r.text();
    if (trace) trace.push({ step: 'product page', status: r.status, bytes: html.length, title: ((/<title[^>]*>([^<]{0,140})/i.exec(html) || [])[1] || '').trim() });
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
    url: SITE + (path || `/p/${itemId}`), rating: num(ld.aggregateRating && ld.aggregateRating.ratingValue), reviews: num(ld.aggregateRating && ld.aggregateRating.reviewCount),
    buyable: true, discontinued: false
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

const num = v => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const clean = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function lookup(sku, { itemId: knownItemId = '' } = {}) {
  sku = String(sku || '').replace(/\D/g, '');
  const trace = [], jar = new Map();
  const out = { ok: true, found: false, source: 'Home Depot', sku, itemId: knownItemId, url: `${SITE}/s/${sku}`, via: [], trace, checkedAt: new Date().toISOString() };
  // Anything short of a product is written to Vercel's runtime logs with the trace.
  const done = o => { if (!o.found) console.log('[homedepot]', sku, JSON.stringify({ ok: o.ok, blocked: o.blocked, error: o.error, trace })); return o; };
  if (!isSku(sku)) return { ...out, ok: false, error: 'Home Depot SKUs are 10 digits starting with 100.' };
  let path = '', html = '', blocked = null;
  const errors = [];
  try {
    const r = await resolve(sku, trace, jar);
    if (r.itemId) { out.itemId = r.itemId; path = r.path || ''; html = r.html || ''; out.via.push('search'); }
  } catch (e) { e.blocked ? (blocked = e) : errors.push(e.message); trace.push({ step: 'search', error: e.message }); }
  if (!out.itemId) {
    if (!knownItemId) {
      if (blocked) return done({ ...out, ok: false, blocked: true, error: blocked.message });
      if (errors.length) return done({ ...out, ok: false, error: errors[0] });
      return done({ ...out, status: 'not-found' });
    }
    out.itemId = knownItemId;
    trace.push({ step: 'search', note: 'using the Internet # saved in the sheet: ' + knownItemId });
  }
  const steps = [['graphql', () => graphql(out.itemId, path, trace, jar)], ['page', () => page(out.itemId, path, html, trace, jar)]];
  for (const [name, step] of steps) {
    try {
      const p = await step();
      if (p && (p.title || p.price !== null)) {
        Object.assign(out, p, { sku, found: true, status: 'found' });
        out.via.push(name);
        return out;
      }
    } catch (e) { e.blocked ? (blocked = e) : errors.push(e.message); trace.push({ step: name, error: e.message }); }
  }
  if (blocked) return done({ ...out, ok: false, blocked: true, error: blocked.message });
  if (errors.length) return done({ ...out, ok: false, error: errors[0] });
  return done({ ...out, status: 'not-found' });
}

module.exports = { lookup, isSku, fromGraphql, productLd, itemIdFromHtml, itemIdFromUrl, looksBlocked };
