// Werkstattmeister/Vertretung ordnen zu, Fehleranalyse vor der Zuordnung, Mechaniker sehen nur eigene Aufträge.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import { keywords } from '../server/analysis.js';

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
            zusammenfassung: 'Vermutlich Schlauch an der Abstützung', ursachen: [{ ursache: 'Schlauch porös', wahrscheinlichkeit: 'hoch', begruendung: 'Gleicher Fehler 2025' }],
            pruefschritte: ['Sichtprüfung Schlauch'], teile: ['Hydraulikschlauch'], sicherheit: ['Abstützung nicht belasten'], wiederholung: 'Wiederholung',
          }) }],
        };
      },
    },
  },
};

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
const kinds = async (who) => (await req(who, 'GET', '/api/messages')).data.messages.map((m) => m.kind);

let vid; let reportId; let orderId; let otherOrderId;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-meister-'));
  config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4', ANTHROPIC_API_KEY: 'test-key' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['f1', 'fahrer'], ['meister', 'werkstatt'], ['vertretung', 'werkstatt'], ['buero', 'werkstatt'],
    ['m1', 'mechaniker'], ['m2', 'mechaniker'], ['a1', 'admin']]) {
    ids[u] = Number(await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' }));
  }
  const now = new Date().toISOString();
  vid = db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at)
    VALUES ('1003', 'Liebherr LTM 1090', 'KR-K 1003', 'kran', 1, ?, ?)`).run(now, now).lastInsertRowid;
  db.prepare(`INSERT INTO legacy_repairs (vehicle_number, date, description, parts) VALUES
    ('1003', '2025-06-01', 'Hydraulikschlauch Abstützung hinten links getauscht', 'Schlauch DN10'),
    ('1003', '2025-03-01', 'Scheibenwischer erneuert', NULL)`).run();
  const app = createApp({ config, db, logger: { log() {}, error() {}, warn() {} }, aiClient: fakeAi });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of Object.keys(ids)) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Werkstattmeister und Vertretung', () => {
  test('Admin macht Meister und Vertretung zu Werkstattleitern', async () => {
    for (const u of ['meister', 'vertretung']) {
      const r = await req('a1', 'PATCH', `/api/users/${ids[u]}`, { role: 'werkstattleiter' });
      assert.equal(r.status, 200);
      assert.equal(r.data.user.role, 'werkstattleiter');
      assert.equal(r.data.user.is_meister, true);
      await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' }); // Rollenwechsel meldet ab
    }
    assert.equal((await req('meister', 'GET', '/api/auth/me')).data.user.is_meister, true);
    assert.ok((await req('meister', 'GET', '/api/auth/me')).data.user.perms.includes('zuordnen'));
    assert.equal((await req('buero', 'GET', '/api/auth/me')).data.user.is_meister, false);
  });

  test('Neue Meldung geht an Meister, Vertretung und Admin – nicht an die übrige Werkstatt', async () => {
    const r = await req('f1', 'POST', '/api/reports', {
      vehicle_id: vid, areas: ['hydraulik'], readiness: 'eingeschraenkt', description: 'Abstützung hinten links verliert Öl am Schlauch',
    });
    assert.equal(r.status, 201);
    reportId = r.data.report.id;
    assert.deepEqual(await kinds('meister'), ['meldung']);
    assert.deepEqual(await kinds('vertretung'), ['meldung']);
    assert.deepEqual(await kinds('a1'), ['meldung']);
    assert.deepEqual(await kinds('buero'), []);
    assert.deepEqual(await kinds('m1'), []);
  });

  test('Ohne Meister-Kennzeichnung: Eingang lesen ja, zuordnen nein', async () => {
    const inbox = await req('buero', 'GET', '/api/reports/inbox');
    assert.equal(inbox.status, 200);
    assert.equal(inbox.data.can_assign, false);
    assert.equal((await req('meister', 'GET', '/api/reports/inbox')).data.can_assign, true);
    for (const [m, url, body] of [
      ['POST', `/api/reports/${reportId}/order`, { mechanic_id: ids.m1 }],
      ['POST', `/api/reports/${reportId}/reject`, { reason: 'Nicht zuständig' }],
      ['PATCH', `/api/reports/${reportId}/readiness`, { readiness: 'nicht' }],
      ['POST', `/api/reports/${reportId}/analysis`, {}],
    ]) {
      const r = await req('buero', m, url, body);
      assert.equal(r.status, 403, url);
      assert.match(r.data.error, /Meldungen zuordnen/);
    }
    assert.equal((await req('m1', 'GET', '/api/reports/inbox')).status, 403);
  });

  test('Analyse auf Knopfdruck: Historie, Häufung, KI-Vorschlag – ohne Namen', async () => {
    const r = await req('vertretung', 'POST', `/api/reports/${reportId}/analysis`, {});
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const a = r.data.analysis;
    assert.equal(a.created_by, 'Name vertretung');
    assert.equal(a.facts.similar_repairs.length, 1);
    assert.match(a.facts.similar_repairs[0].description, /Hydraulikschlauch Abstützung/);
    assert.ok(a.facts.similar_repairs[0].matches.length >= 2);
    assert.equal(a.ai.zusammenfassung, 'Vermutlich Schlauch an der Abstützung');
    const sent = fakeAi.calls.at(-1).messages[0].content;
    assert.match(sent, /Abstützung hinten links verliert Öl/);
    assert.match(sent, /Hydraulikschlauch Abstützung hinten links getauscht/);
    assert.doesNotMatch(sent, /Name f1|Name vertretung/);
    const inbox = await req('meister', 'GET', '/api/reports/inbox');
    assert.equal(inbox.data.reports.find((x) => x.id === reportId).analysis.ai, true);
    // ohne KI (z. B. Schlüssel fehlt oder bewusst abgewählt)
    const calls = fakeAi.calls.length;
    const noAi = await req('meister', 'POST', `/api/reports/${reportId}/analysis`, { ai: false });
    assert.equal(noAi.data.analysis.ai, null);
    assert.equal(fakeAi.calls.length, calls);
    await req('meister', 'POST', `/api/reports/${reportId}/analysis`, {});
  });

  test('Meister ordnet zu → Mechaniker bekommt Auftrag samt Analyse', async () => {
    const o = await req('meister', 'POST', `/api/reports/${reportId}/order`, { mechanic_id: ids.m1 });
    assert.equal(o.status, 201, JSON.stringify(o.data));
    orderId = o.data.order.id;
    assert.deepEqual(await kinds('m1'), ['zuweisung']);
    const mine = await req('m1', 'GET', '/api/orders/mine');
    assert.deepEqual(mine.data.orders.map((x) => x.id), [orderId]);
    const detail = await req('m1', 'GET', `/api/orders/${orderId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.order.can_assign, false);
    assert.equal(detail.data.order.analyses.length, 1);
    assert.equal(detail.data.order.analyses[0].ai.teile[0], 'Hydraulikschlauch');
    assert.equal((await req('m1', 'GET', `/api/reports/${reportId}/analysis`)).status, 200);
    assert.equal((await req('m2', 'GET', `/api/reports/${reportId}/analysis`)).status, 404);
  });
});

