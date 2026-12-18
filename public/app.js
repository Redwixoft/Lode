import { STRINGS } from './i18n.js';
import { shipSVG, fitShape } from './scene.js';
import { PLACES, placeById, validPlace } from './shared/places.js';
import {
  shotEffect, unlockAudio, burst, banner, shake, torpedoRun, sweep, playSound,
} from './fx.js';
import {
  SHIP_TYPES, TYPE_BY_ID, LIMITS, fleetList, fleetCellCount, orientations, shipCells, canPlace, randomPlacement,
  DECOY, WEAPONS, FIRED_WEAPONS, arsenalOf, bombCells, torpedoPath, randomCells, TURN_TIMES,
} from './shared/rules.js';

// ---------------------------------------------------------------- setup
const AUTH_KEY = 'lode-auth';
// Each tab keeps its own sign-in (two players can share one browser); new tabs start with the last one used.
let auth = JSON.parse(sessionStorage.getItem(AUTH_KEY) || localStorage.getItem(AUTH_KEY) || 'null'); // { token, user: { id, name } }
if (auth) sessionStorage.setItem(AUTH_KEY, JSON.stringify(auth));
const readParam = (name) => (new URLSearchParams(location.search).get(name) || '').replace(/[^\w-]/g, '') || null;
const readRoute = () => readParam('room');
let route = readRoute(); // room id, or null for the harbour (lobby)
let playerRoute = route ? null : readParam('player'); // a player's logbook (profile), shown instead of the harbour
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
  torpedoDir: 'right', // the torpedo starts from the left edge and runs right, or the reverse
  aim: null, // [r, c] under the pointer on the enemy board while a weapon is chosen
  profile: null, // the logbook being shown
  account: { busy: false, error: null, done: null }, // the password and delete-account forms in your logbook
  resultHidden: null, // "room:round" whose result card was put aside to look at the boards
  achOpen: false, // the achievements list in a logbook, folded away until opened
  newPlace: validPlace(localStorage.getItem('lode-place')), // battlefield picked for the next new game
};
let clockOffset = 0; // server time minus this device's time, for the turn countdown
const touchFirst = matchMedia('(pointer: coarse)').matches;
const COMPUTER_ID = 'computer';
const WEAPON_MODES = new Set(FIRED_WEAPONS);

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
      case 'profile': if (msg.profile.id === playerRoute) { ui.profile = msg.profile; render(); } break;
      case 'achievements': announceAchievements(msg.ids); break;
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
  else {
    send({ type: 'lobby' });
    if (playerRoute) send({ type: 'profile', user: playerRoute });
  }
  sitOnOpen = false;
}

function go(roomId, { sit = true, replace = false, player = null } = {}) {
  if (roomId !== route) { state = null; lastShotSeen = null; ui.placement = null; ui.copied = false; }
  route = roomId;
  playerRoute = roomId ? null : player;
  if (ui.profile?.id !== playerRoute) ui.profile = null;
  const url = roomId ? `?room=${encodeURIComponent(roomId)}` : player ? `?player=${encodeURIComponent(player)}` : location.pathname;
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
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
  const p = r ? null : readParam('player');
  if (r === route && p === playerRoute) return;
  state = null; lastShotSeen = null; ui.placement = null;
  route = r;
  playerRoute = p;
  if (ui.profile?.id !== p) ui.profile = null;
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
  if (s.now) clockOffset = s.now - Date.now();
  if (!prev || prev.phase !== s.phase || JSON.stringify(prev.settings) !== JSON.stringify(s.settings)) {
    ui.draftSettings = structuredClone(s.settings);
  }
  if (s.phase === 'placement' && s.you >= 0) ensurePlacement();
  if (s.phase === 'battle' && prev?.phase !== 'battle') ui.battleMode = 'shoot';
  if (WEAPON_MODES.has(ui.battleMode) && !(s.me?.left?.[ui.battleMode] > 0)) ui.battleMode = 'shoot';
  const fx = announceAction(s);
  render();
  if (fx) playAction(fx);
}

// ---------------------------------------------------------------- announcements
const isHit = (x) => x.result === 'hit' || x.result === 'sunk';
/** Who did it, for texts: true = you, false = your opponent, or a player's name for watchers. */
const whoOf = (e) => (state.you < 0 ? playerName(e.by) : e.by === state.you);
const toneOf = (e) => (state.you < 0 ? 'watch' : e.by === state.you ? 'mine' : 'theirs');
/** The board an event landed on: the waters of the player who did not act. */
const gridOf = (e) => document.getElementById(state.you < 0 ? `watch-${1 - e.by}` : e.by === state.you ? 'enemy-grid' : 'own-grid');
const cellOf = (grid, r, c) => grid?.querySelector(`[data-r="${r}"][data-c="${c}"]`);
const boardOf = (grid) => grid?.closest('.stretch') || grid;
const sunkNames = (cells) => cells.filter((x) => x.result === 'sunk').map((x) => shipName(x.typeId).toLowerCase());

/** The one-line shot log in the rail, for any action. */
function actionText(e) {
  const who = whoOf(e);
  const first = e.cells[0];
  const hits = e.cells.filter(isHit).length;
  const sunk = sunkNames(e.cells);
  const extra = sunk.length ? ` · ${sunk.join(', ')}` : '';
  switch (e.weapon) {
    case 'bomb': return t('logBomb')(who, cellName(e.area[0], e.area[1]), t('hitsN')(hits)) + extra;
    case 'torpedo': {
      const end = e.cells[e.cells.length - 1];
      const res = end && end.result !== 'miss' ? `${cellName(end.r, end.c)} ${t(end.result === 'sunk' ? 'legendSunk' : 'legendHit')}` : t('torpedoWater');
      return t('logTorpedo')(who, ROWS[e.row], res) + extra;
    }
    case 'seeker': return t('logSeeker')(who, e.col + 1, e.count);
    case 'timeout': return t('logTimeout')(who);
    case 'mine': return `${state.you < 0 ? `${playerName(e.by)}: ` : ''}${t('logMines')}: ${t('hitsN')(hits)}${extra}`;
    default: {
      const cell = cellName(first.r, first.c);
      const g = first.typeId ? TYPE_BY_ID[first.typeId].gender : null;
      if (who !== true && who !== false) {
        const what = first.result === 'miss' ? t('legendMiss') : first.result === 'sunk' ? `${t('sunkStamp')(g)} ${shipName(first.typeId).toLowerCase()}` : t('legendHit');
        return `${who} → ${cell}: ${what}`;
      }
      if (first.result === 'miss') return who ? t('lastMiss')(cell) : t('theyLastMiss')(cell);
      if (first.result === 'sunk') return who ? t('lastSunk')(cell, shipName(first.typeId), g) : t('theyLastSunk')(cell, shipName(first.typeId), g);
      return who ? t('lastHit')(cell) : t('theyLastHit')(cell); // a decoy, too, looks like a hit at first
    }
  }
}

function announceAction(s) {
  const la = s.lastAction;
  // Remember that a state with nothing happening yet was seen, so the round's first action
  // (often the mines) still plays; only an action already there when the page loads stays quiet.
  if (!la) { lastShotSeen ??= `${s.round}:none`; return null; }
  const sig = `${s.round}:${la.seq}`;
  if (sig === lastShotSeen) return null;
  const first = lastShotSeen === null;
  lastShotSeen = sig;
  if (first) return null;
  const decoys = la.events.flatMap((e) => (e.decoys || []).map(([r, c]) => t('logDecoy')(cellName(r, c))));
  const text = [...la.events.map(actionText), ...decoys].join(' · ');
  toast(text, la.events.some((e) => e.cells.some(isHit)) ? 'hit' : 'info');
  return la;
}

