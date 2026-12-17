import { STRINGS } from './i18n.js';
import { apolloDeckSVG, shipSVG } from './scene.js';
import { shotEffect, unlockAudio } from './fx.js';
import {
  SHIP_TYPES, TYPE_BY_ID, LIMITS, fleetList, fleetCellCount, orientations, shipCells, canPlace, randomPlacement,
} from './shared/rules.js';

// ---------------------------------------------------------------- setup
const AUTH_KEY = 'lode-auth';
// Each tab keeps its own sign-in (two players can share one browser); new tabs start with the last one used.
let auth = JSON.parse(sessionStorage.getItem(AUTH_KEY) || localStorage.getItem(AUTH_KEY) || 'null'); // { token, user: { id, name } }
if (auth) sessionStorage.setItem(AUTH_KEY, JSON.stringify(auth));
const readRoute = () => (new URLSearchParams(location.search).get('room') || '').replace(/[^\w-]/g, '') || null;
let route = readRoute(); // room id, or null for the harbour (lobby)
let sitOnOpen = true; // a shared link means "let me play"; the harbour's Watch button says otherwise
let lobby = null; // room summaries from the server

let lang = localStorage.getItem('lode-lang') || (/^(sk|cs)/i.test(navigator.language) ? 'sk' : 'en');
const t = (k) => STRINGS[lang][k];
const ROWS = 'ABCDEFGHIJKL';
const cellName = (r, c) => `${ROWS[r]}${c + 1}`;
const shipName = (id) => TYPE_BY_ID[id].name[lang];

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

let state = null;
let socket = null;
let connected = false;
let lastShotSeen = null;
let toastTimer = null;

const ui = {
  draftSettings: null, // settings being edited locally
  battleMode: 'shoot',
  placement: null, // { round, pool: [{typeId, placed}], selected, orientation }
  hover: null,
  copied: false,
  sound: localStorage.getItem('lode-sound') !== 'off',
  loginError: null,
  loginBusy: false,
};

// ---------------------------------------------------------------- network
function connect() {
  if (!auth) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  socket = ws;
  ws.addEventListener('open', () => {
    connected = true;
    send({ type: 'hello', token: auth.token });
  });
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    switch (msg.type) {
      case 'hello': auth.user = msg.user; openRoute(); render(); break;
      case 'auth_failed': signOut(); break;
      case 'lobby': lobby = msg.rooms; if (!route) renderLobbyList(); break;
      case 'created': go(msg.room); break;
      case 'room_closed': if (route === msg.room) { go(null, { replace: true }); toast(t('roomClosed'), 'info'); } break;
      case 'state': if (msg.state.room === route) onState(msg.state); break;
      case 'error': onError(msg.code); break;
      default: break;
    }
  });
  ws.addEventListener('close', (e) => {
    if (socket !== ws) return; // replaced after signing out
    connected = false;
    render();
    if (e.code === 4001 || !auth) return;
    setTimeout(connect, 1200);
  });
}

/** Tell the server what this tab is looking at: one room, or the harbour. */
function openRoute() {
  if (route) send({ type: 'open', room: route, sit: sitOnOpen });
  else send({ type: 'lobby' });
  sitOnOpen = false;
}

function go(roomId, { sit = true, replace = false } = {}) {
  if (roomId !== route) { state = null; lastShotSeen = null; ui.placement = null; ui.copied = false; }
  route = roomId;
  history[replace ? 'replaceState' : 'pushState'](null, '', roomId ? `?room=${encodeURIComponent(roomId)}` : location.pathname);
  sitOnOpen = sit;
  if (connected) openRoute();
  render();
  window.scrollTo(0, 0);
}

// Phones pause pages in the background and can leave a dead connection behind.
// When the game comes back on screen, ask for fresh state at once; if no answer comes quickly, reconnect.
let wakeTimer = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !auth) return;
  if (!socket || socket.readyState !== WebSocket.OPEN) { if (!socket || socket.readyState === WebSocket.CLOSED) connect(); return; }
  const ws = socket;
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => { if (socket === ws) ws.close(); }, 2500); // close() triggers the reconnect
  ws.addEventListener('message', () => clearTimeout(wakeTimer), { once: true });
  openRoute();
});

window.addEventListener('popstate', () => {
  const r = readRoute();
  if (r === route) return;
  state = null; lastShotSeen = null; ui.placement = null;
  route = r;
  sitOnOpen = false;
  if (connected) openRoute();
  render();
});

// ---------------------------------------------------------------- accounts
async function signIn(name, password) {
  ui.loginBusy = true; ui.loginError = null; render();
  try {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, password }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { ui.loginError = t('loginErrors')[body.error] || t('loginErrors').default; return; }
    auth = { token: body.token, user: body.user };
    sessionStorage.setItem(AUTH_KEY, JSON.stringify(auth));
    localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
    if (body.created) toast(t('accountCreated')(body.user.name), 'info');
    connect();
  } catch {
    ui.loginError = t('loginErrors').network;
  } finally {
    ui.loginBusy = false;
    render();
    if (ui.loginError) document.getElementById('login-pass')?.focus();
  }
}

function signOut() {
  // Only this tab forgets the account: other tabs (or the phone) using the same sign-in keep playing.
  if (JSON.parse(localStorage.getItem(AUTH_KEY) || 'null')?.token === auth?.token) localStorage.removeItem(AUTH_KEY);
  auth = null;
  sessionStorage.removeItem(AUTH_KEY);
  state = null; lobby = null; connected = false;
  const s = socket; socket = null; s?.close();
  render();
}

function send(msg) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function onError(code) {
  if (code === 'no_room') { go(null, { replace: true }); toast(t('errors').no_room, 'error'); return; }
  toast(t('errors')[code] || t('errors').default, 'error');
}

function onState(s) {
  const prev = state;
  state = s;
  if (!prev || prev.phase !== s.phase || JSON.stringify(prev.settings) !== JSON.stringify(s.settings)) {
    ui.draftSettings = structuredClone(s.settings);
  }
  if (s.phase === 'placement' && s.you >= 0) ensurePlacement();
  if (s.phase === 'battle' && prev?.phase !== 'battle') ui.battleMode = 'shoot';
  const fx = announceShot(s);
  render();
  if (fx) playShot(fx);
}

// ---------------------------------------------------------------- announcements
/** Explosion / splash on the cell, a banner over the board that was fired at, and a sound. */
function playShot({ ls, tone }) {
  const gid = tone === 'mine' ? 'enemy-grid' : tone === 'theirs' ? 'own-grid' : `watch-${1 - ls.by}`;
  const board = document.getElementById(gid);
  const cell = board?.querySelector(`[data-r="${ls.r}"][data-c="${ls.c}"]`);
  const name = cellName(ls.r, ls.c);
  const kind = ls.result;
  const g = ls.typeId ? TYPE_BY_ID[ls.typeId].gender : null;
  const ship = ls.typeId ? shipName(ls.typeId) : '';
  let title;
  let sub;
  if (kind === 'miss') {
    title = tone === 'theirs' ? t('fxTheyMiss') : t('fxMiss');
    sub = tone === 'theirs' ? t('theyLastMiss')(name) : t('fxSubMiss')(name);
  } else if (kind === 'hit') {
    title = tone === 'theirs' ? t('fxTheyHit') : t('fxHit');
    sub = tone === 'theirs' ? t('fxSubTheyHit')(name) : t('fxSubHit')(name);
  } else {
    title = t('fxSunk')(g);
    sub = tone === 'theirs' ? t('theyLastSunk')(name, ship, g) : t('fxSubSunk')(ship, g);
  }
  if (tone === 'watch') sub = `${playerName(ls.by)} → ${name}${kind === 'sunk' ? ` · ${ship}` : ''}`;
  shotEffect({ kind, cell, board: board?.closest('.stretch') || board, title, sub, tone, sound: ui.sound });
}

