// Who drove which truck, how each handover went, and who may sign in.
// Loaded after features.js and uses the helpers there and in app.js.
let me = null;            // the signed-in user
let person = null;        // { id, truckId } while a driver's page is open; truckId limits it to one truck
let personShifts = [];
const isManager = () => me?.role === 'manager';
const driverOf = (id) => state.drivers.find((d) => d.id === id);
const goneDriver = (id) => state.gone.drivers.find((d) => d.id === id);
const signed = (l) => `${l > 0 ? '+' : l < 0 ? '−' : ''}${Math.abs(toGal(l)).toFixed(0)} gal`;
const getShifts = (q) => api('GET', `/api/shifts?${new URLSearchParams(q)}`);

/* ---------- the people list inside a truck ---------- */
async function loadPeople() {
  const id = selected;
  if (!id) return;
  let shifts;
  try { shifts = await getShifts({ truck: id }); } catch (err) { if (id === selected) $('people').innerHTML = `<li class="none">${esc(err.message)}</li>`; return; }
  if (id !== selected) return;
  const by = new Map();
  for (const s of shifts) { // newest first
    const x = by.get(s.driverId) ?? by.set(s.driverId, { ...s, turns: 0, km: 0 }).get(s.driverId);
    x.turns++; x.km += s.kmTo - s.kmFrom;
  }
  $('people').innerHTML = [...by.values()].map((x) => `<li><button data-person="${esc(x.driverId)}"><span class="top"><b>${esc(x.driver)}</b><span class="${x.to === null ? 'now' : 'sub'}">${x.to === null ? 'Driving now' : `Dropped it ${day(x.to)}`}</span></span>
    <span class="sub">${x.turns === 1 ? '1 turn' : `${x.turns} turns`}${x.manual ? '' : `, ${kmText(x.km)}`}, ${x.measured ? `last fuel change ${signed(x.fuelTo - x.fuelFrom)}` : `took it with ${gal(x.fuelFrom)}`}</span></button></li>`).join('') || '<li class="none">Nobody has driven this truck in the stored period.</li>';
  if ($('dr-sel')) $('dr-sel').innerHTML = `<option value="">No driver (drop the truck)</option>${state.drivers.map((d) => `<option value="${esc(d.id)}"${d.truckId === id ? ' selected' : ''}>${esc(d.name)}${d.truckId && d.truckId !== id ? `, now in ${esc(plateOf(d.truckId))}` : ''}</option>`).join('')}`;
}
const peopleHtml = (t) => `<h3>People who drove this truck</h3><ul id="people" class="people"></ul>
  ${isManager() ? `<button class="main wide" id="dr-drop">Drop this truck</button><div class="rp" id="dr-form"><select id="dr-sel" aria-label="Driver of this truck"></select><button id="dr-save">Change driver</button></div>${t.last ? '' : `<div id="dr-levels"><p class="sub">No GPS on this truck yet, so enter the levels when a driver takes it.</p><div class="two"><label>Diesel at pick-up, % <input id="dr-diesel" type="number" min="0" max="100" step="any" inputmode="decimal"></label><label>DEF at pick-up, % <input id="dr-def" type="number" min="0" max="100" step="any" inputmode="decimal"></label></div></div>`}<p id="dr-msg" class="msg" role="status"></p>` : ''}`;
function wirePeople() {
  $('people').onclick = (e) => { const b = e.target.closest('button'); if (b) openPerson(b.dataset.person, selected); };
  if ($('dr-drop')) $('dr-drop').onclick = async () => {
    const t = state.trucks.find((x) => x.id === selected);
    if (!t.driverId) return say('dr-msg', 'Nobody has this truck right now.', true);
    await openPerson(t.driverId, t.id);
    const open = personShifts?.find((s) => s.to === null);
    if (open) openDrop(open.id);
  };
  if ($('dr-save')) $('dr-save').onclick = async () => {
    const id = selected, d = driverOf($('dr-sel').value);
    if (d?.truckId && d.truckId !== id && !confirm(`${d.name} is now in ${plateOf(d.truckId)} and will be recorded as dropping that truck. Continue?`)) return;
    const level = (k) => ($(k)?.value ? Number($(k).value) : undefined), levels = { dieselPct: level('dr-diesel'), defPct: level('dr-def') };
    try { await api('POST', `/api/trucks/${encodeURIComponent(id)}/driver`, { driverId: d?.id ?? null, ...levels }); if (id === selected) { for (const k of ['dr-diesel', 'dr-def']) if ($(k)) $(k).value = ''; say('dr-msg', 'Handover saved.'); loadPeople(); } }
    catch (err) { if (id === selected) say('dr-msg', err.message, true); }
  };
}

