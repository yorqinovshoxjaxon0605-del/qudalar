import test from 'node:test';
import assert from 'node:assert/strict';
import { Fleet } from '../lib/fleet.js';
import { Simulator } from '../lib/simulator.js';
import { distanceKm } from '../lib/geo.js';

const T0 = 1_700_000_000_000;
const truck = { id: 'A', plate: 'A', tankL: 800 };
const route = { from: 'X', to: 'Y', points: [[30, -97], [33, -97]] };

test('with one-second steps a truck covers the distance its speed implies', () => {
  const sim = new Simulator([truck], [route], { start: T0 });
  let prev = null, driven = 0, expected = 0;
  for (let i = 0; i < 120; i++) sim.step((m) => {
    if (prev) { driven += distanceKm([prev.lat, prev.lon], [m.lat, m.lon]); expected += m.speed / 3600; }
    prev = m;
  }, 1000);
  assert.ok(expected > 1);
  assert.ok(Math.abs(driven - expected) < 0.05, `${driven} vs ${expected}`);
});
test('a simulated theft raises an alert within 30 real seconds', () => {
  const sim = new Simulator([truck], [route], { start: T0 });
  const fleet = new Fleet([truck], { now: () => sim.time });
  const run = (n) => { for (let i = 0; i < n; i++) sim.step((m) => fleet.ingest(m), 1000); };
  run(60); sim.steal('A'); run(30);
  assert.deepEqual(fleet.alerts.map((a) => a.type), ['drain']);
});
