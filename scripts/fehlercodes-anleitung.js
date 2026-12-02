// Fehlercodes der Kransteuerung aus den Bedienungsanleitungen übernehmen (Demag/Tadano AC: „E502 …“).
// Aufruf: npm run fehlercodes:anleitung [-- <Modell> …]   (ohne Modell: alle Modelle mit einer solchen Tabelle)
// Ersetzt nur die aus der Anleitung stammenden Einträge; Herstellerlisten (Liebherr LEC) bleiben unberührt.
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { importManualCodes } from '../server/manual-codes.js';

loadEnvFile();
const db = openDb(readConfig().dbFile);
const wanted = process.argv.slice(2);
const models = wanted.length ? wanted : db.prepare(`SELECT DISTINCT crane_model FROM kb_pages
  WHERE document = 'bedienungsanleitung' AND text LIKE '%Fehlercode%Fehlerbeschreibung%'`).pluck().all();
for (const m of models) console.log(`${m}: ${importManualCodes(db, m)} Fehlercodes aus der Bedienungsanleitung`);
db.close();
