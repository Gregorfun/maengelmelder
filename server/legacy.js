// Abgleich mit der Werkstatt-Plattform (/opt/werkstatt, PostgreSQL).
//
// Quelle ist die tägliche Datenbanksicherung der Plattform (pg_dump im Textformat, gzip),
// z. B. /var/backups/werkstatt/db-20261201023001.sql.gz. Die Plattform wird nie verändert.
// Übernommen werden Fahrzeuge (Stammdaten), Reparaturhistorie, Datenblätter, Dokumente,
// archivierte Mängellisten und die Wissensdaten (Fehlercodes, Bauteile, Störmeldungen,
// Handbuch- und Schaltplanseiten). Die Kopie wird bei jedem Abgleich komplett ersetzt.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { applyFleet } from './fleet.js';
import { nowIso } from './services.js';
import { CCS_SOURCE } from './ccs-code.js';
import { looksForeign } from './german.js';

export const WANTED = new Set([
  'locations', 'vehicles', 'repairs', 'vehicle_data_sheets', 'vehicle_documents', 'archived_defect_lists',
  'knowledge_error_codes', 'knowledge_components', 'knowledge_messages', 'knowledge_pages',
]);

/** Neueste Sicherung „db-JJJJMMTTHHMMSS.sql.gz“ in einem Ordner (oder die angegebene Datei). */
export function findDump(source) {
  if (!source) throw new Error('Keine Quelle für den Plattform-Abgleich angegeben (PLATFORM_BACKUP_DIR).');
  if (!fs.existsSync(source)) throw new Error(`Quelle nicht gefunden: ${source}`);
  if (fs.statSync(source).isFile()) return source;
  const files = fs.readdirSync(source).filter((f) => /^db-\d{14}\.sql(\.gz)?$/.test(f)).sort();
  if (!files.length) throw new Error(`Keine Sicherung (db-*.sql.gz) in ${source} gefunden.`);
  return path.join(source, files.at(-1));
}

/** Zeitpunkt aus dem Dateinamen db-JJJJMMTTHHMMSS (Serverzeit) als ISO-Zeitstempel. */
function dumpTime(file) {
  const m = path.basename(file).match(/db-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Ein Feld im COPY-Textformat von PostgreSQL dekodieren. */
export function decodeCopyValue(v) {
  if (v === '\\N') return null;
  if (!v.includes('\\')) return v;
  return v.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (m, c) => {
    switch (c) {
      case 'b': return '\b';
      case 'f': return '\f';
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'v': return '\v';
      default:
        if (c[0] === 'x' && c.length > 1) return String.fromCharCode(parseInt(c.slice(1), 16));
        if (/^[0-7]+$/.test(c)) return String.fromCharCode(parseInt(c, 8));
        return c;
    }
  });
}

/** Liest die COPY-Blöcke der benötigten Tabellen aus einem pg_dump (Text, optional gzip). */
export async function readDump(file, wanted = WANTED) {
  const raw = fs.createReadStream(file);
  const input = file.endsWith('.gz') ? raw.pipe(zlib.createGunzip()) : raw;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const tables = {};
  let current = null;
  let columns = null;
  for await (const line of rl) {
    if (current) {
      if (line === '\\.') {
        current = null;
        continue;
      }
      const cells = line.split('\t');
      const row = {};
      columns.forEach((c, i) => { row[c] = decodeCopyValue(cells[i] ?? '\\N'); });
      tables[current].push(row);
      continue;
    }
    const m = line.match(/^COPY public\.(\w+) \(([^)]*)\) FROM stdin;$/);
    if (m && wanted.has(m[1])) {
      current = m[1];
      columns = m[2].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      tables[current] = [];
    }
  }
  if (!tables.vehicles) throw new Error(`${path.basename(file)} enthält keine Tabelle „vehicles“ – ist das eine Sicherung der Werkstatt-Plattform?`);
  for (const t of wanted) tables[t] ??= [];
  return tables;
}

const num = (v) => (v === null || v === '' ? null : Number(v));

/**
 * Abgleich durchführen. Ersetzt die Plattform-Kopie vollständig und gleicht die Fahrzeuge ab
 * (anlegen/aktualisieren über die Nummer; Kategorie wird bei vorhandenen nie überschrieben).
 */
