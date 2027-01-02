// The same page at /simple is a test version: no map, live location, zones, reports or service. Its styles are at the end of style.css.
const SIMPLE = location.pathname === '/simple', HOMEPAGE = SIMPLE ? '/simple' : '/';
document.body.classList.toggle('simple', SIMPLE);
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const set = (el, v) => { if (el.textContent !== String(v)) el.textContent = v; };
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const clockSec = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const pctOf = (t) => (fuelOf(t) === null ? 0 : (fuelOf(t) / t.tankL) * 100);
const routeOf = (t) => (t.route ? `${t.route.from} → ${t.route.to}` : 'No route');
const STATUS = { moving: 'Moving', stopped: 'Stopped', offline: 'Offline', nodata: 'No GPS yet' };
const toTop = () => { for (const id of SIMPLE ? ['detail', 'person'] : ['panel']) $(id).scrollTop = 0; };
const statusText = (t) => (SIMPLE ? (t.driverId ? 'With a driver' : 'Free') : STATUS[t.status]);
const statusClass = (t) => `st ${SIMPLE ? (t.driverId ? 'moving' : 'stopped') : t.status}`;
// The server works in litres and kilometres; the page shows US gallons and miles.
const MILE = 1.609344, toMi = (km) => km / MILE, mph = (kmh) => `${Math.round(toMi(kmh))} mph`;
const fuelOf = (t) => t.last?.fuelL ?? t.level?.l ?? null; // from the sensor, or the newest level typed in
const nameOf = (t) => [t.year, t.model].filter(Boolean).join(' ');
const title = (t) => (/^\d+$/.test(t.plate) ? `Truck ${t.plate}` : t.plate);
const toGal = (l) => l / 3.785412;
const gal = (l) => (l == null ? 'not entered' : `${Math.round(toGal(l)).toLocaleString('en-US')} gal`);
const L_PER_100KM = 33; // used only for the rough range estimate

let state = { gone: { trucks: [], drivers: [] }, trucks: [], alerts: [], zones: [], services: [], drivers: [], now: 0 };
let filter = 'all', selected = null, hist = [], lastAlert = null, tab = 'trucks', follow = false;

/* ---------- map: to switch to Yandex or Kakao, this is the part to replace ---------- */
const HOME = [[24.5, -125], [49.5, -66.5]]; // default view: the USA (south-west and north-east corners)
const map = L.map('map').fitBounds(HOME);
if (!SIMPLE) L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const trail = L.polyline([], { color: '#00463c', weight: 4, opacity: 0.75 }).addTo(map);
const markers = new Map();
const glide = (on) => map.getContainer().classList.toggle('glide', on);
map.on('zoomstart', () => glide(false)).on('zoomend', () => setTimeout(() => glide(true), 80));
glide(true);
map.on('dragstart', () => { follow = false; }); // let the user look around; choosing a truck follows it again
const sizeTrucks = () => { const z = map.getZoom(); map.getContainer().style.setProperty('--tk', `${z < 7 ? 52 : z < 12 ? 64 : 92}px`); map.getContainer().classList.toggle('far', z < 8); };
map.on('zoomend', sizeTrucks); sizeTrucks();

// Rows and markers are drawn once and then updated. When a truck or driver is changed or removed, they are drawn again.
const looks = (x) => [x.plate, x.model, x.tankL, x.defL, x.type, x.color, x.name, x.phone, x.company, x.year, x.vin].join('|');
function dropOld() {
  for (const [map, list, away] of [[rows, state.trucks, (r) => r.li.remove()], [driverRows, state.drivers, (r) => r.li.remove()], [markers, state.trucks, (m) => m.remove()]]) {
    const now = new Map(list.map((x) => [x.id, looks(x)]));
    for (const [id, r] of map) if (r.looks !== now.get(id)) { away(r); map.delete(id); }
  }
}
function drawMarker(t) {
  if (SIMPLE || !t.last) return;
  let m = markers.get(t.id);
  if (!m) {
    m = L.marker([t.last.lat, t.last.lon], {
      title: t.plate, alt: t.plate,
      icon: L.divIcon({ className: 'mk', iconSize: [36, 36], html: `<svg viewBox="-50 -50 100 100">${topView(t)}</svg><span><b class="st"></b>${esc(t.plate)}</span>` }),
    }).addTo(map).on('click', (e) => (tool ? toolClick(e.latlng) : pressTruck(t.id)));
    m.looks = looks(t);
    markers.set(t.id, m);
  }
  m.setLatLng([t.last.lat, t.last.lon]);
  const el = m.getElement();
  el.querySelector('.turn').style.transform = `rotate(${t.last.heading}deg)`;
  el.querySelector('.st').className = `st ${t.status}`;
  el.classList.toggle('offline', t.status === 'offline');
  el.classList.toggle('low', t.low);
  el.classList.toggle('sel', t.id === selected);
  m.setZIndexOffset(t.id === selected ? 1000 : 0);
}

