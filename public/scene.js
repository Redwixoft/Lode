// Aerial drawing of the Danube in Bratislava around Apollo bridge, plus top-down ship sprites.
// Everything is generated SVG; nothing here is a raster asset.

const f = (n) => Math.round(n * 10) / 10;

/**
 * Most Apollo seen from above, stretched over the river band (viewBox x = metres across the 32 m deck,
 * y = 0..1000 along the span). Two carriageways, a footway each side, and the inclined steel arch
 * whose two ribs lean towards each other over the deck, with hangers down to the deck edges.
 */
export function apolloDeckSVG() {
  const rib = (side) => {
    // rib springs at the deck edge on each bank and leans in towards the axis at the crown
    const e = side < 0 ? 4.5 : 27.5;
    const c = side < 0 ? 13.2 : 18.8;
    return `M${e} 0 C${e} 260 ${c} 330 ${c} 500 S${e} 740 ${e} 1000`;
  };
  const ribX = (side, y) => {
    const e = side < 0 ? 4.5 : 27.5, c = side < 0 ? 13.2 : 18.8;
    const t = Math.sin((Math.PI * y) / 1000);
    return e + (c - e) * Math.pow(t, 1.6);
  };
  let hangers = '';
  for (let y = 40; y < 1000; y += 40) {
    for (const side of [-1, 1]) {
      const edge = side < 0 ? 4 : 28;
      hangers += `<line x1="${edge}" y1="${y}" x2="${f(ribX(side, y))}" y2="${y}"/>`;
    }
  }
  return `<svg viewBox="0 0 32 1000" preserveAspectRatio="none" overflow="visible" aria-hidden="true">
    <rect x="-3" y="14" width="38" height="16" fill="#a39c90"/><rect x="-3" y="970" width="38" height="16" fill="#a39c90"/>
    <rect width="32" height="1000" fill="#d9d4ca"/>
    <rect x="4" width="11.4" height="1000" fill="#f6e3a8"/><rect x="16.6" width="11.4" height="1000" fill="#f6e3a8"/>
    <rect x="15.4" width="1.2" height="1000" fill="#b9b0a0"/>
    <g stroke="#7b8590" stroke-width="1.2" vector-effect="non-scaling-stroke">${hangers}</g>
    <g fill="none" vector-effect="non-scaling-stroke">
      <path d="${rib(-1)}" stroke="#46525e" stroke-width="5" vector-effect="non-scaling-stroke"/>
      <path d="${rib(1)}" stroke="#46525e" stroke-width="5" vector-effect="non-scaling-stroke"/>
      <path d="${rib(-1)}" stroke="#eef1f3" stroke-width="3" vector-effect="non-scaling-stroke"/>
      <path d="${rib(1)}" stroke="#eef1f3" stroke-width="3" vector-effect="non-scaling-stroke"/>
    </g>
    <g stroke="#8d8576" stroke-width="1" vector-effect="non-scaling-stroke"><line x1="0" y1="0" x2="0" y2="1000"/><line x1="32" y1="0" x2="32" y2="1000"/></g>
  </svg>`;
}

/**
 * Top-down sprite for a placed ship, drawn in its own bounding box.
 * `cells` are absolute; the sprite is positioned by the caller.
 */
