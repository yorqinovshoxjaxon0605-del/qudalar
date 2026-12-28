// Keeps everything in Postgres when DATABASE_URL is set. Without it, lib/store.js uses files.
// "mode" (demo or live) is part of every key, so pretend trucks never mix with real ones.
const TABLES = `
create table if not exists documents (name text primary key, body jsonb not null, updated_at timestamptz not null default now());
create table if not exists shifts (mode text, id text, truck_id text not null, driver_id text not null, from_ts bigint not null, body jsonb not null, primary key (mode, id));
create table if not exists readings (mode text, truck_id text, ts bigint, body jsonb not null, primary key (mode, truck_id, ts));
create table if not exists events (mode text, id bigint, truck_id text not null, ts bigint not null, body jsonb not null, primary key (mode, id));`;
const KEEP_MS = 7 * 86_400_000;

export class Db {
  #saved = new Map();   // key -> text last written, so only changes are sent
  #upTo = new Map();    // truck -> time of its newest stored reading
  #queue = Promise.resolve();
  constructor(query, end = async () => {}) { this.query = query; this.end = end; }

  static async connect(url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 8000 });
    pool.on('error', (e) => console.error('Database connection:', e.message));
    const db = new Db((q, p) => pool.query(q, p), () => pool.end());
    await db.init();
    return db;
  }
  async init() { for (const q of TABLES.split(';').filter((x) => x.trim())) await this.query(q); }

  // Runs writes one after another, in the order they were asked for.
  #inOrder(f) { return (this.#queue = this.#queue.catch(() => {}).then(f)); }
  async #write(key, value, sql, params) {
    const text = JSON.stringify(value);
    if (this.#saved.get(key) === text) return;
    await this.query(sql, [...params, text]);
    this.#saved.set(key, text);
  }

  // Same shape as Store: { state, save() }.
  async document(name, seed, base = seed) {
    const { rows } = await this.query('select body from documents where name = $1', [name]);
    const state = rows[0] ? { ...base(), ...rows[0].body } : seed();
    const save = () => this.#inOrder(() => this.#write(`d:${name}`, state,
      'insert into documents (name, body) values ($1, $2::jsonb) on conflict (name) do update set body = excluded.body, updated_at = now()', [name]));
    return { state, save, isNew: !rows[0] };
  }

  // The main state; its shifts (with the charges) are kept as rows of their own and never deleted.
  async fleetState(mode, seed, base) {
    const { state, isNew } = await this.document(`state-${mode}`, seed, base);
    const { rows } = await this.query('select body from shifts where mode = $1 order by from_ts desc limit 5000', [mode]);
    state.shifts = rows.map((r) => r.body).reverse();
    const save = () => this.#inOrder(async () => {
      const { shifts, ...rest } = state;
      for (const s of shifts) await this.#write(`s:${s.id}`, s,
        'insert into shifts (mode, id, truck_id, driver_id, from_ts, body) values ($1, $2, $3, $4, $5, $6::jsonb) on conflict (mode, id) do update set body = excluded.body', [mode, s.id, s.truckId, s.driverId, s.from]);
      await this.#write(`d:state-${mode}`, rest,
        'insert into documents (name, body) values ($1, $2::jsonb) on conflict (name) do update set body = excluded.body, updated_at = now()', [`state-${mode}`]);
    });
    return { state, save, isNew };
  }

  // Erases everything stored about these trucks. Used only for the sample trucks.
  forgetTrucks(mode, ids) {
    return this.#inOrder(async () => {
      for (const table of ['shifts', 'readings', 'events']) await this.query(`delete from ${table} where mode = $1 and truck_id = any($2::text[])`, [mode, ids]);
    });
  }

  async loadPast(mode, since) {
    const r = await this.query('select body, truck_id from readings where mode = $1 and ts >= $2 order by ts', [mode, since]);
    const e = await this.query('select body from events where mode = $1 and ts >= $2 order by id', [mode, since]);
    for (const x of r.rows) this.#upTo.set(x.truck_id, x.body.ts);
    for (const x of e.rows) this.#saved.set(`e:${x.body.id}`, JSON.stringify(x.body));
    return { readings: r.rows.map((x) => ({ truckId: x.truck_id, ...x.body })), events: e.rows.map((x) => x.body) };
  }

  savePast(mode, trucks, now) {
    return this.#inOrder(async () => {
      const readings = [], events = [], top = new Map();
      for (const { id, history, events: list } of trucks) {
        const from = this.#upTo.get(id) ?? 0;
        for (const p of history) if (p.ts > from) readings.push({ truck_id: id, ts: p.ts, body: p });
        if (history.length) top.set(id, history.at(-1).ts);
        for (const e of list) if (this.#saved.get(`e:${e.id}`) !== JSON.stringify(e)) events.push({ id: e.id, truck_id: id, ts: e.ts, body: e });
      }
      for (let i = 0; i < readings.length; i += 4000) await this.query('insert into readings select $1, x.truck_id, x.ts, x.body from jsonb_to_recordset($2::jsonb) as x(truck_id text, ts bigint, body jsonb) on conflict do nothing', [mode, JSON.stringify(readings.slice(i, i + 4000))]);
      for (let i = 0; i < events.length; i += 4000) await this.query('insert into events select $1, x.id, x.truck_id, x.ts, x.body from jsonb_to_recordset($2::jsonb) as x(id bigint, truck_id text, ts bigint, body jsonb) on conflict (mode, id) do update set body = excluded.body', [mode, JSON.stringify(events.slice(i, i + 4000))]);
      for (const [id, ts] of top) this.#upTo.set(id, ts);
      for (const e of events) this.#saved.set(`e:${e.id}`, JSON.stringify(e.body));
      if (!(now - this.pruned < 3_600_000)) { // once an hour, forget positions and events older than a week
        this.pruned = now;
        await this.query('delete from readings where mode = $1 and ts < $2', [mode, now - KEEP_MS]);
        await this.query('delete from events where mode = $1 and ts < $2', [mode, now - KEEP_MS]);
      }
    });
  }
}
