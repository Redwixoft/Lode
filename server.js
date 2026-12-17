// Lode server: serves the client, signs players in, keeps the harbour (lobby) of rooms,
// and runs each game over WebSockets. Accounts and rooms are saved (see store.js),
// so a restart or a switch from computer to phone picks up where the game was.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Game } from './game.js';
import { createStore } from './store.js';
import { emptyProfile, applyResult, publicProfile, catchUpAchievements } from './stats.js';
import { COMPUTER, chooseMove, botPlacement } from './bot.js';
import { placeById } from './public/shared/places.js';
import {
  cleanName, nameKey, hashPassword, verifyPassword, newId, newSession, tokenHash, Throttle, PASSWORD_MIN,
} from './auth.js';

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};
const ROOM_IDLE_DAYS = 30;
const MAX_OPEN_ROOMS_PER_USER = 10;
// Default room names: moorings and places along the Bratislava Danube.

// ---------------------------------------------------------------- state
const store = createStore();
const users = new Map(); // id -> { id, name, key, pass, createdAt }
const usersByKey = new Map(); // nameKey -> user
const sessions = new Map(); // token hash -> { hash, userId, createdAt, expiresAt }
const games = new Map(); // room id -> Game
const profiles = new Map(); // user id -> stats profile

const loaded = await store.load();
for (const u of loaded.users) { users.set(u.id, u); usersByKey.set(u.key, u); }
for (const s of loaded.sessions) if (s.expiresAt > Date.now()) sessions.set(s.hash, s);
for (const p of loaded.profiles || []) profiles.set(p.userId, p);
for (const r of loaded.rooms) { try { games.set(r.id, Game.fromJSON(r)); } catch (e) { console.error('room not loaded', r.id, e.message); } }
console.log(`loaded ${users.size} accounts, ${games.size} rooms (${process.env.DATABASE_URL ? 'postgres' : 'file'} storage)`);

const saveRoom = (game) => { game.updatedAt = Date.now(); store.put('room', game.id, game.toJSON()); };
const profileOf = (userId) => {
  if (!profiles.has(userId)) profiles.set(userId, emptyProfile(userId));
  return profiles.get(userId);
};
/** When a round has just ended, add it to both players' stats (once). */
function recordResult(game) {
  const result = game.takeResult();
  if (!result) return;
  result.seats.forEach((s, seat) => {
    if (s.bot || !users.has(s.userId)) return; // the computer keeps no logbook; nor does a deleted account
    const p = applyResult(profileOf(s.userId), result, seat);
    const fresh = p.newAchievements;
    delete p.newAchievements;
    store.put('profile', s.userId, p);
    if (fresh.length) for (const c of clients) if (c.user.id === s.userId) sendTo(c, { type: 'achievements', ids: fresh });
  });
}
const userForToken = (token) => {
  const s = token && sessions.get(tokenHash(token));
  if (!s || s.expiresAt < Date.now()) return null;
  return users.get(s.userId) || null;
};

// ---------------------------------------------------------------- http
const throttle = new Throttle();

function readJSON(req, limit = 4096) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > limit) { req.destroy(); resolve(null); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}
const gzipped = new Map(); // file -> { mtimeMs, body }
const json = (res, code, obj) => res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(obj));

async function login(req, res) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '?';
  const body = await readJSON(req);
  if (!body) return json(res, 400, { error: 'bad_request' });
  const name = cleanName(body.name);
  const password = String(body.password ?? '');
  if (!name) return json(res, 400, { error: 'bad_name' });
  if (password.length < PASSWORD_MIN || password.length > 200) return json(res, 400, { error: 'bad_password' });
  const key = nameKey(name);
  if (throttle.blocked(`ip:${ip}`, `name:${key}`)) return json(res, 429, { error: 'throttled' });

  let user = usersByKey.get(key);
  let created = false;
  if (user) {
    if (!(await verifyPassword(password, user.pass))) {
      throttle.fail(`ip:${ip}`, `name:${key}`);
      return json(res, 401, { error: 'wrong_password' });
    }
  } else {
    user = { id: newId(), name, key, pass: await hashPassword(password), createdAt: Date.now() };
    if (usersByKey.has(key)) return json(res, 409, { error: 'retry' }); // lost a race for the same new name
    users.set(user.id, user); usersByKey.set(key, user);
    store.put('user', user.id, user);
    created = true;
  }
  throttle.clear(`name:${key}`);
  const { token, record } = newSession(user.id);
  sessions.set(record.hash, record);
  store.put('session', record.hash, record);
  return json(res, 200, { token, user: { id: user.id, name: user.name }, created });
}

