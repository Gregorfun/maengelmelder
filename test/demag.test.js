// Demag/Tadano AC: Fehlercodes „E502“ aus der Bedienungsanleitung, Karte mit Seite der Anleitung und
// Schaltplanblatt über Stichworte (Scans mit Texterkennung).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDb } from '../server/db.js';
import { codesInText, trainingMaker } from '../server/legacy.js';
import { importCodeList, importManualCodes, parseCodeTable } from '../server/manual-codes.js';
import { errorCard } from '../server/repair-help.js';
import { replaceDocument } from '../scripts/handbuch-import.js';

const PAGE = `Sicherheitseinrichtungen 15
15.4.1 Fehlercodes
Fehlercode Fehlerbeschreibung
E502 Längengeber Teleskop defekt
E506 Hubendschalter: Kurzschluß bzw. Spannungstei-
ler−Widerstand zu klein
E521 Störung von CGC zur UW−DIGSY
E540 keine interne oder externe Freigabe des Hydrau-
likmoduls 1`;

let dir; let db;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-demag-'));
  db = openDb(path.join(dir, 'test.db'));
  replaceDocument(db, 'AC30', 'bedienungsanleitung', 'Bedienungsanleitung (Teil 1)', ['Inhalt', 'E502 siehe Kapitel 15', PAGE]);
  replaceDocument(db, 'AC30', 'schaltplan', 'E-Plan Unterwagen', [
    { text: 'ABBLENDLICHT FERNLICHT A0203 F5 10A', sheet_key: 'U-21' },
    { text: 'LMB LÄNGENGEBER TELESKOP B502 KABELTROMMEL', sheet_key: 'U-38' },
  ]);
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Fehlercodes aus der Bedienungsanleitung', () => {
  test('Tabelle zerlegen: Trennstriche, Unicode-Minus, alte Schreibweise', () => {
    assert.deepEqual(parseCodeTable(PAGE), [
      { code: 'E502', text: 'Längengeber Teleskop defekt' },
      { code: 'E506', text: 'Hubendschalter: Kurzschluss bzw. Spannungsteiler-Widerstand zu klein' },
      { code: 'E521', text: 'Störung von CGC zur UW-DIGSY' },
      { code: 'E540', text: 'keine interne oder externe Freigabe des Hydraulikmoduls 1' },
    ]);
  });

  test('E-Codes in Meldungen erkennen, auch klein geschrieben', () => {
    assert.deepEqual(codesInText('Display zeigt e502, danach 1A0F66'), ['1A0F66', 'E502']);
  });

  test('Import ersetzt nur die Einträge aus der Anleitung', () => {
    db.prepare(`INSERT INTO kb_error_codes (crane_model, code, short_text) VALUES ('AC30', 'ABC123', 'anderer Eintrag')`).run();
    assert.equal(importManualCodes(db, 'AC30'), 4);
    assert.equal(importManualCodes(db, 'AC30'), 4); // zweimal → nicht doppelt
    assert.equal(db.prepare(`SELECT COUNT(*) FROM kb_error_codes WHERE crane_model = 'AC30'`).pluck().get(), 5);
  });

  test('Karte: Fehlerart, Seite der Anleitung, Schaltplanblatt über Stichwort', () => {
    const e = db.prepare(`SELECT * FROM kb_error_codes WHERE crane_model = 'AC30' AND code = 'E521'`).get();
    assert.deepEqual(errorCard(db, e).help.types.map((t) => t.key), ['can']);
    const e502 = db.prepare(`SELECT * FROM kb_error_codes WHERE crane_model = 'AC30' AND code = 'E502'`).get();
    const c = errorCard(db, e502);
    assert.equal(c.error_list_page.page_no, 2); // erste Seite, auf der der Code steht
    assert.equal(c.error_list_page.original, false);
    assert.equal(c.diagram_sheet, 'U-38');
    assert.equal(c.diagram_by_word, true);
  });
});

describe('Lenkcomputer AC 40 und Schulungs-Hersteller', () => {
  test('Liste übernehmen ersetzt nur dieselbe Quelle, „L40-02“ wird in Meldungen erkannt', () => {
    const list = { crane_model: 'AC40', source: 'Lenkcomputer SLC 019 103 (Hinterachslenkung)', codes: [
      { code: 'L40-02', short_text: 'Lenkcomputer: Winkelgeber Achse x Bahn1 (Achse1) – Kabelbruch (Ort 40, Art 02, Prio 1)',
        long_text: 'Mitlenken der Achse bis zur nächsten Geradeausstellung\nVerkabelung an diesem Winkelgeber prüfen' },
      { code: 'L30-10', short_text: 'Lenkcomputer: Spannungsversorgung – 5V Referenz (Ort 30, Art 10, Prio 1)', long_text: 'x' },
    ] };
    assert.equal(importCodeList(db, list), 2);
    assert.equal(importCodeList(db, { ...list, codes: list.codes.slice(0, 1) }), 1);
    assert.deepEqual(db.prepare(`SELECT code FROM kb_error_codes WHERE crane_model = 'AC40'`).pluck().all(), ['L40-02']);
    assert.deepEqual(codesInText('Lenkung zeigt L40-02, danach E502'), ['E502', 'L40-02']);
    const c = errorCard(db, db.prepare(`SELECT * FROM kb_error_codes WHERE code = 'L40-02'`).get());
    assert.ok(c.help.types.some((t) => t.key === 'unterbrechung'));
  });

  test('Schulungsunterlagen nach Hersteller', () => {
    assert.equal(trainingMaker('demag-ac40-1-schulung', 'Demag AC 40-1 – Technische Schulung'), 'Demag/Tadano');
    assert.equal(trainingMaker('mb-br460-betriebsanleitung', 'Mercedes-Benz Motor OM 460 LA'), 'Mercedes-Benz');
    assert.equal(trainingMaker('zf-astronic', 'ZF AS-Tronic – Getriebe'), 'ZF');
    assert.equal(trainingMaker('kessler-achsen-4', 'Kessler Achsen'), 'Kessler');
    assert.equal(trainingMaker('bpw-achsen', 'BPW Wartungsvorschriften'), 'BPW');
    assert.equal(trainingMaker('vw-caddy-dsg', 'VW Caddy'), 'VW');
    assert.equal(trainingMaker('liebherr-motor-d934-d936', 'Liebherr Service-Handbuch Dieselmotor D934/D936'), 'Liebherr');
    assert.equal(trainingMaker('fahrzeugspur', 'Einstellen der Fahrzeugspur'), 'Allgemein');
  });
});
