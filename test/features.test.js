import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../game.js';
import { chooseMove, botPlacement, COMPUTER } from '../bot.js';
import { sanitizeSettings, orientations, TYPE_BY_ID, DEFAULT_SETTINGS } from '../public/shared/rules.js';
import { fitShape } from '../public/scene.js';
import { emptyProfile, applyResult, publicProfile, ACHIEVEMENTS } from '../stats.js';
import { PLACES, DEFAULT_PLACE } from '../public/shared/places.js';
import fs from 'node:fs';

function start(settings) {
  const g = new Game('f');
  g.join({ id: 'a', name: 'Anna' });
  g.join(COMPUTER);
  if (settings) { assert.equal(g.propose(0, settings), null); g.answerProposal(1, true); }
  g.confirmSettings(0); g.confirmSettings(1);
  for (const s of [0, 1]) { const p = botPlacement(g.settings); assert.equal(g.place(s, p.ships, { decoys: p.decoys, mines: p.mines }), null); }
  return g;
}

test('new shapes: seaplane and destroyer, every orientation drawable', () => {
  for (const id of ['T4', 'DS7']) {
    for (const shape of orientations(id)) assert.ok(fitShape(TYPE_BY_ID[id].cells, shape), `${id} fits`);
  }
  assert.ok(sanitizeSettings({ ...DEFAULT_SETTINGS, fleet: { ...DEFAULT_SETTINGS.fleet, T4: 1, DS7: 1 } }));
});

test('the computer seat is connected, and plays a whole game without an illegal move', () => {
  const g = start({ ...DEFAULT_SETTINGS, fleet: { ...DEFAULT_SETTINGS.fleet, T4: 1, DS7: 1 } });
  assert.equal(g.botSeat, 1);
  assert.equal(g.seats[1].connected, true);
  assert.equal(g.viewFor(0).players[1].bot, true);
  let n = 0;
  while (g.phase === 'battle' && n++ < 400) {
    const seat = g.turn;
    const m = chooseMove(g.viewFor(seat));
    const err = m.type === 'shoot' ? g.shoot(seat, m.r, m.c) : g.fire(seat, m.weapon, m.at);
    assert.equal(err, null, JSON.stringify(m));
  }
  assert.equal(g.phase, 'over');
  // a room with only the computer left counts as empty
  g.seats[0] = null;
  assert.equal(g.isEmpty(), true);
});

test('the computer finishes off a wounded ship', () => {
  const g = new Game('h');
  g.join({ id: 'a', name: 'Anna' }); g.join(COMPUTER);
  g.propose(0, { size: 10, fleet: { I3: 1 }, arsenal: {} }); g.answerProposal(1, true);
  g.confirmSettings(0); g.confirmSettings(1);
  g.place(0, [{ typeId: 'I3', orientation: 0, row: 4, col: 4 }]);
  g.place(1, [{ typeId: 'I3', orientation: 0, row: 0, col: 0 }]);
  g.turn = 1;
  g.shoot(1, 4, 5); // a hit in the middle of the tug
  g.turn = 1;
  const m = chooseMove(g.viewFor(1));
  assert.equal(m.type, 'shoot');
  assert.ok(Math.abs(m.r - 4) + Math.abs(m.c - 5) === 1, `next shot ${m.r},${m.c} is beside the hit`);
});

test('turn timer: off by default, passes the turn when time runs out, waits while nobody watches', () => {
  assert.equal(DEFAULT_SETTINGS.turnTime, 0);
  assert.equal(sanitizeSettings({ ...DEFAULT_SETTINGS, turnTime: 45 }), null);
  const g = start({ ...DEFAULT_SETTINGS, turnTime: 30 });
  assert.equal(g.phase, 'battle');
  const t0 = g.turnEndsAt;
  assert.ok(t0 > Date.now());
  const who = g.turn;
  assert.equal(g.tick(t0 + 1, { paused: true }), false);
  assert.equal(g.turn, who, 'paused: no skip');
  assert.equal(g.tick(g.turnEndsAt + 1), true);
  assert.equal(g.turn, 1 - who);
  assert.equal(g.lastAction.events[0].weapon, 'timeout');
  assert.equal(g.seats[who].tally.timeouts, 1);
  const untimed = start();
  assert.equal(untimed.turnEndsAt, null);
  assert.equal(untimed.tick(Date.now() + 1e9), false);
});

test('achievements: earned once, with the round that earned them', () => {
  const ids = ACHIEVEMENTS.map((a) => a.id);
  assert.equal(ids.length, 20);
  assert.equal(new Set(ids).size, 20);
  const tally = (x = {}) => ({ shots: 20, hits: 14, sunk: 3, decoyHits: 0, mineHits: 0, bomb: 0, torpedo: 0, seeker: 0, mineSunk: 0, bombSunk: 1, torpedoSunk: 0, hitRun: 0, maxHitRun: 5, timeouts: 0, ...x });
  const result = (winner, opp) => ({
    room: 'r', name: 'R', round: 1, at: 1000, size: 10, winner,
    seats: [{ userId: 'a', name: 'A', tally: tally(), shipsLost: 0, fleet: 3 }, { userId: opp.id, name: 'X', bot: !!opp.bot, tally: tally({ decoyHits: 1 }), shipsLost: 3, fleet: 3 }],
  });
  const p = emptyProfile('a');
  applyResult(p, result(0, COMPUTER), 0);
  assert.deepEqual(p.newAchievements.sort(), ['beat_computer', 'bomb_sink', 'first_win', 'flawless', 'hit_run_5', 'sharpshooter'].sort());
  applyResult(p, result(1, { id: 'b' }), 0); // lose to b
  applyResult(p, result(0, { id: 'b' }), 0); // then beat b
  assert.ok(p.newAchievements.includes('revenge'));
  assert.ok(!p.newAchievements.includes('first_win'), 'not twice');
  const pub = publicProfile(p, { id: 'a', name: 'A', createdAt: 0 });
  assert.equal(pub.achievements.length, 20);
  assert.equal(pub.achievements.find((a) => a.id === 'first_win').at, 1000);
  assert.equal(pub.achievements.find((a) => a.id === 'wins_50').at, null);
});

test('a room keeps its battlefield; unknown or old rooms are in Bratislava', () => {
  const g = new Game('bf', { name: 'Solisko', ownerId: 'a', place: 'tatry' });
  g.join({ id: 'a', name: 'Anna' });
  assert.equal(g.viewFor(0).place, 'tatry');
  assert.equal(g.summary().place, 'tatry');
  assert.equal(Game.fromJSON(JSON.parse(JSON.stringify(g))).viewFor(0).place, 'tatry');
  assert.equal(new Game('x', { place: 'atlantis' }).summary().place, DEFAULT_PLACE);
  const old = JSON.parse(JSON.stringify(g));
  delete old.place;
  assert.equal(Game.fromJSON(old).summary().place, 'bratislava');
  for (const p of PLACES) {
    assert.ok(p.name.sk && p.name.en && p.water.sk && p.roomNames.length >= 8, p.id);
    assert.ok(fs.existsSync(new URL(`../public/map/${p.id}.svg`, import.meta.url)), `${p.id} map`);
  }
  const meta = JSON.parse(fs.readFileSync(new URL('../public/map/maps.json', import.meta.url), 'utf8'));
  assert.deepEqual(meta.bratislava.bridges.map((b) => b.name), ['Most SNP', 'Starý most', 'Most Apollo']);
});
