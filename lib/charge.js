// What a driver owes for the diesel and DEF missing when a truck is dropped.
const GAL = 3.785412;
const pct = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const cents = (v) => Math.round(v * 100) / 100;

// Returns the charge, or a string that says what is missing.
export function quote(shift, truck, input, price, settings) {
  if (!truck.tankL) return 'Enter the diesel tank size of this truck first.';
  if (!pct(input?.dieselPct)) return 'Enter the diesel level as 0 to 100 percent.';
  if (!pct(input.defPct)) return 'Enter the DEF level as 0 to 100 percent.';
  const full = settings.chargeBasis === 'full', known = shift.defFrom ?? input.defFromPct;
  if (!full && !pct(known)) return 'The DEF level at pick-up is not known. Enter it as 0 to 100 percent.';
  const manual = !price && input.dieselPrice > 0.5 && input.dieselPrice < 50 ? { usd: input.dieselPrice, date: null } : null;
  const p = price ?? manual;
  if (!p) return 'The US diesel price is not available right now. Enter a price per gallon.';
  const line = (from, to, litres, usd) => {
    const gallons = (Math.max(0, from - to) / 100) * (litres / GAL);
    return { from, to, gallons, price: usd, amount: cents(gallons * usd) };
  };
  const diesel = line(full ? 100 : Math.min(100, (shift.fuelFrom / truck.tankL) * 100), input.dieselPct, truck.tankL, p.usd);
  const def = line(full ? 100 : known, input.defPct, truck.defL ?? 0, settings.defPrice);
  if (truck.defL == null) def.unknown = true; // DEF is not charged until its tank size is entered
  return { diesel, def, priceDate: p.date, basis: settings.chargeBasis, total: cents(diesel.amount + def.amount) };
}
