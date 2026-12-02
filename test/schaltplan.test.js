// Schaltplan-Index: Leitungsverfolgung vom Steckerpin im Fehlertext bis zum Bauteil,
// Prüfschritte daraus und gemeinsame Stecker mehrerer Codes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDb } from '../server/db.js';
import { errorCard, errorDetails, markShared, rankParts } from '../server/repair-help.js';
import { importSchematicIndex, partKind, traceSignal } from '../server/schematic.js';
import { deviceOf, fusesFor, mentionsDevice, outputOf, outputsIn } from '../server/fuses.js';

const M = 'LTM1090-4.2';
let dir; let db;

// Nachbau von Blatt U-106: A44.X3:6 → Zwischenstecker X233 Pin 5 → Winkelgeber B50.
// Ausgang A41.X2:14 auf U-80 → X7 Pin 21, weiter auf U-81 → Ventil Y25 (Zwischenstecker über zwei Blätter).
// Ein gleichnamiger Stecker X7 im Oberwagen (O-30) darf nicht mitgezählt werden.
const INDEX = {
  crane_model: M,
  document: 'schaltplan',
  pages: [
    {
      page_no: 10,
      tags: [
        { tag: 'B50', x: 49, y: 60, field: 'A1' }, { tag: 'B50.X', x: 60, y: 157, field: 'B1' },
        { tag: 'X233.B', x: 60, y: 252, field: 'C1' }, { tag: 'A44.X3', x: 113, y: 490, field: 'F2' },
        { tag: 'F48.F1', x: 700, y: 40, field: 'A7' },
      ],
      pins: [
        { tag: 'B50.X', pin: '5', x: 140, y: 158, field: 'B2', w: 1 },
        { tag: 'X233.B', pin: '5', x: 140, y: 252, field: 'C2', w: 1 },
        { tag: 'A44.X3', pin: '6', x: 140, y: 492, field: 'F2', w: 1, signal: 'A44.E0.1', label: 'WINKELGEBER KANAL B VORDERACHSE', refs: ['29.A3'] },
        { tag: 'A44.X3', pin: '9', x: 400, y: 492, field: 'F4', w: 2, signal: 'A44.LSB-B', label: 'SIGNAL' },
        { tag: 'X418', pin: '9', x: 400, y: 300, field: 'D4', w: 2 },
        { tag: 'F48', pin: '5A', x: 710, y: 40, field: 'A7' },
      ],
      wires: { 1: [136.4, 90, 495], 2: [396, 280, 495] },
    },
    {
      page_no: 11,
      tags: [{ tag: 'A41.X2', x: 640, y: 540, field: 'E5' }, { tag: 'X7.S', x: 656, y: 572, field: 'F5' }],
      pins: [
        { tag: 'A41.X2', pin: '14', x: 683, y: 541, field: 'E5', w: 1, signal: 'A41.A0.4', label: 'HINTEN QUERDIFFERENTIAL' },
        { tag: 'X7.S', pin: '21', x: 683, y: 564, field: 'F5', w: 1 },
      ],
      wires: { 1: [680, 500, 580] },
    },
    {
      page_no: 12,
      tags: [{ tag: 'X7.B', x: 200, y: 100, field: 'A2' }, { tag: 'Y25', x: 190, y: 300, field: 'C2' }, { tag: 'Y24', x: 400, y: 300, field: 'C3' }],
      pins: [
        { tag: 'X7.B', pin: '21', x: 210, y: 100, field: 'A2', w: 1 },
        { tag: 'Y25.X', pin: '1', x: 210, y: 290, field: 'C2', w: 1 },
        { tag: 'Y24.X', pin: '1', x: 410, y: 290, field: 'C3', w: 2 },
      ],
      wires: { 1: [206, 90, 295], 2: [406, 90, 295] },
    },
    {
      page_no: 13,
      tags: [{ tag: 'X7.B', x: 200, y: 100, field: 'A2' }, { tag: 'Y900', x: 190, y: 300, field: 'C2' }],
      pins: [
        { tag: 'X7.B', pin: '21', x: 210, y: 100, field: 'A2', w: 1 },
        { tag: 'Y900.X', pin: '1', x: 210, y: 290, field: 'C2', w: 1 },
      ],
      wires: { 1: [206, 90, 295] },
    },
    {
      // Sicherungsbelegung (Tabelle); die zweite Hälfte steht im Plan doppelt
      page_no: 14,
      tags: [],
      pins: [],
      fuses: [
        { fuse: 'F442', rating: '5A', colour: 'LBN', text: 'LSB3' },
        { fuse: 'F443', rating: '5A', colour: 'LBN', text: 'LSB1 / LSB5 GEBER OBERWAGEN / UNTERWAGEN' },
        { fuse: 'F410', rating: '10A', colour: 'RD', text: 'LSB_BKE1 AUSGÄNGE ( A2.1; A2.2; A2.7-A2.11; A2.15 )' },
        { fuse: 'F416', rating: '7,5A', colour: 'BN', text: 'LSB_BKE1 AUSGÄNGE ( A2.3; A2.4 )' },
        { fuse: 'F44', rating: '10A', colour: 'RD', text: 'VERSORGUNG E/A-MODUL2 AUSGÄNGE' },
        { fuse: 'F48', rating: '10A', colour: 'RD', text: 'E/A-MODUL 3+4 EIN' },
        { fuse: 'F452', rating: '10A', colour: 'RD', text: 'ZENTRALSCHMIERUNG' },
        { fuse: 'AF4.F23', rating: '20A', colour: 'YE', text: 'FENSTERHEBER RECHTS' },
      ],
    },
    { page_no: 15, tags: [], pins: [], fuses: [{ fuse: 'F442', rating: '5A', colour: 'LBN', text: 'LSB3' }] },
  ],
};

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-schaltplan-'));
  db = openDb(path.join(dir, 'test.db'));
  const page = db.prepare(`INSERT INTO kb_pages (crane_model, document, document_title, page_no, text, sheet_key) VALUES (?, 'schaltplan', 'Schaltplan', ?, '', ?)`);
  page.run(M, 10, 'U-106');
  page.run(M, 11, 'U-80');
  page.run(M, 12, 'U-81');
  page.run(M, 13, 'O-30');
  const comp = db.prepare(`INSERT INTO kb_components (crane_model, wagon, bmk, area, description) VALUES (?, 'unterwagen', ?, ?, ?)`);
  comp.run(M, 'B50', 'Lenkung', 'Winkelgeber Vorderachse\nLSB Adr');
  comp.run(M, 'Y25', 'Antriebsstrang', 'Querdifferentialsperre, 3. Achse');
  comp.run(M, 'F48', 'Fahrerhaus', 'Sicherung Lenkung');
  // Original-BMK-Liste: B50 steht auf S. 90 (Inhaltsverzeichnis S. 3 erwähnt es nicht)
  const bl = db.prepare(`INSERT INTO kb_pages (crane_model, document, document_title, page_no, text) VALUES (?, 'bauteilliste-unterwagen', 'BMK Unterwagen', ?, ?)`);
  for (const [no, t] of [[3, 'Inhalt Lenkung'], [90, 'Lenkung B50 Winkelgeber Vorderachse'], [114, 'Übersicht B50 B51 B52']]) {
    const id = bl.run(M, no, t).lastInsertRowid;
    db.prepare('INSERT INTO kb_pages_fts(rowid, text) VALUES (?, ?)').run(id, t);
  }
  const r = importSchematicIndex(db, INDEX);
  assert.deepEqual(r, { pins: 13, tags: 12, fuses: 8 });
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ERR = {
  id: 1, crane_model: M, code: 'A4CE03',
  short_text: 'LSB-EA 4: Digitaleingang E0.1 Sensorausfall Messwert Kurzschluss nach Masse',
  long_text: 'Fehleranzeige auf Display\nUeberpruefung Leitungsverbindung und Gebersignal\nA44.X3:6 U-106.F2 E 1',
};

