// Neues Fahrzeug einlesen: Beim Anlegen entsteht ein Job mit einer Checkliste der nötigen Unterlagen
// (je Fahrzeugtyp, siehe ONBOARDING_DOCS). Wer anlegt, wird nach den Dateien gefragt und erinnert, bis alles
// da ist oder begründet „gibt es nicht“. Hochgeladene PDFs bereitet ein Hintergrund-Job auf, genau wie die
// Bestandsfahrzeuge: Volltext (bei Scans mit Texterkennung), Schaltplan-Blätter und Leitungen, BMK-Bauteile,
// LICCON-Fehlercodes. Danach greifen Fahrzeugakte, Fehlercode-Hilfe und Schaltplan-Reiter ganz normal darauf zu.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import { ROOT } from './config.js';
import { ONBOARDING_DOCS, ONBOARDING_DONE, labelOf, VEHICLE_TYPES } from '../public/js/constants.js';
import { HttpError } from './http.js';
import { clearPageCache, importComponents, importErrorCodes, replacePages } from './kb-import.js';
import { kbModels, modelsForVehicle } from './legacy.js';
import { notify } from './notify.js';
import { rolesWith } from './permissions.js';
import { safeVehicleDir } from './pdfpages.js';
import { importSchematicIndex } from './schematic.js';
import { berlinDate, nowIso } from './services.js';

const run = promisify(execFile);
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{1,39}$/;
const MAKERS = /^(liebherr|grove|manitowoc|tadano|demag|tadano\/demag|terex|spierings|faun|mercedes-benz|mercedes|mb|man|vw|volkswagen|scania|volvo|daf|iveco|lkw|pkw|kran|autokran|mobilkran)$/i;
const OCR_MIN_CHARS = 25; // weniger Text je Seite im Schnitt = eingescannt

export const catalogFor = (type) => ONBOARDING_DOCS[type] || [];
const defOf = (type, kind) => catalogFor(type).find((d) => d.key === kind) || null;

/* ------------------------------------------------------------------ Modell */

/** Modellschlüssel aus der Bezeichnung: „Liebherr LTM 1070-4.2“ → „LTM1070-4.2“, „Grove GMK 4100 L“ → „GMK4100L“. */
export function modelFromName(name) {
  const tokens = String(name || '').replace(/\(.*?\)/g, ' ').split(/\s+/).filter(Boolean).filter((t) => !MAKERS.test(t));
  const key = tokens.slice(0, 3).join('').replace(/[^A-Za-z0-9.-]/g, '');
  return MODEL_RE.test(key) ? key : '';
}

/** Vorschlag: vorhandenes Wissensmodell (wie die Fahrzeugakte es findet), sonst aus der Bezeichnung. */
export function suggestModel(db, vehicle) {
  const found = modelsForVehicle({ ...vehicle, kb_model: '' }, kbModels(db));
  return found[0] || modelFromName(vehicle.name) || safeVehicleDir(vehicle.number);
}

export function checkModel(value) {
  const m = String(value ?? '').trim();
  if (!MODEL_RE.test(m) || m === 'Schulung') {
    throw new HttpError(400, 'Modell: 2–40 Zeichen, nur Buchstaben, Ziffern, Punkt und Bindestrich (z. B. LTM1070-4.2).');
  }
  return m;
}

/** Dokumentname für eine Unterlage: allgemeine Fassung des Modells oder fahrzeugeigene („schaltplan-1060“). */
const ownName = (kind, vehicle) => `${kind}-${safeVehicleDir(vehicle.number).toLowerCase()}`;

function modelDocs(db, model) {
  const rows = db.prepare(`SELECT document, document_title AS title, COUNT(*) AS pages FROM kb_pages WHERE crane_model = ?
    GROUP BY document, document_title`).all(model);
  return new Map(rows.map((r) => [r.document, r]));
}

/* ------------------------------------------------------------------ Job */

export function getJob(db, vehicleId) {
  return db.prepare('SELECT * FROM onboarding_jobs WHERE vehicle_id = ?').get(vehicleId) || null;
}

