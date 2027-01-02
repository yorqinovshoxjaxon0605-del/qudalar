import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fleet } from './lib/fleet.js';
import { mergeDrivers, mergeTrucks } from './lib/store.js';
import { Prices } from './lib/prices.js';
import { quote } from './lib/charge.js';
import { DEFAULTS, Store, emptyState, checkZone, checkService, checkSettings, checkTruck, checkDriver } from './lib/store.js';
import { Db } from './lib/db.js';
import { Access, emptyAccess } from './lib/access.js';
import { Simulator, STEP } from './lib/simulator.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT) || 4100;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1'); // only this computer, unless hosted on Render
const LIVE = process.env.MODE === 'live';     // live = real trackers, no simulated trucks
const KEY = process.env.DEVICE_KEY;           // secret the trackers must send in live mode

if (LIVE && !KEY) { console.error('Set DEVICE_KEY before starting in live mode.'); process.exit(1); }

const json = async (f) => JSON.parse(await readFile(join(root, 'data', f), 'utf8'));
// The first lists of trucks and drivers. After the first start they are kept with the other data and changed in the page.
// In the demo they are marked, so they can be told apart from real ones and removed together.
const trucks = (await json('trucks.json')).map((t, i) => (LIVE ? t : { ...t, demo: i + 1 }));
const drivers = (await json('drivers.json')).map((d) => (LIVE ? d : { ...d, demo: true }));
const routes = await json('routes.json');
const places = [...new Map(routes.flatMap((r) => [[r.from, r.points[0]], [r.to, r.points.at(-1)]]))].map(([name, at]) => ({ name, at }));

// The demo starts with a few zones and an oil change plan for every truck.
const demoState = () => {
  const s = emptyState();
  for (const [name, city, km] of [['Chicago depot', 'Chicago', 6], ['Dallas yard', 'Dallas', 5], ['Phoenix warehouse', 'Phoenix', 6]])
    s.zones.push({ id: `z${s.nextId++}`, name, type: 'circle', center: places.find((p) => p.name === city)?.at ?? places[0].at, radiusM: km * 1000 });
  trucks.forEach((t, i) => s.services.push({ id: `s${s.nextId++}`, truckId: t.id, name: 'Oil change', everyKm: 40000, doneKm: t.odometerKm - [12000, 31200, 5000, 21000, 9000, 27000, 16000, 33000, 2000, 24000][i % 10] }));
  return s;
};
const MODE = LIVE ? 'live' : 'demo';
// With a database everything is kept there. If it cannot be reached, the site still starts, with a warning on every page.
let db = null, storage = process.env.RENDER ? 'temporary' : 'ok';
for (let i = 0; process.env.DATABASE_URL && !db && i < 4; i++) {
  try { db = await Db.connect(process.env.DATABASE_URL); storage = 'ok'; }
  catch (e) { console.error('Could not open the database:', e.message); storage = 'temporary'; await new Promise((ok) => setTimeout(ok, 2000)); }
}
const seedState = LIVE ? emptyState : demoState;
const store = db ? await db.fleetState(MODE, seedState, emptyState) : await Store.open(process.env.STORE_FILE || join(root, 'data', `store-${MODE}.json`), seedState);
store.state.settings = { ...DEFAULTS, ...store.state.settings };
const prices = new Prices(store.state.prices);
let sim = null;
store.state.trucks ??= trucks; store.state.drivers ??= drivers; store.state.gone ??= { trucks: [], drivers: [] };
{ // Forget turns of trucks nobody knows. Without a database the demo also makes up its last 7 days again at every start.
  const s = store.state, known = new Map([...s.trucks, ...s.gone.trucks].map((t) => [t.id, t])), again = (id) => !LIVE && !db && known.get(id)?.demo;
  s.shifts = s.shifts.filter((x) => known.has(x.truckId) && !again(x.truckId));
  for (const id of Object.keys(s.assigned)) if (again(id)) delete s.assigned[id];
}

