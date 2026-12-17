// Authoritative game state for one room. Pure logic: no sockets here.
import {
  DEFAULT_SETTINGS, sanitizeSettings, validatePlacement, shipCells, halo, arsenalOf,
  bombCells, torpedoPath, sideCells, FIRED_WEAPONS,
} from './public/shared/rules.js';
import { DEFAULT_PLACE, validPlace } from './public/shared/places.js';

const key = (r, c) => `${r},${c}`;
const unkey = (k) => k.split(',').map(Number);
const emptyTally = () => ({
  shots: 0, hits: 0, sunk: 0, decoyHits: 0, mineHits: 0, bomb: 0, torpedo: 0, seeker: 0,
  // for achievements: ships sunk by each weapon, the longest run of plain shots that hit, turns lost to the clock
  mineSunk: 0, bombSunk: 0, torpedoSunk: 0, hitRun: 0, maxHitRun: 0, timeouts: 0,
});

function freshRound() {
  return {
    confirmed: false, ready: false, ships: null, decoys: [], mines: [],
    shotsTaken: new Map(), marks: new Set(), wantsRematch: false,
    used: { bomb: 0, torpedo: 0, seeker: 0 }, scans: [], tally: emptyTally(),
  };
}

function freshSeat(user) {
  return { userId: user.id, name: user.name, bot: !!user.bot, connected: !!user.bot, ...freshRound() };
}

export class Game {
  constructor(id, { name = id, ownerId = null, place = DEFAULT_PLACE } = {}) {
    this.id = id;
    this.name = name;
    this.ownerId = ownerId;
    this.battlefield = validPlace(place);
    this.createdAt = Date.now();
    this.updatedAt = this.createdAt;
    this.seats = [null, null];
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.proposal = null; // { by, settings }
    this.phase = 'waiting';
    this.turn = 0;
    this.winner = null;
    this.round = 1;
    this.seq = 0; // counts actions, so clients can tell a new one from a repeat
    // What just happened, for effects: { seq, events: [{ by, weapon, cells: [{ r, c, result, typeId? }], ... }] }
    this.lastAction = null;
    this.recordedRound = 0; // the last round whose result went into the players' stats
    this.turnEndsAt = null; // with a turn timer: when the player on turn runs out of time (ms since epoch)
  }

  /** The seat the computer plays, or -1. */
  get botSeat() { return this.seats.findIndex((s) => s && s.bot); }

  /** Start the clock for whoever is on turn now (only with a turn timer, only in battle). */
  armClock(now = Date.now()) {
    this.turnEndsAt = this.phase === 'battle' && this.settings.turnTime ? now + this.settings.turnTime * 1000 : null;
  }

  /**
   * Called about once a second. When the player on turn runs out of time, the turn passes to the other player.
   * `paused`: nobody (no person) is watching the game, so the clock waits and starts afresh when someone is back.
   * Returns true when the game changed.
   */
  tick(now = Date.now(), { paused = false } = {}) {
    if (this.phase !== 'battle' || !this.turnEndsAt) return false;
    if (paused) { this.armClock(now); return false; }
    if (now < this.turnEndsAt) return false;
    const seat = this.turn;
    this.seats[seat].tally.timeouts += 1;
    this.lastAction = { seq: ++this.seq, events: [{ by: seat, weapon: 'timeout', cells: [], decoys: [] }] };
    this.turn = 1 - seat;
    this.armClock(now);
    return true;
  }

  seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId);
  }

  /** Sit a signed-in user down. Their seat is theirs on any device. Returns { seat } or { error }. */
  join(user) {
    let seat = this.seatOf(user.id);
    if (seat === -1) seat = this.seats.findIndex((s) => s === null);
    if (seat === -1) return { error: 'game_full' };
    if (!this.seats[seat]) this.seats[seat] = freshSeat(user);
    if (this.phase === 'waiting' && this.seats.every(Boolean)) this.phase = 'settings';
    return { seat };
  }

  setConnected(seat, on) {
    if (this.seats[seat]) this.seats[seat].connected = on;
  }

  /** No person is left in the room (the computer does not count). */
  isEmpty() { return this.seats.every((s) => !s || s.bot); }

  leave(seat) {
    // Free the seat entirely; the game goes back to waiting for a player.
    this.seats[seat] = null;
    const other = this.seats[1 - seat];
    this.resetRound();
    if (other) { other.confirmed = false; }
    this.phase = 'waiting';
  }

  resetRound() {
    for (const s of this.seats) if (s) Object.assign(s, freshRound());
    this.proposal = null;
    this.winner = null;
    this.lastAction = null;
    this.turnEndsAt = null;
  }

  get arsenal() { return arsenalOf(this.settings); }

  // ---- settings phase -------------------------------------------------
  propose(seat, input) {
    if (this.phase !== 'settings') return 'wrong_phase';
    const s = sanitizeSettings(input);
    if (!s) return 'bad_settings';
    this.proposal = { by: seat, settings: s };
    return null;
  }

  answerProposal(seat, accept) {
    if (this.phase !== 'settings' || !this.proposal) return 'wrong_phase';
    if (this.proposal.by === seat) {
      if (accept) return 'not_yours';
      this.proposal = null; // proposer withdraws
      return null;
    }
    if (accept) {
      this.settings = this.proposal.settings;
      for (const s of this.seats) if (s) s.confirmed = false;
    }
    this.proposal = null;
    return null;
  }

  confirmSettings(seat) {
    if (this.phase !== 'settings') return 'wrong_phase';
    if (this.proposal) return 'proposal_pending';
    this.seats[seat].confirmed = true;
    if (this.seats.every((s) => s && s.confirmed)) this.phase = 'placement';
    return null;
  }

  // ---- placement phase -------------------------------------------------
  /** Ships and decoys go in your own waters; mines are dropped in the enemy's. */
  place(seat, ships, { decoys = [], mines = [] } = {}) {
    if (this.phase !== 'placement') return 'wrong_phase';
    const err = validatePlacement(ships, this.settings, { decoys, mines });
    if (err) return err;
    const me = this.seats[seat];
    me.ships = ships.map((s) => ({
      typeId: s.typeId,
      orientation: s.orientation | 0, row: s.row | 0, col: s.col | 0,
      cells: shipCells(s.typeId, s.orientation | 0, s.row | 0, s.col | 0),
      hits: new Set(),
    }));
    me.decoys = decoys.map(([r, c]) => [r, c]);
    me.mines = mines.map(([r, c]) => [r, c]);
    me.ready = true;
    if (this.seats.every((s) => s && s.ready)) this.startBattle();
    return null;
  }

  unready(seat) {
    if (this.phase !== 'placement') return 'wrong_phase';
    this.seats[seat].ready = false;
    return null;
  }

  startBattle() {
    this.phase = 'battle';
    this.turn = (this.round - 1) % 2; // alternate who starts each round
    // The mines go off: each one strikes whatever lies at its spot in the enemy's waters.
    const events = [];
    for (const seat of [0, 1]) {
      const me = this.seats[seat];
      if (!me.mines.length) continue;
      const cells = me.mines.map(([r, c]) => this.strike(seat, r, c, { counted: false })).filter(Boolean);
      me.tally.mineHits += cells.filter((x) => x.result !== 'miss').length;
      me.tally.mineSunk += cells.filter((x) => x.result === 'sunk').length;
      events.push({ by: seat, weapon: 'mine', cells });
    }
    this.armClock();
    if (!events.length) { this.lastAction = null; return; }
    for (const e of events) e.decoys = this.revealDecoys(e.by, e.cells);
    this.lastAction = { seq: ++this.seq, events };
    // A lucky minefield could, in theory, sink a whole fleet.
    for (const seat of [0, 1]) if (this.fleetSunk(1 - seat)) { this.phase = 'over'; this.winner = seat; this.turnEndsAt = null; return; }
  }

  // ---- battle phase ----------------------------------------------------
  fleetSunk(seat) { return this.seats[seat].ships.every((s) => s.hits.size === s.cells.length); }

  /**
   * One cell struck by `seat` in the enemy's waters. Returns { r, c, result, typeId? } or null if already struck.
   * A decoy answers "hit" like a ship; it shows its true face only once the water on all its sides is known.
   */
  strike(seat, r, c, { counted = true } = {}) {
    const me = this.seats[seat];
    const target = this.seats[1 - seat];
    const k = key(r, c);
    if (me.shotsTaken.has(k)) return null;
    me.marks.delete(k);
    if (counted) me.tally.shots += 1;
    const ship = target.ships.find((s) => s.cells.some(([sr, sc]) => sr === r && sc === c));
    if (ship) {
      ship.hits.add(k);
      me.shotsTaken.set(k, 'hit');
      me.tally.hits += 1;
      if (ship.hits.size === ship.cells.length) { me.tally.sunk += 1; return { r, c, result: 'sunk', typeId: ship.typeId }; }
      return { r, c, result: 'hit' };
    }
    if (target.decoys.some(([dr, dc]) => dr === r && dc === c)) {
      me.shotsTaken.set(k, 'hit');
      me.tally.decoyHits += 1;
      return { r, c, result: 'hit' };
    }
    me.shotsTaken.set(k, 'miss');
    return { r, c, result: 'miss' };
  }

  /**
   * Unmask every decoy `seat` has hit whose four sides are all known water: shot at, or certain water
   * because it borders a sunk ship (your own "water" marks are guesses and do not count). Updates `cells` in place.
   */
  revealDecoys(seat, cells = []) {
    const me = this.seats[seat];
    const target = this.seats[1 - seat];
    const size = this.settings.size;
    const out = [];
    let certain = null; // water around sunk ships, worked out only when needed
    const known = (a, b) => {
      if (me.shotsTaken.has(key(a, b))) return true;
      if (!certain) {
        certain = new Set();
        for (const s of target.ships) {
          if (s.hits.size === s.cells.length) for (const [x, y] of halo(s.cells, size)) certain.add(key(x, y));
        }
      }
      return certain.has(key(a, b));
    };
    for (const [r, c] of target.decoys) {
      const k = key(r, c);
      if (me.shotsTaken.get(k) !== 'hit') continue;
      if (!sideCells(r, c, size).every(([a, b]) => known(a, b))) continue;
      me.shotsTaken.set(k, 'decoy');
      out.push([r, c]);
      for (const x of cells) if (x.r === r && x.c === c) x.result = 'decoy';
    }
    return out;
  }

  /** Common checks before any battle action. */
  canAct(seat) {
    if (this.phase !== 'battle') return 'wrong_phase';
    if (this.turn !== seat) return 'not_your_turn';
    return null;
  }

  inGrid(...n) { return n.every((x) => Number.isInteger(x) && x >= 0 && x < this.settings.size); }

  /** Finish an action: record it, check for a win, pass the turn unless a hit earns another shot. */
  finish(seat, event) {
    event.by = seat;
    event.decoys = this.revealDecoys(seat, event.cells);
    this.lastAction = { seq: ++this.seq, events: [event] };
    const t = this.seats[seat].tally;
    const sunk = event.cells.filter((x) => x.result === 'sunk').length;
    if (event.weapon === 'bomb') t.bombSunk += sunk;
    if (event.weapon === 'torpedo') t.torpedoSunk += sunk;
    const hit = event.cells.some((x) => x.result === 'hit' || x.result === 'sunk');
    if (event.weapon === 'shot') { t.hitRun = hit ? t.hitRun + 1 : 0; t.maxHitRun = Math.max(t.maxHitRun, t.hitRun); }
    if (this.fleetSunk(1 - seat)) { this.phase = 'over'; this.winner = seat; this.turnEndsAt = null; return null; }
    if (!hit || !this.settings.hitAgain) this.turn = 1 - seat;
    this.armClock();
    return null;
  }

  shoot(seat, r, c) {
    const err = this.canAct(seat);
    if (err) return err;
    if (!this.inGrid(r, c)) return 'bad_cell';
    const cell = this.strike(seat, r, c);
    if (!cell) return 'already_shot';
    return this.finish(seat, { weapon: 'shot', cells: [cell] });
  }

  weaponLeft(seat, weapon) {
    return this.arsenal[weapon] - this.seats[seat].used[weapon];
  }

  useWeapon(seat, weapon) {
    this.seats[seat].used[weapon] += 1;
    this.seats[seat].tally[weapon] += 1;
  }

  /** Fire a special weapon. `at`: { r, c } for the bomb, { row, dir } for the torpedo, { col } for the seeker. */
  fire(seat, weapon, at = {}) {
    const err = this.canAct(seat);
    if (err) return err;
    if (!FIRED_WEAPONS.includes(weapon)) return 'bad_weapon';
    if (this.weaponLeft(seat, weapon) < 1) return 'no_weapon';
    const size = this.settings.size;
    const me = this.seats[seat];

    if (weapon === 'bomb') {
      if (!this.inGrid(at.r, at.c)) return 'bad_cell';
      const area = bombCells(at.r, at.c, size);
      if (area.every(([r, c]) => me.shotsTaken.has(key(r, c)))) return 'already_shot';
      this.useWeapon(seat, 'bomb');
      const cells = area.map(([r, c]) => this.strike(seat, r, c)).filter(Boolean);
      return this.finish(seat, { weapon, cells, area: area[0] });
    }

    if (weapon === 'torpedo') {
      const dir = at.dir === 'left' ? 'left' : 'right';
      if (!this.inGrid(at.row)) return 'bad_cell';
      const path = torpedoPath(at.row, dir, size);
      if (path.every(([r, c]) => me.shotsTaken.has(key(r, c)))) return 'already_shot';
      this.useWeapon(seat, 'torpedo');
      // It runs past wrecks and cells already struck, and stops at the first ship (or decoy) it meets.
      const target = this.seats[1 - seat];
      const solid = (r, c) => target.ships.some((s) => s.cells.some(([a, b]) => a === r && b === c))
        || target.decoys.some(([a, b]) => a === r && b === c);
      const cells = [];
      let stop = null;
      for (const [r, c] of path) {
        if (me.shotsTaken.has(key(r, c))) continue;
        if (solid(r, c)) { stop = this.strike(seat, r, c); break; }
        // open water it ran through is now known water
        me.shotsTaken.set(key(r, c), 'miss');
        me.marks.delete(key(r, c));
        cells.push({ r, c, result: 'miss', wake: true });
      }
      if (stop) cells.push(stop);
      else me.tally.shots += 1; // a torpedo that crossed open water counts as one miss
      return this.finish(seat, { weapon, cells, row: at.row, dir });
    }

    // seeker: a lookout on the bank counts the ship cells in one column (a decoy fools them too)
    if (!this.inGrid(at.col)) return 'bad_cell';
    if (me.scans.some((s) => s.col === at.col)) return 'already_scanned';
    this.useWeapon(seat, 'seeker');
    const target = this.seats[1 - seat];
    const count = target.ships.reduce((n, s) => n + s.cells.filter(([, c]) => c === at.col).length, 0)
      + target.decoys.filter(([, c]) => c === at.col).length;
    me.scans.push({ col: at.col, count });
    return this.finish(seat, { weapon, cells: [], col: at.col, count });
  }

  toggleMark(seat, r, c) {
    if (this.phase !== 'battle') return 'wrong_phase';
    const me = this.seats[seat];
    const k = key(r, c);
    if (me.shotsTaken.has(k)) return 'already_shot';
    if (me.marks.has(k)) me.marks.delete(k); else me.marks.add(k);
    return null;
  }

  rematch(seat) {
    if (this.phase !== 'over') return 'wrong_phase';
    this.seats[seat].wantsRematch = true;
    if (this.seats.every((s) => s && s.wantsRematch)) {
      this.round += 1;
      this.resetRound();
      this.phase = 'settings';
    }
    return null;
  }

  /** The finished round, once, for the players' stats. Returns null if there is nothing new to record. */
  takeResult() {
    if (this.phase !== 'over' || this.winner === null || this.recordedRound >= this.round) return null;
    if (!this.seats.every(Boolean)) return null;
    this.recordedRound = this.round;
    return {
      room: this.id, name: this.name, place: this.battlefield, round: this.round, at: Date.now(), size: this.settings.size, winner: this.winner,
      seats: this.seats.map((s) => ({
        userId: s.userId, name: s.name, bot: !!s.bot, tally: { ...s.tally },
        shipsLost: s.ships.filter((x) => x.hits.size === x.cells.length).length, fleet: s.ships.length,
      })),
    };
  }

  // ---- views ------------------------------------------------------------
  /** What one seat is allowed to know. The opponent's ships (and decoys) are never sent until the game is over. */
  viewFor(seat) {
    const me = seat >= 0 ? this.seats[seat] : null;
    const opp = seat >= 0 ? this.seats[1 - seat] : null;
    const size = this.settings.size;
    const over = this.phase === 'over';
    const live = this.phase === 'battle' || over;
    const sunkShips = (owner) => (owner?.ships || [])
      .filter((s) => s.hits.size === s.cells.length)
      .map((s) => ({ typeId: s.typeId, cells: s.cells, halo: halo(s.cells, size) }));
    const pub = (s) => s && { name: s.name, bot: !!s.bot, connected: s.connected, confirmed: s.confirmed, ready: s.ready, wantsRematch: s.wantsRematch };
    const shotList = (s) => (s ? [...s.shotsTaken].map(([k, v]) => [...unkey(k), v]) : []);
    const left = (s) => s && Object.fromEntries(FIRED_WEAPONS.map((w) => [w, this.arsenal[w] - s.used[w]]));

    // What everyone may know about one player's waters: shots fired into them, sunk ships,
    // the lookout's counts and the mines (once they went off). Afloat ships and decoys only at the end.
    const board = (owner, shooter) => owner && {
      incoming: shotList(shooter),
      sunk: sunkShips(owner),
      fleetLeft: owner.ships ? owner.ships.filter((s) => s.hits.size < s.cells.length).map((s) => s.typeId) : null,
      ships: over && owner.ships ? owner.ships.map((s) => ({ typeId: s.typeId, cells: s.cells })) : null,
      decoys: over ? owner.decoys : null,
      scans: shooter ? shooter.scans : [],
      mines: live && shooter ? shooter.mines : [],
      left: left(shooter),
    };
    const spectate = seat < 0 ? [board(this.seats[0], this.seats[1]), board(this.seats[1], this.seats[0])] : null;

    return {
      spectate,
      room: this.id,
      name: this.name,
      place: this.battlefield,
      ownerId: this.ownerId,
      phase: this.phase,
      you: seat,
      players: this.seats.map(pub),
      settings: { ...this.settings, arsenal: this.arsenal },
      proposal: this.proposal,
      turn: this.turn,
      // once the round is over, both players' numbers are public: the result card compares them
      results: over ? this.seats.map((s) => s && {
        ...s.tally, fleet: s.ships?.length || 0, shipsLost: (s.ships || []).filter((x) => x.hits.size === x.cells.length).length,
      }) : null,
      winner: this.winner,
      round: this.round,
      lastAction: this.lastAction,
      turnEndsAt: this.turnEndsAt,
      now: Date.now(), // lets the browser correct its clock for the countdown
      me: me && {
        ships: me.ships && me.ships.map((s) => ({ typeId: s.typeId, orientation: s.orientation, row: s.row, col: s.col, cells: s.cells, hits: [...s.hits] })),
        decoys: me.decoys,
        mines: me.mines, // in the enemy's waters
        shots: shotList(me),
        marks: [...me.marks].map(unkey),
        incoming: shotList(opp),
        scans: me.scans,
        left: left(me),
        enemyScans: opp ? opp.scans : [], // the enemy's lookout watching your waters
        enemyMines: live && opp ? opp.mines : [],
      },
      enemy: opp && {
        sunk: sunkShips(opp),
        fleetLeft: opp.ships ? opp.ships.filter((s) => s.hits.size < s.cells.length).map((s) => s.typeId) : null,
        ships: over && opp.ships ? opp.ships.map((s) => ({ typeId: s.typeId, cells: s.cells })) : null,
        decoys: over ? opp.decoys : null,
        left: left(opp),
      },
    };
  }

  /** One line in the harbour list. */
  summary() {
    return {
      id: this.id, name: this.name, place: this.battlefield, ownerId: this.ownerId, phase: this.phase, round: this.round,
      size: this.settings.size, updatedAt: this.updatedAt,
      players: this.seats.map((s) => s && { userId: s.userId, name: s.name, bot: !!s.bot, connected: s.connected }),
      turn: this.phase === 'battle' ? this.turn : null, winner: this.winner,
    };
  }

  // ---- persistence: plain JSON (Maps and Sets flattened) ------------------
  toJSON() {
    const seat = (s) => s && {
      userId: s.userId, name: s.name, bot: !!s.bot, confirmed: s.confirmed, ready: s.ready, wantsRematch: s.wantsRematch,
      ships: s.ships && s.ships.map((x) => ({ typeId: x.typeId, orientation: x.orientation, row: x.row, col: x.col, cells: x.cells, hits: [...x.hits] })),
      decoys: s.decoys, mines: s.mines, used: s.used, scans: s.scans, tally: s.tally,
      shotsTaken: [...s.shotsTaken], marks: [...s.marks],
    };
    return {
      v: 2, id: this.id, name: this.name, place: this.battlefield, ownerId: this.ownerId, createdAt: this.createdAt, updatedAt: this.updatedAt,
      seats: this.seats.map(seat), settings: this.settings, proposal: this.proposal, phase: this.phase,
      turn: this.turn, winner: this.winner, round: this.round, seq: this.seq, lastAction: this.lastAction,
      recordedRound: this.recordedRound,
    };
  }

  static fromJSON(d) {
    const g = new Game(d.id, { name: d.name, ownerId: d.ownerId, place: d.place });
    Object.assign(g, {
      createdAt: d.createdAt, updatedAt: d.updatedAt, settings: d.settings, proposal: d.proposal, phase: d.phase,
      turn: d.turn, winner: d.winner, round: d.round, seq: d.seq || 0, lastAction: d.lastAction || null,
      // rooms finished before stats existed are not counted afterwards
      recordedRound: d.recordedRound ?? (d.phase === 'over' ? d.round : d.round - 1),
    });
    // Rooms saved before the arsenal existed get the default arsenal, unless ships are already being placed.
    if (!g.settings.arsenal && !['placement', 'battle'].includes(g.phase)) {
      g.settings = { ...g.settings, arsenal: structuredClone(DEFAULT_SETTINGS.arsenal) };
    }
    g.seats = d.seats.map((s) => s && {
      ...freshRound(),
      userId: s.userId, name: s.name, bot: !!s.bot, connected: !!s.bot, confirmed: s.confirmed, ready: s.ready, wantsRematch: s.wantsRematch,
      ships: s.ships && s.ships.map((x) => ({ ...x, hits: new Set(x.hits) })),
      decoys: s.decoys || [], mines: s.mines || [],
      used: { ...freshRound().used, ...(s.used || {}) }, scans: s.scans || [], tally: { ...emptyTally(), ...(s.tally || {}) },
      shotsTaken: new Map(s.shotsTaken), marks: new Set(s.marks),
    });
    // a decoy that is already surrounded by known water shows its true face (rules may have changed since the save)
    if (g.phase === 'battle') for (const seat of [0, 1]) g.revealDecoys(seat);
    // after a restart the player on turn gets a fresh clock
    g.armClock();
    return g;
  }
}
