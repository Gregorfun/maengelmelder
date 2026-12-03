// Prüffristen – gemeinsame Bausteine für die Übersicht (#/pruefungen) und den Reiter in der Fahrzeugakte.
import { api } from './api.js';
import { INSPECTION_KINDS, INSPECTION_STATUS, find } from './constants.js';
import { formDialog } from './dialog.js';
import { fmtNum, fmtYmd, html, setHtml, toast, todayYmd } from './util.js';

export function inspectionBadge(status, entry = null) {
  const s = find(INSPECTION_STATUS, status);
  // Nur nach Betriebsstunden fällig, aber noch kein Stand bekannt → nicht „ohne Termin“, sondern Stand fehlt
  const label = status === 'offen' && entry?.due_hours != null && !entry.current_hours ? 'Bh-Stand fehlt' : s.label;
  return html`<span class="badge badge-${s.color}">${label}</span>`;
}

/** „in 12 Tagen“, „seit 3 Tagen überfällig“, „noch 40 Bh“ … */
export function dueText(i) {
  const parts = [];
  if (i.due_date) {
    const d = i.days_left;
    parts.push(html`<span class="nowrap">${fmtYmd(i.due_date)}</span>
      <span class="small muted">(${d < 0 ? `seit ${-d} Tag${d === -1 ? '' : 'en'}` : d === 0 ? 'heute' : `in ${d} Tag${d === 1 ? '' : 'en'}`})</span>`);
  }
  if (i.due_hours != null) {
    parts.push(html`<span class="nowrap">bei ${fmtNum(i.due_hours)} Bh</span>
      ${i.hours_left !== null ? html`<span class="small muted">(${i.hours_left <= 0 ? `${fmtNum(-i.hours_left)} Bh drüber` : `noch ${fmtNum(i.hours_left)} Bh`})</span>`
        : html`<span class="small muted">(Bh-Stand unbekannt)</span>`}`);
  }
  if (!parts.length) return html`<span class="muted">kein Termin</span>`;
  return html`${parts.map((p, n) => html`${n ? html`<br>` : ''}${p}`)}`;
}

const intervalText = (i) => [i.interval_months ? `${i.interval_months} Mon.` : '', i.interval_hours ? `${fmtNum(i.interval_hours)} Bh` : '']
  .filter(Boolean).join(' / ') || '–';

/** Tabelle der Prüffristen. */
export function inspectionTable(list, { showVehicle = true, canEdit = false, canFinishEarly = false } = {}) {
  return html`<div class="table-wrap"><table class="data responsive insp-table">
    <thead><tr><th>Status</th>${showVehicle ? html`<th>Fahrzeug</th>` : ''}<th>Prüfung</th><th>Fällig</th><th>Letzte Prüfung</th><th>Intervall</th><th></th></tr></thead>
    <tbody>${list.map((i) => html`<tr class="insp-${i.status}">
      <td data-label="Status">${inspectionBadge(i.status, i)}</td>
      ${showVehicle ? html`<td data-label="Fahrzeug"><a href="#/fahrzeug/${i.vehicle.id}/pruefungen"><strong>${i.vehicle.number}</strong> ${i.vehicle.name}</a>
        ${i.vehicle.plate ? html`<div class="small muted">${i.vehicle.plate}</div>` : ''}</td>` : ''}
      <td data-label="Prüfung">${i.label}${i.notes ? html`<div class="small muted pre">${i.notes}</div>` : ''}</td>
      <td data-label="Fällig">${dueText(i)}</td>
      <td data-label="Letzte Prüfung">${i.last_date ? fmtYmd(i.last_date) : '–'}${i.last_hours != null ? html` <span class="small muted">${fmtNum(i.last_hours)} Bh</span>` : ''}</td>
      <td data-label="Intervall">${intervalText(i)}</td>
      <td><div class="row nowrap">
        ${canEdit && (i.status !== 'ok' || canFinishEarly) ? html`<button class="btn btn-sm ${i.status === 'ok' ? '' : 'btn-primary'}" data-insp="done" data-id="${i.id}"
          ${i.status === 'ok' ? html`title="Noch nicht fällig – vorzeitig erledigen"` : ''}>✔ Erledigt …</button>` : ''}
        ${i.status === 'ueberfaellig' ? html`<a class="btn btn-sm" href="/api/inspections/vehicle/${i.vehicle.id}/fahrauftrag.pdf" target="_blank" rel="noopener"
          title="Auftrag für den Fahrer als PDF öffnen: Fahrzeug zur Prüfstelle bringen">📄 Fahrauftrag</a>` : ''}
        ${canEdit ? html`<button class="btn btn-sm" data-insp="edit" data-id="${i.id}">Bearbeiten</button>` : ''}
        ${i.log_count ? html`<button class="btn btn-sm" data-insp="log" data-id="${i.id}">Nachweise (${i.log_count})</button>` : ''}
        ${canEdit ? html`<button class="btn btn-sm btn-ghost" data-insp="del" data-id="${i.id}" aria-label="Löschen">🗑</button>` : ''}
      </div></td></tr>`)}</tbody></table></div>`;
}

