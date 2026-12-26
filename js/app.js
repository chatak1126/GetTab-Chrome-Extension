import { note } from './quiet-errors.js'; // first: keeps handled failures off chrome://extensions
import * as store from './store.js';
import {
  normalizeUrl, prettyName, scanPage, resolveIcon, resolveLocalIcon,
  iconFromImageUrl, iconFromFile, letterTile, SOURCE_LABEL, ICON_PIPELINE,
} from './icons.js';
import { fetchCurrent, searchCities, currentPosition, iconSvg, describe } from './weather.js';
import { buildSettings } from './settings-ui.js';
import { uiConfirm, uiAlert } from './ui-dialog.js';
import { createWidgetLayer, WIDGET_TYPES, isKnownWidget } from './widgets.js';
import { createSearch, ENGINES } from './search.js';
import { flip, exit, measure, play, reducedMotion } from './motion.js';
import { openNotes, NOTES_ICON } from './notes.js';
import { setClock24 } from './timefmt.js';
import { loadGoogleAccounts } from './google-widget.js';
import { currentVersion, GITHUB_REPOS_URL } from './updates.js';
import { pictureColors, clockFillFor, swatchBg, BASE_SWATCHES } from './palette.js';

// Built-in Notes app: a tile like any other, opening the notes overlay (newtab.html#notes).
const NOTES_URL = new URL('newtab.html#notes', location.href).href;
const notesApp = () => ({ id: 'notes_' + Math.random().toString(36).slice(2, 8), name: 'Notes', url: NOTES_URL, builtin: 'notes', icon: { kind: 'builtin', source: 'custom' } });
import {
  listWallpapers, getWallpaper, putWallpaper, deleteWallpaper, clearWallpapers, engineInstalled, downloadEngine, removeEngine, MODEL_SIZE_MB,
} from './wallstore.js';

const $ = (s, el = document) => el.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 10);
const ICON_TTL = 1000 * 60 * 60 * 24 * 30; // re-check cached icons monthly

const CLOCK_STYLES = {
  condensed: { name: 'Condensed', font: "Oswald, 'Bebas Neue', Impact, sans-serif", tracking: '-0.01em', weight: 400 },
  modern:    { name: 'Modern',    font: "Inter, system-ui, sans-serif",              tracking: '-0.03em', weight: 300 },
  grotesk:   { name: 'Grotesk',   font: "'Space Grotesk', system-ui, sans-serif",    tracking: '-0.03em', weight: 400 },
  mono:      { name: 'Mono',      font: "'JetBrains Mono', ui-monospace, monospace", tracking: '-0.04em', weight: 400 },
};

const DEFAULT_SETTINGS = {
  brandfetchId: '',
  clock24: false,
  clockMini: false,    // small clock in the top bar instead of the big one
  night: false,
  barPosition: 'left', // 'left' | 'right' | 'bottom'
  iconShape: 'square', // 'square' | 'circle'
  barStyle: 'bar',     // 'bar' | 'drawer'
  barCount: 8,         // icons visible in the app bar
  barScale: 100,       // % size of the app bar and its icons
  showAdvanced: false,
  widgetsShown: true,      // top-right button shows / hides widgets
  searchOn: true,          // search bar at bottom center
  searchEngine: 'google',  // last service used in the search bar
  weatherOn: false,        // off until you turn it on (it needs a location)
  weatherUnit: 'celsius',  // 'celsius' | 'fahrenheit'
  weatherLoc: null,        // null = not set yet, { auto: true } = my location, else a city { name, lat, lon }
  clockStyle: 'condensed', // 'condensed' | 'modern' | 'grotesk' | 'mono'
  clockScale: 100,     // % of the default clock size
  clockWeight: 400,    // 200–700 (variable font)
  clockColor: 'default', // 'default' (white, or dark on a light wallpaper) | 'white' | 'dark' | 'w0'–'w4' | 'custom'
  clockCustom: '#ffb36b',  // the colour picker's choice
  wallBlur: 0,             // 0–20: how much the wallpaper is blurred
  clockFade: 0,            // 0–100: how much the clock fades out toward its bottom
};

// The clock belongs to the wallpaper. profile.wallClocks[wallpaperId] keeps
// position (`top`), the CLOCK_KEYS, and whether the date shows. Switching wallpapers
// restores that wallpaper's clock instead of carrying the last one over.
const CLOCK_KEYS = ['clock24', 'clockMini', 'clockStyle', 'clockScale', 'clockWeight', 'clockColor', 'clockCustom', 'clockFade'];
const activeOf = (st) => st.profiles.find((p) => p.id === st.activeProfile) || st.profiles[0];
const wallKey = (p) => p?.wallpaper || 'builtin';
function clockDefaults(id) {
  const b = BUILTINS[id];
  const d = {};
  for (const k of CLOCK_KEYS) d[k] = DEFAULT_SETTINGS[k];
  if (b?.clockFade != null) d.clockFade = b.clockFade;
  return d;
}
function stashClock(st = state) {
  const p = st?.profiles && activeOf(st);
  if (!p) return;
  const id = wallKey(p);
  const prev = p.wallClocks?.[id] || {};
  const next = { ...prev };
  for (const k of CLOCK_KEYS) next[k] = st.settings[k];
  if ('showDate' in st.settings) next.showDate = st.settings.showDate;
  else delete next.showDate;
  p.wallClocks = { ...p.wallClocks, [id]: next };
}
function loadClock(st = state) {
  const p = activeOf(st);
  if (!p) return;
  const id = wallKey(p);
  const saved = p.wallClocks?.[id];
  const d = clockDefaults(id);
  for (const k of CLOCK_KEYS) st.settings[k] = saved && k in saved ? saved[k] : d[k];
  if (saved && 'showDate' in saved) st.settings.showDate = saved.showDate;
  else delete st.settings.showDate;
}

/** Bring stored state up to date (single unified setup). */
function normalize(st) {
  st = migrate(st);
  st.settings = { ...DEFAULT_SETTINGS, ...st.settings };
  if (!st.wxLocSet) {
    if (st.settings.weatherOn && !st.settings.weatherLoc) st.settings.weatherLoc = { auto: true };
    st.wxLocSet = true;
  }
  for (const p of st.profiles) {
    p.apps = p.apps || [];
    if (Array.isArray(p.widgets)) p.widgets = p.widgets.filter((w) => w && isKnownWidget(w.type));
    if (!st.notesAdded && !p.apps.some((a) => a.builtin === 'notes')) p.apps.push(notesApp());
    for (const a of p.apps) if (a.builtin === 'notes') a.url = NOTES_URL;
  }
  st.notesAdded = true;
  for (const p of st.profiles) {
    if (p.showSearch === undefined) p.showSearch = st.settings.searchOn !== false;
  }
  const legacyWall = st.settings.wallpaper;
  for (const p of st.profiles) if (!p.wallpaper) p.wallpaper = legacyWall || 'dusk';
  delete st.settings.wallpaper;
  for (const p of st.profiles) if (p.wallpaper === 'prairie') p.wallpaper = 'dusk';
  delete st.settings.openSections;
  delete st.settings.modesOn;
  delete st.settings.splitModes;
  for (const p of st.profiles) {
    if (p.wallClocks) continue;
    const snap = { ...(p.clock || {}) };
    for (const k of CLOCK_KEYS) if (k in st.settings) snap[k] = st.settings[k];
    if ('showDate' in st.settings) snap.showDate = st.settings.showDate;
    p.wallClocks = Object.keys(snap).length ? { [p.wallpaper || 'builtin']: snap } : {};
  }
  loadClock(st);
  return st;
}

function applyBarStyle() {
  const pos = ['left', 'right', 'bottom'].includes(state.settings.barPosition) ? state.settings.barPosition : 'left';
  const circle = state.settings.iconShape === 'circle';
  document.body.classList.toggle('bar-left', pos === 'left');
  document.body.classList.toggle('bar-right', pos === 'right');
  document.body.classList.toggle('bar-bottom', pos === 'bottom');
  document.body.classList.toggle('bar-circle', circle);
  dock.style.width = '';
  hideTip();
  requestAnimationFrame(() => {
    updateArrows();
    if (typeof updateWidgetBounds === 'function') updateWidgetBounds();
  });
}

function applyTypeStyle() {
  const st = state.settings, root = document.documentElement.style;
  const cs = CLOCK_STYLES[st.clockStyle] || CLOCK_STYLES.condensed;
  document.body.classList.toggle('no-date', st.showDate === false);
  root.setProperty('--clock-font', cs.font);
  root.setProperty('--clock-tracking', cs.tracking);
  root.setProperty('--clock-scale', st.clockScale / 100);
  root.setProperty('--clock-weight', st.clockWeight);
  root.setProperty('--wall-blur', st.wallBlur || 0);
  setClock24(st.clock24);
  root.setProperty('--bar-scale', st.barScale / 100);
  document.body.classList.toggle('clock-mini', !!st.clockMini);
  applyClockColor();
  applyBarStyle();
  if (typeof fitTopbar === 'function') requestAnimationFrame(fitTopbar);
}

/* ============================ state ============================ */

const DEFAULT_APPS = [
  ['YouTube', 'https://www.youtube.com/'],
  ['Netflix', 'https://www.netflix.com/'],
  ['Prime Video', 'https://www.primevideo.com/'],
  ['Spotify', 'https://open.spotify.com/'],
  ['Gmail', 'https://mail.google.com/'],
  ['GitHub', 'https://github.com/'],
];

function freshState() {
  return {
    v: 3,
    settings: { ...DEFAULT_SETTINGS },
    activeProfile: 'default',
    profiles: [{
      id: 'default',
      name: 'Apps',
      apps: DEFAULT_APPS.map(([name, url]) => ({ id: uid(), name, url, icon: null })),
      wallpaper: 'dusk',
      clock: { clockFade: 30 },
    }],
    prairieDefault: true, duskDefault: true, wxLocSet: true,
  };
}

function migrate(st) {
  if (st.v >= 3 && Array.isArray(st.profiles) && st.profiles.length === 1) return st;
  const old = st.profiles || [];
  const active = old.find((p) => p.id === st.activeProfile) || old[0];
  const seenUrls = new Set();
  const apps = [];
  for (const p of [active, ...old].filter(Boolean)) {
    for (const a of p.apps || []) {
      if (a?.url && !seenUrls.has(a.url)) { seenUrls.add(a.url); apps.push(a); }
    }
  }
  return {
    ...st,
    v: 3,
    activeProfile: 'default',
    profiles: [{
      id: 'default',
      name: 'Apps',
      apps: apps.length ? apps : DEFAULT_APPS.map(([name, url]) => ({ id: uid(), name, url, icon: null })),
      wallpaper: active?.wallpaper || 'dusk',
      widgets: active?.widgets || [],
      wallClocks: active?.wallClocks,
      clock: active?.clock,
      showSearch: active?.showSearch,
    }],
  };
}

let state;
const iconCache = new Map(); // appId -> data URL
const inflight = new Set();

const profile = () => state.profiles.find((p) => p.id === state.activeProfile) || state.profiles[0];
const findApp = (id) => profile().apps.find((a) => a.id === id);

let saveTimer = null;
let selfWrite = false;
function save() {
  stashClock();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    selfWrite = true;
    await store.set({ state });
    setTimeout(() => (selfWrite = false), 50);
  }, 60);
}

async function loadIcons(apps) {
  const keys = apps.filter((a) => a.icon?.kind === 'data' && !iconCache.has(a.id)).map((a) => 'icon:' + a.id);
  if (!keys.length) return;
  const got = await store.get(keys);
  for (const [k, v] of Object.entries(got)) {
    iconCache.set(k.slice(5), v);
    showIcon(k.slice(5), v);
  }
}
// Icons drawn before their image loaded (e.g. in an app folder) catch up here.
function showIcon(id, src) {
  document.querySelectorAll(`img[data-app-icon="${CSS.escape(id)}"]`).forEach((img) => { img.src = src; });
}

/* ============================ clock ============================ */

const dateEl = $('#dateText');
const clockEl = $('#clock');
let lastMinute = '';
function tick() {
  const now = new Date();
  setClock24(state.settings.clock24); // every time on the page follows the clock's 12/24-hour choice
  let h = now.getHours();
  const m = String(now.getMinutes()).padStart(2, '0');
  if (!state.settings.clock24) h = h % 12 || 12;
  const hh = state.settings.clock24 ? String(h).padStart(2, '0') : String(h);
  const key = hh + ':' + m;
  if (key !== lastMinute) {
    lastMinute = key;
    clockEl.textContent = `${hh}:${m}`;
    dateEl.textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    document.title = 'New Tab';
    if (typeof fitTopbar === 'function') requestAnimationFrame(fitTopbar);
  }
  setTimeout(tick, 1000 - now.getMilliseconds() + 5);
}

/* ============================ top bar ============================ */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dockStack = $('#dockStack');

const searchShown = () => profile().showSearch !== false;
const isVerticalBar = () => (state?.settings?.barPosition || 'left') !== 'bottom';

const TB_CLASSES = ['tb-no-date', 'tb-no-night', 'tb-no-widgets', 'tb-clock-right'];
function fitTopbar() {
  const body = document.body, time = $('.time');
  if (!state || !time) return;
  body.classList.remove(...TB_CLASSES);
  const W = innerWidth, pad = 26, room = 16, btn = 44, btnGap = 10;
  const mini = body.classList.contains('clock-mini');
  const span = (els) => {
    const rs = els.filter((e) => e && e.offsetParent !== null).map((e) => e.getBoundingClientRect());
    return rs.length ? Math.max(...rs.map((x) => x.right)) - Math.min(...rs.map((x) => x.left)) : 0;
  };
  const withDate = mini ? span([...time.children]) : 0;
  const timeOnly = mini ? span([clockEl]) : 0;
  const levels = mini
    ? [[], ['tb-no-date'], ['tb-no-date', 'tb-no-night'], ['tb-no-date', 'tb-no-night', 'tb-no-widgets', 'tb-clock-right']]
    : [[], ['tb-no-night'], ['tb-no-night', 'tb-no-widgets']];
  const fits = (lv) => {
    const nBtn = (lv.includes('tb-no-night') ? 0 : 1) + (lv.includes('tb-no-widgets') ? 0 : 1);
    const right = nBtn ? nBtn * btn + (nBtn - 1) * btnGap : 0;
    if (!mini) return pad + right + pad <= W;
    const cw = lv.includes('tb-no-date') ? timeOnly : withDate;
    if (lv.includes('tb-clock-right')) return true;
    return W / 2 - cw / 2 >= pad + room && W / 2 + cw / 2 <= W - pad - right - room;
  };
  const pick = levels.find(fits) || levels[levels.length - 1];
  body.classList.add(...pick);
}
addEventListener('resize', () => fitTopbar());