function announceShot(s) {
  const ls = s.lastShot;
  const sig = ls && `${s.round}:${ls.by}:${ls.r}:${ls.c}`;
  if (!ls || sig === lastShotSeen) return;
  const first = lastShotSeen === null;
  lastShotSeen = sig;
  if (first) return;
  const cell = cellName(ls.r, ls.c);
  if (s.you < 0) {
    const g = ls.typeId ? TYPE_BY_ID[ls.typeId].gender : null;
    const what = ls.result === 'miss' ? t('legendMiss') : ls.result === 'hit' ? t('legendHit') : `${t('sunkStamp')(g)} ${shipName(ls.typeId).toLowerCase()}`;
    toast(`${playerName(ls.by)} → ${cell}: ${what}`, ls.result === 'miss' ? 'info' : 'hit');
    return { ls, tone: 'watch' };
  }
  const mine = ls.by === s.you;
  let text;
  if (ls.result === 'miss') text = mine ? t('lastMiss')(cell) : t('theyLastMiss')(cell);
  else if (ls.result === 'hit') text = mine ? t('lastHit')(cell) : t('theyLastHit')(cell);
  else { const g = TYPE_BY_ID[ls.typeId].gender; text = mine ? t('lastSunk')(cell, shipName(ls.typeId), g) : t('theyLastSunk')(cell, shipName(ls.typeId), g); }
  toast(text, ls.result === 'miss' ? 'info' : 'hit');
  return { ls, tone: mine ? 'mine' : 'theirs' };
}

function toast(text, kind = 'info') {
  const el = $('#toast');
  el.textContent = text;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------------------------------------------------------------- placement (client draft)
function ensurePlacement() {
  const key = `lode-place-${route}-${state.round}-${JSON.stringify(state.settings)}`;
  if (ui.placement && ui.placement.key === key) return;
  const pool = fleetList(state.settings.fleet).map((typeId) => ({ typeId, placed: null }));
  const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
  if (state.me?.ships) {
    // already submitted: reconstruct from server
    const used = new Set();
    for (const s of state.me.ships) {
      const i = pool.findIndex((p, idx) => !used.has(idx) && p.typeId === s.typeId);
      if (i >= 0) { used.add(i); pool[i].placed = { orientation: s.orientation, row: s.row, col: s.col }; }
    }
  } else if (saved && saved.length === pool.length) {
    saved.forEach((p, i) => { if (p && pool[i].typeId === p.typeId) pool[i].placed = p.placed; });
  }
  ui.placement = { key, pool, selected: null, orientation: 0 };
  selectNextUnplaced();
}

function savePlacement() {
  sessionStorage.setItem(ui.placement.key, JSON.stringify(ui.placement.pool));
}

function placedShips(exceptIndex = -1) {
  return ui.placement.pool
    .map((p, i) => ({ ...p, i }))
    .filter((p) => p.placed && p.i !== exceptIndex)
    .map((p) => ({ typeId: p.typeId, i: p.i, cells: shipCells(p.typeId, p.placed.orientation, p.placed.row, p.placed.col) }));
}

function selectNextUnplaced() {
  const pl = ui.placement;
  const i = pl.pool.findIndex((p) => !p.placed);
  pl.selected = i >= 0 ? i : null;
  pl.orientation = 0;
}

/** Cells of the selected ship if anchored at (r, c), centred on the cursor. */
function previewCells(r, c) {
  const pl = ui.placement;
  if (pl.selected === null) return null;
  const typeId = pl.pool[pl.selected].typeId;
  const shape = orientations(typeId)[pl.orientation % orientations(typeId).length];
  const h = Math.max(...shape.map((p) => p[0]));
  const w = Math.max(...shape.map((p) => p[1]));
  const row = r - Math.floor(h / 2);
  const col = c - Math.floor(w / 2);
  return { row, col, orientation: pl.orientation % orientations(typeId).length, cells: shape.map(([a, b]) => [a + row, b + col]) };
}

function placeAt(r, c) {
  const pl = ui.placement;
  const size = state.settings.size;
  if (state.players[state.you]?.ready) return;
  if (pl.selected === null) {
    // pick up a ship under the cursor
    const hit = placedShips().find((s) => s.cells.some(([a, b]) => a === r && b === c));
    if (hit) {
      pl.selected = hit.i;
      pl.orientation = pl.pool[hit.i].placed.orientation;
      pl.pool[hit.i].placed = null;
      savePlacement();
      render();
    }
    return;
  }
  const p = previewCells(r, c);
  if (!canPlace(p.cells, placedShips(pl.selected), size)) {
    // clicking on an existing ship while holding one swaps to that ship
    const hit = placedShips(pl.selected).find((s) => s.cells.some(([a, b]) => a === r && b === c));
    if (hit) {
      pl.selected = hit.i;
      pl.orientation = pl.pool[hit.i].placed.orientation;
      pl.pool[hit.i].placed = null;
      savePlacement();
      render();
    } else toast(t('errors').ships_touch, 'error');
    return;
  }
  pl.pool[pl.selected].placed = { orientation: p.orientation, row: p.row, col: p.col };
  selectNextUnplaced();
  savePlacement();
  render();
}

function rotate() {
  const pl = ui.placement;
  if (!pl || pl.selected === null) return;
  pl.orientation = (pl.orientation + 1) % orientations(pl.pool[pl.selected].typeId).length;
  updatePreview();
  renderTray();
}

function randomize() {
  const ships = randomPlacement(state.settings);
  if (!ships) return toast(t('errors').bad_settings, 'error');
  const pl = ui.placement;
  pl.pool.forEach((p) => { p.placed = null; });
  for (const s of ships) {
    const i = pl.pool.findIndex((p) => !p.placed && p.typeId === s.typeId);
    pl.pool[i].placed = { orientation: s.orientation, row: s.row, col: s.col };
  }
  pl.selected = null;
  savePlacement();
  render();
}

function clearPlacement() {
  ui.placement.pool.forEach((p) => { p.placed = null; });
  selectNextUnplaced();
  savePlacement();
  render();
}

function submitPlacement() {
  const ships = ui.placement.pool.filter((p) => p.placed).map((p) => ({ typeId: p.typeId, ...p.placed }));
  send({ type: 'place', ships });
}

// ---------------------------------------------------------------- rendering helpers
/**
 * A water grid. Every item is placed explicitly so ship sprites can span cells underneath
 * the (transparent) cell buttons. `sprites`: [{ typeId, cells, cls }].
 */
function gridHTML(id, size, cellFn, { interactive = false, label = '', sprites = [] } = {}) {
  const at = (r, c) => `grid-row:${r + 2};grid-column:${c + 2}`;
  let h = `<div class="grid" id="${id}" role="grid" aria-label="${esc(label)}">`;
  for (let c = 0; c < size; c++) h += `<span class="lab" style="grid-row:1;grid-column:${c + 2}" aria-hidden="true">${c + 1}</span>`;
  for (let r = 0; r < size; r++) h += `<span class="lab" style="grid-row:${r + 2};grid-column:1" aria-hidden="true">${ROWS[r]}</span>`;
  for (const s of sprites) {
    const rs = s.cells.map((p) => p[0]), cs = s.cells.map((p) => p[1]);
    const r0 = Math.min(...rs), c0 = Math.min(...cs);
    h += `<span class="ship-sprite ${s.cls || ''}" style="grid-row:${r0 + 2}/span ${Math.max(...rs) - r0 + 1};grid-column:${c0 + 2}/span ${Math.max(...cs) - c0 + 1}">${shipSVG(s.typeId, s.cells)}</span>`;
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const { cls = '', name = '', disabled = false } = cellFn(r, c);
      const aria = `${cellName(r, c)}${name ? `, ${name}` : ''}`;
      h += interactive
        ? `<button class="cell ${cls}" style="${at(r, c)}" data-r="${r}" data-c="${c}" aria-label="${esc(aria)}" ${disabled ? 'aria-disabled="true"' : ''}></button>`
        : `<span class="cell ${cls}" style="${at(r, c)}" data-r="${r}" data-c="${c}" role="gridcell" aria-label="${esc(aria)}"></span>`;
    }
  }
  return `${h}</div>`;
}

