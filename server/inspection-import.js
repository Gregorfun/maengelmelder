// Prüffristen aus Excel-/CSV-Listen übernehmen.
//
// Ablauf: Datei einlesen (xlsx.js) → Spalten erkennen (detectLayout) → Vorschau (buildItems) → übernehmen (applyImport).
// Unterstützt zwei übliche Listenformen, auch gemischt:
//   • eine Zeile je Prüfung:   Fahrzeug | Prüfung | letzte Prüfung | nächste Prüfung | Intervall | Bemerkung
//   • eine Zeile je Fahrzeug:  Fahrzeug | UVV | HU | SP | Tacho …   (Datum je Spalte, z. B. „HU fällig“)
// Fahrzeuge werden über Nummer, Kennzeichen oder eindeutigen Namen gefunden – angelegt wird keins.
// Vorhandene Prüffristen (gleiches Fahrzeug + gleiche Art) werden aktualisiert, ältere Stände nie zurückgeschrieben.
// Jeder Import wird protokolliert und kann rückgängig gemacht werden, solange die Fristen danach nicht geändert wurden.
import { INSPECTION_IMPORT_FIELDS, INSPECTION_KINDS, find, keysOf } from '../public/js/constants.js';
import { HttpError, notFound } from './http.js';
import { addMonths } from './inspections.js';
import { berlinDate, nowIso } from './services.js';
import { MAX_COLS, MAX_ROWS, serialToYmd } from './xlsx.js';

const KIND_KEYS = keysOf(INSPECTION_KINDS);
const FIELD_KEYS = keysOf(INSPECTION_IMPORT_FIELDS);
const PER_KIND = new Set(INSPECTION_IMPORT_FIELDS.filter((f) => f.perKind).map((f) => f.key));
const VALUE_FIELDS = ['last_date', 'due_date', 'interval_months', 'last_hours', 'due_hours', 'interval_hours'];

export const norm = (s) => String(s ?? '').toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/[^a-z0-9§]+/g, ' ').trim();
const compact = (s) => norm(s).replace(/[^a-z0-9]/g, '');

export const colName = (i) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/* ---------- Prüfungsart erkennen */

const KIND_RULES = [
  ['ladekran', /ladekran/],
  ['anschlagmittel', /anschlag|lastaufnahme|hebeband|rundschling|\bketten\b|\bgurte?\b/],
  ['feuerloescher', /feuerloesch|loescher/],
  ['tacho', /tacho|fahrtschreiber|kontrollgeraet|57 ?b\b/],
  ['sachverstaendiger', /sachverstaend|\bsvp?\b|wiederkehrende|4 ?jahres|zues\b/],
  ['sp', /\bsp\b|sicherheitspruef/],
  ['hu', /\bhu\b|hauptunters|\btuev\b|§ ?29\b/],
  ['uvv', /\buvv\b|sachkundig|dguv|\bbgv\b|jahrespruef|jaehrliche pruef/],
  ['wartung', /wartung|inspektion|\bservice\b|oelwechsel/],
];
const PRESET_BY_LABEL = new Map(INSPECTION_KINDS.map((k) => [norm(k.label), k.key]));

/** Art aus einem Text („UVV“, „HU/AU“, „Prüfung durch Sachverständigen“ …); null = nicht erkannt. */
export function kindOf(text) {
  const n = norm(text);
  if (!n) return null;
  if (PRESET_BY_LABEL.has(n)) return PRESET_BY_LABEL.get(n);
  if (KIND_KEYS.includes(n)) return n;
  for (const [key, re] of KIND_RULES) if (re.test(n)) return key;
  return null;
}

/* ---------- Werte lesen */

const EMPTY = /^(-+|–|—|\/|x|\?|k ?a|n ?a|entfaellt|entf|keine?|nicht erforderlich|nein|ohne)$/;

function validYmd(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return dt.toISOString().slice(0, 10);
}
const lastOfMonth = (y, m) => (m >= 1 && m <= 12 && y >= 1950 && y <= 2100 ? new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) : null);
const year4 = (y) => (y.length === 2 ? (Number(y) < 70 ? 2000 : 1900) + Number(y) : Number(y));

/**
 * Datum aus einer Zelle: Excel-Datum, „12.03.2026“, „12.3.26“, „2026-03-12“, Plaketten-Monat „03/2027“ bzw. „03.27“
 * (= Monatsende). Ergebnis: { date } | { empty: true } | { error }.
 */
