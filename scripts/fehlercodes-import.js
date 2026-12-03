// Aufbereitete Fehlercode-Liste übernehmen (JSON aus z. B. scripts/slc-fehlerliste.py):
//   npm run fehlercodes:import -- <liste.json>
// Format: [{ crane_model, source, codes: [{ code, short_text, long_text }] }]. Einträge derselben Quelle werden ersetzt.
import fs from 'node:fs';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { importErrorCodes } from '../server/kb-import.js';
import { importCodeList } from '../server/manual-codes.js';

loadEnvFile();
const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('Aufruf: npm run fehlercodes:import -- <liste.json>');
  process.exit(1);
}
const db = openDb(readConfig().dbFile);
for (const list of JSON.parse(fs.readFileSync(file, 'utf8'))) {
  // Herstellerliste (scripts/fehlercodeliste-index.py), auch fahrzeugeigen („fehlercodeliste-1053“)
  const n = /^fehlercodeliste(-|$)/.test(list.source) ? importErrorCodes(db, list.crane_model, list.source, list.codes) : importCodeList(db, list);
  console.log(`${list.crane_model} (${list.source}): ${n} Fehlercodes`);
}
db.close();
