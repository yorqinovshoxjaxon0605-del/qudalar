// Zones, reports, service plans, settings, route replay and map tools.
// Loaded after app.js and uses its helpers ($, esc, set, clock, map, state, select).
const day = (ts) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const kmText = (km) => (toMi(km) < 10 ? `${toMi(km).toFixed(1)} mi` : `${Math.round(toMi(km)).toLocaleString('en-US')} mi`);
const hours = (ms) => { const m = Math.round(ms / 60_000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
const truckOf = (id) => state.trucks.find((t) => t.id === id) ?? state.gone.trucks.find((t) => t.id === id); // also trucks that were removed
const plateOf = (id) => truckOf(id)?.plate ?? id;
const distKm = (a, b) => map.distance(a, b) / 1000;

async function api(method, path, data) {
  const res = await fetch(path, { method, ...(data ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) } : {}) }).catch(() => null);
  if (!res) throw new Error('The server did not answer. Try again.');
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error ?? 'That did not work.');
  return out;
}
const say = (id, text, bad = false) => { set($(id), text); $(id).classList.toggle('bad', bad); };

let places = [];
api('GET', '/api/places').then((p) => { places = p; }).catch(() => {});
// "Dallas yard", "Dallas" or "24 mi from Dallas"
function placeName(at) {
  if (!at) return ''; // no GPS
  const z = state.zones.find((q) => q.type === 'circle' && distKm(q.center, at) * 1000 <= q.radiusM);
  if (z) return z.name;
  let best = null;
  for (const p of places) { const d = distKm(p.at, at); if (!best || d < best.d) best = { d, name: p.name }; }
  if (!best || best.d > 800) return `${at[0].toFixed(3)}, ${at[1].toFixed(3)}`;
  return best.d < 8 ? best.name : `${Math.round(toMi(best.d))} mi from ${best.name}`;
}

/* ---------- zones ---------- */
const zoneLayer = L.layerGroup().addTo(map);
let zoneKey = '';
function drawZones() {
  const key = JSON.stringify(state.zones);
  if (key !== zoneKey) {
    zoneKey = key;
    zoneLayer.clearLayers();
    for (const z of state.zones) {
      const style = { color: '#2f5fa8', weight: 2, fillOpacity: 0.12, interactive: false };
      (z.type === 'circle' ? L.circle(z.center, { ...style, radius: z.radiusM }) : L.polygon(z.points, style))
        .bindTooltip(esc(z.name), { permanent: true, direction: 'center', className: 'zname' }).addTo(zoneLayer);
    }
    $('zone-list').innerHTML = state.zones.map((z) => `<li class="card"><button class="go" data-go="${esc(z.id)}"><b>${esc(z.name)}</b>
      <span class="sub">${z.type === 'circle' ? `Circle, ${kmText(z.radiusM / 1000)} radius` : `Area with ${z.points.length} points`}</span>
      <span class="sub" id="zc-${esc(z.id)}"></span></button><button class="del" data-del="${esc(z.id)}" aria-label="Delete zone ${esc(z.name)}">Delete</button></li>`).join('')
      || '<li class="none">No zones yet. Add one to be told when trucks arrive or leave.</li>';
  }
  for (const z of state.zones) {
    const inside = state.trucks.filter((t) => t.zones.includes(z.id)).map((t) => t.plate);
    set($(`zc-${z.id}`), inside.length ? `Inside now: ${inside.join(', ')}` : 'No trucks inside');
  }
}
$('zone-list').onclick = async (e) => {
  const { go, del } = e.target.closest('button')?.dataset ?? {};
  const z = state.zones.find((x) => x.id === (go ?? del));
  if (!z) return;
  if (go) return map.fitBounds(z.type === 'circle' ? L.latLng(z.center).toBounds(z.radiusM * 2.4) : L.latLngBounds(z.points).pad(0.2));
  if (!confirm(`Delete the zone "${z.name}"?`)) return;
  try { await api('DELETE', `/api/zones/${z.id}`); say('zone-msg', 'Zone deleted.'); } catch (err) { say('zone-msg', err.message, true); }
};

