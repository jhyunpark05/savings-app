/* Savings Tracker — v1.1
 * All data stays in this browser (IndexedDB). No network calls, no trackers.
 * User-entered text is only ever inserted with textContent (never innerHTML).
 */
'use strict';

const APP_VERSION = '1.13';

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
  totalView: 'saved', // 'saved' (everything kept) | 'net' (kept − lost + won)
  chartView: 'all',   // 'all' | 'saved' | 'gambling'
  betResult: 'open',  // result chosen on the bet form: 'open' | 'lost' | 'won'
  settleId: null,     // bet being marked as won
  diary: [],          // devotional entries (see Diary section)
  reflect: null,      // the devotional being written: { kind, start, end }
  mood: null,
  sweat: null,        // urge being sweated out: { startedAt (ms), amountCents, date, note } (meta key 'sweat')
  prefill: null,      // amount/note carried into the bet form after "I placed the bet"
};

async function loadData() {
  const [entries, lastBackup, totalView, chartView, diary, sweat] = await Promise.all([
    db.allEntries(), db.getMeta('lastBackup'), db.getMeta('totalView'), db.getMeta('chartView'), db.getMeta('diary'),
    db.getMeta('sweat'),
  ]);
  state.sweat = isValidSweat(sweat) ? sweat : null;
  state.diary = Array.isArray(diary) ? diary.filter(isValidDiary) : [];
  state.entries = entries || [];
  state.lastBackup = lastBackup || null;
  if (totalView === 'saved' || totalView === 'net') state.totalView = totalView;
  const cv = { both: 'all', gambled: 'gambling' }[chartView] || chartView;
  if (['all', 'saved', 'gambling'].includes(cv)) state.chartView = cv;
}

/* A bet ("gambled" entry): amountCents = what you put in.
 * status: 'open' (not settled yet) | 'lost' | 'won'. Older entries without a status were losses.
 * Won bets also have profitCents (what you came out ahead) and settledDate. */
const isGamble = (e) => e.type === 'gambled';
const betStatus = (e) => e.status || 'lost';
function savedCents() { return state.entries.reduce((s, e) => (isGamble(e) ? s : s + e.amountCents), 0); }
// Money out of pocket: lost bets plus open bets (counted until you settle them)
function lostCents() { return state.entries.reduce((s, e) => (isGamble(e) && betStatus(e) !== 'won' ? s + e.amountCents : s), 0); }
function openCents() { return state.entries.reduce((s, e) => (isGamble(e) && betStatus(e) === 'open' ? s + e.amountCents : s), 0); }
function wonCents() { return state.entries.reduce((s, e) => (isGamble(e) && betStatus(e) === 'won' ? s + (e.profitCents || 0) : s), 0); }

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
    && (e.note === undefined || e.note === '' || (typeof e.note === 'string' && e.note.length <= MAX_NOTE))
    && (e.status === undefined || (e.type === 'gambled' && ['open', 'lost', 'won'].includes(e.status)))
    && (e.status !== 'won' || (Number.isInteger(e.profitCents) && e.profitCents >= 0 && e.profitCents <= MAX_CENTS))
    && (e.spent === undefined || (e.spent === true && e.type === 'gambled'))
    && (e.settledDate === undefined || (typeof e.settledDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.settledDate)));
}

