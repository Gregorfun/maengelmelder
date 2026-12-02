// Prüffristen je Fahrzeug: Fälligkeit nach Datum (UVV, Sachverständiger, HU, SP, Tacho …) und/oder
// nach Betriebsstunden (Wartung). Ampel: überfällig / bald fällig (30 Tage bzw. 50 Bh vorher) / in Ordnung.
// Erinnerungen gehen einmal je Stufe an Werkstattmeister/Vertretung und Admins, bei „überfällig“ auch an die Dispo.
import {
  INSPECTION_STATUS, INSPECTION_WARN_DAYS, INSPECTION_WARN_HOURS, labelOf,
} from '../public/js/constants.js';
import { notify } from './notify.js';
import { berlinDate } from './services.js';

const DAY_MS = 86_400_000;
const RANK = { ueberfaellig: 3, bald: 2, ok: 1, offen: 0 };

/** Datum + n Monate (Monatsende wird gekappt: 31.01. + 1 Monat = 28./29.02.). */
export function addMonths(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Zuletzt bekannter Betriebsstundenstand je Fahrzeug (aus Meldungen, Reparaturhistorie und Prüfungen). */
export function knownHours(db, vehicleIds = null) {
  const filter = vehicleIds ? `AND v.id IN (${vehicleIds.map(() => '?').join(',')})` : '';
  const rows = db.prepare(`
    SELECT vehicle_id, hours, date FROM (
      SELECT r.vehicle_id, r.operating_hours AS hours, substr(r.created_at, 1, 10) AS date
        FROM reports r JOIN vehicles v ON v.id = r.vehicle_id WHERE r.operating_hours IS NOT NULL ${filter}
      UNION ALL
      SELECT v.id, h.operating_hours, h.date
        FROM legacy_repairs h JOIN vehicles v ON v.file_key = h.vehicle_number WHERE h.operating_hours IS NOT NULL ${filter}
      UNION ALL
      SELECT i.vehicle_id, l.hours, l.done_date
        FROM inspection_log l JOIN inspections i ON i.id = l.inspection_id JOIN vehicles v ON v.id = i.vehicle_id
        WHERE l.hours IS NOT NULL ${filter}
    ) ORDER BY hours`).all(...(vehicleIds ? [...vehicleIds, ...vehicleIds, ...vehicleIds] : []));
  // Höchster Stand gilt (Zähler laufen nur vorwärts); Datum des höchsten Stands
  const map = new Map();
  for (const r of rows) {
    const cur = map.get(r.vehicle_id);
    if (!cur || r.hours >= cur.hours) map.set(r.vehicle_id, { hours: r.hours, date: r.date });
  }
  return map;
}

/** Ampel einer Prüffrist. */
export function statusOf(insp, hoursInfo, today = berlinDate()) {
  const daysLeft = insp.due_date ? daysBetween(today, insp.due_date) : null;
  const hoursLeft = insp.due_hours != null && hoursInfo ? Math.round((insp.due_hours - hoursInfo.hours) * 10) / 10 : null;
  const levels = [];
  if (daysLeft !== null) levels.push(daysLeft < 0 ? 'ueberfaellig' : daysLeft <= INSPECTION_WARN_DAYS ? 'bald' : 'ok');
  if (hoursLeft !== null) levels.push(hoursLeft <= 0 ? 'ueberfaellig' : hoursLeft <= INSPECTION_WARN_HOURS ? 'bald' : 'ok');
  const status = levels.length ? levels.sort((a, b) => RANK[b] - RANK[a])[0] : 'offen';
  return { status, days_left: daysLeft, hours_left: hoursLeft };
}

const SELECT = `SELECT i.*, v.number AS v_number, v.name AS v_name, v.plate AS v_plate, v.type AS v_type, v.active AS v_active,
    (SELECT COUNT(*) FROM inspection_log l WHERE l.inspection_id = i.id) AS log_count
  FROM inspections i JOIN vehicles v ON v.id = i.vehicle_id`;

function shape(row, hoursMap, today) {
  const h = hoursMap.get(row.vehicle_id) || null;
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    interval_months: row.interval_months,
    interval_hours: row.interval_hours,
    due_date: row.due_date,
    due_hours: row.due_hours,
    last_date: row.last_date,
    last_hours: row.last_hours,
    notes: row.notes,
    log_count: row.log_count,
    vehicle: { id: row.vehicle_id, number: row.v_number, name: row.v_name, plate: row.v_plate, type: row.v_type, active: Boolean(row.v_active) },
    current_hours: h,
    ...statusOf(row, h, today),
  };
}

