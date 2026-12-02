// Excel-/CSV-Import der Prüffristen: Datei wählen → Spalten prüfen → Vorschau → übernehmen. Dazu „Letzte Importe“ mit Rückgängig.
import { api, upload } from './api.js';
import { INSPECTION_IMPORT_FIELDS, INSPECTION_KINDS, labelOf } from './constants.js';
import { confirmDialog, formDialog } from './dialog.js';
import { debounce, fmtDateTime, fmtNum, fmtYmd, html, setHtml, toast } from './util.js';

const ACTIONS = {
  neu: { label: 'Neu', color: 'green' },
  aendern: { label: 'Wird aktualisiert', color: 'blue' },
  gleich: { label: 'Unverändert', color: 'grey' },
  aelter: { label: 'Älter – übersprungen', color: 'grey' },
  doppelt: { label: 'Doppelt – übersprungen', color: 'grey' },
  fehler: { label: 'Fehler – übersprungen', color: 'red' },
};
const PER_KIND = new Set(INSPECTION_IMPORT_FIELDS.filter((f) => f.perKind).map((f) => f.key));

const colName = (i) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const cellText = (v) => (v === null || v === undefined ? '' : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? fmtYmd(v) : String(v));
const fieldValue = (f, v) => {
  if (v === null || v === undefined || v === '') return '–';
  if (f.endsWith('_date')) return fmtYmd(v);
  if (f.endsWith('_hours')) return `${fmtNum(v)} Bh`;
  if (f === 'interval_months') return `${v} Mon.`;
  return String(v);
};

/** Schritt 1: Datei wählen und hochladen. Gibt true zurück, wenn etwas übernommen wurde. */
export async function importDialog() {
  const data = await formDialog({
    title: 'Prüffristen aus Excel importieren',
    okLabel: 'Weiter',
    content: html`
      <p>Excel-Liste (.xlsx) oder CSV mit euren Prüfterminen hochladen. Im nächsten Schritt seht ihr eine Vorschau –
        gespeichert wird erst nach „Übernehmen“.</p>
      <label class="field"><span>Datei</span>
        <input type="file" name="file" required accept=".xlsx,.xlsm,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"></label>
      <div class="small muted">
        <p><strong>So darf die Liste aussehen</strong> (Spalten werden automatisch erkannt, Reihenfolge egal):</p>
        <ul>
          <li><strong>Eine Zeile je Prüfung:</strong> Fahrzeug · Prüfung (UVV, HU, SP, Tacho …) · letzte Prüfung · nächste Fälligkeit · Intervall · Bemerkung</li>
          <li><strong>Eine Zeile je Fahrzeug:</strong> Fahrzeug · UVV · HU · SP · Tacho … (je Spalte ein Datum)</li>
        </ul>
        <p>Fahrzeug = Fahrzeugnummer, Kennzeichen oder Bezeichnung wie in der App. Datum z. B. 15.03.2026 oder als Plakettenmonat 03/2027.
          Alte .xls-Dateien bitte in Excel als .xlsx speichern. <a href="/api/inspections/import/vorlage.csv" download>Vorlage herunterladen</a></p>
      </div>`,
    onSubmit: async (fd) => {
      const file = fd.get('file');
      if (!file || !file.size) throw new Error('Bitte eine Datei auswählen.');
      const form = new FormData();
      form.append('file', file, file.name);
      return upload('/inspections/import/read', form);
    },
  });
  if (!data) return false;
  const usable = data.sheets.filter((s) => s.rows.length);
  if (!usable.length) {
    toast('Die Datei enthält keine Daten.', 'error', 5000);
    return false;
  }
  return mappingDialog({ ...data, sheets: usable });
}

