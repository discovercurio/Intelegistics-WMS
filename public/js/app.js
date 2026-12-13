// Intelegistics WMS — app shell, router and screens.
import { icon } from './icons.js?v=1.2.0';
import { call, me, login, logout, startGps, onGps, authEvents, client } from './api.js?v=1.2.0';
import { scanCode, warmUp } from './scanner.js?v=1.2.0';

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
const isAuctionId = c => /^\d{5,12}$/.test(c);
const STATUS_CLASS = s => 'st-' + (s ? s.replace(/\s/g, '') : 'NotAdded');
const statusChip = s => `<span class="chip ${STATUS_CLASS(s)}">${esc(s || 'Not Added')}</span>`;

/* =============================== app state =============================== */
const S = { user: null, locations: store.get('locations', []), locAt: 0, viewToken: 0, inv: null, invAt: 0 };

const ROUTES = {
  home: { title: 'Home', icon: 'home', render: viewHome },
  lookup: { section: 'WMS', title: 'Look up', icon: 'search', desc: 'sliBuy details + inventory status', render: (r, a) => viewFlow(r, 'lookup', a) },
  inventory: { section: 'WMS', title: 'Inventory', icon: 'inventory', desc: 'Browse the Inventory tab by status', render: viewInventory },
  receive: { section: 'WMS', title: 'Receive', icon: 'receive', desc: 'Add to inventory · optional location', render: (r, a) => viewFlow(r, 'receive', a) },
  move: { section: 'WMS', title: 'Move', icon: 'move', desc: 'Change an item’s location', render: (r, a) => viewFlow(r, 'move', a) },
  dispose: { section: 'WMS', title: 'Dispose', icon: 'dispose', desc: 'Mark destroyed · sold $0', render: (r, a) => viewFlow(r, 'dispose', a) },
  list: { section: 'Market', title: 'List', icon: 'list', desc: 'Mark as listed for sale', render: (r, a) => viewFlow(r, 'list', a) },
  sell: { section: 'Market', title: 'Sell', icon: 'sell', desc: 'Record a sale amount', render: (r, a) => viewFlow(r, 'sell', a) },
  scrap: { section: 'Market', title: 'Scrapped', icon: 'scrap', desc: 'Record a scrap amount', render: (r, a) => viewFlow(r, 'scrap', a) },
  locations: { section: 'Admin', title: 'Locations', icon: 'locations', desc: 'Add locations · set barcodes', render: viewLocations },
  sales: { section: 'Admin', title: 'Sales', icon: 'sales', desc: 'Gross & net · 7 / 30 / 90 days', render: viewSales }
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

function startApp(user) {
  S.user = user;
  loginEl.hidden = true; $('#splash').hidden = true; appEl.hidden = false;
  $('#drawerUser').textContent = 'Signed in as ' + user;
  $('#avatarBtn').textContent = user.slice(0, 1);
  buildDrawer();
  startGps();
  warmUp();
  loadLocations().catch(() => {});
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
    <button class="hero-scan" id="heroScan"><span class="hs-ic">${icon('scan')}</span><span><b>Scan to look up</b><small>Auction ID → sliBuy + inventory status</small></span></button>
    <div class="stats" id="stats">${Array.from({ length: 4 }, () => '<div class="stat skel" style="height:86px"></div>').join('')}</div>
    <div id="homeNotice"></div>
    <div class="section-label">Quick actions</div>
    <div class="tiles">${tiles.map(k => `<a class="tile" href="#/${k}"><span class="ti">${icon(ROUTES[k].icon)}</span>${ROUTES[k].title}</a>`).join('')}</div>
    <div class="section-label">Recent activity</div>
    <div class="card" id="feed">${skeleton(1, 120)}</div>`;
  $('#heroScan').onclick = async () => {
    const res = await scanCode({ kind: 'item', title: 'Look up', validate: itemCheck });
    if (res?.code) go('lookup/' + res.code);
    else if (res?.type) go('lookup');
  };
  try {
    const s = await call('summary');
    if (stale(token)) return;
    const wk = s.week || {};
    $('#stats').innerHTML = `
      <div class="stat"><div class="k">On hand</div><div class="v">${s.onHand}</div><div class="s">${compact(s.stockCost)} cost · ${compact(s.stockMsrp)} MSRP</div></div>
      <div class="stat"><div class="k">Listed</div><div class="v">${s.counts.Listed}</div><div class="s">${s.counts.Stocked} stocked</div></div>
      <div class="stat"><div class="k">Gross · 7d</div><div class="v">${moneyShort(wk.gross)}</div><div class="s">${wk.sold || 0} sold · ${wk.scrapped || 0} scrapped</div></div>
      <div class="stat"><div class="k">Net · 7d</div><div class="v ${wk.net < 0 ? 'neg' : wk.net > 0 ? 'pos' : ''}">${moneyShort(wk.net)}</div><div class="s">after ${moneyShort(wk.cogs)} cost</div></div>`;
    $$('#stats .stat').forEach((el, i) => { el.style.cursor = 'pointer'; el.onclick = () => go(['inventory/Stocked', 'inventory/Listed', 'sales', 'sales'][i]); });
    if (s.unassigned) $('#homeNotice').innerHTML = `<div style="margin-top:12px">${notice('warn', `<b>${s.unassigned}</b> item${s.unassigned === 1 ? ' has' : 's have'} no location. Use <a href="#/move">Move</a> to shelve ${s.unassigned === 1 ? 'it' : 'them'}.`)}</div>`;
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
  move: { verb: 'Move', rapid: true },
  dispose: { verb: 'Dispose' },
  list: { verb: 'List' },
  sell: { verb: 'Sell' },
  scrap: { verb: 'Scrap' }
};

function viewFlow(root, kind, argId) {
  const R = ROUTES[kind], F = FLOW[kind];
  const rapidKey = 'rapid.' + kind;
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon(R.icon)}</div><div><h1>${R.title}</h1><p>${flowIntro(kind)}</p></div></div>
    <div class="card scanbox">
      <button class="scan-btn" id="scanBtn">${icon('scan')}Scan Auction ID</button>
      <form class="manual" id="manualForm" autocomplete="off">
        <input id="manualId" inputmode="numeric" pattern="[0-9]*" placeholder="or type the Auction ID" aria-label="Auction ID" enterkeyhint="go">
        <button class="btn" type="submit">Go</button>
      </form>
      ${F.rapid ? `<label class="switch rapid"><span><b>Rapid ${kind === 'receive' ? 'receive' : 'move'}</b><small>${kind === 'receive'
        ? 'Receive each scan instantly at the sliBuy winning bid, then reopen the camera.'
        : 'Move each scan instantly to the destination, then reopen the camera.'}</small></span><input type="checkbox" id="rapid" ${store.get(rapidKey, false) ? 'checked' : ''}></label>` : ''}
    </div>
    <div id="sticky"></div>
    <div id="flowOut" style="margin-top:14px"></div>`;

  const st = { kind, data: null };
  const out = $('#flowOut'), token0 = current();
  const rapidEl = $('#rapid');
  if (rapidEl) rapidEl.onchange = () => { store.set(rapidKey, rapidEl.checked); renderSticky(); };
  const rapidOn = () => !!(rapidEl && rapidEl.checked);

  // Rapid mode needs its target chosen before scanning: show the picker above the results.
  function renderSticky() {
    const box = $('#sticky');
    if (!rapidOn()) { box.innerHTML = ''; return; }
    const key = kind === 'receive' ? 'sticky.receive' : 'sticky.move';
    const p = locationPicker('rapidLoc', store.get(key, ''), kind === 'receive' ? 'Receive into' : 'Move to', { none: kind === 'receive' ? '— No location —' : '— Choose —' });
    box.innerHTML = `<div class="card pad" style="margin-top:12px">${p.html}</div>`;
    p.wire(box, v => store.set(key, v));
  }
  renderSticky();

  let lastDone = '';   // in rapid mode the label you just did is usually still in view: ignore it
  const startScan = async () => {
    const res = await scanCode({ kind: 'item', title: R.title, hint: lastDone && rapidOn() ? `${FLOW[kind].verb} ${lastDone} done ✓ — scan the next item` : '',
      validate: c => itemCheck(c) !== true ? itemCheck(c) : rapidOn() && c === lastDone ? { msg: `${lastDone} is done ✓ — scan the next item`, quiet: true } : true });
    if (res?.code) load(res.code);
    else if (res?.type) $('#manualId').focus();
  };
  $('#scanBtn').onclick = startScan;
  $('#manualForm').onsubmit = e => {
    e.preventDefault();
    const id = $('#manualId').value.replace(/\D/g, '');
    if (!isAuctionId(id)) { toast('Enter a numeric Auction ID (5–12 digits).', true); return; }
    $('#manualId').blur();
    load(id);
  };

  async function load(id) {
    const token = current();
    $('#manualId').value = id;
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
      $('#retry').onclick = () => load(id);
    }
  }

  function renderItem(doneHtml = '') {
    const d = st.data;
    out.innerHTML = doneHtml + itemCard(d) + `<div id="panel" style="margin-top:12px"></div>`;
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
    const d = st.data, item = d.item, s = d.slibuy || {};
    const key = kind === 'receive' ? 'sticky.receive' : 'sticky.move';
    const loc = store.get(key, '');
    const pause = msg => {
      toast(msg, true);
      navigator.vibrate?.([60, 80, 60]);
      $('#panel')?.insertAdjacentHTML('afterbegin', notice('warn', '<b>Rapid mode paused:</b> ' + esc(msg)) + '<div style="height:10px"></div>');
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (kind === 'receive') {
      const price = s.status === 'sold' && isNum(s.price) ? Number(s.price) : null;
      if (item) return pause(`Already in inventory (${item.status}${item.location ? ' at ' + item.location : ''}). Check it, then tap the button below.`);
      if (price === null) return pause(s.status === 'live' ? 'This auction is still live on sliBuy — enter what you paid.' : 'No sliBuy winning bid found — enter the purchase price.');
      if (loc && !locByShort(loc)) return pause(`Location ${loc} no longer exists.`);
      submit('receive', { id: d.id, location: loc, purchasePrice: price, item: snapshotOf(d) });
    } else if (kind === 'move') {
      if (!loc) return pause('Choose a destination at the top first.');
      if (!item) return pause('Not in inventory — receive it first.');
      if (CLOSED.includes(item.status)) return pause(`Item is ${item.status} — confirm the move by hand.`);
      if (item.location && item.location.toLowerCase() === loc.toLowerCase()) { toast(`Already at ${loc}`); return setTimeout(() => { if (!stale(token0)) startScan(); }, 900); }
      submit('move', { id: d.id, to: loc });
    }
  }

  if (argId && isAuctionId(String(argId))) load(String(argId));
}

function flowIntro(kind) {
  return {
    lookup: 'Scan an item to see its sliBuy listing and where it stands in inventory.',
    receive: 'Scan an item to add it to inventory. Optionally scan a location barcode.',
    move: 'Scan an item, then scan or pick its new location.',
    dispose: 'Marks the item Destroyed and records $0 sold.',
    list: 'Marks the item Listed (overwrites its status).',
    sell: 'Scan an item and enter what it sold for.',
    scrap: 'Scan an item and enter what it was scrapped for.'
  }[kind];
}

const snapshotOf = d => {
  const s = d.slibuy || {};
  return s.found ? { title: s.title, condition: s.condition, msrp: s.msrp, price: s.price, image: s.image, productId: s.productId, location: s.location } : undefined;
};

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
  const it = d.item, s = d.slibuy || {};
  const img = (it && it.image) || (s.found && s.image) || '';
  const title = (it && it.title) || (s.found && s.title) || (s.ok === false ? 'sliBuy didn’t answer — details unavailable' : 'Not found on sliBuy');
  const cond = (s.found && s.condition) || (it && it.condition) || '';
  const sl = sliLine(s);
  const loc = it && it.location ? locByShort(it.location) : null;
  const msrp = (it && isNum(it.msrp) ? it.msrp : null) ?? (s.found ? s.msrp : null);
  const facts = [
    [sl.label, sl.value, sl.sub],
    ['MSRP', money(msrp), ''],
    ['Purchase', it ? money(it.purchasePrice) : '—', ''],
    ['Sold', it ? money(it.soldPrice) : '—', it && it.closed ? fmtWhen(it.closed) : '']
  ];
  if (it && (isNum(it.soldPrice) || isNum(it.net))) facts.push(['Net', `<span class="${it.net < 0 ? 'neg' : it.net > 0 ? 'pos' : ''}">${signed(isNum(it.net) ? it.net : (it.soldPrice - (it.purchasePrice || 0)))}</span>`, '']);
  if (it && isNum(it.listPrice)) facts.push(['List price', money(it.listPrice), '']);
  if (it) facts.push(['Received', it.received ? fmtWhen(it.received) : '—', it.receivedBy ? 'by ' + esc(it.receivedBy) : '']);
  if (it && it.updated) facts.push(['Last change', esc(it.lastAction || '—'), fmtWhen(it.updated) + (it.updatedBy ? ' · ' + esc(it.updatedBy) : '')]);
  if (facts.length % 2) facts[facts.length - 1].push('wide');
  return `<div class="card item">
    <div class="item-top">
      <div class="photo ${img ? '' : 'none'}" ${img ? `data-photo="${esc(img)}" role="button" aria-label="View photo"` : ''}>${img ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : icon('photo')}</div>
      <div class="item-meta">
        <div class="item-id">AUCTION #${esc(d.id)}${cond ? ' · ' + esc(cond) : ''}</div>
        <div class="item-title">${esc(title)}</div>
        <div class="chips">${statusChip(it && it.status)}${it && it.location ? `<span class="chip">${icon('locations')}${esc(it.location)}</span>` : it && ['Stocked', 'Listed'].includes(it.status) ? '<span class="chip">No location</span>' : ''}${s.status === 'live' ? '<span class="chip st-live">Live on sliBuy</span>' : ''}</div>
      </div>
    </div>
    <div class="facts">${facts.map(f => `<div class="fact ${f[3] || ''}"><div class="k">${esc(f[0])}</div><div class="v">${f[1]}${f[2] ? ` <small>${f[2]}</small>` : ''}</div></div>`).join('')}
      ${loc && (loc.long || loc.address) ? `<div class="fact wide"><div class="k">Location</div><div class="v">${esc(loc.short)} <small>${esc([loc.long, loc.address].filter(Boolean).join(' · '))}</small></div></div>` : ''}
      ${it && it.notes ? `<div class="fact wide"><div class="k">Notes</div><div class="v" style="white-space:normal;font-weight:500;font-size:14px">${esc(it.notes)}</div></div>` : ''}
    </div>
    <div class="item-links"><a class="btn btn-sm" href="https://www.slibuy.com/search?searchbar=${esc(d.id)}" target="_blank" rel="noopener">${icon('external')}Open on sliBuy</a>${img ? `<button class="btn btn-sm" data-photo="${esc(img)}">${icon('photo')}Photo</button>` : ''}</div>
  </div>`;
}

