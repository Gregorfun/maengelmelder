import { Router } from 'express';
import { can, requirePerm } from '../auth.js';
import { HttpError, id, notFound, number, oneOf, text, durationFields } from '../http.js';
import { durationLabel } from './dispo.js';
import {
  addOrderEvent, confirmedDispoDate, createReport, formatReportNumber, getMechanic, getOrder, getReport, inboxReports, listOrders,
  listReports, nextOrderNumber, nowIso, touchOrder,
} from '../services.js';
import { createUpload, removeFiles } from '../uploads.js';
import { appLink } from '../telegram.js';
import { notify, orderRouteFor } from '../notify.js';
import { analyzeReport, getAnalysis } from '../analysis.js';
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

/**
 * Begrenzung für Meldungen ohne Anmeldung: je IP höchstens 20 in 15 Minuten und 60 am Tag, insgesamt 200 je Stunde
 * (großzügig, weil sich alle Handys im Firmen-WLAN eine Adresse teilen).
 * Schützt die Werkstatt vor versehentlichem Mehrfachsenden und vor Missbrauch der offenen Meldeseite.
 */
export function guestLimiter({ perIpShort = 20, perIpDay = 60, total = 200 } = {}) {
  const hits = new Map();
  const windows = [['s', 15 * 60_000, perIpShort], ['d', 24 * 3_600_000, perIpDay]];
  let all = [];
  const recent = (key, ms, now) => (hits.get(key) || []).filter((t) => now - t < ms);
  return {
    check(ip) {
      const now = Date.now();
      all = all.filter((t) => now - t < 3_600_000);
      if (all.length >= total) throw new HttpError(429, 'Gerade gehen sehr viele Meldungen ein. Bitte in einigen Minuten erneut versuchen oder die Werkstatt anrufen.');
      for (const [k, ms, max] of windows) {
        if (recent(`${k}:${ip}`, ms, now).length >= max) {
          throw new HttpError(429, 'Von diesem Gerät wurden gerade sehr viele Meldungen gesendet. Bitte später erneut versuchen oder die Werkstatt anrufen.');
        }
      }
    },
    hit(ip) {
      const now = Date.now();
      all.push(now);
      for (const [k, ms] of windows) hits.set(`${k}:${ip}`, [...recent(`${k}:${ip}`, ms, now), now]);
      if (hits.size > 10_000) hits.clear();
    },
  };
}