let booted = false;   // no entrance animations on first paint

/** Animate the bar from its old width to its new natural width (bottom bar only). */
function glideDockWidth(fromW) {
  if (isVerticalBar()) { dock.style.width = ''; return; }
  dock.style.width = '';
  const toW = dock.getBoundingClientRect().width;
  if (Math.abs(toW - fromW) < 1) return;
  dock.style.width = fromW + 'px';
  dock.getBoundingClientRect();     // commit the starting width
  dock.classList.add('gliding');
  dock.style.width = toW + 'px';
  clearTimeout(glideDockWidth.t);
  glideDockWidth.t = setTimeout(() => {
    dock.classList.remove('gliding');
    dock.style.width = '';
    updateArrows();
  }, 520);
}

function applyWidgetsShown() {
  const on = state.settings.widgetsShown !== false;
  $('#widgetLayer').classList.toggle('hidden-widgets', !on);
  const b = $('#widgetsBtn');
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'Hide widgets' : 'Show widgets';
  b.setAttribute('aria-label', b.title);
}
$('#widgetsBtn').addEventListener('click', () => {
  state.settings.widgetsShown = state.settings.widgetsShown === false;
  applyWidgetsShown();
  save();
});

function applyNight() {
  document.body.classList.toggle('night', !!state.settings.night);
  $('#nightBtn').setAttribute('aria-pressed', String(!!state.settings.night));
}
$('#nightBtn').addEventListener('click', () => {
  state.settings.night = !state.settings.night;
  applyNight();
  save();
});

/* ============================ dock ============================ */

const track = $('#track');
const dock = $('#dock');
const tip = $('#tip');

function iconSrc(app) {
  if (app.builtin === 'notes') return NOTES_ICON;
  if (!app.icon) return iconCache.get(app.id) || letterTile(app.name);
  if (app.icon.kind === 'remote') return app.icon.url;
  return iconCache.get(app.id) || letterTile(app.name);
}

function tileFor(app) {
  const a = document.createElement('a');
  a.className = 'tile';
  a.href = app.url;
  if (state.settings.appsNewTab && !app.builtin) { a.target = '_blank'; a.rel = 'noopener'; }
  a.dataset.id = app.id;
  a.setAttribute('role', 'listitem');
  a.setAttribute('aria-label', app.name);
  a.draggable = true;
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  if (app.icon?.kind === 'remote') img.referrerPolicy = 'strict-origin-when-cross-origin';
  img.src = iconSrc(app);
  img.addEventListener('error', () => {
    // Brandfetch hotlink failed (blocked / removed) → fall back to the site's own icon.
    if (app.icon?.kind === 'remote') {
      app.icon = null;
      app.bfMissAt = Date.now();
      img.src = letterTile(app.name);
      queueIcon(app, { skipBrandfetch: true });
    }
  }, { once: false });
  a.append(img);
  if (!app.icon || inflight.has(app.id)) a.classList.add('loading');
  return a;
}

const drawerEl = $('#drawer');
const drawerGrid = $('#drawerGrid');

function drawerButton() {
  const b = document.createElement('button');
  b.className = 'tile util drawer-btn';
  b.id = 'drawerBtn';
  b.setAttribute('aria-label', 'All apps');
  b.setAttribute('aria-expanded', String(dock.classList.contains('open')));
  b.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M6 15l6-6 6 6"/></svg>';
  b.addEventListener('click', () => setDrawer(!dock.classList.contains('open')));
  return b;
}

function setDrawer(open, { focus = false } = {}) {
  if (open && state.settings.barStyle !== 'drawer') open = false;
  dock.classList.toggle('open', open);
  drawerEl.inert = !open;
  $('#drawerBtn')?.setAttribute('aria-expanded', String(open));
  hideTip();
  if (open && focus) setTimeout(() => drawerGrid.querySelector('.tile')?.focus(), 60);
}

function renderDrawer(apps) {
  drawerGrid.innerHTML = '';
  $('#drawerTitle').textContent = 'All apps';
  $('#drawerCount').textContent = `${apps.length} app${apps.length === 1 ? '' : 's'}`;
  for (const app of apps) {
    const item = document.createElement('div');
    item.className = 'drawer-item';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = app.name;
    item.append(tileFor(app), name);
    drawerGrid.append(item);
  }
}

function needsIcon(app) {
  if (!app.icon) return true;
  const src = app.icon.source;
  if (src === 'custom') return false;
  const stale = app.icon.kind === 'data' && Date.now() - (app.icon.at || 0) > ICON_TTL;
  const oldPipeline = (app.icon.pv || 1) < ICON_PIPELINE;
  // Try Brandfetch once for icons found before a client ID was set.
  // (App Store and site app icons still win, so those don't need it).
  const upgrade = state.settings.brandfetchId && !['brandfetch', 'appstore', 'touch', 'maskable'].includes(src) && !app.bfTriedAt;
  return stale || oldPipeline || upgrade;
}

// Ids of apps kept in a folder widget in this mode: they're shown there, not on the bar.
// App folders hold shortcuts: every app stays on the bar.
const barApps = () => profile().apps;

async function renderDock() {
  const apps = barApps();
  const { barStyle, barCount } = state.settings;
  const drawerMode = barStyle === 'drawer';
  await loadIcons(profile().apps);

  const animate = booted;
  const fromW = dock.getBoundingClientRect().width;
  const tiles = () => [...track.children, searchEl];
  const tileKey = (el) => el.dataset.id || el.id || el.className;
  const before = animate ? measure(tiles(), tileKey) : null;

  dock.classList.toggle('style-drawer', drawerMode);
  dock.style.setProperty('--count', barCount);
  track.innerHTML = '';
  if (!apps.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.innerHTML = 'No apps yet. Press <b>+</b> to add some';
    track.append(e);
  }
  for (const app of drawerMode ? apps.slice(0, barCount) : apps) track.append(tileFor(app));
  if (drawerMode) {
    if (apps.length) track.append(drawerButton());
    renderDrawer(apps);
  } else {
    drawerGrid.innerHTML = '';
    setDrawer(false);
  }
  if (!apps.length) setDrawer(false);
  updateArrows();
  if (animate) {
    glideDockWidth(fromW);
    play(before, tiles(), { key: tileKey });
  }
  for (const app of apps) if (needsIcon(app)) queueIcon(app);
}

function refreshTile(app) {
  dock.querySelectorAll(`.tile[data-id="${app.id}"]`).forEach((old) => old.replaceWith(tileFor(app)));
}

/* ---------- icon queue (3 at a time) ---------- */

const queue = [];
let running = 0;
function queueIcon(app, opts = {}) {
  if (inflight.has(app.id)) return;
  inflight.add(app.id);
  dock.querySelectorAll(`.tile[data-id="${app.id}"]`).forEach((t) => t.classList.add('loading'));
  queue.push([app, opts]);
  pump();
}
function pump() {
  while (running < 3 && queue.length) {
    const [app, opts] = queue.shift();
    running++;
    fetchIconFor(app, opts).finally(() => { running--; inflight.delete(app.id); refreshTile(app); pump(); });
  }
}
async function fetchIconFor(app, { skipBrandfetch = false } = {}) {
  const bf = state.settings.brandfetchId;
  const recentMiss = app.bfMissAt && Date.now() - app.bfMissAt < ICON_TTL;
  if (bf) app.bfTriedAt = Date.now();
  try {
    const res = await resolveIcon(app.url, { brandfetchId: bf, skipBrandfetch: skipBrandfetch || recentMiss, name: app.name });
    await applyIcon(app, res);
  } catch (err) {
    note('icon lookup failed for', app.url, err); // it keeps its current icon
  }
}

async function applyIcon(app, res) {
  if (res.kind === 'remote') {
    app.icon = { kind: 'remote', url: res.url, source: res.source, at: Date.now(), pv: ICON_PIPELINE };
    iconCache.delete(app.id);
    await store.remove('icon:' + app.id);
  } else {
    app.icon = { kind: 'data', source: res.source, at: Date.now(), pv: ICON_PIPELINE };
    iconCache.set(app.id, res.dataUrl);
    showIcon(app.id, res.dataUrl);
    await store.set({ ['icon:' + app.id]: res.dataUrl });
  }
  if (res.source === 'brandfetch') delete app.bfMissAt;
  save();
}

/* ---------- carousel scrolling ---------- */

function updateArrows() {
  if (isVerticalBar()) {
    const max = track.scrollHeight - track.clientHeight;
    dock.classList.toggle('overflow-l', track.scrollTop > 4);
    dock.classList.toggle('overflow-r', track.scrollTop < max - 4);
  } else {
    const max = track.scrollWidth - track.clientWidth;
    dock.classList.toggle('overflow-l', track.scrollLeft > 4);
    dock.classList.toggle('overflow-r', track.scrollLeft < max - 4);
  }
}
track.addEventListener('scroll', updateArrows, { passive: true });
window.addEventListener('resize', () => { updateArrows(); hideTip(); });
const page = () => Math.max((isVerticalBar() ? track.clientHeight : track.clientWidth) * 0.8, 120);
$('#arrowL').addEventListener('click', () => track.scrollBy(isVerticalBar() ? { top: -page() } : { left: -page() }));
$('#arrowR').addEventListener('click', () => track.scrollBy(isVerticalBar() ? { top: page() } : { left: page() }));
track.addEventListener('wheel', (e) => {
  if (isVerticalBar()) {
    if (track.scrollHeight > track.clientHeight && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      e.preventDefault();
      track.scrollBy({ top: e.deltaY, behavior: 'auto' });
    }
  } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && track.scrollWidth > track.clientWidth) {
    e.preventDefault();
    track.scrollBy({ left: e.deltaY, behavior: 'auto' });
  }
}, { passive: false });

/* ---------- name tooltip ---------- */

function showTip(tile) {
  const app = findApp(tile.dataset.id);
  const label = app ? app.name : tile.getAttribute('aria-label');
  if (!label) return;
  tip.textContent = label;
  const r = tile.getBoundingClientRect();
  const wrap = tip.parentElement.getBoundingClientRect();
  const bar = dock.getBoundingClientRect();
  const pos = state?.settings?.barPosition || 'left';
  if (pos === 'left') {
    tip.style.top = (r.top + r.height / 2 - wrap.top) + 'px';
    tip.style.bottom = 'auto';
    tip.style.left = (bar.right + 12 - wrap.left) + 'px';
  } else if (pos === 'right') {
    tip.style.top = (r.top + r.height / 2 - wrap.top) + 'px';
    tip.style.bottom = 'auto';
    tip.style.left = (bar.left - 12 - wrap.left) + 'px';
  } else {
    tip.style.top = '';
    tip.style.left = (r.left + r.width / 2 - wrap.left) + 'px';
    tip.style.bottom = (wrap.bottom - bar.top + 12) + 'px';
  }
  tip.classList.add('show');
}
const hideTip = () => tip.classList.remove('show');
const barTile = (el) => { const t = el.closest?.('.tile'); return t && !t.closest('.drawer') && !dock.classList.contains('open') ? t : null; };
dock.addEventListener('pointerover', (e) => { const t = barTile(e.target); if (t) showTip(t); else if (e.target.closest('.drawer')) hideTip(); });
dock.addEventListener('pointerout', (e) => { if (!e.relatedTarget || !dock.contains(e.relatedTarget.closest?.('.tile'))) hideTip(); });
dock.addEventListener('focusin', (e) => {
  const t = e.target.closest('.tile');
  if (!t) return;
  if (barTile(t)) showTip(t); else hideTip();
  t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});
dock.addEventListener('focusout', hideTip);

document.addEventListener('pointerdown', (e) => {
  if (!dock.classList.contains('open')) return;
  if (dock.contains(e.target) || $('#menu').contains(e.target) || document.querySelector('dialog[open]')) return;
  setDrawer(false);
});

/* ---------- keyboard: TV-style navigation ---------- */

function allTiles() { return [...dock.querySelectorAll('.tile')].filter((t) => !t.closest('[inert]')); }
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]') || !$('#menu').hidden || !$('#engineOverlay').hidden) return;
  if (e.target.matches('input, textarea')) return;
  const open = dock.classList.contains('open');
  if (e.key === 'Escape' && open) { setDrawer(false); $('#drawerBtn')?.focus(); return; }
  const pos = state.settings.barPosition || 'left';
  const drawerKey = pos === 'left' ? 'ArrowRight' : pos === 'right' ? 'ArrowLeft' : 'ArrowUp';
  if (e.key === drawerKey && state.settings.barStyle === 'drawer' && !open && dock.contains(document.activeElement)) {
    e.preventDefault(); setDrawer(true, { focus: true }); return;
  }
  const tiles = allTiles();
  const i = tiles.indexOf(document.activeElement);
  const nextKeys = isVerticalBar() ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
  if (e.key === nextKeys[0] || e.key === nextKeys[1]) {
    e.preventDefault();
    const step = e.key === nextKeys[0] ? 1 : -1;
    const next = i < 0 ? (step > 0 ? 0 : tiles.length - 1) : Math.min(tiles.length - 1, Math.max(0, i + step));
    tiles[next]?.focus();
  } else if (e.key === 'Delete' && i >= 0 && tiles[i].dataset.id) {
    openEditor(findApp(tiles[i].dataset.id));
  }
});

