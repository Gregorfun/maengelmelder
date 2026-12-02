// „Hochzeit“ mit der Werkstatt-Plattform: Übernahme, Dispo mit Terminen, Pflege der Akte,
// Konten mit Argon2-Passwort, KI-Vorschlag (mit Test-Client) und Telegram-Hilfen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { argon2id } from 'hash-wasm';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import { syncPlatform } from '../server/legacy.js';
import { pgTime, takeOver } from '../server/takeover.js';
import { paginate, printable } from '../server/dispo-pdf.js';
import { callTelegram } from '../server/telegram.js';

const cell = (c) => (c === null ? '\\N' : String(c).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t'));
const copy = (table, cols, rows) => `COPY public.${table} (${cols}) FROM stdin;\n${rows.map((r) => r.map(cell).join('\t')).join('\n')}${rows.length ? '\n' : ''}\\.\n\n`;

async function makeDump(file, { extraReport = false } = {}) {
  const hash = await argon2id({
    password: 'Plattform-Passwort-1', salt: new Uint8Array(16).fill(7), parallelism: 1, iterations: 2, memorySize: 1024, hashLength: 32, outputType: 'encoded',
  });
  const reports = [
    [6, 'MUSTER', '2026-12-01 08:00:00+00', 'K. Beispiel', 'Ölverlust am Abstützzylinder', 'Hydraulik', 'in_bearbeitung', null, null, null, null, 'eingeschraenkt', 1200, '3456.5', 'Hof', 1, null],
    [7, 'MUSTER', '2026-11-30 08:00:00+00', null, 'Fehler 1DCD17 Unterspannung', 'Elektrik', 'neu', null, null, null, 2, null, null, null, null, null, null],
    [10, 'MUSTER', '2026-11-24 08:00:00+00', 'M. Muster', 'Druckluftverlust', 'Bremsen', 'erledigt', '2026-11-25 10:00:00+00', 'Ventil getauscht', null, null, 'nicht', null, null, null, null, null],
  ];
  if (extraReport) reports.push([11, '1003', '2026-11-30 11:00:00+00', null, 'Neu nach der ersten Übernahme', 'Motor', 'neu', null, null, null, null, 'kann_warten', null, null, null, null, null]);
  const sql = [
    copy('locations', 'id, name', [[1, 'Werkstatt Krefeld']]),
    copy('vehicles', 'id, type, manufacturer, license_plate, vin, year_built, location_id, notes, category', [
      ['1003', 'LTM 1090-4.2', 'Liebherr', 'SO-FB 1092', null, 2018, 1, null, 'kran'],
      ['MUSTER', 'LTM 1100-5.2', 'Liebherr', 'KR-XX 1', null, 2020, 1, null, 'kran'],
      ['410', 'Ballast Anhänger', 'Hilse', 'KR-FB 126', null, 2004, 1, null, 'anhaenger'],
    ]),
    copy('repairs', 'id, vehicle_id, date, description, parts, labor_hours, mileage_km, operating_hours, source, report_id, import_key, description_html', [
      [1, '1003', '2025-03-04', 'Hydraulikpumpe getauscht', 'Pumpe', '6.50', 48200, null, 'import', null, 'k1', '<p>Hydraulikpumpe</p>'],
    ]),
    copy('vehicle_data_sheets', 'id, vehicle_id, title, source_file, rows_json, imported_at, html', [
      [1, '1003', 'Wartungsdaten', 'd.docx', '[["Motoröl","15W-40"]]', '2026-11-01 10:00:00+00', '<table><tr><td>Motoröl</td></tr></table>'],
    ]),
    copy('vehicle_documents', 'id, vehicle_id, kind, title, doc_date, stored_name, original_name', []),
    copy('archived_defect_lists', 'id, vehicle_id, list_date, title, text, html, source_file', []),
    copy('knowledge_error_codes', 'id, crane_model, code, short_text, long_text, connector, sheet, lsb_address, lsb_key, source_file', [
      [1, 'LTM1100-5.2', '1DCD17', 'Unterspannung', 'Messpunkt A12.X1:3 O-10.B1 prüfen', null, null, null, null, 'x'],
    ]),
    copy('knowledge_components', 'id, crane_model, wagon, bmk, area, group_name, title, description, lsb_address, lsb_key, source_file', []),
    copy('knowledge_messages', 'id, crane_model, title, details, remedy, page_no, source_file', []),
    copy('knowledge_pages', 'id, crane_model, document, document_title, page_no, text, source_file, sheet_key', [
      [5, 'LTM1100-5.2', 'betriebsanleitung', 'Betriebsanleitung', 1, 'Batterie prüfen', 'b.pdf', null],
    ]),
    copy('users', 'id, name, email, password_hash, location_id, is_active, telegram_chat_id, is_admin, role', [
      [2, 'G. Machuletz', 'g.machuletz@example.de', hash, 1, 't', '123456', 't', 'werkstatt'],
      [3, 'D. Ispo', 'dispo@example.de', hash, 1, 't', null, 'f', 'dispo'],
    ]),
    copy('work_orders', 'id, number, vehicle_id, title, status, mechanic_id, expected_date, closing_report, created_at, created_by_id, closed_at', [
      [1, 'WA-26-0001', 'MUSTER', 'Abstützzylinder abdichten', 'wartet_teile', 2, '2026-12-05', null, '2026-12-01 09:00:00+00', 2, null],
    ]),
    copy('work_order_events', 'id, order_id, created_at, user_name, text', [[1, 1, '2026-12-01 09:00:00+00', 'G. Machuletz', 'Auftrag aus Meldung 6 erstellt']]),
    copy('work_order_times', 'id, order_id, mechanic_id, work_date, hours, note, created_at', [[1, 1, 2, '2026-12-01', '1.50', 'Fehlersuche', '2026-12-01 10:00:00+00']]),
    copy('work_order_materials', 'id, order_id, name, quantity, unit, created_at', [[1, 1, 'Dichtsatz', '1.00', 'Satz', '2026-12-01 10:00:00+00']]),
    copy('defect_reports', 'id, vehicle_id, created_at, reporter, description, category, status, closed_at, closing_report, api_client, reporter_id, readiness, mileage_km, operating_hours, place, order_id, reject_reason', reports),
    copy('report_photos', 'id, report_id, stored_name, original_name, content_type, size_bytes', []),
    copy('dispo_requests', 'id, vehicle_id, created_by_id, created_at, header_json, body, photo_ids, duration_days, duration_hours, note, status', [
      [1, 'MUSTER', 2, '2026-12-01 09:30:00+00', '{"datum":"01.12.2026","id_nr":"MUSTER"}', '1. Ölverlust', '', '2.0', null, 'dringend', 'offen'],
    ]),
    copy('appointments', 'id, request_id, start_date, end_date, start_time, end_time, note, status, created_by_id, created_at', [
      [1, 1, '2026-12-08', '2026-12-09', null, null, 'Halle 2', 'vorschlag', 3, '2026-12-01 10:00:00+00'],
    ]),
  ].join('');
  fs.writeFileSync(file, zlib.gzipSync(`-- PostgreSQL database dump\n${sql}`));
}

let dir; let db; let server; let base; let config;
const fakeAi = {
  calls: [],
  beta: {
    messages: {
      create: async (params) => {
        fakeAi.calls.push(params);
        return {
          model: 'claude-opus-5-5',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: JSON.stringify({
            zusammenfassung: 'Vermutlich Batterie', ursachen: [{ ursache: 'Batterie schwach', wahrscheinlichkeit: 'hoch', begruendung: 'Unterspannung morgens' }],
            pruefschritte: ['Ruhespannung messen'], teile: ['Batterie 12 V'], sicherheit: [], wiederholung: '',
          }) }],
        };
      },
    },
  },
};

