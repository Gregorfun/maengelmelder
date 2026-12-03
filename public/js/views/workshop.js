// Werkstatt-Ansicht: Kennzahlen, Eingang, Auftragsboard, Fahrzeuge, Archiv.
import { api } from '../api.js';
import { ORDER_STATUS, READINESS, VEHICLE_STATUS, labelOf } from '../constants.js';
import {
  analysisView, areaChips, fileThumbs, orderStatusBadge, readinessBadge, reportMeta, typeLabel, vehicleStatusBadge,
} from '../components.js';
import { confirmDialog, formDialog, promptDialog } from '../dialog.js';
import {
  $, $$, debounce, fmtAgo, fmtDate, fmtDateTime, fmtNum, fmtTime, fmtDuration, fmtYmd, html, setHtml, store, toast,
} from '../util.js';
import { openOrderPanel } from './order-panel.js';
import { renderTraining } from './training.js';

const REFRESH_MS = 20_000;
const TABS = [
  { key: 'eingang', label: 'Eingang' },
  { key: 'board', label: 'Auftragsboard' },
  { key: 'fahrzeuge', label: 'Fahrzeuge' },
  { key: 'archiv', label: 'Archiv' },
  { key: 'schulung', label: 'Schulung' },
];

// Vergleichsform für die Fahrzeugsuche: „SO-FB 1012“ = „sofb1012“
const squash = (x) => String(x ?? '').toLowerCase().replace(/[^0-9a-zäöüß]/g, '');
// ID-Nr. ohne führende Nullen: „4“ findet „004“
const bareNr = (x) => squash(x).replace(/^0+(?=.)/, '');

/* ---------- Ton bei kritischen Meldungen (Web Audio, keine Datei nötig) */
let audioCtx = null;
function beep() {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime;
    for (let i = 0; i < 3; i++) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'square';
      osc.frequency.value = i % 2 ? 660 : 880;
      gain.gain.setValueAtTime(0.0001, t + i * 0.28);
      gain.gain.exponentialRampToValueAtTime(0.25, t + i * 0.28 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.28 + 0.24);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t + i * 0.28);
      osc.stop(t + i * 0.28 + 0.25);
    }
  } catch { /* kein Audio verfügbar */ }
}

