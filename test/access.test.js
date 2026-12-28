import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'fleet-')), PORT = 4300 + (process.pid % 500), base = `http://127.0.0.1:${PORT}`;
const ADMIN = 'TEST-ADMIN-12345';
const srv = spawn(process.execPath, ['server.js'], { cwd: new URL('..', import.meta.url), env: { ...process.env, MODE: 'live', DEVICE_KEY: 'k', PORT, ADMIN_ID: ADMIN, GUEST_ID: 'TEST-GUEST-12345', STORE_FILE: join(dir, 's.json'), ACCESS_FILE: join(dir, 'a.json') } });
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
