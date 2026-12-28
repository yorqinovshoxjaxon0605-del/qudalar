import test from 'node:test';
import assert from 'node:assert/strict';
import { Fleet } from '../lib/fleet.js';
import { Simulator } from '../lib/simulator.js';
import { emptyState } from '../lib/store.js';

const T0 = 1_700_000_000_000;
const drivers = [{ id: 'D1', name: 'Ann' }, { id: 'D2', name: 'Bob' }, { id: 'D3', name: 'Cy' }];
const trucks = [{ id: 'A', tankL: 400, driverId: 'D1', odometerKm: 1000 }, { id: 'B', tankL: 400, driverId: 'D2' }];
function rig(state = emptyState(), start = 300, t0 = T0) {
  let now = t0, lat = 41, fuel = start;
  const fleet = new Fleet(trucks, { now: () => now, state, drivers });
  const go = (steps, km = 0, litres = 0, extra = {}) => {
    for (let i = 0; i < steps; i++) { now += 30_000; lat += km / 111.195; fuel += litres; assert.equal(fleet.ingest({ truckId: 'A', lat, lon: 69, speed: km * 120, fuelL: fuel, ts: now, ...(i ? {} : extra) }), null); }
  };
  return { fleet, state, go };
}

test('a handover records fuel at pick-up and drop-off, and what the next driver found', () => {
  const { fleet, go } = rig();
  go(60, 0.6, -0.2);                        // Ann drives 36 km
  go(1, 0, 0, { driverId: null });          // and drops the truck
  go(20, 0, -3);                            // 60 L disappear while it waits
  go(30, 0.6, -0.2, { driverId: 'D3' });    // Cy takes it
  const [cy, ann] = fleet.shifts({ truckId: 'A' });
  assert.equal(ann.driver, 'Ann'); assert.equal(cy.driver, 'Cy'); assert.equal(cy.to, null);
  assert.ok(Math.abs(ann.fuelFrom - ann.fuelTo - 11.8) < 0.01, `${ann.fuelFrom - ann.fuelTo}`);
  assert.ok(Math.abs(ann.kmTo - ann.kmFrom - 35.4) < 0.1);
  assert.equal(ann.next.driver, 'Cy');
  assert.ok(Math.abs(ann.fuelTo - ann.next.fuelL - 60.2) < 0.01);
  assert.equal(ann.drainL, 0); // not blamed on Ann
});
test('refuelling is separated from fuel used', () => {
  const { fleet, go } = rig(); go(60, 0.6, -0.2); go(5, 0, 20); go(20);
  const [s] = fleet.shifts({ driverId: 'D1' });
  assert.ok(Math.abs(s.refuelL - 100) < 3); assert.ok(Math.abs(s.usedL - 11.8) < 3, `${s.usedL}`);
});
test('a driver taking another truck drops the first one', () => {
  const { fleet, go } = rig(); go(5); fleet.setDriver('A', 'D2');
  assert.equal(fleet.snapshot().trucks[1].driver, 'No driver');
  assert.equal(fleet.snapshot().drivers.find((d) => d.id === 'D1').truckId, null);
  assert.equal(fleet.ingest({ truckId: 'A', lat: 1, lon: 1, fuelL: 1, driverId: 'nope' }), 'unknown driverId');
});
test('an open shift continues after a restart', () => {
  const a = rig(); a.go(60, 0.6, -0.2); a.go(5, 0, 20); a.go(20); a.fleet.syncShifts();
  const state = JSON.parse(JSON.stringify(a.state)); state.odometer.A = a.fleet.odometer('A');
  const b = rig(state, 388, T0 + 10 * 3_600_000); b.go(10, 0.6, -0.2);
  const list = b.fleet.shifts({ truckId: 'A' });
  assert.equal(list.length, 1); assert.equal(list[0].from, T0 + 30_000); assert.ok(list[0].refuelL > 95);
});
test('the demo changes drivers and never puts one in two trucks', () => {
  const route = { from: 'X', to: 'Y', points: [[30, -97], [31, -97]] };
  const sim = new Simulator(trucks, [route], { start: T0, drivers });
  const fleet = new Fleet(trucks, { now: () => sim.time, drivers });
  for (let i = 0; i < 5760; i++) {
    sim.step((m) => assert.equal(fleet.ingest(m), null));
    const [x, y] = fleet.snapshot().trucks; assert.ok(!x.driverId || x.driverId !== y.driverId);
  }
  assert.ok(new Set(fleet.shifts({ truckId: 'A' }).map((s) => s.driverId)).size > 1);
});