class Client {
  constructor() { this.cookie = ''; }

  async req(method, url, body, { raw = false } = {}) {
    const headers = { Accept: 'application/json', Origin: base };
    if (this.cookie) headers.Cookie = this.cookie;
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + url, { method, headers, body: payload });
    for (const c of res.headers.getSetCookie()) this.cookie = c.split(';')[0];
    if (raw) return res;
    return { status: res.status, data: await res.json().catch(() => null) };
  }

  get(u) { return this.req('GET', u); }
  post(u, b) { return this.req('POST', u, b); }
  patch(u, b) { return this.req('PATCH', u, b); }
  del(u) { return this.req('DELETE', u); }

  async login(username, password = 'Test-Passwort-1') {
    const r = await this.post('/api/auth/login', { username, password });
    assert.equal(r.status, 200, `Login ${username}: ${JSON.stringify(r.data)}`);
    return r;
  }
}

const ws = new Client();
const dispo = new Client();
const driver = new Client();

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-hochzeit-'));
  fs.mkdirSync(path.join(dir, 'backups'));
  await makeDump(path.join(dir, 'backups', 'db-20261201100000.sql.gz'));
  config = readConfig({
    DATA_DIR: path.join(dir, 'data'), BCRYPT_ROUNDS: '4', BASE_URL: 'http://localhost', PLATFORM_BACKUP_DIR: path.join(dir, 'backups'),
    PLATFORM_UPLOAD_DIR: path.join(dir, 'uploads-platform'), ANTHROPIC_API_KEY: 'test-key',
  });
  fs.mkdirSync(config.dataDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, role] of [['ws', 'werkstatt'], ['dispo1', 'dispo'], ['fahrer', 'fahrer']]) {
    await createUser(db, config, { username: u, display_name: u, role, password: 'Test-Passwort-1', must_change_password: false });
    if (role === 'werkstatt') db.prepare("UPDATE users SET role = 'werkstattleiter' WHERE username = ?").run(u);
  }
  server = createApp({ config, db, logger: { log() {}, error() {}, warn() {} }, aiClient: fakeAi }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  config.baseUrl = base;
});