/** The Danube between Old Town and Petržalka, Apollo bridge in the middle. */
const DECK = apolloDeckSVG();
// Distances along the river from Apollo bridge, in metres (from the OpenStreetMap build).
const LANDMARKS = {
  north: [{ x: -814, name: 'Starý most', bridge: true }, { x: -418, name: 'Eurovea' }, { x: 572, name: 'Zimný prístav' }],
  south: [{ x: -814, name: 'Starý most', bridge: true }, { x: -408, name: 'Sad Janka Kráľa' }, { x: 432, name: 'Petržalka' }],
};
const labels = (side) => LANDMARKS[side].map((l) => `<span class="place-label at${l.bridge ? ' bridge-name' : ''}" style="--x:${l.x}">${esc(l.name)}</span>`).join('');

/** The Danube between the Old Town and Petržalka, Apollo bridge in the middle. */
function sceneHTML({ own, enemy, middle = '', extra = '' }) {
  return `<div class="scene" style="--n:${state?.settings.size || 10}">
    <div class="bank north"><img class="bank-map" src="map/north.svg" alt="">${labels('north')}</div>
    <div class="river">
      ${own ? `<div class="stretch own">${own}</div>` : ''}
      ${own || enemy ? '<div class="bridge-band" aria-hidden="true"><span>Most Apollo</span></div>' : ''}
      ${enemy ? `<div class="stretch enemy ${middle}">${enemy}</div>` : ''}${extra}
    </div>
    <div class="bridge-deck" aria-hidden="true">${DECK}</div>
    <span class="bridge-label" aria-hidden="true">Most Apollo</span>
    <div class="bank south"><img class="bank-map" src="map/south.svg" alt="">${labels('south')}<span class="osm-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></span></div>
  </div>`;
}

/** Small top-down drawing of a ship (roster, tray, settings); hit cells get a fire dot. */
function hullHTML(typeId, { orientation = 0, hitKeys = null, sunk = false } = {}) {
  const shape = orientations(typeId)[orientation % orientations(typeId).length];
  const h = Math.max(...shape.map((p) => p[0])) + 1;
  const w = Math.max(...shape.map((p) => p[1])) + 1;
  let out = `<span class="hull${sunk ? ' is-sunk' : ''}" style="--w:${w};--h:${h}" aria-hidden="true">`;
  out += `<span class="hull-sprite">${shipSVG(typeId, shape)}</span>`;
  for (const [r, c] of shape) {
    if ((hitKeys && hitKeys.has(`${r},${c}`)) || sunk) out += `<i style="grid-row:${r + 1};grid-column:${c + 1}"></i>`;
  }
  return `${out}</span>`;
}

const ICON = {
  close: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  minus: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  plus: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M8 3v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  check: '<svg class="check" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const keySet = (list) => new Set(list.map(([r, c]) => `${r},${c}`));

// ---------------------------------------------------------------- render
function render() {
  document.documentElement.lang = lang;
  document.title = state ? `${signText().title} · ${t('title')}` : t('title');
  renderRail();
  renderStage();
}

function signText() {
  if (!auth) return { title: t('loginSign'), body: t('loginSignBody'), tone: 'info' };
  if (!route) return { title: t('harbour'), body: t('harbourSign'), tone: 'info' };
  if (!state) return { title: t('loading'), body: '', tone: 'info' };
  if (state.you < 0) return watchSign();
  const meIdx = state.you;
  switch (state.phase) {
    case 'waiting': return { title: t('waitingTitle'), body: t('waitingBody'), tone: 'info' };
    case 'settings': return { title: t('settingsTitle'), body: t('settingsBody'), tone: 'info' };
    case 'placement':
      return state.players[meIdx]?.ready
        ? { title: t('placementWait'), body: t('placementBody'), tone: 'stop' }
        : { title: t('placementTitle'), body: t('placementBody'), tone: 'info' };
    case 'battle':
      return state.turn === meIdx
        ? { title: t('yourShot'), body: t('yourShotBody'), tone: 'go' }
        : { title: t('theirShot'), body: t('theirShotBody'), tone: 'stop' };
    case 'over':
      return state.winner === meIdx
        ? { title: t('won'), body: t('overBody'), tone: 'go' }
        : { title: t('lost'), body: t('overBodyLost'), tone: 'stop' };
    default: return { title: '', body: '', tone: 'info' };
  }
}

/** What a watcher (no seat) is told: whose turn, or what the players are doing. */
function watchSign() {
  switch (state.phase) {
    case 'waiting': return { title: t('watching'), body: t('waitingTitle'), tone: 'info' };
    case 'settings': return { title: t('watching'), body: t('watchSettings'), tone: 'info' };
    case 'placement': return { title: t('watching'), body: t('watchPlacement'), tone: 'info' };
    case 'battle': return { title: t('playerShoots')(playerName(state.turn)), body: t('watchBody'), tone: 'info' };
    case 'over': return { title: t('playerWon')(playerName(state.winner)), body: t('watchBody'), tone: 'go' };
    default: return { title: t('watching'), body: '', tone: 'info' };
  }
}

function renderRail() {
  const sign = signText();
  $('#sign').dataset.tone = sign.tone;
  $('#sign-title').textContent = sign.title;
  $('#sign-body').textContent = sign.body;
  $('#conn').hidden = connected || !auth;
  $('#conn').textContent = t('reconnecting');

  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === lang));
  $('#sound').setAttribute('aria-pressed', String(ui.sound));
  $('#sound').setAttribute('aria-label', t('soundLabel'));
  $('#sound').title = t(ui.sound ? 'soundOn' : 'soundOff');

  // players
  const pl = $('#players');
  if (!state || !route) { pl.innerHTML = ''; }
  else if (state.you < 0) {
    pl.innerHTML = [0, 1].map((i) => {
      const p = state.players[i];
      const status = !p ? t('waitingTitle') : !p.connected ? t('disconnected') : state.phase === 'placement' ? t(p.ready ? 'ready' : 'placing') : t('connected');
      return `<li><span class="dot ${p && p.connected ? 'on' : ''}" aria-hidden="true"></span><b>${esc(playerName(i))}</b><span>${esc(status)}</span></li>`;
    }).join('');
  } else {
    const row = (idx, isMe) => {
      const p = state.players[idx];
      let status = !p ? t('waitingTitle') : !p.connected ? t('disconnected') : t('connected');
      if (p && p.connected) {
        if (state.phase === 'settings' && p.confirmed) status = t('confirmedSettings');
        if (state.phase === 'placement') status = p.ready ? t('ready') : t('placing');
        if (state.phase === 'over' && p.wantsRematch && idx !== state.you) status = t('rematchThem');
      }
      const live = p && p.connected;
      return `<li><span class="dot ${live ? 'on' : ''}" aria-hidden="true"></span><b>${esc(p ? p.name : t('opponent'))}${isMe ? ` <small>${esc(t('youShort'))}</small>` : ''}</b><span>${esc(status)}</span></li>`;
    };
    pl.innerHTML = row(state.you, true) + row(1 - state.you, false);
  }

  // roster
  const roster = $('#roster');
  const seated = route && state && state.you >= 0;
  const inPlay = seated && (state.phase === 'battle' || state.phase === 'over');
  const placing = seated && state.phase === 'placement';
  const watching = route && state && state.you < 0;
  roster.hidden = !inPlay && !placing && !watching;
  roster.className = placing ? 'roster tray' : 'roster';
  if (watching) roster.innerHTML = watchRosterHTML();
  if (inPlay) roster.innerHTML = rosterHTML();
  if (placing) roster.innerHTML = trayPanelHTML();

  $('#leave').hidden = !route || !state || state.you < 0;
  $('#leave').textContent = t('leave');
  $('#to-lobby').hidden = !auth || !route;
  $('#to-lobby').textContent = t('backToHarbour');
  $('#room').hidden = !route || !state;
  $('#room').textContent = route && state ? state.name : '';
  $('#who').hidden = !auth || !!route;
  $('#who').textContent = auth ? auth.user.name : '';
  $('#logout').hidden = !auth || !!route;
  $('#logout').textContent = t('signOut');
}

