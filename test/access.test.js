import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'fleet-')), PORT = 4300 + (process.pid % 500), base = `http://127.0.0.1:${PORT}`;
const ADMIN = 'TEST-ADMIN-12345';
const srv = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env: { ...process.env, MODE: 'live', DEVICE_KEY: 'k', PRICE_URL: 'data:text/csv,date,GASDESW%0A2020-01-06,4.000', PORT, ADMIN_ID: ADMIN, GUEST_ID: 'TEST-GUEST-12345', STORE_FILE: join(dir, 's.json'), ACCESS_FILE: join(dir, 'a.json') } });
test.after(() => srv.kill());
await new Promise((ok, no) => { srv.stdout.once('data', ok); srv.once('exit', () => no(new Error('server stopped'))); });
const call = async (method, path, data, cookie) => {
  const r = await fetch(base + path, { method, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: data && JSON.stringify(data) });
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], raw: r.headers.get('set-cookie'), text: await r.text() };
};
const login = (id) => call('POST', '/api/login', { id });

test('nothing is visible without an ID', async () => {
  for (const p of ['/api/trucks', '/api/stream', '/api/report?truck=all', '/api/shifts', '/api/users', '/api/places', '/api/trucks/T01/history']) assert.equal((await call('GET', p)).status, 401, p);
  for (const p of ['/api/zones', '/api/settings', '/api/users', '/api/trucks/T01/driver']) assert.equal((await call('POST', p, {})).status, 401, p);
  assert.equal((await call('DELETE', '/api/zones/z1')).status, 401);
  assert.match((await call('GET', '/')).text, /Enter your ID/);
  assert.equal((await call('GET', '/healthz')).status, 200);
  assert.equal((await login('FT-WRONG-WRONG')).status, 401);
  assert.equal((await call('GET', '/api/trucks', null, `fleet=${'0'.repeat(64)}`)).status, 401);
});
test('managers add people, viewers only look, removed people are out at once', async () => {
  const m = await login(' test admin12345 '); // spaces, dashes and small letters do not matter
  assert.equal(m.status, 200); assert.match(m.raw, /HttpOnly; SameSite=Lax/);
  const u = JSON.parse((await call('POST', '/api/users', { name: 'Vi', role: 'viewer' }, m.cookie)).text);
  assert.match(u.key, /^FT-\w{5}-\w{5}$/);
  const v = await login(u.key);
  assert.equal((await call('GET', '/api/trucks', null, v.cookie)).status, 200);
  for (const [a, p] of [['POST', '/api/settings'], ['POST', '/api/users'], ['POST', `/api/users/${u.id}/renew`], ['DELETE', '/api/users/u1'], ['GET', '/api/users'], ['POST', '/api/trucks/T01/driver']]) assert.equal((await call(a, p, a === 'POST' ? {} : null, v.cookie)).status, 403, a + p);
  assert.ok(!(await call('GET', '/api/users', null, m.cookie)).text.includes('hash'));
  assert.ok(!(await readFile(join(dir, 'a.json'), 'utf8')).includes(u.key));
  const n = JSON.parse((await call('POST', `/api/users/${u.id}/renew`, {}, m.cookie)).text);
  assert.equal((await call('GET', '/api/trucks', null, v.cookie)).status, 401);
  assert.equal((await login(u.key)).status, 401);
  const v2 = await login(n.key); assert.equal(v2.status, 200);
  assert.equal((await call('DELETE', `/api/users/${u.id}`, null, m.cookie)).status, 200);
  assert.equal((await call('GET', '/api/trucks', null, v2.cookie)).status, 401);
  assert.equal((await call('DELETE', '/api/users/u1', null, m.cookie)).status, 400);
  await call('POST', '/api/logout', {}, m.cookie);
  assert.equal((await call('GET', '/api/trucks', null, m.cookie)).status, 401);
});
test('the guest ID from the settings can look but not change', async () => {
  const g = await login('TEST-GUEST-12345');
  assert.equal(g.status, 200); assert.equal(JSON.parse(g.text).role, 'viewer');
  assert.equal((await call('POST', '/api/settings', {}, g.cookie)).status, 403);
});
test('dropping a truck with diesel and DEF levels makes a charge that can be ticked off', async () => {
  const m = await login(ADMIN);
  const send = (x) => fetch(`${base}/api/telemetry`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': 'k' }, body: JSON.stringify({ truckId: 'T01', lat: 41, lon: -90, fuelL: 800, ...x }) });
  assert.equal((await send({})).status, 202);
  const get = async (p) => JSON.parse((await call('GET', p, null, m.cookie)).text), driver = async () => (await get('/api/trucks')).drivers.find((d) => d.id === 'D01');
  const [s] = await get('/api/shifts?truck=T01'), url = `/api/shifts/${s.id}`;
  assert.equal((await call('POST', `${url}/check`, { dieselPct: 50, defPct: 40 }, m.cookie)).status, 400); // DEF at pick-up unknown
  const levels = { dieselPct: 50, defPct: 40, defFromPct: 90 };
  assert.equal((await call('POST', `${url}/check`, { ...levels, preview: true }, m.cookie)).status, 200);
  assert.equal((await driver()).truckId, 'T01'); // a preview changes nothing
  const c = JSON.parse((await call('POST', `${url}/check`, levels, m.cookie)).text);
  assert.equal(c.diesel.amount, 422.68); assert.equal(c.def.amount, 52.9); assert.equal(c.total, 475.58); // 105.67 gal x $4, 11.89 gal x $4.45
  let d = await driver(); assert.equal(d.truckId, null); assert.equal(d.due, 475.58);
  assert.equal((await call('POST', `${url}/charged`, { charged: true }, (await login('TEST-GUEST-12345')).cookie)).status, 403);
  await call('POST', `${url}/charged`, { charged: true }, m.cookie);
  d = await driver(); assert.equal(d.due, 0); assert.equal(d.unchecked, 0);
  assert.equal((await call('POST', `${url}/check`, levels, m.cookie)).status, 409);
});
