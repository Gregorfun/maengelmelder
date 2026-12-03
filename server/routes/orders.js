import { Router } from 'express';
import { can, requirePerm } from '../auth.js';
import { HttpError, durationFields, id, isoDate, notFound, number, oneOf, planDate, text } from '../http.js';
import {
  addOrderEvent, berlinDate, getMechanic, getOrder, getOrderDetail, getOrderRow, likePattern, listOrders, nowIso,
  touchOrder,
} from '../services.js';
import { ORDER_STATUS, labelOf } from '../../public/js/constants.js';
import { buildCase, suggestRepair } from '../ai.js';
import { notify, orderRouteFor } from '../notify.js';
import { checksForOrder, decorate, saveCheck } from '../help-extras.js';
import { cleanFindings, errorCardsForOrder, findingsForOrder, saveFindings, symptomForOrder } from '../repair-help.js';
import { appLink } from '../telegram.js';
import { durationLabel } from './dispo.js';

const DONE_DAYS = 30;
const fmtHours = (h) => String(h).replace('.', ',');

/**
 * Abgeschlossener Auftrag → Eintrag in der Reparaturhistorie des Fahrzeugs (wie in der
 * Werkstatt-Plattform): Mängel + Abschlussbericht, Teile, Arbeitsstunden, km/Bh aus den Meldungen.
 */
export function addHistoryEntry(db, orderId, userId, finalReport, now = nowIso()) {
  const o = db.prepare(`SELECT o.number, v.file_key FROM orders o JOIN vehicles v ON v.id = o.vehicle_id WHERE o.id = ?`).get(orderId);
  const reports = db.prepare('SELECT number, description, odometer_km, operating_hours FROM reports WHERE order_id = ? ORDER BY created_at').all(orderId);
  const materials = db.prepare('SELECT article_no, name, quantity, unit FROM materials WHERE order_id = ? ORDER BY id').all(orderId);
  const hours = db.prepare('SELECT COALESCE(SUM(hours), 0) FROM time_entries WHERE order_id = ?').pluck().get(orderId);
  const max = (key) => reports.reduce((m, r) => (r[key] != null && (m == null || r[key] > m) ? r[key] : m), null);
  const description = [
    `Auftrag ${o.number}`,
    ...reports.map((r) => `Mangel M-${r.number}: ${r.description.replace(/\s+/g, ' ').trim()}`),
    '',
    finalReport.trim(),
  ].join('\n');
  const parts = materials.map((m) => `${fmtHours(m.quantity)} ${m.unit} ${m.name}${m.article_no ? ` (${m.article_no})` : ''}`).join('; ');
  db.prepare(`
    INSERT INTO legacy_repairs (vehicle_number, date, description, parts, labor_hours, mileage_km, operating_hours, source,
                                order_id, created_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'auftrag', ?, ?, ?)
    ON CONFLICT(order_id) DO UPDATE SET description = excluded.description, parts = excluded.parts,
      labor_hours = excluded.labor_hours, updated_at = excluded.updated_at`)
    .run(o.file_key, berlinDate(new Date(now)), description, parts || null, hours || null, max('odometer_km'),
      max('operating_hours'), orderId, userId, now);
}

