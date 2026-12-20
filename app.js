/* Savings Tracker — v1.1
 * All data stays in this browser (IndexedDB). No network calls, no trackers.
 * User-entered text is only ever inserted with textContent (never innerHTML).
 */
'use strict';

const APP_VERSION = '1.3';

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
  entryType: 'saved', // 'saved' | 'urge' | 'gambled' for the form screen
  totalView: 'saved', // 'saved' (everything kept) | 'net' (kept minus gambled)
  chartView: 'both',  // 'both' | 'saved' | 'gambled'
};

async function loadData() {
  const [entries, lastBackup, totalView, chartView] = await Promise.all([
    db.allEntries(), db.getMeta('lastBackup'), db.getMeta('totalView'), db.getMeta('chartView'),
  ]);
  state.entries = entries || [];
  state.lastBackup = lastBackup || null;
  if (totalView === 'saved' || totalView === 'net') state.totalView = totalView;
  if (['both', 'saved', 'gambled'].includes(chartView)) state.chartView = chartView;
}

const isGamble = (e) => e.type === 'gambled';
function savedCents() { return state.entries.reduce((s, e) => (isGamble(e) ? s : s + e.amountCents), 0); }
function gambledCents() { return state.entries.reduce((s, e) => (isGamble(e) ? s + e.amountCents : s), 0); }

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
    && (e.type === 'saved' || e.type === 'urge' || e.type === 'gambled')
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
  const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  $('app-version').textContent = `Version ${APP_VERSION}`;
  $('greeting').textContent = `Good ${part} degenerate, let's do better every day`;

  renderTotal();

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

function renderTotal() {
  const saved = savedCents();
  const gambled = gambledCents();
  const net = state.totalView === 'net';

  document.querySelectorAll('#total-toggle button').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.view === state.totalView)));

  $('total-label').textContent = net ? 'Net kept' : "You've kept";
  $('total').textContent = formatMoney(net ? saved - gambled : saved);

  if (!state.entries.length) {
    $('total-sub').textContent = 'Add your first entry to get started.';
  } else if (net) {
    $('total-sub').textContent = `${formatMoney(saved)} kept − ${formatMoney(gambled)} gambled`;
  } else {
    const first = state.entries.reduce((min, e) => (e.date < min ? e.date : min), state.entries[0].date);
    const n = state.entries.length;
    $('total-sub').textContent = `in your pocket since ${formatDate(first)} · ${n} ${n === 1 ? 'entry' : 'entries'}`;
  }
}

async function setTotalView(view) {
  state.totalView = view;
  renderTotal();
  db.setMeta('totalView', view).catch(() => {});
}

async function setChartView(view) {
  state.chartView = view;
  renderChart();
  db.setMeta('chartView', view).catch(() => {});
}