/* ---------- map tools: draw a zone, measure, find the nearest trucks ---------- */
let tool = null, pts = [];
const sketch = L.layerGroup().addTo(map);
const HINT = {
  circle: ['Click the middle of the zone.', 'Now click where its edge should be.', 'Give it a name and save, or click again to change the edge.'],
  polygon: ['Click the first corner.', 'Click the next corner.', 'Add at least one more corner.', 'Add more corners, or name it and save.'],
  measure: ['Click the start point.', 'Click the next point.'],
  nearest: ['Click a place on the map to find the trucks closest to it.'],
};
function setTool(name) {
  tool = name; pts = [];
  map.getContainer().classList.toggle('drawing', !!tool);
  tool ? map.doubleClickZoom.disable() : map.doubleClickZoom.enable();
  $('zone-form').hidden = tool !== 'circle' && tool !== 'polygon';
  if (!$('zone-form').hidden) { $('zone-name').value = ''; say('zone-msg', ''); }
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === tool);
  drawSketch();
}
function toolClick(at) {
  const p = [at.lat, at.wrap ? at.wrap().lng : at.lng];
  if (tool === 'nearest') pts = [p];
  else if (tool === 'circle') pts = pts.length ? [pts[0], p] : [p];
  else if (pts.length < 100) pts.push(p);
  drawSketch();
}
function drawSketch() {
  sketch.clearLayers();
  const line = { color: '#b5460f', weight: 3, interactive: false };
  for (const p of pts) L.circleMarker(p, { ...line, radius: 5, fillColor: '#fff', fillOpacity: 1 }).addTo(sketch);
  if (tool === 'circle' && pts[1]) L.circle(pts[0], { ...line, radius: distKm(...pts) * 1000 }).addTo(sketch);
  if (tool === 'polygon' && pts.length > 1) L.polygon(pts, line).addTo(sketch);
  if (tool === 'measure' && pts.length > 1) L.polyline(pts, line).addTo(sketch);
  let info = tool ? HINT[tool][Math.min(pts.length, HINT[tool].length - 1)] : '';
  if (tool === 'circle' && pts[1]) info = `Radius ${kmText(distKm(...pts))}. ${info}`;
  if (tool === 'measure' && pts.length > 1) info = `${kmText(pts.slice(1).reduce((a, p, i) => a + distKm(pts[i], p), 0))} in a straight line. Click to add more points.`;
  if (tool === 'nearest' && pts[0]) {
    const near = state.trucks.filter((t) => t.last && t.status !== 'offline').map((t) => ({ t, d: distKm(pts[0], [t.last.lat, t.last.lon]) })).sort((a, b) => a.d - b.d).slice(0, 3);
    for (const { t } of near) L.polyline([pts[0], [t.last.lat, t.last.lon]], { ...line, weight: 2, dashArray: '5 6' }).addTo(sketch);
    info = near.length ? `Nearest: ${near.map(({ t, d }) => `${t.plate} (${t.driver}), ${kmText(d)}`).join('; ')}. Straight-line distance.` : 'No trucks with a signal.';
  }
  set($('tool-info'), info);
  $('tool-box').hidden = !tool;
}
map.on('click', (e) => { if (tool) toolClick(e.latlng); });
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(tool === b.dataset.tool ? null : b.dataset.tool);
$('tool-stop').onclick = $('zone-cancel').onclick = () => setTool(null);
$('zone-form').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('zone-name').value;
  if (pts.length < (tool === 'circle' ? 2 : 3)) return say('zone-msg', 'Draw the zone on the map first.', true);
  if (tool === 'circle' && distKm(...pts) > 500) return say('zone-msg', 'That circle is too big. The largest radius is 310 miles; zoom in and click closer to the middle.', true);
  if (tool === 'circle' && distKm(...pts) < 0.05) return say('zone-msg', 'That circle is too small. The smallest radius is 160 feet.', true);
  try {
    await api('POST', '/api/zones', tool === 'circle' ? { name, type: tool, center: pts[0], radiusM: distKm(...pts) * 1000 } : { name, type: tool, points: pts });
    setTool(null); say('zone-msg', 'Zone saved. You will get an alert when a truck enters or leaves it.');
  } catch (err) { say('zone-msg', err.message, true); }
};

