// Neues Fahrzeug einlesen: Checkliste beim Anlegen, Upload und Aufbereitung (Fehlercodes, BMK, Schaltplan-Blätter,
// Scan mit Texterkennung, Fahrzeugschein-Foto), „gibt es nicht“, Abschluss, zweites Fahrzeug gleichen Modells, Erinnerung.
// Die Muster-PDFs bauen das Layout der Liebherr-Unterlagen nach (Lage der Spalten und des Plankopfs).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import { modelFromName, remindOpenJobs } from '../server/onboarding.js';

let dir; let db; let server; let base; let app; let config;
const jar = {};
async function req(who, method, url, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (jar[who]) headers.Cookie = jar[who];
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : null };
}
const pdfTools = spawnSync('pdftotext', ['-v']).status === 0 && spawnSync('tesseract', ['--version']).status === 0;
let pyOk = false;

/* ---------------------------------------------------------------- Muster-PDFs */

async function pdfWith(pages) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const { size, items } of pages) {
    const page = pdf.addPage(size);
    const h = size[1];
    for (const [x, y, t, s = 7] of items) page.drawText(t, { x, y: h - y - s, size: s, font });
  }
  return Buffer.from(await pdf.save());
}

const errorList = () => pdfWith([{ size: [842, 595], items: [
  [26, 48, 'Fehler-Nr.'], [257, 48, 'Fehlertext / Reaktion / Behebung'], [616, 48, 'Stecker'], [724, 48, 'Blatt'], [786, 48, 'K'], [807, 48, 'W'],
  [30, 70, '1A366C'], [79, 70, 'LSB-BSE1: LSBB Teilnehmer Adr. 6 meldet sich zeitweise nicht am Bus'], [583, 70, 'A361.X4:10'], [697, 70, 'O-52.A4'], [787, 70, 'E'], [808, 70, '2'],
  [79, 80, 'Eintrag in Fehlerspeicher, sonst keine Reaktion.'],
  [79, 90, 'Verbindung pruefen, wenn Verbindung ok dann Geber tauschen'],
  [30, 116, '8B0A01'], [79, 116, 'Motor Oberwagen: CAN-Datenuebertragung abgebrochen (BusOff)'], [583, 116, 'A750'], [787, 116, 'E'], [808, 116, '1'],
  [79, 126, 'Umschaltung auf plausible Geschwindigkeitsquelle'],
  [79, 136, '301001: Ueberpruefung Kabel / Stecker / CAN-Teilnehmer'],
  [20, 560, '043563'], [400, 560, 'Seite 1 von 1'], [760, 560, '14.02.2023'],
] }]);

const bmkList = () => pdfWith([{ size: [842, 595], items: [
  [59, 12, 'LTM 1070-4.2 ab 089000   OW-02 BMK - Bauteileubersicht   1 von 1', 9],
  [56, 53, 'Krankabine:', 9], [56, 64, 'Steuerstand', 9], [56, 75, 'LICCON-Monitor, Pedale', 9],
  [363, 441, 'B305', 9], [363, 452, 'Pedalgeber 2', 9], [363, 463, 'Gaspedal Oberwagen', 9],
  [370, 476, 'LSB', 9], [400, 476, 'Adr', 9], [372, 487, '1', 9], [402, 487, '20', 9],
  [521, 268, 'A361', 9], [521, 279, 'LICCON-Monitor LCD5C-A', 9],
] }]);

const sheet = (blatt, anlage, zeich) => ({ size: [1191, 842], items: [
  [300, 300, '-A361', 8], [600, 400, '-K12', 8],
  [1049, 786, 'Anlage'], [1077, 786, anlage], [884, 791, 'Ident.-Nr.'], [932, 788, '98039571'],
  [1049, 798, 'Ort'], [1120, 798, 'AZF'], [1136, 807, String(blatt)], [1119, 809, 'Blatt'],
  [933, 811, zeich], [1071, 811, '002'], [886, 815, 'Zeich-Nr.'], [1121, 820, 'von'], [1135, 818, '173'],
] });
const schematic = () => pdfWith([
  { size: [1191, 842], items: [[400, 300, 'Inhaltsverzeichnis', 20], [1119, 809, 'Blatt'], [1136, 807, '1']] },
  sheet(52, '=D', '6314-932.00.00.001-'),
  sheet(12, '=U', '6214-920.00.01.000-'),
]);

