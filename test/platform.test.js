// Abgleich mit der Werkstatt-Plattform und Fahrzeugakte/Fahrzeugseite.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import { codesInText, decodeCopyValue, measuringPoint, syncPlatform } from '../server/legacy.js';

const row = (...cells) => cells.map((c) => (c === null ? '\\N' : String(c).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t'))).join('\t');
const copy = (table, cols, rows) => `COPY public.${table} (${cols}) FROM stdin;\n${rows.map((r) => row(...r)).join('\n')}${rows.length ? '\n' : ''}\\.\n\n`;

function makeDump(file) {
  const sql = `-- PostgreSQL database dump\nSET statement_timeout = 0;\n\n${[
    copy('locations', 'id, name', [[1, 'Werkstatt Krefeld']]),
    copy('vehicles', 'id, type, manufacturer, license_plate, vin, year_built, location_id, notes', [
      ['1003', 'LTM 1090-4.2', 'Liebherr', 'SO-FB 1092', 'WLH0001', 2018, 1, 'Werksnummer 089292'],
      ['004', 'GMK 5120 L', 'Grove', 'SO-FB 4004', null, 2025, 1, null],
      ['410', '1A Ballast Anhänger', 'Hilse', 'KR-FB 126', null, 2004, 1, null],
      ['656', 'VW Caddy BF3', 'VW', 'SO-FB 656', null, 2017, 1, null],
    ]),
    copy('repairs', 'id, vehicle_id, date, description, parts, labor_hours, mileage_km, operating_hours, source, report_id, import_key, description_html', [
      [1, '1003', '2025-03-04', 'Hydraulikpumpe getauscht', 'Pumpe HP-1', '6.50', 48200, '5120.0', 'import', null, 'k1', '<p>Hydraulikpumpe <b>getauscht</b></p><script>alert(1)</script>'],
      [2, '1003', '2024-11-02', 'Bremse hinten links', null, null, null, null, 'import', null, 'k2', null],
    ]),
    copy('vehicle_data_sheets', 'id, vehicle_id, title, source_file, rows_json, imported_at, html', [
      [1, '1003', 'Wartungsdaten', 'datenblatt.docx', '[["Motoröl","15W-40"]]', '2026-11-01 10:00:00+00', null],
    ]),
    copy('vehicle_documents', 'id, vehicle_id, kind, title, doc_date, stored_name, original_name', [
      [1, '1003', 'einsatzbericht', 'Einsatzbericht Liebherr', '2024-01-30', 'abc.pdf', 'bericht.pdf'],
    ]),
    copy('archived_defect_lists', 'id, vehicle_id, list_date, title, text, html, source_file', [
      [1, '1003', '2023-05-01', 'Mängelliste Mai', 'Hydraulik undicht\tStütze', '<table><tr><td onclick="x()">Hydraulik</td></tr></table>', 'liste.docx'],
    ]),
    copy('knowledge_error_codes', 'id, crane_model, code, short_text, long_text, connector, sheet, lsb_address, lsb_key, source_file', [
      [1, 'LTM1090-4.2', '1A486C', 'LSB-BSE1: Geber Stütze fehlerhaft', 'Messpunkt A361.X4:9 O-52.A2 prüfen', 'X4', '52', 'LSB1 Adr. 3', 'LSB1-3', 'x.json'],
      [2, 'LTM1060-3.1', '1A486C', 'anderes Modell', null, null, null, null, null, 'y.json'],
    ]),
    copy('knowledge_components', 'id, crane_model, wagon, bmk, area, group_name, title, description, lsb_address, lsb_key, source_file', [
      [1, 'LTM1090-4.2', 'oberwagen', 'A361', 'Kabine', null, null, 'Steuergerät Stützen\nLSB A Adr.', 'LSB1 Adr. 3', 'LSB1-3', 'b.json'],
    ]),
    copy('knowledge_messages', 'id, crane_model, title, details, remedy, page_no, source_file', [
      [1, 'GMK5120L', 'Hydrauliköltemperatur zu hoch', 'Öl über 90 °C', 'Kühler reinigen', 12, 'ccs.pdf'],
    ]),
    copy('knowledge_pages', 'id, crane_model, document, document_title, page_no, text, source_file, sheet_key', [
      [10, 'LTM1090-4.2', 'schaltplan', 'Schaltplan Elektrik', 1, 'ÜBERSICHT KABINE\nA361', 's.pdf', 'O-51'],
      [11, 'LTM1090-4.2', 'schaltplan', 'Schaltplan Elektrik', 2, 'STÜTZEN STEUERUNG\nA361 X4', 's.pdf', 'O-52'],
      [12, 'LTM1090-4.2', 'schaltplan-1003', 'Schaltplan Elektrik (#1003)', 1, 'STÜTZEN 1003\nA361', 's2.pdf', 'O-52'],
      [13, 'LTM1090-4.2', 'betriebsanleitung', 'Betriebsanleitung', 1, 'Abstützung ausfahren: Druck prüfen', 'b.pdf', null],
      [14, 'Schulung', 'liebherr-lenkung', 'Liebherr Schulung Lenkung', 1, 'Lenkung Grundlagen', 'l.pdf', null],
      [15, 'GMK5120L', 'stoermeldungen', 'CCS Warn- und Störmeldungen', 12, 'Hydrauliköltemperatur', 'ccs.pdf', null],
    ]),
  ].join('')}`;
  fs.writeFileSync(file, zlib.gzipSync(sql));
}

/** Minimales einseitiges PDF (für die Seitenbilder). */
function makePdf(file) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>'];
  const stream = '0 0 1 rg 10 10 50 50 re f';
  objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  fs.writeFileSync(file, out);
}

let dir; let db; let server; let base; let config;
const jar = {};
async function req(who, method, url, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (jar[who]) headers.Cookie = jar[who];
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, type, data: type.includes('json') ? await res.json() : null };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-platform-'));
  const backups = path.join(dir, 'backups');
  const uploads = path.join(dir, 'uploads');
  fs.mkdirSync(backups);
  fs.mkdirSync(path.join(uploads, 'handbuch', 'LTM1090-4.2'), { recursive: true });
  makeDump(path.join(backups, 'db-20261201023001.sql.gz'));
  makePdf(path.join(uploads, 'handbuch', 'LTM1090-4.2', 'schaltplan-1003.pdf'));
  config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4', PLATFORM_BACKUP_DIR: backups, PLATFORM_UPLOAD_DIR: uploads });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['f1', 'fahrer'], ['f2', 'fahrer'], ['w1', 'werkstatt']]) {
    await createUser(db, config, { username: u, display_name: u, role: r, password: 'passwort-123' });
  }
  db.prepare(`UPDATE users SET role = 'werkstattleiter' WHERE role = 'werkstatt'`).run();
  const app = createApp({ config, db, logger: { log() {}, error: console.error } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['f1', 'f2', 'w1']) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Hilfsfunktionen', () => {
  test('COPY-Werte, Fehlercodes, Messpunkt', () => {
    assert.equal(decodeCopyValue('\\N'), null);
    assert.equal(decodeCopyValue('a\\tb\\nc\\\\d'), 'a\tb\nc\\d');
    assert.deepEqual(codesInText('Display zeigt 1a486c und 123456 km'), ['1A486C']);
    assert.deepEqual(measuringPoint('A361.X4:9 O-52.A2'), {
      component: 'A361', connector: 'X4', pin: '9', wagon: 'Oberwagen', sheet: '52', field: 'A2', sheet_key: 'O-52',
    });
  });
});