// One color per kind of entry (also in styles.css)
const COLORS = { saved: '#1E8A5A', lost: '#D2412F', won: '#7B3FC4', grid: '#E4E0EE', gridSoft: '#F0EDF6', paper: '#FFFFFF' };
function entryKind(e) {
  if (!isGamble(e)) return e.type; // 'saved' | 'urge'
  if (e.spent) return 'spent';
  return betStatus(e);             // 'open' | 'lost' | 'won'
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(name, attrs) {
  const el = document.createElementNS(SVG_NS, name);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  return el;
}

/* ------------------------------------------------------------------ */
/* Pep talk: one per day, tap for another                              */
/* ------------------------------------------------------------------ */

const PEP_TALKS = [
  "The house always wins. Today, you're the house.",
  "Your bookie misses you. Leave him on read.",
  "Parlays are just sad math with extra steps.",
  "Small wins stack. Unlike your 12-leg parlay.",
  "Nobody has ever said \u201cso glad I chased that loss.\u201d",
  "Proud of you. Still judging you a little. Mostly proud.",
  "Rough day? Log the urge. That still counts as a win.",
  "Being bored is free. Being bored on a betting app is not.",
  "Your future self says thanks for skipping that bet.",
  "The slot machine doesn't love you back. This app kind of does.",
  "You're not unlucky. You're just early to being better.",
  "Progress isn't a straight line. Neither was your betting record.",
  "Every dollar you don't bet stays yours. Wild concept, right?",
  "\u201cJust one bet\u201d has never once been just one bet.",
  "Slipped up? Log it honestly. That's what people who get better do.",
  "The odds were never in your favor. Your savings account is.",
  "Breathe. Walk. Drink some water. Then gloat about your total.",
  "You beat the urge yesterday. Defend the title today.",
];

let pepIndex = 0;
function dayOfYear() {
  const d = new Date();
  return Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
}
function showPep(i) {
  pepIndex = ((i % PEP_TALKS.length) + PEP_TALKS.length) % PEP_TALKS.length;
  const el = $('pep-text');
  el.textContent = PEP_TALKS[pepIndex];
  el.classList.remove('pep-swap');
  void el.offsetWidth; // restart the little swap animation
  el.classList.add('pep-swap');
}
document.addEventListener('DOMContentLoaded', () => {
  const pep = document.getElementById('pep');
  if (pep) pep.addEventListener('click', () => showPep(pepIndex + 1 + Math.floor(Math.random() * 3)));
});

/* ------------------------------------------------------------------ */
/* Home screen                                                         */
/* ------------------------------------------------------------------ */

function renderHome() {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  $('app-version').textContent = `Version ${APP_VERSION}`;
  $('greeting').textContent = `Good ${part}, degenerate.`;
  if (!$('pep-text').textContent) showPep(dayOfYear());

  renderTotal();

  // Backup reminder
  const banner = $('backup-banner');
  const hasData = state.entries.length || state.diary.length;
  if (hasData && !state.lastBackup) {
    $('backup-banner-text').textContent = "You haven't backed up yet.";
    banner.hidden = false;
  } else if (hasData && daysSince(state.lastBackup) >= 7) {
    $('backup-banner-text').textContent = `It's been ${daysSince(state.lastBackup)} days since your last backup.`;
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }

  renderDevoBanners();
  sweatHeartbeat();
  renderChart();
  renderOpenBets();
  renderRecent();
}

function renderTotal() {
  const saved = savedCents();
  const lost = lostCents();
  const won = wonCents();
  const open = openCents();
  const net = state.totalView === 'net';

  document.querySelectorAll('#total-toggle button').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.view === state.totalView)));

  $('total-label').textContent = net ? 'Net kept' : "You've kept";
  const shown = net ? saved - lost + won : saved;
  $('total').textContent = formatMoney(shown);
  $('total').classList.toggle('total-up', shown > 0);
  $('total').classList.toggle('total-down', shown < 0);
  const card = document.querySelector('.total-card');
  card.classList.toggle('ahead', shown > 0);
  card.classList.toggle('behind', shown < 0);

  if (!state.entries.length) {
    $('total-sub').textContent = 'Add your first entry to get started.';
  } else if (net) {
    let text = `${formatMoney(saved)} kept − ${formatMoney(lost)} lost`;
    if (won) text += ` + ${formatMoney(won)} won`;
    if (open) text += ` · ${formatMoney(open)} in open bets counts as lost until settled`;
    $('total-sub').textContent = text;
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
  renderRecent();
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

  const showSaved = state.chartView !== 'gambling';
  const showBets = state.chartView !== 'saved';
  const totalWon = wonCents();
  const showWon = showBets && totalWon > 0;

  $('legend-saved-amt').textContent = formatMoney(savedCents());
  $('legend-lost-amt').textContent = formatMoney(lostCents());
  $('legend-won-amt').textContent = formatMoney(totalWon);
  $('legend-saved').hidden = !showSaved;
  $('legend-lost').hidden = !showBets;
  $('legend-won').hidden = !showWon;

  // Events placed on the timeline: saved/urges on their date, stakes on the bet date, wins on the day settled
  const events = [];
  state.entries.forEach((e) => {
    if (!isGamble(e)) { if (showSaved) events.push({ date: e.date, k: 's', v: e.amountCents }); return; }
    if (!showBets) return;
    if (betStatus(e) === 'won') events.push({ date: e.settledDate || e.date, k: 'w', v: e.profitCents || 0 });
    else events.push({ date: e.date, k: 'l', v: e.amountCents });
  });

  if (!events.length) {
    $('chart-empty').textContent = state.chartView === 'gambling'
      ? 'No gambling logged. Nice.' : 'Your chart appears once you add an entry.';
    $('chart-empty').hidden = false;
    $('chart-note').hidden = true;
    return;
  }
  $('chart-empty').hidden = true;
  $('chart-note').hidden = false;

  // Weekly buckets (weeks start Sunday), from the first event's week to this week
  const first = events.reduce((m, e) => (e.date < m ? e.date : m), events[0].date);
  const weeks = [];
  const cur = weekStart(first);
  const end = weekStart(todayISO());
  while (cur <= end) { weeks.push({ iso: toISO(cur), s: 0, l: 0, w: 0 }); cur.setDate(cur.getDate() + 7); }
  const index = new Map(weeks.map((w, i) => [w.iso, i]));
  events.forEach((ev) => {
    const wk = weeks[index.get(toISO(weekStart(ev.date)))];
    if (wk) wk[ev.k] += ev.v;
  });
  let rs = 0, rl = 0, rw = 0;
  weeks.forEach((wk) => { rs += wk.s; rl += wk.l; rw += wk.w; wk.rs = rs; wk.rl = rl; wk.rw = rw; });

  const series = [];
  if (showSaved) series.push({ run: 'rs', wk: 's', color: COLORS.saved, dash: null, fill: true, sign: '+', cls: 'chart-amt-saved' });
  if (showBets) series.push({ run: 'rl', wk: 'l', color: COLORS.lost, dash: '6 5', fill: false, sign: '−', cls: 'chart-amt-lost' });
  if (showWon) series.push({ run: 'rw', wk: 'w', color: COLORS.won, dash: '1.5 4', fill: false, sign: '+', cls: 'chart-amt-won', suffix: ' won' });

  // Layout: real pixels, one column per week; scrolls sideways if needed
  const COL = 76;
  const avail = box.clientWidth || 300;
  const W = Math.max(avail, weeks.length * COL);
  const col = W / weeks.length;
  const TOP = 12, PLOT_B = 120;
  const H = PLOT_B + 20 + series.length * 18 + 6;
  const vMax = Math.max(1, ...series.map((sr) => weeks[weeks.length - 1][sr.run]));
  const cx = (i) => col * i + col / 2;
  const y = (v) => PLOT_B - (v / vMax) * (PLOT_B - TOP);

  const svg = svgEl('svg', {
    width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img',
    'aria-label': `Weekly chart from the week of ${formatDate(weeks[0].iso)}: `
      + [showSaved && `saved ${formatMoney(rs)}`, showBets && `lost ${formatMoney(rl)}`, showWon && `won ${formatMoney(rw)}`].filter(Boolean).join(', '),
  });
  [PLOT_B, (PLOT_B + TOP) / 2, TOP].forEach((gy) => svg.appendChild(svgEl('line', {
    x1: 0, y1: gy, x2: W, y2: gy, stroke: COLORS.grid, 'stroke-width': 1,
  })));
  weeks.forEach((wk, i) => svg.appendChild(svgEl('line', {
    x1: cx(i), y1: TOP, x2: cx(i), y2: PLOT_B, stroke: COLORS.gridSoft, 'stroke-width': 1,
  })));

  series.forEach((sr) => {
    const line = weeks.map((wk, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)} ${y(wk[sr.run]).toFixed(1)}`).join(' ');
    if (weeks.length > 1) {
      if (sr.fill) svg.appendChild(svgEl('path', { d: `${line} L${cx(weeks.length - 1)} ${PLOT_B} L${cx(0)} ${PLOT_B} Z`, fill: sr.color, 'fill-opacity': '0.1' }));
      const attrs = { d: line, fill: 'none', stroke: sr.color, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
      if (sr.dash) attrs['stroke-dasharray'] = sr.dash;
      svg.appendChild(svgEl('path', attrs));
    }
    weeks.forEach((wk, i) => svg.appendChild(svgEl('circle', {
      cx: cx(i), cy: y(wk[sr.run]), r: wk[sr.wk] ? 4 : 2.5,
      fill: wk[sr.wk] ? sr.color : COLORS.paper, stroke: sr.color, 'stroke-width': 1.5,
    })));
  });

  // Labels under each week: date, then that week's amounts (if any)
  const label = (text, x, yy, cls) => {
    const t = svgEl('text', { x, y: yy, 'text-anchor': 'middle', class: cls });
    t.textContent = text;
    svg.appendChild(t);
  };
  weeks.forEach((wk, i) => {
    let ly = PLOT_B + 18;
    label(formatDate(wk.iso), cx(i), ly, 'chart-date');
    series.forEach((sr) => {
      ly += 18;
      const v = wk[sr.wk];
      label(v ? `${sr.sign}${formatMoney(v)}${sr.suffix || ''}` : '–', cx(i), ly, v ? sr.cls : 'chart-none');
    });
  });

  $('chart-note').textContent = W > avail
    ? '← Swipe for earlier weeks · weeks start Sunday'
    : 'Weekly · weeks start Sunday';
  box.appendChild(svg);
  box.scrollLeft = box.scrollWidth; // open on the most recent weeks
}

function smallBtn(text, onClick, outline) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = outline ? 'chip chip-outline' : 'chip';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function renderOpenBets() {
  const list = $('open-list');
  list.replaceChildren();
  const open = sortedNewestFirst(state.entries.filter((e) => isGamble(e) && betStatus(e) === 'open'));
  $('open-bets').hidden = open.length === 0;
  open.forEach((e) => {
    const li = document.createElement('li');
    li.className = 'open-item kind-open';
    const text = document.createElement('div');
    text.className = 'item-text';
    const title = document.createElement('p');
    title.className = 'item-title';
    title.textContent = e.note || 'Bet placed';
    const sub = document.createElement('p');
    sub.className = 'item-sub';
    sub.textContent = `${formatDate(e.date)} · ${formatMoney(e.amountCents)} bet`;
    text.append(title, sub);
    const btns = document.createElement('div');
    btns.className = 'chip-row';
    btns.append(smallBtn('Lost', () => markLost(e), true), smallBtn('Won', () => { location.hash = `#/won/${e.id}`; }));
    li.append(text, btns);
    list.appendChild(li);
  });
}

