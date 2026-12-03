// Fahrzeugeigene Fehlercodeliste und eigener Schaltplan (#1053): gelten nur für dieses Fahrzeug.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDb } from '../server/db.js';
import { importErrorCodes } from '../server/kb-import.js';
import { documentsForVehicle, errorScope } from '../server/legacy.js';
import { errorCard } from '../server/repair-help.js';
import { importSchematicIndex, traceSignal } from '../server/schematic.js';

const M = 'LTM1250-5.1';
let dir; let db;
const plan = (document, sheet, valve) => ({
  crane_model: M, document,
  pages: [{
    page_no: 1, tags: [{ tag: valve, x: 110, y: 300, field: 'C2' }],
    pins: [
      { tag: 'A43.X2', pin: '15', x: 100, y: 60, w: 1, signal: 'A43.A0.5', label: 'SCHIEBEHOLM AUS' },
      { tag: `${valve}.Xb`, pin: 'X1', x: 100, y: 150, w: 1 },
      { tag: 'X4.S', pin: '11', x: 100, y: 100, w: 1 },
    ],
    wires: { 1: [100, 60, 250] },
  }, {
    page_no: 2, tags: [],
    pins: [{ tag: 'X4.B', pin: '11', x: 50, y: 50, w: 1 }, { tag: 'Y999.X', pin: '1', x: 50, y: 90, w: 1 }],
    wires: { 1: [50, 50, 90] },
  }],
});
const scope = (number) => {
  const s = errorScope(db, { number }, [M]);
  return db.prepare(`SELECT * FROM kb_error_codes WHERE ${s.sql} ORDER BY code`).all(...s.params);
};

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-eigen-'));
  db = openDb(path.join(dir, 'test.db'));
  const page = db.prepare('INSERT INTO kb_pages (crane_model, document, document_title, page_no, text, sheet_key) VALUES (?,?,?,?,?,?)');
  for (const [doc, key] of [['schaltplan', 'U-102'], ['schaltplan-1053', 'U-110']]) { page.run(M, doc, doc, 1, '', key); page.run(M, doc, doc, 2, '', 'U-5'); }
  importSchematicIndex(db, plan('schaltplan', 'U-102', 'Y86'));
  importSchematicIndex(db, plan('schaltplan-1053', 'U-110', 'Y87'));
  db.prepare('INSERT INTO kb_error_codes (crane_model, code, short_text, long_text) VALUES (?,?,?,?)').run(M, 'A3E612', 'LSB-EA 3: Schaltausgang', 'A43.X2:15 U-102.A6 E 1');
  importErrorCodes(db, M, 'fehlercodeliste-1053', [
    { code: 'A3E612', short_text: 'LSB-EA 3: Schaltausgang', long_text: 'A43.X2:15 U-110.A6 E 1' },
    { code: 'F15164', short_text: 'Reifendruck Anhaenger' },
  ]);
});
after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('Fahrzeugeigene Fehlercodeliste', () => {
  test('ersetzt die Liste des Modells und gilt nur für dieses Fahrzeug', () => {
    assert.deepEqual(scope('1053').map((e) => [e.code, e.source]), [['A3E612', 'fehlercodeliste-1053'], ['F15164', 'fehlercodeliste-1053']]);
    assert.deepEqual(scope('050').map((e) => [e.code, e.source]), [['A3E612', null]]);
    assert.deepEqual(errorScope(db, { number: '1' }, []), { sql: '0', params: [] });
  });

  test('Leitungsweg und Blatt kommen aus dem Plan des Fahrzeugs', () => {
    const card = (number) => {
      const docs = documentsForVehicle(db, { number }, [M]);
      const c = errorCard(db, scope(number)[0], docs.find((d) => d.document.startsWith('schaltplan')), { docs });
      return [c.trace.document, c.trace.sheet_key, c.trace.parts.map((p) => p.bmk)];
    };
    assert.deepEqual(card('1053'), ['schaltplan-1053', 'U-110', ['Y87']]);
    assert.deepEqual(card('050'), ['schaltplan', 'U-102', ['Y86']]);
  });

  test('nach dem ersten Bauteil geht es nicht über gleichnamige Stecker weiter', () => {
    assert.deepEqual(traceSignal(db, M, { component: 'A43', connector: 'X2', pin: '15' }).parts.map((p) => p.bmk), ['Y86']);
  });

  test('fehlt die Sicherungstabelle des Oberwagens, kommt sie mit Hinweis aus dem Modell-Plan', () => {
    importSchematicIndex(db, { ...plan('schaltplan', 'U-102', 'Y86'),
      pages: [...plan('schaltplan', 'U-102', 'Y86').pages, { page_no: 3, tags: [], pins: [], fuses: [
        { fuse: 'F426', rating: '5A', text: 'SCHIEBEHOLM' }, { fuse: 'F427', rating: '5A', text: 'SCHIEBEHOLM' }] }] });
    const own = plan('schaltplan-1053', 'U-110', 'Y87');
    own.pages[0].tags.push({ tag: 'F426.F1', x: 1, y: 1, field: 'A1' });
    importSchematicIndex(db, own);
    const docs = documentsForVehicle(db, { number: '1053' }, [M]);
    const c = errorCard(db, scope('1053')[0], docs.find((d) => d.document.startsWith('schaltplan')), { docs });
    assert.deepEqual(c.fuses.map((f) => f.bmk), ['F426']);
    assert.match(c.fuses[0].consumer, /am Kran prüfen/);
  });
});