describe('Abgleich', () => {
  test('übernimmt Fahrzeuge, Historie und Wissensdaten', async () => {
    const r = await syncPlatform(db, { source: config.platformBackupDir, logger: {} });
    assert.equal(r.counts.vehicles, 4);
    assert.equal(r.counts.pages, 6);
    const types = Object.fromEntries(db.prepare('SELECT number, type FROM vehicles').all().map((v) => [v.number, v.type]));
    assert.deepEqual(types, { 1003: 'kran', '004': 'kran', 410: 'anhaenger', 656: 'pkw' });
    const v = db.prepare(`SELECT * FROM vehicles WHERE number = '1003'`).get();
    assert.equal(v.name, 'Liebherr LTM 1090-4.2');
    assert.equal(v.location, 'Werkstatt Krefeld');
    assert.equal(db.prepare('SELECT text FROM legacy_defect_lists').pluck().get(), 'Hydraulik undicht\tStütze');
  });

  test('erneuter Abgleich ersetzt die Kopie und lässt Kategorie unverändert', async () => {
    db.prepare(`UPDATE vehicles SET type = 'lkw' WHERE number = '656'`).run();
    const r = await syncPlatform(db, { source: config.platformBackupDir, logger: {} });
    assert.equal(r.fleet.created.length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) FROM legacy_repairs').pluck().get(), 2);
    assert.equal(db.prepare(`SELECT type FROM vehicles WHERE number = '656'`).pluck().get(), 'lkw');
  });
});