/** Explosions, splashes, the torpedo run or the lookout's sweep, a banner and a sound. */
function playAction(la) {
  const events = la.events;
  if (events[0].weapon === 'timeout') { if (ui.sound) playSound('ping'); return; } // the toast says it
  if (events[0].weapon === 'mine') { playMines(events); return; }
  const e = events[0];
  const tone = toneOf(e);
  const who = whoOf(e);
  const grid = gridOf(e);
  const board = boardOf(grid);
  const hits = e.cells.filter(isHit);
  const kind = e.cells.some((x) => x.result === 'sunk') ? 'sunk' : hits.length ? 'hit' : 'miss';
  const ownHurt = tone === 'theirs' && hits.length > 0;
  const sound = (k) => ui.sound && playSound(k);
  const fxKind = (x) => (x.result === 'miss' ? 'miss' : x.result === 'decoy' ? 'hit' : x.result);
  const sunkSub = sunkNames(e.cells);

  if (e.weapon === 'shot') {
    const x = e.cells[0];
    const name = cellName(x.r, x.c);
    const g = x.typeId ? TYPE_BY_ID[x.typeId].gender : null;
    const ship = x.typeId ? shipName(x.typeId) : '';
    const k = fxKind(x);
    let title;
    let sub;
    if (k === 'miss') {
      title = tone === 'theirs' ? t('fxTheyMiss') : t('fxMiss');
      sub = tone === 'theirs' ? t('theyLastMiss')(name) : t('fxSubMiss')(name);
    } else if (k === 'hit') {
      title = tone === 'theirs' ? t('fxTheyHit') : t('fxHit');
      sub = tone === 'theirs' ? t('fxSubTheyHit')(name) : t('fxSubHit')(name);
    } else {
      title = t('fxSunk')(g);
      sub = tone === 'theirs' ? t('theyLastSunk')(name, ship, g) : t('fxSubSunk')(ship, g);
    }
    if (tone === 'watch') sub = `${playerName(e.by)} → ${name}${k === 'sunk' ? ` · ${ship}` : ''}`;
    shotEffect({ kind: k, cell: cellOf(grid, x.r, x.c), board, title, sub, tone, sound: ui.sound });
  } else if (e.weapon === 'bomb') {
    e.cells.forEach((x, i) => setTimeout(() => burst(cellOf(grid, x.r, x.c), fxKind(x)), i * 90));
    banner({ board, title: t('fxBomb'), sub: [t('fxSubBomb')(t('hitsN')(hits.length), who), ...sunkSub].join(' · '), kind, tone, ms: 2400 });
    shake(board, { buzz: ownHurt, strong: kind === 'sunk' });
    sound('bomb');
  } else if (e.weapon === 'torpedo') {
    const path = torpedoPath(e.row, e.dir, state.settings.size);
    const end = e.cells[e.cells.length - 1];
    const stopAt = path.findIndex(([r, c]) => r === end.r && c === end.c);
    sound('torpedo');
    torpedoRun(path.slice(0, stopAt + 1).map(([r, c]) => cellOf(grid, r, c)), () => {
      const struck = end.result !== 'miss';
      burst(cellOf(grid, end.r, end.c), fxKind(end));
      const sub = struck ? t('fxSubTorpedoHit')(cellName(end.r, end.c), who) : t('fxSubTorpedoMiss')(ROWS[e.row], who);
      banner({ board, title: t('fxTorpedo'), sub: [sub, ...sunkSub].join(' · '), kind: struck ? kind : 'miss', tone, ms: struck ? 2200 : 1600 });
      if (struck) { shake(board, { buzz: ownHurt, strong: kind === 'sunk' }); sound(kind); } else sound('miss');
    });
  } else if (e.weapon === 'seeker') {
    sweep([...Array(state.settings.size).keys()].map((r) => cellOf(grid, r, e.col)));
    banner({ board, title: t('fxSeeker'), sub: t('fxSubSeeker')(e.col + 1, e.count, who), kind: 'info', tone, ms: 2600 });
    sound('ping');
  }
  playDecoys(e, e.weapon === 'torpedo' ? 2200 : 1700);
}

/** Both minefields go off together when the battle starts. */
function playMines(events) {
  let hurt = false;
  for (const e of events) {
    const grid = gridOf(e);
    e.cells.forEach((x, i) => setTimeout(() => burst(cellOf(grid, x.r, x.c), x.result === 'miss' ? 'miss' : x.result === 'decoy' ? 'hit' : x.result), 200 + i * 160));
    if (toneOf(e) === 'theirs' && e.cells.some(isHit)) { hurt = true; shake(boardOf(grid), { buzz: true }); }
  }
  const sum = (e) => (e ? [t('hitsN')(e.cells.filter(isHit).length), ...sunkNames(e.cells)].join(', ') : null);
  const sub = state.you < 0
    ? events.map((e) => `${playerName(e.by)}: ${sum(e)}`).join(' · ')
    : t('fxSubMines')(sum(events.find((e) => e.by === state.you)), sum(events.find((e) => e.by !== state.you)));
  const any = events.some((e) => e.cells.some(isHit));
  banner({ board: document.querySelector('.river'), title: t('fxMines'), sub, kind: any ? 'hit' : 'miss', tone: hurt ? 'theirs' : 'mine', ms: 2600 });
  if (ui.sound) playSound(any ? 'hit' : 'miss');
  for (const e of events) playDecoys(e, 2000);
}

/** Achievements earned in the round that just ended: shown after the game's own effects. */
function announceAchievements(ids) {
  const names = ids.map((id) => t('ach')[id]?.[0]).filter(Boolean);
  if (!names.length) return;
  setTimeout(() => {
    banner({ board: document.querySelector('.river') || document.body, title: t('achUnlocked'), sub: names.join(' · '), kind: 'info', tone: 'mine', ms: 3200 });
    toast(`${t('achievements')}: ${names.join(', ')}`, 'info');
    if (ui.sound) playSound('ping');
  }, 2600);
  if (playerRoute === auth?.user.id) send({ type: 'profile', user: playerRoute });
}

/** A decoy unmasked: say so after the shot's own effect. */
function playDecoys(e, delay) {
  if (!e.decoys?.length) return;
  const [r, c] = e.decoys[0];
  setTimeout(() => banner({
    board: boardOf(gridOf(e)), title: t('fxDecoy'), sub: t('fxSubDecoy')(cellName(r, c), whoOf(e)), kind: 'decoy', tone: toneOf(e), ms: 2200,
  }), delay);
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
  const arsenal = arsenalOf(state.settings);
  // decoys sit in the tray with the ships; mines are laid in the enemy's waters
  const pool = [...fleetList(state.settings.fleet), ...Array(arsenal.decoy).fill(DECOY)].map((typeId) => ({ typeId, placed: null }));
  let mines = [];
  const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
  if (state.me?.ships) {
    // already submitted: reconstruct from server
    const used = new Set();
    const take = (typeId, placed) => {
      const i = pool.findIndex((p, idx) => !used.has(idx) && p.typeId === typeId);
      if (i >= 0) { used.add(i); pool[i].placed = placed; }
    };
    for (const s of state.me.ships) take(s.typeId, { orientation: s.orientation, row: s.row, col: s.col });
    for (const [row, col] of state.me.decoys || []) take(DECOY, { orientation: 0, row, col });
    mines = state.me.mines || [];
  } else if (saved && saved.pool?.length === pool.length) {
    saved.pool.forEach((p, i) => { if (p && pool[i].typeId === p.typeId) pool[i].placed = p.placed; });
    mines = (saved.mines || []).slice(0, arsenal.mine);
  }
  ui.placement = { key, pool, mines, selected: null, orientation: 0 };
  selectNextUnplaced();
}

function savePlacement() {
  sessionStorage.setItem(ui.placement.key, JSON.stringify({ pool: ui.placement.pool, mines: ui.placement.mines }));
}

const minesWanted = () => arsenalOf(state.settings).mine;

/** Lay a mine on an enemy cell, or pick one up again. */
function toggleMine(r, c) {
  const pl = ui.placement;
  if (state.players[state.you]?.ready) return;
  const i = pl.mines.findIndex(([a, b]) => a === r && b === c);
  if (i >= 0) pl.mines.splice(i, 1);
  else if (pl.mines.length < minesWanted()) pl.mines.push([r, c]);
  else { toast(t('minesFull'), 'info'); return; }
  savePlacement();
  render();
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
  const res = randomPlacement(state.settings, 200, { withDecoys: true });
  if (!res) return toast(t('errors').bad_settings, 'error');
  const pl = ui.placement;
  pl.pool.forEach((p) => { p.placed = null; });
  const fill = (typeId, placed) => { pl.pool.find((p) => !p.placed && p.typeId === typeId).placed = placed; };
  for (const s of res.ships) fill(s.typeId, { orientation: s.orientation, row: s.row, col: s.col });
  for (const [row, col] of res.decoys) fill(DECOY, { orientation: 0, row, col });
  // mines already laid by hand stay; the rest are laid at random
  if (pl.mines.length < minesWanted()) {
    const taken = new Set(pl.mines.map(([r, c]) => `${r},${c}`));
    const extra = randomCells(minesWanted() + pl.mines.length, state.settings.size).filter(([r, c]) => !taken.has(`${r},${c}`));
    pl.mines = [...pl.mines, ...extra].slice(0, minesWanted());
  }
  pl.selected = null;
  savePlacement();
  render();
}

function clearPlacement() {
  ui.placement.pool.forEach((p) => { p.placed = null; });
  ui.placement.mines = [];
  selectNextUnplaced();
  savePlacement();
  render();
}

function submitPlacement() {
  const placed = ui.placement.pool.filter((p) => p.placed);
  const ships = placed.filter((p) => p.typeId !== DECOY).map((p) => ({ typeId: p.typeId, ...p.placed }));
  const decoys = placed.filter((p) => p.typeId === DECOY).map((p) => [p.placed.row, p.placed.col]);
  send({ type: 'place', ships, decoys, mines: ui.placement.mines });
}

