// Downloads real road shapes once and stores them in data/routes.json.
// Only needed again if you change the list of routes below.
import { writeFile } from 'node:fs/promises';

const C = {
  Tashkent: [69.2797, 41.3111], Samarkand: [66.9749, 39.6542], Bukhara: [64.4286, 39.7747],
  Andijan: [72.3442, 40.7821], Fergana: [71.7843, 40.3842], Namangan: [71.6726, 40.9983],
  Jizzakh: [67.8422, 40.1158], Qarshi: [65.7891, 38.8606], Navoi: [65.3792, 40.0844],
  Termez: [67.2783, 37.2242], Nukus: [59.6103, 42.4531], Urgench: [60.6333, 41.55],
};
const pairs = [
  ['Tashkent', 'Samarkand'], ['Bukhara', 'Tashkent'], ['Tashkent', 'Andijan'], ['Fergana', 'Tashkent'],
  ['Samarkand', 'Qarshi'], ['Termez', 'Samarkand'], ['Navoi', 'Jizzakh'], ['Urgench', 'Bukhara'],
  ['Nukus', 'Urgench'], ['Namangan', 'Tashkent'],
];
// Drops points that sit within ~40 m of a straight line, so the file stays small
// but trucks still follow the road when you zoom in.
function simplify(pts, tol = 0.0004) {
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
