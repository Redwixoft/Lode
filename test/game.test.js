import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../game.js';
import { randomPlacement, randomCells, validatePlacement, orientations, DEFAULT_SETTINGS, sanitizeSettings } from '../public/shared/rules.js';
import { emptyProfile, applyResult, publicProfile } from '../stats.js';

test('orientations', () => {
  assert.equal(orientations('O4').length, 1);
  assert.equal(orientations('I4').length, 2);
  assert.equal(orientations('I1').length, 1);
});

test('touching ships rejected', () => {
  const s = { ...DEFAULT_SETTINGS, arsenal: {} };
  const ok = randomPlacement(s);
  assert.equal(validatePlacement(ok, s), null);
  const bad = structuredClone(ok);
  bad[1] = { ...bad[0], typeId: bad[1].typeId, row: bad[0].row, col: bad[0].col };
  assert.notEqual(validatePlacement(bad, s), null);
});

test('impossible fleet rejected', () => {
  assert.equal(sanitizeSettings({ size: 8, fleet: { I5: 5, I4: 5 }, hitAgain: false }), null);
  assert.ok(sanitizeSettings({ size: 10, fleet: { I4: 1, I3: 3, O4: 2, I2: 2 }, hitAgain: true }));
});

test('full game flow, strict turns, opponent ships hidden', () => {
  const g = new Game('t');
  const A = { id: 'a', name: 'Anna' }, B = { id: 'b', name: 'Boris' };
  assert.equal(g.join(A).seat, 0);
  assert.equal(g.phase, 'waiting');
  assert.equal(g.join(B).seat, 1);
  assert.equal(g.join({ id: 'c', name: 'C' }).error, 'game_full');
  assert.equal(g.phase, 'settings');
  assert.equal(g.propose(0, { size: 10, fleet: { I2: 1 }, hitAgain: false }), null);
  assert.equal(g.confirmSettings(1), 'proposal_pending');
  assert.equal(g.answerProposal(1, true), null);
  assert.deepEqual(g.settings.fleet.I2, 1);
  g.confirmSettings(0); g.confirmSettings(1);
  assert.equal(g.phase, 'placement');
  g.place(0, [{ typeId: 'I2', orientation: 0, row: 0, col: 0 }]);
  g.place(1, [{ typeId: 'I2', orientation: 0, row: 5, col: 5 }]);
  assert.equal(g.phase, 'battle');
  assert.equal(g.viewFor(0).enemy.ships, null);
  assert.equal(g.join(A).seat, 0, 'same account gets the same seat back (another device)');
  assert.equal(g.shoot(1, 0, 0), 'not_your_turn');
  g.shoot(0, 5, 5); // hit, strict -> turn passes
  assert.equal(g.turn, 1);
  g.shoot(1, 9, 9);
  // a watcher sees shots but not afloat ships
  const w = g.viewFor(-1);
  assert.equal(w.me, null);
  assert.deepEqual(w.spectate[1].incoming, [[5, 5, 'hit']]);
  assert.equal(w.spectate[1].ships, null);
  assert.equal(w.spectate[1].sunk.length, 0);
  assert.ok(!JSON.stringify(w).includes('orientation'), 'no ship placements leak to watchers');
  assert.equal(w.spectate[1].decoys, null);
  g.shoot(0, 5, 6); // sunk -> win
  assert.equal(g.phase, 'over');
  assert.equal(g.winner, 0);
  assert.ok(g.viewFor(1).enemy.ships);
  g.rematch(0); g.rematch(1);
  assert.equal(g.phase, 'settings');
  assert.equal(g.turn, 0);
});

test('saved game restores exactly', () => {
  const g = new Game('s', { name: 'Devín', ownerId: 'a' });
  g.join({ id: 'a', name: 'Anna' }); g.join({ id: 'b', name: 'Boris' });
  g.confirmSettings(0); g.confirmSettings(1);
  for (const seat of [0, 1]) {
    const { ships, decoys } = randomPlacement(g.settings, 200, { withDecoys: true });
    assert.equal(g.place(seat, ships, { decoys, mines: randomCells(2, 10) }), null);
  }
  assert.equal(g.phase === 'battle' || g.phase === 'over', true);
  g.shoot(g.turn, 3, 3); g.toggleMark(g.turn, 4, 4);
  const back = Game.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
  const view = (x, seat) => { const v = x.viewFor(seat); delete v.now; return v; }; // now: the server's clock
  assert.deepEqual(view(back, 0), view(g, 0));
  assert.deepEqual(view(back, 1), view(g, 1));
  assert.equal(back.name, 'Devín');
});

