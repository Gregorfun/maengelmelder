// Grove GMK: CCS-Codes deuten (Schaltplan-Index, Sicherungstabelle, Einsatzberichte) und Meldungen mit Bauteilen verknüpfen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDb } from '../server/db.js';
import {
  ccsDetails, importGroveComponents, importGroveFuses, importServiceCases, knownCcsCodes, messageParts, parseCcs, parseFuseTable,
} from '../server/grove.js';
import { codesInText } from '../server/legacy.js';
import { ccsCard, errorCardsForOrder } from '../server/repair-help.js';
import { importSchematicIndex } from '../server/schematic.js';

const M = 'GMK5150XL';
const PLAN = { model: M, document: 'schaltplan' };
let dir; let db;

const INDEX = {
  crane_model: M, document: 'schaltplan',
  pages: [{
    page_no: 1, sheet_key: '23/4', text: 'Drehwerk', wires: {},
    tags: [{ tag: 'IOL30', x: 700, y: 440, field: 'D6' }, { tag: 'Y2304', x: 786, y: 578, field: 'E6' },
      { tag: '@Y2304', x: 5, y: 5, field: 'E4' }, { tag: '@IOL30', x: 5, y: 5, field: 'UL3' }],
    pins: [
      { tag: 'IOL30.2', pin: '25', x: 830, y: 516, field: 'D6', signal: 'Y2304', label: 'Drehwerksbremse Lösen' },
      { tag: 'CCM11.1', pin: '5', x: 300, y: 516, field: 'D2', signal: 'S4125M', label: 'PTO ein' },
    ],
  }],
  components: [
    { bmk: 'Y2304', title: 'Drehwerksbremse Lösen', title_en: 'slewing gear brake', area: 'Drehwerk' },
    { bmk: 'S4125M', title: 'PTO ein – Verteilergetriebe', title_en: 'PTO on', area: 'Fahrantrieb UW' },
  ],
};
const CASES = [
  { vehicle_number: '020', crane_model: 'GMK3060L', date: '2022-04-19', report_no: '1', codes: ['6415.2.30.52'], bmks: ['Y2304'], problem: 'CCS-Fehler', solution: 'Spule defekt, erneuert' },
  { vehicle_number: '020', crane_model: 'GMK3060L', date: '2022-08-16', report_no: '2', codes: ['6415.2.30.52'], bmks: ['Y2304', 'Y2307'], problem: 'Fehler', solution: 'Dichtungen fehlten' },
  { vehicle_number: '020', crane_model: 'GMK3060L', date: '2021-11-29', report_no: '3', codes: [], bmks: ['Y4709'], problem: 'Lenkung', solution: 'Ventilblock erneuert' },
];

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-grove-'));
  db = openDb(path.join(dir, 'test.db'));
  const page = db.prepare('INSERT INTO kb_pages (crane_model, document, document_title, page_no, text, sheet_key) VALUES (?,?,?,?,?,?)');
  page.run(M, 'schaltplan', 'Schaltplan', 1, 'Drehwerk', '23/4');
  page.run(M, 'betriebsanleitung', 'Betriebsanleitung', 486, '8.7 Sicherungen am Unterwagen\nBezeichnung Stärke (A) Funktion\nF1/1 15 Steuereinheit UB 1 CCM 11\nF1/2 – Frei', null);
  page.run(M, 'betriebsanleitung', 'Betriebsanleitung', 1087, 'Besondere Fehler-\nmeldungen\nwerden nach der Demontage von Stütz-\nträgern angezeigt\n5801.7.33.2\n5809.7.32.96', null);
  page.run(M, 'betriebsanleitung', 'Betriebsanleitung', 1161, '14.9 Sicherungen in der Krankabine\nBezeichnung Stärke (A) Funktion\nF1/8 15 Steuereinheit UB 1 IOL 30\nF4/1 5\nKlemme 15 - Steuereinheit UE IOL 30', null);
  db.exec(`INSERT INTO kb_pages_fts(kb_pages_fts) VALUES ('rebuild')`);
  importSchematicIndex(db, INDEX);
  importGroveComponents(db, [INDEX]);
  importGroveFuses(db, M);
  importServiceCases(db, CASES);
});
after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('CCS-Codes', () => {
  test('werden in Meldungen erkannt, Datum und Artikelnummern nicht', () => {
    assert.deepEqual(codesInText('Fehler 6415.2.30.52, dann 7018.7.0.131.'), ['6415.2.30.52', '7018.7.0.131']);
    assert.deepEqual(codesInText('am 12.05.2026, Ventil 12.6415.2.30.52.1, 192.168.1.1'), []);
    assert.deepEqual(parseCcs('6415.2.30.52'), { component: '6415', kind: '2', unit: 30, index: '52' });
    assert.equal(parseCcs('1A486C'), null);
  });

  test('bekannter Code: Bauteil aus den Berichten, Anschluss aus dem Schaltplan, Sicherung aus der Anleitung', () => {
    const d = ccsDetails(db, M, '6415.2.30.52', { schematic: PLAN });
    assert.equal(d.device, 'IOL30');
    assert.equal(d.cases.length, 2);
    assert.deepEqual(d.parts.map((p) => [p.bmk, p.name, p.confirmed]), [['Y2304', 'Drehwerksbremse Lösen', true]]);
    assert.deepEqual(d.other_parts.map((p) => p.bmk), ['Y2307']);
    assert.deepEqual(d.parts[0].pins.map((p) => [p.device, p.plug, p.pin, p.sheet_key]), [['IOL30', '2', '25', '23/4']]);
    assert.equal(d.parts[0].location.place, 'Feld E4');
    assert.equal(d.device_location.place, 'UL3 – Unterwagen links, Abschnitt 3 von vorn');
    assert.deepEqual(d.fuses.map((f) => [f.bmk, f.rating]), [['F1/8', '15 A'], ['F4/1', '5 A']]);
    assert.match(d.fuses[0].consumer, /\(Krankabine\)$/);
    const c = ccsCard(db, M, '6415.2.30.52', PLAN);
    assert.equal(c.short_text, 'Y2304 – Drehwerksbremse Lösen: Kabelbruch / Unterbrechung');
    assert.ok(c.help.checklist.some((s) => s.text.includes('IOL30 Stecker 2 Pin 25 → Y2304')));
  });

  test('gleiche Komponente, anderer Code: nur als Vermutung', () => {
    const c = ccsCard(db, M, '6415.7.30.1', PLAN);
    assert.equal(c.ccs.cases.length, 0);
    assert.equal(c.ccs.similar.length, 2);
    assert.match(c.short_text, /^Vermutlich Y2304/);
  });

  test('unbekannter Code: Steuergerät mit angeschlossenen Bauteilen, kein geratenes Bauteil', () => {
    const d = ccsDetails(db, M, '9999.1.30.4', { schematic: PLAN });
    assert.deepEqual(d.parts, []);
    assert.deepEqual(d.device_parts.map((p) => p.bmk), ['Y2304']);
    const none = ccsDetails(db, M, '9999.1.0.4', { schematic: PLAN });
    assert.equal(none.device, null);
    assert.deepEqual(none.fuses, []);
  });

  test('Codes aus der Betriebsanleitung (Stützträger demontiert) sind als normal gekennzeichnet', () => {
    const c = ccsCard(db, M, '5801.7.33.2', PLAN);
    assert.equal(c.error_list_page.page_no, 1087);
    assert.equal(c.ccs.manual.harmless, true);
    assert.equal(ccsCard(db, M, '6415.2.30.52', PLAN).error_list_page, null);
  });

  test('Karte im Auftrag nur bei Grove-Fahrzeugen', () => {
    const now = new Date().toISOString();
    const u = db.prepare(`INSERT INTO users (username, display_name, role, password_hash, created_at, updated_at) VALUES ('f','F','fahrer','x',?,?)`).run(now, now).lastInsertRowid;
    const cards = ['Grove GMK 5150 XL', 'Liebherr LTM 1090-4.2'].map((name, i) => {
      const v = db.prepare(`INSERT INTO vehicles (number, name, type, active, created_at, updated_at) VALUES (?,?,'kran',1,?,?)`).run(`9${i}`, name, now, now).lastInsertRowid;
      const o = db.prepare(`INSERT INTO orders (number, vehicle_id, status, created_by, created_at, updated_at) VALUES (?, ?, 'offen', ?, ?, ?)`).run(i + 1, v, u, now, now).lastInsertRowid;
      db.prepare(`INSERT INTO reports (number, vehicle_id, reporter_id, readiness, description, status, order_id, created_at, updated_at) VALUES (?,?,?,'nicht','CCS zeigt 6415.2.30.52','auftrag',?,?,?)`)
        .run(i + 1, v, u, o, now, now);
      return errorCardsForOrder(db, o).map((c) => c.code);
    });
    assert.deepEqual(cards, [['6415.2.30.52'], []]);
  });

  test('Liste der bekannten Codes', () => {
    assert.deepEqual([...knownCcsCodes(db)], [['6415.2.30.52', 2]]);
  });
});

