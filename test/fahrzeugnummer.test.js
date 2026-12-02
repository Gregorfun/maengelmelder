// ID-Nr. erneut vergeben: nur wenn das alte Fahrzeug inaktiv ist und die FIN eine andere; die Akte bleibt getrennt.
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
async function req(who, method, url, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (jar[who]) headers.Cookie = jar[who];
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : null };
}
const a = (method, url, body) => req('admin1', method, url, body);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-nummer-'));
  const config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  await createUser(db, config, { username: 'admin1', display_name: 'Admin', role: 'admin', password: 'passwort-123' });
  const app = createApp({ config, db, logger: { log() {}, error() {} } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  await a('POST', '/api/auth/login', { username: 'admin1', password: 'passwort-123' });
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('ID-Nr. erneut vergeben', () => {
  let oldId; let newId;
  test('Altes Fahrzeug mit Historie, danach inaktiv', async () => {
    const r = await a('POST', '/api/vehicles', { number: '1060', name: 'Liebherr LTM 1060-3.1', type: 'kran', vin: 'WLH-111' });
    assert.equal(r.status, 201);
    oldId = r.data.vehicle.id;
    assert.equal((await a('POST', `/api/vehicles/${oldId}/repairs`, { date: '2025-05-01', description: 'Hydraulikpumpe getauscht' })).status, 201);
    assert.equal((await a('POST', '/api/vehicles', { number: '1060', name: 'x', type: 'kran', vin: 'ANDERE' })).status, 409, 'solange aktiv: vergeben');
    assert.equal((await a('PATCH', `/api/vehicles/${oldId}`, { active: false })).status, 200);
  });

  test('Ohne FIN oder mit gleicher FIN abgelehnt', async () => {
    const ohne = await a('POST', '/api/vehicles', { number: '1060', name: 'Neu', type: 'kran' });
    assert.equal(ohne.status, 400);
    assert.match(ohne.data.error, /FIN/);
    const gleich = await a('POST', '/api/vehicles', { number: '1060', name: 'Neu', type: 'kran', vin: 'wlh 111' });
    assert.equal(gleich.status, 409);
    assert.match(gleich.data.error, /dasselbe Fahrzeug.*aktivieren/);
  });

  test('Andere FIN: neues Fahrzeug mit gleicher ID-Nr., eigene (leere) Akte', async () => {
    const r = await a('POST', '/api/vehicles', { number: '1060', name: 'Liebherr LTM 1070-4.2', type: 'kran', vin: 'WLH-222' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    newId = r.data.vehicle.id;
    const keys = db.prepare('SELECT id, file_key FROM vehicles WHERE number = ? ORDER BY id').all('1060');
    assert.deepEqual(keys.map((k) => k.file_key), ['1060', `1060~${newId}`]);
    assert.equal((await a('GET', `/api/vehicles/${newId}/file`)).data.counts.repairs, 0, 'neues Fahrzeug erbt keine Historie');
    assert.equal((await a('GET', `/api/vehicles/${oldId}/file`)).data.counts.repairs, 1, 'altes behält seine Historie');
    await a('POST', `/api/vehicles/${newId}/repairs`, { date: '2026-12-02', description: 'Erstinspektion' });
    assert.equal((await a('GET', `/api/vehicles/${oldId}/file`)).data.counts.repairs, 1);
    assert.equal((await a('GET', `/api/vehicles/${newId}/file`)).data.counts.repairs, 1);
  });

  test('QR-Code/Suche nach der Nummer findet das aktive Fahrzeug', async () => {
    assert.equal((await a('GET', '/api/vehicles/lookup?nr=1060')).data.vehicle.id, newId);
    assert.equal((await req('gast', 'GET', '/api/reports/public/vehicle?nr=1060')).data.vehicle.id, newId);
  });

  test('Altes wieder aktivieren geht nicht, solange die Nummer aktiv vergeben ist', async () => {
    const r = await a('PATCH', `/api/vehicles/${oldId}`, { active: true });
    assert.equal(r.status, 409);
    assert.match(r.data.error, /aktive Fahrzeug/);
  });

  test('Nummer ändern: die Akte wandert mit (fester Aktenschlüssel)', async () => {
    assert.equal((await a('PATCH', `/api/vehicles/${newId}`, { number: '1071' })).status, 200);
    assert.equal((await a('GET', `/api/vehicles/${newId}/file`)).data.counts.repairs, 1);
    // jetzt ist 1060 wieder frei – das alte Fahrzeug darf zurück
    assert.equal((await a('PATCH', `/api/vehicles/${oldId}`, { active: true })).status, 200);
  });
});

describe('Migration', () => {
  test('Bestehende Fahrzeuge: Aktenschlüssel = Nummer, aktive Nummer bleibt eindeutig', () => {
    const old = new Database(path.join(dir, 'alt.db'));
    old.pragma('foreign_keys = ON');
    migrate(old, 14);
    const now = new Date().toISOString();
    old.prepare(`INSERT INTO vehicles (number, name, type, created_at, updated_at) VALUES ('K-07', 'Kran', 'kran', ?, ?)`).run(now, now);
    migrate(old);
    assert.equal(old.prepare('SELECT file_key FROM vehicles').pluck().get(), 'K-07');
    assert.throws(() => old.prepare(`INSERT INTO vehicles (number, name, type, created_at, updated_at) VALUES ('k-07', 'Zweiter', 'kran', ?, ?)`).run(now, now), /UNIQUE/);
    old.close();
  });
});
