// Persistence for accounts, sign-in sessions, rooms and player profiles (stats).
// One tiny key/value shape for both back ends: (kind, id) -> JSON.
//   - DATABASE_URL set (Neon / any Postgres): table lode_kv.
//   - otherwise: a JSON file (data/lode.json by default, LODE_DATA_FILE to move it).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

class FileStore {
  constructor(file) {
    this.file = file;
    this.data = { user: {}, session: {}, room: {}, profile: {} };
    this.timer = null;
    this.writing = Promise.resolve();
  }

  async load() {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'));
      for (const kind of Object.keys(this.data)) this.data[kind] = parsed[kind] || {};
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    return { users: Object.values(this.data.user), sessions: Object.values(this.data.session), rooms: Object.values(this.data.room), profiles: Object.values(this.data.profile) };
  }

  put(kind, id, value) { this.data[kind][id] = value; this.flushSoon(); }
  remove(kind, id) { delete this.data[kind][id]; this.flushSoon(); }

  flushSoon() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    const body = JSON.stringify(this.data);
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, body);
      await rename(tmp, this.file);
    }).catch((e) => console.error('save failed:', e.message));
    return this.writing;
  }

  async close() { clearTimeout(this.timer); await this.flush(); }
}

class PgStore {
  constructor(url) { this.url = url; this.pending = new Map(); this.timer = null; }

  async load() {
    const { default: pg } = await import('pg');
    this.pool = new pg.Pool({ connectionString: this.url, max: 4, ssl: /sslmode=disable/.test(this.url) ? false : { rejectUnauthorized: false } });
    await this.pool.query(`CREATE TABLE IF NOT EXISTS lode_kv (
      kind text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, id))`);
    const { rows } = await this.pool.query('SELECT kind, data FROM lode_kv');
    const out = { users: [], sessions: [], rooms: [], profiles: [] };
    for (const r of rows) out[`${r.kind}s`]?.push(r.data);
    return out;
  }

  // Writes are coalesced per key: a burst of shots saves the room once.
  put(kind, id, value) { this.pending.set(`${kind}\u0000${id}`, { kind, id, value }); this.flushSoon(); }
  remove(kind, id) { this.pending.set(`${kind}\u0000${id}`, { kind, id, value: null }); this.flushSoon(); }

  flushSoon() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 200);
  }

  async flush() {
    const batch = [...this.pending.values()];
    this.pending.clear();
    for (const { kind, id, value } of batch) {
      try {
        if (value === null) await this.pool.query('DELETE FROM lode_kv WHERE kind = $1 AND id = $2', [kind, id]);
        else {
          await this.pool.query(
            `INSERT INTO lode_kv (kind, id, data, updated_at) VALUES ($1, $2, $3, now())
             ON CONFLICT (kind, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
            [kind, id, JSON.stringify(value)],
          );
        }
      } catch (e) {
        console.error('save failed:', e.message);
      }
    }
  }

  async close() { clearTimeout(this.timer); await this.flush(); await this.pool.end(); }
}

export function createStore(env = process.env) {
  if (env.DATABASE_URL) return new PgStore(env.DATABASE_URL);
  return new FileStore(env.LODE_DATA_FILE || fileURLToPath(new URL('./data/lode.json', import.meta.url)));
}