/* ---------- drag to reorder ---------- */

let dragId = null;
const clearDropMarks = () => dock.querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
dock.addEventListener('dragstart', (e) => {
  const t = e.target.closest('.tile[data-id]');
  if (!t) return;
  dragId = t.dataset.id;
  t.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/uri-list', t.href);
  e.dataTransfer.setData('application/x-app-id', dragId); // lets an app folder widget take it
  hideTip();
});
dock.addEventListener('dragover', (e) => {
  if (!dragId) return;
  const t = e.target.closest('.tile[data-id]');
  e.preventDefault();
  clearDropMarks();
  if (t && t.dataset.id !== dragId) {
    const r = t.getBoundingClientRect();
    const before = isVerticalBar() ? (e.clientY < r.top + r.height / 2) : (e.clientX < r.left + r.width / 2);
    t.classList.add(before ? 'drop-before' : 'drop-after');
  }
  // auto-scroll the bar near its edges
  if (track.contains(e.target)) {
    const tr = track.getBoundingClientRect();
    if (isVerticalBar()) {
      if (e.clientY < tr.top + 40) track.scrollTop -= 12;
      else if (e.clientY > tr.bottom - 40) track.scrollTop += 12;
    } else {
      if (e.clientX < tr.left + 40) track.scrollLeft -= 12;
      else if (e.clientX > tr.right - 40) track.scrollLeft += 12;
    }
  }
});
dock.addEventListener('drop', (e) => {
  if (!dragId) return;
  e.preventDefault();
  const t = dock.querySelector('.drop-before,.drop-after');
  if (t) {
    const apps = profile().apps;
    const from = apps.findIndex((a) => a.id === dragId);
    const [moved] = apps.splice(from, 1);
    let to = apps.findIndex((a) => a.id === t.dataset.id);
    if (t.classList.contains('drop-after')) to++;
    apps.splice(to, 0, moved);
    save();
    renderDock();
  }
});
dock.addEventListener('dragend', () => {
  dragId = null;
  dock.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging'));
  clearDropMarks();
});

/* ============================ context menu ============================ */

const menu = $('#menu');
let menuApp = null;
dock.addEventListener('contextmenu', (e) => {
  const t = e.target.closest('.tile[data-id]');
  if (!t) return;
  e.preventDefault();
  menuApp = findApp(t.dataset.id);
  const apps = barApps();
  const idx = apps.indexOf(menuApp);
  menu.querySelector('[data-act="left"]').disabled = idx === 0;
  menu.querySelector('[data-act="right"]').disabled = idx === apps.length - 1;
  menu.hidden = false;
  const { innerWidth: W, innerHeight: H } = window;
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = Math.min(e.clientX, W - mw - 8) + 'px';
  menu.style.top = Math.max(8, Math.min(e.clientY - mh, H - mh - 8)) + 'px';
  menu.querySelector('button:not(:disabled)').focus();
  hideTip();
});
const closeMenu = () => { menu.hidden = true; };
document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) closeMenu(); });
window.addEventListener('blur', closeMenu);
menu.addEventListener('click', async (e) => {
  const act = e.target.closest('button')?.dataset.act;
  if (!act || !menuApp) return;
  closeMenu();
  const apps = profile().apps;
  const i = apps.indexOf(menuApp);
  switch (act) {
    case 'open-new': window.open(menuApp.url, '_blank', 'noopener'); break;
    case 'edit': openEditor(menuApp); break;
    case 'refetch':
      if (menuApp.icon?.source === 'custom') menuApp.icon = null;
      delete menuApp.bfMissAt;
      queueIcon(menuApp);
      break;
    case 'left': case 'right': {
      // Swap with the neighbour on the bar (skipping apps tucked in folders).
      const shown = barApps();
      const k = shown.indexOf(menuApp) + (act === 'left' ? -1 : 1);
      const j = apps.indexOf(shown[k]);
      if (j < 0) break;
      [apps[i], apps[j]] = [apps[j], apps[i]];
      save(); await renderDock();
      dock.querySelector(`.tile[data-id="${menuApp.id}"]`)?.focus();
      break;
    }
    case 'remove': removeApp(menuApp); break;
  }
});

async function removeApp(app) {
  const p = profile();
  p.apps = p.apps.filter((a) => a !== app);
  iconCache.delete(app.id);
  await store.remove('icon:' + app.id);
  save();
  renderDock();
}

/* ============================ add / edit dialog ============================ */

const dlg = $('#appDialog');
const f = {
  title: $('#appTitle'), url: $('#appUrl'), name: $('#appName'),
  prevIcon: $('#previewIcon'), prevName: $('#previewName'), prevSrc: $('#previewSrc'),
  err: $('#appError'), save: $('#appSave'), remove: $('#appRemove'),
  iconUrl: $('#iconUrl'), iconFile: $('#iconFile'), opts: $('.icon-opts'),
};
let draft = null;   // { app (existing or null), url, name, nameTouched, icon:{kind,url|dataUrl,source} }
let lookupSeq = 0;

function setPreview() {
  const img = draft.icon
    ? (draft.icon.kind === 'remote' ? draft.icon.url : draft.icon.dataUrl)
    : null;
  const spin = f.prevIcon.querySelector('.spinner');
  f.prevIcon.querySelectorAll('img').forEach((x) => x.remove());
  if (img) {
    const el = document.createElement('img');
    el.referrerPolicy = 'strict-origin-when-cross-origin';
    el.src = img;
    el.alt = '';
    f.prevIcon.prepend(el);
  }
  spin.hidden = !draft.busy;
  f.prevName.textContent = draft.name || (draft.url ? prettyName(draft.url) : 'New app');
  f.prevSrc.textContent = draft.busy ? 'Finding the best icon…'
    : draft.icon ? `Icon: ${SOURCE_LABEL[draft.icon.source] || draft.icon.source}`
      : 'Paste a link to find its icon';
  f.save.disabled = !!draft.busy || !f.url.value.trim();
}

function showError(msg) {
  f.err.textContent = msg || '';
  f.err.hidden = !msg;
}

function openEditor(app = null) {
  draft = {
    app,
    url: app?.url || '',
    name: app?.name || '',
    nameTouched: !!app,
    icon: app ? (app.icon?.kind === 'remote' ? { ...app.icon } : app.icon ? { ...app.icon, dataUrl: iconCache.get(app.id) } : null) : null,
    busy: false,
  };
  f.title.textContent = app ? 'Edit app' : 'Add an app';
  f.save.textContent = app ? 'Save' : 'Add';
  f.remove.hidden = !app;
  f.url.value = draft.url;
  f.name.value = draft.name;
  f.iconUrl.value = '';
  f.opts.open = false;
  showError('');
  setPreview();
  dlg.showModal();
  (app ? f.name : f.url).focus();
}

async function lookup() {
  let url;
  try { url = normalizeUrl(f.url.value); } catch (e) { if (f.url.value.trim()) showError(e.message); return; }
  showError('');
  if (url === draft.url && draft.icon) return;
  draft.url = url;
  const seq = ++lookupSeq;
  draft.busy = true;
  draft.icon = null;
  if (!draft.nameTouched) { draft.name = prettyName(url); f.name.value = draft.name; }
  setPreview();
  const page = await scanPage(url);
  if (seq !== lookupSeq) return;
  if (!draft.nameTouched && page.name) { draft.name = page.name; f.name.value = page.name; }
  const res = await resolveIcon(url, { brandfetchId: state.settings.brandfetchId, page, name: draft.name });
  if (seq !== lookupSeq) return;
  draft.icon = res;
  draft.busy = false;
  setPreview();
}

let urlTimer;
f.url.addEventListener('input', () => {
  f.save.disabled = !!draft.busy || !f.url.value.trim();
  clearTimeout(urlTimer);
  urlTimer = setTimeout(lookup, 650);
});
f.url.addEventListener('blur', () => { clearTimeout(urlTimer); lookup(); });
f.url.addEventListener('paste', () => { clearTimeout(urlTimer); setTimeout(lookup, 0); });
f.name.addEventListener('input', () => { draft.nameTouched = true; draft.name = f.name.value.trim(); setPreview(); });

async function withBusy(fn) {
  draft.busy = true; setPreview(); showError('');
  const seq = ++lookupSeq;
  try {
    const res = await fn();
    if (seq === lookupSeq) draft.icon = res;
  } catch (e) {
    showError(e.message || 'That image could not be loaded');
  } finally {
    if (seq === lookupSeq) { draft.busy = false; setPreview(); }
  }
}
$('#iconUrlBtn').addEventListener('click', () => withBusy(() => iconFromImageUrl(f.iconUrl.value)));
f.iconUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#iconUrlBtn').click(); } });
f.iconFile.addEventListener('change', () => { const file = f.iconFile.files[0]; f.iconFile.value = ''; withBusy(() => iconFromFile(file)); });
$('#iconAutoBtn').addEventListener('click', () => {
  let url;
  try { url = normalizeUrl(f.url.value); } catch (e) { showError(e.message); return; }
  draft.url = url;
  withBusy(() => resolveIcon(url, { brandfetchId: state.settings.brandfetchId, name: draft.name }));
});

$('#appCancel').addEventListener('click', () => { lookupSeq++; dlg.close(); });
f.remove.addEventListener('click', () => { if (draft.app) removeApp(draft.app); dlg.close(); });

$('#appForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  let url;
  try { url = normalizeUrl(f.url.value); } catch (err) { showError(err.message); return; }
  if (draft.busy) return;
  const name = (f.name.value.trim() || draft.name || prettyName(url)).slice(0, 28);
  const app = draft.app || { id: uid() };
  app.name = name;
  app.url = url;
  if (draft.icon && (draft.icon.kind === 'remote' || draft.icon.dataUrl)) {
    await applyIcon(app, draft.icon);
  } else {
    app.icon = null; // found in the background after saving
  }
  if (!draft.app) profile().apps.push(app);
  save();
  dlg.close();
  await renderDock();
  const tile = track.querySelector(`[data-id="${app.id}"]`);
  tile?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
});
/* ============================ + menu (apps / widgets) ============================ */

// Popular picks. Chill leans to watching and social, Work to tools.
const POPULAR = {
  chill: [
    ['YouTube', 'https://www.youtube.com/'], ['Netflix', 'https://www.netflix.com/'], ['Prime Video', 'https://www.primevideo.com/'],
    ['Spotify', 'https://open.spotify.com/'], ['Instagram', 'https://www.instagram.com/'], ['WhatsApp', 'https://web.whatsapp.com/'],
    ['YouTube Music', 'https://music.youtube.com/'], ['X', 'https://x.com/'], ['Reddit', 'https://www.reddit.com/'],
    ['Twitch', 'https://www.twitch.tv/'], ['Disney+', 'https://www.disneyplus.com/'], ['JioHotstar', 'https://www.hotstar.com/'],
    ['Crunchyroll', 'https://www.crunchyroll.com/'], ['Apple TV', 'https://tv.apple.com/'], ['Pinterest', 'https://www.pinterest.com/'],
  ],
  work: [
    ['Gmail', 'https://mail.google.com/'], ['Calendar', 'https://calendar.google.com/'], ['Drive', 'https://drive.google.com/'],
    ['Docs', 'https://docs.google.com/'], ['Sheets', 'https://sheets.google.com/'], ['Notion', 'https://www.notion.so/'],
    ['Slack', 'https://app.slack.com/'], ['GitHub', 'https://github.com/'], ['Figma', 'https://www.figma.com/'],
    ['Claude', 'https://claude.ai/'], ['ChatGPT', 'https://chatgpt.com/'], ['LinkedIn', 'https://www.linkedin.com/'],
    ['Outlook', 'https://outlook.office.com/'], ['Teams', 'https://teams.microsoft.com/'], ['Zoom', 'https://app.zoom.us/'],
    ['Canva', 'https://www.canva.com/'], ['Trello', 'https://trello.com/'],
    ['Google Meet', 'https://meet.google.com/'], ['Gemini', 'https://gemini.google.com/'], ['Perplexity', 'https://www.perplexity.ai/'],
    ['Jira', 'https://www.atlassian.com/software/jira'], ['Asana', 'https://app.asana.com/'], ['Linear', 'https://linear.app/'],
    ['Miro', 'https://miro.com/'], ['Dropbox', 'https://www.dropbox.com/'], ['Airtable', 'https://airtable.com/'],
    ['ClickUp', 'https://app.clickup.com/'], ['Google Keep', 'https://keep.google.com/'], ['Microsoft 365', 'https://www.office.com/'],
    ['Stack Overflow', 'https://stackoverflow.com/'], ['Discord', 'https://discord.com/app'], ['Todoist', 'https://app.todoist.com/'],
  ],
};
const addSheet = $('#addSheet');
let popSet = 'chill';
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

