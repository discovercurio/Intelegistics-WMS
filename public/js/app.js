// Intelegistics WMS — app shell, router and screens.
import { icon } from './icons.js?v=1.8.1';
import { call, me, login, logout, startGps, onGps, authEvents, client } from './api.js?v=1.8.1';
import { scanCode, warmUp } from './scanner.js?v=1.8.1';
import { prepareOcr, ocrState } from './ocr.js?v=1.8.1';
import { pushState, TOPICS, prefs as pushPrefs, refreshPush, turnOn, turnOff, savePush, testPush, syncPush, makeVapidKeys } from './push.js?v=1.8.1';

/* =============================== helpers =============================== */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNum = n => n !== null && n !== undefined && n !== '' && !isNaN(Number(n));
const money = n => !isNum(n) ? '—' : (Number(n) < 0 ? '−' : '') + '$' + Math.abs(Number(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyShort = n => {
  if (!isNum(n)) return '—';
  const a = Math.abs(n), s = n < 0 ? '−' : '';
  return a >= 100000 ? `${s}$${Math.round(a / 1000)}k` : a >= 10000 ? `${s}$${(a / 1000).toFixed(1)}k` : `${s}$${a.toLocaleString('en-US', { maximumFractionDigits: a >= 1000 ? 0 : 2 })}`;
};
const compact = n => !isNum(n) ? '—' : Math.abs(n) >= 1000 ? '$' + (n / 1000).toFixed(Math.abs(n) >= 10000 ? 0 : 1) + 'k' : '$' + Math.round(n);
const signed = n => !isNum(n) ? '—' : (n > 0 ? '+' : '') + money(n);
const parseMoney = s => { const t = String(s ?? '').replace(/[$,\s]/g, ''); if (t === '') return null; const n = Number(t); return isNaN(n) ? NaN : Math.round(n * 100) / 100; };
const fmtWhen = iso => {
  if (!iso) return '';
  const d = new Date(iso); if (isNaN(d)) return String(iso);
  const now = new Date(), t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today ${t}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${t}`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) }) + ' ' + t;
};
const fmtAgo = iso => {
  const ms = Date.now() - new Date(iso).getTime();
  if (!iso || isNaN(ms)) return '';
  if (ms < 60000) return 'now';
  if (ms < 3600000) return Math.floor(ms / 60000) + 'm';
  if (ms < 86400000) return Math.floor(ms / 3600000) + 'h';
  return Math.floor(ms / 86400000) + 'd';
};
const normCode = c => String(c || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().toLowerCase();
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('wms.' + k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wms.' + k, JSON.stringify(v)); } catch { /* private mode */ } }
};
const isAuctionId = c => /^\d{5,12}$/.test(c);     // sliBuy Auction ID or Home Depot SKU
const isHdSku = c => /^100\d{7}$/.test(String(c || ''));
const MODES = {
  slibuy: { name: 'sliBuy', short: 'sliBuy' },
  homedepot: { name: 'Home Depot', short: 'Home Depot' }
};
const scanMode = () => (MODES[store.get('scanMode', 'slibuy')] ? store.get('scanMode', 'slibuy') : 'slibuy');
const CONDITIONS = ['Factory Sealed', 'New – Open Box', 'Appears New', 'Used – Good', 'Used – Fair', 'Damaged Box', 'Damaged', 'Missing Parts', 'For Parts / Not Working'];
const STATUS_CLASS = s => 'st-' + (s ? s.replace(/\s/g, '') : 'NotAdded');
const statusChip = s => `<span class="chip ${STATUS_CLASS(s)}">${esc(s || 'Not Added')}</span>`;

/* =============================== app state =============================== */
const S = { user: null, locations: store.get('locations', []), locAt: 0, viewToken: 0, inv: null, invAt: 0 };

const ROUTES = {
  home: { title: 'Home', icon: 'home', render: viewHome },
  lookup: { section: 'WMS', title: 'Look up', icon: 'search', desc: 'sliBuy details + inventory status', render: (r, a, b) => viewFlow(r, 'lookup', a, b) },
  inventory: { section: 'WMS', title: 'Inventory', icon: 'inventory', desc: 'Browse the Inventory tab by status', render: viewInventory },
  receive: { section: 'WMS', title: 'Receive', icon: 'receive', desc: 'Add to inventory · optional location', render: (r, a, b) => viewFlow(r, 'receive', a, b) },
  move: { section: 'WMS', title: 'Move', icon: 'move', desc: 'Pick a location · move many items at once', render: viewMove },
  dispose: { section: 'WMS', title: 'Dispose', icon: 'dispose', desc: 'Mark destroyed · sold $0', render: (r, a, b) => viewFlow(r, 'dispose', a, b) },
  list: { section: 'Market', title: 'List', icon: 'list', desc: 'Mark as listed for sale', render: (r, a, b) => viewFlow(r, 'list', a, b) },
  pending: { section: 'Market', title: 'Pending sale', icon: 'pending', desc: 'Sale agreed · notifies the team', render: (r, a, b) => viewFlow(r, 'pending', a, b) },
  sell: { section: 'Market', title: 'Sell', icon: 'sell', desc: 'Record a sale amount', render: (r, a, b) => viewFlow(r, 'sell', a, b) },
  scrap: { section: 'Market', title: 'Scrapped', icon: 'scrap', desc: 'Record a scrap amount', render: (r, a, b) => viewFlow(r, 'scrap', a, b) },
  bulk: { section: 'Admin', title: 'Bulk receive', icon: 'bulk', desc: 'Paste Auction IDs · receive them all', render: viewBulk },
  locations: { section: 'Admin', title: 'Locations', icon: 'locations', desc: 'Add locations · set barcodes', render: viewLocations },
  sales: { section: 'Admin', title: 'Sales', icon: 'sales', desc: 'Gross & net · 7 / 30 / 90 days', render: viewSales },
  settings: { section: 'Settings', title: 'Settings', icon: 'settings', desc: 'Scanner mode: sliBuy or Home Depot', render: viewSettings }
};

/* =============================== shell =============================== */
const view = $('#view');
const drawer = $('#drawer'), scrim = $('#scrim');

function buildDrawer() {
  let html = '', sec = '';
  html += navItem('home');
  for (const [k, r] of Object.entries(ROUTES)) {
    if (k === 'home') continue;
    if (r.section !== sec) { sec = r.section; html += `<div class="drawer-sec">${sec}</div>`; }
    html += navItem(k);
  }
  $('#drawerBody').innerHTML = html;
}
function navItem(k) {
  const r = ROUTES[k];
  return `<a class="nav-item" data-route="${k}" href="#/${k}"><span class="ni">${icon(r.icon)}</span><span><b>${r.title}</b>${r.desc ? `<small>${r.desc}</small>` : ''}</span></a>`;
}
function openDrawer() {
  scrim.hidden = false; requestAnimationFrame(() => scrim.classList.add('show'));
  drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); $('#menuBtn').setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
  scrim.classList.remove('show'); drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); $('#menuBtn').setAttribute('aria-expanded', 'false');
  setTimeout(() => { if (!drawer.classList.contains('open')) scrim.hidden = true; }, 220);
}
$('#menuBtn').innerHTML = icon('menu');
$('#menuBtn').onclick = () => drawer.classList.contains('open') ? closeDrawer() : openDrawer();
scrim.onclick = closeDrawer;
$('#logoutBtn').innerHTML = icon('logout') + 'Sign out';
$('#logoutBtn').onclick = doLogout;
$('#avatarBtn').onclick = accountSheet;
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeDrawer(); closeSheet(); } });

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  return { name: ROUTES[parts[0]] ? parts[0] : 'home', args: parts.slice(1).filter(Boolean) };
}
function go(path) { if (location.hash === '#/' + path) route(); else location.hash = '#/' + path; }

function route() {
  if (!S.user) return;
  const { name, args } = parseHash();
  const r = ROUTES[name];
  closeDrawer(); closeSheet(true);
  $('#pageTitle').textContent = r.title;
  document.title = `${r.title} · Intelegistics WMS`;
  $$('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.route === name));
  S.viewToken++;
  view.innerHTML = '';
  window.scrollTo(0, 0);
  r.render(view, ...args);
}
window.addEventListener('hashchange', route);
const current = () => S.viewToken;
const stale = token => token !== S.viewToken;

/* =============================== toast / sheet / lightbox =============================== */
let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('err', err); t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), err ? 4200 : 2400);
}

const sheet = $('#sheet'), sheetScrim = $('#sheetScrim');
let sheetResolve = null;
function openSheet(html) {
  $('#sheetBody').innerHTML = html;
  sheetScrim.hidden = false; sheet.hidden = false;
  requestAnimationFrame(() => { sheetScrim.classList.add('show'); sheet.classList.add('show'); });
  return $('#sheetBody');
}
function closeSheet(instant) {
  if (sheet.hidden) return;
  sheet.classList.remove('show'); sheetScrim.classList.remove('show');
  const r = sheetResolve; sheetResolve = null; r?.(false);
  const hide = () => { sheet.hidden = true; sheetScrim.hidden = true; };
  instant ? hide() : setTimeout(hide, 230);
}
sheetScrim.onclick = () => closeSheet();
function confirmSheet({ title, body = '', ok = 'Confirm', danger = false, cancel = 'Cancel' }) {
  return new Promise(resolve => {
    const b = openSheet(`<h2>${esc(title)}</h2><p>${body}</p><div class="btn-row"><button class="btn" data-no>${esc(cancel)}</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${esc(ok)}</button></div>`);
    sheetResolve = resolve;
    $('[data-no]', b).onclick = () => closeSheet();
    $('[data-yes]', b).onclick = () => { sheetResolve = null; closeSheet(); resolve(true); };
  });
}
function showPhoto(src) {
  if (!src) return;
  $('#lightboxImg').src = src; $('#lightbox').hidden = false;
}
$('#lightboxClose').innerHTML = icon('close');
$('#lightbox').onclick = () => { $('#lightbox').hidden = true; $('#lightboxImg').src = ''; };

function busyBtn(btn, on, label) {
  if (on) { btn.dataset.label = btn.innerHTML; btn.innerHTML = `<span class="spin"></span>${esc(label || 'Saving…')}`; btn.disabled = true; }
  else { btn.innerHTML = btn.dataset.label || btn.innerHTML; btn.disabled = false; }
}
const notice = (kind, html) => `<div class="notice ${kind}">${icon(kind === 'ok' ? 'check' : kind === 'info' ? 'info' : 'alert')}<div>${html}</div></div>`;
const skeleton = (n = 1, h = 150) => Array.from({ length: n }, () => `<div class="skel" style="height:${h}px;margin-bottom:12px"></div>`).join('');

/* =============================== auth =============================== */
const loginEl = $('#login'), appEl = $('#app');
$('#pwToggle').innerHTML = icon('eye');
$('#pwToggle').onclick = () => {
  const p = $('#loginPass'), show = p.type === 'password';
  p.type = show ? 'text' : 'password';
  $('#pwToggle').innerHTML = icon(show ? 'eyeOff' : 'eye');
  $('#pwToggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
};
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const u = $('#loginUser').value.trim(), p = $('#loginPass').value, btn = $('#loginBtn'), err = $('#loginError');
  err.textContent = '';
  if (!u || !p) { err.textContent = 'Enter your username and password.'; return; }
  startGps(); // ask for location now (user gesture) so the sign-in is logged with it
  busyBtn(btn, true, 'Signing in…');
  try {
    const user = await login(u, p);
    $('#loginPass').value = '';
    startApp(user);
  } catch (ex) { err.textContent = ex.message; }
  finally { busyBtn(btn, false); }
};

function showLogin(message) {
  S.user = null;
  appEl.hidden = true; loginEl.hidden = false; $('#splash').hidden = true;
  $('#loginError').textContent = message || '';
  setTimeout(() => { if (!$('#loginUser').value) $('#loginUser').focus({ preventScroll: true }); }, 50);
}
authEvents.addEventListener('signedout', () => { closeSheet(true); showLogin('Your session ended. Please sign in again.'); });

function drawerUser() { $('#drawerUser').textContent = `Signed in as ${S.user} · Scanner: ${MODES[scanMode()].name}`; }

function startApp(user) {
  S.user = user;
  loginEl.hidden = true; $('#splash').hidden = true; appEl.hidden = false;
  drawerUser();
  $('#avatarBtn').textContent = user.slice(0, 1);
  buildDrawer();
  startGps();
  warmUp(scanMode());
  loadLocations().catch(() => {});
  refreshPush().then(syncPush).catch(() => {});   // notification state for this phone (quiet)
  if (!location.hash || location.hash === '#' || location.hash === '#/') history.replaceState(null, '', '#/home');
  route();
}

async function doLogout() {
  closeDrawer(); closeSheet(true);
  await logout();
  showLogin('');
  history.replaceState(null, '', '#/home');
}

onGps((g, fix) => {
  const el = $('#gpsLine');
  const text = { on: `Location on${fix ? ` · ±${Math.round(fix.acc)} m` : ''}`, waiting: 'Getting location…', denied: 'Location blocked — actions are logged without GPS',
    unavailable: 'Location unavailable', off: 'Location off' }[g.state];
  el.className = 'gps-line ' + (g.state === 'on' ? 'on' : g.state === 'denied' || g.state === 'unavailable' ? 'off' : '');
  el.innerHTML = `<i></i>${text}`;
});

let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; });

function accountSheet() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const install = client.standalone ? '' : installEvt
    ? `<button class="btn btn-block" data-install style="margin-bottom:10px">${icon('plus')}Install app on this phone</button>`
    : `<div class="notice info" style="margin-bottom:12px">${icon('info')}<div>${ios
      ? 'Install as an app: tap <b>Share</b> <span aria-hidden="true">⬆︎</span> → <b>Add to Home Screen</b>. It opens full-screen with no browser bars.'
      : 'Install as an app: browser menu <b>⋮</b> → <b>Add to Home screen</b> / <b>Install app</b>.'}</div></div>`;
  const b = openSheet(`<h2>${esc(S.user)}</h2><p>${client.standalone ? 'Running as an installed app.' : 'Running in the browser.'}</p>
    ${install}<button class="btn btn-block" data-refresh style="margin-bottom:10px">${icon('refresh')}Reload app</button>
    <button class="btn btn-ghost btn-block" data-out>${icon('logout')}Sign out</button>`);
  $('[data-out]', b).onclick = doLogout;
  $('[data-refresh]', b).onclick = () => location.reload();
  const ib = $('[data-install]', b);
  if (ib) ib.onclick = async () => { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; closeSheet(); };
}

/* =============================== locations cache =============================== */
async function loadLocations(force = false) {
  if (!force && S.locAt && Date.now() - S.locAt < 60000) return S.locations;
  const r = await call('locations');
  S.locations = r.locations || [];
  S.locAt = Date.now();
  store.set('locations', S.locations);
  return S.locations;
}
const locByShort = s => S.locations.find(l => l.short.toLowerCase() === String(s || '').toLowerCase());
const locByCode = c => { const n = normCode(c); return n ? S.locations.find(l => l.code && normCode(l.code) === n) : null; };
/** Scanner check for Auction ID barcodes (both they and location labels are Code 128). */
const itemCheck = c => {
  if (isAuctionId(c)) return true;
  const l = locByCode(c);
  return l ? `That’s the label for location ${l.short} — scan the item’s Auction ID.` : `That barcode (${c}) isn’t an Auction ID.`;
};

/** Scans an item in the current scanner mode -> { code, verified } | { type } | null. */
function scanItem(title, { lastDone = '' } = {}) {
  const done = c => (lastDone && c === lastDone ? { msg: `${lastDone} is done ✓ — scan the next ${scanMode() === 'homedepot' ? 'label' : 'item'}`, quiet: true } : true);
  if (scanMode() === 'homedepot') {
    return scanCode({ kind: 'hd', title, hint: lastDone ? `${lastDone} done ✓ — fit the next label in the box` : '',
      validate: c => (isHdSku(c) ? done(c) : `That isn’t a Home Depot SKU (${c}).`) });
  }
  return scanCode({ kind: 'item', title, hint: lastDone ? `${lastDone} done ✓ — scan the next item` : '',
    validate: c => (itemCheck(c) !== true ? itemCheck(c) : done(c)) });
}

/** Condition dropdown (Home Depot receive) with an "Other…" text box. Returns { html, wire(root, onChange), value(root) }. */
function conditionPicker(id, value, label = 'Condition') {
  const known = CONDITIONS.includes(value), other = value && !known;
  const html = `<div class="field"><span>${esc(label)}</span>
    <select class="input" id="${id}"><option value="">— Choose condition —</option>${CONDITIONS.map(c => `<option ${c === value ? 'selected' : ''}>${esc(c)}</option>`).join('')}<option value="__other" ${other ? 'selected' : ''}>Other…</option></select>
    <input class="input" id="${id}Other" placeholder="Describe the condition" style="margin-top:8px" value="${other ? esc(value) : ''}" ${other ? '' : 'hidden'} maxlength="60"></div>`;
  const val = root => { const v = $('#' + id, root).value; return v === '__other' ? $('#' + id + 'Other', root).value.trim() : v; };
  const wire = (root, onChange) => {
    const sel = $('#' + id, root), oth = $('#' + id + 'Other', root);
    sel.onchange = () => { oth.hidden = sel.value !== '__other'; if (!oth.hidden) oth.focus(); onChange?.(val(root)); };
    oth.oninput = () => onChange?.(val(root));
  };
  return { html, wire, value: val };
}

/** Scans a location barcode -> location object, or null. */
async function scanLocation(title = 'Scan location') {
  let refreshed = false;
  const res = await scanCode({
    kind: 'location', title, hint: 'Line up the location barcode in the box',
    validate: code => {
      if (locByCode(code)) return true;
      if (isAuctionId(code)) return `That’s Auction ID ${code} — scan the location label.`;
      if (!refreshed) { refreshed = true; loadLocations(true).catch(() => {}); }
      return `Barcode ${code} isn’t assigned to a location (Admin › Locations).`;
    }
  });
  return res && res.code ? locByCode(res.code) : null;
}

/** <select> of locations + scan button. Returns { html, wire(root, onChange) }. */
function locationPicker(id, value, label = 'Location', { none = '— No location —' } = {}) {
  const opts = S.locations.map(l => `<option value="${esc(l.short)}" ${l.short.toLowerCase() === String(value || '').toLowerCase() ? 'selected' : ''}>${esc(l.short)}${l.long ? ' — ' + esc(l.long) : ''}</option>`).join('');
  const html = `<div class="field"><span>${esc(label)}</span>
    <div class="loc-pick"><select class="input" id="${id}" aria-label="${esc(label)}"><option value="">${esc(none)}</option>${opts}</select>
    <button type="button" class="btn" id="${id}Scan" aria-label="Scan location barcode">${icon('scan')}</button></div>
    <div class="loc-desc" id="${id}Desc"></div>
    ${S.locations.length ? '' : `<p class="hint">No locations yet — add them in <a href="#/locations/new">Admin › Locations</a>.</p>`}</div>`;
  const wire = (root, onChange) => {
    const sel = $('#' + id, root), desc = $('#' + id + 'Desc', root);
    const show = () => { const l = locByShort(sel.value); desc.textContent = l ? [l.long, l.address, `${l.count ?? 0} item${l.count === 1 ? '' : 's'} here`].filter(Boolean).join(' · ') : ''; };
    sel.onchange = () => { show(); onChange?.(sel.value); };
    $('#' + id + 'Scan', root).onclick = async () => {
      const l = await scanLocation();
      if (!l) return;
      if (![...sel.options].some(o => o.value === l.short)) sel.insertAdjacentHTML('beforeend', `<option value="${esc(l.short)}">${esc(l.short)}</option>`);
      sel.value = l.short; show(); onChange?.(sel.value);
      toast(`Location ${l.short}`);
    };
    show();
  };
  return { html, wire };
}

/* =============================== HOME =============================== */
async function viewHome(root) {
  const token = current();
  const now = new Date();
  const tiles = ['receive', 'move', 'dispose', 'list', 'sell', 'scrap', 'locations', 'sales'];
  root.innerHTML = `
    <div class="hello"><h1>Hi, ${esc(S.user)}</h1><p>${now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>
    <button class="hero-scan" id="heroScan"><span class="hs-ic">${icon('scan')}</span><span><b>Scan to look up</b><small>${scanMode() === 'homedepot' ? 'Home Depot label → SKU → homedepot.com + inventory' : 'Auction ID → sliBuy + inventory status'}</small></span></button>
    <div class="stats" id="stats">${Array.from({ length: 4 }, () => '<div class="stat skel" style="height:86px"></div>').join('')}</div>
    <div id="homeNotice"></div>
    <div class="section-label">Quick actions</div>
    <div class="tiles">${tiles.map(k => `<a class="tile" href="#/${k}"><span class="ti">${icon(ROUTES[k].icon)}</span>${ROUTES[k].title}</a>`).join('')}</div>
    <div class="section-label">Recent activity</div>
    <div class="card" id="feed">${skeleton(1, 120)}</div>`;
  $('#heroScan').onclick = async () => {
    const res = await scanItem('Look up');
    if (res?.code) go('lookup/' + res.code + (res.verified === false ? '/check' : ''));
    else if (res?.type) go('lookup');
  };
  try {
    const s = await call('summary');
    if (stale(token)) return;
    const wk = s.week || {};
    $('#stats').innerHTML = `
      <div class="stat"><div class="k">On hand</div><div class="v">${s.onHand}</div><div class="s">${compact(s.stockCost)} cost · ${compact(s.stockMsrp)} MSRP</div></div>
      <div class="stat"><div class="k">Listed</div><div class="v">${s.counts.Listed}</div><div class="s">${s.counts.Stocked} stocked${s.counts.Pending ? ` · <a href="#/inventory/Pending">${s.counts.Pending} pending</a>` : ''}</div></div>
      <div class="stat"><div class="k">Gross · 7d</div><div class="v">${moneyShort(wk.gross)}</div><div class="s">${wk.sold || 0} sold · ${wk.scrapped || 0} scrapped</div></div>
      <div class="stat"><div class="k">Net · 7d</div><div class="v ${wk.net < 0 ? 'neg' : wk.net > 0 ? 'pos' : ''}">${moneyShort(wk.net)}</div><div class="s">after ${moneyShort(wk.cogs)} cost</div></div>`;
    $$('#stats .stat').forEach((el, i) => { el.style.cursor = 'pointer'; el.onclick = ev => { if (!ev.target.closest('a')) go(['inventory/Stocked', 'inventory/Listed', 'sales', 'sales'][i]); }; });
    if (s.unassigned) $('#homeNotice').innerHTML = `<div style="margin-top:12px">${notice('warn', `<b>${s.unassigned}</b> item${s.unassigned === 1 ? ' has' : 's have'} no location. Use <a href="#/move/unassigned">Move</a> to shelve ${s.unassigned === 1 ? 'it' : 'them'}.`)}</div>`;
    $('#feed').innerHTML = s.recent.length ? `<ul class="feed">${s.recent.map(feedRow).join('')}</ul>` : '<div class="empty">No activity yet. Receive your first item to get started.</div>';
  } catch (e) {
    if (stale(token)) return;
    $('#stats').innerHTML = '';
    $('#feed').innerHTML = `<div class="pad">${notice('err', esc(e.message))}</div>`;
  }
}

const ACTION_ICON = { Receive: 'receive', Move: 'move', Dispose: 'dispose', List: 'list', Sell: 'sell', Scrap: 'scrap', Lookup: 'search', Login: 'login', Logout: 'logout',
  'Login Failed': 'alert', 'Location Add': 'locations', 'Location Edit': 'locations', 'Location Delete': 'locations', 'Status (sheet)': 'edit', 'Sheet Edit': 'edit' };
function feedRow(r) {
  const what = [r.id ? `#${r.id}` : '', r.from && r.to ? `${r.from} → ${r.to}` : r.to ? `→ ${r.to}` : '', isNum(r.amount) ? money(r.amount) : ''].filter(Boolean).join(' · ');
  const link = r.id ? ` onclick="location.hash='#/lookup/${esc(r.id)}'" style="cursor:pointer"` : '';
  return `<li${link}><span class="fi">${icon(ACTION_ICON[r.action] || 'clock')}</span><span class="ft"><b>${esc(r.action)}</b> · ${esc(r.user || '—')}${r.result && r.result !== 'OK' ? ` <span class="neg">(${esc(r.result)})</span>` : ''}<div>${esc(what || r.details)}</div></span><span class="fa">${fmtAgo(r.at)}</span></li>`;
}

/* =============================== ITEM FLOWS =============================== */
const FLOW = {
  lookup: { verb: 'Look up' },
  receive: { verb: 'Receive', rapid: true },
  dispose: { verb: 'Dispose' },
  list: { verb: 'List' },
  pending: { verb: 'Mark pending' },
  sell: { verb: 'Sell' },
  scrap: { verb: 'Scrap' }
};

function viewFlow(root, kind, argId, flag) {
  const R = ROUTES[kind], F = FLOW[kind];
  const rapidKey = 'rapid.' + kind;
  const hdMode = scanMode() === 'homedepot';
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon(R.icon)}</div><div><h1>${R.title}</h1><p>${flowIntro(kind)}</p></div></div>
    <div class="card scanbox">
      <button class="scan-btn" id="scanBtn">${icon('scan')}${hdMode ? 'Scan Home Depot label' : 'Scan Auction ID'}</button>
      <form class="manual" id="manualForm" autocomplete="off">
        <input id="manualId" inputmode="numeric" pattern="[0-9]*" placeholder="${hdMode ? 'or type the SKU' : 'or type the Auction ID / SKU'}" aria-label="Auction ID or SKU" enterkeyhint="go">
        <button class="btn" type="submit">Go</button>
      </form>
      <div class="mode-line">Scanner: <b>${MODES[scanMode()].name}</b> · <a href="#/settings">change</a></div>
      ${F.rapid ? `<label class="switch rapid"><span><b>Rapid receive</b><small>${hdMode
        ? 'Receive each label instantly with the condition and location below, then reopen the camera.' : 'Receive each scan instantly at the sliBuy winning bid, then reopen the camera.'}</small></span><input type="checkbox" id="rapid" ${store.get(rapidKey, false) ? 'checked' : ''}></label>` : ''}
    </div>
    <div id="sticky"></div>
    <div id="flowOut" style="margin-top:14px"></div>`;

  const st = { kind, data: null, verified: true };
  const out = $('#flowOut'), token0 = current();
  const rapidEl = $('#rapid');
  if (rapidEl) rapidEl.onchange = () => { store.set(rapidKey, rapidEl.checked); renderSticky(); };
  const rapidOn = () => !!(rapidEl && rapidEl.checked);

  // Rapid mode needs its target chosen before scanning: show the pickers above the results.
  function renderSticky() {
    const box = $('#sticky');
    if (!rapidOn()) { box.innerHTML = ''; return; }
    const key = kind === 'receive' ? 'sticky.receive' : 'sticky.move';
    const p = locationPicker('rapidLoc', store.get(key, ''), kind === 'receive' ? 'Receive into' : 'Move to', { none: kind === 'receive' ? '— No location —' : '— Choose —' });
    const cond = kind === 'receive' && hdMode ? conditionPicker('rapidCond', store.get('sticky.hdCondition', ''), 'Condition for every label') : null;
    box.innerHTML = `<div class="card pad" style="margin-top:12px">${p.html}${cond ? cond.html : ''}</div>`;
    p.wire(box, v => store.set(key, v));
    if (cond) cond.wire(box, v => store.set('sticky.hdCondition', v));
  }
  renderSticky();

  let lastDone = '';   // in rapid mode the label you just did is usually still in view: ignore it
  const startScan = async () => {
    const res = await scanItem(R.title, { lastDone: rapidOn() ? lastDone : '' });
    if (res?.code) load(res.code, res.verified !== false);
    else if (res?.type) $('#manualId').focus();
  };
  $('#scanBtn').onclick = startScan;
  $('#manualForm').onsubmit = e => {
    e.preventDefault();
    const id = $('#manualId').value.replace(/\D/g, '');
    if (!isAuctionId(id)) { toast('Enter a numeric Auction ID or a 10-digit Home Depot SKU.', true); return; }
    $('#manualId').blur();
    load(id, true);
  };

  async function load(id, verified = true) {
    const token = current();
    $('#manualId').value = id;
    st.verified = verified;
    out.innerHTML = skeleton(1, 210) + skeleton(1, 140);
    if (kind !== 'lookup') loadLocations().catch(() => {});
    try {
      const data = await call('lookup', { id, quiet: kind !== 'lookup' });
      if (stale(token)) return;
      st.data = data;
      if (kind !== 'lookup') await loadLocations().catch(() => {});
      if (stale(token)) return;
      renderItem();
      if (rapidOn()) tryRapid();
      else out.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      if (stale(token)) return;
      out.innerHTML = notice('err', esc(e.message)) + `<button class="btn btn-block" style="margin-top:10px" id="retry">${icon('refresh')}Try again</button>`;
      $('#retry').onclick = () => load(id, verified);
    }
  }

  function renderItem(doneHtml = '') {
    const d = st.data;
    const ocrNote = !doneHtml && !st.verified
      ? notice('warn', `The label reader read <b class="mono">${esc(d.id)}</b> only once. Check it against the tag before saving.`) + '<div style="height:12px"></div>' : '';
    out.innerHTML = doneHtml + ocrNote + itemCard(d) + `<div id="panel" style="margin-top:12px"></div>`;
    $$('[data-photo]', out).forEach(el => el.onclick = () => showPhoto(el.dataset.photo));
    const panel = $('#panel');
    if (doneHtml) {
      panel.innerHTML = `<div class="btn-row"><button class="btn btn-primary btn-lg" id="next">${icon('scan')}Scan next</button></div>
        <div class="btn-row" style="margin-top:10px"><a class="btn" href="#/lookup/${d.id}">${icon('search')}Look up</a><button class="btn" id="again">${icon('refresh')}Same item again</button></div>`;
      $('#next').onclick = startScan;
      $('#again').onclick = () => { renderItem(); };
      return;
    }
    PANELS[kind](panel, st, { submit, startScan });
  }

  async function submit(action, payload, btn, label) {
    const token = current();
    if (btn) busyBtn(btn, true, label);
    try {
      const res = await call(action, payload);
      if (stale(token)) return;
      const before = st.data.item;
      st.data = { ...st.data, item: res.item || st.data.item };
      if (action !== 'lookup') { S.locAt = 0; S.invAt = 0; } // counts changed
      navigator.vibrate?.(40);
      lastDone = st.data.id;
      st.verified = true;
      renderItem(doneCard(action, st.data, before, res));
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (rapidOn()) setTimeout(() => { if (!stale(token)) startScan(); }, 900);
    } catch (e) {
      if (stale(token)) return;
      if (btn) busyBtn(btn, false);
      toast(e.message, true);
      const err = $('#panelErr'); if (err) err.innerHTML = notice('err', esc(e.message));
    }
  }

  function tryRapid() {
    const d = st.data, item = d.item, e = ext(d);
    const key = kind === 'receive' ? 'sticky.receive' : 'sticky.move';
    const loc = store.get(key, '');
    const pause = msg => {
      toast(msg, true);
      navigator.vibrate?.([60, 80, 60]);
      $('#panel')?.insertAdjacentHTML('afterbegin', notice('warn', '<b>Rapid mode paused:</b> ' + esc(msg)) + '<div style="height:10px"></div>');
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (kind === 'receive') {
      if (item) return pause(`Already in inventory (${item.status}${item.location ? ' at ' + item.location : ''}). Check it, then tap the button below.`);
      if (loc && !locByShort(loc)) return pause(`Location ${loc} no longer exists.`);
      if (e.source === 'Home Depot') {
        const cond = store.get('sticky.hdCondition', '');
        if (!st.verified) return pause(`The SKU was read only once (${d.id}). Check it against the tag, then tap Receive.`);
        if (!cond) return pause('Choose the condition at the top first.');
        if (!e.found) return pause(e.ok ? 'Home Depot doesn’t know this SKU — check the number.' : 'Couldn’t get the Home Depot details — check it, then tap Receive.');
        return submit('receive', { id: d.id, location: loc, condition: cond, item: e.snapshot });
      }
      if (e.winningBid === null) return pause(e.live ? 'This auction is still live on sliBuy — enter what you paid.' : 'No sliBuy winning bid found — enter the purchase price.');
      submit('receive', { id: d.id, location: loc, purchasePrice: e.winningBid, item: e.snapshot });
    }
  }

  if (argId && isAuctionId(String(argId))) load(String(argId), flag !== 'check');
}

function flowIntro(kind) {
  const what = scanMode() === 'homedepot' ? 'a Home Depot label' : 'an item';
  return {
    lookup: `Scan ${what} to see its ${scanMode() === 'homedepot' ? 'Home Depot' : 'sliBuy'} listing and where it stands in inventory.`,
    receive: `Scan ${what} to add it to inventory. Optionally scan a location barcode.`,
    dispose: 'Marks the item Destroyed and records $0 sold.',
    list: 'Marks the item Listed (overwrites its status).',
    pending: `Scan ${what} when a sale is agreed. It stays on hand until you record the sale, and the team gets a notification.`,
    sell: `Scan ${what} and enter what it sold for.`,
    scrap: `Scan ${what} and enter what it was scrapped for.`
  }[kind];
}

/* ---------- one shape for sliBuy and Home Depot product data ---------- */
function hdSnapshot(h) {
  const facts = [h.model ? 'Model ' + h.model : '', h.upc ? 'UPC ' + h.upc : ''].filter(Boolean).join(' · ');
  const description = [facts, h.description, ...(h.highlights || []).map(x => '• ' + x)].filter(Boolean).join('\n');
  return { source: 'Home Depot', title: h.title, msrp: h.price, image: h.image, productId: h.itemId, description, link: h.url };
}

function ext(d) {
  if (d.source === 'Home Depot' || d.hd) {
    const h = d.hd || {}, found = !!h.found;
    return {
      source: 'Home Depot', ok: h.ok !== false, found, blocked: !!h.blocked, error: h.error || '',
      title: h.title || '', image: h.image || '', condition: '', msrp: found ? h.price : null,
      url: h.url || `https://www.homedepot.com/s/${d.id}`, linkLabel: 'Open on Home Depot',
      description: h.description || '', highlights: h.highlights || [],
      fact: h.ok === false ? { label: 'Home Depot', value: 'Unavailable', sub: h.blocked ? 'blocked the lookup' : 'didn’t answer' }
        : !found ? { label: 'Home Depot', value: 'Not found', sub: '' }
        : { label: 'Home Depot price', value: money(h.price), sub: [h.model ? 'Model ' + esc(h.model) : '', h.discontinued ? 'discontinued' : ''].filter(Boolean).join(' · ') },
      live: false, winningBid: null,
      snapshot: found ? hdSnapshot(h) : { source: 'Home Depot' }
    };
  }
  const s = d.slibuy || {};
  return {
    source: 'sliBuy', ok: s.ok !== false, found: !!s.found, blocked: false, error: s.error || '',
    title: s.title || '', image: s.image || '', condition: s.condition || '', msrp: s.found ? s.msrp : null,
    url: `https://www.slibuy.com/search?searchbar=${d.id}`, linkLabel: 'Open on sliBuy', description: '', highlights: [],
    fact: sliLine(d.slibuy), live: s.status === 'live', status: s.status, price: s.price,
    winningBid: s.status === 'sold' && isNum(s.price) ? Number(s.price) : null,
    snapshot: s.found ? { source: 'sliBuy', title: s.title, condition: s.condition, msrp: s.msrp, price: s.price, image: s.image, productId: s.productId, location: s.location } : undefined
  };
}
const snapshotOf = d => ext(d).snapshot;

