// Fahrzeugseite nach dem QR-Scan.
//  - Fahrer: alle offenen Mängel des Fahrzeugs mit Status und voraussichtlichem Termin, „Mangel melden“
//  - Werkstatt: Fahrzeugakte mit Reitern (Übersicht, Aufträge & Historie, Datenblatt, Dokumente,
//    Fehlercodes, Schaltplan, Bauteile, Handbücher)
// Routen: #/fahrzeug/<id>[/<reiter>][/auftrag/<auftragId>]   und   #/fahrzeug/nr/<Nummer>
import { api, upload } from '../api.js';
import { AREAS, DOC_KINDS, labelOf } from '../constants.js';
import {
  areaChips, fileThumbs, orderStatusBadge, plannedInfo, progressStepper, readinessBadge, reportMeta, typeLabel,
  vehicleStatusBadge,
} from '../components.js';
import {
  $, debounce, fmtDate, fmtDateTime, fmtNum, fmtYmd, html, legacyHtml, markSnippet, setHtml, toast, todayYmd,
} from '../util.js';
import { confirmDialog, formDialog } from '../dialog.js';
import { openOrderPanel } from './order-panel.js';
import { openPageViewer } from './page-viewer.js';
import { errorHelpCard, grovePart, locationButton } from '../repair-help-view.js';
import { similarBlock, symptomBlock } from '../repair-tools.js';
import { handleInspectionClick, inspectionBadge, inspectionDialog, inspectionTable } from '../inspections-ui.js';

const SOURCE_LABEL = { auftrag: 'aus Auftrag', hand: 'von Hand', meldung: 'aus Meldung' };

const TABS = [
  { key: 'uebersicht', label: 'Übersicht' },
  { key: 'historie', label: 'Aufträge & Historie' },
  { key: 'datenblatt', label: 'Datenblatt' },
  { key: 'dokumente', label: 'Dokumente' },
  { key: 'pruefungen', label: 'Prüffristen' },
  { key: 'fehlercodes', label: 'Fehlercodes', count: 'error_codes' },
  { key: 'schaltplan', label: 'Schaltplan', need: 'schematic' },
  { key: 'bauteile', label: 'Bauteile', count: 'components' },
  { key: 'handbuecher', label: 'Handbücher', count: 'manuals', alt: 'messages' },
];

/** Anderes Fahrzeug = neue Ansicht (app.js baut dann neu auf statt update aufzurufen). */
export const instanceKey = (route) => route.parts.slice(0, 2).join('/');

export async function mount(root, route, ctx) {
  // Nummer aus QR-Code/Link auflösen
  if (route.parts[1] === 'nr') {
    try {
      const { vehicle } = await api(`/vehicles/lookup?nr=${encodeURIComponent(route.parts[2] || '')}`);
      location.replace(`#/fahrzeug/${vehicle.id}`);
    } catch (e) {
      setHtml(root, html`<section class="page narrow"><div class="card empty"><p>${e.message}</p>
        <a class="btn btn-primary" href="#/melden">Zum Meldeformular</a></div></section>`);
    }
    return {};
  }
  const vehicleId = Number(route.parts[1]);
  // Akte: Werkstatt bearbeitet, Mechaniker liest; Fahrer sehen die Fahrerseite
  return ctx.has('akte_sehen') ? mountFile(root, route, ctx, vehicleId) : mountDriver(root, vehicleId);
}

/* ===================================================================== Fahrer */

async function mountDriver(root, vehicleId) {
  async function load() {
    const { vehicle: v, reports } = await api(`/vehicles/${vehicleId}/status`);
    const open = reports.filter((r) => r.status === 'neu' || r.status === 'auftrag');
    const closed = reports.filter((r) => !open.includes(r));
    setHtml(root, html`<section class="page narrow">
      <div class="card vf-head">
        <div class="vf-title"><span class="veh-no">${v.number}</span>
          <div><div class="veh-name">${v.name}</div><div class="muted small">${typeLabel(v.type)}${v.plate ? html` · ${v.plate}` : ''}</div></div></div>
        ${vehicleStatusBadge(v.status)}
      </div>
      <a class="btn btn-primary btn-lg btn-block" href="#/melden?fahrzeug=${v.id}">+ Neuen Mangel melden</a>
      <h2 class="section-title">Offene Mängel (${open.length})</h2>
      ${open.length ? html`<div class="stack">${open.map(driverCard)}</div>`
        : html`<div class="card empty"><p>✅ Für dieses Fahrzeug sind keine offenen Mängel gemeldet.</p></div>`}
      ${closed.length ? html`<h2 class="section-title">Erledigt in den letzten 30 Tagen</h2>
        <div class="stack">${closed.map(driverCard)}</div>` : ''}
      <p class="muted small">Prüfen Sie vor einer neuen Meldung, ob der Mangel schon oben steht.</p>
    </section>`);
  }

  function driverCard(r) {
    return html`<article class="card report-card r-${r.readiness}">
      <div class="rc-head"><span class="nr">${r.number}</span>${readinessBadge(r.readiness, { short: true })}
        ${r.mine ? html`<span class="badge badge-blue">Ihre Meldung</span>` : ''}</div>
      ${areaChips(r.areas)}
      <p class="rc-desc">${r.description}</p>
      <div class="rc-meta"><span>🕒 gemeldet ${fmtDateTime(r.created_at)}</span></div>
      ${fileThumbs(r.files)}
      ${progressStepper(r)}
      ${plannedInfo(r)}
    </article>`;
  }

  await load();
  const onVisible = () => document.visibilityState === 'visible' && load().catch(() => {});
  document.addEventListener('visibilitychange', onVisible);
  return { unmount: () => document.removeEventListener('visibilitychange', onVisible) };
}

/* ===================================================================== Werkstatt */

