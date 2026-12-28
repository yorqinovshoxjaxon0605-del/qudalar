const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const set = (el, v) => { if (el.textContent !== String(v)) el.textContent = v; };
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const pctOf = (t) => (t.last ? (t.last.fuelL / t.tankL) * 100 : 0);
const routeOf = (t) => (t.route ? `${t.route.from} → ${t.route.to}` : 'No route');
const STATUS = { moving: 'Moving', stopped: 'Stopped', offline: 'Offline', nodata: 'No data yet' };
const L_PER_100KM = 33; // used only for the rough range estimate

let state = { trucks: [], alerts: [], now: 0 };
let filter = 'all', selected = null, hist = [], lastAlert = null, fitted = false;

/* ---------- map: to switch to Yandex or Kakao, this is the part to replace ---------- */
const map = L.map('map').setView([40.6, 67], 6);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const trail = L.polyline([], { color: '#00463c', weight: 4, opacity: 0.75 }).addTo(map);
const markers = new Map();
const glide = (on) => map.getContainer().classList.toggle('glide', on);
map.on('zoomstart', () => glide(false)).on('zoomend', () => setTimeout(() => glide(true), 80));
glide(true);

const SHAPE = {
  moving: '<path d="M15 2 26 27 15 21 4 27Z" fill="#1b7f6e" stroke="#fff" stroke-width="2"/>',
  stopped: '<rect x="5" y="5" width="20" height="20" rx="3" fill="#2f5fa8" stroke="#fff" stroke-width="2"/>',
  offline: '<circle cx="15" cy="15" r="10" fill="#fff" stroke="#6b7471" stroke-width="4"/>',
};
function drawMarker(t) {
  if (!t.last) return;
  let m = markers.get(t.id);
  if (!m) {
    m = L.marker([t.last.lat, t.last.lon], {
      title: `${t.plate}, ${t.driver}`, alt: t.plate,
      icon: L.divIcon({ className: 'mk', iconSize: [36, 36], html: `<svg viewBox="0 0 30 30"></svg><span>${esc(t.plate)}</span>` }),
    }).addTo(map).on('click', () => select(t.id));
    markers.set(t.id, m);
  }
  m.setLatLng([t.last.lat, t.last.lon]);
  const el = m.getElement(), svg = el.firstChild;
  if (svg.dataset.s !== t.status) { svg.dataset.s = t.status; svg.innerHTML = SHAPE[t.status]; }
  svg.style.transform = t.status === 'moving' ? `rotate(${t.last.heading}deg)` : '';
  el.classList.toggle('low', t.low);
  el.classList.toggle('sel', t.id === selected);
  m.setZIndexOffset(t.id === selected ? 1000 : 0);
}

/* ---------- truck list ---------- */
const FILTERS = {
  all: ['All', () => true], moving: ['Moving', (t) => t.status === 'moving'], stopped: ['Stopped', (t) => t.status === 'stopped'],
  low: ['Low fuel', (t) => t.low], offline: ['Offline', (t) => t.status === 'offline' || t.status === 'nodata'],
};
$('filters').innerHTML = Object.keys(FILTERS).map((k) => `<button data-k="${k}" id="f-${k}"></button>`).join('');
$('filters').onclick = (e) => { const k = e.target.dataset.k; if (k) { filter = k; drawList(); } };
$('search').oninput = () => drawList();