/* ---------- service ---------- */
let serviceKey = '';
function drawService() {
  const list = [...state.services].sort((a, b) => a.leftKm - b.leftKm);
  const key = JSON.stringify(list.map((s) => [s.id, s.doneKm, Math.round(s.leftKm / 10)]));
  if (key === serviceKey) return;
  serviceKey = key;
  const due = list.filter((s) => s.leftKm <= 1000).length;
  $('n-service').hidden = !due; set($('n-service'), due);
  $('service-list').innerHTML = list.map((s) => {
    const level = s.leftKm <= 0 ? 'over' : s.leftKm <= 1000 ? 'soon' : '';
    return `<li class="card ${level}"><div class="top"><b>${esc(plateOf(s.truckId))}</b><span class="left">${s.leftKm <= 0 ? `Overdue by ${kmText(-s.leftKm)}` : `${kmText(s.leftKm)} left`}</span></div>
      <div class="sub">${esc(s.name)}, every ${kmText(s.everyKm)}</div>
      <div class="bar"><i style="width:${Math.min(100, Math.max(0, (1 - s.leftKm / s.everyKm) * 100))}%"></i></div>
      <div class="acts"><button data-done="${esc(s.id)}">Mark as done</button><button class="del" data-del="${esc(s.id)}">Delete</button></div></li>`;
  }).join('') || '<li class="none">No service plans yet. Add one above.</li>';
}
$('service-list').onclick = async (e) => {
  const { done, del } = e.target.dataset, s = state.services.find((x) => x.id === (done ?? del));
  if (!s) return;
  const what = `${s.name} for ${plateOf(s.truckId)}`;
  if (!confirm(done ? `Mark ${what} as done now? The countdown starts again.` : `Delete ${what}?`)) return;
  try { await (done ? api('POST', `/api/services/${s.id}/done`, {}) : api('DELETE', `/api/services/${s.id}`)); say('service-msg', done ? 'Marked as done.' : 'Deleted.'); }
  catch (err) { say('service-msg', err.message, true); }
};
$('service-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/api/services', { truckId: $('service-truck').value, name: $('service-name').value, everyKm: Number($('service-km').value) * MILE });
    $('service-name').value = ''; say('service-msg', 'Added. The countdown starts from today.');
  } catch (err) { say('service-msg', err.message, true); }
};

/* ---------- settings ---------- */
const KINDS = { drain: 'Possible fuel theft', refuel: 'Refuelling', low: 'Low fuel', offline: 'No signal', speeding: 'Speeding', zone: 'Entering or leaving a zone', stop: 'Long stop', service: 'Service due' };
$('notify').innerHTML = Object.entries(KINDS).map(([k, v]) => `<label class="check${['drain', 'refuel', 'low'].includes(k) ? '' : ' gps'}"><input type="checkbox" id="nt-${k}"> ${v}</label>`).join('');
function fillSettings() {
  const s = state.settings;
  $('st-speed').value = Math.round(toMi(s.speedLimit)); $('st-stop').value = s.stopMinutes; $('st-low').value = s.lowPct; $('st-def').value = s.defPrice; $('st-basis').value = s.chargeBasis;
  for (const k of Object.keys(KINDS)) $(`nt-${k}`).checked = s.notify[k];
  say('settings-msg', '');
}
$('settings-form').onsubmit = async (e) => {
  e.preventDefault();
  const notify = Object.fromEntries(Object.keys(KINDS).map((k) => [k, $(`nt-${k}`).checked]));
  try { await api('POST', '/api/settings', { speedLimit: Number($('st-speed').value) === Math.round(toMi(state.settings.speedLimit)) ? state.settings.speedLimit : Number($('st-speed').value) * MILE, stopMinutes: Number($('st-stop').value), lowPct: Number($('st-low').value), defPrice: Number($('st-def').value), chargeBasis: $('st-basis').value, notify }); say('settings-msg', 'Saved. New alerts and charges use these settings.'); }
  catch (err) { say('settings-msg', err.message, true); }
};