describe('Leitungsverfolgung', () => {
  test('Pin aus dem Fehlertext → Signal, Zwischenstecker und Bauteil', () => {
    const t = traceSignal(db, M, { component: 'A44', connector: 'X3', pin: '6', sheet_key: 'U-106', field: 'F2' });
    assert.equal(t.signal, 'A44.E0.1');
    assert.equal(t.label, 'WINKELGEBER KANAL B VORDERACHSE');
    assert.equal(t.sheet_key, 'U-106');
    assert.deepEqual(t.refs, ['29.A3']);
    assert.deepEqual(t.plugs, [{ plug: 'X233', pin: '5', sheet_key: 'U-106' }]);
    assert.deepEqual(t.parts, [{ bmk: 'B50', via: 'pin' }]);
    assert.deepEqual(t.fuses, [{ bmk: 'F48', via: 'blatt', sheet_key: 'U-106', rating: '5 A' }]);
    assert.equal(t.bus, false);
  });

  test('über einen Zwischenstecker aufs nächste Blatt, aber nicht in den anderen Wagen', () => {
    const t = traceSignal(db, M, { component: 'A41', connector: 'X2', pin: '14', sheet_key: 'U-80' });
    assert.deepEqual(t.plugs.map((p) => `${p.plug}:${p.pin}`), ['X7:21']);
    assert.deepEqual(t.parts.map((p) => p.bmk), ['Y25']); // Y900 im Oberwagen gehört nicht dazu, Y24 hängt an einer anderen Leitung
  });

  test('Busleitung: nur das Startblatt, keine Bauteile', () => {
    const t = traceSignal(db, M, { component: 'A44', connector: 'X3', pin: '9' });
    assert.equal(t.bus, true);
    assert.deepEqual(t.parts, []);
  });

  test('unbekannter Pin → null', () => {
    assert.equal(traceSignal(db, M, { component: 'A44', connector: 'X3', pin: '99' }), null);
    assert.equal(partKind('Y25'), 'Ventil / Magnet');
  });
});