export function parseDate(v) {
  if (v === null || v === undefined || v === '') return { empty: true };
  if (typeof v === 'number') {
    if (v >= 18_000 && v <= 80_000) return { date: serialToYmd(v) };
    return { error: 'kein Datum' };
  }
  const s = String(v).trim();
  if (EMPTY.test(norm(s)) || !norm(s)) return { empty: true };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return wrap(validYmd(+m[1], +m[2], +m[3]));
  m = /^(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{4}|\d{2})\.?$/.exec(s);
  if (m) return wrap(validYmd(year4(m[3]), +m[2], +m[1]));
  m = /^(\d{1,2})\s*[./-]\s*(\d{4}|\d{2})$/.exec(s);
  if (m) return wrap(lastOfMonth(year4(m[2]), +m[1]));
  m = /^(\d{4})\s*[./-]\s*(\d{1,2})$/.exec(s);
  if (m) return wrap(lastOfMonth(+m[1], +m[2]));
  if (/^\d{5}(\.\d+)?$/.test(s)) return parseDate(Number(s));
  m = /(?:^|\D)(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?!\d)/.exec(s); // Datum im Text („geprüft 12.03.2025 TÜV“)
  if (m) return wrap(validYmd(year4(m[3]), +m[2], +m[1]));
  return { error: 'kein Datum' };
}
const wrap = (date) => (date ? { date } : { error: 'ungültiges Datum' });

/** Zahl: 1234 · „1.234“ · „1.234,5“ · „5000 Bh“. */
export function parseNumber(v) {
  if (v === null || v === undefined || v === '') return { empty: true };
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? { value: v } : { error: 'keine Zahl' };
  const s = String(v).trim();
  if (EMPTY.test(norm(s)) || !norm(s)) return { empty: true };
  const m = /^(\d[\d.\s]*(?:,\d+)?|\d+(?:\.\d+)?)/.exec(s.replace(/^ca\.?\s*/i, ''));
  if (!m) return { error: 'keine Zahl' };
  let t = m[1].replace(/\s/g, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) ? { value: n } : { error: 'keine Zahl' };
}

/** Intervall in Monaten: 12 · „12 Monate“ · „1 Jahr“ · „2 J.“ · „jährlich“ · „halbjährlich“. */
export function parseInterval(v) {
  if (v === null || v === undefined || v === '') return { empty: true };
  const n = norm(v);
  if (!n || EMPTY.test(n)) return { empty: true };
  if (/halbjaehr/.test(n)) return { value: 6 };
  if (/vierteljaehr|quartal/.test(n)) return { value: 3 };
  if (/^jaehrlich|^1 ?x jaehrlich|^jahr$/.test(n)) return { value: 12 };
  const num = parseNumber(typeof v === 'number' ? v : String(v));
  if (num.value == null) return { error: 'kein Intervall' };
  let months = num.value;
  if (/\bj\b|jahr|jaehr|\ba\b/.test(n)) months *= 12;
  else if (/woche/.test(n)) months = Math.max(1, Math.round(months / 4.35));
  months = Math.round(months);
  return months >= 1 && months <= 240 ? { value: months } : { error: 'Intervall außerhalb 1–240 Monate' };
}

const PARSERS = {
  last_date: parseDate, due_date: parseDate, interval_months: parseInterval,
  last_hours: parseNumber, due_hours: parseNumber,
  interval_hours: (v) => {
    const r = parseNumber(v);
    return r.value != null && (r.value < 1 || r.value > 100_000) ? { error: 'Intervall außerhalb 1–100000 Bh' } : r;
  },
};

/* ---------- Fahrzeuge finden */

