// Pretends to be the trackers on the trucks: drives real roads, burns diesel,
// refuels, and now and then has fuel stolen or loses signal.
import { distanceKm, bearing } from './geo.js';

const MIN = 60_000;
export const STEP = 30_000; // longest step; the rates below are per 30 seconds and scaled to shorter ones

function seeded(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Simulator {
  constructor(trucks, routes, { start, seed = 7, drivers = [] }) {
    this.drivers = drivers.map((d) => d.id);
    this.busy = () => false; // says whether a driver is in a truck that is not simulated
    this.time = start;
    this.rand = seeded(seed);
    this.sims = trucks.map((info, i) => {
      const r = routes[((info.demo ?? i + 1) - 1) % routes.length]; // the same road after other trucks are removed
      const cum = [0];
      for (let k = 1; k < r.points.length; k++) cum.push(cum[k - 1] + distanceKm(r.points[k - 1], r.points[k]));
      return {
        info, r, cum, len: cum.at(-1), dir: 1,
        km: this.between(0.05, 0.9) * cum.at(-1),
        fuel: info.tankL * this.between(0.35, 0.95), def: 60 + i * 4,
        speed: 0, target: 75, state: 'drive', until: 0, drain: 0, drainRate: 6, silentUntil: 0,
        burn: this.between(0.29, 0.37), refuelAt: this.between(0.1, 0.24),
        driver: info.driverId ?? null, told: true,
      };
    });
  }

  // Some drivers are calmer than others.
  haste(s) { return [0.4, 1, 0.2, 2.6, 0.7, 1.4, 0.3, 4, 0.9, 0.5, 0.6, 1.8, 0.3, 0.8, 3, 0.5][Math.max(0, this.drivers.indexOf(s.driver)) % 16]; }

  // Someone changed the driver in the page. A dropped truck waits half an hour for the next driver.
  assign(id, driver) {
    for (const s of this.sims) {
      const mine = s.info.id === id;
      if (!mine && (!driver || s.driver !== driver)) continue;
      s.driver = mine ? driver : null; s.told = true;
      if (!s.driver) this.#stop(s, 'load', 30);
    }
  }
  #nextDriver(s) {
    const free = this.drivers.filter((d) => !this.sims.some((x) => x.driver === d) && !this.busy(d));
    if (free.length) { s.driver = free[Math.floor(this.rand() * free.length)]; s.told = false; }
  }

  remove(truckId) { this.sims = this.sims.filter((s) => s.info.id !== truckId); }
  removeDriver(id) { this.drivers = this.drivers.filter((d) => d !== id); }

  dump() { return { time: this.time, sims: this.sims.map(({ info, r, cum, len, ...s }) => ({ id: info.id, ...s })) }; }
  // Carries on from a dump, but never from longer ago than the week that is kept.
  load({ time, sims }, now) {
    this.time = Math.max(time, now - 7 * 24 * 60 * MIN);
    this.rand = seeded(time % 2 ** 31);
    for (const { id, ...saved } of sims) {
      const s = this.sims.find((x) => x.info.id === id);
      if (s) { Object.assign(s, saved); s.km = Math.min(s.km, s.len); }
    }
  }

  between(a, b) { return a + this.rand() * (b - a); }

  // For the demo: park this truck and siphon some fuel.
  steal(id, litres = 90) {
    const s = this.sims.find((x) => x.info.id === id);
    Object.assign(s, { state: 'rest', speed: 0, until: this.time + 40 * MIN, silentUntil: 0, drain: Math.min(litres, s.fuel * 0.6), drainRate: 30 });
  }

  // Moves everything forward one step and hands each reading to send().
  step(send, ms = STEP) {
    this.time += ms;
    for (const s of this.sims) {
      this.#move(s, ms);
      const m = this.#reading(s);
      s.harsh = null;
      if (this.time < s.silentUntil) continue;
      if (!s.told) { m.driverId = s.driver; s.told = true; }
      send(m);
    }
  }

  #move(s, ms) {
    const { rand } = this;
    const k = ms / STEP;
    if (s.state === 'drive') {
      if (rand() < 0.08 * k) s.target = rand() < 0.012 * this.haste(s) ? this.between(96, 112) : this.between(48, 88);
      if (rand() < 0.004 * this.haste(s) * k) s.harsh = ['brake', 'accel', 'turn'][Math.floor(rand() * 3)];
      s.speed += (s.target - s.speed) * (1 - 0.7 ** k);
      const d = (s.speed * ms) / 3_600_000;
      s.km += d * s.dir;
      s.fuel = Math.max(0, s.fuel - d * s.burn);
      if (s.info.defL) s.def = Math.max(0, s.def - ((d * s.burn * 0.03) / s.info.defL) * 100); // about 3 L of DEF per 100 L of diesel
      if (s.km <= 0 || s.km >= s.len) {
        s.km = Math.min(s.len, Math.max(0, s.km));
        s.dir *= -1;
        this.#stop(s, 'load', this.between(30, 80));
        if (this.drivers.length && rand() < 0.5) { // hand the truck over here; now and then fuel goes missing while it waits
          s.driver = null; s.told = false;
          if (rand() < 0.15) s.drain = Math.min(this.between(30, 80), s.fuel * 0.4);
        }
      } else if (s.fuel < s.info.tankL * s.refuelAt) {
        this.#stop(s, 'refuel', 60);
      } else if (rand() < 0.003 * k) {
        this.#stop(s, 'rest', this.between(15, 45));
      }
      if (rand() < 0.0006 * k) s.silentUntil = this.time + this.between(20, 50) * MIN;
      return;
    }
    if (s.state === 'refuel') {
      s.fuel += 20 * k;
      if (s.fuel >= s.info.tankL * 0.95) { s.fuel = s.info.tankL * 0.95; if (s.def < 50) s.def = 98; this.#stop(s, 'rest', 10); }
      return;
    }
    if (s.drain > 0) {
      const l = Math.min(s.drain, s.drainRate * k, s.fuel);
      s.fuel -= l;
      s.drain = l ? s.drain - l : 0;
    }
    if (this.time >= s.until) {
      s.state = 'drive';
      if (!s.driver && this.drivers.length) this.#nextDriver(s);
    }
  }

  #stop(s, state, minutes) {
    s.state = state;
    s.speed = 0;
    s.until = this.time + minutes * MIN;
    if (state === 'rest' && minutes > 14 && this.rand() < 0.08) { s.drain = Math.min(this.between(40, 110), s.fuel * 0.6); s.drainRate = 6; }
  }

  #reading(s) {
    const { cum, r } = s;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s.km) i++;
    const [a, b] = [r.points[i - 1], r.points[i]];
    const f = (s.km - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    const noise = (this.rand() - 0.5) * 1.2; // real sensors wobble as fuel sloshes
    return {
      truckId: s.info.id, ts: this.time,
      lat: a[0] + (b[0] - a[0]) * f, lon: a[1] + (b[1] - a[1]) * f,
      speed: Math.round(s.speed),
      heading: s.dir > 0 ? bearing(a, b) : bearing(b, a),
      fuelL: Math.min(s.info.tankL, Math.max(0, s.fuel + noise)),
      ...(s.info.defL ? { defPct: Math.round(s.def * 10) / 10 } : {}),
      event: s.harsh,
      route: s.dir > 0 ? { from: r.from, to: r.to } : { from: r.to, to: r.from },
    };
  }
}
