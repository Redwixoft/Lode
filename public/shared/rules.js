// Shared game rules: used by the server (authoritative) and the browser (previews).
// Ship types are data. To add a new shape, add an entry to SHIP_TYPES:
// `cells` lists [row, col] offsets of the shape in any orientation.
// `gender` ('m' | 'f') picks the right Slovak form of "sunk".

export const SHIP_TYPES = [
  { id: 'I5', cells: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]], name: { sk: 'Tanker', en: 'Tanker' }, gender: 'm' },
  { id: 'I4', cells: [[0, 0], [0, 1], [0, 2], [0, 3]], name: { sk: 'Nákladná loď', en: 'Cargo ship' }, gender: 'f' },
  { id: 'I3', cells: [[0, 0], [0, 1], [0, 2]], name: { sk: 'Remorkér', en: 'Tug' }, gender: 'm' },
  { id: 'O4', cells: [[0, 0], [0, 1], [1, 0], [1, 1]], name: { sk: 'Ponton', en: 'Pontoon' }, gender: 'm' },
  { id: 'I2', cells: [[0, 0], [0, 1]], name: { sk: 'Čln', en: 'Launch' }, gender: 'm' },
  { id: 'I1', cells: [[0, 0]], name: { sk: 'Kajak', en: 'Kayak' }, gender: 'm' },
];

export const TYPE_BY_ID = Object.fromEntries(SHIP_TYPES.map((t) => [t.id, t]));

export const DEFAULT_SETTINGS = {
  size: 10,
  fleet: { I5: 0, I4: 1, I3: 3, O4: 2, I2: 2, I1: 0 },
  hitAgain: false,
};

export const LIMITS = { minSize: 8, maxSize: 12, maxPerType: 5 };

const key = (r, c) => `${r},${c}`;

function normalize(cells) {
  const minR = Math.min(...cells.map((p) => p[0]));
  const minC = Math.min(...cells.map((p) => p[1]));
  return cells
    .map(([r, c]) => [r - minR, c - minC])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** All distinct orientations (rotations and mirror images) of a type's shape. */
export function orientations(typeId) {
  const base = TYPE_BY_ID[typeId].cells;
  const seen = new Set();
  const out = [];
  let shapes = [base, base.map(([r, c]) => [r, -c])];
  for (let s of shapes) {
    for (let i = 0; i < 4; i++) {
      const n = normalize(s);
      const sig = JSON.stringify(n);
      if (!seen.has(sig)) { seen.add(sig); out.push(n); }
      s = s.map(([r, c]) => [c, -r]);
    }
  }
  return out;
}

export function shipCells(typeId, orientation, row, col) {
  const shapes = orientations(typeId);
  const shape = shapes[((orientation % shapes.length) + shapes.length) % shapes.length];
  return shape.map(([r, c]) => [r + row, c + col]);
}

/** Cells around a set of cells (8-neighbourhood), excluding the cells themselves. */
export function halo(cells, size) {
  const own = new Set(cells.map(([r, c]) => key(r, c)));
  const out = new Map();
  for (const [r, c] of cells) {
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
      const k = key(rr, cc);
      if (!own.has(k)) out.set(k, [rr, cc]);
    }
  }
  return [...out.values()];
}

/** Can `cells` be added to `ships` (list of {cells}) without leaving the grid or touching? */
export function canPlace(cells, ships, size) {
  const blocked = new Set();
  for (const s of ships) {
    for (const [r, c] of s.cells) blocked.add(key(r, c));
    for (const [r, c] of halo(s.cells, size)) blocked.add(key(r, c));
  }
  return cells.every(([r, c]) => r >= 0 && c >= 0 && r < size && c < size && !blocked.has(key(r, c)));
}

/** Expand a fleet setting { I4: 1, ... } into an ordered list of type ids, largest first. */
export function fleetList(fleet) {
  const list = [];
  for (const t of SHIP_TYPES) for (let i = 0; i < (fleet[t.id] || 0); i++) list.push(t.id);
  return list;
}

export function fleetCellCount(fleet) {
  return fleetList(fleet).reduce((n, id) => n + TYPE_BY_ID[id].cells.length, 0);
}

/** Validate a whole placement against settings. Returns null when valid, else an error code. */
export function validatePlacement(ships, settings) {
  if (!Array.isArray(ships)) return 'bad_placement';
  const want = fleetList(settings.fleet).sort().join();
  const got = ships.map((s) => s.typeId).sort().join();
  if (want !== got) return 'fleet_mismatch';
  const placed = [];
  for (const s of ships) {
    if (!TYPE_BY_ID[s.typeId]) return 'bad_placement';
    const cells = shipCells(s.typeId, s.orientation | 0, s.row | 0, s.col | 0);
    if (!canPlace(cells, placed, settings.size)) return 'ships_touch';
    placed.push({ typeId: s.typeId, cells });
  }
  return null;
}

/** Validate a settings proposal. Returns sanitized settings or null. */
export function sanitizeSettings(input) {
  if (!input || typeof input !== 'object') return null;
  const size = Number(input.size);
  if (!Number.isInteger(size) || size < LIMITS.minSize || size > LIMITS.maxSize) return null;
  const fleet = {};
  let total = 0;
  for (const t of SHIP_TYPES) {
    const n = Number(input.fleet?.[t.id] ?? 0);
    if (!Number.isInteger(n) || n < 0 || n > LIMITS.maxPerType) return null;
    fleet[t.id] = n;
    total += n;
  }
  if (total < 1) return null;
  const s = { size, fleet, hitAgain: !!input.hitAgain };
  // Each ship with its no-touch halo needs room; a quick ceiling so impossible fleets are rejected.
  if (fleetCellCount(fleet) > Math.floor(size * size * 0.3)) return null;
  if (!randomPlacement(s, 400)) return null;
  return s;
}

/** Try to place the whole fleet randomly. Returns ship list or null. */
export function randomPlacement(settings, attempts = 200) {
  const list = fleetList(settings.fleet);
  for (let a = 0; a < attempts; a++) {
    const ships = [];
    let ok = true;
    for (const typeId of list) {
      const n = orientations(typeId).length;
      let placed = false;
      for (let tries = 0; tries < 200 && !placed; tries++) {
        const orientation = Math.floor(Math.random() * n);
        const row = Math.floor(Math.random() * settings.size);
        const col = Math.floor(Math.random() * settings.size);
        const cells = shipCells(typeId, orientation, row, col);
        if (canPlace(cells, ships, settings.size)) {
          ships.push({ typeId, orientation, row, col, cells });
          placed = true;
        }
      }
      if (!placed) { ok = false; break; }
    }
    if (ok) return ships.map(({ typeId, orientation, row, col }) => ({ typeId, orientation, row, col }));
  }
  return null;
}
