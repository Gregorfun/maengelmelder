// Reparaturhilfe zu Fehlercodes: Herstellertexte zerlegen, Fehlerart und Prüfablauf, Karte im
// Auftrag und in der Fahrzeugakte, Erfahrung beim Abschluss erfassen und wieder anzeigen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createUser } from '../server/services.js';
import {
  componentLsbAddresses, errorDetails, helpFor, lsbParticipant, parseErrorText, readable, remedySteps,
} from '../server/repair-help.js';

describe('Herstellertext zerlegen', () => {
  test('Auswirkung, Abhilfe mit Servicenummer, Steuergerät und Klasse', () => {
    const p = parseErrorText('Motor kann nicht gestartet werden bzw. Motorabschaltung\n302500: Zuendung aus- und einschalten, wenn Fehler nicht behebbar, Austausch des Motorsteuergeraetes\nA750 E 2');
    assert.equal(p.reaction, 'Motor kann nicht gestartet werden bzw. Motorabschaltung');
    assert.equal(p.service_ref, '302500');
    assert.equal(p.device, 'A750');
    assert.equal(p.fault_class, 'E');
    assert.equal(p.fault_level, 2);
    assert.deepEqual(p.steps, ['Zündung aus- und einschalten', 'Wenn Fehler nicht behebbar, Austausch des Motorsteuergerätes']);
  });

  test('Messpunkt als Ort, „kein Behebungstext“ ist keine Abhilfe', () => {
    const p = parseErrorText('keine Reaktion  \nkein Behebungstext  \nA361.X4:9 O-52.A2 E 1');
    assert.equal(p.location, 'A361.X4:9 O-52.A2');
    assert.equal(p.device, 'A361');
    assert.equal(p.remedy, null);
    assert.deepEqual(p.steps, []);
  });

  test('SAE J1939: SPN und FMI', () => {
    const p = parseErrorText('Fehlercode SAE J1939: SPN=4157, FMI=5  \nVerkabelung zwischen ECU und Proportionalmagnet pruefen, Stecker pruefen, ggf. ECU tauschen  \nA63 E 1');
    assert.equal(p.spn, 4157);
    assert.equal(p.fmi, 5);
    assert.equal(p.reaction, null);
    assert.equal(p.steps.length, 3);
  });

  test('Bedienmeldung (Klasse B) ohne Abhilfe', () => {
    const h = helpFor({ short_text: 'LSB-BSE1: Bedienung Wippen Abschaltung aufwippen', long_text: 'A361 B' });
    assert.equal(h.fault_class, 'B');
    assert.deepEqual(h.types.map((t) => t.key), ['bedienung']);
  });

  test('Teile ohne Tätigkeit werden mit dem nächsten Schritt verbunden', () => {
    assert.deepEqual(
      remedySteps('CAN-Busleitungen, Endwiderstaende (2x120 Ohm parallel = 60 Ohm), Steuergeraete am Bus ueberpruefen'),
      ['CAN-Busleitungen, Endwiderstaende (2x120 Ohm parallel = 60 Ohm), Steuergeraete am Bus ueberpruefen'],
    );
  });

  test('Umlaute nur bei bekannten Wörtern', () => {
    assert.equal(readable('Steuergeraet ueberpruefen, neue Quelle'), 'Steuergerät überprüfen, neue Quelle');
  });
});

