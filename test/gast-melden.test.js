// Melden ohne Anmeldung (QR-Code am Fahrzeug): Name Pflicht, Telefon freiwillig, Schutz vor Missbrauch, Anzeige in der Werkstatt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';

let dir; let db; let server; let base;
const jar = {};
async function req(who, method, url, body, { origin = true } = {}) {
  const headers = { Accept: 'application/json' };
  if (origin) headers.Origin = base;
  if (who && jar[who]) headers.Cookie = jar[who];
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
  if (who) for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : null };
}
let kran; let alt;
const form = (fields, files = []) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) fd.append(k, String(x));
  for (const f of files) fd.append('files', new Blob([f.data], { type: f.type }), f.name);
  return fd;
};
const valid = () => ({ vehicle_id: kran, areas: ['hydraulik'], readiness: 'eingeschraenkt', description: 'Abstützung verliert Öl', reporter_name: 'Fabian Overbeck', reporter_phone: '0171 1234567' });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-gast-'));
  const config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['l1', 'werkstattleiter'], ['w1', 'werkstatt'], ['a1', 'admin']]) {
    await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' });
  }
  const now = new Date().toISOString();
  const ins = db.prepare('INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  kran = Number(ins.run('1012', 'Liebherr LTM 1110-5.1', 'SO-FB 1012', 'kran', 1, now, now).lastInsertRowid);
  alt = Number(ins.run('999', 'Alter Kran', 'SO-FB 999', 'kran', 0, now, now).lastInsertRowid);
  const app = createApp({ config, db, logger: { log() {}, error: console.error } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['l1', 'w1', 'a1']) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Fahrzeug zum QR-Code ohne Anmeldung', () => {
  test('aktives Fahrzeug über Nummer, QR-Link oder Kennzeichen – nur Stammdaten', async () => {
    const a = await req(null, 'GET', '/api/reports/public/vehicle?nr=1012');
    assert.equal(a.status, 200);
    assert.deepEqual(Object.keys(a.data.vehicle).sort(), ['active', 'id', 'name', 'number', 'plate', 'type']);
    assert.equal((await req(null, 'GET', `/api/reports/public/vehicle?nr=${encodeURIComponent('https://x.de/?v=1012')}`)).data.vehicle.id, kran);
    assert.equal((await req(null, 'GET', '/api/reports/public/vehicle?kennzeichen=so-fb%201012')).data.vehicle.id, kran);
    assert.equal((await req(null, 'GET', '/api/reports/public/vehicle?nr=999')).status, 404, 'deaktiviertes Fahrzeug');
  });
  test('sonst bleibt alles geschützt', async () => {
    assert.equal((await req(null, 'GET', '/api/vehicles/lookup?nr=1012')).status, 401);
    assert.equal((await req(null, 'GET', '/api/reports/inbox')).status, 401);
    assert.equal((await req(null, 'POST', '/api/reports', form(valid()))).status, 401);
  });
});

describe('Meldung ohne Anmeldung', () => {
  test('mit Name und Foto: landet im Werkstatt-Eingang, Name und Telefon sichtbar, Leitung wird benachrichtigt', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const r = await req(null, 'POST', '/api/reports/public', form(valid(), [{ data: png, type: 'image/png', name: 'leck.png' }]));
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.match(r.data.report.number, /\d/);
    assert.equal(r.data.report.description, undefined, 'Antwort ohne Inhalte');
    const inbox = await req('w1', 'GET', '/api/reports/inbox');
    const rep = inbox.data.reports.find((x) => x.number === r.data.report.number);
    assert.equal(rep.reporter.name, 'Fabian Overbeck');
    assert.equal(rep.reporter.phone, '0171 1234567');
    assert.equal(rep.reporter.guest, true);
    assert.equal(rep.files.length, 1);
    const msgs = db.prepare(`SELECT u.username FROM messages m JOIN users u ON u.id = m.user_id WHERE m.kind = 'meldung'`).pluck().all();
    assert.deepEqual(msgs.sort(), ['a1', 'l1']);
  });
  test('Name ist Pflicht, „nicht einsatzbereit“ nur über die Werkstatt, Bot-Falle, Telefon prüfen', async () => {
    const noName = await req(null, 'POST', '/api/reports/public', form({ ...valid(), reporter_name: '' }));
    assert.equal(noName.status, 400);
    assert.match(noName.data.error, /Name/);
    assert.equal((await req(null, 'POST', '/api/reports/public', form({ ...valid(), reporter_name: '12' }))).status, 400);
    const nicht = await req(null, 'POST', '/api/reports/public', form({ ...valid(), readiness: 'nicht' }));
    assert.equal(nicht.status, 403);
    assert.match(nicht.data.error, /Werkstatt/);
    assert.equal((await req(null, 'POST', '/api/reports/public', form({ ...valid(), website: 'http://spam' }))).status, 400);
    assert.equal((await req(null, 'POST', '/api/reports/public', form({ ...valid(), reporter_phone: 'ruf mich an' }))).status, 400);
    assert.equal((await req(null, 'POST', '/api/reports/public', form({ ...valid(), vehicle_id: alt }))).status, 400);
    assert.equal((await req(null, 'POST', '/api/reports/public', form(valid()), { origin: false })).status, 403, 'fremde Seiten');
  });
  test('Begrenzung: höchstens 20 Meldungen je Adresse in 15 Minuten', async () => {
    let last;
    for (let i = 0; i < 20; i++) last = await req(null, 'POST', '/api/reports/public', form({ ...valid(), description: `Mangel Nummer ${i}` }));
    assert.equal(last.status, 429);
    assert.equal(db.prepare(`SELECT COUNT(*) FROM reports WHERE guest_name <> ''`).pluck().get(), 20);
    assert.match(last.data.error, /später/);
  });
  test('Systemkonto für QR-Meldungen kann sich nicht anmelden', async () => {
    const r = await req('x', 'POST', '/api/auth/login', { username: 'qr-meldung', password: '!' });
    assert.equal(r.status, 401);
  });
});
