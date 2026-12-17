// Build one top-down map per battlefield from OpenStreetMap data.
// Each map is turned so the water runs left to right, centred on the battle (x = 0, y = 0 in metres),
// and drawn as an SVG the page scales so the two boards sit on the water.
// Usage: node build-places.mjs <osmDir> <publicDir> [placeId] [--candidates]
import fs from 'node:fs';
import path from 'node:path';

const [, , osmDir, publicDir, only, flag] = process.argv;

// span: metres from the centre to the outer edge of a board (the page scales the map to fit that).
const PLACES = {
  bratislava: { src: 'bratislava.json', water: (e) => e.id === 2740095, centreBridge: /^Starý most$/, sideBridges: [/^Most SNP$/, /Apollo/],
    labels: [['Kráľovský palác na Bratislavskom hrade', 'Bratislavský hrad'], 'Staré Mesto', 'Sad Janka Kráľa', 'Lido', ['Slovenské národné divadlo', 'SND']] },
  hron: { src: 'hron.json', water: (e) => e.tags?.natural === 'water' && e.tags?.water === 'river', originWay: 1120221239, pcaRadius: 600, span: 420, straightWindow: 32, labels: [['Park pod pamätníkom SNP', 'Pamätník SNP'], ['Lietadlo Li-2', 'Lietadlo Li-2']] },
  liptov: { src: 'liptov.json', water: (e) => e.id === 5626377, origin: null, span: 2500, labels: ['Sv. Mara', 'Paludza', 'Ráztoky', 'Predné hony'] },
  zemplin: { src: 'zemplin.json', water: (e) => e.id === 5298659, origin: null, span: 3000, labels: ['Kaluža', 'Klokočov', 'Medvedia hora', 'Malé Zalužice', 'Hôrka'] },
  tatry: { src: 'tatry.json', water: (e) => e.id === 4816134, origin: null, span: 380, labels: [['Patria', 'Hotel Patria'], 'Solisko', ['Panorama Resort', 'Panoráma']] },
};

const ROAD_W = { motorway: 22, trunk: 18, primary: 15, secondary: 12, tertiary: 10, residential: 7, unclassified: 6, living_street: 6, service: 4, pedestrian: 6, track: 3, cycleway: 2.5, footway: 2, path: 1.6, steps: 2 };
const STYLE = `.land{fill:#efeae0}.res{fill:#e6e0d4}.comm{fill:#e8dcd6}.rail-area{fill:#e2ddd8}.green{fill:#c4dba5}.wood{fill:#a8cb8b}.pitch{fill:#b0d49a}.rock{fill:#d8d2c6}
.w{fill:#4a86c5}.stream{fill:none;stroke:#4a86c5;stroke-linecap:round}.pier{fill:#d6d0c4}.bridge{fill:#d9d4ca;stroke:#a9a192;stroke-width:1;vector-effect:non-scaling-stroke}
.roadc{fill:none;stroke:#cbc2b2;stroke-linecap:round;stroke-linejoin:round}
.road{fill:none;stroke:#fbfaf6;stroke-linecap:round;stroke-linejoin:round}.road .major{stroke:#f6e3a8}.road .path{stroke:#f3efe5}
.rail{fill:none;stroke:#8f8a85;stroke-dasharray:8 6}
.b{fill:#c8bba8;stroke:#a89a85;stroke-width:.6;vector-effect:non-scaling-stroke}`;

const tagClass = (t) => {
  if (t.building) return 'b';
  if (t.natural === 'water' || t.water || t.waterway === 'riverbank') return 'w';
  if (/wood|forest/.test(t.natural || '') || t.landuse === 'forest') return 'wood';
  if (/scree|bare_rock|rock|shingle|stone/.test(t.natural || '')) return 'rock';
  if (t.leisure === 'pitch' || t.leisure === 'playground') return 'pitch';
  if (/park|garden/.test(t.leisure || '') || /grass|meadow|recreation_ground|grassland|scrub|heath|wetland|village_green|farmland|orchard|vineyard|allotments|cemetery/.test(t.landuse || t.natural || '')) return 'green';
  if (t.landuse === 'railway') return 'rail-area';
  if (/commercial|construction|retail|industrial/.test(t.landuse || '')) return 'comm';
  if (t.landuse === 'residential') return 'res';
  if (t.man_made === 'bridge') return 'bridge';
  if (t.man_made === 'pier') return 'pier';
  return null;
};