// ---------------------------------------------------------------- rendering helpers
/**
 * A water grid. Every item is placed explicitly so ship sprites can span cells underneath
 * the (transparent) cell buttons. `sprites`: [{ typeId, cells, cls }].
 */
function gridHTML(id, size, cellFn, { interactive = false, label = '', sprites = [], scans = [] } = {}) {
  const at = (r, c) => `grid-row:${r + 2};grid-column:${c + 2}`;
  const counted = new Map(scans.map((s) => [s.col, s.count]));
  let h = `<div class="grid" id="${id}" role="grid" aria-label="${esc(label)}">`;
  for (let c = 0; c < size; c++) {
    // a lookout's count sits on the column's label, where the bank is
    h += counted.has(c)
      ? `<span class="lab scanned" style="grid-row:1;grid-column:${c + 2}" title="${esc(t('scanLabel')(c + 1, counted.get(c)))}"><span aria-hidden="true">${c + 1}</span><b class="scan-count" aria-label="${esc(t('scanLabel')(c + 1, counted.get(c)))}">${counted.get(c)}</b></span>`
      : `<span class="lab" style="grid-row:1;grid-column:${c + 2}" aria-hidden="true">${c + 1}</span>`;
  }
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

// ---- the battlefield: a top-down OpenStreetMap map of the place, laid under the two boards
let MAPS = null; // map/maps.json: per place its view box (metres), span (centre to a board's outer edge), bridges and labels
fetch('map/maps.json').then((r) => r.json()).then((m) => { MAPS = m; render(); }).catch(() => {});

/** The place being shown: the room's, or in the harbour the one picked for a new game. */
const scenePlace = () => (route && state?.place) || ui.newPlace;

function mapLayerHTML(place) {
  const m = MAPS?.[place];
  const label = (l, cls = '') => `<span class="place-label${cls}" style="--x:${l.x};--y:${l.y ?? 0}">${esc(l.name)}</span>`;
  return `<div class="map-layer" aria-hidden="true">
      <img class="place-map" src="map/${place}.svg" alt="" decoding="async">
      ${m ? m.labels.map((l) => label(l)).join('') + m.bridges.map((b) => label(b, ' bridge-name')).join('') : ''}
    </div>`;
}

function sceneHTML({ own, enemy, middle = '', extra = '' }) {
  const place = placeById(scenePlace());
  const bridge = place.bridge ? `<div class="bridge-band" aria-hidden="true"><span>${esc(place.bridge)}</span></div>` : '<div class="bridge-band open" aria-hidden="true"></div>';
  return `<div class="scene" data-place="${place.id}" style="--n:${state?.settings.size || 10}">
    ${mapLayerHTML(place.id)}
    <p class="place-title"><b>${esc(place.name[lang])}</b> ${esc(place.water[lang])}</p>
    <div class="river">
      ${own ? `<div class="stretch own">${own}</div>` : ''}
      ${own || enemy ? bridge : ''}
      ${enemy ? `<div class="stretch enemy ${middle}">${enemy}</div>` : ''}${extra}
    </div>
    <span class="osm-credit">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></span>
  </div>`;
}

/**
 * Scale and centre the map so the boards lie on the water. The gap between the boards is the centre of the map;
 * on a map that knows where its water runs (`band`: banks for each x), it zooms in until the water covers the boards.
 */
function layoutMap() {
  const scene = document.querySelector('.scene');
  const layer = scene?.querySelector('.map-layer');
  const m = MAPS?.[scene?.dataset.place];
  if (!layer || !m) return;
  const sr = scene.getBoundingClientRect();
  const grids = [...scene.querySelectorAll('.stretch .grid')].map((g) => g.getBoundingClientRect());
  let cx = sr.width / 2, cy = sr.height / 2, k = sr.width / (2.4 * m.span);
  let box = null; // the boards, relative to (cx, cy), in pixels
  const [l, r] = grids.length === 2 && grids[0].left > grids[1].left ? [grids[1], grids[0]] : grids;
  if (grids.length === 2 && l.right <= r.left) { // side by side
    cx = (l.right + r.left) / 2 - sr.left;
    cy = (Math.min(l.top, r.top) + Math.max(l.bottom, r.bottom)) / 2 - sr.top;
    box = { left: l.left - sr.left - cx, right: r.right - sr.left - cx, h: Math.max(l.bottom, r.bottom) - Math.min(l.top, r.top) };
  } else if (grids.length) { // one board, or boards stacked on a phone: the first one
    const g = grids[0];
    cx = (g.left + g.right) / 2 - sr.left;
    cy = (g.top + g.bottom) / 2 - sr.top;
    box = { left: -g.width / 2, right: g.width / 2, h: g.height };
  }
  let shift = 0; // metres: the middle of the water under the boards
  if (m.band && box) {
    // The least zoom at which the water under the boards is a little taller than they are and runs their whole width.
    const fit = (kk) => {
      if (box.left / kk < m.band[0][0] || box.right / kk > m.band.at(-1)[0]) return null;
      const under = m.band.filter(([x]) => x >= box.left / kk && x <= box.right / kk);
      const top = Math.max(...under.map((b) => b[1])), bottom = Math.min(...under.map((b) => b[2]));
      return (bottom - top) * kk >= box.h * 1.1 ? (top + bottom) / 2 : null;
    };
    let lo = 0.01, hi = 200;
    for (let i = 0; i < 40; i++) { const mid = Math.sqrt(lo * hi); if (fit(mid) === null) lo = mid; else hi = mid; }
    k = hi;
    shift = fit(hi) ?? 0;
  } else if (box) k = (box.right - box.left) / (2.2 * m.span);
  const [x0, y0, w, h] = m.view;
  // never leave a bare edge: the map always covers the whole scene
  k = Math.max(k, Math.max(cx, sr.width - cx) / -x0, Math.max(cy, sr.height - cy) / -y0);
  const oy = cy - shift * k;
  layer.style.cssText = `--k:${k};--cy:${oy}px;transform:translate(${cx}px,${oy}px)`;
  const img = layer.firstElementChild;
  Object.assign(img.style, { left: `${x0 * k}px`, top: `${y0 * k}px`, width: `${w * k}px`, height: `${h * k}px` });
  // a name under a board says nothing, and one off the edge cannot be read: leave them out
  const covers = [...scene.querySelectorAll('.stretch, .river > section, .river > .notice, .river > .share-card, .place-title')].map((e) => e.getBoundingClientRect());
  for (const lab of layer.querySelectorAll('.place-label')) {
    lab.style.visibility = '';
    const b = lab.getBoundingClientRect();
    const hidden = covers.some((c) => b.right > c.left && b.left < c.right && b.bottom > c.top && b.top < c.bottom)
      || b.left < sr.left || b.right > sr.right || b.top < sr.top || b.bottom > sr.bottom;
    if (hidden) lab.style.visibility = 'hidden';
  }
}
window.addEventListener('resize', () => layoutMap());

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
  // arsenal
  bomb: '<svg class="wicon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" fill="currentColor"/><rect x="13" y="3" width="8" height="8" fill="currentColor"/><rect x="3" y="13" width="8" height="8" fill="currentColor"/><rect x="13" y="13" width="8" height="8" fill="currentColor"/></svg>',
  torpedo: '<svg class="wicon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h3M3 9l2 3-2 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M6 9.5h11.5a2.5 2.5 0 0 1 0 5H6z" fill="currentColor"/><path d="M20 12h2.5" stroke="currentColor" stroke-width="1.8"/></svg>',
  seeker: '<svg class="wicon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="7" cy="14" r="4.2" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="17" cy="14" r="4.2" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M5 10l2-5h3l1 5M19 10l-2-5h-3l-1 5M11 13h2" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  decoy: '<svg class="wicon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="13" width="18" height="7" rx="2" fill="currentColor"/><path d="M11 13V3" stroke="currentColor" stroke-width="2"/><path d="M11 3.5l7 2.5-7 2.5z" fill="currentColor"/></svg>',
  medal: '<svg class="medal" viewBox="0 0 32 32" aria-hidden="true"><path d="M10 2h5l3 8h-5zM17 2h5l-3 8h-5z" fill="currentColor" opacity=".55"/><circle cx="16" cy="20" r="9" fill="currentColor"/><path d="M16 14.2l1.8 3.7 4 .5-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.5z" fill="var(--medal-star, #fff)"/></svg>',
  mine: '<svg class="wicon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6" fill="currentColor"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4M5.3 5.3l2.8 2.8M15.9 15.9l2.8 2.8M18.7 5.3l-2.8 2.8M8.1 15.9l-2.8 2.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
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
  if (!route && playerRoute) return { title: t('profile'), body: t('profileSign'), tone: 'info' };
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
      return `<li><span class="dot ${live ? 'on' : ''}" aria-hidden="true"></span><b>${esc(p ? playerName(idx) : t('opponent'))}${isMe ? ` <small>${esc(t('youShort'))}</small>` : ''}</b><span>${esc(status)}</span></li>`;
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
  $('#to-lobby').hidden = !auth || (!route && !playerRoute);
  $('#to-lobby').textContent = t('backToHarbour');
  $('#room').hidden = !route || !state;
  $('#room').textContent = route && state ? state.name : '';
  $('#who').hidden = !auth || !!route;
  $('#who').textContent = auth ? auth.user.name : '';
  $('#who').title = t('myProfile');
  $('#who').setAttribute('aria-label', auth ? `${t('myProfile')}: ${auth.user.name}` : '');
  $('#who').setAttribute('aria-current', String(!!auth && playerRoute === auth.user.id));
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
  const kit = kitHTML(state.enemy?.left);
  return `<div><h2>${esc(t('enemyFleet'))}</h2><ul>${enemy.map((x) => li(x, false)).join('')}</ul></div>
    ${kit ? `<div><h2>${esc(t('enemyArsenal'))}</h2>${kit}</div>` : ''}
    <div class="mine"><h2>${esc(t('yourFleet'))}</h2><ul>${mine.map((x) => li(x, true)).join('')}</ul></div>`;
}

