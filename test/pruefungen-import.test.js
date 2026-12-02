// Excel-Import der Prüffristen: Datei lesen, Spalten erkennen, Vorschau, Übernehmen, Rückgängig, Rechte.
// Die .xlsx-Testdateien wurden mit openpyxl erzeugt (fixtures/prueffristen-erzeugen.py), also unabhängig vom eigenen Leser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import { readTable } from '../server/xlsx.js';
import { buildItems, classifyHeader, detectLayout, kindOf, parseDate, parseInterval, parseNumber, vehicleIndex } from '../server/inspection-import.js';
import { INSPECTION_KINDS } from '../public/js/constants.js';

const FIX = path.join(import.meta.dirname, 'fixtures');
const LISTE = fs.readFileSync(path.join(FIX, 'prueffristen-liste.xlsx'));
const MATRIX = fs.readFileSync(path.join(FIX, 'prueffristen-matrix.xlsx'));
const FZLISTE = fs.readFileSync(path.join(FIX, 'prueffristen-fahrzeugliste.xlsx'));

let dir; let db; let server; let base; let config;
const jar = {};
async function req(who, method, url, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (jar[who]) headers.Cookie = jar[who];
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
}
const fileForm = (buf, name) => {
  const fd = new FormData();
  fd.append('file', new Blob([buf]), name);
  return fd;
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-pruefimport-'));
  config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['m1', 'mechaniker'], ['w1', 'werkstatt'], ['w2', 'werkstatt'], ['a1', 'admin'], ['d1', 'dispo']]) {
    await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' });
  }
  const now = new Date().toISOString();
  const ins = db.prepare('INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)');
  for (const [n, name, plate, type] of [
    ['004', 'Grove GMK 5120 L', 'SO-FB 4004', 'kran'], ['008', 'Liebherr LTC 1050-3.1', 'SO-FB 2008', 'kran'],
    ['020', 'Grove GMK 3060 L', 'SO-FB 3020', 'kran'], ['044', 'Liebherr LTM 1130-5.1', 'SO-FB 2044', 'kran'],
    ['050', 'Liebherr LTM 1250-5.1', 'SO-FB 4050', 'kran'], ['1012', 'Liebherr LTM 1110-5.1', 'SO-FB 1012', 'kran'],
    ['1030', 'Liebherr LTM 1090-4.2', 'SO-FB 2030', 'kran'], ['1036', 'Liebherr LTM 1060-3.1', 'SO-FB 1036', 'kran'],
    ['240', 'LKW MAN TGS', 'SO-FB 240', 'lkw'],
  ]) ins.run(n, name, plate, type, now, now);
  const app = createApp({ config, db, logger: { log() {}, error: console.error } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['m1', 'w1', 'w2', 'a1', 'd1']) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Werte und Spalten erkennen', () => {
  test('Datumsformate', () => {
    assert.equal(parseDate('15.03.2026').date, '2026-03-15');
    assert.equal(parseDate('5.3.26').date, '2026-03-05');
    assert.equal(parseDate('2026-03-15').date, '2026-03-15');
    assert.equal(parseDate('03/2027').date, '2027-03-31'); // Plakettenmonat = Monatsende
    assert.equal(parseDate('02.28').date, '2028-02-29');
    assert.equal(parseDate(46096).date, '2026-03-15'); // Excel-Seriennummer
    assert.equal(parseDate('geprüft 12.03.2025 TÜV Süd').date, '2025-03-12');
    assert.ok(parseDate('-').empty);
    assert.ok(parseDate('entfällt').empty);
    assert.ok(parseDate('31.02.2026').error);
    assert.ok(parseDate('ca. März').error);
  });
  test('Zahlen und Intervalle', () => {
    assert.equal(parseNumber('1.234').value, 1234);
    assert.equal(parseNumber('1.234,5').value, 1234.5);
    assert.equal(parseNumber('5000 Bh').value, 5000);
    assert.equal(parseInterval('12 Monate').value, 12);
    assert.equal(parseInterval('4 Jahre').value, 48);
    assert.equal(parseInterval('halbjährlich').value, 6);
    assert.equal(parseInterval('jährlich').value, 12);
    assert.equal(parseInterval(24).value, 24);
  });
  test('Prüfungsarten – auch die eigenen Vorlagen-Bezeichnungen', () => {
    for (const k of INSPECTION_KINDS) assert.equal(kindOf(k.label), k.key, k.label);
    assert.equal(kindOf('UVV'), 'uvv');
    assert.equal(kindOf('HU/AU'), 'hu');
    assert.equal(kindOf('TÜV'), 'hu');
    assert.equal(kindOf('SV-Prüfung'), 'sachverstaendiger');
    assert.equal(kindOf('Sachverständigenprüfung'), 'sachverstaendiger');
    assert.equal(kindOf('UVV Ladekran'), 'ladekran');
    assert.equal(kindOf('Fahrtschreiber'), 'tacho');
    assert.equal(kindOf('Abgasuntersuchung'), null);
  });
  test('Spaltenüberschriften', () => {
    assert.deepEqual(classifyHeader('Fzg.-Nr.'), { field: 'vehicle', kind: '' });
    assert.deepEqual(classifyHeader('Kennzeichen'), { field: 'vehicle', kind: '' });
    assert.deepEqual(classifyHeader('Prüfung'), { field: 'kind', kind: '' });
    assert.deepEqual(classifyHeader('letzte Prüfung'), { field: 'last_date', kind: '' });
    assert.deepEqual(classifyHeader('nächste Prüfung'), { field: 'due_date', kind: '' });
    assert.deepEqual(classifyHeader('HU fällig'), { field: 'due_date', kind: 'hu' });
    assert.deepEqual(classifyHeader('UVV geprüft am'), { field: 'last_date', kind: 'uvv' });
    assert.deepEqual(classifyHeader('Wartung Bh fällig'), { field: 'due_hours', kind: 'wartung' });
    assert.deepEqual(classifyHeader('Intervall'), { field: 'interval_months', kind: '' });
    assert.deepEqual(classifyHeader('Bemerkung'), { field: 'notes', kind: '' });
    assert.equal(classifyHeader('Spalte1'), null);
  });
});