function doneTitle(action, id) {
  return { receive: 'Received', move: 'Moved', dispose: 'Disposed', list: 'Listed', sell: 'Sold', scrap: 'Scrapped' }[action] + ' ' + id;
}
function doneCard(action, d, before, res) {
  const it = d.item || {};
  const sub = {
    receive: `${it.location ? '→ ' + it.location : 'No location'} · paid ${money(it.purchasePrice)}${res.created ? '' : ' · updated existing record'}`,
    move: res.unchanged ? `Already at ${it.location}` : `${(before && before.location) || 'No location'} → ${it.location}`,
    dispose: 'Destroyed · sold $0',
    list: `Status Listed${isNum(it.listPrice) ? ' · ' + money(it.listPrice) : ''}`,
    sell: `${money(it.soldPrice)} · net ${signed(it.net ?? (it.soldPrice - (it.purchasePrice || 0)))}`,
    scrap: `${money(it.soldPrice)} · net ${signed(it.net ?? (it.soldPrice - (it.purchasePrice || 0)))}`
  }[action];
  return `<div class="card done" style="margin-bottom:12px"><span class="dk">${icon('check')}</span><span><b>${esc(doneTitle(action, d.id))}</b><small>${esc(sub)}</small></span></div>`;
}

const CLOSED = ['Sold', 'Destroyed', 'Scrapped'];