const rows = new Map();
function drawList() {
  for (const [k, [name, fn]] of Object.entries(FILTERS)) {
    set($(`f-${k}`), `${name} ${state.trucks.filter(fn).length}`);
    $(`f-${k}`).setAttribute('aria-pressed', k === filter);
  }
  const q = $('search').value.trim().toLowerCase();
  let shown = 0;
  for (const t of state.trucks) {
    let r = rows.get(t.id);
    if (!r) {
      const li = document.createElement('li');
      li.innerHTML = `<button><div class="top"><span class="plate">${esc(t.plate)}</span><span class="st"></span></div>
        <div class="sub route"></div><div class="sub">${esc(t.driver)}, ${esc(t.model)}</div>
        <div class="fuel"><div class="bar"><i></i></div><b></b></div></button>`;
      li.firstChild.onclick = () => select(t.id);
      $('list').append(li);
      r = { li, st: li.querySelector('.st'), route: li.querySelector('.route'), bar: li.querySelector('i'), txt: li.querySelector('b') };
      rows.set(t.id, r);
    }
    const hit = FILTERS[filter][1](t) && `${t.plate} ${t.driver} ${t.model} ${routeOf(t)}`.toLowerCase().includes(q);
    r.li.hidden = !hit;
    shown += hit;
    r.li.classList.toggle('low', t.low);
    r.st.className = `st ${t.status}`;
    set(r.st, t.status === 'moving' ? `${Math.round(t.last.speed)} km/h` : STATUS[t.status]);
    set(r.route, routeOf(t));
    r.bar.style.width = `${pctOf(t)}%`;
    set(r.txt, t.last ? `${Math.round(t.last.fuelL)} / ${t.tankL} L` : `– / ${t.tankL} L`);
  }
  $('empty').hidden = shown > 0;
}

/* ---------- alerts ---------- */
const alertText = (a) => ({
  drain: ['Possible fuel theft', `${Math.round(a.litres)} L gone, more than driving explains`],
  refuel: ['Refuelled', `${Math.round(a.litres)} L added`],
  low: ['Low fuel', `${Math.round(a.litres)} L left`],
  offline: ['No signal', 'Nothing received for 15 minutes'],
}[a.type]);
let alertKey = '';
function drawAlerts() {
  const key = state.alerts.map((a) => a.id + ':' + Math.round(a.litres ?? 0)).join();
  if (key === alertKey) return;
  alertKey = key;
  $('alerts').innerHTML = state.alerts.map((a) => {
    const [k, d] = alertText(a), t = state.trucks.find((x) => x.id === a.truckId);
    return `<li><button class="${a.type}" data-id="${esc(a.truckId)}"><div class="top"><span class="kind">${k}</span><span class="sub">${clock(a.ts)}</span></div>
      <div>${esc(t.plate)}: ${d}</div></button></li>`;
  }).join('') || '<li class="none">No alerts yet.</li>';
  const top = state.alerts[0]?.id ?? 0;
  if (lastAlert !== null) {
    const theft = state.alerts.find((a) => a.id > lastAlert && a.type === 'drain');
    if (theft) toast(`Possible fuel theft: ${state.trucks.find((x) => x.id === theft.truckId).plate}`);
  }
  lastAlert = top;
}
$('alerts').onclick = (e) => { const b = e.target.closest('button'); if (b) select(b.dataset.id); };
let toastTimer;
function toast(msg) { set($('toast'), msg); $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 8000); }
for (const n of ['trucks', 'alerts']) $(`tab-${n}`).onclick = () => {
  $('panel').scrollTop = 0;
  for (const m of ['trucks', 'alerts']) { $(m).hidden = m !== n; $(`tab-${m}`).setAttribute('aria-pressed', m === n); }
};

