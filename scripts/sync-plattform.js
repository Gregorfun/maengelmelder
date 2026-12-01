// Abgleich mit der Werkstatt-Plattform (/opt/werkstatt): liest deren Datenbanksicherung
// (pg_dump, gzip) und übernimmt Fahrzeuge, Historie, Dokumente und Wissensdaten.
//
//   npm run sync:plattform                  neueste Sicherung aus PLATFORM_BACKUP_DIR
//   npm run sync:plattform -- --frisch      vorher neue Sicherung erzeugen (sudo werkstatt-ctl backup)
//   npm run sync:plattform -- <datei.sql.gz>
import { execFileSync } from 'node:child_process';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { syncPlatform } from '../server/legacy.js';

loadEnvFile();
const config = readConfig();
const args = process.argv.slice(2);
const fileArg = args.find((a) => !a.startsWith('--'));

if (args.includes('--frisch')) {
  try {
    const out = execFileSync('sudo', ['-n', '/usr/local/sbin/werkstatt-ctl', 'backup'], { encoding: 'utf8', timeout: 300_000 });
    console.log(out.trim());
  } catch (e) {
    console.error(`Neue Sicherung nicht möglich (${e.message.split('\n')[0]}). Es wird die vorhandene neueste verwendet.`);
  }
}

const db = openDb(config.dbFile);
try {
  const r = await syncPlatform(db, { source: fileArg || config.platformBackupDir });
  const c = r.counts;
  console.log(`Quelle: ${r.file}`);
  console.log(`Fahrzeuge: ${c.vehicles} (neu ${r.fleet.created.length}, geändert ${r.fleet.updated.length}, unverändert ${r.fleet.unchanged.length})`);
  for (const v of r.fleet.created) console.log(`  + ${v.number.padEnd(8)} ${v.type.padEnd(9)} ${v.name}`);
  for (const e of r.fleet.errors) console.log(`  ! Fahrzeug Zeile ${e.line}: ${e.message}`);
  console.log(`Reparaturen ${c.repairs}, Datenblätter ${c.datasheets}, Dokumente ${c.documents}, Mängellisten ${c.defect_lists}`);
  console.log(`Fehlercodes ${c.error_codes}, Bauteile ${c.components}, Störmeldungen ${c.messages}, Handbuch-/Schaltplanseiten ${c.pages}`);
} catch (e) {
  console.error(`Abgleich fehlgeschlagen: ${e.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