after(() => {
  server?.close();
  db?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Übernahme der Werkstatt-Plattform', () => {
  test('übernimmt Fahrzeuge, Akte, Benutzer, Meldungen, Aufträge und Dispo', async () => {
    const s = await takeOver(db, { source: path.join(dir, 'backups'), config, copyFiles: false, logger: {} });
    assert.equal(s.first, true);
    assert.equal(s.vehicles.created.length, 3);
    assert.equal(db.prepare(`SELECT type FROM vehicles WHERE number = '410'`).pluck().get(), 'anhaenger');
    assert.equal(s.repairs, 1);
    assert.equal(s.users, 2);
    assert.equal(s.reports, 3);
    assert.equal(s.orders, 1);
    assert.equal(s.dispo, 1);
    assert.equal(s.appointments, 1);

    const g = db.prepare(`SELECT * FROM users WHERE email = 'g.machuletz@example.de'`).get();
    assert.equal(g.username, 'g.machuletz');
    assert.equal(g.role, 'admin');
    assert.equal(g.telegram_chat_id, '123456');
    assert.equal(db.prepare(`SELECT role FROM users WHERE email = 'dispo@example.de'`).pluck().get(), 'dispo');

    const order = db.prepare('SELECT * FROM orders').get();
    assert.match(order.number, /^WA-26-\d{4}$/);
    assert.equal(order.status, 'wartet_teile');
    assert.equal(order.planned_date, '2026-12-05');
    assert.equal(order.mechanic_id, g.id);
    assert.equal(db.prepare('SELECT COUNT(*) FROM time_entries WHERE order_id = ?').pluck().get(order.id), 1);
    assert.equal(db.prepare('SELECT COUNT(*) FROM materials WHERE order_id = ?').pluck().get(order.id), 1);
    assert.ok(db.prepare('SELECT text FROM order_events WHERE order_id = ?').pluck().all(order.id).some((t) => t.includes('WA-26-0001')));

    const reps = db.prepare('SELECT r.*, (SELECT area FROM report_areas WHERE report_id = r.id) AS area FROM reports r ORDER BY r.id').all();
    const linked = reps.find((r) => r.order_id === order.id);
    assert.equal(linked.status, 'auftrag');
    assert.equal(linked.readiness, 'eingeschraenkt');
    assert.equal(linked.area, 'hydraulik');
    assert.match(linked.description, /gemeldet von K\. Beispiel/);
    const elektrik = reps.find((r) => r.area === 'elektrik');
    assert.equal(elektrik.status, 'neu');
    assert.equal(elektrik.reporter_id, g.id);
    assert.equal(reps.find((r) => r.area === 'bremsen').status, 'behoben');

    const appt = db.prepare('SELECT * FROM appointments').get();
    assert.equal(appt.status, 'vorschlag');
    assert.equal(appt.note, 'Halle 2');
    assert.ok(db.prepare('SELECT taken_over_at FROM legacy_sync').pluck().get());
  });

  test('zweiter Lauf holt nur Neues und überschreibt keine Änderungen', async () => {
    db.prepare(`UPDATE legacy_repairs SET description = 'im Melder geändert' WHERE platform_id = 1`).run();
    db.prepare(`UPDATE vehicles SET plate = 'NEU-1' WHERE number = '1003'`).run();
    fs.rmSync(path.join(dir, 'backups', 'db-20261201100000.sql.gz'));
    await makeDump(path.join(dir, 'backups', 'db-20261201120000.sql.gz'), { extraReport: true });
    const s = await takeOver(db, { source: path.join(dir, 'backups'), config, copyFiles: false, logger: {} });
    assert.equal(s.first, false);
    assert.equal(s.reports, 1);
    assert.equal(s.orders + s.users + s.dispo + s.repairs, 0);
    assert.equal(db.prepare('SELECT description FROM legacy_repairs WHERE platform_id = 1').pluck().get(), 'im Melder geändert');
    assert.equal(db.prepare(`SELECT plate FROM vehicles WHERE number = '1003'`).pluck().get(), 'NEU-1');
    assert.equal(db.prepare('SELECT COUNT(*) FROM reports').pluck().get(), 4);
  });

  test('alter Abgleich verweigert nach der Übernahme', async () => {
    await assert.rejects(() => syncPlatform(db, { source: path.join(dir, 'backups'), logger: {} }), /bereits übernommen/);
  });

  test('Konto aus der Plattform meldet sich mit altem Passwort an (danach bcrypt)', async () => {
    const c = new Client();
    await c.login('g.machuletz', 'Plattform-Passwort-1');
    assert.match(db.prepare(`SELECT password_hash FROM users WHERE username = 'g.machuletz'`).pluck().get(), /^\$2[aby]\$/);
    await c.login('g.machuletz', 'Plattform-Passwort-1');
    const bad = await new Client().post('/api/auth/login', { username: 'dispo', password: 'falsch-falsch' });
    assert.equal(bad.status, 401);
  });

  test('pgTime versteht PostgreSQL-Zeitstempel', () => {
    assert.equal(pgTime('2026-12-01 09:01:01.3956+00'), '2026-12-01T09:01:01.395Z');
    assert.equal(pgTime(null), null);
  });
});

