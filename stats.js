// Player profiles: lifetime stats, head-to-head records and recent games.
// Pure functions; the server keeps one profile per account and saves it after every finished round.

const RECENT = 20;

export function emptyProfile(userId) {
  return {
    userId,
    games: 0, wins: 0, losses: 0,
    shots: 0, hits: 0, sunk: 0, shipsLost: 0,
    decoyHits: 0, mineHits: 0, bomb: 0, torpedo: 0, seeker: 0,
    streak: 0, bestStreak: 0, fastestWin: null, // fewest shots in a won round
    opponents: {}, // userId -> { name, wins, losses }
    recent: [], // newest first
  };
}

/** Add one finished round to the profile of the player in seat `seat`. Returns the profile. */
export function applyResult(p, result, seat) {
  const me = result.seats[seat];
  const them = result.seats[1 - seat];
  const won = result.winner === seat;
  const t = me.tally;
  p.games += 1;
  if (won) p.wins += 1; else p.losses += 1;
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
    at: result.at, room: result.name, round: result.round, size: result.size,
    opponentId: them.userId, opponent: them.name, won,
    shots: t.shots, hits: t.hits, sunk: t.sunk, shipsLost: me.shipsLost, fleet: me.fleet,
  });
  p.recent.length = Math.min(p.recent.length, RECENT);
  return p;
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
  };
}