export default function reportRoutes({ db, config, logger, aiClient }) {
  const r = Router();
  const upload = createUpload(config);
  const workshop = requirePerm('werkstatt_sehen');
  const requireMeister = requirePerm('zuordnen');

  const vehicleText = (v) => [v.number, v.name].filter(Boolean).join(' ');
  const orderRoute = (orderId) => `werkstatt/board/auftrag/${orderId}`;
  const send = (msg) => {
    try {
      notify(db, config, msg, { logger });
    } catch (e) {
      logger.error?.(`Benachrichtigung: ${e.message}`);
    }
  };

  // Posteingang + Telegram an die Werkstatt – Telegram ohne Namen des Meldenden und ohne die Fotos selbst
  function notifyNewReport(rep, userId) {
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
    send({
      kind: 'meldung',
      meister: true,
      roles: ['admin'],
      exclude: userId,
      title: `Neue Meldung ${rep.number} – ${vehicleText(v)}`,
      body: `${labelOf(READINESS, rep.readiness)} · ${rep.areas.map((a) => labelOf(AREAS, a)).join(', ')}\n${rep.description}`,
      route: 'werkstatt/eingang',
      telegram: lines.join('\n'),
    });
  }

  /** Formularfelder einer Meldung prüfen (gemeinsam für angemeldete und QR-Meldungen). */
  function reportData(b, { allowNotReady }) {
    const vehicleId = number(b.vehicle_id, 'Fahrzeug', { required: true, integer: true, min: 1 });
    if (b.readiness === 'nicht' && !allowNotReady) {
      throw new HttpError(403, '„Nicht einsatzbereit“ kann nur die Werkstatt setzen. Bei Gefahr bitte sofort die Werkstatt anrufen.');
    }
    const vehicle = db.prepare('SELECT id, active FROM vehicles WHERE id = ?').get(vehicleId);
    if (!vehicle || !vehicle.active) throw new HttpError(400, 'Fahrzeug unbekannt oder nicht aktiv.');
    const lat = number(b.latitude, 'Breitengrad', { min: -90, max: 90 });
    const lng = number(b.longitude, 'Längengrad', { min: -180, max: 180 });
    return {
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
  }

  // Neue Meldung (Multipart mit Dateien „files“ oder JSON ohne Dateien)
  r.post('/', requirePerm('melden'), upload.array('files', MAX_FILES), (req, res) => {
    const files = req.files || [];
    try {
      const data = reportData(req.body ?? {}, { allowNotReady: can(req.user, 'melden_nicht_einsatzbereit') });
      const reportId = createReport(db, req.user.id, data, files);
      const report = getReport(db, reportId);
      res.status(201).json({ report });
      notifyNewReport(report, req.user.id);
    } catch (err) {
      removeFiles(files);
      throw err;
    }
  });

  /* ---------- Melden ohne Anmeldung (QR-Code am Fahrzeug): Name Pflicht, Telefon freiwillig */
  const guestLimit = guestLimiter();

  // Fahrzeug zum QR-Code / zur eingegebenen Nummer bzw. zum Kennzeichen – nur aktive, nur Stammdaten
  r.get('/public/vehicle', (req, res) => {
    const raw = text(req.query.nr ?? req.query.kennzeichen, 'Fahrzeugnummer oder Kennzeichen', { required: true, max: 200 });
    let nr = raw.split('|')[0].trim();
    try {
      nr = new URL(raw).searchParams.get('v') || nr;
    } catch { /* keine URL */ }
    const cols = 'SELECT id, number, name, plate, type FROM vehicles WHERE active = 1';
    const plateKey = nr.toUpperCase().replace(/[\s-]+/g, '');
    const v = (req.query.kennzeichen === undefined ? db.prepare(`${cols} AND number = ?`).get(nr) : null)
      || (plateKey ? db.prepare(`${cols} AND REPLACE(REPLACE(UPPER(plate), ' ', ''), '-', '') = ? AND plate <> '' ORDER BY id LIMIT 1`).get(plateKey) : null);
    if (!v) throw new HttpError(404, `Fahrzeug „${nr}“ ist nicht bekannt oder nicht aktiv.`);
    res.json({ vehicle: { ...v, active: true } });
  });

  r.post('/public', (req, res, next) => {
    guestLimit.check(req.ip);
    next();
  }, upload.array('files', MAX_FILES), (req, res) => {
    const files = req.files || [];
    try {
      const b = req.body ?? {};
      if (b.website) throw new HttpError(400, 'Meldung abgelehnt.'); // Falle für Bots (unsichtbares Feld)
      const name = text(b.reporter_name, 'Ihr Name', { required: true, min: 2, max: 80 });
      if (!/\p{L}{2,}/u.test(name)) throw new HttpError(400, 'Bitte Ihren Vor- und Nachnamen angeben.');
      const phone = text(b.reporter_phone, 'Telefon', { max: 40 });
      if (phone && !/^\+?[\d\s/()-]{5,}$/.test(phone)) throw new HttpError(400, 'Telefon: bitte nur Ziffern, Leerzeichen, +, /, - angeben.');
      const data = reportData(b, { allowNotReady: false });
      const guest = db.prepare(`SELECT id FROM users WHERE username = 'qr-meldung'`).get();
      if (!guest) throw new HttpError(500, 'Systemkonto für Meldungen ohne Anmeldung fehlt.');
      const reportId = createReport(db, guest.id, { ...data, guest_name: name, guest_phone: phone }, files);
      guestLimit.hit(req.ip);
      const report = getReport(db, reportId);
      res.status(201).json({ report: { number: report.number, vehicle: report.vehicle, created_at: report.created_at } });
      notifyNewReport(report, null);
    } catch (err) {
      removeFiles(files);
      throw err;
    }
  });

  r.get('/mine', requirePerm('melden'), (req, res) => {
    res.json({ reports: listReports(db, { where: 'r.reporter_id = ?', params: [req.user.id], limit: 100 }) });
  });

  // Eingang: neue Meldungen, dringendste zuerst; je Meldung die offenen Aufträge desselben Fahrzeugs
  r.get('/inbox', workshop, (req, res) => {
    const reports = inboxReports(db);
    const open = listOrders(db, { where: `o.status <> 'erledigt'`, order: 'o.created_at DESC' });
    for (const rep of reports) {
      rep.open_orders = open
        .filter((o) => o.vehicle.id === rep.vehicle.id)
        .map((o) => ({ id: o.id, number: o.number, status: o.status, mechanic: o.mechanic?.name ?? null }));
      const a = db.prepare('SELECT created_at, ai_json IS NOT NULL AS ai FROM report_analyses WHERE report_id = ?').get(rep.id);
      rep.analysis = a ? { created_at: a.created_at, ai: Boolean(a.ai) } : null;
    }
    res.json({ reports, can_assign: can(req.user, 'zuordnen'), ai_enabled: config.aiEnabled });
  });

  r.get('/:id', requirePerm('melden', 'werkstatt_sehen'), (req, res) => {
    const report = getReport(db, id(req.params.id, 'Meldung'));
    if (!report || (!can(req.user, 'werkstatt_sehen') && report.reporter.id !== req.user.id)) throw notFound('Meldung');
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

  // Fehleranalyse (Werkstattmeister, auf Knopfdruck) – wird gespeichert und geht mit dem Auftrag an den Mechaniker
  r.post('/:id/analysis', requireMeister, async (req, res) => {
    const reportId = id(req.params.id, 'Meldung');
    if (!db.prepare('SELECT 1 FROM reports WHERE id = ?').get(reportId)) throw notFound('Meldung');
    const analysis = await analyzeReport(db, config, reportId, req.user.id, { aiClient, withAi: req.body?.ai !== false });
    res.json({ analysis });
  });

  r.get('/:id/analysis', requirePerm('auftraege_eigene', 'werkstatt_sehen'), (req, res) => {
    const reportId = id(req.params.id, 'Meldung');
    const rep = db.prepare(`SELECT r.id, o.mechanic_id FROM reports r LEFT JOIN orders o ON o.id = r.order_id WHERE r.id = ?`).get(reportId);
    if (!rep || (!can(req.user, 'werkstatt_sehen') && rep.mechanic_id !== req.user.id)) throw notFound('Meldung');
    res.json({ analysis: getAnalysis(db, reportId) });
  });

  // Auftrag aus Meldung erstellen und einem Mechaniker zuordnen (Werkstattmeister/Vertretung)
  r.post('/:id/order', requireMeister, (req, res) => {
    const rep = loadNew(id(req.params.id, 'Meldung'));
    const b = req.body ?? {};
    const mechanicId = b.mechanic_id ? getMechanic(db, number(b.mechanic_id, 'Mechaniker', { integer: true })).id : null;
    const duration = durationFields(b);
    const orderId = db.transaction(() => {
      const now = nowIso();
      const info = db.prepare(`
        INSERT INTO orders (number, vehicle_id, status, mechanic_id, created_by, created_at, updated_at)
        VALUES (?, ?, 'offen', ?, ?, ?, ?)`).run(nextOrderNumber(db), rep.vehicle_id, mechanicId, req.user.id, now, now);
      const newId = info.lastInsertRowid;
      markDecided(rep.id, `status = 'auftrag', order_id = ?, decided_by = ?`, [newId, req.user.id]);
      addOrderEvent(db, newId, req.user.id, `Auftrag aus Meldung ${formatReportNumber(rep.number)} angelegt`);
      if (duration.duration_days != null || duration.duration_hours != null) {
        db.prepare('UPDATE orders SET duration_days = ?, duration_hours = ? WHERE id = ?')
          .run(duration.duration_days ?? null, duration.duration_hours ?? null, newId);
        addOrderEvent(db, newId, req.user.id, `Geschätzte Dauer: ${durationLabel(duration.duration_days ?? null, duration.duration_hours ?? null)}`);
      }
      const planned = confirmedDispoDate(db, rep.id);
      if (planned) {
        db.prepare('UPDATE orders SET planned_date = ? WHERE id = ?').run(planned, newId);
        addOrderEvent(db, newId, req.user.id, `Voraussichtlicher Termin: ${planned.split('-').reverse().join('.')} (Dispo-Termin)`);
      }
      return newId;
    })();
    const order = getOrder(db, orderId);
    const v = db.prepare('SELECT number, name FROM vehicles WHERE id = ?').get(rep.vehicle_id);
    const summary = `Meldung ${formatReportNumber(rep.number)}: ${rep.description.replace(/\s+/g, ' ').trim()}`;
    send({
      kind: 'auftrag',
      meister: true,
      roles: ['admin'],
      exclude: [req.user.id, mechanicId],
      title: `Neuer Auftrag ${order.number} – ${vehicleText(v)}`,
      body: summary,
      route: orderRoute(orderId),
    });
    if (mechanicId && mechanicId !== req.user.id) {
      send({
        kind: 'zuweisung',
        userIds: [mechanicId],
        title: `Auftrag ${order.number} wurde dir zugewiesen – ${vehicleText(v)}`,
        body: `Von ${req.user.display_name}\n${summary}`,
        route: orderRouteFor(db, mechanicId, orderId),
        telegram: `Dir wurde Auftrag ${order.number} zugewiesen (${vehicleText(v)}).\n${summary}\n\n${appLink(config, orderRouteFor(db, mechanicId, orderId))}`,
      });
    }
    res.status(201).json({ order });
  });

  // An offenen Auftrag desselben Fahrzeugs anhängen
  r.post('/:id/attach', requireMeister, (req, res) => {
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
    if (order.mechanic_id && order.mechanic_id !== req.user.id) {
      send({
        kind: 'zuweisung',
        userIds: [order.mechanic_id],
        title: `Meldung ${formatReportNumber(rep.number)} an deinen Auftrag ${order.number} angehängt`,
        body: rep.description,
        route: orderRouteFor(db, order.mechanic_id, orderId),
      });
    }
    res.json({ order: getOrder(db, orderId) });
  });

  // Einsatzbereitschaft festlegen – „Nicht einsatzbereit“ setzt nur die Werkstatt
  r.patch('/:id/readiness', requireMeister, (req, res) => {
    const rep = db.prepare('SELECT * FROM reports WHERE id = ?').get(id(req.params.id, 'Meldung'));
    if (!rep) throw notFound('Meldung');
    if (!['neu', 'auftrag'].includes(rep.status)) throw new HttpError(409, 'Die Meldung ist bereits abgeschlossen.');
    const readiness = oneOf(req.body?.readiness, 'Einsatzbereitschaft', READINESS_KEYS);
    if (readiness !== rep.readiness) {
      db.transaction(() => {
        db.prepare('UPDATE reports SET readiness = ?, updated_at = ? WHERE id = ?').run(readiness, nowIso(), rep.id);
        if (rep.order_id) {
          addOrderEvent(db, rep.order_id, req.user.id,
            `Einsatzbereitschaft ${formatReportNumber(rep.number)}: ${labelOf(READINESS, rep.readiness)} → ${labelOf(READINESS, readiness)}`);
          touchOrder(db, rep.order_id);
        }
      })();
    }
    res.json({ report: getReport(db, rep.id) });
  });

  // Ablehnen mit Begründung
  r.post('/:id/reject', requireMeister, (req, res) => {
    const rep = loadNew(id(req.params.id, 'Meldung'));
    const reason = text(req.body?.reason, 'Begründung', { required: true, min: 3, max: 1000 });
    markDecided(rep.id, `status = 'abgelehnt', reject_reason = ?, decided_by = ?`, [reason, req.user.id]);
    send({
      kind: 'abgelehnt',
      userIds: [rep.reporter_id],
      exclude: req.user.id,
      title: `Deine Meldung ${formatReportNumber(rep.number)} wurde abgelehnt`,
      body: `Begründung: ${reason}`,
      route: 'meine',
      telegram: `Deine Mängelmeldung ${formatReportNumber(rep.number)} wurde abgelehnt.\nBegründung: ${reason}`,
    });
    res.json({ report: getReport(db, rep.id) });
  });

  return r;
}