export async function mount(root, route, ctx) {
  let tab = 'eingang';
  let orderId = null;
  let panelCtl = null;
  let openedInApp = false;
  let lastData = {};
  let dash = null;
  let showInactive = false;
  let archiveQuery = '';
  let vehicleQuery = '';
  let archiveOffset = 0;
  let timer = null;
  let soundOn = store.get('mm_sound') === '1';
  let lastNewReports = null;
  let lastAlertedId = null;
  // Eingang: darf dieser Benutzer zuordnen (Werkstattmeister/Vertretung/Admin)? Analysen bleiben beim Aktualisieren offen.
  let canAssign = false;
  let aiEnabled = false;
  const openAnalyses = new Set();
  const analysisCache = new Map();
  const analysisBusy = new Set();
  let inboxReports = [];

  setHtml(root, html`
    <section class="page wide">
      <div class="ws-head">
        <h1>Werkstatt</h1>
        <span class="muted small" id="ws-updated"></span>
        <button class="btn btn-sm" data-action="refresh">↻ Aktualisieren</button>
        <button class="btn btn-sm" data-action="sound" id="sound-btn"></button>
      </div>
      <div class="kpis" id="kpis"></div>
      <nav class="tabs" id="tabs" aria-label="Bereiche"></nav>
      <div id="tab-body"><p class="loading">Wird geladen …</p></div>
    </section>
    <div class="panel-backdrop" id="panel-backdrop" hidden></div>
    <aside class="panel" id="panel" hidden aria-label="Auftragsdetail"></aside>`);

  const banner = document.getElementById('alert-banner');
  const body = $('#tab-body', root);

  function renderSoundBtn() {
    const b = $('#sound-btn', root);
    b.textContent = soundOn ? '🔔 Ton an' : '🔕 Ton aus';
    b.setAttribute('aria-pressed', String(soundOn));
  }

  /* ---------- Kennzahlen + Alarm */
  function renderKpis() {
    if (!dash) return;
    setHtml($('#kpis', root), html`
      <button class="kpi ${dash.new_reports ? 'warn' : ''}" data-goto="eingang"><span class="v">${dash.new_reports}</span><span class="l">Neue Meldungen</span></button>
      <button class="kpi ${dash.vehicles_not_ready ? 'alert' : ''}" data-goto="fahrzeuge"><span class="v">${dash.vehicles_not_ready}</span><span class="l">Fahrzeuge nicht einsatzbereit</span></button>
      <button class="kpi" data-goto="board"><span class="v">${dash.orders_in_progress}</span><span class="l">Aufträge in Arbeit</span></button>
      <button class="kpi ${dash.orders_waiting_parts ? 'warn' : ''}" data-goto="board"><span class="v">${dash.orders_waiting_parts}</span><span class="l">Warten auf Teile</span></button>`);
    setHtml($('#tabs', root), TABS.map((t) => html`<a href="#/werkstatt/${t.key}" class="${t.key === tab ? 'active' : ''}">${t.label}
      ${t.key === 'eingang' && dash.new_reports ? html`<span class="count ${dash.latest_critical ? 'hot' : ''}">${dash.new_reports}</span>` : ''}</a>`));
    $('#ws-updated', root).textContent = `Stand ${fmtTime(dash.server_time)}`;
  }

  function checkCritical() {
    const crit = dash?.latest_critical;
    const seen = Number(store.get('mm_crit_seen', '0'));
    if (!crit || crit.id <= seen) {
      banner.hidden = true;
      return;
    }
    setHtml(banner, html`<span class="msg" role="alert">⚠️ Neue Meldung NICHT EINSATZBEREIT: ${crit.vehicle_number} · ${crit.vehicle_name} (${crit.number}, ${fmtAgo(crit.created_at)})</span>
      <button class="btn btn-sm" data-banner="show">Ansehen</button>
      <button class="btn btn-sm btn-ghost" data-banner="ok">OK</button>`);
    banner.hidden = false;
    if (soundOn && lastAlertedId !== null && crit.id > lastAlertedId) beep();
    lastAlertedId = Math.max(lastAlertedId ?? 0, crit.id);
  }

  function ackCritical() {
    if (dash?.latest_critical) store.set('mm_crit_seen', dash.latest_critical.id);
    banner.hidden = true;
  }

  function onBannerClick(e) {
    const b = e.target.closest('[data-banner]');
    if (!b) return;
    if (b.dataset.banner === 'show') location.hash = '#/werkstatt/eingang';
    ackCritical();
  }
  banner.addEventListener('click', onBannerClick);

  /* ---------- Tabs */
  async function loadTab({ force = false } = {}) {
    if (tab === 'schulung') {
      // feste Unterlagen – nur beim Öffnen des Reiters zeichnen, nicht bei jeder Aktualisierung
      if (!force) return;
      await renderTraining(body);
      return;
    }
    let data;
    if (tab === 'eingang') data = await api('/reports/inbox');
    else if (tab === 'board') data = await api('/orders/board');
    else if (tab === 'fahrzeuge') data = await api(`/vehicles${showInactive ? '?all=1' : ''}`);
    else if (tab === 'archiv') data = await api(`/orders/archive?q=${encodeURIComponent(archiveQuery)}&offset=${archiveOffset}`);
    const key = JSON.stringify(data);
    if (!force && lastData[tab] === key) return; // nichts geändert → nicht neu zeichnen
    lastData[tab] = key;
    renderTab(data);
  }

  function renderTab(data) {
    if (tab === 'eingang') {
      canAssign = data.can_assign;
      aiEnabled = data.ai_enabled;
      inboxReports = data.reports;
      renderInbox(data.reports);
    }
    else if (tab === 'board') renderBoard(data);
    else if (tab === 'fahrzeuge') renderVehicles(data.vehicles);
    else if (tab === 'archiv') renderArchive(data);
  }

  function renderInbox(reports) {
    if (!reports.length) {
      setHtml(body, html`<div class="card empty"><p>🎉 Keine neuen Meldungen.</p></div>`);
      return;
    }
    setHtml(body, html`<div class="inbox-list">${reports.map((r) => html`
      <article class="card report-card r-${r.readiness}">
        <div class="rc-head"><span class="nr">${r.number}</span>${readinessBadge(r.readiness)}
          ${canAssign ? html`<label class="rc-ready"><span class="sr-only">Einsatzbereitschaft von ${r.number} ändern</span>
            <select data-readiness="${r.id}" title="Einsatzbereitschaft festlegen (Werkstattmeister)">
              ${READINESS.map((x) => html`<option value="${x.key}" ${x.key === r.readiness ? 'selected' : ''}>${x.label}</option>`)}
            </select></label>` : ''}</div>
        <div class="rc-veh"><a href="#/fahrzeug/${r.vehicle.id}/historie" title="Fahrzeugakte: frühere Aufträge und Reparaturen">${r.vehicle.number} · ${r.vehicle.name}</a> <span class="muted small">${typeLabel(r.vehicle.type)}${r.vehicle.plate ? html` · ${r.vehicle.plate}` : ''}</span></div>
        ${areaChips(r.areas)}
        <p class="rc-desc">${r.description}</p>
        ${reportMeta(r)}
        ${fileThumbs(r.files)}
        ${analysisBlock(r)}
        ${canAssign ? html`<div class="rc-actions">
          ${r.analysis ? '' : html`<button class="btn" data-action="analyze" data-id="${r.id}" ${analysisBusy.has(r.id) ? 'disabled' : ''}>🔍 Fehleranalyse</button>`}
          <button class="btn btn-primary" data-action="assign" data-id="${r.id}" data-nr="${r.number}">📋 Auftrag anlegen …</button>
          ${r.open_orders.length ? html`
            <select data-attach-select="${r.id}" aria-label="Offener Auftrag für ${r.vehicle.number}">
              ${r.open_orders.map((o) => html`<option value="${o.id}">${o.number} (${labelOf(ORDER_STATUS, o.status)}${o.mechanic ? `, ${o.mechanic}` : ''})</option>`)}
            </select>
            <button class="btn" data-action="attach" data-id="${r.id}">An Auftrag anhängen</button>` : ''}
          <button class="btn btn-ghost" data-action="reject" data-id="${r.id}" data-nr="${r.number}">Ablehnen …</button>
        </div>` : html`<p class="small muted rc-hint">👷 Zuordnung durch den Werkstattmeister bzw. seine Vertretung.</p>`}
      </article>`)}</div>`);
  }

  function analysisBlock(r) {
    if (analysisBusy.has(r.id)) return html`<div class="ai-box"><p class="loading">Fehleranalyse läuft …${aiEnabled ? ' (mit KI bis zu einer Minute)' : ''}</p></div>`;
    if (!r.analysis) return '';
    const open = openAnalyses.has(r.id);
    return html`<div class="ai-box rc-analysis">
      <div class="row"><strong>🔍 Fehleranalyse</strong>
        <span class="small muted">${fmtAgo(r.analysis.created_at)}${r.analysis.ai ? ' · mit KI-Vorschlag' : ''}</span>
        <button class="link-btn" data-action="toggle-analysis" data-id="${r.id}">${open ? 'Ausblenden' : 'Anzeigen'}</button>
        ${canAssign ? html`<button class="link-btn" data-action="analyze" data-id="${r.id}">Neu erstellen</button>` : ''}</div>
      ${open && analysisCache.has(r.id) ? analysisView(analysisCache.get(r.id)) : ''}
    </div>`;
  }

  async function runAnalysis(reportId) {
    analysisBusy.add(reportId);
    openAnalyses.add(reportId);
    await loadTab({ force: true }).catch(() => {});
    try {
      const { analysis } = await api(`/reports/${reportId}/analysis`, { method: 'POST', body: {} });
      analysisCache.set(reportId, analysis);
      if (analysis.ai_error) toast(analysis.ai_error, 'error', 5000);
    } catch (ex) {
      toast(ex.message, 'error', 5000);
    }
    analysisBusy.delete(reportId);
    await loadTab({ force: true }).catch(() => {});
  }

  async function toggleAnalysis(reportId) {
    if (openAnalyses.has(reportId)) openAnalyses.delete(reportId);
    else {
      openAnalyses.add(reportId);
      if (!analysisCache.has(reportId)) {
        try {
          analysisCache.set(reportId, (await api(`/reports/${reportId}/analysis`)).analysis);
        } catch (ex) {
          toast(ex.message, 'error');
        }
      }
    }
    await loadTab({ force: true }).catch(() => {});
  }

  async function assignDialog(reportId, nr) {
    const { mechanics } = await api('/users/mechanics');
    const hasAnalysis = analysisCache.has(reportId) || Boolean(inboxReports.find((x) => x.id === reportId)?.analysis);
    const order = await formDialog({
      title: `Auftrag aus Meldung ${nr} anlegen`,
      okLabel: 'Auftrag anlegen',
      content: html`
        ${hasAnalysis ? '' : html`<p class="notice">Noch keine Fehleranalyse – sie kann auch später erstellt werden und geht dann mit dem Auftrag an den Mechaniker.</p>`}
        <label class="field"><span>Mechaniker <small>(freiwillig)</small></span>
          <select name="mechanic_id">
            <option value="">– später im Auftragsboard zuordnen –</option>
            ${mechanics.map((m) => html`<option value="${m.id}">${m.display_name}${m.role === 'mechaniker' ? '' : ' (Werkstatt)'}</option>`)}
          </select></label>
        <div class="grid-2">
          <label class="field"><span>Geschätzte Reparaturdauer in Tagen</span><input name="duration_days" inputmode="decimal" maxlength="6" placeholder="z. B. 1 oder 0,5"></label>
          <label class="field"><span>bei Bedarf Stunden</span><input name="duration_hours" inputmode="decimal" maxlength="6" placeholder="z. B. 3"></label>
        </div>
        <p class="small muted">Mechaniker und Dauer lassen sich später im Auftrag (Auftragsboard) eintragen. Ein zugeordneter Mechaniker bekommt eine Nachricht in den Posteingang (und per Telegram, falls verknüpft).</p>`,
      onSubmit: async (fd) => {
        const dec = (name) => {
          const s = String(fd.get(name) || '').trim().replace(',', '.');
          if (s && !(Number(s) > 0)) throw new Error('Bitte die Dauer als Zahl angeben, z. B. 1 oder 0,5.');
          return s ? Number(s) : null;
        };
        const body = { mechanic_id: fd.get('mechanic_id') ? Number(fd.get('mechanic_id')) : null, duration_days: dec('duration_days'), duration_hours: dec('duration_hours') };
        return (await api(`/reports/${reportId}/order`, { method: 'POST', body })).order;
      },
    });
    if (!order) return;
    toast(order.mechanic ? `Auftrag ${order.number} angelegt und ${order.mechanic.name} zugeordnet.` : `Auftrag ${order.number} angelegt – Mechaniker im Auftragsboard zuordnen.`, 'ok');
    await refresh({ force: true });
    openOrder(order.id);
  }

  function orderCard(o) {
    return html`<button class="order-card ${o.readiness ? `r-${o.readiness}` : ''}" data-action="open-order" data-id="${o.id}">
      <div class="oc-top"><strong>${o.number}</strong>${o.readiness && o.status !== 'erledigt' ? readinessBadge(o.readiness, { short: true }) : ''}</div>
      <div class="oc-veh">${o.vehicle.number} · ${o.vehicle.name}</div>
      ${o.areas.length ? html`<div class="oc-meta">${areaChips(o.areas)}</div>` : ''}
      <div class="oc-meta">👤 ${o.mechanic?.name || 'nicht zugewiesen'} · ${o.report_count} Meldung(en)${o.total_hours ? html` · ${fmtNum(o.total_hours)} h` : ''}</div>
      <div class="oc-meta">${o.status === 'erledigt' ? html`erledigt ${fmtAgo(o.completed_at)}` : html`angelegt ${fmtAgo(o.created_at)}${o.planned_date ? html` · 📅 ${fmtYmd(o.planned_date)}` : ''}${fmtDuration(o.duration_days, o.duration_hours) ? html` · ⏱ ${fmtDuration(o.duration_days, o.duration_hours)}` : ''}`}</div>
    </button>`;
  }

  function renderBoard({ columns, done_days: days, can_dispo: canDispo }) {
    // Offene Aufträge: Mängelbericht direkt aus dem Board an die Dispo übergeben
    // Liegt schon ein Bericht bei der Dispo, steht das an der Karte – ein weiterer Bericht ist dann ein Update.
    const sent = (o) => (o.dispo ? html`<a class="badge badge-green" href="#/dispo/${o.dispo.id}"
      title="Bericht #${o.dispo.id} liegt seit ${fmtDateTime(o.dispo.created_at)} bei der Dispo – anzeigen">✓ ${o.dispo.status === 'terminiert' ? 'Dispo: Termin bestätigt' : `An Dispo gesendet ${fmtDate(o.dispo.created_at)}`}</a>` : '');
    const card = (o) => (o.status !== 'erledigt' && (canDispo || o.dispo)
      ? html`<div class="order-wrap">${orderCard(o)}<div class="order-foot">${sent(o)}${canDispo ? html`<a class="btn btn-sm" href="#/dispo/neu/${o.vehicle.id}"
          title="${o.dispo ? 'Neuen Stand als weiteren Mängelbericht an die Dispo übergeben' : `Mängelbericht mit allen offenen Meldungen von ${o.vehicle.number} an die Dispo übergeben`}">📝 ${o.dispo ? 'Dispo-Update' : 'An Dispo'}</a>` : ''}</div></div>`
      : orderCard(o));
    // „Geplant“ ist kein eigener Status: offene Aufträge mit voraussichtlichem Reparaturtermin, nach Termin sortiert.
    const cols = [
      { key: 'offen', label: 'Offen', list: columns.offen.filter((o) => !o.planned_date) },
      { key: 'geplant', label: 'Geplant', list: columns.offen.filter((o) => o.planned_date).sort((a, b) => a.planned_date.localeCompare(b.planned_date)) },
      ...ORDER_STATUS.filter((s) => s.key !== 'offen').map((s) => ({ ...s, list: columns[s.key] })),
    ];
    setHtml(body, html`<div class="board">${cols.map((s) => html`
      <div class="board-col">
        <h2>${s.label}${s.key === 'erledigt' ? html` <span class="muted small">(${days} Tage)</span>` : ''} <span class="badge">${s.list.length}</span></h2>
        <div class="cards">
          ${s.list.length ? s.list.map(card) : html`<p class="muted small">–</p>`}
          ${s.key === 'erledigt' ? html`<a class="btn btn-sm" href="#/werkstatt/archiv">Ältere im Archiv suchen</a>` : ''}
        </div>
      </div>`)}</div>`);
  }

  function renderVehicles(vehicles) {
    const input = $('#vehicle-q', root);
    const hadFocus = document.activeElement === input;
    setHtml(body, html`
      <form class="toolbar" data-form="vehicles" role="search">
        <input type="search" id="vehicle-q" name="q" value="${vehicleQuery}" placeholder="🔍 ID-Nr., Kennzeichen, Typ …" title="Fahrzeug suchen: ID-Nr., Kennzeichen oder Bezeichnung – Enter öffnet die Fahrzeugakte"
          aria-label="Fahrzeug suchen" autocomplete="off" enterkeyhint="search">
        <span class="muted small" id="vehicle-count"></span>
        <label class="check"><input type="checkbox" data-action="toggle-inactive" ${showInactive ? html`checked` : ''}> Inaktive Fahrzeuge anzeigen</label>
      </form>
      ${vehicles.length === 0 ? html`<div class="card empty"><p>Keine Fahrzeuge angelegt.</p></div>` : html`
      <div class="table-wrap"><table class="data responsive">
        <thead><tr><th>Nr.</th><th>Bezeichnung</th><th>Kennzeichen</th><th>Typ</th><th>Standort</th><th>Status</th><th class="right">Offene Mängel</th><th>Offener Auftrag</th></tr></thead>
        <tbody>${vehicles.map((v, i) => html`<tr data-i="${i}" class="clickable ${v.active ? '' : 'inactive'}" data-action="open-file" data-id="${v.id}" title="Fahrzeugakte öffnen"
          data-nr="${bareNr(v.number)}" data-search="${squash(`${v.number} ${v.plate} ${v.name} ${v.location}`)}">
          <td data-label="Nr."><strong>${v.number}</strong></td>
          <td data-label="Bezeichnung">${v.name}${v.active ? '' : html` <span class="badge">inaktiv</span>`}</td>
          <td data-label="Kennzeichen">${v.plate || '–'}</td>
          <td data-label="Typ">${typeLabel(v.type)}</td>
          <td data-label="Standort">${v.location || '–'}</td>
          <td data-label="Status">${vehicleStatusBadge(v.status)}</td>
          <td data-label="Offene Mängel" class="right">${v.open_reports}</td>
          <td data-label="Offener Auftrag">${v.open_orders.length
            ? v.open_orders.map((o) => html`<button class="link-btn" data-action="open-order" data-id="${o.id}">${o.number}</button> `)
            : '–'}</td>
        </tr>`)}</tbody>
      </table></div>`}
      <div class="card empty" id="vehicle-none" hidden><p>Kein Fahrzeug passt zur Suche.</p></div>
      <p class="muted small">Status: ${VEHICLE_STATUS.map((s) => s.label).join(' / ')} – berechnet aus offenen Meldungen.</p>`);
    filterVehicles();
    if (hadFocus) {
      const el = $('#vehicle-q', root);
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }

  /** Fahrzeugliste filtern, ohne neu zu laden (bleibt auch bei der automatischen Aktualisierung stehen). */
  function filterVehicles() {
    const q = squash(vehicleQuery);
    const nr = bareNr(vehicleQuery);
    const rows = $$('tr[data-search]', body);
    let shown = 0;
    for (const tr of rows) {
      const hit = !q || tr.dataset.search.includes(q) || tr.dataset.nr === nr;
      tr.hidden = !hit;
      if (hit) shown++;
    }
    // Fahrzeug mit genau dieser ID-Nr. zuerst, sonst die ursprüngliche Reihenfolge
    const tbody = rows[0]?.parentElement;
    if (tbody) {
      const sorted = [...rows].sort((a, b) => (q && b.dataset.nr === nr) - (q && a.dataset.nr === nr) || a.dataset.i - b.dataset.i);
      tbody.append(...sorted);
    }
    const count = $('#vehicle-count', root);
    if (count) count.textContent = q ? `${shown} von ${rows.length}` : '';
    const none = $('#vehicle-none', root);
    if (none) none.hidden = !(q && rows.length && !shown);
  }

  /** Enter: Fahrzeug mit genau dieser ID-Nr. (oder der einzige Treffer) → Fahrzeugakte öffnen. */
  function openVehicleFromSearch() {
    if (!squash(vehicleQuery)) return;
    const rows = $$('tr[data-search]', body);
    const exact = rows.find((tr) => tr.dataset.nr === bareNr(vehicleQuery));
    const visible = rows.filter((tr) => !tr.hidden);
    const target = exact || (visible.length === 1 ? visible[0] : null);
    if (target) location.hash = `#/fahrzeug/${target.dataset.id}`;
  }

  function renderArchive({ orders, has_more: hasMore }) {
    const input = $('#archive-q', root);
    const hadFocus = document.activeElement === input;
    setHtml(body, html`
      <form class="toolbar" data-form="archive" role="search">
        <input type="search" id="archive-q" name="q" value="${archiveQuery}" placeholder="Suche: Auftragsnr., Fahrzeug, Kennzeichen, Text, Mechaniker" aria-label="Archiv durchsuchen">
        <button class="btn" type="submit">Suchen</button>
      </form>
      ${orders.length === 0 ? html`<div class="card empty"><p>Keine erledigten Aufträge gefunden.</p></div>` : html`
      <div class="table-wrap"><table class="data responsive">
        <thead><tr><th>Auftrag</th><th>Fahrzeug</th><th>Bereiche</th><th>Mechaniker</th><th class="right">Std.</th><th>Erledigt</th></tr></thead>
        <tbody>${orders.map((o) => html`<tr class="clickable" data-action="open-order" data-id="${o.id}">
          <td data-label="Auftrag"><strong>${o.number}</strong></td>
          <td data-label="Fahrzeug">${o.vehicle.number} · ${o.vehicle.name}</td>
          <td data-label="Bereiche">${areaChips(o.areas)}</td>
          <td data-label="Mechaniker">${o.mechanic?.name || '–'}</td>
          <td data-label="Stunden" class="right">${fmtNum(o.total_hours)}</td>
          <td data-label="Erledigt" class="nowrap">${fmtDateTime(o.completed_at)}</td>
        </tr>`)}</tbody>
      </table></div>`}
      <div class="row">
        ${archiveOffset > 0 ? html`<button class="btn" data-action="archive-prev">‹ Neuere</button>` : ''}
        ${hasMore ? html`<button class="btn" data-action="archive-next">Ältere ›</button>` : ''}
      </div>`);
    if (hadFocus) {
      const i = $('#archive-q', root);
      i.focus();
      i.setSelectionRange(i.value.length, i.value.length);
    }
  }

  /* ---------- Laden / Aktualisieren */
  async function refresh({ force = false } = {}) {
    try {
      dash = await api('/dashboard');
      renderKpis();
      document.title = dash.new_reports ? `(${dash.new_reports}) Mängelmelder` : 'Mängelmelder';
      const alerted = lastAlertedId;
      checkCritical();
      // Ton auch bei jeder weiteren neuen Meldung (nicht nur „nicht einsatzbereit“), wenn der Ton eingeschaltet ist
      if (soundOn && lastNewReports !== null && dash.new_reports > lastNewReports && lastAlertedId === alerted) beep();
      lastNewReports = dash.new_reports;
      const busyInBody = body.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (force || !busyInBody) await loadTab({ force });
    } catch (e) {
      if (e.status !== 401) $('#ws-updated', root).textContent = `⚠️ ${e.message}`;
    }
  }

  function schedule() {
    clearInterval(timer);
    // Läuft auch, wenn ein anderer Browser-Tab vorn ist (der Browser bremst dann selbst auf etwa einmal pro Minute)
    timer = setInterval(() => refresh(), REFRESH_MS);
  }

  const onVisible = () => {
    if (document.visibilityState === 'visible') refresh();
  };
  document.addEventListener('visibilitychange', onVisible);

  /* ---------- Auftragsseitenleiste */
  async function syncPanel() {
    if (orderId && !panelCtl) {
      panelCtl = { pending: true };
      panelCtl = await openOrderPanel($('#panel', root), $('#panel-backdrop', root), orderId, {
        user: ctx.user,
        config: ctx.config,
        onChanged: () => refresh({ force: true }),
        onClose: closePanel,
      });
    } else if (!orderId && panelCtl && !panelCtl.pending) {
      panelCtl.close();
      panelCtl = null;
    }
  }

  function openOrder(id) {
    openedInApp = true;
    location.hash = `#/werkstatt/${tab}/auftrag/${id}`;
  }

  function closePanel() {
    if (openedInApp) {
      openedInApp = false;
      history.back();
    } else {
      location.replace(`#/werkstatt/${tab}`);
    }
  }

  /* ---------- Ereignisse */
  root.addEventListener('click', async (e) => {
    const goto = e.target.closest('[data-goto]');
    if (goto) {
      location.hash = `#/werkstatt/${goto.dataset.goto}`;
      return;
    }
    const el = e.target.closest('[data-action]');
    if (!el || el.closest('#panel')) return;
    const a = el.dataset.action;
    const id = Number(el.dataset.id);

    if (a === 'refresh') refresh({ force: true });
    else if (a === 'sound') {
      soundOn = !soundOn;
      store.set('mm_sound', soundOn ? '1' : '0');
      renderSoundBtn();
      if (soundOn) beep(); // Probe-Ton; schaltet Audio im Browser frei
    } else if (a === 'open-order') openOrder(id);
    else if (a === 'open-file') location.hash = `#/fahrzeug/${id}`;
    else if (a === 'analyze') runAnalysis(id);
    else if (a === 'toggle-analysis') toggleAnalysis(id);
    else if (a === 'assign') assignDialog(id, el.dataset.nr).catch((ex) => toast(ex.message, 'error', 5000));
    else if (a === 'create-order') {
      el.disabled = true;
      try {
        const { order } = await api(`/reports/${id}/order`, { method: 'POST', body: {} });
        toast(`Auftrag ${order.number} angelegt.`, 'ok');
        await refresh({ force: true });
        openOrder(order.id);
      } catch (ex) {
        toast(ex.message, 'error', 5000);
        el.disabled = false;
        refresh({ force: true });
      }
    } else if (a === 'attach') {
      const select = $(`[data-attach-select="${id}"]`, root);
      const label = select.selectedOptions[0]?.textContent;
      if (!(await confirmDialog(`Meldung an Auftrag ${label} anhängen?`, { okLabel: 'Anhängen' }))) return;
      try {
        const { order } = await api(`/reports/${id}/attach`, { method: 'POST', body: { order_id: Number(select.value) } });
        toast(`An ${order.number} angehängt.`, 'ok');
      } catch (ex) {
        toast(ex.message, 'error', 5000);
      }
      refresh({ force: true });
    } else if (a === 'reject') {
      const reason = await promptDialog({
        title: `Meldung ${el.dataset.nr} ablehnen`,
        label: 'Begründung (sieht der Fahrer)',
        okLabel: 'Ablehnen',
        multiline: true,
        danger: true,
      });
      if (!reason) return;
      try {
        await api(`/reports/${id}/reject`, { method: 'POST', body: { reason } });
        toast('Meldung abgelehnt.', 'ok');
      } catch (ex) {
        toast(ex.message, 'error', 5000);
      }
      refresh({ force: true });
    } else if (a === 'archive-next' || a === 'archive-prev') {
      archiveOffset = Math.max(0, archiveOffset + (a === 'archive-next' ? 50 : -50));
      loadTab({ force: true });
    }
  });

  root.addEventListener('change', async (e) => {
    if (e.target.matches('[data-readiness]')) {
      const sel = e.target;
      sel.disabled = true;
      try {
        await api(`/reports/${sel.dataset.readiness}/readiness`, { method: 'PATCH', body: { readiness: sel.value } });
        toast(`Einsatzbereitschaft: ${labelOf(READINESS, sel.value)}`, 'ok');
      } catch (ex) {
        toast(ex.message, 'error', 5000);
      }
      refresh({ force: true });
      return;
    }
    if (e.target.matches('[data-action=toggle-inactive]')) {
      showInactive = e.target.checked;
      loadTab({ force: true });
    }
  });

  const searchArchive = debounce((q) => {
    archiveQuery = q;
    archiveOffset = 0;
    loadTab({ force: true });
  }, 400);
  root.addEventListener('input', (e) => {
    if (e.target.id === 'archive-q') searchArchive(e.target.value.trim());
    if (e.target.id === 'vehicle-q') {
      vehicleQuery = e.target.value;
      filterVehicles();
    }
  });
  root.addEventListener('submit', (e) => {
    if (e.target.dataset.form === 'vehicles') {
      e.preventDefault();
      openVehicleFromSearch();
      return;
    }
    if (e.target.dataset.form !== 'archive') return;
    e.preventDefault();
    archiveQuery = e.target.q.value.trim();
    archiveOffset = 0;
    loadTab({ force: true });
  });

  /* ---------- Routing innerhalb der Werkstatt */
  async function applyRoute(r) {
    const newTab = TABS.some((t) => t.key === r.parts[1]) ? r.parts[1] : 'eingang';
    const newOrder = r.parts[2] === 'auftrag' ? Number(r.parts[3]) || null : null;
    const tabChanged = newTab !== tab;
    tab = newTab;
    if (newOrder !== orderId && panelCtl && !panelCtl.pending) {
      panelCtl.close();
      panelCtl = null;
    }
    orderId = newOrder;
    if (!orderId) openedInApp = false;
    if (tabChanged || !lastData[tab]) {
      renderKpis();
      setHtml(body, html`<p class="loading">Wird geladen …</p>`);
      await loadTab({ force: true }).catch((e) => setHtml(body, html`<div class="card empty"><p>${e.message}</p></div>`));
    }
    await syncPanel();
  }

  renderSoundBtn();
  tab = TABS.some((t) => t.key === route.parts[1]) ? route.parts[1] : 'eingang';
  await refresh({ force: true });
  lastAlertedId = dash?.latest_critical?.id ?? 0;
  await applyRoute(route);
  schedule();

  return {
    update: applyRoute,
    unmount() {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      banner.removeEventListener('click', onBannerClick);
      banner.hidden = true;
      if (panelCtl && !panelCtl.pending) panelCtl.close();
    },
  };
}