const access = new Access(db ? await db.document('access', emptyAccess) : await Store.open(process.env.ACCESS_FILE || join(root, 'data', 'access.json'), emptyAccess, emptyAccess));
const firstId = await access.firstManager(process.env.ADMIN_ID, process.env.GUEST_ID);
if (firstId && !process.env.ADMIN_ID) console.log(`\nYour manager ID is ${firstId}\nWrite it down: it is shown only once.\n`);
const fleet = new Fleet(store.state.trucks, { drivers: store.state.drivers, state: store.state, now: () => (sim ? sim.time : Date.now()) });

if (db || LIVE) fleet.restore(db ? await db.loadPast(MODE, Date.now() - 7 * 86_400_000) : {});

// Stores everything that changed. Also called after every change someone makes in the page.
async function persist() {
  try {
    if (db || LIVE) {
      const past = fleet.dump();
      if (sim) store.state.sim = sim.dump();
      await store.save();
      if (db) { await db.savePast(MODE, past, fleet.now()); storage = 'ok'; }
    } else await store.save();
  } catch (e) { storage = 'failed'; throw e; }
}

const clients = new Map(); // open live connections and the user behind each
// Phone numbers and VINs are only for managers.
const hide = (x) => ({ ...x, phone: 'Hidden', ...(x.vin ? { vin: 'Hidden' } : {}) });
const view = (role) => {
  const s = { ...fleet.snapshot(), demo: !!sim?.sims.length, sample: [...store.state.trucks, ...store.state.drivers].some((x) => x.demo), diesel: prices.at(Date.now()), storage };
  return role === 'manager' ? s : { ...s, trucks: s.trucks.map(hide), drivers: s.drivers.map(hide), gone: { trucks: s.gone.trucks.map(hide), drivers: s.gone.drivers.map(hide) } };
};
const frame = (role) => `data: ${JSON.stringify(view(role))}\n\n`;
// A new page gets everything once (frame). After that only what changed is sent: most of a large fleet stands still.
const sent = {};
function changes(role) {
  const { now, trucks, ...rest } = view(role), old = (sent[role] ??= { keys: {}, trucks: new Map(), ids: '' }), out = { patch: true, now };
  for (const [k, v] of Object.entries(rest)) { const j = JSON.stringify(v ?? null); if (old.keys[k] !== j) { old.keys[k] = j; (out.set ??= {})[k] = v ?? null; } }
  const ids = trucks.map((t) => t.id), fresh = new Map(trucks.map((t) => [t.id, JSON.stringify(t)])), moved = trucks.filter((t) => old.trucks.get(t.id) !== fresh.get(t.id));
  if (moved.length) out.trucks = moved;
  if (old.ids !== ids.join()) { old.ids = ids.join(); out.ids = ids; }
  old.trucks = fresh;
  return `data: ${JSON.stringify(out)}\n\n`;
}
const broadcast = () => { const f = {}; for (const [c, u] of clients) c.write(f[u.role] ??= changes(u.role)); };

if (!LIVE) {
  const now = Date.now();
  sim = new Simulator(store.state.trucks.filter((t) => t.demo), routes, { drivers: store.state.drivers.filter((d) => d.demo), start: now - 7 * 24 * 3_600_000 });
  if (db && store.state.sim) sim.load(store.state.sim, now);
  sim.busy = (id) => [...fleet.trucks.values()].some((t) => t.driverId === id && !t.info.demo);
  // Brings the trucks up to the real time. The first call fills the last 7 days so charts and reports
  // are not empty; it also catches up after the computer has been asleep.
  const catchUp = () => {
    for (let gap; (gap = Date.now() - sim.time) > 0;) { sim.step((m) => fleet.ingest(m), Math.min(gap, STEP)); fleet.checkOffline(); }
  };
  catchUp();
  setInterval(() => { catchUp(); broadcast(); }, 1000);
} else {
  setInterval(() => { fleet.checkOffline(); broadcast(); }, 1000);
}