export function shipSVG(typeId, cells) {
  const minR = Math.min(...cells.map((c) => c[0])), minC = Math.min(...cells.map((c) => c[1]));
  const h = Math.max(...cells.map((c) => c[0])) - minR + 1;
  const w = Math.max(...cells.map((c) => c[1])) - minC + 1;
  const U = 100;
  const straight = h === 1 || w === 1;
  const len = Math.max(w, h);
  let body = '';
  if (straight) {
    const L = len * U;
    const pad = 14;
    const hull = `M${pad} ${pad + 6} Q${pad} ${pad} ${pad + 8} ${pad} H${L - 34} Q${L - 6} ${U / 2} ${L - 34} ${U - pad} H${pad + 8} Q${pad} ${U - pad} ${pad} ${U - pad - 6} Z`;
    body += `<path d="${hull}" transform="translate(6 7)" fill="#000" opacity=".28"/>`;
    body += `<path d="${hull}" fill="#1b2732" stroke="#0b1117" stroke-width="2"/>`;
    const deck = `M${pad + 6} ${pad + 7} H${L - 40} Q${L - 18} ${U / 2} ${L - 40} ${U - pad - 7} H${pad + 6} Z`;
    if (typeId === 'D1') {
      // decoy: a plank raft under a painted canvas, with a pennant, meant to look like a boat from afar
      body = `<rect x="16" y="24" width="68" height="52" rx="10" transform="translate(4 5)" fill="#000" opacity=".22"/>`
        + `<rect x="16" y="24" width="68" height="52" rx="10" fill="#b48a55" stroke="#5e4223" stroke-width="2"/>`
        + `<path d="M28 24v52M40 24v52M52 24v52M64 24v52M76 24v52" stroke="#8a6438" stroke-width="2"/>`
        + `<path d="M24 38 Q50 30 76 38 V62 Q50 70 24 62 Z" fill="#1b2732" opacity=".55"/>`
        + `<rect x="47" y="14" width="4" height="40" fill="#3a2a17"/><path d="M51 14 L72 20 L51 27 Z" fill="#e8b23a"/>`;
    } else if (typeId === 'I1') {
      body = `<path d="M10 50 Q50 26 90 50 Q50 74 10 50 Z" transform="translate(4 5)" fill="#000" opacity=".25"/><path d="M10 50 Q50 26 90 50 Q50 74 10 50 Z" fill="#d8572a" stroke="#7b2c12" stroke-width="2"/><ellipse cx="50" cy="50" rx="10" ry="6" fill="#1b2732"/>`;
    } else if (typeId === 'I2') {
      body += `<path d="${deck}" fill="#e7e3d8"/>`;
      body += `<rect x="${pad + 22}" y="32" width="${L * 0.32}" height="36" rx="5" fill="#2e6f8f"/>`;
      body += `<rect x="${pad + 26}" y="36" width="${L * 0.32 - 8}" height="10" rx="2" fill="#a9d1e0" opacity=".8"/>`;
    } else if (typeId === 'I3') {
      // tug: red deck, white wheelhouse, push knees at the bow
      body += `<path d="${deck}" fill="#8f3a2a"/>`;
      body += `<rect x="${L * 0.38}" y="28" width="${L * 0.26}" height="44" rx="4" fill="#f1efe8"/>`;
      body += `<rect x="${L * 0.38 + 4}" y="32" width="${L * 0.26 - 8}" height="9" fill="#5b7a86"/>`;
      body += `<rect x="${L * 0.2}" y="42" width="16" height="16" rx="8" fill="#15212c"/>`;
      body += `<rect x="${L - 44}" y="26" width="6" height="48" fill="#e2c14a"/>`;
    } else if (typeId === 'I5') {
      // river tanker: rust-red deck, pipeline down the middle, cargo-tank hatches, white wheelhouse at the stern
      const x0 = 62, x1 = L - 46;
      body += `<path d="${deck}" fill="#7a2f26"/>`;
      body += `<rect x="${x0}" y="46" width="${f(x1 - x0)}" height="8" fill="#c9c4b8" stroke="#3a1a15" stroke-width="1"/>`;
      const tanks = len + 1;
      const step = (x1 - x0) / tanks;
      for (let i = 0; i < tanks; i++) {
        const cx = f(x0 + step * (i + 0.5));
        body += `<circle cx="${cx}" cy="31" r="7" fill="#9a4234" stroke="#3a1a15" stroke-width="1.5"/>`;
        body += `<circle cx="${cx}" cy="69" r="7" fill="#9a4234" stroke="#3a1a15" stroke-width="1.5"/>`;
      }
      // loading manifold amidships
      body += `<rect x="${f(L / 2 - 4)}" y="28" width="8" height="44" fill="#c9c4b8" stroke="#3a1a15" stroke-width="1"/>`;
      body += `<rect x="${pad + 6}" y="28" width="34" height="44" rx="3" fill="#f1efe8"/>`;
      body += `<rect x="${pad + 30}" y="31" width="7" height="38" fill="#5b7a86"/>`;
    } else {
      // cargo ship: covered holds and wheelhouse at the stern
      const holds = len - 1;
      const holdW = (L - 120) / holds;
      body += `<path d="${deck}" fill="#3d4a3f"/>`;
      for (let i = 0; i < holds; i++) body += `<rect x="${f(62 + i * holdW + 3)}" y="26" width="${f(holdW - 6)}" height="48" rx="2" fill="${i % 2 ? '#6c7b5c' : '#768766'}" stroke="#2b3528" stroke-width="1.5"/>`;
      body += `<rect x="${pad + 6}" y="28" width="34" height="44" rx="3" fill="#f1efe8"/>`;
      body += `<rect x="${pad + 30}" y="31" width="7" height="38" fill="#5b7a86"/>`;
    }
    if (h > 1) {
      // vertical ship: rotate the drawing so the bow points south
      return `<svg class="ship-svg" viewBox="0 0 ${U} ${L}" aria-hidden="true"><g transform="translate(${U} 0) rotate(90)">${body}</g></svg>`;
    }
    return `<svg class="ship-svg" viewBox="0 0 ${L} ${U}" aria-hidden="true">${body}</svg>`;
  }
  if (typeId === 'O4' && w === 2 && h === 2) {
    const S = 2 * U;
    body += `<rect x="16" y="16" width="${S - 20}" height="${S - 20}" rx="10" fill="#000" opacity=".28"/>`;
    body += `<rect x="10" y="10" width="${S - 20}" height="${S - 20}" rx="10" fill="#4d5a60" stroke="#1d272c" stroke-width="3"/>`;
    for (let i = 0; i < 9; i++) body += `<line x1="22" y1="${26 + i * 18}" x2="${S - 22}" y2="${26 + i * 18}" stroke="#6f7c80" stroke-width="2"/>`;
    for (const [bx, by] of [[28, 28], [S - 28, 28], [28, S - 28], [S - 28, S - 28]]) body += `<circle cx="${bx}" cy="${by}" r="7" fill="#e2c14a" stroke="#15212c" stroke-width="2"/>`;
    body += `<rect x="${S / 2 - 22}" y="${S / 2 - 16}" width="44" height="32" rx="3" fill="#f1efe8"/>`;
    return `<svg class="ship-svg" viewBox="0 0 ${S} ${S}" aria-hidden="true">${body}</svg>`;
  }
  // shapes with their own drawing, made once in the base orientation and turned to fit
  const drawing = SHAPED[typeId];
  if (drawing) {
    const fit = fitShape(BASE_CELLS[typeId], cells);
    if (fit) {
      const [a, b, c, d, e, g] = fit.matrix;
      return `<svg class="ship-svg" viewBox="0 0 ${w * U} ${h * U}" aria-hidden="true"><g transform="matrix(${a} ${b} ${c} ${d} ${e * U} ${g * U})">${drawing()}</g></svg>`;
    }
  }
  // any other polyomino: deck plates per cell
  const set = new Set(cells.map(([r, c]) => `${r - minR},${c - minC}`));
  for (const k of set) {
    const [r, c] = k.split(',').map(Number);
    body += `<rect x="${c * U + 8}" y="${r * U + 8}" width="${U - 16}" height="${U - 16}" rx="6" fill="#1b2732" stroke="#0b1117" stroke-width="2"/>`;
  }
  return `<svg class="ship-svg" viewBox="0 0 ${w * U} ${h * U}" aria-hidden="true">${body}</svg>`;
}