export function vehicleIndex(db) {
  // aktive zuerst: bei neu vergebener ID-Nr. gewinnt das aktive Fahrzeug gegen das inaktive gleicher Nummer
  const vehicles = db.prepare('SELECT id, number, name, plate, type, active FROM vehicles ORDER BY active DESC, id DESC').all();
  const byKey = new Map();
  const names = new Map();
  const put = (k, v) => {
    if (!k) return;
    const prev = byKey.get(k);
    if (prev && prev.active && !v.active) return;
    if (byKey.has(k) && prev?.id !== v.id) byKey.set(k, null); // mehrdeutig
    else byKey.set(k, v);
  };
  for (const v of vehicles) {
    put(compact(v.number), v);
    put(compact(v.number).replace(/^0+(?=\d)/, ''), v);
    put(compact(v.plate), v);
    const nk = compact(v.name);
    if (nk) names.set(nk, names.has(nk) ? null : v);
  }
  return {
    vehicles,
    match(texts) {
      for (const t of texts) {
        const k = compact(t);
        if (!k) continue;
        if (byKey.get(k)) return byKey.get(k);
        const k2 = k.replace(/^0+(?=\d)/, '');
        if (byKey.get(k2)) return byKey.get(k2);
      }
      for (const t of texts) {
        // „1012 LTM 1110“ / „1012 – Liebherr“: erstes Wort ist die Nummer
        const first = compact(String(t).trim().split(/[\s,;:–—(]+/)[0]);
        if (first && byKey.get(first)) return byKey.get(first);
        // Kennzeichen am Ende („LTM 1110 (SO-FB 1012)“)
        const plate = /\(([^)]+)\)\s*$/.exec(String(t));
        if (plate && byKey.get(compact(plate[1]))) return byKey.get(compact(plate[1]));
      }
      for (const t of texts) {
        const k = compact(t);
        if (k && names.get(k)) return names.get(k);
      }
      return null;
    },
  };
}

/* ---------- Spalten erkennen */

/** Bedeutung einer Spaltenüberschrift; field 'date?' = Datum, ob letzte oder nächste entscheiden die Werte. */
export function classifyHeader(header) {
  const n = norm(header);
  if (!n) return null;
  const kind = kindOf(n);
  const hours = /betriebsstund|\bbh\b|\bbstd\b|\bstunden|stundenstand|zaehlerstand|\bh stand/.test(n);
  const interval = /intervall|turnus|zyklus|rhythmus|\balle\b|pruefabstand|pruefzyklus/.test(n);
  const next = /naechst|faellig|gueltig|\bbis\b|ablauf|termin|wiedervorlage|plakette|\bsoll\b|spaetestens/.test(n);
  const last = /letzt|zuletzt|geprueft|pruefdatum|durchgefuehrt|erledigt|\bam\b|datum der|\bvom\b|\bist\b/.test(n);
  if (/bemerk|notiz|hinweis|kommentar|anmerk|\bpruefer\b|pruefstelle|pruefinstitut|\bfirma\b|ergebnis|\binfo\b/.test(n)) return { field: 'notes', kind: kind || '' };
  if (hours) return { field: interval ? 'interval_hours' : next ? 'due_hours' : 'last_hours', kind: kind || '' };
  if (interval || /^monate?$/.test(n)) return { field: 'interval_months', kind: kind || '' };
  if (kind) return { field: next ? 'due_date' : last ? 'last_date' : 'date?', kind };
  if (/^(art|pruefung|pruefungen|pruefart|pruefungsart|art der pruefung|pruefgegenstand|massnahme|kategorie|pruefung art|pruefthema|leistung|was)$/.test(n)) {
    return { field: 'kind', kind: '' };
  }
  if (next) return { field: 'due_date', kind: '' };
  if (last) return { field: 'last_date', kind: '' };
  if (/^(fz|fzg|fahrzeug|kran|krane|geraet|nr|nummer|inventar|kennzeichen|amtl|kfz|bezeichnung|typ|modell|einheit|objekt|maschine|lkw|anhaenger)/.test(n)
    || /fahrzeug|kennzeichen|kran nr|fz nr|inventar/.test(n)) return { field: 'vehicle', kind: '' };
  if (/^datum$/.test(n)) return { field: 'date?', kind: '' };
  return null;
}

function columnStats(values, vehicles, today) {
  const filled = values.filter((v) => v !== null && v !== undefined && v !== '' && !parseDate(v).empty);
  const share = (fn) => (filled.length ? filled.filter(fn).length / filled.length : 0);
  const dates = filled.map(parseDate).filter((r) => r.date);
  return {
    filled: filled.length,
    date: share((v) => parseDate(v).date),
    number: share((v) => parseNumber(v).value != null),
    kind: share((v) => typeof v === 'string' && kindOf(v)),
    vehicle: share((v) => vehicles.match([v])),
    future: dates.length ? dates.filter((r) => r.date > today).length / dates.length : 0,
  };
}

