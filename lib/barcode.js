/**
 * Code 128 barcode images with no dependencies, drawn as PNG (for the Locations tab's =IMAGE())
 * or SVG (for the app and printed labels). Location labels look like LOC00001.
 *   All-digit values of even length use code set C (shorter bars); everything else uses code set B.
 */
const zlib = require('zlib');

// Code 128 bar/space widths for values 0..106 (103-105 = start A/B/C, 106 = stop)
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 ' +
  '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 ' +
  '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 ' +
  '141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 ' +
  '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 ' +
  '311141 411131 211412 211214 211232 2331112').split(' ');

/** -> { type, text, bits: '1101…' } */
function encode(raw) {
  const text = String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!text) throw new Error('No barcode value.');
  if (/[^\x20-\x7e]/.test(text)) throw new Error('Code 128 labels can only use plain letters, digits and symbols.');
  if (text.length > 48) throw new Error('Barcode value is too long (48 characters max).');
  const vals = [];
  if (/^\d+$/.test(text) && text.length % 2 === 0 && text.length >= 4) {
    vals.push(105); // Start C: digit pairs
    for (let i = 0; i < text.length; i += 2) vals.push(Number(text.slice(i, i + 2)));
  } else {
    vals.push(104); // Start B
    for (const ch of text) vals.push(ch.charCodeAt(0) - 32);
  }
  let sum = vals[0];
  for (let i = 1; i < vals.length; i++) sum += vals[i] * i;
  vals.push(sum % 103, 106);
  let bits = '';
  for (const v of vals) {
    const w = C128[v];
    for (let i = 0; i < w.length; i++) bits += (i % 2 === 0 ? '1' : '0').repeat(Number(w[i]));
  }
  return { type: 'Code 128', text, bits };
}

/* ---------------- 5x7 font for PNG captions ---------------- */
const FONT = {
  '0': '01110 10001 10011 10101 11001 10001 01110', '1': '00100 01100 00100 00100 00100 00100 01110',
  '2': '01110 10001 00001 00010 00100 01000 11111', '3': '11110 00001 00001 01110 00001 00001 11110',
  '4': '00010 00110 01010 10010 11111 00010 00010', '5': '11111 10000 11110 00001 00001 10001 01110',
  '6': '00110 01000 10000 11110 10001 10001 01110', '7': '11111 00001 00010 00100 01000 01000 01000',
  '8': '01110 10001 10001 01110 10001 10001 01110', '9': '01110 10001 10001 01111 00001 00010 01100',
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  '-': '00000 00000 00000 11111 00000 00000 00000', '.': '00000 00000 00000 00000 00000 01100 01100',
  '/': '00001 00010 00010 00100 01000 01000 10000', '_': '00000 00000 00000 00000 00000 00000 11111',
  ' ': '00000 00000 00000 00000 00000 00000 00000'
};
Object.keys(FONT).forEach(k => { FONT[k] = FONT[k].split(' '); });
const canDraw = s => [...s].every(c => FONT[c]);

/* ---------------- layout shared by PNG + SVG ---------------- */
const QUIET = 10; // modules of white space each side (scanners need it)
function layout(enc, x, barH, caption) {
  const modules = enc.bits.length + QUIET * 2;
  const textScale = Math.max(1, Math.round(x * 0.75));
  const textH = caption ? 7 * textScale + 8 : 0;
  return { modules, width: modules * x, height: barH + textH + 8, textScale, textTop: barH + 10 };
}

function png(raw, { x = 3, h = 70 } = {}) {
  const enc = encode(raw), caption = canDraw(enc.text.toUpperCase()) && enc.text === enc.text.toUpperCase();
  const lay = layout(enc, x, h, caption);
  const W = lay.width, H = lay.height;
  const px = new Uint8Array(W * H).fill(255);
  const fill = (x0, y0, w, hh) => { for (let y = y0; y < y0 + hh; y++) for (let xx = x0; xx < x0 + w; xx++) if (xx >= 0 && xx < W && y >= 0 && y < H) px[y * W + xx] = 0; };
  for (let i = 0; i < enc.bits.length; i++) if (enc.bits[i] === '1') fill((QUIET + i) * x, 4, x, h);
  if (caption) {
    const s = lay.textScale, cw = 6 * s, w = enc.text.length * cw - s;
    let left = Math.round(W / 2 - w / 2);
    for (const ch of enc.text) {
      FONT[ch].forEach((row, ry) => [...row].forEach((b, rx) => { if (b === '1') fill(left + rx * s, lay.textTop + ry * s, s, s); }));
      left += cw;
    }
  }
  return encodePng(W, H, px);
}

function svg(raw, { x = 2, h = 60, label = '' } = {}) {
  const enc = encode(raw), lay = layout(enc, x, h, true);
  const W = lay.width, H = lay.height + (label ? 18 : 0);
  let rects = '';
  for (let i = 0; i < enc.bits.length;) {
    if (enc.bits[i] !== '1') { i++; continue; }
    let j = i;
    while (j < enc.bits.length && enc.bits[j] === '1') j++;
    rects += `<rect x="${(QUIET + i) * x}" y="4" width="${(j - i) * x}" height="${h}"/>`;
    i = j;
  }
  const fs = Math.round(lay.textScale * 7 * 1.25), ty = 4 + h + fs + 2;
  let text = `<text x="${W / 2}" y="${ty}" text-anchor="middle">${esc(enc.text)}</text>`;
  if (label) text += `<text x="${W / 2}" y="${ty + 18}" text-anchor="middle" font-weight="700">${esc(label)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H + 6}" width="${W}" height="${H + 6}" role="img" aria-label="${esc(enc.type + ' ' + enc.text)}">` +
    `<rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g>` +
    `<g font-family="ui-monospace,Menlo,Consolas,monospace" font-size="${fs}" fill="#000">${text}</g></svg>`;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------------- PNG writer (8-bit grayscale) ---------------- */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(W, H, px) {
  const raw = Buffer.alloc((W + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W + 1)] = 0; Buffer.from(px.buffer, y * W, W).copy(raw, y * (W + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { encode, png, svg };
