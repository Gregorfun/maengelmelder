// Prüffristen (UVV, Sachverständiger, HU, SP, Tacho, Wartung nach Betriebsstunden).
// Lesen: Mechaniker, Werkstatt, Dispo, Admin. Anlegen, ändern, erledigen: Werkstatt und Admin.
import { Router } from 'express';
import multer from 'multer';
import { can, requirePerm } from '../auth.js';
import { HttpError, id, isoDate, notFound, number, oneOf, text } from '../http.js';
import { INSPECTION_KINDS, INSPECTION_STATUS, VEHICLE_TYPES, find, keysOf, labelOf } from '../../public/js/constants.js';
import { addMonths, countInspections, getInspection, listInspections } from '../inspections.js';
import { berlinDate, nowIso } from '../services.js';
import { applyImport, buildItems, detectLayout, listImports, templateCsv, undoImport, vehicleIndex } from '../inspection-import.js';
import { readTable } from '../xlsx.js';
import { inspectionWorkbook } from '../inspection-export.js';
import { buildInspectionOrderPdf } from '../inspection-order-pdf.js';
import { decodeName } from '../uploads.js';

const KIND_KEYS = keysOf(INSPECTION_KINDS);

const requireReader = requirePerm('pruef_sehen');

export default function inspectionRoutes({ db }) {
  const r = Router();
  const writer = requirePerm('pruef_bearbeiten');

  const load = (req) => {
    const row = db.prepare('SELECT * FROM inspections WHERE id = ?').get(id(req.params.id, 'Prüffrist'));
    if (!row) throw notFound('Prüffrist');
    return row;
  };

  /** Felder aus dem Formular; ohne nächste Fälligkeit wird sie aus letzter Prüfung + Intervall berechnet. */
  function fields(b, current = {}) {
    const has = (k) => b[k] !== undefined;
    const f = {};
    if (has('kind') || !current.kind) f.kind = oneOf(b.kind, 'Art der Prüfung', KIND_KEYS);
    const kind = f.kind ?? current.kind;
    if (has('label') || !current.label) f.label = text(b.label, 'Bezeichnung', { max: 120 }) || find(INSPECTION_KINDS, kind).label;
    if (has('interval_months')) f.interval_months = number(b.interval_months, 'Intervall (Monate)', { integer: true, min: 1, max: 240 });
    if (has('interval_hours')) f.interval_hours = number(b.interval_hours, 'Intervall (Betriebsstunden)', { min: 1, max: 100_000 });
    if (has('due_date')) f.due_date = isoDate(b.due_date, 'Nächste Fälligkeit');
    if (has('due_hours')) f.due_hours = number(b.due_hours, 'Fällig bei Betriebsstunden', { min: 0, max: 999_999 });
    if (has('last_date')) f.last_date = isoDate(b.last_date, 'Letzte Prüfung');
    if (has('last_hours')) f.last_hours = number(b.last_hours, 'Betriebsstunden bei letzter Prüfung', { min: 0, max: 999_999 });
    if (has('notes')) f.notes = text(b.notes, 'Notiz', { max: 2000 });

    const m = { ...current, ...f };
    if (!has('due_date') && !current.due_date && m.last_date && m.interval_months) f.due_date = addMonths(m.last_date, m.interval_months);
    if (!has('due_hours') && current.due_hours == null && m.last_hours != null && m.interval_hours) f.due_hours = m.last_hours + m.interval_hours;
    const res = { ...current, ...f };
    if (!res.due_date && res.due_hours == null && !res.interval_months && !res.interval_hours) {
      throw new HttpError(400, 'Bitte die nächste Fälligkeit (Datum oder Betriebsstunden) oder ein Intervall angeben.');
    }
    return f;
  }

  /** Liste nach den Filtern der Übersicht (status, kind, type, q). */
  function filtered(query) {
    let list = listInspections(db);
    const { status, kind, type } = query;
    const q = String(query.q || '').trim().toLowerCase();
    if (status) list = list.filter((i) => (status === 'faellig' ? ['ueberfaellig', 'bald'].includes(i.status) : i.status === status));
    if (kind) list = list.filter((i) => i.kind === kind);
    if (type) list = list.filter((i) => i.vehicle.type === type);
    if (q) list = list.filter((i) => `${i.vehicle.number} ${i.vehicle.name} ${i.vehicle.plate || ''} ${i.label} ${i.notes}`.toLowerCase().includes(q));
    return list;
  }

  r.get('/', requireReader, (req, res) => {
    const list = filtered(req.query);
    res.json({ inspections: list, today: berlinDate(), can_edit: can(req.user, 'pruef_bearbeiten'), can_finish_early: can(req.user, 'pruef_vorzeitig') });
  });

  /** Aktuelle Liste als Excel-Datei (mit denselben Filtern wie die Übersicht). */
  r.get('/export.xlsx', requireReader, (req, res) => {
    const today = berlinDate();
    const { status, kind, type } = req.query;
    const filterText = [
      status === 'faellig' ? 'Fällig (überfällig + bald)' : status ? labelOf(INSPECTION_STATUS, status) : '',
      kind ? labelOf(INSPECTION_KINDS, kind) : '',
      type ? labelOf(VEHICLE_TYPES, type) : '',
      req.query.q ? `Suche „${String(req.query.q).trim().slice(0, 60)}“` : '',
    ].filter(Boolean).join(', ');
    const buf = inspectionWorkbook(filtered(req.query), { today, filterText });
    res.setHeader('Content-Disposition', `attachment; filename="Prueffristen-${today}.xlsx"`);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(buf);
  });

  /* ---------- Excel-Import (Werkstatt und Admin) */
  const tableUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5 } });

  r.get('/import/vorlage.csv', writer, (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="Vorlage-Prueffristen.csv"');
    res.type('text/csv; charset=utf-8').send(templateCsv(db));
  });

  /** Datei einlesen: Blätter mit Zellen und vorgeschlagener Spaltenzuordnung. Gespeichert wird nichts. */
  r.post('/import/read', writer, tableUpload.single('file'), (req, res) => {
    if (!req.file?.size) throw new HttpError(400, 'Bitte eine Excel- oder CSV-Datei auswählen.');
    const fileName = decodeName(req.file.originalname);
    const sheets = readTable(req.file.buffer, fileName);
    const vidx = vehicleIndex(db);
    const today = berlinDate();
    res.json({
      file_name: fileName,
      sheets: sheets.map((s) => ({ name: s.name, rows: s.rows, suggestion: detectLayout(s.rows, s.name, vidx, today) })),
    });
  });

  r.post('/import/preview', writer, (req, res) => {
    res.json(buildItems(db, req.body));
  });

  r.post('/import/apply', writer, (req, res) => {
    const b = req.body ?? {};
    res.json({ result: applyImport(db, b, req.user, { fileName: text(b.file_name, 'Dateiname', { max: 200 }), sheet: text(b.sheet, 'Blatt', { max: 100 }) }) });
  });

  r.get('/imports', writer, (req, res) => {
    res.json({ imports: listImports(db) });
  });

  r.post('/imports/:id/undo', writer, (req, res) => {
    res.json({ result: undoImport(db, id(req.params.id, 'Import'), req.user) });
  });

  r.get('/counts', requireReader, (req, res) => {
    res.json(countInspections(db));
  });

  r.get('/vehicle/:vid', requireReader, (req, res) => {
    const vid = id(req.params.vid, 'Fahrzeug');
    const vehicle = db.prepare('SELECT id, number, name, type FROM vehicles WHERE id = ?').get(vid);
    if (!vehicle) throw notFound('Fahrzeug');
    res.json({ vehicle, inspections: listInspections(db, { vehicleId: vid }), today: berlinDate(), can_edit: can(req.user, 'pruef_bearbeiten'),
      can_finish_early: can(req.user, 'pruef_vorzeitig') });
  });

  /** Fahrauftrag für den Fahrer als PDF: fällige Prüfungen eines Fahrzeugs, zum Drucken aus dem PDF-Betrachter. */
  r.get('/vehicle/:vid/fahrauftrag.pdf', requireReader, async (req, res) => {
    const vid = id(req.params.vid, 'Fahrzeug');
    const vehicle = db.prepare('SELECT id, number, name, type, plate, vin, location FROM vehicles WHERE id = ?').get(vid);
    if (!vehicle) throw notFound('Fahrzeug');
    const inspections = listInspections(db, { vehicleId: vid });
    if (!inspections.some((i) => i.status === 'ueberfaellig' || i.status === 'bald')) {
      throw new HttpError(400, `Für ${vehicle.number} ${vehicle.name} ist im Moment keine Prüfung fällig.`);
    }
    const bytes = await buildInspectionOrderPdf({ vehicle, inspections });
    const fileName = `Fahrauftrag-${String(vehicle.number).replace(/[^\w.-]+/g, '_')}.pdf`;
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.type('application/pdf').send(Buffer.from(bytes));
  });

  r.get('/:id/log', requireReader, (req, res) => {
    const row = load(req);
    const log = db.prepare(`SELECT l.id, l.done_date, l.hours, l.result, l.note, l.created_at, u.display_name AS created_by
      FROM inspection_log l JOIN users u ON u.id = l.created_by WHERE l.inspection_id = ? ORDER BY l.done_date DESC, l.id DESC`).all(row.id);
    res.json({ log });
  });

  r.post('/', writer, (req, res) => {
    const b = req.body ?? {};
    const vid = id(b.vehicle_id, 'Fahrzeug');
    if (!db.prepare('SELECT 1 FROM vehicles WHERE id = ?').get(vid)) throw notFound('Fahrzeug');
    const f = fields(b);
    const now = nowIso();
    const info = db.prepare(`INSERT INTO inspections (vehicle_id, kind, label, interval_months, interval_hours, due_date, due_hours,
        last_date, last_hours, notes, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(vid, f.kind, f.label, f.interval_months ?? null, f.interval_hours ?? null, f.due_date ?? null, f.due_hours ?? null,
        f.last_date ?? null, f.last_hours ?? null, f.notes ?? '', req.user.id, now, now);
    res.status(201).json({ inspection: getInspection(db, info.lastInsertRowid) });
  });

  r.patch('/:id', writer, (req, res) => {
    const row = load(req);
    const f = fields(req.body ?? {}, row);
    const keys = Object.keys(f);
    if (keys.length) {
      // Geänderte Fälligkeit: Erinnerung neu bewerten
      const reset = 'due_date' in f || 'due_hours' in f ? ', notified_stage = 0' : '';
      db.prepare(`UPDATE inspections SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ?${reset} WHERE id = ?`)
        .run(...keys.map((k) => f[k]), nowIso(), row.id);
    }
    res.json({ inspection: getInspection(db, row.id) });
  });

  r.delete('/:id', writer, (req, res) => {
    const row = load(req);
    db.prepare('DELETE FROM inspections WHERE id = ?').run(row.id);
    res.json({ ok: true });
  });

  /**
   * Prüfung erledigt: Nachweis speichern, neue Fälligkeit muss eingetragen werden (Vorschlag aus dem Intervall macht die Oberfläche).
   * Noch nicht fällige Prüfungen (Ampel grün) dürfen nur Werkstattleiter (Werkstattmeister/Vertretung) und Admins vorzeitig erledigen.
   */
  r.post('/:id/done', writer, (req, res) => {
    const row = load(req);
    const current = getInspection(db, row.id);
    if (current.status === 'ok' && !can(req.user, 'pruef_vorzeitig')) {
      throw new HttpError(403, 'Diese Prüfung ist noch nicht fällig. Vorzeitig als erledigt buchen dürfen nur der Werkstattleiter und Admins.', 'FORBIDDEN');
    }
    const b = req.body ?? {};
    const doneDate = isoDate(b.done_date, 'Prüfdatum', { required: true });
    if (doneDate > berlinDate()) throw new HttpError(400, 'Das Prüfdatum liegt in der Zukunft.');
    const hours = number(b.hours, 'Betriebsstunden', { min: 0, max: 999_999 });
    const result = oneOf(b.result || 'ok', 'Ergebnis', ['ok', 'maengel']);
    const note = text(b.note, 'Bemerkung', { max: 2000 });
    const nextDate = isoDate(b.next_due_date, 'Neues Prüfdatum');
    const nextHours = number(b.next_due_hours, 'Nächste Fälligkeit (Bh)', { min: 0, max: 999_999 });
    const byHours = row.due_hours != null || Boolean(row.interval_hours);
    const byDate = Boolean(row.due_date || row.interval_months) || !byHours;
    if (byHours && hours == null) {
      throw new HttpError(400, 'Bitte den Betriebsstundenstand angeben.');
    }
    if (byDate && !nextDate) throw new HttpError(400, 'Bitte das neue Prüfdatum (nächste Fälligkeit) eintragen.');
    if (byHours && nextHours == null) throw new HttpError(400, 'Bitte die nächste Fälligkeit in Betriebsstunden eintragen.');
    if (nextDate && nextDate <= doneDate) throw new HttpError(400, 'Das neue Prüfdatum muss nach dem Tag der Prüfung liegen.');
    if (nextHours != null && hours != null && nextHours <= hours) throw new HttpError(400, 'Die nächste Fälligkeit (Bh) muss über dem aktuellen Stand liegen.');
    const now = nowIso();
    db.transaction(() => {
      db.prepare(`INSERT INTO inspection_log (inspection_id, done_date, hours, result, note, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(row.id, doneDate, hours, result, note, req.user.id, now);
      db.prepare(`UPDATE inspections SET last_date = ?, last_hours = ?, due_date = ?, due_hours = ?, notified_stage = 0, updated_at = ?
        WHERE id = ?`).run(doneDate, hours, nextDate, nextHours, now, row.id);
    })();
    res.json({ inspection: getInspection(db, row.id) });
  });

  return r;
}