function weekStart(iso) {
  const d = parseISODate(iso);
  d.setDate(d.getDate() - d.getDay()); // back to Sunday
  return d;
}
function toISO(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function renderChart() {
  const box = $('chart');
  box.replaceChildren();
  document.querySelectorAll('#chart-toggle button').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.view === state.chartView)));

  const showSaved = state.chartView !== 'gambled';
  const showGambled = state.chartView !== 'saved';
  const shown = state.entries.filter((e) => (isGamble(e) ? showGambled : showSaved));

  $('legend-saved-amt').textContent = formatMoney(savedCents());
  $('legend-gambled-amt').textContent = formatMoney(gambledCents());
  $('legend-saved').hidden = !showSaved;
  $('legend-gambled').hidden = !showGambled;

  if (!shown.length) {
    $('chart-empty').textContent = state.chartView === 'gambled'
      ? 'No gambling logged. Nice.' : 'Your chart appears once you add an entry.';
    $('chart-empty').hidden = false;
    $('chart-note').hidden = true;
    return;
  }
  $('chart-empty').hidden = true;
  $('chart-note').hidden = false;

  // Weekly buckets (weeks start Sunday), from the first entry's week to this week
  const first = shown.reduce((m, e) => (e.date < m ? e.date : m), shown[0].date);
  const weeks = [];
  const cur = weekStart(first);
  const end = weekStart(todayISO());
  while (cur <= end) { weeks.push({ iso: toISO(cur), s: 0, g: 0 }); cur.setDate(cur.getDate() + 7); }
  const index = new Map(weeks.map((w, i) => [w.iso, i]));
  shown.forEach((e) => {
    const w = weeks[index.get(toISO(weekStart(e.date)))];
    if (!w) return;
    if (isGamble(e)) w.g += e.amountCents; else w.s += e.amountCents;
  });
  let rs = 0, rg = 0;
  weeks.forEach((w) => { rs += w.s; rg += w.g; w.rs = rs; w.rg = rg; });

  // Layout: real pixels, one column per week; scrolls sideways if needed
  const COL = 72;
  const avail = box.clientWidth || 300;
  const W = Math.max(avail, weeks.length * COL);
  const col = W / weeks.length;
  const TOP = 12, PLOT_B = 120;
  const H = 120 + 20 + (showSaved ? 18 : 0) + (showGambled ? 18 : 0) + 6;
  const vMax = Math.max(showSaved ? rs : 0, showGambled ? rg : 0, 1);
  const cx = (i) => col * i + col / 2;
  const y = (v) => PLOT_B - (v / vMax) * (PLOT_B - TOP);

  const svg = svgEl('svg', {
    width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': `Weekly chart from the week of ${formatDate(weeks[0].iso)}: `
      + [showSaved && `saved ${formatMoney(rs)}`, showGambled && `gambled ${formatMoney(rg)}`].filter(Boolean).join(', '),
  });
  [PLOT_B, (PLOT_B + TOP) / 2, TOP].forEach((gy) => svg.appendChild(svgEl('line', {
    x1: 0, y1: gy, x2: W, y2: gy, stroke: '#E5E5E5', 'stroke-width': 1,
  })));
  weeks.forEach((w, i) => svg.appendChild(svgEl('line', {
    x1: cx(i), y1: TOP, x2: cx(i), y2: PLOT_B, stroke: '#F0F0F0', 'stroke-width': 1,
  })));

  const pathFor = (key) => weeks.map((w, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)} ${y(w[key]).toFixed(1)}`).join(' ');
  if (showSaved) {
    const line = pathFor('rs');
    if (weeks.length > 1) {
      svg.appendChild(svgEl('path', { d: `${line} L${cx(weeks.length - 1)} ${PLOT_B} L${cx(0)} ${PLOT_B} Z`, fill: '#111111', 'fill-opacity': '0.08' }));
      svg.appendChild(svgEl('path', { d: line, fill: 'none', stroke: '#111111', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    weeks.forEach((w, i) => svg.appendChild(svgEl('circle', {
      cx: cx(i), cy: y(w.rs), r: w.s ? 4 : 2.5, fill: w.s ? '#111111' : '#FFFFFF', stroke: '#111111', 'stroke-width': 1.5,
    })));
  }
  if (showGambled && (rg > 0 || !showSaved)) {
    if (weeks.length > 1) {
      svg.appendChild(svgEl('path', { d: pathFor('rg'), fill: 'none', stroke: '#8A8A8A', 'stroke-width': 2.5, 'stroke-dasharray': '6 5', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    weeks.forEach((w, i) => svg.appendChild(svgEl('circle', {
      cx: cx(i), cy: y(w.rg), r: w.g ? 4 : 2.5, fill: w.g ? '#8A8A8A' : '#FFFFFF', stroke: '#8A8A8A', 'stroke-width': 1.5,
    })));
  }

  // Labels under each week: date, then that week's amounts (if any)
  const label = (text, x, yy, cls) => {
    const t = svgEl('text', { x, y: yy, 'text-anchor': 'middle', class: cls });
    t.textContent = text;
    svg.appendChild(t);
  };
  weeks.forEach((w, i) => {
    let ly = PLOT_B + 18;
    label(formatDate(w.iso), cx(i), ly, 'chart-date');
    if (showSaved) { ly += 18; label(w.s ? `+${formatMoney(w.s)}` : '–', cx(i), ly, w.s ? 'chart-amt' : 'chart-none'); }
    if (showGambled) { ly += 18; label(w.g ? `−${formatMoney(w.g)}` : '–', cx(i), ly, w.g ? 'chart-amt-gambled' : 'chart-none'); }
  });

  $('chart-note').textContent = W > avail
    ? '← Swipe for earlier weeks · weeks start Sunday'
    : 'Weekly · weeks start Sunday';
  box.appendChild(svg);
  box.scrollLeft = box.scrollWidth; // open on the most recent weeks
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
    title.textContent = e.note || ENTRY_COPY[e.type].fallbackTitle;
    const sub = document.createElement('p');
    sub.className = 'item-sub';
    sub.textContent = `${formatDate(e.date)} · ${ENTRY_COPY[e.type].label}`;
    text.append(title, sub);

    const amount = document.createElement('p');
    amount.className = 'item-amount';
    amount.textContent = `${isGamble(e) ? '−' : '+'}${formatMoney(e.amountCents)}`;
    if (isGamble(e)) amount.classList.add('item-amount-gambled');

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
    label: 'Saved',
    fallbackTitle: 'Money saved',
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
    label: 'Urge logged',
    fallbackTitle: 'Urge passed',
  },
  gambled: {
    title: 'Log a gamble',
    amount: 'How much did you gamble?',
    date: 'When',
    note: 'What happened? (optional)',
    placeholder: 'e.g. Stressful week, ended up betting online',
    intro: true,
    introText: "It happens. Being honest here is part of the progress, and your savings are still yours.",
    encourage: false,
    toast: (m) => `Logged ${m}. Tomorrow's a fresh start.`,
    label: 'Gambled',
    fallbackTitle: 'Gambled',
  },
};

