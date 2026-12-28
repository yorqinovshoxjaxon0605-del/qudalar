// Keeps the latest state of every truck and raises alerts.
// It does not care whether readings come from the simulator or a real tracker.
import { distanceKm, inZone } from './geo.js';
import { emptyState } from './store.js';
import { HARSH, MOVING, count, score, summarize } from './report.js';

const MIN = 60_000;
export const RULES = {
  historyMs: 7 * 24 * 60 * MIN,
  historyStepMs: 2 * MIN,
  offlineMs: 15 * MIN,
  lowClearPct: 10,      // a new low fuel warning needs the level to rise this far above the limit first
  serviceSoonKm: 1000,  // remind this long before a service is due
  windowMs: 10 * MIN,   // fuel is compared with the last 10 minutes
  settleMs: 4 * MIN,    // a drop or refuel is over once the level is steady this long
  drainL: 15,           // litres lost beyond normal driving
  refuelL: 25,
  maxLPerKm: 0.6,       // generous upper limit for normal consumption
};

const alertKind = (type) => (type === 'enter' || type === 'leave' ? 'zone' : type);
const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

export class Fleet {
  constructor(trucks, { now = Date.now, state = emptyState(), drivers = [] } = {}) {
    this.now = now;
    this.state = state; // zones, services and settings, see store.js
    this.drivers = new Map(drivers.map((d) => [d.id, d]));
    this.alerts = [];
    this.seq = 0;
    this.trucks = new Map(trucks.map((t) => [t.id, {
      info: t, last: null, history: [], window: [], event: null, low: false, offline: false,
      events: [], peak: 0, speeding: null, stopSince: null, stopTold: false, zones: new Map(), told: new Set(),
      driverId: t.id in state.assigned ? state.assigned[t.id] : t.driverId ?? null, shift: null, shiftBase: null, shiftEvents: [],
      baseKm: state.odometer[t.id] ?? t.odometerKm ?? 0,
    }]));
    // After a restart, carry on with the shifts that were still open.
    for (const s of state.shifts) {
      const t = this.trucks.get(s.truckId);
      s.id ??= `${s.truckId}-${s.from}`;
      if (s.to === null && t) { t.shift = s; t.shiftBase = { ...s }; }
    }
  }

  // Returns an error message, or null when the reading was accepted.
  ingest(m) {
    const t = this.trucks.get(m?.truckId);
    if (!t) return 'unknown truckId';
    if (!num(m.lat, -90, 90) || !num(m.lon, -180, 180)) return 'lat and lon must be valid coordinates';
    if (!num(m.fuelL, 0, t.info.tankL * 1.05)) return `fuelL must be between 0 and ${t.info.tankL}`;
    if (!num(m.speed ?? 0, 0, 250)) return 'speed must be km/h between 0 and 250';
    if (!num(m.heading ?? 0, 0, 360)) return 'heading must be degrees between 0 and 360';
    if (m.event != null && !HARSH.includes(m.event)) return 'event must be brake, accel or turn';
    if (m.defPct != null && !num(m.defPct, 0, 100)) return 'defPct must be between 0 and 100';
    if (m.driverId != null && !this.drivers.has(m.driverId)) return 'unknown driverId';
    const now = this.now();
    const ts = m.ts ?? now;
    if (!num(ts, 0, now + 5 * MIN)) return 'ts must be a time in milliseconds, not in the future';
    if (t.last && ts <= t.last.ts) return 'reading is older than the latest one';

    const p = {
      ts, lat: m.lat, lon: m.lon, speed: m.speed ?? 0,
      heading: m.heading ?? t.last?.heading ?? 0,
      fuelL: Math.min(m.fuelL, t.info.tankL),
      defPct: m.defPct ?? null,
      km: (t.last?.km ?? 0) + (t.last ? distanceKm([t.last.lat, t.last.lon], [m.lat, m.lon]) : 0),
    };
    t.last = p;
    if (m.route) t.route = m.route;
    if (m.driverId !== undefined) this.setDriver(t.info.id, m.driverId);
    if (t.driverId && !t.shift) this.#take(t);
    t.offline = now - ts > RULES.offlineMs;

    // One point every two minutes, plus one whenever the truck starts or stops so trips are exact.
    const h = t.history;
    t.peak = Math.max(t.peak, p.speed);
    if (!h.length || ts - h.at(-1).ts >= RULES.historyStepMs || h.at(-1).speed > MOVING !== p.speed > MOVING) {
      p.peak = t.peak; t.peak = 0;
      h.push(p);
    }
    while (h.length && h[0].ts < ts - RULES.historyMs) h.shift();
    while (t.events.length && t.events[0].ts < ts - RULES.historyMs) t.events.shift();

    this.#checkFuel(t, p);
    this.#checkDriving(t, p, m.event);
    this.#checkZones(t, p);
    this.#checkService(t, p);
    return null;
  }

