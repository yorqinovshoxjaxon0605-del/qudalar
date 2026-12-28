const rad = (d) => (d * Math.PI) / 180;

export function distanceKm([la1, lo1], [la2, lo2]) {
  const h = Math.sin(rad(la2 - la1) / 2) ** 2
    + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(rad(lo2 - lo1) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export function bearing([la1, lo1], [la2, lo2]) {
  const y = Math.sin(rad(lo2 - lo1)) * Math.cos(rad(la2));
  const x = Math.cos(rad(la1)) * Math.sin(rad(la2))
    - Math.sin(rad(la1)) * Math.cos(rad(la2)) * Math.cos(rad(lo2 - lo1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function inZone(z, lat, lon) {
  if (z.type === 'circle') return distanceKm(z.center, [lat, lon]) * 1000 <= z.radiusM;
  let inside = false;
  for (let i = 0, j = z.points.length - 1; i < z.points.length; j = i++) {
    const [yi, xi] = z.points[i], [yj, xj] = z.points[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
