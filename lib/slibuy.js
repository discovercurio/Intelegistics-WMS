/**
 * sliBuy lookup (same calls the sliBuy website makes). Ported from the Slibuy receiving log's api/price.js.
 *   1. POST /searchprojects            (search by the auction ID)  -> product ID, title, photo, price, end time
 *   2. GET  /getprodetails/<pid>/<aid>/1                          -> bid count, open/closed flag, price, MSRP
 * Once an auction ends, search may stop listing it; passing the product ID we stored in the sheet (pidHint)
 * still lets step 2 find the sold price.
 *
 * lookup(id, pidHint) -> { ok, id, found, url, status: live | sold | no-bids | not-found, title, condition,
 *                          image, price, priceLabel, bids, msrp, end, productId, location, checkedAt }
 */
const SITE = 'https://www.slibuy.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

async function lookup(id, pidHint) {
  const now = new Date();
  const out = { ok: true, id, found: false, url: `${SITE}/search?searchbar=${id}`, checkedAt: now.toISOString(), sources: [] };

  // 1. search (by search bar, then by the site's auctionid parameter)
  let card = null, searchFailures = 0;
  for (const t of [{ keyword: id, auctionId: '' }, { keyword: '', auctionId: id }]) {
    try {
      const items = parseSearchHtml(await searchHtml(t.keyword, t.auctionId), now);
      card = items.find(it => it.auctionId === id) || null;
    } catch (e) { out.searchError = e.message; searchFailures++; }
    if (card) break;
  }
  if (card) {
    out.found = true; out.sources.push('search');
    Object.assign(out, { productId: card.productId, title: card.title, condition: card.condition, location: card.location,
      image: card.imageUrl, price: card.price, priceLabel: card.priceLabel || 'Current Price', end: card.end ? card.end.toISOString() : null });
  }

  // 2. detail popup: bids + open/closed (works with the product ID from search, or the one the page remembered)
  const pid = out.productId || pidHint;
  if (pid) {
    try {
      const d = parseDetailHtml(await detailHtml(pid, id));
      if (d.found) {
        out.found = true; out.sources.push('detail'); out.productId = pid;
        if (d.price != null) out.price = d.price;
        if (d.priceLabel) out.priceLabel = d.priceLabel;
        if (d.bids != null) out.bids = d.bids;
        if (d.end) out.end = d.end.toISOString();
        if (d.siteStatus) out.siteStatus = d.siteStatus;
        if (d.msrp) out.msrp = d.msrp;
        out.title = out.title || d.title; out.condition = out.condition || d.condition; out.image = out.image || d.image;
      }
    } catch (e) { out.detailError = e.message; }
  }

  if (!out.found) {
    // Couldn't reach sliBuy at all: report an error (not cached) rather than "not found".
    if (searchFailures === 2 && (!pid || out.detailError)) throw new Error(`Couldn’t reach sliBuy (${out.searchError}). Try again in a minute.`);
    out.status = 'not-found';
    out.note = 'sliBuy didn’t return this auction. Check the ID, or open the search on sliBuy. ' +
      '(Ended auctions can drop out of sliBuy’s search; scanning an item while it’s live lets the page find its sold price later.)';
    return out;
  }
  if (out.msrp == null) { const m = extractMsrp(out.title); if (m) out.msrp = m; }
  const ended = (out.end && new Date(out.end) <= now) || (out.siteStatus && out.siteStatus !== 'open');
  out.status = !ended ? 'live' : out.bids === 0 ? 'no-bids' : 'sold';
  return out;
}

/* ---------- sliBuy requests ---------- */
async function get(url, opts, { tries = 2, timeout = 12000 } = {}) {
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetch(url, { ...opts, signal: ctrl.signal, headers: { 'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest',
        'Accept': 'application/json, text/javascript, */*; q=0.01', ...(opts.headers || {}) } });
      if (r.ok) return await r.text();
      if (![403, 429].includes(r.status) && r.status < 500) {
        const error = new Error(`HTTP ${r.status} from sliBuy`);
        error.status = r.status;
        throw error;
      }
    } catch (e) { if (i === tries - 1) throw e.name === 'AbortError' ? new Error('sliBuy took too long to answer') : e; }
    finally { clearTimeout(timer); }
    await new Promise(r => setTimeout(r, 1500));
  }
  throw new Error('sliBuy is busy right now — try again in a minute.');
}
function htmlOf(txt) { try { return JSON.parse(txt).html || ''; } catch { return txt; } }