describe('Mechaniker', () => {
  test('sieht nur eigene Aufträge, kein Board, kein Eingang', async () => {
    const r2 = await req('f1', 'POST', '/api/reports', { vehicle_id: vid, areas: ['reifen'], readiness: 'kann_warten', description: 'Reifen abgefahren' });
    const o2 = await req('a1', 'POST', `/api/reports/${r2.data.report.id}/order`, { mechanic_id: ids.m2 });
    otherOrderId = o2.data.order.id;
    assert.equal((await req('m1', 'GET', '/api/orders/board')).status, 403);
    assert.equal((await req('m1', 'GET', '/api/orders/archive')).status, 403);
    assert.equal((await req('m1', 'GET', `/api/orders/${otherOrderId}`)).status, 404);
    assert.equal((await req('m1', 'POST', `/api/orders/${otherOrderId}/time`, { hours: 1, activity: 'x' })).status, 404);
    assert.equal((await req('m1', 'GET', '/api/users/mechanics')).status, 200);
  });

  test('bearbeitet eigenen Auftrag: Status, Zeit (nur für sich), Material, Abschluss – aber nicht umhängen', async () => {
    assert.equal((await req('m1', 'PATCH', `/api/orders/${orderId}`, { status: 'in_arbeit' })).data.order.status, 'in_arbeit');
    assert.equal((await req('m1', 'PATCH', `/api/orders/${orderId}`, { mechanic_id: ids.m2 })).status, 403);
    assert.equal((await req('m1', 'PATCH', `/api/orders/${orderId}`, { planned_date: '2026-12-10' })).status, 403);
    const t = await req('m1', 'POST', `/api/orders/${orderId}/time`, { mechanic_id: ids.m2, hours: 1.5, activity: 'Schlauch getauscht' });
    assert.equal(t.status, 201);
    assert.equal(t.data.order.time_entries[0].mechanic_id, ids.m1);
    assert.equal((await req('m1', 'POST', `/api/orders/${orderId}/material`, { name: 'Hydraulikschlauch', quantity: 1, unit: 'Stk' })).status, 201);
    // Vertretung hängt um → Zuweisung an m2
    assert.equal((await req('vertretung', 'PATCH', `/api/orders/${orderId}`, { mechanic_id: ids.m2 })).status, 200);
    assert.equal((await req('m1', 'GET', `/api/orders/${orderId}`)).status, 404);
    assert.equal((await req('m2', 'GET', '/api/messages')).data.messages[0].kind, 'zuweisung');
    const done = await req('m2', 'POST', `/api/orders/${orderId}/complete`, { final_report: 'Schlauch getauscht, dicht' });
    assert.equal(done.status, 200);
  });

  test('liest die Fahrzeugakte, darf sie aber nicht ändern; kann melden', async () => {
    assert.equal((await req('m1', 'GET', `/api/vehicles/${vid}/file`)).status, 200);
    assert.equal((await req('m1', 'GET', `/api/vehicles/${vid}/history`)).status, 200);
    assert.equal((await req('m1', 'POST', `/api/vehicles/${vid}/repairs`, { date: '2026-12-01', description: 'x' })).status, 403);
    assert.equal((await req('m1', 'GET', '/api/vehicles')).status, 200); // Fahrzeug suchen ohne QR-Code
    const own = await req('m1', 'POST', '/api/reports', { vehicle_id: vid, areas: ['bremsen'], readiness: 'nicht', description: 'Bremse zieht schief' });
    assert.equal(own.status, 201);
  });
});

describe('Analyse-Hilfen', () => {
  test('Stichwörter ohne Füllwörter, Endungen gekürzt', () => {
    assert.deepEqual(keywords('Die Abstützung hinten links verliert Öl'), ['abstütz', 'verliert']);
  });
});
