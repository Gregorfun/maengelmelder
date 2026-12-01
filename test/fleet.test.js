import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import Database from 'better-sqlite3';
import { migrate, openDb, SCHEMA_VERSION } from '../server/db.js';
import { guessType, importFleet, parseCsv } from '../server/fleet.js';

// Format wie der Export aus der Werkstatt-Plattform (siehe README „Fuhrpark übernehmen“)
const PLATFORM_CSV = `id,typ,hersteller,kennzeichen,fahrgestellnummer,baujahr,standort,notizen
FZ-0042,Liebherr LTM 1100,Liebherr,KLE-AB 123,W09TEST0000000042,2017,Halle Nord,"Mobilkran, 100 t"
FZ-0043,Actros 2545,Mercedes-Benz,KLE-CD 456,WDBTEST0000000043,2020,Halle Nord,Sattelzugmaschine
FZ-0051,TGS 26.440,MAN,KLE-EF 789,WMATEST0000000051,2019,Halle Nord,Abrollkipper
FZ-0060,Linde H30,Linde,,H2XTEST0000000060,2021,Halle Nord,"Gabelstapler, kein Kennzeichen"
FZ-0077,Sprinter 316 CDI,Mercedes-Benz,KLE-GH 321,WDBTEST0000000077,2018,Halle Süd,Werkstattwagen
`;

let dir;
let db;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-fleet-'));
  db = openDb(path.join(dir, 'test.db'));
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('CSV und Kategorie-Erkennung', () => {
  test('parseCsv: Anführungszeichen, Kommas im Feld, Semikolon, BOM', () => {
    const a = parseCsv('﻿id;typ\r\n"K-1";"Kran ""groß""; 50t"\r\n');
    assert.deepEqual(a.map((r) => r.cells), [['id', 'typ'], ['K-1', 'Kran "groß"; 50t']]);
    const b = parseCsv(PLATFORM_CSV);
    assert.equal(b.length, 6);
    assert.equal(b[1].cells[7], 'Mobilkran, 100 t');
  });

  test('guessType erkennt Kran, LKW, PKW', () => {
    assert.equal(guessType('Liebherr LTM 1100', 'Mobilkran, 100 t'), 'kran');
    assert.equal(guessType('Actros 2545', 'Sattelzugmaschine'), 'lkw');
    assert.equal(guessType('TGS 26.440', 'MAN'), 'lkw');
    assert.equal(guessType('Sprinter 316 CDI', 'Werkstattwagen'), 'pkw');
    assert.equal(guessType('Linde H30', 'Gabelstapler'), null);
  });
});

