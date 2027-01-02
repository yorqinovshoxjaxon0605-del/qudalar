// Reads a truck list from an Excel file (.xlsx) or CSV and adds it to the fleet. The file is read in the browser
// and only the truck list is sent. Loaded after fleet.js.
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
function importTrucks() {
  let sheets = [], found = null, turn = 0;
  openEditor('Add trucks from Excel', `
    <p class="sub">The file needs a row of headings with Unit# and VIN or Capacity. Trucks that are already here are updated, not added twice.</p>
    <label>Excel or CSV file <input name="file" type="file" accept=".xlsx,.csv" required></label>
    <label id="im-sheet" hidden>Sheet <select name="sheet"></select></label>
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
  const pick = () => { found = findTrucks(sheets[f.sheet.value]?.rows ?? []); show(); };
  f.file.onchange = async () => {
    found = null; show();
    if (!f.file.files[0]) return;
    try { sheets = await readSheets(f.file.files[0]); } catch (err) { return say('ed-msg', err.message, true); }
    f.sheet.innerHTML = sheets.map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join('');
    $('im-sheet').hidden = sheets.length < 2;
    f.sheet.value = Math.max(0, sheets.findIndex((s) => findTrucks(s.rows).list.length));
    pick();
  };
  f.sheet.onchange = pick; f.def.onchange = show;
}
$('import-trucks').onclick = importTrucks;