describe('Fehlerart und Prüfablauf', () => {
  test('Kurzschluss nach Masse oder Drahtbruch → zwei Arten, Herstellerschritte zuerst', () => {
    const h = helpFor({
      short_text: 'Motor Oberwagen: Luftfilterunterdruckgeber Kurzschluss nach Masse oder Drahtbruch',
      long_text: 'Benutzung des Ersatzwertes\n308600: Pruefung der Verkabelung Motorsteuergeraet/Sensor\nA750 E 1',
    });
    assert.deepEqual(h.types.map((t) => t.key), ['kurzschluss_masse', 'unterbrechung']);
    assert.equal(h.checklist[0].source, 'hersteller');
    assert.ok(h.checklist.length <= 1 + 6);
  });

  test('CAN-Fehler bringt die 60-Ohm-Messung', () => {
    const h = helpFor({ short_text: 'LSB-EA 3: Steuerung Datenuebertragung CAN-B dauerhafter Fehler Busverbindung', long_text: 'timeout\nCAN pruefen\nA43 E 1' });
    assert.equal(h.types[0].key, 'can');
    assert.ok(h.checklist.some((c) => /60 Ω/.test(c.text)));
  });

  test('FMI ohne passende Wörter bestimmt die Fehlerart', () => {
    const h = helpFor({ short_text: 'ABV J1939: SPN 1049', long_text: 'Fehlercode SAE J1939: SPN=1049, FMI= 3\nKundendienst benachrichtigen\nA60 E 1' });
    assert.equal(h.fmi_text, 'Spannung zu hoch oder Kurzschluss nach Plus');
    assert.equal(h.types[0].key, 'kurzschluss_plus');
  });

  test('Auswirkung: stark, keine oder unklar', () => {
    const stark = helpFor({ short_text: 'X: Y', long_text: 'Motorabschaltung\nVerkabelung pruefen\nA750 E 1' });
    const keine = helpFor({ short_text: 'X: Y', long_text: 'Eintrag in Fehlerspeicher, sonst keine Reaktion\nGeber pruefen\nA361 E 1' });
    const unklar = helpFor({ short_text: 'X: Y', long_text: 'Letzter Empfangswert bzw. Ersatzwert\nKabel pruefen\nA750 E 1' });
    assert.equal(stark.impact, 'stark');
    assert.equal(keine.impact, 'keine');
    assert.equal(unklar.impact, null);
  });
});

/* ------------------------------------------------------------------ API */

let dir; let db; let server; let base; let config;
const jar = {};
const ids = {};
async function req(who, method, url, body) {
  const headers = { Accept: 'application/json', Origin: base };
  if (jar[who]) headers.Cookie = jar[who];
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) jar[who] = c.split(';')[0];
  return { status: res.status, data: await res.json().catch(() => null) };
}