/** Job für ein (neues) Fahrzeug anlegen und den Anleger nach den Unterlagen fragen. */
export function createJob(db, config, vehicle, userId, { logger = console } = {}) {
  const existing = getJob(db, vehicle.id);
  if (existing) return existing;
  const catalog = catalogFor(vehicle.type);
  const model = suggestModel(db, vehicle);
  const now = nowIso();
  const jobId = db.transaction(() => {
    const id = Number(db.prepare('INSERT INTO onboarding_jobs (vehicle_id, model, created_by, created_at) VALUES (?, ?, ?, ?)')
      .run(vehicle.id, model, userId ?? null, now).lastInsertRowid);
    const ins = db.prepare('INSERT INTO onboarding_docs (job_id, kind, required, updated_at) VALUES (?, ?, ?, ?)');
    for (const d of catalog) ins.run(id, d.key, d.required ? 1 : 0, now);
    db.prepare('UPDATE vehicles SET kb_model = ? WHERE id = ?').run(model, vehicle.id);
    return id;
  })();
  const needed = catalog.filter((d) => d.required).map((d) => d.label);
  if (userId && needed.length) {
    notify(db, config, {
      kind: 'einlesen',
      title: `Neues Fahrzeug ${vehicle.number}: bitte ${needed.length} Unterlage(n) nachreichen`,
      body: `${vehicle.name} – benötigt werden: ${needed.join(', ')}.`,
      route: `#/einlesen/${vehicle.id}`,
      userIds: [userId],
    }, { logger });
  }
  return db.prepare('SELECT * FROM onboarding_jobs WHERE id = ?').get(jobId);
}

const vehicleOf = (db, vehicleId) => db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId);

/** Vollständige Sicht auf einen Job für die Oberfläche. */
export function jobJson(db, job) {
  const v = vehicleOf(db, job.vehicle_id);
  const catalog = catalogFor(v.type);
  const rows = new Map(db.prepare(`SELECT d.*, u.display_name AS by_name FROM onboarding_docs d
    LEFT JOIN users u ON u.id = d.updated_by WHERE d.job_id = ?`).all(job.id).map((d) => [d.kind, d]));
  const models = kbModels(db);
  const known = modelDocs(db, job.model);
  const siblings = db.prepare('SELECT * FROM vehicles WHERE id <> ? AND active = 1 ORDER BY number').all(v.id)
    .filter((o) => modelsForVehicle(o, models).includes(job.model))
    .map((o) => o.number);
  const docs = catalog.map((def) => {
    const r = rows.get(def.key) || { status: 'offen', required: def.required ? 1 : 0 };
    // Vom Modell schon vorhanden (und nicht erst durch diesen Job entstanden)?
    const own = known.get(ownName(def.key, v));
    const general = def.scope === 'modell' && r.document !== def.key ? known.get(def.key) : null;
    return {
      kind: def.key,
      label: def.label,
      hint: def.hint,
      process: def.process,
      scope: def.scope,
      images: Boolean(def.images),
      required: Boolean(r.required),
      status: r.status,
      document: r.document || null,
      file_name: r.file_name || null,
      size: r.size || null,
      note: r.note || '',
      result: r.result_json ? JSON.parse(r.result_json) : null,
      error: r.error || null,
      updated_at: r.updated_at || null,
      updated_by: r.by_name || null,
      available: general ? { document: def.key, title: general.title, pages: general.pages } : null,
      own_version: own && r.document !== own.document ? { document: own.document, pages: own.pages } : null,
    };
  });
  const required = docs.filter((d) => d.required);
  const creator = job.created_by ? db.prepare('SELECT display_name FROM users WHERE id = ?').pluck().get(job.created_by) : null;
  return {
    id: job.id,
    vehicle: { id: v.id, number: v.number, name: v.name, type: v.type, type_label: labelOf(VEHICLE_TYPES, v.type), active: Boolean(v.active) },
    model: job.model,
    model_known: models.includes(job.model) && known.size > 0,
    model_locked: docs.some((d) => d.scope === 'modell' && ['wartet', 'laeuft', 'fertig'].includes(d.status)),
    same_model: siblings,
    created_by: creator,
    created_at: job.created_at,
    completed_at: job.completed_at,
    progress: { done: required.filter((d) => ONBOARDING_DONE.includes(d.status)).length, total: required.length },
    busy: docs.some((d) => ['wartet', 'laeuft'].includes(d.status)),
    docs,
  };
}

