// Grove-Daten übernehmen. Aufruf:
//   npm run grove:import -- [--bauteile <grove.json>] [--berichte <berichte.json>]
// --bauteile: Ausgabe von scripts/grove-index.py (Bauteile; Pins und Kennzeichen getrennt mit schaltplan:import)
//             und Sicherungstabellen aus der Betriebsanleitung, die schon in der Datenbank steht
// --berichte: Ausgabe von scripts/grove-berichte.py (ersetzt die Fälle komplett)
import fs from 'node:fs';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { importGroveComponents, importGroveFuses, importServiceCases } from '../server/grove.js';

loadEnvFile();
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
if (!opt('--bauteile') && !opt('--berichte')) {
  console.error('Aufruf: npm run grove:import -- [--bauteile <grove.json>] [--berichte <berichte.json>]');
  process.exit(1);
}
const db = openDb(readConfig().dbFile);
if (opt('--bauteile')) {
  for (const [model, n] of Object.entries(importGroveComponents(db, read(opt('--bauteile'))))) console.log(`${model}: ${n} Bauteile`);
  for (const model of db.prepare(`SELECT DISTINCT crane_model FROM kb_pages WHERE crane_model LIKE 'GMK%'`).pluck().all()) {
    console.log(`${model}: ${importGroveFuses(db, model)} Sicherungen aus der Betriebsanleitung`);
  }
}
if (opt('--berichte')) console.log(`${importServiceCases(db, read(opt('--berichte')))} Fälle aus Einsatzberichten`);
db.close();