async function markLost(entry) {
  const updated = { ...entry, status: 'lost', settledDate: todayISO() };
  await db.putEntry(updated);
  await loadData();
  renderHome();
  showCelebration({
    emoji: '💩',
    amount: `−${formatMoney(entry.amountCents)}`,
    message: 'why did you bet',
    kind: 'lost',
    rain: ['💩'],
    button: 'Got it',
  });
}

function renderRecent() {
  const list = $('recent-list');
  list.replaceChildren();
  // Follows the chart toggle: Saved = savings + urges; Gambling = bets (open/lost/won) + spent money
  const matches = (e) => state.chartView === 'all'
    || (state.chartView === 'gambling' ? isGamble(e) : !isGamble(e));
  const recent = sortedNewestFirst(state.entries.filter(matches)).slice(0, 10);
  $('recent-empty').textContent = state.chartView === 'gambling' && state.entries.length
    ? 'No gambling logged. Nice.'
    : state.chartView === 'saved' && state.entries.length
      ? 'No savings or urges logged yet.'
      : 'Nothing here yet. Every entry adds up.';
  $('recent-empty').hidden = recent.length > 0;

  recent.forEach((e) => {
    const li = document.createElement('li');

    const text = document.createElement('div');
    text.className = 'item-text';
    const title = document.createElement('p');
    title.className = 'item-title';
    title.textContent = e.note || (e.spent ? 'Spent money' : isGamble(e) ? 'Bet' : ENTRY_COPY[e.type].fallbackTitle);
    const sub = document.createElement('p');
    sub.className = 'item-sub';
    const st = isGamble(e) ? betStatus(e) : null;
    sub.textContent = `${formatDate(e.date)} · ` + (
      st === 'open' ? 'Open bet'
        : st === 'won' ? `Won bet (${formatMoney(e.amountCents)} bet)`
          : e.spent ? 'Spent money'
            : st === 'lost' ? 'Lost bet' : ENTRY_COPY[e.type].label);
    text.append(title, sub);

    const amount = document.createElement('p');
    amount.className = 'item-amount';
    li.className = `kind-${entryKind(e)}`;
    if (st === 'won') {
      amount.textContent = `+${formatMoney(e.profitCents || 0)}`;
    } else {
      amount.textContent = `${isGamble(e) ? '−' : '+'}${formatMoney(e.amountCents)}`;
    }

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
  spent: {
    title: 'I spent money',
    amount: 'How much did you spend?',
    date: 'When',
    note: 'What on? (optional)',
    placeholder: 'e.g. Slots at the casino',
    intro: true,
    introText: "It happens. Logging it honestly is part of the progress. This comes off your Net total right away.",
    encourage: false,
    toast: (m) => `Logged ${m}.`,
    label: 'Spent money',
    fallbackTitle: 'Spent money',
  },
  gambled: {
    title: 'I placed a bet',
    amount: 'How much did you bet?',
    date: 'When',
    note: 'What was the bet? (optional)',
    placeholder: 'e.g. Eagles moneyline',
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

  // Urges can be sweated out first; plain Save becomes "It already passed"
  const urge = type === 'urge';
  $('sweat-offer').hidden = !urge || !!state.sweat;
  $('entry-save').classList.toggle('btn-pass', urge && !state.sweat);
  $('entry-save').textContent = urge && !state.sweat ? 'It already passed — just save' : 'Save';

  $('entry-form').reset();
  $('bet-fields').hidden = type !== 'gambled';
  $('screen-entry').dataset.kind = { saved: 'saved', urge: 'urge', spent: 'spent', gambled: 'open' }[type];
  setBetResult('open');
  $('entry-date').value = todayISO();
  $('entry-date').max = todayISO();
  $('entry-error').hidden = true;

  if (state.prefill) {
    $('entry-amount').value = String(state.prefill.amountCents / 100);
    $('entry-note').value = state.prefill.note || '';
    state.prefill = null;
  }
}

// Reads amount / date / note from the entry form. Shows an error and returns null if something's off.
function readEntryForm() {
  const err = $('entry-error');
  const cents = parseAmountToCents($('entry-amount').value);
  const date = $('entry-date').value;
  const note = $('entry-note').value.trim().slice(0, MAX_NOTE);
  if (cents === null) {
    err.textContent = 'Enter an amount, like 60 or 25.50.';
    err.hidden = false;
    $('entry-amount').focus();
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    err.textContent = 'Choose a date.';
    err.hidden = false;
    return null;
  }
  err.hidden = true;
  return { cents, date, note };
}

function setBetResult(result) {
  state.betResult = result;
  document.querySelectorAll('#bet-result button').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.result === result)));
  $('profit-field').hidden = result !== 'won';
  if (state.entryType === 'gambled') $('screen-entry').dataset.kind = result; // open | lost | won
}