/** „Eingescannt“: Seite als Bild ohne Textebene (Text erst rastern, dann als Bild einbetten). */
async function scanned(textLines) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-scan-'));
  const src = path.join(tmp, 'src.pdf');
  fs.writeFileSync(src, await pdfWith([{ size: [595, 842], items: textLines.map((t, i) => [60, 80 + i * 40, t, 22]) }]));
  execFileSync('pdftoppm', ['-r', '150', '-png', '-singlefile', src, path.join(tmp, 'bild')]);
  const png = fs.readFileSync(path.join(tmp, 'bild.png'));
  fs.rmSync(tmp, { recursive: true, force: true });
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(png);
  const page = pdf.addPage([595, 842]);
  page.drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
  return { pdf: Buffer.from(await pdf.save()), png };
}

const file = (buf, name, type = 'application/pdf', extra = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  fd.append('file', new Blob([buf], { type }), name);
  return fd;
};
const upload = (who, vid, kind, buf, name, type, extra) => req(who, 'POST', `/api/einlesen/${vid}/docs/${kind}/upload`, file(buf, name, type, extra));
const job = async (who, vid) => (await req(who, 'GET', `/api/einlesen/${vid}`)).data.job;
const doc = (j, kind) => j.docs.find((d) => d.kind === kind);

/* ---------------------------------------------------------------- Aufbau */

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-einlesen-'));
  config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  pyOk = spawnSync(config.pythonBin, ['-c', 'import pymupdf']).status === 0;
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['leiter', 'werkstattleiter'], ['mech', 'mechaniker'], ['admin1', 'admin']]) {
    await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' });
  }
  app = createApp({ config, db, logger: { log() {}, error() {} } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of ['leiter', 'mech', 'admin1']) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
});
after(async () => {
  await app.locals.onboarding.idle();
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Modell aus der Bezeichnung', () => {
  test('Hersteller weg, Typ zusammengezogen', () => {
    assert.equal(modelFromName('Liebherr LTM 1070-4.2'), 'LTM1070-4.2');
    assert.equal(modelFromName('Grove GMK 4100 L'), 'GMK4100L');
    assert.equal(modelFromName('Tadano/Demag AC 40'), 'AC40');
  });
});