function kindOptions(selected, vehicleType) {
  const suggested = INSPECTION_KINDS.filter((k) => !vehicleType || !k.types.length || k.types.includes(vehicleType));
  const rest = INSPECTION_KINDS.filter((k) => !suggested.includes(k));
  const opt = (k) => html`<option value="${k.key}" ${k.key === selected ? 'selected' : ''}>${k.label}</option>`;
  return html`${suggested.map(opt)}${rest.length ? html`<optgroup label="Weitere">${rest.map(opt)}</optgroup>` : ''}`;
}

const dec = (fd, k) => {
  const s = String(fd.get(k) ?? '').trim().replace(/\s/g, '').replace(',', '.');
  return s === '' ? null : s;
};

/** Neue Prüffrist oder bearbeiten. vehicle = feste Zuordnung; sonst Auswahl aus vehicles. */
export async function inspectionDialog({ entry = null, vehicle = null, vehicles = [] }) {
  const x = entry || {};
  const kind = x.kind || 'uvv';
  const vType = entry?.vehicle.type || vehicle?.type;
  const preset = find(INSPECTION_KINDS, kind);
  const dlgPromise = formDialog({
    title: entry ? `Prüffrist bearbeiten – ${entry.vehicle.number}` : `Neue Prüffrist${vehicle ? ` – ${vehicle.number} ${vehicle.name}` : ''}`,
    content: html`
      ${!entry && !vehicle ? html`<label class="field"><span>Fahrzeug</span>
        <select name="vehicle_id" required><option value="">– bitte wählen –</option>
          ${vehicles.map((v) => html`<option value="${v.id}" data-type="${v.type}">${v.number} · ${v.name}${v.plate ? ` (${v.plate})` : ''}</option>`)}
        </select></label>` : ''}
      <div class="grid-2">
        <label class="field"><span>Art</span><select name="kind" data-insp-kind>${kindOptions(kind, vType)}</select></label>
        <label class="field"><span>Bezeichnung</span><input name="label" maxlength="120" value="${x.label || preset.label}" data-insp-label></label>
        <label class="field"><span>Intervall (Monate)</span><input name="interval_months" inputmode="numeric" value="${entry ? x.interval_months ?? '' : preset.months ?? ''}" data-insp-months></label>
        <label class="field"><span>Intervall (Betriebsstunden)</span><input name="interval_hours" inputmode="decimal" value="${entry ? x.interval_hours ?? '' : preset.hours ?? ''}" data-insp-hours></label>
        <label class="field"><span>Letzte Prüfung am</span><input type="date" name="last_date" value="${x.last_date || ''}" max="${todayYmd()}"></label>
        <label class="field"><span>… bei Betriebsstunden</span><input name="last_hours" inputmode="decimal" value="${x.last_hours ?? ''}"></label>
        <label class="field"><span>Nächste Fälligkeit</span><input type="date" name="due_date" value="${x.due_date || ''}"></label>
        <label class="field"><span>… bzw. bei Betriebsstunden</span><input name="due_hours" inputmode="decimal" value="${x.due_hours ?? ''}"></label>
      </div>
      <p class="small muted">Nächste Fälligkeit leer lassen = wird aus letzter Prüfung + Intervall berechnet (z. B. Datum der Prüfplakette bzw. aus dem Prüfbuch).
        Die Intervalle der Vorlagen sind Startwerte – maßgeblich ist euer Prüfbuch.</p>
      <label class="field"><span>Notiz</span><textarea name="notes" rows="2" maxlength="2000" placeholder="z. B. Prüfer, Prüfstelle, Besonderheiten">${x.notes || ''}</textarea></label>`,
    onSubmit: (fd) => {
      const body = {
        kind: fd.get('kind'),
        label: fd.get('label'),
        interval_months: dec(fd, 'interval_months'),
        interval_hours: dec(fd, 'interval_hours'),
        last_date: fd.get('last_date') || null,
        last_hours: dec(fd, 'last_hours'),
        due_date: fd.get('due_date') || null,
        due_hours: dec(fd, 'due_hours'),
        notes: fd.get('notes'),
      };
      // Leere Fälligkeit beim Bearbeiten neu berechnen lassen
      if (entry) {
        if (!body.due_date && body.last_date && body.interval_months) delete body.due_date;
        if (body.due_hours === null && body.last_hours !== null && body.interval_hours) delete body.due_hours;
        return api(`/inspections/${entry.id}`, { method: 'PATCH', body: recompute(entry, body) });
      }
      if (!body.due_date) delete body.due_date;
      if (body.due_hours === null) delete body.due_hours;
      return api('/inspections', { method: 'POST', body: { ...body, vehicle_id: Number(vehicle?.id || fd.get('vehicle_id')) || null } });
    },
  });
  wireKindPreset(entry);
  const r = await dlgPromise;
  if (r) toast('Prüffrist gespeichert.', 'ok');
  return r;
}

