// Fachlogik und Datenbankabfragen, die mehrere Routen gemeinsam nutzen.
import crypto from 'node:crypto';
import { AREAS, READINESS } from '../public/js/constants.js';
import { hashPassword } from './auth.js';
import { HttpError } from './http.js';

export const nowIso = () => new Date().toISOString();

const yearFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', year: 'numeric' });
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

export const berlinYear = (d = new Date()) => Number(yearFmt.format(d));
export const berlinDate = (d = new Date()) => dateFmt.format(d); // JJJJ-MM-TT

export const formatReportNumber = (n) => `M-${n}`;

/** Nächste Meldungsnummer (1001, 1002, …). Muss innerhalb einer Transaktion laufen. */
export function nextReportNumber(db) {
  return db.prepare(`
    INSERT INTO counters (name, value) VALUES ('report', 1001)
    ON CONFLICT(name) DO UPDATE SET value = value + 1
    RETURNING value`).get().value;
}

/** Nächste Auftragsnummer WA-JJ-0001, je Kalenderjahr (deutsche Zeit) neu beginnend. */
export function nextOrderNumber(db, date = new Date()) {
  const year = berlinYear(date);
  const seq = db.prepare(`
    INSERT INTO counters (name, value) VALUES (?, 1)
    ON CONFLICT(name) DO UPDATE SET value = value + 1
    RETURNING value`).get(`order-${year}`).value;
  return `WA-${String(year % 100).padStart(2, '0')}-${String(seq).padStart(4, '0')}`;
}

const RANK = `CASE r.readiness WHEN 'nicht' THEN 0 WHEN 'eingeschraenkt' THEN 1 ELSE 2 END`;
const RANK_KEYS = READINESS.map((r) => r.key);
const AREA_ORDER = AREAS.map((a) => a.key);
const sortAreas = (list) => [...new Set(list)].sort((a, b) => AREA_ORDER.indexOf(a) - AREA_ORDER.indexOf(b));

export function likePattern(q) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/* ------------------------------------------------------------------ Benutzer */

export async function createUser(db, config, { username, display_name, role, password, must_change_password }) {
  const exists = db.prepare('SELECT 1 FROM users WHERE username = ?').get(username);
  if (exists) throw new HttpError(409, `Der Benutzername „${username}“ ist schon vergeben.`);
  const hash = await hashPassword(password, config.bcryptRounds);
  const now = nowIso();
  const info = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role, active, must_change_password, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)`).run(username, display_name, hash, role, must_change_password ? 1 : 0, now, now);
  return info.lastInsertRowid;
}

/** Legt beim allerersten Start das Admin-Konto an. */
export async function ensureInitialAdmin(db, config, logger = console) {
  // Systemkonten (z. B. „qr-meldung“ für Meldungen ohne Anmeldung) zählen nicht
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE username NOT IN ('qr-meldung', 'plattform')`).get();
  if (n > 0) return null;
  const generated = !config.adminPassword;
  const password = config.adminPassword || crypto.randomBytes(12).toString('base64url');
  await createUser(db, config, {
    username: 'admin',
    display_name: 'Administrator',
    role: 'admin',
    password,
    must_change_password: true,
  });
  if (generated) {
    logger.log([
      '',
      '==================================================================',
      '  Erster Start: Admin-Konto angelegt',
      '  Benutzername: admin',
      `  Passwort:     ${password}`,
      '  Das Passwort muss bei der ersten Anmeldung geändert werden.',
      '  (Dieser Hinweis erscheint nur einmal.)',
      '==================================================================',
      '',
    ].join('\n'));
  } else {
    logger.log('Erster Start: Admin-Konto „admin“ mit dem Passwort aus ADMIN_PASSWORD angelegt.');
  }
  return { username: 'admin', generated };
}

export function getMechanic(db, mechanicId) {
  const m = db.prepare(`SELECT id, display_name FROM users WHERE id = ? AND active = 1 AND role IN ('mechaniker','werkstatt','werkstattleiter','admin')`).get(mechanicId);
  if (!m) throw new HttpError(400, 'Mechaniker: unbekannt oder nicht aktiv.');
  return m;
}

