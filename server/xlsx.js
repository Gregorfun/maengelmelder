// Tabellen einlesen: Excel (.xlsx) und CSV – ohne Fremdbibliothek.
// Ergebnis je Blatt: { name, rows: [{ line, cells }] }; Zellen sind Text, Zahl oder Datum als „JJJJ-MM-TT“.
// Alte .xls-Dateien (Binärformat) werden mit einem verständlichen Hinweis abgelehnt.
import zlib from 'node:zlib';
import { HttpError } from './http.js';
import { parseCsv } from './fleet.js';

const MAX_UNZIPPED = 60 * 1024 * 1024; // Schutz gegen „Zip-Bomben“
export const MAX_ROWS = 5000;
export const MAX_COLS = 80;

/** Einträge eines ZIP-Archivs (nur „stored“ und „deflate“, kein ZIP64 – reicht für Excel-Dateien). */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new HttpError(400, 'Die Datei ist keine gültige Excel-Datei (.xlsx).');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new HttpError(400, 'Die Excel-Datei ist beschädigt.');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    total += usize;
    if (total > MAX_UNZIPPED) throw new HttpError(400, 'Die Excel-Datei ist zu groß.');
    entries.set(name.replace(/^\//, ''), { method, csize, usize, local });
  }
  return {
    has: (name) => entries.has(name),
    text(name) {
      const e = entries.get(name);
      if (!e) return null;
      if (buf.readUInt32LE(e.local) !== 0x04034b50) throw new HttpError(400, 'Die Excel-Datei ist beschädigt.');
      const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
      const raw = buf.subarray(start, start + e.csize);
      let out;
      if (e.method === 0) out = raw;
      else if (e.method === 8) {
        try {
          out = zlib.inflateRawSync(raw, { maxOutputLength: Math.min(MAX_UNZIPPED, e.usize + 1024) });
        } catch {
          throw new HttpError(400, 'Die Excel-Datei ist beschädigt oder zu groß.');
        }
      } else throw new HttpError(400, 'Die Excel-Datei verwendet eine unbekannte Komprimierung.');
      return out.toString('utf8');
    },
  };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function xmlText(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return ENT[e.toLowerCase()] ?? m;
  }).replace(/_x([0-9A-F]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}

const attr = (s, name) => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(s);
  return m ? xmlText(m[1]) : null;
};

/** Text eines <si>/<is>-Elements (Formatierungsläufe zusammengesetzt, Lautschrift <rPh> ausgelassen). */
function richText(xml) {
  const noPh = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let s = '';
  for (const m of noPh.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) s += xmlText(m[1]);
  return s;
}

// Eingebaute Excel-Zahlenformate, die ein Datum darstellen
const BUILTIN_DATE = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(code) {
  const c = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase();
  return /[dy]/.test(c) || (/m/.test(c) && !/[hs]/.test(c) && /[\/.-]/.test(c));
}

/** Für jeden Zellstil (Index in cellXfs): ist es ein Datumsformat? */
function dateStyles(xml) {
  if (!xml) return [];
  const custom = new Map();
  for (const m of xml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const id = Number(attr(m[1], 'numFmtId'));
    custom.set(id, isDateFormat(attr(m[1], 'formatCode') || ''));
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!xfs) return [];
  return [...xfs[1].matchAll(/<xf\b([^>]*?)\/?>/g)].map((m) => {
    const id = Number(attr(m[1], 'numFmtId') || 0);
    return custom.has(id) ? custom.get(id) : BUILTIN_DATE.has(id);
  });
}