/* ---------- truck list ---------- */
const NOTANK = { notank: ['No tank size', (t) => !t.tankL] };
const FILTERS = SIMPLE ? { all: ['All', () => true], taken: ['With a driver', (t) => t.driverId], free: ['Free', (t) => !t.driverId], low: ['Low fuel', (t) => t.low], ...NOTANK } : {
  all: ['All', () => true], moving: ['Moving', (t) => t.status === 'moving'], stopped: ['Stopped', (t) => t.status === 'stopped'],
  low: ['Low fuel', (t) => t.low], offline: ['Offline', (t) => t.status === 'offline' || t.status === 'nodata'], ...NOTANK,
};
$('filters').innerHTML = Object.keys(FILTERS).map((k) => `<button data-k="${k}" id="f-${k}"></button>`).join('');
$('filters').onclick = (e) => { const k = e.target.dataset.k; if (k) { filter = k; drawList(); } };
$('search').oninput = $('company').onchange = () => drawList();
if (SIMPLE) $('search').placeholder = 'Search number, driver, model or VIN';

// Finds text anywhere, and lets plates be typed without spaces.
const matches = (text, plate, q) => text.toLowerCase().includes(q) || (/\d/.test(q) && plate.toLowerCase().replace(/\s/g, '').includes(q.replace(/\s/g, '')));
// An exact number comes first, then numbers that start with what was typed: "9" finds truck 9 before 39 or 2619.
const rank = (plate, q) => { const p = plate.toLowerCase().replace(/\s/g, ''), s = q.replace(/\s/g, ''); return !s ? 0 : p === s ? -2 : p.startsWith(s) ? -1 : 0; };
const rows = new Map();
let companyKey = '';
function drawCompanies() {
  const names = [...new Set(state.trucks.map((t) => t.company || ''))].sort(), key = names.map((n) => `${n}${state.trucks.filter((t) => (t.company || '') === n).length}`).join('|');
  if (key === companyKey) return;
  companyKey = key;
  const was = $('company').value;
  $('company').innerHTML = `<option value="*">All companies</option>${names.map((n) => `<option value="${esc(n)}">${esc(n || 'No company')} (${state.trucks.filter((t) => (t.company || '') === n).length})</option>`).join('')}`;
  $('company').value = names.includes(was) ? was : '*';
  $('company').hidden = names.length < 2;
}
function drawList() {
  drawCompanies();
  const company = $('company').value, mine = state.trucks.filter((t) => company === '*' || (t.company || '') === company);
  if (filter === 'notank' && !mine.some(NOTANK.notank[1])) filter = 'all';
  $('f-notank').hidden = !mine.some(NOTANK.notank[1]);
  const gaps = state.trucks.filter((t) => !t.tankL).length, def = state.trucks.filter((t) => t.defL == null).length;
  $('fill-tanks').hidden = !gaps && !def; set($('fill-tanks'), gaps ? `Enter missing tank sizes (${gaps})` : `Enter DEF tank sizes (${def})`);
  for (const [k, [name, fn]] of Object.entries(FILTERS)) {
    set($(`f-${k}`), `${name} ${mine.filter(fn).length}`);
    $(`f-${k}`).setAttribute('aria-pressed', k === filter);
  }
  const q = $('search').value.trim().toLowerCase();
  let shown = 0;
  for (const t of state.trucks) {
    let r = rows.get(t.id);
    if (!r) {
      const li = document.createElement('li');
      li.innerHTML = `<button><div class="top"><span class="plate">${esc(title(t))}</span><span class="st"></span></div>
        <div class="mid"><div>${t.company ? `<div class="sub">${esc(t.company)}</div>` : ''}<div class="sub route"></div><div class="sub who"></div><div class="sub${t.tankL ? '' : ' need'}">Diesel tank ${gal(t.tankL)}${t.defL == null ? '' : `, DEF ${gal(t.defL)}`}</div></div>${sideView(t)}</div>
        <div class="fuel"><div class="bar"><i></i></div><b></b></div></button>`;
      li.firstChild.onclick = () => select(t.id);
      const after = state.trucks.slice(state.trucks.indexOf(t) + 1).map((x) => rows.get(x.id)?.li).find(Boolean);
      $('list').insertBefore(li, after ?? null);
      r = { li, st: li.querySelector('.st'), route: li.querySelector('.route'), who: li.querySelector('.who'), bar: li.querySelector('i'), txt: li.querySelector('.fuel b'), fuel: li.querySelector('.fuel'), looks: looks(t) };
      rows.set(t.id, r);
    }
    const hit = mine.includes(t) && FILTERS[filter][1](t) && matches(`${t.plate} ${t.driver} ${nameOf(t)} ${t.company ?? ''} ${t.vin ?? ''} ${SIMPLE ? '' : routeOf(t)}`, t.plate, q);
    r.li.hidden = !hit; r.li.style.order = rank(t.plate, q);
    shown += hit;
    r.li.classList.toggle('low', t.low);
    r.li.classList.toggle('open', t.id === selected);
    r.st.className = statusClass(t);
    set(r.st, !SIMPLE && t.status === 'moving' ? mph(t.last.speed) : statusText(t));
    set(r.route, routeOf(t)); set(r.who, [t.driver, nameOf(t)].filter(Boolean).join(', '));
    r.bar.style.width = `${pctOf(t)}%`;
    r.fuel.hidden = !t.tankL; set(r.txt, `${fuelOf(t) === null ? '–' : Math.round(toGal(fuelOf(t)))} / ${gal(t.tankL)}`);
  }
  $('empty').hidden = shown > 0;
}