/** The weapons a player has left (bomb, torpedo, lookout), as small counted chips. */
function kitHTML(left) {
  const arsenal = arsenalOf(state.settings);
  const ws = FIRED_WEAPONS.filter((w) => arsenal[w] > 0);
  if (!left || !ws.length) return '';
  return `<ul class="kit">${ws.map((w) => `<li class="${left[w] ? '' : 'is-spent'}">${ICON[w]}<span>${esc(t('weapon')[w])}</span><b>${left[w]}</b></li>`).join('')}</ul>`;
}

/** Hull drawings use orientation 0; translate hit positions from the placed orientation. */
function remapHits(x) {
  const shapes = orientations(x.id);
  const placed = shapes[x.orientation % shapes.length];
  const base = shapes[0];
  const fit = fitShape(base, placed);
  const out = new Set();
  if (!fit) return out;
  for (const cell of base) {
    const [r, c] = fit.map(cell);
    if (x.hitKeys.has(`${r},${c}`)) out.add(`${cell[0]},${cell[1]}`);
  }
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

  // the map is large: keep the drawn one when the page redraws over the same place
  const oldMap = stage.querySelector('.map-layer');
  const oldPlace = oldMap?.closest('.scene')?.dataset.place;
  const oldLabels = oldMap?.querySelectorAll('.place-label').length;

  if (!auth) stage.innerHTML = loginHTML();
  else if (!route && playerRoute) stage.innerHTML = profileHTML();
  else if (!route) stage.innerHTML = lobbyHTML();
  else if (!state) stage.innerHTML = '';
  else if (state.you < 0) stage.innerHTML = watchHTML();
  else stage.innerHTML = ({
    waiting: waitingHTML, settings: settingsHTML, placement: placementHTML, battle: battleHTML, over: battleHTML,
  })[state.phase]();
  stage.dataset.phase = !auth ? 'login' : !route ? (playerRoute ? 'profile' : 'lobby') : state?.you < 0 ? 'watch' : state?.phase || '';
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
  if (state?.phase === 'battle' && state.you >= 0) updateAim();
  const newMap = stage.querySelector('.map-layer');
  if (oldMap && newMap && newMap.closest('.scene').dataset.place === oldPlace && newMap.querySelectorAll('.place-label').length === oldLabels) newMap.replaceWith(oldMap);
  layoutMap();
}

// ---- waiting
function waitingHTML() {
  // no boards yet: just the place, seen from further off, until the second player comes aboard
  const card = `<div class="share-card">
      <h2>${esc(t('waitingTitle'))}</h2>
      <p>${esc(t('waitingBody'))}</p>
      <div class="share"><input id="share-link" readonly value="${esc(location.href)}" aria-label="${esc(t('copyLink'))}"><button id="copy" class="btn primary">${esc(ui.copied ? t('copied') : t('copyLink'))}</button></div>
    </div>`;
  return sceneHTML({ own: null, enemy: null, extra: card });
}

const playerName = (i) => (state?.players[i]?.bot ? t('computer') : state?.players[i]?.name || t('player')(i + 1));

/** Cells struck by player `by` in the latest action (a torpedo's open-water wake left out). */
function lastKeys(by) {
  const out = new Set();
  for (const e of state.lastAction?.events || []) {
    if (e.by !== by) continue;
    for (const x of e.cells) if (!x.wake) out.add(`${x.r},${x.c}`);
  }
  return out;
}

/** How a struck (or deduced) cell of someone's waters is drawn, as everyone who fired there knows it. */
function shotCell(shot, k, { sunkCells, autoWater, marks = null }) {
  if (shot === 'hit') return sunkCells.has(k) ? { cls: 'sunk', name: t('legendSunk') } : { cls: 'hit', name: t('legendHit') };
  if (shot === 'decoy') return { cls: 'decoy', name: t('legendDecoy') };
  if (shot === 'miss') return { cls: 'miss', name: t('legendMiss') };
  if (autoWater.has(k)) return { cls: 'auto', name: t('legendAuto') };
  if (marks?.has(k)) return { cls: 'mark', name: t('legendMark') };
  return { cls: '', name: '' };
}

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
  const last = lastKeys(1 - i);
  const mines = keySet(b?.mines || []);
  const grid = gridHTML(`watch-${i}`, size, (r, c) => {
    const k = `${r},${c}`;
    const { cls, name } = shotCell(shots.get(k), k, { sunkCells, autoWater });
    let out = cls;
    let label = name;
    if (!shots.get(k) && revealed.has(k)) { out += ' revealed'; label = t('legendShip'); }
    if (mines.has(k)) { out += ' mine-at'; label = [label, t('legendMine')].filter(Boolean).join(', '); }
    if (last.has(k)) out += ' last';
    return { cls: out, name: label };
  }, {
    label: playerName(i),
    scans: b?.scans || [],
    sprites: [
      ...(b?.sunk || []).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-sunk' })),
      ...afloat.map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-revealed' })),
      ...(over ? (b?.decoys || []).map(([r, c]) => ({ typeId: DECOY, cells: [[r, c]], cls: 'is-revealed' })) : []),
    ],
  });
  const hits = (b?.incoming || []).filter((x) => x[2] === 'hit').length;
  const underFire = state.phase === 'battle' && state.turn !== i;
  return `<div class="board-head"><h2 class="${underFire ? 'under-fire' : ''}">${esc(playerName(i))}</h2><span class="tally">${esc(t('shotsAt'))} <b>${(b?.incoming || []).length}</b> · ${esc(t('hits'))} <b>${hits}</b></span></div>${grid}`;
}

function watchHTML() {
  if (state.phase === 'waiting') return sceneHTML({ own: null, enemy: null });
  return `<div class="battle watch ${state.phase === 'over' ? 'is-over' : ''}">${sceneHTML({ own: watchBoardHTML(0), enemy: resultStripHTML() + watchBoardHTML(1), extra: resultCardHTML() })}</div>`;
}

