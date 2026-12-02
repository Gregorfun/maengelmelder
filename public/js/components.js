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
    ${showReporter ? html`<span title="${r.reporter.guest ? 'Gemeldet ohne Anmeldung (QR-Code)' : ''}">👤 ${r.reporter.name}${r.reporter.guest ? html` <small class="muted">(QR)</small>` : ''}${r.reporter.phone ? html` · <a href="tel:${r.reporter.phone.replace(/[^\d+]/g, '')}">📞 ${r.reporter.phone}</a>` : ''}</span>` : ''}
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

/**
 * Fehleranalyse einer Meldung (Werkstattmeister vor der Zuordnung; Mechaniker im Auftrag).
 * Teil 1 ohne KI: offene Mängel, ähnliche Reparaturen, Häufung, Fehlercodes, wer zuletzt dran war.
 * Teil 2: KI-Vorschlag (falls angefordert und eingeschaltet).
 */
export function analysisView(a, { reportNumber = '' } = {}) {
  if (!a) return '';
  const f = a.facts;
  const d = a.ai;
  const prob = { hoch: 'badge-red', mittel: 'badge-orange', gering: 'badge' };
  return html`<div class="analysis">
    <p class="small muted">Analyse${reportNumber ? ` zu ${reportNumber}` : ''} von ${a.created_by}, ${fmtDateTime(a.created_at)}</p>
    ${f.repeats.length ? html`<p class="notice">🔁 Häufung in den letzten 12 Monaten: ${f.repeats.map((r) => `${labelOf(AREAS, r.area)} ${r.count}× zuvor gemeldet`).join(' · ')}</p>` : ''}
    ${f.error_codes.length ? html`<h4>Fehlercodes</h4><ul class="plain">${f.error_codes.map((e) => html`<li><strong class="mono">${e.code}</strong>
      <span class="muted small">(${e.model})</span> ${e.short}${e.point ? html` · <span class="mono small">Messpunkt ${e.point}</span>` : ''}
      ${e.long ? html`<div class="small muted">${e.long}</div>` : ''}</li>`)}</ul>` : ''}
    ${f.unknown_codes.length ? html`<p class="small muted">Nicht in den Herstellerdaten gefunden: ${f.unknown_codes.join(', ')}</p>` : ''}
    <h4>Ähnliche frühere Reparaturen</h4>
    ${f.similar_repairs.length ? html`<ul class="plain">${f.similar_repairs.map((h) => html`<li><span class="nowrap"><strong>${h.date ? h.date.split('-').reverse().join('.') : 'ohne Datum'}</strong></span>
      ${h.mechanic ? html`<span class="muted small">(${h.mechanic})</span>` : ''} – ${h.description}
      ${h.parts ? html`<div class="small muted">Teile: ${h.parts}</div>` : ''}</li>`)}</ul>`
    : html`<p class="small muted">Keine passenden Einträge in ${f.history_total} Einträgen der Reparaturhistorie.</p>`}
    ${f.open_reports.length ? html`<h4>Weitere offene Mängel am Fahrzeug</h4><ul class="plain">${f.open_reports.map((o) => html`<li>
      <strong>${o.number}</strong> ${readinessBadge(o.readiness, { short: true })} ${o.description}
      ${o.order ? html`<span class="small muted"> · ${o.order}${o.mechanic ? ` bei ${o.mechanic}` : ''}</span>` : ''}</li>`)}</ul>` : ''}
    ${f.last_mechanics.length ? html`<p class="small">👷 Zuletzt in diesem Bereich an dem Fahrzeug: ${f.last_mechanics.map((m) => `${m.mechanic} (${m.orders}×)`).join(', ')}</p>` : ''}
    ${d ? html`<div class="ai-result">
      <h4>KI-Vorschlag</h4>
      <p class="ai-flag">⚠ Vorschlag der KI – vor der Reparatur fachlich prüfen.</p>
      <p><strong>${d.zusammenfassung}</strong></p>
      ${d.wiederholung ? html`<p class="notice">🔁 ${d.wiederholung}</p>` : ''}
      ${d.ursachen?.length ? html`<h4>Mögliche Ursachen</h4><ul>${d.ursachen.map((u) => html`<li><span class="badge ${prob[u.wahrscheinlichkeit] || 'badge'}">${u.wahrscheinlichkeit}</span>
        <strong>${u.ursache}</strong><div class="small">${u.begruendung}</div></li>`)}</ul>` : ''}
      ${d.pruefschritte?.length ? html`<h4>Prüfschritte</h4><ol>${d.pruefschritte.map((x) => html`<li>${x}</li>`)}</ol>` : ''}
      ${d.teile?.length ? html`<h4>Wahrscheinliche Teile</h4><ul>${d.teile.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
      ${d.sicherheit?.length ? html`<h4>Sicherheit</h4><ul>${d.sicherheit.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
    </div>` : ''}
    ${a.ai_error ? html`<p class="form-error">${a.ai_error}</p>` : ''}
  </div>`;
}