/* ---------- driver list ---------- */
const driverRows = new Map();
const scoreText = (t) => (t.score === null ? 'Safety score: not enough driving yet' : `Safety score ${t.score.toFixed(1)} of 10`);
$('driver-search').oninput = () => drawDrivers();
function drawDrivers() {
  const q = $('driver-search').value.trim().toLowerCase();
  let shown = 0;
  const sorted = [...state.drivers].sort((a, b) => a.name.localeCompare(b.name));
  for (const [i, d] of sorted.entries()) {
    let r = driverRows.get(d.id);
    if (!r) {
      const li = document.createElement('li');
      li.innerHTML = `<button><div class="top"><span class="plate">${esc(d.name)}</span><span class="st"></span></div>
        <div class="in"></div><div class="sub">Phone ${esc(d.phone || 'not entered')}</div><div class="score"></div><div class="pays"></div></button>`;
      li.firstChild.onclick = () => openPerson(d.id);
      $('driver-list').insertBefore(li, sorted.slice(i + 1).map((x) => driverRows.get(x.id)?.li).find(Boolean) ?? null);
      r = { li, st: li.querySelector('.st'), truck: li.querySelector('.in'), score: li.querySelector('.score'), pay: li.querySelector('.pays'), looks: looks(d) };
      driverRows.set(d.id, r);
    }
    const t = state.trucks.find((x) => x.id === d.truckId), hit = matches(`${d.name} ${t?.plate ?? ''}`, t?.plate ?? '', q) && (payFilter === 'all' || payKind(d) === payFilter);
    paint(r.pay, d);
    r.li.hidden = !hit;
    shown += hit;
    r.st.className = t ? statusClass(t) : 'st nodata'; r.li.classList.toggle('open', person?.id === d.id);
    set(r.st, t ? (SIMPLE ? 'Has a truck' : STATUS[t.status]) : 'Off duty'); set(r.truck, t ? `Truck ${t.plate}` : 'No truck right now');
    set(r.score, scoreText(d)); r.score.classList.toggle('poor', d.score !== null && d.score < 7);
  }
  set($('driver-count'), q || payFilter !== 'all' ? `${shown} of ${state.drivers.length} drivers` : `${state.drivers.length} drivers`);
  $('driver-empty').hidden = shown > 0;
}