describe('Dispo: Bericht, Terminvorschlag, Bestätigung', () => {
  let vehicle; let reportId; let orderId; let requestId;

  before(async () => {
    await ws.login('ws');
    await dispo.login('dispo1');
    await driver.login('fahrer');
    vehicle = db.prepare(`SELECT * FROM vehicles WHERE number = '1003'`).get();
    const r = await driver.post('/api/reports', { vehicle_id: vehicle.id, areas: ['motor'], readiness: 'eingeschraenkt', description: 'Motor springt nicht an', odometer_km: 51234 });
    assert.equal(r.status, 201);
    reportId = r.data.report.id;
    const o = await ws.post(`/api/reports/${reportId}/order`, {});
    orderId = o.data.order.id;
  });

  test('Rollen: Dispo sieht nur Dispo-Bereich, Fahrer gar nicht', async () => {
    assert.equal((await dispo.get('/api/reports/inbox')).status, 403);
    assert.equal((await dispo.get(`/api/vehicles/${vehicle.id}/file`)).status, 403);
    assert.equal((await dispo.post('/api/reports', { vehicle_id: vehicle.id, areas: ['motor'], readiness: 'nicht', description: 'xyz' })).status, 403);
    assert.equal((await driver.get('/api/dispo')).status, 403);
    assert.equal((await dispo.get('/api/dispo')).status, 200);
    assert.equal((await dispo.get('/api/dispo/form/1')).status, 403);
  });

  test('Formular ist aus den offenen Meldungen vorausgefüllt', async () => {
    const f = await ws.get(`/api/dispo/form/${vehicle.id}`);
    assert.equal(f.status, 200);
    assert.equal(f.data.header.id_nr, '1003');
    assert.equal(f.data.header.km_stand, '51.234');
    assert.match(f.data.body, /^\d\. \d\d\.\d\d\.\d{4} – Motor \/ Antrieb: Motor springt nicht an$/m);
  });

  test('Nur-PDF liefert die ausgefüllte Firmenvorlage', async () => {
    const res = await ws.req('POST', '/api/dispo/pdf', { vehicle_id: vehicle.id, header: { id_nr: '1003', name: 'Jürgen Groß' }, body: 'Zeile\n'.repeat(60) }, { raw: true });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  });

  test('Übergabe verlangt eine Dauer', async () => {
    const r = await ws.post('/api/dispo', { vehicle_id: vehicle.id, header: {}, body: '1. Motor' });
    assert.equal(r.status, 400);
  });

  test('Übergabe → Vorschlag der Dispo → Bestätigung setzt den Termin für den Fahrer', async () => {
    const h = await ws.post('/api/dispo', { vehicle_id: vehicle.id, header: { id_nr: '1003' }, body: '1. Motor springt nicht an', duration_days: 2, note: 'eilig' });
    assert.equal(h.status, 201);
    requestId = h.data.request.id;
    assert.equal(h.data.request.duration, '2 Tage');
    assert.equal((await dispo.get('/api/dispo/counts')).data.dispo >= 1, true);

    assert.equal((await ws.post(`/api/dispo/${requestId}/appointments`, { start_date: '2026-12-10' })).status, 403);
    const bad = await dispo.post(`/api/dispo/${requestId}/appointments`, { start_date: '2026-12-10', end_date: '2026-12-09' });
    assert.equal(bad.status, 400);
    const p = await dispo.post(`/api/dispo/${requestId}/appointments`, { start_date: '2026-12-10', start_time: '07:00', note: 'Halle 1' });
    assert.equal(p.status, 201);
    const appt = p.data.request.appointments[0];
    assert.equal(appt.end_date, '2026-12-11'); // aus der Dauer (2 Tage)
    assert.equal((await ws.get('/api/dispo/counts')).data.werkstatt >= 1, true);

    assert.equal((await dispo.post(`/api/dispo/appointments/${appt.id}`, { action: 'bestaetigen' })).status, 403);
    const c = await ws.post(`/api/dispo/appointments/${appt.id}`, { action: 'bestaetigen' });
    assert.equal(c.status, 200);
    assert.equal(c.data.request.status, 'terminiert');
    assert.equal(c.data.orders_updated, 1);
    assert.equal(db.prepare('SELECT planned_date FROM orders WHERE id = ?').pluck().get(orderId), '2026-12-10');

    const st = await driver.get(`/api/vehicles/${vehicle.id}/status`);
    assert.equal(st.data.reports.find((x) => x.id === reportId).order.planned_date, '2026-12-10');

    const cal = await dispo.get('/api/dispo/calendar?month=2026-12');
    assert.ok(cal.data.appointments.some((a) => a.request_id === requestId && a.status === 'bestaetigt'));
    const pdf = await dispo.req('GET', `/api/dispo/${requestId}/pdf`, undefined, { raw: true });
    assert.equal(pdf.status, 200);
  });

  test('Neuer Auftrag zu einer Meldung des Berichts übernimmt den bestätigten Termin', async () => {
    const r = await driver.post('/api/reports', { vehicle_id: vehicle.id, areas: ['bremsen'], readiness: 'kann_warten', description: 'Bremse quietscht' });
    // Bericht neu übergeben, damit die Meldung dazugehört, und bestätigen
    const h = await ws.post('/api/dispo', { vehicle_id: vehicle.id, header: {}, body: 'Bremse', duration_hours: 3 });
    const p = await dispo.post(`/api/dispo/${h.data.request.id}/appointments`, { start_date: '2026-12-15' });
    await ws.post(`/api/dispo/appointments/${p.data.request.appointments[0].id}`, { action: 'bestaetigen' });
    const o = await ws.post(`/api/reports/${r.data.report.id}/order`, {});
    assert.equal(db.prepare('SELECT planned_date FROM orders WHERE id = ?').pluck().get(o.data.order.id), '2026-12-15');
  });

  test('Ablehnen öffnet den Bericht wieder; Werkstatt kann erledigen', async () => {
    const q = (await ws.get(`/api/dispo/${requestId}`)).data.request;
    const r = await ws.post(`/api/dispo/appointments/${q.confirmed.id}`, { action: 'ablehnen' });
    assert.equal(r.data.request.status, 'offen');
    const d = await ws.post(`/api/dispo/${requestId}/status`, { status: 'erledigt' });
    assert.equal(d.data.request.status, 'erledigt');
    assert.ok((await dispo.get('/api/dispo?status=abgeschlossen')).data.requests.some((x) => x.id === requestId));
  });
});