function openAddSheet(tab = 'apps') {
  setDrawer(false);
  closeSettings();
  showAddTab(tab);
  renderPopular();
  renderWidgetCards();
  addSheet.showModal();
}
function showAddTab(tab) {
  addSheet.querySelectorAll('#addTabs button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.tab === tab)));
  addSheet.querySelectorAll('.as-pane').forEach((p) => {
    const was = p.hidden;
    p.hidden = p.dataset.pane !== tab;
    if (was && !p.hidden && !reducedMotion()) p.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  });
}
addSheet.querySelectorAll('#addTabs button').forEach((b) => b.addEventListener('click', () => showAddTab(b.dataset.tab)));
$('#addClose').addEventListener('click', () => addSheet.close());
addSheet.addEventListener('click', (e) => { if (e.target === addSheet) addSheet.close(); }); // click on the backdrop
addSheet.addEventListener('close', () => { quick.seq++; resetQuick(); });

/* ---------- popular-pick icons: found like bar icons, cached briefly ---------- */
// Kept for two weeks then dropped; an icon moves to the app itself once it's added.
const POP_KEY = 'popicons';
const POP_TTL = 1000 * 60 * 60 * 24 * 14;
let popIcons = null;
let popSaveTimer;
const popQueue = [];
let popRunning = 0;
async function loadPopIcons() {
  if (popIcons) return popIcons;
  const all = (await store.get(POP_KEY))[POP_KEY] || {};
  popIcons = {};
  for (const [host, v] of Object.entries(all)) if (Date.now() - v.at < POP_TTL) popIcons[host] = v;
  if (Object.keys(popIcons).length !== Object.keys(all).length) savePopIcons();
  return popIcons;
}
function savePopIcons() {
  clearTimeout(popSaveTimer);
  popSaveTimer = setTimeout(() => store.set({ [POP_KEY]: popIcons }), 400);
}
const popSrc = (icon) => (icon.kind === 'remote' ? icon.url : icon.dataUrl);
// A saved pick is reusable once it has a plain icon (nothing drawn behind it).
const popFresh = (v) => v && Date.now() - v.at < POP_TTL && (v.icon?.kind === 'remote' || !!v.bare);
const popPending = new Set();
function queuePopIcon(name, url, host) {
  if (popPending.has(host)) return;
  popPending.add(host);
  popQueue.push([name, url, host]);
  pumpPop();
}
function pumpPop() {
  while (popRunning < 3 && popQueue.length) {
    const [name, url, host] = popQueue.shift();
    if (popFresh(popIcons[host])) { popPending.delete(host); continue; }
    popRunning++;
    resolveIcon(url, { brandfetchId: state.settings.brandfetchId, name, withBare: true })
      .then((res) => {
        if (res.source === 'letter') return;
        const { bare, ...icon } = res;
        popIcons[host] = { at: Date.now(), icon, bare: bare || '' };
        savePopIcons();
        const img = $('#popGrid').querySelector(`[data-host="${host}"] img`);
        if (img) { img.src = bare || popSrc(icon); img.parentElement.classList.add('full'); }
      })
      .catch(() => {})
      .finally(() => { popRunning--; popPending.delete(host); pumpPop(); });
  }
}

/* ---------- add a link, right in the sheet ---------- */
const quick = { seq: 0, url: '', icon: null, custom: false, busy: false, nameTouched: false };
const qUrl = $('#asUrl'), qName = $('#asName'), qBtn = $('#asAddBtn'), qIcon = $('#asAddIcon'), qNote = $('#asAddNote');
const ICON_SVG = qIcon.innerHTML;
function drawQuick(note) {
  qIcon.innerHTML = quick.busy && !quick.custom ? '<span class="spinner"></span>' : quick.icon ? '' : ICON_SVG;
  if (quick.icon && !(quick.busy && !quick.custom)) {
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'strict-origin-when-cross-origin';
    img.src = popSrc(quick.icon);
    qIcon.append(img);
  }
  qIcon.classList.toggle('full', !!quick.icon);
  qBtn.disabled = quick.busy || !qUrl.value.trim();
  const text = note || (quick.busy && !quick.custom ? 'Finding an icon…' : '');
  qNote.textContent = text;
  qNote.classList.toggle('error', !!note);
}
function resetQuick() {
  Object.assign(quick, { url: '', icon: null, custom: false, busy: false, nameTouched: false });
  qUrl.value = qName.value = '';
  $('#asIconUrl').value = '';
  closeIconMenu();
  drawQuick();
}
async function withQuick(fn) {
  const seq = ++quick.seq;
  quick.busy = true;
  drawQuick();
  let err = '';
  try {
    const icon = await fn();
    if (seq === quick.seq) { quick.icon = icon; quick.custom = true; }
  } catch (e) {
    err = e.message || 'That image could not be loaded';
  } finally {
    if (seq === quick.seq) { quick.busy = false; drawQuick(err); }
  }
}
async function quickLookup() {
  let url;
  try { url = normalizeUrl(qUrl.value); } catch (e) { if (qUrl.value.trim()) drawQuick(e.message); return; }
  if (url === quick.url && (quick.icon || quick.busy)) return;
  const seq = ++quick.seq;
  quick.url = url;
  quick.busy = !quick.custom;
  if (!quick.custom) quick.icon = null;
  if (!quick.nameTouched) qName.value = prettyName(url);
  drawQuick();
  const page = await scanPage(url);
  if (seq !== quick.seq) return;
  if (!quick.nameTouched && page.name) qName.value = page.name.slice(0, 28);
  const icon = quick.custom ? null : await resolveIcon(url, { brandfetchId: state.settings.brandfetchId, page, name: qName.value });
  if (seq !== quick.seq) return;
  if (!quick.custom && icon) quick.icon = icon;
  quick.busy = false;
  drawQuick();
}
let quickTimer;
qUrl.addEventListener('input', () => {
  qBtn.disabled = quick.busy || !qUrl.value.trim();
  clearTimeout(quickTimer);
  quickTimer = setTimeout(quickLookup, 650);
});
qUrl.addEventListener('paste', () => { clearTimeout(quickTimer); setTimeout(quickLookup, 0); });
qUrl.addEventListener('blur', () => { clearTimeout(quickTimer); quickLookup(); });
qName.addEventListener('input', () => { quick.nameTouched = true; });
const iconMenu = $('#asIconMenu');
function closeIconMenu() {
  iconMenu.hidden = true;
  $('#asIconUrlRow').hidden = true;
  qIcon.setAttribute('aria-expanded', 'false');
}
function openIconMenu() {
  iconMenu.hidden = false;
  qIcon.setAttribute('aria-expanded', 'true');
  // The sheet clips anything past its edge, and the button sits at the bottom, so the menu opens upward.
  const d = addSheet.getBoundingClientRect();
  const b = qIcon.getBoundingClientRect();
  const mw = iconMenu.offsetWidth, mh = iconMenu.offsetHeight;
  iconMenu.style.left = Math.max(8, Math.min(b.left - d.left, d.width - mw - 8)) + 'px';
  const above = b.top - d.top - 6 - mh;
  iconMenu.style.top = (above >= 8 ? above : b.bottom - d.top + 6) + 'px';
}
qIcon.addEventListener('click', () => (iconMenu.hidden ? openIconMenu() : closeIconMenu()));
document.addEventListener('pointerdown', (e) => {
  if (!iconMenu.hidden && !iconMenu.contains(e.target) && !qIcon.contains(e.target)) closeIconMenu();
});
addSheet.addEventListener('cancel', (e) => { if (!iconMenu.hidden) { e.preventDefault(); closeIconMenu(); } });
$('#asIconFileBtn').addEventListener('click', () => { closeIconMenu(); $('#asIconFile').click(); });
$('#asIconFile').addEventListener('change', () => {
  const file = $('#asIconFile').files[0];
  $('#asIconFile').value = '';
  if (file) withQuick(() => iconFromFile(file));
});
$('#asIconLink').addEventListener('click', () => {
  $('#asIconUrlRow').hidden = false;
  openIconMenu();
  $('#asIconUrl').focus();
});
$('#asIconUrlBtn').addEventListener('click', () => {
  closeIconMenu();
  withQuick(() => iconFromImageUrl($('#asIconUrl').value));
});
$('#asIconUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#asIconUrlBtn').click(); } });
$('#asAdd').addEventListener('submit', async (e) => {
  e.preventDefault();
  let url;
  try { url = normalizeUrl(qUrl.value); } catch (err) { drawQuick(err.message); return; }
  if (quick.busy) return;
  const app = { id: uid(), name: (qName.value.trim() || prettyName(url)).slice(0, 28), url, icon: null };
  if (quick.icon && (quick.custom || quick.url === url)) await applyIcon(app, quick.icon);
  profile().apps.push(app);
  save();
  resetQuick();
  drawQuick(`${app.name} added`);
  qNote.classList.remove('error');
  renderPopular();
  await renderDock();
});

