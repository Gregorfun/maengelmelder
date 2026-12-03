// Dispo-Ebene (übernommen aus der Werkstatt-Plattform): Die Werkstatt übergibt einen Mängelbericht
// mit geschätzter Reparaturdauer, die Dispo schlägt Termine vor, die Werkstatt bestätigt oder lehnt ab.
// Ein bestätigter Termin wird zum voraussichtlichen Reparaturtermin der zugehörigen Aufträge –
// den sehen die Fahrer beim Scan des Fahrzeugs.
import path from 'node:path';
import { Router } from 'express';
import { can, requirePerm } from '../auth.js';
import { HttpError, id, isoDate, notFound, number, oneOf, text } from '../http.js';
import { addOrderEvent, berlinDate, getVehicle, listOrders, listReports, nowIso, touchOrder } from '../services.js';
import { HEADER_FIELDS, buildDispoPdf } from '../dispo-pdf.js';
import { appLink } from '../telegram.js';
import { notify } from '../notify.js';
import { AREAS, labelOf } from '../../public/js/constants.js';

const PDF_IMAGE = /^image\/(jpeg|png)$/i;
const fmtYmd = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '');
const fmtNum = (n) => String(n).replace('.', ',');

function safeList(json) {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function durationLabel(days, hours) {
  const parts = [];
  if (days) parts.push(`${fmtNum(days)} ${days === 1 ? 'Tag' : 'Tage'}`);
  if (hours) parts.push(`${fmtNum(hours)} Std.`);
  return parts.join(' + ') || '–';
}

export function periodLabel(a) {
  let s = fmtYmd(a.start_date);
  if (a.end_date !== a.start_date) s += ` – ${fmtYmd(a.end_date)}`;
  if (a.start_time && a.end_time) s += `, ${a.start_time}–${a.end_time} Uhr`;
  else if (a.start_time) s += `, ab ${a.start_time} Uhr`;
  else if (a.end_time) s += `, bis ${a.end_time} Uhr`;
  return s;
}

const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export default function dispoRoutes({ db, config, logger }) {
  const r = Router();
  const anyDispo = requirePerm('dispo_sehen');
  const workshop = requirePerm('dispo_werkstatt');
  const dispoOnly = requirePerm('dispo_termine');

  /* ------------------------------------------------------------ Hilfen */

  function loadVehicle(vehicleId) {
    const v = getVehicle(db, vehicleId);
    if (!v) throw notFound('Fahrzeug');
    return v;
  }

  const openReports = (vehicleId) => listReports(db, {
    where: `r.vehicle_id = ? AND r.status IN ('neu','auftrag')`, params: [vehicleId], order: 'r.created_at ASC',
  });

  function headerField(b) {
    const h = {};
    for (const key of Object.keys(HEADER_FIELDS)) h[key] = text(b?.[key], key, { max: 200 });
    return h;
  }

  /** Nur Fotos (JPEG/PNG) der übergebenen Meldungen dürfen in den Bericht. */
  function photosFor(reportIds, attachmentIds) {
    if (!reportIds.length || !attachmentIds.length) return [];
    const rows = db.prepare(`
      SELECT a.id, a.file_name, a.mime, r.number, r.created_at FROM attachments a JOIN reports r ON r.id = a.report_id
      WHERE a.report_id IN (${reportIds.map(() => '?').join(',')}) AND a.id IN (${attachmentIds.map(() => '?').join(',')})`)
      .all(...reportIds, ...attachmentIds);
    return rows.filter((a) => PDF_IMAGE.test(a.mime)).map((a) => ({
      id: a.id,
      caption: `Foto zu Meldung M-${a.number} vom ${fmtYmd(berlinDate(new Date(a.created_at)))}`,
      file: path.join(config.uploadDir, path.basename(a.file_name)),
      mime: a.mime,
    }));
  }

  function attachmentList(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((x) => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x)))].slice(0, 30);
  }

  function requestRow(requestId) {
    const row = db.prepare('SELECT * FROM dispo_requests WHERE id = ?').get(requestId);
    if (!row) throw notFound('Mängelbericht');
    return row;
  }

  function appointmentsOf(requestId) {
    return db.prepare(`
      SELECT a.*, c.display_name AS created_by_name, d.display_name AS decided_by_name
      FROM appointments a JOIN users c ON c.id = a.created_by LEFT JOIN users d ON d.id = a.decided_by
      WHERE a.request_id = ? ORDER BY a.start_date, a.id`).all(requestId)
      .map((a) => ({ ...a, period: periodLabel(a) }));
  }

  function requestJson(row, { full = false } = {}) {
    const appts = appointmentsOf(row.id);
    const confirmed = appts.find((a) => a.status === 'bestaetigt') || null;
    const out = {
      id: row.id,
      vehicle: getVehicle(db, row.vehicle_id),
      header: JSON.parse(row.header_json),
      created_at: row.created_at,
      created_by: db.prepare('SELECT display_name FROM users WHERE id = ?').pluck().get(row.created_by),
      duration_days: row.duration_days,
      duration_hours: row.duration_hours,
      duration: durationLabel(row.duration_days, row.duration_hours),
      note: row.note,
      status: row.status,
      confirmed,
      pending: appts.filter((a) => a.status === 'vorschlag').length,
      appointments: appts,
    };
    if (full) {
      out.body = row.body;
      const reportIds = JSON.parse(row.report_ids);
      out.reports = reportIds.length
        ? listReports(db, { where: `r.id IN (${reportIds.map(() => '?').join(',')})`, params: reportIds, order: 'r.created_at' })
          .map((rep) => ({ id: rep.id, number: rep.number, status: rep.status, progress: rep.progress, order: rep.order, description: rep.description }))
        : [];
      out.photo_count = JSON.parse(row.attachment_ids).length;
    }
    return out;
  }

  const send = (msg) => {
    try {
      notify(db, config, msg, { logger });
    } catch (e) {
      logger.error?.(`Benachrichtigung: ${e.message}`);
    }
  };
  const vehicleLabel = (v) => [v.number, v.name].filter(Boolean).join(' ');

  /** Thema (betroffene Bereiche), Aufträge und Zusammenfassung für den Kalender. */
  function calendarDetails(a) {
    const reportIds = JSON.parse(a.report_ids || '[]');
    const reports = reportIds.length
      ? db.prepare(`SELECT r.number, (SELECT json_group_array(area) FROM report_areas ra WHERE ra.report_id = r.id) AS areas, r.readiness, o.number AS order_number, o.status AS order_status
          FROM reports r LEFT JOIN orders o ON o.id = r.order_id
          WHERE r.id IN (${reportIds.map(() => '?').join(',')}) ORDER BY r.created_at`).all(...reportIds)
      : [];
    const order = AREAS.map((x) => x.key);
    const areas = [...new Set(reports.flatMap((r) => safeList(r.areas)))].sort((x, y) => order.indexOf(x) - order.indexOf(y));
    const firstLine = (a.request_body || '').split('\n').map((l) => l.replace(/^\s*\d+\.\s*/, '').trim()).find(Boolean) || '';
    const topic = areas.length ? areas.map((k) => labelOf(AREAS, k)).join(', ') : firstLine.slice(0, 80);
    return {
      topic,
      orders: [...new Set(reports.map((r) => r.order_number).filter(Boolean))],
      report_numbers: reports.map((r) => `M-${r.number}`),
      readiness: reports.some((r) => r.readiness === 'nicht') ? 'nicht' : reports.some((r) => r.readiness === 'eingeschraenkt') ? 'eingeschraenkt' : null,
      duration: durationLabel(a.duration_days, a.duration_hours),
      summary: (a.request_body || '').slice(0, 1500),
      request_note: a.request_note || '',
    };
  }

  /* ------------------------------------------------------------ Bericht erstellen (Werkstatt) */

  // Formular vorausgefüllt aus allen offenen Meldungen des Fahrzeugs
  r.get('/form/:vehicleId', workshop, (req, res) => {
    const v = loadVehicle(id(req.params.vehicleId, 'Fahrzeug'));
    const reports = openReports(v.id);
    const names = [...new Set(reports.map((x) => x.reporter.name).filter(Boolean))];
    const km = reports.reduce((m, x) => (x.odometer_km != null && x.odometer_km > m ? x.odometer_km : m), 0);
    const header = {
      datum: fmtYmd(berlinDate()),
      name: names.join(', '),
      typ: v.name,
      kennzeichen: v.plate,
      id_nr: v.number,
      km_stand: km ? km.toLocaleString('de-DE') : '',
    };
    const body = reports.map((x, i) => `${i + 1}. ${fmtYmd(berlinDate(new Date(x.created_at)))} – ${x.areas.map((a) => labelOf(AREAS, a)).join(', ')}: ${x.description.replace(/\s+/g, ' ').trim()}`).join('\n');
    const photos = reports.flatMap((x) => x.files.filter((f) => PDF_IMAGE.test(f.mime)).map((f) => ({ id: f.id, report: x.number, name: f.name })));
    const active = db.prepare(`SELECT id, status FROM dispo_requests WHERE vehicle_id = ? AND status IN ('offen','terminiert') ORDER BY id DESC`).all(v.id);
    // Geschätzte Dauer der offenen Aufträge des Fahrzeugs als Vorschlag
    const dur = db.prepare(`SELECT SUM(duration_days) AS days, SUM(duration_hours) AS hours FROM orders WHERE vehicle_id = ? AND status <> 'erledigt'`).get(v.id);
    res.json({
      duration_days: dur.days ?? null,
      duration_hours: dur.hours ?? null,
      vehicle: v,
      header,
      body,
      reports: reports.map((x) => ({ id: x.id, number: x.number, status: x.status, order: x.order })),
      photos,
      active_requests: active,
      dispo_email: config.dispoEmail,
    });
  });

  // Nur PDF erzeugen (nichts wird gespeichert)
  r.post('/pdf', workshop, async (req, res) => {
    const b = req.body ?? {};
    const v = loadVehicle(number(b.vehicle_id, 'Fahrzeug', { required: true, integer: true, min: 1 }));
    const reportIds = openReports(v.id).map((x) => x.id);
    const pdf = await buildDispoPdf({
      header: headerField(b.header),
      body: text(b.body, 'Mängel', { max: 20000 }),
      photos: photosFor(reportIds, attachmentList(b.attachment_ids)),
      title: `Mängelbericht ${v.number}`,
    });
    sendPdfBytes(res, pdf, `Maengelbericht_${v.number}_${berlinDate()}.pdf`, 'attachment');
  });

  // An die Dispo übergeben
  r.post('/', workshop, (req, res) => {
    const b = req.body ?? {};
    const v = loadVehicle(number(b.vehicle_id, 'Fahrzeug', { required: true, integer: true, min: 1 }));
    const body = text(b.body, 'Mängelliste', { required: true, max: 20000 });
    const days = number(b.duration_days, 'Dauer in Tagen', { min: 0.1, max: 365 });
    const hours = number(b.duration_hours, 'Dauer in Stunden', { min: 0.1, max: 999 });
    if (days == null && hours == null) throw new HttpError(400, 'Bitte die geschätzte Reparaturdauer angeben (Tage, bei Bedarf Stunden).');
    const reportIds = openReports(v.id).map((x) => x.id);
    const photoIds = photosFor(reportIds, attachmentList(b.attachment_ids)).map((p) => p.id);
    const now = nowIso();
    const info = db.prepare(`
      INSERT INTO dispo_requests (vehicle_id, created_by, created_at, header_json, body, report_ids, attachment_ids,
                                  duration_days, duration_hours, note, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'offen', ?)`).run(
      v.id, req.user.id, now, JSON.stringify(headerField(b.header)), body, JSON.stringify(reportIds), JSON.stringify(photoIds),
      days, hours, text(b.note, 'Hinweis', { max: 2000 }), now,
    );
    const requestId = info.lastInsertRowid;
    send({
      kind: 'dispo',
      roles: ['dispo'],
      exclude: req.user.id,
      title: `Neuer Mängelbericht: ${vehicleLabel(v)} (${durationLabel(days, hours)})`,
      body: body.slice(0, 1500),
      route: `dispo/${requestId}`,
      telegram: [
      `Neuer Mängelbericht: ${vehicleLabel(v)}`,
      `Geschätzte Reparaturdauer: ${durationLabel(days, hours)}`,
      '',
      body.slice(0, 1500),
      '',
      appLink(config, `dispo/${requestId}`),
      ].join('\n'),
    });
    res.status(201).json({ request: requestJson(requestRow(requestId), { full: true }) });
  });

  /* ------------------------------------------------------------ Liste, Detail, PDF */

  r.get('/', anyDispo, (req, res) => {
    const done = req.query.status === 'abgeschlossen';
    const rows = db.prepare(`SELECT * FROM dispo_requests WHERE status IN (${done ? `'erledigt','zurueckgezogen'` : `'offen','terminiert'`})
      ORDER BY created_at DESC LIMIT 300`).all();
    res.json({ requests: rows.map((row) => requestJson(row)) });
  });

  // Zahlen für das Menü: Dispo = Berichte ohne offenen/bestätigten Termin, Werkstatt = Vorschläge ohne Entscheidung
  r.get('/counts', anyDispo, (req, res) => {
    const waitingForDispo = db.prepare(`
      SELECT COUNT(*) FROM dispo_requests d WHERE d.status = 'offen'
        AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.request_id = d.id AND a.status IN ('vorschlag','bestaetigt'))`).pluck().get();
    const waitingForWorkshop = db.prepare(`
      SELECT COUNT(*) FROM appointments a JOIN dispo_requests d ON d.id = a.request_id
      WHERE a.status = 'vorschlag' AND d.status IN ('offen','terminiert')`).pluck().get();
    res.json({ dispo: waitingForDispo, werkstatt: waitingForWorkshop });
  });

  r.get('/calendar', anyDispo, (req, res) => {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : berlinDate().slice(0, 7);
    const from = text(req.query.from, 'Von', { max: 10 }) || `${month}-01`;
    const to = text(req.query.to, 'Bis', { max: 10 }) || addDays(`${month}-28`, 10);
    isoDate(from, 'Von');
    isoDate(to, 'Bis');
    const rows = db.prepare(`
      SELECT a.*, d.id AS request_id, d.status AS request_status, d.body AS request_body, d.report_ids, d.duration_days,
             d.duration_hours, d.note AS request_note, v.id AS vehicle_id, v.number AS vehicle_number, v.name AS vehicle_name,
             v.plate AS vehicle_plate
      FROM appointments a JOIN dispo_requests d ON d.id = a.request_id JOIN vehicles v ON v.id = d.vehicle_id
      WHERE a.status <> 'abgelehnt' AND d.status <> 'zurueckgezogen' AND a.start_date <= ? AND a.end_date >= ?
      ORDER BY a.start_date, a.id`).all(to, from);
    const details = new Map();
    const appointments = rows.map((a) => {
      if (!details.has(a.request_id)) details.set(a.request_id, calendarDetails(a));
      const { request_body: _b, report_ids: _r, request_note: _n, ...rest } = a;
      return { ...rest, period: periodLabel(a), ...details.get(a.request_id) };
    });
    // Werkstatt-Termine: Aufträge mit voraussichtlichem Reparaturtermin. Steht der Termin schon als
    // bestätigter Dispo-Termin im Kalender, erscheint der Auftrag nicht doppelt.
    const shown = new Set(appointments.filter((a) => a.status === 'bestaetigt').flatMap((a) => a.orders.map((n) => `${n}|${a.start_date}`)));
    // Mehrtägige Aufträge (geschätzte Dauer in Tagen) reichen vom Termin über die ganze Dauer.
    const orders = listOrders(db, {
      where: `o.status <> 'erledigt' AND o.planned_date BETWEEN ? AND ?`, params: [addDays(from, -366), to], order: 'o.planned_date, o.id',
    }).map((o) => ({ ...o, end_date: addDays(o.planned_date, Math.max(1, Math.ceil(o.duration_days || 0)) - 1) }))
      .filter((o) => o.end_date >= from && !shown.has(`${o.number}|${o.planned_date}`)).map((o) => ({
      id: o.id, number: o.number, status: o.status, planned_date: o.planned_date, end_date: o.end_date,
      duration: durationLabel(o.duration_days, o.duration_hours),
      vehicle_id: o.vehicle.id, vehicle_number: o.vehicle.number, vehicle_name: o.vehicle.name, vehicle_plate: o.vehicle.plate,
      mechanic: o.mechanic?.name || null, readiness: o.readiness, report_count: o.report_count,
      topic: o.areas.map((k) => labelOf(AREAS, k)).join(', '),
    }));
    res.json({ month, from, to, appointments, orders, can_open_orders: can(req.user, 'werkstatt_sehen') });
  });

  r.get('/:id', anyDispo, (req, res) => {
    res.json({ request: requestJson(requestRow(id(req.params.id, 'Mängelbericht')), { full: true }) });
  });

  r.get('/:id/pdf', anyDispo, async (req, res) => {
    const row = requestRow(id(req.params.id, 'Mängelbericht'));
    const v = getVehicle(db, row.vehicle_id);
    const pdf = await buildDispoPdf({
      header: JSON.parse(row.header_json),
      body: row.body,
      photos: photosFor(JSON.parse(row.report_ids), JSON.parse(row.attachment_ids)),
      title: `Mängelbericht ${v.number}`,
    });
    sendPdfBytes(res, pdf, `Maengelbericht_${v.number}_${row.id}.pdf`, 'inline');
  });

  // Werkstatt: als erledigt markieren, zurückziehen oder wieder öffnen
  r.post('/:id/status', workshop, (req, res) => {
    const row = requestRow(id(req.params.id, 'Mängelbericht'));
    let status = oneOf(req.body?.status, 'Status', ['offen', 'erledigt', 'zurueckgezogen']);
    if (status === 'offen' && db.prepare(`SELECT 1 FROM appointments WHERE request_id = ? AND status = 'bestaetigt'`).get(row.id)) status = 'terminiert';
    db.prepare('UPDATE dispo_requests SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), row.id);
    res.json({ request: requestJson(requestRow(row.id), { full: true }) });
  });

  /* ------------------------------------------------------------ Termine */

  const timeField = (value, label) => {
    const s = text(value, label, { max: 5 });
    if (!s) return null;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new HttpError(400, `${label}: Uhrzeit als HH:MM angeben.`);
    return s;
  };

  // Dispo schlägt einen Termin vor
  r.post('/:id/appointments', dispoOnly, (req, res) => {
    const row = requestRow(id(req.params.id, 'Mängelbericht'));
    if (!['offen', 'terminiert'].includes(row.status)) throw new HttpError(409, 'Dieser Mängelbericht ist abgeschlossen.');
    const b = req.body ?? {};
    const start = isoDate(b.start_date, 'Beginn', { required: true });
    const days = row.duration_days ? Math.max(1, Math.ceil(row.duration_days)) : 1;
    const end = isoDate(b.end_date, 'Ende') || addDays(start, days - 1);
    if (end < start) throw new HttpError(400, 'Das Ende liegt vor dem Beginn.');
    if ((Date.parse(end) - Date.parse(start)) / 86_400_000 > 365) throw new HttpError(400, 'Der Zeitraum ist zu lang.');
    const startTime = timeField(b.start_time, 'Von');
    const endTime = timeField(b.end_time, 'Bis');
    if (start === end && startTime && endTime && endTime <= startTime) throw new HttpError(400, 'Die Uhrzeit „bis“ liegt nicht nach „von“.');
    const note = text(b.note, 'Hinweis', { max: 500 });
    const info = db.prepare(`
      INSERT INTO appointments (request_id, start_date, end_date, start_time, end_time, note, status, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'vorschlag', ?, ?)`).run(row.id, start, end, startTime, endTime, note, req.user.id, nowIso());
    const a = db.prepare('SELECT * FROM appointments WHERE id = ?').get(info.lastInsertRowid);
    const v = getVehicle(db, row.vehicle_id);
    send({
      kind: 'termin',
      roles: ['werkstatt', 'admin'],
      userIds: [row.created_by],
      exclude: req.user.id,
      title: `Terminvorschlag der Dispo: ${vehicleLabel(v)} – ${periodLabel(a)}`,
      body: `${note ? `${note}\n` : ''}Bitte bestätigen oder ablehnen.`,
      route: `dispo/${row.id}`,
      telegram: [
        `Terminvorschlag der Dispo: ${vehicleLabel(v)}`,
        `${periodLabel(a)}${note ? ` – ${note}` : ''}`,
        `Bitte bestätigen oder ablehnen: ${appLink(config, `dispo/${row.id}`)}`,
      ].join('\n'),
    });
    res.status(201).json({ request: requestJson(requestRow(row.id), { full: true }) });
  });

  // Werkstatt bestätigt/lehnt ab, Dispo zieht einen offenen Vorschlag zurück
  r.post('/appointments/:aid', anyDispo, (req, res) => {
    const a = db.prepare('SELECT * FROM appointments WHERE id = ?').get(id(req.params.aid, 'Termin'));
    if (!a) throw notFound('Termin');
    const row = requestRow(a.request_id);
    const action = oneOf(req.body?.action, 'Aktion', ['bestaetigen', 'ablehnen', 'zurueckziehen']);
    const isWorkshop = can(req.user, 'dispo_werkstatt');
    const v = getVehicle(db, row.vehicle_id);
    const now = nowIso();

    if (action === 'zurueckziehen') {
      if (!can(req.user, 'dispo_termine') || a.status !== 'vorschlag') throw new HttpError(403, 'Nur offene Vorschläge kann die Dispo zurückziehen.');
      db.prepare('DELETE FROM appointments WHERE id = ?').run(a.id);
      return res.json({ request: requestJson(requestRow(row.id), { full: true }) });
    }
    if (!isWorkshop) throw new HttpError(403, 'Termine bestätigt oder lehnt die Werkstatt ab.');
    if (a.status !== 'vorschlag' && !(action === 'ablehnen' && a.status === 'bestaetigt')) {
      throw new HttpError(409, 'Über diesen Termin wurde bereits entschieden.');
    }

    let ordersUpdated = 0;
    db.transaction(() => {
      if (action === 'bestaetigen') {
        db.prepare(`UPDATE appointments SET status = 'abgelehnt', decided_by = ?, decided_at = ?
          WHERE request_id = ? AND id <> ? AND status <> 'abgelehnt'`).run(req.user.id, now, row.id, a.id);
        db.prepare(`UPDATE appointments SET status = 'bestaetigt', decided_by = ?, decided_at = ? WHERE id = ?`).run(req.user.id, now, a.id);
        if (row.status === 'offen') db.prepare(`UPDATE dispo_requests SET status = 'terminiert', updated_at = ? WHERE id = ?`).run(now, row.id);
        // Bestätigter Termin = voraussichtlicher Reparaturtermin der offenen Aufträge zu diesen Meldungen
        const reportIds = JSON.parse(row.report_ids);
        const orderIds = reportIds.length
          ? db.prepare(`SELECT DISTINCT o.id FROM orders o JOIN reports r ON r.order_id = o.id
              WHERE r.id IN (${reportIds.map(() => '?').join(',')}) AND o.status <> 'erledigt'`).pluck().all(...reportIds)
          : [];
        for (const orderId of orderIds) {
          db.prepare('UPDATE orders SET planned_date = ? WHERE id = ?').run(a.start_date, orderId);
          addOrderEvent(db, orderId, req.user.id, `Voraussichtlicher Termin: ${fmtYmd(a.start_date)} (Dispo-Termin bestätigt)`);
          touchOrder(db, orderId);
        }
        ordersUpdated = orderIds.length;
      } else {
        db.prepare(`UPDATE appointments SET status = 'abgelehnt', decided_by = ?, decided_at = ? WHERE id = ?`).run(req.user.id, now, a.id);
        const stillConfirmed = db.prepare(`SELECT 1 FROM appointments WHERE request_id = ? AND status = 'bestaetigt'`).get(row.id);
        if (row.status === 'terminiert' && !stillConfirmed) {
          db.prepare(`UPDATE dispo_requests SET status = 'offen', updated_at = ? WHERE id = ?`).run(now, row.id);
        }
      }
    })();
    const verdict = action === 'bestaetigen' ? 'bestätigt' : 'abgelehnt';
    send({
      kind: 'termin',
      roles: ['dispo'],
      userIds: [a.created_by],
      exclude: req.user.id,
      title: `Termin ${verdict}: ${vehicleLabel(v)} – ${periodLabel(a)}`,
      body: `${verdict === 'bestätigt' ? 'Bestätigt' : 'Abgelehnt'} von ${req.user.display_name}`,
      route: `dispo/${row.id}`,
      telegram: [`Termin ${verdict}: ${vehicleLabel(v)}`, periodLabel(a), appLink(config, `dispo/${row.id}`)].join('\n'),
    });
    res.json({ request: requestJson(requestRow(row.id), { full: true }), orders_updated: ordersUpdated });
  });

  return r;
}

function sendPdfBytes(res, bytes, filename, disposition) {
  res.removeHeader('Content-Security-Policy');
  res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.type('application/pdf').send(Buffer.from(bytes));
}
