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
const inUse = (list, id, key, value) => list.some((x) => x.id !== id && key(x) === value);
const squash = (v) => v.toLowerCase().replace(/[\s-]/g, '');
const VIN = /^[A-HJ-NPR-Z0-9]{17}$/;
// "id" is the truck or driver being changed, so it does not clash with itself.
// A tank size of null means nobody knows it yet; nothing is charged from a guess.
export function checkTruck(b, trucks = [], id = null) {
  const plate = name(b?.plate), model = typeof b?.model === 'string' ? b.model.trim() : '';
  if (!plate || plate.length > 20 || !squash(plate)) return 'Enter the truck number, up to 20 characters.';
  if (inUse(trucks, id, (t) => squash(t.plate), squash(plate))) return `There is already a truck with the number ${plate}.`;
  if (model.length > 60) return 'The model can be up to 60 characters.';
  const company = typeof b.company === 'string' ? b.company.trim() : '', vin = typeof b.vin === 'string' ? b.vin.trim().toUpperCase() : '', year = b.year ?? null;
  if (company.length > 60) return 'The company can be up to 60 characters.';
  if (vin && !VIN.test(vin)) return `The VIN ${vin.slice(0, 30)} is not right: it must have 17 letters and digits, without I, O or Q.`;
  if (vin && inUse(trucks, id, (t) => t.vin, vin)) return `There is already a truck with the VIN ${vin}.`;
  if (year !== null && !(Number.isInteger(year) && num(year, 1950, 2100))) return 'The year must be 1950 to 2100.';
  if (b.tankL !== null && !num(b.tankL, 18, 3800)) return 'The diesel tank must be 5 to 1,000 gallons.';
  if (b.defL !== null && !num(b.defL, 0, 380)) return 'The DEF tank must be 0 to 100 gallons.';
  if (b.odometerKm !== undefined && !num(b.odometerKm, 0, 10_000_000)) return 'The odometer must be 0 to 6,000,000 miles.';
  if (!['semi', 'box'].includes(b.type)) return 'type must be semi or box';
  if (!/^#[0-9a-f]{6}$/i.test(b.color)) return 'color must look like #1b7f6e';
  return { plate, model, company, year, vin, tankL: b.tankL, defL: b.defL, type: b.type, color: b.color, ...(b.odometerKm === undefined ? {} : { odometerKm: b.odometerKm }) };
}
// Brings a list from a spreadsheet together with the trucks already here. A truck is recognised by its VIN, otherwise by its number.
// Returns { add, change, same, missing }, or a string that says what is wrong. Nothing is changed here.
// An empty size in the spreadsheet never wipes out one that was entered before.
export function mergeTrucks(list, trucks) {
  if (!Array.isArray(list) || !list.length || list.length > 1000) return 'The list must have 1 to 1,000 trucks.';
  const add = [], change = [], seen = new Set(), all = trucks.map((t) => ({ ...t }));
  for (const b of list) {
    const vin = String(b?.vin ?? '').trim().toUpperCase(), plate = squash(String(b?.plate ?? ''));
    const old = (vin && all.find((t) => t.vin === vin)) || all.find((t) => squash(t.plate) === plate && !(vin && t.vin));
    if (old && seen.has(old)) return `Truck ${b.plate} is in the list twice.`;
    const next = { type: 'semi', color: '#1f4e9c', tankL: null, defL: null, ...old, plate: b?.plate, vin, model: b?.model || old?.model, company: b?.company || old?.company, year: b?.year ?? old?.year ?? null };
    for (const k of ['tankL', 'defL']) if (b?.[k] != null) next[k] = b[k];
    if (!old && b?.color) next.color = b.color;
    const clean = checkTruck(next);
    if (typeof clean === 'string') return `Truck ${String(b?.plate).slice(0, 20)}: ${clean}`;
    delete clean.odometerKm;
    if (!old) { const x = { ...clean }; add.push(x); all.push(x); seen.add(x); continue; }
    seen.add(old);
    const plain = (v) => (v === '' ? null : v ?? null), diff = Object.keys(clean).filter((k) => plain(clean[k]) !== plain(old[k]));
    Object.assign(old, clean);
    if (diff.length) change.push({ id: old.id, clean, diff });
  }
  // Numbers may be swapped between trucks, so clashes are looked for only in the final list.
  for (const [key, what] of [[(t) => squash(t.plate), 'number'], [(t) => t.vin, 'VIN']]) {
    const had = new Set();
    for (const t of all) { const k = key(t); if (!k) continue; if (had.has(k)) return `Two trucks would have the ${what} ${what === 'VIN' ? t.vin : t.plate}.`; had.add(k); }
  }
  return { add, change, same: list.length - add.length - change.length, missing: all.filter((t) => !seen.has(t) && !t.demo).map((t) => t.plate) };
}
export function checkDriver(b, drivers = [], id = null) {
  const n = name(b?.name), phone = typeof b?.phone === 'string' ? b.phone.trim() : '';
  if (!n) return 'Enter the name, up to 60 characters.';
  if (phone.length > 30) return 'The phone number can be up to 30 characters.';
  const key = (d) => `${d.name.toLowerCase()}|${(d.phone ?? '').replace(/\D/g, '')}`;
  if (inUse(drivers, id, key, key({ name: n, phone }))) return `${n} is already in the list. If this is another person, add their phone number.`;
  return { name: n, phone };
}
// The same for drivers. Someone is recognised by name and phone; when only one person has that name, by the name alone.
// An empty phone in the spreadsheet never wipes out a known one.
export function mergeDrivers(list, drivers) {
  if (!Array.isArray(list) || !list.length || list.length > 1000) return 'The list must have 1 to 1,000 drivers.';
  const key = (d) => String(d?.name ?? '').trim().toLowerCase().replace(/\s+/g, ' '), digits = (d) => String(d?.phone ?? '').replace(/\D/g, '');
  const add = [], change = [], seen = new Set(), all = drivers.map((d) => ({ ...d })), times = (l, k) => l.filter((d) => key(d) === k).length;
  let same = 0;
  for (const b of list) {
    const k = key(b), tel = digits(b), alone = times(list, k) === 1 && times(drivers, k) === 1;
    const old = all.find((d) => key(d) === k && digits(d) === tel) ?? (alone || !tel ? all.find((d) => key(d) === k) : null);
    if (old && seen.has(old)) { same++; continue; } // the same person on two rows
    const clean = checkDriver({ name: b?.name, phone: tel ? b.phone : old?.phone ?? '' });
    if (typeof clean === 'string') return `${String(b?.name ?? '').slice(0, 60) || 'A row without a name'}: ${clean}`;
    if (!old) { add.push(clean); all.push(clean); seen.add(clean); continue; }
    seen.add(old);
    if (digits(old) === digits(clean)) same++; else change.push({ id: old.id, clean: { name: old.name, phone: clean.phone } });
  }
  return { add, change, same, missing: all.filter((d) => !seen.has(d) && !d.demo).map((d) => d.name) };
}
export function checkSettings(b) {
  if (!num(b?.speedLimit, 20, 200)) return 'speed limit must be 13 to 124 mph';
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
