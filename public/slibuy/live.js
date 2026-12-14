import { centralDayKey } from './data.js';

const quotes = new Map();
const attemptedAt = new Map();
let inFlight = false;
let signedOut = false;

export function withLiveQuote(item) {
  const quote = quotes.get(item.id);
  if (!quote) return item;
  return {
    ...item,
    productId: quote.productId || item.productId,
    price: quote.price ?? item.price,
    priceLabel: quote.price != null ? quote.priceLabel : item.priceLabel,
    priceCheckedAt: quote.priceCheckedAt,
    priceClosed: quote.priceClosed,
    end: quote.end || item.end,
    endDate: quote.end ? centralDayKey(new Date(quote.end)) : item.endDate,
    closed: quote.closed,
    liveUnavailable: quote.unavailable
  };
}

export async function refreshQuotes(items, force = false) {
  if (document.hidden || inFlight || signedOut) return null;
  const now = Date.now();
  const candidates = [...new Map(items.map(item => [item.id, item])).values()];
  const lastAttempt = item => attemptedAt.get(item.id) || 0;
  const closing = item => Date.parse(item.end) || Infinity;
  const batch = candidates.filter(item => {
    if (!/^\d{5,12}$/.test(item.id)) return false;
    if (force) return true;
    if (item.closed || closing(item) <= now - 300000) return false;
    const interval = closing(item) - now > 600000 && item.end ? 120000 : 30000;
    return now - lastAttempt(item) >= interval;
  }).sort((a, b) => lastAttempt(a) - lastAttempt(b) || closing(a) - closing(b)).slice(0, 8);
  if (!batch.length) return null;

  inFlight = true;
  batch.forEach(item => attemptedAt.set(item.id, now));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 32000);
  try {
    const response = await fetch('/api/wms', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-WMS-Client': '1' },
      body: JSON.stringify({ action: 'marketQuotes', data: { items: batch.map(item => ({ id: item.id, productId: item.productId })) } }),
      signal: controller.signal
    });
    if (response.status === 401) {
      signedOut = true;
      if (parent !== window) parent.postMessage('wms:market-signedout', location.origin);
    }
    if (!response.ok) throw new Error('sliBuy quotes unavailable');
    const { data } = await response.json();
    const byId = new Map(data.map(quote => [quote.id, quote]));
    let updated = 0;
    for (const item of batch) {
      const quote = byId.get(item.id);
      const previous = quotes.get(item.id) || {};
      if (!quote || quote.unavailable) {
        quotes.set(item.id, { ...previous, unavailable: true });
        continue;
      }
      quotes.set(item.id, {
        ...previous,
        productId: quote.productId || previous.productId,
        price: quote.price ?? previous.price,
        priceLabel: quote.price != null ? quote.priceLabel : previous.priceLabel,
        priceCheckedAt: quote.price != null ? quote.checkedAt : previous.priceCheckedAt,
        priceClosed: quote.price != null ? quote.closed : previous.priceClosed,
        end: quote.end || previous.end,
        closed: quote.closed,
        unavailable: false
      });
      updated++;
    }
    return { updated, total: batch.length, signedOut };
  } catch {
    for (const item of batch) quotes.set(item.id, { ...quotes.get(item.id), unavailable: true });
    return { updated: 0, total: batch.length, signedOut };
  } finally {
    clearTimeout(timeout);
    inFlight = false;
  }
}