// The demo fills in most past drops, so there is something to look at. The newest two wait for you.
function demoChecks() {
  const now = Date.now(), closed = store.state.shifts.filter((s) => s.to !== null && fleet.truckInfo(s.truckId)?.demo).sort((a, b) => b.to - a.to);
  for (const s of closed.filter((x) => !x.check).slice(2)) {
    const t = fleet.truckInfo(s.truckId);
    const q = quote(s, t, { dieselPct: Math.round((s.fuelTo / t.tankL) * 100), defPct: Math.round(s.defTo) }, prices.at(s.to), store.state.settings);
    if (typeof q !== 'string') s.check = { ...q, at: s.to, by: 'Demo', charged: null };
  }
  // Pretend charges are paid after half a day. Anything a person entered is left alone.
  for (const s of closed) if (s.check?.by === 'Demo' && !s.check.charged && now - s.to > 12 * 3_600_000) s.check.charged = { at: s.to + 3_600_000, by: 'Demo' };
}
// Looks for a new price every 6 hours, or every 10 minutes while that fails.
async function loadPrices() {
  const ok = await prices.refresh();
  if (ok) {
    if (sim) demoChecks();
    store.state.prices = prices.list;
    await persist().catch(console.error);
  }
  setTimeout(loadPrices, ok ? 6 * 3_600_000 : 600_000);
}
loadPrices();
setInterval(() => persist().catch((e) => console.error('Could not save:', e.message)), 30_000);
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => { // sleeping, restarting or stopped by hand
  await persist().catch((e) => console.error('Could not save:', e.message));
  await db?.end();
  process.exit(0);
});

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const reply = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

async function body(req, max = 10_000) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > max) throw new Error('too large'); }
  return JSON.parse(s);
}