export function listJobs(db) {
  const jobs = db.prepare(`SELECT j.* FROM onboarding_jobs j JOIN vehicles v ON v.id = j.vehicle_id
    ORDER BY j.completed_at IS NOT NULL, j.created_at DESC`).all();
  return jobs.map((j) => {
    const full = jobJson(db, j);
    return { ...full, open: full.docs.filter((d) => d.required && !ONBOARDING_DONE.includes(d.status)).map((d) => d.label) };
  });
}

export const openJobCount = (db) => db.prepare('SELECT COUNT(*) FROM onboarding_jobs WHERE completed_at IS NULL').pluck().get();

/** Nach jeder Änderung: Job abschließen (alle Pflicht-Unterlagen erledigt) oder wieder öffnen. */
export function checkCompletion(db, config, jobId, { logger = console } = {}) {
  const job = db.prepare('SELECT * FROM onboarding_jobs WHERE id = ?').get(jobId);
  const open = db.prepare(`SELECT COUNT(*) FROM onboarding_docs WHERE job_id = ? AND required = 1
    AND status NOT IN (${ONBOARDING_DONE.map(() => '?').join(',')})`).pluck().get(jobId, ...ONBOARDING_DONE);
  if (open === 0 && !job.completed_at) {
    db.prepare('UPDATE onboarding_jobs SET completed_at = ? WHERE id = ?').run(nowIso(), jobId);
    const v = vehicleOf(db, job.vehicle_id);
    notify(db, config, {
      kind: 'einlesen',
      title: `Fahrzeug ${v.number} ist vollständig eingelesen`,
      body: `${v.name}: alle Pflicht-Unterlagen sind da. Fahrzeugakte, Schaltplan und Fehlercode-Hilfe nutzen sie ab sofort.`,
      route: `#/fahrzeug/${encodeURIComponent(v.number)}`,
      userIds: [job.created_by],
      roles: rolesWith(db, 'fahrzeuge_anlegen'),
    }, { logger });
    return true;
  }
  if (open > 0 && job.completed_at) db.prepare('UPDATE onboarding_jobs SET completed_at = NULL WHERE id = ?').run(jobId);
  return false;
}

/**
 * Tägliche Erinnerung an offene Jobs (ab 7 Uhr, höchstens einmal je Tag): an den Anleger,
 * ist der nicht mehr aktiv, an alle, die Fahrzeuge anlegen dürfen.
 */
export function remindOpenJobs(db, config, { logger = console, now = new Date() } = {}) {
  const today = berlinDate(now);
  const hour = Number(new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(now).find((p) => p.type === 'hour').value);
  if (hour < 7) return 0;
  let sent = 0;
  const jobs = db.prepare(`SELECT j.* FROM onboarding_jobs j JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.completed_at IS NULL AND v.active = 1`).all();
  for (const j of jobs) {
    if (berlinDate(new Date(j.reminded_at || j.created_at)) >= today) continue;
    const v = vehicleOf(db, j.vehicle_id);
    const open = db.prepare(`SELECT kind FROM onboarding_docs WHERE job_id = ? AND required = 1 AND status IN ('offen', 'fehler')`)
      .pluck().all(j.id).map((k) => defOf(v.type, k)?.label || k);
    db.prepare('UPDATE onboarding_jobs SET reminded_at = ? WHERE id = ?').run(now.toISOString(), j.id);
    if (!open.length) continue; // wartet nur noch auf die Aufbereitung
    const creatorActive = j.created_by && db.prepare('SELECT active FROM users WHERE id = ?').pluck().get(j.created_by);
    const title = `Fahrzeug ${v.number}: ${open.length} Unterlage(n) fehlen noch`;
    sent += notify(db, config, {
      kind: 'einlesen',
      title,
      body: `${v.name} – fehlt: ${open.join(', ')}. Hochladen oder begründet „gibt es nicht“ eintragen.`,
      route: `#/einlesen/${v.id}`,
      ...(creatorActive ? { userIds: [j.created_by] } : { roles: rolesWith(db, 'fahrzeuge_anlegen') }),
      telegram: `📥 ${title}: ${open.join(', ')}\n${config.baseUrl}/#/einlesen/${v.id}`,
    }, { logger });
  }
  return sent;
}