async function renderPopular({ fan = false } = {}) {
  const sets = $('#popSets');
  sets.innerHTML = '';
  for (const [id, label] of [['chill', 'Entertainment'], ['work', 'Productivity']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('aria-checked', String(popSet === id));
    b.addEventListener('click', () => { if (popSet === id) return; popSet = id; renderPopular({ fan: true }); });
    sets.append(b);
  }
  $('#popTitle').textContent = 'Popular apps';
  const have = new Map(profile().apps.map((a) => [hostOf(a.url), a]));
  const cache = await loadPopIcons();
  const grid = $('#popGrid');
  grid.innerHTML = '';
  grid.append(notesPopItem());
  for (const [name, url] of POPULAR[popSet]) {
    const host = hostOf(url);
    const mine = have.get(host);
    const saved = cache[host];
    const hit = saved?.bare ? { kind: 'data', dataUrl: saved.bare }
      : mine?.icon ? { kind: 'remote', url: iconSrc(mine) } : saved?.icon;
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.host = host;
    b.className = 'pop-item' + (have.has(host) ? ' added' : '');
    b.title = have.has(host) ? `Remove ${name} from your bar` : `Add ${name}`;
    b.setAttribute('aria-pressed', String(have.has(host)));
    b.innerHTML = `<span class="pop-icon${hit ? ' full' : ''}"><img alt=""></span><span class="pop-name"></span><span class="pop-tick" aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12"><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>`;
    b.querySelector('.pop-name').textContent = name;
    const img = b.querySelector('img');
    img.referrerPolicy = 'strict-origin-when-cross-origin';
    img.src = hit ? popSrc(hit) : `https://www.google.com/s2/favicons?domain=${host}&sz=64`;
    img.onerror = () => { img.onerror = null; img.parentElement.classList.add('full'); img.src = letterTile(name); };
    if (!popFresh(saved)) queuePopIcon(name, url, host);
    b.addEventListener('click', async () => {
      if (b.classList.contains('added')) {
        // Ticked: untick to take it off the bar.
        const p = profile();
        p.apps = p.apps.filter((a) => hostOf(a.url) !== host);
        popAnim(b, false);
        b.classList.remove('added');
        b.title = `Add ${name}`;
        b.setAttribute('aria-pressed', 'false');
        save();
        await renderDock();
        return;
      }
      const app = { id: uid(), name, url, icon: null };
      const cached = popIcons[host]?.icon;
      if (cached) await applyIcon(app, cached);
      profile().apps.push(app);
      popAnim(b, true);
      b.classList.add('added');
      b.title = `Remove ${name} from your bar`;
      b.setAttribute('aria-pressed', 'true');
      save();
      await renderDock();          // without a cached icon it's looked up in the background
    });
    grid.append(b);
  }
  // Switching between Chill and Work picks: the new ones fan in.
  if (fan && !reducedMotion()) [...grid.children].forEach((el, i) => el.animate(
    [{ opacity: 0, transform: 'translateY(10px) scale(.94)' }, { opacity: 1, transform: 'none' }],
    { duration: 380, delay: Math.min(i, 18) * 18, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }));
}

// Adding pops the icon up; removing gives it a little squash.
function popAnim(b, added) {
  if (reducedMotion()) return;
  const icon = b.querySelector('.pop-icon');
  icon.animate(added
    ? [{ transform: 'scale(1)' }, { transform: 'scale(.82)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }]
    : [{ transform: 'scale(1)' }, { transform: 'scale(.86)' }, { transform: 'scale(1)' }],
  { duration: added ? 420 : 300, easing: 'cubic-bezier(.3,1.4,.5,1)' });
}

// "Notes" in the add sheet: ticked when it's on the bar; tap to add it back or take it off.
function notesPopItem() {
  const b = document.createElement('button');
  b.type = 'button';
  const sync = () => {
    const on = profile().apps.some((a) => a.builtin === 'notes');
    b.className = 'pop-item builtin' + (on ? ' added' : '');
    b.title = on ? 'Remove Notes from your bar' : 'Add Notes';
    b.setAttribute('aria-pressed', String(on));
  };
  b.innerHTML = `<span class="pop-icon full"><img alt="" src="${NOTES_ICON}"></span><span class="pop-name">Notes</span><span class="pop-tick" aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12"><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>`;
  b.addEventListener('click', async () => {
    const apps = profile().apps;
    const i = apps.findIndex((a) => a.builtin === 'notes');
    if (i >= 0) apps.splice(i, 1); else apps.push(notesApp());
    popAnim(b, i < 0);
    sync();
    save();
    await renderDock();
  });
  sync();
  return b;
}

function renderWidgetCards() {
  const box = $('#widgetCards');
  box.innerHTML = '';
  for (const [type, t] of Object.entries(WIDGET_TYPES)) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'widget-card';
    card.innerHTML = '<span class="wc-name"></span><span class="wc-desc"></span>';
    card.querySelector('.wc-name').textContent = t.name;
    card.querySelector('.wc-desc').textContent = t.description;
    card.addEventListener('click', async () => {
      if (!reducedMotion()) await card.animate([{ transform: 'scale(1)' }, { transform: 'scale(.95)' }, { transform: 'scale(1.02)' }], { duration: 220, easing: 'cubic-bezier(.3,1.4,.5,1)' }).finished.catch(() => {});
      addSheet.close();
      if (state.settings.widgetsShown === false) { state.settings.widgetsShown = true; applyWidgetsShown(); }
      widgets.add(type);
    });
    box.append(card);
  }
}

$('#addBtn').addEventListener('click', () => openAddSheet());

/* ============================ settings ============================ */

const sdlg = $('#settingsDialog');
const ICON = {
  widgets: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/></svg>',
  wallpaper: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18l6-8 4 5 2.5-3L21 18z"/><circle cx="16.5" cy="7" r="1.6"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l4.5 4.5"/></svg>',
  bar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><rect x="3" y="14" width="18" height="6" rx="2.5"/><rect x="5" y="4" width="5" height="5" rx="1.5"/><rect x="14" y="4" width="5" height="5" rx="1.5"/></svg>',
  weather: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="8.5" cy="8" r="3"/><path d="M8.5 2.5v1M3 8h1M4.6 4.1l.7.7"/><path d="M8 19h9.5a3.5 3.5 0 0 0 .3-7 5 5 0 0 0-9.6 1.2A2.9 2.9 0 0 0 8 19z"/></svg>',
  about: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/></svg>',
  data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6"/></svg>',
};
const pct = (v) => `${v}%`;
const typeSlider = (key, label, min, max, step, format) => ({
  type: 'slider', key, label, min, max, step, format, onChange: () => applyTypeStyle(),
});

function renderClockStyles(el) {
  const mini = !!state.settings.clockMini;
  const cur = state.settings.clockStyle || 'condensed';
  el.classList.add('clock-styles-wrap');
  el.innerHTML = '<div class="s-label"><div class="s-title">Clock style</div><div class="s-hint">Choose from 4 clock faces</div></div><div class="clock-styles" role="radiogroup" aria-label="Clock style"></div>';
  const grid = el.querySelector('.clock-styles');
  for (const [id, cs] of Object.entries(CLOCK_STYLES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'clock-style-card';
    b.dataset.style = id;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(cur === id));
    b.disabled = mini;
    b.classList.toggle('off', mini);
    b.innerHTML = `<b style="font-family:${cs.font};font-weight:${cs.weight};letter-spacing:${cs.tracking}">10:09</b><span>${cs.name}</span>`;
    b.addEventListener('click', () => {
      state.settings.clockStyle = id;
      state.settings.clockWeight = cs.weight;
      applyTypeStyle();
      save();
      settingsUI.refresh();
    });
    grid.append(b);
  }
}

// ---- The settings, by section. Add new settings here. ----
const SETTINGS = [
  {
    id: 'wallpaper',
    title: 'Wallpaper',
    icon: ICON.wallpaper,
    summary: () => `${currentWallRec?.name || BUILTINS[profile().wallpaper]?.name || 'Mountains'}${currentWallRec?.kind === 'video' ? ' · Live' : ''}${state.settings.wallBlur ? ' · blurred' : ''}`,
    items: [
      {
        type: 'custom',
        render: (el) => { el.innerHTML = '<div class="s-hint wall-for" id="wallFor"></div><div class="wall-grid" id="wallGrid"></div>'; },
        refresh: () => { $('#wallFor').textContent = 'Photos, built-in scenes, or live videos'; renderWallGrid(); },
      },
      {
        type: 'custom',
        render: (el) => {
          el.innerHTML = `<details class="engine-dd">
            <summary><span class="s-title">3D Wallpaper Engine</span><span class="engine-state" id="engineState"></span>
              <svg class="chev" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M9 6l6 6-6 6"/></svg></summary>
            <div class="engine-body">
              <p class="engine-desc" id="engineSub"></p>
              <div class="engine-progress" id="engineProg" hidden><span></span></div>
              <div class="engine-btns" id="engineActions"></div>
            </div></details>`;
        },
        refresh: () => renderEngineRow(),
      },
      { type: 'slider', key: 'wallBlur', label: 'Wallpaper blur', advanced: true, min: 0, max: 20, step: 1, format: (v) => (+v ? String(v) : 'Off'), onChange: () => applyTypeStyle() },
    ],
  },
  {
    id: 'clock',
    title: 'Clock',
    icon: ICON.clock,
    summary: () => (state.settings.clockMini ? 'Small, in the top bar' : `${(CLOCK_STYLES[state.settings.clockStyle] || CLOCK_STYLES.condensed).name} · ${state.settings.clockScale}% size`) + ` · ${state.settings.clock24 ? '24' : '12'}-hour`,
    items: [
      { type: 'custom', render: renderClockStyles, refresh: renderClockStyles, off: () => !!state.settings.clockMini },
      {
        type: 'slider', label: 'Position', hint: 'Saved with this wallpaper, along with the rest of the clock', min: 2, max: 40, step: 0.5, format: pct,
        get: currentClockTop, set: setClockTop, off: () => !!state.settings.clockMini,
      },
      { ...typeSlider('clockScale', 'Size', 40, 150, 1, pct), off: () => !!state.settings.clockMini },
      { ...typeSlider('clockWeight', 'Weight', 200, 700, 1), advanced: true, off: () => !!state.settings.clockMini },
      {
        type: 'slider', label: 'Fade', hint: 'Fades out toward the bottom, into the scene', advanced: true, min: 0, max: 100, step: 5, format: (v) => (+v ? v + '%' : 'Off'),
        get: () => state.settings.clockFade ?? 0, set: (v) => { state.settings.clockFade = +v; applyClockColor(); save(); },
        off: () => !!state.settings.clockMini,
      },
      { type: 'custom', advanced: true, render: renderClockColors, refresh: (el) => { if (!el.contains(document.activeElement)) renderClockColors(el); } },
      {
        type: 'toggle', key: 'clock24', label: '24-hour time',
        hint: () => (state.settings.clock24 ? 'Like 15:45, here and in widgets and weather' : 'Off: 12-hour, like 3:45 pm, everywhere'),
        onChange: (v) => { setClock24(v); lastMinute = ''; widgets.reset(); },
      },
      {
        type: 'toggle', label: 'Show date', advanced: true, hint: 'The day and date above the time',
        get: () => state.settings.showDate !== false, set: (v) => { state.settings.showDate = v; save(); }, onChange: () => applyTypeStyle(),
      },
      {
        type: 'toggle', key: 'clockMini', label: 'Small, in the top bar', advanced: true,
        hint: 'Compact clock at the top of the screen',
        onChange: () => { applyTypeStyle(); settingsUI.refresh(); },
      },
      { type: 'buttons', buttons: [{ label: 'Reset clock', onClick: resetClock }] },
    ],
  },
  {
    id: 'search',
    title: 'Search',
    icon: ICON.search,
    summary: () => (!searchShown() ? 'Off' : `${(ENGINES.find((e) => e.id === state.settings.searchEngine) || ENGINES[0]).name}${state.settings.searchApps === false ? '' : ' · finds your apps too'}`),
    items: [
      {
        type: 'toggle', label: 'Show search bar',
        get: () => searchShown(), set: (v) => { profile().showSearch = v; save(); },
        onChange: () => applySearchOn(),
      },
      {
        type: 'custom', when: () => searchShown(),
        render: (el) => { el.innerHTML = '<div class="s-label"><div class="s-title">Search with</div><div class="s-hint">You can also pick it in the search bar</div></div><select class="s-select" id="engineSelect"></select>'; el.querySelector('select').addEventListener('change', (e) => { state.settings.searchEngine = e.target.value; save(); searchUI.refresh(); settingsUI.refresh(); }); },
        refresh: () => {
          const sel = $('#engineSelect');
          if (!sel.options.length) for (const e of ENGINES) sel.add(new Option(e.name, e.id));
          sel.value = state.settings.searchEngine || 'google';
        },
      },
      {
        type: 'toggle', label: 'Remember last service', advanced: true, when: () => searchShown(),
        hint: () => (state.settings.searchRemember === false ? 'Each new tab starts with the service above' : 'The one you pick in the search bar becomes the default'),
        get: () => state.settings.searchRemember !== false, set: (v) => { state.settings.searchRemember = v; save(); },
      },
      {
        type: 'toggle', label: 'Find my apps', advanced: true, when: () => searchShown(),
        hint: 'Show your apps that match as you type',
        get: () => state.settings.searchApps !== false, set: (v) => { state.settings.searchApps = v; save(); }, onChange: () => searchUI.refresh(),
      },
      {
        type: 'segment', label: 'Open in', advanced: true, when: () => searchShown(),
        options: [{ value: false, label: 'Same tab' }, { value: true, label: 'New tab' }],
        get: () => !!state.settings.searchNewTab, set: (v) => { state.settings.searchNewTab = v; save(); },
      },
      {
        type: 'toggle', label: 'Start typing anywhere', advanced: true, when: () => searchShown(),
        hint: 'Typing on the page jumps into search. / always works',
        get: () => state.settings.searchAnywhere !== false, set: (v) => { state.settings.searchAnywhere = v; save(); },
      },
      {
        type: 'toggle', label: 'Keyboard hints', advanced: true, when: () => searchShown(),
        hint: 'The Enter / Shift + Enter line under the search bar',
        get: () => state.settings.searchHints !== false, set: (v) => { state.settings.searchHints = v; save(); }, onChange: () => searchUI.refresh(),
      },
    ],
  },
  {
    id: 'appbar',
    title: 'App bar',
    icon: ICON.bar,
    summary: () => {
      const pos = ({ left: 'Left', right: 'Right', bottom: 'Bottom' })[state.settings.barPosition || 'left'];
      const shp = state.settings.iconShape === 'circle' ? 'Circle' : 'Square';
      return `${pos} · ${shp} · ${state.settings.barScale}% size`;
    },
    items: [
      {
        type: 'segment', key: 'barPosition', label: 'Position',
        hint: 'Dock the app bar on the left, right, or bottom',
        options: [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }, { value: 'bottom', label: 'Bottom' }],
        onChange: () => { applyBarStyle(); renderDock(); },
      },
      {
        type: 'segment', key: 'iconShape', label: 'Icon shape',
        hint: 'Rounded squares or circles',
        options: [{ value: 'square', label: 'Square' }, { value: 'circle', label: 'Circle' }],
        onChange: () => applyBarStyle(),
      },
      {
        type: 'segment', key: 'barStyle', label: 'Style',
        hint: () => (state.settings.barStyle === 'drawer' ? 'First apps in the bar, the arrow opens the rest' : 'Scrolls when apps don’t fit'),
        options: [{ value: 'bar', label: 'Bar' }, { value: 'drawer', label: 'Drawer' }],
        onChange: () => renderDock(),
      },
      { type: 'slider', key: 'barScale', label: 'Bar size', min: 70, max: 150, step: 1, format: pct, onChange: () => applyTypeStyle() },
      { type: 'slider', key: 'barCount', label: 'Icons shown', min: 3, max: 16, step: 1, advanced: true, onChange: () => renderDock() },
      {
        type: 'toggle', key: 'appsNewTab', label: 'Open apps in a new tab', advanced: true,
        hint: 'Keeps this page open behind them', onChange: () => renderDock(),
      },
      {
        type: 'text', key: 'brandfetchId', label: 'Brandfetch client ID', advanced: true,
        placeholder: 'Optional',
        hint: 'Extra icon source. Free ID at developers.brandfetch.com',
        onChange: () => {
          for (const p of state.profiles) for (const a of p.apps) { delete a.bfTriedAt; delete a.bfMissAt; }
          renderDock();
        },
      },
      {
        type: 'buttons', label: 'App icons', hint: 'Look up every icon again', advanced: true,
        buttons: [{
          label: 'Refresh icons',
          onClick: (btn) => {
            for (const a of profile().apps) { if (a.icon?.source === 'custom') continue; delete a.bfMissAt; queueIcon(a); }
            btn.textContent = 'Refreshing…';
            setTimeout(() => { btn.textContent = 'Refresh icons'; }, 1500);
          },
        }],
      },
    ],
  },
  {
    id: 'widgets',
    title: 'Widgets',
    icon: ICON.widgets,
    summary: () => {
      const sp = (profile().widgets || []).some((w) => w.type === 'spotify');
      return `${sp ? 'Spotify on · ' : ''}${state.settings.widgetsFree ? 'Move freely' : 'Snap to grid'}`;
    },
    items: [
      {
        type: 'toggle', label: 'Spotify mini player',
        hint: 'Detects your open Spotify browser tab and shows playback controls',
        get: () => (profile().widgets || []).some((w) => w.type === 'spotify'),
        set: (on) => {
          const list = (profile().widgets = profile().widgets || []);
          if (on) {
            if (!list.some((w) => w.type === 'spotify')) {
              if (state.settings.widgetsShown === false) { state.settings.widgetsShown = true; applyWidgetsShown(); }
              widgets.add('spotify');
            }
          } else {
            profile().widgets = list.filter((w) => w.type !== 'spotify');
            save();
            widgets.reset();
          }
        },
      },
      {
        type: 'toggle', key: 'widgetsFree', label: 'Move widgets freely', advanced: true,
        hint: () => (state.settings.widgetsFree ? 'Widgets stay exactly where you drop them' : 'Widgets snap to an invisible grid that shows while you move them'),
        onChange: () => widgets.render(),
      },
    ],
  },
  {
    id: 'weather',
    title: 'Weather',
    icon: ICON.weather,
    summary: () => (state.settings.weatherOn
      ? `${state.settings.weatherUnit === 'fahrenheit' ? '°F' : '°C'} · ${locName() || 'No location set'}`
      : 'Off'),
    items: [
      { type: 'toggle', key: 'weatherOn', label: 'Show weather', hint: () => (state.settings.weatherOn && !state.settings.weatherLoc ? 'Choose a location below to see it' : 'Next to the date'), onChange: () => { refreshWeather(true); settingsUI.refresh(); } },
      {
        type: 'segment', key: 'weatherUnit', label: 'Units',
        options: [{ value: 'celsius', label: '°C' }, { value: 'fahrenheit', label: '°F' }],
        onChange: () => refreshWeather(true),
      },
      { type: 'custom', render: renderLocationRow, refresh: refreshLocationRow },
    ],
  },
  {
    id: 'data',
    title: 'Backup',
    icon: ICON.data,
    advanced: true,
    summary: () => 'Save or restore your apps and settings',
    items: [
      {
        type: 'buttons', label: 'Backup file', hint: 'Apps, widgets and settings (not wallpapers)',
        buttons: [
          { label: 'Export', onClick: exportBackup },
          { label: 'Import', file: true, accept: 'application/json', onFile: importBackup },
        ],
      },
      {
        type: 'buttons', label: 'Start over', hint: 'Apps, widgets, notes, wallpapers and settings',
        buttons: [{ label: 'Reset everything', kind: 'danger-ghost', onClick: resetEverything }],
      },
    ],
  },
  {
    id: 'about',
    title: 'About',
    icon: ICON.about,
    summary: () => `GetTab ${appVersion || '1.0.0'} · Chatak Katkar`,
    items: [
      {
        type: 'buttons', label: 'Updates', hint: 'Created by Chatak Katkar · GitHub repositories',
        buttons: [
          { label: 'Check now', kind: 'primary', onClick: () => window.open(GITHUB_REPOS_URL, '_blank', 'noopener') },
        ],
      },
    ],
  },
];

let settingsUI = { refresh() {} };

function setClockTop(v) {
  applyClockTop(v);
  const p = profile();
  const id = wallKey(p);
  p.wallClocks = { ...p.wallClocks, [id]: { ...p.wallClocks?.[id], top: v } };
  save();
}

/** Settings → Clock → Reset: everything in the section back to how it starts.
    Position and fade go back to what the current wallpaper comes with. */
async function resetClock() {
  if (!(await uiConfirm({ title: 'Reset the clock?', message: 'Style, position, size, weight, fade, colour, 24-hour time, date and small clock go back to how they started.', confirmLabel: 'Reset' }))) return;
  const st = state.settings, p = profile();
  const id = wallKey(p);
  for (const k of ['clockStyle', 'clockScale', 'clockWeight', 'clockColor', 'clockCustom', 'clockMini', 'clock24']) st[k] = DEFAULT_SETTINGS[k];
  delete st.showDate;
  st.clockFade = BUILTINS[id]?.clockFade ?? currentWallRec?.clockFade ?? 0;
  if (p.wallClocks?.[id]) delete p.wallClocks[id].top;
  stashClock();
  setClock24(st.clock24); lastMinute = '';
  applyTypeStyle(); applyClockTop();
  save(); widgets.reset(); settingsUI.refresh();
}

async function exportBackup() {
  const all = await store.getAll();
  for (const k of Object.keys(all)) if (/^(pinterest|gitlab|jira|gacc|upd):/.test(k) || k === POP_KEY) delete all[k];
  for (const p of all.state?.profiles || []) {
    for (const w of p.widgets || []) if (w.type === 'agenda' && w.data?.url) { w.data = { ...w.data }; delete w.data.url; }
  }
  const blob = new Blob([JSON.stringify({ getTab: 1, ...all }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'gettab-backup.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function resetEverything() {
  if (!(await uiConfirm({
    title: 'Reset everything?',
    message: 'GetTab goes back to brand new. Apps, widgets, notes, wallpapers and settings are removed. This can’t be undone.',
    confirmLabel: 'Reset everything',
    danger: true,
  }))) return;
  clearTimeout(saveTimer);
  selfWrite = true;
  await store.clear();
  await clearWallpapers().catch(() => {});
  await removeEngine().catch(() => {});
  location.reload();
}
/**
 * What a backup may restore, checked before anything is saved. Only three things come in: the
 * main state (apps, modes, widgets, settings), notes, and app icons. Everything else in the file
 * (update records, sign-ins, caches) is ignored: those belong to this computer only, and a file
 * from someone else must never be able to set them (e.g. where Update now downloads from).
 * Throws when the file isn't a usable backup, so a broken file can't leave the new tab blank.
 */
function checkBackup(data) {
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!obj(data) || !obj(data.state)) throw new Error('not a backup');
  const st = data.state;
  if (!Array.isArray(st.profiles) || !st.profiles.length || st.profiles.length > 20) throw new Error('no profile');
  for (const p of st.profiles) {
    if (!obj(p) || typeof p.id !== 'string' || !p.id || p.id.length > 60) throw new Error('bad profile');
    if (p.apps != null && !Array.isArray(p.apps)) throw new Error('bad apps');
    if (p.widgets != null && !Array.isArray(p.widgets)) throw new Error('bad widgets');
    p.apps = (p.apps || []).filter((a) => obj(a) && typeof a.id === 'string' && typeof a.url === 'string');
    // Unknown widget types are skipped so the rest of the backup still imports.
    p.widgets = (p.widgets || []).filter((w) => obj(w) && typeof w.id === 'string' && typeof w.type === 'string' && isKnownWidget(w.type));
    if (typeof p.name !== 'string') p.name = p.id;
  }
  if (st.settings != null && !obj(st.settings)) throw new Error('bad settings');
  if (!st.profiles.some((p) => p.id === st.activeProfile)) st.activeProfile = st.profiles[0].id;
  const out = { state: st };
  if (obj(data.notes) && Array.isArray(data.notes.list)) {
    out.notes = { ...data.notes, list: data.notes.list.filter((n) => obj(n) && typeof n.id === 'string') };
  }
  for (const [k, v] of Object.entries(data)) {
    if (/^icon:[\w-]{1,60}$/.test(k) && typeof v === 'string' && v.startsWith('data:image/') && v.length < 3e6) out[k] = v;
  }
  return out;
}

async function importBackup(file) {
  let data;
  try {
    data = checkBackup(JSON.parse(await file.text()));
  } catch {
    uiAlert({ title: 'Can’t import this file', message: 'That file isn’t a backup from this new tab page, or it’s damaged. Choose a file made with Export.' });
    return;
  }
  await store.set(data);
  location.reload();
}

function initSettings() {
  settingsUI = buildSettings($('#settingsBody'), SETTINGS, {
    settings: () => state.settings,
    save,
    openSections: () => [],
    setOpenSections: () => {},
  });
  syncAdvanced();
}
function syncAdvanced() {
  $('#showAdvanced').checked = !!state.settings.showAdvanced;
  sdlg.classList.toggle('show-adv', !!state.settings.showAdvanced);
}
$('#showAdvanced').addEventListener('change', () => {
  state.settings.showAdvanced = $('#showAdvanced').checked;
  save(); syncAdvanced();
});

/* open / close: slides in from the right, slides back out; outside click closes */
function openSettings() {
  if (sdlg.open) return;
  setDrawer(false);
  settingsUI.refresh();
  sdlg.show();
  requestAnimationFrame(() => requestAnimationFrame(() => sdlg.classList.add('in')));
}
function closeSettings() {
  if (!sdlg.open || !sdlg.classList.contains('in')) return;
  sdlg.classList.remove('in');
  const done = () => { if (!sdlg.classList.contains('in')) sdlg.close(); };
  sdlg.addEventListener('transitionend', done, { once: true });
  setTimeout(done, 480);
}
$('#settingsBtn').addEventListener('click', () => (sdlg.open && sdlg.classList.contains('in') ? closeSettings() : openSettings()));
$('#settingsClose').addEventListener('click', closeSettings);
document.addEventListener('pointerdown', (e) => {
  if (!sdlg.open) return;
  const t = e.target;
  if (sdlg.contains(t) || t.closest('#settingsBtn') || t.closest('dialog[open]:not(#settingsDialog)') || t.closest('#menu')) return;
  if (!$('#engineOverlay').hidden) return;
  closeSettings();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sdlg.open && !document.querySelector('dialog[open]:not(#settingsDialog)')) closeSettings(); });

/* ============================ wallpaper ============================ */

// Built-in wallpapers. fg: a cut-out picture drawn over the clock; mask: the same photo again,
// cut to the mask's shape (white = in front of the clock).
const BUILTINS = {
  builtin: { name: 'Mountains', bg: 'assets/wallpaper.jpg', fg: 'assets/wallpaper-fg.webp', thumb: 'assets/wallpaper-thumb.jpg' },
  dusk: { name: 'Dusk', bg: 'assets/wallpaper-dusk.jpg', fg: 'assets/wallpaper-dusk-fg.webp', thumb: 'assets/wallpaper-dusk-thumb.jpg', clockTop: 20, clockFade: 30 },
  glen: { name: 'Glen', bg: 'assets/wallpaper-glen.jpg', fg: 'assets/wallpaper-glen-fg.webp', thumb: 'assets/wallpaper-glen-thumb.jpg', clockTop: 13.5, clockFade: 20 },
  mist: { name: 'Mist', bg: 'assets/wallpaper-mist.jpg', fg: 'assets/wallpaper-mist-fg.webp', thumb: 'assets/wallpaper-mist-thumb.jpg', clockTop: 10, clockFade: 20 },
};
const DEFAULT_CLOCK_TOP = 14; // vh
let currentWallRec = null;    // the saved record of the wallpaper on screen (null = built-in)

// The mode's own position, else the one saved with its wallpaper.
function currentClockTop() {
  const p = profile();
  const id = wallKey(p);
  const own = p.wallClocks?.[id]?.top;
  if (own != null) return own;
  if (!BUILTINS[id] && currentWallRec) return currentWallRec.clockTop ?? DEFAULT_CLOCK_TOP;
  const b = BUILTINS[id];
  if (b?.clockTop != null) return b.clockTop;
  if (id === 'builtin' && state.settings.builtinClockTop != null) return state.settings.builtinClockTop;
  return DEFAULT_CLOCK_TOP;
}
// A wallpaper you haven't adjusted yet uses the fade it was saved with.
function tuneUnsavedWallClock() {
  const p = profile();
  const id = wallKey(p);
  if (p.wallClocks?.[id] || !currentWallRec || currentWallRec.clockFade == null) return;
  state.settings.clockFade = currentWallRec.clockFade;
  applyClockColor();
}
// The clock's spot is a % of the wallpaper's height, not the window's. The wallpaper fills the
// window and is cropped to fit, so on a wider or taller screen (a 16:10 laptop vs a 16:9 monitor)
// the hills land at a different height in the window. Measuring from the picture keeps the clock
// in the same place in the scene on every screen, and its size follows the picture too.
const wallBg = $('#wallBg'), wallVideo = $('#wallVideo'), wallFg = $('#wallFg');
let shownWall = null;
let wallUrls = [];

function activeWallMedia() {
  if (!wallVideo.hidden && wallVideo.videoWidth > 0) {
    return { el: wallVideo, w: wallVideo.videoWidth, h: wallVideo.videoHeight };
  }
  return { el: wallBg, w: wallBg.naturalWidth, h: wallBg.naturalHeight };
}

function applyClockTop(v = currentClockTop()) {
  const root = document.documentElement.style;
  const { w: iw, h: ih } = activeWallMedia();
  const W = innerWidth, H = innerHeight;
  if (!iw || !ih) { root.setProperty('--clock-top', v + 'vh'); root.removeProperty('--wall-h'); return; }
  const dh = ih * Math.max(W / iw, H / ih);
  const y = (H - dh) * 0.42;
  root.setProperty('--clock-top', (y + (v / 100) * dh) + 'px');
  root.setProperty('--wall-h', dh + 'px');
}
addEventListener('resize', () => applyClockTop());

const loadImg = (el, src) => new Promise((resolve) => {
  el.onload = () => resolve(); el.onerror = () => resolve();
  el.src = src;
});

const loadVideo = (el, src) => new Promise((resolve) => {
  let done = false;
  const finish = (ok) => {
    if (done) return;
    done = true;
    el.removeEventListener('loadeddata', onReady);
    el.removeEventListener('canplay', onReady);
    el.removeEventListener('error', onErr);
    resolve(ok);
  };
  const onReady = () => finish(true);
  const onErr = () => finish(false);
  el.addEventListener('loadeddata', onReady, { once: true });
  el.addEventListener('canplay', onReady, { once: true });
  el.addEventListener('error', onErr, { once: true });
  el.src = src;
  setTimeout(() => finish(el.readyState >= 2), 4000);
});

function readWallBrightness() {
  try {
    const W = 96, H = Math.max(24, Math.round(96 * innerHeight / innerWidth));
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    const { el: mediaEl, w: iw, h: ih } = activeWallMedia();
    if (!iw || !ih) return;
    const k = Math.max(W / iw, H / ih), dw = iw * k, dh = ih * k;
    g.drawImage(mediaEl, (W - dw) * 0.5, (H - dh) * 0.42, dw, dh);
    if (!wallFg.classList.contains('none') && wallFg.naturalWidth) g.drawImage(wallFg, (W - dw) * 0.5, (H - dh) * 0.42, dw, dh);
    const band = (y0, y1, x0 = 0.2, x1 = 0.8) => {
      const d = g.getImageData(Math.round(W * x0), Math.round(H * y0), Math.max(1, Math.round(W * (x1 - x0))), Math.max(1, Math.round(H * (y1 - y0)))).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      return sum / (d.length / 4);
    };
    document.body.classList.toggle('wall-light-top', band(0.05, 0.55) > 0.68);
    document.body.classList.toggle('wall-light-bottom', band(0.62, 0.86) > 0.68);
    applyClockColor();
  } catch { /* a picture we can't read: keep the usual white text */ }
}
let wallPalette = [];
function readWallPalette() {
  wallPalette = pictureColors(activeWallMedia().el);
  applyClockColor();
  if (sdlg.open) settingsUI.refresh();
}

/** The clock's colour: Default (the usual soft white), Dark, a wallpaper colour, or your own. */
function clockFill() {
  return clockFillFor(state.settings.clockColor || 'default', wallPalette, state.settings.clockCustom);
}
/** The colour actually showing: 'white', 'dark', or a colour choice ('w0'–'w4', 'custom').
    Default follows the wallpaper (dark on a light one). The small clock is only ever white or dark. */
function clockTone() {
  const c = state.settings.clockColor || 'default';
  const lightWall = document.body.classList.contains('wall-light-top');
  if (c === 'white' || c === 'dark') return c;
  if (c === 'default' || state.settings.clockMini) return lightWall ? 'dark' : 'white';
  return c;
}
function applyClockColor() {
  const tone = clockTone();
  const fill = tone === 'white' || tone === 'dark' ? null : clockFill();
  document.body.classList.toggle('clock-tint', !!fill);
  document.body.classList.toggle('clock-dark', tone === 'dark'); // clock, date and weather
  if (fill) document.documentElement.style.setProperty('--clock-fill', fill);
  const fade = (state.settings.clockFade ?? 0) / 100;
  document.body.classList.toggle('clock-fade-off', !fade);
  document.documentElement.style.setProperty('--clock-fade', fade);
}

function renderClockColors(el) {
  const st = state.settings;
  const opts = [
    ...BASE_SWATCHES,
    ...wallPalette.map((c, i) => ({ id: 'w' + i, label: `From the wallpaper (${c})`, bg: swatchBg(c) })),
  ];
  const mini = !!st.clockMini;
  el.innerHTML = `<div class="s-label"><div class="s-title">Colour</div><div class="s-hint">${mini ? 'White or dark in the top bar' : 'Five picked from your wallpaper, or choose your own'}</div></div><div class="cc-row" role="radiogroup" aria-label="Clock colour"></div>`;
  const row = el.querySelector('.cc-row');
  // The swatch that's showing is the one ticked, so a clock that turned dark on a light wallpaper shows Dark.
  const mark = () => { const t = clockTone(); row.querySelectorAll('.cc-swatch').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.id === t))); };
  const pick = (id) => {
    // White or Dark matching what the wallpaper picks anyway stays automatic, so it keeps following the wallpaper.
    const auto = document.body.classList.contains('wall-light-top') ? 'dark' : 'white';
    st.clockColor = (id === 'white' || id === 'dark') && id === auto ? 'default' : id;
    applyClockColor(); save(); mark();
  };
  for (const o of opts) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'cc-swatch'; b.dataset.id = o.id; b.title = o.label;
    b.setAttribute('role', 'radio'); b.setAttribute('aria-label', o.label);
    b.style.background = o.bg;
    b.addEventListener('click', () => pick(o.id));
    // the small clock in the top bar is only white or dark
    if (mini && o.id !== 'white' && o.id !== 'dark') { b.disabled = true; b.classList.add('off'); }
    row.append(b);
  }
  // 6th: your own colour
  const lab = document.createElement('label');
  lab.className = 'cc-swatch cc-custom'; lab.dataset.id = 'custom'; lab.title = 'Pick your own colour';
  lab.setAttribute('role', 'radio');
  lab.style.setProperty('--cc', st.clockCustom || '#ffb36b');
  const inp = Object.assign(document.createElement('input'), { type: 'color', value: st.clockCustom || '#ffb36b' });
  inp.setAttribute('aria-label', 'Pick your own colour');
  inp.addEventListener('input', () => { st.clockCustom = inp.value; lab.style.setProperty('--cc', inp.value); pick('custom'); });
  inp.addEventListener('click', () => { if (st.clockColor !== 'custom') pick('custom'); });
  lab.append(inp);
  if (mini) { inp.disabled = true; lab.classList.add('off'); }
  row.append(lab);
  mark();
}