test('accounts: names and password hashes', async () => {
  const { cleanName, nameKey, hashPassword, verifyPassword } = await import('../auth.js');
  assert.equal(cleanName('  Tomáš   K. '), 'Tomáš K.');
  assert.equal(cleanName('x'), null);
  assert.equal(cleanName('<script>'), null);
  assert.equal(nameKey('TOMÁŠ'), nameKey('tomáš'));
  const h = await hashPassword('kotva-123');
  assert.ok(!h.includes('kotva'));
  assert.equal(await verifyPassword('kotva-123', h), true);
  assert.equal(await verifyPassword('kotva-124', h), false);
});

// ---- arsenal -----------------------------------------------------------------
/** Two players in battle on a 10x10 grid with one ship each, plus the given arsenal and placements. */
function battle({ arsenal, a = {}, b = {}, hitAgain = false, aShips, bShips } = {}) {
  const g = new Game('w');
  g.join({ id: 'a', name: 'Anna' }); g.join({ id: 'b', name: 'Boris' });
  g.propose(0, { size: 10, fleet: { I3: 1 }, hitAgain, arsenal: { bomb: 0, torpedo: 0, seeker: 0, decoy: 0, mine: 0, ...arsenal } });
  g.answerProposal(1, true);
  g.confirmSettings(0); g.confirmSettings(1);
  assert.equal(g.phase, 'placement');
  assert.equal(g.place(0, aShips || [{ typeId: 'I3', orientation: 0, row: 0, col: 0 }], a), null);
  assert.equal(g.place(1, bShips || [{ typeId: 'I3', orientation: 0, row: 5, col: 3 }], b), null);
  return g;
}

test('arsenal is part of the agreed settings', () => {
  const s = sanitizeSettings({ size: 10, fleet: { I3: 1 }, arsenal: { bomb: 2, mine: 3 } });
  assert.deepEqual(s.arsenal, { bomb: 2, torpedo: 0, seeker: 0, decoy: 0, mine: 3 });
  assert.equal(sanitizeSettings({ size: 10, fleet: { I3: 1 }, arsenal: { bomb: 9 } }), null);
  assert.deepEqual(DEFAULT_SETTINGS.arsenal, { bomb: 1, torpedo: 1, seeker: 1, decoy: 1, mine: 2 });
});

test('placement needs the decoys and mines the settings ask for', () => {
  const g = battle({ arsenal: { decoy: 1, mine: 2 }, a: { decoys: [[9, 9]], mines: [[0, 0], [1, 1]] }, b: { decoys: [[9, 0]], mines: [[2, 2], [3, 3]] } });
  assert.equal(g.phase, 'battle');
  const h = new Game('x');
  h.join({ id: 'a', name: 'A' }); h.join({ id: 'b', name: 'B' });
  h.confirmSettings(0); h.confirmSettings(1);
  const { ships, decoys } = randomPlacement(h.settings, 200, { withDecoys: true });
  assert.equal(h.place(0, ships, { decoys: [], mines: [[0, 0], [1, 1]] }), 'fleet_mismatch');
  const s0 = ships[0];
  const onShip = [s0.row, s0.col];
  assert.equal(h.place(0, ships, { decoys: [onShip], mines: [[0, 0], [1, 1]] }), 'ships_touch');
  assert.equal(h.place(0, ships, { decoys, mines: [[4, 4], [4, 4]] }), 'bad_placement');
  assert.equal(h.place(0, ships, { decoys, mines: [[4, 4], [4, 5]] }), null);
});

test('bomb strikes 2x2, once', () => {
  const g = battle({ arsenal: { bomb: 1 } });
  assert.equal(g.turn, 0);
  assert.equal(g.fire(0, 'bomb', { r: 5, c: 4 }), null); // B's tug is at F4-F6 (row 5, cols 3..5)
  const cells = g.lastAction.events[0].cells;
  assert.equal(cells.length, 4);
  assert.deepEqual(cells.filter((x) => x.result === 'hit').map((x) => [x.r, x.c]), [[5, 4], [5, 5]]);
  assert.equal(g.turn, 1, 'strict turns: the turn passes');
  g.shoot(1, 9, 9);
  assert.equal(g.fire(0, 'bomb', { r: 0, c: 0 }), 'no_weapon');
  assert.equal(g.viewFor(0).me.left.bomb, 0);
  assert.equal(g.viewFor(1).enemy.left.bomb, 0);
  // the bomb is clamped inside the grid
  const h = battle({ arsenal: { bomb: 1 } });
  h.fire(0, 'bomb', { r: 9, c: 9 });
  assert.deepEqual(h.lastAction.events[0].cells.map((x) => [x.r, x.c]), [[8, 8], [8, 9], [9, 8], [9, 9]]);
});