/** Beim Bearbeiten: leere Fälligkeit aus letzter Prüfung + Intervall berechnen (Server rechnet nur bei neuen Fristen selbst). */
function recompute(entry, body) {
  if (!('due_date' in body) && body.last_date && body.interval_months) {
    const [y, m, d] = body.last_date.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + Number(body.interval_months), 1));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(d, last));
    body.due_date = t.toISOString().slice(0, 10);
  }
  if (!('due_hours' in body) && body.last_hours !== null && body.interval_hours) {
    body.due_hours = Number(body.last_hours) + Number(body.interval_hours);
  }
  return body;
}

/** Vorlage gewählt → Bezeichnung und Intervalle vorbelegen (nur solange nicht von Hand geändert). */
function wireKindPreset(entry) {
  const dlg = document.querySelector('dialog.dlg:last-of-type');
  if (!dlg) return;
  const sel = dlg.querySelector('[data-insp-kind]');
  const label = dlg.querySelector('[data-insp-label]');
  const months = dlg.querySelector('[data-insp-months]');
  const hours = dlg.querySelector('[data-insp-hours]');
  const touched = new Set(entry ? ['label', 'months', 'hours'] : []);
  label.addEventListener('input', () => touched.add('label'));
  months.addEventListener('input', () => touched.add('months'));
  hours.addEventListener('input', () => touched.add('hours'));
  sel.addEventListener('change', () => {
    const p = find(INSPECTION_KINDS, sel.value);
    if (!touched.has('label')) label.value = p.label;
    if (!touched.has('months')) months.value = p.months ?? '';
    if (!touched.has('hours')) hours.value = p.hours ?? '';
  });
  // Fahrzeugwahl: passende Vorlagen zuerst (nur Hinweis, alle bleiben wählbar)
  const vsel = dlg.querySelector('select[name=vehicle_id]');
  vsel?.addEventListener('change', () => {
    const type = vsel.selectedOptions[0]?.dataset.type;
    const cur = sel.value;
    setHtml(sel, kindOptions(cur, type));
  });
}

