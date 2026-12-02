// Fuhrpark-Import: Fahrzeug-Stammdaten aus der Werkstatt-Plattform (CSV-Export) übernehmen.
//
// Erwartete Spalten (Kopfzeile, Reihenfolge egal, deutsch oder englisch):
//   id | typ | hersteller | kennzeichen | fahrgestellnummer | baujahr | standort | notizen  [| kategorie]
// Das entspricht der Vorlage vorlagen/fahrzeuge.xlsx bzw. der Tabelle „vehicles“ der Plattform.
// Die Plattform-ID (z. B. FZ-0042) wird zur Fahrzeugnummer im Mängelmelder.
import { HttpError, number as num, text, vehicleNumber } from './http.js';
import { nowIso } from './services.js';
import { checkNumber, normVin } from './vehicle-numbers.js';
import { VEHICLE_TYPES, keysOf } from '../public/js/constants.js';

const TYPE_KEYS = keysOf(VEHICLE_TYPES);

const HEADER_ALIASES = {
  number: ['id', 'nr', 'nummer', 'fahrzeugnr', 'fahrzeug_id', 'fahrzeugnummer'],
  model: ['typ', 'type', 'modell'],
  name: ['bezeichnung', 'name'],
  manufacturer: ['hersteller', 'manufacturer'],
  plate: ['kennzeichen', 'license_plate', 'plate'],
  vin: ['fahrgestellnummer', 'vin', 'fin'],
  year: ['baujahr', 'year_built', 'year'],
  location: ['standort', 'location'],
  notes: ['notizen', 'notes', 'bemerkung', 'bemerkungen'],
  category: ['kategorie', 'fahrzeugart', 'art', 'category'],
};

const CATEGORY_WORDS = {
  kran: 'kran', krane: 'kran', crane: 'kran',
  lkw: 'lkw', truck: 'lkw',
  pkw: 'pkw', car: 'pkw', transporter: 'pkw',
  anhaenger: 'anhaenger', 'anhänger': 'anhaenger', auflieger: 'anhaenger', trailer: 'anhaenger',
};

// Reihenfolge wichtig: ausdrücklich „LKW“/„SZM“ zuerst (z. B. „LKW MAN Ladekran“),
// dann Anhänger, dann Kran vor LKW (Kran-Fahrgestelle sind auch „LKW“).
const RULES = [
  ['lkw', /\blkw\b|\bszm\b/],
  ['anhaenger', /anh[äa]nger|auflieger|ballast|nooteboom|goldhofer|\bhilse\b|\bes-ge\b|wellmeyer|mitteltal|\bdolly\b/],
  ['kran', /kran|\bltm\b|\bltc\b|\bltf\b|\bltr\b|\batf\b|\bgmk\b|\bac \d|tadano|grove|demag|faun|spierings/],
  ['lkw', /sattel|zugmaschine|kipper|abroll|tieflader|pritsche|actros|arocs|arcos|atego|antos|\btg[sxlm]\b|scania|\bfh\d*\b|volvo f[hm]|\bdaf\b|iveco|unimog|hakenlift|\d+[.,]?\d* ?t\b/],
  ['pkw', /pkw|transporter|sprinter|crafter|transit|caddy|vito|\bvan\b|golf|passat|polo|tiguan|touran|corsa|ducato|t-klasse|ranger|hilux|amarok|kombi|werkstattwagen|servicewagen|kastenwagen/],
];

/** Kategorie (kran/lkw/pkw/anhaenger) aus Modell, Hersteller und Notizen ableiten; null, wenn unklar. */
export function guessType(...texts) {
  const s = texts.filter(Boolean).join(' ').toLowerCase();
  for (const [type, re] of RULES) if (re.test(s)) return type;
  return null;
}

/** CSV-Parser (RFC 4180), Trennzeichen „,“ oder „;“ wird erkannt, BOM wird entfernt. */
export function parseCsv(input) {
  const src = String(input).replace(/^﻿/, '');
  const head = src.split(/\r?\n/, 1)[0] || '';
  const delim = head.split(';').length > head.split(',').length ? ';' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delim) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push({ line: rowLine, cells: row });
      row = [];
      field = '';
      line++;
      rowLine = line;
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push({ line: rowLine, cells: row });
  }
  return rows.filter((r) => r.cells.some((f) => f.trim() !== ''));
}

