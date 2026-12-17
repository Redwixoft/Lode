// Download the OpenStreetMap data the battlefield maps are built from (Overpass API, a few minutes).
// Usage: node tools/maps/fetch.mjs <osmDir>   then   node tools/maps/build-places.mjs <osmDir> public
import fs from 'node:fs';
import path from 'node:path';
import { overpass } from './overpass.mjs';

const dir = process.argv[2] || 'osm';
fs.mkdirSync(dir, { recursive: true });
const AREAS = {
  bratislava: '48.124,17.084,48.154,17.150',
  hron: '48.720,19.122,48.748,19.202',
  liptov: '49.070,19.470,49.140,19.596',
  zemplin: '48.758,21.936,48.820,22.092',
  tatry: '49.110,20.044,49.130,20.076',
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const names = {};
for (const [id, bb] of Object.entries(AREAS)) {
  const file = path.join(dir, `${id}.json`);
  if (!fs.existsSync(file)) {
    const extra = id === 'bratislava' ? 'relation(2740095);' : ''; // the Danube's riverbank, larger than the box
    const els = await overpass(`[out:json][timeout:300][maxsize:500000000];(way(${bb});relation["type"="multipolygon"](${bb});${extra});out geom;`);
    fs.writeFileSync(file, JSON.stringify({ elements: els }));
    console.log(id, els.length, 'elements');
    await wait(3000);
  }
  names[id] = await overpass(`[out:json][timeout:60];(node["place"~"city|town|village|suburb|quarter|neighbourhood|hamlet|locality|island"]["name"](${bb});node["natural"="peak"]["name"](${bb});way["historic"="castle"]["name"](${bb});way["tourism"~"attraction|hotel"]["name"](${bb});way["amenity"="theatre"]["name"](${bb}););out center tags;`);
  await wait(2000);
}
fs.writeFileSync(path.join(dir, 'names.json'), JSON.stringify(names));