/** Kopfzeile und Bedeutung der Spalten vorschlagen. */
export function detectLayout(rows, sheetName, vehicles, today = berlinDate()) {
  let headerRow = -1;
  let best = 1;
  for (let i = 0; i < Math.min(20, rows.length); i++) {
    const cls = rows[i].cells.map((c) => (typeof c === 'string' ? classifyHeader(c) : null));
    const score = cls.filter(Boolean).length + (cls.some((c) => c?.field === 'vehicle') ? 1 : 0)
      - rows[i].cells.filter((c) => typeof c === 'string' && parseDate(c).date).length;
    if (score > best) {
      best = score;
      headerRow = i;
    }
  }
  const data = rows.slice(headerRow + 1, headerRow + 301);
  const width = Math.min(MAX_COLS, Math.max(0, ...rows.slice(0, 300).map((r) => r.cells.length)));
  const headers = headerRow >= 0 ? rows[headerRow].cells : [];
  const columns = [];
  for (let c = 0; c < width; c++) {
    const st = columnStats(data.map((r) => r.cells[c] ?? null), vehicles, today);
    let col = typeof headers[c] === 'string' || typeof headers[c] === 'number' ? classifyHeader(String(headers[c])) : null;
    if (col && st.filled) {
      if (col.field === 'date?') col.field = st.future > 0.5 ? 'due_date' : 'last_date';
      if (['last_date', 'due_date'].includes(col.field) && st.date < 0.5) col = null;
      else if (['last_hours', 'due_hours', 'interval_hours'].includes(col.field) && st.number < 0.5) col = null;
      else if (col.field === 'vehicle' && st.vehicle < 0.2 && columns.some((x) => x.field === 'vehicle')) col = null;
    } else if (col?.field === 'date?') col = null;
    if (!col && st.filled) {
      if (st.kind >= 0.6) col = { field: 'kind', kind: '' };
      else if (st.vehicle >= 0.5) col = { field: 'vehicle', kind: '' };
    }
    columns.push(col || { field: '', kind: '' });
  }
  // Ohne erkannte Fahrzeugspalte: die Spalte mit den meisten Treffern nehmen
  if (!columns.some((c) => c.field === 'vehicle')) {
    let bestCol = -1;
    let bestShare = 0.2;
    for (let c = 0; c < width; c++) {
      if (columns[c].field) continue;
      const s = columnStats(data.map((r) => r.cells[c] ?? null), vehicles, today).vehicle;
      if (s > bestShare) {
        bestShare = s;
        bestCol = c;
      }
    }
    if (bestCol >= 0) columns[bestCol] = { field: 'vehicle', kind: '' };
  }
  // Spalten ohne Inhalt nicht zuordnen; je Prüfungsart und Bedeutung zählt nur die erste Spalte
  // (z. B. „HU (TÜV)“ vor einer Hilfsspalte „Start HU (TÜV)“)
  const seen = new Set();
  for (let c = 0; c < width; c++) {
    const col = columns[c];
    if (!col.field || col.field === 'vehicle' || col.field === 'notes') continue;
    if (!data.some((r) => r.cells[c] !== null && r.cells[c] !== undefined && !parseDate(r.cells[c]).empty)) {
      columns[c] = { field: '', kind: '' };
      continue;
    }
    if (!PER_KIND.has(col.field)) continue;
    const key = `${col.field}|${col.kind}`;
    if (seen.has(key)) columns[c] = { field: '', kind: '' };
    else seen.add(key);
  }
  const hasKindCol = columns.some((c) => c.field === 'kind');
  const defaultKind = hasKindCol ? '' : kindOf(sheetName) || '';
  // Eine Zeile je Fahrzeug (Spalten je Prüfung) ohne Spalte „Art“: allgemeine Spalten wie „Nächste Fälligkeit“
  // gehören zu keiner Prüfung und würden nur Fehler erzeugen
  if (!hasKindCol && !defaultKind && columns.some((c) => c.kind)) {
    for (let c = 0; c < width; c++) {
      if (PER_KIND.has(columns[c].field) && columns[c].field !== 'notes' && !columns[c].kind) columns[c] = { field: '', kind: '' };
    }
  }
  return { header_row: headerRow, columns, default_kind: defaultKind };
}

/* ---------- Eingaben prüfen */