/* ------------------------------------------------------------------ Aktionen */

function docRow(db, job, kind) {
  const v = vehicleOf(db, job.vehicle_id);
  const def = defOf(v.type, kind);
  if (!def) throw new HttpError(404, 'Diese Unterlage gehört nicht zur Checkliste.');
  let row = db.prepare('SELECT * FROM onboarding_docs WHERE job_id = ? AND kind = ?').get(job.id, kind);
  if (!row) {
    db.prepare('INSERT INTO onboarding_docs (job_id, kind, required, updated_at) VALUES (?, ?, ?, ?)').run(job.id, kind, def.required ? 1 : 0, nowIso());
    row = db.prepare('SELECT * FROM onboarding_docs WHERE job_id = ? AND kind = ?').get(job.id, kind);
  }
  return { v, def, row };
}

function assertIdle(row) {
  if (row.status === 'wartet' || row.status === 'laeuft') throw new HttpError(409, 'Die Datei wird gerade aufbereitet – bitte kurz warten.');
}

function setDoc(db, rowId, fields, userId) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE onboarding_docs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_by = ?, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), userId ?? null, nowIso(), rowId);
}

export function changeModel(db, job, value) {
  const model = checkModel(value);
  const full = jobJson(db, job);
  if (full.model_locked && model !== job.model) {
    throw new HttpError(409, 'Für dieses Modell sind schon Unterlagen eingelesen – das Modell lässt sich nicht mehr ändern.');
  }
  db.transaction(() => {
    db.prepare('UPDATE onboarding_jobs SET model = ? WHERE id = ?').run(model, job.id);
    db.prepare('UPDATE vehicles SET kb_model = ? WHERE id = ?').run(model, job.vehicle_id);
    // „übernommen“ bezog sich auf das alte Modell
    db.prepare(`UPDATE onboarding_docs SET status = 'offen', note = '' WHERE job_id = ? AND status = 'uebernommen'`).run(job.id);
  })();
}

export function skipDoc(db, job, kind, note, userId) {
  const { row } = docRow(db, job, kind);
  assertIdle(row);
  const n = String(note ?? '').trim();
  if (n.length < 3) throw new HttpError(400, 'Bitte kurz begründen, warum es diese Unterlage nicht gibt.');
  setDoc(db, row.id, { status: 'entfaellt', note: n.slice(0, 300), error: null }, userId);
}

export function adoptDoc(db, job, kind, userId) {
  const { v, def, row } = docRow(db, job, kind);
  assertIdle(row);
  const docs = modelDocs(db, job.model);
  const own = docs.get(ownName(kind, v));
  const doc = own ? own.document : def.scope === 'modell' && docs.has(kind) ? kind : null;
  if (!doc) throw new HttpError(409, 'Für dieses Modell gibt es diese Unterlage noch nicht – bitte hochladen.');
  setDoc(db, row.id, { status: 'uebernommen', document: doc, note: 'passt zur Seriennummer', error: null }, userId);
}

export function reopenDoc(db, job, kind, userId) {
  const { row } = docRow(db, job, kind);
  assertIdle(row);
  setDoc(db, row.id, { status: 'offen', note: '', error: null }, userId);
}