/** Schritt 2: Blatt, Kopfzeile und Spalten zuordnen; Vorschau aktualisiert sich bei jeder Änderung. */
async function mappingDialog(data) {
  const best = data.sheets.reduce((a, s, i) => {
    const score = s.suggestion.columns.filter((c) => c.field).length;
    return score > a.score ? { i, score } : a;
  }, { i: 0, score: -1 }).i;
  const st = { sheet: best, ...structuredClone(data.sheets[best].suggestion), preview: null, onlyProblems: false, mapOpen: null };
  let dlg;
  let seq = 0;

  const sheet = () => data.sheets[st.sheet];
  const width = () => Math.min(80, Math.max(0, ...sheet().rows.slice(0, 500).map((r) => r.cells.length)));

  function payload() {
    const used = new Set(st.columns.map((c, i) => (c.field ? i : -1)).filter((i) => i >= 0));
    const start = Math.max(0, st.header_row);
    const rows = sheet().rows.slice(start).map((r) => {
      const cells = r.cells.map((c, i) => (used.has(i) ? c : null));
      while (cells.length && cells[cells.length - 1] === null) cells.pop();
      return { line: r.line, cells };
    });
    return { rows, header_row: st.header_row >= 0 ? 0 : -1, columns: st.columns, default_kind: st.default_kind, file_name: data.file_name, sheet: sheet().name };
  }

  const kindSelect = (i, c) => html`<select data-col-kind="${i}" aria-label="Prüfungsart Spalte ${colName(i)}" ${PER_KIND.has(c.field) ? '' : 'disabled'}>
    <option value="">${c.field && PER_KIND.has(c.field) ? '– Art aus der Zeile –' : ''}</option>
    ${INSPECTION_KINDS.map((k) => html`<option value="${k.key}" ${c.kind === k.key ? 'selected' : ''}>${k.label}</option>`)}</select>`;

  function mappingHtml() {
    const s = sheet();
    const headers = st.header_row >= 0 ? s.rows[st.header_row].cells : [];
    const data0 = s.rows.slice(st.header_row + 1);
    while (st.columns.length < width()) st.columns.push({ field: '', kind: '' });
    const cols = [];
    for (let i = 0; i < width(); i++) {
      const samples = data0.map((r) => r.cells[i]).filter((v) => v !== null && v !== undefined && v !== '').slice(0, 3);
      if (!samples.length && !(headers[i] ?? '')) continue;
      cols.push({ i, head: headers[i], samples });
    }
    const hasKindCol = st.columns.some((c) => c.field === 'kind');
    return html`
      <div class="grid-2 imp-top">
        ${data.sheets.length > 1 ? html`<label class="field"><span>Tabellenblatt</span><select data-imp="sheet">
          ${data.sheets.map((x, n) => html`<option value="${n}" ${n === st.sheet ? 'selected' : ''}>${x.name} (${x.rows.length} Zeilen)</option>`)}</select></label>` : ''}
        <label class="field"><span>Kopfzeile (Spaltenüberschriften)</span><select data-imp="header">
          <option value="-1" ${st.header_row === -1 ? 'selected' : ''}>keine Kopfzeile</option>
          ${s.rows.slice(0, 20).map((r, n) => html`<option value="${n}" ${n === st.header_row ? 'selected' : ''}>Zeile ${r.line}: ${r.cells.filter((c) => c !== null).slice(0, 5).map(cellText).join(' | ').slice(0, 70)}</option>`)}
        </select></label>
        <label class="field"><span>Art der Prüfung, wenn keine Spalte „Art“</span><select data-imp="default-kind" ${hasKindCol ? 'disabled' : ''}>
          <option value="">– keine –</option>
          ${INSPECTION_KINDS.map((k) => html`<option value="${k.key}" ${st.default_kind === k.key ? 'selected' : ''}>${k.label}</option>`)}</select></label>
      </div>
      <details class="imp-map-wrap" ${mapOpen() ? 'open' : ''}>
        <summary><strong>Spalten zuordnen</strong> <span class="small muted">– ${st.columns.filter((c) => c.field).length} von ${cols.length} automatisch erkannt, zum Ändern aufklappen</span></summary>
        <div class="table-wrap"><table class="data responsive imp-map">
          <thead><tr><th>Spalte</th><th>Beispielwerte</th><th>Bedeutung</th><th>Gilt für Prüfung</th></tr></thead>
          <tbody>${cols.map(({ i, head, samples }) => html`<tr class="${st.columns[i].field ? 'imp-used' : 'imp-unused'}">
            <td data-label="Spalte"><span class="small muted">${colName(i)}</span> <strong>${cellText(head)}</strong></td>
            <td data-label="Beispiele" class="small">${samples.map(cellText).join(' · ').slice(0, 80)}</td>
            <td data-label="Bedeutung"><select data-col-field="${i}" aria-label="Bedeutung Spalte ${colName(i)}">
              ${INSPECTION_IMPORT_FIELDS.map((f) => html`<option value="${f.key}" ${st.columns[i].field === f.key ? 'selected' : ''}>${f.label}</option>`)}</select></td>
            <td data-label="Gilt für">${kindSelect(i, st.columns[i])}</td></tr>`)}</tbody></table></div>
      </details>
      <div id="imp-preview"><p class="loading">Vorschau wird berechnet …</p></div>`;
  }

  /** Zuordnung aufgeklappt: wie zuletzt vom Benutzer gewählt, sonst nur solange nichts Übernehmbares erkannt wurde. */
  function mapOpen() {
    if (st.mapOpen !== null) return st.mapOpen;
    const c = st.preview?.counts;
    return !c || !(c.neu + c.aendern + c.gleich + c.aelter);
  }

  function previewHtml() {
    const p = st.preview;
    if (!p) return html`<p class="loading">Vorschau wird berechnet …</p>`;
    if (p.error) return html`<p class="notice">${p.error}</p>`;
    const c = p.counts;
    const chip = (key, n) => (n ? html`<span class="badge badge-${ACTIONS[key].color}">${n} × ${ACTIONS[key].label}</span>` : '');
    const list = st.onlyProblems ? p.items.filter((i) => ['fehler', 'aelter', 'doppelt'].includes(i.action) || i.warnings?.length) : p.items;
    return html`
      <div class="row wrap imp-sum">${chip('neu', c.neu)}${chip('aendern', c.aendern)}${chip('gleich', c.gleich)}${chip('aelter', c.aelter)}${chip('doppelt', c.doppelt)}${chip('fehler', c.fehler)}
        ${!p.items.length ? html`<span class="muted">Keine Prüftermine gefunden – bitte die Spaltenzuordnung prüfen.</span>` : ''}
        <label class="check small"><input type="checkbox" data-imp="only-problems" ${st.onlyProblems ? 'checked' : ''}> nur Hinweise und Fehler</label></div>
      ${list.length ? html`<div class="table-wrap"><table class="data responsive imp-prev">
        <thead><tr><th>Zeile</th><th>Fahrzeug</th><th>Prüfung</th><th>Ergebnis</th><th>Letzte Prüfung</th><th>Fällig</th><th>Hinweis</th></tr></thead>
        <tbody>${list.slice(0, 400).map((it) => html`<tr class="imp-${it.action}">
          <td data-label="Zeile">${it.line}</td>
          <td data-label="Fahrzeug">${it.vehicle ? html`<strong>${it.vehicle.number}</strong> <span class="small">${it.vehicle.name}</span>` : html`<span class="muted">${it.vehicle_text || '–'}</span>`}</td>
          <td data-label="Prüfung">${it.label || '–'}</td>
          <td data-label="Ergebnis"><span class="badge badge-${ACTIONS[it.action].color}">${ACTIONS[it.action].label}</span></td>
          <td data-label="Letzte Prüfung">${it.values ? fieldValue('last_date', it.values.last_date) : '–'}${it.values?.last_hours != null ? html` <span class="small muted">${fmtNum(it.values.last_hours)} Bh</span>` : ''}</td>
          <td data-label="Fällig">${it.values?.due_date ? fmtYmd(it.values.due_date) : ''}${it.values?.due_hours != null ? html`${it.values.due_date ? html`<br>` : ''}bei ${fmtNum(it.values.due_hours)} Bh` : ''}${it.values && !it.values.due_date && it.values.due_hours == null ? '–' : ''}
            ${it.values?.interval_months ? html`<div class="small muted">alle ${it.values.interval_months} Mon.</div>` : ''}</td>
          <td data-label="Hinweis" class="small">${it.message || ''}
            ${it.action === 'aendern' ? html`<ul class="imp-changes">${it.changes.map((ch) => html`<li>${labelOf(INSPECTION_IMPORT_FIELDS, ch.field)}: ${fieldValue(ch.field, ch.from)} → <strong>${fieldValue(ch.field, ch.to)}</strong></li>`)}</ul>` : ''}
            ${it.warnings?.length ? html`<div class="imp-warn">${it.warnings.map((w) => html`<div>⚠ ${w}</div>`)}</div>` : ''}</td></tr>`)}</tbody></table></div>
        ${list.length > 400 ? html`<p class="small muted">… ${list.length - 400} weitere Zeilen nicht angezeigt.</p>` : ''}` : ''}`;
  }

  function updateOk() {
    const btn = dlg?.querySelector('[type=submit]');
    if (!btn) return;
    const n = st.preview?.counts ? st.preview.counts.neu + st.preview.counts.aendern : 0;
    btn.disabled = !n;
    btn.textContent = n ? `${n} Prüffrist${n === 1 ? '' : 'en'} übernehmen` : 'Nichts zu übernehmen';
  }

  async function refresh() {
    const my = ++seq;
    try {
      const p = await api('/inspections/import/preview', { method: 'POST', body: payload() });
      if (my !== seq) return;
      st.preview = p;
    } catch (e) {
      if (my !== seq) return;
      st.preview = { error: e.message };
    }
    setHtml(dlg.querySelector('#imp-preview'), previewHtml());
    const det = dlg.querySelector('.imp-map-wrap');
    if (det && st.mapOpen === null) det.open = mapOpen();
    updateOk();
  }
  const refreshSoon = debounce(refresh, 250);

  function rerenderMapping() {
    setHtml(dlg.querySelector('.dlg-body > .imp-root'), mappingHtml());
    setHtml(dlg.querySelector('#imp-preview'), previewHtml());
    refreshSoon();
  }

  const promise = formDialog({
    title: `Import prüfen – ${data.file_name}`,
    okLabel: 'Übernehmen',
    wide: true,
    content: html`<div class="imp-root">${mappingHtml()}</div>`,
    onSubmit: async () => {
      if (!st.preview?.counts) throw new Error('Die Vorschau ist noch nicht fertig.');
      const p = payload();
      const { result } = await api('/inspections/import/apply', { method: 'POST', body: p });
      return result;
    },
  });
  dlg = document.querySelector('dialog.dlg:last-of-type');
  updateOk();
  dlg.addEventListener('click', (e) => {
    const sum = e.target.closest('.imp-map-wrap > summary');
    if (sum) st.mapOpen = !sum.parentElement.open; // Klick schaltet gleich um
  });
  dlg.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.imp === 'sheet') {
      st.sheet = Number(t.value);
      Object.assign(st, structuredClone(sheet().suggestion));
      st.preview = null;
      rerenderMapping();
    } else if (t.dataset.imp === 'header') {
      st.header_row = Number(t.value);
      st.preview = null;
      rerenderMapping();
    } else if (t.dataset.imp === 'default-kind') {
      st.default_kind = t.value;
      refreshSoon();
    } else if (t.dataset.imp === 'only-problems') {
      st.onlyProblems = t.checked;
      setHtml(dlg.querySelector('#imp-preview'), previewHtml());
    } else if (t.dataset.colField !== undefined) {
      const i = Number(t.dataset.colField);
      st.columns[i] = { field: t.value, kind: PER_KIND.has(t.value) ? st.columns[i].kind : '' };
      rerenderMapping();
    } else if (t.dataset.colKind !== undefined) {
      st.columns[Number(t.dataset.colKind)].kind = t.value;
      refreshSoon();
    }
  });
  refresh();

  const result = await promise;
  if (!result) return false;
  const parts = [result.created && `${result.created} neu angelegt`, result.updated && `${result.updated} aktualisiert`].filter(Boolean);
  toast(`Import abgeschlossen: ${parts.join(', ')}.`, 'ok', 6000);
  return true;
}