function rosterHTML() {
  // Enemy fleet: afloat types stay plain; sunk ships stay listed, struck and stamped.
  const sunk = state.enemy?.sunk || [];
  const left = state.enemy?.fleetLeft || [];
  const enemy = [...left.map((id) => ({ id, sunk: false })), ...sunk.map((s) => ({ id: s.typeId, sunk: true }))]
    .sort((a, b) => SHIP_TYPES.findIndex((x) => x.id === a.id) - SHIP_TYPES.findIndex((x) => x.id === b.id) || a.sunk - b.sunk);
  const mine = (state.me?.ships || []).map((s) => {
    const shape = orientations(s.typeId)[s.orientation % orientations(s.typeId).length];
    // map hits back into the shape's local frame
    const hitKeys = new Set(s.hits.map((k) => { const [r, c] = k.split(',').map(Number); return `${r - s.row},${c - s.col}`; }));
    return { id: s.typeId, orientation: s.orientation, hitKeys, sunk: s.hits.length === shape.length };
  });
  const li = (x, mineSide) => `<li class="${x.sunk ? 'is-sunk' : ''}">${hullHTML(x.id, mineSide ? { orientation: 0, hitKeys: x.hitKeys && remapHits(x), sunk: x.sunk } : { sunk: x.sunk })}<span class="ship-name">${esc(shipName(x.id))}</span>${x.sunk ? `<span class="stamp">${esc(t('sunkStamp')(TYPE_BY_ID[x.id].gender))}</span>` : ''}</li>`;
  return `<div><h2>${esc(t('enemyFleet'))}</h2><ul>${enemy.map((x) => li(x, false)).join('')}</ul></div>
    <div class="mine"><h2>${esc(t('yourFleet'))}</h2><ul>${mine.map((x) => li(x, true)).join('')}</ul></div>`;
}

/** Hull drawings use orientation 0; translate hit positions from the placed orientation. */
function remapHits(x) {
  const shapes = orientations(x.id);
  const placed = shapes[x.orientation % shapes.length];
  const base = shapes[0];
  // Cells are sorted the same way in every orientation of a straight or square ship;
  // for other shapes we fall back to filling the same count from the start.
  const out = new Set();
  placed.forEach(([r, c], i) => { if (x.hitKeys.has(`${r},${c}`)) out.add(`${base[i][0]},${base[i][1]}`); });
  return out;
}

function renderStage() {
  const stage = $('#stage');
  const focusKey = document.activeElement?.dataset?.r !== undefined ? `${document.activeElement.closest('.grid')?.id}:${document.activeElement.dataset.r},${document.activeElement.dataset.c}` : null;
  const focusId = document.activeElement?.id;

  // keep what someone is typing when the page redraws around them
  const typed = [...stage.querySelectorAll('input[id]:not([readonly])')]
    .filter((i) => i.type !== 'radio' && i.type !== 'checkbox')
    .map((i) => [i.id, i.value, i.selectionStart, i.selectionEnd]);

  if (!auth) stage.innerHTML = loginHTML();
  else if (!route) stage.innerHTML = lobbyHTML();
  else if (!state) stage.innerHTML = '';
  else if (state.you < 0) stage.innerHTML = watchHTML();
  else stage.innerHTML = ({
    waiting: waitingHTML, settings: settingsHTML, placement: placementHTML, battle: battleHTML, over: battleHTML,
  })[state.phase]();
  stage.dataset.phase = !auth ? 'login' : !route ? 'lobby' : state?.you < 0 ? 'watch' : state?.phase || '';
  for (const [id, v, s0, s1] of typed) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.value = v;
    if (el === document.activeElement) try { el.setSelectionRange(s0, s1); } catch { /* not a text input */ }
  }

  if (focusKey) {
    const [gid, rc] = focusKey.split(':');
    const [r, c] = rc.split(',');
    $(`#${gid} [data-r="${r}"][data-c="${c}"]`)?.focus();
  } else if (focusId) document.getElementById(focusId)?.focus();
  if (state?.phase === 'placement' && state.you >= 0) updatePreview();
}

// ---- waiting
function waitingHTML() {
  const own = `<div class="board-head"><h2>${esc(t('yourFleet'))}</h2></div>${gridHTML('preview-grid', state.settings.size, () => ({}), { label: t('yourFleet') })}`;
  const card = `<div class="share-card">
      <h2>${esc(t('waitingTitle'))}</h2>
      <p>${esc(t('waitingBody'))}</p>
      <div class="share"><input id="share-link" readonly value="${esc(location.href)}" aria-label="${esc(t('copyLink'))}"><button id="copy" class="btn primary">${esc(ui.copied ? t('copied') : t('copyLink'))}</button></div>
    </div>`;
  return sceneHTML({ own, enemy: null, extra: card });
}

const playerName = (i) => state?.players[i]?.name || t('player')(i + 1);