/* ---------------------------------------------------------------- Fahrzeuge */

const VEHICLE_SELECT = `
  SELECT v.*,
    (SELECT COUNT(*) FROM reports r WHERE r.vehicle_id = v.id AND r.status IN ('neu','auftrag')) AS open_reports,
    (SELECT MIN(${RANK}) FROM reports r WHERE r.vehicle_id = v.id AND r.status IN ('neu','auftrag')) AS worst_rank,
    (SELECT json_group_array(json_object('id', o.id, 'number', o.number, 'status', o.status))
       FROM orders o WHERE o.vehicle_id = v.id AND o.status <> 'erledigt') AS open_orders_json
  FROM vehicles v`;

/** Fahrzeugstatus aus offenen Meldungen: nicht > eingeschränkt > bereit. */
export function vehicleStatus(worstRank) {
  if (worstRank === 0) return 'nicht';
  if (worstRank === 1) return 'eingeschraenkt';
  return 'bereit';
}

function vehicleJson(row) {
  return {
    id: row.id,
    number: row.number,
    name: row.name,
    plate: row.plate,
    type: row.type,
    vin: row.vin,
    year_built: row.year_built,
    location: row.location,
    notes: row.notes,
    kb_model: row.kb_model ?? '',
    active: Boolean(row.active),
    status: vehicleStatus(row.worst_rank),
    open_reports: row.open_reports,
    open_orders: JSON.parse(row.open_orders_json),
  };
}

export function listVehicles(db, { includeInactive = false } = {}) {
  const where = includeInactive ? '' : 'WHERE v.active = 1';
  return db.prepare(`${VEHICLE_SELECT} ${where} ORDER BY v.number COLLATE NOCASE`).all().map(vehicleJson);
}

export function getVehicle(db, vehicleId) {
  const row = db.prepare(`${VEHICLE_SELECT} WHERE v.id = ?`).get(vehicleId);
  return row ? vehicleJson(row) : null;
}

/* ----------------------------------------------------------------- Meldungen */

const REPORT_SELECT = `
  SELECT r.*,
    v.number AS vehicle_number, v.name AS vehicle_name, v.plate AS vehicle_plate, v.type AS vehicle_type,
    u.display_name AS reporter_name,
    o.number AS order_number, o.status AS order_status, o.planned_date AS order_planned_date,
    d.display_name AS decided_by_name,
    (SELECT json_group_array(area) FROM report_areas ra WHERE ra.report_id = r.id) AS areas_json,
    (SELECT json_group_array(json_object('id', a.id, 'mime', a.mime, 'name', a.original_name, 'size', a.size))
       FROM attachments a WHERE a.report_id = r.id) AS files_json
  FROM reports r
  JOIN vehicles v ON v.id = r.vehicle_id
  JOIN users u ON u.id = r.reporter_id
  LEFT JOIN orders o ON o.id = r.order_id
  LEFT JOIN users d ON d.id = r.decided_by`;

/** Status aus Sicht des Fahrers. */
export function progressOf(status, orderStatus) {
  switch (status) {
    case 'neu': return 'gemeldet';
    case 'abgelehnt': return 'abgelehnt';
    case 'behoben': return 'behoben';
    default:
      if (orderStatus === 'in_arbeit') return 'in_arbeit';
      if (orderStatus === 'wartet_teile') return 'wartet_teile';
      if (orderStatus === 'erledigt') return 'behoben';
      return 'auftrag';
  }
}

