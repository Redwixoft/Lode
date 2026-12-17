// Overpass with exponential backoff, as the server asks when it is busy.
export async function overpass(q, { tries = 7 } = {}) {
  let wait = 5000;
  for (let i = 0; i < tries; i++) {
    const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'lode-map-build/1.0' } });
    const t = await r.text();
    if (r.ok) { try { return JSON.parse(t).elements; } catch { /* fall through to retry */ } }
    console.error(`overpass ${r.status}, retry in ${wait / 1000}s`);
    await new Promise((res) => setTimeout(res, wait));
    wait *= 2;
  }
  throw new Error('overpass failed');
}