/** Rail for a watcher: what they can see, and each fleet's afloat / sunk ships. */
function watchRosterHTML() {
  const fleet = (i) => {
    const b = state.spectate?.[i];
    if (!b?.fleetLeft) return '';
    const list = [...b.fleetLeft.map((id) => ({ id, sunk: false })), ...b.sunk.map((s) => ({ id: s.typeId, sunk: true }))]
      .sort((x, y) => SHIP_TYPES.findIndex((s) => s.id === x.id) - SHIP_TYPES.findIndex((s) => s.id === y.id) || x.sunk - y.sunk);
    return `<div><h2>${esc(playerName(i))}</h2><ul>${list.map((x) => `<li class="${x.sunk ? 'is-sunk' : ''}">${hullHTML(x.id, { sunk: x.sunk })}<span class="ship-name">${esc(shipName(x.id))}</span>${x.sunk ? `<span class="stamp">${esc(t('sunkStamp')(TYPE_BY_ID[x.id].gender))}</span>` : ''}</li>`).join('')}</ul>${kitHTML(state.spectate?.[1 - i]?.left)}</div>`;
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

// ---- logbook (player profile)
const locale = () => (lang === 'sk' ? 'sk-SK' : 'en-GB');
const pct = (n) => (n === null || n === undefined ? t('noStats') : `${n} %`);

function profileHTML() {
  const p = ui.profile;
  if (!p) return sceneHTML({ own: null, enemy: null, extra: `<section class="harbour logbook"><p class="harbour-empty pad">${esc(connected ? t('loading') : t('reconnecting'))}</p></section>` });
  const since = new Date(p.since).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
  const mine = auth && p.id === auth.user.id;
  const stat = (label, value, note = '') => `<div><dt>${esc(label)}</dt><dd>${value}${note ? `<small>${esc(note)}</small>` : ''}</dd></div>`;
  const headline = `<dl class="headline">
      ${stat(t('statWins'), `${p.wins}`, ` / ${p.games}`)}
      ${stat(t('statWinRate'), esc(pct(p.winRate)))}
      ${stat(t('statAccuracy'), esc(pct(p.accuracy)))}
    </dl>`;
  const numbers = `<dl class="stat-grid">
      ${stat(t('statSunk'), p.sunk)}
      ${stat(t('statLost'), p.shipsLost)}
      ${stat(t('shots'), p.shots)}
      ${stat(t('hits'), p.hits)}
      ${stat(t('statStreak'), p.streak)}
      ${stat(t('statBestStreak'), p.bestStreak)}
      ${stat(t('statFastest'), p.fastestWin === null ? esc(t('noStats')) : esc(t('shotsN')(p.fastestWin)))}
    </dl>`;
  const kit = [['bomb', t('statBombs'), p.bomb], ['torpedo', t('statTorpedoes'), p.torpedo], ['seeker', t('statSeekers'), p.seeker],
    ['mine', t('statMineHits'), p.mineHits], ['decoy', t('statDecoyHits'), p.decoyHits]]
    .map(([icon, label, n]) => `<li>${ICON[icon]}<span>${esc(label)}</span><b>${n}</b></li>`).join('');
  const nameBtn = (id, name) => (id === COMPUTER_ID
    ? `<span class="name-plain">${esc(t('computer'))}</span>`
    : `<button class="name-link" data-player="${esc(id)}" aria-label="${esc(t('openProfile')(name))}">${esc(name)}</button>`);
  const list = p.achievements || [];
  const earned = list.filter((a) => a.at).length;
  const badges = list.map((a) => {
    const [title, how] = t('ach')[a.id] || [a.id, ''];
    const when = a.at ? t('achEarned')(new Date(a.at).toLocaleDateString(locale(), { day: 'numeric', month: 'numeric', year: 'numeric' })) : t('achLocked');
    return `<li class="${a.at ? 'is-earned' : ''}">${ICON.medal}<span><b>${esc(title)}</b><small>${esc(how)}</small><em>${esc(when)}</em></span></li>`;
  }).join('');
  const rivals = p.rivals.length
    ? `<ul class="rivals">${p.rivals.map((r) => `<li>${nameBtn(r.id, r.name)}<span class="score"><b class="w">${r.wins}</b> : <b class="l">${r.losses}</b></span></li>`).join('')}</ul>`
    : `<p class="harbour-empty">${esc(t('rivalsEmpty'))}</p>`;
  const recent = p.recent.length
    ? `<ul class="recent">${p.recent.map((g) => `<li data-tone="${g.won ? 'go' : 'stop'}">
        <span class="when">${esc(new Date(g.at).toLocaleDateString(locale(), { day: 'numeric', month: 'numeric', year: '2-digit' }))}</span>
        <span class="opp">${nameBtn(g.opponentId, g.opponent)}<small>${esc(g.place ? `${g.room} · ${placeById(g.place).water[lang]}` : g.room)}</small></span>
        <span class="berth-status"><span class="lamp" aria-hidden="true"></span>${esc(t(g.won ? 'resultWon' : 'resultLost'))}</span>
        <span class="line">${esc(t('recentLine')(g.shots, g.hits))}</span>
      </li>`).join('')}</ul>`
    : `<p class="harbour-empty">${esc(t('recentEmpty'))}</p>`;
  const board = `<section class="harbour logbook" aria-labelledby="log-title">
      <header class="harbour-head">
        <div><p class="kicker">${esc(mine ? t('myProfile') : t('profile'))}</p><h1 id="log-title">${esc(p.name)}</h1><p>${esc(t('memberSince')(since))}</p></div>
        ${headline}
      </header>
      <section class="berths">${numbers}</section>
      <section class="berths"><h2>${esc(t('statArsenal'))}</h2><ul class="kit wide">${kit}</ul></section>
      <details class="berths ach-fold" id="ach-fold"${ui.achOpen ? ' open' : ''}><summary><h2>${esc(t('achievements'))} <span>${earned} / ${list.length}</span></h2></summary><ul class="badges">${badges}</ul></details>
      <div class="log-cols">
        <section class="berths"><h2>${esc(t('rivals'))} <span>${p.rivals.length}</span></h2>${rivals}</section>
        <section class="berths"><h2>${esc(t('recentGames'))} <span>${p.recent.length}</span></h2>${recent}</section>
      </div>
      ${mine ? accountHTML() : ''}
    </section>`;
  return sceneHTML({ own: null, enemy: null, extra: board });
}

/** Your own logbook ends with the account: a new password, or deleting the account. */
function accountHTML() {
  const a = ui.account;
  const pw = (id, label, auto) => `<label class="field"><span>${esc(label)}</span><input id="${id}" name="${id}" type="password" autocomplete="${auto}" minlength="6" maxlength="200" required></label>`;
  return `<section class="berths account" aria-labelledby="account-title">
      <h2 id="account-title">${esc(t('account'))}</h2>
      <div class="account-cols">
        <form id="password-form" class="account-form" novalidate>
          <h3>${esc(t('changePassword'))}</h3>
          <input type="text" name="username" autocomplete="username" value="${esc(auth.user.name)}" hidden>
          ${pw('pw-current', t('currentPassword'), 'current-password')}
          ${pw('pw-next', t('newPassword'), 'new-password')}
          ${pw('pw-again', t('newPasswordAgain'), 'new-password')}
          ${a.error?.form === 'password' ? `<p class="form-error" role="alert">${esc(a.error.text)}</p>` : ''}
          ${a.done ? `<p class="form-ok" role="status">${esc(a.done)}</p>` : ''}
          <button class="btn primary" type="submit" ${a.busy ? 'disabled' : ''}>${esc(t('changePassword'))}</button>
        </form>
        <form id="delete-account-form" class="account-form danger" novalidate>
          <h3>${esc(t('deleteAccount'))}</h3>
          <p>${esc(t('deleteAccountNote'))}</p>
          ${pw('del-current', t('currentPassword'), 'current-password')}
          ${a.error?.form === 'delete' ? `<p class="form-error" role="alert">${esc(a.error.text)}</p>` : ''}
          <button class="btn danger" type="submit" ${a.busy ? 'disabled' : ''}>${esc(t('deleteAccount'))}</button>
        </form>
      </div>
    </section>`;
}

/** Account changes go over plain HTTP with the sign-in token. */
async function accountCall(form, path, body) {
  ui.account = { busy: true, error: null, done: null };
  render();
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) { ui.account = { busy: false, error: { form, text: t('accountErrors')[out.error] || t('accountErrors').default }, done: null }; return false; }
    ui.account = { busy: false, error: null, done: null };
    return true;
  } catch {
    ui.account = { busy: false, error: { form, text: t('accountErrors').default }, done: null };
    return false;
  } finally {
    render();
  }
}

