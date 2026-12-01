// Übernahme der Werkstatt-Plattform in den Mängelmelder („Hochzeit“). Danach ist der Mängelmelder
// die Hauptplattform: Historie, Datenblätter und Dokumente werden hier gepflegt.
// Darf mehrfach laufen – holt nur Neues und überschreibt nichts, was im Mängelmelder geändert wurde.
//
//   npm run uebernahme                      neueste Sicherung aus PLATFORM_BACKUP_DIR
//   npm run uebernahme -- --frisch          vorher neue Sicherung erzeugen (sudo werkstatt-ctl backup)
//   npm run uebernahme -- --ohne-dateien    PDFs nicht kopieren (nur Datenbank)
//   npm run uebernahme -- <datei.sql.gz>
import { execFileSync } from 'node:child_process';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { takeOver } from '../server/takeover.js';

loadEnvFile();
const config = readConfig();
const args = process.argv.slice(2);
const fileArg = args.find((a) => !a.startsWith('--'));

if (args.includes('--frisch')) {
  try {
    const out = execFileSync('sudo', ['-n', '/usr/local/sbin/werkstatt-ctl', 'backup'], { encoding: 'utf8', timeout: 600_000 });
    console.log(out.trim());
  } catch (e) {
    console.error(`Neue Sicherung nicht möglich (${e.message.split('\n')[0]}). Es wird die vorhandene neueste verwendet.`);
  }
}

const db = openDb(config.dbFile);
try {
  const s = await takeOver(db, { source: fileArg || config.platformBackupDir, config, copyFiles: !args.includes('--ohne-dateien') });
  const f = s.vehicles;
  console.log(`Quelle: ${s.file}${s.first ? '  (erste Übernahme)' : '  (Nachtrag)'}`);
  console.log(`Fahrzeuge: neu ${f.created.length}, geändert ${f.updated.length}, unverändert ${f.unchanged.length}`);
  for (const v of f.created) console.log(`  + ${v.number.padEnd(8)} ${v.type.padEnd(9)} ${v.name}`);
  for (const e of f.errors) console.log(`  ! Fahrzeug Zeile ${e.line}: ${e.message}`);
  console.log(`Neu in der Fahrzeugakte: ${s.repairs} Reparaturen, ${s.datasheets} Datenblätter, ${s.documents} Dokumente, ${s.defect_lists} Mängellisten`);
  console.log(`Wissensdaten: ${s.knowledge.error_codes} Fehlercodes, ${s.knowledge.components} Bauteile, ${s.knowledge.messages} Störmeldungen, ${s.knowledge.pages} Seiten`);
  console.log(`Neu übernommen: ${s.users} Benutzer, ${s.reports} Meldungen (${s.photos} Fotos), ${s.orders} Aufträge, ${s.dispo} Dispo-Berichte, ${s.appointments} Termine`);
  if (s.files) console.log(`Dateien kopiert: ${s.files.files} (${Math.round(s.files.bytes / 1e6)} MB), schon vorhanden: ${s.files.skipped}`);
  for (const x of s.skipped) console.log(`  ! übersprungen: ${x}`);
} catch (e) {
  console.error(`Übernahme fehlgeschlagen: ${e.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
