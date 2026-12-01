// Fuhrpark aus der Werkstatt-Plattform übernehmen (CSV-Export, siehe README „Fuhrpark übernehmen“).
//
//   npm run import:fuhrpark -- fuhrpark.csv --pruefen          nur prüfen, nichts speichern
//   npm run import:fuhrpark -- fuhrpark.csv                    importieren
//   Optionen:  --standard-typ kran|lkw|pkw   Kategorie, wenn sie nicht erkennbar ist
//              --fehlende-deaktivieren       Fahrzeuge, die nicht in der Liste stehen, deaktivieren
import fs from 'node:fs';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { importFleet } from '../server/fleet.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--standard-typ');

if (!file || flag('--hilfe') || flag('--help')) {
  console.log('Aufruf: npm run import:fuhrpark -- <datei.csv> [--pruefen] [--standard-typ kran|lkw|pkw] [--fehlende-deaktivieren]');
  process.exit(file ? 0 : 1);
}

loadEnvFile();
const config = readConfig();
const db = openDb(config.dbFile);

let r;
try {
  r = importFleet(db, fs.readFileSync(file, 'utf8'), {
    dryRun: flag('--pruefen'),
    defaultType: option('--standard-typ'),
    deactivateMissing: flag('--fehlende-deaktivieren'),
  });
} catch (e) {
  console.error(`Import abgebrochen: ${e.message}`);
  process.exit(1);
} finally {
  db.close();
}

const typeLabel = { kran: 'Kran', lkw: 'LKW', pkw: 'PKW' };
console.log(r.dry_run ? '\nPRÜFLAUF – es wurde nichts gespeichert.\n' : '\nImport abgeschlossen.\n');
console.log(`Zeilen in der Datei:  ${r.total}`);
console.log(`Neu angelegt:         ${r.created.length}`);
for (const c of r.created) console.log(`  + ${c.number.padEnd(10)} ${typeLabel[c.type].padEnd(5)} ${c.name}${{ erkannt: '  (Kategorie erkannt – bitte prüfen)', standard: '  (Standard-Kategorie – bitte prüfen)' }[c.source] || ''}`);
console.log(`Aktualisiert:         ${r.updated.length}${r.updated.length ? `  (${r.updated.join(', ')})` : ''}`);
console.log(`Unverändert:          ${r.unchanged.length}`);
if (r.deactivated.length) console.log(`Deaktiviert:          ${r.deactivated.length}  (${r.deactivated.join(', ')})`);
if (r.deactivation_skipped) console.log('Deaktivieren übersprungen, weil die Datei fehlerhafte Zeilen enthält.');
if (r.errors.length) {
  console.log(`\nFehlerhafte Zeilen:   ${r.errors.length} (übersprungen)`);
  for (const e of r.errors) console.log(`  Zeile ${e.line}: ${e.message}`);
  process.exitCode = 1;
}