export async function syncPlatform(db, { source, defaultType = 'lkw', deactivateMissing = false, logger = console } = {}) {
  if (db.prepare('SELECT taken_over_at FROM legacy_sync WHERE id = 1').pluck().get()) {
    throw new Error('Die Daten der Werkstatt-Plattform wurden bereits übernommen – der Mängelmelder ist jetzt die Hauptplattform. '
      + 'Ein Abgleich würde Änderungen überschreiben. Neue Daten aus der alten Plattform holt „npm run uebernahme“.');
  }
  const file = findDump(source);
  const t0 = Date.now();
  const t = await readDump(file);
  const locations = new Map(t.locations.map((l) => [l.id, l.name]));

  const records = t.vehicles.map((v, i) => ({
    line: i + 1,
    values: {
      number: v.id,
      model: v.type || '',
      manufacturer: v.manufacturer || '',
      plate: v.license_plate || '',
      vin: v.vin || '',
      year: v.year_built || '',
      location: locations.get(v.location_id) || '',
      notes: v.notes || '',
    },
  }));
  const present = new Set(['number', 'model', 'manufacturer', 'plate', 'vin', 'year', 'location', 'notes']);

  const result = db.transaction(() => {
    const fleet = applyFleet(db, records, present, { defaultType, deactivateMissing });

    for (const table of ['legacy_repairs', 'legacy_datasheets', 'legacy_documents', 'legacy_defect_lists',
      'kb_error_codes', 'kb_components', 'kb_messages', 'kb_pages']) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
    const ins = (sql, rows, map) => {
      const st = db.prepare(sql);
      for (const r of rows) st.run(...map(r));
      return rows.length;
    };
    const counts = {
      vehicles: t.vehicles.length,
      repairs: ins(`INSERT INTO legacy_repairs (id, platform_id, vehicle_number, date, description, description_html, parts, labor_hours, mileage_km, operating_hours, source)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, t.repairs, (r) => [r.id, r.id, r.vehicle_id, r.date, r.description || '', r.description_html, r.parts,
        num(r.labor_hours), num(r.mileage_km), num(r.operating_hours), r.source]),
      datasheets: ins(`INSERT INTO legacy_datasheets (id, platform_id, vehicle_number, title, source_file, rows_json, html, imported_at) VALUES (?,?,?,?,?,?,?,?)`,
        t.vehicle_data_sheets, (r) => [r.id, r.id, r.vehicle_id, r.title, r.source_file, r.rows_json, r.html, r.imported_at]),
      documents: ins(`INSERT INTO legacy_documents (id, platform_id, vehicle_number, kind, title, doc_date, stored_name, original_name) VALUES (?,?,?,?,?,?,?,?)`,
        t.vehicle_documents, (r) => [r.id, r.id, r.vehicle_id, r.kind, r.title, r.doc_date, r.stored_name, r.original_name]),
      defect_lists: ins(`INSERT INTO legacy_defect_lists (id, platform_id, vehicle_number, list_date, title, text, html, source_file) VALUES (?,?,?,?,?,?,?,?)`,
        t.archived_defect_lists, (r) => [r.id, r.id, r.vehicle_id, r.list_date, r.title, r.text, r.html, r.source_file]),
      error_codes: ins(`INSERT INTO kb_error_codes (id, crane_model, code, short_text, long_text, connector, sheet, lsb_address, lsb_key) VALUES (?,?,?,?,?,?,?,?,?)`,
        t.knowledge_error_codes, (r) => [r.id, r.crane_model, r.code, r.short_text, r.long_text, r.connector, r.sheet, r.lsb_address, r.lsb_key]),
      components: ins(`INSERT INTO kb_components (id, crane_model, wagon, bmk, area, group_name, title, description, lsb_address, lsb_key) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        t.knowledge_components, (r) => [r.id, r.crane_model, r.wagon, r.bmk, r.area, r.group_name, r.title, r.description, r.lsb_address, r.lsb_key]),
      messages: ins(`INSERT INTO kb_messages (id, crane_model, title, details, remedy, page_no, source_file) VALUES (?,?,?,?,?,?,?)`,
        t.knowledge_messages, (r) => [r.id, r.crane_model, r.title, r.details, r.remedy, num(r.page_no), r.source_file]),
      pages: ins(`INSERT INTO kb_pages (id, crane_model, document, document_title, page_no, text, sheet_key) VALUES (?,?,?,?,?,?,?)`,
        t.knowledge_pages, (r) => [r.id, r.crane_model, r.document, r.document_title, num(r.page_no), r.text || '', r.sheet_key]),
    };
    db.prepare(`INSERT INTO kb_pages_fts(kb_pages_fts) VALUES ('rebuild')`).run();

    db.prepare(`INSERT INTO legacy_sync (id, synced_at, source_file, source_time, counts_json) VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET synced_at = excluded.synced_at, source_file = excluded.source_file,
        source_time = excluded.source_time, counts_json = excluded.counts_json`)
      .run(nowIso(), path.basename(file), dumpTime(file), JSON.stringify(counts));
    return { file, counts, fleet };
  })();
  result.seconds = Math.round((Date.now() - t0) / 100) / 10;
  logger.log?.(`Plattform-Abgleich aus ${path.basename(file)} in ${result.seconds} s`);
  return result;
}

