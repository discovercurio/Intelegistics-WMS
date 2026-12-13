/**
 * Barcode images with no dependencies: UPC-A, EAN-13 and Code 128, drawn as PNG (for the sheet's IMAGE())
 * or SVG (for the app and printed labels).
 *   12 digits with a valid check digit -> UPC-A      11 digits -> UPC-A (check digit added)
 *   13 digits with a valid check digit -> EAN-13     anything else -> Code 128
 */
const zlib = require('zlib');

/* ---------------- symbologies ---------------- */
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map(p => p.replace(/./g, b => (b === '0' ? '1' : '0')));
const G = R.map(p => p.split('').reverse().join(''));
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function gtinCheck(body) { // UPC-A (11 digits) and EAN-13 (12 digits): weights 3,1 from the right
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}

/** -> { type, text, bits: '1010…', guards: Set of module indexes that extend down, digits: layout for text } */
function encode(raw) {
  const code = String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!code) throw new Error('No barcode value.');
  if (/^\d{11}$/.test(code)) return upcA(code + gtinCheck(code));
  if (/^\d{12}$/.test(code) && gtinCheck(code.slice(0, 11)) === code[11]) return upcA(code);
  if (/^\d{13}$/.test(code) && gtinCheck(code.slice(0, 12)) === code[12]) return ean13(code);
  return code128(code);
}

function upcA(d) {
  let bits = '101';
  for (let i = 0; i < 6; i++) bits += L[+d[i]];
  bits += '01010';
  for (let i = 6; i < 12; i++) bits += R[+d[i]];
  bits += '101';
  // guards + first/last digit bars extend down (classic UPC-A look)
  const tall = new Set();
  [[0, 10], [45, 50], [85, 95]].forEach(([a, b]) => { for (let i = a; i < b; i++) tall.add(i); });
  return { type: 'UPC-A', text: d, bits, tall, outer: [d[0], d[11]], inner: [d.slice(1, 6), d.slice(6, 11)] };
}

function ean13(d) {
  const par = EAN_PARITY[+d[0]];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? L : G)[+d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[+d[i]];
  bits += '101';
  const tall = new Set();
  [[0, 3], [45, 50], [92, 95]].forEach(([a, b]) => { for (let i = a; i < b; i++) tall.add(i); });
  return { type: 'EAN-13', text: d, bits, tall, outer: [d[0], ''], inner: [d.slice(1, 7), d.slice(7)] };
}

// Code 128 bar/space widths for values 0..106 (106 = stop)
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 ' +
  '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 ' +
  '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 ' +
  '141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 ' +
  '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 ' +
  '311141 411131 211412 211214 211232 2331112').split(' ');

function code128(text) {
  const ascii = String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 48);
  const vals = [];
  if (/^\d+$/.test(ascii) && ascii.length % 2 === 0 && ascii.length >= 4) {
    vals.push(105); // Start C: digit pairs
    for (let i = 0; i < ascii.length; i += 2) vals.push(Number(ascii.slice(i, i + 2)));
  } else {
    vals.push(104); // Start B
    for (const ch of ascii) vals.push(ch.charCodeAt(0) - 32);
  }
  let sum = vals[0];
  for (let i = 1; i < vals.length; i++) sum += vals[i] * i;
  vals.push(sum % 103, 106);
  let bits = '';
  for (const v of vals) {
    const w = C128[v];
    for (let i = 0; i < w.length; i++) bits += (i % 2 === 0 ? '1' : '0').repeat(Number(w[i]));
  }
  return { type: 'Code 128', text: ascii, bits, tall: new Set(), outer: ['', ''], inner: null };
}

/* ---------------- tiny 5x7 digit font for PNG captions ---------------- */
const FONT = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'], '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'], '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'], '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'], '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'], '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'], ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000']
};
const canDraw = s => [...s].every(c => FONT[c]);