async function saveEntry(event) {
  event.preventDefault();
  const err = $('entry-error');
  const form = readEntryForm();
  if (!form) return;
  const { cents, date, note } = form;

  const entry = {
    id: newId(),
    type: state.entryType,
    amountCents: cents,
    date,
    note,
    createdAt: new Date().toISOString(),
  };
  if (entry.type === 'spent') {
    // Money spent gambling: a loss straight away
    entry.type = 'gambled';
    entry.spent = true;
    entry.status = 'lost';
    entry.settledDate = date;
  } else if (entry.type === 'gambled') {
    entry.status = state.betResult;
    if (entry.status !== 'open') entry.settledDate = date;
    if (entry.status === 'won') {
      const profit = parseAmountToCents($('entry-profit').value);
      if (profit === null) {
        err.textContent = 'Enter how much you came out ahead, like 50 or 12.50.';
        err.hidden = false;
        $('entry-profit').focus();
        return;
      }
      entry.profitCents = profit;
    }
  }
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
  if (entry.type === 'gambled' && entry.status === 'won') {
    showToast(`Won ${formatMoney(entry.profitCents)}. Walk away while you're ahead.`);
  } else if (entry.type === 'gambled') {
    showCelebration({
      emoji: '😞',
      amount: `−${formatMoney(cents)}`,
      message: 'fail... do better',
      kind: 'lost',
      rain: ['💸'],
      mood: 'sad',
      button: 'Got it',
    });
  } else if (!celebrateIfMilestone(before, savedCents())) {
    showToast(ENTRY_COPY[entry.type].toast(formatMoney(cents)));
  }
}

/* ------------------------------------------------------------------ */
/* Sweat the urge                                                      */
/* Instead of saving an urge right away, you can sweat it out: a       */
/* 15-minute countdown. Only the start time is stored (meta 'sweat'),  */
/* so the timer keeps going while the app is closed and settles the    */
/* next time it's open. Holding out saves a normal urge entry.         */
/* ------------------------------------------------------------------ */

const SWEAT_MINUTES = 15;
const SWEAT_MS = SWEAT_MINUTES * 60000;

function isValidSweat(s) {
  return !!s && typeof s === 'object'
    && Number.isFinite(s.startedAt) && s.startedAt <= Date.now() + 60000
    && Number.isInteger(s.amountCents) && s.amountCents > 0 && s.amountCents <= MAX_CENTS
    && typeof s.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.date)
    && typeof s.note === 'string' && s.note.length <= MAX_NOTE;
}

const sweatLeftMs = () => (state.sweat ? state.sweat.startedAt + SWEAT_MS - Date.now() : 0);

function sweatLine(elapsedMin) {
  if (elapsedMin < 3) return 'Urges usually peak in the first few minutes. Breathe through it.';
  if (elapsedMin < 6) return `Peak zone. The book will still be there. So will your ${formatMoney(state.sweat.amountCents)}.`;
  if (elapsedMin < 9) return 'Halfway. The line moved anyway.';
  if (elapsedMin < 12) return 'Getting easier. Notice it?';
  return "Almost settled. You're covering.";
}

async function startSweat() {
  const form = readEntryForm();
  if (!form) return;
  const sweat = { startedAt: Date.now(), amountCents: form.cents, date: form.date, note: form.note };
  try {
    await db.setMeta('sweat', sweat);
  } catch (e) {
    $('entry-error').textContent = "Couldn't save on this device. Please try again.";
    $('entry-error').hidden = false;
    return;
  }
  state.sweat = sweat;
  location.hash = '#/sweat';
}

let sweatTicker = null;
let sweatFinishing = false;

function ensureSweatTicker() {
  if (state.sweat && !sweatTicker) sweatTicker = setInterval(sweatHeartbeat, 1000);
  sweatHeartbeat();
}

// Runs every second while an urge is being sweated: updates the clock and the Home banner, settles at zero.
function sweatHeartbeat() {
  if (!state.sweat) {
    clearInterval(sweatTicker);
    sweatTicker = null;
    $('sweat-banner').hidden = true;
    return;
  }
  const left = sweatLeftMs();
  if (left <= 0) { finishSweat(); return; }

  if (!$('screen-sweat').hidden) {
    const secs = Math.ceil(left / 1000);
    $('sweat-time').textContent = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
    $('sweat-fill').style.width = `${Math.min(100, ((SWEAT_MS - left) / SWEAT_MS) * 100)}%`;
    const line = sweatLine(Math.floor((SWEAT_MS - left) / 60000));
    if ($('sweat-line').textContent !== line) $('sweat-line').textContent = line;
  }
  const mins = Math.ceil(left / 60000);
  $('sweat-banner-title').textContent = `Sweating an urge · ${mins} min left`;
  $('sweat-banner-sub').textContent = `${formatMoney(state.sweat.amountCents)} on the line. Tap to go back.`;
  $('sweat-banner').hidden = false;
}

