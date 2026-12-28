import test from 'node:test';
import assert from 'node:assert/strict';
import { Fleet } from '../lib/fleet.js';

const T0 = 1_700_000_000_000, MIN = 60_000;
function rig(start = 300) {
  let now = T0, lat = 41, fuel = start;
  const fleet = new Fleet([{ id: 'A', plate: 'A', tankL: 400 }], { now: () => now });
  const send = () => fleet.ingest({ truckId: 'A', lat, lon: 69, speed: 0, fuelL: fuel, ts: now });
  // each step is 30 s; km is distance driven, litres is change in the tank
  const run = (steps, km = 0, litres = 0) => {
    for (let i = 0; i < steps; i++) { now += 30_000; lat += km / 111.2; fuel += litres; assert.equal(send(), null); }
  };
  return { fleet, run, types: () => fleet.alerts.map((a) => a.type), skip: (ms) => { now += ms; } };
}

test('normal driving raises no fuel alert', () => {
  const r = rig(); r.run(120, 0.65, -0.22);
  assert.deepEqual(r.types(), []);
});
test('fuel drained while parked raises one alert with the full amount', () => {
  const r = rig(); r.run(20); r.run(15, 0, -6); r.run(40);
  assert.deepEqual(r.types(), ['drain']);
  assert.equal(Math.round(r.fleet.alerts[0].litres), 90);
});
test('refuelling raises one refuel alert with the full amount', () => {
  const r = rig(100); r.run(20); r.run(10, 0, 20); r.run(40);
  assert.deepEqual(r.types(), ['refuel']);
  assert.equal(Math.round(r.fleet.alerts[0].litres), 200);
});
test('low fuel warns once', () => {
  const r = rig(62); r.run(60, 0.65, -0.22);
  assert.deepEqual(r.types(), ['low']);
});
test('silent truck goes offline, then comes back', () => {
  const r = rig(); r.run(2); r.skip(16 * MIN); r.fleet.checkOffline(); r.fleet.checkOffline();
  assert.deepEqual(r.types(), ['offline']);
  assert.equal(r.fleet.snapshot().trucks[0].status, 'offline');
  r.run(1);
  assert.equal(r.fleet.snapshot().trucks[0].status, 'stopped');
});
test('bad readings are refused', () => {
  const { fleet } = rig();
  const ok = { truckId: 'A', lat: 41, lon: 69, fuelL: 100, ts: T0 };
  for (const bad of [null, { ...ok, truckId: 'X' }, { ...ok, lat: 200 }, { ...ok, fuelL: 999 }, { ...ok, fuelL: '9' }, { ...ok, ts: T0 + 3_600_000 }])
    assert.equal(typeof fleet.ingest(bad), 'string');
  assert.equal(fleet.ingest(ok), null);
  assert.equal(typeof fleet.ingest(ok), 'string');
});