/** Bild (Foto vom Fahrzeugschein) in ein einseitiges PDF verpacken. */
async function imageToPdf(file) {
  const bytes = fs.readFileSync(file);
  const pdf = await PDFDocument.create();
  const isPng = bytes.subarray(0, 4).toString('hex') === '89504e47';
  const isJpg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (!isPng && !isJpg) throw new HttpError(415, 'Bitte ein PDF, JPG oder PNG hochladen (iPhone-Fotos: in den Kamera-Einstellungen „Maximale Kompatibilität“).');
  const img = isPng ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  const page = pdf.addPage([img.width, img.height]);
  page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  fs.writeFileSync(file, await pdf.save());
}

/**
 * Hochgeladene Datei übernehmen und zur Aufbereitung einreihen.
 * variant „fahrzeug“: eigene Fassung für dieses Fahrzeug, obwohl das Modell die Unterlage schon hat.
 */
export async function acceptUpload(db, config, job, kind, file, { variant, userId }) {
  const { v, def, row } = docRow(db, job, kind);
  assertIdle(row);
  const head = Buffer.alloc(5);
  const fd = fs.openSync(file.path, 'r');
  fs.readSync(fd, head, 0, 5, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') !== '%PDF-') {
    if (!def.images) throw new HttpError(415, `„${file.originalname}“ ist keine PDF-Datei.`);
    await imageToPdf(file.path);
  }
  let document = null;
  if (def.scope === 'modell') {
    const docs = modelDocs(db, job.model);
    const ownDoc = ownName(kind, v);
    // allgemeine Fassung des Modells nur, wenn es sie noch nicht gibt oder dieser Job sie selbst eingelesen hat
    const general = !docs.has(kind) || row.document === kind;
    document = variant === 'fahrzeug' || !general || docs.has(ownDoc) ? ownDoc : kind;
  }
  const dir = path.join(config.dataDir, 'einlesen', String(job.id));
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${kind}-${crypto.randomBytes(4).toString('hex')}.pdf`);
  fs.renameSync(file.path, target);
  if (row.stored_path && row.stored_path !== target) fs.rmSync(row.stored_path, { force: true });
  setDoc(db, row.id, {
    status: 'wartet', document, file_name: file.originalname, stored_path: target, size: fs.statSync(target).size,
    note: '', error: null, result_json: null,
  }, userId);
}

export function retryDoc(db, job, kind, userId) {
  const { row } = docRow(db, job, kind);
  if (row.status !== 'fehler' || !row.stored_path || !fs.existsSync(row.stored_path)) {
    throw new HttpError(409, 'Nichts zu wiederholen – bitte die Datei neu hochladen.');
  }
  setDoc(db, row.id, { status: 'wartet', error: null, result_json: null }, userId);
}

/* ------------------------------------------------------------------ Aufbereitung */

async function pdfPageCount(file) {
  const { stdout } = await run('pdfinfo', [file], { maxBuffer: 4 * 1024 * 1024 });
  return Number(/Pages:\s+(\d+)/.exec(stdout)?.[1] || 0);
}

async function pdfTexts(file) {
  const { stdout } = await run('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'], { maxBuffer: 1024 * 1024 * 1024 });
  const pages = stdout.split('\f');
  if (pages.length && !pages[pages.length - 1].trim()) pages.pop();
  return pages.map((p) => p.replace(/[ \t]+$/gm, '').trim());
}

/** Texterkennung Seite für Seite (pdftoppm → tesseract), mit Fortschritt. */
async function ocrTexts(file, pageCount, { sparse, onProgress }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-ocr-'));
  const texts = [];
  try {
    for (let p = 1; p <= pageCount; p++) {
      const base = path.join(tmp, 'seite');
      await run('nice', ['-n', '10', 'pdftoppm', '-r', '300', '-gray', '-png', '-singlefile', '-f', String(p), '-l', String(p), file, base]);
      const { stdout } = await run('nice', ['-n', '10', 'tesseract', `${base}.png`, 'stdout', '-l', 'deu+eng', '--psm', sparse ? '11' : '3'],
        { maxBuffer: 64 * 1024 * 1024 });
      texts.push(stdout.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim());
      fs.rmSync(`${base}.png`, { force: true });
      if (p % 5 === 0 || p === pageCount) onProgress?.(p, pageCount);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return texts;
}

async function python(config, script, args) {
  const out = path.join(os.tmpdir(), `mm-${crypto.randomBytes(6).toString('hex')}.json`);
  try {
    await run('nice', ['-n', '10', config.pythonBin, path.join(ROOT, 'scripts', script), out, ...args], { maxBuffer: 16 * 1024 * 1024 });
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch (e) {
    if (/No module named ['"]?(pymupdf|fitz)/.test(e.stderr || e.message)) {
      throw new Error('Das Aufbereitungswerkzeug (PyMuPDF) fehlt auf dem Server. Admin: „scripts/werkzeuge-einrichten.sh“ ausführen, dann „Erneut versuchen“.');
    }
    throw new Error(`Aufbereitung fehlgeschlagen: ${String(e.stderr || e.message).trim().split('\n').pop()}`);
  } finally {
    fs.rmSync(out, { force: true });
  }
}

/** Eine hochgeladene Unterlage aufbereiten und in die Wissensdaten schreiben. Ergebnis für die Anzeige. */
export async function processDoc(db, config, row, { onProgress } = {}) {
  const job = db.prepare('SELECT * FROM onboarding_jobs WHERE id = ?').get(row.job_id);
  const v = vehicleOf(db, job.vehicle_id);
  const def = defOf(v.type, row.kind);
  if (!def) throw new Error('Unbekannte Unterlage.');
  const file = row.stored_path;
  if (!file || !fs.existsSync(file)) throw new Error('Die hochgeladene Datei fehlt – bitte neu hochladen.');

  if (def.process === 'ablage') {
    const dir = path.join(config.archiveDir, 'fahrzeug', safeVehicleDir(v.file_key));
    fs.mkdirSync(dir, { recursive: true });
    const stored = `${crypto.randomBytes(16).toString('hex')}.pdf`;
    fs.copyFileSync(file, path.join(dir, stored));
    const docId = db.prepare(`INSERT INTO legacy_documents (vehicle_number, kind, title, doc_date, stored_name, original_name, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(v.file_key, row.kind, def.label, berlinDate(), stored, row.file_name, row.updated_by, nowIso()).lastInsertRowid;
    fs.rmSync(file, { force: true });
    return { stored_in: 'akte', document_id: Number(docId) };
  }

  const model = job.model;
  const document = row.document || row.kind;
  const specific = document !== row.kind;
  const title = specific ? `${def.label} (#${v.number})` : def.label;
  const result = { model, document, specific };

  onProgress?.({ phase: 'Text lesen' });
  const pageCount = await pdfPageCount(file);
  if (!pageCount) throw new Error('Das PDF hat keine Seiten oder ist beschädigt.');
  let texts = await pdfTexts(file);
  const chars = texts.reduce((n, t) => n + t.replace(/\s/g, '').length, 0);
  result.scanned = chars / pageCount < OCR_MIN_CHARS;
  if (result.scanned) {
    texts = await ocrTexts(file, pageCount, {
      sparse: /plan$/.test(row.kind),
      onProgress: (done, total) => onProgress?.({ phase: 'Texterkennung', done, total }),
    });
  }
  const pages = texts.map((text) => ({ text, sheet_key: null }));
  while (pages.length < pageCount) pages.push({ text: '', sheet_key: null });
  result.pages = pageCount;

  if (def.process === 'schaltplan' && !result.scanned) {
    onProgress?.({ phase: 'Schaltplan aufbereiten' });
    const [idx] = await python(config, 'schaltplan-index.py', [`${model}:${document}:${file}`]);
    const keys = idx.sheet_keys || {};
    for (const [no, key] of Object.entries(keys)) if (pages[Number(no) - 1]) pages[Number(no) - 1].sheet_key = key;
    const counts = importSchematicIndex(db, { ...idx, crane_model: model, document });
    Object.assign(result, { sheets: Object.keys(keys).length, pins: counts.pins, tags: counts.tags, fuses: counts.fuses });
  }
  if (def.process === 'bmk' && !result.scanned) {
    onProgress?.({ phase: 'Bauteile lesen' });
    const [list] = await python(config, 'bmk-index.py', [`${model}:${document}:${def.wagon}:${file}`]);
    result.components = importComponents(db, model, document, def.wagon, list.components, { onlyNew: specific });
  }
  if (def.process === 'fehlercodes' && !result.scanned) {
    onProgress?.({ phase: 'Fehlercodes lesen' });
    const [list] = await python(config, 'fehlercodeliste-index.py', [`${model}:${document}:${file}`]);
    result.codes = importErrorCodes(db, model, document, list.codes, { onlyNew: specific });
  }

  // PDF in die Handbuch-Ablage (Anzeige der Seiten), dann Seiten und Volltext
  const dir = path.join(config.archiveDir, 'handbuch', model);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, `${document}.pdf`));
  clearPageCache(config, model, document);
  replacePages(db, model, document, title, pages);
  fs.rmSync(file, { force: true });
  return result;
}

