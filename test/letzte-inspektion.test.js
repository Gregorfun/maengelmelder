// Letzte Inspektion: jüngster Eintrag der Reparaturhistorie, der eine Inspektion, einen Service oder eine Wartung nennt.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { openDb } from '../server/db.js';
import { isInspectionText, lastInspection } from '../server/last-inspection.js';

let dir; let db;
before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-insp-'));
  db = openDb(path.join(dir, 'test.db'));
  const add = db.prepare('INSERT INTO legacy_repairs (vehicle_number, date, description, mileage_km, operating_hours) VALUES (?, ?, ?, ?, ?)');
  add.run('337', '2019-03-19', 'Inspektion: Motoröl und Filter gewechselt', 184973, null);
  add.run('337', '2025-08-28', '231 954 Km 9113 Bh Inspektion - Motoröl & Filter gew.', 231954, 9113);
  add.run('337', '2026-07-06', 'Radlager V.L erneuert. (Bei der nächsten Inspektion Bremsbeläge prüfen)', 240000, null);
  add.run('258', '2026-03-16', '9595Km - Öl Service durch die Fa. MAN durchgeführt', 9595, null);
  add.run('044', '2020-06-12', 'Hubseil erneuert, Seilrolle wartungsfrei', null, 253);
});
after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Texterkennung', () => {
  assert.equal(isInspectionText('1000-h-Inspektion nach Herstellervorgabe'), true);
  assert.equal(isInspectionText('Motorservice: Luftfilter'), true);
  assert.equal(isInspectionText('erste Wartung durch die Fa. Liebherr'), true);
  assert.equal(isInspectionText('Bei der nächsten Inspektion Bremsbeläge erneuern'), false);
  assert.equal(isInspectionText('Lager wartungsfrei'), false);
  assert.equal(isInspectionText('Kundenservicemobil gerufen'), false);
  // Abkürzung und Stundenintervalle
  assert.equal(isInspectionText('Insp. PKW ID.:754 | KM:224877'), true);
  assert.equal(isInspectionText('1000std. insp. und rep. in NL Duisburg'), true);
  assert.equal(isInspectionText('111573Km. 6031Bh. 500 h Unterwagen | Erneuert'), true);
  assert.equal(isInspectionText('7722h 1000 h Oberwagen | Erneuert'), true);
  assert.equal(isInspectionText('21.-22.08.2015 500h -Motoröl und Filter gewechselt'), true);
  assert.equal(isInspectionText('45711 Km 5565 h -Motoröl & Filter gewechselt'), false);
  assert.equal(isInspectionText('75 574 Km U.W. 9 500 h -Reifen gew.'), false);
  assert.equal(isInspectionText('UW 16000h -3fachpumpe erneuert'), false);
  assert.equal(isInspectionText('Nächste 500h Insp. 7700h'), false);
  assert.equal(isInspectionText('Ventile inspiziert'), false);
});

test('jüngste Inspektion mit Datum, Kilometern und Betriebsstunden', () => {
  const li = lastInspection(db, '337');
  assert.equal(li.date, '2025-08-28');
  assert.equal(li.mileage_km, 231954);
  assert.equal(li.operating_hours, 9113);
});

test('Service zählt, fehlende Werte bleiben leer, ohne Treffer null', () => {
  const li = lastInspection(db, '258');
  assert.equal(li.date, '2026-03-16');
  assert.equal(li.operating_hours, null);
  assert.equal(lastInspection(db, '044'), null);
  assert.equal(lastInspection(db, '999'), null);
});