/** Sortierung: überfällig zuerst, dann nach Restzeit. */
function urgency(a, b) {
  return RANK[b.status] - RANK[a.status]
    || (a.days_left ?? 99_999) - (b.days_left ?? 99_999)
    || (a.hours_left ?? 99_999) - (b.hours_left ?? 99_999)
    || String(a.vehicle.number).localeCompare(String(b.vehicle.number), 'de', { numeric: true });
}

export function listInspections(db, { vehicleId = null, includeInactive = false, today = berlinDate() } = {}) {
  const where = [];
  const params = [];
  if (vehicleId) {
    where.push('i.vehicle_id = ?');
    params.push(vehicleId);
  } else if (!includeInactive) where.push('v.active = 1');
  const rows = db.prepare(`${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`).all(...params);
  const hoursMap = knownHours(db, vehicleId ? [vehicleId] : null);
  return rows.map((r) => shape(r, hoursMap, today)).sort(urgency);
}

export function getInspection(db, inspectionId, today = berlinDate()) {
  const row = db.prepare(`${SELECT} WHERE i.id = ?`).get(inspectionId);
  if (!row) return null;
  return shape(row, knownHours(db, [row.vehicle_id]), today);
}

export function countInspections(db, today = berlinDate()) {
  const c = { ueberfaellig: 0, bald: 0, ok: 0, offen: 0 };
  for (const i of listInspections(db, { today })) c[i.status]++;
  return c;
}

const line = (i) => {
  const parts = [];
  if (i.due_date) parts.push(i.days_left < 0 ? `seit ${-i.days_left} Tag(en) fällig` : i.days_left === 0 ? 'heute fällig' : `fällig in ${i.days_left} Tag(en)`);
  if (i.hours_left !== null) parts.push(i.hours_left <= 0 ? `${-i.hours_left} Bh überzogen` : `noch ${i.hours_left} Bh`);
  return `${i.vehicle.number} ${i.vehicle.name}: ${i.label} – ${parts.join(', ')}`;
};

/**
 * Erinnerungen verschicken (läuft stündlich). Je Prüffrist höchstens eine Nachricht je Stufe;
 * mehrere Fristen werden zu einer Sammelnachricht zusammengefasst.
 */
export function checkInspectionReminders(db, config, { logger = console, today = berlinDate() } = {}) {
  const items = listInspections(db, { today });
  const due = { 1: [], 2: [] };
  const lower = [];
  for (const i of items) {
    const want = i.status === 'ueberfaellig' ? 2 : i.status === 'bald' ? 1 : 0;
    const row = db.prepare('SELECT notified_stage FROM inspections WHERE id = ?').get(i.id);
    if (want > row.notified_stage) due[want].push(i);
    else if (want < row.notified_stage) lower.push([want, i.id]);
  }
  const setStage = db.prepare('UPDATE inspections SET notified_stage = ? WHERE id = ?');
  db.transaction(() => {
    for (const [stage, list] of Object.entries(due)) for (const i of list) setStage.run(Number(stage), i.id);
    for (const [stage, iid] of lower) setStage.run(stage, iid);
  })();

  let sent = 0;
  for (const [stage, list] of [[2, due[2]], [1, due[1]]]) {
    if (!list.length) continue;
    const overdue = stage === 2;
    const title = list.length === 1
      ? `${overdue ? '⛔ Prüffrist überfällig' : '⏰ Prüffrist bald fällig'}: ${list[0].vehicle.number} – ${list[0].label}`
      : `${overdue ? '⛔' : '⏰'} ${list.length} Prüffristen ${overdue ? 'überfällig' : 'bald fällig'}`;
    const lines = list.slice(0, 25).map(line);
    if (list.length > 25) lines.push(`… und ${list.length - 25} weitere`);
    const body = lines.join('\n');
    const route = list.length === 1 ? `fahrzeug/${list[0].vehicle.id}/pruefungen` : `pruefungen?status=${overdue ? 'ueberfaellig' : 'bald'}`;
    sent += notify(db, config, {
      kind: 'pruefung',
      title,
      body,
      route,
      meister: true,
      roles: overdue ? ['admin', 'dispo'] : ['admin'],
      telegram: `${title}\n\n${body}\n\n${config.baseUrl}/#/${route}`,
    }, { logger });
  }
  return { overdue: due[2].length, soon: due[1].length, sent };
}

export const statusLabel = (key) => labelOf(INSPECTION_STATUS, key);
