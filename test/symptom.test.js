// Reparaturhilfe ohne Fehlercode: Symptom → Signal und Bauteil, ähnliche Reparaturen, Prüfschritte, Bestätigen,
// Ersatzteile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { partSearch } from '../server/help-extras.js';
import { importSchematicIndex } from '../server/schematic.js';
import { createUser } from '../server/services.js';
import { analyse } from '../server/symptoms.js';

const M = 'LTM1250-5.1';
let dir; let db; let server; let base; let cookie; let fahrer; let vid; let orderId;

const call = async (method, url, body, c = cookie) => {
  const res = await fetch(`${base}/api${url}`, {
    method, headers: { Origin: base, 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const login = async (username) => {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'Test-Passwort-1' }) });
  return res.headers.get('set-cookie').split(';')[0];
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-symptom-'));
  const config = readConfig({ DATA_DIR: dir, BASE_URL: 'http://localhost:1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  const u = Number(await createUser(db, config, { username: 'meister', display_name: 'Meister', role: 'werkstatt', password: 'Test-Passwort-1' }));
  await createUser(db, config, { username: 'fahrer', display_name: 'Fahrer', role: 'fahrer', password: 'Test-Passwort-1' });
  db.prepare("UPDATE users SET must_change_password = 0, role = CASE id WHEN ? THEN 'werkstattleiter' ELSE role END").run(u);
  const now = new Date().toISOString();
  vid = Number(db.prepare(`INSERT INTO vehicles (number, name, type, active, created_at, updated_at, file_key) VALUES ('1053','Liebherr LTM 1250-5.1','kran',1,?,?,'1053')`).run(now, now).lastInsertRowid);
  const page = db.prepare('INSERT INTO kb_pages (crane_model, document, document_title, page_no, text, sheet_key) VALUES (?,?,?,?,?,?)');
  page.run(M, 'schaltplan', 'Schaltplan', 1, 'Abstützung', 'U-110');
  page.run(M, 'ersatzteilkatalog-1053', 'Ersatzteilkatalog (#1053)', 1, 'SCHLAEUCHE\n Pos. Artikel Menge Bezeichnung\n  1  10873085    1   KUEHLWASSERSCHLAUCH DN8   COOLING WATER HOSE\n  2  11656867    2   MAGNETSPULE 24V   MAGNET COIL', null);
  db.exec(`INSERT INTO kb_pages_fts(kb_pages_fts) VALUES ('rebuild')`);
  const pin = (no, valve, label, x) => [
    { tag: 'A43.X2', pin: String(no), x, y: 60, w: no, signal: `A43.A0.${no}`, label },
    { tag: `${valve}.Xb`, pin: 'X1', x, y: 150, w: no },
  ];
  importSchematicIndex(db, {
    crane_model: M, document: 'schaltplan',
    pages: [{
      page_no: 1, tags: [], wires: { 15: [600, 60, 250], 11: [100, 60, 250], 16: [700, 60, 250] },
      pins: [...pin(15, 'Y86', 'SCHIEBEHOLM AUS HINTEN RECHTS', 600), ...pin(11, 'Y84', 'SCHIEBEHOLM AUS VORNE RECHTS', 100), ...pin(16, 'Y87', 'ABSTÜTZZYLINDER AB HINTEN RECHTS', 700)],
      fuses: [{ fuse: 'F45', rating: '10A', text: 'VERSORGUNG E/A-MODUL3 AUSGÄNGE' }],
    }],
  });
  db.prepare('INSERT INTO kb_error_codes (crane_model, code, short_text, long_text) VALUES (?,?,?,?)').run(M, 'A3E612', 'LSB-EA 3: Schaltausgang A0.5 Kurzschluss nach Masse', 'Text\nA43.X2:15 U-110.A6 E 1');
  db.prepare(`INSERT INTO kb_components (crane_model, wagon, bmk, description) VALUES (?, 'unterwagen', 'Y86', 'Magnetventil Schiebeholm')`).run(M);
  const hist = db.prepare('INSERT INTO legacy_repairs (vehicle_number, date, description) VALUES (?,?,?)');
  hist.run('1053', '2026-01-02', '02.01.2026 100 Km\n- Schiebeholm hinten rechts Ventil erneuert\n- Reifen gewechselt');
  hist.run('004', '2020-01-02', '- Schiebeholm gefettet');
  hist.run('1053', '2026-02-02', '1000 Bh Insp.\nSchiebeholm hinten rechts | x | ');
  orderId = Number(db.prepare(`INSERT INTO orders (number, vehicle_id, status, created_by, created_at, updated_at) VALUES ('WA-1', ?, 'offen', ?, ?, ?)`).run(vid, u, now, now).lastInsertRowid);
  db.prepare(`INSERT INTO reports (number, vehicle_id, reporter_id, readiness, description, status, order_id, created_at, updated_at) VALUES (1,?,?,'nicht','Schiebeholm hinten rechts fährt nicht aus','auftrag',?,?,?)`).run(vid, u, orderId, now, now);
  db.prepare(`INSERT INTO report_areas (report_id, area) VALUES (1, 'hydraulik')`).run();
  server = createApp({ db, config, logger: { log() {}, error() {}, info() {}, warn() {} } }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  cookie = await login('meister');
  fahrer = await login('fahrer');
});
after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('Hilfe nach Symptom', () => {
  test('Wörter, Richtungen und Füllwörter', () => {
    const a = analyse('Der Schiebeholm hinten rechts fährt nicht aus');
    assert.deepEqual(a.words, ['schiebeholm']);
    assert.deepEqual(a.dirs, ['hinten', 'rechts', 'aus']);
  });

  test('Auftrag ohne Code: richtiges Signal, Bauteil, Sicherung, Code und markierter Weg', async () => {
    const { data } = await call('GET', `/orders/${orderId}`);
    const s = data.order.symptom.signals;
    assert.equal(s[0].key, 'A43.X2:15');
    assert.deepEqual(s[0].parts.map((p) => [p.bmk, p.name]), [['Y86', 'Magnetventil Schiebeholm']]);
    assert.deepEqual(s[0].codes.map((c) => c.code), ['A3E612']);
    assert.deepEqual(s[0].fuses.map((f) => f.bmk), ['F45']);
    assert.ok(s[0].marks.some((m) => m.s && m.l === 'A43.X2:15'));
    assert.ok(!s.some((x) => x.key === 'A43.X2:11'), 'vorne passt nicht zu hinten');
    assert.deepEqual(data.order.error_help, []);
  });

  test('ähnliche Reparaturen: gleiches Fahrzeug zuerst, Prüflisten nicht', async () => {
    const { data } = await call('GET', `/orders/${orderId}`);
    assert.equal(data.order.similar.cases[0].text, 'Schiebeholm hinten rechts Ventil erneuert');
    assert.equal(data.order.similar.same_vehicle, 1);
  });

  test('Suche in der Fahrzeugakte: Symptom statt Code', async () => {
    const { data } = await call('GET', `/vehicles/${vid}/kb/errors?q=${encodeURIComponent('Schiebeholm hinten rechts')}`);
    assert.equal(data.symptom.signals[0].key, 'A43.X2:15');
    assert.equal((await call('GET', `/vehicles/${vid}/kb/errors?q=A3E612`)).data.symptom, null);
    assert.equal((await call('GET', `/vehicles/${vid}/kb/errors?q=xyzabc`)).data.symptom, null);
  });
});

describe('Geführte Fehlersuche und Bestätigen', () => {
  test('Ergebnisse stehen im Auftrag, lassen sich ändern und zurücknehmen', async () => {
    const step = { code: 'A43.X2:15', step: 'Sicherung F45 prüfen.' };
    let r = await call('POST', `/orders/${orderId}/checks`, { ...step, result: 'nok', note: '0 V' });
    assert.deepEqual(r.data.checks.map((c) => [c.result, c.note, c.user]), [['nok', '0 V', 'Meister']]);
    r = await call('POST', `/orders/${orderId}/checks`, { ...step, result: 'ok' });
    assert.equal(r.data.checks[0].result, 'ok');
    assert.equal((await call('POST', `/orders/${orderId}/checks`, { ...step, result: 'quatsch' })).status, 400);
    r = await call('POST', `/orders/${orderId}/checks`, { ...step, result: null });
    assert.deepEqual(r.data.checks, []);
    assert.equal((await call('POST', `/orders/${orderId}/checks`, { ...step, result: 'ok' }, fahrer)).status, 403);
  });

  test('Leitungsweg bestätigen: eine Stimme je Person, „stimmt nicht“ nur mit Hinweis', async () => {
    const b = { model: M, document: 'schaltplan', point: 'A43.X2:15' };
    assert.equal((await call('POST', '/kb/bestaetigen', { ...b, vote: 'falsch' })).status, 400);
    await call('POST', '/kb/bestaetigen', { ...b, vote: 'falsch', note: 'Y85 statt Y86' });
    const r = await call('POST', '/kb/bestaetigen', { ...b, vote: 'stimmt' });
    assert.equal(r.data.votes.yes, 1);
    assert.equal(r.data.votes.no, 0);
    assert.equal((await call('POST', '/kb/bestaetigen', { ...b, point: 'A99.X9:1', vote: 'stimmt' })).status, 400);
    assert.equal((await call('POST', '/kb/bestaetigen', { ...b, vote: 'stimmt' }, fahrer)).status, 403);
  });

  test('Abschluss ohne Fehlercode erfasst die Ursache', async () => {
    const r = await call('POST', `/orders/${orderId}/complete`, { final_report: 'Ventil getauscht', findings: [{ code: 'OHNE CODE', cause: 'Ventil Y86 defekt', part: '', resolved: 'ja' }] });
    assert.equal(r.status, 200);
    assert.equal(db.prepare('SELECT cause FROM repair_findings WHERE order_id = ?').pluck().get(orderId), 'Ventil Y86 defekt');
  });
});

describe('Ersatzteile', () => {
  test('Suche in den Katalogen und Zuordnung merken', async () => {
    const docs = [{ model: M, document: 'ersatzteilkatalog-1053' }];
    assert.deepEqual(partSearch(db, docs, 'Kühlwasserschlauch').map((p) => [p.article_no, p.page_no]), [['10873085', 1]]);
    assert.deepEqual(partSearch(db, docs, 'von der'), []);
    const put = (body) => call('PUT', `/vehicles/${vid}/kb/part-link`, body);
    assert.equal((await put({ bmk: 'Y86', article_no: '11656867', name: 'MAGNETSPULE' })).data.link.article_no, '11656867');
    const e = (await call('GET', `/vehicles/${vid}/kb/errors?q=A3E612`)).data.errors[0];
    assert.equal(e.trace.parts[0].article.article_no, '11656867');
    assert.equal((await put({ bmk: 'Y86', article_no: '' })).data.link, null);
    assert.equal((await put({ bmk: '<b>', article_no: '1' })).status, 400);
  });
});