test('torpedo runs along a row and stops at the first ship', () => {
  const g = battle({ arsenal: { torpedo: 2 }, hitAgain: true });
  assert.equal(g.fire(0, 'torpedo', { row: 5, dir: 'right' }), null);
  const cells = g.lastAction.events[0].cells;
  assert.deepEqual(cells.map((x) => [x.c, x.result]), [[0, 'miss'], [1, 'miss'], [2, 'miss'], [3, 'hit']]);
  assert.equal(g.turn, 0, 'a hit with hit-again keeps the turn');
  assert.equal(g.seats[0].shotsTaken.get('5,4'), undefined, 'cells past the hit stay unknown');
  // from the other side it passes nothing struck and stops at col 5
  g.fire(0, 'torpedo', { row: 5, dir: 'left' });
  assert.deepEqual(g.lastAction.events[0].cells.map((x) => x.c), [9, 8, 7, 6, 5]);
  assert.equal(g.seats[0].tally.shots, 2, 'each torpedo counts as one shot');
});

test('torpedo across open water reveals the row and misses', () => {
  const g = battle({ arsenal: { torpedo: 1 } });
  g.fire(0, 'torpedo', { row: 2, dir: 'right' });
  const cells = g.lastAction.events[0].cells;
  assert.equal(cells.length, 10);
  assert.ok(cells.every((x) => x.result === 'miss'));
  assert.equal(g.turn, 1);
});

test('seeker counts ship cells in a column, decoys included, and passes the turn', () => {
  const g = battle({ arsenal: { seeker: 2, decoy: 1 }, b: { decoys: [[0, 4]], mines: [] }, a: { decoys: [[9, 9]], mines: [] } });
  assert.equal(g.fire(0, 'seeker', { col: 4 }), null);
  assert.equal(g.lastAction.events[0].count, 2); // tug cell F5 and the decoy at A5
  assert.equal(g.turn, 1);
  g.shoot(1, 9, 0);
  assert.equal(g.fire(0, 'seeker', { col: 4 }), 'already_scanned');
  assert.deepEqual(g.viewFor(1).me.enemyScans, [{ col: 4, count: 2 }]);
});

test('decoy answers hit, then unmasks once the water around it is known', () => {
  const g = battle({ arsenal: { decoy: 1 }, hitAgain: true, a: { decoys: [[9, 9]] }, b: { decoys: [[2, 2]] } });
  g.shoot(0, 2, 2);
  assert.equal(g.lastAction.events[0].cells[0].result, 'hit');
  assert.equal(g.turn, 0, 'looks like a real hit');
  const v = g.viewFor(0);
  assert.equal(v.enemy.decoys, null, 'nothing gives the decoy away yet');
  assert.deepEqual(v.me.shots, [[2, 2, 'hit']]);
  for (const [r, c] of [[1, 2], [3, 2], [2, 1]]) { g.shoot(g.turn === 0 ? 0 : 1, r, c); if (g.turn === 1) g.shoot(1, 9 - r, 9 - c); }
  if (g.turn === 1) g.shoot(1, 7, 7);
  g.shoot(0, 2, 3);
  const e = g.lastAction.events[0];
  assert.deepEqual(e.decoys, [[2, 2]]);
  assert.equal(g.seats[0].shotsTaken.get('2,2'), 'decoy');
  assert.equal(g.seats[0].tally.hits, 0, 'a decoy is not a real hit');
  assert.equal(g.seats[0].tally.decoyHits, 1);
});

test('mines go off when the battle starts', () => {
  const g = battle({ arsenal: { mine: 2 }, a: { mines: [[5, 3], [0, 9]] }, b: { mines: [[7, 7], [8, 8]] } });
  assert.equal(g.phase, 'battle');
  const ev = g.lastAction.events;
  assert.equal(ev.length, 2);
  assert.deepEqual(ev[0].cells.map((x) => x.result), ['hit', 'miss']);
  assert.deepEqual(ev[1].cells.map((x) => x.result), ['miss', 'miss']);
  assert.equal(g.seats[0].tally.mineHits, 1);
  assert.equal(g.seats[0].tally.shots, 0, 'mines are not counted as shots');
  // mines are hidden from the enemy until they go off
  assert.deepEqual(g.viewFor(1).me.enemyMines, [[5, 3], [0, 9]]);
  // watcher sees them too, but never the ships
  const w = g.viewFor(-1);
  assert.deepEqual(w.spectate[1].mines, [[5, 3], [0, 9]]);
  assert.equal(w.spectate[1].ships, null);
});