export function checkInput(body) {
  const b = body ?? {};
  if (!Array.isArray(b.rows) || b.rows.length > MAX_ROWS) throw new HttpError(400, `Tabelle fehlt oder hat mehr als ${MAX_ROWS} Zeilen.`);
  const rows = b.rows.map((r) => {
    if (!r || !Array.isArray(r.cells) || r.cells.length > MAX_COLS) throw new HttpError(400, 'Ungültige Tabellenzeile.');
    return {
      line: Number.isInteger(r.line) ? r.line : 0,
      cells: r.cells.map((c) => {
        if (c === null || c === undefined) return null;
        if (typeof c === 'number' && Number.isFinite(c)) return c;
        if (typeof c === 'string') return c.slice(0, 1000);
        throw new HttpError(400, 'Ungültiger Zellwert.');
      }),
    };
  });
  const headerRow = Number.isInteger(b.header_row) && b.header_row >= -1 && b.header_row < rows.length ? b.header_row : -1;
  if (!Array.isArray(b.columns) || b.columns.length > MAX_COLS) throw new HttpError(400, 'Spaltenzuordnung fehlt.');
  const columns = b.columns.map((c) => {
    const field = c?.field ?? '';
    const kind = c?.kind ?? '';
    if (!FIELD_KEYS.includes(field)) throw new HttpError(400, 'Ungültige Spaltenzuordnung.');
    if (kind && !KIND_KEYS.includes(kind)) throw new HttpError(400, 'Ungültige Prüfungsart in der Spaltenzuordnung.');
    return { field, kind: PER_KIND.has(field) ? kind : '' };
  });
  const defaultKind = b.default_kind || '';
  if (defaultKind && !KIND_KEYS.includes(defaultKind)) throw new HttpError(400, 'Ungültige Standard-Prüfungsart.');
  if (!columns.some((c) => c.field === 'vehicle')) throw new HttpError(400, 'Bitte eine Spalte als „Fahrzeug“ zuordnen.');
  if (!columns.some((c) => ['last_date', 'due_date', 'last_hours', 'due_hours'].includes(c.field))) {
    throw new HttpError(400, 'Bitte mindestens eine Spalte mit Datum (letzte Prüfung oder nächste Fälligkeit) zuordnen.');
  }
  return { rows, headerRow, columns, defaultKind };
}

/* ---------- Vorschau */

const STORED = ['last_date', 'due_date', 'interval_months', 'last_hours', 'due_hours', 'interval_hours', 'notes'];
const newer = (a, b) => (a || '') > (b || '');