/* ---------- alerts ---------- */
const alertText = (a) => ({
  drain: ['Possible fuel theft', `${gal(a.litres)} gone, more than driving explains`],
  refuel: ['Refuelled', `${gal(a.litres)} added`],
  low: ['Low fuel', `${gal(a.litres)} left`],
  offline: ['No signal', 'Nothing received for 15 minutes'],
  speeding: ['Speeding', `${mph(a.speed)}, limit ${mph(a.limit)}`],
  enter: ['Entered zone', a.zone],
  leave: ['Left zone', a.zone],
  stop: ['Long stop', `Not moved for ${a.minutes} minutes`],
  service: ['Service due', a.service],
}[a.type]);
const ALERT_FILTERS = { all: ['All', null], fuel: ['Fuel', ['drain', 'refuel', 'low']], driving: ['Speeding', ['speeding']], zones: ['Zones', ['enter', 'leave']], other: ['Other', ['offline', 'stop', 'service']] };
let alertFilter = 'all';
$('alert-filters').innerHTML = Object.entries(ALERT_FILTERS).map(([k, [n]]) => `<button data-k="${k}" aria-pressed="${k === 'all'}">${n}</button>`).join('');
$('alert-filters').onclick = (e) => {
  if (!e.target.dataset.k) return;
  alertFilter = e.target.dataset.k;
  for (const b of $('alert-filters').children) b.setAttribute('aria-pressed', b === e.target);
  drawAlerts();
};
let alertKey = '';
function drawAlerts() {
  const key = alertFilter + state.alerts.map((a) => `${a.id}:${Math.round(a.litres ?? a.speed ?? 0)}`).join();
  if (key === alertKey) return;
  alertKey = key;
  $('alert-list').innerHTML = state.alerts.filter((a) => !SIMPLE || ALERT_FILTERS.fuel[1].includes(a.type)).filter((a) => ALERT_FILTERS[alertFilter][1]?.includes(a.type) ?? true).map((a) => {
    const [k, d] = alertText(a), t = state.trucks.find((x) => x.id === a.truckId);
    return `<li><button class="${a.type}" data-id="${esc(a.truckId)}"><div class="top"><span class="kind">${k}</span><span class="sub">${clock(a.ts)}</span></div>
      <div>${esc(t?.plate)}: ${esc(d)}</div></button></li>`;
  }).join('') || '<li class="none">No alerts of this kind.</li>';
  const top = state.alerts[0]?.id ?? 0;
  if (lastAlert !== null) {
    const theft = state.alerts.find((a) => a.id > lastAlert && a.type === 'drain');
    if (theft) toast(`Possible fuel theft: ${state.trucks.find((x) => x.id === theft.truckId).plate}`);
  }
  lastAlert = top;
}
$('alert-list').onclick = (e) => { const b = e.target.closest('button'); if (b) select(b.dataset.id); };
let toastTimer;
function toast(msg) { set($('toast'), msg); $('toast').hidden = false; $('toast').classList.remove('ok'); clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 8000); }
const BACK = { trucks: 'All trucks', drivers: 'All drivers', alerts: 'All alerts', zones: 'All zones', reports: 'Back to the report', service: 'Back to service', settings: 'Back to settings', users: 'Back to users' };
const TABS = Object.keys(BACK);
for (const n of TABS) $(`tab-${n}`).onclick = () => {
  if (person) person = null;
  if (selected) close();
  tab = n;
  toTop(); $('overview').scrollTop = 0;
  for (const m of TABS) { $(m).hidden = m !== n; $(`tab-${m}`).setAttribute('aria-pressed', m === n); }
  onTab();
};