/** When Home Depot doesn't return a product: exactly what it answered, with a Copy button (to troubleshoot). */
function hdDetails(d) {
  const h = d.hd;
  if (!h || h.found || !Array.isArray(h.trace)) return '';
  const lines = h.trace.map((t, i) => `${i + 1}. ${t.step}${t.url ? ' GET ' + t.url : ''}${t.status ? ' → HTTP ' + t.status : ''}${t.location ? ' → ' + t.location : ''}` +
    `${t.title ? ' “' + t.title + '”' : ''}${t.bytes ? ' (' + t.bytes + ' bytes)' : ''}${t.akamai ? ' [Akamai]' : ''}${t.note ? ' — ' + t.note : ''}${t.error ? ' — ' + t.error : ''}`);
  const last = [...h.trace].reverse().find(t => t.snippet);
  const text = [`Home Depot lookup for ${h.sku} at ${h.checkedAt}${h.ranFrom ? ' from Vercel ' + h.ranFrom : ''}`, h.error ? 'Result: ' + h.error : 'Result: no product found', ...lines, last ? '\nStart of the last page:\n' + last.snippet : ''].join('\n');
  return `<details class="card trace"><summary>What Home Depot sent back</summary><pre>${esc(text)}</pre><button type="button" class="btn btn-sm" data-copy>${icon('check')}Copy</button></details>`;
}
function wireCopy(root) {
  $$('[data-copy]', root).forEach(b => b.onclick = async () => {
    const t = b.previousElementSibling.textContent;
    try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Couldn’t copy — select the text instead', true); }
  });
}