/** Einträge berechnen: neu / ändern / gleich / älter / doppelt / fehler. Nichts wird gespeichert. */
export function buildItems(db, input, { today = berlinDate() } = {}) {
  const { rows, headerRow, columns, defaultKind } = checkInput(input);
  const headers = headerRow >= 0 ? rows[headerRow].cells : [];
  const head = (c) => (headers[c] !== null && headers[c] !== undefined && String(headers[c]).trim() ? String(headers[c]).trim() : `Spalte ${colName(c)}`);
  const vidx = vehicleIndex(db);
  const existing = new Map();
  for (const i of db.prepare('SELECT * FROM inspections ORDER BY id').all()) {
    if (!existing.has(i.vehicle_id)) existing.set(i.vehicle_id, []);
    existing.get(i.vehicle_id).push(i);
  }
  const vehCols = columns.map((c, i) => (c.field === 'vehicle' ? i : -1)).filter((i) => i >= 0);
  const kindCols = columns.map((c, i) => (c.field === 'kind' ? i : -1)).filter((i) => i >= 0);

  // Monatsgenaue Listen: Stehen in einer Fälligkeitsspalte (fast) nur Daten am 1. des Monats (mind. 3, ≥ 80 %), ist der Monat
  // gemeint (wie bei der Prüfplakette) – fällig bis Monatsende, sonst wäre „01.12.“ schon am 2. Dezember überfällig.
  // Einzelne echte Tagesdaten in so einer Spalte bleiben, wie sie sind.
  const monthCols = new Set();
  columns.forEach((c, i) => {
    if (c.field !== 'due_date') return;
    const dates = rows.slice(headerRow + 1).map((r) => parseDate(r.cells[i] ?? null).date).filter(Boolean);
    if (dates.length >= 3 && dates.filter((d) => d.endsWith('-01')).length >= dates.length * 0.8) monthCols.add(i);
  });
  const items = [];
  for (const row of rows.slice(headerRow + 1)) {
    const val = (c) => row.cells[c] ?? null;
    const filled = (c) => val(c) !== null && String(val(c)).trim() !== '';
    const hasData = columns.some((c, i) => PER_KIND.has(c.field) && c.field !== 'notes' && filled(i));
    if (!hasData) continue; // Leer-, Zwischen- und Summenzeilen
    const vTexts = vehCols.filter(filled).map((i) => String(val(i)));
    const vehicle = vTexts.length ? vidx.match(vTexts) : null;
    const base = { line: row.line, vehicle_text: vTexts.join(' · '), warnings: [] };
    if (!vehicle) {
      items.push({ ...base, action: 'fehler', message: vTexts.length ? `Fahrzeug „${vTexts.join(' · ')}“ nicht gefunden` : 'Kein Fahrzeug angegeben' });
      continue;
    }
    base.vehicle = { id: vehicle.id, number: vehicle.number, name: vehicle.name, active: Boolean(vehicle.active) };
    if (!vehicle.active) base.warnings.push('Fahrzeug ist deaktiviert');
    const others = [...new Set(vTexts.map((t) => vidx.match([t])).filter((v) => v && v.id !== vehicle.id).map((v) => v.number))];
    if (others.length) base.warnings.push(`Angaben passen auch zu Fahrzeug ${others.join(', ')} – bitte prüfen`);
    const kindText = kindCols.filter(filled).map((i) => String(val(i)).trim()).join(' ');
    const rowKind = kindText ? kindOf(kindText) || 'sonstiges' : defaultKind || null;
    const rowLabel = kindText && rowKind === 'sonstiges' ? kindText.slice(0, 120) : null;

    const groups = new Map();
    const looseNotes = [];
    const rowWarnings = [];
    columns.forEach((c, i) => {
      if (!PER_KIND.has(c.field) || !filled(i)) return;
      if (c.field === 'notes' && !c.kind) {
        looseNotes.push(String(val(i)).trim());
        return;
      }
      const kind = c.kind || rowKind;
      if (!kind) {
        if (!rowWarnings.includes('kind')) rowWarnings.push('kind');
        return;
      }
      const label = c.kind === 'sonstiges' ? head(i).slice(0, 120) : c.kind ? find(INSPECTION_KINDS, kind).label : rowLabel || find(INSPECTION_KINDS, kind).label;
      const key = `${kind}|${norm(label)}`;
      if (!groups.has(key)) groups.set(key, { kind, label, values: {}, notes: [], warnings: [] });
      const g = groups.get(key);
      if (c.field === 'notes') {
        g.notes.push(String(val(i)).trim());
        return;
      }
      const r = PARSERS[c.field](val(i));
      if (r.error) g.warnings.push(`${head(i)}: „${String(val(i)).slice(0, 40)}“ – ${r.error}, nicht übernommen`);
      else if (!r.empty) {
        let v = r.date ?? r.value;
        if (monthCols.has(i) && v.endsWith('-01')) v = lastOfMonth(Number(v.slice(0, 4)), Number(v.slice(5, 7)));
        if (g.values[c.field] != null && g.values[c.field] !== v) {
          // Zwei Spalten derselben Bedeutung: das spätere Datum bzw. die größere Zahl gilt
          if (v > g.values[c.field]) g.values[c.field] = v;
        } else g.values[c.field] = v;
      }
    });
    // Bemerkung „HU: Rep.; UVV SK: …“ → Teil je Prüfung; Teile ohne Präfix gelten für alle Prüfungen der Zeile
    const generalNotes = [];
    for (const note of looseNotes) {
      for (const part of note.split(/\s*;\s*/).filter(Boolean)) {
        const m = /^([^:]{1,25}):\s*(.+)$/.exec(part);
        const k = m && kindOf(m[1]);
        const target = k && [...groups.values()].find((g) => g.kind === k);
        if (target) target.notes.push(m[2]);
        else if (k) continue; // Prüfung steht nicht in der Zeile (z. B. „entfällt“)
        else generalNotes.push(part);
      }
    }
    if (rowWarnings.includes('kind') && !groups.size) {
      items.push({ ...base, action: 'fehler', message: 'Art der Prüfung fehlt (Spalte „Art der Prüfung“ zuordnen oder Standard-Art wählen)' });
      continue;
    }
    for (const g of groups.values()) {
      if (!VALUE_FIELDS.some((f) => g.values[f] != null)) {
        if (g.warnings.length) items.push({ ...base, kind: g.kind, label: g.label, action: 'fehler', message: g.warnings.join('; '), warnings: [...base.warnings] });
        continue;
      }
      const notes = [...g.notes, ...generalNotes].join(' · ').slice(0, 2000);
      items.push(evaluate({ ...base, warnings: [...base.warnings, ...g.warnings] }, g, notes, existing.get(vehicle.id) || [], today));
    }
  }

  // Mehrfach in der Liste: der neueste Eintrag zählt
  const byKey = new Map();
  for (const it of items) {
    if (it.action === 'fehler') continue;
    const key = `${it.vehicle.id}|${it.existing_id ?? `${it.kind}|${norm(it.label)}`}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, it);
      continue;
    }
    const stamp = (x) => x.values.last_date || x.values.due_date || '';
    const [keep, drop] = stamp(it) > stamp(prev) ? [it, prev] : [prev, it];
    drop.action = 'doppelt';
    drop.message = `Steht mehrfach in der Liste (Zeile ${keep.line}) – der neuere Eintrag zählt`;
    byKey.set(key, keep);
  }

  const counts = { neu: 0, aendern: 0, gleich: 0, aelter: 0, doppelt: 0, fehler: 0 };
  for (const it of items) counts[it.action]++;
  return { items, counts, rows: rows.length - headerRow - 1 };
}

function evaluate(base, g, notes, existingList, today) {
  const preset = find(INSPECTION_KINDS, g.kind);
  const v = { ...g.values };
  const warnings = base.warnings;
  if (v.last_date && v.last_date > today) {
    warnings.push(`Letzte Prüfung ${v.last_date.split('-').reverse().join('.')} liegt in der Zukunft – nicht übernommen (ist es die nächste Fälligkeit?)`);
    delete v.last_date;
  }
  const same = existingList.filter((e) => e.kind === g.kind && (g.kind !== 'sonstiges' || norm(e.label) === norm(g.label)));
  const ex = same.find((e) => norm(e.label) === norm(g.label)) || same[0] || null;

  const intervalMonths = v.interval_months ?? ex?.interval_months ?? preset.months ?? null;
  const intervalHours = v.interval_hours ?? ex?.interval_hours ?? preset.hours ?? null;
  const target = {
    last_date: v.last_date ?? null,
    due_date: v.due_date ?? (v.last_date && intervalMonths ? addMonths(v.last_date, intervalMonths) : null),
    interval_months: v.interval_months ?? (ex ? null : preset.months ?? null),
    last_hours: v.last_hours ?? null,
    due_hours: v.due_hours ?? (v.last_hours != null && intervalHours ? v.last_hours + intervalHours : null),
    interval_hours: v.interval_hours ?? (ex ? null : preset.hours ?? null),
    notes: notes || null,
  };
  const item = { ...base, kind: g.kind, label: ex ? ex.label : g.label, values: target, existing_id: ex?.id ?? null, changes: [] };

  if (!ex) {
    if (!target.due_date && target.due_hours == null) {
      return { ...item, action: 'fehler', message: 'Keine Fälligkeit ableitbar – nächste Fälligkeit oder Intervall fehlt' };
    }
    return { ...item, action: 'neu' };
  }
  if ((target.last_date && ex.last_date && target.last_date < ex.last_date)
    || (!target.last_date && target.due_date && ex.due_date && ex.last_date && target.due_date < ex.due_date)) {
    return { ...item, action: 'aelter', message: `In der App steht ein neuerer Stand (letzte Prüfung ${fmt(ex.last_date)}, fällig ${fmt(ex.due_date)})` };
  }
  for (const f of STORED) {
    let to = target[f];
    if (to === null || to === undefined) continue;
    if (f === 'notes') {
      if (ex.notes && ex.notes.includes(to)) continue;
      to = ex.notes ? `${ex.notes}\n${to}`.slice(0, 2000) : to;
    }
    if (ex[f] !== to) item.changes.push({ field: f, from: ex[f], to });
  }
  if (!item.changes.length) return { ...item, action: 'gleich' };
  return { ...item, action: 'aendern' };
}
const fmt = (ymd) => (ymd ? ymd.split('-').reverse().join('.') : '–');

/* ---------- Übernehmen und rückgängig */

export function applyImport(db, input, user, { fileName = '', sheet = '', today = berlinDate() } = {}) {
  const preview = buildItems(db, input, { today });
  const todo = preview.items.filter((i) => i.action === 'neu' || i.action === 'aendern');
  if (!todo.length) throw new HttpError(400, 'Es gibt nichts zu übernehmen – alle Einträge sind schon aktuell oder fehlerhaft.');
  const now = nowIso();
  const undo = { at: now, created: [], updated: [] };
  const insert = db.prepare(`INSERT INTO inspections (vehicle_id, kind, label, interval_months, interval_hours, due_date, due_hours,
      last_date, last_hours, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let importId;
  db.transaction(() => {
    for (const it of todo) {
      const v = it.values;
      if (it.action === 'neu') {
        const info = insert.run(it.vehicle.id, it.kind, it.label, v.interval_months, v.interval_hours, v.due_date, v.due_hours,
          v.last_date, v.last_hours, v.notes ?? '', user.id, now, now);
        undo.created.push(Number(info.lastInsertRowid));
      } else {
        const before = db.prepare('SELECT * FROM inspections WHERE id = ?').get(it.existing_id);
        const fields = Object.fromEntries(it.changes.map((c) => [c.field, c.to]));
        const keys = Object.keys(fields);
        const reset = 'due_date' in fields || 'due_hours' in fields ? ', notified_stage = 0' : '';
        db.prepare(`UPDATE inspections SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ?${reset} WHERE id = ?`)
          .run(...keys.map((k) => fields[k]), now, it.existing_id);
        undo.updated.push({ id: it.existing_id, before: Object.fromEntries([...STORED, 'notified_stage', 'updated_at'].map((k) => [k, before[k]])) });
      }
    }
    importId = Number(db.prepare(`INSERT INTO inspection_imports (file_name, sheet, created_count, updated_count, undo, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(String(fileName).slice(0, 200), String(sheet).slice(0, 100), undo.created.length, undo.updated.length,
      JSON.stringify(undo), user.id, now).lastInsertRowid);
  })();
  return { id: importId, created: undo.created.length, updated: undo.updated.length, skipped: preview.items.length - todo.length, counts: preview.counts };
}

export function listImports(db, limit = 10) {
  return db.prepare(`SELECT i.id, i.file_name, i.sheet, i.created_count, i.updated_count, i.created_at, i.undone_at,
      u.display_name AS created_by, w.display_name AS undone_by
    FROM inspection_imports i JOIN users u ON u.id = i.created_by LEFT JOIN users w ON w.id = i.undone_by
    ORDER BY i.id DESC LIMIT ?`).all(limit);
}

/** Import zurücknehmen. Fristen, die seitdem geändert oder als erledigt gebucht wurden, bleiben unangetastet. */
export function undoImport(db, importId, user) {
  const imp = db.prepare('SELECT * FROM inspection_imports WHERE id = ?').get(importId);
  if (!imp) throw notFound('Import');
  if (imp.undone_at) throw new HttpError(409, 'Dieser Import wurde bereits rückgängig gemacht.');
  const undo = JSON.parse(imp.undo);
  const r = { removed: 0, restored: 0, kept: 0 };
  db.transaction(() => {
    for (const iid of undo.created) {
      const row = db.prepare('SELECT updated_at, (SELECT COUNT(*) FROM inspection_log WHERE inspection_id = ?) AS logs FROM inspections WHERE id = ?').get(iid, iid);
      if (!row) continue;
      if (row.updated_at !== undo.at || row.logs) {
        r.kept++;
        continue;
      }
      db.prepare('DELETE FROM inspections WHERE id = ?').run(iid);
      r.removed++;
    }
    for (const u of undo.updated) {
      const row = db.prepare('SELECT updated_at FROM inspections WHERE id = ?').get(u.id);
      if (!row) continue;
      if (row.updated_at !== undo.at) {
        r.kept++;
        continue;
      }
      const keys = Object.keys(u.before);
      db.prepare(`UPDATE inspections SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => u.before[k]), u.id);
      r.restored++;
    }
    db.prepare('UPDATE inspection_imports SET undone_at = ?, undone_by = ? WHERE id = ?').run(nowIso(), user.id, imp.id);
  })();
  return r;
}

/** Vorlage zum Ausfüllen (CSV, öffnet sich in Excel). */
export function templateCsv(db) {
  const v = db.prepare('SELECT number, name FROM vehicles WHERE active = 1 ORDER BY number COLLATE NOCASE LIMIT 3').all();
  const ex = v.length ? v : [{ number: '1012', name: 'Liebherr LTM 1110' }];
  const lines = [
    'Fahrzeug;Prüfung;Letzte Prüfung;Nächste Fälligkeit;Intervall (Monate);Bemerkung',
    `${ex[0].number};UVV;15.03.2026;;12;Sachkundiger Müller`,
    `${ex[0].number};HU;;03/2027;;`,
  ];
  if (ex[1]) lines.push(`${ex[1].number};Prüfung durch Sachverständigen;10.11.2025;;48;`);
  return `﻿${lines.join('\r\n')}\r\n`;
}