/* ---------------- layout shared by PNG + SVG ---------------- */
function layout(enc, x = 3, barH = 70) {
  const quiet = enc.type === 'Code 128' ? 10 : 11;
  const modules = enc.bits.length + quiet * 2;
  const textScale = Math.max(1, Math.round(x * 0.75));
  const caption = enc.inner ? true : canDraw(enc.text);
  const textH = caption ? 7 * textScale + 6 : 0;
  return { quiet, modules, width: modules * x, barH, height: barH + textH + 8, textScale, caption, textTop: barH + 6 };
}

function png(raw, { x = 3, h = 70 } = {}) {
  const enc = encode(raw), lay = layout(enc, x, h);
  const W = lay.width, H = lay.height;
  const px = new Uint8Array(W * H).fill(255);
  const fill = (x0, y0, w, hh) => { for (let y = y0; y < y0 + hh; y++) for (let xx = x0; xx < x0 + w; xx++) if (xx >= 0 && xx < W && y >= 0 && y < H) px[y * W + xx] = 0; };
  for (let i = 0; i < enc.bits.length; i++) {
    if (enc.bits[i] !== '1') continue;
    const tall = enc.inner && enc.tall.has(i);
    fill((lay.quiet + i) * x, 4, x, h + (tall ? lay.textScale * 4 : 0) - (enc.inner && !tall ? 0 : 0));
  }
  const drawText = (str, centerModule) => {
    const s = lay.textScale, cw = 6 * s, w = str.length * cw - s;
    let left = Math.round(centerModule * x - w / 2);
    for (const ch of str) {
      const g = FONT[ch];
      if (g) g.forEach((row, ry) => [...row].forEach((b, rx) => { if (b === '1') fill(left + rx * s, 4 + lay.textTop + ry * s - 4, s, s); }));
      left += cw;
    }
  };
  if (lay.caption) {
    if (enc.inner) {
      const q = lay.quiet;
      if (enc.outer[0]) drawText(enc.outer[0], q - 5);
      if (enc.type === 'UPC-A') { drawText(enc.inner[0], q + 27.5); drawText(enc.inner[1], q + 67.5); }
      else { drawText(enc.inner[0], q + 24); drawText(enc.inner[1], q + 71); }
      if (enc.outer[1]) drawText(enc.outer[1], q + 95 + 5);
    } else drawText(enc.text, lay.modules / 2);
  }
  return encodePng(W, H, px);
}

function svg(raw, { x = 2, h = 60, label = '' } = {}) {
  const enc = encode(raw), lay = layout(enc, x, h);
  const W = lay.width, H = lay.height + (label ? 18 : 0);
  let rects = '';
  for (let i = 0; i < enc.bits.length;) {
    if (enc.bits[i] !== '1') { i++; continue; }
    let j = i;
    while (j < enc.bits.length && enc.bits[j] === '1' && (enc.tall.has(j) === enc.tall.has(i))) j++;
    const tall = enc.inner && enc.tall.has(i);
    rects += `<rect x="${(lay.quiet + i) * x}" y="4" width="${(j - i) * x}" height="${h + (tall ? lay.textScale * 4 : 0)}"/>`;
    i = j;
  }
  const fs = Math.round(lay.textScale * 7 * 1.25), ty = 4 + h + fs + 1;
  const t = (s, cx) => `<text x="${cx * x}" y="${ty}" text-anchor="middle">${esc(s)}</text>`;
  let text = '';
  const q = lay.quiet;
  if (enc.inner) {
    if (enc.outer[0]) text += t(enc.outer[0], q - 5);
    if (enc.type === 'UPC-A') text += t(enc.inner[0], q + 27.5) + t(enc.inner[1], q + 67.5);
    else text += t(enc.inner[0], q + 24) + t(enc.inner[1], q + 71);
    if (enc.outer[1]) text += t(enc.outer[1], q + 100);
  } else text += t(enc.text, lay.modules / 2);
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

module.exports = { encode, png, svg, gtinCheck };