function reportJson(row) {
  return {
    id: row.id,
    number: formatReportNumber(row.number),
    vehicle: { id: row.vehicle_id, number: row.vehicle_number, name: row.vehicle_name, plate: row.vehicle_plate, type: row.vehicle_type },
    reporter: row.guest_name
      ? { id: row.reporter_id, name: row.guest_name, phone: row.guest_phone || '', guest: true }
      : { id: row.reporter_id, name: row.reporter_name },
    areas: sortAreas(JSON.parse(row.areas_json)),
    readiness: row.readiness,
    description: row.description,
    odometer_km: row.odometer_km,
    operating_hours: row.operating_hours,
    location: { text: row.location_text, lat: row.latitude, lng: row.longitude },
    status: row.status,
    progress: progressOf(row.status, row.order_status),
    order: row.order_id
      ? { id: row.order_id, number: row.order_number, status: row.order_status, planned_date: row.order_planned_date }
      : null,
    reject_reason: row.reject_reason,
    decided_by: row.decided_by_name,
    decided_at: row.decided_at,
    resolved_at: row.resolved_at,
    created_at: row.created_at,
    files: JSON.parse(row.files_json),
  };
}

export function getReport(db, reportId) {
  const row = db.prepare(`${REPORT_SELECT} WHERE r.id = ?`).get(reportId);
  return row ? reportJson(row) : null;
}

export function listReports(db, { where = '1=1', params = [], order = 'r.created_at DESC', limit = 200 } = {}) {
  return db.prepare(`${REPORT_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${Number(limit)}`).all(...params).map(reportJson);
}

export function inboxReports(db) {
  return listReports(db, { where: `r.status = 'neu'`, order: `${RANK}, r.created_at ASC`, limit: 500 });
}