describe('Fahrzeugseite und Fahrzeugakte', () => {
  let vid;
  let orderId;
  test('QR-Inhalt der Plattform wird erkannt', async () => {
    const r = await req('f1', 'GET', `/api/vehicles/lookup?nr=${encodeURIComponent('1003|LTM 1090-4.2|SO-FB 1092')}`);
    assert.equal(r.status, 200);
    vid = r.data.vehicle.id;
    const u = await req('f1', 'GET', `/api/vehicles/lookup?nr=${encodeURIComponent('http://x/?v=004')}`);
    assert.equal(u.data.vehicle.number, '004');
    assert.equal((await req('f1', 'GET', '/api/vehicles/lookup?nr=999')).status, 404);
  });

  test('Fahrer sieht alle offenen Mängel des Fahrzeugs samt Termin – fremde ohne Fotos/Begründung', async () => {
    const m = await req('f2', 'POST', '/api/reports', { vehicle_id: vid, areas: ['hydraulik'], readiness: 'eingeschraenkt', description: 'Display zeigt 1A486C, Stütze geht nicht' });
    assert.equal(m.status, 201);
    const o = await req('w1', 'POST', `/api/reports/${m.data.report.id}/order`, {});
    orderId = o.data.order.id;
    const p = await req('w1', 'PATCH', `/api/orders/${orderId}`, { planned_date: '2026-12-03', status: 'wartet_teile' });
    assert.equal(p.data.order.planned_date, '2026-12-03');

    const s = await req('f1', 'GET', `/api/vehicles/${vid}/status`);
    assert.equal(s.status, 200);
    assert.equal(s.data.reports.length, 1);
    const rep = s.data.reports[0];
    assert.equal(rep.progress, 'wartet_teile');
    assert.equal(rep.order.planned_date, '2026-12-03');
    assert.equal(rep.mine, false);
    assert.equal(rep.reporter, undefined);
    assert.deepEqual(rep.files, []);
    assert.equal((await req('f2', 'GET', `/api/vehicles/${vid}/status`)).data.reports[0].mine, true);
  });

  test('Fahrer hat keinen Zugriff auf die Fahrzeugakte', async () => {
    for (const url of ['file', 'history', 'kb/errors', 'kb/schematic', 'datasheets']) {
      assert.equal((await req('f1', 'GET', `/api/vehicles/${vid}/${url}`)).status, 403, url);
    }
    assert.equal((await req('f1', 'GET', '/api/kb/pages/10')).status, 403);
  });

  test('Akte: Übersicht, Historie, Datenblatt', async () => {
    const f = await req('w1', 'GET', `/api/vehicles/${vid}/file`);
    assert.deepEqual(f.data.models, ['LTM1090-4.2']);
    assert.equal(f.data.schematic.document, 'schaltplan-1003'); // fahrzeugeigener Plan
    assert.equal(f.data.counts.repairs, 2);
    assert.equal(f.data.counts.orders_open, 1);
    assert.equal(f.data.area_stats[0].area, 'hydraulik');
    const h = await req('w1', 'GET', `/api/vehicles/${vid}/history?q=hydraulik`);
    assert.equal(h.data.orders.length, 1);
    assert.equal(h.data.repairs.length, 1);
    assert.equal(h.data.defect_lists.length, 1);
    const rep = await req('w1', 'GET', `/api/vehicles/${vid}/repairs/1`);
    assert.match(rep.data.repair.description_html, /getauscht/);
    const ds = await req('w1', 'GET', `/api/vehicles/${vid}/datasheets`);
    assert.deepEqual(ds.data.datasheets[0].rows, [['Motoröl', '15W-40']]);
  });

  test('Fehlercodes: aus offener Meldung erkannt, mit Messpunkt, Bauteil und Schaltplan-Blatt', async () => {
    const e = await req('w1', 'GET', `/api/vehicles/${vid}/kb/errors`);
    assert.deepEqual(e.data.mentioned, ['1A486C']);
    assert.equal(e.data.errors.length, 1); // nur das passende Modell
    const err = e.data.errors[0];
    assert.equal(err.measuring_point.sheet_key, 'O-52');
    assert.equal(err.components[0].bmk, 'A361');
    assert.equal(err.components[0].name, 'Steuergerät Stützen');
    assert.equal(err.diagram_page_id, 12); // Blatt im fahrzeugeigenen Plan
    const q = await req('w1', 'GET', `/api/vehicles/${vid}/kb/errors?q=stütze`);
    assert.equal(q.data.errors.length, 1);
  });

  test('Schaltplan, Bauteile, Handbuch-Volltextsuche, Seiten', async () => {
    const s = await req('w1', 'GET', `/api/vehicles/${vid}/kb/schematic`);
    assert.deepEqual(s.data.sheets.map((x) => x.sheet_key), ['O-52']);
    assert.equal(s.data.sheets[0].title, 'STÜTZEN 1003');
    assert.equal(s.data.schematic.has_pdf, true);
    const c = await req('w1', 'GET', `/api/vehicles/${vid}/kb/components?q=A36`);
    assert.equal(c.data.components.length, 1);
    const docs = await req('w1', 'GET', `/api/vehicles/${vid}/kb/docs`);
    const names = docs.data.documents.map((d) => d.document);
    assert.ok(!names.includes('liebherr-lenkung')); // Schulung hat eine eigene Rubrik
    const tr = await req('w1', 'GET', '/api/kb/training');
    assert.deepEqual(tr.data.groups.map((g) => [g.maker, g.documents.map((d) => d.document)]), [['Liebherr', ['liebherr-lenkung']]]);
    const ts = await req('w1', 'GET', '/api/kb/training/search?q=Grundlagen');
    assert.equal(ts.data.hits.length, 1);
    assert.ok(!names.includes('schaltplan')); // ersetzt durch schaltplan-1003
    const hit = await req('w1', 'GET', `/api/vehicles/${vid}/kb/search?q=abstutzung`); // ohne Umlaut
    assert.equal(hit.data.hits.length, 1);
    assert.match(hit.data.hits[0].snippet, /\u0001/);
    const page = await req('w1', 'GET', '/api/kb/pages/11');
    assert.equal(page.data.page.prev_id, 10);
    assert.equal(page.data.page.next_id, null);
  });

  test('Seitenbild aus dem Original-PDF (pdftoppm)', async (t) => {
    try {
      execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' });
    } catch {
      t.skip('pdftoppm nicht installiert');
      return;
    }
    const img = await fetch(`${base}/api/kb/pages/12/image`, { headers: { Cookie: jar.w1 } });
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    const buf = Buffer.from(await img.arrayBuffer());
    assert.equal(buf.subarray(1, 4).toString(), 'PNG');
    const none = await fetch(`${base}/api/kb/pages/13/image`, { headers: { Cookie: jar.w1 } });
    assert.equal(none.status, 404); // kein PDF für die Betriebsanleitung
  });

  test('Anhänger und PKW haben keine Herstellerdaten, aber eine Akte', async () => {
    const id410 = db.prepare(`SELECT id FROM vehicles WHERE number = '410'`).pluck().get();
    const f = await req('w1', 'GET', `/api/vehicles/${id410}/file`);
    assert.equal(f.status, 200);
    assert.deepEqual(f.data.models, []);
    assert.equal(f.data.schematic, null);
    assert.deepEqual((await req('w1', 'GET', `/api/vehicles/${id410}/kb/docs`)).data.documents, []);
  });
});