// ---------------------------------------------------------------- shaped ships
// Base cells, as in rules.js. Kept here too so the drawing module needs nothing else.
const BASE_CELLS = {
  T4: [[0, 0], [0, 1], [0, 2], [1, 1]],
  DS7: [[0, 1], [0, 3], [1, 0], [1, 1], [1, 2], [1, 3], [1, 4]],
};

const SHAPED = {
  // seaplane seen from above: wings over the top row on two floats, fuselage and tail down the middle cell
  T4: () => {
    let o = '';
    const plane = (fill, stroke) => `<path d="M150 10 Q164 12 166 40 L166 70 L284 62 Q292 64 292 74 L292 84 Q292 92 284 92 L166 98 L162 160 L196 166 Q204 168 204 176 L204 182 Q204 188 196 188 L104 188 Q96 188 96 182 L96 176 Q96 168 104 166 L138 160 L134 98 L16 92 Q8 92 8 84 L8 74 Q8 64 16 62 L134 70 L134 40 Q136 12 150 10 Z" fill="${fill}" ${stroke ? `stroke="${stroke}" stroke-width="2.5"` : ''}/>`;
    o += `<g transform="translate(6 7)" opacity=".26">${plane('#000')}</g>`;
    // floats under the wings
    o += '<rect x="58" y="42" width="22" height="78" rx="10" fill="#e9e6dc" stroke="#55606a" stroke-width="2"/>';
    o += '<rect x="220" y="42" width="22" height="78" rx="10" fill="#e9e6dc" stroke="#55606a" stroke-width="2"/>';
    o += plane('#e2b23a', '#5a4310');
    o += '<path d="M24 78 H276" stroke="#b5861f" stroke-width="3"/>';
    o += '<rect x="141" y="30" width="18" height="26" rx="8" fill="#2c4a5a"/>';
    o += '<path d="M150 98 V168" stroke="#b5861f" stroke-width="3"/>';
    o += '<circle cx="150" cy="10" r="5" fill="#26313a"/><path d="M128 8 H172" stroke="#26313a" stroke-width="4" stroke-linecap="round"/>';
    return o;
  },
  // destroyer: grey hull along the bottom row, bow to the right, two turrets whose guns point out over the top row
  DS7: () => {
    let o = '';
    const L = 500, y0 = 100, pad = 12;
    const hull = `M${pad} ${y0 + pad + 8} Q${pad} ${y0 + pad} ${pad + 10} ${y0 + pad} H${L - 70} Q${L - 8} ${y0 + 50} ${L - 70} ${y0 + 100 - pad} H${pad + 10} Q${pad} ${y0 + 100 - pad} ${pad} ${y0 + 100 - pad - 8} Z`;
    o += `<path d="${hull}" transform="translate(6 7)" fill="#000" opacity=".28"/>`;
    o += `<path d="${hull}" fill="#5f6b74" stroke="#262e34" stroke-width="2.5"/>`;
    o += `<path d="M${pad + 10} ${y0 + 50} H${L - 40}" stroke="#4a555d" stroke-width="2"/>`;
    // bridge and funnel
    o += `<rect x="200" y="${y0 + 26}" width="70" height="48" rx="4" fill="#d9dcd8" stroke="#262e34" stroke-width="2"/>`;
    o += `<rect x="206" y="${y0 + 30}" width="58" height="10" fill="#3d5866"/>`;
    o += `<rect x="98" y="${y0 + 32}" width="40" height="36" rx="16" fill="#30393f"/>`;
    o += `<rect x="104" y="${y0 + 38}" width="28" height="24" rx="11" fill="#1c2226"/>`;
    // the two turrets: mounted on the hull's near edge, guns standing out over the cells above
    for (const cx of [150, 350]) {
      o += `<rect x="${cx - 9}" y="18" width="7" height="72" rx="3" fill="#3a444b" stroke="#1c2226" stroke-width="1.5"/>`;
      o += `<rect x="${cx + 2}" y="18" width="7" height="72" rx="3" fill="#3a444b" stroke="#1c2226" stroke-width="1.5"/>`;
      o += `<path d="M${cx - 30} ${y0 + 30} V${y0 - 6} Q${cx - 30} ${y0 - 26} ${cx - 10} ${y0 - 26} H${cx + 10} Q${cx + 30} ${y0 - 26} ${cx + 30} ${y0 - 6} V${y0 + 30} Z" fill="#6e7b84" stroke="#262e34" stroke-width="2.5"/>`;
      o += `<circle cx="${cx}" cy="${y0 + 6}" r="7" fill="#262e34"/>`;
    }
    return o;
  },
};