describe('Meldungen und Sicherungstabelle', () => {
  test('Meldung → Bauteile, die im Plan des Modells vorkommen', () => {
    const p = messageParts(db, M, 'Verteilergetriebe nicht im Kranbetrieb', { schematic: PLAN });
    assert.deepEqual(p.map((x) => x.bmk), ['S4125M']);
    assert.deepEqual(p[0].fuses.map((f) => f.bmk), ['F1/1']);
    assert.deepEqual(messageParts(db, M, 'Tempomat', { schematic: PLAN }), []);
    assert.deepEqual(messageParts(db, 'LTM1090-4.2', 'Kühlflüssigkeitsstand zu niedrig'), []);
  });

  test('Tabellenzeilen mit einfacher Nummer und mehrzeiligem Verbraucher', () => {
    const t = parseFuseTable('14.9 Sicherungen in der Krankabine\nBezeichnung Stärke (A) Funktion\nF3 - Frei\nF24 15 Steuereinheit UB 1 CCM 10\nF4/3 5\nKlemme 15 - Lenksystem SLC02\nKlemme 15 - Steuereinheit UE IOL 32\n• Text');
    assert.deepEqual(t.map((f) => [f.fuse, f.rating, f.consumer]), [
      ['F24', '15', 'Steuereinheit UB 1 CCM 10 (Krankabine)'],
      ['F4/3', '5', 'Klemme 15 - Lenksystem SLC02; Klemme 15 - Steuereinheit UE IOL 32 (Krankabine)'],
    ]);
    assert.deepEqual(parseFuseTable('Text ohne Tabelle F1/1 15 x'), []);
  });
});
