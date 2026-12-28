// Pretends to be the trackers on the trucks: drives real roads, burns diesel,
// refuels, and now and then has fuel stolen or loses signal.
import { distanceKm, bearing } from './geo.js';

const MIN = 60_000;
const STEP = 30_000; // one reading every 30 simulated seconds

function seeded(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Simulator {
  constructor(trucks, routes, { start, seed = 7 }) {
    this.time = start;
    this.rand = seeded(seed);
    this.sims = trucks.map((info, i) => {
      const r = routes[i % routes.length];
      const cum = [0];
      for (let k = 1; k < r.points.length; k++) cum.push(cum[k - 1] + distanceKm(r.points[k - 1], r.points[k]));
      return {
        info, r, cum, len: cum.at(-1), dir: 1,
        km: this.between(0.05, 0.9) * cum.at(-1),
        fuel: info.tankL * this.between(0.35, 0.95),
        speed: 0, target: 75, state: 'drive', until: 0, drain: 0, silentUntil: 0,
        burn: this.between(0.29, 0.37), refuelAt: this.between(0.1, 0.24),
      };
    });
  }

  between(a, b) { return a + this.rand() * (b - a); }

  // For the demo: park this truck and siphon some fuel.
  steal(id, litres = 90) {
    const s = this.sims.find((x) => x.info.id === id);
    Object.assign(s, { state: 'rest', speed: 0, until: this.time + 40 * MIN, silentUntil: 0, drain: Math.min(litres, s.fuel * 0.6) });
  }

  // Moves everything forward one step and hands each reading to send().
  step(send) {
    this.time += STEP;
    for (const s of this.sims) {
      this.#move(s);
      if (this.time < s.silentUntil) continue;
      send(this.#reading(s));
    }
  }

  #move(s) {
    const { rand } = this;
    if (s.state === 'drive') {
      if (rand() < 0.08) s.target = this.between(48, 88);
      s.speed += (s.target - s.speed) * 0.3;
      const d = (s.speed * STEP) / 3_600_000;
      s.km += d * s.dir;
      s.fuel = Math.max(0, s.fuel - d * s.burn);
      if (s.km <= 0 || s.km >= s.len) {
        s.km = Math.min(s.len, Math.max(0, s.km));
        s.dir *= -1;
        this.#stop(s, 'load', this.between(30, 80));
      } else if (s.fuel < s.info.tankL * s.refuelAt) {
        this.#stop(s, 'refuel', 60);
      } else if (rand() < 0.003) {
        this.#stop(s, 'rest', this.between(15, 45));
      }
      if (rand() < 0.0006) s.silentUntil = this.time + this.between(20, 50) * MIN;
      return;
    }
    if (s.state === 'refuel') {
      s.fuel += 20;
      if (s.fuel >= s.info.tankL * 0.95) { s.fuel = s.info.tankL * 0.95; this.#stop(s, 'rest', 10); }
      return;
    }
    if (s.drain > 0) {
      const l = Math.min(s.drain, 6, s.fuel);
      s.fuel -= l;
      s.drain = l ? s.drain - l : 0;
    }
    if (this.time >= s.until) s.state = 'drive';
  }

  #stop(s, state, minutes) {
    s.state = state;
    s.speed = 0;
    s.until = this.time + minutes * MIN;
    if (state === 'rest' && minutes > 14 && this.rand() < 0.08) s.drain = Math.min(this.between(40, 110), s.fuel * 0.6);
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
      route: s.dir > 0 ? { from: r.from, to: r.to } : { from: r.to, to: r.from },
    };
  }
}