// ---- harbour (lobby)
function lobbyHTML() {
  const board = `<section class="harbour" aria-labelledby="harbour-title">
      <header class="harbour-head">
        <div><h1 id="harbour-title">${esc(t('harbour'))}</h1><p>${esc(t('harbourLead'))}</p></div>
        <form id="create-form" class="create">
          <label class="field"><span>${esc(t('roomName'))}</span><input id="new-room" name="name" maxlength="30" placeholder="${esc(t('roomNamePh'))}" autocomplete="off"></label>
          <label class="field"><span>${esc(t('battlefield'))}</span><select id="new-place" name="place">${PLACES.map((p) => `<option value="${p.id}"${p.id === ui.newPlace ? ' selected' : ''}>${esc(p.name[lang])} (${esc(p.water[lang])})</option>`).join('')}</select></label>
          <button class="btn primary" type="submit" value="people">${esc(t('newGame'))}</button>
          <button class="btn" type="submit" value="computer">${esc(t('vsComputer'))}</button>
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
  const crew = (p) => (p?.bot
    ? `<span class="crew on"><span class="dot on" aria-hidden="true"></span><span class="name-plain">${esc(t('computer'))}</span></span>`
    : p
    ? `<span class="crew${p.connected ? ' on' : ''}"><span class="dot${p.connected ? ' on' : ''}" aria-hidden="true"></span><button class="name-link" data-player="${esc(p.userId)}" aria-label="${esc(t('openProfile')(p.name))}">${esc(p.name)}</button>${p.userId === me ? ` <small>${esc(t('youShort'))}</small>` : ''}</span>`
    : `<span class="crew free">${esc(t('freeSeat'))}</span>`);
  const free = r.phase === 'waiting' && r.players.some((p) => !p);
  const actions = seat >= 0
    ? `<button class="btn primary" data-open="${esc(r.id)}">${esc(t(r.phase === 'over' ? 'openGame' : 'continueGame'))}</button>`
    : `${free ? `<button class="btn primary" data-open="${esc(r.id)}" data-sit="1">${esc(t('joinGame'))}</button>` : ''}<button class="btn" data-open="${esc(r.id)}" data-sit="0">${esc(t('watchGame'))}</button>`;
  const others = r.players.some((p) => p && p.userId !== me);
  const canDelete = r.ownerId === me && (!others || r.phase === 'over');
  const meta = [placeById(r.place).water[lang], `${r.size} × ${r.size}`, r.round > 1 ? t('roundN')(r.round) : '', r.watchers ? t('watchersN')(r.watchers) : ''].filter(Boolean).join(' · ');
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
  if ((a.turnTime || 0) !== (b.turnTime || 0)) out.push(`${t('turnTimer')}: ${timerLabel(a.turnTime)} → ${timerLabel(b.turnTime)}`);
  const A = arsenalOf(a), B = arsenalOf(b);
  for (const w of WEAPONS) if (A[w] !== B[w]) out.push(`${t('weaponPlural')[w]}: ${A[w]} → ${B[w]}`);
  return out;
}

const timerLabel = (n) => (n ? t('timerLen')(n) : t('timerOff'));

function arsenalFieldHTML(s, d, locked) {
  const S = arsenalOf(s), D = arsenalOf(d);
  const rows = WEAPONS.map((w) => {
    const v = D[w];
    const changed = v !== S[w];
    return `<li class="${v ? '' : 'is-zero'}${changed ? ' is-changed' : ''}">
      <span class="weapon-icon">${ICON[w]}</span>
      <span class="ship-name">${esc(t('weapon')[w])}<small>${esc(t('weaponHelp')[w])}</small></span>
      <span class="stepper">
        <button class="step" data-weapon="${w}" data-delta="-1" aria-label="${esc(t('fewer'))}: ${esc(t('weaponPlural')[w])}" ${locked || v <= 0 ? 'disabled' : ''}>${ICON.minus}</button>
        <output aria-live="polite">${v}</output>
        <button class="step" data-weapon="${w}" data-delta="1" aria-label="${esc(t('more'))}: ${esc(t('weaponPlural')[w])}" ${locked || v >= LIMITS.maxWeapon ? 'disabled' : ''}>${ICON.plus}</button>
      </span></li>`;
  }).join('');
  return `<fieldset class="arsenal-set" ${locked ? 'disabled' : ''}>
      <legend>${esc(t('arsenal'))}</legend>
      <ul>${rows}</ul>
      <p class="rule-note">${esc(t('arsenalNote'))}</p>
    </fieldset>`;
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
        <fieldset class="${(d.turnTime || 0) !== (s.turnTime || 0) ? 'is-changed' : ''}" ${locked ? 'disabled' : ''}>
          <legend>${esc(t('turnTimer'))}</legend>
          <select id="turn-timer" class="select" aria-label="${esc(t('turnTimer'))}">
            ${TURN_TIMES.map((n) => `<option value="${n}" ${(d.turnTime || 0) === n ? 'selected' : ''}>${esc(timerLabel(n))}</option>`).join('')}
          </select>
          <p class="rule-note">${esc(t('timerNote'))}</p>
        </fieldset>
      </div>
      ${arsenalFieldHTML(s, d, locked)}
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
  // mines are laid in the enemy's waters, which are otherwise still fog
  const wanted = minesWanted();
  const mines = keySet(ui.placement.mines);
  const fog = gridHTML('fog-grid', state.settings.size, (r, c) => (mines.has(`${r},${c}`) ? { cls: 'mine-set', name: t('legendMine') } : {}), {
    interactive: wanted > 0 && !ready, label: t('enemyWaters'),
  });
  const head = wanted
    ? `<div class="board-head"><h2>${esc(t('enemyWaters'))}</h2><span class="tally">${ICON.mine} <b>${ui.placement.mines.length}</b> / ${wanted}</span></div>`
    : `<div class="board-head"><h2>${esc(t('enemyWaters'))}</h2></div>`;
  return sceneHTML({ own, enemy: head + fog, middle: wanted ? 'fog minefield' : 'fog' });
}

/** Ship tray and placement actions, shown in the rail while placing. */
function trayPanelHTML() {
  const pl = ui.placement;
  const ready = state.players[state.you]?.ready;
  const wanted = minesWanted();
  const allPlaced = pl.pool.every((p) => p.placed) && pl.mines.length === wanted;
  const mines = wanted ? `<div class="tray-mines">
      <h2>${esc(t('minesToPlace'))}</h2>
      <p class="mine-row" aria-label="${esc(`${pl.mines.length} / ${wanted}`)}">${Array.from({ length: wanted }, (_, i) => `<span class="${i < pl.mines.length ? 'is-set' : ''}">${ICON.mine}</span>`).join('')}</p>
      <p class="hint">${esc(pl.mines.length < wanted ? t('minesHint')(pl.mines.length, wanted) : t('minesFull'))}</p>
    </div>` : '';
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
    <div id="tray-list">${trayHTML()}</div>
    ${mines}`;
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
  const arsenal = arsenalOf(state.settings);

  // own board: your ships and decoys, what was fired at them, the enemy's mines and lookout counts
  const ownShip = new Map();
  (me.ships || []).forEach((s) => s.cells.forEach(([r, c]) => ownShip.set(`${r},${c}`, s)));
  const ownDecoys = keySet(me.decoys || []);
  const incoming = new Map(me.incoming.map(([r, c, v]) => [`${r},${c}`, v]));
  const theirMines = keySet(me.enemyMines || []);
  const theirLast = lastKeys(1 - state.you);
  const ownGrid = gridHTML('own-grid', size, (r, c) => {
    const k = `${r},${c}`;
    const s = ownShip.get(k);
    const shot = incoming.get(k);
    const sunk = s && s.hits.length === s.cells.length;
    let cls = s || ownDecoys.has(k) ? 'ship' : '';
    if (shot === 'hit') cls += sunk ? ' sunk' : ' hit';
    else if (shot === 'decoy') cls += ' decoy';
    else if (shot === 'miss') cls += ' miss';
    if (theirMines.has(k)) cls += ' mine-at';
    if (theirLast.has(k)) cls += ' last';
    const what = s ? shipName(s.typeId) : ownDecoys.has(k) ? t('legendDecoy') : '';
    const res = shot && t(shot === 'hit' ? (sunk ? 'legendSunk' : 'legendHit') : shot === 'decoy' ? 'legendDecoy' : 'legendMiss');
    return { cls, name: [what, res, theirMines.has(k) && t('legendMine')].filter(Boolean).join(', ') };
  }, {
    label: t('yourFleet'),
    scans: me.enemyScans || [],
    sprites: [
      ...(me.ships || []).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: x.hits.length === x.cells.length ? 'is-sunk' : '' })),
      ...(me.decoys || []).map(([r, c]) => ({ typeId: DECOY, cells: [[r, c]], cls: incoming.get(`${r},${c}`) === 'decoy' ? 'is-found' : 'is-decoy' })),
    ],
  });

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
  const myMines = keySet(me.mines || []);
  const myLast = lastKeys(state.you);

  const enemyGrid = gridHTML('enemy-grid', size, (r, c) => {
    const k = `${r},${c}`;
    const shot = shots.get(k);
    let { cls, name } = shotCell(shot, k, { sunkCells, autoWater, marks });
    if (!shot && revealed.has(k)) { cls += ' revealed'; name = t('legendShip'); }
    if (myMines.has(k)) { cls += ' mine-at'; name = [name, t('legendMine')].filter(Boolean).join(', '); }
    if (myLast.has(k)) cls += ' last';
    return { cls, name, disabled: !!shot || over };
  }, {
    interactive: true,
    label: t('enemyWaters'),
    scans: me.scans || [],
    sprites: [
      ...(state.enemy?.sunk || []).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-sunk' })),
      ...(over && state.enemy?.ships ? state.enemy.ships.filter((x) => !(state.enemy.sunk || []).some((y) => JSON.stringify(y.cells) === JSON.stringify(x.cells))).map((x) => ({ typeId: x.typeId, cells: x.cells, cls: 'is-revealed' })) : []),
      ...(over ? (state.enemy?.decoys || []).map(([r, c]) => ({ typeId: DECOY, cells: [[r, c]], cls: shots.get(`${r},${c}`) === 'decoy' ? 'is-found' : 'is-revealed' })) : []),
    ],
  });

  const hits = me.shots.filter((x) => x[2] === 'hit').length;
  const legend = [['ship', 'legendShip'], ['hit', 'legendHit'], ['sunk', 'legendSunk'], ['miss', 'legendMiss'], ['mark', 'legendMark'], ['auto', 'legendAuto'],
    ...(arsenal.decoy ? [['decoy', 'legendDecoy']] : []), ...(arsenal.mine ? [['mine-at', 'legendMine']] : [])]
    .map(([cls, k]) => `<li><span class="cell ${cls}" aria-hidden="true"></span>${esc(t(k))}</li>`).join('');

  // the arsenal: weapons used instead of a shot, chosen like a mode
  const ws = FIRED_WEAPONS.filter((w) => arsenal[w] > 0);
  const weaponBtn = (w) => {
    const n = me.left?.[w] ?? 0;
    return `<button role="radio" class="weapon" data-mode="${w}" aria-checked="${ui.battleMode === w}" ${n ? '' : 'disabled'} aria-label="${esc(t('useWeapon')(t('weapon')[w], n))}" title="${esc(t('weaponHelp')[w])}">${ICON[w]}<span>${esc(t('weapon')[w])}</span><b>${n}</b></button>`;
  };
  const aiming = WEAPON_MODES.has(ui.battleMode);
  const dirBtn = ui.battleMode === 'torpedo'
    ? `<button class="btn dir" id="torpedo-dir" aria-label="${esc(t('torpedoDir'))}">${esc(ui.torpedoDir === 'left' ? t('fromRight') : t('fromLeft'))} <kbd>R</kbd></button>` : '';
  const controls = `<div class="segmented" role="radiogroup" aria-label="${esc(t('modeShoot'))} / ${esc(t('modeMark'))}">
      <button role="radio" data-mode="shoot" aria-checked="${ui.battleMode === 'shoot'}">${esc(t('modeShoot'))}</button>
      <button role="radio" data-mode="mark" aria-checked="${ui.battleMode === 'mark'}">${esc(t('modeMark'))} <kbd>M</kbd></button>
    </div>
    ${ws.length ? `<div class="segmented arsenal-bar" role="radiogroup" aria-label="${esc(t('arsenal'))}">${ws.map(weaponBtn).join('')}</div>` : ''}
    ${dirBtn}
    <span class="hint${aiming ? ' aim-hint' : ''}">${esc(aiming ? t('weaponAim')[ui.battleMode] : t(touchFirst ? 'markHintTouch' : 'markHint'))}</span>`;
  const strip = over ? resultStripHTML() : turnStripHTML(myTurn);

  const enemy = `${strip}<div class="board-head">
        <h2>${esc(t('enemyWaters'))}</h2>
        <span class="tally">${esc(t('shots'))} <b>${me.shots.length}</b> · ${esc(t('hits'))} <b>${hits}</b></span>
      </div>
      ${enemyGrid}
      <div class="board-foot">
        ${over
          ? (state.players[state.you]?.wantsRematch ? `<span class="pending">${esc(t('rematchWait'))}</span>` : `<button class="btn primary" id="rematch">${esc(t('rematch'))}</button>`)
          : controls}
      </div>`;
  const own = `<div class="board-head"><h2>${esc(t('yourFleet'))}</h2></div>${ownGrid}
      <details class="legend"><summary>${esc(t('legend'))}</summary><ul>${legend}</ul></details>`;
  const mode = ui.battleMode === 'mark' ? 'mode-mark' : aiming ? `mode-weapon mode-${ui.battleMode}` : '';
  return `<div class="battle ${myTurn ? 'my-turn' : ''} ${over ? 'is-over' : ''} ${mode}">${sceneHTML({ own, enemy, extra: resultCardHTML() })}</div>`;
}