function sliLine(s) {
  if (!s) return { label: 'sliBuy', value: '—', sub: '' };
  if (s.ok === false) return { label: 'sliBuy', value: 'Unavailable', sub: 'couldn’t reach sliBuy' };
  if (!s.found) return { label: 'sliBuy', value: 'Not found', sub: '' };
  const bids = isNum(s.bids) ? `${s.bids} bid${s.bids == 1 ? '' : 's'}` : '';
  if (s.status === 'live') return { label: 'sliBuy · live', value: money(s.price), sub: [bids, s.end ? 'ends ' + fmtWhen(s.end) : ''].filter(Boolean).join(' · ') };
  if (s.status === 'sold') return { label: 'sliBuy · won', value: money(s.price), sub: [bids, s.end ? fmtWhen(s.end) : ''].filter(Boolean).join(' · ') };
  if (s.status === 'no-bids') return { label: 'sliBuy · ended', value: 'No bids', sub: money(s.price) };
  return { label: 'sliBuy', value: money(s.price), sub: s.priceLabel || '' };
}

function itemCard(d) {
  const it = d.item, e = ext(d);
  const img = (it && it.image) || e.image || '';
  const title = (it && it.title) || e.title || (e.ok ? `Not found on ${e.source}` : `${e.source} didn’t answer — details unavailable`);
  const cond = (it && it.condition) || e.condition || '';
  const loc = it && it.location ? locByShort(it.location) : null;
  const msrp = (it && isNum(it.msrp) ? it.msrp : null) ?? e.msrp;
  const hd = e.source === 'Home Depot';
  const facts = [
    [e.fact.label, e.fact.value, e.fact.sub],
    ['MSRP', money(msrp), hd && it ? 'saved from Home Depot' : ''],
    ['Purchase', it ? money(it.purchasePrice) : '—', ''],
    ['Sold', it ? money(it.soldPrice) : '—', it && it.closed ? fmtWhen(it.closed) : '']
  ];
  if (it && (isNum(it.soldPrice) || isNum(it.net))) facts.push(['Net', `<span class="${it.net < 0 ? 'neg' : it.net > 0 ? 'pos' : ''}">${signed(isNum(it.net) ? it.net : (it.soldPrice - (it.purchasePrice || 0)))}</span>`, '']);
  if (it && isNum(it.listPrice)) facts.push(['List price', money(it.listPrice), '']);
  if (it) facts.push(['Received', it.received ? fmtWhen(it.received) : '—', it.receivedBy ? 'by ' + esc(it.receivedBy) : '']);
  if (it && it.updated) facts.push(['Last change', esc(it.lastAction || '—'), fmtWhen(it.updated) + (it.updatedBy ? ' · ' + esc(it.updatedBy) : '')]);
  if (facts.length % 2) facts[facts.length - 1].push('wide');
  const desc = e.description || e.highlights.length
    ? esc(e.description) + (e.highlights.length ? `<ul class="hl">${e.highlights.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '')
    : it && it.description ? esc(it.description).replace(/\n/g, '<br>') : '';
  return `<div class="card item">
    <div class="item-top">
      <div class="photo ${img ? '' : 'none'}" ${img ? `data-photo="${esc(img)}" role="button" aria-label="View photo"` : ''}>${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : icon('photo')}</div>
      <div class="item-meta">
        <div class="item-id">${hd ? 'HD SKU' : 'AUCTION'} #${esc(d.id)}${cond ? ' · ' + esc(cond) : ''}</div>
        <div class="item-title">${esc(title)}</div>
        <div class="chips">${statusChip(it && it.status)}${it && it.location ? `<span class="chip">${icon('locations')}${esc(it.location)}</span>` : it && ACTIVE.includes(it.status) ? '<span class="chip">No location</span>' : ''}${e.live ? '<span class="chip st-live">Live on sliBuy</span>' : ''}${hd ? '<span class="chip st-hd">Home Depot</span>' : ''}</div>
      </div>
    </div>
    <div class="facts">${facts.map(f => `<div class="fact ${f[3] || ''}"><div class="k">${esc(f[0])}</div><div class="v">${f[1]}${f[2] ? ` <small>${f[2]}</small>` : ''}</div></div>`).join('')}
      ${loc && (loc.long || loc.address) ? `<div class="fact wide"><div class="k">Location</div><div class="v">${esc(loc.short)} <small>${esc([loc.long, loc.address].filter(Boolean).join(' · '))}</small></div></div>` : ''}
      ${desc ? `<div class="fact wide"><div class="k">Description</div><div class="v desc">${desc}</div></div>` : ''}
      ${it && it.notes ? `<div class="fact wide"><div class="k">Notes</div><div class="v" style="white-space:normal;font-weight:500;font-size:14px">${esc(it.notes)}</div></div>` : ''}
    </div>
    <div class="item-links"><a class="btn btn-sm" href="${esc(e.url)}" target="_blank" rel="noopener">${icon('external')}${e.linkLabel}</a>${img ? `<button class="btn btn-sm" data-photo="${esc(img)}">${icon('photo')}Photo</button>` : ''}</div>
  </div>`;
}

function doneTitle(action, id) {
  return { receive: 'Received', move: 'Moved', dispose: 'Disposed', list: 'Listed', pending: 'Pending sale', unpend: 'Pending cancelled', sell: 'Sold', scrap: 'Scrapped' }[action] + ' ' + id;
}
function notifiedText(res) {
  const n = res && res.notified;
  if (!n) return '';
  if (n.note) return n.note;
  return n.sent ? `notified ${n.sent} device${n.sent === 1 ? '' : 's'}` : 'no other devices to notify';
}
function doneCard(action, d, before, res) {
  const it = d.item || {};
  const sub = {
    receive: [it.location ? '→ ' + it.location : 'No location', it.condition && ext(d).source === 'Home Depot' ? it.condition : '',
      isNum(it.purchasePrice) ? 'paid ' + money(it.purchasePrice) : '', res.created ? '' : 'updated existing record'].filter(Boolean).join(' · '),
    move: res.unchanged ? `Already at ${it.location}` : `${(before && before.location) || 'No location'} → ${it.location}`,
    dispose: 'Destroyed · sold $0',
    list: `Status Listed${isNum(it.listPrice) ? ' · ' + money(it.listPrice) : ''}`,
    pending: ['Status Pending', isNum(res.amount) ? money(res.amount) : '', notifiedText(res)].filter(Boolean).join(' · '),
    unpend: `Back to ${it.status}`,
    sell: [`${money(it.soldPrice)} · net ${signed(it.net ?? (it.soldPrice - (it.purchasePrice || 0)))}`, notifiedText(res)].filter(Boolean).join(' · '),
    scrap: `${money(it.soldPrice)} · net ${signed(it.net ?? (it.soldPrice - (it.purchasePrice || 0)))}`
  }[action];
  return `<div class="card done" style="margin-bottom:12px"><span class="dk">${icon('check')}</span><span><b>${esc(doneTitle(action, d.id))}</b><small>${esc(sub)}</small></span></div>`;
}

const CLOSED = ['Sold', 'Destroyed', 'Scrapped'];
const ACTIVE = ['Stocked', 'Listed', 'Pending'];

const PANELS = {
  lookup(panel, st) {
    const d = st.data, it = d.item, e = ext(d);
    const acts = [['receive', 'Receive'], ['move', 'Move'], ['list', 'List'], ['pending', 'Pending'], ['sell', 'Sell'], ['scrap', 'Scrap'], ['dispose', 'Dispose']];
    const primary = !it ? 'receive' : '';
    const hist = d.history || [];
    const warnHtml = (!e.ok ? notice('warn', e.blocked
      ? 'Home Depot blocked the lookup from the server, so there are no details. You can still receive it by SKU.'
      : `Couldn’t reach ${e.source}: ${esc(e.error)}`) + '<div style="height:12px"></div>'
      : !e.found && e.source === 'Home Depot' ? notice('warn', `Home Depot didn’t return a product for <b>${esc(d.id)}</b>. Check the number against the label.`) + '<div style="height:12px"></div>' : '')
      + (hdDetails(d) ? hdDetails(d) + '<div style="height:12px"></div>' : '');
    panel.innerHTML = `${warnHtml}
      <div class="card pad"><h3>Next step</h3><div class="actions-grid">${acts.map(([k, t]) =>
        `<a class="btn ${k === primary ? 'btn-primary' : ''}" href="#/${k}/${d.id}">${icon(ROUTES[k].icon)}${t}</a>`).join('')}</div></div>
      <div class="section-label">History</div>
      <div class="card">${hist.length ? `<ul class="timeline">${hist.map(h => `<li class="${h.result && h.result !== 'OK' ? 'err' : ''}"><b>${esc(h.action)}</b> · ${esc(h.user || '—')} <span class="when">${fmtWhen(h.at)}</span>
        <div class="dim" style="font-size:13px">${esc([h.from && h.to ? `${h.from} → ${h.to}` : h.to ? '→ ' + h.to : '', isNum(h.amount) ? money(h.amount) : '', h.result && h.result !== 'OK' ? h.details : ''].filter(Boolean).join(' · '))}</div></li>`).join('')}</ul>`
        : '<div class="empty">No history for this item yet.</div>'}</div>`;
    wireCopy(panel);
  },

  receive(panel, st, { submit }) {
    const d = st.data, it = d.item, e = ext(d), hd = e.source === 'Home Depot';
    const keep = store.get('keep.receive', true);
    const sticky = store.get('sticky.receive', '');
    const startLoc = (it && it.location) || (keep ? sticky : '');
    const pick = locationPicker('recvLoc', startLoc, 'Location (optional)');
    const keepCond = store.get('keep.hdCondition', true);
    const cond = hd ? conditionPicker('recvCond', (it && it.condition) || (keepCond ? store.get('sticky.hdCondition', '') : ''), 'Condition *') : null;
    const sliPrice = !hd && e.found && isNum(e.price) ? Number(e.price) : null;
    const prefill = it && isNum(it.purchasePrice) ? it.purchasePrice : e.winningBid;
    const manual = hd && !e.found && (!it || !it.title);   // no Home Depot details: let them be typed in
    const warn = [];
    if (it && !CLOSED.includes(it.status)) warn.push(notice('warn', `Already <b>${esc(it.status)}</b>${it.location ? ' at <b>' + esc(it.location) + '</b>' : ''}${it.received ? ` · received ${fmtWhen(it.received)}${it.receivedBy ? ' by ' + esc(it.receivedBy) : ''}` : ''}. Saving updates its location${hd ? ' and condition' : ' and price'}.`));
    if (it && CLOSED.includes(it.status)) warn.push(notice('warn', `This item is <b>${esc(it.status)}</b>${isNum(it.soldPrice) ? ' (' + money(it.soldPrice) + ')' : ''}. Receiving it again puts it back in stock and clears the sale.`));
    if (e.live) warn.push(notice('info', `This auction is still live on sliBuy (current bid ${money(e.price)}). Enter what you actually paid.`));
    if (!e.found && e.ok && !it) warn.push(notice('warn', hd ? 'Home Depot doesn’t know this SKU. Check the number — you can still receive it.' : 'sliBuy didn’t return this auction. Check the ID — you can still receive it.'));
    if (!e.ok && !it) warn.push(notice('warn', hd && e.blocked ? 'Home Depot refused the lookup from the server. Tap <b>Open on Home Depot</b> above and type the title and price below, or leave them blank.' : `Couldn’t reach ${e.source} — you can still receive it.`));
    if (hdDetails(d)) warn.push(hdDetails(d));
    panel.innerHTML = `${warn.join('<div style="height:10px"></div>')}${warn.length ? '<div style="height:12px"></div>' : ''}
      <form class="card panel" id="recvForm" autocomplete="off">
        ${pick.html}
        <label class="check" style="margin:-6px 0 12px"><input type="checkbox" id="keepLoc" ${keep ? 'checked' : ''}>Keep this location for the next item</label>
        ${hd ? `${cond.html}<label class="check" style="margin:-6px 0 12px"><input type="checkbox" id="keepCond" ${keepCond ? 'checked' : ''}>Keep this condition for the next item</label>
          ${manual ? `<label class="field"><span>Title (optional)</span><input id="hdTitle" maxlength="200" placeholder="From the Home Depot page" autocapitalize="sentences"></label>
          <label class="field"><span>Home Depot price → MSRP (optional)</span><div class="money-input"><input id="hdMsrp" inputmode="decimal" placeholder="0.00"></div></label>` : ''}
          <p class="hint" style="margin:-4px 0 14px">Purchase price stays blank for Home Depot items. The Home Depot price${isNum(e.msrp) ? ` (${money(e.msrp)})` : ''} goes in MSRP.</p>`
        : `<label class="field"><span>Purchase price</span><div class="money-input"><input id="price" inputmode="decimal" placeholder="0.00" value="${isNum(prefill) ? Number(prefill).toFixed(2) : ''}"></div>
          <p class="hint">${sliPrice !== null ? `sliBuy ${e.status === 'sold' ? 'winning bid' : 'price'}: ${money(sliPrice)}` : 'No sliBuy price found.'}</p></label>`}
        <label class="field"><span>Notes (optional)</span><textarea id="notes" placeholder="Damage, missing parts, pallet #…"></textarea></label>
        <div id="panelErr"></div>
        <button class="btn btn-primary btn-lg btn-block" id="go" type="submit"></button>
      </form>`;
    wireCopy(panel);
    const goBtn = $('#go'), sel = () => $('#recvLoc').value;
    const label = () => { goBtn.innerHTML = icon('receive') + (it && !CLOSED.includes(it.status) ? 'Update' : 'Receive') + (sel() ? ' → ' + esc(sel()) : ''); };
    pick.wire(panel, () => { label(); if ($('#keepLoc').checked) store.set('sticky.receive', sel()); });
    $('#keepLoc').onchange = ev => { store.set('keep.receive', ev.target.checked); if (ev.target.checked) store.set('sticky.receive', sel()); };
    if (cond) {
      cond.wire(panel, v => { if ($('#keepCond').checked) store.set('sticky.hdCondition', v); });
      $('#keepCond').onchange = ev => { store.set('keep.hdCondition', ev.target.checked); if (ev.target.checked) store.set('sticky.hdCondition', cond.value(panel)); };
    }
    label();
    $('#recvForm').onsubmit = ev => {
      ev.preventDefault();
      if ($('#keepLoc').checked) store.set('sticky.receive', sel());
      const payload = { id: d.id, location: sel(), notes: $('#notes').value.trim(), item: e.snapshot };
      if (hd) {
        const c = cond.value(panel);
        if (!c) { toast('Pick the condition.', true); $('#recvCond').focus(); return; }
        if ($('#keepCond').checked) store.set('sticky.hdCondition', c);
        payload.condition = c;
        if (manual) {
          const title = $('#hdTitle').value.trim(), msrp = parseMoney($('#hdMsrp').value);
          if (Number.isNaN(msrp) || (msrp !== null && msrp < 0)) return toast('Price must be a number.', true);
          payload.item = { source: 'Home Depot', ...(title ? { title } : {}), ...(msrp !== null ? { msrp } : {}) };
        }
      } else {
        const price = parseMoney($('#price').value);
        if (Number.isNaN(price) || (price !== null && price < 0)) return toast('Purchase price must be a number.', true);
        payload.purchasePrice = price;
      }
      submit('receive', payload, goBtn, 'Receiving…');
    };
  },

  dispose(panel, st, { submit }) {
    const d = st.data, it = d.item;
    panel.innerHTML = `${closeWarnings(d, 'Destroyed')}
      <div class="card panel">
        ${notice('err', 'Disposing marks the item <b>Destroyed</b> with a <b>$0</b> sold amount. Its purchase cost counts against net sales.')}
        <div style="height:14px"></div>
        <label class="field"><span>Reason (optional)</span><textarea id="notes" placeholder="Broken, missing parts, unsafe…"></textarea></label>
        <div id="panelErr"></div>
        <button class="btn btn-danger btn-lg btn-block" id="go">${icon('dispose')}Dispose item</button>
      </div>`;
    const goBtn = $('#go');
    goBtn.onclick = async () => {
      const ok = await confirmSheet({ title: `Dispose ${d.id}?`, body: `It will be marked <b>Destroyed</b> with $0 sold${it && isNum(it.purchasePrice) ? ` (a ${money(it.purchasePrice)} loss)` : ''}.`, ok: 'Dispose', danger: true });
      if (ok) submit('dispose', { id: d.id, notes: $('#notes').value.trim(), create: !it, item: it ? undefined : snapshotOf(d) }, goBtn, 'Disposing…');
    };
  },

  list(panel, st, { submit }) {
    const d = st.data, it = d.item;
    panel.innerHTML = `${closeWarnings(d, 'Listed')}
      <div class="card panel">
        ${notice('info', 'Facebook Marketplace listing comes later. For now this just sets the status to <b>Listed</b>, overwriting what’s there — the same as picking Listed in the sheet’s Status dropdown.')}
        <div style="height:14px"></div>
        <label class="field"><span>List price (optional)</span><div class="money-input"><input id="price" inputmode="decimal" placeholder="0.00" value="${it && isNum(it.listPrice) ? Number(it.listPrice).toFixed(2) : ''}"></div></label>
        <label class="field"><span>Notes (optional)</span><textarea id="notes" placeholder="Where it’s listed, link…"></textarea></label>
        <div id="panelErr"></div>
        <button class="btn btn-primary btn-lg btn-block" id="go">${icon('list')}Mark Listed</button>
      </div>`;
    const goBtn = $('#go');
    goBtn.onclick = () => {
      const p = parseMoney($('#price').value);
      if (Number.isNaN(p) || (p !== null && p < 0)) return toast('List price must be a number.', true);
      submit('list', { id: d.id, listPrice: p, notes: $('#notes').value.trim(), create: !it, item: it ? undefined : snapshotOf(d) }, goBtn, 'Saving…');
    };
  },

  pending(panel, st, { submit }) {
    const d = st.data, it = d.item;
    if (!it) { panel.innerHTML = `<div class="card pad">${notice('warn', `<b>${esc(d.id)}</b> isn’t in inventory. <a href="#/receive/${esc(d.id)}">Receive it</a> first.`)}</div>`; return; }
    if (CLOSED.includes(it.status)) { panel.innerHTML = `<div class="card pad">${notice('warn', `Already <b>${esc(it.status)}</b>${isNum(it.soldPrice) ? ' for ' + money(it.soldPrice) : ''}. A pending sale only applies to items on hand.`)}</div>`; return; }
    if (it.status === 'Pending') {
      panel.innerHTML = `<div class="card panel">
          ${notice('info', '<b>Pending sale.</b> When it’s paid or picked up, record it with <b>Sell</b>. If the sale falls through, put it back.')}
          <div style="height:14px"></div>
          <a class="btn btn-primary btn-lg btn-block" href="#/sell/${esc(d.id)}">${icon('sell')}Sell it</a>
          <label class="field" style="margin-top:14px"><span>Why it fell through (optional)</span><input class="input" id="notes" placeholder="Buyer no-show…"></label>
          <div id="panelErr"></div>
          <div class="btn-row"><button class="btn" id="backListed">${icon('list')}Back to Listed</button><button class="btn" id="backStocked">${icon('receive')}Back to Stocked</button></div>
        </div>`;
      const back = to => submit('unpend', { id: d.id, to, notes: $('#notes').value.trim() }, $(to === 'Listed' ? '#backListed' : '#backStocked'), 'Saving…');
      $('#backListed').onclick = () => back('Listed');
      $('#backStocked').onclick = () => back('Stocked');
      return;
    }
    const on = pushState.subscribed;
    panel.innerHTML = `<div class="card panel">
        <label class="field"><span>Agreed price (optional)</span><div class="money-input"><input id="price" inputmode="decimal" placeholder="0.00" value="${isNum(it.listPrice) ? Number(it.listPrice).toFixed(2) : ''}"></div></label>
        <label class="field"><span>Buyer / pickup (optional)</span><input class="input" id="notes" maxlength="120" placeholder="Marketplace buyer, picking up Sat 2pm"></label>
        <p class="hint" style="margin:-4px 0 14px">${icon('bell')} Phones with notifications on for <b>Pending sale</b> get a message${on ? '' : ' (this one isn’t set up — see <a href="#/settings">Settings</a>)'}.</p>
        <div id="panelErr"></div>
        <button class="btn btn-primary btn-lg btn-block" id="go">${icon('pending')}Mark pending sale</button>
      </div>`;
    const goBtn = $('#go');
    goBtn.onclick = () => {
      const p = parseMoney($('#price').value);
      if (Number.isNaN(p) || (p !== null && p < 0)) return toast('Price must be a number.', true);
      submit('pending', { id: d.id, amount: p, notes: $('#notes').value.trim() }, goBtn, 'Saving…');
    };
  },

  sell(panel, st, h) { amountPanel(panel, st, h, 'sell'); },
  scrap(panel, st, h) { amountPanel(panel, st, h, 'scrap'); }
};

function closeWarnings(d, target) {
  const it = d.item, w = [];
  if (!it) w.push(notice('warn', `Not in inventory. It will be added from sliBuy and marked <b>${target}</b>.`));
  else if (CLOSED.includes(it.status) && it.status !== target) w.push(notice('warn', `Already <b>${esc(it.status)}</b>${isNum(it.soldPrice) ? ' for ' + money(it.soldPrice) : ''}${it.closed ? ' on ' + fmtWhen(it.closed) : ''}. Saving overwrites it.`));
  else if (it.status === target) w.push(notice('warn', `Already <b>${esc(target)}</b>${isNum(it.soldPrice) && target !== 'Listed' ? ' for ' + money(it.soldPrice) : ''}. Saving overwrites it.`));
  return w.length ? w.join('<div style="height:10px"></div>') + '<div style="height:12px"></div>' : '';
}

function amountPanel(panel, st, { submit }, kind) {
  const d = st.data, it = d.item;
  const cost = it && isNum(it.purchasePrice) ? Number(it.purchasePrice) : null;
  const target = kind === 'sell' ? 'Sold' : 'Scrapped';
  panel.innerHTML = `${closeWarnings(d, target)}
    <div class="card panel">
      <label class="field"><span>${kind === 'sell' ? 'Sale amount' : 'Scrap amount'}</span><div class="money-input"><input id="amt" inputmode="decimal" placeholder="0.00" enterkeyhint="done"></div></label>
      <div class="net-preview"><span>${cost !== null ? 'Paid ' + money(cost) + ' → net' : 'No purchase price on file'}</span><b id="net">—</b></div>
      <label class="field"><span>Notes (optional)</span><textarea id="notes" placeholder="${kind === 'sell' ? 'Buyer, channel (Marketplace, walk-in)…' : 'Scrap yard, weight…'}"></textarea></label>
      <div id="panelErr"></div>
      <button class="btn btn-primary btn-lg btn-block" id="go" disabled>${icon(kind === 'sell' ? 'sell' : 'scrap')}Enter an amount</button>
    </div>`;
  const amt = $('#amt'), net = $('#net'), goBtn = $('#go');
  const update = () => {
    const v = parseMoney(amt.value);
    const ok = v !== null && !Number.isNaN(v) && v >= 0;
    goBtn.disabled = !ok;
    goBtn.innerHTML = icon(kind === 'sell' ? 'sell' : 'scrap') + (ok ? `Mark ${target} · ${money(v)}` : 'Enter an amount');
    const n = ok && cost !== null ? v - cost : null;
    net.textContent = n === null ? '—' : signed(Math.round(n * 100) / 100);
    net.className = n > 0 ? 'pos' : n < 0 ? 'neg' : '';
  };
  amt.oninput = update;
  setTimeout(() => amt.focus({ preventScroll: true }), 250);
  goBtn.onclick = () => {
    const v = parseMoney(amt.value);
    if (v === null || Number.isNaN(v) || v < 0) return toast('Enter the amount (0 or more).', true);
    submit(kind, { id: d.id, amount: v, notes: $('#notes').value.trim(), create: !it, item: it ? undefined : snapshotOf(d) }, goBtn, 'Saving…');
  };
}

/* =============================== INVENTORY =============================== */
const INV_TABS = ['Stocked', 'Listed', 'Pending', 'Sold', 'Destroyed', 'Scrapped', 'All'];
const INV_SORTS = [
  ['updated', 'Recently updated'], ['received_new', 'Newest received'], ['received_old', 'Oldest received'],
  ['closed', 'Recently closed'], ['price', 'Purchase price, high → low'], ['msrp', 'MSRP, high → low'], ['location', 'Location A → Z']
];
const fmtDay = iso => { const d = new Date(iso); return iso && !isNaN(d) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: '2-digit' } : {}) }) : ''; };

async function loadInventory(force = false) {
  if (!force && S.inv && Date.now() - S.invAt < 30000) return S.inv;
  S.inv = await call('inventory', { status: 'All' });
  S.invAt = Date.now();
  return S.inv;
}

function viewInventory(root, statusArg) {
  const token = current();
  const f = { status: INV_TABS.includes(statusArg) ? statusArg : 'Stocked', q: '', loc: '', sort: store.get('invSort', 'updated'), shown: 50 };
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('inventory')}</div><div><h1>Inventory</h1><p>Everything on the sheet’s Inventory tab.</p></div>
      <span class="spacer"></span><button class="icon-btn" id="invRefresh" aria-label="Refresh">${icon('refresh')}</button></div>
    <div class="fchips" id="invTabs" role="tablist" aria-label="Status"></div>
    <div class="search"><svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input class="input" id="invQ" type="search" placeholder="Search title, Auction ID / SKU, location" aria-label="Search inventory" autocomplete="off" enterkeyhint="search"></div>
    <div class="inv-filters">
      <select class="input" id="invLoc" aria-label="Location"></select>
      <select class="input" id="invSort" aria-label="Sort">${INV_SORTS.map(([k, t]) => `<option value="${k}" ${k === f.sort ? 'selected' : ''}>${t}</option>`).join('')}</select>
    </div>
    <div class="inv-sum" id="invSum"></div>
    <div id="invList">${skeleton(5, 70)}</div>`;

  const tabs = $('#invTabs'), list = $('#invList'), sum = $('#invSum'), locSel = $('#invLoc');

  function drawTabs() {
    const c = (S.inv && S.inv.counts) || {};
    tabs.innerHTML = INV_TABS.map(t => `<button role="tab" class="fchip ${t === f.status ? 'on' : ''}" aria-selected="${t === f.status}" data-s="${t}">${t}${c[t] !== undefined ? `<b>${c[t]}</b>` : ''}</button>`).join('');
    $$('.fchip', tabs).forEach(b => b.onclick = () => {
      f.status = b.dataset.s; f.shown = 50;
      history.replaceState(null, '', '#/inventory/' + f.status);   // keep the filter in the address without adding history
      drawTabs(); draw();
      b.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    });
  }

  function drawLocations() {
    const names = new Set(S.locations.map(l => l.short));
    (S.inv ? S.inv.items : []).forEach(it => { if (it.location) names.add(it.location); });
    const sorted = [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    locSel.innerHTML = `<option value="">All locations</option><option value="__none">No location</option>` +
      sorted.map(n => `<option value="${esc(n)}" ${n === f.loc ? 'selected' : ''}>${esc(n)}</option>`).join('');
    if (f.loc === '__none') locSel.value = '__none';
  }

  const by = {
    updated: (a, b) => String(b.updated).localeCompare(String(a.updated)),
    received_new: (a, b) => String(b.received).localeCompare(String(a.received)),
    received_old: (a, b) => (a.received ? 0 : 1) - (b.received ? 0 : 1) || String(a.received).localeCompare(String(b.received)),
    closed: (a, b) => String(b.closed).localeCompare(String(a.closed)),
    price: (a, b) => (isNum(b.purchasePrice) ? b.purchasePrice : -1) - (isNum(a.purchasePrice) ? a.purchasePrice : -1),
    msrp: (a, b) => (isNum(b.msrp) ? b.msrp : -1) - (isNum(a.msrp) ? a.msrp : -1),
    location: (a, b) => (a.location ? 0 : 1) - (b.location ? 0 : 1) || a.location.localeCompare(b.location, undefined, { numeric: true, sensitivity: 'base' })
  };

  function filtered() {
    const q = f.q.toLowerCase();
    return S.inv.items.filter(it =>
      (f.status === 'All' || it.status === f.status) &&
      (!f.loc || (f.loc === '__none' ? !it.location : it.location.toLowerCase() === f.loc.toLowerCase())) &&
      (!q || [it.id, it.title, it.location, it.condition, it.status].join(' ').toLowerCase().includes(q))
    ).sort((a, b) => (by[f.sort] || by.updated)(a, b) || String(b.updated).localeCompare(String(a.updated)));
  }

  function draw() {
    if (!S.inv) return;
    const rows = filtered();
    const add = k => rows.reduce((t, it) => t + (isNum(it[k]) ? Number(it[k]) : 0), 0);
    const closedView = ['Sold', 'Destroyed', 'Scrapped'].includes(f.status);
    const parts = [`<b>${rows.length}</b> item${rows.length === 1 ? '' : 's'}`];
    if (closedView) {
      const sold = add('soldPrice'), cost = add('purchasePrice'), n = Math.round((sold - cost) * 100) / 100;
      parts.push(`${compact(sold)} ${f.status === 'Scrapped' ? 'scrap' : 'sold'}`, `net <span class="${n < 0 ? 'neg' : n > 0 ? 'pos' : ''}">${n < 0 ? '−' : n > 0 ? '+' : ''}${compact(Math.abs(n))}</span>`);
    } else {
      parts.push(`${compact(add('purchasePrice'))} paid`, `${compact(add('msrp'))} MSRP`);
      const none = rows.filter(it => !it.location && !CLOSED.includes(it.status)).length;
      if (none && f.loc !== '__none') parts.push(`<span class="warn-t">${none} no location</span>`);
    }
    sum.innerHTML = parts.join(' · ');
    if (!rows.length) {
      const any = f.q || f.loc;
      list.innerHTML = `<div class="card empty">${any ? 'Nothing matches these filters.' : f.status === 'Stocked' ? 'Nothing stocked right now. <a href="#/receive">Receive</a> an item to see it here.' : `No ${f.status === 'All' ? '' : esc(f.status.toLowerCase()) + ' '}items.`}</div>`;
      return;
    }
    list.innerHTML = `<div class="card"><ul class="mini-list inv">${rows.slice(0, f.shown).map(it => invRow(it, f.status === 'All')).join('')}</ul></div>` +
      (rows.length > f.shown ? `<button class="btn btn-block" id="invMore" style="margin-top:10px">Show ${Math.min(50, rows.length - f.shown)} more · ${rows.length - f.shown} left</button>` : '');
    const more = $('#invMore');
    if (more) more.onclick = () => { f.shown += 50; draw(); };
  }

  let qt;
  $('#invQ').oninput = e => { clearTimeout(qt); qt = setTimeout(() => { f.q = e.target.value.trim(); f.shown = 50; draw(); }, 150); };
  locSel.onchange = () => { f.loc = locSel.value; f.shown = 50; draw(); };
  $('#invSort').onchange = e => { f.sort = e.target.value; store.set('invSort', f.sort); draw(); };

  async function refresh(force) {
    const btn = $('#invRefresh');
    btn.classList.add('spinning');
    try {
      await Promise.all([loadInventory(force), loadLocations().catch(() => {})]);
      if (stale(token)) return;
      drawTabs(); drawLocations(); draw();
    } catch (e) {
      if (!stale(token)) list.innerHTML = notice('err', esc(e.message)) + `<button class="btn btn-block" style="margin-top:10px" id="invRetry">${icon('refresh')}Try again</button>`;
      const r = $('#invRetry'); if (r) r.onclick = () => refresh(true);
    } finally { btn.classList.remove('spinning'); }
  }
  $('#invRefresh').onclick = () => refresh(true);
  drawTabs();
  if (S.inv) { drawLocations(); draw(); }   // show the cached list at once, then refresh
  refresh(false);
}

function invRow(it, showStatus) {
  const closed = CLOSED.includes(it.status);
  const where = it.location ? esc(it.location) : closed ? '' : '<span class="warn-t">No location</span>';
  const when = closed ? (it.closed ? `${esc(it.status)} ${fmtDay(it.closed)}` : esc(it.status))
    : it.status === 'Listed' ? `Listed${isNum(it.listPrice) ? ' at ' + money(it.listPrice) : ''}`
    : it.status === 'Pending' ? `<span class="pend-t">Pending sale</span>`
    : it.received ? `Received ${fmtDay(it.received)}` : '';
  const net = isNum(it.net) ? Number(it.net) : null;
  const right = closed
    ? `${money(it.soldPrice)}<small class="${net < 0 ? 'neg' : net > 0 ? 'pos' : 'dim'}">${net === null ? 'net —' : 'net ' + signed(net)}</small>`
    : `${money(it.purchasePrice)}<small class="dim">${isNum(it.msrp) ? 'MSRP ' + compact(it.msrp) : 'paid'}</small>`;
  return `<li><a href="#/lookup/${esc(it.id)}">
    <span class="mp">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>
    <span class="mt"><div>${esc(it.title || 'Auction ' + it.id)}</div>
      <div>${showStatus ? `<span class="chip mini ${STATUS_CLASS(it.status)}">${esc(it.status || 'Blank')}</span> ` : ''}${it.source === 'Home Depot' || isHdSku(it.id) ? '<span class="chip mini st-hd">HD</span> ' : ''}#${esc(it.id)}${where ? ' · ' + where : ''}${when ? ' · ' + when : ''}</div></span>
    <span class="mv">${right}</span></a></li>`;
}

/* =============================== SETTINGS =============================== */
function viewSettings(root) {
  const mode = scanMode();
  const card = (k, title, lines) => `<label class="mode-card ${k === mode ? 'on' : ''}">
      <input type="radio" name="mode" value="${k}" ${k === mode ? 'checked' : ''}>
      <span class="mc-dot"></span>
      <span class="mc-body"><b>${title}</b><ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul></span></label>`;
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('settings')}</div><div><h1>Settings</h1><p>Saved on this phone only — each phone can use its own mode.</p></div></div>
    <div class="section-label">Scanner mode</div>
    <div class="mode-list" role="radiogroup" aria-label="Scanner mode">
      ${card('slibuy', 'sliBuy', ['Scans the Code 128 Auction ID barcode', 'Looks the auction up on sliBuy', 'Receive fills the purchase price from the winning bid'])}
      ${card('homedepot', 'Home Depot', ['Point at the return label: any barcode on it locks on, then the app reads the <b>100…</b> SKU off the label (any angle)', 'Looks the SKU up on homedepot.com: title, photos, price (saved as MSRP), description', 'Receive asks for the <b>Condition</b>; purchase price stays blank'])}
    </div>
    <div class="section-label">Notifications</div>
    <div class="card pad" id="pushCard">${skeleton(1, 60)}</div>
    <div class="section-label">Label reader</div>
    <div class="card pad" id="ocrCard"></div>
    <p class="defs">Typing a number works in either mode: 10 digits starting with 100 is looked up on Home Depot, anything else on sliBuy. Location barcodes work the same in both modes.</p>`;
  $$('input[name="mode"]', root).forEach(r => r.onchange = () => {
    store.set('scanMode', r.value);
    $$('.mode-card', root).forEach(c => c.classList.toggle('on', c.querySelector('input').checked));
    drawerUser();
    warmUp(r.value);
    toast(`Scanner mode: ${MODES[r.value].name}`);
    drawOcr();
  });
  let watching = false;
  const drawOcr = () => {
    const box = $('#ocrCard');
    if (!box) return;
    const st = ocrState.status;
    if (st === 'loading' && !watching) {   // follow a download that's already running (e.g. started by switching mode)
      watching = true;
      prepareOcr(() => drawOcr()).then(drawOcr, drawOcr).finally(() => { watching = false; });
    }
    box.innerHTML = st === 'ready'
      ? `<div class="ocr-line"><span class="ok-dot"></span><span><b>Ready on this phone.</b><small>Reads Home Depot labels offline.</small></span></div>`
      : st === 'loading'
        ? `<div class="ocr-line"><span class="spinner" style="width:18px;height:18px;border-width:2px"></span><span><b>Downloading… ${Math.round(ocrState.progress * 100)}%</b><small>About 6 MB, one time.</small></span></div><div class="bar"><i style="width:${Math.round(ocrState.progress * 100)}%"></i></div>`
        : `<div class="ocr-line"><span class="ok-dot off"></span><span><b>${st === 'error' ? 'Download failed' : 'Not downloaded yet'}</b><small>Home Depot mode needs it. About 6 MB, one time — it also downloads by itself the first time you scan a label.</small></span></div>
           <button class="btn btn-block" id="ocrGet" style="margin-top:12px">${icon('down')}Download now</button>`;
    const b = $('#ocrGet');
    if (b) b.onclick = () => { prepareOcr().catch(() => {}); drawOcr(); };
  };
  drawOcr();
  drawPushCard($('#pushCard'), current());
}

/** Settings › Notifications: this device's push on/off, which events, test; key setup when the server has none. */
async function drawPushCard(box, token) {
  try { await refreshPush(); } catch { /* shown below */ }
  if (stale(token) || !box.isConnected) return;
  const p = pushPrefs();
  const boxes = (disabled = false) => `
    <div class="push-topics">${TOPICS.map(([k, label]) => `<label class="check"><input type="checkbox" data-topic="${k}" ${p.topics.includes(k) ? 'checked' : ''} ${disabled ? 'disabled' : ''}>${label}</label>`).join('')}
      <label class="check"><input type="checkbox" id="pushOwn" ${p.own ? 'checked' : ''} ${disabled ? 'disabled' : ''}>Also my own changes made on this phone</label></div>`;
  const line = (dot, title, sub) => `<div class="ocr-line"><span class="ok-dot ${dot}"></span><span><b>${title}</b><small>${sub}</small></span></div>`;
  const st = pushState;
  if (!st.supported) {
    box.innerHTML = line('off', 'Not available in this browser', 'Open the app from its home-screen icon in Chrome to get notifications.');
    return;
  }
  if (st.publicKey === null) { box.innerHTML = line('off', 'Couldn’t check the server', 'Try again in a moment.'); return; }
  if (!st.publicKey) {
    box.innerHTML = `${line('off', 'Not set up on the server yet', 'Vercel needs a key pair before phones can be notified. One person sets this up once.')}
      <button class="btn btn-block" id="vapidGen" style="margin-top:12px">${icon('settings')}Generate the keys</button><div id="vapidOut"></div>`;
    $('#vapidGen').onclick = async () => {
      const k = await makeVapidKeys();
      $('#vapidOut').innerHTML = `<div class="vapid">
          <p class="hint">In Vercel: <b>Project › Settings › Environment Variables</b>, add these two (Production), then <b>redeploy</b>. Keep the private key secret, and don’t change the pair later (every phone would have to turn notifications on again).</p>
          <label class="field"><span>VAPID_PUBLIC_KEY</span><div class="copy-row"><input class="input mono" readonly value="${k.publicKey}"><button type="button" class="btn btn-sm" data-copyval>Copy</button></div></label>
          <label class="field"><span>VAPID_PRIVATE_KEY</span><div class="copy-row"><input class="input mono" readonly value="${k.privateKey}"><button type="button" class="btn btn-sm" data-copyval>Copy</button></div></label></div>`;
      $$('[data-copyval]', box).forEach(b => b.onclick = async () => {
        const v = b.previousElementSibling.value;
        try { await navigator.clipboard.writeText(v); toast('Copied'); } catch { b.previousElementSibling.select(); toast('Select and copy it', true); }
      });
    };
    return;
  }
  if (st.permission === 'denied') {
    box.innerHTML = line('off', 'Blocked on this phone', 'Android Settings › Apps › Chrome (or the installed app) › Notifications › allow this site, then come back here.');
    return;
  }
  const readPrefs = () => ({ topics: $$('[data-topic]', box).filter(c => c.checked).map(c => c.dataset.topic), own: $('#pushOwn').checked });
  if (!st.subscribed) {
    box.innerHTML = `${line('off', 'Off on this phone', 'Get a notification when someone marks an item:')}${boxes()}
      <button class="btn btn-primary btn-block" id="pushOn" style="margin-top:12px">${icon('bell')}Turn on notifications</button>`;
    $('#pushOn').onclick = async ev => {
      const q = readPrefs();
      if (!q.topics.length) return toast('Tick at least one event.', true);
      busyBtn(ev.currentTarget, true, 'Turning on…');
      try { await turnOn(q); toast('Notifications on'); } catch (e) { toast(e.message, true); }
      drawPushCard(box, token);
    };
    return;
  }
  box.innerHTML = `${line('', 'On for this phone', 'Notifies you when someone marks an item:')}${boxes()}
    <div class="btn-row" style="margin-top:12px"><button class="btn" id="pushTest">${icon('bell')}Send a test</button><button class="btn btn-ghost" id="pushOff">Turn off</button></div>`;
  $$('input', box).forEach(c => c.onchange = async () => {
    const q = readPrefs();
    if (!q.topics.length) { c.checked = true; return toast('Keep at least one, or use Turn off.', true); }
    try { await savePush(q); toast('Saved'); } catch (e) { toast(e.message, true); }
  });
  $('#pushTest').onclick = async ev => {
    const b = ev.currentTarget; busyBtn(b, true, 'Sending…');
    try { await testPush(); toast('Sent — it should appear in a few seconds'); } catch (e) { toast(e.message, true); }
    busyBtn(b, false);
  };
  $('#pushOff').onclick = async () => { await turnOff(); toast('Notifications off'); drawPushCard(box, token); };
}

/* =============================== LOCATIONS =============================== */
function viewLocations(root, a, b) {
  if (a === 'new' && b === 'bulk') return viewLocationBulk(root);
  if (a === 'new') return viewLocationForm(root, null);
  if (a && b === 'edit') return viewLocationForm(root, a);
  if (a) return viewLocationDetail(root, a);
  return viewLocationList(root);
}

async function viewLocationList(root) {
  const token = current();
  let selecting = false;
  const picked = new Set();
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('locations')}</div><div><h1>Locations</h1><p>Shelves, bins and rooms. Each gets a barcode you can scan.</p></div></div>
    <div id="locTools">
      <a class="btn btn-primary btn-block" href="#/locations/new" style="margin-bottom:10px">${icon('plus')}Add location</a>
      <div class="btn-row" style="margin-bottom:14px">
        <a class="btn" href="#/locations/new/bulk">${icon('bulk')}Bulk add</a>
        <button type="button" class="btn" id="selStart">${icon('check')}Print / delete</button>
      </div>
    </div>
    <div class="card sel-head" id="selHead" hidden>
      <label class="check"><input type="checkbox" id="selAll">Select all</label>
      <span class="dim" id="selCount"></span>
      <button type="button" class="btn btn-sm" id="selCancel">Cancel</button>
    </div>
    <div class="search"><svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><input class="input" id="q" placeholder="Search locations" aria-label="Search locations" autocomplete="off"></div>
    <div id="locList">${S.locations.length ? '' : skeleton(3, 66)}</div>
    <div id="selMsg"></div>
    <div class="move-bar" id="printBar" hidden><div class="card mb-inner">
      <label class="field"><span>Label layout</span><select class="input" id="printLayout">
        <option value="sheet">Letter / A4 sheet — 2 across, cut apart</option>
        <option value="single">One label per page — label printer</option></select></label>
      <div class="btn-row"><button class="btn btn-primary btn-lg" id="printGo" type="button" disabled></button>
        <button class="btn btn-danger btn-lg" id="delGo" type="button" disabled></button></div></div></div>`;
  const visible = () => {
    const q = $('#q').value.trim().toLowerCase();
    return S.locations.filter(l => !q || [l.short, l.long, l.code, l.address].join(' ').toLowerCase().includes(q));
  };
  const chosen = () => S.locations.filter(l => picked.has(l.short));
  const label = () => {
    const vis = visible(), n = picked.size, printable = chosen().filter(l => l.code).length;
    $('#selCount').textContent = `${n} selected`;
    const all = $('#selAll');
    all.checked = vis.length > 0 && vis.every(l => picked.has(l.short));
    all.indeterminate = !all.checked && vis.some(l => picked.has(l.short));
    const go = $('#printGo'), del = $('#delGo');
    go.disabled = !printable;
    go.innerHTML = icon('print') + (printable ? `Print ${printable} label${printable === 1 ? '' : 's'}` : n ? 'No barcodes' : 'Print');
    del.disabled = !n;
    del.innerHTML = icon('dispose') + (n ? `Delete ${n}` : 'Delete');
  };
  const draw = () => {
    const list = visible();
    $('#locList').innerHTML = list.length ? `<div class="loc-list">${list.map(l => selecting ? `
      <label class="card loc-row sel${picked.has(l.short) ? ' on' : ''}">
        <input type="checkbox" value="${esc(l.short)}" ${picked.has(l.short) ? 'checked' : ''} aria-label="Select ${esc(l.short)}">
        <span class="lr-main"><span class="lr-short">${esc(l.short)}</span><div class="lr-long">${esc(l.long || l.address || '—')}</div><div class="lr-code">${l.code ? esc(l.code) : '<span class="neg">no barcode</span>'}</div></span>
        <span class="count-badge">${l.count ?? 0}<small>items</small></span>
      </label>` : `
      <a class="card loc-row" href="#/locations/${encodeURIComponent(l.short)}">
        <span class="lr-main"><span class="lr-short">${esc(l.short)}</span><div class="lr-long">${esc(l.long || l.address || '—')}</div><div class="lr-code">${l.code ? esc(l.code) : '<span class="neg">no barcode</span>'}</div></span>
        <span class="count-badge">${l.count ?? 0}<small>items</small></span>${icon('chevron')}
      </a>`).join('')}</div>` : `<div class="card empty">${S.locations.length ? 'No matches.' : 'No locations yet. Add your first one above.'}</div>`;
    if (selecting) label();
  };
  const setSelecting = on => {
    selecting = on; picked.clear(); $('#selMsg').innerHTML = '';
    $('#locTools').hidden = on; $('#selHead').hidden = !on; $('#printBar').hidden = !on;
    draw();
  };
  $('#q').oninput = draw;
  $('#selStart').onclick = () => setSelecting(true);
  $('#selCancel').onclick = () => setSelecting(false);
  $('#selAll').onchange = ev => { visible().forEach(l => (ev.target.checked ? picked.add(l.short) : picked.delete(l.short))); draw(); };
  $('#locList').onchange = ev => {
    const cb = ev.target.closest('input[type=checkbox]'); if (!cb || !selecting) return;
    cb.checked ? picked.add(cb.value) : picked.delete(cb.value);
    cb.closest('.loc-row').classList.toggle('on', cb.checked);
    label();
  };
  $('#printLayout').value = store.get('print.layout', 'sheet') === 'single' ? 'single' : 'sheet';
  $('#printLayout').onchange = ev => store.set('print.layout', ev.target.value);
  $('#printGo').onclick = () => printLabels(chosen().filter(l => l.code));
  $('#delGo').onclick = async () => {
    const list = chosen(), busy = list.filter(l => (l.count || 0) > 0), names = list.map(l => l.short);
    if (!list.length) return;
    const ok = await confirmSheet({
      title: `Delete ${list.length} location${list.length === 1 ? '' : 's'}?`,
      body: `${esc(names.slice(0, 12).join(', '))}${names.length > 12 ? ` and ${names.length - 12} more` : ''}.` +
        (busy.length ? `<br><br>${busy.length} still ${busy.length === 1 ? 'has' : 'have'} items in stock and will be skipped: ${esc(busy.slice(0, 6).map(l => `${l.short} (${l.count})`).join(', '))}${busy.length > 6 ? '…' : ''}. Move the items out first.` : '') +
        '<br><br>This removes the rows from the Locations tab. Their barcode labels stop working in the app.',
      ok: `Delete ${list.length - busy.length || list.length}`, danger: true });
    if (!ok) return;
    const btn = $('#delGo');
    busyBtn(btn, true, 'Deleting…');
    try {
      const r = await call('locationDeleteMany', { shorts: names });
      if (stale(token)) return;
      S.locations = r.locations; S.locAt = Date.now(); store.set('locations', S.locations);
      const deleted = r.deleted || [], skipped = r.skipped || [];
      picked.clear();
      skipped.filter(x => /^not run/i.test(x.reason)).forEach(x => picked.add(x.short));
      $('#selMsg').innerHTML = notice(skipped.length ? 'warn' : 'ok', `Deleted <b>${deleted.length}</b> location${deleted.length === 1 ? '' : 's'}.` +
        (skipped.length ? `<br>${skipped.length} not deleted: ${skipped.slice(0, 8).map(x => `${esc(x.short)} (${esc(x.reason)})`).join(', ')}${skipped.length > 8 ? '…' : ''}` : '') +
        (r.slow ? '<br><small>Your Apps Script is older than v1.7.0, so they were deleted one at a time. Paste the new Code.gs and deploy a new version to do it in one step.</small>' : ''));
      toast(`Deleted ${deleted.length}`);
      busyBtn(btn, false);
      draw();
      $('#selMsg').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (ex) { busyBtn(btn, false); label(); toast(ex.message, true); }
  };
  if (S.locations.length) draw();
  try { await loadLocations(true); if (!stale(token)) draw(); }
  catch (e) { if (!stale(token)) $('#locList').innerHTML = notice('err', esc(e.message)); }
}

const barcodeUrl = (code, label = '') => `/api/barcode?format=svg&code=${encodeURIComponent(code)}${label ? '&label=' + encodeURIComponent(label) : ''}`;

async function viewLocationDetail(root, short) {
  const token = current();
  root.innerHTML = skeleton(1, 220) + skeleton(1, 160);
  try { await loadLocations(); } catch (e) { root.innerHTML = notice('err', esc(e.message)); return; }
  if (stale(token)) return;
  const l = locByShort(short);
  if (!l) { root.innerHTML = notice('warn', `Location “${esc(short)}” wasn’t found.`) + `<a class="btn btn-block" style="margin-top:12px" href="#/locations">Back to locations</a>`; return; }
  $('#pageTitle').textContent = l.short;
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('locations')}</div><div><h1>${esc(l.short)}</h1><p>${esc(l.long || 'No long name')}</p></div></div>
    <div class="barcode-card">${l.code ? `<img src="${barcodeUrl(l.code)}" alt="Barcode ${esc(l.code)}"><div class="bc-name">${esc(l.short)}</div>${l.long ? `<div class="bc-long">${esc(l.long)}</div>` : ''}` : '<div class="bc-empty">No barcode yet — tap Edit to scan or generate one.</div>'}</div>
    <div class="btn-row" style="margin-top:12px">${l.code ? `<button class="btn" id="print">${icon('print')}Print label</button>` : ''}<a class="btn" href="#/locations/${encodeURIComponent(l.short)}/edit">${icon('edit')}Edit</a><a class="btn" href="#/move/loc/${encodeURIComponent(l.short)}">${icon('move')}Move items</a></div>
    <div class="card" style="margin-top:12px"><div class="facts">
      <div class="fact"><div class="k">Barcode · Code 128</div><div class="v mono" style="font-size:14px">${esc(l.code || '—')}</div></div>
      <div class="fact"><div class="k">Items here</div><div class="v">${l.count ?? 0}</div></div>
      <div class="fact wide"><div class="k">Address</div><div class="v" style="white-space:normal;font-weight:500;font-size:14px">${esc(l.address || '—')}</div></div>
      ${l.notes ? `<div class="fact wide"><div class="k">Notes</div><div class="v" style="white-space:normal;font-weight:500;font-size:14px">${esc(l.notes)}</div></div>` : ''}
      <div class="fact wide"><div class="k">Created</div><div class="v" style="font-size:14px">${l.created ? fmtWhen(l.created) : '—'} <small>${l.createdBy ? 'by ' + esc(l.createdBy) : ''}</small></div></div>
    </div></div>
    <div class="section-label">Items here</div>
    <div class="card" id="items">${skeleton(1, 90)}</div>`;
  const pr = $('#print');
  if (pr) pr.onclick = () => printLabels([l]);
  try {
    const r = await call('locationItems', { short: l.short });
    if (stale(token)) return;
    $('#items').innerHTML = r.items.length ? `<ul class="mini-list">${r.items.map(it => `<li><a href="#/lookup/${esc(it.id)}">
      <span class="mp">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>
      <span class="mt"><div>${esc(it.title || 'Auction ' + it.id)}</div><div>#${esc(it.id)} · ${esc(it.status)}</div></span>
      <span class="mv">${money(it.purchasePrice)}<small class="dim">${isNum(it.msrp) ? 'MSRP ' + moneyShort(it.msrp) : ''}</small></span></a></li>`).join('')}</ul>`
      : '<div class="empty">Nothing stocked here.</div>';
  } catch (e) { if (!stale(token)) $('#items').innerHTML = `<div class="pad">${notice('err', esc(e.message))}</div>`; }
}

/* ---------- Locations › Bulk add ---------- */
/** Range "A"…"G" or "1"…"20" (type "01" to get 01, 02 …). Returns { items: [...] } or { error }. */
function expandRange(from, to) {
  from = String(from || '').trim(); to = String(to || '').trim();
  if (!from || !to) return { items: [] };
  if (/^\d+$/.test(from) && /^\d+$/.test(to)) {
    const a = Number(from), b = Number(to), width = /^0\d/.test(from) ? from.length : 0;
    if (b < a) return { error: '“To” comes before “From”.' };
    if (b - a + 1 > 300) return { error: 'That’s more than 300 locations — split it up.' };
    const out = [];
    for (let i = a; i <= b; i++) out.push(width ? String(i).padStart(width, '0') : String(i));
    return { items: out };
  }
  if (/^[A-Za-z]$/.test(from) && /^[A-Za-z]$/.test(to) && (from === from.toUpperCase()) === (to === to.toUpperCase())) {
    const a = from.charCodeAt(0), b = to.charCodeAt(0);
    if (b < a) return { error: '“To” comes before “From”.' };
    return { items: Array.from({ length: b - a + 1 }, (_, i) => String.fromCharCode(a + i)) };
  }
  return { error: 'Use two numbers (1 to 20) or two letters (A to G).' };
}

/**
 * One location per line: short name, long name, Code 128 — separated by tabs (Excel), " | " or commas.
 * With three or more parts the last one is the barcode; a long name with commas in it needs tabs or " | ".
 */
function parseLocLines(text) {
  return String(text || '').split(/\r?\n/).filter(l => l.trim()).map(l => {
    const parts = (l.includes('\t') ? l.split('\t') : / \| /.test(l) ? l.split(/\s+\|\s+/) : l.split(',')).map(x => x.trim());
    const short = parts[0] || '';
    if (parts.length >= 3) return { short, long: parts.slice(1, -1).filter(Boolean).join(', '), code: parts[parts.length - 1] };
    return { short, long: parts[1] || '', code: '' };
  }).filter(x => x.short);
}

/** Why a typed Code 128 value can't be used ('' = fine). Same rules as the sheet. */
function codeProblem(c) {
  if (!c) return '';
  if (/[^\x20-\x7e]/.test(c)) return 'barcode can only use plain letters, digits and symbols';
  if (c.length > 40) return 'barcode longer than 40 characters';
  if (/^\d{5,12}$/.test(c)) return 'barcode is a plain 5–12 digit number';
  return '';
}

async function viewLocationBulk(root) {
  const token = current();
  root.innerHTML = skeleton(1, 320);
  try { await loadLocations(); } catch { /* the cached list is used */ }
  if (stale(token)) return;
  $('#pageTitle').textContent = 'Bulk add locations';
  const addresses = [...new Set(S.locations.map(l => (l.address || '').trim()).filter(Boolean))];
  const mode = () => (store.get('locBulk.mode', 'range') === 'list' ? 'list' : 'range');
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('bulk')}</div><div><h1>Bulk add locations</h1><p>Create several locations at one address, each with its own barcode label.</p></div></div>
    <form class="card panel" id="lbForm" autocomplete="off">
      <label class="field"><span>Address *</span><textarea id="lbAddr" placeholder="Street, city — where these locations are">${esc(store.get('locBulk.address', ''))}</textarea></label>
      ${addresses.length ? `<label class="field" style="margin-top:-6px"><span class="sr-only">Copy an address</span><select class="input" id="lbAddrPick"><option value="">Copy an address from an existing location…</option>${addresses.map(a => `<option>${esc(a)}</option>`).join('')}</select></label>` : ''}
      <div class="field"><span>Names</span>
        <div class="seg two" role="tablist"><button type="button" data-mode="range">Range</button><button type="button" data-mode="list">List</button></div></div>
      <div id="lbRange">
        <div class="lb-grid">
          <label class="field"><span>Prefix</span><input class="input mono" id="lbPrefix" placeholder="Home-3301-" autocapitalize="characters" spellcheck="false"></label>
          <label class="field"><span>From</span><input class="input mono" id="lbFrom" placeholder="A" autocapitalize="characters" spellcheck="false"></label>
          <label class="field"><span>To</span><input class="input mono" id="lbTo" placeholder="G" autocapitalize="characters" spellcheck="false"></label>
          <label class="field"><span>Suffix</span><input class="input mono" id="lbSuffix" placeholder="" autocapitalize="characters" spellcheck="false"></label>
        </div>
        <label class="field"><span>Long name (optional)</span><input class="input" id="lbLong" placeholder="Garage · Shelf {n}"></label>
        <p class="hint" style="margin:-6px 0 14px">From/To are two numbers (type <b>01</b> to get 01, 02 … 10) or two letters. In the long name, <b>{n}</b> becomes that number or letter.</p>
      </div>
      <div id="lbList" hidden>
        <label class="field"><span>One location per line</span><textarea id="lbLines" class="bulk-text" rows="7" wrap="off" spellcheck="false" placeholder="G-01, Garage shelf 1, GAR-01&#10;G-02, Garage shelf 2, GAR-02&#10;CAGE-2, , CAGE2"></textarea></label>
        <p class="hint" style="margin:-6px 0 14px"><b>Short name, long name, barcode</b> — separated by commas, tabs (paste three columns from Excel) or “ | ”. Long name and barcode are optional; leave the long name empty with <b>, ,</b>. With three parts the last one is the Code 128 value.</p>
      </div>
      <label class="field"><span>Notes for every location (optional)</span><input class="input" id="lbNotes" maxlength="300"></label>
      <label class="check"><input type="checkbox" id="lbCodes" ${store.get('locBulk.codes', true) ? 'checked' : ''}><span id="lbCodesLbl">Give each a new barcode (the next LOC numbers)</span></label>
      <div class="lb-preview" id="lbPreview"></div>
      <div id="panelErr"></div>
      <button class="btn btn-primary btn-lg btn-block" id="lbGo" type="submit" disabled>${icon('plus')}Add locations</button>
    </form>
    <div id="lbResult"></div>`;

  let names = [], err = '';
  const setMode = m => {
    store.set('locBulk.mode', m);
    $$('.seg button', root).forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    $('#lbRange').hidden = m !== 'range'; $('#lbList').hidden = m !== 'list';
    refresh();
  };
  function refresh() {
    err = '';
    if (mode() === 'range') {
      const r = expandRange($('#lbFrom').value, $('#lbTo').value);
      err = r.error || '';
      const pre = $('#lbPrefix').value, suf = $('#lbSuffix').value, long = $('#lbLong').value.trim();
      names = (r.items || []).map(n => ({ short: (pre + n + suf).trim(), long: long ? long.replace(/\{n\}/gi, n) : '' }));
    } else names = parseLocLines($('#lbLines').value);
    const seen = new Set(), seenCode = new Map(), rows = names.map(x => {
      const k = x.short.toLowerCase(), c = (x.code || '').trim(), ck = c.toLowerCase();
      const owner = c && (seenCode.get(ck) || (locByCode(c) || {}).short);
      const why = x.short.length > 24 ? 'name too long' : seen.has(k) ? 'listed twice' : locByShort(x.short) ? 'already exists'
        : codeProblem(c) || (owner ? `barcode used by ${owner}` : '');
      seen.add(k);
      if (c && !why) seenCode.set(ck, x.short);
      return { ...x, code: c, why };
    });
    const typed = rows.some(x => x.code);
    $('#lbCodesLbl').textContent = mode() === 'list' && typed ? 'Give the ones without a barcode the next LOC numbers' : 'Give each a new barcode (the next LOC numbers)';
    const ok = rows.filter(x => !x.why);
    const addr = $('#lbAddr').value.trim();
    $('#lbPreview').innerHTML = err ? notice('warn', esc(err)) : rows.length ? `
      <div class="lbp-head"><b>${ok.length}</b> new location${ok.length === 1 ? '' : 's'}${rows.length > ok.length ? ` · ${rows.length - ok.length} skipped` : ''}</div>
      <div class="lbp-list">${rows.slice(0, 300).map(x => `<span class="lbp${x.why ? ' skip' : ''}" title="${esc(x.why || x.long)}">${esc(x.short)}${x.code ? `<i>${esc(x.code)}</i>` : ''}${x.why ? ` <small>${esc(x.why)}</small>` : ''}</span>`).join('')}</div>` : '';
    const go = $('#lbGo');
    go.disabled = !ok.length || !!err || !addr;
    go.innerHTML = icon('plus') + (!addr && ok.length ? 'Enter the address' : ok.length ? `Add ${ok.length} location${ok.length === 1 ? '' : 's'}` : 'Add locations');
  }
  $$('.seg button', root).forEach(b => { b.onclick = () => setMode(b.dataset.mode); });
  ['lbFrom', 'lbTo', 'lbPrefix', 'lbSuffix', 'lbLong', 'lbLines', 'lbAddr'].forEach(id => { $('#' + id).oninput = refresh; });
  if ($('#lbAddrPick')) $('#lbAddrPick').onchange = ev => { if (ev.target.value) { $('#lbAddr').value = ev.target.value; ev.target.value = ''; refresh(); } };
  $('#lbCodes').onchange = ev => store.set('locBulk.codes', ev.target.checked);
  setMode(mode());

  $('#lbForm').onsubmit = async ev => {
    ev.preventDefault();
    refresh();
    const address = $('#lbAddr').value.trim();
    if (!address) return toast('Enter the address first.', true);
    const list = names.filter(x => x.short && x.short.length <= 24).map(x => ({ short: x.short, long: x.long || '', ...(x.code ? { code: x.code.trim() } : {}) }));
    if (!list.length) return;
    const btn = $('#lbGo');
    busyBtn(btn, true, `Adding ${list.length}…`);
    $('#panelErr').innerHTML = '';
    try {
      const r = await call('locationAddMany', { locations: list, address, notes: $('#lbNotes').value.trim(), codes: $('#lbCodes').checked });
      if (stale(token)) return;
      store.set('locBulk.address', address);
      S.locations = r.locations; S.locAt = Date.now(); store.set('locations', S.locations);
      const added = r.added || [], skipped = r.skipped || [], printable = added.filter(l => l.code);
      $('#lbResult').innerHTML = `
        <div class="section-label">Added</div>
        <div class="card pad">
          ${notice(skipped.length ? 'warn' : 'ok', `Added <b>${added.length}</b> location${added.length === 1 ? '' : 's'} at ${esc(address.split('\n')[0])}.` +
            (skipped.length ? `<br>${skipped.length} skipped: ${skipped.slice(0, 8).map(x => `${esc(x.short)} (${esc(x.reason)})`).join(', ')}${skipped.length > 8 ? '…' : ''}` : '') +
            (r.slow ? '<br><small>Your Apps Script is older than v1.6.0, so they were added one at a time. Paste the new Code.gs and deploy a new version to add them in one step.</small>' : ''))}
          <div class="btn-row" style="margin-top:12px">
            ${printable.length ? `<button type="button" class="btn btn-primary" id="lbPrint">${icon('print')}Print ${printable.length} label${printable.length === 1 ? '' : 's'}</button>` : ''}
            <a class="btn" href="#/locations">${icon('locations')}All locations</a>
          </div>
        </div>`;
      if ($('#lbPrint')) $('#lbPrint').onclick = () => printLabels(printable);
      toast(`Added ${added.length} location${added.length === 1 ? '' : 's'}`);
      if (mode() === 'list') $('#lbLines').value = ''; else { $('#lbFrom').value = ''; $('#lbTo').value = ''; }
      busyBtn(btn, false);
      refresh();
      $('#lbResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (ex) { busyBtn(btn, false); refresh(); $('#panelErr').innerHTML = notice('err', esc(ex.message)); }
  };
}

function printLabels(list, layout = store.get('print.layout', 'sheet')) {
  if (!list.length) return toast('No labels to print.', true);
  $('#printArea').className = 'print-area ' + (layout === 'single' ? 'pa-single' : 'pa-sheet');
  $('#printArea').innerHTML = list.map(l => `<div class="label"><img src="${barcodeUrl(l.code)}" alt=""><div class="ln">${esc(l.short)}</div>${l.long ? `<div class="ll">${esc(l.long)}</div>` : ''}</div>`).join('');
  const imgs = $$('#printArea img');
  Promise.all(imgs.map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))).then(() => setTimeout(() => window.print(), 50));
}

async function viewLocationForm(root, short) {
  const token = current();
  root.innerHTML = skeleton(1, 320);
  try { await loadLocations(); } catch (e) { root.innerHTML = notice('err', esc(e.message)); return; }
  if (stale(token)) return;
  const l = short ? locByShort(short) : null;
  if (short && !l) { root.innerHTML = notice('warn', 'Location not found.'); return; }
  $('#pageTitle').textContent = l ? 'Edit ' + l.short : 'New location';
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon(l ? 'edit' : 'plus')}</div><div><h1>${l ? 'Edit ' + esc(l.short) : 'New location'}</h1><p>Scan the Code 128 label stuck on the shelf, or generate a new one to print.</p></div></div>
    <form class="card panel" id="locForm" autocomplete="off">
      <label class="field"><span>Short name *</span><input id="fShort" maxlength="24" autocapitalize="characters" placeholder="A-01" value="${esc(l ? l.short : '')}" required></label>
      <label class="field"><span>Long name</span><input id="fLong" placeholder="Aisle A · Shelf 1" value="${esc(l ? l.long : '')}"></label>
      <div class="field"><span>Barcode (Code 128)</span>
        <div class="loc-pick"><input class="input mono" id="fCode" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="LOC00001" value="${esc(l ? l.code : '')}">
        <button type="button" class="btn" id="fScan" aria-label="Scan barcode">${icon('scan')}</button>
        <button type="button" class="btn" id="fGen" aria-label="Generate a new barcode">${icon('wand')}</button></div>
        <p class="hint">Scan button: use a Code 128 label already on the shelf. Wand: create the next LOC number to print.</p></div>
      <div class="barcode-card" id="preview" style="margin-bottom:14px"></div>
      <label class="field"><span>Address</span><textarea id="fAddr" placeholder="Street, city — where this location physically is">${esc(l ? l.address : '')}</textarea></label>
      <label class="field"><span>Notes</span><input id="fNotes" value="${esc(l ? l.notes : '')}"></label>
      <div id="panelErr"></div>
      <button class="btn btn-primary btn-lg btn-block" id="save" type="submit">${icon('check')}${l ? 'Save changes' : 'Add location'}</button>
      ${l ? `<button class="btn btn-ghost btn-block" type="button" id="del" style="margin-top:10px">${icon('dispose')}Delete location</button>` : ''}
    </form>`;
  const codeIn = $('#fCode'), prev = $('#preview');
  let t;
  const drawPreview = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const v = codeIn.value.trim();
      prev.innerHTML = v ? `<img src="${barcodeUrl(v)}" alt="Barcode preview"><div class="bc-name">${esc($('#fShort').value.trim() || '—')}</div>` : '<div class="bc-empty">Barcode preview</div>';
    }, 250);
  };
  codeIn.oninput = drawPreview; $('#fShort').oninput = drawPreview; drawPreview();
  $('#fScan').onclick = async () => {
    const res = await scanCode({ kind: 'location', title: 'Scan location label', hint: 'Scan the barcode stuck on this location',
      validate: c => {
        if (isAuctionId(c)) return `That’s Auction ID ${c} — scan the location’s label.`;
        const o = locByCode(c); return o && (!l || o.short !== l.short) ? `Already used by ${o.short}` : true;
      } });
    if (res?.code) { codeIn.value = res.code; drawPreview(); toast('Barcode set'); }
    else if (res?.type) codeIn.focus();
  };
  $('#fGen').onclick = async () => {
    const btn = $('#fGen'); btn.disabled = true;
    try { const r = await call('nextCode'); codeIn.value = r.code; drawPreview(); toast('New barcode ' + r.code); }
    catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; }
  };
  $('#locForm').onsubmit = async e => {
    e.preventDefault();
    const btn = $('#save');
    const payload = { original: l ? l.short : '', short: $('#fShort').value.trim(), long: $('#fLong').value.trim(), code: codeIn.value.trim(), address: $('#fAddr').value.trim(), notes: $('#fNotes').value.trim() };
    if (!payload.short) return toast('Short name is required.', true);
    if (isAuctionId(payload.code)) return toast('A plain 5–12 digit number reads as an Auction ID. Use something like LOC00001.', true);
    if (/[^\x20-\x7e]/.test(payload.code)) return toast('Code 128 labels can only use plain letters, digits and symbols.', true);
    busyBtn(btn, true, 'Saving…');
    try {
      const r = await call('locationSave', payload);
      S.locations = r.locations; S.locAt = Date.now(); S.invAt = 0; store.set('locations', S.locations);
      toast(l ? 'Saved' : 'Location added');
      go('locations/' + encodeURIComponent(r.location.short));
    } catch (ex) { busyBtn(btn, false); $('#panelErr').innerHTML = notice('err', esc(ex.message)); }
  };
  const del = $('#del');
  if (del) del.onclick = async () => {
    if (!(await confirmSheet({ title: `Delete ${l.short}?`, body: l.count ? `It still has ${l.count} item(s) — move them first.` : 'This removes the row from the Locations tab.', ok: 'Delete', danger: true }))) return;
    try { const r = await call('locationDelete', { short: l.short }); S.locations = r.locations; S.locAt = Date.now(); store.set('locations', S.locations); toast('Deleted'); go('locations'); }
    catch (ex) { toast(ex.message, true); }
  };
}

/* =============================== SALES =============================== */
/* =============================== MOVE (by location) =============================== */
const NO_LOC = '__none__';   // "items with no location" in the From list

/**
 * #/move                 pick the From location
 * #/move/loc/<short>     start from that location (Locations page)
 * #/move/unassigned      start from items with no location
 * #/move/<auction id>    start from that item's location with it ticked (Look up › Move)
 */
async function viewMove(root, a, b) {
  const token = current();
  let from = a === 'loc' && b ? b : a === 'unassigned' ? NO_LOC : store.get('move.from', '');
  let preselect = a && isAuctionId(String(a)) ? String(a) : '';
  let items = [], undo = null;
  const picked = new Set(preselect ? [preselect] : []);

  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('move')}</div><div><h1>Move</h1><p>Pick a location, tick the items, then choose where they go.</p></div></div>
    <div class="card panel" id="fromCard">${skeleton(1, 60)}</div>
    <div id="moveMsg"></div>
    <div id="moveList"></div>
    <div class="move-bar" id="moveBar" hidden></div>`;

  try { await loadLocations(); } catch { /* the cached list is used */ }
  if (stale(token)) return;

  if (preselect) {
    try {
      const d = await call('lookup', { id: preselect, quiet: true, sheetOnly: true });
      if (stale(token)) return;
      const it = d.item;
      if (!it) { $('#moveMsg').innerHTML = notice('warn', `<b>${esc(preselect)}</b> isn’t in inventory yet. <a href="#/receive/${esc(preselect)}">Receive it</a> first.`); preselect = ''; picked.clear(); }
      else if (CLOSED.includes(it.status)) { $('#moveMsg').innerHTML = notice('warn', `<b>${esc(preselect)}</b> is ${esc(it.status)}, so it isn’t on any location’s list.`); preselect = ''; picked.clear(); }
      else from = it.location || NO_LOC;
    } catch (e) { $('#moveMsg').innerHTML = notice('err', esc(e.message)); }
  }

  const fromLabel = v => v === NO_LOC ? 'no location' : v;
  const drawFrom = () => {
    const p = locationPicker('moveFrom', from === NO_LOC ? '' : from, 'From', { none: '— Choose a location —' });
    $('#fromCard').innerHTML = p.html;
    $('#moveFrom').insertAdjacentHTML('beforeend', `<option value="${NO_LOC}">Items with no location</option>`);
    if (from === NO_LOC) $('#moveFrom').value = NO_LOC;
    p.wire($('#fromCard'), v => { from = v; store.set('move.from', v === NO_LOC ? '' : v); picked.clear(); preselect = ''; $('#moveMsg').innerHTML = ''; loadItems(); });
  };

  const drawBar = () => {
    const bar = $('#moveBar');
    if (!from) { bar.hidden = true; return; }
    const toWas = $('#moveTo') ? $('#moveTo').value : store.get('move.to', '');
    const p = locationPicker('moveTo', toWas, 'Move to', { none: '— Choose destination —' });
    bar.hidden = false;
    bar.innerHTML = `<div class="card mb-inner">${p.html}<button class="btn btn-primary btn-lg btn-block" id="moveGo" type="button"></button></div>`;
    p.wire(bar, v => { store.set('move.to', v); label(); });
    $('#moveGo').onclick = doMove;
    label();
  };

  const label = () => {
    const go = $('#moveGo'); if (!go) return;
    const to = $('#moveTo').value, n = picked.size, same = to && from !== NO_LOC && to.toLowerCase() === from.toLowerCase();
    go.disabled = !n || !to || same;
    go.innerHTML = icon('move') + (!n ? 'Tick the items to move' : !to ? `Choose where ${n === 1 ? 'it goes' : 'they go'}` : same ? 'Pick a different location'
      : `Move ${n} item${n === 1 ? '' : 's'} → ${esc(to)}`);
    const all = $('#mvAll');
    if (all) {
      const vis = visible();
      all.checked = vis.length > 0 && vis.every(it => picked.has(it.id));
      all.indeterminate = !all.checked && vis.some(it => picked.has(it.id));
    }
    const c = $('#mvCount'); if (c) c.textContent = `${n} of ${items.length} selected`;
  };

  const filterText = () => ($('#mvFilter') ? $('#mvFilter').value.trim().toLowerCase() : '');
  const visible = () => { const f = filterText(); return f ? items.filter(it => it.id.includes(f) || (it.title || '').toLowerCase().includes(f)) : items; };

  const drawList = () => {
    const box = $('#moveList');
    if (!items.length) { box.innerHTML = `<div class="card"><div class="empty">${from === NO_LOC ? 'Every item in stock has a location.' : `Nothing stocked at ${esc(from)}.`}</div></div>`; return; }
    const listHtml = list => list.map(it => `<li class="${picked.has(it.id) ? 'on' : ''}" data-id="${esc(it.id)}"><label>
      <input type="checkbox" value="${esc(it.id)}" ${picked.has(it.id) ? 'checked' : ''} aria-label="Select ${esc(it.id)}">
      <span class="mp">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>
      <span class="mt"><div>${esc(it.title || 'Item ' + it.id)}</div><div>#${esc(it.id)} · ${esc(it.status)}${it.condition ? ' · ' + esc(it.condition) : ''}</div></span></label></li>`).join('');
    const head = $('#mvHead');
    if (!head) {
      box.innerHTML = `
        <div class="section-label">${items.length} item${items.length === 1 ? '' : 's'} at ${esc(fromLabel(from))}</div>
        <div class="card move-card">
          <div class="move-head" id="mvHead">
            <label class="check"><input type="checkbox" id="mvAll">Select all</label>
            <span class="dim" id="mvCount"></span>
          </div>
          ${items.length > 8 ? `<div class="mv-filter"><input class="input" id="mvFilter" type="search" placeholder="Filter by ID or title" autocomplete="off"></div>` : ''}
          <ul class="mini-list move-list" id="mvList"></ul>
        </div>`;
      $('#mvAll').onchange = ev => { visible().forEach(it => ev.target.checked ? picked.add(it.id) : picked.delete(it.id)); paint(); };
      if ($('#mvFilter')) $('#mvFilter').oninput = paint;
      $('#mvList').onchange = ev => {
        const cb = ev.target.closest('input[type=checkbox]'); if (!cb) return;
        cb.checked ? picked.add(cb.value) : picked.delete(cb.value);
        cb.closest('li').classList.toggle('on', cb.checked);
        label();
      };
    }
    function paint() { const vis = visible(); $('#mvList').innerHTML = vis.length ? listHtml(vis) : '<li><div class="empty">No items match.</div></li>'; label(); }
    paint();
  };

  async function loadItems() {
    const t = current();
    undo = null;
    $('#moveList').innerHTML = from ? `<div class="section-label">Loading…</div>${skeleton(3, 64)}` : '';
    drawBar();
    if (!from) return;
    try {
      const r = await call('locationItems', { short: from === NO_LOC ? '' : from });
      if (stale(t) || stale(token)) return;
      items = r.items || [];
      for (const id of [...picked]) if (!items.some(it => it.id === id)) picked.delete(id);
      $('#moveList').innerHTML = '';
      drawList();
      label();
      if (preselect) { $(`#mvList li[data-id="${CSS.escape(preselect)}"]`)?.scrollIntoView({ block: 'center' }); preselect = ''; }
    } catch (e) { if (!stale(t)) $('#moveList').innerHTML = `<div class="card pad">${notice('err', esc(e.message))}</div>`; }
  }

  async function doMove(ev, ids = [...picked], dest = $('#moveTo').value, isUndo = false) {
    const go = $('#moveGo');
    if (!ids.length || !dest) return;
    busyBtn(go, true, isUndo ? 'Undoing…' : `Moving ${ids.length}…`);
    try {
      const r = await call('moveMany', { ids, to: dest });
      if (stale(token)) return;
      const moved = r.moved || [], notRun = (r.skipped || []).filter(x => /^not run/i.test(x.reason)).map(x => x.id);
      const skipped = (r.skipped || []).filter(x => !notRun.includes(x.id));
      const fromWas = from;
      picked.clear();
      notRun.forEach(id => picked.add(id));   // left over when the server ran out of time: still ticked, tap Move again
      S.locAt = 0; S.invAt = 0;
      loadLocations(true).catch(() => {});
      const skipTxt = (skipped.length ? `<br>${skipped.length} not moved: ${skipped.slice(0, 6).map(s => `${esc(s.id)} (${esc(s.reason)})`).join(', ')}${skipped.length > 6 ? '…' : ''}` : '')
        + (notRun.length ? `<br><b>${notRun.length} not done yet</b> — they’re still ticked. Tap <b>Move</b> again to finish.` : '');
      const canUndo = !isUndo && moved.length && fromWas !== NO_LOC && !notRun.length;
      $('#moveMsg').innerHTML = notice(skipped.length || notRun.length ? 'warn' : 'ok',
        `${isUndo ? 'Moved back:' : 'Moved'} <b>${moved.length}</b> item${moved.length === 1 ? '' : 's'} ${isUndo ? 'to' : 'from ' + esc(fromLabel(fromWas)) + ' to'} <b>${esc(r.to || dest)}</b>.${skipTxt}` +
        (canUndo ? ` <button type="button" class="linkish" id="mvUndo">Undo</button>` : '') + (r.slow ? '<br><small>Your Apps Script is older than v1.5.0, so items moved one at a time. Paste the new Code.gs and deploy a new version to move them all in one step.</small>' : ''));
      undo = canUndo ? { ids: moved.map(m => m.id), to: fromWas } : null;
      if (undo) $('#mvUndo').onclick = () => doMove(null, undo.ids, undo.to, true);
      toast(`${isUndo ? 'Moved back' : 'Moved'} ${moved.length} → ${r.to || dest}`);
      navigator.vibrate?.(40);
      $('#moveMsg').scrollIntoView({ behavior: 'smooth', block: 'center' });
      const t = current();
      const fresh = await call('locationItems', { short: fromWas === NO_LOC ? '' : fromWas });
      if (stale(t) || stale(token)) return;
      items = fresh.items || [];
      $('#moveList').innerHTML = '';
      drawList();
      label();
    } catch (e) {
      if (stale(token)) return;
      toast(e.message, true);
      $('#moveMsg').innerHTML = notice('err', esc(e.message));
    } finally { if (!stale(token) && $('#moveGo')) { busyBtn($('#moveGo'), false); label(); } }
  }

  drawFrom();
  loadItems();
}