describe('Pflege der Fahrzeugakte', () => {
  let vehicle;
  before(() => { vehicle = db.prepare(`SELECT * FROM vehicles WHERE number = '1003'`).get(); });

  test('Historie: anlegen, ändern (Word-Fassung entfällt), löschen', async () => {
    const c = await ws.post(`/api/vehicles/${vehicle.id}/repairs`, { date: '2026-11-30', description: 'Ölwechsel Motor', labor_hours: 1.5 });
    assert.equal(c.status, 201);
    assert.equal(c.data.repair.source, 'hand');
    const imported = db.prepare('SELECT id FROM legacy_repairs WHERE platform_id = 1').pluck().get();
    const p = await ws.patch(`/api/vehicles/${vehicle.id}/repairs/${imported}`, { description: 'neu formuliert' });
    assert.equal(p.data.repair.description_html, null);
    assert.equal((await driver.post(`/api/vehicles/${vehicle.id}/repairs`, { date: '2026-11-30', description: 'nicht erlaubt' })).status, 403);
    assert.equal((await ws.del(`/api/vehicles/${vehicle.id}/repairs/${c.data.repair.id}`)).status, 200);
    assert.equal((await ws.post(`/api/vehicles/${vehicle.id}/repairs`, { description: 'ohne Datum' })).status, 400);
  });

  test('Abgeschlossener Auftrag landet in der Historie', async () => {
    const r = await driver.post('/api/reports', { vehicle_id: vehicle.id, areas: ['hydraulik'], readiness: 'eingeschraenkt', description: 'Schlauch undicht', operating_hours: 9876 });
    const o = await ws.post(`/api/reports/${r.data.report.id}/order`, {});
    const mech = db.prepare(`SELECT id FROM users WHERE username = 'ws'`).pluck().get();
    await ws.post(`/api/orders/${o.data.order.id}/time`, { mechanic_id: mech, hours: 2, activity: 'Schlauch tauschen' });
    await ws.post(`/api/orders/${o.data.order.id}/material`, { name: 'Hydraulikschlauch', quantity: 1, unit: 'Stk', article_no: 'HS-12' });
    assert.equal((await ws.post(`/api/orders/${o.data.order.id}/complete`, { final_report: 'Schlauch erneuert, dicht.' })).status, 200);
    const h = db.prepare('SELECT * FROM legacy_repairs WHERE order_id = ?').get(o.data.order.id);
    assert.equal(h.source, 'auftrag');
    assert.equal(h.vehicle_number, '1003');
    assert.equal(h.labor_hours, 2);
    assert.equal(h.operating_hours, 9876);
    assert.match(h.description, /Schlauch undicht[\s\S]*Schlauch erneuert/);
    assert.match(h.parts, /Hydraulikschlauch \(HS-12\)/);
    const hist = await ws.get(`/api/vehicles/${vehicle.id}/history`);
    assert.ok(hist.data.repairs.some((x) => x.order_id === o.data.order.id && x.source === 'auftrag'));
  });

  test('Datenblatt anlegen und eine Word-Fassung als Tabelle bearbeiten', async () => {
    const c = await ws.post(`/api/vehicles/${vehicle.id}/datasheets`, { title: 'Oberwagen', rows: [['Hydrauliköl', 'HLP 46', '400 l'], ['', '']] });
    assert.equal(c.status, 201);
    const word = db.prepare('SELECT id FROM legacy_datasheets WHERE platform_id = 1').pluck().get();
    assert.equal((await ws.patch(`/api/vehicles/${vehicle.id}/datasheets/${word}`, { rows: [['Motoröl', '10W-40']] })).status, 200);
    const list = (await ws.get(`/api/vehicles/${vehicle.id}/datasheets`)).data.datasheets;
    const edited = list.find((d) => d.id === word);
    assert.equal(edited.html, null);
    assert.deepEqual(edited.rows, [['Motoröl', '10W-40']]);
    assert.deepEqual(list.find((d) => d.id === c.data.id).rows, [['Hydrauliköl', 'HLP 46', '400 l']]);
    assert.equal((await ws.post(`/api/vehicles/${vehicle.id}/datasheets`, { title: 'leer', rows: [] })).status, 400);
  });

  test('Dokument hochladen (nur echte PDFs), öffnen, löschen', async () => {
    const fd = new FormData();
    fd.append('file', new Blob(['%PDF-1.4\n%%EOF\n'], { type: 'application/pdf' }), 'Prüfbericht UVV.pdf');
    fd.append('kind', 'pruefbericht');
    fd.append('doc_date', '2026-11-20');
    const up = await ws.post(`/api/vehicles/${vehicle.id}/documents`, fd);
    assert.equal(up.status, 201, JSON.stringify(up.data));
    const docs = (await ws.get(`/api/vehicles/${vehicle.id}/documents`)).data.documents;
    const d = docs.find((x) => x.id === up.data.id);
    assert.equal(d.title, 'Prüfbericht UVV');
    assert.equal(d.available, true);
    const file = await ws.req('GET', `/api/vehicles/${vehicle.id}/documents/${d.id}/file`, undefined, { raw: true });
    assert.equal(file.status, 200);

    const fake = new FormData();
    fake.append('file', new Blob(['MZ kein pdf'], { type: 'application/pdf' }), 'virus.pdf');
    assert.equal((await ws.post(`/api/vehicles/${vehicle.id}/documents`, fake)).status, 415);
    assert.equal(fs.readdirSync(path.join(config.dataDir, 'tmp')).length, 0);

    assert.equal((await ws.del(`/api/vehicles/${vehicle.id}/documents/${d.id}`)).status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.readdirSync(path.join(config.archiveDir, 'fahrzeug', '1003')).length, 0);
  });
});