test('mines can sink a ship and even win', () => {
  const g = battle({ arsenal: { mine: 3 }, a: { mines: [[5, 3], [5, 4], [5, 5]] }, b: { mines: [[9, 9], [8, 8], [7, 7]] } });
  assert.equal(g.phase, 'over');
  assert.equal(g.winner, 0);
  assert.equal(g.lastAction.events[0].cells[2].result, 'sunk');
});

test('a finished round is recorded once into both profiles', () => {
  const g = battle({ arsenal: { bomb: 1 } });
  g.fire(0, 'bomb', { r: 5, c: 3 }); // hits F4, F5
  g.shoot(1, 9, 9);
  g.shoot(0, 5, 5); // sunk, A wins
  assert.equal(g.phase, 'over');
  const res = g.takeResult();
  assert.ok(res);
  assert.equal(g.takeResult(), null, 'only once');
  const pa = applyResult(emptyProfile('a'), res, 0);
  const pb = applyResult(emptyProfile('b'), res, 1);
  assert.equal(pa.wins, 1); assert.equal(pb.losses, 1);
  assert.equal(pa.shots, 5); assert.equal(pa.hits, 3); assert.equal(pa.bomb, 1); assert.equal(pa.fastestWin, 5);
  assert.equal(pa.opponents.b.wins, 1);
  const pub = publicProfile(pa, { id: 'a', name: 'Anna', createdAt: 1, pass: 'secret' });
  assert.equal(pub.accuracy, 60);
  assert.equal(pub.winRate, 100);
  assert.ok(!JSON.stringify(pub).includes('secret'));
  // survives a save and a rematch does not re-record the old round
  const back = Game.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
  assert.equal(back.takeResult(), null);
});

test('default arsenal, also for rooms saved before it existed', () => {
  assert.deepEqual(new Game('n').settings.arsenal, { bomb: 1, torpedo: 1, seeker: 1, decoy: 1, mine: 2 });
  const old = new Game('o');
  old.join({ id: 'a', name: 'A' }); old.join({ id: 'b', name: 'B' });
  const saved = JSON.parse(JSON.stringify(old.toJSON()));
  delete saved.settings.arsenal;
  assert.deepEqual(Game.fromJSON(saved).settings.arsenal, { bomb: 1, torpedo: 1, seeker: 1, decoy: 1, mine: 2 });
  saved.phase = 'battle';
  assert.equal(Game.fromJSON(saved).settings.arsenal, undefined, 'a game in progress keeps its rules');
});


test('a decoy unmasks when a side is certain water next to a sunk ship', () => {
  const g = new Game('d');
  g.join({ id: 'a', name: 'A' }); g.join({ id: 'b', name: 'B' });
  g.propose(0, { size: 10, fleet: { I2: 2 }, hitAgain: true, arsenal: { decoy: 1 } });
  g.answerProposal(1, true);
  g.confirmSettings(0); g.confirmSettings(1);
  g.place(0, [{ typeId: 'I2', orientation: 0, row: 7, col: 0 }, { typeId: 'I2', orientation: 0, row: 7, col: 5 }], { decoys: [[0, 9]] });
  // B: a launch at C5-C6 and a decoy at C3, whose right side C4 borders the launch
  g.place(1, [{ typeId: 'I2', orientation: 0, row: 2, col: 4 }, { typeId: 'I2', orientation: 0, row: 9, col: 8 }], { decoys: [[2, 2]] });
  assert.equal(g.phase, 'battle');
  let theirs = 0;
  const mine = (r, c) => { if (g.turn === 1) { g.shoot(1, 5, theirs); theirs += 1; } assert.equal(g.shoot(0, r, c), null); };
  for (const [r, c] of [[2, 2], [1, 2], [3, 2], [2, 1]]) mine(r, c);
  assert.equal(g.seats[0].shotsTaken.get('2,2'), 'hit', 'C4 is not known yet');
  mine(2, 4);
  mine(2, 5); // sinks the launch: C4 becomes certain water
  assert.equal(g.seats[0].shotsTaken.get('2,2'), 'decoy');
  assert.deepEqual(g.lastAction.events[0].decoys, [[2, 2]]);
  assert.equal(g.seats[0].shotsTaken.has('2,3'), false, 'C4 itself was never shot');
});
