// Posteingang (Briefkasten oben rechts), „Nicht einsatzbereit“ nur Werkstatt, Kalender-Details.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import { notify } from '../server/notify.js';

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
const inbox = async (who) => (await req(who, 'GET', '/api/messages')).data;
const kinds = async (who) => (await inbox(who)).messages.map((m) => m.kind).sort();

let vid; let reportId; let orderId; let requestId;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-postfach-'));
  config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['f1', 'fahrer'], ['w1', 'werkstatt'], ['w2', 'werkstatt'], ['a1', 'admin'], ['d1', 'dispo']]) {
    ids[u] = Number(await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' }));
  }
  db.prepare(`UPDATE users SET role = 'werkstattleiter' WHERE role = 'werkstatt'`).run();
  const now = new Date().toISOString();
  vid = db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at)
    VALUES ('1003', 'Liebherr LTM 1090', 'KR-K 1003', 'kran', 1, ?, ?)`).run(now, now).lastInsertRowid;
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

describe('Einsatzbereitschaft', () => {
  test('Fahrer kann „Nicht einsatzbereit“ nicht wählen, die Werkstatt schon', async () => {
    const no = await req('f1', 'POST', '/api/reports', { vehicle_id: vid, areas: ['motor'], readiness: 'nicht', description: 'Motor aus' });
    assert.equal(no.status, 403);
    const ws = await req('w1', 'POST', '/api/reports', { vehicle_id: vid, areas: ['bremsen'], readiness: 'nicht', description: 'Bremse ohne Druck' });
    assert.equal(ws.status, 201);
    assert.equal(ws.data.report.readiness, 'nicht');
  });
});

describe('Posteingang', () => {
  test('Neue Meldung → Werkstatt und Admin, nicht der Melder, nicht die Dispo', async () => {
    // Meldung von w1 aus dem vorigen Test: w1 selbst bekommt nichts
    assert.deepEqual(await kinds('w1'), []);
    assert.deepEqual(await kinds('w2'), ['meldung']);
    const r = await req('f1', 'POST', '/api/reports', {
      vehicle_id: vid, areas: ['hydraulik', 'motor'], readiness: 'eingeschraenkt', description: 'Hydraulik verliert Öl',
    });
    assert.equal(r.status, 201);
    reportId = r.data.report.id;
    const w2 = await inbox('w2');
    assert.equal(w2.unread, 2);
    assert.match(w2.messages[0].title, /^Neue Meldung M-\d+ – 1003 Liebherr/);
    assert.equal(w2.messages[0].route, 'werkstatt/eingang');
    assert.deepEqual(await kinds('a1'), ['meldung', 'meldung']);
    assert.deepEqual(await kinds('w1'), ['meldung']);
    assert.deepEqual(await kinds('f1'), []);
    assert.deepEqual(await kinds('d1'), []);
  });

  test('Neuer Auftrag mit Mechaniker → Zuweisung an den Mechaniker, „Neuer Auftrag“ an die übrigen', async () => {
    const o = await req('w1', 'POST', `/api/reports/${reportId}/order`, { mechanic_id: ids.w2 });
    assert.equal(o.status, 201);
    orderId = o.data.order.id;
    const w2 = (await inbox('w2')).messages;
    assert.equal(w2[0].kind, 'zuweisung');
    assert.match(w2[0].title, /wurde dir zugewiesen/);
    assert.match(w2[0].body, /Von Name w1/);
    assert.equal(w2[0].route, `werkstatt/board/auftrag/${orderId}`);
    assert.equal(w2.filter((m) => m.kind === 'auftrag').length, 0);
    assert.equal((await inbox('a1')).messages[0].kind, 'auftrag');
    assert.equal((await inbox('w1')).messages.filter((m) => m.kind !== 'meldung').length, 0);
  });

  test('Mechaniker umgehängt → Zuweisung an den neuen, nicht an sich selbst', async () => {
    await req('w2', 'PATCH', `/api/orders/${orderId}`, { mechanic_id: ids.w1 });
    assert.equal((await inbox('w1')).messages[0].kind, 'zuweisung');
    const before = (await inbox('w2')).messages.length;
    await req('w2', 'PATCH', `/api/orders/${orderId}`, { mechanic_id: ids.w2 });
    assert.equal((await inbox('w2')).messages.length, before);
  });

  test('Dispo-Ablauf: Bericht → Dispo, Vorschlag → Werkstatt, Entscheidung → Dispo', async () => {
    const d = await req('w1', 'POST', '/api/dispo', {
      vehicle_id: vid, body: '1. 01.12.2026 – Hydraulik: Hydraulik verliert Öl', duration_days: 2, note: 'Halle 2 frei halten',
    });
    assert.equal(d.status, 201, JSON.stringify(d.data));
    requestId = d.data.request.id;
    const dm = (await inbox('d1')).messages;
    assert.equal(dm[0].kind, 'dispo');
    assert.equal(dm[0].route, `dispo/${requestId}`);

    const p = await req('d1', 'POST', `/api/dispo/${requestId}/appointments`, { start_date: '2026-12-07', start_time: '07:00', note: 'Tieflader kommt' });
    assert.equal(p.status, 201);
    for (const u of ['w1', 'w2', 'a1']) assert.equal((await inbox(u)).messages[0].kind, 'termin', u);
    const aid = p.data.request.appointments[0].id;
    const c = await req('w2', 'POST', `/api/dispo/appointments/${aid}`, { action: 'bestaetigen' });
    assert.equal(c.status, 200);
    const d1 = (await inbox('d1')).messages[0];
    assert.equal(d1.kind, 'termin');
    assert.match(d1.title, /^Termin bestätigt: 1003/);
    assert.match(d1.body, /Name w2/);
  });

  test('Gelesen markieren, alle gelesen, fremde Nachricht nicht erreichbar', async () => {
    const w2 = await inbox('w2');
    assert.ok(w2.unread >= 3);
    const first = w2.messages[0];
    const r = await req('w2', 'POST', `/api/messages/${first.id}/read`);
    assert.equal(r.data.unread, w2.unread - 1);
    assert.equal((await req('w1', 'POST', `/api/messages/${first.id}/read`)).status, 404);
    assert.equal((await req('w2', 'GET', '/api/messages/count')).data.unread, w2.unread - 1);
    await req('w2', 'POST', '/api/messages/read-all');
    assert.equal((await req('w2', 'GET', '/api/messages/count')).data.unread, 0);
    assert.equal((await req('d1', 'GET', '/api/messages/count')).status, 200);
    assert.equal((await fetch(`${base}/api/messages`)).status, 401);
  });

  test('Fahrer: Auftrag abgeschlossen → „Behoben“, Meldung abgelehnt → Begründung', async () => {
    const done = await req('w1', 'POST', `/api/orders/${orderId}/complete`, { final_report: 'Schlauch getauscht' });
    assert.equal(done.status, 200);
    const other = await req('f1', 'POST', '/api/reports', { vehicle_id: vid, areas: ['sonstiges'], readiness: 'kann_warten', description: 'Radio rauscht' });
    await req('w1', 'POST', `/api/reports/${other.data.report.id}/reject`, { reason: 'Kein Werkstattthema' });
    const f1 = (await inbox('f1')).messages;
    assert.deepEqual(f1.map((m) => m.kind), ['abgelehnt', 'behoben']);
    assert.match(f1[0].body, /Kein Werkstattthema/);
    assert.equal(f1[1].body, 'Schlauch getauscht');
    assert.equal(f1[0].route, 'meine');
  });

  test('notify: inaktive Benutzer und der Systembenutzer bekommen nichts', () => {
    db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(ids.w2);
    const n = notify(db, config, { kind: 'test', title: 'x', roles: ['werkstatt'] }, { logger: { error() {} } });
    assert.equal(n, 1);
    db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(ids.w2);
    assert.equal(notify(db, config, { kind: 'test', title: 'x' }), 0);
  });
});

describe('Kalender', () => {
  test('Termin trägt Thema, Auftrag, IDs und Zusammenfassung', async () => {
    const c = await req('d1', 'GET', '/api/dispo/calendar?month=2026-12&from=2026-11-30&to=2027-01-10');
    assert.equal(c.status, 200);
    const a = c.data.appointments.find((x) => x.request_id === requestId);
    assert.ok(a);
    assert.equal(a.status, 'bestaetigt');
    assert.equal(a.vehicle_number, '1003');
    assert.equal(a.vehicle_plate, 'KR-K 1003');
    for (const t of ['Bremsen', 'Motor', 'Hydraulik']) assert.match(a.topic, new RegExp(t));
    assert.equal(a.readiness, 'nicht');
    assert.ok(a.orders.length >= 1);
    assert.match(a.orders[0], /^WA-/);
    assert.ok(a.report_numbers.every((n) => /^M-\d+$/.test(n)));
    assert.equal(a.duration, '2 Tage');
    assert.equal(a.end_date, '2026-12-08');
    assert.match(a.summary, /Hydraulik verliert Öl/);
    assert.equal(a.request_note, 'Halle 2 frei halten');
    assert.equal(a.period, '07.12.2026 – 08.12.2026, ab 07:00 Uhr');
    assert.equal(a.report_ids, undefined);
  });
});

describe('Konten zusammenführen', () => {
  test('Alle Verweise wandern ins Zielkonto, Quelle wird deaktiviert, Passwort übernommen', async () => {
    const { mergeUsers } = await import('../server/merge-users.js');
    const src = Number(await createUser(db, config, { username: 'alt.w', display_name: 'Alt', role: 'werkstatt', password: 'alt-passwort-1' }));
    const dst = Number(await createUser(db, config, { username: 'neu.w', display_name: 'Neu Name', role: 'fahrer', password: 'neu-passwort-1' }));
    db.prepare(`UPDATE users SET email = 'x@example.org', telegram_chat_id = '42' WHERE id = ?`).run(src);
    await req('alt', 'POST', '/api/auth/login', { username: 'alt.w', password: 'alt-passwort-1' });
    const r = await req('alt', 'POST', '/api/reports', { vehicle_id: vid, areas: ['motor'], readiness: 'kann_warten', description: 'Zusammenführen' });
    const o = await req('w1', 'POST', `/api/reports/${r.data.report.id}/order`, { mechanic_id: src });
    notify(db, config, { kind: 'test', title: 'an alt', userIds: [src] });

    const res = mergeUsers(db, src, dst, { takePassword: true });
    assert.equal(res.moved['reports.reporter_id'], 1);
    assert.equal(res.moved['orders.mechanic_id'], 1);
    assert.ok(res.moved['messages.user_id'] >= 1);
    for (const [t, c] of (await import('../server/merge-users.js')).USER_REFS) {
      assert.equal(db.prepare(`SELECT COUNT(*) FROM ${t} WHERE ${c} = ?`).pluck().get(src), 0, `${t}.${c}`);
    }
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(dst);
    assert.equal(u.role, 'werkstatt');
    assert.equal(u.display_name, 'Neu Name');
    assert.equal(u.email, 'x@example.org');
    assert.equal(u.telegram_chat_id, '42');
    assert.equal(db.prepare('SELECT active FROM users WHERE id = ?').pluck().get(src), 0);
    assert.equal(db.prepare('SELECT mechanic_id FROM orders WHERE id = ?').pluck().get(o.data.order.id), dst);
    assert.equal((await req('alt', 'GET', '/api/auth/me')).status === 200 && (await req('alt', 'GET', '/api/messages')).status, 401);
    assert.equal((await req('neu', 'POST', '/api/auth/login', { username: 'neu.w', password: 'alt-passwort-1' })).status, 200);
    assert.equal((await req('neu', 'POST', '/api/auth/login', { username: 'alt.w', password: 'alt-passwort-1' })).status, 401);
    assert.throws(() => mergeUsers(db, dst, dst), /identisch/);
  });
});