describe('Excel lesen und Vorschau', () => {
  test('Liste: Titelzeilen übersprungen, Datumszellen erkannt, „004“ als Zahl gefunden', () => {
    const [s, ...rest] = readTable(LISTE, 'liste.xlsx');
    assert.equal(rest.length, 0, 'ausgeblendetes Blatt wird ignoriert');
    assert.equal(s.name, 'Prüffristen 2026');
    const sug = detectLayout(s.rows, s.name, vehicleIndex(db), '2026-12-02');
    assert.equal(s.rows[sug.header_row].line, 4);
    // „Bezeichnung“ zählt mit als Fahrzeugspalte, weil die Namen hier eindeutig sind – die Nummer hat beim Abgleich Vorrang
    assert.deepEqual(sug.columns.map((c) => c.field), ['vehicle', 'vehicle', 'kind', 'last_date', 'due_date', 'interval_months', 'notes']);
    const r = buildItems(db, { rows: s.rows, ...sug }, { today: '2026-12-02' });
    assert.deepEqual(r.counts, { neu: 6, aendern: 0, gleich: 0, aelter: 0, doppelt: 0, fehler: 2 });
    const by = (line) => r.items.find((i) => i.line === line);
    assert.equal(by(5).vehicle.number, '004');
    assert.equal(by(5).values.due_date, '2027-03-15');
    assert.equal(by(5).values.notes, 'Sachkundiger Müller');
    assert.equal(by(6).values.interval_months, 48);
    assert.equal(by(7).values.due_date, '2027-03-31');
    assert.equal(by(9).vehicle.number, '1030', 'über Kennzeichen gefunden');
    assert.equal(by(10).action, 'fehler');
    assert.match(by(10).message, /9999/);
    assert.equal(by(11).kind, 'sonstiges');
    assert.equal(by(11).label, 'Abgasuntersuchung');
    assert.equal(by(12).action, 'fehler');
    assert.match(by(12).message, /ca\. März/);
  });

  test('Matrix: eine Zeile je Fahrzeug, Spalten je Prüfung', () => {
    const [s] = readTable(MATRIX, 'matrix.xlsx');
    const sug = detectLayout(s.rows, s.name, vehicleIndex(db), '2026-12-02');
    assert.equal(sug.header_row, 0);
    assert.deepEqual(sug.columns.slice(2, 7), [
      { field: 'last_date', kind: 'uvv' }, { field: 'due_date', kind: 'hu' }, { field: '', kind: '' },
      { field: 'due_date', kind: 'tacho' }, { field: 'due_hours', kind: 'wartung' }]);
    const r = buildItems(db, { rows: s.rows, ...sug }, { today: '2026-12-02' });
    const for008 = r.items.filter((i) => i.vehicle?.number === '008');
    assert.deepEqual(for008.map((i) => i.kind).sort(), ['hu', 'tacho', 'uvv', 'wartung']);
    assert.equal(for008.find((i) => i.kind === 'hu').values.due_date, '2027-05-31');
    assert.equal(for008.find((i) => i.kind === 'wartung').values.due_hours, 12500);
    assert.equal(r.items.find((i) => i.line === 3).vehicle.number, '044', 'Kennzeichen in Klammern');
    assert.equal(r.items.find((i) => i.line === 4).values.last_date, '2026-02-12', 'Text-Datum „12.02.26“');
    const future = r.items.find((i) => i.line === 5);
    assert.equal(future.action, 'fehler');
    assert.match(future.warnings.join(), /Zukunft/);
  });

  test('Fahrzeugliste: „entfällt“, Hilfsspalten ignoriert, Bemerkung je Prüfung', () => {
    const [s] = readTable(FZLISTE, 'fz.xlsx');
    const sug = detectLayout(s.rows, s.name, vehicleIndex(db), '2026-12-02');
    const hdr = s.rows[sug.header_row].cells;
    const mapped = Object.fromEntries(sug.columns.map((c, i) => [hdr[i], c.field ? `${c.field}${c.kind ? `:${c.kind}` : ''}` : '']));
    assert.equal(mapped['UVV SK'], '', 'nur „entfällt“ = keine Daten');
    assert.equal(mapped['UVV SV'], 'due_date:sachverstaendiger');
    assert.equal(mapped['Start HU (TÜV)'], '', 'Hilfsspalte doppelt zur Spalte „HU (TÜV)“');
    assert.equal(mapped['Nächste Fälligkeit'], '', 'ohne Prüfungsart nicht zuordenbar');
    const r = buildItems(db, { rows: s.rows, ...sug }, { today: '2026-12-02' });
    assert.deepEqual(r.counts, { neu: 4, aendern: 0, gleich: 0, aelter: 0, doppelt: 0, fehler: 1 });
    const k1030 = Object.fromEntries(r.items.filter((i) => i.vehicle?.number === '1030').map((i) => [i.kind, i.values]));
    assert.deepEqual(Object.keys(k1030).sort(), ['hu', 'sachverstaendiger', 'sp']);
    assert.equal(k1030.hu.notes, 'Rep.');
    assert.equal(k1030.sachverstaendiger.notes, 'Prüfer Schmidt');
    assert.equal(k1030.sp.notes, null);
    assert.equal(r.items.filter((i) => i.vehicle?.number === '240').length, 1);
  });

  test('Monatsgenaue Fälligkeiten (immer der 1.) gelten bis Monatsende', () => {
    const rows = [{ line: 1, cells: ['Fahrzeug', 'HU', 'SP'] },
      { line: 2, cells: ['004', '2026-12-01', '2027-01-15'] }, { line: 3, cells: ['008', '2027-02-01', '2027-03-01'] },
      { line: 4, cells: ['020', '2027-04-01', '2027-05-01'] }, { line: 5, cells: ['044', '2027-06-01', null] },
      { line: 6, cells: ['050', '2027-11-10', null] }];
    const columns = [{ field: 'vehicle' }, { field: 'due_date', kind: 'hu' }, { field: 'due_date', kind: 'sp' }];
    const r = buildItems(db, { rows, header_row: 0, columns }, { today: '2026-12-02' });
    const due = (n, k) => r.items.find((i) => i.vehicle.number === n && i.kind === k).values.due_date;
    assert.equal(due('004', 'hu'), '2026-12-31');
    assert.equal(due('020', 'hu'), '2027-04-30');
    assert.equal(due('050', 'hu'), '2027-11-10', 'einzelnes Tagesdatum in monatsgenauer Spalte bleibt');
    assert.equal(due('004', 'sp'), '2027-01-15', 'Spalte mit echten Tagesdaten bleibt tagesgenau');
    assert.equal(due('008', 'sp'), '2027-03-01');
  });

  test('CSV aus deutschem Excel (Windows-1252, Semikolon)', () => {
    const csv = Buffer.from('Fahrzeug;Prüfung;nächste Fälligkeit\r\n240;SP;15.06.2027\r\n', 'latin1');
    const [s] = readTable(csv, 'liste.csv');
    assert.equal(s.rows[0].cells[1], 'Prüfung');
    const sug = detectLayout(s.rows, s.name, vehicleIndex(db));
    const r = buildItems(db, { rows: s.rows, ...sug });
    assert.equal(r.counts.neu, 1);
    assert.equal(r.items[0].kind, 'sp');
  });

  test('Alte .xls und kaputte Dateien werden verständlich abgelehnt', () => {
    assert.throws(() => readTable(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'alt.xls'), /\.xlsx/);
    assert.throws(() => readTable(Buffer.from('PK\u0003\u0004kaputt'), 'x.xlsx'), /gültige Excel/);
  });
});

