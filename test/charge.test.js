import test from 'node:test';
import assert from 'node:assert/strict';
import { quote } from '../lib/charge.js';
import { Prices, parsePrices } from '../lib/prices.js';
import { DEFAULTS } from '../lib/store.js';

const truck = { tankL: 378.5412, defL: 37.85412 }; // 100 and 10 gallons
const shift = { fuelFrom: 378.5412 * 0.8, defFrom: 90 }, price = { usd: 5, date: '2026-12-21' };
test('charge covers what is missing compared with pick-up', () => {
  const q = quote(shift, truck, { dieselPct: 50, defPct: 60 }, price, DEFAULTS);
  assert.equal(q.diesel.amount, 150); assert.equal(q.def.amount, 13.35); assert.equal(q.total, 163.35);
});
test('more fuel than at pick-up costs nothing and does not pay for missing DEF', () => {
  const q = quote(shift, truck, { dieselPct: 100, defPct: 80 }, price, DEFAULTS);
  assert.equal(q.diesel.amount, 0); assert.equal(q.total, 4.45);
});
test('the full-tank rule counts from 100 percent', () => {
  assert.equal(quote({ fuelFrom: 1, defFrom: null }, truck, { dieselPct: 50, defPct: 100 }, price, { ...DEFAULTS, chargeBasis: 'full' }).total, 250);
});
test('bad levels and a missing price are refused, a typed price works', () => {
  for (const x of [{}, { dieselPct: 101, defPct: 1 }, { dieselPct: '5', defPct: 1 }, { dieselPct: 5 }]) assert.equal(typeof quote(shift, truck, x, price, DEFAULTS), 'string');
  assert.match(quote(shift, truck, { dieselPct: 50, defPct: 90 }, null, DEFAULTS), /price/);
  assert.equal(quote(shift, truck, { dieselPct: 50, defPct: 90, dieselPrice: 4 }, null, DEFAULTS).total, 120);
});
test('the price of the week of the drop is used', () => {
  const p = new Prices(parsePrices('observation_date,GASDESW\n2026-12-07,5.286\n2026-12-14,5.015\n2026-12-21,.\n'));
  assert.equal(p.at(Date.parse('2026-12-10')).usd, 5.286); assert.equal(p.at(Date.parse('2026-12-28')).usd, 5.015); assert.equal(p.at(0), null);
});
