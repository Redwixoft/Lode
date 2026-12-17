// Player profiles: lifetime stats, head-to-head records and recent games.
// Pure functions; the server keeps one profile per account and saves it after every finished round.

import { PLACES } from './public/shared/places.js';

const RECENT = 20;
const won = (p, place) => (p.placeWins?.[place] || 0) >= 1;

/**
 * Achievements, in the order the logbook shows them. `check(p, round)` runs after each finished round;
 * `round` describes that round (see applyResult). Lifetime ones look only at the profile.
 */
export const ACHIEVEMENTS = [
  { id: 'first_win', lifetime: true, check: (p) => p.wins >= 1 },
  { id: 'wins_10', lifetime: true, check: (p) => p.wins >= 10 },
  { id: 'wins_50', lifetime: true, check: (p) => p.wins >= 50 },
  { id: 'games_25', lifetime: true, check: (p) => p.games >= 25 },
  { id: 'streak_3', lifetime: true, check: (p) => p.bestStreak >= 3 },
  { id: 'streak_5', lifetime: true, check: (p) => p.bestStreak >= 5 },
  { id: 'sunk_50', lifetime: true, check: (p) => p.sunk >= 50 },
  { id: 'rivals_5', lifetime: true, check: (p) => Object.keys(p.opponents).filter((id) => id !== 'computer').length >= 5 },
  { id: 'flawless', check: (p, g) => g.won && g.shipsLost === 0 },
  { id: 'last_ship', check: (p, g) => g.won && g.fleet > 1 && g.fleet - g.shipsLost === 1 },
  { id: 'sharpshooter', check: (p, g) => g.won && g.tally.shots >= 10 && g.tally.hits / g.tally.shots >= 0.6 },
  { id: 'hit_run_5', check: (p, g) => g.tally.maxHitRun >= 5 },
  { id: 'mine_sink', check: (p, g) => g.tally.mineSunk > 0 },
  { id: 'bomb_sink', check: (p, g) => g.tally.bombSunk > 0 },
  { id: 'torpedo_sink', check: (p, g) => g.tally.torpedoSunk > 0 },
  { id: 'full_arsenal', check: (p, g) => g.won && g.tally.bomb > 0 && g.tally.torpedo > 0 && g.tally.seeker > 0 },
  { id: 'fooled_3', lifetime: true, check: (p) => p.decoyHits >= 3 },
  { id: 'decoy_master', lifetime: true, check: (p) => p.decoysFooled >= 3 },
  { id: 'beat_computer', check: (p, g) => g.won && g.vsComputer },
  { id: 'revenge', check: (p, g) => g.won && !g.vsComputer && g.lostBefore > 0 && g.winsBefore === 0 },
  // one for each battlefield, and one for all of them
  ...PLACES.map((pl) => ({ id: `win_${pl.id}`, lifetime: true, check: (p) => won(p, pl.id) })),
  { id: 'win_all_places', lifetime: true, check: (p) => PLACES.every((pl) => won(p, pl.id)) },
];

/** Profiles from before battlefields existed: every game then was in Bratislava. */
function backfillPlaces(p) {
  if (!p.placeWins) p.placeWins = { bratislava: p.wins || 0 };
}

export function emptyProfile(userId) {
  return {
    userId,
    games: 0, wins: 0, losses: 0,
    shots: 0, hits: 0, sunk: 0, shipsLost: 0,
    decoyHits: 0, mineHits: 0, bomb: 0, torpedo: 0, seeker: 0,
    decoysFooled: 0, // times the opponent shot one of your decoys
    streak: 0, bestStreak: 0, fastestWin: null, // fewest shots in a won round
    opponents: {}, // userId -> { name, wins, losses }
    recent: [], // newest first
    achievements: {}, // id -> when it was earned
    placeWins: {}, // battlefield id -> rounds won there
  };
}