/* ---------- one person ---------- */
async function openPerson(id, truckId = null) {
  person = { id, truckId }; personShifts = null; dropOpen = null;
  layout(); drawPerson();
  toTop();
  $('p-back').focus({ preventScroll: true });
  await loadPerson();
}
async function loadPerson() {
  const p = person;
  try { const list = await getShifts({ driver: p.id, ...(p.truckId ? { truck: p.truckId } : {}) }); if (person === p) { personShifts = list; drawPerson(); } }
  catch (err) { if (person === p) $('p-turns').innerHTML = `<li class="none">${esc(err.message)}</li>`; }
}
function closePerson() {
  const p = person;
  person = null; dropOpen = null; layout(); draw();
  toTop();
  if (selected) $('people').querySelector(`[data-person="${CSS.escape(p.id)}"]`)?.focus();
  else driverRows.get(p.id)?.li.firstChild.focus();
}
function turnCard(s) {
  const t = truckOf(s.truckId), here = state.trucks.includes(t), pct = (l) => `${Math.round((l / t.tankL) * 100)}%`, km = s.kmTo - s.kmFrom, diff = s.fuelTo - s.fuelFrom, open = s.to === null;
  let next = '';
  if (s.next) {
    const lost = s.fuelTo - s.next.fuelL, who = `${esc(s.next.driver)} took it ${day(s.next.from)} with ${gal(s.next.fuelL)}`;
    next = lost > 15 ? `<p class="gap warn"><b>${gal(lost)} missing</b> before the next driver. ${who}.</p>` : lost < -15 ? `<p class="gap">Refuelled by ${gal(-lost)} while waiting. ${who}.</p>` : `<p class="gap">No fuel missing. ${who}.</p>`;
  }
  return `<li class="turn-card" data-turn="${esc(s.id)}">${person.truckId ? '' : `${here ? `<button class="tlink" data-truck="${esc(t.id)}">Truck ${esc(t.plate)}</button>` : `<b>Truck ${esc(t.plate)}</b> <span class="sub">(removed)</span>`}`}
    <div class="hand"><div><span class="sub">Took it</span><b>${gal(s.fuelFrom)}</b><span class="sub">${pct(s.fuelFrom)} full</span><span>${day(s.from)}</span><span class="sub">${SIMPLE ? '' : esc(placeName(s.atFrom))}</span></div>
      <div class="diff"><span class="sub">Difference</span>${s.measured ? `<b class="${diff < 0 ? 'down' : 'up'}">${signed(diff)}</b>` : '<b>–</b>'}</div>
      <div><span class="sub">${open ? 'Still driving' : 'Dropped it'}</span><b>${s.measured ? gal(s.fuelTo) : '–'}</b><span class="sub">${s.measured ? `${pct(s.fuelTo)} full` : 'Not entered yet'}</span><span>${open ? 'Now' : day(s.to)}</span><span class="sub">${SIMPLE ? '' : esc(placeName(s.atTo))}</span></div></div>
    ${s.manual ? '<p class="sub">No GPS on this truck: the levels were typed in by hand.</p>' : `<dl><div><dt>Used for driving</dt><dd>${gal(s.usedL)}</dd></div><div><dt>Refuelled</dt><dd>${gal(s.refuelL)}</dd></div>
      <div><dt>Possible theft</dt><dd${s.drainL ? ' class="down"' : ''}>${gal(s.drainL)}</dd></div><div><dt>Distance</dt><dd>${kmText(km)}</dd></div></dl>`}${next}<div class="charge">${chargeHtml(s)}</div></li>`;
}
function drawPerson() {
  const d = driverOf(person.id) ?? { ...goneDriver(person.id), left: true, name: goneDriver(person.id)?.name ?? person.id, phone: goneDriver(person.id)?.phone, truckId: null, score: null, km: 0, due: 0, unchecked: 0 }, only = person.truckId;
  $('person').innerHTML = `<button class="back" id="p-back">← ${only ? esc(plateOf(only)) : BACK[tab]}</button>
    <h2>${esc(d.name)}</h2><div id="p-pay"></div><p class="sub">Phone ${esc(d.phone || 'not entered')}.${SIMPLE ? '' : ` ${scoreText(d)}.`}</p>${d.left ? '<p class="sub">This driver was removed from the list.</p>' : isManager() ? '<div class="acts"><button id="edit-driver">Change or remove driver</button></div>' : ''}
    <p>${d.truckId ? `Driving <button class="tlink" data-truck="${esc(d.truckId)}">${esc(plateOf(d.truckId))}</button> now` : 'Not in a truck right now'}</p>
    <h3>${only ? `Turns with truck ${esc(plateOf(only))}` : 'All turns'}</h3>${only ? '<div class="acts"><button id="p-all">Show all trucks</button></div>' : ''}
    <ul id="p-turns">${personShifts === null ? '<li class="none">Loading…</li>' : personShifts.map(turnCard).join('') || '<li class="none">No turns in the stored period.</li>'}</ul>`;
  paint($('p-pay'), d);
}
$('person').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'p-back') closePerson();
  else if (b.id === 'p-all') { if (selected) leaveTruck(); openPerson(person.id); }
  else if (b.dataset.truck) { person = null; select(b.dataset.truck); }
};
let peopleKey = '';
function drawPeople() { // refresh when somebody takes or drops a truck
  const key = state.trucks.map((t) => t.driverId).join();
  if (key === peopleKey) return;
  const first = !peopleKey;
  peopleKey = key;
  if (first) return;
  if (person) { if (!dropOpen) loadPerson(); } else if (selected) loadPeople();
}

