/**
 * GET /api/barcode?code=LOC00001[&format=png|svg][&label=A-01]     -> Code 128
 * Public on purpose: the Locations tab's =IMAGE() formula loads it from Google's servers.
 * Output depends only on the query, so it is cached for a year.
 */
const { png, svg } = require('../lib/barcode');
const { query } = require('../lib/http');

module.exports = function handler(req, res) {
  const q = query(req);
  const code = String(q.code || '').slice(0, 64);
  try {
    if (!code.trim()) throw new Error('Add ?code=');
    if (String(q.format || 'png').toLowerCase() === 'svg') {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.end(svg(code, { label: String(q.label || '').slice(0, 40) }));
    } else {
      const x = Math.min(6, Math.max(1, Number(q.x) || 3));
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.end(png(code, { x, h: Math.min(200, Math.max(30, Number(q.h) || 70)) }));
    }
  } catch (e) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(String(e.message || e));
  }
};