/* ---------- one truck ---------- */
async function select(id) {
  endReplay();
  selected = id; hist = []; hover = null;
  const t = state.trucks.find((x) => x.id === id);
  person = null;
  $('detail').innerHTML = `<button class="back" id="back">← ${BACK[tab]}</button>
    <div class="top"><h2>${esc(title(t))}</h2><span class="st" id="d-st"></span></div>${t.company ? `<div class="sub">${esc(t.company)}</div>` : ''}<div class="sub" id="d-route"></div>
    ${t.tankL ? '' : `<p class="gap need">The diesel tank size is not entered yet. Drivers can take this truck after it is.${isManager() ? ' <button class="tlink" id="add-tank">Enter the size</button>' : ''}</p>`}
    <div${SIMPLE ? '' : ' title="Double-click to open the list"'}>${sideView(t)}</div>
    ${t.last || !t.tankL ? '' : `<p class="gap">${SIMPLE ? 'No fuel sensor is connected to this truck.' : 'No GPS tracker is connected to this truck.'} The level comes from what is typed in at each handover.</p>`}
    <div id="d-tank" hidden><svg class="tank" viewBox="0 0 360 120" role="img" aria-label="Fuel tank level">
      <defs><clipPath id="tc"><rect x="6" y="14" width="348" height="98" rx="26"/></clipPath>
      <linearGradient id="sh" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".45"/><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient></defs>
      <rect x="282" y="3" width="36" height="14" rx="3" fill="#56645f"/>
      <g clip-path="url(#tc)"><rect width="360" height="120" fill="#dfe6e3"/><rect id="d-fill" width="360" height="98" y="112"/><rect width="360" height="120" fill="url(#sh)"/></g>
      <rect x="6" y="14" width="348" height="98" rx="26" fill="none" stroke="#56645f" stroke-width="3"/>
      <path d="M90 14v98M270 14v98" stroke="#56645f" stroke-width="5" opacity=".55"/></svg>
    <div class="big"><span id="d-l"></span> <small>of ${gal(t.tankL)}, <span id="d-p"></span></small></div><p class="sub" id="d-when"></p></div>
    ${peopleHtml(t)}
    <h3>Truck details</h3>${isManager() ? '<div class="acts"><button id="edit-truck">Change or remove truck</button></div>' : ''}
    <dl><div><dt>Diesel tank capacity</dt><dd>${gal(t.tankL)}</dd></div><div><dt>DEF tank capacity</dt><dd>${gal(t.defL)}</dd></div><div><dt>DEF level</dt><dd id="d-def"></dd></div><div><dt>Model</dt><dd>${esc(nameOf(t) || '–')}</dd></div>${t.vin ? `<div><dt>VIN</dt><dd class="vin">${esc(t.vin)}</dd></div>` : ''}<div class="gps"><dt>Speed</dt><dd id="d-sp"></dd></div><div><dt>Range left (rough)</dt><dd id="d-r"></dd></div>
      <div><dt>Driver</dt><dd id="d-dr"></dd></div><div><dt>Phone</dt><dd id="d-ph"></dd></div>
      <div class="gps"><dt>Last signal</dt><dd id="d-t"></dd></div>
      <div><dt>Odometer</dt><dd id="d-o"></dd></div><div class="gps"><dt>Truck safety score (7 days)</dt><dd id="d-s"></dd></div></dl>
    ${!t.last ? '' : `<div class="gps">${replayHtml()}</div>
    <h3>Fuel in the last 12 hours (gallons)</h3><div id="chart"><svg id="plot" role="img" aria-label="Fuel level over the last 12 hours"></svg><div id="tip" hidden></div></div>
    <details id="tbl"><summary>Show as table</summary><table><thead><tr><th>Time</th><th>Fuel</th>${SIMPLE ? '' : '<th>Speed</th>'}</tr></thead><tbody id="d-rows"></tbody></table></details>`}
    ${t.demo && isManager() ? '<button class="steal" id="steal">Simulate fuel theft on this truck</button>' : ''}`;
  toTop();
  $('back').onclick = close;
  if (t.last) wireReplay();
  wirePeople(); loadPeople(); layout();
  if (t.last) {
    $('tbl').ontoggle = drawTable;
    $('plot').onpointermove = (e) => { hover = e.offsetX; drawChart(); };
    $('plot').onpointerleave = () => { hover = null; drawChart(); };
  }
  if ($('steal')) $('steal').onclick = async (e) => {
    const b = e.target;
    b.disabled = true;
    const res = await fetch('/api/demo/steal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ truckId: id }) }).catch(() => null);
    b.textContent = res?.ok ? 'Theft started. An alert should appear within 30 seconds' : 'That did not work. Try again';
    setTimeout(() => { b.disabled = false; b.textContent = 'Simulate fuel theft on this truck'; }, 20000);
  };
  $('back').focus({ preventScroll: true });
  if (!SIMPLE && t.last) map.setView([t.last.lat, t.last.lon], Math.max(map.getZoom(), 14));
  follow = !SIMPLE;
  draw();
  await loadHistory();
}
function leaveTruck() { endReplay(); selected = null; hist = []; trail.setLatLngs([]); $('detail').innerHTML = ''; }
function close(stay) {
  const id = selected;
  leaveTruck(); toTop();
  layout(); draw(); if (stay !== true && !SIMPLE) map.fitBounds(HOME);
  rows.get(id)?.li.firstChild.focus({ preventScroll: stay === true });
}
// Pressing a truck picture a second time brings the list back; the map stays where it is.
// The first press moves the map, so the second of a quick pair can land beside the truck.
let pressed = 0;
const quick = () => Date.now() - pressed < 600;
function pressTruck(id) {
  if (id === selected && !$('detail').hidden) { close(true); return; }
  pressed = Date.now(); select(id);
}
map.on('click', () => { if (!tool && selected && quick()) close(true); });
map.getContainer().addEventListener('dblclick', (e) => { if (!tool && (quick() || e.target.closest('.mk'))) e.stopImmediatePropagation(); }, true);
$('detail').addEventListener('dblclick', (e) => { if (e.target.closest('svg.side') && !$('overview').offsetParent) close(true); });
addEventListener('keydown', (e) => { if (e.key !== 'Escape' || $('editor').open) return; if (tool) setTool(null); else if (person) closePerson(); else if (selected) close(); });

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
  $('d-st').className = statusClass(t);
  set($('d-def'), t.last?.defPct == null ? 'No sensor' : `${Math.round(t.last.defPct)}%`);
  set($('d-dr'), t.driver); set($('d-ph'), t.phone || '–');
  set($('d-st'), statusText(t)); set($('d-route'), routeOf(t));
  set($('d-o'), `${Math.round(toMi(t.odometer)).toLocaleString('en-US')} mi`);
  set($('d-s'), t.score === null ? '–' : `${t.score.toFixed(1)} of 10`);
  const p = pctOf(t);
  $('d-tank').hidden = fuelOf(t) === null;
  $('d-fill').setAttribute('y', 112 - (98 * p) / 100);
  $('d-fill').setAttribute('fill', t.low ? '#c93a20' : '#1b7f6e');
  set($('d-l'), gal(fuelOf(t))); set($('d-p'), `${Math.round(p)}%`); set($('d-when'), t.level ? `Typed in ${day(t.level.at)}` : '');
  if (!t.last) { for (const k of ['d-sp', 'd-r', 'd-t']) set($(k), '–'); return; }
  if (!$('tbl')) return void select(t.id); // the first signal from this truck: draw the full page
  set($('d-sp'), t.status === 'offline' ? 'Unknown' : mph(t.last.speed));
  set($('d-r'), `about ${Math.round(toMi(t.last.fuelL / L_PER_100KM) * 10) * 10} mi`);
  set($('d-t'), clockSec(t.last.ts));
  if (follow && !map.getBounds().pad(-0.25).contains([t.last.lat, t.last.lon])) map.panTo([t.last.lat, t.last.lon]);
  if (hist.length && t.last.ts > hist.at(-1).ts) {
    // keep one point per two minutes, plus the newest reading
    if (hist.length > 1 && hist.at(-1).ts - hist.at(-2).ts < 120_000) hist.pop();
    hist.push(t.last);
    while (hist[0].ts < t.last.ts - 43_200_000) hist.shift();
  }
  if (!replay) trail.setLatLngs(hist.map((x) => [x.lat, x.lon]));
  drawChart(); drawTable();
}
let tableKey = '';
function drawTable() {
  if (!$('tbl')?.open) { tableKey = ''; return; }
  const pick = hist.filter((_, i) => i % 15 === 0).reverse();
  const key = selected + pick.map((x) => x.ts);
  if (key === tableKey) return;
  tableKey = key;
  $('d-rows').innerHTML = pick.map((x) => `<tr><td>${clock(x.ts)}</td><td>${gal(x.fuelL)}</td>${SIMPLE ? '' : `<td>${mph(x.speed)}</td>`}</tr>`).join('');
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
  let s = [0, cap / 2, cap].map((v) => `<line x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}" stroke="#d9dfdc"/><text x="${l - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(toGal(v))}</text>`).join('');
  const first = new Date(t0); first.setMinutes(0, 0, 0);
  for (let k = first.getTime() + 3_600_000; k < t1; k += 3_600_000)
    if (new Date(k).getHours() % 3 === 0 && x(k) > l + 16 && x(k) < W - 22) s += `<text x="${x(k)}" y="${H - 5}" text-anchor="middle">${clock(k)}</text>`;
  s += `<path d="M${x(hist[0].ts)},${y(0)} L${pts} L${x(t1)},${y(0)}Z" fill="#1b7f6e" opacity=".12"/><path d="M${pts}" fill="none" stroke="#1b7f6e" stroke-width="2" stroke-linejoin="round"/>`;
  const tip = $('tip');
  if (hover !== null) {
    const h = hist.reduce((a, c) => (Math.abs(x(c.ts) - hover) < Math.abs(x(a.ts) - hover) ? c : a));
    const hx = x(h.ts);
    s += `<line x1="${hx}" x2="${hx}" y1="${t}" y2="${H - b}" stroke="#56645f"/><circle cx="${hx}" cy="${y(h.fuelL)}" r="5" fill="#1b7f6e" stroke="#fff" stroke-width="2"/>`;
    set(tip, `${clock(h.ts)}: ${gal(h.fuelL)}`);
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(hx - tip.offsetWidth / 2, 0), W - tip.offsetWidth)}px`;
  } else tip.hidden = true;
  svg.innerHTML = s;
}
addEventListener('resize', () => { drawChart(); map.invalidateSize(); });

/* ---------- live updates ---------- */
function draw() {
  dropOld();
  if (selected && !state.trucks.some((t) => t.id === selected)) { leaveTruck(); layout(); } // someone else removed it
  state.trucks.forEach(drawMarker);
  if (selected) drawDetail();
  if (!selected || SIMPLE) { drawList(); drawDrivers(); }
  drawAlerts(); drawExtra();
}
// After the first message only what changed arrives.
function takeChanges({ now, set: keys, trucks = [], ids }) {
  const byId = new Map([...state.trucks, ...trucks].map((t) => [t.id, t]));
  state = { ...state, ...keys, now, trucks: (ids ?? state.trucks.map((t) => t.id)).map((id) => byId.get(id)).filter(Boolean) };
}
let ever = false;
function connect() { // called once everything is ready
  const es = new EventSource('/api/stream');
  es.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.patch) takeChanges(m); else state = m;
    set($('mode'), SIMPLE ? 'Test version without the map' : state.demo ? state.trucks.some((t) => !t.demo) ? 'Some trucks are samples' : 'Demo with simulated trucks, moving in real time' : '');
    set($('conn'), `Live, ${clockSec(state.now)}`);
    $('conn').classList.remove('lost');
    $('storage').hidden = state.storage === 'ok';
    set($('storage'), state.storage === 'failed' ? 'The database is not answering. New changes are not being saved right now.' : 'No database is connected. Changes will be lost when the site restarts.');
    draw();
  };
  es.onopen = () => { if (ever && selected) loadHistory(); ever = true; };
  es.onerror = async () => { $('conn').textContent = 'Connection lost, retrying…'; $('conn').classList.add('lost');
    if ((await fetch('/api/me').catch(() => null))?.status === 401) location.replace(HOMEPAGE); // signed out or removed
  };
}