async function mountFile(root, route, ctx, vehicleId) {
  let file = await api(`/vehicles/${vehicleId}/file`);
  let tab = 'uebersicht';
  let orderId = null;
  let panelCtl = null;
  let openedInApp = false;
  const state = { historyQ: '', errorQ: '', compQ: '', sheetQ: '', docQ: '', docScope: '', msgQ: '' };

  const visibleTabs = () => TABS.filter((t) => {
    if (t.need) return Boolean(file[t.need]);
    if (!t.count) return true;
    return file.counts[t.count] > 0 || (t.alt && file.counts[t.alt] > 0);
  });

  const v = () => file.vehicle;
  setHtml(root, html`<section class="page wide ${ctx.has('akte_bearbeiten') ? '' : 'akte-readonly'}">
    <div id="vf-head"></div>
    <nav class="tabs" id="vf-tabs" aria-label="Fahrzeugakte"></nav>
    <div id="vf-body"><p class="loading">Wird geladen …</p></div>
  </section>
  <div class="panel-backdrop" id="panel-backdrop" hidden></div>
  <aside class="panel" id="panel" hidden aria-label="Auftragsdetail"></aside>`);
  const body = $('#vf-body', root);

  function renderHead() {
    const x = v();
    setHtml($('#vf-head', root), html`<div class="card vf-head">
      <div class="vf-title"><span class="veh-no">${x.number}</span>
        <div><div class="veh-name">${x.name}</div>
          <div class="muted small">${typeLabel(x.type)}${x.plate ? html` · ${x.plate}` : ''}${x.location ? html` · ${x.location}` : ''}${x.active ? '' : html` · <strong>inaktiv</strong>`}</div></div></div>
      <div class="row">${vehicleStatusBadge(x.status)}
        <a class="btn btn-sm" href="#/melden?fahrzeug=${x.id}">+ Mangel melden</a>
        <a class="btn btn-sm ws-only" href="#/dispo/neu/${x.id}" title="Mängelbericht auf der Firmenvorlage, an die Dispo übergeben">📝 Mängelbericht Dispo</a>
        <a class="btn btn-sm ws-only" href="/api/vehicles/${x.id}/qr.svg" target="_blank" rel="noopener">QR-Code</a></div>
    </div>`);
    setHtml($('#vf-tabs', root), visibleTabs().map((t) => html`<a href="#/fahrzeug/${x.id}/${t.key}" class="${t.key === tab ? 'active' : ''}">${t.label}${tabCount(t)}</a>`));
  }

  function tabCount(t) {
    const c = file.counts;
    const n = { historie: c.orders_open + c.reports_open, datenblatt: c.datasheets, dokumente: c.documents }[t.key];
    return n ? html` <span class="count">${n}</span>` : '';
  }

  /* -------------------------------------------------- Reiter */

  async function renderUebersicht() {
    const x = v();
    const [{ reports }, insp] = await Promise.all([api(`/vehicles/${x.id}/status`), api(`/inspections/vehicle/${x.id}`).catch(() => null)]);
    const open = reports.filter((r) => r.status === 'neu' || r.status === 'auftrag');
    const dueInsp = (insp?.inspections || []).filter((i) => i.status === 'ueberfaellig' || i.status === 'bald');
    const s = file.sync;
    const maxArea = Math.max(1, ...file.area_stats.map((a) => a.total));
    const ob = file.onboarding;
    const mayOnboard = ctx.has('fahrzeuge_anlegen') || ctx.has('fahrzeuge_verwalten');
    const li = file.last_inspection;
    const liHours = li ? [['Betriebsstunden', li.operating_hours], ['Betriebsstunden UW', li.hours_uw],
      ['Betriebsstunden OW', li.hours_ow], ['Betriebsstunden gesamt', li.hours_total]].filter(([, value]) => value != null) : [];
    const nx = li?.next;
    const monthName = (ym) => new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' }).format(new Date(`${ym}-15T12:00:00`));
    const monthBadge = (m) => (m < 0
      ? html`<span class="badge badge-red">seit ${-m} ${m === -1 ? 'Monat' : 'Monaten'} überfällig</span>`
      : html`<span class="badge badge-${m <= 1 ? 'orange' : 'green'}">${m === 0 ? 'diesen Monat' : m === 1 ? 'nächsten Monat' : `in ${m} Monaten`}</span>`);
    const restBadge = (h, unit, interval) => (h.remaining === null ? ''
      : h.remaining <= 0 ? html`<span class="badge badge-red">${h.remaining === 0 ? 'jetzt fällig' : `${fmtNum(-h.remaining)} ${unit} überfällig`}</span>`
        : html`<span class="badge badge-${h.remaining <= interval / 10 ? 'orange' : 'green'}">noch ${fmtNum(h.remaining)} ${unit}</span>`);
    const dueLine = (h, unit, interval, label = '') => html`<div class="small">oder bei ${label ? `${label} ` : ''}${fmtNum(h.due)} ${unit} ${restBadge(h, unit, interval)}
      ${h.current !== null ? html`<span class="muted">Stand ${fmtNum(h.current)} ${unit} am ${fmtYmd(h.current_date)}</span>` : html`<span class="muted">kein neuerer Stand gemeldet</span>`}</div>`;
    const obCard = ob && !ob.completed
      ? html`<div class="card insp-alert ob-alert"><strong>📥 Unterlagen unvollständig:</strong> ${ob.done} von ${ob.total} Pflicht-Unterlagen eingelesen${ob.busy ? ' (Aufbereitung läuft)' : ''}.
          ${mayOnboard ? html`<a href="#/einlesen/${x.id}">Unterlagen nachreichen</a>` : ''}</div>`
      : '';
    setHtml(body, html`${obCard}${dueInsp.length ? html`<div class="card insp-alert ${dueInsp.some((i) => i.status === 'ueberfaellig') ? 'is-red' : ''}">
        <strong>⏰ Prüffristen:</strong> ${dueInsp.map((i, n) => html`${n ? ' · ' : ''}${i.label} ${inspectionBadge(i.status)}`)}
        <a href="#/fahrzeug/${x.id}/pruefungen">Anzeigen</a></div>` : ''}
    <div class="vf-grid">
      <section class="card">
        <h2>Stammdaten</h2>
        <dl class="kv">
          <dt>Nummer</dt><dd>${x.number}</dd>
          <dt>Bezeichnung</dt><dd>${x.name}</dd>
          <dt>Art</dt><dd>${typeLabel(x.type)}</dd>
          <dt>Kennzeichen</dt><dd>${x.plate || '–'}</dd>
          <dt>FIN</dt><dd class="mono">${x.vin || '–'}</dd>
          <dt>Baujahr</dt><dd>${x.year_built ?? '–'}</dd>
          <dt>Standort</dt><dd>${x.location || '–'}</dd>
          ${x.notes ? html`<dt>Notizen</dt><dd class="pre">${x.notes}</dd>` : ''}
          ${file.models.length ? html`<dt>Herstellerdaten</dt><dd>${file.models.join(', ')}</dd>` : ''}
        </dl>
        <h2>Letzte Inspektion</h2>
        ${li ? html`<dl class="kv">
          <dt>Datum</dt><dd>${li.date ? fmtYmd(li.date) : '–'}</dd>
          <dt>Kilometer</dt><dd>${li.mileage_km != null ? `${fmtNum(li.mileage_km)} km` : '–'}</dd>
          ${liHours.length ? liHours.map(([label, value]) => html`<dt>${label}</dt><dd>${fmtNum(value)} h</dd>`)
            : html`<dt>Betriebsstunden</dt><dd>–</dd>`}
          ${nx ? html`<dt>Nächste fällig</dt><dd>${nx.due_month ? html`${monthName(nx.due_month)} ${monthBadge(nx.months)}` : '–'}
            ${nx.hours.map((h) => dueLine(h, 'h', nx.interval_hours, h.label))}
            ${nx.km ? dueLine(nx.km, 'km', nx.interval_km) : ''}
            <div class="small muted">${nx.interval_months === 6 ? 'halbjährlich' : 'jährlich'} oder alle ${nx.interval_km ? `${fmtNum(nx.interval_km)} km` : `${fmtNum(nx.interval_hours)} h`}</div></dd>` : ''}
        </dl>
        <p class="small muted">Aus der Reparaturhistorie. <a href="#/fahrzeug/${x.id}/historie">Eintrag ansehen</a></p>`
          : html`<p class="muted">Keine Inspektion in der Reparaturhistorie gefunden.</p>`}
      </section>
      <section class="card">
        <h2>Offene Aufträge</h2>
        ${x.open_orders.length ? html`<ul class="link-list">${x.open_orders.map((o) => html`<li>
          <button class="link-btn" data-action="open-order" data-id="${o.id}">${o.number}</button> ${orderStatusBadge(o.status)}</li>`)}</ul>`
          : html`<p class="muted">Keine offenen Aufträge.</p>`}
        <h2>Häufigste Bereiche</h2>
        ${file.area_stats.length ? html`<ul class="bars">${file.area_stats.map((a) => html`<li>
          <span class="bar-label">${labelOf(AREAS, a.area)}</span>
          <meter min="0" max="${maxArea}" value="${a.total}"></meter>
          <span class="bar-val">${a.total}${a.last_year !== a.total ? html` <span class="muted small">(${a.last_year} in 12 Mon.)</span>` : ''}</span></li>`)}</ul>`
          : html`<p class="muted">Noch keine Meldungen im Mängelmelder.</p>`}
        ${file.counts.repairs ? html`<p class="small muted">Dazu ${file.counts.repairs} Einträge in der Reparaturhistorie${file.counts.defect_lists ? ` und ${file.counts.defect_lists} archivierte Mängellisten` : ''} (Reiter „Aufträge & Historie“).</p>` : ''}
      </section>
    </div>
    <h2 class="section-title">Offene Mängel (${open.length})</h2>
    ${open.length ? html`<div class="inbox-list">${open.map((r) => html`<article class="card report-card r-${r.readiness}">
        <div class="rc-head"><span class="nr">${r.number}</span>${readinessBadge(r.readiness)}
          ${r.order ? html`<button class="link-btn" data-action="open-order" data-id="${r.order.id}">${r.order.number}</button>` : html`<a href="#/werkstatt/eingang">im Eingang</a>`}</div>
        ${areaChips(r.areas)}
        <p class="rc-desc">${r.description}</p>
        ${reportMeta(r)}
        ${fileThumbs(r.files)}
        ${plannedInfo(r)}
      </article>`)}</div>` : html`<div class="card empty"><p>Keine offenen Mängel.</p></div>`}
    <p class="muted small">${s?.taken_over_at ? html`Historie, Datenblätter und Dokumente der Werkstatt-Plattform übernommen am ${fmtDateTime(s.taken_over_at)} – sie werden jetzt hier gepflegt.`
      : s ? html`Daten der Werkstatt-Plattform: Stand ${fmtDateTime(s.source_time || s.synced_at)} (abgeglichen ${fmtDateTime(s.synced_at)}).`
        : 'Noch keine Daten aus der Werkstatt-Plattform übernommen (npm run uebernahme).'}</p>`);
  }

  async function renderHistorie() {
    const h = await api(`/vehicles/${vehicleId}/history?q=${encodeURIComponent(state.historyQ)}`);
    const done = h.orders.filter((o) => o.status === 'erledigt');
    const openO = h.orders.filter((o) => o.status !== 'erledigt');
    const orderRows = (list) => html`<div class="table-wrap"><table class="data responsive">
      <thead><tr><th>Auftrag</th><th>Status</th><th>Bereiche</th><th>Mechaniker</th><th>Termin / erledigt</th><th class="right">Std.</th></tr></thead>
      <tbody>${list.map((o) => html`<tr class="clickable" data-action="open-order" data-id="${o.id}">
        <td data-label="Auftrag"><strong>${o.number}</strong>${o.readiness && o.status !== 'erledigt' ? html` ${readinessBadge(o.readiness, { short: true })}` : ''}</td>
        <td data-label="Status">${orderStatusBadge(o.status)}</td>
        <td data-label="Bereiche">${areaChips(o.areas)}</td>
        <td data-label="Mechaniker">${o.mechanic?.name || '–'}</td>
        <td data-label="Termin">${o.status === 'erledigt' ? fmtDate(o.completed_at) : o.planned_date ? html`📅 ${fmtYmd(o.planned_date)}` : '–'}</td>
        <td data-label="Stunden" class="right">${fmtNum(o.total_hours)}</td></tr>`)}</tbody></table></div>`;
    setHtml(body, html`
      <form class="toolbar" data-form="history" role="search">
        <input type="search" name="q" value="${state.historyQ}" placeholder="In Aufträgen, Meldungen, Reparaturen und Mängellisten suchen (z. B. Hydraulik, Bremse, Fehlercode)" aria-label="Historie durchsuchen">
        <button class="btn" type="submit">Suchen</button>
      </form>
      <h2 class="section-title">Offene Aufträge (${openO.length})</h2>
      ${openO.length ? orderRows(openO) : html`<p class="muted">Keine.</p>`}
      <h2 class="section-title">Erledigte Aufträge (${done.length})</h2>
      ${done.length ? orderRows(done) : html`<p class="muted">Keine.</p>`}
      ${h.reports.length ? html`<h2 class="section-title">Meldungen ohne Auftrag (${h.reports.length})</h2>
        <ul class="hist-list">${h.reports.map((r) => html`<li><strong>${r.number}</strong> · ${fmtDate(r.created_at)} · ${readinessBadge(r.readiness, { short: true })}
          ${r.status === 'abgelehnt' ? html`<span class="badge">abgelehnt</span>` : html`<span class="badge badge-orange">im Eingang</span>`}
          <div class="pre">${r.description}</div>${r.reject_reason ? html`<div class="small muted">Begründung: ${r.reject_reason}</div>` : ''}</li>`)}</ul>` : ''}
      <div class="section-title row between"><h2>Reparaturhistorie (${h.repairs.length})</h2>
        <button class="btn btn-sm" data-action="repair-new">+ Eintrag</button></div>
      ${h.repairs.length ? html`<ul class="hist-list">${h.repairs.map((x) => html`<li>
        <div class="hist-head"><strong>${x.date ? fmtYmd(x.date) : 'ohne Datum'}</strong>
          ${SOURCE_LABEL[x.source] ? html`<span class="badge">${SOURCE_LABEL[x.source]}</span>` : ''}
          ${x.mileage_km ? html`<span class="muted small">${fmtNum(x.mileage_km)} km</span>` : ''}
          ${x.operating_hours ? html`<span class="muted small">${fmtNum(x.operating_hours)} Bh</span>` : ''}
          ${x.labor_hours ? html`<span class="muted small">${fmtNum(x.labor_hours)} h Arbeit</span>` : ''}
          ${x.has_html ? html`<button class="link-btn" data-action="repair" data-id="${x.id}">Originaleintrag</button>` : ''}
          <span class="hist-tools"><button class="link-btn" data-action="repair-edit" data-id="${x.id}">Bearbeiten</button>
          <button class="link-btn danger" data-action="repair-del" data-id="${x.id}">Löschen</button></span></div>
        <div class="pre clamp">${x.description}</div>
        ${x.parts ? html`<div class="small"><strong>Teile:</strong> ${x.parts}</div>` : ''}
        <div class="legacy-html" data-slot="repair-${x.id}" hidden></div></li>`)}</ul>` : html`<p class="muted">Keine Einträge${state.historyQ ? ' zur Suche' : ''}.</p>`}
      <h2 class="section-title">Archivierte Mängellisten (${h.defect_lists.length})</h2>
      ${h.defect_lists.length ? html`<ul class="hist-list">${h.defect_lists.map((x) => html`<li>
        <div class="hist-head"><strong>${x.list_date ? fmtYmd(x.list_date) : 'ohne Datum'}</strong> ${x.title}
          <button class="link-btn" data-action="defect-list" data-id="${x.id}">Anzeigen</button></div>
        <div class="small muted clamp">${x.excerpt}</div>
        <div class="legacy-html" data-slot="list-${x.id}" hidden></div></li>`)}</ul>` : html`<p class="muted">Keine.</p>`}`);
  }

  async function toggleLegacy(kind, itemId) {
    const slot = $(`[data-slot="${kind === 'repair' ? 'repair' : 'list'}-${itemId}"]`, body);
    if (!slot) return;
    if (!slot.hidden) {
      slot.hidden = true;
      return;
    }
    if (!slot.dataset.loaded) {
      const data = kind === 'repair'
        ? (await api(`/vehicles/${vehicleId}/repairs/${itemId}`)).repair
        : (await api(`/vehicles/${vehicleId}/defect-lists/${itemId}`)).defect_list;
      setHtml(slot, data.description_html || data.html ? legacyHtml(data.description_html || data.html) : html`<pre class="pre">${data.text || data.description}</pre>`);
      slot.dataset.loaded = '1';
    }
    slot.hidden = false;
  }

  async function renderDatenblatt() {
    const { datasheets } = await api(`/vehicles/${vehicleId}/datasheets`);
    state.datasheets = datasheets;
    setHtml(body, html`<div class="toolbar"><button class="btn" data-action="sheet-new">+ Neues Datenblatt</button></div>
    ${datasheets.length ? '' : html`<div class="card empty"><p>Noch kein Datenblatt (Ölsorten, Füllmengen, Intervalle, Filter- und Ersatzteilnummern).</p></div>`}
    ${datasheets.map((d) => html`<section class="card datasheet">
      <div class="row between"><h2>${d.title}</h2>
        <span><button class="btn btn-sm" data-action="sheet-edit" data-id="${d.id}">Bearbeiten</button>
        <button class="btn btn-sm" data-action="sheet-del" data-id="${d.id}">Löschen</button></span></div>
      <div class="legacy-html">${d.html ? legacyHtml(d.html) : html`<table>${(d.rows || []).map((row) => html`<tr>${row.map((c) => html`<td>${c}</td>`)}</tr>`)}</table>`}</div>
      <p class="muted small">Quelle: ${d.source_file || '–'}${d.updated_at ? html` · geändert ${fmtDateTime(d.updated_at)}` : ''}</p>
    </section>`)}`);
  }

  async function renderDokumente() {
    const { documents } = await api(`/vehicles/${vehicleId}/documents`);
    state.documents = documents;
    setHtml(body, html`<div class="toolbar"><button class="btn" data-action="doc-upload">+ PDF hochladen</button></div>
    ${documents.length ? html`<div class="table-wrap"><table class="data responsive">
      <thead><tr><th>Datum</th><th>Titel</th><th>Art</th><th></th></tr></thead>
      <tbody>${documents.map((d) => html`<tr>
        <td data-label="Datum" class="nowrap">${d.doc_date ? fmtYmd(d.doc_date) : '–'}</td>
        <td data-label="Titel">${d.title}</td>
        <td data-label="Art">${labelOf(DOC_KINDS, d.kind)}</td>
        <td><div class="row">${d.available ? html`<a class="btn btn-sm" href="/api/vehicles/${vehicleId}/documents/${d.id}/file" target="_blank" rel="noopener">PDF öffnen</a>`
          : html`<span class="muted small">Datei fehlt</span>`}
          <button class="btn btn-sm" data-action="doc-edit" data-id="${d.id}">Bearbeiten</button>
          <button class="btn btn-sm" data-action="doc-del" data-id="${d.id}">Löschen</button></div></td></tr>`)}</tbody></table></div>`
      : html`<div class="card empty"><p>Noch keine Dokumente (z. B. Einsatzberichte des Herstellers, Prüfberichte).</p></div>`}`);
  }

  async function renderPruefungen() {
    const data = await api(`/inspections/vehicle/${vehicleId}`);
    state.inspections = data.inspections;
    const hours = data.inspections.find((i) => i.current_hours)?.current_hours;
    setHtml(body, html`<div class="toolbar">
        ${data.can_edit ? html`<button class="btn btn-primary" data-action="insp-new">+ Prüffrist</button>` : ''}
        ${hours ? html`<span class="small muted">Zuletzt bekannter Betriebsstundenstand: <strong>${fmtNum(hours.hours)} Bh</strong> (${fmtYmd(hours.date)})</span>` : ''}
      </div>
      ${data.inspections.length ? inspectionTable(data.inspections, { showVehicle: false, canEdit: data.can_edit, canFinishEarly: data.can_finish_early })
        : html`<div class="card empty"><p>Für dieses Fahrzeug sind noch keine Prüffristen erfasst (UVV, Sachverständiger, HU, SP, Tacho, Wartung nach Betriebsstunden).</p></div>`}
      <p class="small muted">Prüfberichte als PDF unter „Dokumente“ ablegen (Art „Prüfbericht“). Erinnerung 30 Tage bzw. 50 Betriebsstunden vor Fälligkeit an Werkstattmeister und Admins, bei Überfälligkeit auch an die Dispo.</p>`);
  }

  /* -------------------------------------------------- Pflege: Historie, Datenblatt, Dokumente */

  async function refreshFile() {
    file = await api(`/vehicles/${vehicleId}/file`);
    await RENDER[tab]();
    renderHead();
  }

  async function repairDialog(entry) {
    const x = entry || {};
    const r = await formDialog({
      title: entry ? 'Historie-Eintrag bearbeiten' : 'Neuer Eintrag in der Reparaturhistorie',
      content: html`<div class="grid-2">
          <label class="field"><span>Datum</span><input type="date" name="date" value="${x.date || todayYmd()}" required></label>
          <label class="field"><span>Arbeitsstunden</span><input name="labor_hours" inputmode="decimal" value="${x.labor_hours ?? ''}"></label>
          <label class="field"><span>km-Stand</span><input name="mileage_km" inputmode="numeric" value="${x.mileage_km ?? ''}"></label>
          <label class="field"><span>Betriebsstunden</span><input name="operating_hours" inputmode="decimal" value="${x.operating_hours ?? ''}"></label>
        </div>
        <label class="field"><span>Beschreibung</span><textarea name="description" rows="8" maxlength="20000" required>${x.description || ''}</textarea>
          ${x.description_html ? html`<small>Beim Ändern des Textes entfällt die formatierte Originalfassung aus Word.</small>` : ''}</label>
        <label class="field"><span>Teile</span><textarea name="parts" rows="2" maxlength="4000">${x.parts || ''}</textarea></label>`,
      onSubmit: (fd) => {
        const dec = (k) => String(fd.get(k) || '').trim().replace(',', '.') || null;
        const body = {
          date: fd.get('date'), description: fd.get('description'), parts: fd.get('parts'),
          labor_hours: dec('labor_hours'), mileage_km: dec('mileage_km')?.replace(/\./g, '') ?? null, operating_hours: dec('operating_hours'),
        };
        return entry
          ? api(`/vehicles/${vehicleId}/repairs/${entry.id}`, { method: 'PATCH', body })
          : api(`/vehicles/${vehicleId}/repairs`, { method: 'POST', body });
      },
    });
    if (r) {
      toast('Gespeichert.', 'ok');
      await refreshFile();
    }
  }

  // Datenblatt als Text: eine Zeile je Tabellenzeile, Zellen mit „|“ getrennt
  const rowsToText = (rows) => (rows || []).map((row) => row.map((c) => String(c).replace(/\n/g, ' / ').replace(/\|/g, '/')).join(' | ')).join('\n');
  const textToRows = (t) => String(t).split('\n').map((line) => line.split('|').map((c) => c.trim())).filter((row) => row.some(Boolean));

  async function sheetDialog(sheet) {
    const r = await formDialog({
      title: sheet ? 'Datenblatt bearbeiten' : 'Neues Datenblatt',
      content: html`<label class="field"><span>Titel</span><input name="title" value="${sheet?.title || `${v().name} #${v().number}`}" maxlength="200" required></label>
        <label class="field"><span>Inhalt – eine Zeile je Tabellenzeile, Spalten mit „|“ trennen</span>
          <textarea name="rows" rows="16" class="mono" required placeholder="Motoröl | 10W-40 | 38 l | 500 h">${rowsToText(sheet?.rows)}</textarea>
          ${sheet?.html ? html`<small>Das Datenblatt stammt aus Word. Nach dem Speichern wird es als einfache Tabelle gezeigt (ohne Word-Formatierung).</small>` : ''}</label>`,
      onSubmit: (fd) => {
        const body = { title: fd.get('title'), rows: textToRows(fd.get('rows')) };
        return sheet
          ? api(`/vehicles/${vehicleId}/datasheets/${sheet.id}`, { method: 'PATCH', body })
          : api(`/vehicles/${vehicleId}/datasheets`, { method: 'POST', body });
      },
    });
    if (r) {
      toast('Datenblatt gespeichert.', 'ok');
      await refreshFile();
    }
  }

  const kindOptions = (sel) => DOC_KINDS.map((k) => html`<option value="${k.key}" ${k.key === sel ? html`selected` : ''}>${k.label}</option>`);

  async function documentDialog(doc) {
    const r = await formDialog({
      title: doc ? 'Dokument bearbeiten' : 'PDF hochladen',
      okLabel: doc ? 'Speichern' : 'Hochladen',
      content: html`${doc ? '' : html`<label class="field"><span>PDF-Datei</span><input type="file" name="file" accept="application/pdf,.pdf" required></label>`}
        <label class="field"><span>Titel ${doc ? '' : '(leer = Dateiname)'}</span><input name="title" value="${doc?.title || ''}" maxlength="300" ${doc ? html`required` : ''}></label>
        <div class="grid-2"><label class="field"><span>Art</span><select name="kind">${kindOptions(doc?.kind || 'einsatzbericht')}</select></label>
        <label class="field"><span>Datum</span><input type="date" name="doc_date" value="${doc?.doc_date || ''}"></label></div>
        <progress hidden max="1" value="0"></progress>`,
      onSubmit: async (fd, form) => {
        if (doc) {
          return api(`/vehicles/${vehicleId}/documents/${doc.id}`, { method: 'PATCH', body: { title: fd.get('title'), kind: fd.get('kind'), doc_date: fd.get('doc_date') } });
        }
        const bar = form.querySelector('progress');
        bar.hidden = false;
        return upload(`/vehicles/${vehicleId}/documents`, fd, (p) => { bar.value = p; });
      },
    });
    if (r) {
      toast(doc ? 'Gespeichert.' : 'Dokument hochgeladen.', 'ok');
      await refreshFile();
    }
  }

  async function editAction(a, itemId) {
    try {
      if (a === 'repair-new') return await repairDialog(null);
      if (a === 'repair-edit') return await repairDialog((await api(`/vehicles/${vehicleId}/repairs/${itemId}`)).repair);
      if (a === 'repair-del') {
        if (!(await confirmDialog('Diesen Eintrag aus der Reparaturhistorie löschen?', { okLabel: 'Löschen', danger: true }))) return;
        await api(`/vehicles/${vehicleId}/repairs/${itemId}`, { method: 'DELETE' });
      } else if (a === 'sheet-new') return await sheetDialog(null);
      else if (a === 'sheet-edit') return await sheetDialog(state.datasheets.find((d) => d.id === itemId));
      else if (a === 'sheet-del') {
        if (!(await confirmDialog('Dieses Datenblatt löschen?', { okLabel: 'Löschen', danger: true }))) return;
        await api(`/vehicles/${vehicleId}/datasheets/${itemId}`, { method: 'DELETE' });
      } else if (a === 'doc-upload') return await documentDialog(null);
      else if (a === 'doc-edit') return await documentDialog(state.documents.find((d) => d.id === itemId));
      else if (a === 'doc-del') {
        if (!(await confirmDialog('Dieses Dokument löschen? Die PDF-Datei wird entfernt.', { okLabel: 'Löschen', danger: true }))) return;
        await api(`/vehicles/${vehicleId}/documents/${itemId}`, { method: 'DELETE' });
      } else return undefined;
      toast('Gelöscht.', 'ok');
      await refreshFile();
    } catch (e) {
      toast(e.message, 'error', 6000);
    }
    return undefined;
  }

  async function renderFehlercodes() {
    const [data, { documents }] = await Promise.all([
      api(`/vehicles/${vehicleId}/kb/errors?q=${encodeURIComponent(state.errorQ)}`),
      api(`/vehicles/${vehicleId}/kb/docs`),
    ]);
    // Original-Fehlercodelisten des Herstellers (LEC, Dokumente „fehlercodeliste-…“)
    const originals = documents.filter((d) => d.document.startsWith('fehlercodeliste'));
    setHtml(body, html`
      ${originals.length ? html`<h2 class="section-title">Original-Fehlercodeliste</h2>
        <div class="doc-grid">${originals.map((d) => html`<div class="card doc-card">
          <strong>${d.title}</strong>
          <span class="muted small">${d.model} · ${d.pages} Seiten</span>
          <div class="row">
            <button class="btn btn-sm" data-action="page" data-id="${d.first_page_id}">Öffnen</button>
            ${d.has_pdf ? html`<a class="btn btn-sm" href="/api/kb/pages/${d.first_page_id}/pdf" target="_blank" rel="noopener">PDF öffnen</a>` : ''}
          </div></div>`)}</div>
        <h2 class="section-title">Fehlercode suchen</h2>` : ''}
      <form class="toolbar" data-form="errors" role="search">
        <input type="search" name="q" value="${state.errorQ}" placeholder="${data.known_ccs ? 'CCS-Code (z. B. 6415.2.30.52) oder Symptom' : 'Fehlercode (z. B. 1A486C) oder Symptom (z. B. Schiebeholm rechts fährt nicht aus)'}" aria-label="Fehlercode oder Symptom suchen">
        <button class="btn" type="submit">Suchen</button>
      </form>
      <p class="muted small">Herstellerdaten: ${data.models.join(', ')}.
        ${!state.errorQ ? (data.mentioned.length ? html`In offenen Meldungen erwähnte Codes: <strong>${data.mentioned.join(', ')}</strong>.` : 'In den offenen Meldungen wird kein Fehlercode erwähnt – bitte suchen.') : ''}</p>
      ${data.known_ccs ? html`<p class="muted small">Für Grove gibt es keine Fehlercodeliste des Herstellers. Codes werden aus Schaltplan und Einsatzberichten gedeutet.
        ${data.known_ccs.length ? html`Aus Einsatzberichten bekannt: ${data.known_ccs.map((k, i) => html`${i ? ', ' : ''}<button type="button" class="link-btn mono" data-action="ccs" data-code="${k.code}">${k.code}</button>`)}.` : ''}</p>` : ''}
      ${data.symptom ? html`<h2 class="section-title">🔎 Hilfe nach Symptom</h2>${symptomBlock(data.symptom)}` : ''}
      ${data.similar ? html`<h2 class="section-title">🧾 Ähnliche Reparaturen</h2><div class="card">${similarBlock(data.similar)}</div>` : ''}
      ${data.errors.length && (data.symptom || data.similar) ? html`<h2 class="section-title">Fehlercodes mit diesen Wörtern</h2>` : ''}
      ${data.errors.length ? html`<div class="stack">${data.errors.map((e) => errorHelpCard(e, { report: { vehicle_id: vehicleId } }))}</div>` : state.errorQ && !data.symptom && !data.similar ? html`<div class="card empty"><p>Kein Eintrag gefunden.</p></div>` : ''}`);
  }

  async function renderSchaltplan() {
    const data = await api(`/vehicles/${vehicleId}/kb/schematic?q=${encodeURIComponent(state.sheetQ)}`);
    if (!data.schematic) {
      setHtml(body, html`<div class="card empty"><p>Für dieses Fahrzeug ist kein Schaltplan hinterlegt.</p></div>`);
      return;
    }
    // Der ganze Plan (erste Seite, Seitenzahl) – auch dann, wenn gerade gesucht wird
    const all = state.sheetQ ? await api(`/vehicles/${vehicleId}/kb/schematic?q=`) : data;
    const first = all.sheets[0];
    setHtml(body, html`
      <div class="doc-grid"><div class="card doc-card">
        <strong>${data.schematic.title}</strong>
        <span class="muted small">${data.schematic.model}${data.schematic.document !== 'schaltplan' ? ', fahrzeugeigener Plan' : ''} · ${all.sheets.length} Seiten</span>
        <div class="row">
          ${first ? html`<button class="btn btn-sm btn-primary" data-action="page" data-id="${first.id}">Kompletten Schaltplan öffnen</button>` : ''}
          ${data.schematic.has_pdf && first ? html`<a class="btn btn-sm" href="/api/kb/pages/${first.id}/pdf" target="_blank" rel="noopener">PDF öffnen</a>` : ''}
        </div></div></div>
      <form class="toolbar" data-form="sheets" role="search">
        <input type="search" name="q" value="${state.sheetQ}" placeholder="Blatt, Titel oder Bauteil (z. B. O-52, Dieselmotor, A361)" aria-label="Schaltplan durchsuchen">
        <button class="btn" type="submit">Suchen</button>
      </form>
      <details class="card msg" ${state.sheetQ ? html`open` : ''}>
        <summary><strong>${state.sheetQ ? 'Treffer' : 'Einzelne Blätter'}</strong> <span class="muted small">(${data.sheets.length}) – Blatt antippen zum Ansehen</span></summary>
        ${data.sheets.length ? html`<div class="table-wrap"><table class="data">
          <thead><tr><th>Blatt</th><th>Titel</th><th class="right">PDF-Seite</th></tr></thead>
          <tbody>${data.sheets.map((s) => html`<tr class="clickable" data-action="page" data-id="${s.id}">
            <td class="nowrap"><strong>${s.sheet_key || '–'}</strong></td><td>${s.title}</td><td class="right">${s.page_no}</td></tr>`)}</tbody>
        </table></div>` : html`<p class="muted">Keine Treffer.</p>`}
      </details>`);
  }

  async function renderBauteile() {
    const [{ components, more }, { documents }] = await Promise.all([
      api(`/vehicles/${vehicleId}/kb/components?q=${encodeURIComponent(state.compQ)}`),
      api(`/vehicles/${vehicleId}/kb/docs`),
    ]);
    // Original-BMK-Listen des Herstellers (Dokumente „bauteilliste-…“ der Wissensdaten)
    const originals = documents.filter((d) => d.document.startsWith('bauteilliste'));
    const grove = components.some((c) => c.pins); // Grove: Anschluss und Blatt aus dem Schaltplan
    const planOf = (c) => c.pins?.[0] || c.plan_page;
    setHtml(body, html`
      ${originals.length ? html`<h2 class="section-title">Original-BMK-Listen</h2>
        <div class="doc-grid">${originals.map((d) => html`<div class="card doc-card">
          <strong>${d.title}</strong>
          <span class="muted small">${d.model} · ${d.pages} Seiten</span>
          <div class="row">
            <button class="btn btn-sm" data-action="page" data-id="${d.first_page_id}">Öffnen</button>
            ${d.has_pdf ? html`<a class="btn btn-sm" href="/api/kb/pages/${d.first_page_id}/pdf" target="_blank" rel="noopener">PDF öffnen</a>` : ''}
          </div></div>`)}</div>
        <h2 class="section-title">Bauteile suchen</h2>` : ''}
      <form class="toolbar" data-form="components" role="search">
        <input type="search" name="q" value="${state.compQ}" placeholder="BMK (z. B. A361, B205) oder Bezeichnung" aria-label="Bauteil suchen">
        <button class="btn" type="submit">Suchen</button>
      </form>
      <details class="card msg" ${state.compQ ? html`open` : ''}>
        <summary><strong>${state.compQ ? 'Treffer' : 'Einzelne Bauteile'}</strong> <span class="muted small">(${components.length}${more ? '+' : ''})</span></summary>
      ${components.length ? html`<div class="table-wrap"><table class="data responsive">
        <thead><tr><th>BMK</th><th>Bezeichnung</th><th>Bereich</th><th>Wagen</th><th>${grove ? 'Anschluss' : 'LSB'}</th><th>${grove ? 'Schaltplan' : 'BMK-Liste'}</th>${grove ? html`<th>Lage am Kran</th>` : ''}</tr></thead>
        <tbody>${components.map((c) => html`<tr ${c.bmk_page ? html`class="clickable" data-action="page" data-id="${c.bmk_page.page_id}" title="${c.bmk_page.title} S. ${c.bmk_page.page_no} öffnen"`
          : planOf(c) ? html`class="clickable" data-action="page" data-id="${planOf(c).page_id}" title="Schaltplan öffnen"` : ''}>
          <td data-label="BMK" class="mono"><strong>${c.bmk}</strong></td>
          <td data-label="Bezeichnung">${c.name}</td>
          <td data-label="Bereich">${c.area || '–'}</td>
          <td data-label="Wagen">${c.wagon === 'oberwagen' ? 'Oberwagen' : c.wagon === 'unterwagen' ? 'Unterwagen' : c.wagon || '–'}</td>
          <td data-label="${grove ? 'Anschluss' : 'LSB'}">${grove ? (c.pins?.length ? c.pins.map((p) => `${p.device} ${p.plug}:${p.pin}`).join(', ') : '–') : c.lsb_address || '–'}</td>
          <td data-label="BMK-Liste">${c.bmk_page ? html`<span class="link-btn">📖 S. ${c.bmk_page.page_no}</span>` : planOf(c) ? html`<span class="link-btn">📐 ${planOf(c).sheet_key || 'öffnen'}</span>` : html`<span class="muted">–</span>`}</td>
          ${grove ? html`<td data-label="Lage am Kran">${c.location ? locationButton(c.location, 'data-action') : '–'}</td>` : ''}</tr>`)}</tbody>
      </table></div>` : html`<p class="muted">Keine Treffer.</p>`}
      ${more ? html`<p class="muted small">Es werden nur die ersten Treffer gezeigt – bitte Suche eingrenzen.</p>` : ''}
      </details>`);
  }

  async function renderHandbuecher() {
    const [{ documents }, msgs] = await Promise.all([
      api(`/vehicles/${vehicleId}/kb/docs`),
      file.counts.messages ? api(`/vehicles/${vehicleId}/kb/messages?q=${encodeURIComponent(state.msgQ)}`) : { messages: [] },
    ]);
    // Schaltpläne und Original-BMK-Listen haben eigene Reiter (Schaltplan, Bauteile)
    const manuals = documents.filter((d) => !/^(schaltplan|bauteilliste|fehlercodeliste)/.test(d.document));
    let hits = null;
    if (state.docQ) hits = (await api(`/vehicles/${vehicleId}/kb/search?q=${encodeURIComponent(state.docQ)}&doc=${encodeURIComponent(state.docScope)}`)).hits;
    setHtml(body, html`
      <form class="toolbar" data-form="docsearch" role="search">
        <input type="search" name="q" value="${state.docQ}" placeholder="Volltextsuche in Handbüchern (z. B. Abstützung Druck)" aria-label="Handbücher durchsuchen">
        <select name="doc" aria-label="Dokument">
          <option value="">alle Dokumente</option>
          ${documents.filter((d) => !/^(bauteilliste|fehlercodeliste)/.test(d.document)).map((d) => html`<option value="${d.model}/${d.document}" ${state.docScope === `${d.model}/${d.document}` ? html`selected` : ''}>${d.title}</option>`)}
        </select>
        <button class="btn" type="submit">Suchen</button>
      </form>
      ${hits ? html`<h2 class="section-title">Treffer (${hits.length}${hits.length >= 60 ? '+' : ''})</h2>
        ${hits.length ? html`<ul class="hit-list">${hits.map((h) => html`<li><button class="hit" data-action="page" data-id="${h.id}">
          <span class="hit-head"><strong>${h.title}</strong> · ${h.sheet_key ? `Blatt ${h.sheet_key}` : `Seite ${h.page_no}`} <span class="muted">(${h.model})</span></span>
          <span class="hit-snippet">${markSnippet(h.snippet)}</span></button></li>`)}</ul>`
          : html`<p class="muted">Keine Treffer. Alle Wörter müssen auf einer Seite vorkommen.</p>`}` : ''}
      <h2 class="section-title">Dokumente</h2>
      <div class="doc-grid">${manuals.map((d) => html`<div class="card doc-card">
        <strong>${d.title}</strong>
        <span class="muted small">${d.model} · ${d.pages} Seiten</span>
        <div class="row">
          <button class="btn btn-sm" data-action="doc-start" data-doc="${d.model}/${d.document}">Durchsuchen</button>
          <button class="btn btn-sm" data-action="page" data-id="${d.first_page_id}">Seite 1</button>
          ${d.has_pdf ? html`<a class="btn btn-sm" href="/api/kb/pages/${d.first_page_id}/pdf" target="_blank" rel="noopener">PDF öffnen</a>` : ''}
        </div></div>`)}</div>
      ${file.counts.messages ? html`<h2 class="section-title">Warn- und Störmeldungen</h2>
        <form class="toolbar" data-form="messages" role="search">
          <input type="search" name="q" value="${state.msgQ}" placeholder="Störmeldung suchen" aria-label="Störmeldungen durchsuchen">
          <button class="btn" type="submit">Suchen</button>
        </form>
        <div class="stack">${msgs.messages.map((m) => html`<details class="card msg">
          <summary><strong>${m.title}</strong> <span class="muted small">${m.model}${m.page_no ? `, S. ${m.page_no}` : ''}</span></summary>
          ${m.details ? html`<p class="pre small"><strong>Ursache / Auswirkung:</strong>\n${m.details}</p>` : ''}
          ${m.remedy ? html`<p class="pre small"><strong>Abhilfe:</strong>\n${m.remedy}</p>` : ''}
          ${m.parts?.length ? html`<div class="hilfe-bauteil"><h4>🎯 Passende Bauteile</h4><ul class="plain">${m.parts.map((p) => grovePart(p, 'data-action'))}</ul>
            ${m.parts.some((p) => p.fuses?.length) ? html`<p class="small muted">Sicherungen: ${[...new Set(m.parts.flatMap((p) => p.fuses.map((f) => `${f.bmk}${f.rating ? ` ${f.rating}` : ''} – ${f.consumer}`)))].join(', ')}</p>` : ''}</div>` : ''}
          ${m.page_id ? html`<button class="btn btn-sm" data-action="page" data-id="${m.page_id}">Originalseite</button>` : ''}
        </details>`)}</div>` : ''}`);
  }

  const RENDER = {
    uebersicht: renderUebersicht, historie: renderHistorie, datenblatt: renderDatenblatt, dokumente: renderDokumente, pruefungen: renderPruefungen,
    fehlercodes: renderFehlercodes, schaltplan: renderSchaltplan, bauteile: renderBauteile, handbuecher: renderHandbuecher,
  };

  async function renderTab() {
    renderHead();
    setHtml(body, html`<p class="loading">Wird geladen …</p>`);
    try {
      await RENDER[tab]();
    } catch (e) {
      setHtml(body, html`<div class="card empty"><p>${e.message}</p></div>`);
    }
  }

  /* -------------------------------------------------- Auftrags-Seitenleiste */

  async function syncPanel() {
    if (orderId && !panelCtl) {
      panelCtl = { pending: true };
      panelCtl = await openOrderPanel($('#panel', root), $('#panel-backdrop', root), orderId, {
        user: ctx.user,
        config: ctx.config,
        onChanged: async () => {
          file = await api(`/vehicles/${vehicleId}/file`);
          renderHead();
        },
        onClose: () => {
          if (openedInApp) {
            openedInApp = false;
            history.back();
          } else location.replace(`#/fahrzeug/${vehicleId}/${tab}`);
        },
      });
    } else if (!orderId && panelCtl && !panelCtl.pending) {
      panelCtl.close();
      panelCtl = null;
      renderTab();
    }
  }

  /* -------------------------------------------------- Ereignisse */

  root.addEventListener('click', async (e) => {
    if (!e.target.closest('#panel') && await handleInspectionClick(e, { list: () => state.inspections || [], reload: renderTab, confirm: confirmDialog })) return;
    const el = e.target.closest('[data-action]');
    if (!el || el.closest('#panel')) return;
    const a = el.dataset.action;
    if (a === 'insp-new') {
      if (await inspectionDialog({ vehicle: v() })) await renderTab();
    } else if (a === 'open-order') {
      openedInApp = true;
      location.hash = `#/fahrzeug/${vehicleId}/${tab}/auftrag/${el.dataset.id}`;
    } else if (a === 'page') openPageViewer(Number(el.dataset.id), el.dataset.marks);
    else if (a === 'repair' || a === 'defect-list') toggleLegacy(a, Number(el.dataset.id)).catch(() => {});
    else if (/^(repair|sheet|doc)-(new|edit|del|upload)$/.test(a)) editAction(a, Number(el.dataset.id));
    else if (a === 'ccs') {
      state.errorQ = el.dataset.code;
      renderTab();
    } else if (a === 'doc-start') {
      state.docScope = el.dataset.doc;
      const input = $('[data-form=docsearch] input[name=q]', body);
      $('[data-form=docsearch] select', body).value = state.docScope;
      input.focus();
      input.scrollIntoView({ block: 'center' });
    }
  });

  root.addEventListener('submit', (e) => {
    const f = e.target.closest('form[data-form]');
    if (!f || f.closest('#panel')) return;
    e.preventDefault();
    const q = (f.q?.value || '').trim();
    const map = { history: 'historyQ', errors: 'errorQ', components: 'compQ', sheets: 'sheetQ', docsearch: 'docQ', messages: 'msgQ' };
    state[map[f.dataset.form]] = q;
    if (f.dataset.form === 'docsearch') state.docScope = f.doc.value;
    // Suche beim Tippen zeichnet den Reiter neu – Fokus und Schreibmarke im Suchfeld behalten
    const typing = document.activeElement === f.q ? { form: f.dataset.form, pos: f.q.selectionStart } : null;
    RENDER[tab]().then(() => {
      if (!typing) return;
      const input = $(`form[data-form="${typing.form}"] input[name=q]`, body);
      if (!input) return;
      input.focus();
      const pos = Math.min(typing.pos ?? input.value.length, input.value.length);
      input.setSelectionRange(pos, pos);
    }).catch((err) => setHtml(body, html`<div class="card empty"><p>${err.message}</p></div>`));
  });

  // Schaltplan- und Bauteilsuche schon beim Tippen
  const live = debounce((form) => form.requestSubmit(), 450);
  root.addEventListener('input', (e) => {
    const f = e.target.closest('form[data-form="sheets"], form[data-form="components"]');
    if (f && e.target.name === 'q') live(f);
  });

  async function apply(r) {
    const newTab = TABS.some((t) => t.key === r.parts[2]) ? r.parts[2] : 'uebersicht';
    const newOrder = r.parts[3] === 'auftrag' ? Number(r.parts[4]) || null : null;
    const tabChanged = newTab !== tab;
    tab = newTab;
    let panelClosed = false;
    if (newOrder !== orderId && panelCtl && !panelCtl.pending) {
      panelCtl.close();
      panelCtl = null;
      panelClosed = true; // Auftrag könnte geändert/abgeschlossen sein → Reiter neu laden
    }
    orderId = newOrder;
    if (tabChanged || panelClosed || !body.dataset.ready) {
      body.dataset.ready = '1';
      await renderTab();
    }
    await syncPanel();
  }

  await apply(route);
  return {
    update: apply,
    unmount() {
      if (panelCtl && !panelCtl.pending) panelCtl.close();
    },
  };
}