function mapHeader(cells) {
  const idx = {};
  cells.forEach((h, i) => {
    const key = h.trim().toLowerCase();
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(key) && idx[field] === undefined) idx[field] = i;
    }
  });
  if (idx.number === undefined) {
    throw new HttpError(400, 'Spalte „id“ (Fahrzeugnummer) fehlt in der Kopfzeile. Erwartet: id, typ, hersteller, kennzeichen, fahrgestellnummer, baujahr, standort, notizen.');
  }
  if (idx.model === undefined && idx.name === undefined && idx.manufacturer === undefined) {
    throw new HttpError(400, 'Es fehlt eine Spalte für die Bezeichnung („typ“, „bezeichnung“ oder „hersteller“).');
  }
  return idx;
}

function buildName(model, manufacturer) {
  if (!manufacturer) return model;
  if (!model) return manufacturer;
  const words = model.toLowerCase().split(/[\s/]+/);
  const contained = manufacturer.toLowerCase().split(/[\s/]+/).some((w) => w && words.includes(w));
  return contained ? model : `${manufacturer} ${model}`;
}

/**
 * Importiert den Fuhrpark aus CSV. Neue Fahrzeuge werden angelegt, vorhandene (gleiche Nummer)
 * aktualisiert. Die Kategorie vorhandener Fahrzeuge wird nur durch eine Spalte „kategorie“
 * geändert, nie durch die automatische Erkennung.
 *
 * @param {object} opts dryRun (nichts speichern), defaultType (für unklare Kategorien),
 *                      deactivateMissing (Fahrzeuge, die nicht in der Liste stehen, deaktivieren)
 */
export function importFleet(db, csvText, opts = {}) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw new HttpError(400, 'Die Datei enthält keine Fahrzeuge (nur Kopfzeile oder leer).');
  const idx = mapHeader(rows[0].cells);
  const present = new Set(Object.keys(idx));
  const records = rows.slice(1).map(({ line, cells }) => {
    const values = {};
    for (const f of present) values[f] = (cells[idx[f]] ?? '').trim();
    return { line, values };
  });
  return applyFleet(db, records, present, opts);
}

/**
 * Gemeinsamer Kern für CSV-Import und Plattform-Abgleich.
 * records: [{ line, values: { number, model, name, manufacturer, plate, vin, year, location, notes, category } }]
 * present: Felder, die in der Quelle vorkommen (fehlende bleiben bei vorhandenen Fahrzeugen unverändert).
 */
