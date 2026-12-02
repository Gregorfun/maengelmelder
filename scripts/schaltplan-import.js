// Schaltplan-Index in die Datenbank übernehmen (für die Leitungsverfolgung der Fehlercode-Hilfe).
// Aufruf: npm run schaltplan:import -- <index.json>
// Die JSON-Datei erzeugt scripts/schaltplan-index.py aus den Schaltplan-PDFs (braucht PyMuPDF,
// läuft z. B. auf einem Arbeitsplatzrechner). Pro Modell und Dokument wird der alte Stand ersetzt.
// Läuft auch bei laufendem Server.
import fs from 'node:fs';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { importSchematicIndex } from '../server/schematic.js';

loadEnvFile();
const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('Aufruf: npm run schaltplan:import -- <index.json>');
  process.exit(1);
}
const config = readConfig();
const db = openDb(config.dbFile);
const docs = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const doc of docs) {
  const { pins, tags, fuses } = importSchematicIndex(db, doc);
  console.log(`${doc.crane_model} ${doc.document}: ${doc.pages.length} Seiten, ${pins} Pins, ${tags} Kennzeichen, ${fuses} Sicherungszuordnungen`);
}
db.close();
