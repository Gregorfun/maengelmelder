// Letzte Inspektion: jüngster Eintrag der Reparaturhistorie, der eine Inspektion, einen Service oder eine Wartung nennt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { openDb } from '../server/db.js';
import { currentHours, hoursFromText, inspectionInterval, isInspectionText, lastInspection, nextInspection } from '../server/last-inspection.js';

let dir; let db;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-insp-'));
  db = openDb(path.join(dir, 'test.db'));
  const add = db.prepare('INSERT INTO legacy_repairs (vehicle_number, date, description, mileage_km, operating_hours) VALUES (?, ?, ?, ?, ?)');
  add.run('337', '2019-03-19', 'Inspektion: Motoröl und Filter gewechselt', 184973, null);
  add.run('337', '2025-08-28', '231 954 Km 9113 Bh Inspektion - Motoröl & Filter gew.', 231954, 9113);
  add.run('337', '2026-07-06', 'Radlager V.L erneuert. (Bei der nächsten Inspektion Bremsbeläge prüfen)', 240000, null);
  add.run('258', '2026-03-16', '9595Km - Öl Service durch die Fa. MAN durchgeführt', 9595, null);
  add.run('044', '2020-06-12', 'Hubseil erneuert, Seilrolle wartungsfrei', null, 253);
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Texterkennung', () => {
  assert.equal(isInspectionText('1000-h-Inspektion nach Herstellervorgabe'), true);
  assert.equal(isInspectionText('Motorservice: Luftfilter'), true);
  assert.equal(isInspectionText('erste Wartung durch die Fa. Liebherr'), true);
  assert.equal(isInspectionText('Bei der nächsten Inspektion Bremsbeläge erneuern'), false);
  assert.equal(isInspectionText('Lager wartungsfrei'), false);
  assert.equal(isInspectionText('Kundenservicemobil gerufen'), false);
  // Abkürzung und Stundenintervalle
  assert.equal(isInspectionText('Insp. PKW ID.:754 | KM:224877'), true);
  assert.equal(isInspectionText('1000std. insp. und rep. in NL Duisburg'), true);
  assert.equal(isInspectionText('111573Km. 6031Bh. 500 h Unterwagen | Erneuert'), true);
  assert.equal(isInspectionText('7722h 1000 h Oberwagen | Erneuert'), true);
  assert.equal(isInspectionText('21.-22.08.2015 500h -Motoröl und Filter gewechselt'), true);
  assert.equal(isInspectionText('45711 Km 5565 h -Motoröl & Filter gewechselt'), false);
  assert.equal(isInspectionText('75 574 Km U.W. 9 500 h -Reifen gew.'), false);
  assert.equal(isInspectionText('UW 16000h -3fachpumpe erneuert'), false);
  assert.equal(isInspectionText('Nächste 500h Insp. 7700h'), false);
  assert.equal(isInspectionText('Ventile inspiziert'), false);
});

test('jüngste Inspektion mit Datum, Kilometern und Betriebsstunden', () => {
  const li = lastInspection(db, '337');
  assert.equal(li.date, '2025-08-28');
  assert.equal(li.mileage_km, 231954);
  assert.equal(li.operating_hours, 9113);
});

test('Service zählt, fehlende Werte bleiben leer, ohne Treffer null', () => {
  const li = lastInspection(db, '258');
  assert.equal(li.date, '2026-03-16');
  assert.equal(li.operating_hours, null);
  assert.equal(lastInspection(db, '044'), null);
  assert.equal(lastInspection(db, '999'), null);
});

