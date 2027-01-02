// Reads a truck or driver list from an Excel file (.xlsx) or CSV, and fills in missing tank sizes. The file is read
// in the browser and only the list is sent. Loaded after fleet.js.
/* ---------- reading the file ---------- */
async function unzip(buffer) {
  const v = new DataView(buffer), b = new Uint8Array(buffer), files = new Map();
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not an Excel file (.xlsx).');
  for (let n = v.getUint16(end + 10, true), p = v.getUint32(end + 16, true); n > 0; n--) {
    const len = v.getUint16(p + 28, true), name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + len)), at = v.getUint32(p + 42, true);
    files.set(name, { packed: v.getUint16(p + 10, true) === 8, from: at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), size: v.getUint32(p + 20, true) });
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const raw = new Blob([b.subarray(f.from, f.from + f.size)]);
    return new DOMParser().parseFromString(await new Response(f.packed ? raw.stream().pipeThrough(new DecompressionStream('deflate-raw')) : raw).text(), 'application/xml');
  };
}
const all = (el, tag) => [...el.getElementsByTagNameNS('*', tag)];
// Returns [{ name, rows }]; every row is a list of texts.
async function readSheets(file) {
  if (/\.csv$/i.test(file.name)) {
    const text = (await file.text()).replace(/^\ufeff/, ''), first = text.split('\n')[0], sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
    return [{ name: file.name, rows: text.split(/\r?\n/).map((l) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1'))) }];
  }
  const open = await unzip(await file.arrayBuffer()), book = await open('xl/workbook.xml'), links = await open('xl/_rels/workbook.xml.rels'), shared = await open('xl/sharedStrings.xml');
  if (!book || !links) throw new Error('This is not an Excel file (.xlsx).');
  const words = shared ? all(shared, 'si').map((s) => all(s, 't').map((t) => t.textContent).join('')) : [], out = [];
  for (const s of all(book, 'sheet')) {
    const id = s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'), link = all(links, 'Relationship').find((r) => r.getAttribute('Id') === id)?.getAttribute('Target');
    const page = link && await open(link.startsWith('/') ? link.slice(1) : `xl/${link}`);
    if (!page) continue;
    out.push({ name: s.getAttribute('name'), rows: all(page, 'row').map((row) => {
      const cells = [];
      for (const c of all(row, 'c')) {
        const col = [...(c.getAttribute('r') ?? '').replace(/\d/g, '')].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1, v = all(c, 'v')[0]?.textContent, type = c.getAttribute('t');
        cells[col < 0 ? cells.length : col] = (type === 's' ? words[v] : type === 'inlineStr' ? all(c, 't').map((t) => t.textContent).join('') : type === 'str' || !v || !Number.isFinite(Number(v)) ? v : String(Number(v)))?.trim() ?? '';
      }
      return Array.from(cells, (c) => c ?? '');
    }) });
  }
  return out;
}

/* ---------- finding the trucks in it ---------- */
const HEADS = { plate: /^(unit|truck)\b|^unit ?#|plate/i, make: /^manufacturer|^make/i, model: /^model/i, year: /^year/i, vin: /^vin/i, def: /\bdef\b/i, tank: /capacity|diesel|tank|gallon/i, company: /^company/i };
const nice = (v) => v.split(/\s+/).filter((w) => w && !/^(FRHT|PTRB)$/i.test(w)).map((w) => (/\d/.test(w) || !/[AEIOUY]/i.test(w) || w !== w.toUpperCase() ? w : w[0] + w.slice(1).toLowerCase())).join(' ').replace(/\bVNL(\d)/, 'VNL $1');
const PAINT = { freightliner: '#d7dcde', volvo: '#1f4e9c', peterbilt: '#b3261e', kenworth: '#17695b', international: '#c65a11', mack: '#2b2f33' };
const VIN_YEAR = 'ABCDEFGHJKLMNPRSTVWXY123456789'; // the 10th letter of a VIN is the model year, from 2010
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '').replace(/\s*gal.*$/i, '')); return v && Number.isFinite(n) && n > 0 ? n : null; };
function findTrucks(rows) {
  const list = [], warn = [];
  let cols = null, company = '';
  for (const r of rows) {
    const filled = r.filter(Boolean);
    if (filled.length === 1 && !/^\d/.test(filled[0])) { company = nice(filled[0].replace(/\s*\(?\b(diesel )?tank capacit(y|ies)\b.*$/i, '')); continue; }
    const heads = {};
    r.forEach((c, i) => { const k = Object.keys(HEADS).find((h) => !(h in heads) && HEADS[h].test(c)); if (k && c.length < 40) heads[k] = i; });
    if ('plate' in heads && ('vin' in heads || 'tank' in heads)) { cols = heads; continue; }
    const get = (k) => (cols?.[k] === undefined ? '' : r[cols[k]] ?? '');
    if (!cols || !get('plate')) continue;
    const make = nice(get('make')), model = nice(get('model')), year = num(get('year')), vin = get('vin').replace(/\s/g, '').toUpperCase(), gallons = num(get('tank')), def = num(get('def'));
    if (get('tank') && gallons === null) warn.push(`Truck ${get('plate')}: the tank size "${get('tank')}" is not a number, so it is left empty.`);
    const y = VIN_YEAR.indexOf(vin[9]);
    if (year >= 2010 && vin.length === 17 && y >= 0 && 2010 + y !== year) warn.push(`Truck ${get('plate')}: the list says ${year}, but its VIN means ${2010 + y}.`);
    list.push({ plate: get('plate'), company: nice(get('company')) || company, model: model.toLowerCase().startsWith(make.toLowerCase()) ? model || make : `${make} ${model}`.trim(), year, vin,
      tankL: gallons === null ? null : gallons * 3.785412, defL: def === null ? null : def * 3.785412, color: PAINT[make.toLowerCase()] ?? '#1b7f6e' });
  }
  return { list, warn };
}

/* ---------- the dialog ---------- */
const many = (n, word = 'truck') => `${n} ${word}${n === 1 ? '' : 's'}`;
const some = (list, n = 12) => list.slice(0, n).map(esc).join(', ') + (list.length > n ? ` and ${list.length - n} more` : '');
const WHAT = { plate: 'number', model: 'model', company: 'company', year: 'year', vin: 'VIN', tankL: 'diesel tank', defL: 'DEF tank' };
// Reads the chosen file and hands over what find() sees in the chosen sheet, or null while there is nothing.
function chooseFile(form, find, done) {
  const f = form.elements;
  let sheets = [];
  const pick = () => done(find(sheets[f.sheet.value]?.rows ?? []));
  f.file.onchange = async () => {
    done(null);
    if (!f.file.files[0]) return;
    try { sheets = await readSheets(f.file.files[0]); } catch (err) { return say('ed-msg', err.message, true); }
    f.sheet.innerHTML = sheets.map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join('');
    $('im-sheet').hidden = sheets.length < 2;
    f.sheet.value = Math.max(0, sheets.findIndex((s) => find(s.rows).list.length));
    pick();
  };
  f.sheet.onchange = pick;
}
const FILE = `<label>Excel or CSV file <input name="file" type="file" accept=".xlsx,.csv" required></label>
    <label id="im-sheet" hidden>Sheet <select name="sheet"></select></label>`;
function importTrucks() {
  let found = null, turn = 0;
  openEditor('Add trucks from Excel', `
    <p class="sub">The file needs a row of headings with Unit# and VIN or Capacity. Trucks that are already here are updated, not added twice.</p>
    ${FILE}
    <label>DEF tank for trucks without one, gallons <input name="def" type="number" min="1" max="100" step="any" inputmode="decimal" placeholder="Leave empty if they differ"></label>
    <div id="im-info" role="status"></div>`, 'Add to the fleet', async () => {
    const r = await api('POST', '/api/trucks/import', { trucks: rows() });
    toastOk(`${many(r.added)} added, ${r.changed.length} updated.`);
  });
  const form = box.firstChild, f = form.elements, info = $('im-info'), go = form.querySelector('.main');
  go.disabled = true;
  const rows = () => {
    const def = num(f.def.value), has = (t) => state.trucks.some((x) => x.defL != null && (t.vin ? x.vin === t.vin : x.plate === t.plate));
    return found.list.map((t) => (def && t.defL === null && !has(t) ? { ...t, defL: def * 3.785412 } : t));
  };
  const show = async () => {
    const mine = ++turn;
    go.disabled = true; say('ed-msg', ''); info.innerHTML = '';
    if (!found) return;
    if (!found.list.length) return say('ed-msg', 'No trucks were found in this sheet. Check that it has the headings Unit# and VIN.', true);
    try {
      const r = await api('POST', '/api/trucks/import', { trucks: rows(), preview: true });
      if (mine !== turn) return;
      const old = new Map(state.trucks.filter((t) => t.tankL).map((t) => [t.vin || t.plate, t])), empty = found.list.filter((t) => t.tankL === null && !old.has(t.vin || t.plate)).map((t) => t.plate), by = Map.groupBy ? [...Map.groupBy(found.list, (t) => t.company)] : [];
      info.innerHTML = `<p><b>${many(found.list.length)} in this sheet.</b> ${by.filter(([c]) => c).map(([c, l]) => `${esc(c)} ${l.length}`).join(', ')}</p>
        <ul class="facts"><li>${r.added} new, ${r.changed.length} changed, ${r.same} the same</li>
        ${r.changed.length ? `<li>Changes: ${some(r.changed.map((x) => `${x.plate} (${x.diff.map((d) => WHAT[d] ?? d).join(', ')})`), 8)}</li>` : ''}
        ${empty.length ? `<li class="warn"><b>${many(empty.length)} without a diesel tank size:</b> ${some(empty, 40)}. They are added, but drivers can take them only after the size is entered.</li>` : ''}
        ${found.warn.map((w) => `<li class="warn">${esc(w)}</li>`).join('')}
        ${r.missing.length ? `<li>${many(r.missing.length)} here but not in this sheet: ${some(r.missing)}. They stay.</li>` : ''}</ul>`;
      go.disabled = !(r.added || r.changed.length);
    } catch (err) { if (mine === turn) say('ed-msg', err.message, true); }
  };
  chooseFile(form, (rows) => findTrucks(rows), (x) => { found = x; show(); });
  f.def.onchange = show;
}
$('import-trucks').onclick = importTrucks;

/* ---------- drivers ---------- */
const WHO = { first: /^first/i, last: /^(last|sur)/i, phone: /phone|\bcell\b|mobile|contact|telefon|^tel\b/i, name: /^(full |driver'?s? |driver )?name\b|^drivers?$|^haydovchi|^ism|^f\.?i\.?o/i };
const nameCase = (v) => (v === v.toUpperCase() ? v.toLowerCase().replace(/(^|[\s\-'’.])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : v);
function findDrivers(rows) {
  const list = [], warn = [];
  let cols = null;
  for (const r of rows) {
    const heads = {};
    r.forEach((c, i) => { const k = Object.keys(WHO).find((h) => !(h in heads) && WHO[h].test(c)); if (k && c.length < 40) heads[k] = i; });
    if ('name' in heads || ('first' in heads && 'last' in heads)) { cols = heads; continue; }
    if (!cols) continue;
    const get = (k) => (cols[k] === undefined ? '' : r[cols[k]] ?? ''), name = nameCase((get('name') || `${get('first')} ${get('last')}`).replace(/\s+/g, ' ').trim());
    if (!/\p{L}/u.test(name)) { if (get('phone')) warn.push(`The phone ${get('phone')} has no name beside it, so it is left out.`); continue; }
    let phone = get('phone').slice(0, 30);
    const n = phone.replace(/\D/g, '').length;
    if (phone && (n < 7 || n > 15)) { warn.push(`${name}: "${phone}" does not look like a phone number, so it is left empty.`); phone = ''; }
    list.push({ name, phone });
  }
  return { list, warn };
}
function importDrivers() {
  let found = null, turn = 0;
  openEditor('Add drivers from Excel', `
    <p class="sub">The file needs a row of headings with Name (or First name and Last name) and, if you have it, Phone. Drivers who are already here are not added twice.</p>
    ${FILE}<div id="im-info" role="status"></div>`, 'Add the drivers', async () => {
    const r = await api('POST', '/api/drivers/import', { drivers: found.list });
    toastOk(`${many(r.added, 'driver')} added, ${r.changed.length} updated.`);
  });
  const form = box.firstChild, info = $('im-info'), go = form.querySelector('.main');
  go.disabled = true;
  chooseFile(form, findDrivers, async (x) => {
    const mine = ++turn;
    found = x; go.disabled = true; say('ed-msg', ''); info.innerHTML = '';
    if (!found) return;
    if (!found.list.length) return say('ed-msg', 'No drivers were found in this sheet. Check that it has a heading called Name.', true);
    try {
      const r = await api('POST', '/api/drivers/import', { drivers: found.list, preview: true }), none = found.list.filter((d) => !d.phone).length;
      if (mine !== turn) return;
      info.innerHTML = `<p><b>${many(found.list.length, 'driver')} in this sheet.</b> ${some(found.list.map((d) => d.name), 6)}</p>
        <ul class="facts"><li>${r.added} new, ${r.changed.length} with a new phone, ${r.same} the same</li>
        ${r.changed.length ? `<li>New phone: ${some(r.changed)}</li>` : ''}${none ? `<li>${none} without a phone number. You can add it later.</li>` : ''}
        ${found.warn.slice(0, 8).map((w) => `<li class="warn">${esc(w)}</li>`).join('')}${found.warn.length > 8 ? `<li class="warn">and ${found.warn.length - 8} more like this</li>` : ''}
        ${r.missing.length ? `<li>${many(r.missing.length, 'driver')} here but not in this sheet: ${some(r.missing)}. They stay.</li>` : ''}</ul>`;
      go.disabled = !(r.added || r.changed.length);
    } catch (err) { if (mine === turn) say('ed-msg', err.message, true); }
  });
}
$('import-drivers').onclick = importDrivers;

/* ---------- missing tank sizes ---------- */
// What trucks like this one have. First the same VIN series, then the same model and year. Only a hint for the person
// who fills in the form: it is offered when at least 9 in 10 of them agree, and never used by itself.
function likely(t) {
  const known = state.trucks.filter((x) => x.tankL && x.model === t.model && x.year === t.year), series = (v) => (v?.length === 17 ? v.slice(0, 8) + v.slice(9, 13) : null);
  const mine = known.filter((x) => series(x.vin) && series(x.vin) === series(t.vin)), group = mine.length > 1 ? mine : known, sizes = new Map();
  for (const x of group) sizes.set(galText(x.tankL), (sizes.get(galText(x.tankL)) ?? 0) + 1);
  const what = group === known ? 'same model and year' : 'same VIN series';
  const order = [...sizes].sort((a, b) => b[1] - a[1]);
  return { sure: group.length > 1 && order[0][1] / group.length >= 0.9 ? order[0][0] : null,
    text: group.length ? `${what}: ${order.map(([g, n]) => `${g} gal in ${n}`).join(', ')}` : 'no similar trucks to compare with' };
}
function fillTanks() {
  const need = state.trucks.filter((t) => !t.tankL), def = state.trucks.filter((t) => t.defL == null), hints = new Map(need.map((t) => [t.id, likely(t)])), sure = need.filter((t) => hints.get(t.id).sure);
  openEditor('Missing tank sizes', `
    ${need.length ? `<p class="sub">Enter the diesel tank in gallons, both tanks together. You can leave some empty and come back later. Charges are counted from these sizes, so check them against the truck.</p>
    ${sure.length ? `<button type="button" id="use-hints">Fill in ${sure.length} from similar trucks</button>` : ''}
    <div class="sizes">${need.map((t) => `<label><span><b>${esc(title(t))}</b> <span class="sub">${esc([t.company, nameOf(t)].filter(Boolean).join(', '))}<br>${esc(hints.get(t.id).text)}</span></span>
      <input name="${esc(t.id)}" type="number" min="5" max="1000" step="any" inputmode="decimal" aria-label="Diesel tank of ${esc(title(t))}, gallons"></label>`).join('')}</div>` : ''}
    ${def.length ? `<label>DEF tank for all ${def.length} trucks without one, gallons <input name="def" type="number" min="1" max="100" step="any" inputmode="decimal" placeholder="Leave empty if they differ"></label>` : ''}`, 'Save', async (f) => {
    const d = f.def ? num(f.def.value) : null, list = state.trucks.map((t) => ({ plate: t.plate, vin: t.vin, tankL: !t.tankL && f[t.id]?.value ? Number(f[t.id].value) * 3.785412 : null, defL: d && t.defL == null ? d * 3.785412 : null })).filter((x) => x.tankL || x.defL);
    if (!list.length) throw new Error('Enter at least one size.');
    const r = await api('POST', '/api/trucks/import', { trucks: list });
    toastOk(`${many(r.changed.length)} updated.`);
    if (selected) select(selected);
  });
  if ($('use-hints')) $('use-hints').onclick = () => { for (const t of sure) { const i = box.querySelector(`[name="${CSS.escape(t.id)}"]`); if (!i.value) { i.value = hints.get(t.id).sure; i.classList.add('hinted'); } } };
}
$('fill-tanks').onclick = fillTanks;
