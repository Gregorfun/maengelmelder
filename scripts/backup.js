// Backup: Datenbank konsistent (SQLite-Backup-API) + Upload-Ordner + Fahrzeugdokumente → datiertes .tar.gz
// Aufruf: npm run backup [-- <Zielordner>] [-- --voll]
//   --voll: zusätzlich die Hersteller-Handbücher und Schaltpläne (data/archiv/handbuch, ca. 1 GB)
// Läuft auch bei laufendem Server. Alte Backups werden nach BACKUP_KEEP Stück gelöscht.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadEnvFile, readConfig } from '../server/config.js';
import { writeTarGz } from './lib/archive.js';

loadEnvFile();
const config = readConfig();
const args = process.argv.slice(2);
const full = args.includes('--voll');
const targetDir = path.resolve(args.find((a) => !a.startsWith('--')) || config.backupDir);

if (!fs.existsSync(config.dbFile)) {
  console.error(`Keine Datenbank gefunden: ${config.dbFile}`);
  process.exit(1);
}
fs.mkdirSync(targetDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15); // JJJJMMTT-HHMMSS (UTC)
const name = `maengelmelder-backup-${stamp}`;
const tmpDb = path.join(targetDir, `.${name}.db`);
const archive = path.join(targetDir, `${name}.tar.gz`);
const partial = `${archive}.part`;

try {
  const db = new Database(config.dbFile, { fileMustExist: true });
  await db.backup(tmpDb);
  db.close();

  const entries = [{ name: `${name}/maengelmelder.db`, file: tmpDb }];
  if (fs.existsSync(config.uploadDir)) entries.push({ name: `${name}/uploads`, file: config.uploadDir });
  // Fahrzeugdokumente (Einsatzberichte, Prüfberichte …) gehören dem Mängelmelder → immer sichern
  const docs = path.join(config.archiveDir, 'fahrzeug');
  if (fs.existsSync(docs)) entries.push({ name: `${name}/archiv/fahrzeug`, file: docs });
  const manuals = path.join(config.archiveDir, 'handbuch');
  if (full && fs.existsSync(manuals)) entries.push({ name: `${name}/archiv/handbuch`, file: manuals });
  await writeTarGz(partial, entries);
  fs.renameSync(partial, archive);
  const mb = (fs.statSync(archive).size / 1024 / 1024).toFixed(1);
  console.log(`Backup erstellt: ${archive} (${mb} MB)`);
} catch (e) {
  console.error('Backup fehlgeschlagen:', e.message);
  fs.rmSync(partial, { force: true });
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDb, { force: true });
}

// Aufräumen: nur die neuesten BACKUP_KEEP behalten (0 = nie löschen)
if (!process.exitCode && config.backupKeep > 0) {
  const old = fs.readdirSync(targetDir)
    .filter((f) => /^maengelmelder-backup-\d{8}-\d{6}\.tar\.gz$/.test(f))
    .sort()
    .reverse()
    .slice(config.backupKeep);
  for (const f of old) {
    fs.rmSync(path.join(targetDir, f));
    console.log(`Altes Backup gelöscht: ${f}`);
  }
}