test('Betriebsstunden aus dem Text: Bh, UW, OW, Std., h', () => {
  const h = (t) => hoursFromText(t);
  assert.deepEqual(h('Ges.h: 7016h Typ: LTM 1090-4.2 | Id: 1030 | Km:36916 | Bh UW:2348 | Bh OW:4668 Arbeit'), { uw: 2348, ow: 4668, total: 7016, hours: null });
  assert.deepEqual(h('1000 Bh Insp. AC30 #0194 Km: 125 901 Bh: 16 947 Datum:11.-22.09.2023'), { uw: null, ow: null, total: null, hours: 16947 });
  assert.deepEqual(h('Insp. ID:249 Km: 64945. Std.:3455 Datum:10.10.2025'), { uw: null, ow: null, total: null, hours: 3455 });
  assert.deepEqual(h('15.10.2026 111573Km. 6031Bh. 500 h Unterwagen | Erneuert'), { uw: 6031, ow: null, total: null, hours: null });
  assert.deepEqual(h('26.09.2025 7722h 1000 h Oberwagen | Erneuert'), { uw: null, ow: 7722, total: null, hours: null });
  assert.deepEqual(h('09.08.2019 99542 Km 13443h - 1000std. insp. und rep.'), { uw: null, ow: null, total: null, hours: 13443 });
  assert.deepEqual(h('31.10.2026 44207km 2776h / OW: 5335h - Inspektion'), { uw: 2776, ow: 5335, total: null, hours: null });
  assert.deepEqual(h('25.05.2021 UW: 6225Km 383h / OW : 795h Ges. 1178h Inspektion'), { uw: 383, ow: 795, total: 1178, hours: null });
  assert.deepEqual(h('05.08.16 75 574 Km U.W. 9 624 h 500 h Insp.'), { uw: 9624, ow: null, total: null, hours: null });
  assert.deepEqual(h('11.08.2023 O.W. 6379 h 1000h Insp.'), { uw: null, ow: 6379, total: null, hours: null });
  assert.deepEqual(h('08.-09.05.14 57226 Km 7176 h 1000h Insp. Nächste 500h Insp. 7700h -Motor Öl'), { uw: null, ow: null, total: null, hours: 7176 });
  assert.deepEqual(h('Insp. PKW ID.:754 | KM:224877 | Datum:07.09.2026'), { uw: null, ow: null, total: null, hours: null });
  assert.deepEqual(h('21.-22.08.2015 500 h -Motoröl und Filter gewechselt'), { uw: null, ow: null, total: null, hours: null });
});

test('Stunden aus dem Text ergänzen das leere Stundenfeld', () => {
  db.prepare('INSERT INTO legacy_repairs (vehicle_number, date, description, mileage_km, operating_hours) VALUES (?, ?, ?, ?, ?)')
    .run('1030', '2025-12-01', 'Inspektion Ges.h: 7016h | Km:36916 | Bh UW:2348 | Bh OW:4668', 36916, null);
  const li = lastInspection(db, '1030');
  assert.equal(li.hours_uw, 2348);
  assert.equal(li.hours_ow, 4668);
  assert.equal(li.hours_total, 7016);
  assert.equal(li.operating_hours, null);
  assert.equal(lastInspection(db, '337').operating_hours, 9113); // gepflegtes Feld bleibt
});

test('Intervall: jährlich/1000 h, halbjährlich/500 h bei 174, 020 und AC-Kranen', () => {
  assert.deepEqual(inspectionInterval({ number: '1030', name: 'Liebherr LTM 1090-4.2', type: 'kran' }), { months: 12, hours: 1000, km: null });
  assert.deepEqual(inspectionInterval({ number: '174', name: 'Spierings AT 6', type: 'kran' }), { months: 6, hours: 500, km: null });
  assert.deepEqual(inspectionInterval({ number: '020', name: 'Grove GMK 3060 L', type: 'kran' }), { months: 6, hours: 500, km: null });
  assert.deepEqual(inspectionInterval({ number: '126', name: 'x', type: 'kran' }), { months: 6, hours: 500, km: null });
  assert.deepEqual(inspectionInterval({ number: '194', name: 'Tadano/Demag AC 30', type: 'kran' }), { months: 6, hours: 500, km: null });
  assert.deepEqual(inspectionInterval({ number: '337', name: 'Mercedes-Benz SZM Actros', type: 'lkw' }), { months: 12, hours: null, km: 30000 });
  assert.deepEqual(inspectionInterval({ number: '754', name: 'VW Caddy', type: 'pkw' }), { months: 12, hours: null, km: 30000 });
  assert.deepEqual(inspectionInterval({ number: '480', name: 'Auflieger', type: 'anhaenger' }), { months: 12, hours: 1000, km: null });
});

test('Nächste Inspektion: fällig im Monat, Stunden mit gemeldetem Stand', () => {
  const ltm = { number: '1030', name: 'Liebherr LTM 1090-4.2', type: 'kran' };
  const last = { date: '2026-09-25', operating_hours: null, hours_uw: 2744, hours_ow: 5273 };
  const n = nextInspection(last, ltm, '2026-12-04', { uw: { value: 2776, date: '2026-10-31' } });
  assert.equal(n.due_month, '2027-09');
  assert.equal(n.months, 9);
  assert.deepEqual(n.hours, [
    { key: 'uw', label: 'UW', due: 3744, current: 2776, current_date: '2026-10-31', remaining: 968 },
    { key: 'ow', label: 'OW', due: 6273, current: null, current_date: null, remaining: null },
  ]);
  const ac = nextInspection({ date: '2026-05-07', operating_hours: 19443, hours_uw: null, hours_ow: null }, { number: '194', name: 'Tadano/Demag AC 30', type: 'kran' }, '2026-12-04', { hours: { value: 20010, date: '2026-12-01' } });
  assert.equal(ac.due_month, '2026-11');
  assert.equal(ac.months, -1);
  assert.equal(ac.hours[0].remaining, -67);
  assert.equal(nextInspection({ date: '2026-08-31' }, { number: '174', name: 'Spierings AT 6', type: 'kran' }, '2026-12-04').due_month, '2027-02');
  assert.equal(nextInspection(null, ltm, '2026-12-04'), null);
});

