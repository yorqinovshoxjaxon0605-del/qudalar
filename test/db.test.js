import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { Db } from '../lib/db.js';
import { Access, emptyAccess } from '../lib/access.js';
import { Fleet } from '../lib/fleet.js';
import { Simulator } from '../lib/simulator.js';
import { emptyState } from '../lib/store.js';

const T0 = 1_700_000_000_000, HOUR = 3_600_000;
const drivers = [{ id: 'D1', name: 'Ann' }, { id: 'D2', name: 'Bob' }, { id: 'D3', name: 'Cy' }];
const trucks = [{ id: 'A', tankL: 400, defL: 40, driverId: 'D1', odometerKm: 1000 }, { id: 'B', tankL: 400, defL: 40, driverId: 'D2', odometerKm: 5000 }];
const route = { from: 'X', to: 'Y', points: [[30, -97], [31, -97]] };
const pg = new PGlite();
const open = async () => { const db = new Db((q, p) => pg.query(q, p)); await db.init(); return db; };

test('everything carries on after a restart', async () => {
  let db = await open(), store = await db.fleetState('demo', emptyState, emptyState);
  let sim = new Simulator(trucks, [route], { start: T0, drivers });
  let fleet = new Fleet(trucks, { now: () => sim.time, state: store.state, drivers });
  const run = (hours) => { for (let i = 0; i < hours * 120; i++) sim.step((m) => fleet.ingest(m)); };
  const save = async () => { const past = fleet.dump(); store.state.sim = sim.dump(); await store.save(); await db.savePast('demo', past, sim.time); };
  run(30);
  const s = store.state.shifts.find((x) => x.to !== null);
  s.check = { total: 12.5, charged: null }; await save();
  s.check.charged = { at: 1, by: 'Me' }; run(1); await save(); // a change to something already stored
  const before = fleet.snapshot(), report = fleet.report('A', 0, Infinity).total, at = sim.time, n = store.state.shifts.length;

  db = await open(); store = await db.fleetState('demo', emptyState, emptyState);
  sim = new Simulator(trucks, [route], { start: 0, drivers }); sim.load(store.state.sim, at + HOUR);
  fleet = new Fleet(trucks, { now: () => sim.time, state: store.state, drivers });
  fleet.restore(await db.loadPast('demo', 0));
  assert.equal(sim.time, at); assert.equal(store.state.shifts.length, n);
  assert.equal(store.state.shifts.find((x) => x.id === s.id).check.charged.by, 'Me');
  const after = fleet.snapshot();
  after.trucks.forEach((t, i) => {
    assert.ok(Math.abs(t.odometer - before.trucks[i].odometer) < 0.001, `${t.odometer} ${before.trucks[i].odometer}`);
    assert.deepEqual(t.last, before.trucks[i].last); assert.equal(t.driverId, before.trucks[i].driverId); assert.equal(t.status, before.trucks[i].status);
  });
  assert.deepEqual(after.alerts.map((a) => a.id), before.alerts.map((a) => a.id));
  assert.ok(Math.abs(fleet.report('A', 0, Infinity).total.km - report.km) < 0.001);
  assert.equal(fleet.report('A', 0, Infinity).total.trips, report.trips);
  run(2); await save();
  const ids = fleet.snapshot().alerts.map((a) => a.id); assert.equal(new Set(ids).size, ids.length);
  const { rows } = await pg.query("select count(*)::int as n from readings where mode = 'demo' and truck_id = 'A'");
  assert.equal(rows[0].n, fleet.trucks.get('A').history.length);
});
test('demo and live data stay apart', async () => {
  const db = await open(), live = await db.fleetState('live', emptyState, emptyState);
  assert.equal(live.state.shifts.length, 0);
  assert.equal((await db.loadPast('live', 0)).readings.length, 0);
});
test('users and sign-ins survive a restart', async () => {
  const a = new Access(await (await open()).document('access', emptyAccess));
  await a.firstManager('ADMIN-123456'); const { token } = await a.signIn('ADMIN-123456');
  const u = await a.add('Vi', 'viewer');
  const b = new Access(await (await open()).document('access', emptyAccess));
  assert.equal(await b.firstManager('ADMIN-123456'), null);
  assert.equal(b.who(token).name, 'Manager'); assert.equal((await b.signIn(u.key)).user.name, 'Vi');
});
test('a failed save is reported and tried again', async () => {
  let down = false; const db = new Db((q, p) => { if (down) throw new Error('down'); return pg.query(q, p); });
  const d = await db.document('x', () => ({ v: 1 })); down = true; await assert.rejects(d.save(), /down/);
  down = false; await d.save(); assert.equal((await (await open()).document('x', () => ({}))).state.v, 1);
});