let vid; let orderId;
const CODE = '8B5600';

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-hilfe-'));
  config = readConfig({ DATA_DIR: path.join(dir, 'data'), BASE_URL: 'http://127.0.0.1', BCRYPT_ROUNDS: '4' });
  fs.mkdirSync(config.uploadDir, { recursive: true });
  db = openDb(config.dbFile);
  for (const [u, r] of [['f1', 'fahrer'], ['meister', 'werkstatt'], ['m1', 'mechaniker']]) {
    ids[u] = Number(await createUser(db, config, { username: u, display_name: `Name ${u}`, role: r, password: 'passwort-123' }));
  }
  db.prepare("UPDATE users SET role = 'werkstattleiter' WHERE id = ?").run(ids.meister);
  const now = new Date().toISOString();
  vid = db.prepare(`INSERT INTO vehicles (number, name, plate, type, active, created_at, updated_at)
    VALUES ('1003', 'Liebherr LTM 1090-4.2', 'KR-K 1003', 'kran', 1, ?, ?)`).run(now, now).lastInsertRowid;
  db.prepare(`INSERT INTO kb_error_codes (crane_model, code, short_text, long_text) VALUES
    ('LTM1090-4.2', ?, 'Motor Oberwagen: Luftfilterunterdruckgeber Kurzschluss nach Masse oder Drahtbruch',
     'Benutzung des Ersatzwertes\n308600: Pruefung der Verkabelung Motorsteuergeraet/Sensor\nA750 E 1'),
    ('LTM1250-5.1', ?, 'Fremdes Modell', 'x\ny pruefen\nA1 E 1')`).run(CODE, CODE);
  db.prepare(`INSERT INTO kb_components (crane_model, wagon, bmk, description) VALUES ('LTM1090-4.2', 'oberwagen', 'A750', 'Motorsteuergerät')`).run();
  const page = db.prepare(`INSERT INTO kb_pages (crane_model, document, document_title, page_no, text) VALUES
    ('LTM1090-4.2', 'diagnosehandbuch', 'Diagnosehandbuch', 12, 'Luftfilterunterdruckgeber prüfen: Widerstand messen')`).run();
  db.prepare(`INSERT INTO kb_pages_fts(rowid, text) VALUES (?, 'Luftfilterunterdruckgeber prüfen: Widerstand messen')`).run(page.lastInsertRowid);
  // Schulungsunterlage – darf auf der Karte nicht erscheinen
  const training = db.prepare(`INSERT INTO kb_pages (crane_model, document, document_title, page_no, text) VALUES
    ('Schulung', 'liccon2-test-einstellprogramme', 'LICCON Testprogramme', 40, 'Testprogramm Luftfilterunterdruckgeber anzeigen')`).run();
  db.prepare(`INSERT INTO kb_pages_fts(rowid, text) VALUES (?, 'Testprogramm Luftfilterunterdruckgeber anzeigen')`).run(training.lastInsertRowid);
  db.prepare(`INSERT INTO legacy_repairs (vehicle_number, date, description) VALUES ('1003', '2025-02-01', 'Fehler ${CODE}: Stecker am Geber erneuert')`).run();
  const app = createApp({ config, db, logger: { log() {}, error() {}, warn() {} } });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const u of Object.keys(ids)) await req(u, 'POST', '/api/auth/login', { username: u, password: 'passwort-123' });
});
after(async () => {
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Reparaturhilfe im Auftrag', () => {
  test('Code aus der Meldung → Karte mit Prüfablauf, Bauteil, Handbuchseite und Historie', async () => {
    const rep = await req('f1', 'POST', '/api/reports', {
      vehicle_id: vid, areas: ['motor'], readiness: 'eingeschraenkt', description: `Fehler ${CODE.toLowerCase()} im Display, Motor läuft`,
    });
    assert.equal(rep.status, 201, JSON.stringify(rep.data));
    const o = await req('meister', 'POST', `/api/reports/${rep.data.report.id}/order`, { mechanic_id: ids.m1 });
    assert.equal(o.status, 201, JSON.stringify(o.data));
    orderId = o.data.order.id;

    const { data } = await req('m1', 'GET', `/api/orders/${orderId}`);
    assert.equal(data.order.error_help.length, 1);
    const card = data.order.error_help[0];
    assert.equal(card.code, CODE);
    assert.equal(card.model, 'LTM1090-4.2');
    assert.equal(card.help.service_ref, '308600');
    assert.deepEqual(card.help.types.map((t) => t.key), ['kurzschluss_masse', 'unterbrechung']);
    assert.equal(card.components[0].bmk, 'A750');
    // Schulungsunterlagen (LICCON-Testprogramme) stehen nicht mehr auf der Karte – eigene Rubrik „Schulung“
    assert.deepEqual(card.manual_pages.map((p) => p.title), ['Diagnosehandbuch']);
    assert.equal(card.experience.history.length, 1);
    assert.equal(card.experience.total, 0);
    assert.deepEqual(data.order.findings, []);
  });

  test('Abschluss mit fremdem Code wird abgelehnt, nichts gespeichert', async () => {
    const r = await req('m1', 'POST', `/api/orders/${orderId}/complete`, {
      final_report: 'Stecker erneuert', findings: [{ code: 'ABCDEF', cause: 'x' }],
    });
    assert.equal(r.status, 400);
    assert.equal((await req('m1', 'GET', `/api/orders/${orderId}`)).data.order.status !== 'erledigt', true);
  });

  test('Abschluss speichert Ursache, Teil und Ergebnis; die Karte zeigt die Erfahrung', async () => {
    const r = await req('m1', 'POST', `/api/orders/${orderId}/complete`, {
      final_report: 'Stecker am Unterdruckgeber korrodiert, erneuert',
      findings: [{ code: CODE, cause: 'Stecker korrodiert', part: 'Stecker 2-polig', resolved: 'ja' }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const { data } = await req('meister', 'GET', `/api/orders/${orderId}`);
    assert.deepEqual(data.order.findings.map((f) => [f.code, f.cause, f.part, f.resolved]),
      [[CODE, 'Stecker korrodiert', 'Stecker 2-polig', 'ja']]);
    assert.ok(data.order.events.some((e) => e.text.includes(`Fehlercode ${CODE}`)));
    const exp = data.order.error_help[0].experience;
    assert.equal(exp.total, 1);
    assert.deepEqual(exp.causes, [{ cause: 'Stecker korrodiert', count: 1, resolved: 1, parts: ['Stecker 2-polig'] }]);
  });

  test('Fahrzeugakte: Code-Suche liefert dieselbe Karte mit Erfahrung', async () => {
    const r = await req('meister', 'GET', `/api/vehicles/${vid}/kb/errors?q=${CODE}`);
    assert.equal(r.status, 200);
    const e = r.data.errors[0];
    assert.equal(e.code, CODE);
    assert.ok(e.help.checklist.length > 1);
    assert.equal(e.experience.total, 1);
  });

  test('Fahrer sehen die Fahrzeugakte nicht', async () => {
    assert.equal((await req('f1', 'GET', `/api/vehicles/${vid}/kb/errors?q=${CODE}`)).status, 403);
  });
});

describe('LSB-Teilnehmer und BMK-Liste', () => {
  test('Busbuchstabe im Fehlertext → Busnummer der BMK-Liste (A = 1, B = 2 …)', () => {
    assert.deepEqual(lsbParticipant('LSB-BSE1: LSBA Teilnehmer Adr. 15 besitzt Softwareversion'), { bus: 'A', bus_no: 1, address: 15 });
    assert.deepEqual(lsbParticipant('LSB-BTB1: LSBB Teilnehmer Adr. 19 meldet sich nicht'), { bus: 'B', bus_no: 2, address: 19 });
    assert.equal(lsbParticipant('LSBM Teilnehmer Adr. 0 meldet Fehler').bus_no, null);
    assert.equal(lsbParticipant('LSB-EA 4: Digitaleingang E0.1 Kurzschluss'), null);
  });

  test('Adressen einer BMK-Zeile, auch zweite Adresse aus der Beschreibung', () => {
    assert.deepEqual(componentLsbAddresses({ lsb_address: '7 22', description: 'Druckgeber 1 Wippzylinder\nLSB Adr\n7 22' }), [[7, 22]]);
    assert.deepEqual(componentLsbAddresses({ lsb_address: '4 11', description: 'Meisterschalter\nAMS2 links\nLSB Adr\n4 11\n8 11' }), [[4, 11], [8, 11]]);
    assert.deepEqual(componentLsbAddresses({ lsb_address: '3 2 10', description: 'LSB-UEA1-Modul\nLSB Adr CAN\n3 2 10' }), [[3, 2]]);
  });

  test('Karte nennt den Teilnehmer aus der BMK-Liste, nicht den Busanschluss', () => {
    db.prepare(`INSERT INTO kb_components (crane_model, wagon, bmk, area, description, lsb_address) VALUES
      ('LTM1090-4.2', 'oberwagen', 'B521', 'Kranhydraulik', 'Druckgeber 1 Wippzylinder\nLSB Adr\n7 22\nLTM 1090-4.2 from 040101', '7 22'),
      ('LTM1090-4.2', 'oberwagen', 'B521', NULL, 'Pressure sensor 1 luffing cylinder\nLSB Adr\n7 22', '7 22'),
      ('LTM1090-4.2', 'oberwagen', 'E300', 'Krankabine', 'LMB- WarnleuchteS304 RFID (Transponderleser), Überbrückung LMB Notbetrieb\nLSB Adr\n2 24', '2 24')`).run();
    const e = {
      id: 1, crane_model: 'LTM1090-4.2', code: '1A7D60',
      short_text: 'LSB-BSE1: LSBG Teilnehmer Adr. 22 meldet sich nicht am Bus',
      long_text: 'Eintrag in Fehlerspeicher\nVerbindung pruefen, wenn Verbindung ok dann Geber tauschen\nA361.X5:11 O-53.A6 E 2',
    };
    const d = errorDetails(db, e);
    assert.equal(d.lsb.label, 'LSB7 Adr. 22');
    assert.deepEqual(d.lsb.components.map((c) => [c.bmk, c.name, c.area]), [['B521', 'Druckgeber 1 Wippzylinder', 'Kranhydraulik']]);
    assert.equal(d.measuring_point.component, 'A361');
    // zusammengerutschte Spalten: die Adresse gehört zum zweiten Kennzeichen
    const r = errorDetails(db, { ...e, short_text: 'LSB-BSE1: LSBB Teilnehmer Adr. 24 meldet sich nicht' });
    assert.deepEqual(r.lsb.components.map((c) => [c.bmk, c.name]), [['S304', 'RFID (Transponderleser), Überbrückung LMB Notbetrieb']]);
    // unbelegte Adresse: Teilnehmer bekannt, aber kein Bauteil
    assert.deepEqual(errorDetails(db, { ...e, short_text: 'LSBA Teilnehmer Adr. 30 meldet sich nicht' }).lsb.components, []);
  });
});

describe('Fehler in der Hilfe melden', () => {
  test('Meldung geht an beide Admins, steht im Auftragsverlauf', async () => {
    const admins = [];
    for (const u of ['admin1', 'admin2']) {
      admins.push(Number(await createUser(db, config, { username: u, display_name: u, role: 'admin', password: 'passwort-123' })));
    }
    const r = await req('m1', 'POST', '/api/kb/hilfe-meldung', {
      code: CODE.toLowerCase(), model: 'LTM1090-4.2', issue: 'bauteil', note: 'Geber sitzt woanders', order_id: orderId,
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.sent, 2);
    const msgs = db.prepare(`SELECT user_id, title, body, route FROM messages WHERE kind = 'hilfe-meldung' ORDER BY user_id`).all();
    assert.deepEqual(msgs.map((m) => m.user_id), admins);
    assert.match(msgs[0].title, new RegExp(CODE));
    assert.match(msgs[0].body, /Falsches Bauteil – gemeldet von Name m1 \(Auftrag #\d+, Fahrzeug 1003/);
    assert.match(msgs[0].body, /Geber sitzt woanders/);
    assert.equal(msgs[0].route, `werkstatt/board/auftrag/${orderId}`);
    const ev = db.prepare('SELECT text FROM order_events WHERE order_id = ? ORDER BY id DESC LIMIT 1').pluck().get(orderId);
    assert.equal(ev, `Fehler in der Fehlercode-Hilfe zu ${CODE} gemeldet`);
  });

  test('ohne Beschreibung, mit unbekanntem Code oder als Fahrer abgelehnt', async () => {
    assert.equal((await req('m1', 'POST', '/api/kb/hilfe-meldung', { code: CODE, model: 'LTM1090-4.2', note: '' })).status, 400);
    assert.equal((await req('m1', 'POST', '/api/kb/hilfe-meldung', { code: 'ABCDEF', model: 'LTM1090-4.2', note: 'x' })).status, 404);
    assert.equal((await req('f1', 'POST', '/api/kb/hilfe-meldung', { code: CODE, model: 'LTM1090-4.2', note: 'x' })).status, 403);
  });
});