export function syncInfo(db) {
  const row = db.prepare('SELECT * FROM legacy_sync WHERE id = 1').get();
  return row ? {
    synced_at: row.synced_at, source_file: row.source_file, source_time: row.source_time,
    taken_over_at: row.taken_over_at, counts: JSON.parse(row.counts_json),
  } : null;
}

/** Zeilen der Plattform-Fahrzeuge in das Format des Fuhrpark-Imports bringen. */
export function platformVehicleRecords(t) {
  const locations = new Map(t.locations.map((l) => [l.id, l.name]));
  return t.vehicles.map((v, i) => ({
    line: i + 1,
    values: {
      number: v.id,
      model: v.type || '',
      manufacturer: v.manufacturer || '',
      plate: v.license_plate || '',
      vin: v.vin || '',
      year: v.year_built || '',
      location: locations.get(v.location_id) || '',
      notes: v.notes || '',
      category: v.category || '',
    },
  }));
}

/** Wissensdaten (Fehlercodes, Bauteile, Störmeldungen, Seiten) komplett ersetzen – werden nur gelesen, nie bearbeitet. */
export function replaceKnowledge(db, t) {
  for (const table of ['kb_error_codes', 'kb_components', 'kb_messages', 'kb_pages']) db.prepare(`DELETE FROM ${table}`).run();
  const ins = (sql, rows, map) => {
    const st = db.prepare(sql);
    for (const r of rows) st.run(...map(r));
    return rows.length;
  };
  const counts = {
    error_codes: ins(`INSERT INTO kb_error_codes (id, crane_model, code, short_text, long_text, connector, sheet, lsb_address, lsb_key) VALUES (?,?,?,?,?,?,?,?,?)`,
      t.knowledge_error_codes, (r) => [r.id, r.crane_model, r.code, r.short_text, r.long_text, r.connector, r.sheet, r.lsb_address, r.lsb_key]),
    components: ins(`INSERT INTO kb_components (id, crane_model, wagon, bmk, area, group_name, title, description, lsb_address, lsb_key) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      t.knowledge_components, (r) => [r.id, r.crane_model, r.wagon, r.bmk, r.area, r.group_name, r.title, r.description, r.lsb_address, r.lsb_key]),
    messages: ins(`INSERT INTO kb_messages (id, crane_model, title, details, remedy, page_no, source_file) VALUES (?,?,?,?,?,?,?)`,
      t.knowledge_messages, (r) => [r.id, r.crane_model, r.title, r.details, r.remedy, num(r.page_no), r.source_file]),
    pages: ins(`INSERT INTO kb_pages (id, crane_model, document, document_title, page_no, text, sheet_key) VALUES (?,?,?,?,?,?,?)`,
      t.knowledge_pages, (r) => [r.id, r.crane_model, r.document, r.document_title, num(r.page_no), r.text || '', r.sheet_key]),
  };
  db.prepare(`INSERT INTO kb_pages_fts(kb_pages_fts) VALUES ('rebuild')`).run();
  return counts;
}

export const numOrNull = num;

/* ------------------------------------------------------- Wissensdaten je Fahrzeug */

const squash = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

export function kbModels(db) {
  return db.prepare(`
    SELECT crane_model FROM kb_error_codes UNION SELECT crane_model FROM kb_components
    UNION SELECT crane_model FROM kb_messages UNION SELECT crane_model FROM kb_pages`).pluck().all();
}

/**
 * Wissensmodelle, die zu einem Fahrzeug passen (wie in der Plattform):
 * „Liebherr LTM 1090-4.2“ → „LTM1090-4.2“. Exakter Treffer gewinnt, sonst gleicher Grundtyp.
 */
export function modelsForVehicle(vehicle, models) {
  // fest zugeordnetes Modell (beim Einlesen eines neuen Fahrzeugs gewählt), sobald es Unterlagen dazu gibt
  if (vehicle.kb_model && models.includes(vehicle.kb_model)) return [vehicle.kb_model];
  const hay = squash(vehicle.name);
  const exact = models.filter((m) => m !== 'Schulung' && squash(m) && hay.includes(squash(m)));
  if (exact.length) return exact;
  return models.filter((m) => {
    const base = squash(m.split('-')[0]);
    return m !== 'Schulung' && base.length >= 5 && hay.includes(base);
  });
}

/**
 * Dokumente (Handbücher, Schaltpläne) eines Fahrzeugs. Ein Dokument „<name>-<Fahrzeugnr>“
 * (z. B. „schaltplan-1003“) gehört nur zu diesem Fahrzeug und ersetzt das allgemeine.
 */
export function documentsForVehicle(db, vehicle, models) {
  // Schulungsunterlagen (Liebherr LICCON, SCR, Allison …) haben eine eigene Rubrik („Schulung“, siehe trainingDocuments)
  const all = [...models];
  if (!all.length) return [];
  const list = db.prepare(`
    SELECT crane_model AS model, document, document_title AS title, COUNT(*) AS pages, COUNT(sheet_key) AS sheets
    FROM kb_pages WHERE crane_model IN (${all.map(() => '?').join(',')})
    GROUP BY crane_model, document, document_title ORDER BY crane_model = 'Schulung', crane_model, document`).all(...all);
  const suffix = `-${vehicle.number.toLowerCase()}`;
  const ownBases = new Set(list.filter((d) => d.document.toLowerCase().endsWith(suffix)).map((d) => d.document.slice(0, -suffix.length)));
  return list
    .filter((d) => {
      const m = d.document.match(/^(.*)-([^-]+)$/);
      // fremde fahrzeugbezogene Dokumente ausblenden (Endung ist eine andere Fahrzeugnummer)
      if (m && /^\d+$/.test(m[2]) && `-${m[2]}` !== suffix && d.model !== 'Schulung') return false;
      return !ownBases.has(d.document);
    })
    .map((d) => ({ ...d, specific: d.document.toLowerCase().endsWith(suffix), training: d.model === 'Schulung' }));
}

const ERROR_CODE_RE = /(?<![0-9A-Za-z])[0-9A-Fa-f]{6}(?![0-9A-Za-z])/g;
// Demag/Tadano AC: Codes der Kransteuerung „E502“ (nur mit großem oder kleinem E und genau drei Ziffern)
const E_CODE_RE = /(?<![0-9A-Za-z.])[Ee]\d{3}(?![0-9A-Za-z])/g;
// Demag AC 40 Lenkcomputer: „L40-02“ (Ort-Fehlerart)
const L_CODE_RE = /(?<![0-9A-Za-z.])L\d{2,3}-\d{2}(?![0-9A-Za-z])/g;

/**
 * Mögliche Fehlercodes in Freitext: 6 Hex-Zeichen (Liebherr LEC, reine Zahlen sind meist etwas anderes)
 * und „E502“ (Demag AC). Ob ein Code wirklich existiert, entscheidet der Abgleich mit kb_error_codes.
 */
export function codesInText(text) {
  const t = String(text || '');
  const hex = (t.match(ERROR_CODE_RE) || []).map((c) => c.toUpperCase()).filter((c) => !/^\d+$/.test(c));
  const e = (t.match(E_CODE_RE) || []).map((c) => c.toUpperCase());
  const l = t.match(L_CODE_RE) || [];
  const ccs = t.match(CCS_SOURCE) || []; // Grove CCS: „6415.2.30.52“
  return [...new Set([...hex, ...e, ...l, ...ccs])];
}

const BMK_REF_RE = /(?<![0-9A-Za-z.-])([A-Z]{1,3}\d{1,4}[A-Z]?)(?![0-9A-Za-z-]|\.\d)/g;
const MEASURING_RE = /(?<![0-9A-Za-z.-])([A-Z]{1,3}\d{1,4}[A-Z]?)\.(X[0-9A-Za-z]+)(?::([0-9A-Za-z]+))?(?:\s+([OU])-(\d+)\.([A-Z]\d+))?/;

/** Messpunkt aus dem Fehlertext, z. B. „A361.X4:9 O-52.A2“. */
export function measuringPoint(longText) {
  const m = MEASURING_RE.exec(longText || '');
  if (!m) return null;
  const [, component, connector, pin, wagon, sheet, field] = m;
  return {
    component, connector, pin: pin || '',
    wagon: { O: 'Oberwagen', U: 'Unterwagen' }[wagon] || '',
    sheet: sheet || '', field: field || '',
    sheet_key: wagon && sheet ? `${wagon}-${sheet}` : null,
  };
}

export function bmkRefs(text) {
  return [...new Set([...String(text || '').matchAll(BMK_REF_RE)].map((m) => m[1]))];
}

/**
 * Fehlercodes, die für ein Fahrzeug gelten (SQL-Bedingung auf kb_error_codes): Eine fahrzeugeigene Liste
 * (Herkunft „fehlercodeliste-<Fahrzeugnr>“) ersetzt die des Modells, Listen anderer Fahrzeuge bleiben außen vor.
 */
export function errorScope(db, vehicle, models) {
  const own = `fehlercodeliste-${String(vehicle.number).toLowerCase()}`;
  const has = db.prepare('SELECT 1 FROM kb_error_codes WHERE crane_model = ? AND source = ? LIMIT 1');
  const cond = [];
  const params = [];
  for (const m of models) {
    if (has.get(m, own)) {
      cond.push('(crane_model = ? AND source = ?)');
      params.push(m, own);
    } else {
      cond.push("(crane_model = ? AND (source IS NULL OR source NOT GLOB 'fehlercodeliste-*'))");
      params.push(m);
    }
  }
  return { sql: cond.length ? `(${cond.join(' OR ')})` : '0', params };
}

/** Erste sinnvolle Zeile als Name eines Bauteils (wie in der Plattform). */
export function componentName(c) {
  for (const line of String(c.description || '').split('\n')) {
    const l = line.trim();
    if (l && !l.toUpperCase().startsWith('LSB') && !/^\d+$/.test(l) && !looksForeign(l)) return l;
  }
  return [c.title, c.group_name].find((t) => t && !looksForeign(t)) || '';
}

/** Blatt-Titel aus dem Seitentext eines Schaltplans (erste Zeile). */
export function sheetTitle(text) {
  // erste Zeile mit Wörtern (bei eingescannten Plänen stehen davor oft nur Rasterziffern)
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const first = lines.find((l) => /[A-Za-zÄÖÜäöü]{3,}/.test(l)) || lines[0] || '';
  return first.length > 140 ? `${first.slice(0, 137)}…` : first;
}

/** Hersteller einer Schulungsunterlage (für die Gliederung der Rubrik „Schulung“). */
export function trainingMaker(document, title) {
  const t = `${document} ${title}`;
  if (/allison/i.test(t)) return 'Allison';
  if (/demag|tadano|\bac ?\d{2}|slc 019/i.test(t)) return 'Demag/Tadano';
  if (/liebherr|liccon|lwe|wegfahrsperre/i.test(t)) return 'Liebherr';
  if (/mercedes|actros|\bmb[- ]|\bom ?\d{3}/i.test(t)) return 'Mercedes-Benz';
  if (/\bzf\b|as-?tronic/i.test(t)) return 'ZF';
  if (/kessler/i.test(t)) return 'Kessler';
  if (/\bbpw\b/i.test(t)) return 'BPW';
  if (/\bvw\b|volkswagen/i.test(t)) return 'VW';
  return 'Allgemein';
}

/** Schulungsunterlagen, nach Hersteller gruppiert (Liebherr zuerst, „Allgemein“ zuletzt). */
export function trainingDocuments(db) {
  const docs = db.prepare(`SELECT document, document_title AS title, COUNT(*) AS pages, MIN(id) AS first_page_id
    FROM kb_pages WHERE crane_model = 'Schulung' GROUP BY document, document_title ORDER BY document_title`).all();
  const groups = new Map();
  for (const d of docs) {
    const maker = trainingMaker(d.document, d.title);
    if (!groups.has(maker)) groups.set(maker, []);
    groups.get(maker).push(d);
  }
  const order = (m) => (m === 'Liebherr' ? 0 : m === 'Allgemein' ? 2 : 1);
  return [...groups].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0], 'de'))
    .map(([maker, documents]) => ({ maker, documents }));
}