/** The big sign over enemy waters: whose turn it is, with the countdown when the game has a turn timer. */
// ---- the end of a round: who won, big, and both players' numbers side by side
const resultKey = () => `${state.room}:${state.round}`;
const resultOpen = () => state.phase === 'over' && state.results && state.winner !== null && ui.resultHidden !== resultKey();

function resultCardHTML() {
  if (!resultOpen()) return '';
  const r = state.results, w = state.winner, l = 1 - w, me = state.you;
  const cols = me >= 0 ? [me, 1 - me] : [w, l];
  const tone = me >= 0 && w !== me ? 'stop' : 'go';
  const title = me >= 0 ? t(w === me ? 'resultWin' : 'resultLoss') : t('playerWon')(playerName(w));
  const pct = (x) => (x.shots ? `${Math.round((x.hits / x.shots) * 100)} %` : '–');
  const rows = [
    [t('resultShots'), (x) => x.shots],
    [t('resultHits'), (x) => x.hits],
    [t('resultAccuracy'), pct],
    [t('resultSunk'), (x) => x.sunk],
    [t('resultShipsLost'), (x) => `${x.shipsLost} / ${x.fleet}`],
    [t('resultRun'), (x) => x.maxHitRun || 0],
    [t('resultWeapons'), (x) => (x.bomb || 0) + (x.torpedo || 0) + (x.seeker || 0)],
    [t('resultDecoys'), (x) => x.decoyHits || 0],
  ];
  const head = cols.map((i) => `<th scope="col" class="${i === w ? 'is-winner' : ''}">${i === w ? ICON.medal : ''}<span>${esc(playerName(i))}${i === me ? ` <small>${esc(t('youShort'))}</small>` : ''}</span>${i === w ? `<em>${esc(t('resultWinner'))}</em>` : ''}</th>`).join('');
  const body = rows.map(([label, f]) => `<tr><th scope="row">${esc(label)}</th>${cols.map((i) => `<td class="${i === w ? 'is-winner' : ''}">${esc(String(f(r[i])))}</td>`).join('')}</tr>`).join('');
  const rematch = me >= 0
    ? (state.players[me]?.wantsRematch ? `<span class="pending">${esc(t('rematchWait'))}</span>` : `<button class="btn primary" id="rematch">${esc(t('rematch'))}</button>`)
    : '';
  const left = r[w].fleet - r[w].shipsLost;
  return `<div class="result-veil"><section class="result-card" data-tone="${tone}" aria-labelledby="result-title">
      <header>
        <h2 id="result-title">${esc(title)}</h2>
        <p>${esc(t('resultLine')(playerName(w), playerName(l)))}. ${esc(t('resultFleetLeft')(left, r[w].fleet))}</p>
      </header>
      <table class="result-table"><caption class="sr-only">${esc(t('resultTable'))}</caption>
        <thead><tr><td></td>${head}</tr></thead><tbody>${body}</tbody></table>
      <div class="actions">${rematch}<button class="btn" id="result-hide">${esc(t('resultShowBoards'))}</button><button class="btn" id="result-harbour">${esc(t('resultHarbour'))}</button></div>
    </section></div>`;
}

/** Over the enemy board once the round is over: the result, and a way back to the card. */
function resultStripHTML() {
  if (state.phase !== 'over' || state.winner === null) return '';
  const me = state.you;
  const tone = me >= 0 && state.winner !== me ? 'stop' : 'go';
  const text = me >= 0 ? t(state.winner === me ? 'resultWin' : 'resultLoss') : t('playerWon')(playerName(state.winner));
  return `<div class="turn-strip result-strip" data-tone="${tone}" role="status"><b>${esc(text)}</b>${state.results ? `<button class="btn" id="result-show">${esc(t('resultShow'))}</button>` : ''}</div>`;
}

function turnStripHTML(myTurn) {
  const clock = state.turnEndsAt ? `<span class="clock" data-clock role="timer" aria-label="${esc(t('timeLeft'))}">${esc(clockText())}</span>` : '';
  return `<div class="turn-strip" data-tone="${myTurn ? 'go' : 'stop'}" role="status">
      <b>${esc(myTurn ? t('turnYou') : t('turnThem')(playerName(1 - state.you)))}</b>${clock}
    </div>`;
}

