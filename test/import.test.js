import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, emptyState, mergeDrivers, mergeTrucks } from '../lib/store.js';
import { Fleet } from '../lib/fleet.js';
import { quote } from '../lib/charge.js';

const vin = (n) => `1TESTTEST0000000${n}`, row = (plate, n, tankL = 500, more = {}) => ({ plate, vin: vin(n), model: 'Model', company: 'A', year: 2026, tankL, defL: null, ...more });
const load = (m) => m.add.map((x, i) => ({ id: `t${i}`, ...x }));

test('a list is added once and is the same the second time', () => {
  const list = [row('9', 1), row('01', 2, null)], m = mergeTrucks(list, []), trucks = load(m);
  assert.equal(m.add.length, 2); assert.equal(trucks[1].tankL, null);
  const again = mergeTrucks(list, trucks);
  assert.deepEqual([again.add.length, again.change.length, again.same], [0, 0, 2]);
});
test('a truck is recognised by its VIN and an empty size does not wipe out a known one', () => {
  const trucks = load(mergeTrucks([row('9', 1), row('10', 2)], []));
  const m = mergeTrucks([row('9', 1, null), row('12', 2, 600)], trucks);
  assert.equal(m.add.length, 0); assert.deepEqual(m.change.map((x) => x.diff), [['plate', 'tankL']]); assert.equal(trucks[1].plate, '10');
});
test('two trucks can swap numbers, but clashes and repeats are refused', () => {
  const trucks = load(mergeTrucks([row('9', 1), row('10', 2)], []));
  assert.equal(mergeTrucks([row('10', 1), row('9', 2)], trucks).change.length, 2);
  assert.match(mergeTrucks([row('10', 1)], trucks), /Two trucks/);
  assert.match(mergeTrucks([row('5', 3), row('6', 3)], []), /twice/);
  assert.match(mergeTrucks([row('5', 3, 500, { vin: 'SHORT' })], []), /VIN/);
  assert.equal(typeof mergeTrucks([], []), 'string'); assert.equal(typeof mergeTrucks([null], []), 'string');
});
test('trucks that are not in the list are reported and stay', () => {
  const trucks = load(mergeTrucks([row('9', 1), row('10', 2)], []));
  assert.deepEqual(mergeTrucks([row('9', 1)], trucks).missing, ['10']);
});
test('nothing is charged from an unknown tank size', () => {
  const price = { usd: 5, date: '2026-12-28' }, levels = { dieselPct: 50, defPct: 50 };
  assert.match(quote({ fuelFrom: 1, defFrom: 90 }, { tankL: null, defL: null }, levels, price, DEFAULTS), /tank size/);
  const q = quote({ fuelFrom: 378.5412, defFrom: 90 }, { tankL: 378.5412, defL: null }, levels, price, DEFAULTS);
  assert.equal(q.total, 250); assert.equal(q.def.unknown, true);
});
test('without a sensor the newest typed level is shown', () => {
  const state = emptyState(), fleet = new Fleet([{ id: 'A', plate: '9', tankL: 400, defL: null }], { state, drivers: [{ id: 'D', name: 'Ann' }] }), see = () => fleet.snapshot().trucks[0];
  assert.equal(see().level, null); assert.match(fleet.ingest({ truckId: 'A', lat: 1, lon: 1, fuelL: 1 }) ?? 'ok', /ok/);
  const f2 = new Fleet([{ id: 'A', plate: '9', tankL: 400, defL: null }], { state: emptyState(), drivers: [{ id: 'D', name: 'Ann' }] });
  f2.setDriver('A', 'D', { dieselPct: 10, defPct: 50 });
  assert.equal(f2.snapshot().trucks[0].level.l, 40); assert.equal(f2.snapshot().trucks[0].low, true);
});
test('drivers are added once, get a new phone, and namesakes stay apart', () => {
  const put = (m, old = []) => [...old, ...m.add.map((d, i) => ({ id: `d${old.length + i}`, ...d }))];
  const list = [{ name: 'Ann Lee', phone: '555-0101' }, { name: 'Bob Ray', phone: '' }, { name: 'bob  ray', phone: '' }], m = mergeDrivers(list, []), have = put(m);
  assert.deepEqual([m.add.length, m.same], [2, 1]);
  assert.deepEqual([mergeDrivers(list, have).add.length, mergeDrivers(list, have).change.length], [0, 0]);
  assert.equal(mergeDrivers([{ name: 'ANN LEE', phone: '5550199' }], have).change[0].clean.phone, '5550199');
  assert.equal(mergeDrivers([{ name: 'Ann Lee', phone: '' }], have).same, 1);
  const two = mergeDrivers([{ name: 'Sam Fox', phone: '5550001' }, { name: 'Sam Fox', phone: '5550002' }], []);
  assert.equal(two.add.length, 2); assert.equal(mergeDrivers([{ name: 'Sam Fox', phone: '5550003' }], put(two)).add.length, 1);
  assert.match(mergeDrivers([{ name: '', phone: '5' }], []), /name/); assert.equal(typeof mergeDrivers([null], []), 'string');
});