export function applyFleet(db, records, present, { dryRun = false, defaultType = null, deactivateMissing = false } = {}) {
  if (defaultType && !TYPE_KEYS.includes(defaultType)) throw new HttpError(400, 'Standard-Kategorie: ungültige Auswahl.');
  const get = (values, f) => (present.has(f) ? String(values[f] ?? '').trim() : '');

  const result = { dry_run: dryRun, total: records.length, created: [], updated: [], unchanged: [], deactivated: [], errors: [] };
  const seen = new Set();

  const ROLLBACK = Symbol('rollback');
  const run = db.transaction(() => {
    // bei mehrfach vergebener ID-Nr. das aktive Fahrzeug (sonst das zuletzt angelegte)
    const findV = db.prepare('SELECT * FROM vehicles WHERE number = ? ORDER BY active DESC, id DESC LIMIT 1');
    const insert = db.prepare(`
      INSERT INTO vehicles (number, name, plate, type, active, vin, year_built, location, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`);
    const update = db.prepare(`
      UPDATE vehicles SET name = ?, plate = ?, type = ?, vin = ?, year_built = ?, location = ?, notes = ?, updated_at = ?
      WHERE id = ?`);

    for (const { line, values } of records) {
      try {
        const nr = vehicleNumber(get(values, 'number'));
        const key = nr.toLowerCase();
        if (seen.has(key)) throw new HttpError(400, `Fahrzeugnummer „${nr}“ kommt mehrfach vor.`);
        seen.add(key);

        const model = get(values, 'model');
        const manufacturer = get(values, 'manufacturer');
        const notes = text(get(values, 'notes'), 'Notizen', { max: 2000 });
        const name = text(get(values, 'name') || buildName(model, manufacturer), 'Bezeichnung', { required: true, max: 120 });
        const data = {
          name,
          plate: text(get(values, 'plate'), 'Kennzeichen', { max: 20 }).toUpperCase(),
          vin: text(get(values, 'vin'), 'Fahrgestellnummer', { max: 40 }).toUpperCase(),
          year_built: num(get(values, 'year'), 'Baujahr', { integer: true, min: 1900, max: 2100 }),
          location: text(get(values, 'location'), 'Standort', { max: 100 }),
          notes,
        };

        const catRaw = get(values, 'category').toLowerCase();
        let explicitType = null;
        if (catRaw) {
          explicitType = CATEGORY_WORDS[catRaw] || (TYPE_KEYS.includes(catRaw) ? catRaw : null);
          if (!explicitType) throw new HttpError(400, `Kategorie „${get(values, 'category')}“ unbekannt (erlaubt: Kran, LKW, PKW, Anhänger).`);
        }

        let existing = findV.get(nr);
        // Nummer eines inaktiven Fahrzeugs mit anderer FIN: das ist ein neues Fahrzeug (ID-Nr. neu vergeben)
        if (existing && !existing.active && present.has('vin') && data.vin && normVin(data.vin) !== normVin(existing.vin)) {
          checkNumber(db, { number: nr, vin: data.vin, active: 1 });
          existing = null;
        }
        if (existing) {
          // Nur Felder überschreiben, die in der Quelle vorkommen
          const keep = { plate: 'plate', vin: 'vin', year: 'year_built', location: 'location', notes: 'notes' };
          for (const [col, field] of Object.entries(keep)) if (!present.has(col)) data[field] = existing[field];
          const type = explicitType || existing.type;
          const changed = existing.name !== data.name || existing.plate !== data.plate || existing.type !== type
            || existing.vin !== data.vin || existing.year_built !== data.year_built
            || existing.location !== data.location || existing.notes !== data.notes;
          if (changed) {
            update.run(data.name, data.plate, type, data.vin, data.year_built, data.location, data.notes, nowIso(), existing.id);
            result.updated.push(existing.number);
          } else result.unchanged.push(existing.number);
        } else {
          const guessed = explicitType ? null : guessType(model, manufacturer, notes, data.name);
          const type = explicitType || guessed || defaultType;
          if (!type) {
            throw new HttpError(400, `Kategorie für „${nr} ${data.name}“ nicht erkennbar – Spalte „kategorie“ (Kran/LKW/PKW/Anhänger) ergänzen oder eine Standard-Kategorie wählen.`);
          }
          const now = nowIso();
          insert.run(nr, data.name, data.plate, type, data.vin, data.year_built, data.location, data.notes, now, now);
          // source: kategorie = aus Spalte, erkannt = aus Modell/Notizen abgeleitet, standard = Standard-Kategorie
          result.created.push({ number: nr, name: data.name, type, source: explicitType ? 'kategorie' : guessed ? 'erkannt' : 'standard' });
        }
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        result.errors.push({ line, message: e.message });
      }
    }

    if (deactivateMissing && result.errors.length) {
      result.deactivation_skipped = true; // bei fehlerhaften Zeilen nichts abschalten
    } else if (deactivateMissing) {
      for (const v of db.prepare('SELECT id, number FROM vehicles WHERE active = 1').all()) {
        if (!seen.has(v.number.toLowerCase())) {
          db.prepare('UPDATE vehicles SET active = 0, updated_at = ? WHERE id = ?').run(nowIso(), v.id);
          result.deactivated.push(v.number);
        }
      }
    }
    if (dryRun) throw ROLLBACK;
  });

  try {
    run();
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return result;
}