const msLeft = () => (state?.turnEndsAt ? Math.max(0, state.turnEndsAt - (Date.now() + clockOffset)) : null);
function clockText() {
  const ms = msLeft();
  if (ms === null) return '';
  const sec = Math.ceil(ms / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}
// the countdown ticks on its own, without redrawing the boards
setInterval(() => {
  const els = document.querySelectorAll('[data-clock]');
  if (!els.length) return;
  const ms = msLeft();
  for (const el of els) {
    el.textContent = clockText();
    el.classList.toggle('urgent', ms !== null && ms <= 10000);
  }
}, 250);

/** Cells a chosen weapon would strike from the cell under the pointer. */
function aimCells(r, c) {
  const size = state.settings.size;
  if (ui.battleMode === 'bomb') return bombCells(r, c, size);
  if (ui.battleMode === 'torpedo') return torpedoPath(r, ui.torpedoDir, size);
  if (ui.battleMode === 'seeker') return [...Array(size).keys()].map((row) => [row, c]);
  return [];
}

function updateAim() {
  const grid = $('#enemy-grid');
  if (!grid) return;
  grid.querySelectorAll('.aim').forEach((el) => el.classList.remove('aim', 'aim-head'));
  if (!ui.aim || !WEAPON_MODES.has(ui.battleMode)) return;
  const cells = aimCells(ui.aim[0], ui.aim[1]);
  cells.forEach(([r, c], i) => {
    const el = grid.querySelector(`[data-r="${r}"][data-c="${c}"]`);
    el?.classList.add('aim');
    if (i === 0 && ui.battleMode === 'torpedo') el?.classList.add('aim-head');
  });
}

// ---------------------------------------------------------------- events
document.addEventListener('pointerdown', unlockAudio, { passive: true });

document.addEventListener('click', (e) => {
  const el = e.target.closest('button, [data-lang]');
  if (!el) return;
  if (el.dataset.lang) { lang = el.dataset.lang; localStorage.setItem('lode-lang', lang); render(); return; }
  if (el.dataset.open) { go(el.dataset.open, { sit: el.dataset.sit !== '0' }); return; }
  if (el.dataset.delete) { if (confirm(t('deleteConfirm')(el.dataset.name))) send({ type: 'delete', room: el.dataset.delete }); return; }
  if (el.id === 'to-lobby' || el.id === 'result-harbour') { go(null); return; }
  if (el.id === 'result-hide') { ui.resultHidden = resultKey(); render(); return; }
  if (el.id === 'result-show') { ui.resultHidden = null; render(); return; }
  if (el.id === 'who') { if (auth) go(null, { player: auth.user.id }); return; }
  if (el.dataset.player) { go(null, { player: el.dataset.player }); return; }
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
  if (el.id === 'torpedo-dir') { ui.torpedoDir = ui.torpedoDir === 'left' ? 'right' : 'left'; render(); return; }
  if (el.dataset.weapon) {
    const a = ui.draftSettings.arsenal = arsenalOf(ui.draftSettings);
    a[el.dataset.weapon] = Math.min(LIMITS.maxWeapon, Math.max(0, a[el.dataset.weapon] + Number(el.dataset.delta)));
    render();
    return;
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
  if (el.dataset.mode) {
    // choosing the weapon that is already chosen puts it away again
    ui.battleMode = WEAPON_MODES.has(el.dataset.mode) && ui.battleMode === el.dataset.mode ? 'shoot' : el.dataset.mode;
    render();
    return;
  }
  if (el.classList.contains('cell')) onCell(el, e.type);
});

function onCell(el, kind) {
  const r = Number(el.dataset.r);
  const c = Number(el.dataset.c);
  const gid = el.closest('.grid').id;
  if (state.phase === 'placement' && gid === 'own-grid') { ui.hover = [r, c]; placeAt(r, c); return; }
  if (state.phase === 'placement' && gid === 'fog-grid') { toggleMine(r, c); return; }
  if (gid !== 'enemy-grid' || state.phase !== 'battle') return;
  if (WEAPON_MODES.has(ui.battleMode) && kind !== 'mark') {
    // a weapon may be aimed across cells already struck; the server says if nothing is left to hit
    if (state.turn !== state.you) { toast(t('errors').not_your_turn, 'error'); return; }
    const w = ui.battleMode;
    const at = w === 'bomb' ? { r, c } : w === 'torpedo' ? { row: r, dir: ui.torpedoDir } : { col: c };
    send({ type: 'fire', weapon: w, at });
    ui.battleMode = 'shoot';
    ui.aim = null;
    render();
    return;
  }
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
  if (e.target.id === 'password-form') {
    e.preventDefault();
    const f = new FormData(e.target);
    const current = String(f.get('pw-current') || ''), next = String(f.get('pw-next') || ''), again = String(f.get('pw-again') || '');
    if (next.length < 6) { ui.account = { busy: false, error: { form: 'password', text: t('accountErrors').bad_password }, done: null }; render(); return; }
    if (next !== again) { ui.account = { busy: false, error: { form: 'password', text: t('passwordMismatch') }, done: null }; render(); return; }
    accountCall('password', '/api/password', { current, next }).then((ok) => { if (ok) { ui.account.done = t('passwordChanged'); render(); } });
    return;
  }
  if (e.target.id === 'delete-account-form') {
    e.preventDefault();
    const current = String(new FormData(e.target).get('del-current') || '');
    if (!current) { ui.account = { busy: false, error: { form: 'delete', text: t('accountErrors').wrong_password }, done: null }; render(); return; }
    if (!confirm(t('deleteAccountConfirm')(auth.user.name))) return;
    accountCall('delete', '/api/delete-account', { current }).then((ok) => {
      if (!ok) return;
      localStorage.removeItem(AUTH_KEY);
      go(null, { replace: true });
      signOut();
      toast(t('accountDeleted'), 'info');
    });
    return;
  }
  if (e.target.id === 'create-form') {
    e.preventDefault();
    send({ type: 'create', name: new FormData(e.target).get('name'), place: ui.newPlace, bot: e.submitter?.value === 'computer' });
    e.target.reset();
    e.target.elements.place.value = ui.newPlace;
  }
});

// remember whether the achievements list is open, so a redraw does not fold it away
document.addEventListener('toggle', (e) => { if (e.target.id === 'ach-fold') ui.achOpen = e.target.open; }, true);

document.addEventListener('change', (e) => {
  if (e.target.id === 'new-place') {
    ui.newPlace = e.target.value;
    localStorage.setItem('lode-place', ui.newPlace);
    render();
    document.getElementById('new-place')?.focus();
    return;
  }
  if (e.target.id === 'turn-timer' && ui.draftSettings) {
    ui.draftSettings.turnTime = Number(e.target.value);
    render();
    return;
  }
  if (e.target.name === 'turn' && ui.draftSettings) {
    ui.draftSettings.hitAgain = e.target.value === 'again';
    render();
  }
});

// Touch screens have no right click: pressing and holding an enemy cell marks it as water.
const press = { timer: null, x: 0, y: 0, cell: null, firedAt: 0 };
const cancelPress = () => { clearTimeout(press.timer); press.timer = null; press.cell = null; };
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' || state?.phase !== 'battle' || state.you < 0) return;
  const cell = e.target.closest('#enemy-grid .cell[data-r]');
  if (!cell) return;
  cancelPress();
  Object.assign(press, { x: e.clientX, y: e.clientY, cell });
  press.timer = setTimeout(() => {
    const el = press.cell;
    cancelPress();
    if (!el?.isConnected || el.getAttribute('aria-disabled') === 'true') return;
    press.firedAt = Date.now();
    navigator.vibrate?.(20);
    onCell(el, 'mark');
  }, 450);
}, { passive: true });
document.addEventListener('pointermove', (e) => { if (press.timer && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress(); }, { passive: true });
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { if (press.timer) cancelPress(); }, { passive: true });
// the click that ends a long press must not also shoot
document.addEventListener('click', (e) => {
  if (Date.now() - press.firedAt < 700 && e.target.closest('#enemy-grid .cell')) { e.stopImmediatePropagation(); e.preventDefault(); }
}, true);

document.addEventListener('contextmenu', (e) => {
  const cell = e.target.closest('.cell[data-r]');
  if (!cell || !state || state.you < 0) return;
  // on a touch screen the long press above does the marking; the browser's own menu stays shut
  if (state.phase === 'battle' && cell.closest('#enemy-grid') && (Date.now() - press.firedAt < 1000 || press.timer)) { e.preventDefault(); return; }
  if (state.phase === 'placement') { e.preventDefault(); rotate(); return; }
  if (state.phase === 'battle' && cell.closest('#enemy-grid')) { e.preventDefault(); onCell(cell, 'mark'); }
});

document.addEventListener('pointerover', (e) => {
  if (state?.phase === 'battle' && WEAPON_MODES.has(ui.battleMode)) {
    const cell = e.target.closest('#enemy-grid .cell[data-r]');
    ui.aim = cell ? [Number(cell.dataset.r), Number(cell.dataset.c)] : null;
    updateAim();
    return;
  }
  if (state?.phase !== 'placement') return;
  const cell = e.target.closest('#own-grid .cell[data-r]');
  ui.hover = cell ? [Number(cell.dataset.r), Number(cell.dataset.c)] : null;
  updatePreview();
});
document.addEventListener('focusin', (e) => {
  if (state?.phase === 'battle' && WEAPON_MODES.has(ui.battleMode)) {
    const cell = e.target.closest('#enemy-grid .cell[data-r]');
    if (cell) { ui.aim = [Number(cell.dataset.r), Number(cell.dataset.c)]; updateAim(); }
    return;
  }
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
  if (state.phase === 'battle' && ui.battleMode === 'torpedo' && (e.key === 'r' || e.key === 'R')) {
    ui.torpedoDir = ui.torpedoDir === 'left' ? 'right' : 'left';
    render();
    e.preventDefault();
  }
  if (state.phase === 'battle' && e.key === 'Escape' && ui.battleMode !== 'shoot') { ui.battleMode = 'shoot'; ui.aim = null; render(); }
  if (state.phase === 'battle' && (e.key === 'm' || e.key === 'M')) {
    if (cell && cell.closest('#enemy-grid')) onCell(cell, 'mark');
    else { ui.battleMode = ui.battleMode === 'mark' ? 'shoot' : 'mark'; render(); }
  }
});

render();
connect();
