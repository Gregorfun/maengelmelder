// Druckansicht eines Auftrags (/druck/auftrag/:id)
import { api } from './api.js';
import { AREAS, ORDER_STATUS, READINESS, VEHICLE_TYPES, labelOf } from './constants.js';
import { fmtDateTime, fmtNum, fmtYmd, html, setHtml } from './util.js';

const doc = document.getElementById('doc');
document.getElementById('print-btn').addEventListener('click', () => window.print());
document.getElementById('close-btn').addEventListener('click', () => window.close());

async function main() {
  const id = Number(location.pathname.split('/').pop());
  let order;
  try {
    ({ order } = await api(`/orders/${id}`));
  } catch (e) {
    setHtml(doc, html`<p>${e.message}</p>${e.status === 401 ? html`<p><a href="/">Zur Anmeldung</a></p>` : ''}`);
    return;
  }
  document.title = `${order.number} – Auftrag`;
  const total = order.time_entries.reduce((s, t) => s + t.hours, 0);

  setHtml(doc, html`
    <header class="doc-head">
      <div><h1>Werkstattauftrag ${order.number}</h1>
        <div>${order.vehicle.number} · ${order.vehicle.name}</div></div>
      <div class="meta">Status: <strong>${labelOf(ORDER_STATUS, order.status)}</strong><br>
        Gedruckt: ${fmtDateTime(new Date().toISOString())}</div>
    </header>

    <dl class="kv">
      <dt>Fahrzeug</dt><dd>${order.vehicle.number} – ${order.vehicle.name}</dd>
      <dt>Typ / Kennzeichen</dt><dd>${labelOf(VEHICLE_TYPES, order.vehicle.type)} / ${order.vehicle.plate || '–'}</dd>
      ${order.vehicle.vin ? html`<dt>FIN</dt><dd>${order.vehicle.vin}</dd>` : ''}
      ${order.vehicle.year_built ? html`<dt>Baujahr</dt><dd>${order.vehicle.year_built}</dd>` : ''}
      ${order.vehicle.location ? html`<dt>Standort</dt><dd>${order.vehicle.location}</dd>` : ''}
      <dt>Mechaniker</dt><dd>${order.mechanic?.name || '–'}</dd>
      <dt>Angelegt</dt><dd>${fmtDateTime(order.created_at)} (${order.created_by})</dd>
      ${order.completed_at ? html`<dt>Abgeschlossen</dt><dd>${fmtDateTime(order.completed_at)} (${order.completed_by})</dd>` : ''}
    </dl>

    <h2>Gemeldete Mängel (${order.reports.length})</h2>
    ${order.reports.map((r) => html`<div class="report r-${r.readiness}">
      <div class="rh"><span>${r.number} · ${labelOf(READINESS, r.readiness)}</span><span>${fmtDateTime(r.created_at)}</span></div>
      <div class="small">Bereiche: ${r.areas.map((a) => labelOf(AREAS, a)).join(', ')} · Gemeldet von ${r.reporter.name}
        ${r.odometer_km !== null ? html` · ${fmtNum(r.odometer_km)} km` : ''}${r.operating_hours !== null ? html` · ${fmtNum(r.operating_hours)} Bh` : ''}
        ${r.location.text ? html` · Standort: ${r.location.text}` : ''}</div>
      <div class="pre">${r.description}</div>
      ${r.files.some((f) => f.mime.startsWith('image/')) ? html`<div class="photos">
        ${r.files.filter((f) => f.mime.startsWith('image/')).map((f) => html`<img src="/api/files/${f.id}" alt="${f.name}">`)}</div>` : ''}
      ${r.files.some((f) => f.mime.startsWith('video/')) ? html`<div class="small muted">+ ${r.files.filter((f) => f.mime.startsWith('video/')).length} Video(s) in der App</div>` : ''}
    </div>`)}

    <h2>Arbeitszeiten</h2>
    <table>
      <thead><tr><th>Datum</th><th>Mechaniker</th><th>Tätigkeit</th><th class="r">Stunden</th></tr></thead>
      <tbody>
        ${order.time_entries.map((t) => html`<tr><td>${fmtYmd(t.work_date)}</td><td>${t.mechanic_name}</td><td>${t.activity}</td><td class="r">${fmtNum(t.hours)}</td></tr>`)}
        ${order.status !== 'erledigt' ? [1, 2, 3].map(() => html`<tr><td>&nbsp;</td><td></td><td></td><td></td></tr>`) : ''}
      </tbody>
      <tfoot><tr><td colspan="3">Summe</td><td class="r">${fmtNum(total)}</td></tr></tfoot>
    </table>

    <h2>Material / Teile</h2>
    <table>
      <thead><tr><th>Artikel-Nr.</th><th>Bezeichnung</th><th class="r">Menge</th><th>Einheit</th></tr></thead>
      <tbody>
        ${order.materials.map((m) => html`<tr><td>${m.article_no}</td><td>${m.name}</td><td class="r">${fmtNum(m.quantity)}</td><td>${m.unit}</td></tr>`)}
        ${order.status !== 'erledigt' ? [1, 2, 3].map(() => html`<tr><td>&nbsp;</td><td></td><td></td><td></td></tr>`) : ''}
      </tbody>
    </table>

    <h2>Abschlussbericht</h2>
    <div class="box pre">${order.final_report}</div>

    <div class="sign"><div>Datum, Unterschrift Mechaniker</div><div>Datum, Unterschrift Werkstattleitung</div></div>`);
}

main();
