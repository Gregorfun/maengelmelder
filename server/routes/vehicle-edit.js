// Pflege der Fahrzeugakte im Mängelmelder (seit der Übernahme der Werkstatt-Plattform):
// Reparaturhistorie, Datenblätter (Wartungsdaten) und Fahrzeugdokumente (Einsatzberichte o. Ä.).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { Router } from 'express';
import { requirePerm } from '../auth.js';
import { HttpError, id, isoDate, notFound, number, text } from '../http.js';
import { nowIso } from '../services.js';
import { decodeName } from '../uploads.js';
import { safeVehicleDir } from '../pdfpages.js';
import { DOC_KINDS as KINDS, keysOf } from '../../public/js/constants.js';

const MAX_PDF_MB = 60;
const DOC_KINDS = keysOf(KINDS);

export default function vehicleEditRoutes({ db, config }) {
  const r = Router();
  r.use(requirePerm('akte_bearbeiten'));

  function loadVehicle(req) {
    const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(id(req.params.id, 'Fahrzeug'));
    if (!v) throw notFound('Fahrzeug');
    return v;
  }

  /* ------------------------------------------------------------ Reparaturhistorie */

  function repairFields(b, partial = false) {
    const f = {};
    const has = (k) => !partial || b[k] !== undefined;
    if (has('date')) f.date = isoDate(b.date, 'Datum', { required: true });
    if (has('description')) f.description = text(b.description, 'Beschreibung', { required: true, min: 3, max: 20000 });
    if (has('parts')) f.parts = text(b.parts, 'Teile', { max: 4000 }) || null;
    if (has('labor_hours')) f.labor_hours = number(b.labor_hours, 'Arbeitsstunden', { min: 0, max: 10000 });
    if (has('mileage_km')) f.mileage_km = number(b.mileage_km, 'Kilometerstand', { integer: true, min: 0, max: 9_999_999 });
    if (has('operating_hours')) f.operating_hours = number(b.operating_hours, 'Betriebsstunden', { min: 0, max: 999_999 });
    return f;
  }

  r.post('/:id/repairs', (req, res) => {
    const v = loadVehicle(req);
    const f = repairFields(req.body ?? {});
    const info = db.prepare(`
      INSERT INTO legacy_repairs (vehicle_number, date, description, parts, labor_hours, mileage_km, operating_hours, source, created_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'hand', ?, ?)`)
      .run(v.file_key, f.date, f.description, f.parts, f.labor_hours, f.mileage_km, f.operating_hours, req.user.id, nowIso());
    res.status(201).json({ repair: db.prepare('SELECT * FROM legacy_repairs WHERE id = ?').get(info.lastInsertRowid) });
  });

  r.patch('/:id/repairs/:rid', (req, res) => {
    const v = loadVehicle(req);
    const row = db.prepare('SELECT * FROM legacy_repairs WHERE id = ? AND vehicle_number = ?').get(id(req.params.rid, 'Eintrag'), v.file_key);
    if (!row) throw notFound('Eintrag');
    const f = repairFields(req.body ?? {}, true);
    // Geänderter Text ersetzt die formatierte Originalfassung aus Word (sonst zeigte sie Veraltetes)
    if (f.description !== undefined && f.description !== row.description) f.description_html = null;
    const keys = Object.keys(f);
    if (keys.length) {
      db.prepare(`UPDATE legacy_repairs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => f[k]), nowIso(), row.id);
    }
    res.json({ repair: db.prepare('SELECT * FROM legacy_repairs WHERE id = ?').get(row.id) });
  });

  r.delete('/:id/repairs/:rid', (req, res) => {
    const v = loadVehicle(req);
    const info = db.prepare('DELETE FROM legacy_repairs WHERE id = ? AND vehicle_number = ?').run(id(req.params.rid, 'Eintrag'), v.file_key);
    if (!info.changes) throw notFound('Eintrag');
    res.json({ ok: true });
  });

  /* ------------------------------------------------------------ Datenblätter */

  // Zeilen kommen als Liste von Zellen-Listen (wie aus dem Word-Import der Plattform)
  function rowsField(value) {
    if (!Array.isArray(value)) throw new HttpError(400, 'Datenblatt: Zeilen fehlen.');
    if (value.length > 500) throw new HttpError(400, 'Datenblatt: höchstens 500 Zeilen.');
    const rows = value
      .map((row) => (Array.isArray(row) ? row : [row]).slice(0, 12).map((c) => String(c ?? '').slice(0, 1000).trim()))
      .filter((row) => row.some(Boolean));
    if (!rows.length) throw new HttpError(400, 'Das Datenblatt ist leer.');
    return rows;
  }

  r.post('/:id/datasheets', (req, res) => {
    const v = loadVehicle(req);
    const b = req.body ?? {};
    const title = text(b.title, 'Titel', { required: true, max: 200 });
    const rows = rowsField(b.rows);
    const now = nowIso();
    const info = db.prepare(`INSERT INTO legacy_datasheets (vehicle_number, title, source_file, rows_json, html, imported_at, updated_at)
      VALUES (?, ?, 'Mängelmelder', ?, NULL, ?, ?)`).run(v.file_key, title, JSON.stringify(rows), now, now);
    res.status(201).json({ id: info.lastInsertRowid });
  });

  r.patch('/:id/datasheets/:did', (req, res) => {
    const v = loadVehicle(req);
    const row = db.prepare('SELECT * FROM legacy_datasheets WHERE id = ? AND vehicle_number = ?').get(id(req.params.did, 'Datenblatt'), v.file_key);
    if (!row) throw notFound('Datenblatt');
    const b = req.body ?? {};
    const title = b.title !== undefined ? text(b.title, 'Titel', { required: true, max: 200 }) : row.title;
    // Bearbeitet wird als Tabelle – die Word-Formatierung (html) entfällt dann
    const rowsJson = b.rows !== undefined ? JSON.stringify(rowsField(b.rows)) : row.rows_json;
    const html = b.rows !== undefined ? null : row.html;
    db.prepare('UPDATE legacy_datasheets SET title = ?, rows_json = ?, html = ?, updated_at = ? WHERE id = ?')
      .run(title, rowsJson, html, nowIso(), row.id);
    res.json({ ok: true });
  });

  r.delete('/:id/datasheets/:did', (req, res) => {
    const v = loadVehicle(req);
    const info = db.prepare('DELETE FROM legacy_datasheets WHERE id = ? AND vehicle_number = ?').run(id(req.params.did, 'Datenblatt'), v.file_key);
    if (!info.changes) throw notFound('Datenblatt');
    res.json({ ok: true });
  });

  /* ------------------------------------------------------------ Dokumente (PDF) */

  const tmpDir = path.join(config.dataDir, 'tmp');
  const pdfUpload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        fs.mkdirSync(tmpDir, { recursive: true });
        cb(null, tmpDir);
      },
      filename: (req, file, cb) => {
        file.originalname = decodeName(file.originalname);
        cb(null, `${crypto.randomBytes(16).toString('hex')}.pdf`);
      },
    }),
    limits: { fileSize: MAX_PDF_MB * 1024 * 1024, files: 1, fields: 10 },
    fileFilter: (req, file, cb) => {
      if (/pdf$/i.test(file.mimetype) || /\.pdf$/i.test(file.originalname)) return cb(null, true);
      cb(new HttpError(415, 'Bitte eine PDF-Datei hochladen.'));
    },
  });

  r.post('/:id/documents', pdfUpload.single('file'), (req, res) => {
    const file = req.file;
    try {
      const v = loadVehicle(req);
      if (!file) throw new HttpError(400, 'Bitte eine PDF-Datei auswählen.');
      const head = Buffer.alloc(5);
      const fd = fs.openSync(file.path, 'r');
      fs.readSync(fd, head, 0, 5, 0);
      fs.closeSync(fd);
      if (head.toString('latin1') !== '%PDF-') throw new HttpError(415, `„${file.originalname}“ ist keine PDF-Datei.`);
      const b = req.body ?? {};
      const kind = DOC_KINDS.includes(b.kind) ? b.kind : 'sonstiges';
      const title = text(b.title, 'Titel', { max: 300 }) || file.originalname.replace(/\.pdf$/i, '');
      const docDate = isoDate(b.doc_date, 'Datum');
      const dir = path.join(config.archiveDir, 'fahrzeug', safeVehicleDir(v.file_key));
      fs.mkdirSync(dir, { recursive: true });
      fs.renameSync(file.path, path.join(dir, file.filename));
      const info = db.prepare(`
        INSERT INTO legacy_documents (vehicle_number, kind, title, doc_date, stored_name, original_name, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(v.file_key, kind, title, docDate, file.filename, file.originalname, req.user.id, nowIso());
      res.status(201).json({ id: info.lastInsertRowid });
    } catch (e) {
      if (file) fs.rmSync(file.path, { force: true });
      throw e;
    }
  });

  r.patch('/:id/documents/:docId', (req, res) => {
    const v = loadVehicle(req);
    const d = db.prepare('SELECT * FROM legacy_documents WHERE id = ? AND vehicle_number = ?').get(id(req.params.docId, 'Dokument'), v.file_key);
    if (!d) throw notFound('Dokument');
    const b = req.body ?? {};
    const title = b.title !== undefined ? text(b.title, 'Titel', { required: true, max: 300 }) : d.title;
    const kind = b.kind !== undefined ? (DOC_KINDS.includes(b.kind) ? b.kind : 'sonstiges') : d.kind;
    const docDate = b.doc_date !== undefined ? isoDate(b.doc_date, 'Datum') : d.doc_date;
    db.prepare('UPDATE legacy_documents SET title = ?, kind = ?, doc_date = ? WHERE id = ?').run(title, kind, docDate, d.id);
    res.json({ ok: true });
  });

  r.delete('/:id/documents/:docId', (req, res) => {
    const v = loadVehicle(req);
    const d = db.prepare('SELECT * FROM legacy_documents WHERE id = ? AND vehicle_number = ?').get(id(req.params.docId, 'Dokument'), v.file_key);
    if (!d) throw notFound('Dokument');
    db.prepare('DELETE FROM legacy_documents WHERE id = ?').run(d.id);
    // Datei nur aus der eigenen Ablage löschen – der Spiegel der Plattform bleibt unangetastet
    const own = path.join(config.archiveDir, 'fahrzeug', safeVehicleDir(v.file_key), path.basename(d.stored_name));
    fs.rm(own, { force: true }, () => {});
    res.json({ ok: true });
  });

  return r;
}