/* ---------- reports ---------- */
const PERIODS = {
  today: () => [new Date().setHours(0, 0, 0, 0), Date.now()],
  yesterday: () => { const d = new Date(); d.setHours(0, 0, 0, 0); const to = d.getTime(); d.setDate(d.getDate() - 1); return [d.getTime(), to - 1]; },
  h24: () => [Date.now() - 86_400_000, Date.now()],
  d7: () => [Date.now() - 7 * 86_400_000, Date.now()],
};
let report = null; // { rows, truck, from, to, tables }
const one = (v, d = 1) => (v == null ? '–' : v.toFixed(d));
const COLS = [
  ['Distance, mi', (r) => Math.round(toMi(r.km))], ['Driving', (r) => hours(r.driveMs)], ['Standing', (r) => hours(r.stopMs)], ['Trips', (r) => r.trips],
  ['Avg mph', (r) => Math.round(toMi(r.avgSpeed))], ['Top mph', (r) => Math.round(toMi(r.maxSpeed))], ['Fuel used, gal', (r) => Math.round(toGal(r.fuelL))], ['MPG', (r) => one(r.per100 ? toMi(100) / toGal(r.per100) : null)],
  ['Refuelled, gal', (r) => Math.round(toGal(r.refuelL))], ['Possible theft, gal', (r) => Math.round(toGal(r.drainL))], ['Speeding', (r) => r.speeding], ['Harsh driving', (r) => r.harsh], ['Safety score', (r) => one(r.score)],
];
async function runReport(truck = $('rp-truck').value) {
  $('rp-truck').value = truck;
  const [from, to] = PERIODS[$('rp-period').value]();
  say('report-msg', 'Working…');
  try {
    const rows = await api('GET', `/api/report?truck=${encodeURIComponent(truck)}&from=${from}&to=${to}`);
    report = { rows, truck, from, to };
    say('report-msg', '');
    drawReport(); layout();
  } catch (err) { say('report-msg', err.message, true); }
}
function drawReport() {
  const { rows, truck, from, to } = report, info = truckOf;
  const tables = [];
  if (truck === 'all') {
    tables.push({ title: 'All trucks', head: ['Truck', 'Driver now', 'Tank, gal', ...COLS.map((c) => c[0])], ids: rows.map((r) => r.truckId),
      rows: rows.map((r) => [info(r.truckId).plate, info(r.truckId).driver, Math.round(toGal(info(r.truckId).tankL)), ...COLS.map((c) => c[1](r.total))]) });
  } else {
    const r = rows[0];
    tables.push({ title: 'Trips', head: ['Started', 'From', 'Ended', 'To', 'Distance, mi', 'Duration', 'Avg mph', 'Top mph', 'Fuel, gal'], spans: r.trips.map((t) => [t.from, t.to]),
      rows: r.trips.map((t) => [day(t.from), placeName(t.start), day(t.to), placeName(t.end), one(toMi(t.km)), hours(t.to - t.from), Math.round(toMi(t.avgSpeed)), Math.round(toMi(t.maxSpeed)), one(toGal(t.fuelL))]) });
    tables.push({ title: 'Stops', head: ['Started', 'Ended', 'Duration', 'Place'], rows: r.stops.map((t) => [day(t.from), day(t.to), hours(t.to - t.from), placeName(t.start)]) });
    const NAMES = { brake: 'Harsh braking', accel: 'Harsh acceleration', turn: 'Harsh turn' };
    tables.push({ title: 'Events', head: ['Time', 'Event', 'Details', 'Place'], rows: r.events.map((e) => {
      const [k, d] = NAMES[e.type] ? [NAMES[e.type], `at ${mph(e.speed)}`] : alertText(e);
      return [day(e.ts), k, d, placeName([e.lat, e.lon])];
    }) });
  }
  report.tables = tables;
  const cell = (v, i) => `<td${typeof v === 'number' || /^[\d–][\d.]*$/.test(v) ? ' class="n"' : ''}>${esc(v)}</td>`;
  $('report').innerHTML = `<div class="rhead"><div><h2>${truck === 'all' ? 'Fleet report' : `${esc(info(truck).plate)}, ${esc(info(truck).model)}`}</h2>
      <p class="sub">${esc(new Date(from).toLocaleString())} to ${esc(new Date(to).toLocaleString())}</p></div>
      <div class="acts">${truck === 'all' ? '' : '<button id="rp-all">← All trucks</button>'}<button id="rp-csv">Download CSV</button><button id="rp-print">Print</button></div></div>
    ${truck === 'all' ? '' : `<dl class="totals">${COLS.map(([n, f]) => `<div><dt>${n}</dt><dd>${esc(f(rows[0].total))}</dd></div>`).join('')}</dl>`}
    ${tables.map((t, k) => `<h3>${t.title}${truck === 'all' ? '' : ` (${t.rows.length})`}</h3><div class="scroll"><table><thead><tr>${t.ids || t.spans ? '<th></th>' : ''}${t.head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${t.rows.map((r, i) => `<tr>${t.ids ? `<td><button data-open="${esc(t.ids[i])}">Details</button></td>` : t.spans ? `<td><button data-play="${i}">Replay</button></td>` : ''}${r.map(cell).join('')}</tr>`).join('') || `<tr><td colspan="20">Nothing in this period.</td></tr>`}</tbody></table></div>`).join('')}`;
  $('report').scrollTop = 0;
}
// Text that starts like a formula gets a leading ' so spreadsheets do not run it.
const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
const toCsv = (r) => r.tables.map((t) => [[t.title], t.head, ...t.rows].map((x) => x.map(csvCell).join(',')).join('\r\n')).join('\r\n\r\n');
$('report').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'rp-all') runReport('all');
  else if (b.id === 'rp-print') print();
  else if (b.id === 'rp-csv') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`\ufeff${toCsv(report)}`], { type: 'text/csv' }));
    a.download = `fleet-report-${report.truck === 'all' ? 'all' : plateOf(report.truck).replace(/\s/g, '-')}-${new Date(report.from).toLocaleDateString('sv')}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } else if (b.dataset.open) runReport(b.dataset.open);
  else if (b.dataset.play) { const t = report.rows[0].trips[b.dataset.play]; select(report.truck).then(() => openReplay(t.from, t.to)); }
};
$('report-form').onsubmit = (e) => { e.preventDefault(); runReport(); };

/* ---------- route replay ---------- */
let replay = null; // { id, points, at, playing, marker }
function replayHtml() {
  return `<h3>Replay the route</h3><div class="rp"><select id="rl-range" aria-label="Replay period"><option value="1">Last hour</option><option value="6">Last 6 hours</option>
      <option value="12">Last 12 hours</option><option value="24">Last 24 hours</option><option value="168">Last 7 days</option></select><button id="rl-open">Show</button></div>
    <div id="rl-box" hidden><div class="rp"><button id="rl-play">Play</button><input id="rl-pos" type="range" min="0" max="1000" value="0" aria-label="Position in the replay">
      <button id="rl-end">Close</button></div><p id="rl-info" class="sub"></p></div><p id="rl-msg" class="sub" role="status"></p>`;
}
function wireReplay() {
  $('rl-open').onclick = () => { const to = Date.now(); openReplay(to - $('rl-range').value * 3_600_000, to); };
  $('rl-play').onclick = () => { if (replay.at >= 1) replay.at = 0; replay.playing = !replay.playing; replay.last = null; showReplay(); if (replay.playing) requestAnimationFrame(playReplay); };
  $('rl-pos').oninput = (e) => { replay.at = e.target.value / 1000; showReplay(); };
  $('rl-end').onclick = () => { endReplay(); drawDetail(); };
}
async function openReplay(from, to) {
  const id = selected;
  if (!id) return;
  say('rl-msg', 'Loading…');
  let points;
  try { points = await api('GET', `/api/trucks/${encodeURIComponent(id)}/history?from=${Math.floor(from)}&to=${Math.ceil(to)}`); }
  catch (err) { if (id === selected) say('rl-msg', err.message, true); return; }
  if (id !== selected) return;
  endReplay();
  if (points.length < 2) return say('rl-msg', 'No positions stored for this period.');
  say('rl-msg', '');
  const t = state.trucks.find((x) => x.id === id);
  const marker = L.marker([points[0].lat, points[0].lon], { interactive: false, zIndexOffset: 2000, icon: L.divIcon({ className: 'mk ghost', iconSize: [36, 36], html: `<svg viewBox="-50 -50 100 100">${topView(t)}</svg><span>Replay</span>` }) }).addTo(map);
  replay = { id, points, at: 0, playing: true, marker, last: null };
  follow = false;
  trail.setLatLngs(points.map((p) => [p.lat, p.lon]));
  map.fitBounds(trail.getBounds(), { padding: [60, 60], maxZoom: 14 });
  $('rl-box').hidden = false;
  $('rl-play').focus({ preventScroll: true });
  $('rl-box').scrollIntoView({ block: 'nearest' });
  showReplay(); requestAnimationFrame(playReplay);
}
function endReplay() {
  if (!replay) return;
  replay.marker.remove(); replay = null;
  if ($('rl-box')) $('rl-box').hidden = true;
}
function playReplay(now) {
  if (!replay?.playing) return;
  if (replay.last) replay.at = Math.min(1, replay.at + (now - replay.last) / 40_000); // the whole period plays in 40 seconds
  replay.last = now;
  if (replay.at >= 1) replay.playing = false;
  showReplay();
  if (replay.playing) requestAnimationFrame(playReplay);
}
function showReplay() {
  const { points: p, at, marker } = replay, ts = p[0].ts + (p.at(-1).ts - p[0].ts) * at;
  let lo = 0, hi = p.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m].ts <= ts) lo = m; else hi = m; }
  const a = p[lo], b = p[hi], f = (ts - a.ts) / (b.ts - a.ts || 1), mix = (k) => a[k] + (b[k] - a[k]) * f;
  marker.setLatLng([mix('lat'), mix('lon')]);
  marker.getElement().querySelector('.turn').style.transform = `rotate(${a.heading}deg)`;
  $('rl-pos').value = at * 1000;
  set($('rl-play'), replay.playing ? 'Pause' : 'Play');
  set($('rl-info'), `${day(ts)}, ${mph(a.speed)}, ${gal(mix('fuelL'))}`);
}

/* ---------- putting it together ---------- */
// The report covers the map, but only while the Reports page itself is showing.
function layout() {
  $('overview').hidden = !SIMPLE && !!(selected || person); $('detail').hidden = !selected || !!person; $('person').hidden = !person; $('hint').hidden = !['trucks', 'drivers', 'alerts'].includes(tab);
  $('report').hidden = !(tab === 'reports' && !selected && !person && report); $('tools').hidden = !$('report').hidden;
}
function onTab() {
  if (tab !== 'zones' && (tool === 'circle' || tool === 'polygon')) setTool(null);
  if (tab === 'settings') fillSettings();
  if (tab === 'users') { $('user-key').hidden = true; loadUsers(); }
  if (tab === 'reports' && !report) runReport('all');
  layout();
}
let optionKey = null;
function drawExtra() {
  const options = state.trucks.map((t) => `<option value="${esc(t.id)}">${esc(t.plate)}${nameOf(t) ? `, ${esc(nameOf(t))}` : ''}</option>`).join('');
  if (options !== optionKey) {
    optionKey = options;
    for (const [id, first] of [['service-truck', ''], ['rp-truck', '<option value="all">All trucks</option>']]) {
      const was = $(id).value;
      $(id).innerHTML = first + options;
      if (state.trucks.some((t) => t.id === was)) $(id).value = was;
    }
  }
  $('sample').hidden = !state.sample;
  drawZones(); drawService(); drawPeople(); drawPay();
  if (tool === 'nearest' && pts.length) drawSketch();
}
