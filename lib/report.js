// Turns a truck's stored readings and events into trips, stops and totals.
const MIN = 60_000;
export const MOVING = 3;        // km/h; slower counts as standing still
const MIN_STOP = 5 * MIN;       // shorter stops (traffic lights, queues) stay part of the trip

export function segments(points) {
  const segs = [];
  for (let i = 0; i < points.length - 1; i++) {
    const moving = points[i].speed > MOVING, last = segs.at(-1);
    if (last?.moving === moving) last.b = i + 1; else segs.push({ moving, a: i, b: i + 1 });
  }
  const out = [];
  for (const s of segs) {
    const short = !s.moving && points[s.b].ts - points[s.a].ts < MIN_STOP;
    const moving = s.moving || (short && !!out.at(-1)?.moving);
    if (out.at(-1)?.moving === moving) out.at(-1).b = s.b; else out.push({ moving, a: s.a, b: s.b });
  }
  return out.map(({ moving, a, b }) => {
    const p = points[a], q = points[b], km = q.km - p.km;
    let max = 0;
    for (let i = a; i <= b; i++) max = Math.max(max, points[i].peak ?? points[i].speed);
    return {
      moving, from: p.ts, to: q.ts, start: [p.lat, p.lon], end: [q.lat, q.lon], km,
      ...(moving ? { maxSpeed: max, avgSpeed: km / ((q.ts - p.ts) / 3_600_000), fuelL: Math.max(0, p.fuelL - q.fuelL) } : {}),
    };
  });
}

// 10 is perfect. Speeding costs 2 points and harsh driving 1 point per 100 km.
export const HARSH = ['brake', 'accel', 'turn'];
export const count = (events) => ({ speeding: events.filter((e) => e.type === 'speeding').length, harsh: events.filter((e) => HARSH.includes(e.type)).length });
export function score(km, { speeding, harsh }) {
  if (km < 10) return null;
  return Math.max(0, 10 - ((speeding * 2 + harsh) / km) * 100);
}

export function summarize(points, events) {
  const segs = segments(points), trips = segs.filter((s) => s.moving), stops = segs.filter((s) => !s.moving);
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const litres = (type) => sum(events.filter((e) => e.type === type), (e) => e.litres);
  const km = points.length ? points.at(-1).km - points[0].km : 0;
  const refuelL = litres('refuel'), drainL = litres('drain');
  const fuelL = points.length ? Math.max(0, points[0].fuelL - points.at(-1).fuelL + refuelL - drainL) : 0;
  const driveMs = sum(trips, (t) => t.to - t.from);
  return {
    trips, stops,
    total: {
      km, driveMs, stopMs: sum(stops, (t) => t.to - t.from), trips: trips.length,
      avgSpeed: driveMs ? km / (driveMs / 3_600_000) : 0, maxSpeed: Math.max(0, ...trips.map((t) => t.maxSpeed)),
      fuelL, per100: km >= 10 ? (fuelL / km) * 100 : null, refuelL, drainL,
      ...count(events), score: score(km, count(events)),
    },
  };
}
