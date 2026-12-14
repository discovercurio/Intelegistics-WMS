const { HttpError } = require('./http');
const { marketQuote } = require('./slibuy');

const BATCH_LIMIT = 8;
const CACHE_LIMIT = 500;
const quoteCache = new Map();

async function marketQuotes(items) {
  if (!Array.isArray(items) || !items.length || items.length > BATCH_LIMIT) {
    throw new HttpError(400, `Send 1 to ${BATCH_LIMIT} auctions.`);
  }
  const unique = new Map();
  for (const item of items) {
    const id = String(item?.id ?? '');
    const productId = String(item?.productId ?? '');
    if (!/^\d{5,12}$/.test(id) || (productId && !/^\d{1,15}$/.test(productId))) {
      throw new HttpError(400, 'Invalid sliBuy auction or product ID.');
    }
    if (!unique.has(id) || productId) unique.set(id, productId);
  }

  const entries = [...unique];
  const quotes = [];
  for (let i = 0; i < entries.length; i += 4) {
    const chunk = entries.slice(i, i + 4);
    quotes.push(...await Promise.all(chunk.map(([id, productId]) => cachedQuote(id, productId))));
  }
  return quotes;
}

function cachedQuote(id, productId) {
  const key = `${id}:${productId}`;
  const cached = quoteCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.promise;
  if (cached) quoteCache.delete(key);
  if (quoteCache.size >= CACHE_LIMIT) quoteCache.delete(quoteCache.keys().next().value);

  const entry = { expires: Infinity, promise: null };
  entry.promise = marketQuote(id, productId).catch(() => null).then(quote => {
    entry.expires = Date.now() + (quote ? 20000 : 12000);
    return quote || { id, unavailable: true };
  });
  quoteCache.set(key, entry);
  return entry.promise;
}

module.exports = { marketQuotes };