describe('Über die API', () => {
  let read;
  test('Nur Werkstatt und Admin dürfen importieren', async () => {
    for (const u of ['m1', 'd1']) {
      const r = await req(u, 'POST', '/api/inspections/import/read', fileForm(LISTE, 'liste.xlsx'));
      assert.equal(r.status, 403, u);
    }
    assert.equal((await req('d1', 'GET', '/api/inspections/import/vorlage.csv')).status, 403);
  });

  test('Datei lesen liefert Blätter und Vorschlag', async () => {
    const r = await req('w1', 'POST', '/api/inspections/import/read', fileForm(LISTE, 'Prüffristen.xlsx'));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.file_name, 'Prüffristen.xlsx');
    assert.equal(r.data.sheets.length, 1);
    read = r.data.sheets[0];
    assert.equal(read.suggestion.columns[0].field, 'vehicle');
  });

  test('Vorschau speichert nichts, Übernehmen legt an', async () => {
    const body = { rows: read.rows, ...read.suggestion, file_name: 'Prüffristen.xlsx', sheet: read.name };
    const p = await req('w1', 'POST', '/api/inspections/import/preview', body);
    assert.equal(p.status, 200);
    assert.equal(p.data.counts.neu, 6);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inspections').get().n, 0);
    const a = await req('w1', 'POST', '/api/inspections/import/apply', body);
    assert.equal(a.status, 200, JSON.stringify(a.data));
    assert.equal(a.data.result.created, 6);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inspections').get().n, 6);
    // Zweites Mal: alles unverändert → nichts zu tun
    const again = await req('w2', 'POST', '/api/inspections/import/apply', body);
    assert.equal(again.status, 400);
    assert.match(again.data.error, /nichts zu übernehmen/);
  });

  test('Neuerer Stand aktualisiert, älterer Stand wird nicht zurückgeschrieben', async () => {
    const cols = [{ field: 'vehicle' }, { field: 'kind' }, { field: 'last_date' }];
    const mk = (d) => ({ rows: [{ line: 1, cells: ['Fahrzeug', 'Prüfung', 'Letzte'] }, { line: 2, cells: ['004', 'UVV', d] }], header_row: 0, columns: cols });
    const older = await req('w1', 'POST', '/api/inspections/import/preview', mk('2025-03-15'));
    assert.equal(older.data.items[0].action, 'aelter');
    const newer = await req('w1', 'POST', '/api/inspections/import/apply', mk('2026-09-01'));
    assert.equal(newer.data.result.updated, 1);
    const row = db.prepare(`SELECT i.* FROM inspections i JOIN vehicles v ON v.id = i.vehicle_id WHERE v.number = '004' AND kind = 'uvv'`).get();
    assert.equal(row.last_date, '2026-09-01');
    assert.equal(row.due_date, '2027-09-01');
    assert.equal(row.notes, 'Sachkundiger Müller', 'Notiz bleibt erhalten');
  });

  test('Rückgängig: letzter Import setzt zurück, erster löscht – außer seitdem Geändertes', async () => {
    const list = await req('w1', 'GET', '/api/inspections/imports');
    assert.equal(list.data.imports.length, 2);
    const [second, first] = list.data.imports;
    assert.equal(first.created_count, 6);
    assert.equal(first.created_by, 'Name w1');

    const u1 = await req('w2', 'POST', `/api/inspections/imports/${second.id}/undo`);
    assert.deepEqual(u1.data.result, { removed: 0, restored: 1, kept: 0 });
    const uvv = db.prepare(`SELECT i.* FROM inspections i JOIN vehicles v ON v.id = i.vehicle_id WHERE v.number = '004' AND kind = 'uvv'`).get();
    assert.equal(uvv.last_date, '2026-03-15');
    assert.equal((await req('w2', 'POST', `/api/inspections/imports/${second.id}/undo`)).status, 409);

    // Eine Frist aus dem ersten Import wird danach von Hand erledigt → bleibt beim Rückgängigmachen erhalten
    const hu = db.prepare(`SELECT i.id FROM inspections i JOIN vehicles v ON v.id = i.vehicle_id WHERE v.number = '1012' AND kind = 'hu'`).get();
    const done = await req('a1', 'POST', `/api/inspections/${hu.id}/done`, { done_date: '2026-11-30', result: 'ok', next_due_date: '2027-11-30' });
    assert.equal(done.status, 200);
    const u2 = await req('a1', 'POST', `/api/inspections/imports/${first.id}/undo`);
    assert.deepEqual(u2.data.result, { removed: 5, restored: 0, kept: 1 });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inspections').get().n, 1);
  });

  test('Vorlage und Fehlerfälle', async () => {
    const v = await req('w1', 'GET', '/api/inspections/import/vorlage.csv');
    assert.equal(v.status, 200);
    assert.match(v.data, /Fahrzeug;Prüfung;Letzte Prüfung;Nächste Fälligkeit/);
    const xls = await req('w1', 'POST', '/api/inspections/import/read', fileForm(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), 'alt.xls'));
    assert.equal(xls.status, 400);
    assert.match(xls.data.error, /Speichern unter/);
    const noVeh = await req('w1', 'POST', '/api/inspections/import/preview', { rows: [], header_row: -1, columns: [{ field: 'due_date' }] });
    assert.equal(noVeh.status, 400);
    assert.match(noVeh.data.error, /Fahrzeug/);
    const bad = await req('w1', 'POST', '/api/inspections/import/preview', { rows: [], header_row: -1, columns: [{ field: 'vehicle' }, { field: 'due_date', kind: 'quatsch' }] });
    assert.equal(bad.status, 400);
  });
});
