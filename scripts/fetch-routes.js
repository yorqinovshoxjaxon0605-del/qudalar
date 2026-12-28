// Downloads real road shapes once and stores them in data/routes.json.
// Only needed again if you change the list of routes below.
import { writeFile } from 'node:fs/promises';

const C = {
  'New York': [-74.006, 40.7128], 'Washington DC': [-77.0369, 38.9072], Chicago: [-87.6298, 41.8781],
  'St. Louis': [-90.1994, 38.627], Dallas: [-96.797, 32.7767], Houston: [-95.3698, 29.7604],
  Atlanta: [-84.388, 33.749], Nashville: [-86.7816, 36.1627], Miami: [-80.1918, 25.7617], Orlando: [-81.3792, 28.5383],
  'Los Angeles': [-118.2437, 34.0522], Phoenix: [-112.074, 33.4484], Seattle: [-122.3321, 47.6062], Portland: [-122.6765, 45.5231],
  Denver: [-104.9903, 39.7392], 'Salt Lake City': [-111.891, 40.7608], Minneapolis: [-93.265, 44.9778], Omaha: [-95.9345, 41.2565],
  'San Francisco': [-122.4194, 37.7749], Reno: [-119.8138, 39.5296],
};
const pairs = [
  ['New York', 'Washington DC'], ['Chicago', 'St. Louis'], ['Dallas', 'Houston'], ['Atlanta', 'Nashville'],
  ['Miami', 'Orlando'], ['Los Angeles', 'Phoenix'], ['Seattle', 'Portland'], ['Denver', 'Salt Lake City'],
  ['Minneapolis', 'Omaha'], ['San Francisco', 'Reno'],
];
// Drops points that sit within ~10 m of a straight line, so the file stays small
// but trucks still follow the road when you zoom in.
function simplify(pts, tol = 0.0001) {
  const keep = new Set([0, pts.length - 1]);
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let max = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = pts[i];
      const t = len2 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d > max) { max = d; at = i; }
    }
    if (max > tol) { keep.add(at); stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep.has(i));
}

const out = [];
for (const [from, to] of pairs) {
  const url = `https://router.project-osrm.org/route/v1/driving/${C[from]};${C[to]}?overview=full&geometries=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${from}-${to}: HTTP ${res.status}`);
  const r = (await res.json()).routes[0];
  out.push({ from, to, points: simplify(r.geometry.coordinates).map(([x, y]) => [+y.toFixed(5), +x.toFixed(5)]) });
  console.log(from, to, Math.round(r.distance / 1000) + ' km', out.at(-1).points.length + ' points');
  await new Promise((r) => setTimeout(r, 1100));
}
await writeFile(new URL('../data/routes.json', import.meta.url), JSON.stringify(out));
