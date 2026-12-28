import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { Db } from '../lib/db.js';
import { emptyState } from '../lib/store.js';

// The demo server with files, started and stopped like a real one.
const dir = await mkdtemp(join(tmpdir(), 'fleet-')), PORT = 4900 + (process.pid % 500), base = `http://127.0.0.1:${PORT}`;
let srv, cookie;
const up = async () => {
  srv = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env: { ...process.env, MODE: 'demo', DATABASE_URL: '', PRICE_URL: 'data:text/csv,date,GASDESW%0A2020-01-06,4.000', PORT, ADMIN_ID: 'TEST-ADMIN-12345', GUEST_ID: 'TEST-GUEST-12345', STORE_FILE: join(dir, 's.json'), ACCESS_FILE: join(dir, 'a.json') } });
  await new Promise((ok, no) => { srv.stdout.once('data', ok); srv.once('exit', () => no(new Error('server stopped'))); });
};
const down = () => new Promise((ok) => { srv.once('exit', ok); srv.kill('SIGTERM'); });
test.after(() => srv.kill());
const call = async (method, path, data, c = cookie) => {
  const r = await fetch(base + path, { method, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: data && JSON.stringify(data) });
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], body: await r.json() };
};
const login = async (id) => (await call('POST', '/api/login', { id })).cookie;
const G = 3.785412, truck = { plate: 'TX 100', model: 'Cascadia', tankL: 200 * G, defL: 20 * G, type: 'semi', color: '#1f4e9c' };

test('a real truck without GPS: add, hand over, charge, correct, remove; and it survives a restart', async () => {
  await up(); cookie = await login('TEST-ADMIN-12345');
  const guest = await login('TEST-GUEST-12345');
  for (const [m, p] of [['POST', '/api/trucks'], ['POST', '/api/drivers'], ['DELETE', '/api/trucks/T01'], ['POST', '/api/demo/clear']]) assert.equal((await call(m, p, m === 'POST' ? truck : null, guest)).status, 403, p);
  for (const bad of [{ plate: ' ' }, { tankL: 0 }, { tankL: '757' }, { defL: -1 }, { color: 'red' }, { type: 'bus' }]) assert.equal((await call('POST', '/api/trucks', { ...truck, ...bad })).status, 400, JSON.stringify(bad));
  const t = (await call('POST', '/api/trucks', truck)).body, d = (await call('POST', '/api/drivers', { name: 'Sam Lee', phone: '555-9' })).body, e = (await call('POST', '/api/drivers', { name: 'Kim Roe' })).body;
  assert.equal((await call('POST', '/api/trucks', { ...truck, plate: 'tx-100' })).status, 400); // the same number written differently
  assert.equal((await call('POST', '/api/drivers', { name: 'sam lee', phone: '5559' })).status, 400);
  const go = (x) => call('POST', `/api/trucks/${t.id}/driver`, x);
  assert.equal((await go({ driverId: d.id })).status, 400);
  assert.equal((await go({ driverId: d.id, dieselPct: 90, defPct: 80 })).status, 200);
  assert.equal((await call('DELETE', `/api/trucks/${t.id}`)).status, 409); assert.equal((await call('DELETE', `/api/drivers/${d.id}`)).status, 409);
  await down(); await up();
  let [s] = (await call('GET', `/api/shifts?truck=${t.id}`)).body;
  assert.equal(s.to, null); assert.equal(s.driver, 'Sam Lee'); assert.equal(s.measured, false);
  assert.equal((await call('POST', `/api/trucks/${t.id}`, { ...truck, tankL: 100 * G })).status, 200); // the size was wrong
  const c = (await call('POST', `/api/shifts/${s.id}/check`, { dieselPct: 40, defPct: 30 })).body;
  assert.equal(c.diesel.amount, 200); assert.equal(c.def.amount, 44.5); // 50 gal x $4, 10 gal x $4.45
  [s] = (await call('GET', `/api/shifts?truck=${t.id}`)).body;
  assert.ok(s.to >= s.from && s.measured); assert.ok(Math.abs(s.usedL - 50 * G) < 0.01);
  assert.equal((await call('DELETE', `/api/drivers/${d.id}`)).status, 409); // still owes
  await go({ driverId: e.id, dieselPct: 40, defPct: 30 }); await go({ driverId: null });
  await call('POST', `/api/shifts/${s.id}/charged`, { charged: true });
  assert.equal((await call('DELETE', `/api/drivers/${d.id}`)).status, 200); assert.equal((await call('DELETE', `/api/trucks/${t.id}`)).status, 200);
  const past = (await call('GET', `/api/shifts?driver=${d.id}`)).body, view = (await call('GET', '/api/trucks')).body;
  assert.equal(past[0].driver, 'Sam Lee'); assert.equal(past[0].check.total, 244.5);
  assert.ok(!view.trucks.some((x) => x.id === t.id)); assert.equal(view.gone.trucks[0].plate, 'TX 100');
  assert.ok(!JSON.stringify((await call('GET', '/api/trucks', null, guest)).body).includes('555-')); // phone numbers are for managers
});
test('removing the sample data keeps everything real, also after a restart', async () => {
  const t = (await call('POST', '/api/trucks', { ...truck, plate: 'TX 200', odometerKm: 5000 })).body, d = (await call('POST', '/api/drivers', { name: 'Ana' })).body;
  await call('POST', `/api/trucks/${t.id}/driver`, { driverId: d.id, dieselPct: 90, defPct: 80 });
  assert.equal((await call('DELETE', '/api/trucks/T03')).status, 200); // one sample truck by itself
  assert.equal((await call('POST', '/api/demo/clear', {})).status, 200);
  for (let i = 0; i < 2; i++) {
    const v = (await call('GET', '/api/trucks')).body;
    assert.deepEqual(v.trucks.map((x) => x.plate), ['TX 200']); assert.equal(v.trucks[0].driver, 'Ana'); assert.equal(v.trucks[0].odometer, 5000);
    assert.deepEqual(v.drivers.map((x) => x.name).sort(), ['Ana', 'Kim Roe']);
    assert.equal(v.demo, false); assert.equal(v.sample, false); assert.equal(v.services.length, 0); assert.equal(v.alerts.length, 0);
    const all = (await call('GET', '/api/shifts')).body; assert.ok(all.length >= 3 && all.every((s) => /^t\d/.test(s.truckId)));
    assert.equal((await call('GET', '/api/report?truck=all')).body.length, 1);
    await new Promise((ok) => setTimeout(ok, 1500)); // the clock keeps ticking with no simulated trucks
    if (!i) { await down(); await up(); }
  }
});
test('sample turns are also erased from the database', async () => {
  const pg = new PGlite(), db = new Db((q, p) => pg.query(q, p)); await db.init();
  const s = await db.fleetState('demo', emptyState, emptyState), turn = (id, truckId) => ({ id, truckId, driverId: 'D', from: 1 });
  s.state.shifts.push(turn('a', 'T1'), turn('b', 't2')); await s.save();
  await db.forgetTrucks('demo', ['T1']); s.state.shifts.shift(); await s.save();
  assert.deepEqual((await pg.query('select id from shifts')).rows, [{ id: 'b' }]);
});