function showSweat() {
  if (!state.sweat) { location.hash = '#/'; return false; }
  document.title = 'Sweat the urge · Savings';
  const s = state.sweat;
  $('sweat-what').textContent = s.note || 'The urge';
  $('sweat-amount').textContent = formatMoney(s.amountCents);
  $('sweat-started').textContent = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date(s.startedAt));
  $('sweat-line').textContent = '';
  return true;
}

// Held out: save it as a normal urge entry and celebrate.
async function finishSweat() {
  if (sweatFinishing || !state.sweat) return;
  sweatFinishing = true;
  const s = state.sweat;
  const entry = { id: newId(), type: 'urge', amountCents: s.amountCents, date: s.date, note: s.note, createdAt: new Date().toISOString() };
  try {
    await db.putEntry(entry);
    await db.setMeta('sweat', null);
  } catch (e) {
    sweatFinishing = false;
    return; // try again on the next tick
  }
  const before = savedCents();
  await loadData();
  sweatFinishing = false;
  sweatHeartbeat(); // stops the ticker and hides the banner
  if (location.hash === '#/sweat') location.hash = '#/';
  else if (!$('screen-home').hidden) renderHome();
  if (!celebrateIfMilestone(before, savedCents())) {
    showCelebration({
      emoji: '😮‍💨',
      badge: 'SETTLED · WON',
      amount: `+${formatMoney(s.amountCents)}`,
      message: 'You sweated it out. The book gets nothing.',
      kind: 'urge',
      rain: ['😮‍💨', '💵', '✨'],
    });
  }
}

// Gave in: end the sweat and open the bet form with the amount filled in.
async function gaveInSweat() {
  if (!state.sweat) { location.hash = '#/'; return; }
  const s = state.sweat;
  try { await db.setMeta('sweat', null); } catch (e) { /* ignore */ }
  state.sweat = null;
  sweatHeartbeat();
  state.prefill = { amountCents: s.amountCents, note: s.note };
  location.hash = '#/gambled';
}

/* ------------------------------------------------------------------ */
/* Mark an open bet as won                                             */
/* ------------------------------------------------------------------ */

function showWon(id) {
  const bet = state.entries.find((e) => e.id === id && isGamble(e) && betStatus(e) === 'open');
  if (!bet) { location.hash = '#/'; return false; }
  state.settleId = id;
  document.title = 'You won · Savings';
  $('won-form').reset();
  $('won-bet').textContent = `${bet.note || 'Bet'} · ${formatMoney(bet.amountCents)} bet on ${formatDate(bet.date)}`;
  $('won-date').value = todayISO();
  $('won-date').max = todayISO();
  $('won-date').min = bet.date;
  $('won-error').hidden = true;
  return true;
}