addEventListener('resize', () => { clearTimeout(readWallBrightness.t); readWallBrightness.t = setTimeout(readWallBrightness, 300); });

// Opening a new tab: the clock starts held (hidden, class="time clock-hold" in newtab.html) and
// rises only once it's in its real place: the wallpaper has loaded (its size sets the clock's spot
// and size, its brightness the colour) and the fonts are in. Showing it before then made it jump.
let clockShown = false;
function showClockFirst() {
  if (clockShown) return;
  clockShown = true;
  const time = $('.time');
  const fonts = document.fonts?.ready || Promise.resolve();
  Promise.race([fonts, wait(600)]).then(() => {
    applyClockTop();
    requestAnimationFrame(() => {
      time.classList.remove('clock-hold');
      time.style.animation = 'none'; // start the rise from the top now that it's visible
      void time.offsetWidth;
      time.style.animation = '';
    });
  });
}

// Same entrance as a new tab: the clock rises into its place for this picture.
function replayClockEntrance() {
  const time = $('.time');
  if (!time) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    time.classList.add('clock-hold');
    void time.offsetWidth;
  }
  loadClock();
  tuneUnsavedWallClock();
  lastMinute = '';
  readWallBrightness();
  readWallPalette();
  applyTypeStyle();
  applyClockTop();
  if (sdlg.open) settingsUI.refresh();
  if (reduce) return;
  time.classList.remove('clock-hold');
  time.style.animation = 'none';
  void time.offsetWidth;
  time.style.animation = '';
}