const PANELS = {
  lookup(panel, st) {
    const d = st.data, it = d.item;
    const acts = [['receive', 'Receive'], ['move', 'Move'], ['list', 'List'], ['sell', 'Sell'], ['scrap', 'Scrap'], ['dispose', 'Dispose']];
    const primary = !it ? 'receive' : '';
    const hist = d.history || [];
    panel.innerHTML = `
      ${d.slibuy && d.slibuy.ok === false ? notice('warn', 'Couldn’t reach sliBuy: ' + esc(d.slibuy.error)) + '<div style="height:12px"></div>' : ''}
      <div class="card pad"><h3>Next step</h3><div class="actions-grid">${acts.map(([k, t]) =>
        `<a class="btn ${k === primary ? 'btn-primary' : ''}" href="#/${k}/${d.id}">${icon(ROUTES[k].icon)}${t}</a>`).join('')}</div></div>
      <div class="section-label">History</div>
      <div class="card">${hist.length ? `<ul class="timeline">${hist.map(h => `<li class="${h.result && h.result !== 'OK' ? 'err' : ''}"><b>${esc(h.action)}</b> · ${esc(h.user || '—')} <span class="when">${fmtWhen(h.at)}</span>
        <div class="dim" style="font-size:13px">${esc([h.from && h.to ? `${h.from} → ${h.to}` : h.to ? '→ ' + h.to : '', isNum(h.amount) ? money(h.amount) : '', h.result && h.result !== 'OK' ? h.details : ''].filter(Boolean).join(' · '))}</div></li>`).join('')}</ul>`
        : '<div class="empty">No history for this auction yet.</div>'}</div>`;
  },

  receive(panel, st, { submit }) {
    const d = st.data, it = d.item, s = d.slibuy || {};
    const keep = store.get('keep.receive', true);
    const sticky = store.get('sticky.receive', '');
    const startLoc = (it && it.location) || (keep ? sticky : '');
    const pick = locationPicker('recvLoc', startLoc, 'Location (optional)');
    const sliPrice = s.found && isNum(s.price) ? Number(s.price) : null;
    const prefill = it && isNum(it.purchasePrice) ? it.purchasePrice : s.status === 'sold' ? sliPrice : null;
    const warn = [];
    if (it && !CLOSED.includes(it.status)) warn.push(notice('warn', `Already <b>${esc(it.status)}</b>${it.location ? ' at <b>' + esc(it.location) + '</b>' : ''}${it.received ? ` · received ${fmtWhen(it.received)}${it.receivedBy ? ' by ' + esc(it.receivedBy) : ''}` : ''}. Saving updates its location and price.`));
    if (it && CLOSED.includes(it.status)) warn.push(notice('warn', `This item is <b>${esc(it.status)}</b>${isNum(it.soldPrice) ? ' (' + money(it.soldPrice) + ')' : ''}. Receiving it again puts it back in stock and clears the sale.`));
    if (s.status === 'live') warn.push(notice('info', `This auction is still live on sliBuy (current bid ${money(s.price)}). Enter what you actually paid.`));
    if (s.found === false && s.ok !== false && !it) warn.push(notice('warn', 'sliBuy didn’t return this auction. Check the ID — you can still receive it.'));
    panel.innerHTML = `${warn.join('<div style="height:10px"></div>')}${warn.length ? '<div style="height:12px"></div>' : ''}
      <form class="card panel" id="recvForm" autocomplete="off">
        ${pick.html}
        <label class="check" style="margin:-6px 0 12px"><input type="checkbox" id="keepLoc" ${keep ? 'checked' : ''}>Keep this location for the next item</label>
        <label class="field"><span>Purchase price</span><div class="money-input"><input id="price" inputmode="decimal" placeholder="0.00" value="${isNum(prefill) ? Number(prefill).toFixed(2) : ''}"></div>
          <p class="hint">${sliPrice !== null ? `sliBuy ${s.status === 'sold' ? 'winning bid' : 'price'}: ${money(sliPrice)}` : 'No sliBuy price found.'}</p></label>
        <label class="field"><span>Notes (optional)</span><textarea id="notes" placeholder="Damage, missing parts, pallet #…"></textarea></label>
        <div id="panelErr"></div>
        <button class="btn btn-primary btn-lg btn-block" id="go" type="submit"></button>
      </form>`;
    const goBtn = $('#go'), sel = () => $('#recvLoc').value;
    const label = () => { goBtn.innerHTML = icon('receive') + (it && !CLOSED.includes(it.status) ? 'Update' : 'Receive') + (sel() ? ' → ' + esc(sel()) : ''); };
    pick.wire(panel, () => { label(); if ($('#keepLoc').checked) store.set('sticky.receive', sel()); });
    $('#keepLoc').onchange = e => { store.set('keep.receive', e.target.checked); if (e.target.checked) store.set('sticky.receive', sel()); };
    label();
    $('#recvForm').onsubmit = e => {
      e.preventDefault();
      const price = parseMoney($('#price').value);
      if (Number.isNaN(price) || (price !== null && price < 0)) return toast('Purchase price must be a number.', true);
      if ($('#keepLoc').checked) store.set('sticky.receive', sel());
      submit('receive', { id: d.id, location: sel(), purchasePrice: price, notes: $('#notes').value.trim(), item: snapshotOf(d) }, goBtn, 'Receiving…');
    };
  },

  move(panel, st, { submit }) {
    const d = st.data, it = d.item;
    if (!it) {
      panel.innerHTML = notice('warn', 'This item isn’t in inventory yet.') + `<a class="btn btn-primary btn-block" style="margin-top:12px" href="#/receive/${d.id}">${icon('receive')}Receive it</a>`;
      return;
    }
    const cur = it.location ? locByShort(it.location) : null;
    const keep = store.get('keep.move', true);
    const pick = locationPicker('moveTo', keep ? store.get('sticky.move', '') : '', 'Move to', { none: '— Choose destination —' });
    const closed = CLOSED.includes(it.status);
    panel.innerHTML = `
      <div class="card panel" id="moveCard">
        <div class="label">Current location</div>
        <div class="loc-big"><span class="lb-ic">${icon('locations')}</span><span><b>${esc(it.location || 'None')}</b><small>${esc(cur ? [cur.long, cur.address].filter(Boolean).join(' · ') : it.location ? 'Not on the Locations tab' : 'Not shelved yet')}</small></span></div>
        <div class="arrow-down">${icon('down')}</div>
        ${pick.html}
        <label class="check" style="margin:-6px 0 12px"><input type="checkbox" id="keepLoc" ${keep ? 'checked' : ''}>Keep this destination for the next item</label>
        ${closed ? notice('warn', `This item is <b>${esc(it.status)}</b>. Moving it doesn’t change that.`) + '<div style="height:12px"></div>' : ''}
        <div id="panelErr"></div>
        <button class="btn btn-primary btn-lg btn-block" id="go"></button>
      </div>`;
    const goBtn = $('#go'), sel = () => $('#moveTo').value;
    const label = () => {
      const same = sel() && it.location && sel().toLowerCase() === it.location.toLowerCase();
      goBtn.disabled = !sel() || same;
      goBtn.innerHTML = icon('move') + (!sel() ? 'Choose a destination' : same ? 'Already here' : 'Move to ' + esc(sel()));
    };
    pick.wire(panel, () => { label(); if ($('#keepLoc').checked) store.set('sticky.move', sel()); });
    $('#keepLoc').onchange = e => { store.set('keep.move', e.target.checked); if (e.target.checked) store.set('sticky.move', sel()); };
    label();
    goBtn.onclick = () => submit('move', { id: d.id, to: sel(), force: closed }, goBtn, 'Moving…');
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
const INV_TABS = ['Stocked', 'Listed', 'Sold', 'Destroyed', 'Scrapped', 'All'];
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
      <input class="input" id="invQ" type="search" placeholder="Search title, Auction ID, location" aria-label="Search inventory" autocomplete="off" enterkeyhint="search"></div>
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
    : it.received ? `Received ${fmtDay(it.received)}` : '';
  const net = isNum(it.net) ? Number(it.net) : null;
  const right = closed
    ? `${money(it.soldPrice)}<small class="${net < 0 ? 'neg' : net > 0 ? 'pos' : 'dim'}">${net === null ? 'net —' : 'net ' + signed(net)}</small>`
    : `${money(it.purchasePrice)}<small class="dim">${isNum(it.msrp) ? 'MSRP ' + compact(it.msrp) : 'paid'}</small>`;
  return `<li><a href="#/lookup/${esc(it.id)}">
    <span class="mp">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}</span>
    <span class="mt"><div>${esc(it.title || 'Auction ' + it.id)}</div>
      <div>${showStatus ? `<span class="chip mini ${STATUS_CLASS(it.status)}">${esc(it.status || 'Blank')}</span> ` : ''}#${esc(it.id)}${where ? ' · ' + where : ''}${when ? ' · ' + when : ''}</div></span>
    <span class="mv">${right}</span></a></li>`;
}

/* =============================== LOCATIONS =============================== */
function viewLocations(root, a, b) {
  if (a === 'new') return viewLocationForm(root, null);
  if (a && b === 'edit') return viewLocationForm(root, a);
  if (a) return viewLocationDetail(root, a);
  return viewLocationList(root);
}

async function viewLocationList(root) {
  const token = current();
  root.innerHTML = `
    <div class="view-head"><div class="ic">${icon('locations')}</div><div><h1>Locations</h1><p>Shelves, bins and rooms. Each gets a barcode you can scan.</p></div></div>
    <a class="btn btn-primary btn-block" href="#/locations/new" style="margin-bottom:14px">${icon('plus')}Add location</a>
    <div class="search"><svg class="i" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><input class="input" id="q" placeholder="Search locations" aria-label="Search locations" autocomplete="off"></div>
    <div id="locList">${S.locations.length ? '' : skeleton(3, 66)}</div>`;
  const draw = () => {
    const q = $('#q').value.trim().toLowerCase();
    const list = S.locations.filter(l => !q || [l.short, l.long, l.code, l.address].join(' ').toLowerCase().includes(q));
    $('#locList').innerHTML = list.length ? `<div class="loc-list">${list.map(l => `
      <a class="card loc-row" href="#/locations/${encodeURIComponent(l.short)}">
        <span class="lr-main"><span class="lr-short">${esc(l.short)}</span><div class="lr-long">${esc(l.long || l.address || '—')}</div><div class="lr-code">${l.code ? esc(l.code) : '<span class="neg">no barcode</span>'}</div></span>
        <span class="count-badge">${l.count ?? 0}<small>items</small></span>${icon('chevron')}
      </a>`).join('')}</div>` : `<div class="card empty">${S.locations.length ? 'No matches.' : 'No locations yet. Add your first one above.'}</div>`;
  };
  $('#q').oninput = draw;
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
    <div class="btn-row" style="margin-top:12px">${l.code ? `<button class="btn" id="print">${icon('print')}Print label</button>` : ''}<a class="btn" href="#/locations/${encodeURIComponent(l.short)}/edit">${icon('edit')}Edit</a></div>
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

function printLabels(list) {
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
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

(async function boot() {
  const user = await me();
  if (user) startApp(user);
  else showLogin(user === undefined ? 'Can’t reach the server — check your connection.' : '');
})();
