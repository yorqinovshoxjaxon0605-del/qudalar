// Dropping a truck, charging the driver, and the people search in the header.
// Loaded after people.js.
const usd = (v) => v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const TICK = '<svg class="tick" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8"/><path d="M4.3 8.3l2.5 2.5 5-5.3"/></svg>';
const payKind = (d) => (d.due > 0 ? 'due' : d.unchecked ? 'todo' : 'ok');
const payText = (d) => ({ due: `To charge ${usd(d.due)}`, todo: 'Drop levels missing', ok: 'Good to go' }[payKind(d)]);
const payHtml = (d) => `<span class="pay ${payKind(d)}">${payKind(d) === 'ok' ? TICK : ''}${payText(d)}</span>`;
const paint = (el, d) => { const key = payText(d); if (el.dataset.key !== key) { el.dataset.key = key; el.innerHTML = payHtml(d); } };
const weekOf = (date) => new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/* ---------- the charge on one turn ---------- */
function chargeHtml(s) {
  const c = s.check;
  if (!c) return isManager() ? `<button class="main wide" data-drop="${esc(s.id)}">${s.to === null ? 'Drop truck and enter levels' : 'Enter levels at drop-off'}</button>` : s.to === null ? '' : '<p class="gap">Levels at drop-off are not entered yet.</p>';
  const line = (name, x) => `<tr><td>${name}</td><td>${Math.round(x.from)}% → ${Math.round(x.to)}%</td><td>${x.gallons.toFixed(1)} gal × ${usd(x.price).replace(/\.(\d\d)$/, () => `.${x.price.toFixed(3).split('.')[1]}`)}</td><td>${usd(x.amount)}</td></tr>`;
  const done = c.total === 0 || c.charged;
  return `<div class="bill"><table>${line('Diesel', c.diesel)}${c.def.unknown ? '<tr><td>DEF</td><td colspan="3">Not charged: DEF tank size not entered</td></tr>' : line('DEF', c.def)}<tr class="sum"><td colspan="3">${c.total ? 'Charge to driver' : 'Nothing to charge'}</td><td>${usd(c.total)}</td></tr></table>
    <p class="sub">${c.priceDate ? `US average diesel price, week of ${weekOf(c.priceDate)}` : 'Diesel price typed in by hand'}. ${c.basis === 'full' ? 'Counted from a full tank.' : 'Counted from the level at pick-up.'}</p>
    ${c.total === 0 ? `<p class="paid">${TICK}Good to go</p>` : isManager() ? `<label class="check paid"><input type="checkbox" data-charged="${esc(s.id)}"${c.charged ? ' checked' : ''}> ${c.charged ? `Charged ${day(c.charged.at)} by ${esc(c.charged.by)}, good to go` : 'Tick when the driver has been charged'}</label>`
      : `<p class="paid">${c.charged ? `${TICK}Charged ${day(c.charged.at)}, good to go` : 'Not charged yet'}</p>`}
    ${!done && isManager() ? `<button class="tlink" data-drop="${esc(s.id)}">Correct the levels</button>` : ''}</div>`;
}

let dropOpen = null; // the turn whose form is open; the page does not redraw while someone is typing
function openDrop(id) {
  const s = personShifts?.find((x) => x.id === id), box = document.querySelector(`[data-turn="${CSS.escape(id)}"] .charge`);
  if (!s || !box) return;
  dropOpen = id;
  const t = truckOf(s.truckId), full = state.settings.chargeBasis === 'full', needFrom = s.defFrom === null && !full;
  const now = Math.round((s.fuelTo / t.tankL) * 100);
  box.innerHTML = `<form class="drop"><b>Levels when the truck was dropped</b>
    <p class="sub">${full ? 'The driver should return a full tank.' : `At pick-up: diesel ${Math.round((s.fuelFrom / t.tankL) * 100)}%${s.defFrom === null ? '' : `, DEF ${Math.round(s.defFrom)}%`}.`} Tanks: diesel ${gal(t.tankL)}, DEF ${gal(t.defL)}.</p>
    <div class="two"><label>Diesel, % <input name="dieselPct" type="number" min="0" max="100" step="any" inputmode="decimal" required ${s.manual ? '' : `placeholder="Sensor: ${now}"`}></label>
      <label>DEF, % <input name="defPct" type="number" min="0" max="100" step="any" inputmode="decimal" required${s.defTo === null || s.manual ? '' : ` placeholder="Sensor: ${Math.round(s.defTo)}"`}></label>
      ${needFrom ? '<label>DEF at pick-up, % <input name="defFromPct" type="number" min="0" max="100" step="any" inputmode="decimal" required></label>' : ''}
      ${state.diesel ? '' : '<label>Diesel price, $ per gallon <input name="dieselPrice" type="number" min="0.51" max="49" step="any" inputmode="decimal" required></label>'}</div>
    <p class="total" role="status">Enter both levels to see the charge.</p>
    <div class="acts"><button class="main">${s.to === null ? 'Drop truck' : 'Save'}</button><button type="button" data-cancel>Cancel</button></div></form>`;
  const form = box.firstChild, total = form.querySelector('.total'), values = () => Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));
  const show = (text, bad) => { total.textContent = text; total.classList.toggle('bad', !!bad); };
  let turn = 0;
  form.oninput = async () => {
    const mine = ++turn;
    if (!form.checkValidity()) return show('Enter both levels, from 0 to 100, to see the charge.');
    try { const q = await api('POST', `/api/shifts/${id}/check`, { ...values(), preview: true }); if (mine === turn) show(q.total ? `Charge: ${usd(q.total)} (diesel ${usd(q.diesel.amount)}, DEF ${q.def.unknown ? 'not charged: tank size not entered' : usd(q.def.amount)})` : 'Nothing to charge. Good to go.'); }
    catch (err) { if (mine === turn) show(err.message, true); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    turn++;
    try { await api('POST', `/api/shifts/${id}/check`, values()); dropOpen = null; await loadPerson(); }
    catch (err) { show(err.message, true); }
  };
  form.querySelector('[data-cancel]').onclick = () => { dropOpen = null; loadPerson(); };
  box.scrollIntoView({ block: 'nearest' });
  form.elements.dieselPct.focus();
}
$('person').addEventListener('click', (e) => { const b = e.target.closest('[data-drop]'); if (b) openDrop(b.dataset.drop); });
$('person').addEventListener('change', async (e) => {
  const id = e.target.dataset.charged;
  if (!id) return;
  e.target.disabled = true;
  try { await api('POST', `/api/shifts/${id}/charged`, { charged: e.target.checked }); } catch (err) { alert(err.message); }
  if (!dropOpen) loadPerson(); else e.target.disabled = false;
});