describe('Karte mit Schaltplan', () => {
  test('Bauteil aus der BMK-Liste und konkrete Prüfschritte nach den Herstellerschritten', () => {
    const c = errorCard(db, ERR);
    assert.equal(c.trace.parts[0].name, 'Winkelgeber Vorderachse');
    assert.equal(c.trace.parts[0].kind, 'Geber / Sensor');
    const sources = c.help.checklist.map((s) => s.source);
    assert.equal(sources[0], 'hersteller');
    const steps = c.help.checklist.filter((s) => s.source === 'schaltplan').map((s) => s.text);
    assert.deepEqual(steps, [
      'Leitung durchmessen (Zündung aus, Stecker abgezogen): A44.X3 Pin 6 → X233 Pin 5 → B50',
      'Zwischenstecker X233 (Blatt U-106) öffnen: Pin 5 auf Korrosion, Feuchtigkeit und festen Sitz prüfen',
      'Bauteil B50 (Winkelgeber Vorderachse) prüfen bzw. probeweise tauschen',
    ]);
    assert.equal(sources.indexOf('schaltplan'), sources.lastIndexOf('hersteller') + 1);
    assert.ok(c.diagram_page_id);
    // Kennzeichen führen zur Seite der Original-BMK-Liste
    assert.equal(c.trace.parts[0].bmk_page.page_no, 90);
    // F48 ist nur auf dem Blatt gezeichnet – ohne Treffer in der Sicherungsbelegung keine Sicherung auf der Karte
    assert.deepEqual(c.trace.fuses.map((x) => x.bmk), ['F48']);
    assert.deepEqual(c.fuses, []);
  });

  test('ohne Leitungsverfolgung (lange Trefferliste) bleibt die Karte wie bisher', () => {
    const d = errorDetails(db, ERR, null, { withTrace: false });
    assert.equal(d.trace, null);
  });

  test('Bauteile nach Signaltext geordnet', () => {
    const r = rankParts([{ bmk: 'Y65', name: 'Verteilergetriebe Geländegang' }, { bmk: 'Y64', name: 'Verteilergetriebe Straßengang' }],
      'STRASSENGANG VERTEILERGETRIEBE');
    assert.deepEqual(r.map((p) => p.bmk), ['Y64', 'Y65']);
  });

  test('gemeinsamer Zwischenstecker mehrerer Codes im Auftrag', () => {
    const a = { code: 'A', trace: { plugs: [{ plug: 'X233', pin: '5' }], parts: [] } };
    const b = { code: 'B', trace: { plugs: [{ plug: 'X233', pin: '7' }], parts: [] } };
    const c = { code: 'C', trace: { plugs: [{ plug: 'X9', pin: '1' }], parts: [] } };
    markShared([a, b, c]);
    assert.deepEqual(a.shared, [{ label: 'Zwischenstecker X233', codes: ['B'] }]);
    assert.deepEqual(c.shared, []);
  });
});

