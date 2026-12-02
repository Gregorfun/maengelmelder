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
  assert.deepEqual(r, { pins: 13, tags: 12 });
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
      'Sicherung F48 (5 A) prüfen: Sichtprüfung, Durchgang, Spannung auf beiden Seiten gegen Masse',
      'Leitung durchmessen (Zündung aus, Stecker abgezogen): A44.X3 Pin 6 → X233 Pin 5 → B50',
      'Zwischenstecker X233 (Blatt U-106) öffnen: Pin 5 auf Korrosion, Feuchtigkeit und festen Sitz prüfen',
      'Bauteil B50 (Winkelgeber Vorderachse) prüfen bzw. probeweise tauschen',
    ]);
    assert.equal(sources.indexOf('schaltplan'), sources.lastIndexOf('hersteller') + 1);
    assert.ok(c.diagram_page_id);
    // Kennzeichen führen zur Seite der Original-BMK-Liste
    assert.equal(c.trace.parts[0].bmk_page.page_no, 90);
    assert.equal(c.trace.fuses[0].name, 'Sicherung Lenkung');
    assert.equal(c.trace.fuses[0].bmk_page, null);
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