async function searchHtml(keyword, auctionId, request) {
  const body = 'ajax=1&sh_limit=&uid=&gt=0&auctiontype=&auctionid=' + encodeURIComponent(auctionId) + '&orderby=1' +
    '&searchbar=' + encodeURIComponent(keyword) + '&page=1&fromprice=&toprice=&upcoming=&update=&uptime=&storedate=&wholedate=&ajax=1';
  return htmlOf(await get(`${SITE}/searchprojects`, { method: 'POST', body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'Origin': SITE,
               'Referer': `${SITE}/search?searchbar=${encodeURIComponent(keyword || auctionId)}` } }, request));
}
async function detailHtml(pid, aid, request) {
  return htmlOf(await get(`${SITE}/getprodetails/${encodeURIComponent(pid)}/${encodeURIComponent(aid)}/1?ajax=1&orderby=1&_=${Date.now()}`,
    { method: 'GET', headers: { 'Referer': `${SITE}/search?searchbar=${encodeURIComponent(aid)}` } }, request));
}

/* ---------- parsing (ported from the sliBuy Scanner Apps Script) ---------- */
function decodeEntities(s) {
  return String(s || '').replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
/** "Sun Oct 25 2026 17:00:00 GMT-0500 (Central Daylight Time)" -> Date */
function parseSiteDate(s) {
  const m = /([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT([+-])(\d{2})(\d{2})/.exec(s || '');
  if (!m || !Object.hasOwn(MONTHS, m[1])) return null;
  const utc = Date.UTC(+m[3], MONTHS[m[1]], +m[2], +m[4], +m[5], +m[6]);
  return new Date(utc - (+m[8] * 60 + +m[9]) * 60000 * (m[7] === '-' ? -1 : 1));
}
/** "$40.57 MSRP", "$1,299.99 MSRP", "$120 MSRP ($60 x 2)", "MSRP $99" -> number or null */
function extractMsrp(title) {
  const s = String(title || '');
  const m = /\$\s*([\d,]*\.?\d+)\s*MSRP\b/i.exec(s) || /\bMSRP\s*(?:of|:|-)?\s*\$\s*([\d,]*\.?\d+)/i.exec(s);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return isNaN(n) || n <= 0 ? null : n;
}
function parseSearchHtml(html, fetchedAt) {
  const items = [];
  for (const c of html.split(/<div class="rmwatch_/).slice(1)) {
    const aid = (/Auction Id:\s*<\/strong>\s*(\d+)/.exec(c) || [])[1];
    if (!aid) continue;
    let end = parseSiteDate((/id="tim\d+" value="([^"]*)"/.exec(c) || [])[1]);
    if (!end) { const rem = (/id="remainDay\d+" value="(\d+)"/.exec(c) || [])[1]; if (rem) end = new Date(fetchedAt.getTime() + Number(rem)); }
    const price = decodeEntities((/class="[^"]*masprice\d+[^"]*">([^<]*)</.exec(c) || [])[1]);
    const amount = /\d[\d,]*(?:\.\d+)?/.exec(price);
    items.push({
      auctionId: aid,
      productId: (/^(\d+)/.exec(c) || [])[1] || '',
      title: decodeEntities((/id="ptitle_\d+"[^>]*>([\s\S]*?)<\/h3>/.exec(c) || [])[1]),
      condition: decodeEntities((/class="pro_condition"[^>]*>([\s\S]*?)<\/span>/.exec(c) || [])[1]),
      end,
      priceLabel: decodeEntities((/class="ftnbld bpsstext_\d+">([^<]*)</.exec(c) || [])[1]).replace(/:$/, ''),
      price: amount ? Number(amount[0].replace(/,/g, '')) : null,
      location: decodeEntities((/Location:\s*<\/strong>\s*<br\s*\/?>([^<]*)</.exec(c) || [])[1]),
      // the card's thumbnail often 403s on S3; its onError fallback is the full-size photo
      imageUrl: (/onThumbnailError\(this,\s*'([^']+)'/.exec(c) || [])[1] || (/<img[^>]*magnifypopnew[^>]*?\ssrc="([^"]+)"/.exec(c) || [])[1] || ''
    });
  }
  return items;
}
/** sliBuy's auction detail popup: price, label, bid count, MSRP, end time, open/closed flag. */
function parseDetailHtml(html) {
  if (!html) return { found: false };
  const price = (/class="[^"]*cbidyn[^"]*">\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*</.exec(html) || [])[1];
  const title = (/class="[^"]*fb_title[^"]*"[^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/.exec(html) || [])[1];
  const end = (/targetDateq\['\d+'\]\s*=\s*new Date\('([^']+)'\)/.exec(html) || [])[1];
  if (price == null && !title && !end) return { found: false };
  const label = (/sstext_\d+">\s*([^<:]+?)\s*:?\s*</.exec(html) || [])[1];
  const bids = (/>\s*(\d+)\s*Bids?\s*<\/a>/i.exec(html) || [])[1];
  const msrp = (/id="realtime_msrpval"\s+value="([\d.]+)"/.exec(html) || [])[1];
  const cond = (/class="pro_condition"[^>]*>([\s\S]*?)<\/span>/.exec(html) || [])[1];
  return {
    found: true,
    price: price != null ? Number(price.replace(/,/g, '')) : null,
    priceLabel: label ? decodeEntities(label) : '',
    bids: bids != null ? Number(bids) : (/No\s+Bids/i.test(html) ? 0 : null),
    msrp: msrp ? Number(msrp) : null,
    end: end ? parseSiteDate(end) : null,
    siteStatus: (/setIntreval\('\d+','(\w+)'/.exec(html) || [])[1] || '',
    title: title ? decodeEntities(title.replace(/\\"/g, '"').replace(/\\'/g, "'")) : '',
    condition: cond ? decodeEntities(cond) : '',
    image: (/id="fb_avatar"\s+value="([^"]+)"/.exec(html) || [])[1] || ''
  };
}

const MARKET_REQUEST = { tries: 1, timeout: 4500 };

/** Prefer the auction detail popup, then use the scanner's exact-ID search fallback. */
async function marketQuote(id, productId) {
  let detail = null, card = null;
  if (productId) {
    try { detail = parseDetailHtml(await detailHtml(productId, id, MARKET_REQUEST)); }
    catch (error) { if (error.status !== 404) throw error; }
  }
  if (!detail?.found || detail.price == null || (!detail.end && !isClosed(detail))) {
    try {
      for (const [keyword, auctionId] of [[id, ''], ['', id]]) {
        const fetchedAt = new Date();
        const html = await searchHtml(keyword, auctionId, MARKET_REQUEST);
        card = parseSearchHtml(html, fetchedAt).find(item => item.auctionId === id);
        if (card) break;
      }
    } catch (error) {
      if (!detail?.found) throw error;
    }
  }
  const price = detail?.price ?? card?.price ?? null;
  const end = detail?.end || card?.end;
  const closed = isClosed(detail) || /winning\s+bid|sold\s+for/i.test(card?.priceLabel || '');
  if (price == null && !end && !closed) return null;
  return { id, productId: card?.productId || productId, price, end: end?.toISOString() || null, closed,
    priceLabel: (detail?.price != null ? detail.priceLabel : card?.priceLabel) || '', checkedAt: new Date().toISOString() };
}

function isClosed(detail) {
  return /^(?:closed|ended|sold)$/i.test(detail?.siteStatus || '') || /winning\s+bid|sold\s+for/i.test(detail?.priceLabel || '');
}

module.exports = { lookup, marketQuote, extractMsrp, parseSearchHtml, parseDetailHtml, SITE };
