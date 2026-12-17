// Authoritative game state for one room. Pure logic: no sockets here.
import {
  DEFAULT_SETTINGS, sanitizeSettings, validatePlacement, shipCells, halo,
} from './public/shared/rules.js';

const key = (r, c) => `${r},${c}`;

function freshSeat(user) {
  return { userId: user.id, name: user.name, connected: false, confirmed: false, ready: false, ships: null, shotsTaken: new Map(), marks: new Set(), wantsRematch: false };
}

export class Game {
  constructor(id, { name = id, ownerId = null } = {}) {
    this.id = id;
    this.name = name;
    this.ownerId = ownerId;
    this.createdAt = Date.now();
    this.updatedAt = this.createdAt;
    this.seats = [null, null];
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.proposal = null; // { by, settings }
    this.phase = 'waiting';
    this.turn = 0;
    this.winner = null;
    this.lastShot = null; // { by, r, c, result }
    this.round = 1;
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

  isEmpty() { return this.seats.every((s) => !s); }

  leave(seat) {
    // Free the seat entirely; the game goes back to waiting for a player.
    this.seats[seat] = null;
    const other = this.seats[1 - seat];
    this.resetRound();
    if (other) { other.confirmed = false; }
    this.phase = 'waiting';
  }

  resetRound() {
    for (const s of this.seats) {
      if (!s) continue;
      Object.assign(s, { confirmed: false, ready: false, ships: null, shotsTaken: new Map(), marks: new Set(), wantsRematch: false });
    }
    this.proposal = null;
    this.winner = null;
    this.lastShot = null;
  }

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
  place(seat, ships) {
    if (this.phase !== 'placement') return 'wrong_phase';
    const err = validatePlacement(ships, this.settings);
    if (err) return err;
    this.seats[seat].ships = ships.map((s) => ({
      typeId: s.typeId,
      orientation: s.orientation | 0, row: s.row | 0, col: s.col | 0,
      cells: shipCells(s.typeId, s.orientation | 0, s.row | 0, s.col | 0),
      hits: new Set(),
    }));
    this.seats[seat].ready = true;
    if (this.seats.every((s) => s && s.ready)) {
      this.phase = 'battle';
      this.turn = (this.round - 1) % 2; // alternate who starts each round
    }
    return null;
  }

  unready(seat) {
    if (this.phase !== 'placement') return 'wrong_phase';
    this.seats[seat].ready = false;
    return null;
  }

  // ---- battle phase ----------------------------------------------------
  shoot(seat, r, c) {
    if (this.phase !== 'battle') return 'wrong_phase';
    if (this.turn !== seat) return 'not_your_turn';
    const size = this.settings.size;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= size || c >= size) return 'bad_cell';
    const me = this.seats[seat];
    const target = this.seats[1 - seat];
    const k = key(r, c);
    if (me.shotsTaken.has(k)) return 'already_shot';

    const ship = target.ships.find((s) => s.cells.some(([sr, sc]) => sr === r && sc === c));
    let result = 'miss';
    if (ship) {
      ship.hits.add(k);
      result = ship.hits.size === ship.cells.length ? 'sunk' : 'hit';
    }
    me.shotsTaken.set(k, result === 'miss' ? 'miss' : 'hit');
    me.marks.delete(k);
    this.lastShot = { by: seat, r, c, result, typeId: ship && result === 'sunk' ? ship.typeId : null };

    if (target.ships.every((s) => s.hits.size === s.cells.length)) {
      this.phase = 'over';
      this.winner = seat;
      return null;
    }
    if (result === 'miss' || !this.settings.hitAgain) this.turn = 1 - seat;
    return null;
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

  // ---- views ------------------------------------------------------------
  /** What one seat is allowed to know. The opponent's ships are never sent until the game is over. */
  viewFor(seat) {
    const me = seat >= 0 ? this.seats[seat] : null;
    const opp = seat >= 0 ? this.seats[1 - seat] : null;
    const size = this.settings.size;
    const sunkShips = (owner) => (owner?.ships || [])
      .filter((s) => s.hits.size === s.cells.length)
      .map((s) => ({ typeId: s.typeId, cells: s.cells, halo: halo(s.cells, size) }));
    const pub = (s) => s && { name: s.name, connected: s.connected, confirmed: s.confirmed, ready: s.ready, wantsRematch: s.wantsRematch };

    // Watchers see what both players know together: every shot, and ships only once sunk.
    // Afloat ships stay hidden until the game is over, so a second tab gives nobody an edge.
    const board = (owner, shooter) => owner && {
      incoming: shooter ? [...shooter.shotsTaken].map(([k, v]) => [...k.split(',').map(Number), v]) : [],
      sunk: sunkShips(owner),
      fleetLeft: owner.ships ? owner.ships.filter((s) => s.hits.size < s.cells.length).map((s) => s.typeId) : null,
      ships: this.phase === 'over' && owner.ships ? owner.ships.map((s) => ({ typeId: s.typeId, cells: s.cells })) : null,
    };
    const spectate = seat < 0 ? [board(this.seats[0], this.seats[1]), board(this.seats[1], this.seats[0])] : null;

    return {
      spectate,
      room: this.id,
      name: this.name,
      ownerId: this.ownerId,
      phase: this.phase,
      you: seat,
      players: this.seats.map(pub),
      settings: this.settings,
      proposal: this.proposal,
      turn: this.turn,
      winner: this.winner,
      round: this.round,
      lastShot: this.lastShot,
      me: me && {
        ships: me.ships && me.ships.map((s) => ({ typeId: s.typeId, orientation: s.orientation, row: s.row, col: s.col, cells: s.cells, hits: [...s.hits] })),
        shots: [...me.shotsTaken].map(([k, v]) => [...k.split(',').map(Number), v]),
        marks: [...me.marks].map((k) => k.split(',').map(Number)),
        incoming: opp ? [...opp.shotsTaken].map(([k, v]) => [...k.split(',').map(Number), v]) : [],
      },
      enemy: opp && {
        sunk: sunkShips(opp),
        fleetLeft: opp.ships ? opp.ships.filter((s) => s.hits.size < s.cells.length).map((s) => s.typeId) : null,
        ships: this.phase === 'over' && opp.ships ? opp.ships.map((s) => ({ typeId: s.typeId, cells: s.cells })) : null,
      },
    };
  }

  /** One line in the harbour list. */
  summary() {
    return {
      id: this.id, name: this.name, ownerId: this.ownerId, phase: this.phase, round: this.round,
      size: this.settings.size, updatedAt: this.updatedAt,
      players: this.seats.map((s) => s && { userId: s.userId, name: s.name, connected: s.connected }),
      turn: this.phase === 'battle' ? this.turn : null, winner: this.winner,
    };
  }

  // ---- persistence: plain JSON (Maps and Sets flattened) ------------------
  toJSON() {
    const seat = (s) => s && {
      userId: s.userId, name: s.name, confirmed: s.confirmed, ready: s.ready, wantsRematch: s.wantsRematch,
      ships: s.ships && s.ships.map((x) => ({ typeId: x.typeId, orientation: x.orientation, row: x.row, col: x.col, cells: x.cells, hits: [...x.hits] })),
      shotsTaken: [...s.shotsTaken], marks: [...s.marks],
    };
    return {
      v: 1, id: this.id, name: this.name, ownerId: this.ownerId, createdAt: this.createdAt, updatedAt: this.updatedAt,
      seats: this.seats.map(seat), settings: this.settings, proposal: this.proposal, phase: this.phase,
      turn: this.turn, winner: this.winner, lastShot: this.lastShot, round: this.round,
    };
  }

  static fromJSON(d) {
    const g = new Game(d.id, { name: d.name, ownerId: d.ownerId });
    Object.assign(g, {
      createdAt: d.createdAt, updatedAt: d.updatedAt, settings: d.settings, proposal: d.proposal, phase: d.phase,
      turn: d.turn, winner: d.winner, lastShot: d.lastShot, round: d.round,
    });
    g.seats = d.seats.map((s) => s && {
      userId: s.userId, name: s.name, connected: false, confirmed: s.confirmed, ready: s.ready, wantsRematch: s.wantsRematch,
      ships: s.ships && s.ships.map((x) => ({ ...x, hits: new Set(x.hits) })),
      shotsTaken: new Map(s.shotsTaken), marks: new Set(s.marks),
    });
    return g;
  }
}
