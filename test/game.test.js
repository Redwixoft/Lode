import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../game.js';
import { randomPlacement, validatePlacement, orientations, DEFAULT_SETTINGS, sanitizeSettings } from '../public/shared/rules.js';

test('orientations', () => {
  assert.equal(orientations('O4').length, 1);
  assert.equal(orientations('I4').length, 2);
  assert.equal(orientations('I1').length, 1);
});

test('touching ships rejected', () => {
  const s = DEFAULT_SETTINGS;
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
  assert.ok(!JSON.stringify(w).includes('"cells"'), 'no ship cells leak to watchers');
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
  g.place(0, randomPlacement(g.settings)); g.place(1, randomPlacement(g.settings));
  g.shoot(g.turn, 3, 3); g.toggleMark(g.turn, 4, 4);
  const back = Game.fromJSON(JSON.parse(JSON.stringify(g.toJSON())));
  assert.deepEqual(back.viewFor(0), g.viewFor(0));
  assert.deepEqual(back.viewFor(1), g.viewFor(1));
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