/** A watcher's view of player i's waters: every shot fired at them, ships only once sunk (or at the end). */
function watchBoardHTML(i) {
  const b = state.spectate?.[i];
  const size = state.settings.size;
  const over = state.phase === 'over';
  const shots = new Map((b?.incoming || []).map(([r, c, v]) => [`${r},${c}`, v]));
  const sunkCells = new Set();
  const autoWater = new Set();
  for (const s of b?.sunk || []) {
    s.cells.forEach(([r, c]) => sunkCells.add(`${r},${c}`));
    s.halo.forEach(([r, c]) => autoWater.add(`${r},${c}`));
  }
  const afloat = over && b?.ships ? b.ships.filter((x) => !b.sunk.some((y) => JSON.stringify(y.cells) === JSON.stringify(x.cells))) : [];
  const revealed = new Set(afloat.flatMap((x) => x.cells.map(([r, c]) => `${r},${c}`)));
  const ls = state.lastShot;
  const grid = gridHTML(`watch-${i}`, size, (r, c) => {
    const k = `${r},${c}`;
    const shot = shots.get(k);
    let cls = '';
    let name = '';
    if (shot === 'hit') { cls = sunkCells.has(k) ? 'sunk' : 'hit'; name = t(sunkCells.has(k) ? 'legendSunk' : 'legendHit'); }
    else if (shot === 'miss') { cls = 'miss'; name = t('legendMiss'); }
    else if (autoWater.has(k)) { cls = 'auto'; name = t('legendAuto'); }
    if (!shot && revealed.has(k)) { cls += ' revealed'; name = t('legendShip'); }
    if (ls && ls.by !== i && ls.r === r && ls.c === c) cls += ' last';
    return { cls, name };
  }, {
    label: playerName(i),
    sprites: [
      ...(b?.sunk || []).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-sunk' })),
      ...afloat.map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-revealed' })),
    ],
  });
  const hits = (b?.incoming || []).filter((x) => x[2] === 'hit').length;
  const underFire = state.phase === 'battle' && state.turn !== i;
  return `<div class="board-head"><h2 class="${underFire ? 'under-fire' : ''}">${esc(playerName(i))}</h2><span class="tally">${esc(t('shotsAt'))} <b>${(b?.incoming || []).length}</b> · ${esc(t('hits'))} <b>${hits}</b></span></div>${grid}`;
}

function watchHTML() {
  return `<div class="battle watch ${state.phase === 'over' ? 'is-over' : ''}">${sceneHTML({ own: watchBoardHTML(0), enemy: watchBoardHTML(1) })}</div>`;
}

/** Rail for a watcher: what they can see, and each fleet's afloat / sunk ships. */
function watchRosterHTML() {
  const fleet = (i) => {
    const b = state.spectate?.[i];
    if (!b?.fleetLeft) return '';
    const list = [...b.fleetLeft.map((id) => ({ id, sunk: false })), ...b.sunk.map((s) => ({ id: s.typeId, sunk: true }))]
      .sort((x, y) => SHIP_TYPES.findIndex((s) => s.id === x.id) - SHIP_TYPES.findIndex((s) => s.id === y.id) || x.sunk - y.sunk);
    return `<div><h2>${esc(playerName(i))}</h2><ul>${list.map((x) => `<li class="${x.sunk ? 'is-sunk' : ''}">${hullHTML(x.id, { sunk: x.sunk })}<span class="ship-name">${esc(shipName(x.id))}</span>${x.sunk ? `<span class="stamp">${esc(t('sunkStamp')(TYPE_BY_ID[x.id].gender))}</span>` : ''}</li>`).join('')}</ul></div>`;
  };
  const canSit = state.phase === 'waiting' && state.players.some((p) => !p);
  return `<p class="watch-note">${esc(t('watchNote'))}</p>${canSit ? `<button class="btn primary wide" data-open="${esc(route)}" data-sit="1">${esc(t('joinGame'))}</button>` : ''}${fleet(0)}${fleet(1)}`;
}

// ---- sign in
function loginHTML() {
  const card = `<div class="notice login"><form id="login-form" class="panel" novalidate>
      <h1>${esc(t('loginTitle'))}</h1>
      <p>${esc(t('loginLead'))}</p>
      <label class="field"><span>${esc(t('name'))}</span><input id="login-name" name="name" autocomplete="username" maxlength="20" autocapitalize="words" spellcheck="false" required></label>
      <label class="field"><span>${esc(t('password'))}</span><input id="login-pass" name="password" type="password" autocomplete="current-password" maxlength="200" required></label>
      ${ui.loginError ? `<p class="form-error" role="alert">${esc(ui.loginError)}</p>` : ''}
      <button class="btn primary wide" type="submit" ${ui.loginBusy ? 'disabled' : ''}>${esc(t('signIn'))}</button>
      <p class="fine">${esc(t('loginNote'))}</p>
    </form></div>`;
  return sceneHTML({ own: null, enemy: null, extra: card });
}

// ---- harbour (lobby)
function lobbyHTML() {
  const board = `<section class="harbour" aria-labelledby="harbour-title">
      <header class="harbour-head">
        <div><h1 id="harbour-title">${esc(t('harbour'))}</h1><p>${esc(t('harbourLead'))}</p></div>
        <form id="create-form" class="create">
          <label class="field"><span>${esc(t('roomName'))}</span><input id="new-room" name="name" maxlength="30" placeholder="${esc(t('roomNamePh'))}" autocomplete="off"></label>
          <button class="btn primary" type="submit">${esc(t('newGame'))}</button>
        </form>
      </header>
      <div id="lobby-list">${lobbyListHTML()}</div>
    </section>`;
  return sceneHTML({ own: null, enemy: null, extra: board });
}

function renderLobbyList() {
  const el = document.getElementById('lobby-list');
  if (el && auth && !route) el.innerHTML = lobbyListHTML(); else render();
}

function berthStatus(r, seat) {
  const P = t('phaseLabel');
  if (seat >= 0) {
    if (r.phase === 'battle') return r.turn === seat ? ['go', t('yourTurnShort')] : ['stop', t('theirTurnShort')];
    if (r.phase === 'over') return ['done', r.winner === seat ? t('youWonShort') : t('youLostShort')];
    if (r.phase === 'waiting') return ['info', t('waitingForOpponent')];
    return ['info', P[r.phase]];
  }
  if (r.phase === 'waiting' && r.players.some((p) => !p)) return ['go', t('seatFree')];
  return [r.phase === 'over' ? 'done' : 'info', P[r.phase]];
}

function berthHTML(r) {
  const me = auth.user.id;
  const seat = r.players.findIndex((p) => p && p.userId === me);
  const [tone, status] = berthStatus(r, seat);
  const crew = (p) => (p
    ? `<span class="crew${p.connected ? ' on' : ''}"><span class="dot${p.connected ? ' on' : ''}" aria-hidden="true"></span>${esc(p.name)}${p.userId === me ? ` <small>${esc(t('youShort'))}</small>` : ''}</span>`
    : `<span class="crew free">${esc(t('freeSeat'))}</span>`);
  const free = r.phase === 'waiting' && r.players.some((p) => !p);
  const actions = seat >= 0
    ? `<button class="btn primary" data-open="${esc(r.id)}">${esc(t(r.phase === 'over' ? 'openGame' : 'continueGame'))}</button>`
    : `${free ? `<button class="btn primary" data-open="${esc(r.id)}" data-sit="1">${esc(t('joinGame'))}</button>` : ''}<button class="btn" data-open="${esc(r.id)}" data-sit="0">${esc(t('watchGame'))}</button>`;
  const others = r.players.some((p) => p && p.userId !== me);
  const canDelete = r.ownerId === me && (!others || r.phase === 'over');
  const meta = [`${r.size} × ${r.size}`, r.round > 1 ? t('roundN')(r.round) : '', r.watchers ? t('watchersN')(r.watchers) : ''].filter(Boolean).join(' · ');
  return `<li class="berth" data-tone="${tone}">
      <div class="berth-name"><b>${esc(r.name)}</b><span>${esc(meta)}</span></div>
      <div class="berth-crew">${crew(r.players[0])}<i>${esc(t('versus'))}</i>${crew(r.players[1])}</div>
      <div class="berth-status"><span class="lamp" aria-hidden="true"></span>${esc(status)}</div>
      <div class="berth-act">${actions}${canDelete ? `<button class="icon-btn" data-delete="${esc(r.id)}" data-name="${esc(r.name)}" aria-label="${esc(t('deleteGame'))}: ${esc(r.name)}" title="${esc(t('deleteGame'))}">${ICON.close}</button>` : ''}</div>
    </li>`;
}

