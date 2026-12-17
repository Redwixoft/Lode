// The computer opponent. It plays from the same view a person gets (game.viewFor(seat)), so it cannot peek.
// Aiming: for every enemy ship still afloat it counts the ways that ship could still lie in the water,
// given the shots so far, sunk ships, the no-touch rule and the lookout's counts. Cells covered by many
// possible positions are likely ships. After a hit, only positions through that hit count, so it hunts the ship down.
import {
  orientations, halo, bombCells, torpedoPath, randomPlacement, randomCells, arsenalOf,
} from './public/shared/rules.js';

/** The computer's seat in a room. Not an account: nobody can sign in as it. */
export const COMPUTER = { id: 'computer', name: 'Počítač', bot: true };

/** Ships, decoys and mines for the computer, at random (mines anywhere in the enemy's waters). */
export function botPlacement(settings) {
  const placed = randomPlacement(settings, 400, { withDecoys: true });
  return { ships: placed.ships, decoys: placed.decoys, mines: randomCells(arsenalOf(settings).mine, settings.size) };
}

const key = (r, c) => `${r},${c}`;

/** How likely each unknown cell is to hold a ship. Returns { density: Map(key -> weight), targeting }. */
export function shipDensity(view) {
  const size = view.settings.size;
  const me = view.me;
  const shot = new Map(me.shots.map(([r, c, v]) => [key(r, c), v]));
  const sunk = new Set();
  const water = new Set(); // certain water around sunk ships
  for (const s of view.enemy.sunk) {
    s.cells.forEach(([r, c]) => sunk.add(key(r, c)));
    s.halo.forEach(([r, c]) => water.add(key(r, c)));
  }
  const openHits = me.shots.filter(([r, c, v]) => v === 'hit' && !sunk.has(key(r, c))).map(([r, c]) => key(r, c));
  const open = new Set(openHits);

  // the lookout's counts: a column whose ship cells are all found already is water from top to bottom
  const emptyCol = new Set();
  const colBoost = new Map();
  for (const { col, count } of me.scans || []) {
    let found = 0, unknown = 0;
    for (let r = 0; r < size; r++) {
      const k = key(r, col);
      const v = shot.get(k);
      if (sunk.has(k) || v === 'hit' || v === 'decoy') found += 1;
      else if (!v && !water.has(k)) unknown += 1;
    }
    const left = count - found;
    if (left <= 0) emptyCol.add(col);
    else if (unknown) colBoost.set(col, 1 + (3 * left) / unknown);
  }

  const free = (r, c) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return false;
    const k = key(r, c);
    if (sunk.has(k) || water.has(k) || emptyCol.has(c)) return false;
    const v = shot.get(k);
    return !v || v === 'hit';
  };

  const count = (targeting) => {
    const density = new Map();
    for (const typeId of view.enemy.fleetLeft || []) {
      for (const shape of orientations(typeId)) {
        const h = Math.max(...shape.map((p) => p[0])) + 1, w = Math.max(...shape.map((p) => p[1])) + 1;
        for (let row = 0; row + h <= size; row++) {
          for (let col = 0; col + w <= size; col++) {
            const cells = shape.map(([r, c]) => [r + row, c + col]);
            if (!cells.every(([r, c]) => free(r, c))) continue;
            const own = new Set(cells.map(([r, c]) => key(r, c)));
            const covered = cells.filter(([r, c]) => open.has(key(r, c))).length;
            if (targeting && !covered) continue;
            // a hit right next to this position but not part of it would be another ship touching it
            if (halo(cells, size).some(([r, c]) => open.has(key(r, c)) && !own.has(key(r, c)))) continue;
            const weight = targeting ? 6 ** covered : 1;
            for (const [r, c] of cells) {
              const k = key(r, c);
              if (shot.has(k)) continue;
              density.set(k, (density.get(k) || 0) + weight * (colBoost.get(c) || 1));
            }
          }
        }
      }
    }
    return density;
  };

  if (openHits.length) {
    const density = count(true);
    if (density.size) return { density, targeting: true };
    // no ship fits through the hits: they must be decoys, so hunt on
  }
  return { density: count(false), targeting: false };
}

const best = (entries, rng) => {
  let top = -Infinity, picks = [];
  for (const [item, score] of entries) {
    if (score > top) { top = score; picks = [item]; } else if (score === top) picks.push(item);
  }
  return { item: picks[Math.floor(rng() * picks.length)], score: top };
};

/**
 * The computer's next move: { type: 'shoot', r, c } or { type: 'fire', weapon, at }.
 * Weapons go off only while hunting (no wounded ship to finish): the lookout early, the bomb a little later
 * on the likeliest 2x2 patch, the torpedo down the emptiest row.
 */
export function chooseMove(view, { rng = Math.random } = {}) {
  const size = view.settings.size;
  const me = view.me;
  const shot = new Set(me.shots.map(([r, c]) => key(r, c)));
  const { density, targeting } = shipDensity(view);
  const at = (k) => density.get(k) || 0;
  const unknown = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!shot.has(key(r, c))) unknown.push([r, c]);
  const turns = me.shots.length;
  const left = me.left || {};

  if (!targeting && density.size) {
    const maxCell = Math.max(...density.values());
    if (left.seeker > 0 && turns >= 2) {
      const scanned = new Set((me.scans || []).map((s) => s.col));
      const cols = [...Array(size).keys()].filter((c) => !scanned.has(c))
        .map((c) => [c, [...Array(size).keys()].reduce((n, r) => n + at(key(r, c)), 0)]);
      if (cols.length) return { type: 'fire', weapon: 'seeker', at: { col: best(cols, rng).item } };
    }
    if (left.bomb > 0 && turns >= 4) {
      const spots = [];
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const cells = bombCells(r, c, size);
          if (cells.some(([a, b]) => shot.has(key(a, b)))) continue;
          spots.push([[r, c], cells.reduce((n, [a, b]) => n + at(key(a, b)), 0)]);
        }
      }
      const pick = best(spots, rng);
      if (pick.item && pick.score >= 2.6 * maxCell) return { type: 'fire', weapon: 'bomb', at: { r: pick.item[0], c: pick.item[1] } };
    }
    if (left.torpedo > 0 && turns >= 8) {
      const rows = [...Array(size).keys()].map((r) => [r, torpedoPath(r, 'right', size).filter(([a, b]) => !shot.has(key(a, b))).length]);
      const pick = best(rows, rng);
      if (pick.score >= size / 2) return { type: 'fire', weapon: 'torpedo', at: { row: pick.item, dir: rng() < 0.5 ? 'left' : 'right' } };
    }
  }

  if (density.size) {
    const { item } = best([...density.entries()], rng);
    const [r, c] = item.split(',').map(Number);
    return { type: 'shoot', r, c };
  }
  // nothing fits anywhere (only decoys or a muddle left): any cell not shot yet
  const [r, c] = unknown[Math.floor(rng() * unknown.length)];
  return { type: 'shoot', r, c };
}