/**
 * How a shape drawn in its base orientation must be turned (and maybe mirrored) to cover `cells`.
 * Returns { matrix: [a, b, c, d, e, f], map } in cell units, or null when the cells are not that shape.
 * `map([r, c])` takes a base cell to the matching cell of `cells` (relative to their top-left corner).
 */
export function fitShape(base, cells) {
  const sig = (list) => {
    const r0 = Math.min(...list.map((p) => p[0])), c0 = Math.min(...list.map((p) => p[1]));
    return list.map(([r, c]) => `${r - r0},${c - c0}`).sort().join(' ');
  };
  const want = sig(cells);
  const h0 = Math.max(...base.map((p) => p[0])) + 1, w0 = Math.max(...base.map((p) => p[1])) + 1;
  for (const m of [1, -1]) {
    let [a, b, c, d] = [m, 0, 0, 1]; // x' = a x + c y, y' = b x + d y (x = column, y = row)
    for (let k = 0; k < 4; k++) {
      const corners = [[0, 0], [w0, 0], [0, h0], [w0, h0]].map(([x, y]) => [a * x + c * y, b * x + d * y]);
      const e = -Math.min(...corners.map((p) => p[0])), f = -Math.min(...corners.map((p) => p[1]));
      const map = ([r, col]) => {
        const x = col + 0.5, y = r + 0.5;
        return [Math.round(b * x + d * y + f - 0.5), Math.round(a * x + c * y + e - 0.5)];
      };
      if (sig(base.map(map)) === want) return { matrix: [a, b, c, d, e, f], map };
      [a, b, c, d] = [-b, a, -d, c]; // turn a quarter: (x, y) -> (-y, x)
    }
  }
  return null;
}
