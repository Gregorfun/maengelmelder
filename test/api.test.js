import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser, ensureInitialAdmin } from '../server/services.js';

let server;
let db;
let baseUrl;
let tmpDir;
let vehicleId;
let mechanicId;

/** Minimaler HTTP-Client mit Cookie-Speicher und Origin-Header (wie ein Browser). */
class Client {
  constructor() {
    this.cookie = '';
  }

  async req(method, url, body, { origin = baseUrl, raw = false } = {}) {
    const headers = { Accept: 'application/json' };
    if (origin) headers.Origin = origin;
    if (this.cookie) headers.Cookie = this.cookie;
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(baseUrl + url, { method, headers, body: payload, redirect: 'manual' });
    const set = res.headers.getSetCookie();
    for (const c of set) {
      const [pair] = c.split(';');
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    if (raw) return res;
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }

  get(url) { return this.req('GET', url); }
  post(url, body) { return this.req('POST', url, body); }
  patch(url, body) { return this.req('PATCH', url, body); }
  del(url) { return this.req('DELETE', url); }

  async login(username, password) {
    const r = await this.post('/api/auth/login', { username, password });
    assert.equal(r.status, 200, `Login ${username}: ${JSON.stringify(r.data)}`);
    return r;
  }
}

const driver = new Client();
const workshop = new Client();
const admin = new Client();

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maengelmelder-test-'));
  const config = readConfig({
    DATA_DIR: tmpDir,
    BASE_URL: 'http://127.0.0.1',
    ADMIN_PASSWORD: 'admin-start-123',
    BCRYPT_ROUNDS: '4',
  });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  await ensureInitialAdmin(db, config, { log() {} });
  await createUser(db, config, { username: 'fahrer1', display_name: 'Fritz Fahrer', role: 'fahrer', password: 'fahrer-pass-1' });
  mechanicId = Number(await createUser(db, config, { username: 'werk1', display_name: 'Wera Werkstatt', role: 'werkstatt', password: 'werk-pass-1' }));
  db.prepare("UPDATE users SET role = 'werkstattleiter' WHERE id = ?").run(mechanicId); // Werkstattleiter: ordnet zu
  const now = new Date().toISOString();
  vehicleId = Number(db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at)
    VALUES ('K-07', 'Liebherr LTM 1050', 'AB-K 107', 'kran', 1, ?, ?)`).run(now, now).lastInsertRowid);

  const app = createApp({ config, db, logger: { log() {}, error: console.error } });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Login', () => {
  test('falsches Passwort wird abgelehnt', async () => {
    const r = await new Client().post('/api/auth/login', { username: 'fahrer1', password: 'falsch-falsch' });
    assert.equal(r.status, 401);
    assert.match(r.data.error, /falsch/);
  });

  test('Login setzt HttpOnly-Cookie mit SameSite=Lax', async () => {
    const c = new Client();
    const res = await c.req('POST', '/api/auth/login', { username: 'fahrer1', password: 'fahrer-pass-1' }, { raw: true });
    assert.equal(res.status, 200);
    const cookie = res.headers.getSetCookie().join('\n');
    assert.match(cookie, /mm_session=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
  });

  test('Fahrer, Werkstatt und Admin melden sich an; /me liefert die Rolle', async () => {
    await driver.login('fahrer1', 'fahrer-pass-1');
    await workshop.login('werk1', 'werk-pass-1');
    const r = await admin.login('admin', 'admin-start-123');
    assert.equal(r.data.user.role, 'admin');
    assert.equal(r.data.user.must_change_password, true);
    const me = await driver.get('/api/auth/me');
    assert.equal(me.data.user.username, 'fahrer1');
  });

  test('Admin muss beim ersten Login das Passwort ändern', async () => {
    const blocked = await admin.get('/api/users');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, 'PASSWORD_CHANGE_REQUIRED');
    const ch = await admin.post('/api/auth/password', { current_password: 'admin-start-123', new_password: 'neues-admin-pw-1' });
    assert.equal(ch.status, 200);
    const ok = await admin.get('/api/users');
    assert.equal(ok.status, 200);
  });

  test('Anfrage von fremder Herkunft wird abgelehnt (CSRF)', async () => {
    const r = await driver.req('POST', '/api/auth/logout', undefined, { origin: 'https://boese.example' });
    assert.equal(r.status, 403);
  });

  test('Rate-Limit nach zu vielen Fehlversuchen', async () => {
    const c = new Client();
    let last;
    for (let i = 0; i < 11; i++) last = await c.post('/api/auth/login', { username: 'werk1', password: 'falsch!!' });
    assert.equal(last.status, 429);
    server.listeners('request')[0].locals.limiter.reset();
  });
});

let reportId;
let reportId2;
let orderId;

describe('Meldung anlegen', () => {
  test('Fahrer meldet einen Mangel mit Foto (Multipart)', async () => {
    const fd = new FormData();
    fd.set('vehicle_id', String(vehicleId));
    fd.append('areas', 'hydraulik');
    fd.append('areas', 'sicherheit');
    fd.set('readiness', 'eingeschraenkt');
    fd.set('description', 'Hydraulikschlauch am Ausleger undicht, LMB zeigt Fehler.');
    fd.set('operating_hours', '12345,5');
    fd.set('location_text', 'Baustelle Hafen');
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    fd.append('files', new Blob([png], { type: 'image/png' }), 'schlauch.png');
    const r = await driver.post('/api/reports', fd);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.report.number, 'M-1001');
    assert.deepEqual(r.data.report.areas, ['hydraulik', 'sicherheit']);
    assert.equal(r.data.report.operating_hours, 12345.5);
    assert.equal(r.data.report.files.length, 1);
    assert.equal(r.data.report.progress, 'gemeldet');
    reportId = r.data.report.id;
    assert.equal(r.data.report.readiness, 'eingeschraenkt');

    const file = await driver.req('GET', `/api/files/${r.data.report.files[0].id}`, undefined, { raw: true });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'image/png');
    const anon = await new Client().req('GET', `/api/files/${r.data.report.files[0].id}`, undefined, { raw: true });
    assert.equal(anon.status, 401);
  });

  test('Nicht-Bild-Dateien werden abgelehnt', async () => {
    const fd = new FormData();
    fd.set('vehicle_id', String(vehicleId));
    fd.append('areas', 'motor');
    fd.set('readiness', 'kann_warten');
    fd.set('description', 'Test');
    fd.append('files', new Blob(['<svg onload="alert(1)"/>'], { type: 'image/svg+xml' }), 'x.svg');
    const r = await driver.post('/api/reports', fd);
    assert.equal(r.status, 415);
  });

  test('„Nicht einsatzbereit“ setzt nur die Werkstatt', async () => {
    const blocked = await driver.post('/api/reports', { vehicle_id: vehicleId, areas: ['motor'], readiness: 'nicht', description: 'Motor aus' });
    assert.equal(blocked.status, 403);
    assert.match(blocked.data.error, /nur die Werkstatt/);
    assert.equal((await driver.req('PATCH', `/api/reports/${reportId}/readiness`, { readiness: 'nicht' })).status, 403);
    const up = await workshop.req('PATCH', `/api/reports/${reportId}/readiness`, { readiness: 'nicht' });
    assert.equal(up.status, 200, JSON.stringify(up.data));
    assert.equal(up.data.report.readiness, 'nicht');
    assert.equal((await workshop.req('PATCH', `/api/reports/${reportId}/readiness`, { readiness: 'kaputt' })).status, 400);
  });

  test('Validierung: Bereich ist Pflicht', async () => {
    const r = await driver.post('/api/reports', { vehicle_id: vehicleId, areas: [], readiness: 'eingeschraenkt', description: 'abc' });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Bereich/);
  });

  test('Fahrzeugstatus wird aus offenen Meldungen berechnet', async () => {
    const r2 = await driver.post('/api/reports', {
      vehicle_id: vehicleId, areas: ['reifen'], readiness: 'eingeschraenkt', description: 'Reifen vorne links abgefahren',
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.data.report.number, 'M-1002');
    reportId2 = r2.data.report.id;
    const v = await workshop.get('/api/vehicles');
    const k07 = v.data.vehicles.find((x) => x.id === vehicleId);
    assert.equal(k07.status, 'nicht');
    assert.equal(k07.open_reports, 2);
  });

  test('Eingang zeigt die dringendste Meldung zuerst', async () => {
    const r = await workshop.get('/api/reports/inbox');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.reports.map((x) => x.number), ['M-1001', 'M-1002']);
    const d = await workshop.get('/api/dashboard');
    assert.equal(d.data.new_reports, 2);
    assert.equal(d.data.vehicles_not_ready, 1);
    assert.equal(d.data.latest_critical.number, 'M-1001');
  });
});

describe('Auftrag', () => {
  test('Auftrag aus Meldung erstellen und zweite Meldung anhängen', async () => {
    const r = await workshop.post(`/api/reports/${reportId}/order`, { mechanic_id: mechanicId });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const yy = String(new Date().getFullYear() % 100).padStart(2, '0');
    assert.equal(r.data.order.number, `WA-${yy}-0001`);
    assert.equal(r.data.order.status, 'offen');
    orderId = r.data.order.id;

    const again = await workshop.post(`/api/reports/${reportId}/order`, {});
    assert.equal(again.status, 409);

    const a = await workshop.post(`/api/reports/${reportId2}/attach`, { order_id: orderId });
    assert.equal(a.status, 200);
    assert.equal(a.data.order.report_count, 2);

    const mine = await driver.get('/api/reports/mine');
    assert.ok(mine.data.reports.every((x) => x.progress === 'auftrag'));
  });

  test('Status setzen: In Arbeit / Wartet auf Teile wird dem Fahrer angezeigt', async () => {
    let r = await workshop.patch(`/api/orders/${orderId}`, { status: 'wartet_teile' });
    assert.equal(r.status, 200);
    let mine = await driver.get('/api/reports/mine');
    assert.ok(mine.data.reports.every((x) => x.progress === 'wartet_teile'));
    r = await workshop.patch(`/api/orders/${orderId}`, { status: 'in_arbeit' });
    assert.equal(r.data.order.status, 'in_arbeit');
    mine = await driver.get('/api/reports/mine');
    assert.ok(mine.data.reports.every((x) => x.progress === 'in_arbeit'));
  });

  test('Zeit buchen', async () => {
    const r = await workshop.post(`/api/orders/${orderId}/time`, {
      mechanic_id: mechanicId, hours: '2,5', activity: 'Schlauch getauscht', work_date: '2026-11-30',
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.order.time_entries.length, 1);
    assert.equal(r.data.order.time_entries[0].hours, 2.5);
    assert.equal(r.data.order.total_hours, 2.5);
    const bad = await workshop.post(`/api/orders/${orderId}/time`, { mechanic_id: mechanicId, hours: 30, activity: 'x' });
    assert.equal(bad.status, 400);
  });

  test('Material buchen', async () => {
    const r = await workshop.post(`/api/orders/${orderId}/material`, {
      article_no: 'HY-4711', name: 'Hydraulikschlauch DN10', quantity: 1, unit: 'Stk',
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.order.materials[0].article_no, 'HY-4711');
  });

  test('Auftrag abschließen: Meldungen werden „Behoben“, Fahrzeug wieder einsatzbereit', async () => {
    const noReport = await workshop.post(`/api/orders/${orderId}/complete`, { final_report: '' });
    assert.equal(noReport.status, 400);
    const r = await workshop.post(`/api/orders/${orderId}/complete`, { final_report: 'Schlauch erneuert, Dichtheit geprüft.' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.order.status, 'erledigt');
    assert.ok(r.data.order.reports.every((x) => x.status === 'behoben'));

    const mine = await driver.get('/api/reports/mine');
    assert.ok(mine.data.reports.every((x) => x.progress === 'behoben'));
    const v = await workshop.get('/api/vehicles');
    assert.equal(v.data.vehicles.find((x) => x.id === vehicleId).status, 'bereit');

    const locked = await workshop.post(`/api/orders/${orderId}/time`, { mechanic_id: mechanicId, hours: 1, activity: 'nachträglich' });
    assert.equal(locked.status, 409);

    const board = await workshop.get('/api/orders/board');
    assert.equal(board.data.columns.erledigt.length, 1);
    const archive = await workshop.get('/api/orders/archive?q=Schlauch');
    assert.equal(archive.data.orders.length, 1);
  });

  test('Meldung ablehnen mit Begründung', async () => {
    const created = await driver.post('/api/reports', {
      vehicle_id: vehicleId, areas: ['sonstiges'], readiness: 'kann_warten', description: 'Radio rauscht',
    });
    const noReason = await workshop.post(`/api/reports/${created.data.report.id}/reject`, { reason: '' });
    assert.equal(noReason.status, 400);
    const r = await workshop.post(`/api/reports/${created.data.report.id}/reject`, { reason: 'Kein Werkstattthema, bitte Dispo.' });
    assert.equal(r.status, 200);
    assert.equal(r.data.report.progress, 'abgelehnt');
    assert.equal(r.data.report.reject_reason, 'Kein Werkstattthema, bitte Dispo.');
  });
});

describe('Rechteprüfung', () => {
  test('Fahrer darf keine Aufträge sehen oder ändern', async () => {
    const created = await driver.post('/api/reports', {
      vehicle_id: vehicleId, areas: ['bremsen'], readiness: 'eingeschraenkt', description: 'Bremse quietscht',
    });
    const rid = created.data.report.id;
    assert.equal((await driver.post(`/api/reports/${rid}/order`, {})).status, 403);
    assert.equal((await driver.post(`/api/reports/${rid}/reject`, { reason: 'abc' })).status, 403);
    assert.equal((await driver.get('/api/orders/board')).status, 403);
    assert.equal((await driver.patch(`/api/orders/${orderId}`, { status: 'offen' })).status, 403);
    assert.equal((await driver.post(`/api/orders/${orderId}/time`, { mechanic_id: mechanicId, hours: 1, activity: 'x' })).status, 403);
    assert.equal((await driver.post(`/api/orders/${orderId}/complete`, { final_report: 'xyz' })).status, 403);
    assert.equal((await driver.get('/api/reports/inbox')).status, 403);
  });

  test('Werkstattleiter verwaltet keine Benutzer und Fahrzeuge – darf aber neue Fahrzeuge anlegen', async () => {
    assert.equal((await workshop.get('/api/users')).status, 403);
    assert.equal((await workshop.patch(`/api/vehicles/${vehicleId}`, { name: 'x' })).status, 403);
    const created = await workshop.post('/api/vehicles', { number: 'X-1', name: 'VW Caddy', type: 'pkw' });
    assert.equal(created.status, 201);
    assert.equal(created.data.onboarding, true, 'Einlese-Job angelegt');
    assert.equal((await driver.post('/api/vehicles', { number: 'X-2', name: 'x', type: 'pkw' })).status, 403);
  });

  test('Ohne Login: 401', async () => {
    const r = await new Client().get('/api/reports/mine');
    assert.equal(r.status, 401);
  });

  test('Admin legt Fahrzeug und Benutzer an; deaktivierter Benutzer verliert die Sitzung', async () => {
    const v = await admin.post('/api/vehicles', { number: 'P-02', name: 'VW Caddy', plate: 'ab-p 202', type: 'pkw' });
    assert.equal(v.status, 201);
    assert.equal(v.data.vehicle.plate, 'AB-P 202');
    const qr = await admin.req('GET', `/api/vehicles/${v.data.vehicle.id}/qr.svg`, undefined, { raw: true });
    assert.equal(qr.status, 200);
    assert.match(await qr.text(), /<svg/);

    const u = await admin.post('/api/users', {
      username: 'fahrer2', display_name: 'Frieda', role: 'fahrer', password: 'start-pass-2', must_change_password: false,
    });
    assert.equal(u.status, 201);
    const c = new Client();
    await c.login('fahrer2', 'start-pass-2');
    assert.equal((await c.get('/api/reports/mine')).status, 200);
    await admin.patch(`/api/users/${u.data.user.id}`, { active: false });
    assert.equal((await c.get('/api/reports/mine')).status, 401);
  });

  test('Fuhrpark-Import über die API: nur Admin, Prüflauf und Import', async () => {
    const csv = 'id,typ,hersteller,kennzeichen,fahrgestellnummer,baujahr,standort,notizen\nFZ-0042,Liebherr LTM 1100,Liebherr,KLE-AB 123,W09X,2017,Halle Nord,Mobilkran\n';
    assert.equal((await workshop.post('/api/vehicles/import', { csv })).status, 403);
    const dry = await admin.post('/api/vehicles/import', { csv, dry_run: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.data));
    assert.equal(dry.data.result.created.length, 1);
    assert.equal((await admin.get('/api/vehicles')).data.vehicles.some((v) => v.number === 'FZ-0042'), false);
    const real = await admin.post('/api/vehicles/import', { csv });
    assert.equal(real.data.result.created[0].type, 'kran');
    const v = (await admin.get('/api/vehicles')).data.vehicles.find((x) => x.number === 'FZ-0042');
    // Fahrer bekommen keine Fahrzeugliste, finden das Fahrzeug aber per Kennzeichen
    assert.equal((await driver.get('/api/vehicles')).status, 403);
    const byPlate = await driver.get(`/api/vehicles/lookup?kennzeichen=${encodeURIComponent('kle ab123')}`);
    assert.equal(byPlate.status, 200);
    assert.equal(byPlate.data.vehicle.number, 'FZ-0042');
    assert.equal((await driver.get(`/api/vehicles/lookup?kennzeichen=${encodeURIComponent('KLE-AB 12')}`)).status, 404);
    assert.equal((await driver.get('/api/vehicles/lookup?kennzeichen=FZ-0042')).status, 404);
    assert.equal(v.location, 'Halle Nord');
    assert.equal(v.year_built, 2017);
  });

  test('Letzter Admin kann sich nicht selbst entziehen', async () => {
    const me = await admin.get('/api/auth/me');
    const r = await admin.patch(`/api/users/${me.data.user.id}`, { role: 'fahrer' });
    assert.equal(r.status, 400);
  });
});

test('Health-Check', async () => {
  const r = await new Client().get('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'ok');
});