/* ---------- one truck ---------- */
async function select(id) {
  selected = id; hist = []; hover = null;
  const t = state.trucks.find((x) => x.id === id);
  $('overview').hidden = true; $('detail').hidden = false;
  $('detail').innerHTML = `<button class="back" id="back">← All trucks</button>
    <div class="top"><h2>${esc(t.plate)}</h2><span class="st" id="d-st"></span></div><div class="sub" id="d-route"></div>
    <svg class="tank" viewBox="0 0 360 120" role="img" aria-label="Fuel tank level">
      <defs><clipPath id="tc"><rect x="6" y="14" width="348" height="98" rx="26"/></clipPath>
      <linearGradient id="sh" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".45"/><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient></defs>
      <rect x="282" y="3" width="36" height="14" rx="3" fill="#56645f"/>
      <g clip-path="url(#tc)"><rect width="360" height="120" fill="#dfe6e3"/><rect id="d-fill" width="360" height="98" y="112"/><rect width="360" height="120" fill="url(#sh)"/></g>
      <rect x="6" y="14" width="348" height="98" rx="26" fill="none" stroke="#56645f" stroke-width="3"/>
      <path d="M90 14v98M270 14v98" stroke="#56645f" stroke-width="5" opacity=".55"/></svg>
    <div class="big"><span id="d-l"></span> <small>of ${t.tankL} L, <span id="d-p"></span></small></div>
    <dl><div><dt>Speed</dt><dd id="d-sp"></dd></div><div><dt>Range left (rough)</dt><dd id="d-r"></dd></div>
      <div><dt>Driver</dt><dd>${esc(t.driver)}</dd></div><div><dt>Phone</dt><dd>${esc(t.phone)}</dd></div>
      <div><dt>Truck</dt><dd>${esc(t.model)}</dd></div><div><dt>Last signal</dt><dd id="d-t"></dd></div></dl>
    <h3>Fuel in the last 12 hours (litres)</h3><div id="chart"><svg id="plot" role="img" aria-label="Fuel level over the last 12 hours"></svg><div id="tip" hidden></div></div>
    <details id="tbl"><summary>Show as table</summary><table><thead><tr><th>Time</th><th>Fuel</th><th>Speed</th></tr></thead><tbody id="d-rows"></tbody></table></details>
    ${state.demo ? '<button class="steal" id="steal">Simulate fuel theft on this truck</button>' : ''}`;
  $('panel').scrollTop = 0;
  $('back').onclick = close;
  $('tbl').ontoggle = drawTable;
  $('plot').onpointermove = (e) => { hover = e.offsetX; drawChart(); };
  $('plot').onpointerleave = () => { hover = null; drawChart(); };
  if ($('steal')) $('steal').onclick = async (e) => {
    const b = e.target;
    b.disabled = true;
    const res = await fetch('/api/demo/steal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ truckId: id }) }).catch(() => null);
    b.textContent = res?.ok ? 'Theft started. An alert should appear in a few seconds' : 'That did not work. Try again';
    setTimeout(() => { b.disabled = false; b.textContent = 'Simulate fuel theft on this truck'; }, 20000);
  };
  $('back').focus({ preventScroll: true });
  if (t.last) map.setView([t.last.lat, t.last.lon], Math.max(map.getZoom(), 9));
  draw();
  await loadHistory();
}
function close() {
  const id = selected;
  selected = null; hist = []; trail.setLatLngs([]);
  $('detail').hidden = true; $('detail').innerHTML = ''; $('overview').hidden = false; $('panel').scrollTop = 0;
  draw(); fit();
  rows.get(id)?.li.firstChild.focus();
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) close(); });

async function loadHistory() {
  const id = selected;
  const res = await fetch(`/api/trucks/${encodeURIComponent(id)}/history`).catch(() => null);
  if (!res?.ok) return;
  const h = await res.json();
  if (id === selected) { hist = h; drawDetail(); }
}
function drawDetail() {
  const t = state.trucks.find((x) => x.id === selected);
  if (!t) return;
  $('detail').classList.toggle('low', t.low);
  $('d-st').className = `st ${t.status}`;
  set($('d-st'), STATUS[t.status]); set($('d-route'), routeOf(t));
  if (!t.last) { set($('d-l'), '–'); set($('d-p'), 'no reading yet'); return; }
  const p = pctOf(t);
  $('d-fill').setAttribute('y', 112 - (98 * p) / 100);
  $('d-fill').setAttribute('fill', t.low ? '#c93a20' : '#1b7f6e');
  set($('d-l'), `${Math.round(t.last.fuelL)} L`); set($('d-p'), `${Math.round(p)}%`);
  set($('d-sp'), t.status === 'offline' ? 'Unknown' : `${Math.round(t.last.speed)} km/h`);
  set($('d-r'), `about ${Math.round((t.last.fuelL / L_PER_100KM) * 10) * 10} km`);
  set($('d-t'), clock(t.last.ts));
  if (hist.length && t.last.ts > hist.at(-1).ts) {
    // keep one point per two minutes, plus the newest reading
    if (hist.length > 1 && hist.at(-1).ts - hist.at(-2).ts < 120_000) hist.pop();
    hist.push(t.last);
    while (hist[0].ts < t.last.ts - 43_200_000) hist.shift();
  }
  trail.setLatLngs(hist.map((x) => [x.lat, x.lon]));
  drawChart(); drawTable();
}
let tableKey = '';
function drawTable() {
  if (!$('tbl')?.open) { tableKey = ''; return; }
  const pick = hist.filter((_, i) => i % 15 === 0).reverse();
  const key = selected + pick.map((x) => x.ts);
  if (key === tableKey) return;
  tableKey = key;
  $('d-rows').innerHTML = pick.map((x) => `<tr><td>${clock(x.ts)}</td><td>${Math.round(x.fuelL)} L</td><td>${Math.round(x.speed)} km/h</td></tr>`).join('');
}

