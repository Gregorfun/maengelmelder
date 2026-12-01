// Wiederverwendbare Darstellungsbausteine.
import {
  AREAS, ORDER_STATUS, PROGRESS, READINESS, VEHICLE_STATUS, VEHICLE_TYPES, find, labelOf,
} from './constants.js';
import { fmtAgo, fmtDateTime, fmtNum, html } from './util.js';

export function readinessBadge(key, { short = false } = {}) {
  const r = find(READINESS, key);
  if (!r) return '';
  return html`<span class="badge badge-${r.color}">${short && key === 'eingeschraenkt' ? 'Eingeschränkt' : r.label}</span>`;
}

export function vehicleStatusBadge(key) {
  const s = find(VEHICLE_STATUS, key);
  return html`<span class="badge badge-${s.color}">${s.label}</span>`;
}

export function orderStatusBadge(key) {
  const color = { offen: 'blue', in_arbeit: 'orange', wartet_teile: 'red', erledigt: 'green' }[key];
  return html`<span class="badge badge-${color}">${labelOf(ORDER_STATUS, key)}</span>`;
}

export function typeLabel(key) {
  return labelOf(VEHICLE_TYPES, key);
}

export function areaChips(areas) {
  return html`<div class="chips-static">${areas.map((a) => html`<span class="chip-static">${labelOf(AREAS, a)}</span>`)}</div>`;
}

export function fileThumbs(files) {
  if (!files?.length) return '';
  return html`<div class="thumbs">${files.map((f) => {
    const src = `/api/files/${encodeURIComponent(f.id)}`;
    const video = f.mime.startsWith('video/');
    return html`<button type="button" class="thumb" data-lb data-src="${src}" data-mime="${f.mime}" title="${f.name}">
      ${video
        ? html`<video src="${src}#t=0.1" preload="metadata" muted playsinline></video><span class="thumb-play">▶</span>`
        : html`<img src="${src}" alt="${f.name}" loading="lazy">`}
    </button>`;
  })}</div>`;
}

export function locationInfo(loc) {
  if (!loc) return '';
  const hasGeo = loc.lat !== null && loc.lat !== undefined && loc.lng !== null && loc.lng !== undefined;
  if (!loc.text && !hasGeo) return '';
  const lat = Number(loc.lat).toFixed(5);
  const lng = Number(loc.lng).toFixed(5);
  return html`<span>📍 ${loc.text}${loc.text && hasGeo ? ' · ' : ''}${hasGeo
    ? html`<a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}" target="_blank" rel="noopener noreferrer">${lat}, ${lng}</a>`
    : ''}</span>`;
}

export function reportMeta(r, { showReporter = true } = {}) {
  return html`<div class="rc-meta">
    <span title="${fmtDateTime(r.created_at)}">🕒 ${fmtDateTime(r.created_at)} (${fmtAgo(r.created_at)})</span>
    ${showReporter ? html`<span>👤 ${r.reporter.name}</span>` : ''}
    ${r.odometer_km !== null ? html`<span>🛣️ ${fmtNum(r.odometer_km)} km</span>` : ''}
    ${r.operating_hours !== null ? html`<span>⏱️ ${fmtNum(r.operating_hours)} Bh</span>` : ''}
    ${locationInfo(r.location)}
  </div>`;
}

/** Fortschritt einer Meldung aus Fahrersicht */
export function progressStepper(r) {
  if (r.progress === 'abgelehnt') {
    return html`<div class="rc-reject"><strong>Abgelehnt</strong>${r.decided_at ? html` am ${fmtDateTime(r.decided_at)}` : ''}${r.decided_by ? html` von ${r.decided_by}` : ''}
      <div class="pre">Begründung: ${r.reject_reason}</div></div>`;
  }
  const order = ['gemeldet', 'auftrag', 'in_arbeit', 'behoben'];
  const current = r.progress === 'wartet_teile' ? 2 : order.indexOf(r.progress);
  const labels = ['Gemeldet', 'Auftrag angelegt', r.progress === 'wartet_teile' ? 'In Arbeit – wartet auf Teile' : 'In Arbeit', 'Behoben'];
  return html`<ol class="stepper" aria-label="Bearbeitungsstand: ${labelOf(PROGRESS, r.progress)}">
    ${labels.map((l, i) => {
      let cls = '';
      if (i < current || (r.progress === 'behoben' && i === current)) cls = 'done';
      else if (i === current) cls = r.progress === 'wartet_teile' ? 'current warn' : 'current';
      return html`<li class="${cls}">${l}</li>`;
    })}
  </ol>`;
}

/** Voraussichtlicher Reparaturtermin bzw. Erledigt-Datum einer Meldung (für Fahrer und Werkstatt). */
export function plannedInfo(r) {
  if (r.progress === 'behoben') {
    return html`<p class="planned done">✅ Behoben${r.resolved_at ? html` am ${fmtDateTime(r.resolved_at).replace(/, .*/, '')}` : ''}</p>`;
  }
  if (r.progress === 'abgelehnt') return '';
  if (r.order?.planned_date) {
    const [y, m, d] = r.order.planned_date.split('-');
    const today = new Date().toISOString().slice(0, 10);
    return html`<p class="planned">📅 Voraussichtlich repariert: <strong>${d}.${m}.${y}</strong>${r.order.planned_date < today ? ' (Termin überschritten)' : ''}</p>`;
  }
  return html`<p class="planned open">📅 ${r.order ? 'Reparaturtermin noch nicht festgelegt' : 'Wartet auf Prüfung durch die Werkstatt'}</p>`;
}