test('Aktueller Stundenstand aus Meldungen und Reparaturberichten', () => {
  const now = '2026-11-20T08:00:00.000Z';
  const uid = db.prepare(`INSERT INTO users (username, display_name, role, password_hash, created_at, updated_at) VALUES ('t', 'T', 'fahrer', 'x', ?, ?)`).run(now, now).lastInsertRowid;
  const vid = db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at) VALUES ('1036', 'Liebherr LTM 1090-4.2', '', 'kran', 1, ?, ?)`).run(now, now).lastInsertRowid;
  const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vid);
  const rep = db.prepare('INSERT INTO legacy_repairs (vehicle_number, date, description, mileage_km, operating_hours) VALUES (?, ?, ?, ?, ?)');
  rep.run('1036', '2026-07-15', '1000 h Insp. # 1036 Km: 22395 Bh O.W: 2024 Bh U.W: 1229 Datum: 15.07.2026 Arbeiten | Erneuern', 22395, null);
  rep.run('1036', '2026-06-01', 'vorher: 1100h OW: 1900h - Lampe ern.', null, null);
  rep.run('1036', '2026-09-10', '10.09.2026 23780Km/ 1291h OW: 2148h -Entnahmemodul erneuert', 23780, null);
  const addReport = (number, hours, at, status = 'neu') => db.prepare(`INSERT INTO reports (number, vehicle_id, reporter_id, readiness, description, operating_hours, status, created_at, updated_at)
    VALUES (?, ?, ?, 'kann_warten', 'x', ?, ?, ?, ?)`).run(number, vid, uid, hours, status, at, at);
  addReport(9001, 2300, '2026-11-20T08:00:00.000Z');          // ohne Kürzel, über dem OW-Stand → OW
  addReport(9002, 1350, '2026-11-25T08:00:00.000Z');          // zwischen UW und OW → UW
  addReport(9003, 900, '2026-11-26T08:00:00.000Z');           // unter beiden Ständen → unbrauchbar
  addReport(9004, 9000, '2026-11-27T08:00:00.000Z', 'abgelehnt');
  const last = lastInspection(db, '1036');
  assert.equal(last.date, '2026-07-15');
  const cur = currentHours(db, v, last);
  assert.deepEqual(cur, { uw: { value: 1350, date: '2026-11-25' }, ow: { value: 2300, date: '2026-11-20' }, km: { value: 23780, date: '2026-09-10' } });
  const n = nextInspection(last, v, '2026-12-04', cur);
  assert.deepEqual(n.hours.map((h) => [h.key, h.due, h.remaining]), [['uw', 2229, 879], ['ow', 3024, 724]]);
});

test('PKW/LKW: jährlich oder 30.000 km, Kilometerstand aus Meldung und Reparaturbericht', () => {
  const now = '2026-10-01T08:00:00.000Z';
  const uid = db.prepare(`INSERT INTO users (username, display_name, role, password_hash, created_at, updated_at) VALUES ('k', 'K', 'fahrer', 'x', ?, ?)`).run(now, now).lastInsertRowid;
  const vid = db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at) VALUES ('754', 'VW Caddy', '', 'pkw', 1, ?, ?)`).run(now, now).lastInsertRowid;
  const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vid);
  const rep = db.prepare('INSERT INTO legacy_repairs (vehicle_number, date, description, mileage_km, operating_hours) VALUES (?, ?, ?, ?, ?)');
  rep.run('754', '2026-09-07', 'Insp. PKW ID.:754 | KM:224877 | Datum:07.09.2026 | Gewechselt', 224877, null);
  rep.run('754', '2026-10-20', 'Bremsen vorne erneuert', 231500, null);
  db.prepare(`INSERT INTO reports (number, vehicle_id, reporter_id, readiness, description, odometer_km, status, created_at, updated_at)
    VALUES (9101, ?, ?, 'kann_warten', 'x', 252100, 'neu', '2026-11-30T08:00:00.000Z', '2026-11-30T08:00:00.000Z')`).run(vid, uid);
  const last = lastInspection(db, '754');
  const cur = currentHours(db, v, last);
  assert.deepEqual(cur, { km: { value: 252100, date: '2026-11-30' } });
  const n = nextInspection(last, v, '2026-12-04', cur);
  assert.equal(n.due_month, '2027-09');
  assert.equal(n.interval_km, 30000);
  assert.deepEqual(n.hours, []);
  assert.deepEqual(n.km, { due: 254877, current: 252100, current_date: '2026-11-30', remaining: 2777 });
});
