// Prüffristen aller Fahrzeuge mit Ampel (überfällig / bald fällig / in Ordnung).
// Route: #/pruefungen[?status=ueberfaellig|bald|faellig|ok|offen]
import { api } from '../api.js';
import { INSPECTION_KINDS, VEHICLE_TYPES } from '../constants.js';
import { confirmDialog } from '../dialog.js';
import { handleInspectionClick, inspectionDialog, inspectionTable } from '../inspections-ui.js';
import { importDialog, importsDialog } from '../inspection-import-ui.js';
import { $, html, setHtml, toast } from '../util.js';

export const instanceKey = () => 'pruefungen';

const FILTERS = [
  { key: '', label: 'Alle' },
  { key: 'faellig', label: 'Fällig (überfällig + bald)' },
  { key: 'ueberfaellig', label: 'Überfällig' },
  { key: 'bald', label: 'Bald fällig' },
  { key: 'ok', label: 'In Ordnung' },
  { key: 'offen', label: 'Ohne Termin' },
];

export async function mount(root, route) {
  const f = { status: route.params.get('status') || '', kind: '', type: '', q: '' };
  let all = [];
  let canEdit = false;
  let canFinishEarly = false;
  let shown = [];

  setHtml(root, html`<section class="page wide">
    <div class="page-head"><h1>Prüffristen</h1>
      <div class="row"><button class="btn" data-action="export" title="Aktuelle Liste (mit den gewählten Filtern) als Excel-Datei">⇩ Excel-Liste</button>
        <button class="btn" data-action="imports" hidden>Letzte Importe</button>
        <button class="btn" data-action="import" hidden>⇪ Excel importieren</button>
        <button class="btn btn-primary" data-action="new" hidden>+ Prüffrist</button></div></div>
    <div id="insp-tiles" class="insp-tiles"></div>
    <form class="toolbar insp-filter" data-form="filter" role="search">
      <select name="status" aria-label="Status">${FILTERS.map((x) => html`<option value="${x.key}" ${x.key === f.status ? 'selected' : ''}>${x.label}</option>`)}</select>
      <select name="kind" aria-label="Art"><option value="">Alle Arten</option>${INSPECTION_KINDS.map((k) => html`<option value="${k.key}">${k.label}</option>`)}</select>
      <select name="type" aria-label="Fahrzeugart"><option value="">Alle Fahrzeuge</option>${VEHICLE_TYPES.map((t) => html`<option value="${t.key}">${t.label}</option>`)}</select>
      <input type="search" name="q" placeholder="Fahrzeug, Kennzeichen, Prüfung …" aria-label="Suchen">
    </form>
    <div id="insp-body"><p class="loading">Wird geladen …</p></div>
  </section>`);
  const body = $('#insp-body', root);

  function tiles() {
    const c = { ueberfaellig: 0, bald: 0, ok: 0, offen: 0 };
    for (const i of all) c[i.status]++;
    const tile = (key, label, cls) => html`<button class="insp-tile ${cls} ${f.status === key ? 'active' : ''}" data-action="tile" data-key="${key}">
      <span class="insp-n">${c[key]}</span><span>${label}</span></button>`;
    setHtml($('#insp-tiles', root), html`${tile('ueberfaellig', 'Überfällig', 't-red')}${tile('bald', 'In 30 Tagen / 50 Bh fällig', 't-orange')}
      ${tile('ok', 'In Ordnung', 't-green')}${c.offen ? tile('offen', 'Ohne Termin / Bh-Stand', 't-grey') : ''}`);
  }

  function render() {
    const q = f.q.toLowerCase();
    shown = all.filter((i) => (!f.status || (f.status === 'faellig' ? ['ueberfaellig', 'bald'].includes(i.status) : i.status === f.status))
      && (!f.kind || i.kind === f.kind) && (!f.type || i.vehicle.type === f.type)
      && (!q || `${i.vehicle.number} ${i.vehicle.name} ${i.vehicle.plate || ''} ${i.label} ${i.notes}`.toLowerCase().includes(q)));
    tiles();
    if (!all.length) {
      setHtml(body, html`<div class="card empty"><p>Noch keine Prüffristen erfasst.</p>
        ${canEdit ? html`<p class="small muted">Vorhandene Excel-Liste mit „⇪ Excel importieren“ übernehmen – oder einzeln mit „+ Prüffrist“ bzw. in der Fahrzeugakte im Reiter „Prüffristen“ anlegen.</p>` : ''}</div>`);
      return;
    }
    setHtml(body, shown.length ? inspectionTable(shown, { canEdit, canFinishEarly })
      : html`<div class="card empty"><p>Keine Prüffristen zu diesem Filter.</p></div>`);
  }

  async function load() {
    const data = await api('/inspections');
    all = data.inspections;
    canEdit = data.can_edit;
    canFinishEarly = data.can_finish_early;
    for (const a of ['new', 'import', 'imports']) $(`[data-action=${a}]`, root).hidden = !canEdit;
    render();
  }

  root.addEventListener('click', async (e) => {
    if (await handleInspectionClick(e, { list: () => shown, reload: load, confirm: confirmDialog })) return;
    const el = e.target.closest('[data-action]');
    if (!el) return;
    if (el.dataset.action === 'tile') {
      f.status = f.status === el.dataset.key ? '' : el.dataset.key;
      $('select[name=status]', root).value = f.status;
      render();
    } else if (el.dataset.action === 'export') {
      const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
      location.href = `/api/inspections/export.xlsx${p.size ? `?${p}` : ''}`;
    } else if (el.dataset.action === 'import') {
      try {
        if (await importDialog()) await load();
      } catch (ex) {
        toast(ex.message, 'error', 5000);
      }
    } else if (el.dataset.action === 'imports') {
      try {
        if (await importsDialog()) await load();
      } catch (ex) {
        toast(ex.message, 'error', 5000);
      }
    } else if (el.dataset.action === 'new') {
      const { vehicles } = await api('/vehicles');
      if (await inspectionDialog({ vehicles: vehicles.filter((v) => v.active) })) await load();
    }
  });
  const onFilter = (e) => {
    const form = e.target.closest('form[data-form=filter]');
    if (!form) return;
    if (e.type === 'submit') e.preventDefault();
    Object.assign(f, { status: form.status.value, kind: form.kind.value, type: form.type.value, q: form.q.value.trim() });
    render();
  };
  root.addEventListener('change', onFilter);
  root.addEventListener('input', onFilter);
  root.addEventListener('submit', onFilter);

  try {
    await load();
  } catch (e) {
    setHtml(body, html`<div class="card empty"><p>${e.message}</p></div>`);
  }
  return {
    update(r) {
      const s = r.params.get('status') || '';
      if (s !== f.status) {
        f.status = s;
        $('select[name=status]', root).value = s;
        render();
      }
    },
  };
}