const DEFAULT_INTRO = 'Noticing an urge is a win. Take a breath, then jot it down.';

function showEntry(type) {
  state.entryType = type;
  const c = ENTRY_COPY[type];
  $('entry-title').textContent = c.title;
  $('entry-amount-label').textContent = c.amount;
  $('entry-date-label').textContent = c.date;
  $('entry-note-label').textContent = c.note;
  $('entry-note').placeholder = c.placeholder;
  $('entry-intro').hidden = !c.intro;
  $('entry-intro').textContent = c.introText || DEFAULT_INTRO;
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
  const before = savedCents();
  await loadData();
  location.hash = '#/';
  if (entry.type === 'gambled') {
    showCelebration({
      emoji: '😞',
      amount: `−${formatMoney(cents)}`,
      message: 'fail... do better',
      rain: ['💸'],
      mood: 'sad',
      button: 'Got it',
    });
  } else if (!celebrateIfMilestone(before, savedCents())) {
    showToast(ENTRY_COPY[entry.type].toast(formatMoney(cents)));
  }
}

/* ------------------------------------------------------------------ */
/* Milestone celebrations                                              */
/* ------------------------------------------------------------------ */

const HALF_STEP = 50000;   // every $500 (in cents)
const SMALL_STEP = 100000; // every $1,000 (in cents)
const BIG_STEP = 500000;   // every $5,000 (in cents)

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
function showCelebration({ emoji, amount, message, rain, strain = false, mood = '', button = 'Keep going' }) {
  $('celebrate-emoji').textContent = emoji;
  $('celebrate-emoji').classList.toggle('strain', strain);
  $('celebrate-emoji').classList.toggle('sad', mood === 'sad');
  $('celebrate-close').textContent = button;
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
  else if (hash === '#/gambled') { showEntry('gambled'); show('screen-entry'); }
  else if (hash === '#/backup') { renderBackup(); show('screen-backup'); }
  else { document.title = 'Savings'; show('screen-home'); renderHome(); }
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
  document.querySelectorAll('#total-toggle button').forEach((b) =>
    b.addEventListener('click', () => setTotalView(b.dataset.view)));
  document.querySelectorAll('#chart-toggle button').forEach((b) =>
    b.addEventListener('click', () => setChartView(b.dataset.view)));
  window.addEventListener('hashchange', route);
  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (!$('screen-home').hidden) renderChart(); }, 150);
  });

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