/** Hintergrund-Aufbereitung: eine Datei nach der anderen, übersteht Neustarts (angefangene beginnen neu). */
export function createOnboardingWorker({ db, config, logger = console }) {
  let running = null;
  db.prepare(`UPDATE onboarding_docs SET status = 'wartet' WHERE status = 'laeuft'`).run();

  async function loop() {
    for (;;) {
      const row = db.prepare(`SELECT * FROM onboarding_docs WHERE status = 'wartet' ORDER BY updated_at, id LIMIT 1`).get();
      if (!row) return;
      db.prepare(`UPDATE onboarding_docs SET status = 'laeuft', result_json = NULL WHERE id = ?`).run(row.id);
      const progress = (p) => db.prepare('UPDATE onboarding_docs SET result_json = ? WHERE id = ?').run(JSON.stringify({ progress: p }), row.id);
      const job = db.prepare('SELECT * FROM onboarding_jobs WHERE id = ?').get(row.job_id);
      const v = job && vehicleOf(db, job.vehicle_id);
      const label = v ? defOf(v.type, row.kind)?.label || row.kind : row.kind;
      try {
        const result = await processDoc(db, config, row, { onProgress: progress });
        db.prepare(`UPDATE onboarding_docs SET status = 'fertig', result_json = ?, error = NULL, stored_path = NULL, updated_at = ? WHERE id = ?`)
          .run(JSON.stringify(result), nowIso(), row.id);
        logger.log?.(`Einlesen: ${v?.number} ${row.kind} fertig (${JSON.stringify(result)})`);
        const completed = checkCompletion(db, config, row.job_id, { logger });
        if (!completed && row.updated_by) {
          notify(db, config, { kind: 'einlesen', title: `${label} für Fahrzeug ${v.number} ist eingelesen`, route: `#/einlesen/${v.id}`, userIds: [row.updated_by] }, { logger });
        }
      } catch (e) {
        db.prepare(`UPDATE onboarding_docs SET status = 'fehler', error = ?, result_json = NULL, updated_at = ? WHERE id = ?`)
          .run(String(e.message).slice(0, 500), nowIso(), row.id);
        logger.error?.(`Einlesen: ${v?.number} ${row.kind} fehlgeschlagen: ${e.message}`);
        if (row.updated_by && v) {
          notify(db, config, {
            kind: 'einlesen', title: `${label} für Fahrzeug ${v.number} konnte nicht eingelesen werden`, body: e.message,
            route: `#/einlesen/${v.id}`, userIds: [row.updated_by],
          }, { logger });
        }
      }
    }
  }

  let again = false;
  function kick() {
    if (running) {
      again = true; // während des Abschlusses eingereiht – danach noch einmal nachsehen
      return running;
    }
    running = loop().catch((e) => logger.error?.(`Einlesen: ${e.message}`)).finally(() => {
      running = null;
      if (again) {
        again = false;
        kick();
      }
    });
    return running;
  }
  setImmediate(kick);
  async function idle() {
    while (running) await running;
  }
  return { kick, idle };
}