function joinRings(members) {
  const segs = members.filter((m) => m.geometry && m.role !== 'inner').map((m) => m.geometry);
  const eq = (a, b) => Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;
  const rings = [];
  while (segs.length) {
    let ring = segs.shift();
    let grown = true;
    while (grown) {
      grown = false;
      const tail = ring[ring.length - 1];
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (eq(s[0], tail)) { ring = ring.concat(s.slice(1)); segs.splice(i, 1); grown = true; break; }
        if (eq(s[s.length - 1], tail)) { ring = ring.concat(s.slice(0, -1).reverse()); segs.splice(i, 1); grown = true; break; }
      }
    }
    rings.push(ring);
  }
  return rings;
}
const ringsOf = (e) => (e.type === 'way' && e.geometry ? [e.geometry] : e.type === 'relation' ? joinRings(e.members || []) : []);

/** Main direction of a point cloud (unit vector, pointing east-ish). */
function principal(pts) {
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let u = [Math.cos(a), Math.sin(a)];
  if (u[0] < 0) u = [-u[0], -u[1]];
  return { u, mean: [mx, my] };
}

function build(id, cfg) {
  const els = JSON.parse(fs.readFileSync(path.join(osmDir, cfg.src), 'utf8')).elements;
  const waters = els.filter(cfg.water);
  if (!waters.length) throw new Error(`${id}: no water`);
  const waterPts = waters.flatMap(ringsOf).flat();

  // local metres around a first guess, then the real origin and axis
  const lat0 = waterPts.reduce((s, p) => s + p.lat, 0) / waterPts.length;
  const kx = Math.cos((lat0 * Math.PI) / 180) * 111320, ky = 110540;
  const lon0 = waterPts.reduce((s, p) => s + p.lon, 0) / waterPts.length;
  const raw = (p) => [(p.lon - lon0) * kx, -(p.lat - lat0) * ky];

  let origin, u, span, warp = null, bridges = [];
  const bridgeWay = (re) => els.find((e) => e.type === 'way' && e.geometry && e.tags?.man_made === 'bridge' && re.test(e.tags?.name || ''))
    || els.find((e) => e.type === 'way' && e.geometry && e.tags?.bridge && re.test(e.tags?.['bridge:name'] || e.tags?.name || ''));
  if (cfg.centreBridge) {
    const b = bridgeWay(cfg.centreBridge);
    const pts = b.geometry.map(raw);
    const pc = principal(pts);
    origin = pc.mean;
    u = [pc.u[1], -pc.u[0]]; // across the bridge
    if (u[0] < 0) u = [-u[0], -u[1]];
  } else {
    let pts = waterPts.map(raw);
    let o = null;
    if (cfg.originWay) {
      const w = els.find((e) => e.id === cfg.originWay).geometry.map(raw);
      o = [w.reduce((a, p) => a + p[0], 0) / w.length, w.reduce((a, p) => a + p[1], 0) / w.length];
      pts = pts.filter(([x, y]) => Math.hypot(x - o[0], y - o[1]) < cfg.pcaRadius);
    }
    const pc = principal(pts);
    origin = o || pc.mean;
    u = pc.u;
  }
  const v = [-u[1], u[0]];
  let proj0 = (p) => { const [x, y] = raw(p); const dx = x - origin[0], dy = y - origin[1]; return [dx * u[0] + dy * u[1], dx * v[0] + dy * v[1]]; };
  // centre on the middle of the water straight across from the origin
  const ys = [];
  for (const ring of waters.flatMap(ringsOf)) {
    const q = ring.map(proj0);
    for (let i = 0; i < q.length - 1; i++) {
      const [a, b] = [q[i], q[i + 1]];
      if ((a[0] <= 0 && b[0] > 0) || (b[0] <= 0 && a[0] > 0)) ys.push(a[1] + ((0 - a[0]) / (b[0] - a[0])) * (b[1] - a[1]));
    }
  }
  ys.sort((a, b) => a - b);
  let mid = 0, bestD = Infinity;
  for (let i = 0; i + 1 < ys.length; i += 2) {
    const [n, sth] = [ys[i], ys[i + 1]];
    const dist = n <= 0 && sth >= 0 ? -1 : Math.min(Math.abs(n), Math.abs(sth));
    if (dist < bestD) { bestD = dist; mid = (n + sth) / 2; }
  }
  console.log(`${id}: water across the centre is ${ys.length >= 2 ? 'found' : 'missing'}, shifted ${mid.toFixed(0)} m`);
  if (cfg.originWay) mid = 0;
  const sh = cfg.shift || [0, 0];
  let proj = (p) => { const [x, y] = proj0(p); return [x - sh[0], y - mid - sh[1]]; };

  if (cfg.sideBridges) {
    const xs = cfg.sideBridges.map((re) => { const b = bridgeWay(re); if (!b) throw new Error(`no bridge ${re}`); const p = b.geometry.map(proj); return p.reduce((s, q) => s + q[0], 0) / p.length; });
    // true to scale: the outer bridges are where they are
    span = Math.max(-xs[0], xs[1]);
    bridges = [{ name: 'Most SNP', x: xs[0] }, { name: 'Starý most', x: 0 }, { name: 'Most Apollo', x: xs[1] }];
    console.log(`${id}: SNP ${(-xs[0]).toFixed(0)} m left, Apollo ${xs[1].toFixed(0)} m right`);
  } else span = cfg.span;

  const XE = Math.round(span * 2.7), YE = Math.round(span * 1.9);
  const dec = span < 400 ? 1 : 0;
  const fmt = (n) => n.toFixed(dec).replace(/\.0$/, '');
  const inView = (pts) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return x1 > -XE && x0 < XE && y1 > -YE && y0 < YE;
  };
  // drop points closer than a pixel or so to the previous one: smaller files, same look
  const minStep = span / 650;
  const thin = (pts) => pts.filter((p, i) => i === 0 || i === pts.length - 1 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) >= minStep);
  const d = (pts, close) => thin(pts).map(([x, y], i) => `${i ? 'L' : 'M'}${fmt(x)} ${fmt(y)}`).join('') + (close ? 'Z' : '');

  const layers = { res: [], comm: [], 'rail-area': [], green: [], wood: [], rock: [], pitch: [], w: [], stream: [], pier: [], bridge: [], roadc: [], road: [], rail: [], b: [] };
  const minArea = (span / 400) ** 2; // skip specks
  const area = (pts) => Math.abs(pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  const candidates = [];
  for (const e of els) {
    const t = e.tags || {};
    if (e.type === 'way' && e.geometry && t.highway && ROAD_W[t.highway]) {
      const w = ROAD_W[t.highway];
      if (w < span / 250) continue; // footpaths vanish on the big lakes
      const pts = e.geometry.map(proj);
      if (!inView(pts)) continue;
      const minor = w < 4;
      layers[minor ? 'road' : 'roadc'].push(`<path d="${d(pts)}" stroke-width="${fmt(w + (minor ? 0 : 2.4))}"${minor ? ' class="path"' : ''}/>`);
      if (!minor) layers.road.push(`<path d="${d(pts)}" stroke-width="${w}"${/motorway|trunk|primary/.test(t.highway) ? ' class="major"' : ''}/>`);
      continue;
    }
    if (e.type === 'way' && e.geometry && t.railway === 'rail') {
      const pts = e.geometry.map(proj);
      if (inView(pts)) layers.rail.push(`<path d="${d(pts)}" stroke-width="${fmt(Math.max(2, span / 300))}"/>`);
      continue;
    }
    if (e.type === 'way' && e.geometry && /stream|river|canal/.test(t.waterway || '')) {
      const pts = e.geometry.map(proj);
      if (inView(pts)) layers.stream.push(`<path d="${d(pts)}" stroke-width="${t.waterway === 'stream' ? 3 : 8}"/>`);
      continue;
    }
    const cls = tagClass(t);
    if (!cls) continue;
    if (cls === 'b' && span > 1000 && !t.name) { /* every shed on the lakes is too small to see; keep them anyway */ }
    for (const ring of ringsOf(e)) {
      const pts = ring.map(proj);
      if (pts.length < 3 || !inView(pts) || area(pts) < minArea) continue;
      layers[cls].push(`<path d="${d(pts, true)}"/>`);
      if (t.name && cls !== 'b' && cls !== 'w') {
        const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        if (Math.abs(cx) < XE * 0.8 && Math.abs(cy) < YE * 0.8) candidates.push({ name: t.name, cls, area: Math.round(area(pts)), x: Math.round(cx), y: Math.round(cy) });
      }
    }
  }
  for (const wtr of waters) for (const ring of ringsOf(wtr)) layers.w.push(`<path d="${d(ring.map(proj), true)}"/>`);

  const vb = [-XE, -YE, 2 * XE, 2 * YE];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.join(' ')}" preserveAspectRatio="none">
