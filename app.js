/* Savings Tracker — v1
 * All data stays in this browser (IndexedDB). No network calls, no trackers.
 * User-entered text is only ever inserted with textContent (never innerHTML).
 */
'use strict';

/* ------------------------------------------------------------------ */
/* Storage (IndexedDB)                                                 */
/* ------------------------------------------------------------------ */

const DB_NAME = 'savings-tracker';
const DB_VERSION = 1;
const MAX_CENTS = 10000000;   // $100,000 per entry
const MAX_NOTE = 500;

const dbPromise = new Promise((resolve, reject) => {
  const req = indexedDB.open(DB_NAME, DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

function withStore(storeName, mode, work) {
  return dbPromise.then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    const req = work(store);
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

const db = {
  allEntries: () => withStore('entries', 'readonly', (s) => s.getAll()),
  putEntry: (entry) => withStore('entries', 'readwrite', (s) => s.put(entry)),
  putEntries: (entries) => withStore('entries', 'readwrite', (s) => { entries.forEach((e) => s.put(e)); }),
  deleteEntry: (id) => withStore('entries', 'readwrite', (s) => s.delete(id)),
  getMeta: (key) => withStore('meta', 'readonly', (s) => s.get(key)),
  setMeta: (key, value) => withStore('meta', 'readwrite', (s) => s.put(value, key)),
};

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const state = {
  entries: [],        // kept in memory so Backup can open the share menu instantly
  lastBackup: null,   // ISO string
  entryType: 'saved', // 'saved' | 'urge' for the form screen
};

async function loadData() {
  const [entries, lastBackup] = await Promise.all([db.allEntries(), db.getMeta('lastBackup')]);
  state.entries = entries || [];
  state.lastBackup = lastBackup || null;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);

function newId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseISODate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
function formatDate(iso) { return shortDate.format(parseISODate(iso)); }

function formatMoney(cents) {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(cents / 100);
}

function parseAmountToCents(text) {
  const cleaned = String(text).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const cents = Math.round(parseFloat(cleaned) * 100);
  if (cents <= 0 || cents > MAX_CENTS) return null;
  return cents;
}

function daysSince(iso) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

function sortedNewestFirst(entries) {
  return [...entries].sort((a, b) =>
    b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
}

function isValidEntry(e) {
  return e && typeof e === 'object'
    && typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 64
    && (e.type === 'saved' || e.type === 'urge')
    && Number.isInteger(e.amountCents) && e.amountCents > 0 && e.amountCents <= MAX_CENTS
    && typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && !isNaN(parseISODate(e.date))
    && (e.note === undefined || e.note === '' || (typeof e.note === 'string' && e.note.length <= MAX_NOTE));
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(name, attrs) {
  const el = document.createElementNS(SVG_NS, name);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
}

/* ------------------------------------------------------------------ */
/* Home screen                                                         */
/* ------------------------------------------------------------------ */

function renderHome() {
  const hour = new Date().getHours();
  $('greeting').textContent = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  // Total
  const totalCents = state.entries.reduce((sum, e) => sum + e.amountCents, 0);
  $('total').textContent = formatMoney(totalCents);
  if (state.entries.length) {
    const first = state.entries.reduce((min, e) => (e.date < min ? e.date : min), state.entries[0].date);
    const n = state.entries.length;
    $('total-sub').textContent = `in your pocket since ${formatDate(first)} · ${n} ${n === 1 ? 'entry' : 'entries'}`;
  } else {
    $('total-sub').textContent = 'Add your first entry to get started.';
  }

  // Backup reminder
  const banner = $('backup-banner');
  if (state.entries.length && !state.lastBackup) {
    $('backup-banner-text').textContent = "You haven't backed up yet.";
    banner.hidden = false;
  } else if (state.entries.length && daysSince(state.lastBackup) >= 7) {
    $('backup-banner-text').textContent = `It's been ${daysSince(state.lastBackup)} days since your last backup.`;
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }

  renderChart();
  renderRecent();
}

function renderChart() {
  const box = $('chart');
  box.replaceChildren();

  // Running total per day
  const byDay = new Map();
  state.entries.forEach((e) => byDay.set(e.date, (byDay.get(e.date) || 0) + e.amountCents));
  const days = [...byDay.keys()].sort();

  if (days.length < 2) {
    $('chart-empty').hidden = false;
    $('chart-labels').hidden = true;
    return;
  }
  $('chart-empty').hidden = true;
  $('chart-labels').hidden = false;

  let running = 0;
  const points = days.map((d) => { running += byDay.get(d); return { t: parseISODate(d).getTime(), v: running }; });

  const W = 300, H = 130, PAD = 6;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const vMax = points[points.length - 1].v;
  const x = (t) => ((t - t0) / (t1 - t0)) * W;
  const y = (v) => H - PAD - (v / vMax) * (H - PAD * 2);

  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const area = `${line} L${W} ${H - PAD} L0 ${H - PAD} Z`;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    preserveAspectRatio: 'none',
    role: 'img',
    'aria-label': `Savings grew from ${formatMoney(points[0].v)} to ${formatMoney(vMax)} between ${formatDate(days[0])} and ${formatDate(days[days.length - 1])}`,
  });
  [H - PAD, H / 2, PAD].forEach((gy) => svg.appendChild(svgEl('line', {
    x1: 0, y1: gy, x2: W, y2: gy, stroke: '#E5E5E5', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke',
  })));
  svg.appendChild(svgEl('path', { d: area, fill: '#111111', 'fill-opacity': '0.08' }));
  svg.appendChild(svgEl('path', {
    d: line, fill: 'none', stroke: '#111111', 'stroke-width': 2.5,
    'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke',
  }));
  box.appendChild(svg);

  $('chart-start').textContent = formatDate(days[0]);
  $('chart-end').textContent = `${formatDate(days[days.length - 1])} · ${formatMoney(vMax)}`;
}

function renderRecent() {
  const list = $('recent-list');
  list.replaceChildren();
  const recent = sortedNewestFirst(state.entries).slice(0, 10);
  $('recent-empty').hidden = recent.length > 0;

  recent.forEach((e) => {
    const li = document.createElement('li');

    const text = document.createElement('div');
    text.className = 'item-text';
    const title = document.createElement('p');
    title.className = 'item-title';
    title.textContent = e.note || (e.type === 'urge' ? 'Urge passed' : 'Money saved');
    const sub = document.createElement('p');
    sub.className = 'item-sub';
    sub.textContent = `${formatDate(e.date)} · ${e.type === 'urge' ? 'Urge logged' : 'Saved'}`;
    text.append(title, sub);

    const amount = document.createElement('p');
    amount.className = 'item-amount';
    amount.textContent = `+${formatMoney(e.amountCents)}`;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'delete-btn';
    del.setAttribute('aria-label', `Delete entry from ${formatDate(e.date)}`);
    const icon = svgEl('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    icon.appendChild(svgEl('path', { d: 'M6 6l12 12M18 6L6 18' }));
    del.appendChild(icon);
    del.addEventListener('click', () => deleteEntry(e));

    li.append(text, amount, del);
    list.appendChild(li);
  });
}

async function deleteEntry(entry) {
  const ok = window.confirm(`Delete this ${formatMoney(entry.amountCents)} entry from ${formatDate(entry.date)}? This can't be undone.`);
  if (!ok) return;
  await db.deleteEntry(entry.id);
  await loadData();
  renderHome();
}

let toastTimer;
function showToast(message) {
  const t = $('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

/* ------------------------------------------------------------------ */
/* Entry screen (Add savings / Log an urge)                            */
/* ------------------------------------------------------------------ */

const ENTRY_COPY = {
  saved: {
    title: 'Add savings',
    amount: 'How much would you have spent?',
    date: 'Date',
    note: 'Note (optional)',
    placeholder: 'e.g. Skipped my usual Saturday night',
    intro: false,
    encourage: true,
    toast: (m) => `Nice. ${m} added to your savings.`,
  },
  urge: {
    title: 'Log an urge',
    amount: 'What would it have cost?',
    date: 'When',
    note: 'What was going on? (optional)',
    placeholder: 'e.g. Bored after work, went for a walk instead',
    intro: true,
    encourage: false,
    toast: (m) => `You got through it. ${m} added.`,
  },
};

function showEntry(type) {
  state.entryType = type;
  const c = ENTRY_COPY[type];
  $('entry-title').textContent = c.title;
  $('entry-amount-label').textContent = c.amount;
  $('entry-date-label').textContent = c.date;
  $('entry-note-label').textContent = c.note;
  $('entry-note').placeholder = c.placeholder;
  $('entry-intro').hidden = !c.intro;
  $('entry-encourage').hidden = !c.encourage;
  document.title = `${c.title} · Savings`;

  $('entry-form').reset();
  $('entry-date').value = todayISO();
  $('entry-date').max = todayISO();
  $('entry-error').hidden = true;
}

async function saveEntry(event) {
  event.preventDefault();
  const err = $('entry-error');
  const cents = parseAmountToCents($('entry-amount').value);
  const date = $('entry-date').value;
  const note = $('entry-note').value.trim().slice(0, MAX_NOTE);

  if (cents === null) {
    err.textContent = 'Enter an amount, like 60 or 25.50.';
    err.hidden = false;
    $('entry-amount').focus();
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    err.textContent = 'Choose a date.';
    err.hidden = false;
    return;
  }

  const entry = {
    id: newId(),
    type: state.entryType,
    amountCents: cents,
    date,
    note,
    createdAt: new Date().toISOString(),
  };
  try {
    await db.putEntry(entry);
  } catch (e) {
    err.textContent = "Couldn't save on this device. Please try again.";
    err.hidden = false;
    return;
  }
  const before = totalCents();
  await loadData();
  location.hash = '#/';
  if (!celebrateIfMilestone(before, totalCents())) {
    showToast(ENTRY_COPY[entry.type].toast(formatMoney(cents)));
  }
}

/* ------------------------------------------------------------------ */
/* Milestone celebrations                                              */
/* ------------------------------------------------------------------ */

const HALF_STEP = 50000;   // every $500 (in cents)
const SMALL_STEP = 100000; // every $1,000 (in cents)
const BIG_STEP = 500000;   // every $5,000 (in cents)

function totalCents() {
  return state.entries.reduce((sum, e) => sum + e.amountCents, 0);
}

// Returns true if a celebration was shown.
function celebrateIfMilestone(before, after) {
  if (after <= before) return false;
  const big = Math.floor(after / BIG_STEP);
  if (big > Math.floor(before / BIG_STEP)) {
    showCelebration({
      emoji: '🤑',
      amount: `${formatMoney(big * BIG_STEP)} saved!`,
      message: 'Wow, good job, you are really doing better!',
      rain: ['💵', '💰', '💸', '💵'],
    });
    return true;
  }
  const small = Math.floor(after / SMALL_STEP);
  if (small > Math.floor(before / SMALL_STEP)) {
    showCelebration({
      emoji: '😄',
      amount: `${formatMoney(small * SMALL_STEP)} saved!`,
      message: "Good job, you're less of a degenerate!",
      rain: ['😄', '🎉', '⭐'],
    });
    return true;
  }
  const half = Math.floor(after / HALF_STEP);
  if (half > Math.floor(before / HALF_STEP)) {
    showCelebration({
      emoji: '😤',
      amount: `${formatMoney(half * HALF_STEP)} saved!`,
      message: "OMG keep going, I'm almost there!",
      rain: ['💪', '😤', '💦'],
      strain: true,
    });
    return true;
  }
  return false;
}

let celebrateTimer;
function showCelebration({ emoji, amount, message, rain, strain = false }) {
  $('celebrate-emoji').textContent = emoji;
  $('celebrate-emoji').classList.toggle('strain', strain);
  $('celebrate-amount').textContent = amount;
  $('celebrate-title').textContent = message;

  const box = $('celebrate-rain');
  box.replaceChildren();
  for (let i = 0; i < 28; i++) {
    const drop = document.createElement('span');
    drop.className = 'rain-drop';
    drop.textContent = rain[i % rain.length];
    drop.style.left = `${Math.random() * 100}%`;
    drop.style.animationDuration = `${2.2 + Math.random() * 1.8}s`;
    drop.style.animationDelay = `${Math.random() * 1.2}s`;
    drop.style.fontSize = `${24 + Math.random() * 20}px`;
    box.appendChild(drop);
  }

  $('celebrate').hidden = false;
  $('celebrate-close').focus();
  if (navigator.vibrate) navigator.vibrate(60);
  clearTimeout(celebrateTimer);
  celebrateTimer = setTimeout(hideCelebration, 8000);
}

function hideCelebration() {
  clearTimeout(celebrateTimer);
  $('celebrate').hidden = true;
  $('celebrate-rain').replaceChildren();
}

/* ------------------------------------------------------------------ */
/* Backup screen                                                       */
/* ------------------------------------------------------------------ */

function renderBackup() {
  document.title = 'Your data · Savings';
  $('backup-status').textContent = '';
  $('import-status').textContent = '';
  if (state.lastBackup) {
    const d = daysSince(state.lastBackup);
    const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(state.lastBackup));
    $('last-backup').textContent = `Last backup: ${when} · ${d === 0 ? 'today' : d === 1 ? '1 day ago' : `${d} days ago`}`;
  } else {
    $('last-backup').textContent = 'No backups yet';
  }
}

async function markBackedUp() {
  state.lastBackup = new Date().toISOString();
  await db.setMeta('lastBackup', state.lastBackup);
  renderBackup();
}

async function backUpNow() {
  const status = $('backup-status');
  if (!state.entries.length) {
    status.textContent = 'Nothing to back up yet. Add an entry first.';
    return;
  }
  const payload = {
    app: 'savings-tracker',
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: sortedNewestFirst(state.entries),
  };
  const fileName = `savings-backup-${todayISO()}.json`;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const file = new File([blob], fileName, { type: 'application/json' });

  // iPhone: open the share menu (choose Gmail)
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Savings backup' });
      await markBackedUp();
      status.textContent = 'Backup shared. Check your email to make sure it arrived.';
    } catch (e) {
      if (e && e.name === 'AbortError') status.textContent = 'Backup cancelled.';
      else status.textContent = "Couldn't open the share menu. Please try again.";
    }
    return;
  }

  // Computers and other browsers: download the file instead
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  await markBackedUp();
  status.textContent = `Downloaded ${fileName}.`;
}

async function importFile(event) {
  const status = $('import-status');
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    status.textContent = "That file is too large to be a backup from this app.";
    return;
  }
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    status.textContent = "That file couldn't be read. Make sure it's a backup from this app.";
    return;
  }
  if (!data || data.app !== 'savings-tracker' || !Array.isArray(data.entries)) {
    status.textContent = "That doesn't look like a backup from this app.";
    return;
  }
  const valid = data.entries.filter(isValidEntry).map((e) => ({
    id: e.id,
    type: e.type,
    amountCents: e.amountCents,
    date: e.date,
    note: e.note || '',
    createdAt: typeof e.createdAt === 'string' ? e.createdAt.slice(0, 40) : new Date().toISOString(),
  }));
  const skipped = data.entries.length - valid.length;
  const existing = new Set(state.entries.map((e) => e.id));
  const added = valid.filter((e) => !existing.has(e.id)).length;

  const ok = window.confirm(`Import ${valid.length} ${valid.length === 1 ? 'entry' : 'entries'} from this backup? Entries you already have are kept.`);
  if (!ok) { status.textContent = 'Import cancelled.'; return; }

  try {
    await db.putEntries(valid);
  } catch (e) {
    status.textContent = "Couldn't import on this device. Please try again.";
    return;
  }
  await loadData();
  status.textContent = `Done. ${added} new ${added === 1 ? 'entry' : 'entries'} added` +
    (skipped ? `, ${skipped} skipped because they looked damaged.` : '.');
}

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

function show(screenId) {
  ['screen-home', 'screen-entry', 'screen-backup'].forEach((id) => { $(id).hidden = id !== screenId; });
  window.scrollTo(0, 0);
}

function route() {
  const hash = location.hash || '#/';
  if (hash === '#/add') { showEntry('saved'); show('screen-entry'); }
  else if (hash === '#/urge') { showEntry('urge'); show('screen-entry'); }
  else if (hash === '#/backup') { renderBackup(); show('screen-backup'); }
  else { document.title = 'Savings'; renderHome(); show('screen-home'); }
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

async function start() {
  $('entry-form').addEventListener('submit', saveEntry);
  $('backup-btn').addEventListener('click', backUpNow);
  $('import-btn').addEventListener('click', () => $('import-input').click());
  $('import-input').addEventListener('change', importFile);
  $('celebrate-close').addEventListener('click', hideCelebration);
  $('celebrate').addEventListener('click', (e) => { if (e.target === $('celebrate')) hideCelebration(); });
  window.addEventListener('hashchange', route);

  try {
    await loadData();
  } catch (e) {
    $('total-sub').textContent = "This browser couldn't open storage. Try opening the app from your Home Screen.";
  }
  route();

  // Ask the browser to keep our data (helps prevent automatic clearing)
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // Offline support
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

document.addEventListener('DOMContentLoaded', start);
