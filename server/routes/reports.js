import { Router } from 'express';
import { hasRole, requireRole } from '../auth.js';
import { HttpError, id, notFound, number, oneOf, text } from '../http.js';
import {
  addOrderEvent, confirmedDispoDate, createReport, formatReportNumber, getMechanic, getOrder, getReport, inboxReports, listOrders,
  listReports, nextOrderNumber, nowIso, touchOrder,
} from '../services.js';
import { createUpload, removeFiles } from '../uploads.js';
import { appLink, notifyRoles } from '../telegram.js';
import { AREAS, MAX_FILES, READINESS, keysOf, labelOf } from '../../public/js/constants.js';

const AREA_KEYS = keysOf(AREAS);
const READINESS_KEYS = keysOf(READINESS);

function parseAreas(value) {
  let list = value;
  if (typeof list === 'string') {
    list = list.trim().startsWith('[') ? safeJson(list) : list.split(',');
  }
  if (!Array.isArray(list)) list = [];
  list = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  if (list.length === 0) throw new HttpError(400, 'Bitte mindestens einen betroffenen Bereich auswählen.');
  for (const a of list) oneOf(a, 'Bereich', AREA_KEYS);
  return list;
}

function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
}

export default function reportRoutes({ db, config, logger }) {
  const r = Router();
  const upload = createUpload(config);
  const workshop = requireRole('werkstatt');

  // Telegram an die Werkstatt – ohne Namen des Meldenden und ohne die Fotos selbst
  function notifyNewReport(rep) {
    const v = rep.vehicle;
    const lines = [
      `Neue Mängelmeldung ${rep.number}`,
      '',
      `Fahrzeug: ${[v.number, v.name, v.plate].filter(Boolean).join(' – ')}`,
      `Einsatzbereitschaft: ${labelOf(READINESS, rep.readiness)}`,
      `Bereiche: ${rep.areas.map((a) => labelOf(AREAS, a)).join(', ')}`,
    ];
    if (rep.files?.length) lines.push(`Fotos/Videos: ${rep.files.length}`);
    lines.push('', rep.description, '', appLink(config, 'werkstatt/eingang'));
    notifyRoles(db, config, ['werkstatt', 'admin'], lines.join('\n'), { logger });
  }

  // Neue Meldung (Multipart mit Dateien „files“ oder JSON ohne Dateien)
  r.post('/', requireRole('fahrer'), upload.array('files', MAX_FILES), (req, res) => {
    const files = req.files || [];
    try {
      const b = req.body ?? {};
      const vehicleId = number(b.vehicle_id, 'Fahrzeug', { required: true, integer: true, min: 1 });
      const vehicle = db.prepare('SELECT id, active FROM vehicles WHERE id = ?').get(vehicleId);
      if (!vehicle || !vehicle.active) throw new HttpError(400, 'Fahrzeug unbekannt oder nicht aktiv.');
      const lat = number(b.latitude, 'Breitengrad', { min: -90, max: 90 });
      const lng = number(b.longitude, 'Längengrad', { min: -180, max: 180 });
      const data = {
        vehicle_id: vehicleId,
        areas: parseAreas(b.areas),
        readiness: oneOf(b.readiness, 'Einsatzbereitschaft', READINESS_KEYS),
        description: text(b.description, 'Beschreibung', { required: true, min: 3, max: 4000 }),
        odometer_km: number(b.odometer_km, 'Kilometerstand', { integer: true, min: 0, max: 9_999_999 }),
        operating_hours: number(b.operating_hours, 'Betriebsstunden', { min: 0, max: 999_999 }),
        location_text: text(b.location_text, 'Standort', { max: 300 }),
        latitude: lat != null && lng != null ? lat : null,
        longitude: lat != null && lng != null ? lng : null,
      };
      const reportId = createReport(db, req.user.id, data, files);
      const report = getReport(db, reportId);
      res.status(201).json({ report });
      notifyNewReport(report);
    } catch (err) {
      removeFiles(files);
      throw err;
    }
  });

  r.get('/mine', requireRole('fahrer'), (req, res) => {
    res.json({ reports: listReports(db, { where: 'r.reporter_id = ?', params: [req.user.id], limit: 100 }) });
  });

  // Eingang: neue Meldungen, dringendste zuerst; je Meldung die offenen Aufträge desselben Fahrzeugs
  r.get('/inbox', workshop, (req, res) => {
    const reports = inboxReports(db);
    const open = listOrders(db, { where: `o.status <> 'erledigt'`, order: 'o.created_at DESC' });
    for (const rep of reports) {
      rep.open_orders = open
        .filter((o) => o.vehicle.id === rep.vehicle.id)
        .map((o) => ({ id: o.id, number: o.number, status: o.status }));
    }
    res.json({ reports });
  });

  r.get('/:id', requireRole('fahrer'), (req, res) => {
    const report = getReport(db, id(req.params.id, 'Meldung'));
    if (!report || (!hasRole(req.user, 'werkstatt') && report.reporter.id !== req.user.id)) throw notFound('Meldung');
    res.json({ report });
  });

  function loadNew(reportId) {
    const rep = db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId);
    if (!rep) throw notFound('Meldung');
    if (rep.status !== 'neu') throw new HttpError(409, 'Diese Meldung wurde bereits bearbeitet.');
    return rep;
  }

  function markDecided(reportId, fields, params) {
    const info = db.prepare(`UPDATE reports SET ${fields}, decided_at = ?, updated_at = ? WHERE id = ? AND status = 'neu'`)
      .run(...params, nowIso(), nowIso(), reportId);
    if (info.changes !== 1) throw new HttpError(409, 'Diese Meldung wurde bereits bearbeitet.');
  }

  // Auftrag aus Meldung erstellen
  r.post('/:id/order', workshop, (req, res) => {
    const rep = loadNew(id(req.params.id, 'Meldung'));
    const b = req.body ?? {};
    const mechanicId = b.mechanic_id ? getMechanic(db, number(b.mechanic_id, 'Mechaniker', { integer: true })).id : null;
    const orderId = db.transaction(() => {
      const now = nowIso();
      const info = db.prepare(`
        INSERT INTO orders (number, vehicle_id, status, mechanic_id, created_by, created_at, updated_at)
        VALUES (?, ?, 'offen', ?, ?, ?, ?)`).run(nextOrderNumber(db), rep.vehicle_id, mechanicId, req.user.id, now, now);
      const newId = info.lastInsertRowid;
      markDecided(rep.id, `status = 'auftrag', order_id = ?, decided_by = ?`, [newId, req.user.id]);
      addOrderEvent(db, newId, req.user.id, `Auftrag aus Meldung ${formatReportNumber(rep.number)} angelegt`);
      const planned = confirmedDispoDate(db, rep.id);
      if (planned) {
        db.prepare('UPDATE orders SET planned_date = ? WHERE id = ?').run(planned, newId);
        addOrderEvent(db, newId, req.user.id, `Voraussichtlicher Termin: ${planned.split('-').reverse().join('.')} (Dispo-Termin)`);
      }
      return newId;
    })();
    res.status(201).json({ order: getOrder(db, orderId) });
  });

  // An offenen Auftrag desselben Fahrzeugs anhängen
  r.post('/:id/attach', workshop, (req, res) => {
    const rep = loadNew(id(req.params.id, 'Meldung'));
    const orderId = number(req.body?.order_id, 'Auftrag', { required: true, integer: true, min: 1 });
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw notFound('Auftrag');
    if (order.status === 'erledigt') throw new HttpError(409, 'Der Auftrag ist bereits abgeschlossen.');
    if (order.vehicle_id !== rep.vehicle_id) throw new HttpError(400, 'Der Auftrag gehört zu einem anderen Fahrzeug.');
    db.transaction(() => {
      markDecided(rep.id, `status = 'auftrag', order_id = ?, decided_by = ?`, [orderId, req.user.id]);
      addOrderEvent(db, orderId, req.user.id, `Meldung ${formatReportNumber(rep.number)} angehängt`);
      touchOrder(db, orderId);
    })();
    res.json({ order: getOrder(db, orderId) });
  });

  // Ablehnen mit Begründung
  r.post('/:id/reject', workshop, (req, res) => {
    const rep = loadNew(id(req.params.id, 'Meldung'));
    const reason = text(req.body?.reason, 'Begründung', { required: true, min: 3, max: 1000 });
    markDecided(rep.id, `status = 'abgelehnt', reject_reason = ?, decided_by = ?`, [reason, req.user.id]);
    res.json({ report: getReport(db, rep.id) });
  });

  return r;
}