/** Excel-Seriennummer → „JJJJ-MM-TT“ (1900er-System; 1904er bei Mac-Dateien). */
export function serialToYmd(serial, date1904 = false) {
  const days = Math.floor(serial) + (date1904 ? 1462 : 0);
  const ms = Date.UTC(1899, 11, 30) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] || '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function readSheet(xml, shared, dates, date1904) {
  const rows = [];
  let lineGuess = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const line = Number(attr(rm[1], 'r')) || lineGuess + 1;
    lineGuess = line;
    if (!rm[2]) continue;
    const cells = [];
    let colGuess = -1;
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r');
      const col = ref ? colIndex(ref) : colGuess + 1;
      colGuess = col;
      if (col < 0 || col >= MAX_COLS || !cm[2]) continue;
      const t = attr(cm[1], 't') || 'n';
      const v = /<v>([\s\S]*?)<\/v>/.exec(cm[2]);
      let value = null;
      if (t === 's') value = v ? shared[Number(v[1])] ?? '' : '';
      else if (t === 'inlineStr') value = richText(cm[2]);
      else if (t === 'str' || t === 'e') value = v ? xmlText(v[1]) : '';
      else if (t === 'b') value = v && v[1] === '1' ? 'WAHR' : 'FALSCH';
      else if (t === 'd') value = v ? xmlText(v[1]).slice(0, 10) : null;
      else if (v) {
        const num = Number(v[1]);
        if (Number.isFinite(num)) {
          const style = Number(attr(cm[1], 's') || 0);
          value = dates[style] && num > 0 && num < 2_958_466 ? serialToYmd(num, date1904) : num;
        }
      }
      if (typeof value === 'string') value = value.trim();
      if (value === null || value === '') continue;
      cells[col] = value;
    }
    if (!cells.length) continue;
    for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = null;
    rows.push({ line, cells });
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

export function readXlsx(buf) {
  const zip = unzip(buf);
  const wb = zip.text('xl/workbook.xml');
  if (!wb) throw new HttpError(400, 'Die Datei ist keine Excel-Arbeitsmappe (.xlsx).');
  const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);
  const rels = new Map();
  for (const m of (zip.text('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    rels.set(attr(m[1], 'Id'), attr(m[1], 'Target'));
  }
  const ssXml = zip.text('xl/sharedStrings.xml') || '';
  const shared = [...ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\s*\/>/g)].map((m) => (m[1] ? richText(m[1]).trim() : ''));
  const dates = dateStyles(zip.text('xl/styles.xml'));

  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    if (attr(m[1], 'state') === 'hidden' || attr(m[1], 'state') === 'veryHidden') continue;
    const target = rels.get(attr(m[1], 'r:id'));
    if (!target) continue;
    const file = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    const xml = zip.text(file);
    if (xml == null) continue;
    sheets.push({ name: attr(m[1], 'name') || `Blatt ${sheets.length + 1}`, rows: readSheet(xml, shared, dates, date1904) });
  }
  if (!sheets.length) throw new HttpError(400, 'In der Excel-Datei wurde kein Tabellenblatt gefunden.');
  return sheets;
}

/** CSV aus Excel: UTF-8 oder Windows-1252 (deutsches Excel speichert „CSV (Trennzeichen-getrennt)“ so). */
export function readCsvBuffer(buf, name = 'CSV') {
  let s = buf.toString('utf8');
  if (s.includes('�')) s = new TextDecoder('windows-1252').decode(buf);
  const rows = parseCsv(s)
    .map((r) => ({ line: r.line, cells: r.cells.slice(0, MAX_COLS).map((c) => (c.trim() === '' ? null : c.trim())) }))
    .filter((r) => r.cells.some((c) => c !== null))
    .slice(0, MAX_ROWS);
  return [{ name, rows }];
}

/** Datei nach Inhalt erkennen und einlesen. */
export function readTable(buf, fileName = '') {
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
    const sheets = readXlsx(buf);
    return sheets;
  }
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0xd0cf11e0) {
    throw new HttpError(400, 'Das ist eine alte Excel-Datei (.xls). Bitte in Excel „Datei → Speichern unter → Excel-Arbeitsmappe (.xlsx)“ wählen und die neue Datei hochladen.');
  }
  if (/\.(ods|numbers|pdf|docx?)$/i.test(fileName)) {
    throw new HttpError(400, 'Bitte eine Excel-Datei (.xlsx) oder CSV-Datei hochladen.');
  }
  if (buf.subarray(0, 4096).includes(0)) throw new HttpError(400, 'Die Datei ist weder eine Excel- (.xlsx) noch eine CSV-Datei.');
  return readCsvBuffer(buf, fileName.replace(/\.[^.]+$/, '') || 'CSV');
}