/** Add one finished round to the profile of the player in seat `seat`. Returns the profile. */
export function applyResult(p, result, seat) {
  backfillPlaces(p);
  Object.assign(p, { ...emptyProfile(p.userId), ...p }); // profiles saved before newer fields existed
  const me = result.seats[seat];
  const them = result.seats[1 - seat];
  const won = result.winner === seat;
  const t = me.tally;
  const before = p.opponents[them.userId] || { wins: 0, losses: 0 };
  const round = {
    won, tally: t, shipsLost: me.shipsLost, fleet: me.fleet,
    vsComputer: !!them.bot, winsBefore: before.wins, lostBefore: before.losses,
  };
  p.decoysFooled += them.tally.decoyHits || 0;
  p.games += 1;
  if (won) p.wins += 1; else p.losses += 1;
  if (won) { const at = result.place || 'bratislava'; p.placeWins[at] = (p.placeWins[at] || 0) + 1; }
  p.shots += t.shots; p.hits += t.hits; p.sunk += t.sunk; p.shipsLost += me.shipsLost;
  p.decoyHits += t.decoyHits; p.mineHits += t.mineHits;
  p.bomb += t.bomb; p.torpedo += t.torpedo; p.seeker += t.seeker;
  p.streak = won ? p.streak + 1 : 0;
  p.bestStreak = Math.max(p.bestStreak, p.streak);
  if (won && (p.fastestWin === null || t.shots < p.fastestWin)) p.fastestWin = t.shots;
  const o = p.opponents[them.userId] || { name: them.name, wins: 0, losses: 0 };
  o.name = them.name;
  if (won) o.wins += 1; else o.losses += 1;
  p.opponents[them.userId] = o;
  p.recent.unshift({
    at: result.at, room: result.name, place: result.place, round: result.round, size: result.size,
    opponentId: them.userId, opponent: them.name, won,
    shots: t.shots, hits: t.hits, sunk: t.sunk, shipsLost: me.shipsLost, fleet: me.fleet,
  });
  p.recent.length = Math.min(p.recent.length, RECENT);
  p.newAchievements = [];
  for (const a of ACHIEVEMENTS) {
    if (p.achievements[a.id] || !a.check(p, round)) continue;
    p.achievements[a.id] = result.at;
    p.newAchievements.push(a.id);
  }
  return p;
}

/**
 * Award the lifetime achievements a profile already qualifies for (stats kept from before achievements existed).
 * Returns true when something was added, so the caller can save the profile.
 */
export function catchUpAchievements(p) {
  p.achievements ||= {};
  p.decoysFooled ||= 0;
  backfillPlaces(p);
  let added = false;
  for (const a of ACHIEVEMENTS) {
    if (a.lifetime && !p.achievements[a.id] && a.check(p)) { p.achievements[a.id] = Date.now(); added = true; }
  }
  return added;
}

/** What anyone signed in may see of a player: the numbers, their rivals and recent games. */
export function publicProfile(p, user) {
  const accuracy = p.shots ? Math.round((p.hits / p.shots) * 100) : null;
  return {
    id: user.id, name: user.name, since: user.createdAt,
    games: p.games, wins: p.wins, losses: p.losses,
    winRate: p.games ? Math.round((p.wins / p.games) * 100) : null,
    shots: p.shots, hits: p.hits, accuracy, sunk: p.sunk, shipsLost: p.shipsLost,
    decoyHits: p.decoyHits, mineHits: p.mineHits, bomb: p.bomb, torpedo: p.torpedo, seeker: p.seeker,
    streak: p.streak, bestStreak: p.bestStreak, fastestWin: p.fastestWin,
    rivals: Object.entries(p.opponents)
      .map(([id, o]) => ({ id, name: o.name, wins: o.wins, losses: o.losses }))
      .sort((a, b) => (b.wins + b.losses) - (a.wins + a.losses) || a.name.localeCompare(b.name))
      .slice(0, 12),
    recent: p.recent,
    achievements: ACHIEVEMENTS.map((a) => ({ id: a.id, at: p.achievements?.[a.id] || null })),
  };
}