export default function orderRoutes({ db, config, aiClient, logger = console }) {
  const r = Router();
  // Werkstatt sieht alle Aufträge; Mechaniker nur die eigenen (zugewiesenen)
  r.use(requirePerm('auftraege_eigene', 'werkstatt_sehen'));
  const workshop = requirePerm('werkstatt_sehen');

  const send = (msg) => {
    try {
      notify(db, config, msg, { logger });
    } catch (e) {
      logger.error?.(`Benachrichtigung: ${e.message}`);
    }
  };
  const orderInfo = (orderId) => db.prepare(`
    SELECT o.number, v.number AS vehicle_number, v.name AS vehicle_name FROM orders o JOIN vehicles v ON v.id = o.vehicle_id
    WHERE o.id = ?`).get(orderId);

  // Sehen: Werkstatt alle, Mechaniker die eigenen; ändern: „alle Aufträge bearbeiten“ oder eigener Auftrag
  const maySee = (user, order) => can(user, 'werkstatt_sehen') || order.mechanic_id === user.id;
  const mayWork = (user, order) => can(user, 'werkstatt_bearbeiten') || (order.mechanic_id === user.id && can(user, 'auftraege_eigene'));

  function loadAny(req, orderId) {
    const order = getOrderRow(db, orderId);
    if (!order || !maySee(req.user, order)) throw notFound('Auftrag');
    return order;
  }

  function loadOpen(orderId, req) {
    const order = loadAny(req, orderId);
    if (!mayWork(req.user, order)) throw new HttpError(403, 'Diesen Auftrag dürfen Sie nur ansehen.', 'FORBIDDEN');
    if (order.status === 'erledigt') throw new HttpError(409, 'Der Auftrag ist abgeschlossen und kann nicht mehr geändert werden.');
    return order;
  }

  // Auftragsboard: alle offenen + in den letzten 30 Tagen erledigte
  // Liegt für das Fahrzeug schon ein aktiver Mängelbericht bei der Dispo? (Kennzeichnung im Board und im Auftrag)
  const activeDispo = (vehicleId) => db.prepare(`
    SELECT id, status, created_at FROM dispo_requests
    WHERE vehicle_id = ? AND status IN ('offen','terminiert') ORDER BY id DESC LIMIT 1`).get(vehicleId) ?? null;

  r.get('/board', workshop, (req, res) => {
    const cutoff = new Date(Date.now() - DONE_DAYS * 24 * 3600 * 1000).toISOString();
    const orders = listOrders(db, {
      where: `o.status <> 'erledigt' OR o.completed_at >= ?`,
      params: [cutoff],
      order: `CASE WHEN o.status = 'erledigt' THEN o.completed_at END DESC,
              (SELECT MIN(CASE r.readiness WHEN 'nicht' THEN 0 WHEN 'eingeschraenkt' THEN 1 ELSE 2 END)
                 FROM reports r WHERE r.order_id = o.id),
              o.created_at ASC`,
    });
    const columns = Object.fromEntries(ORDER_STATUS.map((s) => [s.key, []]));
    for (const o of orders) {
      if (o.status !== 'erledigt') o.dispo = activeDispo(o.vehicle.id);
      columns[o.status].push(o);
    }
    res.json({ columns, done_days: DONE_DAYS, can_dispo: can(req.user, 'dispo_werkstatt') });
  });

  // Archiv erledigter Aufträge mit Suche
  r.get('/archive', workshop, (req, res) => {
    const q = text(req.query.q, 'Suche', { max: 100 });
    const offset = number(req.query.offset, 'Offset', { integer: true, min: 0 }) ?? 0;
    const params = [];
    let where = `o.status = 'erledigt'`;
    if (q) {
      const p = likePattern(q);
      where += ` AND (o.number LIKE ? ESCAPE '\\' OR v.number LIKE ? ESCAPE '\\' OR v.name LIKE ? ESCAPE '\\'
                 OR v.plate LIKE ? ESCAPE '\\' OR o.final_report LIKE ? ESCAPE '\\' OR m.display_name LIKE ? ESCAPE '\\'
                 OR EXISTS (SELECT 1 FROM reports r WHERE r.order_id = o.id AND r.description LIKE ? ESCAPE '\\'))`;
      params.push(p, p, p, p, p, p, p);
    }
    const limit = 50;
    const orders = listOrders(db, { where, params, order: 'o.completed_at DESC', limit: limit + 1, offset });
    res.json({ orders: orders.slice(0, limit), has_more: orders.length > limit });
  });

  // Meine Aufträge (Mechaniker): offene + in den letzten 30 Tagen erledigte
  r.get('/mine', (req, res) => {
    const cutoff = new Date(Date.now() - DONE_DAYS * 24 * 3600 * 1000).toISOString();
    const orders = listOrders(db, {
      where: `o.mechanic_id = ? AND (o.status <> 'erledigt' OR o.completed_at >= ?)`,
      params: [req.user.id, cutoff],
      order: `CASE WHEN o.status = 'erledigt' THEN 1 ELSE 0 END, o.completed_at DESC,
              (SELECT MIN(CASE r.readiness WHEN 'nicht' THEN 0 WHEN 'eingeschraenkt' THEN 1 ELSE 2 END)
                 FROM reports r WHERE r.order_id = o.id), o.planned_date IS NULL, o.planned_date, o.created_at`,
    });
    res.json({ orders });
  });

  r.get('/:id', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    const row = loadAny(req, orderId);
    const order = getOrderDetail(db, orderId);
    order.can_assign = can(req.user, 'zuordnen');
    order.can_plan = can(req.user, 'werkstatt_bearbeiten');
    order.can_dispo = can(req.user, 'dispo_werkstatt');
    order.dispo = order.status === 'erledigt' ? null : activeDispo(order.vehicle.id);
    order.can_work = mayWork(req.user, row);
    // Reparaturhilfe zu den Fehlercodes in den Meldungen und beim Abschluss erfasste Erfahrung
    order.error_help = errorCardsForOrder(db, orderId);
    order.findings = findingsForOrder(db, orderId);
    // Hilfe nach Symptom, ähnliche Reparaturen, Ergebnisse der geführten Fehlersuche
    Object.assign(order, symptomForOrder(db, orderId));
    order.checks = checksForOrder(db, orderId);
    decorate(db, { cards: order.error_help, symptom: order.symptom }, { vehicleId: row.vehicle_id, userId: req.user.id });
    res.json({ order });
  });

  // Status, Mechaniker, Abschlussbericht (Entwurf) ändern
  r.patch('/:id', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    const order = loadOpen(orderId, req);
    const b = req.body ?? {};
    if (b.mechanic_id !== undefined && !can(req.user, 'zuordnen')) {
      throw new HttpError(403, 'Mechaniker zuordnen darf nur der Werkstattleiter.');
    }
    if (b.planned_date !== undefined && !can(req.user, 'werkstatt_bearbeiten')) {
      throw new HttpError(403, 'Den Termin legt die Werkstatt fest.');
    }
    const duration = durationFields(b);
    if (Object.keys(duration).length && !can(req.user, 'werkstatt_bearbeiten')) {
      throw new HttpError(403, 'Die Reparaturdauer schätzt die Werkstatt.');
    }
    let assigned = null;
    db.transaction(() => {
      if (b.status !== undefined && b.status !== order.status) {
        if (b.status === 'erledigt') throw new HttpError(400, 'Zum Abschließen bitte „Auftrag abschließen“ verwenden.');
        const status = oneOf(b.status, 'Status', ['offen', 'in_arbeit', 'wartet_teile']);
        db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, orderId);
        addOrderEvent(db, orderId, req.user.id, `Status: ${labelOf(ORDER_STATUS, order.status)} → ${labelOf(ORDER_STATUS, status)}`);
      }
      if (b.mechanic_id !== undefined) {
        const mechanicId = b.mechanic_id === null || b.mechanic_id === ''
          ? null
          : getMechanic(db, number(b.mechanic_id, 'Mechaniker', { integer: true })).id;
        if (mechanicId !== order.mechanic_id) {
          db.prepare('UPDATE orders SET mechanic_id = ? WHERE id = ?').run(mechanicId, orderId);
          const name = mechanicId ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(mechanicId).display_name : null;
          addOrderEvent(db, orderId, req.user.id, name ? `Mechaniker zugewiesen: ${name}` : 'Mechaniker-Zuweisung entfernt');
          assigned = mechanicId;
        }
      }
      if (b.planned_date !== undefined) {
        const planned = b.planned_date === null || b.planned_date === '' ? null : planDate(b.planned_date, 'Termin');
        if (planned !== order.planned_date) {
          db.prepare('UPDATE orders SET planned_date = ? WHERE id = ?').run(planned, orderId);
          const [y, m, d] = (planned || '').split('-');
          addOrderEvent(db, orderId, req.user.id, planned ? `Voraussichtlicher Termin: ${d}.${m}.${y}` : 'Termin entfernt');
        }
      }
      const days = duration.duration_days !== undefined ? duration.duration_days : order.duration_days;
      const hours = duration.duration_hours !== undefined ? duration.duration_hours : order.duration_hours;
      if (days !== order.duration_days || hours !== order.duration_hours) {
        db.prepare('UPDATE orders SET duration_days = ?, duration_hours = ? WHERE id = ?').run(days, hours, orderId);
        addOrderEvent(db, orderId, req.user.id, days == null && hours == null ? 'Geschätzte Dauer entfernt' : `Geschätzte Dauer: ${durationLabel(days, hours)}`);
      }
      if (b.final_report !== undefined) {
        db.prepare('UPDATE orders SET final_report = ? WHERE id = ?')
          .run(text(b.final_report, 'Abschlussbericht', { max: 10000 }), orderId);
      }
      touchOrder(db, orderId);
    })();
    if (assigned && assigned !== req.user.id) {
      const o = orderInfo(orderId);
      const route = orderRouteFor(db, assigned, orderId);
      const descr = db.prepare(`SELECT group_concat(description, ' | ') FROM reports WHERE order_id = ?`).pluck().get(orderId) || '';
      send({
        kind: 'zuweisung',
        userIds: [assigned],
        title: `Auftrag ${o.number} wurde dir zugewiesen – ${o.vehicle_number} ${o.vehicle_name}`,
        body: `Von ${req.user.display_name}\n${descr}`,
        route,
        telegram: `Dir wurde Auftrag ${o.number} zugewiesen (${o.vehicle_number} ${o.vehicle_name}).\n${descr.slice(0, 800)}\n\n${appLink(config, route)}`,
      });
    }
    res.json({ order: getOrder(db, orderId) });
  });

  // Ergebnis eines Prüfschritts (geführte Fehlersuche)
  r.post('/:id/checks', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    loadOpen(orderId, req);
    saveCheck(db, orderId, req.user.id, req.body ?? {}, nowIso());
    res.json({ checks: checksForOrder(db, orderId) });
  });

  // KI-Reparaturvorschlag (nur Vorschlag, wird nicht gespeichert)
  r.post('/:id/suggestion', async (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    loadAny(req, orderId);
    const c = buildCase(db, orderId);
    const suggestion = await suggestRepair(config, c.text, { client: aiClient });
    res.json({ suggestion, basis: { codes: c.codes, history_count: c.history_count } });
  });

  // Abschluss: alle verknüpften Meldungen werden „Behoben“
  r.post('/:id/complete', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    const order = loadOpen(orderId, req);
    const report = text(req.body?.final_report ?? order.final_report, 'Abschlussbericht', { required: true, min: 3, max: 10000 });
    const findings = req.body?.findings == null ? [] : cleanFindings(req.body.findings, errorCardsForOrder(db, orderId));
    db.transaction(() => {
      const now = nowIso();
      const info = db.prepare(`
        UPDATE orders SET status = 'erledigt', final_report = ?, completed_at = ?, completed_by = ?, updated_at = ?
        WHERE id = ? AND status <> 'erledigt'`).run(report, now, req.user.id, now, orderId);
      if (info.changes !== 1) throw new HttpError(409, 'Der Auftrag wurde bereits abgeschlossen.');
      const fixed = db.prepare(`
        UPDATE reports SET status = 'behoben', resolved_at = ?, updated_at = ?
        WHERE order_id = ? AND status = 'auftrag'`).run(now, now, orderId).changes;
      addOrderEvent(db, orderId, req.user.id, `Auftrag abgeschlossen – ${fixed} Meldung(en) behoben`);
      addHistoryEntry(db, orderId, req.user.id, report, now);
      if (findings.length) {
        saveFindings(db, orderId, req.user.id, findings, now);
        addOrderEvent(db, orderId, req.user.id, `Erfahrung zu Fehlercode ${findings.map((f) => f.code).join(', ')} erfasst`);
      }
    })();
    const o = orderInfo(orderId);
    const reporters = db.prepare('SELECT DISTINCT reporter_id FROM reports WHERE order_id = ?').pluck().all(orderId);
    send({
      kind: 'behoben',
      userIds: reporters,
      exclude: req.user.id,
      title: `Behoben: ${o.vehicle_number} ${o.vehicle_name}`,
      body: report,
      route: 'meine',
    });
    res.json({ order: getOrderDetail(db, orderId) });
  });

  // Arbeitszeiten
  r.post('/:id/time', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    loadOpen(orderId, req);
    const b = req.body ?? {};
    // Mechaniker buchen nur für sich selbst
    const mechanic = can(req.user, 'werkstatt_bearbeiten')
      ? getMechanic(db, number(b.mechanic_id, 'Mechaniker', { required: true, integer: true }))
      : { id: req.user.id, display_name: req.user.display_name };
    const hours = number(b.hours, 'Stunden', { required: true, min: 0.05, max: 24 });
    const activity = text(b.activity, 'Tätigkeit', { required: true, max: 500 });
    const workDate = isoDate(b.work_date, 'Datum') ?? berlinDate();
    db.transaction(() => {
      db.prepare(`
        INSERT INTO time_entries (order_id, mechanic_id, work_date, hours, activity, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(orderId, mechanic.id, workDate, hours, activity, req.user.id, nowIso());
      addOrderEvent(db, orderId, req.user.id, `Zeit gebucht: ${fmtHours(hours)} h ${mechanic.display_name}`);
      touchOrder(db, orderId);
    })();
    res.status(201).json({ order: getOrderDetail(db, orderId) });
  });

  r.delete('/:id/time/:entryId', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    loadOpen(orderId, req);
    const entry = db.prepare('SELECT * FROM time_entries WHERE id = ? AND order_id = ?').get(id(req.params.entryId, 'Zeiteintrag'), orderId);
    if (!entry) throw notFound('Zeiteintrag');
    db.transaction(() => {
      db.prepare('DELETE FROM time_entries WHERE id = ?').run(entry.id);
      addOrderEvent(db, orderId, req.user.id, `Zeiteintrag gelöscht (${fmtHours(entry.hours)} h, ${entry.activity})`);
      touchOrder(db, orderId);
    })();
    res.json({ order: getOrderDetail(db, orderId) });
  });

  // Material / Teile
  r.post('/:id/material', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    loadOpen(orderId, req);
    const b = req.body ?? {};
    const name = text(b.name, 'Bezeichnung', { required: true, max: 200 });
    const qty = number(b.quantity, 'Menge', { required: true, min: 0.001, max: 1_000_000 });
    const unit = text(b.unit, 'Einheit', { required: true, max: 20 });
    db.transaction(() => {
      db.prepare(`
        INSERT INTO materials (order_id, article_no, name, quantity, unit, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(orderId, text(b.article_no, 'Artikel-Nr.', { max: 60 }), name, qty, unit, req.user.id, nowIso());
      addOrderEvent(db, orderId, req.user.id, `Material gebucht: ${String(qty).replace('.', ',')} ${unit} ${name}`);
      touchOrder(db, orderId);
    })();
    res.status(201).json({ order: getOrderDetail(db, orderId) });
  });

  r.delete('/:id/material/:itemId', (req, res) => {
    const orderId = id(req.params.id, 'Auftrag');
    loadOpen(orderId, req);
    const item = db.prepare('SELECT * FROM materials WHERE id = ? AND order_id = ?').get(id(req.params.itemId, 'Materialeintrag'), orderId);
    if (!item) throw notFound('Materialeintrag');
    db.transaction(() => {
      db.prepare('DELETE FROM materials WHERE id = ?').run(item.id);
      addOrderEvent(db, orderId, req.user.id, `Material gelöscht: ${item.name}`);
      touchOrder(db, orderId);
    })();
    res.json({ order: getOrderDetail(db, orderId) });
  });

  return r;
}

