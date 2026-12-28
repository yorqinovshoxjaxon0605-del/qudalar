// What people set up in the page (zones, service plans, alert settings), kept in one small JSON file.
import { readFile, writeFile, rename } from 'node:fs/promises';

export const DEFAULTS = {
  speedLimit: 90,   // km/h
  stopMinutes: 75,  // warn when a truck has not moved for this long
  lowPct: 15,       // low fuel warning
  defPrice: 4.45,   // dollars per gallon; there is no official US average for DEF
  chargeBasis: 'pickup', // drivers pay down from the level at 'pickup', or from a 'full' tank
  notify: { drain: true, refuel: true, low: true, offline: true, speeding: true, zone: true, stop: true, service: true },
};
export const emptyState = () => ({ nextId: 1, zones: [], services: [], odometer: {}, assigned: {}, shifts: [], prices: [], settings: structuredClone(DEFAULTS) });

const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const name = (v) => (typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 60 ? v.trim() : null);
const at = (p) => Array.isArray(p) && p.length === 2 && num(p[0], -90, 90) && num(p[1], -180, 180);

// Each check returns a clean copy, or a string that says what is wrong.
export function checkZone(b) {
  const n = name(b?.name);
  if (!n) return 'name must be 1 to 60 characters';
  if (b.type === 'circle') return at(b.center) && num(b.radiusM, 50, 500_000) ? { name: n, type: 'circle', center: b.center, radiusM: Math.round(b.radiusM) } : 'a circle needs a center and a radius of 50 m to 500 km';
  if (b.type === 'polygon') return Array.isArray(b.points) && b.points.length >= 3 && b.points.length <= 100 && b.points.every(at) ? { name: n, type: 'polygon', points: b.points } : 'an area needs 3 to 100 points';
  return 'type must be circle or polygon';
}
export function checkService(b) {
  const n = name(b?.name);
  if (!n) return 'name must be 1 to 60 characters';
  return num(b.everyKm, 100, 500_000) ? { truckId: b.truckId, name: n, everyKm: Math.round(b.everyKm) } : 'everyKm must be between 100 and 500000';
}
export function checkSettings(b) {
  if (!num(b?.speedLimit, 20, 200)) return 'speed limit must be 20 to 200 km/h';
  if (!num(b.stopMinutes, 5, 10_080)) return 'stop time must be 5 to 10080 minutes';
  if (!num(b.lowPct, 1, 60)) return 'low fuel must be 1 to 60 percent';
  const defPrice = b.defPrice ?? DEFAULTS.defPrice, chargeBasis = b.chargeBasis ?? DEFAULTS.chargeBasis;
  if (!num(defPrice, 0, 100)) return 'DEF price must be 0 to 100 dollars';
  if (!['pickup', 'full'].includes(chargeBasis)) return 'chargeBasis must be pickup or full';
  const notify = {};
  for (const k of Object.keys(DEFAULTS.notify)) notify[k] = b.notify?.[k] !== false;
  return { speedLimit: b.speedLimit, stopMinutes: b.stopMinutes, lowPct: b.lowPct, defPrice, chargeBasis, notify };
}

export class Store {
  #saving = Promise.resolve();
  constructor(file, state) { this.file = file; this.state = state; }

  static async open(file, seed = emptyState, base = emptyState) {
    try { return new Store(file, { ...base(), ...JSON.parse(await readFile(file, 'utf8')) }); }
    catch (e) {
      if (e.code === 'ENOENT') return new Store(file, seed());
      throw new Error(`Cannot read ${file}: ${e.message}`);
    }
  }
  // Writes to a second file first, so a crash never leaves half a file behind.
  save() {
    const run = async () => { await writeFile(`${this.file}.tmp`, JSON.stringify(this.state, null, 1)); await rename(`${this.file}.tmp`, this.file); };
    return (this.#saving = this.#saving.catch(() => {}).then(run));
  }
}
