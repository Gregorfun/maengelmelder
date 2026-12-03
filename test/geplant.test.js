// Werkstatt-Termin: voraussichtlicher Reparaturtermin eines Auftrags steht im Kalender; unplausible Jahre werden abgelehnt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';

let dir; let db; let server; let base; let orderId;
const jar = {};
async function req(who, method, url, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (jar[who]) headers.Cookie = jar[who];
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : null };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-geplant-'));
  const config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['wl', 'werkstattleiter'], ['d1', 'dispo']]) {
    await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' });
  }
  const now = new Date().toISOString();
  const vid = db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at)
    VALUES ('079', 'Tadano AC 40', 'SO-FB 79', 'kran', 1, ?, ?)`).run(now, now).lastInsertRowid;
  const app = createApp({ config, db, logger: { log() {}, error: console.error } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['wl', 'd1']) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
  const rep = await req('wl', 'POST', '/api/reports', { vehicle_id: vid, areas: ['reifen'], readiness: 'kann_warten', description: 'Reifen abgefahren' });
  assert.equal(rep.status, 201);
  const ord = await req('wl', 'POST', `/api/reports/${rep.data.report.id}/order`, {});
  assert.equal(ord.status, 201);
  orderId = ord.data.order.id;
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Termin mit Tippfehler im Jahr wird abgelehnt', async () => {
  const bad = await req('wl', 'PATCH', `/api/orders/${orderId}`, { planned_date: '0002-12-14' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Jahr/);
});

test('Termin des Auftrags steht im Kalender und verschwindet mit dem Termin', async () => {
  const ok = await req('wl', 'PATCH', `/api/orders/${orderId}`, { planned_date: '2026-12-14' });
  assert.equal(ok.status, 200);
  const cal = await req('d1', 'GET', '/api/dispo/calendar?month=2026-12');
  assert.equal(cal.status, 200);
  const o = cal.data.orders.find((x) => x.id === orderId);
  assert.ok(o);
  assert.equal(o.planned_date, '2026-12-14');
  assert.equal(o.vehicle_number, '079');
  assert.match(o.topic, /Reifen/);
  assert.equal(cal.data.can_open_orders, false);
  assert.equal((await req('wl', 'GET', '/api/dispo/calendar?month=2026-12')).data.can_open_orders, true);
  assert.equal((await req('wl', 'GET', '/api/dispo/calendar?month=2027-03')).data.orders.length, 0);
  await req('wl', 'PATCH', `/api/orders/${orderId}`, { planned_date: null });
  assert.equal((await req('wl', 'GET', '/api/dispo/calendar?month=2026-12')).data.orders.length, 0);
});

test('Geschätzte Dauer: Auftrag reicht im Kalender über mehrere Tage, Dispo-Bericht übernimmt sie', async () => {
  const bad = await req('wl', 'PATCH', `/api/orders/${orderId}`, { duration_days: -1 });
  assert.equal(bad.status, 400);
  const ok = await req('wl', 'PATCH', `/api/orders/${orderId}`, { planned_date: '2026-11-29', duration_days: 3, duration_hours: 2 });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.order.duration_days, 3);
  assert.equal(ok.data.order.duration_hours, 2);
  // Beginn vor dem Monat, Ende im Monat → steht im Dezember
  const cal = (await req('wl', 'GET', '/api/dispo/calendar?month=2026-12')).data.orders.find((x) => x.id === orderId);
  assert.ok(cal);
  assert.equal(cal.end_date, '2026-12-01');
  assert.equal(cal.duration, '3 Tage + 2 Std.');
  const vid = ok.data.order.vehicle.id;
  const form = await req('wl', 'GET', `/api/dispo/form/${vid}`);
  assert.equal(form.data.duration_days, 3);
  assert.equal(form.data.duration_hours, 2);
  const board = await req('wl', 'GET', '/api/orders/board');
  assert.equal(board.data.can_dispo, true);
  const cleared = await req('wl', 'PATCH', `/api/orders/${orderId}`, { duration_days: null, duration_hours: '' });
  assert.equal(cleared.data.order.duration_days, null);
  assert.equal(cleared.data.order.duration_hours, null);
});

test('Dauer gleich beim Anlegen des Auftrags', async () => {
  const vid = db.prepare('SELECT id FROM vehicles LIMIT 1').pluck().get();
  const rep = await req('wl', 'POST', '/api/reports', { vehicle_id: vid, areas: ['bremsen'], readiness: 'kann_warten', description: 'Bremse quietscht' });
  const ord = await req('wl', 'POST', `/api/reports/${rep.data.report.id}/order`, { duration_days: 0.5 });
  assert.equal(ord.status, 201);
  assert.equal(ord.data.order.duration_days, 0.5);
  assert.equal(ord.data.order.duration_hours, null);
});

test('Board und Auftrag zeigen, dass schon ein Bericht bei der Dispo liegt', async () => {
  const vid = db.prepare('SELECT id FROM vehicles LIMIT 1').pluck().get();
  const before = (await req('wl', 'GET', '/api/orders/board')).data.columns.offen;
  assert.ok(before.length && before.every((o) => o.dispo === null));
  const sent = await req('wl', 'POST', '/api/dispo', { vehicle_id: vid, body: '1. Reifen abgefahren', duration_days: 1 });
  assert.equal(sent.status, 201);
  const after = (await req('wl', 'GET', '/api/orders/board')).data.columns.offen;
  assert.ok(after.every((o) => o.dispo && o.dispo.id === sent.data.request.id && o.dispo.status === 'offen'));
  assert.equal((await req('wl', 'GET', `/api/orders/${orderId}`)).data.order.dispo.id, sent.data.request.id);
  await req('wl', 'POST', `/api/dispo/${sent.data.request.id}/status`, { status: 'zurueckgezogen' });
  assert.equal((await req('wl', 'GET', `/api/orders/${orderId}`)).data.order.dispo, null);
});