export function createReport(db, userId, data, files) {
  return db.transaction(() => {
    const now = nowIso();
    const number = nextReportNumber(db);
    const info = db.prepare(`
      INSERT INTO reports (number, vehicle_id, reporter_id, readiness, description, odometer_km, operating_hours,
                           location_text, latitude, longitude, status, created_at, updated_at, guest_name, guest_phone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'neu', ?, ?, ?, ?)`).run(
      number, data.vehicle_id, userId, data.readiness, data.description, data.odometer_km, data.operating_hours,
      data.location_text, data.latitude, data.longitude, now, now, data.guest_name ?? '', data.guest_phone ?? '',
    );
    const reportId = info.lastInsertRowid;
    const addArea = db.prepare('INSERT INTO report_areas (report_id, area) VALUES (?, ?)');
    for (const a of data.areas) addArea.run(reportId, a);
    const addFile = db.prepare(`
      INSERT INTO attachments (id, report_id, file_name, original_name, mime, size, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const f of files) {
      addFile.run(f.filename.replace(/\.[^.]*$/, ''), reportId, f.filename, f.originalname, f.mimetype.toLowerCase(), f.size, now);
    }
    return reportId;
  })();
}

/* ------------------------------------------------------------------ Aufträge */

const ORDER_SELECT = `
  SELECT o.*,
    v.number AS vehicle_number, v.name AS vehicle_name, v.plate AS vehicle_plate, v.type AS vehicle_type,
    v.vin AS vehicle_vin, v.year_built AS vehicle_year, v.location AS vehicle_location,
    m.display_name AS mechanic_name,
    c.display_name AS created_by_name,
    cb.display_name AS completed_by_name,
    (SELECT COUNT(*) FROM reports r WHERE r.order_id = o.id) AS report_count,
    (SELECT MIN(${RANK}) FROM reports r WHERE r.order_id = o.id) AS worst_rank,
    (SELECT json_group_array(DISTINCT ra.area) FROM report_areas ra JOIN reports r ON r.id = ra.report_id
       WHERE r.order_id = o.id) AS areas_json,
    (SELECT COALESCE(SUM(t.hours), 0) FROM time_entries t WHERE t.order_id = o.id) AS total_hours
  FROM orders o
  JOIN vehicles v ON v.id = o.vehicle_id
  LEFT JOIN users m ON m.id = o.mechanic_id
  JOIN users c ON c.id = o.created_by
  LEFT JOIN users cb ON cb.id = o.completed_by`;

function orderJson(row) {
  return {
    id: row.id,
    number: row.number,
    vehicle: {
      id: row.vehicle_id,
      number: row.vehicle_number,
      name: row.vehicle_name,
      plate: row.vehicle_plate,
      type: row.vehicle_type,
      vin: row.vehicle_vin,
      year_built: row.vehicle_year,
      location: row.vehicle_location,
    },
    status: row.status,
    mechanic: row.mechanic_id ? { id: row.mechanic_id, name: row.mechanic_name } : null,
    final_report: row.final_report,
    planned_date: row.planned_date,
    duration_days: row.duration_days ?? null,
    duration_hours: row.duration_hours ?? null,
    created_by: row.created_by_name,
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
    completed_by: row.completed_by_name,
    report_count: row.report_count,
    readiness: row.worst_rank == null ? null : RANK_KEYS[row.worst_rank],
    areas: sortAreas(JSON.parse(row.areas_json)),
    total_hours: Math.round(row.total_hours * 100) / 100,
  };
}

export function getOrderRow(db, orderId) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
}

export function getOrder(db, orderId) {
  const row = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(orderId);
  return row ? orderJson(row) : null;
}

export function getOrderDetail(db, orderId) {
  const order = getOrder(db, orderId);
  if (!order) return null;
  order.reports = listReports(db, { where: 'r.order_id = ?', params: [orderId], order: 'r.created_at ASC' });
  order.time_entries = db.prepare(`
    SELECT t.id, t.work_date, t.hours, t.activity, t.mechanic_id, u.display_name AS mechanic_name, t.created_at
    FROM time_entries t JOIN users u ON u.id = t.mechanic_id
    WHERE t.order_id = ? ORDER BY t.work_date, t.id`).all(orderId);
  order.materials = db.prepare(`
    SELECT id, article_no, name, quantity, unit, created_at FROM materials WHERE order_id = ? ORDER BY id`).all(orderId);
  order.events = db.prepare(`
    SELECT e.id, e.text, e.created_at, u.display_name AS user_name
    FROM order_events e LEFT JOIN users u ON u.id = e.user_id
    WHERE e.order_id = ? ORDER BY e.id DESC`).all(orderId);
  // Fehleranalysen des Meisters zu den Meldungen (gehen mit dem Auftrag an den Mechaniker)
  order.analyses = db.prepare(`
    SELECT a.report_id, a.facts_json, a.ai_json, a.ai_error, a.created_at, u.display_name AS created_by
    FROM report_analyses a JOIN reports r ON r.id = a.report_id JOIN users u ON u.id = a.created_by
    WHERE r.order_id = ? ORDER BY r.created_at`).all(orderId)
    .map((a) => ({
      report_id: a.report_id, facts: JSON.parse(a.facts_json), ai: a.ai_json ? JSON.parse(a.ai_json) : null,
      ai_error: a.ai_error, created_at: a.created_at, created_by: a.created_by,
    }));
  return order;
}

export function listOrders(db, { where = '1=1', params = [], order = 'o.created_at DESC', limit = 500, offset = 0 } = {}) {
  return db.prepare(`${ORDER_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ${Number(limit)} OFFSET ${Number(offset)}`)
    .all(...params).map(orderJson);
}

/** Bestätigter Dispo-Termin, zu dessen Bericht die Meldung gehört (für neu angelegte Aufträge). */
export function confirmedDispoDate(db, reportId) {
  return db.prepare(`
    SELECT a.start_date FROM dispo_requests d
    JOIN appointments a ON a.request_id = d.id AND a.status = 'bestaetigt'
    JOIN json_each(d.report_ids) j ON j.value = ?
    WHERE d.status IN ('offen','terminiert') ORDER BY d.id DESC LIMIT 1`).pluck().get(reportId) ?? null;
}

export function addOrderEvent(db, orderId, userId, textValue) {
  db.prepare('INSERT INTO order_events (order_id, user_id, text, created_at) VALUES (?, ?, ?, ?)')
    .run(orderId, userId, textValue, nowIso());
}

export function touchOrder(db, orderId) {
  db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(nowIso(), orderId);
}