<!-- Map data © OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright -->
<style>${STYLE}</style>
<rect class="land" x="${-XE}" y="${-YE}" width="${2 * XE}" height="${2 * YE}"/>
${Object.entries(layers).map(([k, list]) => `<g class="${k}">${list.join('')}</g>`).join('\n')}
</svg>`;
  const file = path.join(publicDir, 'map', `${id}.svg`);
  fs.writeFileSync(file, svg);
  console.log(`${id}: ${(svg.length / 1024).toFixed(0)} KB, span ${Math.round(span)} m, view ${vb.join(' ')}`);
  if (flag === '--candidates') {
    const seen = new Set();
    for (const c of candidates.sort((a, b) => b.area - a.area)) { if (seen.has(c.name)) continue; seen.add(c.name); if (seen.size > 30) break; console.log('   ', c.name, c.cls, c.area, c.x, c.y); }
  }
  // names: villages, districts, peaks and landmarks, as points on the map
  const NAMES = JSON.parse(fs.readFileSync(path.join(osmDir, 'names.json'), 'utf8'))[id] || [];
  const named = NAMES.map((e) => {
    const p = e.type === 'node' ? e : e.center;
    if (!p) return null;
    const [x, y] = proj({ lat: p.lat, lon: p.lon });
    const kind = e.tags.place || e.tags.natural || e.tags.historic || e.tags.tourism || e.tags.amenity;
    return { name: e.tags.name, kind, x: Math.round(x), y: Math.round(y) };
  }).filter((n) => n && Math.abs(n.x) < span * 1.8 && Math.abs(n.y) < span * 1.3);
  if (flag === '--candidates') for (const n of named) console.log('    *', n.name, n.kind, n.x, n.y);
  const labels = (cfg.labels || []).map((entry) => {
    const [want, text] = Array.isArray(entry) ? entry : [entry, entry];
    const hit = named.find((n) => n.name === want) || candidates.find((c) => c.name === want);
    if (!hit) { console.log(`   label not found: ${want}`); return null; }
    return { name: text, x: hit.x, y: hit.y };
  }).filter(Boolean);
  // where the water runs: for x every few metres, the banks of the water around the centre line,
  // so the page can zoom until the water covers the boards
  const wrings = waters.flatMap(ringsOf).map((r) => r.map(proj));
  // walk out from the centre each way, following the same stretch of water
  const across = (x) => {
    const ys = [];
    for (const q of wrings) for (let i = 0; i < q.length - 1; i++) {
      const [p, r] = [q[i], q[i + 1]];
      if ((p[0] <= x && r[0] > x) || (r[0] <= x && p[0] > x)) ys.push(p[1] + ((x - p[0]) / (r[0] - p[0])) * (r[1] - p[1]));
    }
    return ys.sort((p, r) => p - r);
  };
  const step = Math.max(2, Math.round(span / 120));
  const band = [];
  for (const dir of [1, -1]) {
    let prevMid = 0;
    for (let x = dir > 0 ? 0 : -step; Math.abs(x) <= span * 2.5; x += dir * step) {
      const ys = across(x);
      let best = null;
      for (let i = 0; i + 1 < ys.length; i += 2) {
        const [t, btm] = [ys[i], ys[i + 1]];
        const d = t <= prevMid && btm >= prevMid ? -1 : Math.min(Math.abs(t - prevMid), Math.abs(btm - prevMid));
        if (!best || d < best.d) best = { d, t, btm };
      }
      if (!best) break; // the water ends
      band.push([x, Math.round(best.t), Math.round(best.btm)]);
      prevMid = (best.t + best.btm) / 2;
    }
  }
  band.sort((p, r) => p[0] - r[0]);
  if (cfg.straightWindow && !cfg.shift) {
    // a narrow river: centre on its straightest stretch with no bridge across it, so the water covers the boards
    const W = cfg.straightWindow;
    const crossings = els.filter((e) => e.type === 'way' && e.geometry && e.tags?.man_made === 'bridge')
      .map((e) => e.geometry.map(proj)).map((q) => [q.reduce((a, p) => a + p[0], 0) / q.length, q.reduce((a, p) => a + p[1], 0) / q.length])
      .filter(([x, y]) => band.some((r) => Math.abs(r[0] - x) < 10 && y > r[1] - 30 && y < r[2] + 30)).map(([x]) => x);
    let best = null;
    for (const [x] of band) {
      if (Math.abs(x) > span) continue;
      if (crossings.some((cxx) => Math.abs(cxx - x) < W + 25)) continue;
      const win = band.filter((r) => Math.abs(r[0] - x) <= W);
      const top = Math.max(...win.map((r) => r[1])), bottom = Math.min(...win.map((r) => r[2]));
      const score = bottom - top - Math.abs(x) / 100;
      if (!best || score > best.score) best = { score, x, y: (top + bottom) / 2, clear: bottom - top };
    }
    console.log(`${id}: straightest clear stretch at ${best.x} m, ${best.clear} m of water across ${2 * W} m`);
    return build(id, { ...cfg, shift: [best.x + sh[0], best.y + sh[1]] });
  }
  return { id, view: vb, span: Math.round(span), band, bridges: bridges.map((b) => ({ ...b, x: Math.round(b.x) })), labels };
}

const out = {};
for (const [id, cfg] of Object.entries(PLACES)) {
  if (only && only !== 'all' && only !== id) continue;
  out[id] = build(id, cfg);
}
const metaFile = path.join(publicDir, 'map', 'maps.json');
const prev = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
fs.writeFileSync(metaFile, JSON.stringify({ ...prev, ...out }, null, 1));