/** Vorschlag für die neue Fälligkeit: Prüfdatum + Intervall (Monatsende wird gekappt). */
function suggestDate(doneYmd, months) {
  if (!doneYmd || !months) return '';
  const [y, m, d] = doneYmd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + Number(months), 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

export async function doneDialog(entry) {
  let defect = false;
  const byHours = entry.due_hours != null || Boolean(entry.interval_hours);
  const byDate = Boolean(entry.due_date || entry.interval_months) || !byHours;
  const early = entry.status === 'ok';
  const dlgPromise = formDialog({
    title: `Prüfung erledigt – ${entry.vehicle.number} · ${entry.label}`,
    okLabel: 'Erledigt speichern',
    content: html`${early ? html`<p class="notice">Diese Prüfung ist noch nicht fällig${entry.due_date ? ` (fällig ${fmtYmd(entry.due_date)})` : ''} – sie wird vorzeitig als erledigt gebucht.</p>` : ''}
      <div class="grid-2">
        <label class="field"><span>Geprüft am</span><input type="date" name="done_date" value="${todayYmd()}" max="${todayYmd()}" required data-done-date></label>
        <label class="field"><span>Betriebsstunden${byHours ? ' (Pflicht)' : ''}</span>
          <input name="hours" inputmode="decimal" value="${entry.current_hours?.hours ?? ''}" ${byHours ? 'required' : ''} data-done-hours></label>
      </div>
      <fieldset class="field"><legend>Ergebnis</legend>
        <label class="check"><input type="radio" name="result" value="ok" checked> Ohne Mängel</label>
        <label class="check"><input type="radio" name="result" value="maengel"> Mit Mängeln (bitte zusätzlich als Mangel melden)</label>
      </fieldset>
      <div class="grid-2">
        ${byDate ? html`<label class="field"><span>Neues Prüfdatum (nächste Fälligkeit) – Pflicht</span>
          <input type="date" name="next_due_date" required data-next-date>
          <button type="button" class="btn btn-sm btn-ghost" data-suggest-date hidden></button></label>` : ''}
        ${byHours ? html`<label class="field"><span>Nächste Fälligkeit bei Betriebsstunden – Pflicht</span>
          <input name="next_due_hours" inputmode="decimal" required data-next-hours>
          <button type="button" class="btn btn-sm btn-ghost" data-suggest-hours hidden></button></label>` : ''}
      </div>
      <p class="small muted">Das neue Prüfdatum steht auf dem Prüfbericht bzw. der Plakette. Den Prüfbericht als PDF unter Fahrzeugakte → Dokumente ablegen (Art „Prüfbericht“).</p>
      <label class="field"><span>Bemerkung</span><textarea name="note" rows="2" maxlength="2000" placeholder="z. B. Prüfer, Plakette, festgestellte Mängel"></textarea></label>`,
    onSubmit: (fd) => {
      defect = fd.get('result') === 'maengel';
      return api(`/inspections/${entry.id}/done`, {
        method: 'POST',
        body: {
          done_date: fd.get('done_date'), hours: dec(fd, 'hours'), result: fd.get('result'), note: fd.get('note'),
          next_due_date: fd.get('next_due_date') || undefined, next_due_hours: dec(fd, 'next_due_hours') ?? undefined,
        },
      });
    },
  });
  wireSuggestions(entry);
  const r = await dlgPromise;
  if (r) {
    toast(`${entry.label} als erledigt gespeichert.`, 'ok');
    if (defect) toast('Festgestellte Mängel bitte zusätzlich über „+ Mangel melden“ erfassen.', 'info', 6000);
  }
  return r;
}

/** Vorschlag aus dem Intervall als Knopf zum Übernehmen – eingetragen wird nur bewusst. */
function wireSuggestions(entry) {
  const dlg = document.querySelector('dialog.dlg:last-of-type');
  if (!dlg) return;
  const done = dlg.querySelector('[data-done-date]');
  const hours = dlg.querySelector('[data-done-hours]');
  const bDate = dlg.querySelector('[data-suggest-date]');
  const bHours = dlg.querySelector('[data-suggest-hours]');
  const update = () => {
    if (bDate) {
      const s = suggestDate(done.value, entry.interval_months);
      bDate.hidden = !s;
      bDate.dataset.value = s;
      bDate.textContent = s ? `Vorschlag ${fmtYmd(s)} übernehmen (${entry.interval_months} Monate)` : '';
    }
    if (bHours) {
      const h = Number(String(hours.value).replace(/\s/g, '').replace(',', '.'));
      const s = entry.interval_hours && hours.value !== '' && Number.isFinite(h) ? Math.round((h + Number(entry.interval_hours)) * 10) / 10 : null;
      bHours.hidden = s === null;
      bHours.dataset.value = s ?? '';
      bHours.textContent = s !== null ? `Vorschlag ${fmtNum(s)} Bh übernehmen` : '';
    }
  };
  done.addEventListener('input', update);
  hours?.addEventListener('input', update);
  bDate?.addEventListener('click', () => { dlg.querySelector('[data-next-date]').value = bDate.dataset.value; });
  bHours?.addEventListener('click', () => { dlg.querySelector('[data-next-hours]').value = String(bHours.dataset.value).replace('.', ','); });
  update();
}

export async function logDialog(entry) {
  const { log } = await api(`/inspections/${entry.id}/log`);
  await formDialog({
    title: `Nachweise – ${entry.vehicle.number} · ${entry.label}`,
    okLabel: 'Schließen',
    content: html`<ul class="hist-list">${log.map((l) => html`<li>
      <div class="hist-head"><strong>${fmtYmd(l.done_date)}</strong>
        ${l.result === 'ok' ? html`<span class="badge badge-green">ohne Mängel</span>` : html`<span class="badge badge-orange">mit Mängeln</span>`}
        ${l.hours != null ? html`<span class="muted small">${fmtNum(l.hours)} Bh</span>` : ''}
        <span class="muted small">eingetragen von ${l.created_by}</span></div>
      ${l.note ? html`<div class="pre small">${l.note}</div>` : ''}</li>`)}</ul>`,
  });
}

/**
 * Klick auf [data-insp] auswerten. list = aktuell angezeigte Fristen, reload = neu laden.
 * Gibt true zurück, wenn der Klick behandelt wurde.
 */
export async function handleInspectionClick(e, { list, reload, confirm }) {
  const el = e.target.closest('[data-insp]');
  if (!el) return false;
  const entry = list().find((i) => i.id === Number(el.dataset.id));
  if (!entry) return true;
  try {
    const a = el.dataset.insp;
    if (a === 'done' && await doneDialog(entry)) await reload();
    else if (a === 'edit' && await inspectionDialog({ entry })) await reload();
    else if (a === 'log') await logDialog(entry);
    else if (a === 'del' && await confirm(`Prüffrist „${entry.label}“ für ${entry.vehicle.number} samt Nachweisen löschen?`, { okLabel: 'Löschen', danger: true })) {
      await api(`/inspections/${entry.id}`, { method: 'DELETE' });
      toast('Prüffrist gelöscht.', 'ok');
      await reload();
    }
  } catch (ex) {
    toast(ex.message, 'error', 5000);
  }
  return true;
}
