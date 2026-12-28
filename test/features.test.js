import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fleet } from '../lib/fleet.js';
import { inZone } from '../lib/geo.js';
import { Store, emptyState, checkZone, checkSettings } from '../lib/store.js';

const T0 = 1_700_000_000_000;
function rig(setup = () => {}) {
  let now = T0, lat = 41, fuel = 300;
  const state = emptyState(); setup(state);
  const fleet = new Fleet([{ id: 'A', plate: 'A', tankL: 400, odometerKm: 1000 }], { now: () => now, state });
  // drives (or stands) for some minutes, one reading every 30 s
  const go = (minutes, speed, event) => {
    for (let i = 0; i < minutes * 2; i++) {
      now += 30_000; const km = speed / 120; lat += km / 111.195; fuel -= km * 0.3;
      assert.equal(fleet.ingest({ truckId: 'A', lat, lon: 69, speed, fuelL: fuel, ts: now, event: i ? null : event }), null);
    }
  };
  return { fleet, state, go, types: () => fleet.alerts.map((a) => a.type).reverse() };
}

test('speeding warns once per episode and keeps the top speed', () => {
  const r = rig(); r.go(5, 80); r.go(2, 95); r.go(2, 104); r.go(5, 80); r.go(1, 96);
  assert.deepEqual(r.types(), ['speeding', 'speeding']);
  assert.equal(r.fleet.alerts[1].speed, 104);
});
test('a long stop warns once', () => {
  const r = rig(); r.go(5, 60); r.go(200, 0);
  assert.deepEqual(r.types(), ['stop']);
});
test('entering and leaving a zone each raise an alert; a new zone does not', () => {
  const r = rig((s) => s.zones.push({ id: 'z1', name: 'Yard', type: 'circle', center: [41.2, 69], radiusM: 3000 }));
  r.go(40, 60);
  assert.deepEqual(r.types(), ['enter', 'leave']);
  r.state.zones.push({ id: 'z2', name: 'Here', type: 'circle', center: [41.36, 69], radiusM: 50_000 });
  r.go(1, 60);
  assert.equal(r.types().length, 2);
});
test('a switched-off alert is hidden but still counted in reports', () => {
  const r = rig((s) => { s.settings.notify.speeding = false; }); r.go(10, 100);
  assert.deepEqual(r.types(), []);
  assert.equal(r.fleet.report('A', 0, Infinity).total.speeding, 1);
});
test('polygon zones', () => {
  const z = { type: 'polygon', points: [[0, 0], [0, 10], [10, 10], [5, 5], [10, 0]] };
  assert.ok(inZone(z, 2, 5)); assert.ok(!inZone(z, 9, 5)); assert.ok(!inZone(z, 2, 11));
});
test('report splits trips and stops, ignoring very short stops', () => {
  const r = rig(); r.go(10, 0); r.go(30, 60); r.go(2, 0); r.go(30, 80); r.go(20, 0); r.go(15, 60);
  const { trips, stops, total } = r.fleet.report('A', 0, Infinity);
  assert.equal(trips.length, 2); assert.equal(stops.length, 2);
  assert.ok(Math.abs(trips[0].km - 70) < 1, `${trips[0].km}`);
  assert.equal(trips[0].maxSpeed, 80);
  assert.ok(Math.abs(total.km - 85) < 1); assert.ok(Math.abs(total.per100 - 30) < 0.5, `${total.per100}`);
  assert.equal(total.score, 10);
});
test('harsh driving lowers the score', () => {
  const r = rig(); r.go(60, 60, 'brake'); r.go(40, 60, 'turn');
  assert.ok(Math.abs(r.fleet.snapshot().trucks[0].score - 8) < 0.1);
});
test('service reminder comes once, and again after the next interval', () => {
  const r = rig((s) => s.services.push({ id: 's1', truckId: 'A', name: 'Oil', everyKm: 1050, doneKm: 1000 }));
  r.go(30, 60); assert.deepEqual(r.types(), []);
  r.go(60, 60); assert.deepEqual(r.types(), ['service']);
  r.state.services[0].doneKm = r.fleet.odometer('A'); r.go(70, 60);
  assert.deepEqual(r.types(), ['service', 'service']);
});
test('bad zones and settings are refused', () => {
  for (const z of [null, {}, { name: 'a', type: 'circle', center: [99, 0], radiusM: 500 }, { name: ' ', type: 'polygon', points: [[0, 0], [1, 1], [2, 0]] }, { name: 'a', type: 'polygon', points: [[0, 0]] }]) assert.equal(typeof checkZone(z), 'string');
  assert.equal(typeof checkSettings({ speedLimit: 5, stopMinutes: 60, lowPct: 15 }), 'string');
});
test('the store survives a reopen and reports a broken file', async () => {
  const f = join(await mkdtemp(join(tmpdir(), 'fleet-')), 's.json');
  const a = await Store.open(f); a.state.zones.push({ id: 'z9' }); await Promise.all([a.save(), a.save()]);
  assert.equal((await Store.open(f)).state.zones[0].id, 'z9');
  await writeFile(f, '{oops'); await assert.rejects(Store.open(f), /Cannot read/);
});
