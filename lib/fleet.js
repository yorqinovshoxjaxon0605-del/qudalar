// Keeps the latest state of every truck and raises alerts.
// It does not care whether readings come from the simulator or a real tracker.
import { distanceKm } from './geo.js';

const MIN = 60_000;
export const RULES = {
  historyMs: 12 * 60 * MIN,
  historyStepMs: 2 * MIN,
  offlineMs: 15 * MIN,
  lowPct: 15,           // warn below this
  lowClearPct: 25,      // and allow a new warning only after rising above this
  windowMs: 10 * MIN,   // fuel is compared with the last 10 minutes
  settleMs: 4 * MIN,    // a drop or refuel is over once the level is steady this long
  drainL: 15,           // litres lost beyond normal driving
  refuelL: 25,
  maxLPerKm: 0.6,       // generous upper limit for normal consumption
};

const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

export class Fleet {
  constructor(trucks, { now = Date.now } = {}) {
    this.now = now;
    this.alerts = [];
    this.seq = 0;
    this.trucks = new Map(trucks.map((t) => [t.id, {
      info: t, last: null, history: [], window: [], event: null, low: false, offline: false,
    }]));
  }

  // Returns an error message, or null when the reading was accepted.
  ingest(m) {
    const t = this.trucks.get(m?.truckId);
    if (!t) return 'unknown truckId';
    if (!num(m.lat, -90, 90) || !num(m.lon, -180, 180)) return 'lat and lon must be valid coordinates';
    if (!num(m.fuelL, 0, t.info.tankL * 1.05)) return `fuelL must be between 0 and ${t.info.tankL}`;
    if (!num(m.speed ?? 0, 0, 250)) return 'speed must be km/h between 0 and 250';
    if (!num(m.heading ?? 0, 0, 360)) return 'heading must be degrees between 0 and 360';
    const now = this.now();
    const ts = m.ts ?? now;
    if (!num(ts, 0, now + 5 * MIN)) return 'ts must be a time in milliseconds, not in the future';
    if (t.last && ts <= t.last.ts) return 'reading is older than the latest one';

    const p = {
      ts, lat: m.lat, lon: m.lon, speed: m.speed ?? 0,
      heading: m.heading ?? t.last?.heading ?? 0,
      fuelL: Math.min(m.fuelL, t.info.tankL),
      km: (t.last?.km ?? 0) + (t.last ? distanceKm([t.last.lat, t.last.lon], [m.lat, m.lon]) : 0),
    };
    t.last = p;
    if (m.route) t.route = m.route;
    t.offline = now - ts > RULES.offlineMs;

    const h = t.history;
    if (!h.length || ts - h.at(-1).ts >= RULES.historyStepMs) h.push(p);
    while (h.length && h[0].ts < ts - RULES.historyMs) h.shift();

    this.#checkFuel(t, p);
    return null;
  }

  #checkFuel(t, p) {
    const pct = (p.fuelL / t.info.tankL) * 100;
    if (!t.low && pct < RULES.lowPct) { t.low = true; this.#alert(t, 'low', p, { litres: p.fuelL }); }
    else if (t.low && pct > RULES.lowClearPct) t.low = false;

    const w = t.window;
    w.push(p);
    while (w.length > 1 && w[0].ts < p.ts - RULES.windowMs) w.shift();

    if (t.event) {
      const e = t.event;
      const change = e.type === 'drain' ? e.from - p.fuelL : p.fuelL - e.from;
      if (change > e.alert.litres + 1.5) { e.alert.litres = change; e.steadySince = p.ts; }
      if (p.ts - e.steadySince >= RULES.settleMs) { t.event = null; t.window = [p]; }
      return;
    }
    let hi = null, lo = null;
    for (const q of w) {
      const lost = q.fuelL - p.fuelL - (p.km - q.km) * RULES.maxLPerKm;
      if (!hi || lost > hi.lost) hi = { lost, q };
      if (!lo || q.fuelL < lo.fuelL) lo = q;
    }
    if (hi.lost > RULES.drainL) this.#open(t, 'drain', hi.q.fuelL, p);
    else if (p.fuelL - lo.fuelL > RULES.refuelL) this.#open(t, 'refuel', lo.fuelL, p);
  }

  #open(t, type, from, p) {
    const alert = this.#alert(t, type, p, { litres: Math.abs(from - p.fuelL) });
    t.event = { type, from, alert, steadySince: p.ts };
  }

  #alert(t, type, p, extra) {
    const a = { id: ++this.seq, truckId: t.info.id, type, ts: p.ts, lat: p.lat, lon: p.lon, ...extra };
    this.alerts.unshift(a);
    this.alerts.length = Math.min(this.alerts.length, 100);
    return a;
  }

  checkOffline() {
    const now = this.now();
    for (const t of this.trucks.values()) {
      if (!t.last || t.offline || now - t.last.ts <= RULES.offlineMs) continue;
      t.offline = true;
      this.#alert(t, 'offline', { ...t.last, ts: now }, {});
    }
  }

  snapshot() {
    const trucks = [...this.trucks.values()].map((t) => ({
      ...t.info,
      route: t.route ?? null,
      status: !t.last ? 'nodata' : t.offline ? 'offline' : t.last.speed > 3 ? 'moving' : 'stopped',
      low: t.low,
      last: t.last,
    }));
    return { now: this.now(), trucks, alerts: this.alerts.slice(0, 40) };
  }

  history(id) {
    const t = this.trucks.get(id);
    return t && [...t.history, ...(t.last && t.last !== t.history.at(-1) ? [t.last] : [])];
  }
}