/* ---------- users ---------- */
const ROLE = { manager: 'Manager, can change everything', viewer: 'Viewer, can only look' };
async function loadUsers() {
  try {
    const list = await api('GET', '/api/users');
    $('user-list').innerHTML = list.map((u) => `<li class="card" data-id="${esc(u.id)}" data-name="${esc(u.name)}"><b>${esc(u.name)}</b>${u.id === me.id ? ' (you)' : ''}<div class="sub">${ROLE[u.role]}</div>
      <div class="acts"><button data-act="renew">Give a new ID</button>${u.id === me.id ? '' : '<button class="del" data-act="remove">Remove</button>'}</div></li>`).join('');
  } catch (err) { say('user-msg', err.message, true); }
}
function showKey(u) {
  $('user-key').hidden = false;
  set($('user-key-name'), u.name); set($('user-key-id'), u.key);
}
$('user-form').onsubmit = async (e) => {
  e.preventDefault();
  try { showKey(await api('POST', '/api/users', { name: $('user-name').value, role: $('user-role').value })); $('user-name').value = ''; say('user-msg', ''); loadUsers(); }
  catch (err) { say('user-msg', err.message, true); }
};
$('user-copy').onclick = async () => { const ok = await navigator.clipboard?.writeText($('user-key-id').textContent).then(() => true, () => false); set($('user-copy'), ok ? 'Copied' : 'Select and copy it by hand'); setTimeout(() => set($('user-copy'), 'Copy'), 2500); };
$('user-list').onclick = async (e) => {
  const act = e.target.dataset.act, { id, name } = e.target.closest('li')?.dataset ?? {};
  if (!act) return;
  if (!confirm(act === 'renew' ? `Give ${name} a new ID? The old one stops working and ${id === me.id ? 'you' : 'they'} will need to sign in again.` : `Remove ${name}? They will be signed out right away.`)) return;
  try {
    if (act === 'renew') { showKey(await api('POST', `/api/users/${id}/renew`, {})); if (id === me.id) { say('user-msg', 'Write this ID down before you leave this page. You need it to sign in again.', true); return; } }
    else { await api('DELETE', `/api/users/${id}`); $('user-key').hidden = true; }
    say('user-msg', act === 'renew' ? '' : 'Removed.'); loadUsers();
  } catch (err) { say('user-msg', err.message, true); }
};

/* ---------- start ---------- */
$('sign-out').onclick = async () => { await api('POST', '/api/logout', {}).catch(() => {}); location.replace(HOMEPAGE); };
const start = () => api('GET', '/api/me').then((u) => {
  me = u;
  set($('who'), u.name);
  document.body.classList.toggle('viewer', !isManager());
  connect();
}).catch(() => location.replace(HOMEPAGE));