  #checkDriving(t, p, harsh) {
    const { speedLimit, stopMinutes } = this.state.settings;
    if (harsh) this.#alert(t, harsh, p, { speed: p.speed });
    if (t.speeding) {
      t.speeding.speed = Math.max(t.speeding.speed, p.speed);
      if (p.speed < speedLimit - 5) t.speeding = null;
    } else if (p.speed > speedLimit) t.speeding = this.#alert(t, 'speeding', p, { speed: p.speed, limit: speedLimit });

    if (p.speed > MOVING) { t.stopSince = null; t.stopTold = false; return; }
    t.stopSince ??= p.ts;
    if (!t.stopTold && p.ts - t.stopSince >= stopMinutes * MIN) { t.stopTold = true; this.#alert(t, 'stop', p, { minutes: stopMinutes }); }
  }

  #checkZones(t, p) {
    for (const z of this.state.zones) {
      const is = inZone(z, p.lat, p.lon), was = t.zones.get(z.id);
      t.zones.set(z.id, is);
      if (was !== undefined && was !== is) this.#alert(t, is ? 'enter' : 'leave', p, { zone: z.name });
    }
  }

  #checkService(t, p) {
    for (const s of this.state.services) {
      const key = `${s.id}:${s.doneKm}`;
      if (s.truckId !== t.info.id || t.told.has(key) || this.leftKm(s) > RULES.serviceSoonKm) continue;
      t.told.add(key);
      this.#alert(t, 'service', p, { service: s.name });
    }
  }

  // Records that a driver took a truck, or (with null) that the truck was dropped off.
  setDriver(truckId, driverId) {
    const t = this.trucks.get(truckId);
    if (t.driverId === driverId) return;
    if (driverId) for (const o of this.trucks.values()) if (o.driverId === driverId) this.setDriver(o.info.id, null); // nobody drives two trucks at once
    if (t.shift) {
      this.#sync(t);
      t.shift.to = t.last?.ts ?? t.shift.seen;
      t.shift = null;
    }
    t.driverId = this.state.assigned[truckId] = driverId;
    if (driverId && t.last) this.#take(t);
  }

  #take(t) {
    const p = t.last, km = this.odometer(t.info.id), at = [p.lat, p.lon];
    // Without a DEF sensor, the level the last driver left is the level this one starts with.
    const def = p.defPct ?? this.state.shifts.findLast((s) => s.truckId === t.info.id)?.check?.def.to ?? null;
    t.shift = { id: `${t.info.id}-${p.ts}`, defFrom: def, defTo: p.defPct, check: null, truckId: t.info.id, driverId: t.driverId, from: p.ts, fuelFrom: p.fuelL, kmFrom: km, atFrom: at,
      to: null, seen: p.ts, fuelTo: p.fuelL, kmTo: km, atTo: at, refuelL: 0, drainL: 0, speeding: 0, harsh: 0 };
    t.shiftBase = { ...t.shift };
    t.shiftEvents = [];
    this.state.shifts.push(t.shift);
    if (this.state.shifts.length > 5000) this.state.shifts.shift();
  }

  // Brings an open shift up to date with the latest reading.
  #sync(t) {
    const s = t.shift, p = t.last, b = t.shiftBase;
    if (!s || !p) return;
    const litres = (type) => t.shiftEvents.reduce((a, e) => a + (e.type === type ? e.litres : 0), 0), n = count(t.shiftEvents);
    Object.assign(s, { seen: p.ts, fuelTo: p.fuelL, defTo: p.defPct ?? null, kmTo: this.odometer(t.info.id), atTo: [p.lat, p.lon],
      refuelL: b.refuelL + litres('refuel'), drainL: b.drainL + litres('drain'), speeding: b.speeding + n.speeding, harsh: b.harsh + n.harsh });
  }
  syncShifts() { for (const t of this.trucks.values()) this.#sync(t); }

  // What is needed to carry on after a restart; restore() puts it back.
  dump() {
    this.syncShifts();
    const { state } = this;
    state.last = {}; state.flags = {};
    for (const [id, t] of this.trucks) {
      state.odometer[id] = this.odometer(id);
      state.last[id] = t.last;
      state.flags[id] = { low: t.low, offline: t.offline, stopSince: t.stopSince, stopTold: t.stopTold, route: t.route ?? null, peak: t.peak, zones: [...t.zones], told: [...t.told] };
    }
    return [...this.trucks].map(([id, t]) => ({ id, history: t.history, events: t.events }));
  }
  restore({ readings = [], events = [] } = {}) {
    const { last = {}, flags = {}, settings } = this.state;
    for (const { truckId, ...p } of readings) this.trucks.get(truckId)?.history.push(p);
    for (const e of events) this.trucks.get(e.truckId)?.events.push(e);
    this.seq = events.reduce((a, e) => Math.max(a, e.id), this.seq);
    this.alerts = events.filter((e) => settings.notify[alertKind(e.type)] && this.trucks.has(e.truckId)).sort((a, b) => b.id - a.id).slice(0, 200);
    for (const [id, t] of this.trucks) {
      const h = t.history.at(-1), l = last[id];
      t.last = !l || h?.ts >= l.ts ? h ?? l ?? null : l;
      if (!t.last) continue;
      t.baseKm = (this.state.odometer[id] ?? t.info.odometerKm ?? 0) - (l ?? t.last).km;
      t.window = [t.last];
      const { zones = [], told = [], route, ...rest } = flags[id] ?? {};
      Object.assign(t, rest, { zones: new Map(zones), told: new Set(told) }, route ? { route } : {});
    }
  }

  shift(id) { this.syncShifts(); return this.state.shifts.find((s) => s.id === id); }

  // Newest first. "next" tells how the following driver found the truck.
  shifts({ truckId, driverId } = {}) {
    this.syncShifts();
    const next = new Map(), out = [];
    for (const s of this.state.shifts.toReversed()) {
      if ((!truckId || s.truckId === truckId) && (!driverId || s.driverId === driverId)) {
        const n = next.get(s.truckId);
        out.push({ ...s, driver: this.drivers.get(s.driverId)?.name ?? s.driverId, usedL: Math.max(0, s.fuelFrom - s.fuelTo + s.refuelL - s.drainL),
          next: s.to !== null && n ? { driver: this.drivers.get(n.driverId)?.name ?? n.driverId, from: n.from, fuelL: n.fuelFrom } : null });
      }
      next.set(s.truckId, s);
    }
    return out;
  }

  #driverList() {
    this.syncShifts();
    const sums = new Map([...this.drivers.keys()].map((id) => [id, { km: 0, speeding: 0, harsh: 0, due: 0, unchecked: 0 }]));
    for (const s of this.state.shifts) {
      const x = sums.get(s.driverId);
      if (x) { x.km += s.kmTo - s.kmFrom; x.speeding += s.speeding; x.harsh += s.harsh; }
      if (x && s.check && !s.check.charged) x.due += s.check.total;
      if (x && s.to !== null && !s.check) x.unchecked++;
    }
    const truck = new Map([...this.trucks.values()].map((t) => [t.driverId, t.info.id]));
    return [...this.drivers.values()].map((d) => ({ ...d, truckId: truck.get(d.id) ?? null, km: sums.get(d.id).km,
      due: Math.round(sums.get(d.id).due * 100) / 100, unchecked: sums.get(d.id).unchecked, score: score(sums.get(d.id).km, sums.get(d.id)) }));
  }

  odometer(id) { const t = this.trucks.get(id); return t.baseKm + (t.last?.km ?? 0); }
  leftKm(s) { return s.doneKm + s.everyKm - this.odometer(s.truckId); }

  #checkFuel(t, p) {
    const { lowPct } = this.state.settings;
    const pct = (p.fuelL / t.info.tankL) * 100;
    if (!t.low && pct < lowPct) { t.low = true; this.#alert(t, 'low', p, { litres: p.fuelL }); }
    else if (t.low && pct > lowPct + RULES.lowClearPct) t.low = false;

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
    if (t.shift) t.shiftEvents.push(a);
    t.events.push(a); // reports see everything; the alert list only what is switched on
    if (this.state.settings.notify[alertKind(type)]) {
      this.alerts.unshift(a);
      this.alerts.length = Math.min(this.alerts.length, 200);
    }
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
      driverId: t.driverId, driver: this.drivers.get(t.driverId)?.name ?? 'No driver', phone: this.drivers.get(t.driverId)?.phone ?? '–',
      route: t.route ?? null,
      status: !t.last ? 'nodata' : t.offline ? 'offline' : t.last.speed > 3 ? 'moving' : 'stopped',
      low: t.low,
      last: t.last,
      odometer: this.odometer(t.info.id),
      score: t.history.length ? score(t.last.km - t.history[0].km, count(t.events)) : null,
      zones: this.state.zones.filter((z) => t.zones.get(z.id)).map((z) => z.id),
    }));
    return { now: this.now(), trucks, drivers: this.#driverList(), alerts: this.alerts.slice(0, 100),
      zones: this.state.zones, settings: this.state.settings,
      services: this.state.services.map((s) => ({ ...s, leftKm: this.leftKm(s) })) };
  }

  history(id, from = this.now() - 12 * 60 * MIN, to = Infinity) {
    const t = this.trucks.get(id);
    return t && [...t.history, ...(t.last && t.last !== t.history.at(-1) ? [t.last] : [])].filter((p) => p.ts >= from && p.ts <= to);
  }

  report(id, from, to) {
    const events = this.trucks.get(id).events.filter((e) => e.ts >= from && e.ts <= to);
    return { truckId: id, events, ...summarize(this.history(id, from, to), events) };
  }
}