/* ---------- filter in the Drivers list ---------- */
const PAY = { all: 'All', due: 'To charge', todo: 'Levels missing', ok: 'Good to go' };
let payFilter = 'all';
$('pay-filters').innerHTML = Object.keys(PAY).map((k) => `<button data-k="${k}" id="pf-${k}"></button>`).join('');
$('pay-filters').onclick = (e) => { if (e.target.dataset.k) { payFilter = e.target.dataset.k; drawDrivers(); } };
function drawPay() {
  for (const [k, name] of Object.entries(PAY)) {
    set($(`pf-${k}`), `${name} ${k === 'all' ? state.drivers.length : state.drivers.filter((d) => payKind(d) === k).length}`);
    $(`pf-${k}`).setAttribute('aria-pressed', k === payFilter);
  }
  const d = person && driverOf(person.id);
  if (d && $('p-pay')) paint($('p-pay'), d);
  set($('fuel-price'), state.diesel ? `US average diesel: $${state.diesel.usd.toFixed(3)} per gallon, week of ${weekOf(state.diesel.date)}. Updates by itself.` : 'The US diesel price could not be loaded. You can type one in when a truck is dropped.');
}

/* ---------- search in the header ---------- */
const find = $('find'), found = $('found');
function drawFound() {
  const q = find.value.trim().toLowerCase();
  found.hidden = !q;
  if (!q) return;
  const people = state.drivers.filter((d) => matches(`${d.name} ${d.phone}`, '', q)).slice(0, 8), trucks = state.trucks.filter((t) => matches(`${t.plate} ${nameOf(t)} ${t.vin ?? ''}`, t.plate, q)).sort((a, b) => rank(a.plate, q) - rank(b.plate, q)).slice(0, 5);
  found.innerHTML = people.map((d) => { const t = state.trucks.find((x) => x.id === d.truckId); return `<li><button data-person="${esc(d.id)}"><span class="top"><b>${esc(d.name)}</b>${payHtml(d)}</span><span class="sub">${t ? `${SIMPLE ? 'Now driving' : STATUS[t.status]}, truck ${esc(t.plate)}` : 'Off duty'}</span></button></li>`; }).join('')
    + trucks.map((t) => `<li><button data-truck="${esc(t.id)}"><span class="top"><b>Truck ${esc(t.plate)}</b><span class="${statusClass(t)}">${statusText(t)}</span></span><span class="sub">${esc([t.driver, nameOf(t), t.company].filter(Boolean).join(', '))}</span></button></li>`).join('')
    || '<li class="none">Nothing found. Try part of a name, a phone number or a truck number.</li>';
}
find.oninput = find.onfocus = drawFound;
found.onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  find.value = ''; found.hidden = true; dropOpen = null;
  if (b.dataset.truck) return select(b.dataset.truck);
  $('tab-drivers').click(); openPerson(b.dataset.person);
};
$('finder').onkeydown = (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); find.value = ''; found.hidden = true; find.focus(); return; }
  const all = [...found.querySelectorAll('button')], i = all.indexOf(document.activeElement);
  if (e.key === 'Enter' && i < 0 && all[0]) { e.preventDefault(); all[0].click(); }
  if (e.key === 'ArrowDown' && all.length) { e.preventDefault(); all[Math.min(i + 1, all.length - 1)].focus(); }
  if (e.key === 'ArrowUp' && i >= 0) { e.preventDefault(); (all[i - 1] ?? find).focus(); }
};
document.addEventListener('click', (e) => { if (!$('finder').contains(e.target)) found.hidden = true; });
