// Adding, changing and removing trucks and drivers, and removing the sample data.
// Loaded after charges.js. The forms open in one dialog.
const box = $('editor');
const COLORS = ['#b3261e', '#1f4e9c', '#17695b', '#e8a317', '#d7dcde', '#2b2f33', '#c65a11', '#6b3fa0'];
const galText = (l) => (l == null ? '' : String(Math.round(toGal(l) * 10) / 10));

// fields: html. save(form) returns a promise; the dialog closes when it succeeds.
function openEditor(title, fields, button, save, remove) {
  box.innerHTML = `<form method="dialog"><h2>${esc(title)}</h2>${fields}<p id="ed-msg" class="msg" role="alert"></p>
    <div class="acts"><button class="main">${button}</button><button type="button" data-close>Cancel</button>${remove ? `<button type="button" class="del" data-remove>${remove.text}</button>` : ''}</div></form>`;
  const form = box.firstChild;
  const run = async (f) => {
    for (const b of form.querySelectorAll('.acts button')) b.disabled = true;
    try { await f(); box.close(); } catch (err) { say('ed-msg', err.message, true); for (const b of form.querySelectorAll('.acts button')) b.disabled = false; }
  };
  form.onsubmit = (e) => { e.preventDefault(); run(() => save(form.elements)); };
  form.querySelector('[data-close]').onclick = () => box.close();
  if (remove) form.querySelector('[data-remove]').onclick = () => { if (confirm(remove.ask)) run(remove.go); };
  box.showModal();
}

function editTruck(t = null) {
  const color = t?.color ?? COLORS[state.trucks.length % COLORS.length], odo = t ? Math.round(toMi(t.odometer)) : '';
  openEditor(t ? `Change truck ${t.plate}` : 'Add a truck', `
    <label>Truck number <input name="plate" maxlength="20" required value="${esc(t?.plate)}" autocomplete="off"></label>
    <label>Company <input name="company" maxlength="60" value="${esc(t?.company)}" list="companies" placeholder="Optional" autocomplete="off"></label><datalist id="companies">${[...new Set(state.trucks.map((x) => x.company).filter(Boolean))].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
    <label>Model <input name="model" maxlength="60" value="${esc(t?.model)}" placeholder="Freightliner Cascadia" autocomplete="off"></label>
    <div class="two"><label>Year <input name="year" type="number" min="1950" max="2100" inputmode="numeric" value="${esc(t?.year)}" placeholder="Optional"></label>
      <label>VIN <input name="vin" maxlength="17" value="${esc(t?.vin)}" placeholder="Optional" autocomplete="off"></label></div>
    <div class="two"><label>Diesel tank, gallons <input name="tank" type="number" min="5" max="1000" step="any" inputmode="decimal"${t && !t.tankL ? '' : ' required'} value="${t ? galText(t.tankL) : ''}"></label>
      <label>DEF tank, gallons <input name="def" type="number" min="0" max="100" step="any" inputmode="decimal" value="${t ? galText(t.defL) : ''}" placeholder="Not known"></label></div>
    <p class="sub">If the truck has two diesel tanks, enter both together. Charges are counted from these sizes; without a DEF size, DEF is not charged.</p>
    <div class="two"><label>Odometer, miles <input name="odo" type="number" min="0" max="6000000" step="any" inputmode="decimal" value="${odo}" placeholder="Optional"></label>
      <label>Kind <select name="type"><option value="semi">Semi-trailer</option><option value="box"${t?.type === 'box' ? ' selected' : ''}>Box truck</option></select></label></div>
    <label>Cab color <input name="color" type="color" value="${esc(color)}"></label>`, t ? 'Save' : 'Add truck', async (f) => {
    // A size that was not touched is sent back exactly as it was, not rounded.
    const litres = (el, old) => (el.value === '' ? null : old != null && el.value === galText(old) ? old : Number(el.value) * 3.785412);
    const data = { plate: f.plate.value, model: f.model.value, company: f.company.value, year: f.year.value === '' ? null : Number(f.year.value), vin: f.vin.value, tankL: litres(f.tank, t?.tankL), defL: litres(f.def, t?.defL), type: f.type.value, color: f.color.value };
    if (f.odo.value !== '' && f.odo.value !== String(odo)) data.odometerKm = Number(f.odo.value) * MILE;
    const x = await api('POST', `/api/trucks${t ? `/${t.id}` : ''}`, data);
    toastOk(t ? 'Saved.' : `Truck ${x.plate} added.`);
    if (t && selected === t.id) select(t.id);
  }, t && { text: 'Remove truck', ask: `Remove truck ${t.plate}? Its past turns and charges stay on the drivers' pages.`,
    go: async () => { await api('DELETE', `/api/trucks/${t.id}`); if (selected === t.id) close(); toastOk(`Truck ${t.plate} removed.`); } });
}
function editDriver(d = null) {
  openEditor(d ? `Change ${d.name}` : 'Add a driver', `
    <label>Name <input name="who" maxlength="60" required value="${esc(d?.name)}" autocomplete="off"></label>
    <label>Phone <input name="phone" type="tel" maxlength="30" value="${esc(d?.phone)}" placeholder="Optional" autocomplete="off"></label>
    <p class="sub">Only managers can see phone numbers.</p>`, d ? 'Save' : 'Add driver', async (f) => {
    const x = await api('POST', `/api/drivers${d ? `/${d.id}` : ''}`, { name: f.who.value, phone: f.phone.value });
    toastOk(d ? 'Saved.' : `${x.name} added.`);
    if (person?.id === d?.id && d) loadPerson();
  }, d && { text: 'Remove driver', ask: `Remove ${d.name}? ${d.unchecked ? `Drop levels are still missing for ${d.unchecked} of their turns. ` : ''}Their past turns stay stored.`,
    go: async () => { await api('DELETE', `/api/drivers/${d.id}`); if (person?.id === d.id) closePerson(); toastOk(`${d.name} removed.`); } });
}
$('add-truck').onclick = () => editTruck();
$('add-driver').onclick = () => editDriver();
$('detail').addEventListener('click', (e) => { if (e.target.id === 'edit-truck' || e.target.id === 'add-tank') editTruck(state.trucks.find((t) => t.id === selected)); if (e.target.id === 'add-tank') box.querySelector('[name=tank]').focus(); });
$('person').addEventListener('click', (e) => { if (e.target.id === 'edit-driver') editDriver(state.drivers.find((d) => d.id === person.id)); });

$('clear-demo').onclick = async (e) => {
  const real = state.trucks.filter((t) => !t.demo).length;
  if (!confirm(`Remove all sample trucks and drivers, with their turns, charges and trips? This cannot be undone. ${real ? `Your own trucks (${real}) and drivers stay.` : 'You have not added a truck of your own yet, so the lists will be empty.'}`)) return;
  e.target.disabled = true;
  try { await api('POST', '/api/demo/clear', {}); report = null; say('settings-msg', 'The sample data is gone. Zones were kept; delete them under Zones.'); } catch (err) { say('settings-msg', err.message, true); }
  e.target.disabled = false;
};
function toastOk(msg) { toast(msg); $('toast').classList.add('ok'); }
start();
