// Rollen & Rechte: Voreinstellung, Matrix speichern (Voraussetzungen, gesperrte Rechte, Admin), Wirkung auf die API, Migration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { migrate, openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';

let dir; let db; let server; let base;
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
const login = (u) => req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
const perms = async (u) => (await req(u, 'GET', '/api/auth/me')).data.user.perms;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-rollen-'));
  const config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['f1', 'fahrer'], ['m1', 'mechaniker'], ['w1', 'werkstatt'], ['l1', 'werkstattleiter'], ['d1', 'dispo'], ['a1', 'admin']]) {
    ids[u] = Number(await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' }));
  }
  const app = createApp({ config, db, logger: { log() {}, error: console.error } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of Object.keys(ids)) await login(u);
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Voreinstellung', () => {
  test('Abfolge Fahrer → Mechaniker → Werkstatt → Werkstattleiter → Admin; Dispo eigener Zweig', async () => {
    const f = await perms('f1');
    const m = await perms('m1');
    const w = await perms('w1');
    const l = await perms('l1');
    const d = await perms('d1');
    const a = await perms('a1');
    for (const k of f) assert.ok(m.includes(k), `Mechaniker hat ${k}`);
    for (const k of m) assert.ok(w.includes(k), `Werkstatt hat ${k}`);
    for (const k of w) assert.ok(l.includes(k), `Werkstattleiter hat ${k}`);
    for (const k of l) assert.ok(a.includes(k), `Admin hat ${k}`);
    assert.ok(l.includes('zuordnen') && !w.includes('zuordnen'));
    assert.ok(l.includes('pruef_vorzeitig') && !w.includes('pruef_vorzeitig'));
    assert.deepEqual(d.sort(), ['dispo_sehen', 'dispo_termine', 'pruef_sehen']);
    assert.ok(a.includes('verwaltung') && !l.includes('verwaltung'));
  });
  test('Nur die Verwaltung sieht und ändert die Matrix', async () => {
    assert.equal((await req('l1', 'GET', '/api/roles')).status, 403);
    const r = await req('a1', 'GET', '/api/roles');
    assert.equal(r.status, 200);
    assert.equal(r.data.customized, false);
    assert.equal(r.data.user_counts.werkstattleiter, 1);
  });
});

describe('Fahrzeugliste', () => {
  test('Mechaniker finden Fahrzeuge ohne QR-Code (nur aktive), Fahrer und Dispo nicht', async () => {
    const t = new Date().toISOString();
    const add = db.prepare('INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?)');
    add.run('L-01', 'LTM 1090-4.2', 'SO-FB 1090', 'kran', 1, t, t);
    add.run('L-02', 'Alter Kran', '', 'kran', 0, t, t);
    const m = await req('m1', 'GET', '/api/vehicles?all=1');
    assert.equal(m.status, 200);
    assert.deepEqual(m.data.vehicles.map((v) => v.number), ['L-01']);
    assert.deepEqual((await req('w1', 'GET', '/api/vehicles?all=1')).data.vehicles.map((v) => v.number), ['L-01', 'L-02']);
    assert.equal((await req('f1', 'GET', '/api/vehicles')).status, 403);
    assert.equal((await req('d1', 'GET', '/api/vehicles')).status, 403);
  });
});

describe('Matrix ändern', () => {
  test('Mechaniker bekommt „alle Aufträge bearbeiten“ – „Werkstatt sehen“ kommt automatisch dazu, wirkt sofort', async () => {
    assert.equal((await req('m1', 'GET', '/api/orders/board')).status, 403);
    const cur = (await req('a1', 'GET', '/api/roles')).data.matrix;
    const r = await req('a1', 'PUT', '/api/roles', { matrix: { ...cur, mechaniker: [...cur.mechaniker, 'werkstatt_bearbeiten'] } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.matrix.mechaniker.includes('werkstatt_sehen'));
    assert.equal(r.data.customized, true);
    assert.ok((await perms('m1')).includes('werkstatt_bearbeiten'));
    assert.equal((await req('m1', 'GET', '/api/orders/board')).status, 200);
  });
  test('Dispo verliert Prüffristen – abhängige Rechte fallen mit weg, API sperrt', async () => {
    const cur = (await req('a1', 'GET', '/api/roles')).data.matrix;
    const r = await req('a1', 'PUT', '/api/roles', { matrix: { ...cur, dispo: ['dispo_sehen', 'dispo_termine'] } });
    assert.equal(r.status, 200);
    assert.equal((await req('d1', 'GET', '/api/inspections')).status, 403);
    const err = await req('d1', 'GET', '/api/inspections');
    assert.match(err.data.error, /Prüffristen sehen/);
  });
  test('Gesperrte Rechte und Admin lassen sich nicht ändern; Unbekanntes wird abgelehnt', async () => {
    const cur = (await req('a1', 'GET', '/api/roles')).data.matrix;
    const r = await req('a1', 'PUT', '/api/roles', { matrix: { ...cur, werkstattleiter: [...cur.werkstattleiter, 'verwaltung'], admin: [] } });
    assert.equal(r.status, 200);
    assert.ok(!r.data.matrix.werkstattleiter.includes('verwaltung'));
    assert.ok(r.data.matrix.admin.includes('verwaltung'));
    assert.equal((await req('l1', 'GET', '/api/users')).status, 403);
    assert.equal((await req('a1', 'PUT', '/api/roles', { matrix: { ...cur, fahrer: ['fliegen'] } })).status, 400);
    assert.equal((await req('a1', 'PUT', '/api/roles', { matrix: { fahrer: [] } })).status, 400);
  });
  test('Zurücksetzen stellt die Voreinstellung wieder her', async () => {
    const r = await req('a1', 'DELETE', '/api/roles');
    assert.equal(r.data.customized, false);
    assert.equal((await req('d1', 'GET', '/api/inspections')).status, 200);
    assert.equal((await req('m1', 'GET', '/api/orders/board')).status, 403);
  });
});

describe('Benutzer und Migration', () => {
  test('Neuer Benutzer mit Rolle Werkstattleiter', async () => {
    const r = await req('a1', 'POST', '/api/users', { username: 'neu.leiter', display_name: 'Neu Leiter', role: 'werkstattleiter', password: 'passwort-123' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.user.role, 'werkstattleiter');
    assert.equal(r.data.user.is_meister, true);
  });
  test('Bisheriger Haken „Werkstattmeister“ wird zur Rolle Werkstattleiter', () => {
    const old = new Database(path.join(dir, 'alt.db'));
    old.pragma('foreign_keys = ON');
    migrate(old, 11);
    const now = new Date().toISOString();
    const ins = old.prepare(`INSERT INTO users (username, display_name, password_hash, role, created_at, updated_at, is_meister) VALUES (?, ?, 'x', ?, ?, ?, ?)`);
    ins.run('meister', 'Meister', 'werkstatt', now, now, 1);
    ins.run('buero', 'Büro', 'werkstatt', now, now, 0);
    migrate(old);
    const roles = Object.fromEntries(old.prepare(`SELECT username, role FROM users WHERE username <> 'qr-meldung'`).all().map((u) => [u.username, u.role]));
    assert.deepEqual(roles, { meister: 'werkstattleiter', buero: 'werkstatt' });
    old.close();
  });
});