let hover = null;
function drawChart() {
  const svg = $('plot');
  if (!svg || hist.length < 2) return;
  const cap = state.trucks.find((x) => x.id === selected).tankL;
  const W = svg.clientWidth, H = svg.clientHeight, l = 34, r = 8, t = 10, b = 24;
  const t1 = hist.at(-1).ts, t0 = t1 - 43_200_000;
  const x = (ts) => l + ((ts - t0) / (t1 - t0)) * (W - l - r), y = (v) => t + (1 - v / cap) * (H - t - b);
  const pts = hist.map((h) => `${x(h.ts).toFixed(1)},${y(h.fuelL).toFixed(1)}`).join(' L');
  let s = [0, cap / 2, cap].map((v) => `<line x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}" stroke="#d9dfdc"/><text x="${l - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('');
  const first = new Date(t0); first.setMinutes(0, 0, 0);
  for (let k = first.getTime() + 3_600_000; k < t1; k += 3_600_000)
    if (new Date(k).getHours() % 3 === 0 && x(k) > l + 16 && x(k) < W - 22) s += `<text x="${x(k)}" y="${H - 5}" text-anchor="middle">${clock(k)}</text>`;
  s += `<path d="M${x(hist[0].ts)},${y(0)} L${pts} L${x(t1)},${y(0)}Z" fill="#1b7f6e" opacity=".12"/><path d="M${pts}" fill="none" stroke="#1b7f6e" stroke-width="2" stroke-linejoin="round"/>`;
  const tip = $('tip');
  if (hover !== null) {
    const h = hist.reduce((a, c) => (Math.abs(x(c.ts) - hover) < Math.abs(x(a.ts) - hover) ? c : a));
    const hx = x(h.ts);
    s += `<line x1="${hx}" x2="${hx}" y1="${t}" y2="${H - b}" stroke="#56645f"/><circle cx="${hx}" cy="${y(h.fuelL)}" r="5" fill="#1b7f6e" stroke="#fff" stroke-width="2"/>`;
    set(tip, `${clock(h.ts)}: ${Math.round(h.fuelL)} L`);
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(hx - tip.offsetWidth / 2, 0), W - tip.offsetWidth)}px`;
  } else tip.hidden = true;
  svg.innerHTML = s;
}
addEventListener('resize', () => { drawChart(); map.invalidateSize(); });

/* ---------- live updates ---------- */
function fit() {
  const pts = state.trucks.filter((t) => t.last).map((t) => [t.last.lat, t.last.lon]);
  if (pts.length) { map.fitBounds(pts, { padding: [50, 50], maxZoom: 12 }); fitted = true; }
}
function draw() {
  state.trucks.forEach(drawMarker);
  if (selected) drawDetail(); else drawList();
  drawAlerts();
}
const es = new EventSource('/api/stream');
let ever = false;
es.onmessage = (e) => {
  state = JSON.parse(e.data);
  set($('mode'), state.demo ? `Demo with simulated trucks, time runs ${state.speedup}× faster` : '');
  set($('conn'), `Live, ${clock(state.now)}`);
  $('conn').classList.remove('lost');
  draw();
  if (!fitted) fit();
};
es.onopen = () => { if (ever && selected) loadHistory(); ever = true; };
es.onerror = () => { $('conn').textContent = 'Connection lost, retrying…'; $('conn').classList.add('lost'); };