/* =============================== BULK RECEIVE =============================== */
/**
 * Pasted rows (from Excel: one item per row, cells separated by tabs) -> sliBuy Auction IDs.
 * With several columns it uses the column headed "Auction…", otherwise the column where most rows hold a
 * 5–9 digit number. One column or a plain list: every 5–9 digit number. Home Depot SKUs are set aside.
 */
function parseBulk(text) {
  const norm = c => {
    let t = String(c || '').trim().replace(/^#/, '').replace(/\.0+$/, '');
    if (/^\d{1,3}(,\d{3})+$/.test(t)) t = t.replace(/,/g, '');      // Excel thousands separators
    return t;
  };
  const isId = t => /^\d{5,9}$/.test(t);
  const lines = String(text || '').split(/\r?\n/).filter(l => l.trim());
  const rows = lines.map(l => l.split('\t'));
  const out = { ids: [], dupes: 0, hd: [], noId: [], column: null, header: '' };
  const seen = new Set();
  const take = (t, line) => {
    if (/^100\d{7}$/.test(t)) { if (!out.hd.includes(t)) out.hd.push(t); return; }
    if (!isId(t)) return false;
    if (seen.has(t)) { out.dupes++; return true; }
    seen.add(t); out.ids.push({ id: t, line });
    return true;
  };
  const wide = rows.some(r => r.length > 1);
  if (wide) {
    const n = Math.max(...rows.map(r => r.length));
    let col = -1, start = 0;
    const head = rows[0].map(c => c.trim());
    const byName = head.findIndex(c => /auction/i.test(c) && !isId(norm(c)));
    if (byName >= 0) { col = byName; start = 1; out.header = head[col]; }
    else {
      let best = 0;
      for (let c = 0; c < n; c++) {
        const score = rows.filter(r => isId(norm(r[c])) || /^100\d{7}$/.test(norm(r[c]))).length;
        if (score > best) { best = score; col = c; }
      }
    }
    out.column = col >= 0 ? col + 1 : null;
    rows.slice(start).forEach((r, i) => {
      const t = col >= 0 ? norm(r[col]) : '';
      if (take(t, start + i + 1) === undefined) return;            // Home Depot SKU, set aside
      if (!isId(t)) out.noId.push(lines[start + i].replace(/\t/g, ' · ').slice(0, 80));
    });
  } else {
    lines.forEach((l, i) => {
      const tokens = l.split(/[\s;|]+/).flatMap(t => (/^\d{1,3}(,\d{3})+$/.test(t) ? [t] : t.split(','))).map(norm).filter(Boolean);
      let any = false;
      for (const t of tokens) { const r = take(t, i + 1); if (r !== false) any = true; }
      if (!any) out.noId.push(l.slice(0, 80));
    });
  }
  return out;
}

const BULK_PACE_MS = 700;   // at most about one item every 0.7 s, so sliBuy and the sheet aren't flooded

function viewBulk(root) {
  const token = current();
  const pick = locationPicker('bulkLoc', store.get('bulk.location', ''), 'Location *', { none: '— Choose a location —' });
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('bulk')}</div><div><h1>Bulk receive</h1><p>Paste Auction IDs from Excel. Each one is looked up on sliBuy and received at its winning bid into one location.</p></div></div>
    <form class="card panel" id="bulkForm" autocomplete="off">
      ${pick.html}
      <label class="field"><span>Auction IDs</span>
        <textarea id="bulkText" class="bulk-text" rows="8" spellcheck="false" wrap="off" placeholder="Copy the rows in Excel and paste them here.\nOne item per row. A column headed “Auction ID” is used if there is one."></textarea></label>
      <div id="bulkParse" class="bulk-parse hint">Nothing pasted yet.</div>
      <label class="field" style="margin-top:14px"><span>Notes for every item (optional)</span><input id="bulkNotes" class="input" maxlength="300" placeholder="e.g. Pallet 12"></label>
      <label class="check"><input type="checkbox" id="bulkMove" ${store.get('bulk.moveExisting', false) ? 'checked' : ''}>Move items already in stock to this location</label>
      <p class="hint" style="margin:0 0 14px">Items the app can’t receive on its own (live auction, no winning bid, not on sliBuy, already sold) are listed at the end with a link to receive them by hand.</p>
      <div id="panelErr"></div>
      <button class="btn btn-primary btn-lg btn-block" id="bulkGo" type="submit" disabled>${icon('bulk')}Receive</button>
    </form>
    <div id="bulkRun"></div>`;

  let parsed = parseBulk('');
  const sel = () => $('#bulkLoc').value;
  const refresh = () => {
    parsed = parseBulk($('#bulkText').value);
    const p = parsed, bits = [];
    if (p.dupes) bits.push(`${p.dupes} duplicate${p.dupes === 1 ? '' : 's'} removed`);
    if (p.column) bits.push(`using column ${p.column}${p.header ? ` (“${esc(p.header)}”)` : ''}`);
    let html = p.ids.length || p.hd.length || p.noId.length
      ? `<b>${p.ids.length}</b> Auction ID${p.ids.length === 1 ? '' : 's'}${bits.length ? ' · ' + bits.join(' · ') : ''}`
      : 'Nothing pasted yet.';
    if (p.ids.length > 60) html += `<br>About ${Math.ceil(p.ids.length * 2.5 / 60)} min — keep this screen open while it runs.`;
    if (p.hd.length) html += `<br>${icon('alert')} ${p.hd.length} Home Depot SKU${p.hd.length === 1 ? '' : 's'} left out — receive those one at a time with the scanner.`;
    if (p.noId.length) html += `<details><summary>${p.noId.length} row${p.noId.length === 1 ? '' : 's'} without an Auction ID</summary><ul>${p.noId.slice(0, 20).map(l => `<li>${esc(l)}</li>`).join('')}${p.noId.length > 20 ? `<li>…and ${p.noId.length - 20} more</li>` : ''}</ul></details>`;
    $('#bulkParse').innerHTML = html;
    const go = $('#bulkGo');
    go.disabled = !p.ids.length || !sel();
    go.innerHTML = icon('bulk') + (p.ids.length ? `Receive ${p.ids.length} item${p.ids.length === 1 ? '' : 's'}` : 'Receive') + (sel() ? ' → ' + esc(sel()) : '');
  };
  const onLoc = v => { store.set('bulk.location', v); refresh(); };
  pick.wire(root, onLoc);
  $('#bulkText').oninput = refresh;
  $('#bulkMove').onchange = ev => store.set('bulk.moveExisting', ev.target.checked);
  refresh();
  loadLocations().then(() => {
    if (stale(token) || !$('#bulkLoc') || $('#bulkLoc').disabled) return;
    if (!S.locations.length) { $('#panelErr').innerHTML = notice('warn', 'Add a location first in <a href="#/locations/new">Admin › Locations</a>.'); return; }
    const fresh = locationPicker('bulkLoc', $('#bulkLoc').value || store.get('bulk.location', ''), 'Location *', { none: '— Choose a location —' });
    $('#bulkLoc').closest('.field').outerHTML = fresh.html;   // the list may have been empty before the first load
    fresh.wire(root, onLoc);
    refresh();
  }).catch(() => {});

  $('#bulkForm').onsubmit = ev => {
    ev.preventDefault();
    const loc = sel();
    if (!loc) { toast('Choose the location first.', true); return $('#bulkLoc').focus(); }
    if (!parsed.ids.length) return toast('Paste some Auction IDs first.', true);
    runBulk(token, parsed.ids.map(x => x.id), { loc, notes: $('#bulkNotes').value.trim(), moveExisting: $('#bulkMove').checked });
  };
}

async function runBulk(token, ids, opt) {
  const form = $('#bulkForm'), box = $('#bulkRun');
  form.querySelectorAll('input, textarea, select, button').forEach(el => { el.disabled = true; });
  const rows = ids.map(id => ({ id, state: 'wait', title: '', msg: 'Waiting' }));
  const n = { received: 0, moved: 0, skipped: 0, attention: 0, error: 0 };
  let stopped = false, lock = null, streak = 0;
  const alive = () => !stale(token) && !!$('#bulkRun');
  const ICON = { wait: '', work: '<span class="spinner sm"></span>', received: icon('check'), moved: icon('move'), skipped: icon('info'), attention: icon('alert'), error: icon('close') };

  box.innerHTML = `
    <div class="section-label">Progress</div>
    <div class="card pad bulk-head">
      <div class="bulk-bar"><i id="bulkBar"></i></div>
      <div class="bulk-counts" id="bulkCounts"></div>
      <div class="bulk-actions" id="bulkActions"><button type="button" class="btn" id="bulkStop">${icon('close')}Stop</button></div>
    </div>
    <div class="card"><ul class="bulk-list" id="bulkList">${rows.map((r, i) => `<li id="br${i}" class="wait"><span class="bi"></span><span class="bt"><b>${esc(r.id)}</b><small>Waiting</small></span></li>`).join('')}</ul></div>`;
  const draw = i => {
    const r = rows[i], li = $('#br' + i);
    if (!li) return;
    li.className = r.state;
    const link = r.state === 'attention' || r.state === 'error' ? `<a class="btn btn-sm" href="#/receive/${esc(r.id)}">Receive</a>` : r.state === 'skipped' || r.state === 'received' || r.state === 'moved' ? `<a class="bl" href="#/lookup/${esc(r.id)}" aria-label="Look up ${esc(r.id)}">${icon('chevron')}</a>` : '';
    li.innerHTML = `<span class="bi">${ICON[r.state] || ''}</span><span class="bt"><span class="l1"><b>${esc(r.id)}</b>${r.title ? `<span class="ttl"> · ${esc(r.title)}</span>` : ''}</span><small>${esc(r.msg)}</small></span>${link}`;
  };
  const counts = done => {
    $('#bulkBar').style.width = (100 * done / rows.length) + '%';
    $('#bulkCounts').innerHTML = `<b>${done}</b> of ${rows.length} · ${[
      n.received && `<span class="pos">${n.received} received</span>`, n.moved && `${n.moved} moved`, n.skipped && `${n.skipped} skipped`,
      n.attention && `<span class="warn-t">${n.attention} need you</span>`, n.error && `<span class="neg">${n.error} failed</span>`].filter(Boolean).join(' · ') || 'starting…'}`;
  };
  $('#bulkStop').onclick = () => { stopped = true; $('#bulkStop').disabled = true; $('#bulkStop').innerHTML = 'Stopping after this item…'; };
  const leaving = e => { e.preventDefault(); e.returnValue = ''; };
  window.addEventListener('beforeunload', leaving);
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not supported or not allowed */ }
  counts(0);
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const once = async (action, data) => {
    try { return await call(action, data); }
    catch (e) {
      if (e.status === 401 || e.status === 400) throw e;               // signed out, or the sheet said no: don't repeat it
      await new Promise(r => setTimeout(r, 2000));
      return call(action, data);                                         // one retry for a dropped connection
    }
  };

  let i = 0;
  for (; i < rows.length; i++) {
    if (stopped || !alive()) break;
    const r = rows[i], t0 = Date.now();
    r.state = 'work'; r.msg = 'Looking up on sliBuy…'; draw(i);
    $('#br' + i)?.scrollIntoView({ block: 'nearest' });
    try {
      const d = await once('lookup', { id: r.id, quiet: true });
      const e = ext(d), it = d.item;
      r.title = e.title || (it && it.title) || '';
      if (it && CLOSED.includes(it.status)) { r.state = 'attention'; r.msg = `Already ${it.status} — receive it by hand to restock it`; }
      else if (it && !opt.moveExisting) { r.state = 'skipped'; r.msg = `Already ${it.status}${it.location ? ' at ' + it.location : ''}`; }
      else if (it && (it.location || '').toLowerCase() === opt.loc.toLowerCase()) { r.state = 'skipped'; r.msg = `Already ${it.status} at ${opt.loc}`; }
      else if (it) {
        r.msg = 'Moving…'; draw(i);
        await once('move', { id: r.id, to: opt.loc, bulk: true });
        r.state = 'moved'; r.msg = `Moved ${it.location ? 'from ' + it.location + ' ' : ''}to ${opt.loc}`;
      }
      else if (!e.found) { r.state = 'attention'; r.msg = e.ok ? 'sliBuy didn’t return this auction — check the ID' : `Couldn’t reach sliBuy: ${e.error}`; }
      else if (e.live) { r.state = 'attention'; r.msg = `Auction still live (current bid ${money(e.price)}) — enter what you paid`; }
      else if (e.winningBid === null) { r.state = 'attention'; r.msg = 'No winning bid on sliBuy — enter the purchase price'; }
      else {
        r.msg = 'Receiving…'; draw(i);
        await once('receive', { id: r.id, location: opt.loc, purchasePrice: e.winningBid, item: e.snapshot, notes: opt.notes, bulk: true });
        r.state = 'received'; r.msg = `Received at ${money(e.winningBid)} → ${opt.loc}`;
      }
      streak = 0;
    } catch (err) {
      r.state = 'error'; r.msg = err.message || 'Failed';
      if (err.status === 401) { draw(i); n.error++; counts(i + 1); toast('Signed out — sign in and run the rest again.', true); i++; break; }
      streak++;
    }
    n[r.state === 'attention' ? 'attention' : r.state]++;
    draw(i); counts(i + 1);
    if (streak >= 3) { toast('Stopped after 3 failures in a row — check the connection.', true); i++; break; }
    const wait = BULK_PACE_MS - (Date.now() - t0);
    if (wait > 0) await new Promise(res => setTimeout(res, wait));
  }

  window.removeEventListener('beforeunload', leaving);
  try { await lock?.release(); } catch { /* already released */ }
  S.invAt = 0; S.locAt = 0;                                              // inventory and location counts changed
  if (!alive()) return;
  const left = rows.slice(i).map(r => r.id);
  rows.slice(i).forEach((r, k) => { r.msg = 'Not run'; draw(i + k); });
  const redo = rows.filter(r => r.state === 'attention' || r.state === 'error').map(r => r.id);
  const summary = [n.received && `${n.received} received`, n.moved && `${n.moved} moved`, n.skipped && `${n.skipped} skipped`,
    n.attention && `${n.attention} need you`, n.error && `${n.error} failed`, left.length && `${left.length} not run`].filter(Boolean).join(' · ');
  $('#bulkActions').innerHTML = `
    ${redo.length ? `<button type="button" class="btn" id="bulkCopy">${icon('check')}Copy the ${redo.length} that need you</button>` : ''}
    ${left.length ? `<button type="button" class="btn" id="bulkRest">${icon('refresh')}Run the ${left.length} not run</button>` : ''}
    <button type="button" class="btn btn-primary" id="bulkAgain">${icon('plus')}New batch</button>`;
  $('#bulkCounts').insertAdjacentHTML('beforebegin', notice(n.error || n.attention ? 'warn' : 'ok', `<b>Done.</b> ${summary || 'Nothing to do.'}`));
  $('#bulkCopy') && ($('#bulkCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(redo.join('\n')); toast('Copied'); } catch { toast('Couldn’t copy', true); }
  });
  $('#bulkRest') && ($('#bulkRest').onclick = () => { $('#bulkText').value = left.join('\n'); unlock(); $('#bulkText').dispatchEvent(new Event('input')); $('#bulkRun').innerHTML = ''; $('#bulkForm').scrollIntoView({ behavior: 'smooth' }); });
  $('#bulkAgain').onclick = () => { $('#bulkText').value = ''; unlock(); $('#bulkText').dispatchEvent(new Event('input')); $('#bulkRun').innerHTML = ''; $('#bulkText').focus(); };
  function unlock() { form.querySelectorAll('input, textarea, select, button').forEach(el => { el.disabled = false; }); }
  toast(summary ? 'Bulk receive done: ' + summary : 'Bulk receive done');
  navigator.vibrate?.(80);
}

async function viewSales(root) {
  const days = store.get('salesDays', 30);
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('sales')}</div><div><h1>Sales</h1><p>Everything closed out (sold, scrapped, destroyed) in the period.</p></div></div>
    <div class="seg" role="tablist">${[7, 30, 90].map(n => `<button role="tab" data-d="${n}" class="${n === days ? 'on' : ''}" aria-selected="${n === days}">${n} days</button>`).join('')}</div>
    <div id="salesBody">${skeleton(2, 90)}</div>`;
  $$('.seg button', root).forEach(b => b.onclick = () => {
    $$('.seg button', root).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    store.set('salesDays', +b.dataset.d); loadSales(+b.dataset.d);
  });
  loadSales(days);
}