const cookie = (req) => /(?:^|;\s*)fleet=([0-9a-f]{64})/.exec(req.headers.cookie ?? '')?.[1];
const setCookie = (req, value, maxAge) => `fleet=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
const drop = (userId) => { for (const [c, u] of clients) if (u.id === userId) c.end(); };

// Slows down guessing: after many wrong IDs nobody at that address can try again for a while.
const wrong = new Map();
async function signIn(req, res) {
  const from = req.socket.remoteAddress, w = wrong.get(from);
  if (w && w.until < Date.now()) wrong.delete(from);
  else if (w?.n >= 50) return reply(res, 429, { error: 'Too many wrong IDs. Wait 15 minutes and try again.' });
  const b = await body(req).catch(() => null), ok = await access.signIn(b?.id);
  if (!ok) {
    wrong.set(from, { n: (wrong.get(from)?.n ?? 0) + 1, until: Date.now() + 900_000 });
    return reply(res, 401, { error: 'This ID was not found. Check it and try again.' });
  }
  res.setHeader('set-cookie', setCookie(req, ok.token, ok.maxAge));
  return reply(res, 200, ok.user);
}

// Managers only: who can sign in.
async function editUsers(method, path, req, me) {
  const [, id, renew] = path.match(/^\/api\/users(?:\/(\w+)(\/renew)?)?$/) ?? [];
  if (!id) {
    if (method !== 'POST') return [405, { error: 'method not allowed' }];
    const b = await body(req).catch(() => null), name = typeof b?.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 60) return [400, { error: 'name must be 1 to 60 characters' }];
    if (!['manager', 'viewer'].includes(b.role)) return [400, { error: 'role must be manager or viewer' }];
    return [201, await access.add(name, b.role)];
  }
  const u = access.list().find((x) => x.id === id);
  if (!u) return [404, { error: 'not found' }];
  if (method === 'POST' && renew) { const out = await access.renew(id); drop(id); return [200, out]; }
  if (method !== 'DELETE' || renew) return [405, { error: 'method not allowed' }];
  if (id === me.id) return [400, { error: 'You cannot remove yourself.' }];
  await access.remove(id); drop(id);
  return [200, { ok: true }];
}

// Trucks and drivers. Answers like edit() below.
async function editFleet(method, path, req) {
  if (method === 'POST' && path === '/api/trucks/import') {
    const s = store.state, b = await body(req, 500_000).catch(() => null), m = mergeTrucks(b?.trucks, s.trucks);
    if (typeof m === 'string') return [400, { error: m }];
    if (s.trucks.length + m.add.length > 1000) return [400, { error: 'too many; remove some first' }];
    if (!b.preview) {
      for (const x of m.change) fleet.changeTruck(x.id, x.clean);
      for (const x of m.add) fleet.addTruck({ id: `t${s.nextId++}`, ...x });
      await persist(); broadcast();
    }
    return [200, { added: m.add.length, changed: m.change.map((x) => ({ plate: x.clean.plate, diff: x.diff })), same: m.same, missing: m.missing }];
  }
  if (method === 'POST' && path === '/api/drivers/import') {
    const s = store.state, b = await body(req, 500_000).catch(() => null), m = mergeDrivers(b?.drivers, s.drivers);
    if (typeof m === 'string') return [400, { error: m }];
    if (s.drivers.length + m.add.length > 1000) return [400, { error: 'too many; remove some first' }];
    if (!b.preview) {
      for (const x of m.change) fleet.changeDriver(x.id, x.clean);
      for (const x of m.add) fleet.addDriver({ id: `d${s.nextId++}`, ...x });
      await persist(); broadcast();
    }
    return [200, { added: m.add.length, changed: m.change.map((x) => x.clean.name), same: m.same, missing: m.missing }];
  }
  const [, kind, id] = path.match(/^\/api\/(trucks|drivers)(?:\/(\w+))?$/) ?? [];
  if (!kind) return null;
  const s = store.state, isTruck = kind === 'trucks', done = async (code, out) => { await persist(); broadcast(); return [code, out]; };
  if (id && !fleet[kind].has(id)) return [404, { error: isTruck ? 'This truck was not found.' : 'This driver was not found.' }];
  if (method === 'DELETE') {
    if (!id) return [405, { error: 'method not allowed' }];
    if (isTruck) {
      const t = fleet.trucks.get(id);
      if (t.driverId && !t.info.demo) return [409, { error: `${fleet.driverName(t.driverId)} still has this truck. Drop it first.` }];
      fleet.removeTruck(id); sim?.remove(id);
    } else {
      const d = fleet.snapshot().drivers.find((x) => x.id === id);
      if (d.truckId) return [409, { error: `${d.name} still has a truck. Drop it first.` }];
      if (d.due > 0 && !d.demo) return [409, { error: `${d.name} still has $${d.due.toFixed(2)} to be charged. Tick it as charged first.` }];
      fleet.removeDriver(id); sim?.removeDriver(id);
    }
    return done(200, { ok: true });
  }
  if (method !== 'POST') return null;
  const clean = (isTruck ? checkTruck : checkDriver)(await body(req).catch(() => null), s[kind], id);
  if (typeof clean === 'string') return [400, { error: clean }];
  if (isTruck && id && !clean.tankL && fleet.trucks.get(id).info.tankL) return [400, { error: 'Enter the diesel tank size.' }];
  if (id) return done(200, isTruck ? fleet.changeTruck(id, clean) : fleet.changeDriver(id, clean));
  if (s[kind].length >= 1000) return [400, { error: 'too many; remove some first' }];
  const x = { id: `${isTruck ? 't' : 'd'}${s.nextId++}`, ...clean };
  return done(201, isTruck ? fleet.addTruck(x) : fleet.addDriver(x));
}

// Zones, services and settings. Answers with [status, body], or null when the address is not one of these.
async function edit(method, path, req) {
  const s = store.state, [, kind, id, action] = path.match(/^\/api\/(zones|services|settings)(?:\/(\w+))?(?:\/(done))?$/) ?? [];
  if (!kind) return null;
  const done = async (code, out) => { await persist(); broadcast(); return [code, out]; };
  if (method === 'DELETE') {
    const i = kind === 'settings' ? -1 : s[kind].findIndex((x) => x.id === id);
    if (i < 0) return [404, { error: 'not found' }];
    s[kind].splice(i, 1);
    return done(200, { ok: true });
  }
  if (action) {
    const x = kind === 'services' && s.services.find((v) => v.id === id);
    if (!x) return [404, { error: 'not found' }];
    x.doneKm = fleet.odometer(x.truckId); x.doneAt = Date.now();
    return done(200, x);
  }
  if (id) return [404, { error: 'not found' }];
  const b = await body(req).catch(() => null);
  const clean = { zones: checkZone, services: checkService, settings: checkSettings }[kind](b);
  if (typeof clean === 'string') return [400, { error: clean }];
  if (kind === 'settings') { s.settings = clean; return done(200, clean); }
  if (kind === 'services') {
    if (!fleet.trucks.has(clean.truckId)) return [400, { error: 'unknown truckId' }];
    clean.doneKm = fleet.odometer(clean.truckId);
  }
  if (s[kind].length >= 300) return [400, { error: 'too many; delete some first' }];
  const x = { id: `${kind[0]}${s.nextId++}`, ...clean };
  s[kind].push(x);
  return done(201, x);
}

async function file(res, base, path) {
  const full = normalize(join(base, path));
  if (!full.startsWith(base + sep)) return reply(res, 404, { error: 'not found' });
  try {
    const data = await readFile(full);
    res.writeHead(200, { 'content-type': TYPES[extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch { reply(res, 404, { error: 'not found' }); }
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname);
    const time = (k, d) => (url.searchParams.has(k) ? Number(url.searchParams.get(k)) || 0 : d);
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, { error: 'send application/json' });
      if (path === '/api/telemetry') {
        if (!LIVE) return reply(res, 409, { error: 'running the demo; start with "npm run live" to accept real trackers' });
        if (req.headers['x-device-key'] !== KEY) return reply(res, 401, { error: 'wrong device key' });
        const error = fleet.ingest(await body(req).catch(() => null));
        return error ? reply(res, 400, { error }) : reply(res, 202, { ok: true });
      }
      if (path === '/api/login') return await signIn(req, res);
    }
    if (path === '/healthz') return reply(res, 200, { ok: true });
    const me = access.who(cookie(req));
    if (path.startsWith('/api/') && !me) return reply(res, 401, { error: 'sign in first' });
    if (req.method === 'POST' && path === '/api/logout') {
      await access.signOut(cookie(req));
      for (const [c, u] of clients) if (u.session === cookie(req)) c.end();
      res.setHeader('set-cookie', setCookie(req, '', 0));
      return reply(res, 200, { ok: true });
    }
    if (me && me.role !== 'manager' && (req.method !== 'GET' || path === '/api/users')) return reply(res, 403, { error: 'Only a manager can do this.' });
    if (path.startsWith('/api/users') && req.method !== 'GET') return reply(res, ...await editUsers(req.method, path, req, me));
    if (req.method === 'POST') {
      const dr = path.match(/^\/api\/trucks\/([^/]+)\/driver$/);
      if (dr) {
        const { driverId, dieselPct, defPct } = (await body(req).catch(() => null)) ?? {}, pct = (v) => typeof v === 'number' && v >= 0 && v <= 100;
        if (!fleet.trucks.has(dr[1])) return reply(res, 404, { error: 'unknown truck' });
        if (driverId !== null && !fleet.drivers.has(driverId)) return reply(res, 400, { error: 'unknown driver' });
        const t = fleet.trucks.get(dr[1]);
        if (driverId && driverId !== t.driverId && !t.info.tankL) return reply(res, 400, { error: 'Enter the diesel tank size of this truck first. Without it the charge cannot be counted.' });
        if (driverId && driverId !== t.driverId && !t.last && !(pct(dieselPct) && pct(defPct))) return reply(res, 400, { error: 'This truck has no GPS yet. Enter the diesel and DEF levels at pick-up, from 0 to 100 percent.' });
        sim?.assign(dr[1], driverId);
        fleet.setDriver(dr[1], driverId, { dieselPct, defPct });
        await persist(); broadcast();
        return reply(res, 200, { ok: true });
      }
      const sh = path.match(/^\/api\/shifts\/([\w-]+)\/(check|charged)$/);
      if (sh) {
        const s = fleet.shift(sh[1]), b = (await body(req).catch(() => null)) ?? {}, stamp = { at: Date.now(), by: me.name };
        if (!s) return reply(res, 404, { error: 'This turn was not found.' });
        if (sh[2] === 'charged') {
          if (!s.check) return reply(res, 400, { error: 'Enter the levels at drop-off first.' });
          s.check.charged = b.charged === true ? stamp : null;
        } else {
          if (s.check?.charged) return reply(res, 409, { error: 'This turn is already charged. Remove the tick before changing it.' });
          const q = quote(s, fleet.truckInfo(s.truckId), b, prices.at(s.to ?? Date.now()), store.state.settings);
          if (typeof q === 'string') return reply(res, 400, { error: q });
          if (b.preview) return reply(res, 200, q);
          if (s.to === null) { sim?.assign(s.truckId, null); fleet.setDriver(s.truckId, null); } // entering the levels also drops the truck
          fleet.typedLevels(s, b.dieselPct, b.defPct);
          s.check = { ...q, ...stamp, charged: null };
        }
        await persist(); broadcast();
        return reply(res, 200, s.check);
      }
      if (path === '/api/demo/steal' && sim) {
        const { truckId } = await body(req).catch(() => ({}));
        if (!fleet.trucks.get(truckId)?.info.demo) return reply(res, 400, { error: 'unknown truckId' });
        sim.steal(truckId);
        return reply(res, 202, { ok: true });
      }
      if (path === '/api/demo/clear') {
        const ids = fleet.clearDemo();
        if (sim) { for (const id of ids) sim.remove(id); sim.drivers = []; }
        await db?.forgetTrucks(MODE, ids);
        await persist(); broadcast();
        return reply(res, 200, { ok: true });
      }
      const r = await editFleet('POST', path, req) ?? await edit('POST', path, req);
      return r ? reply(res, ...r) : reply(res, 404, { error: 'not found' });
    }
    if (req.method === 'DELETE') { const r = await editFleet('DELETE', path, req) ?? await edit('DELETE', path, req); if (r) return reply(res, ...r); }
    if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' });
    if (path === '/api/me') return reply(res, 200, me);
    if (path === '/api/users') return reply(res, 200, access.list());
    if (path === '/api/shifts') return reply(res, 200, fleet.shifts({ truckId: url.searchParams.get('truck'), driverId: url.searchParams.get('driver') }));
    if (path === '/api/trucks') return reply(res, 200, view(me.role));
    const h = path.match(/^\/api\/trucks\/([^/]+)\/history$/);
    if (h) { const list = fleet.history(h[1], time('from'), time('to')); return list ? reply(res, 200, list) : reply(res, 404, { error: 'unknown truck' }); }
    if (path === '/api/places') return reply(res, 200, places);
    if (path === '/api/report') {
      const id = url.searchParams.get('truck'), from = time('from', 0), to = time('to', Infinity);
      if (id !== 'all' && !fleet.trucks.has(id)) return reply(res, 400, { error: 'unknown truck' });
      if (id !== 'all') return reply(res, 200, [fleet.report(id, from, to)]);
      return reply(res, 200, [...fleet.trucks.keys()].map((truckId) => ({ truckId, total: fleet.report(truckId, from, to).total })));
    }
    if (path === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(frame(me.role));
      clients.set(res, { id: me.id, role: me.role, session: cookie(req) });
      return req.on('close', () => clients.delete(res));
    }
    if (path.startsWith('/leaflet/')) return file(res, join(root, 'node_modules/leaflet/dist'), path.slice(9));
    return file(res, join(root, 'public'), path === '/' || path === '/simple' ? (me ? 'index.html' : 'login.html') : path);
  } catch (e) { console.error(e); if (!res.headersSent) e instanceof URIError ? reply(res, 400, { error: 'bad request' }) : reply(res, 500, { error: 'Something went wrong and the change may not be saved. Try again.' }); }
}).listen(PORT, HOST, () => console.log(`Qudalar (${LIVE ? 'live' : 'demo'}) on http://localhost:${PORT}`));