describe('Sicherungsbelegung', () => {
  const f = (shortText, extra = {}) => fusesFor(db, M, { shortText, ...extra }).map((x) => `${x.bmk} ${x.reason}`);

  test('Steuergerät, Ausgang und Modulnummer erkennen', () => {
    assert.deepEqual(deviceOf('LSB-BKE1: Schaltausgang A2.9 offen'), { letters: 'lsbbke', number: '1' });
    assert.deepEqual(deviceOf('LSB-EA 4: Digitaleingang'), { kind: 'ea', number: '4' });
    assert.deepEqual(deviceOf('Meisterschalter2: Schaltausgang A11'), { letters: 'lsbams', number: '2' });
    assert.ok(mentionsDevice('LSB_UEA-A1 AUSGÄNGE ( A0 - A3 )', deviceOf('LSB-UEA1: x')));
    assert.ok(mentionsDevice('E/A-MODUL 3+4 EIN', deviceOf('LSB-EA 4: x')));
    assert.ok(!mentionsDevice('E/A-MODUL 3+4 EIN', deviceOf('LSB-EA 2: x')));
    assert.deepEqual(outputOf('Schaltausgang A2.9 offen'), { group: 2, n: 9 });
    assert.equal(outputsIn('LSB_BKE1 AUSGÄNGE ( A2.1; A2.7-A2.11 )').length, 6);
  });

  test('Ausgang in der Liste → genau diese Sicherung', () => {
    assert.deepEqual(f('LSB-BKE1: Schaltausgang A2.9 offen, zu geringe Last'), ['F410 ausgang']);
    assert.deepEqual(f('LSB-BKE1: Schaltausgang A2.4 Kurzschluss'), ['F416 ausgang']);
    assert.deepEqual(f('LSB-EA 2: Schaltausgang A0.5 Kurzschluss nach Masse'), ['F44 ausgang']);
  });

  test('LSB-Teilnehmer → Sicherung des LSB-Strangs', () => {
    assert.deepEqual(f('LSB-BSE1: LSBC Teilnehmer Adr. 16 meldet sich nicht', { lsbBus: 3 }), ['F442 lsb']);
    assert.deepEqual(f('LSB-BSE1: LSBE Teilnehmer Adr. 2 meldet sich nicht', { lsbBus: 5 }), ['F443 lsb']);
  });

  test('Versorgung des Moduls nur bei Versorgungs- oder Kommunikationsfehlern', () => {
    assert.deepEqual(f('LSB-EA 4: Versorgungsspannung fehlt', { supply: true }), ['F48 steuergeraet']);
    assert.deepEqual(f('LSB-EA 4: Bedienung Lenkung verhindert'), []);
  });

  test('Verbraucher über den Namen, Halter-Kennzeichen wird abgeschnitten', () => {
    assert.deepEqual(f('LSB-EA 1: Schaltausgang A0.3 Zentralschmierung Kurzschluss'), ['F452 verbraucher']);
    assert.deepEqual(f('Fensterheber: Motor blockiert', { label: 'FENSTERHEBER RECHTS' }), ['F23 verbraucher']);
  });
});

describe('Original-Fehlercodeliste', () => {
  test('Import ersetzt das Dokument, Karte verlinkt die Seite mit dem Code', async () => {
    const { replaceDocument } = await import('../scripts/handbuch-import.js');
    assert.equal(replaceDocument(db, M, 'fehlercodeliste', 'LICCON Fehlercodeliste (Original)', ['Inhalt', 'A4CD01 x', 'A4CE03 LSB-EA 4: Digitaleingang E0.1']), 3);
    // zweiter Import ersetzt statt anzuhängen
    assert.equal(replaceDocument(db, M, 'fehlercodeliste', 'LICCON Fehlercodeliste (Original)', ['Inhalt', 'A4CE02', 'A4CE03 LSB-EA 4']), 3);
    assert.equal(db.prepare(`SELECT COUNT(*) FROM kb_pages WHERE document = 'fehlercodeliste'`).pluck().get(), 3);
    const c = errorCard(db, ERR);
    assert.equal(c.error_list_page.page_no, 3);
    assert.equal(c.error_list_page.title, 'LICCON Fehlercodeliste (Original)');
  });
});

describe('Bauteile aus anderen BMK-Listen (Motor)', () => {
  test('Kennzeichen aus dem Fehlertext, das nur in der Motor-BMK steht, wird verlinkt', async () => {
    const { replaceDocument } = await import('../scripts/handbuch-import.js');
    replaceDocument(db, M, 'bauteilliste-motor', 'BMK-Liste Motoren', ['Inhalt', 'B713 Drucksensor Ladeluft']);
    const e = { id: 9, crane_model: M, code: '8C1385', short_text: 'Motor Oberwagen: Ladeluftdruck',
      long_text: 'Motor Reduzierung 50%\nVerkabelung zwischen Steuergeraet und Komponente ueberpruefen - B713\nA750 E 1' };
    const c = errorCard(db, e);
    const b = c.components.find((x) => x.bmk === 'B713');
    assert.equal(b.bmk_page.page_no, 2);
    assert.equal(b.bmk_page.title, 'BMK-Liste Motoren');
  });
});