describe('Neues Fahrzeug anlegen', () => {
  let vid;
  test('Werkstattleiter legt Kran an – Job mit Checkliste und Nachricht an ihn', async () => {
    const r = await req('leiter', 'POST', '/api/vehicles', { number: '1070', name: 'Liebherr LTM 1070-4.2', type: 'kran', plate: 'so-fb 1070' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    vid = r.data.vehicle.id;
    const j = await job('leiter', vid);
    assert.equal(j.model, 'LTM1070-4.2');
    assert.equal(j.model_known, false);
    assert.equal(j.progress.total, 9);
    assert.equal(j.progress.done, 0);
    assert.ok(doc(j, 'schaltplan').required && !doc(j, 'betriebsstoffe').required);
    const msg = db.prepare(`SELECT m.title FROM messages m JOIN users u ON u.id = m.user_id WHERE u.username = 'leiter' AND m.kind = 'einlesen'`).pluck().all();
    assert.match(msg[0], /1070.*9 Unterlage/);
    assert.equal((await req('leiter', 'GET', '/api/einlesen/counts')).data.open, 1);
  });

  test('Mechaniker sieht und darf nichts davon', async () => {
    assert.equal((await req('mech', 'GET', '/api/einlesen')).status, 403);
    assert.equal((await req('mech', 'POST', '/api/vehicles', { number: 'X', name: 'x', type: 'pkw' })).status, 403);
  });

  test('Falsche Datei und „gibt es nicht“ ohne Begründung werden abgelehnt', async () => {
    assert.equal((await upload('leiter', vid, 'schaltplan', Buffer.from('kein pdf'), 'plan.txt', 'text/plain')).status, 415);
    assert.equal((await req('leiter', 'POST', `/api/einlesen/${vid}/docs/pneumatikplan/skip`, { note: '' })).status, 400);
    assert.equal((await req('leiter', 'POST', `/api/einlesen/${vid}/docs/gibtsnicht/skip`, { note: 'xyz' })).status, 404);
  });

  test('Fehlercodeliste: LICCON-Tabelle wird zur Fehlercode-Hilfe', { skip: !(pdfTools && pyOk) && 'PyMuPDF/poppler fehlt' }, async () => {
    const r = await upload('leiter', vid, 'fehlercodeliste', await errorList(), 'lec_liste.pdf');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(['wartet', 'laeuft'].includes(doc(r.data.job, 'fehlercodeliste').status));
    await app.locals.onboarding.idle();
    const d = doc(await job('leiter', vid), 'fehlercodeliste');
    assert.equal(d.status, 'fertig', d.error);
    assert.equal(d.result.codes, 2);
    const errs = (await req('leiter', 'GET', `/api/vehicles/${vid}/kb/errors?q=1A366C`)).data;
    assert.deepEqual(errs.models, ['LTM1070-4.2']);
    const e = errs.errors[0];
    assert.equal(e.code, '1A366C');
    assert.equal(e.sheet, 'O-52.A4');
    const row = db.prepare(`SELECT lsb_key, long_text, source FROM kb_error_codes WHERE code = '1A366C'`).get();
    assert.equal(row.lsb_key, 'LSB2-6');
    assert.equal(row.source, 'fehlercodeliste');
    assert.match(row.long_text, /A361\.X4:10 O-52\.A4/);
    assert.ok(fs.existsSync(path.join(config.archiveDir, 'handbuch', 'LTM1070-4.2', 'fehlercodeliste.pdf')));
  });

  test('BMK-Liste: Bauteile mit Gliederung und LSB-Adresse', { skip: !(pdfTools && pyOk) && 'PyMuPDF/poppler fehlt' }, async () => {
    await upload('leiter', vid, 'bauteilliste-oberwagen', await bmkList(), 'bmk_ow.pdf');
    await app.locals.onboarding.idle();
    const d = doc(await job('leiter', vid), 'bauteilliste-oberwagen');
    assert.equal(d.status, 'fertig', d.error);
    assert.equal(d.result.components, 2);
    const comps = (await req('leiter', 'GET', `/api/vehicles/${vid}/kb/components?q=B305`)).data.components;
    assert.equal(comps[0].name, 'Pedalgeber 2');
    assert.equal(comps[0].area, 'Krankabine');
    assert.equal(comps[0].lsb_address, '1 20');
    assert.equal(comps[0].wagon, 'oberwagen');
  });

  test('Schaltplan: Blattkennung aus dem Plankopf (Ober-/Unterwagen)', { skip: !(pdfTools && pyOk) && 'PyMuPDF/poppler fehlt' }, async () => {
    await upload('leiter', vid, 'schaltplan', await schematic(), 'eplan.pdf');
    await app.locals.onboarding.idle();
    const d = doc(await job('leiter', vid), 'schaltplan');
    assert.equal(d.status, 'fertig', d.error);
    assert.equal(d.result.sheets, 2);
    const s = (await req('leiter', 'GET', `/api/vehicles/${vid}/kb/schematic`)).data;
    assert.equal(s.schematic.document, 'schaltplan');
    assert.deepEqual(s.sheets.map((x) => x.sheet_key), [null, 'O-52', 'U-12']);
    assert.ok(db.prepare(`SELECT COUNT(*) FROM kb_schematic_tags WHERE crane_model = 'LTM1070-4.2'`).pluck().get() >= 2);
  });

  test('Eingescannter Hydraulikplan: Texterkennung, danach durchsuchbar', { skip: !pdfTools && 'poppler/tesseract fehlt' }, async () => {
    const { pdf } = await scanned(['Hydraulikplan Wippwerk', 'Druckbegrenzungsventil Y12']);
    await upload('leiter', vid, 'hydraulikplan', pdf, 'scan.pdf');
    await app.locals.onboarding.idle();
    const d = doc(await job('leiter', vid), 'hydraulikplan');
    assert.equal(d.status, 'fertig', d.error);
    assert.equal(d.result.scanned, true);
    const hits = (await req('leiter', 'GET', `/api/vehicles/${vid}/kb/search?q=Druckbegrenzungsventil`)).data.hits;
    assert.ok(hits.length >= 1, 'Treffer aus der Texterkennung');
  });

  test('Fahrzeugschein als Foto landet in der Fahrzeugakte', { skip: !pdfTools && 'poppler fehlt' }, async () => {
    const { png } = await scanned(['Zulassungsbescheinigung Teil I']);
    await upload('leiter', vid, 'fahrzeugschein', png, 'IMG_0001.png', 'image/png');
    await app.locals.onboarding.idle();
    assert.equal(doc(await job('leiter', vid), 'fahrzeugschein').status, 'fertig');
    const docs = (await req('leiter', 'GET', `/api/vehicles/${vid}/documents`)).data.documents;
    assert.equal(docs[0].kind, 'fahrzeugschein');
  });

  test('Rest begründet „gibt es nicht“ → Job abgeschlossen, Leitung wird benachrichtigt', async () => {
    const j = await job('leiter', vid);
    for (const d of j.docs.filter((x) => x.required && x.status === 'offen')) {
      const r = await req('leiter', 'POST', `/api/einlesen/${vid}/docs/${d.kind}/skip`, { note: 'liegt nicht vor' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    }
    const done = await job('leiter', vid);
    if (pdfTools && pyOk) {
      assert.ok(done.completed_at, 'abgeschlossen');
      assert.equal((await req('leiter', 'GET', '/api/einlesen/counts')).data.open, 0);
      const msg = db.prepare(`SELECT title FROM messages WHERE kind = 'einlesen' AND title LIKE '%vollständig%'`).pluck().all();
      assert.ok(msg.length >= 1);
    }
    // Modell lässt sich nach dem Einlesen nicht mehr ändern
    if (pdfTools && pyOk) assert.equal((await req('leiter', 'PATCH', `/api/einlesen/${vid}`, { model: 'LTM9999' })).status, 409);
  });
});

describe('Zweites Fahrzeug desselben Modells', { skip: !(pdfTools && pyOk) && 'PyMuPDF/poppler fehlt' }, () => {
  let vid;
  test('Modell erkannt, Unterlagen stehen zur Übernahme bereit', async () => {
    const r = await req('admin1', 'POST', '/api/vehicles', { number: '1071', name: 'Liebherr LTM 1070-4.2', type: 'kran' });
    vid = r.data.vehicle.id;
    const j = await job('admin1', vid);
    assert.equal(j.model, 'LTM1070-4.2');
    assert.equal(j.model_known, true);
    assert.deepEqual(j.same_model, ['1070']);
    assert.equal(doc(j, 'schaltplan').available.document, 'schaltplan');
    assert.equal(doc(j, 'pneumatikplan').available, null);
  });

  test('„Passt zur Seriennummer“ übernimmt, eigene Fassung wird fahrzeugbezogen eingelesen', async () => {
    const a = await req('admin1', 'POST', `/api/einlesen/${vid}/docs/schaltplan/adopt`);
    assert.equal(doc(a.data.job, 'schaltplan').status, 'uebernommen');
    assert.equal((await req('admin1', 'POST', `/api/einlesen/${vid}/docs/pneumatikplan/adopt`)).status, 409);
    await upload('admin1', vid, 'fehlercodeliste', await errorList(), 'lec_1071.pdf', 'application/pdf', { variant: 'fahrzeug' });
    await app.locals.onboarding.idle();
    const d = doc(await job('admin1', vid), 'fehlercodeliste');
    assert.equal(d.status, 'fertig', d.error);
    assert.equal(d.document, 'fehlercodeliste-1071');
    assert.equal(d.result.codes, 0, 'Codes kennt das Modell schon');
    const docs = (await req('admin1', 'GET', `/api/vehicles/${vid}/kb/docs`)).data.documents.map((x) => x.document);
    assert.ok(docs.includes('fehlercodeliste-1071') && !docs.includes('fehlercodeliste'), 'eigene Fassung ersetzt die allgemeine');
    const other = (await req('admin1', 'GET', '/api/vehicles/' + db.prepare(`SELECT id FROM vehicles WHERE number = '1070'`).pluck().get() + '/kb/docs')).data.documents.map((x) => x.document);
    assert.ok(other.includes('fehlercodeliste') && !other.includes('fehlercodeliste-1071'));
  });

  test('Erinnerung einmal am Tag ab 7 Uhr an den Anleger', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const at = (h) => new Date(`${tomorrow.toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:30:00+01:00`);
    assert.equal(remindOpenJobs(db, config, { now: at(5) }), 0, 'nicht vor 7 Uhr');
    assert.equal(remindOpenJobs(db, config, { now: at(8) }), 1);
    assert.equal(remindOpenJobs(db, config, { now: at(15) }), 0, 'nur einmal am Tag');
    const m = db.prepare(`SELECT m.title, m.body FROM messages m JOIN users u ON u.id = m.user_id WHERE u.username = 'admin1' AND m.title LIKE '%fehlen noch%'`).get();
    assert.match(m.title, /1071/);
    assert.match(m.body, /Pneumatikplan/);
  });
});
