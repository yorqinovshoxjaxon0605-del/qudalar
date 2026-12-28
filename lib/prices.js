// The average US diesel price, published every week by the US Energy Information Administration
// and read here from the St. Louis Fed's free copy (series GASDESW, dollars per gallon).
const day = (ts) => new Date(ts).toISOString().slice(0, 10);
const address = () => process.env.PRICE_URL || `https://fred.stlouisfed.org/graph/fredgraph.csv?id=GASDESW&cosd=${day(Date.now() - 420 * 86_400_000)}`;

export function parsePrices(csv) {
  return csv.trim().split(/\r?\n/).map((l) => /^(\d{4}-\d\d-\d\d),(\d+(?:\.\d+)?)$/.exec(l)).filter(Boolean)
    .map(([, date, usd]) => ({ date, usd: Number(usd) })).filter((p) => p.usd > 0.5 && p.usd < 50).slice(-60);
}

export class Prices {
  constructor(list = []) { this.list = list; }
  // Returns true when new prices were loaded. On failure the last known ones stay in use.
  async refresh() {
    try {
      const res = await fetch(address(), { headers: { 'user-agent': 'fuel-price-reader/1.0', accept: 'text/csv' }, signal: AbortSignal.timeout(20_000) });
      const list = res.ok ? parsePrices(await res.text()) : [];
      if (!list.length) throw new Error(`no prices in the answer (HTTP ${res.status})`);
      this.list = list;
      return true;
    } catch (e) { console.error('Could not load the diesel price:', e.cause?.code ?? e.message); return false; }
  }
  // The price that applied at a moment: the latest one published for that date or earlier.
  at(ts) { return this.list.findLast((p) => Date.parse(p.date) <= ts) ?? null; }
}