function lobbyListHTML() {
  if (!lobby) return `<p class="harbour-empty">${esc(connected ? t('loading') : t('reconnecting'))}</p>`;
  const me = auth.user.id;
  const seatOf = (r) => r.players.findIndex((p) => p && p.userId === me);
  const urgency = (r) => {
    const s = seatOf(r);
    if (r.phase === 'battle' && r.turn === s) return 0;
    if (r.phase === 'over') return 3;
    return r.phase === 'battle' ? 2 : 1;
  };
  const mine = lobby.filter((r) => seatOf(r) >= 0).sort((x, y) => urgency(x) - urgency(y) || y.updatedAt - x.updatedAt);
  const free = (r) => (r.phase === 'waiting' && r.players.some((p) => !p) ? 0 : r.phase === 'over' ? 2 : 1);
  const others = lobby.filter((r) => seatOf(r) < 0).sort((x, y) => free(x) - free(y) || y.updatedAt - x.updatedAt);
  const section = (title, rooms, empty) => `<section class="berths"><h2>${esc(title)} <span>${rooms.length}</span></h2>${rooms.length ? `<ul>${rooms.map(berthHTML).join('')}</ul>` : `<p class="harbour-empty">${esc(empty)}</p>`}</section>`;
  return section(t('yourGames'), mine, t('noYourGames')) + section(t('otherGames'), others, t('noOtherGames'));
}

// ---- settings
function diffSettings(a, b) {
  const out = [];
  if (a.size !== b.size) out.push(`${t('gridSize')}: ${a.size}×${a.size} → ${b.size}×${b.size}`);
  for (const ty of SHIP_TYPES) if ((a.fleet[ty.id] || 0) !== (b.fleet[ty.id] || 0)) out.push(`${ty.name[lang]}: ${a.fleet[ty.id] || 0} → ${b.fleet[ty.id] || 0}`);
  if (a.hitAgain !== b.hitAgain) out.push(`${t('turnRule')}: ${b.hitAgain ? t('hitAgain') : t('strictTurns')}`);
  return out;
}

function settingsHTML() {
  const s = state.settings;
  const d = ui.draftSettings;
  const me = state.players[state.you];
  const opp = state.players[1 - state.you];
  const dirty = JSON.stringify(s) !== JSON.stringify(d);
  const prop = state.proposal;
  const theirs = prop && prop.by !== state.you;
  const locked = !!prop;
  const n = fleetList(d.fleet).length;

  const proposalBox = prop ? `<div class="proposal ${theirs ? 'theirs' : 'mine'}" role="status">
      <h2>${esc(theirs ? t('proposalFromThem') : t('proposalFromYou'))}</h2>
      <ul>${diffSettings(s, prop.settings).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      <div class="actions">${theirs
        ? `<button class="btn primary" id="accept">${esc(t('accept'))}</button><button class="btn" id="decline">${esc(t('decline'))}</button>`
        : `<button class="btn" id="withdraw">${esc(t('withdraw'))}</button>`}</div>
    </div>` : '';

  const fleetRows = SHIP_TYPES.map((ty) => {
    const v = d.fleet[ty.id] || 0;
    const changed = v !== (s.fleet[ty.id] || 0);
    return `<li class="${v ? '' : 'is-zero'}${changed ? ' is-changed' : ''}">
      ${hullHTML(ty.id)}
      <span class="ship-name">${esc(ty.name[lang])}<small>${esc(t('cells')(ty.cells.length))}</small></span>
      <span class="stepper">
        <button class="step" data-ship="${ty.id}" data-delta="-1" aria-label="${esc(t('fewer'))}: ${esc(ty.name[lang])}" ${locked || v <= 0 ? 'disabled' : ''}>${ICON.minus}</button>
        <output aria-live="polite">${v}</output>
        <button class="step" data-ship="${ty.id}" data-delta="1" aria-label="${esc(t('more'))}: ${esc(ty.name[lang])}" ${locked || v >= LIMITS.maxPerType ? 'disabled' : ''}>${ICON.plus}</button>
      </span></li>`;
  }).join('');

  return sceneHTML({ own: null, enemy: null, extra: `<div class="notice"><section class="panel settings">
    <div class="settings-head">
      <h1>${esc(t('settingsTitle'))}</h1>
      <p>${esc(t('settingsBody'))}</p>
    </div>
    ${proposalBox}
    <div class="settings-body">
      <fieldset class="fleet" ${locked ? 'disabled' : ''}>
        <legend>${esc(t('fleet'))} <small>${esc(t('ships')(n))} · ${esc(t('cells')(fleetCellCount(d.fleet)))}</small></legend>
        <ul>${fleetRows}</ul>
      </fieldset>
      <div class="settings-side">
        <fieldset class="${d.size !== s.size ? 'is-changed' : ''}" ${locked ? 'disabled' : ''}>
          <legend>${esc(t('gridSize'))}</legend>
          <span class="stepper big">
            <button class="step" id="size-dec" aria-label="${esc(t('gridSmaller'))}" ${locked || d.size <= LIMITS.minSize ? 'disabled' : ''}>${ICON.minus}</button>
            <output>${d.size} × ${d.size}</output>
            <button class="step" id="size-inc" aria-label="${esc(t('gridLarger'))}" ${locked || d.size >= LIMITS.maxSize ? 'disabled' : ''}>${ICON.plus}</button>
          </span>
        </fieldset>
        <fieldset class="${d.hitAgain !== s.hitAgain ? 'is-changed' : ''}" ${locked ? 'disabled' : ''}>
          <legend>${esc(t('turnRule'))}</legend>
          <label class="radio"><input type="radio" name="turn" value="strict" ${!d.hitAgain ? 'checked' : ''}> ${esc(t('strictTurns'))}</label>
          <label class="radio"><input type="radio" name="turn" value="again" ${d.hitAgain ? 'checked' : ''}> ${esc(t('hitAgain'))}</label>
          <p class="rule-note">${esc(t('noTouch'))}</p>
        </fieldset>
      </div>
    </div>
    <div class="actions bar">
      ${dirty && !locked
        ? `<button class="btn primary" id="propose">${esc(t('propose'))}</button><button class="btn" id="discard">${esc(t('resetDraft'))}</button>`
        : me.confirmed
          ? `<span class="pending">${esc(t('waitingConfirm'))}</span>`
          : `<button class="btn primary" id="confirm" ${locked ? 'disabled' : ''}>${esc(t('confirm'))}</button>`}
      ${opp?.confirmed ? `<span class="note">${esc(t('opponent'))}: ${esc(t('confirmedSettings'))}</span>` : ''}
    </div>
  </section></div>` });
}

// ---- placement
function placementHTML() {
  const ready = state.players[state.you]?.ready;
  const sprites = placedShips().map((x) => ({ typeId: x.typeId, cells: x.cells }));
  const grid = gridHTML('own-grid', state.settings.size, () => ({}), { interactive: !ready, label: t('yourFleet'), sprites });
  const own = `<div class="board-head"><h2>${esc(t('yourFleet'))}</h2></div>${grid}`;
  const enemy = `<div class="board-head"><h2>${esc(t('enemyWaters'))}</h2></div>${gridHTML('fog-grid', state.settings.size, () => ({}), { label: t('enemyWaters') })}`;
  return sceneHTML({ own, enemy, middle: 'fog' });
}