/** The signed-in user behind an API call (Authorization: Bearer <token>), with the session's hash. */
function apiUser(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const user = userForToken(token);
  return user ? { user, hash: tokenHash(token) } : null;
}

/** Check the current password again before anything is changed on the account. */
async function recheck(req, res, body, who) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress || '?';
  if (throttle.blocked(`ip:${ip}`, `name:${who.user.key}`)) { json(res, 429, { error: 'throttled' }); return false; }
  if (!(await verifyPassword(String(body.current ?? ''), who.user.pass))) {
    throttle.fail(`ip:${ip}`, `name:${who.user.key}`);
    json(res, 401, { error: 'wrong_password' });
    return false;
  }
  return true;
}

/** Sign out every session of a user except `keepHash`, and close their open connections. */
function dropSessions(userId, keepHash = null) {
  for (const [hash, rec] of sessions) {
    if (rec.userId !== userId || hash === keepHash) continue;
    sessions.delete(hash);
    store.remove('session', hash);
  }
  for (const c of [...clients]) {
    if (c.user.id === userId && c.sessionHash !== keepHash) { sendTo(c, { type: 'auth_failed' }); c.ws.close(4001, 'auth'); }
  }
}

async function changePassword(req, res) {
  const who = apiUser(req);
  if (!who) return json(res, 401, { error: 'signed_out' });
  const body = await readJSON(req);
  if (!body) return json(res, 400, { error: 'bad_request' });
  const next = String(body.next ?? '');
  if (next.length < PASSWORD_MIN || next.length > 200) return json(res, 400, { error: 'bad_password' });
  if (!(await recheck(req, res, body, who))) return;
  who.user.pass = await hashPassword(next);
  store.put('user', who.user.id, who.user);
  dropSessions(who.user.id, who.hash); // other devices sign in again with the new password
  return json(res, 200, { ok: true });
}

async function deleteAccount(req, res) {
  const who = apiUser(req);
  if (!who) return json(res, 401, { error: 'signed_out' });
  const body = await readJSON(req);
  if (!body) return json(res, 400, { error: 'bad_request' });
  if (!(await recheck(req, res, body, who))) return;
  const { user } = who;
  // leave every room: an opponent keeps the room and waits for a new player
  for (const game of [...games.values()]) {
    const seat = game.seatOf(user.id);
    if (seat >= 0) {
      game.leave(seat);
      for (const c of inRoom(game.id)) if (c.user.id === user.id) c.seat = -1;
    }
    if (game.isEmpty()) { botTimers.delete(game.id); deleteRoom(game); continue; }
    const owned = game.ownerId === user.id;
    if (owned) game.ownerId = game.seats.find((x) => x && !x.bot)?.userId || null;
    if (seat >= 0 || owned) { saveRoom(game); refreshPresence(game); broadcast(game); }
  }
  dropSessions(user.id);
  users.delete(user.id);
  usersByKey.delete(user.key);
  profiles.delete(user.id);
  store.remove('user', user.id);
  store.remove('profile', user.id);
  lobbyChanged();
  return json(res, 200, { ok: true });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') { res.writeHead(200).end('ok'); return; }
  if (url.pathname === '/api/login' && req.method === 'POST') return login(req, res);
  if (url.pathname === '/api/password' && req.method === 'POST') return changePassword(req, res);
  if (url.pathname === '/api/delete-account' && req.method === 'POST') return deleteAccount(req, res);
  if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not_found' });

  let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  if (path === '' || path.endsWith('/') || path.endsWith('\\')) path += 'index.html';
  const file = join(PUBLIC, path);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403).end(); return; }
  try {
    const type = TYPES[extname(file)] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' };
    if (/text|javascript|json|svg/.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      // the battlefield maps are megabytes of SVG text: send them compressed, compressing each file once per change
      const { mtimeMs } = await stat(file);
      let hit = gzipped.get(file);
      if (!hit || hit.mtimeMs !== mtimeMs) gzipped.set(file, hit = { mtimeMs, body: gzipSync(await readFile(file)) });
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
      res.end(hit.body);
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end('Not found');
  }
});

// ---------------------------------------------------------------- sockets
/** every signed-in socket: { ws, user, roomId, seat, alive } */
const clients = new Set();
const inRoom = (id) => [...clients].filter((c) => c.roomId === id);
const sendTo = (c, msg) => c.ws.readyState === c.ws.OPEN && c.ws.send(JSON.stringify(msg));

function broadcast(game) {
  for (const c of inRoom(game.id)) sendTo(c, { type: 'state', state: game.viewFor(c.seat) });
  lobbyChanged();
}

/** A seat shows as connected while any of that player's devices has the room open. */
function refreshPresence(game) {
  game.seats.forEach((s, i) => { if (s) game.setConnected(i, s.bot || inRoom(game.id).some((c) => c.seat === i)); });
}