describe('Fuhrpark-Import', () => {
  test('Prüflauf speichert nichts und meldet nicht erkennbare Kategorie', () => {
    const r = importFleet(db, PLATFORM_CSV, { dryRun: true });
    assert.equal(r.created.length, 4);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].message, /FZ-0060.*nicht erkennbar/);
    assert.equal(r.errors[0].line, 5);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM vehicles').get().n, 0);
  });

  test('Import mit Standard-Kategorie übernimmt alle Stammdaten', () => {
    const r = importFleet(db, PLATFORM_CSV, { defaultType: 'lkw' });
    assert.equal(r.created.length, 5);
    assert.equal(r.errors.length, 0);
    const k = db.prepare(`SELECT * FROM vehicles WHERE number = 'FZ-0042'`).get();
    assert.equal(k.type, 'kran');
    assert.equal(k.name, 'Liebherr LTM 1100'); // Hersteller nicht doppelt
    assert.equal(k.plate, 'KLE-AB 123');
    assert.equal(k.vin, 'W09TEST0000000042');
    assert.equal(k.year_built, 2017);
    assert.equal(k.location, 'Halle Nord');
    assert.equal(k.notes, 'Mobilkran, 100 t');
    assert.equal(db.prepare(`SELECT name FROM vehicles WHERE number = 'FZ-0043'`).get().name, 'Mercedes-Benz Actros 2545');
  });

  test('Erneuter Import: unverändert, Änderungen werden übernommen, Kategorie bleibt', () => {
    db.prepare(`UPDATE vehicles SET type = 'pkw' WHERE number = 'FZ-0060'`).run(); // von Hand korrigiert
    let r = importFleet(db, PLATFORM_CSV, {});
    assert.equal(r.unchanged.length, 5);
    assert.equal(db.prepare(`SELECT type FROM vehicles WHERE number = 'FZ-0060'`).get().type, 'pkw');

    r = importFleet(db, PLATFORM_CSV.replace('KLE-GH 321', 'KLE-XY 999'), {});
    assert.deepEqual(r.updated, ['FZ-0077']);
    assert.equal(db.prepare(`SELECT plate FROM vehicles WHERE number = 'FZ-0077'`).get().plate, 'KLE-XY 999');
  });

  test('Spalte „kategorie“ überschreibt die Erkennung, unbekannte Werte sind Fehler', () => {
    const csv = 'id;bezeichnung;kategorie\nFZ-0060;Linde H30;LKW\nFZ-0099;Testfahrzeug;Bagger\n';
    const r = importFleet(db, csv, {});
    assert.deepEqual(r.updated, ['FZ-0060']);
    assert.equal(db.prepare(`SELECT type FROM vehicles WHERE number = 'FZ-0060'`).get().type, 'lkw');
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].message, /Bagger/);
  });

  test('Fehlende deaktivieren – aber nicht, wenn die Datei Fehler enthält', () => {
    const csv = 'id,typ,hersteller\nFZ-0042,LTM 1100,Liebherr\n';
    let r = importFleet(db, `${csv}FZ-01|x,Kaputt,\n`, { deactivateMissing: true });
    assert.equal(r.deactivation_skipped, true);
    assert.equal(r.deactivated.length, 0);
    r = importFleet(db, csv, { deactivateMissing: true });
    assert.equal(r.deactivated.length, 4);
    // Spalten, die in der Datei fehlen, bleiben unverändert
    assert.deepEqual(r.unchanged, ['FZ-0042']);
    assert.equal(db.prepare(`SELECT plate FROM vehicles WHERE number = 'FZ-0042'`).get().plate, 'KLE-AB 123');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM vehicles WHERE active = 1').get().n, 1);
  });

  test('Datei ohne id-Spalte wird abgelehnt', () => {
    assert.throws(() => importFleet(db, 'name,typ\na,b\n', {}), /Spalte „id“/);
  });
});

test('Migration: Datenbank mit Schema 1 wird auf den neuesten Stand gehoben, Daten bleiben', () => {
  const file = path.join(dir, 'alt.db');
  const old = new Database(file);
  old.pragma('foreign_keys = ON');
  migrate(old, 1);
  const now = new Date().toISOString();
  old.prepare(`INSERT INTO users (username, display_name, password_hash, role, created_at, updated_at) VALUES ('f', 'F', 'x', 'fahrer', ?, ?)`).run(now, now);
  old.prepare(`INSERT INTO vehicles (number, name, type, created_at, updated_at) VALUES ('K-07', 'Kran', 'kran', ?, ?)`).run(now, now);
  old.prepare(`INSERT INTO reports (number, vehicle_id, reporter_id, readiness, description, created_at, updated_at) VALUES (1001, 1, 1, 'nicht', 'x', ?, ?)`).run(now, now);
  old.close();

  const migrated = openDb(file);
  assert.equal(migrated.prepare('SELECT version FROM schema_version').get().version, SCHEMA_VERSION);
  const v = migrated.prepare('SELECT * FROM vehicles').get();
  assert.equal(v.number, 'K-07');
  assert.equal(v.vin, '');
  assert.deepEqual(migrated.pragma('foreign_key_check'), []);
  assert.equal(migrated.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(migrated.prepare('SELECT vehicle_id FROM reports').pluck().get(), 1);
  // neue Fahrzeugart erlaubt
  migrated.prepare(`INSERT INTO vehicles (number, name, type, created_at, updated_at) VALUES ('A-1', 'Anhänger', 'anhaenger', ?, ?)`).run(now, now);
  migrated.close();
});