/** Ship tray and placement actions, shown in the rail while placing. */
function trayPanelHTML() {
  const pl = ui.placement;
  const ready = state.players[state.you]?.ready;
  const allPlaced = pl.pool.every((p) => p.placed);
  return `<h2>${esc(t('toPlace'))}</h2>
    <p class="hint">${esc(ready ? t('placementWait') : allPlaced && pl.selected === null ? t('allPlaced') : t('pickHint'))}</p>
    <div class="actions">
      ${ready
        ? `<button class="btn" id="unready">${esc(t('changePlacement'))}</button>`
        : `<button class="btn primary wide" id="done" ${allPlaced ? '' : 'disabled'}>${esc(t('done'))}</button>
           <button class="btn" id="rotate" ${pl.selected === null ? 'disabled' : ''}>${esc(t('rotate'))} <kbd>R</kbd></button>
           <button class="btn" id="random">${esc(t('random'))}</button>
           <button class="btn" id="clear">${esc(t('clear'))}</button>`}
    </div>
    <div id="tray-list">${trayHTML()}</div>`;
}

function trayHTML() {
  const pl = ui.placement;
  const ready = state.players[state.you]?.ready;
  return `<ul class="tray-list">${pl.pool.map((p, i) => `<li>
    <button class="tray-ship ${p.placed ? 'is-placed' : ''} ${pl.selected === i ? 'is-selected' : ''}" data-pool="${i}" ${ready ? 'disabled' : ''} aria-pressed="${pl.selected === i}">
      ${hullHTML(p.typeId, { orientation: pl.selected === i ? pl.orientation : 0 })}
      <span class="ship-name">${esc(shipName(p.typeId))}${ICON.check}</span>
    </button></li>`).join('')}</ul>`;
}

function renderTray() {
  const el = $('#tray-list');
  if (el) el.innerHTML = trayHTML();
  const rot = $('#rotate');
  if (rot) rot.disabled = ui.placement.selected === null;
}

function updatePreview() {
  const grid = $('#own-grid');
  if (!grid || state?.phase !== 'placement') return;
  grid.querySelectorAll('.preview, .preview-bad').forEach((el) => el.classList.remove('preview', 'preview-bad'));
  if (!ui.hover || ui.placement.selected === null) return;
  const p = previewCells(ui.hover[0], ui.hover[1]);
  const ok = canPlace(p.cells, placedShips(ui.placement.selected), state.settings.size);
  for (const [r, c] of p.cells) grid.querySelector(`[data-r="${r}"][data-c="${c}"]`)?.classList.add(ok ? 'preview' : 'preview-bad');
}

// ---- battle / over
function battleHTML() {
  const size = state.settings.size;
  const over = state.phase === 'over';
  const myTurn = state.phase === 'battle' && state.turn === state.you;
  const me = state.me || { ships: [], shots: [], marks: [], incoming: [] };

  // own board
  const ownShip = new Map();
  (me.ships || []).forEach((s) => s.cells.forEach(([r, c]) => ownShip.set(`${r},${c}`, s)));
  const incoming = new Map(me.incoming.map(([r, c, v]) => [`${r},${c}`, v]));
  const ownGrid = gridHTML('own-grid', size, (r, c) => {
    const k = `${r},${c}`;
    const s = ownShip.get(k);
    const shot = incoming.get(k);
    const sunk = s && s.hits.length === s.cells.length;
    let cls = s ? 'ship' : '';
    if (shot === 'hit') cls += sunk ? ' sunk' : ' hit';
    else if (shot === 'miss') cls += ' miss';
    if (state.lastShot && state.lastShot.by !== state.you && state.lastShot.r === r && state.lastShot.c === c) cls += ' last';
    return { cls, name: [s && shipName(s.typeId), shot && t(shot === 'hit' ? (sunk ? 'legendSunk' : 'legendHit') : 'legendMiss')].filter(Boolean).join(', ') };
  }, { label: t('yourFleet'), sprites: (me.ships || []).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: x.hits.length === x.cells.length ? 'is-sunk' : '' })) });

  // enemy board
  const shots = new Map(me.shots.map(([r, c, v]) => [`${r},${c}`, v]));
  const marks = keySet(me.marks);
  const sunkCells = new Set();
  const autoWater = new Set();
  for (const s of state.enemy?.sunk || []) {
    s.cells.forEach(([r, c]) => sunkCells.add(`${r},${c}`));
    s.halo.forEach(([r, c]) => autoWater.add(`${r},${c}`));
  }
  const revealed = new Set();
  if (over && state.enemy?.ships) state.enemy.ships.forEach((s) => s.cells.forEach(([r, c]) => revealed.add(`${r},${c}`)));

  const enemyGrid = gridHTML('enemy-grid', size, (r, c) => {
    const k = `${r},${c}`;
    const shot = shots.get(k);
    let cls = '';
    let name = '';
    if (shot === 'hit') { cls = sunkCells.has(k) ? 'sunk' : 'hit'; name = t(sunkCells.has(k) ? 'legendSunk' : 'legendHit'); }
    else if (shot === 'miss') { cls = 'miss'; name = t('legendMiss'); }
    else if (autoWater.has(k)) { cls = 'auto'; name = t('legendAuto'); }
    else if (marks.has(k)) { cls = 'mark'; name = t('legendMark'); }
    if (!shot && revealed.has(k)) { cls += ' revealed'; name = t('legendShip'); }
    if (state.lastShot && state.lastShot.by === state.you && state.lastShot.r === r && state.lastShot.c === c) cls += ' last';
    return { cls, name, disabled: !!shot || over };
  }, {
    interactive: true,
    label: t('enemyWaters'),
    sprites: [
      ...(state.enemy?.sunk || []).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-sunk' })),
      ...(over && state.enemy?.ships ? state.enemy.ships.filter((x) => !(state.enemy.sunk || []).some((y) => JSON.stringify(y.cells) === JSON.stringify(x.cells))).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-revealed' })) : []),
    ],
  });

  const hits = me.shots.filter((x) => x[2] === 'hit').length;
  const legend = [['ship', 'legendShip'], ['hit', 'legendHit'], ['sunk', 'legendSunk'], ['miss', 'legendMiss'], ['mark', 'legendMark'], ['auto', 'legendAuto']]
    .map(([cls, k]) => `<li><span class="cell ${cls}" aria-hidden="true"></span>${esc(t(k))}</li>`).join('');

  const enemy = `<div class="board-head">
        <h2>${esc(t('enemyWaters'))}</h2>
        <span class="tally">${esc(t('shots'))} <b>${me.shots.length}</b> · ${esc(t('hits'))} <b>${hits}</b></span>
      </div>
      ${enemyGrid}
      <div class="board-foot">
        ${over
          ? (state.players[state.you]?.wantsRematch ? `<span class="pending">${esc(t('rematchWait'))}</span>` : `<button class="btn primary" id="rematch">${esc(t('rematch'))}</button>`)
          : `<div class="segmented" role="radiogroup" aria-label="${esc(t('modeShoot'))} / ${esc(t('modeMark'))}">
              <button role="radio" data-mode="shoot" aria-checked="${ui.battleMode === 'shoot'}">${esc(t('modeShoot'))}</button>
              <button role="radio" data-mode="mark" aria-checked="${ui.battleMode === 'mark'}">${esc(t('modeMark'))} <kbd>M</kbd></button>
            </div>
            <span class="hint">${esc(t('markHint'))}</span>`}
      </div>`;
  const own = `<div class="board-head"><h2>${esc(t('yourFleet'))}</h2></div>${ownGrid}
      <details class="legend"><summary>${esc(t('legend'))}</summary><ul>${legend}</ul></details>`;
  return `<div class="battle ${myTurn ? 'my-turn' : ''} ${over ? 'is-over' : ''} ${ui.battleMode === 'mark' ? 'mode-mark' : ''}">${sceneHTML({ own, enemy })}</div>`;
}