let lobbyTimer = null;
function lobbyChanged() {
  clearTimeout(lobbyTimer);
  lobbyTimer = setTimeout(() => {
    const rooms = [...games.values()].map((g) => g.summary());
    const watchers = new Map();
    for (const c of clients) if (c.roomId) watchers.set(c.roomId, (watchers.get(c.roomId) || 0) + (c.seat < 0 ? 1 : 0));
    for (const r of rooms) r.watchers = watchers.get(r.id) || 0;
    for (const c of clients) if (c.roomId === null) sendTo(c, { type: 'lobby', rooms });
  }, 120);
}

function deleteRoom(game) {
  games.delete(game.id);
  store.remove('room', game.id);
  for (const c of inRoom(game.id)) { c.roomId = null; c.seat = -1; sendTo(c, { type: 'room_closed', room: game.id }); }
  lobbyChanged();
}

/** A free name from around the battlefield's water. */
function defaultRoomName(place) {
  const names = placeById(place).roomNames;
  const taken = new Set([...games.values()].map((g) => g.name));
  const free = names.filter((n) => !taken.has(n));
  if (free.length) return free[Math.floor(Math.random() * free.length)];
  const base = names[Math.floor(Math.random() * names.length)];
  let i = 2;
  while (taken.has(`${base} ${i}`)) i += 1;
  return `${base} ${i}`;
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

wss.on('connection', (ws) => {
  const client = { ws, user: null, sessionHash: null, roomId: null, seat: -1, alive: true };
  ws.on('pong', () => { client.alive = true; });
  const reply = (msg) => sendTo(client, msg);

  /** Leave whatever room this socket is looking at (the seat stays the player's). */
  const closeRoomView = () => {
    const game = client.roomId && games.get(client.roomId);
    client.roomId = null;
    client.seat = -1;
    if (game) { refreshPresence(game); broadcast(game); } else lobbyChanged();
  };

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (!client.user) {
      if (msg.type !== 'hello') return;
      const user = userForToken(String(msg.token || ''));
      if (!user) { reply({ type: 'auth_failed' }); ws.close(4001, 'auth'); return; }
      client.user = user;
      client.sessionHash = tokenHash(String(msg.token));
      clients.add(client);
      reply({ type: 'hello', user: { id: user.id, name: user.name } });
      return;
    }

    switch (msg.type) {
      case 'lobby': {
        closeRoomView();
        lobbyChanged();
        return;
      }
      case 'create': {
        const mine = [...games.values()].filter((g) => g.ownerId === client.user.id && g.phase !== 'over');
        if (mine.length >= MAX_OPEN_ROOMS_PER_USER) return reply({ type: 'error', code: 'too_many_rooms' });
        const name = String(msg.name ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, 30) || defaultRoomName(msg.place);
        let id;
        do { id = newId(5); } while (games.has(id));
        const game = new Game(id, { name, ownerId: client.user.id, place: msg.place });
        game.join(client.user);
        if (msg.bot) game.join(COMPUTER); // a game against the computer starts at the settings at once
        games.set(id, game);
        saveRoom(game);
        reply({ type: 'created', room: id });
        lobbyChanged();
        wakeBot(game);
        return;
      }
      case 'open': {
        const game = games.get(String(msg.room || ''));
        if (!game) { reply({ type: 'error', code: 'no_room' }); return; }
        if (client.roomId && client.roomId !== game.id) closeRoomView();
        client.roomId = game.id;
        let seat = game.seatOf(client.user.id);
        if (seat === -1 && msg.sit) {
          const res = game.join(client.user);
          if (!res.error) { seat = res.seat; saveRoom(game); }
        }
        client.seat = seat;
        refreshPresence(game);
        broadcast(game);
        return;
      }
      case 'profile': {
        const user = users.get(String(msg.user || client.user.id));
        if (!user) return reply({ type: 'error', code: 'no_player' });
        const p = profileOf(user.id);
        if (catchUpAchievements(p) && p.games) store.put('profile', user.id, p);
        reply({ type: 'profile', profile: publicProfile(p, user) });
        return;
      }
      case 'delete': {
        const game = games.get(String(msg.room || ''));
        if (!game) return;
        if (game.ownerId !== client.user.id) return reply({ type: 'error', code: 'not_owner' });
        const other = game.seats.find((s) => s && s.userId !== client.user.id);
        if (other && game.phase !== 'over') return reply({ type: 'error', code: 'room_in_use' });
        deleteRoom(game);
        return;
      }
      default: break;
    }

    const game = client.roomId && games.get(client.roomId);
    if (!game || client.seat < 0) return reply({ type: 'error', code: 'not_seated' });
    const seat = client.seat;
    let err = null;
    switch (msg.type) {
      case 'propose': err = game.propose(seat, msg.settings); break;
      case 'answer': err = game.answerProposal(seat, !!msg.accept); break;
      case 'confirm': err = game.confirmSettings(seat); break;
      case 'place': err = game.place(seat, msg.ships, { decoys: msg.decoys, mines: msg.mines }); break;
      case 'unready': err = game.unready(seat); break;
      case 'shoot': err = game.shoot(seat, msg.r, msg.c); break;
      case 'fire': err = game.fire(seat, String(msg.weapon), msg.at && typeof msg.at === 'object' ? msg.at : {}); break;
      case 'mark': err = game.toggleMark(seat, msg.r, msg.c); break;
      case 'rematch': err = game.rematch(seat); break;
      case 'leave': {
        game.leave(seat);
        // every device of this player drops the seat too
        for (const c of inRoom(game.id)) if (c.user.id === client.user.id) c.seat = -1;
        if (game.isEmpty()) { botTimers.delete(game.id); deleteRoom(game); return; }
        break;
      }
      default: err = 'unknown';
    }
    if (err) { reply({ type: 'error', code: err }); return; }
    changed(game);
  });

  ws.on('close', () => {
    clients.delete(client);
    const game = client.roomId && games.get(client.roomId);
    if (game) { refreshPresence(game); broadcast(game); } else lobbyChanged();
  });
});

