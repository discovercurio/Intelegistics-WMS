// In-memory stand-in for the Apps Script services Code.gs uses, so the real Code.gs can run under Node.
const vm = require('vm');
const fs = require('fs');

function chain() { // any formatting call returns itself; build() returns a stub
  const p = new Proxy(function () {}, { get: (t, k) => (k === 'build' ? () => ({}) : () => p), apply: () => p });
  return p;
}

function makeServices() {
  const props = {};
  const sheets = [];
  const colToNum = s => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

  class Sheet {
    constructor(name) { this.name = name; this.rows = []; this.maxRows = 1000; this.maxCols = 26; }
    setRowHeight() {} setRowHeights() {} setColumnWidth() {} setFrozenRows() {} setFrozenColumns() {} setConditionalFormatRules() {}
    getName() { return this.name; }
    setName(n) { this.name = n; }
    cell(r, c) { this.rows[r - 1] = this.rows[r - 1] || []; this.rows[r - 1][c - 1] = this.rows[r - 1][c - 1] || { v: '', f: '' }; return this.rows[r - 1][c - 1]; }
    peek(r, c) { return (this.rows[r - 1] || [])[c - 1]; }
    getLastRow() { for (let r = this.rows.length; r >= 1; r--) if ((this.rows[r - 1] || []).some(x => x && (x.v !== '' || x.f))) return r; return 0; }
    getLastColumn() { let m = 0; this.rows.forEach(row => (row || []).forEach((x, i) => { if (x && (x.v !== '' || x.f)) m = Math.max(m, i + 1); })); return m; }
    getMaxRows() { return this.maxRows; }
    getMaxColumns() { return this.maxCols; }
    insertRowsAfter(a, n) { this.maxRows += n; }
    insertColumnsAfter(a, n) { this.maxCols += n; }
    getRange(r, c, nr = 1, nc = 1) {
      if (typeof r === 'string') { const m = /^([A-Z]+)(\d+)$/.exec(r); return new Range(this, +m[2], colToNum(m[1]), 1, 1); }
      return new Range(this, r, c, nr, nc);
    }
    appendRow(arr) { const r = this.getLastRow() + 1; this.getRange(r, 1, 1, arr.length).setValues([arr]); if (r > this.maxRows) this.maxRows = r; }
    deleteRow(r) { this.rows.splice(r - 1, 1); }
    deleteRows(r, n) { this.rows.splice(r - 1, n); }
    evaluate(x, r) {
      if (!x) return '';
      if (!x.f) return x.v;
      let m;
      if (/^=IMAGE\(/.test(x.f)) return '';
      if ((m = /^=HYPERLINK\("[^"]*","([^"]*)"\)$/.exec(x.f))) return m[1];
      if ((m = /^=IF\(OR\(([A-Z]+)(\d+)="",([A-Z]+)(\d+)=""\),"",[A-Z]+\d+-[A-Z]+\d+\)$/.exec(x.f))) {
        const a = this.peek(+m[2], colToNum(m[1])), b = this.peek(+m[4], colToNum(m[3]));
        const av = a ? a.v : '', bv = b ? b.v : '';
        return av === '' || bv === '' ? '' : av - bv;
      }
      if (/^=COUNTIFS/.test(x.f)) return 0;
      return '#FORMULA';
    }
  }
  const proxyMethods = new Set(['setFontWeight', 'setBackground', 'setFontColor', 'setVerticalAlignment', 'setHorizontalAlignment', 'setNumberFormat', 'setNote', 'setDataValidation', 'setWrap', 'merge']);
  class Range {
    constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); const p = new Proxy(this, { get: (t, k) => (k in t ? (typeof t[k] === 'function' ? t[k].bind(p) : t[k]) : typeof k === 'string' ? () => p : undefined) }); return p; }
    getRow() { return this.r; } getColumn() { return this.c; } getLastRow() { return this.r + this.nr - 1; } getLastColumn() { return this.c + this.nc - 1; }
    getSheet() { return this.sh; }
    getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.evaluate(this.sh.peek(this.r + i, this.c + j), this.r + i)); out.push(row); } return out; }
    getFormulas() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) { const x = this.sh.peek(this.r + i, this.c + j); row.push(x && x.f ? x.f : ''); } out.push(row); } return out; }
    getValue() { return this.getValues()[0][0]; }
    getDisplayValue() { return String(this.getValue()); }
    setValues(vals) {
      if (vals.length !== this.nr || vals.some(r => r.length !== this.nc)) throw new Error(`setValues size mismatch: got ${vals.length}x${vals[0] && vals[0].length}, range ${this.nr}x${this.nc}`);
      vals.forEach((row, i) => row.forEach((v, j) => {
        const x = this.sh.cell(this.r + i, this.c + j);
        if (typeof v === 'string' && v.startsWith('=')) { x.f = v; x.v = ''; }
        else if (typeof v === 'string' && v.startsWith("'")) { x.f = ''; x.v = v.slice(1); }
        else if (typeof v === 'string' && /^[+\-@]/.test(v) && isNaN(Number(v))) { throw new Error('Unescaped formula-like text: ' + v); }
        else { x.f = ''; x.v = v === undefined || v === null ? '' : v; }
      }));
      return this;
    }
    setValue(v) { return this.setValues([[v]]); }
    setFormulas(f) { f.forEach((row, i) => row.forEach((v, j) => { const x = this.sh.cell(this.r + i, this.c + j); x.f = v; x.v = ''; })); return this; }
    createTextFinder(text) {
      const self = this;
      const hits = () => { const out = []; for (let i = 0; i < self.nr; i++) for (let j = 0; j < self.nc; j++) { const v = self.sh.evaluate(self.sh.peek(self.r + i, self.c + j)); if (String(v) === String(text)) out.push(new Range(self.sh, self.r + i, self.c + j, 1, 1)); } return out; };
      return { matchEntireCell() { return this; }, findNext() { return hits()[0] || null; }, findAll() { return hits(); } };
    }
  }

  const ss = {
    getSheetByName: n => sheets.find(s => s.getName() === n) || null,
    insertSheet: (n) => { const s = new Sheet(n); sheets.push(s); return s; },
    getSheets: () => sheets.slice(),
    deleteSheet: s => sheets.splice(sheets.indexOf(s), 1),
    getSpreadsheetTimeZone: () => 'America/Chicago',
    toast: () => {}
  };
  sheets.push(new Sheet('Sheet1'));

  const fmtDate = (d, tz, pat) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(d.getTime())).map(p => [p.type, p.value]));
    return pat.replace('yyyy', parts.year).replace('MM', parts.month).replace('dd', parts.day).replace(/\bM\b/, String(+parts.month)).replace(/\bd\b/, String(+parts.day));
  };

  return {
    sheets, props,
    SpreadsheetApp: { getActive: () => ss, newDataValidation: chain, newConditionalFormatRule: chain, getUi: () => { throw new Error('no UI'); } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: fmtDate, getUuid: () => require('crypto').randomUUID() },
    Session: { getScriptTimeZone: () => 'America/Chicago', getActiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ content: s, setMimeType() { return this; }, getContent() { return s; } }) },
    HtmlService: {}
  };
}

function loadGas(file) {
  const svc = makeServices();
  const ctx = vm.createContext({ ...svc, console });
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: 'Code.gs' });
  return { ctx, svc };
}

module.exports = { loadGas };