/** Letzte Importe mit „Rückgängig“. Gibt true zurück, wenn etwas zurückgenommen wurde. */
export async function importsDialog() {
  const { imports } = await api('/inspections/imports');
  let changed = false;
  const promise = formDialog({
    title: 'Letzte Importe',
    okLabel: 'Schließen',
    content: imports.length ? html`<ul class="hist-list">${imports.map((i) => html`<li>
      <div class="hist-head"><strong>${i.file_name}</strong>${i.sheet ? html` <span class="small muted">Blatt „${i.sheet}“</span>` : ''}</div>
      <div class="small">${fmtDateTime(i.created_at)} · ${i.created_by} · ${i.created_count} neu, ${i.updated_count} aktualisiert</div>
      ${i.undone_at ? html`<div class="small muted">Rückgängig gemacht am ${fmtDateTime(i.undone_at)} von ${i.undone_by}</div>`
        : html`<button type="button" class="btn btn-sm" data-undo="${i.id}">↶ Rückgängig</button>`}</li>`)}</ul>`
      : html`<p class="muted">Noch keine Importe.</p>`,
  });
  const dlg = document.querySelector('dialog.dlg:last-of-type');
  dlg.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-undo]');
    if (!b) return;
    const imp = imports.find((x) => x.id === Number(b.dataset.undo));
    if (!await confirmDialog(`Import „${imp.file_name}“ vom ${fmtDateTime(imp.created_at)} rückgängig machen? Neu angelegte Prüffristen werden gelöscht, aktualisierte auf den vorherigen Stand gesetzt.`, { okLabel: 'Rückgängig machen', danger: true })) return;
    try {
      const { result } = await api(`/inspections/imports/${imp.id}/undo`, { method: 'POST' });
      changed = true;
      toast(`Rückgängig: ${result.removed} gelöscht, ${result.restored} zurückgesetzt${result.kept ? `, ${result.kept} seitdem geändert und daher behalten` : ''}.`, 'ok', 7000);
      b.replaceWith(Object.assign(document.createElement('div'), { className: 'small muted', textContent: 'Rückgängig gemacht.' }));
    } catch (ex) {
      toast(ex.message, 'error', 5000);
    }
  });
  await promise;
  return changed;
}