function snapshotVideoGhost() {
  if (wallVideo.hidden || !wallVideo.videoWidth || !wallVideo.videoHeight) return null;
  const c = document.createElement('canvas');
  c.className = 'wall ready';
  c.width = wallVideo.videoWidth;
  c.height = wallVideo.videoHeight;
  try { c.getContext('2d').drawImage(wallVideo, 0, 0, c.width, c.height); } catch { return null; }
  wallVideo.after(c);
  return c;
}

async function applyWallpaper(onShow, { rise = false } = {}) {
  let id = profile().wallpaper || 'builtin';
  let pick = BUILTINS[id] || BUILTINS.builtin, urls = [];
  let rec = null;
  if (!BUILTINS[id]) {
    try {
      const w = await getWallpaper(id);
      if (w?.bg) {
        rec = w;
        const bg = URL.createObjectURL(w.bg);
        const fg = w.fg ? URL.createObjectURL(w.fg) : null;
        const thumb = w.thumb ? URL.createObjectURL(w.thumb) : null;
        urls = [bg, fg, thumb].filter(Boolean);
        pick = { bg, fg, thumb };
      } else { id = 'builtin'; pick = BUILTINS.builtin; }
    } catch { id = 'builtin'; pick = BUILTINS.builtin; }
  }
  currentWallRec = rec;
  if (!rise) tuneUnsavedWallClock();
  if (id === shownWall) { urls.forEach(URL.revokeObjectURL); applyClockTop(); onShow?.(); return; }
  const first = shownWall === null;
  shownWall = id;

  const ghosts = [];
  if (!first) {
    const vg = snapshotVideoGhost();
    if (vg) ghosts.push(vg);
    for (const el of [wallBg, wallFg]) {
      if (!el.classList.contains('none') && el.classList.contains('ready') && el.getAttribute('src')) {
        const g = el.cloneNode();
        g.removeAttribute('id');
        el.after(g);
        ghosts.push(g);
      }
    }
  }
  await Promise.all(ghosts.map((g) => (g.decode ? g.decode().catch(() => {}) : Promise.resolve())));

  const wantVideo = rec?.kind === 'video' && !reducedMotion();
  let useVideo = false;
  wallFg.classList.remove('ready');
  if (wantVideo) {
    wallBg.classList.remove('ready');
    wallFg.classList.add('none');
    wallVideo.hidden = false;
    wallVideo.classList.remove('ready');
    useVideo = await loadVideo(wallVideo, pick.bg);
    if (useVideo) {
      wallVideo.play().catch(() => {});
    } else {
      wallVideo.hidden = true;
      wallVideo.removeAttribute('src');
    }
  }
  if (!useVideo) {
    wallVideo.classList.remove('ready');
    const bgSrc = rec?.kind === 'video' && pick.thumb ? pick.thumb : pick.bg;
    const fgSrc = pick.fg || (pick.mask ? pick.bg : null);
    wallFg.style.webkitMaskImage = wallFg.style.maskImage = pick.mask ? `url("${pick.mask}")` : '';
    await Promise.all([
      loadImg(wallBg, bgSrc),
      fgSrc ? loadImg(wallFg, fgSrc) : Promise.resolve(),
    ]);
    wallFg.classList.toggle('none', !fgSrc);
  }

  if (!rise) {
    readWallBrightness();
    readWallPalette();
    applyClockTop();
    if (sdlg.open) settingsUI.refresh();
    onShow?.();
    showClockFirst();
  }
  requestAnimationFrame(() => {
    if (rise) {
      replayClockEntrance();
      save();
      onShow?.();
    }
    if (useVideo) {
      wallVideo.classList.add('ready');
    } else {
      wallBg.classList.add('ready');
      wallFg.classList.add('ready');
    }
    ghosts.forEach((g) => g.classList.remove('ready'));
  });
  await wait(first ? 0 : 1100);
  ghosts.forEach((g) => g.remove());
  if (!useVideo) {
    wallVideo.pause();
    wallVideo.hidden = true;
    wallVideo.removeAttribute('src');
  } else {
    wallBg.removeAttribute('src');
  }
  wallUrls.forEach(URL.revokeObjectURL);
  wallUrls = urls;
}

function useWallpaper(id) {
  const p = profile();
  if ((p.wallpaper || 'builtin') === id) return;
  stashClock();
  p.wallpaper = id;
  applyWallpaper(null, { rise: true });
}

/* wallpaper settings */
let thumbUrls = [];
async function renderWallGrid() {
  const grid = $('#wallGrid');
  thumbUrls.forEach(URL.revokeObjectURL); thumbUrls = [];
  let mine = [];
  try { mine = await listWallpapers(); } catch { /* storage unavailable */ }
  const items = [...['dusk', 'glen', 'mist', 'builtin'].map((id) => ({ id, name: BUILTINS[id].name, thumb: BUILTINS[id].thumb })),
    ...mine.map((w) => { const u = URL.createObjectURL(w.thumb); thumbUrls.push(u); return { id: w.id, name: w.name, thumb: u, mine: true, kind: w.kind, clockFade: w.clockFade }; })];
  grid.innerHTML = '';
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wall-item';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String((profile().wallpaper || 'builtin') === it.id));
    b.title = it.name;
    const im = document.createElement('img'); im.src = it.thumb; im.alt = '';
    const nm = document.createElement('span'); nm.className = 'wi-name'; nm.textContent = it.name;
    b.append(im, nm);
    if (it.kind === 'video') {
      const badge = document.createElement('span');
      badge.className = 'wi-live';
      badge.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>Live';
      b.append(badge);
    }
    if (it.mine) {
      const x = document.createElement('span');
      x.className = 'wi-x'; x.title = 'Delete';
      x.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11"><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>';
      x.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!(await uiConfirm({ title: `Delete “${it.name}”?`, message: 'Your wallpaper will switch back to Mountains.', confirmLabel: 'Delete wallpaper', danger: true }))) return;
        await deleteWallpaper(it.id);
        for (const p of state.profiles) if (p.wallpaper === it.id) {
          if (p.wallClocks) delete p.wallClocks[it.id];
          p.wallpaper = 'builtin';
        }
        loadClock();
        applyTypeStyle();
        save(); applyWallpaper();
        renderWallGrid();
      });
      b.append(x);
    }
    b.addEventListener('click', () => {
      useWallpaper(it.id);
      grid.querySelectorAll('.wall-item').forEach((el) => el.setAttribute('aria-checked', String((profile().wallpaper || 'builtin') === it.id && el === b)));
    });
    grid.append(b);
  }
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'wall-item wall-add';
  add.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M12 5v14M5 12h14"/></svg><span>Photo or video</span>';
  add.title = 'Use an image or video from your computer';
  add.addEventListener('click', () => wallFile.click());
  grid.append(add);
}

// One file picker for "Photo or video" that outlives grid redraws.
const wallFile = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*,video/*', hidden: true });
document.body.append(wallFile);
wallFile.addEventListener('change', async () => {
  const f = wallFile.files?.[0];
  wallFile.value = '';
  if (!f) return;
  const label = $('.wall-add span');
  if (label) label.textContent = 'Adding…';
  try {
    const rec = f.type.startsWith('video/') ? await videoWallpaper(f) : await photoWallpaper(f);
    await putWallpaper(rec);
    useWallpaper(rec.id);
  } catch (err) {
    uiAlert({ title: 'Can’t use this wallpaper', message: err?.message || 'Choose a JPG, PNG, WebP image or an MP4/WebM video.' });
  }
  renderWallGrid();
});

async function photoWallpaper(f) {
  const bmp = await createImageBitmap(f);
  const fit = async (max, q) => {
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.convertToBlob({ type: 'image/jpeg', quality: q });
  };
  const [bg, thumb] = [await fit(3840, 0.9), await fit(360, 0.8)];
  bmp.close?.();
  const name = (f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'My photo').slice(0, 24);
  return { id: 'wp_' + Math.random().toString(36).slice(2, 10), name, createdAt: Date.now(), kind: 'photo', bg, fg: null, thumb };
}

function videoWallpaper(f) {
  if (f.size > 500 * 1024 * 1024) return Promise.reject(new Error('That video is over 500 MB. Pick a smaller file.'));
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(f);
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = url;
    let settled = false;
    const cleanup = () => { URL.revokeObjectURL(url); v.removeAttribute('src'); };
    const fail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Chrome can’t play this video. Try an MP4 (H.264) or WebM file.'));
    };
    const capture = async () => {
      if (settled) return;
      settled = true;
      try {
        const w = v.videoWidth || 640, h = v.videoHeight || 360;
        const k = Math.min(1, 360 / Math.max(w, h));
        const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        const thumb = await c.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
        cleanup();
        const name = (f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'My video').slice(0, 24);
        resolve({ id: 'wp_' + Math.random().toString(36).slice(2, 10), name, createdAt: Date.now(), kind: 'video', bg: f, fg: null, thumb });
      } catch {
        cleanup();
        reject(new Error('Chrome can’t play this video. Try an MP4 (H.264) or WebM file.'));
      }
    };
    v.onerror = fail;
    v.onloadeddata = () => {
      const target = Math.min(1, (v.duration || 2) / 4);
      if (!target || !Number.isFinite(v.duration)) capture();
      else {
        v.currentTime = target;
        setTimeout(() => { if (!settled && v.readyState >= 2) capture(); }, 1500);
      }
    };
    v.onseeked = capture;
  });
}

let engineBusy = false;
async function renderEngineRow() {
  const box = $('#engineActions'), sub = $('#engineSub');
  if (engineBusy) return;
  const installed = await engineInstalled();
  $('#engineState').textContent = installed ? 'Installed' : 'Not installed';
  box.innerHTML = '';
  const mk = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + cls; b.textContent = label; b.addEventListener('click', fn); box.append(b); return b; };
  if (installed) {
    sub.textContent = `Turns your photo into a wallpaper with the clock behind the scene. Uses about ${MODEL_SIZE_MB} MB. Removing it keeps the wallpapers you’ve made.`;
    mk('Open', 'primary sm', openEngine);
    mk('Remove', 'ghost sm engine-remove', async () => {
      if (!(await uiConfirm({ title: 'Remove the 3D Wallpaper Engine?', message: `Frees about ${MODEL_SIZE_MB} MB. Wallpapers you’ve made stay, and you can download it again any time.`, confirmLabel: 'Remove', danger: true }))) return;
      await removeEngine();
      renderEngineRow();
    });
  } else {
    sub.textContent = `Turn your own photos into wallpapers with the clock behind the scene. Optional ${MODEL_SIZE_MB} MB download.`;
    mk('Download', 'primary sm', async (e) => {
      engineBusy = true;
      const btn = e.currentTarget, bar = $('#engineProg');
      btn.disabled = true; bar.hidden = false;
      try {
        await downloadEngine((p) => {
          bar.firstElementChild.style.width = `${(p * 100).toFixed(1)}%`;
          btn.textContent = `${Math.round(p * 100)}%`;
        });
      } catch (err) {
        sub.textContent = `Download failed (${err.message}). Check your connection and try again.`;
        engineBusy = false; bar.hidden = true;
        btn.disabled = false; btn.textContent = 'Retry';
        return;
      }
      engineBusy = false; bar.hidden = true;
      renderEngineRow();
    });
  }
}

/* ============================ engine overlay ============================ */

