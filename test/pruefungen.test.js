// Prüffristen: Fälligkeit nach Datum und Betriebsstunden, Ampel, Erledigt-Nachweis, Rechte, Erinnerungen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import { addMonths, checkInspectionReminders, statusOf } from '../server/inspections.js';
import { mergeUsers } from '../server/merge-users.js';
import { readXlsx } from '../server/xlsx.js';

let dir; let db; let server; let base; let config;
const jar = {};
const ids = {};
async function req(who, method, url, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (jar[who]) headers.Cookie = jar[who];
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : null };
}
const ymd = (offsetDays) => new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

let kran; let lkw;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-pruef-'));
  config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['f1', 'fahrer'], ['m1', 'mechaniker'], ['w1', 'werkstatt'], ['w2', 'werkstatt'], ['a1', 'admin'], ['d1', 'dispo']]) {
    ids[u] = Number(await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' }));
  }
  db.prepare(`UPDATE users SET role = 'werkstattleiter' WHERE username = 'w1'`).run();
  const now = new Date().toISOString();
  const ins = db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)`);
  kran = Number(ins.run('1012', 'Liebherr LTM 1110-5.1', 'SO-FB 1012', 'kran', now, now).lastInsertRowid);
  lkw = Number(ins.run('240', 'LKW MAN TGS', 'SO-FB 240', 'lkw', now, now).lastInsertRowid);
  // Betriebsstundenstand aus der Reparaturhistorie
  db.prepare(`INSERT INTO legacy_repairs (vehicle_number, date, description, operating_hours, source, updated_at)
    VALUES ('1012', ?, 'Ölwechsel', 4980, 'hand', ?)`).run(ymd(-10), now);
  const app = createApp({ config, db, logger: { log() {}, error: console.error } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of Object.keys(ids)) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Rechenregeln', () => {
  test('Monate addieren kappt am Monatsende', () => {
    assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
    assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
    assert.equal(addMonths('2026-12-02', 12), '2027-12-02');
    assert.equal(addMonths('2026-11-15', 48), '2030-11-15');
  });
  test('Ampel nach Datum und Betriebsstunden – das Schlechtere zählt', () => {
    const today = '2026-12-02';
    assert.equal(statusOf({ due_date: '2026-12-01' }, null, today).status, 'ueberfaellig');
    assert.equal(statusOf({ due_date: '2026-12-02' }, null, today).status, 'bald');
    assert.equal(statusOf({ due_date: '2027-01-01' }, null, today).status, 'bald');
    assert.equal(statusOf({ due_date: '2027-01-02' }, null, today).status, 'ok');
    assert.equal(statusOf({ due_date: '2027-06-01', due_hours: 5000 }, { hours: 4960 }, today).status, 'bald');
    assert.equal(statusOf({ due_date: '2027-06-01', due_hours: 5000 }, { hours: 5001 }, today).status, 'ueberfaellig');
    assert.equal(statusOf({ due_hours: 5000 }, null, today).status, 'offen');
    assert.equal(statusOf({}, null, today).status, 'offen');
  });
});

let uvvId; let wartungId; let huId;
describe('Prüffristen anlegen und lesen', () => {
  test('Werkstatt legt UVV an – Fälligkeit aus letzter Prüfung + Intervall', async () => {
    const r = await req('w1', 'POST', '/api/inspections', { vehicle_id: kran, kind: 'uvv', interval_months: 12, last_date: ymd(-340) });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    uvvId = r.data.inspection.id;
    assert.equal(r.data.inspection.label, 'UVV-Prüfung (Sachkundiger)');
    assert.equal(r.data.inspection.due_date, addMonths(ymd(-340), 12));
    assert.equal(r.data.inspection.status, 'bald');
  });
  test('Wartung nach Betriebsstunden nutzt den bekannten Stand', async () => {
    const r = await req('w1', 'POST', '/api/inspections', { vehicle_id: kran, kind: 'wartung', interval_hours: 500, last_hours: 4500 });
    assert.equal(r.status, 201);
    wartungId = r.data.inspection.id;
    assert.equal(r.data.inspection.due_hours, 5000);
    assert.equal(r.data.inspection.current_hours.hours, 4980);
    assert.equal(r.data.inspection.hours_left, 20);
    assert.equal(r.data.inspection.status, 'bald');
  });
  test('Überfällige HU am LKW, direkt mit Fälligkeitsdatum', async () => {
    const r = await req('a1', 'POST', '/api/inspections', { vehicle_id: lkw, kind: 'hu', interval_months: 12, due_date: ymd(-3) });
    assert.equal(r.status, 201);
    huId = r.data.inspection.id;
    assert.equal(r.data.inspection.status, 'ueberfaellig');
    assert.equal(r.data.inspection.days_left, -3);
  });
  test('Ohne Fälligkeit und ohne Intervall gibt es eine verständliche Meldung', async () => {
    const r = await req('w1', 'POST', '/api/inspections', { vehicle_id: kran, kind: 'sonstiges', label: 'Seilprüfung' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Fälligkeit/);
  });
  test('Liste sortiert überfällig zuerst, Zähler stimmen', async () => {
    const r = await req('d1', 'GET', '/api/inspections');
    assert.equal(r.status, 200);
    assert.equal(r.data.inspections[0].id, huId);
    assert.equal(r.data.can_edit, false);
    const c = await req('w1', 'GET', '/api/inspections/counts');
    assert.deepEqual(c.data, { ueberfaellig: 1, bald: 2, ok: 0, offen: 0 });
  });
  test('Rechte: Fahrer nichts, Mechaniker und Dispo nur lesen', async () => {
    assert.equal((await req('f1', 'GET', '/api/inspections')).status, 403);
    assert.equal((await req('m1', 'GET', `/api/inspections/vehicle/${kran}`)).status, 200);
    assert.equal((await req('m1', 'POST', '/api/inspections', { vehicle_id: kran, kind: 'hu', due_date: ymd(100) })).status, 403);
    assert.equal((await req('d1', 'POST', `/api/inspections/${huId}/done`, { done_date: ymd(0) })).status, 403);
    assert.equal((await req('d1', 'DELETE', `/api/inspections/${huId}`)).status, 403);
  });
});

describe('Excel-Liste und Fahrauftrag', () => {
  async function download(who, url) {
    const res = await fetch(base + url, { headers: { Cookie: jar[who] } });
    return { status: res.status, type: res.headers.get('content-type'), disp: res.headers.get('content-disposition'), buf: Buffer.from(await res.arrayBuffer()) };
  }
  test('Excel-Liste: zwei Blätter, überfällige HU oben, Datum als Datum', async () => {
    const r = await download('d1', '/api/inspections/export.xlsx');
    assert.equal(r.status, 200);
    assert.match(r.type, /spreadsheetml/);
    assert.match(r.disp, /Prueffristen-\d{4}-\d{2}-\d{2}\.xlsx/);
    const [list, perVehicle] = readXlsx(r.buf);
    assert.equal(list.name, 'Prüffristen');
    assert.equal(perVehicle.name, 'Je Fahrzeug');
    assert.equal(list.rows[2].cells[0], 'Status');
    const first = list.rows[3].cells;
    assert.equal(first[0], 'Überfällig');
    assert.equal(first[1], '240');
    assert.equal(first[6], ymd(-3));
    assert.match(first[7], /seit 3 Tagen überfällig/);
    assert.equal(list.rows.length, 3 + 3);
    assert.equal(perVehicle.rows[3].cells[1], '240');
  });
  test('Excel-Liste übernimmt die Filter', async () => {
    const r = await download('w1', '/api/inspections/export.xlsx?status=bald&q=1012');
    const [list] = readXlsx(r.buf);
    assert.equal(list.rows.length, 3 + 2);
    assert.match(list.rows[1].cells[0], /Filter: Bald fällig, Suche „1012“/);
    assert.ok(list.rows.slice(3).every((x) => x.cells[0] === 'Bald fällig'));
  });
  test('Excel-Liste: Fahrer hat keinen Zugriff', async () => {
    assert.equal((await download('f1', '/api/inspections/export.xlsx')).status, 403);
  });
  test('Fahrauftrag als PDF: nur bei fälligen Prüfungen, nicht für Fahrer', async () => {
    const r = await download('d1', `/api/inspections/vehicle/${lkw}/fahrauftrag.pdf`);
    assert.equal(r.status, 200);
    assert.match(r.type, /application\/pdf/);
    assert.match(r.disp, /inline; filename="Fahrauftrag-240\.pdf"/);
    assert.equal(r.buf.subarray(0, 5).toString(), '%PDF-');
    assert.equal((await download('f1', `/api/inspections/vehicle/${lkw}/fahrauftrag.pdf`)).status, 403);
  });
});

describe('Erinnerungen', () => {
  test('je Stufe genau eine Sammelnachricht; überfällig auch an die Dispo', () => {
    const first = checkInspectionReminders(db, config, { logger: { error() {} } });
    assert.equal(first.overdue, 1);
    assert.equal(first.soon, 2);
    const msgs = (u) => db.prepare(`SELECT kind, title FROM messages WHERE user_id = ? ORDER BY id`).all(ids[u]);
    assert.equal(msgs('w1').length, 2); // Meister: überfällig + bald
    assert.match(msgs('w1')[0].title, /überfällig/);
    assert.match(msgs('w1')[1].title, /2 Prüffristen bald fällig/);
    assert.equal(msgs('a1').length, 2);
    assert.equal(msgs('d1').length, 1); // Dispo nur überfällig
    assert.equal(msgs('w2').length, 0); // kein Meister
    assert.equal(msgs('f1').length, 0);
    const again = checkInspectionReminders(db, config, { logger: { error() {} } });
    assert.equal(again.sent, 0);
  });
});

describe('Erledigt melden', () => {
  test('Neues Prüfdatum ist Pflicht und muss nach der Prüfung liegen', async () => {
    const no = await req('w2', 'POST', `/api/inspections/${huId}/done`, { done_date: ymd(0), result: 'ok' });
    assert.equal(no.status, 400);
    assert.match(no.data.error, /neue Prüfdatum/);
    const past = await req('w2', 'POST', `/api/inspections/${huId}/done`, { done_date: ymd(0), next_due_date: ymd(0) });
    assert.equal(past.status, 400);
    assert.match(past.data.error, /nach dem Tag der Prüfung/);
  });
  test('HU (überfällig) erledigt – darf jeder aus der Werkstatt: Nachweis, eingetragene Fälligkeit, Erinnerung zurückgesetzt', async () => {
    const next = addMonths(ymd(0), 13);
    const r = await req('w2', 'POST', `/api/inspections/${huId}/done`, { done_date: ymd(0), result: 'ok', note: 'Plakette 12/27', next_due_date: next });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.inspection.last_date, ymd(0));
    assert.equal(r.data.inspection.due_date, next, 'eingetragenes Datum gilt, nicht das Intervall');
    assert.equal(r.data.inspection.status, 'ok');
    assert.equal(db.prepare('SELECT notified_stage FROM inspections WHERE id = ?').get(huId).notified_stage, 0);
    const log = await req('d1', 'GET', `/api/inspections/${huId}/log`);
    assert.equal(log.data.log.length, 1);
    assert.equal(log.data.log[0].note, 'Plakette 12/27');
  });
  test('Noch nicht fällig: vorzeitig erledigen nur Werkstattleiter (Meister) und Admin', async () => {
    const list = await req('w2', 'GET', '/api/inspections');
    assert.equal(list.data.can_finish_early, false);
    assert.equal((await req('w1', 'GET', '/api/inspections')).data.can_finish_early, true);
    assert.equal((await req('a1', 'GET', `/api/inspections/vehicle/${lkw}`)).data.can_finish_early, true);
    const body = { done_date: ymd(0), next_due_date: addMonths(ymd(0), 12) };
    const w2 = await req('w2', 'POST', `/api/inspections/${huId}/done`, body); // HU ist jetzt grün
    assert.equal(w2.status, 403);
    assert.match(w2.data.error, /noch nicht fällig/);
    assert.equal((await req('w1', 'POST', `/api/inspections/${huId}/done`, body)).status, 200);
    assert.equal((await req('a1', 'POST', `/api/inspections/${huId}/done`, body)).status, 200);
  });
  test('Wartung braucht Betriebsstundenstand und nächste Fälligkeit in Bh', async () => {
    const no = await req('w1', 'POST', `/api/inspections/${wartungId}/done`, { done_date: ymd(0) });
    assert.equal(no.status, 400);
    const noNext = await req('w1', 'POST', `/api/inspections/${wartungId}/done`, { done_date: ymd(0), hours: '5010,5' });
    assert.equal(noNext.status, 400);
    assert.match(noNext.data.error, /Betriebsstunden eintragen/);
    const r = await req('w1', 'POST', `/api/inspections/${wartungId}/done`, { done_date: ymd(0), hours: '5010,5', result: 'maengel', next_due_hours: '5510,5' });
    assert.equal(r.status, 200);
    assert.equal(r.data.inspection.due_hours, 5510.5);
    assert.equal(r.data.inspection.current_hours.hours, 5010.5); // Stand aus dem Nachweis
    assert.equal(r.data.inspection.status, 'ok');
  });
  test('Prüfdatum in der Zukunft wird abgelehnt', async () => {
    const r = await req('w1', 'POST', `/api/inspections/${uvvId}/done`, { done_date: ymd(5), next_due_date: ymd(400) });
    assert.equal(r.status, 400);
  });
  test('Bearbeiten der Fälligkeit setzt die Erinnerung zurück', async () => {
    db.prepare('UPDATE inspections SET notified_stage = 1 WHERE id = ?').run(uvvId);
    const r = await req('w1', 'PATCH', `/api/inspections/${uvvId}`, { due_date: ymd(200) });
    assert.equal(r.status, 200);
    assert.equal(r.data.inspection.status, 'ok');
    assert.equal(db.prepare('SELECT notified_stage FROM inspections WHERE id = ?').get(uvvId).notified_stage, 0);
  });
});

describe('Aufräumen', () => {
  test('Kontenzusammenführung kennt die neuen Tabellen', () => {
    const r = mergeUsers(db, ids.w2, ids.w1);
    assert.ok(r);
  });
  test('Löschen entfernt Frist samt Nachweisen', async () => {
    const r = await req('w1', 'DELETE', `/api/inspections/${huId}`);
    assert.equal(r.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) FROM inspection_log WHERE inspection_id = ?').pluck().get(huId), 0);
  });
});