describe('KI-Vorschlag und Telegram', () => {
  test('Vorschlag zum Auftrag – ohne Namen, mit Fehlercode und Historie', async () => {
    const muster = db.prepare(`SELECT id FROM vehicles WHERE number = 'MUSTER'`).pluck().get();
    const r = await driver.post('/api/reports', { vehicle_id: muster, areas: ['elektrik'], readiness: 'eingeschraenkt', description: 'LICCON meldet 1DCD17 jeden Morgen' });
    const o = await ws.post(`/api/reports/${r.data.report.id}/order`, {});
    const s = await ws.post(`/api/orders/${o.data.order.id}/suggestion`);
    assert.equal(s.status, 200, JSON.stringify(s.data));
    assert.equal(s.data.suggestion.ursachen[0].wahrscheinlichkeit, 'hoch');
    assert.deepEqual(s.data.basis.codes, ['1DCD17']);
    const call = fakeAi.calls.at(-1);
    assert.equal(call.model, 'claude-opus-5-5');
    assert.equal(call.output_config.format.type, 'json_schema');
    const sent = call.messages[0].content;
    assert.match(sent, /1DCD17 \(LTM1100-5\.2\): Unterspannung/);
    assert.match(sent, /Schaltplanblatt O-10/);
    assert.doesNotMatch(sent, /fahrer|K\. Beispiel|ws\b/);
    assert.equal((await driver.post(`/api/orders/${o.data.order.id}/suggestion`)).status, 403);
  });

  test('Telegram: Token wird nie in Fehlermeldungen weitergegeben', async () => {
    const cfg = { telegramBotToken: '123:GEHEIM' };
    const failing = async () => { throw new TypeError('fetch failed https://api.telegram.org/bot123:GEHEIM/sendMessage'); };
    await assert.rejects(() => callTelegram(cfg, 'sendMessage', {}, { fetchImpl: failing }), (e) => !e.message.includes('GEHEIM'));
    const ok = async (url, opts) => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { url, body: JSON.parse(opts.body) } }) });
    const res = await callTelegram(cfg, 'sendMessage', { chat_id: 1, text: 'x' }, { fetchImpl: ok });
    assert.equal(res.body.chat_id, 1);
    await assert.rejects(() => callTelegram({ telegramBotToken: '' }, 'getMe'), /nicht eingerichtet/);
  });

  test('Benutzer: E-Mail und Telegram-Chat pflegen, Rolle Dispo', async () => {
    const admin = new Client();
    await createUser(db, config, { username: 'chef', display_name: 'Chef', role: 'admin', password: 'Test-Passwort-1', must_change_password: false });
    await admin.login('chef');
    const uid = db.prepare(`SELECT id FROM users WHERE username = 'dispo1'`).pluck().get();
    assert.equal((await admin.patch(`/api/users/${uid}`, { telegram_chat_id: 'abc' })).status, 400);
    const p = await admin.patch(`/api/users/${uid}`, { email: 'dispo@firma.de', telegram_chat_id: '-100123' });
    assert.equal(p.data.user.telegram_chat_id, '-100123');
    assert.equal(p.data.user.email, 'dispo@firma.de');
    const n = await admin.post('/api/users', { username: 'dispo2', display_name: 'Dispo 2', role: 'dispo', password: 'Test-Passwort-1' });
    assert.equal(n.status, 201);
    assert.equal(n.data.user.role, 'dispo');
    assert.equal((await admin.get('/api/users/telegram/chats')).status, 404); // kein Token im Test
  });
});

describe('PDF-Hilfen', () => {
  test('Zeichen außerhalb von WinAnsi werden ersetzt, Umlaute und „“ bleiben', () => {
    assert.equal(printable('Öl „dicht“ – 5 €\t✓'), 'Öl „dicht“ – 5 € ?');
  });
  test('lange Listen laufen auf Folgeseiten weiter', async () => {
    const { PDFDocument, StandardFonts } = await import('pdf-lib');
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const pages = paginate(Array.from({ length: 40 }, (_, i) => `${i + 1}. Mangel`).join('\n'), font);
    assert.equal(pages.length, 2);
    assert.equal(pages[0].length, 26);
    assert.equal(pages[1][0], '27. Mangel');
  });
});