// Drop dead connections so a closed laptop shows as disconnected.
setInterval(() => {
  for (const c of clients) {
    if (!c.alive) { c.ws.terminate(); continue; }
    c.alive = false;
    c.ws.ping();
  }
}, 15000);

// Housekeeping: forget long-idle rooms and expired sign-ins.
setInterval(() => {
  const now = Date.now();
  for (const g of games.values()) if (now - g.updatedAt > ROOM_IDLE_DAYS * 864e5 && !inRoom(g.id).length) deleteRoom(g);
  for (const [hash, s] of sessions) if (s.expiresAt < now) { sessions.delete(hash); store.remove('session', hash); }
}, 60 * 60 * 1000);

// ---------------------------------------------------------------- turn clock and the computer
/** After any change to a game: stats, save, tell everyone, and let the computer move if it is its turn. */
function changed(game) {
  recordResult(game);
  saveRoom(game);
  refreshPresence(game);
  broadcast(game);
  wakeBot(game);
}

// The turn timer: a player who runs out of time loses the turn. Nobody watching (no person connected) pauses it.
setInterval(() => {
  const now = Date.now();
  for (const game of games.values()) {
    if (!game.turnEndsAt) continue;
    const paused = !game.seats.some((s, i) => s && !s.bot && inRoom(game.id).some((c) => c.seat === i));
    if (game.tick(now, { paused })) changed(game);
  }
}, 1000);

const botTimers = new Map(); // room id -> pending move
/** Let the computer do whatever its seat needs next, after a short, human-like pause. */
function wakeBot(game) {
  const seat = game.botSeat;
  if (seat < 0 || botTimers.has(game.id)) return;
  const me = game.seats[seat];
  const other = game.seats[1 - seat];
  let act = null;
  let delay = 600;
  if (game.phase === 'settings') {
    if (game.proposal && game.proposal.by !== seat) act = () => game.answerProposal(seat, true); // agrees to any change
    else if (!game.proposal && !me.confirmed) act = () => game.confirmSettings(seat);
  } else if (game.phase === 'placement' && !me.ready) {
    act = () => { const p = botPlacement(game.settings); return game.place(seat, p.ships, { decoys: p.decoys, mines: p.mines }); };
    delay = 900;
  } else if (game.phase === 'battle' && game.turn === seat) {
    act = () => {
      const m = chooseMove(game.viewFor(seat));
      return m.type === 'shoot' ? game.shoot(seat, m.r, m.c) : game.fire(seat, m.weapon, m.at);
    };
    delay = 1100 + Math.random() * 900; // time for the person to see their own shot land first
  } else if (game.phase === 'over' && other?.wantsRematch && !me.wantsRematch) {
    act = () => game.rematch(seat);
  }
  if (!act) return;
  botTimers.set(game.id, setTimeout(() => {
    botTimers.delete(game.id);
    if (games.get(game.id) !== game) return;
    const err = act();
    if (err) { console.error('computer move refused', game.id, err); return; }
    changed(game);
  }, delay));
}
for (const game of games.values()) wakeBot(game); // games against the computer go on after a restart

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { await store.close().catch(() => {}); process.exit(0); });
}

server.listen(PORT, () => console.log(`Lode listening on http://localhost:${PORT}`));
