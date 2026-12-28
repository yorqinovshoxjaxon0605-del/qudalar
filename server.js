import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fleet } from './lib/fleet.js';
import { Simulator } from './lib/simulator.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT) || 4100;
const HOST = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1'); // only this computer, unless hosted on Render
const LIVE = process.env.MODE === 'live';     // live = real trackers, no simulated trucks
const KEY = process.env.DEVICE_KEY;           // secret the trackers must send in live mode
const SPEEDUP = 30;                           // demo minutes pass 30x faster than real ones

if (LIVE && !KEY) { console.error('Set DEVICE_KEY before starting in live mode.'); process.exit(1); }

const json = async (f) => JSON.parse(await readFile(join(root, 'data', f), 'utf8'));
const trucks = await json('trucks.json');
let sim = null;
const fleet = new Fleet(trucks, { now: () => (sim ? sim.time : Date.now()) });

const clients = new Set();
const frame = () => `data: ${JSON.stringify({ ...fleet.snapshot(), demo: !!sim, speedup: sim ? SPEEDUP : 1 })}\n\n`;
const broadcast = () => { const f = frame(); for (const c of clients) c.write(f); };

if (!LIVE) {
  const now = Date.now();
  sim = new Simulator(trucks, await json('routes.json'), { start: now - 12 * 3_600_000 });
  const tick = () => { sim.step((m) => fleet.ingest(m)); fleet.checkOffline(); };
  while (sim.time < now) tick(); // fill the last 12 hours so charts are not empty
  setInterval(() => { tick(); broadcast(); }, 30_000 / SPEEDUP);
} else {
  setInterval(() => { fleet.checkOffline(); broadcast(); }, 2000);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const reply = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 10_000) throw new Error('too large'); }
  return JSON.parse(s);
}

async function file(res, base, path) {
  const full = normalize(join(base, path));
  if (!full.startsWith(base + sep)) return reply(res, 404, { error: 'not found' });
  try {
    const data = await readFile(full);
    res.writeHead(200, { 'content-type': TYPES[extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch { reply(res, 404, { error: 'not found' }); }
}

http.createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return reply(res, 415, { error: 'send application/json' });
      if (path === '/api/telemetry') {
        if (!LIVE) return reply(res, 409, { error: 'running the demo; start with "npm run live" to accept real trackers' });
        if (req.headers['x-device-key'] !== KEY) return reply(res, 401, { error: 'wrong device key' });
        const error = fleet.ingest(await body(req).catch(() => null));
        return error ? reply(res, 400, { error }) : reply(res, 202, { ok: true });
      }
      if (path === '/api/demo/steal' && sim) {
        const { truckId } = await body(req).catch(() => ({}));
        if (!fleet.trucks.has(truckId)) return reply(res, 400, { error: 'unknown truckId' });
        sim.steal(truckId);
        return reply(res, 202, { ok: true });
      }
      return reply(res, 404, { error: 'not found' });
    }
    if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' });
    if (path === '/api/trucks') return reply(res, 200, fleet.snapshot());
    const h = path.match(/^\/api\/trucks\/([^/]+)\/history$/);
    if (h) { const list = fleet.history(h[1]); return list ? reply(res, 200, list) : reply(res, 404, { error: 'unknown truck' }); }
    if (path === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(frame());
      clients.add(res);
      return req.on('close', () => clients.delete(res));
    }
    if (path.startsWith('/leaflet/')) return file(res, join(root, 'node_modules/leaflet/dist'), path.slice(9));
    return file(res, join(root, 'public'), path === '/' ? 'index.html' : path);
  } catch (e) { console.error(e); if (!res.headersSent) reply(res, 400, { error: 'bad request' }); }
}).listen(PORT, HOST, () => console.log(`Fleet tracker (${LIVE ? 'live' : 'demo'}) on http://localhost:${PORT}`));