const engineOverlay = $('#engineOverlay');
const engineFrame = $('#engineFrame');
function openEngine() {
  closeSettings();
  setDrawer(false);
  engineFrame.src = 'engine.html?overlay=1';
  engineOverlay.hidden = false;
  engineFrame.addEventListener('load', () => engineFrame.focus(), { once: true });
}
function closeEngine() {
  if (engineOverlay.hidden) return;
  engineOverlay.hidden = true;
  engineFrame.src = 'about:blank'; // frees the model's memory
}
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.source !== engineFrame.contentWindow) return;
  if (e.data?.type === 'gettab-engine-close') closeEngine();
  if (e.data?.type === 'gettab-engine-saved') { applyWallpaper(); setTimeout(closeEngine, 700); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !engineOverlay.hidden) closeEngine(); });
engineOverlay.addEventListener('click', (e) => { if (e.target === engineOverlay) closeEngine(); });

/* ============================ weather ============================ */

const WX_KEY = 'wx:cache';
const WX_TTL = 15 * 60 * 1000;
const wxEl = $('#weather');
let wxBusy = false;

async function weatherCoords() {
  const loc = state.settings.weatherLoc;
  if (!loc) return null;                  // no location chosen yet: nothing to show, nothing asked
  if (!loc.auto) return { lat: loc.lat, lon: loc.lon, name: loc.name };
  try {
    const pos = await currentPosition();
    await store.set({ 'wx:coords': pos });
    return { ...pos, name: '' };
  } catch {
    const saved = (await store.get('wx:coords'))['wx:coords'];
    return saved ? { ...saved, name: '' } : null;
  }
}

function paintWeather(w) {
  if (!w || !state.settings.weatherOn) { wxEl.hidden = true; return; }
  $('#wxIcon').innerHTML = iconSvg(w.code, w.isDay);
  $('#wxTemp').textContent = `${Math.round(w.temp)}°${w.unit === 'fahrenheit' ? 'F' : 'C'}`;
  wxEl.title = [describe(w.code), w.name].filter(Boolean).join(' · ');
  wxEl.hidden = false;
  fitTopbar();
}

async function refreshWeather(force = false) {
  if (!state.settings.weatherOn) { wxEl.hidden = true; fitTopbar(); return; }
  const unit = state.settings.weatherUnit;
  const loc = state.settings.weatherLoc;
  const locKey = !loc ? 'none' : loc.auto ? 'auto' : `${loc.lat},${loc.lon}`;
  const cached = (await store.get(WX_KEY))[WX_KEY];
  const fits = cached && cached.unit === unit && cached.locKey === locKey;
  if (fits) paintWeather(cached);          // show the last reading straight away
  if (!force && fits && Date.now() - cached.at < WX_TTL) return;
  if (wxBusy) return;
  wxBusy = true;
  try {
    const c = await weatherCoords();
    if (!c) { if (!fits) wxEl.hidden = true; return; }
    const now = await fetchCurrent(c.lat, c.lon, unit);
    const w = { ...now, unit, locKey, name: c.name, at: Date.now() };
    await store.set({ [WX_KEY]: w });
    paintWeather(w);
  } catch {
    if (!fits) wxEl.hidden = true;        // offline: keep whatever we had
  } finally {
    wxBusy = false;
  }
}
setInterval(() => refreshWeather(), WX_TTL);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshWeather(); });

/* weather location row (rendered inside Settings) */
function renderLocationRow(el) {
  el.innerHTML = `<div class="loc-line">
      <div class="s-label"><div class="s-title">Location</div><div class="s-hint" id="locLabel"></div></div>
      <button type="button" class="btn sm ghost" id="useMyLoc">Use my location</button>
    </div>
    <div class="city-search">
      <input type="text" class="s-input" id="citySearch" placeholder="Search a city" spellcheck="false">
      <button type="button" class="btn sm ghost" id="citySearchBtn">Search</button>
    </div>
    <div class="city-results" id="cityResults"></div>`;
  el.querySelector('#useMyLoc').addEventListener('click', async () => {
    const btn = el.querySelector('#useMyLoc');
    btn.disabled = true; btn.textContent = 'Finding you…';
    try {
      const pos = await currentPosition();   // the browser asks for permission here
      await store.set({ 'wx:coords': pos });
      state.settings.weatherLoc = { auto: true };
      save(); refreshWeather(true);
    } catch {
      $('#locLabel').textContent = 'Couldn’t get your location. Allow it for this page, or search a city.';
      btn.disabled = false; btn.textContent = 'Use my location';
      return;
    }
    settingsUI.refresh();
  });
  el.querySelector('#citySearchBtn').addEventListener('click', runCitySearch);
  el.querySelector('#citySearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runCitySearch(); } });
}
const locName = () => { const l = state.settings.weatherLoc; return !l ? '' : l.auto ? 'My location' : l.name; };
function refreshLocationRow() {
  const loc = state.settings.weatherLoc, btn = $('#useMyLoc');
  $('#locLabel').textContent = !loc ? 'Not set: use your location or search a city'
    : loc.auto ? 'Your current location' : `${loc.name}${loc.detail ? ', ' + loc.detail : ''}`;
  // Always there; shows when it's the one in use.
  const on = !!loc?.auto;
  btn.disabled = on;
  btn.textContent = on ? 'Using my location' : 'Use my location';
  btn.setAttribute('aria-pressed', String(on));
}
async function runCitySearch() {
  const q = $('#citySearch').value.trim();
  const box = $('#cityResults');
  if (q.length < 2) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="msg">Searching…</div>';
  try {
    const list = await searchCities(q);
    box.innerHTML = list.length ? '' : '<div class="msg">No places found</div>';
    for (const c of list) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = c.name;
      const d = document.createElement('span');
      d.textContent = c.detail;
      b.append(d);
      b.addEventListener('click', () => {
        state.settings.weatherLoc = { name: c.name, detail: c.detail, lat: c.lat, lon: c.lon };
        box.innerHTML = '';
        $('#citySearch').value = '';
        save(); settingsUI.refresh(); refreshWeather(true);
      });
      box.append(b);
    }
  } catch {
    box.innerHTML = '<div class="msg">Couldn’t search right now. Check your connection.</div>';
  }
}

/* ============================ search ============================ */

const searchEl = $('#search');
let tabEngine = null;
const searchUI = createSearch({
  root: searchEl,
  getApps: () => {
    const seen = new Set();
    return profile().apps.filter((a) => (seen.has(a.url) ? false : seen.add(a.url)));
  },
  iconFor: (a) => iconSrc(a),
  getEngine: () => tabEngine || state?.settings?.searchEngine || 'google',
  setEngine: (id) => { if (state.settings.searchRemember === false) tabEngine = id; else { tabEngine = null; state.settings.searchEngine = id; save(); } },
  getOptions: () => ({
    apps: state?.settings?.searchApps !== false,
    newTab: !!state?.settings?.searchNewTab,
    anywhere: state?.settings?.searchAnywhere !== false,
    hints: state?.settings?.searchHints !== false,
  }),
});
function applySearchOn() {
  const hide = !searchShown();
  if (searchEl.hidden === hide) return;
  flip(() => [searchEl], () => { searchEl.hidden = hide; }, { enter: booted });
}

/* ============================ widgets ============================ */

const widgetLayer = $('#widgetLayer');
function updateWidgetBounds() {
  const bottomAnchor = isVerticalBar()
    ? (searchEl.hidden ? innerHeight - 12 : searchEl.getBoundingClientRect().top)
    : dockStack.getBoundingClientRect().top;
  widgetLayer.style.setProperty('--w-bottom', Math.max(80, innerHeight - bottomAnchor + 14) + 'px');
  if (state) widgets.render();
}
addEventListener('resize', updateWidgetBounds);
new ResizeObserver(updateWidgetBounds).observe(dockStack);
let widgetsShown = false;
function showWidgetsFirst() {
  if (widgetsShown) return;
  widgetsShown = true;
  updateWidgetBounds();
  requestAnimationFrame(() => {
    widgetLayer.classList.add('w-enter');
    widgetLayer.classList.remove('w-hold');
    setTimeout(() => widgetLayer.classList.remove('w-enter'), 600);
  });
}
const widgets = createWidgetLayer({
  layer: widgetLayer,
  getList: () => (profile().widgets = profile().widgets || []),
  save,
  getSettings: () => state.settings,
  apps: { all: () => profile().apps, onBar: barApps, icon: iconSrc, changed: () => renderDock() },
  getBounds: () => {
    const pos = state?.settings?.barPosition || 'left';
    const topEl = $('#nightBtn');
    const nightRight = topEl.getBoundingClientRect().right || innerWidth - 26;
    const dockRect = dock.getBoundingClientRect();
    const left = pos === 'left' ? Math.max(26, dockRect.right + 16) : 26;
    const right = pos === 'right' ? Math.min(nightRight, dockRect.left - 16) : nightRight;
    const bottom = pos === 'bottom'
      ? dockStack.getBoundingClientRect().top - 14
      : (searchEl.hidden ? innerHeight - 26 : searchEl.getBoundingClientRect().top - 14);
    return {
      left,
      right,
      top: topEl.getBoundingClientRect().bottom + 14,
      bottom,
    };
  },
});

/* ============================ boot ============================ */

document.addEventListener('visibilitychange', () => {
  if (!wallVideo.hidden && wallVideo.src) {
    if (document.hidden) wallVideo.pause();
    else wallVideo.play().catch(() => {});
  }
  if (!document.hidden && state) addGoogleFolder();
});
async function addGoogleFolder() {
  if (state.gaccAdded) return;
  const list = await loadGoogleAccounts().catch(() => []);
  if (!list.length) return;
  state.gaccAdded = true;
  save();
  if (!state.profiles.some((p) => (p.widgets || []).some((w) => w.type === 'gaccounts'))) {
    if (state.settings.widgetsShown === false) { state.settings.widgetsShown = true; applyWidgetsShown(); }
    widgets.add('gaccounts');
  }
}

let appVersion = '1.0.0';
currentVersion().then((v) => { if (v) appVersion = v; });

async function boot() {
  store.remove('watch:youtube');
  store.remove('gacc:seen');
  const got = await store.get('state');
  const firstNotes = !got.state?.notesAdded;
  state = normalize(got.state?.profiles ? got.state : freshState());
  if (state !== got.state || firstNotes) await store.set({ state });
  await loadIcons(state.profiles.flatMap((p) => p.apps));
  document.body.dataset.mode = state.activeProfile;
  applyTypeStyle();
  initSettings();
  applyWallpaper();
  applyNight();
  applyWidgetsShown();
  applySearchOn(); searchUI.refresh();
  tick();
  await renderDock();
  showWidgetsFirst();
  refreshWeather();
  addGoogleFolder();
  setTimeout(showClockFirst, 1500);
  setTimeout(showWidgetsFirst, 1500);

  setTimeout(() => { booted = true; }, 600);
  const notesFromHash = () => {
    if (location.hash !== '#notes') return;
    history.replaceState(null, '', location.pathname + location.search);
    openNotes();
  };
  addEventListener('hashchange', notesFromHash);
  notesFromHash();
  store.onChange(async (changes) => {
    if (!changes.state || selfWrite) return;
    const fresh = (await store.get('state')).state;
    if (!fresh) return;
    state = normalize(fresh);
    applyTypeStyle();
    refreshWeather();
    applyWallpaper();
    syncAdvanced();
    if (sdlg.open) settingsUI.refresh();
    document.body.dataset.mode = state.activeProfile;
    iconCache.clear();
    applyNight();
    applyWidgetsShown();
    applySearchOn();
    searchUI.refresh();
    if (!document.activeElement?.closest?.('.widget')) widgets.reset();
    if (!document.querySelector('dialog[open]')) renderDock();
    loadIcons(state.profiles.flatMap((p) => p.apps));
  });
}

function showRecovery(err) {
  note('GetTab could not start', err);
  if (document.getElementById('btRecover')) return;
  const box = document.createElement('div');
  box.id = 'btRecover';
  box.className = 'bt-recover';
  box.innerHTML = `<div class="bt-recover-card" role="alertdialog" aria-labelledby="btRecoverTitle">
      <h2 id="btRecoverTitle">GetTab couldn’t start</h2>
      <p>Your saved setup looks damaged. You can keep a copy of it, then start fresh. Your notes and wallpapers stay.</p>
      <div class="bt-recover-btns"><button type="button" data-k="save">Save a copy</button><button type="button" class="primary" data-k="fresh">Start fresh</button></div>
    </div>`;
  box.querySelector('[data-k="save"]').addEventListener('click', async () => {
    const all = await store.getAll().catch(() => ({}));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(all, null, 1)], { type: 'application/json' }));
    a.download = 'gettab-damaged-setup.json';
    a.click();
  });
  box.querySelector('[data-k="fresh"]').addEventListener('click', async () => {
    const old = (await store.get('state').catch(() => ({}))).state;
    await store.set({ 'broken:state': old ?? null, state: freshState() });
    location.reload();
  });
  document.body.append(box);
}

boot().catch(showRecovery);