async function saveWon(event) {
  event.preventDefault();
  const err = $('won-error');
  const bet = state.entries.find((e) => e.id === state.settleId);
  const profit = parseAmountToCents($('won-profit').value);
  const date = $('won-date').value;
  if (!bet) { location.hash = '#/'; return; }
  if (profit === null) {
    err.textContent = 'Enter how much you came out ahead, like 50 or 12.50.';
    err.hidden = false;
    $('won-profit').focus();
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { err.textContent = 'Choose a date.'; err.hidden = false; return; }
  try {
    await db.putEntry({ ...bet, status: 'won', profitCents: profit, settledDate: date < bet.date ? bet.date : date });
  } catch (e) {
    err.textContent = "Couldn't save on this device. Please try again.";
    err.hidden = false;
    return;
  }
  await loadData();
  location.hash = '#/';
  showCelebration({
    emoji: '👍',
    amount: `+${formatMoney(profit)}`,
    message: 'whew... nice job',
    kind: 'won',
    rain: ['👍', '💵', '✨'],
    button: 'Nice',
  });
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
function showCelebration({ emoji, amount, message, rain, strain = false, mood = '', button = 'Keep going', kind = 'saved', badge = '' }) {
  $('celebrate').dataset.kind = kind;
  $('celebrate-emoji').textContent = emoji;
  $('celebrate-badge').textContent = badge;
  $('celebrate-badge').hidden = !badge;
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
/* Devotionals & diary                                                 */
/* A daily devotional is ready at 9 PM; a weekly one at 9 PM on        */
/* WEEKLY_DAY. Entries are kept on this device (meta key 'diary')      */
/* and included in backups. The app can't send notifications by itself */
/* (that needs a server), so it opens the devotional automatically the */
/* first time you open the app after 9 PM.                              */
/* ------------------------------------------------------------------ */

const DEVO_HOUR = 21;      // 9 PM, phone's local time
const WEEKLY_DAY = 0;      // 0 = Sunday … 6 = Saturday
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MAX_ANSWER = 1000;
const MOODS = { 1: '😞', 2: '😕', 3: '😐', 4: '🙂', 5: '😄' };

const READINGS = {
  daily: [
    "You don't have to win the whole war tonight. You just have to notice today, honestly. Look at the numbers below without flinching. They're not a grade, they're a mirror.",
    "Every urge you sat through today was a rep. Nobody claps for reps, but that's how strength gets built. Take a minute and give yourself the clap.",
    "Some days the money stays put and some days it doesn't. Either way you're here, looking at it, which is more than the old you would have done.",
    "The sportsbook spent millions designing the feeling of \u201cjust one more.\u201d You're spending one quiet minute undoing it. Fair fight.",
    "Gratitude is cheap and it works. Name one thing today that went right, even if it's tiny, even if it's just that you opened this.",
    "If today went sideways, be curious, not cruel. What was going on right before? Tired, bored, stressed, celebrating? That's the stuff worth writing down.",
    "Money you kept today isn't just a number. It's breathing room. It's a future \u201cyes\u201d to something that matters more than a parlay.",
    "Progress looks boring from the inside. A quiet day with no bets is a great day. Let it be boring.",
    "You're allowed to be proud and still have work to do. Both can be true at 9 PM.",
    "Tomorrow gets a fresh start no matter how today went. Write it down, put it away, and go to bed a little lighter.",
  ],
  weekly: [
    "Seven days. Look at the whole week, not just the worst moment in it. What pattern do you see? What day was hardest, and why?",
    "A week of small decisions adds up to the person you're turning into. Take stock of what you kept and what got away, then decide what next week looks like.",
    "If this week was a win, say so out loud. If it wasn't, say that too. Honesty is the whole program.",
    "Think about where this week's money could go: a bill paid early, a night out with people you love, something for the family. That's the real payout.",
    "You've made it through another week of choosing yourself over the odds. Some weeks are messier than others. Keep showing up anyway.",
    "Zoom out. A month ago, would you have even tracked this? Noticing is the first win, and you've been doing it all week.",
  ],
};

function isValidDiary(d) {
  const iso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const cents = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_CENTS * 1000;
  return d && typeof d === 'object'
    && typeof d.id === 'string' && d.id.length > 0 && d.id.length <= 64
    && (d.kind === 'daily' || d.kind === 'weekly')
    && iso(d.start) && iso(d.end)
    && cents(d.savedCents) && cents(d.lostCents) && cents(d.wonCents)
    && (d.mood === null || d.mood === undefined || [1, 2, 3, 4, 5].includes(d.mood))
    && Array.isArray(d.answers) && d.answers.length <= 5
    && d.answers.every((x) => x && typeof x.q === 'string' && x.q.length <= 300 && typeof x.a === 'string' && x.a.length <= MAX_ANSWER);
}

function cleanDiary(d) {
  return {
    id: d.id, kind: d.kind, start: d.start, end: d.end,
    savedCents: d.savedCents, lostCents: d.lostCents, wonCents: d.wonCents,
    mood: d.mood || null,
    answers: d.answers.map((x) => ({ q: x.q, a: x.a })),
    createdAt: typeof d.createdAt === 'string' ? d.createdAt.slice(0, 40) : new Date().toISOString(),
  };
}

function addDays(iso, n) { const d = parseISODate(iso); d.setDate(d.getDate() + n); return toISO(d); }

// The most recent 9 PM slot for each kind (the period you'd reflect on now)
function latestSlot(kind, now = new Date()) {
  const today = toISO(now);
  const afterHour = now.getHours() >= DEVO_HOUR;
  if (kind === 'daily') {
    const end = afterHour ? today : addDays(today, -1);
    return { kind, start: end, end };
  }
  let back = (now.getDay() - WEEKLY_DAY + 7) % 7;
  if (back === 0 && !afterHour) back = 7;
  const end = addDays(today, -back);
  return { kind, start: addDays(end, -6), end };
}
// The period that's in progress (for writing early)
function currentPeriod(kind, now = new Date()) {
  const today = toISO(now);
  if (kind === 'daily') return { kind, start: today, end: today };
  const ahead = (WEEKLY_DAY - now.getDay() + 7) % 7;
  const end = addDays(today, ahead);
  return { kind, start: addDays(end, -6), end };
}
const hasDiaryFor = (p) => state.diary.some((d) => d.kind === p.kind && d.end === p.end);

// Devotionals waiting to be written (only once you've started using the app)
function dueDevotionals() {
  if (!state.entries.length && !state.diary.length) return [];
  return ['weekly', 'daily'].map((k) => latestSlot(k)).filter((p) => !hasDiaryFor(p));
}

function periodTotals(p) {
  const inRange = (iso) => iso >= p.start && iso <= p.end;
  let saved = 0, lost = 0, won = 0;
  state.entries.forEach((e) => {
    if (!isGamble(e)) { if (inRange(e.date)) saved += e.amountCents; return; }
    if (betStatus(e) === 'won') { if (inRange(e.settledDate || e.date)) won += e.profitCents || 0; }
    else if (inRange(e.date)) lost += e.amountCents;
  });
  return { saved, lost, won };
}

function periodLabel(p) {
  const today = todayISO();
  if (p.kind === 'daily') {
    if (p.end === today) return 'Today';
    if (p.end === addDays(today, -1)) return 'Yesterday';
    return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric' }).format(parseISODate(p.end));
  }
  return `${formatDate(p.start)} – ${formatDate(p.end)}`;
}

function renderDevoBanners() {
  const box = $('devo-banners');
  box.replaceChildren();
  const due = dueDevotionals();
  [...due.slice(0, 1)].forEach((p) => {
    const a = document.createElement('a');
    a.className = `devo-banner devo-${p.kind}`;
    a.href = `#/reflect/${p.kind}`;
    const icon = document.createElement('span');
    icon.className = 'devo-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = p.kind === 'weekly' ? '🗓️' : '🌙';
    const txt = document.createElement('span');
    txt.className = 'devo-text';
    const t = document.createElement('strong');
    const isTonight = p.end === todayISO();
    t.textContent = p.kind === 'weekly'
      ? "This week's devotional is ready"
      : isTonight ? "Tonight's devotional is ready" : "Last night's devotional is waiting";
    const sub = document.createElement('span');
    sub.textContent = due.length > 1 ? 'Plus 1 more waiting in your Diary'
      : p.kind === 'weekly' ? 'Look back on the whole week' : 'Take two minutes to check in';
    txt.append(t, sub);
    const chev = document.createElement('span');
    chev.className = 'devo-chev';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '›';
    a.append(icon, txt, chev);
    box.appendChild(a);
  });
}

function pick(list, seed) { return list[((seed % list.length) + list.length) % list.length]; }
function seedFor(p) { return Math.floor(parseISODate(p.end).getTime() / 86400000); }

function reflectQuestions(p, t) {
  const when = p.kind === 'weekly' ? 'this week' : p.end === todayISO() ? 'today' : 'that day';
  let feel;
  if (t.saved && !t.lost) feel = `You kept ${formatMoney(t.saved)} ${when}. How does it feel seeing that?`;
  else if (t.lost && !t.saved) feel = `${formatMoney(t.lost)} went to gambling ${when}. How do you feel about it?`;
  else if (t.saved && t.lost) feel = `You kept ${formatMoney(t.saved)} and lost ${formatMoney(t.lost)} ${when}. How do you feel looking at both?`;
  else feel = `Nothing logged ${when}. How are you feeling, honestly?`;
  return {
    feel,
    toward: t.saved ? `What could that ${formatMoney(t.saved)} go toward? A bill, a trip, something for the family?` : null,
    impact: t.lost ? `What did losing ${formatMoney(t.lost)} cost you, beyond the money? What would it have gone toward instead?` : null,
  };
}

function showReflect(kind) {
  const due = latestSlot(kind);
  const p = hasDiaryFor(due) ? currentPeriod(kind) : due;
  if (hasDiaryFor(p)) {
    showToast(kind === 'weekly' ? "You already wrote this week's. Nice." : "You already wrote today's. Nice.");
    location.hash = '#/diary';
    return false;
  }
  state.reflect = p;
  state.mood = null;
  const t = periodTotals(p);
  const q = reflectQuestions(p, t);
  const scr = $('screen-reflect');
  scr.dataset.kind = t.lost > t.saved ? 'lost' : 'reflect';
  document.title = `${kind === 'weekly' ? 'Weekly' : 'Daily'} devotional · Savings`;
  $('reflect-title').textContent = kind === 'weekly' ? 'Weekly devotional' : 'Daily devotional';
  $('reflect-range').textContent = periodLabel(p);
  $('reflect-reading').textContent = pick(READINGS[kind], seedFor(p));

  const tally = $('reflect-tally');
  tally.replaceChildren();
  const cell = (label, cents, cls, sign) => {
    const d = document.createElement('div');
    d.className = `tally-cell ${cls}`;
    const v = document.createElement('strong');
    v.textContent = `${cents ? sign : ''}${formatMoney(cents)}`;
    const l = document.createElement('span');
    l.textContent = label;
    d.append(v, l);
    tally.appendChild(d);
  };
  cell('kept', t.saved, 'tally-saved', '+');
  cell('lost', t.lost, 'tally-lost', '−');
  if (t.won) cell('won', t.won, 'tally-won', '+');

  $('reflect-form').reset();
  document.querySelectorAll('#moods button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  $('reflect-feel-label').textContent = q.feel;
  $('reflect-toward-field').hidden = !q.toward;
  if (q.toward) $('reflect-toward-label').textContent = q.toward;
  $('reflect-impact-field').hidden = !q.impact;
  if (q.impact) $('reflect-impact-label').textContent = q.impact;
  $('reflect-error').hidden = true;
  state.reflectQuestions = q;
  state.reflectTotals = t;
  return true;
}

function setMood(m) {
  state.mood = m;
  document.querySelectorAll('#moods button').forEach((b) =>
    b.setAttribute('aria-pressed', String(Number(b.dataset.mood) === m)));
}

async function saveReflect(event) {
  event.preventDefault();
  const p = state.reflect;
  if (!p) { location.hash = '#/diary'; return; }
  const q = state.reflectQuestions;
  const t = state.reflectTotals;
  const answers = [];
  const add = (question, id) => {
    const a = $(id).value.trim().slice(0, MAX_ANSWER);
    if (question && a) answers.push({ q: question, a });
  };
  add(q.feel, 'reflect-feel');
  add(q.toward, 'reflect-toward');
  add(q.impact, 'reflect-impact');
  const err = $('reflect-error');
  if (!answers.length && !state.mood) {
    err.textContent = 'Pick how you feel or write a line. Even one word counts.';
    err.hidden = false;
    return;
  }
  const entry = {
    id: newId(), kind: p.kind, start: p.start, end: p.end,
    savedCents: t.saved, lostCents: t.lost, wonCents: t.won,
    mood: state.mood, answers, createdAt: new Date().toISOString(),
  };
  const next = [...state.diary.filter((d) => !(d.kind === p.kind && d.end === p.end)), entry];
  try {
    await db.setMeta('diary', next);
  } catch (e) {
    err.textContent = "Couldn't save on this device. Please try again.";
    err.hidden = false;
    return;
  }
  state.diary = next;
  state.reflect = null;
  location.hash = '#/diary';
  showToast(p.kind === 'weekly' ? 'Week logged. See you next week.' : 'Logged in your diary. Sleep well.');
}

function renderDiary() {
  document.title = 'Diary · Savings';
  $('weekly-day-name').textContent = DAY_NAMES[WEEKLY_DAY];
  $('weekly-day-name-2').textContent = DAY_NAMES[WEEKLY_DAY];
  const list = $('diary-list');
  list.replaceChildren();
  const items = [...state.diary].sort((a, b) =>
    b.end.localeCompare(a.end) || (a.kind === 'weekly' ? -1 : 1) || b.createdAt.localeCompare(a.createdAt));
  $('diary-empty').hidden = items.length > 0;

  items.forEach((d) => {
    const li = document.createElement('li');
    li.className = `diary-entry diary-${d.kind}`;

    const head = document.createElement('div');
    head.className = 'diary-head';
    const meta = document.createElement('div');
    const kind = document.createElement('p');
    kind.className = 'diary-kind';
    kind.textContent = d.kind === 'weekly' ? 'Weekly' : 'Daily';
    const when = document.createElement('p');
    when.className = 'diary-when';
    when.textContent = periodLabel(d);
    meta.append(kind, when);
    head.appendChild(meta);
    if (d.mood) {
      const m = document.createElement('span');
      m.className = 'diary-mood';
      m.textContent = MOODS[d.mood];
      m.setAttribute('aria-label', `Mood ${d.mood} of 5`);
      head.appendChild(m);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'delete-btn';
    del.setAttribute('aria-label', `Delete diary entry for ${periodLabel(d)}`);
    const icon = svgEl('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    icon.appendChild(svgEl('path', { d: 'M6 6l12 12M18 6L6 18' }));
    del.appendChild(icon);
    del.addEventListener('click', () => deleteDiary(d));
    head.appendChild(del);

    const money = document.createElement('p');
    money.className = 'diary-money';
    const part = (text, cls) => { const s2 = document.createElement('span'); s2.className = cls; s2.textContent = text; money.appendChild(s2); };
    part(`+${formatMoney(d.savedCents)} kept`, 'amt-saved');
    if (d.lostCents) part(`−${formatMoney(d.lostCents)} lost`, 'amt-lost');
    if (d.wonCents) part(`+${formatMoney(d.wonCents)} won`, 'amt-won');

    li.append(head, money);
    d.answers.forEach((x) => {
      const q = document.createElement('p');
      q.className = 'diary-q';
      q.textContent = x.q;
      const a = document.createElement('p');
      a.className = 'diary-a';
      a.textContent = x.a;
      li.append(q, a);
    });
    list.appendChild(li);
  });
}

async function deleteDiary(d) {
  const ok = window.confirm(`Delete your ${d.kind} entry for ${periodLabel(d)}? This can't be undone.`);
  if (!ok) return;
  const next = state.diary.filter((x) => x.id !== d.id);
  await db.setMeta('diary', next);
  state.diary = next;
  renderDiary();
}

// Open the waiting devotional automatically, once per 9 PM slot
async function autoOpenDevotional() {
  const due = dueDevotionals();
  if (!due.length || (location.hash && location.hash !== '#/')) return;
  const p = due.find((x) => x.end === todayISO()) || due[0];
  const key = `${p.kind}:${p.end}`;
  let last = null;
  try { last = await db.getMeta('devoAutoOpened'); } catch (e) { /* ignore */ }
  if (last === key) return;
  db.setMeta('devoAutoOpened', key).catch(() => {});
  location.hash = `#/reflect/${p.kind}`;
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
  if (!state.entries.length && !state.diary.length) {
    status.textContent = 'Nothing to back up yet. Add an entry first.';
    return;
  }
  const payload = {
    app: 'savings-tracker',
    version: 1,
    exportedAt: new Date().toISOString(),
    entries: sortedNewestFirst(state.entries),
    diary: state.diary,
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
    ...(e.status ? { status: e.status } : {}),
    ...(e.status === 'won' ? { profitCents: e.profitCents } : {}),
    ...(e.settledDate ? { settledDate: e.settledDate } : {}),
    ...(e.spent === true ? { spent: true } : {}),
  }));
  const skipped = data.entries.length - valid.length;
  const existing = new Set(state.entries.map((e) => e.id));
  const added = valid.filter((e) => !existing.has(e.id)).length;
  const diaryIn = Array.isArray(data.diary) ? data.diary.filter(isValidDiary).map(cleanDiary) : [];
  const diaryIds = new Set(state.diary.map((d) => d.id));
  const diaryNew = diaryIn.filter((d) => !diaryIds.has(d.id));

  const ok = window.confirm(`Import ${valid.length} ${valid.length === 1 ? 'entry' : 'entries'}`
    + (diaryIn.length ? ` and ${diaryIn.length} diary ${diaryIn.length === 1 ? 'entry' : 'entries'}` : '')
    + ' from this backup? Entries you already have are kept.');
  if (!ok) { status.textContent = 'Import cancelled.'; return; }

  try {
    await db.putEntries(valid);
    if (diaryNew.length) await db.setMeta('diary', [...state.diary, ...diaryNew]);
  } catch (e) {
    status.textContent = "Couldn't import on this device. Please try again.";
    return;
  }
  await loadData();
  status.textContent = `Done. ${added} new ${added === 1 ? 'entry' : 'entries'} added` +
    (diaryNew.length ? `, plus ${diaryNew.length} diary ${diaryNew.length === 1 ? 'entry' : 'entries'}` : '') +
    (skipped ? `, ${skipped} skipped because they looked damaged.` : '.');
}

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

function show(screenId) {
  ['screen-home', 'screen-activity', 'screen-entry', 'screen-won', 'screen-sweat', 'screen-backup', 'screen-reflect', 'screen-diary'].forEach((id) => { $(id).hidden = id !== screenId; });
  const tab = { 'screen-home': 'home', 'screen-activity': 'activity', 'screen-diary': 'diary' }[screenId];
  $('tabbar').hidden = !tab;
  document.querySelectorAll('#tabbar a').forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
}

function route() {
  const hash = location.hash || '#/';
  if (hash === '#/add') { showEntry('saved'); show('screen-entry'); }
  else if (hash === '#/urge') { showEntry('urge'); show('screen-entry'); }
  else if (hash === '#/gambled') { showEntry('gambled'); show('screen-entry'); }
  else if (hash === '#/spent') { showEntry('spent'); show('screen-entry'); }
  else if (hash.startsWith('#/won/')) { if (showWon(hash.slice(6))) show('screen-won'); }
  else if (hash === '#/sweat') { if (showSweat()) { show('screen-sweat'); ensureSweatTicker(); } }
  else if (hash === '#/backup') { renderBackup(); show('screen-backup'); }
  else if (hash === '#/activity') { document.title = 'Activity · Savings'; show('screen-activity'); renderChart(); renderRecent(); }
  else if (hash === '#/diary') { renderDiary(); show('screen-diary'); }
  else if (hash === '#/reflect/daily' || hash === '#/reflect/weekly') { if (showReflect(hash.slice(10))) show('screen-reflect'); }
  else { document.title = 'Savings'; show('screen-home'); renderHome(); }
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

async function start() {
  $('entry-form').addEventListener('submit', saveEntry);
  $('won-form').addEventListener('submit', saveWon);
  $('sweat-start').addEventListener('click', startSweat);
  $('sweat-gave').addEventListener('click', gaveInSweat);
  document.querySelectorAll('#bet-result button').forEach((b) =>
    b.addEventListener('click', () => setBetResult(b.dataset.result)));
  $('backup-btn').addEventListener('click', backUpNow);
  $('import-btn').addEventListener('click', () => $('import-input').click());
  $('import-input').addEventListener('change', importFile);
  $('reflect-form').addEventListener('submit', saveReflect);
  document.querySelectorAll('#moods button').forEach((b) =>
    b.addEventListener('click', () => setMood(Number(b.dataset.mood))));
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
    resizeTimer = setTimeout(() => { if (!$('screen-activity').hidden) renderChart(); }, 150);
  });

  try {
    await loadData();
  } catch (e) {
    $('total-sub').textContent = "This browser couldn't open storage. Try opening the app from your Home Screen.";
  }
  route();
  ensureSweatTicker();
  autoOpenDevotional();
  // Coming back to the app later (it stays open in the background on iPhone)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!$('screen-home').hidden) renderHome();
    ensureSweatTicker();
    autoOpenDevotional();
  });

  // Ask the browser to keep our data (helps prevent automatic clearing)
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // Offline support
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

document.addEventListener('DOMContentLoaded', start);