// ---------------------------------------------------------------- events
document.addEventListener('pointerdown', unlockAudio, { passive: true });

document.addEventListener('click', (e) => {
  const el = e.target.closest('button, [data-lang]');
  if (!el) return;
  if (el.dataset.lang) { lang = el.dataset.lang; localStorage.setItem('lode-lang', lang); render(); return; }
  if (el.dataset.open) { go(el.dataset.open, { sit: el.dataset.sit !== '0' }); return; }
  if (el.dataset.delete) { if (confirm(t('deleteConfirm')(el.dataset.name))) send({ type: 'delete', room: el.dataset.delete }); return; }
  if (el.id === 'to-lobby') { go(null); return; }
  if (el.id === 'sound') { ui.sound = !ui.sound; localStorage.setItem('lode-sound', ui.sound ? 'on' : 'off'); render(); return; }
  if (el.id === 'logout') { signOut(); return; }
  if (!state) return;

  switch (el.id) {
    case 'copy':
      navigator.clipboard?.writeText(location.href).then(() => { ui.copied = true; render(); setTimeout(() => { ui.copied = false; render(); }, 1800); });
      $('#share-link')?.select();
      return;
    case 'leave': if (confirm(t('leaveConfirm'))) { send({ type: 'leave' }); go(null); } return;
    case 'propose': send({ type: 'propose', settings: ui.draftSettings }); return;
    case 'discard': ui.draftSettings = structuredClone(state.settings); render(); return;
    case 'confirm': send({ type: 'confirm' }); return;
    case 'accept': send({ type: 'answer', accept: true }); return;
    case 'decline': case 'withdraw': send({ type: 'answer', accept: false }); return;
    case 'size-dec': case 'size-inc':
      ui.draftSettings.size = Math.min(LIMITS.maxSize, Math.max(LIMITS.minSize, ui.draftSettings.size + (el.id === 'size-inc' ? 1 : -1)));
      render(); return;
    case 'rotate': rotate(); return;
    case 'random': randomize(); return;
    case 'clear': clearPlacement(); return;
    case 'done': submitPlacement(); return;
    case 'unready': send({ type: 'unready' }); return;
    case 'rematch': send({ type: 'rematch' }); return;
    default: break;
  }
  if (el.dataset.ship) {
    const f = ui.draftSettings.fleet;
    f[el.dataset.ship] = Math.min(LIMITS.maxPerType, Math.max(0, (f[el.dataset.ship] || 0) + Number(el.dataset.delta)));
    render();
    return;
  }
  if (el.dataset.pool !== undefined) {
    const pl = ui.placement;
    const i = Number(el.dataset.pool);
    if (pl.pool[i].placed) { pl.orientation = pl.pool[i].placed.orientation; pl.pool[i].placed = null; savePlacement(); }
    else if (pl.selected === i) { pl.selected = null; render(); return; }
    pl.selected = i;
    render();
    return;
  }
  if (el.dataset.mode) { ui.battleMode = el.dataset.mode; render(); return; }
  if (el.classList.contains('cell')) onCell(el, e.type);
});

function onCell(el, kind) {
  const r = Number(el.dataset.r);
  const c = Number(el.dataset.c);
  const gid = el.closest('.grid').id;
  if (state.phase === 'placement' && gid === 'own-grid') { ui.hover = [r, c]; placeAt(r, c); return; }
  if (gid !== 'enemy-grid' || state.phase !== 'battle') return;
  if (el.getAttribute('aria-disabled') === 'true') return;
  if (kind === 'mark' || ui.battleMode === 'mark') { send({ type: 'mark', r, c }); return; }
  if (state.turn !== state.you) { toast(t('errors').not_your_turn, 'error'); return; }
  if (el.classList.contains('mark') || el.classList.contains('auto')) {
    // shooting at a cell you marked as water is allowed, but it's almost certainly a slip
    el.classList.add('nudge');
  }
  send({ type: 'shoot', r, c });
}

document.addEventListener('submit', (e) => {
  if (e.target.id === 'login-form') {
    e.preventDefault();
    const f = new FormData(e.target);
    const name = String(f.get('name') || '').trim();
    const password = String(f.get('password') || '');
    if (name.length < 2) { ui.loginError = t('loginErrors').bad_name; render(); document.getElementById('login-name')?.focus(); return; }
    if (password.length < 6) { ui.loginError = t('loginErrors').bad_password; render(); document.getElementById('login-pass')?.focus(); return; }
    signIn(name, password);
  }
  if (e.target.id === 'create-form') {
    e.preventDefault();
    send({ type: 'create', name: new FormData(e.target).get('name') });
    e.target.reset();
  }
});

document.addEventListener('change', (e) => {
  if (e.target.name === 'turn' && ui.draftSettings) {
    ui.draftSettings.hitAgain = e.target.value === 'again';
    render();
  }
});

document.addEventListener('contextmenu', (e) => {
  const cell = e.target.closest('.cell[data-r]');
  if (!cell || !state || state.you < 0) return;
  if (state.phase === 'placement') { e.preventDefault(); rotate(); return; }
  if (state.phase === 'battle' && cell.closest('#enemy-grid')) { e.preventDefault(); onCell(cell, 'mark'); }
});

document.addEventListener('pointerover', (e) => {
  if (state?.phase !== 'placement') return;
  const cell = e.target.closest('#own-grid .cell[data-r]');
  ui.hover = cell ? [Number(cell.dataset.r), Number(cell.dataset.c)] : null;
  updatePreview();
});
document.addEventListener('focusin', (e) => {
  if (state?.phase !== 'placement') return;
  const cell = e.target.closest('#own-grid .cell[data-r]');
  if (cell) { ui.hover = [Number(cell.dataset.r), Number(cell.dataset.c)]; updatePreview(); }
});

document.addEventListener('keydown', (e) => {
  if (!state || state.you < 0 || e.target.closest?.('input, textarea')) return;
  const cell = e.target.closest?.('.cell[data-r]');
  if (cell && e.key.startsWith('Arrow')) {
    const grid = cell.closest('.grid');
    let r = Number(cell.dataset.r), c = Number(cell.dataset.c);
    const n = state.settings.size;
    if (e.key === 'ArrowUp') r = Math.max(0, r - 1);
    if (e.key === 'ArrowDown') r = Math.min(n - 1, r + 1);
    if (e.key === 'ArrowLeft') c = Math.max(0, c - 1);
    if (e.key === 'ArrowRight') c = Math.min(n - 1, c + 1);
    grid.querySelector(`[data-r="${r}"][data-c="${c}"]`)?.focus();
    e.preventDefault();
    return;
  }
  if (state.phase === 'placement' && (e.key === 'r' || e.key === 'R')) { rotate(); e.preventDefault(); }
  if (state.phase === 'battle' && (e.key === 'm' || e.key === 'M')) {
    if (cell && cell.closest('#enemy-grid')) onCell(cell, 'mark');
    else { ui.battleMode = ui.battleMode === 'mark' ? 'shoot' : 'mark'; render(); }
  }
});

render();
connect();