async function loadSales(days) {
  const token = current(), body = $('#salesBody');
  body.innerHTML = skeleton(1, 190) + skeleton(1, 220);
  try {
    const s = await call('sales', { days });
    if (stale(token) || !$('#salesBody')) return;
    const c = s.current, p = s.previous;
    const delta = (a, b) => {
      if (!b && !a) return '<span class="dim">no change</span>';
      const d = Math.round((a - b) * 100) / 100;
      return `<span class="delta ${d > 0 ? 'pos' : d < 0 ? 'neg' : 'dim'}">${d > 0 ? '▲' : d < 0 ? '▼' : ''} ${money(Math.abs(d))}</span> <span class="dim">vs prior ${days}d</span>`;
    };
    const range = `${new Date(s.from + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${new Date(s.to + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    body.innerHTML = `
      <div class="big-stats">
        <div class="stat"><div class="k">Gross</div><div class="v">${money(c.gross)}</div><div class="s">${delta(c.gross, p.gross)}</div></div>
        <div class="stat"><div class="k">Net</div><div class="v ${c.net < 0 ? 'neg' : c.net > 0 ? 'pos' : ''}">${signed(c.net)}</div><div class="s">${delta(c.net, p.net)}</div></div>
        <div class="stat"><div class="k">Items closed</div><div class="v">${c.count}</div><div class="s">${c.sold} sold · ${c.scrapped} scrapped · ${c.destroyed} destroyed</div></div>
        <div class="stat"><div class="k">Cost of goods</div><div class="v">${money(c.cogs)}</div><div class="s">purchase price of closed items</div></div>
      </div>
      <div class="section-label">Daily gross · ${range}</div>
      <div class="card chart-wrap" id="chart"></div>
      <details class="table-view card"><summary class="pad" style="padding:12px 14px">Show daily numbers as a table</summary>
        <table class="data"><thead><tr><th>Day</th><th>Items</th><th>Gross</th><th>Net</th></tr></thead><tbody>${s.daily.slice().reverse().filter(d => d.count).map(d =>
          `<tr><td>${new Date(d.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</td><td>${d.count}</td><td>${money(d.gross)}</td><td class="${d.net < 0 ? 'neg' : ''}">${signed(d.net)}</td></tr>`).join('') || '<tr><td colspan="4" class="dim">No sales in this period.</td></tr>'}</tbody></table></details>
      <p class="defs"><b>Gross</b> = sale amounts + scrap amounts. <b>Net</b> = gross − purchase price of every item closed in the period, including destroyed items (sold $0). Dated by the item’s Closed date in the sheet.</p>
      <div class="section-label">Closed in this period</div>
      <div class="card">${s.recent.length ? `<ul class="mini-list">${s.recent.map(r => `<li><a href="#/lookup/${esc(r.id)}">
        <span class="mp">${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>
        <span class="mt"><div>${esc(r.title || 'Auction ' + r.id)}</div><div>${statusChip(r.status).replace('class="chip', 'style="height:20px;font-size:11px;padding:0 7px" class="chip')} ${fmtWhen(r.closed)}</div></span>
        <span class="mv">${money(r.soldPrice)}<small class="${r.net < 0 ? 'neg' : r.net > 0 ? 'pos' : 'dim'}">${signed(r.net)}</small></span></a></li>`).join('')}</ul>`
        : '<div class="empty">Nothing closed in this period.</div>'}</div>`;
    drawBars($('#chart'), s.daily);
  } catch (e) { if (!stale(token)) body.innerHTML = notice('err', esc(e.message)); }
}

/** One-series bar chart (daily gross) with a hover / touch tooltip. */
function drawBars(box, daily) {
  const W = Math.max(280, box.clientWidth - 16), H = 190, padL = 46, padB = 22, padT = 10, n = daily.length;
  const max = Math.max(...daily.map(d => d.gross), 0);
  const step = niceStep(max / 3 || 1), top = Math.max(step * 3, step);
  const plotW = W - padL - 4, plotH = H - padB - padT;
  const gap = n > 45 ? 1 : 2, bw = Math.max(1, plotW / n - gap);
  const y = v => padT + plotH - (v / top) * plotH;
  let grid = '', bars = '', labels = '';
  for (let v = 0; v <= top + 1e-9; v += step) grid += `<line x1="${padL}" x2="${W - 4}" y1="${y(v)}" y2="${y(v)}"/><text x="${padL - 8}" y="${y(v) + 3.5}" text-anchor="end">${moneyShort(v)}</text>`;
  daily.forEach((d, i) => {
    const x = padL + i * (plotW / n) + gap / 2, h = Math.max(0, plotH - (y(d.gross) - padT));
    if (h > 0) {
      const r = Math.min(4, bw / 2, h), yy = padT + plotH - h;
      bars += `<path class="bar" data-i="${i}" d="M${x},${padT + plotH}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + bw - r}Q${x + bw},${yy} ${x + bw},${yy + r}V${padT + plotH}Z"/>`;
    }
  });
  const fmt = k => new Date(k + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  [0, Math.floor((n - 1) / 2), n - 1].forEach((i, j) => {
    const x = padL + i * (plotW / n) + (plotW / n) / 2;
    labels += `<text x="${x}" y="${H - 5}" text-anchor="${j === 0 ? 'start' : j === 2 ? 'end' : 'middle'}">${fmt(daily[i].date)}</text>`;
  });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily gross sales bar chart"><g class="grid axis">${grid}</g><g>${bars}</g><g class="axis">${labels}</g>
    <rect x="${padL}" y="0" width="${plotW}" height="${H - padB}" fill="transparent" id="hit"/></svg><div class="chart-tip" hidden></div>
    ${max === 0 ? '<div class="empty" style="position:absolute;inset:0;display:grid;place-items:center">No sales in this period</div>' : ''}`;
  const svg = $('svg', box), tip = $('.chart-tip', box);
  const showTip = ev => {
    const rect = svg.getBoundingClientRect(), sx = (ev.clientX - rect.left) * (W / rect.width);
    const i = Math.min(n - 1, Math.max(0, Math.floor((sx - padL) / (plotW / n))));
    const d = daily[i];
    $$('.bar', svg).forEach(b => b.classList.toggle('hover', +b.dataset.i === i));
    tip.hidden = false;
    tip.innerHTML = `<b>${new Date(d.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</b><br>Gross ${money(d.gross)}<br>Net <span class="${d.net < 0 ? 'neg' : d.net > 0 ? 'pos' : ''}">${signed(d.net)}</span><br>${d.count} item${d.count === 1 ? '' : 's'}`;
    const cx = (padL + (i + 0.5) * (plotW / n)) * (rect.width / W) + 10;
    tip.style.left = Math.min(Math.max(cx, 70), box.clientWidth - 70) + 'px';
    tip.style.top = (y(d.gross) * (rect.height / H) + 6) + 'px';
  };
  const hide = () => { tip.hidden = true; $$('.bar', svg).forEach(b => b.classList.remove('hover')); };
  svg.addEventListener('pointermove', showTip);
  svg.addEventListener('pointerdown', showTip);
  svg.addEventListener('pointerleave', hide);
}
function niceStep(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

/* =============================== boot =============================== */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  // a tapped notification asks an open app to show that item
  navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'open' && e.data.url) location.href = e.data.url; });
}

(async function boot() {
  const user = await me();
  if (user) startApp(user);
  else showLogin(user === undefined ? 'Can’t reach the server — check your connection.' : '');
})();
