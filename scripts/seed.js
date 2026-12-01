// Demo-Daten: einige Fahrzeuge und Testbenutzer. Aufruf: npm run seed
// Läuft nie automatisch. Bereits vorhandene Einträge werden übersprungen.
import fs from 'node:fs';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createUser, ensureInitialAdmin, nowIso } from '../server/services.js';

loadEnvFile();
const config = readConfig();
fs.mkdirSync(config.dataDir, { recursive: true });
const db = openDb(config.dbFile);
await ensureInitialAdmin(db, config, console);

const vehicles = [
  ['K-03', 'Liebherr LTM 1030-2.1', 'HH-K 303', 'kran'],
  ['K-07', 'Liebherr LTM 1050-3.1', 'HH-K 707', 'kran'],
  ['K-12', 'Tadano AC 4.080-1', 'HH-K 912', 'kran'],
  ['L-04', 'MAN TGS 26.440 Kipper', 'HH-L 404', 'lkw'],
  ['L-11', 'Mercedes Arocs 3245 Tieflader', 'HH-L 811', 'lkw'],
  ['P-02', 'VW Caddy Servicewagen', 'HH-P 202', 'pkw'],
  ['P-05', 'Ford Ranger', 'HH-P 505', 'pkw'],
];

const users = [
  ['fahrer1', 'Max Fahrer', 'fahrer', 'Demo-Fahrer-1'],
  ['fahrer2', 'Lena Kranführerin', 'fahrer', 'Demo-Fahrer-2'],
  ['werkstatt1', 'Tom Mechaniker', 'werkstatt', 'Demo-Werkstatt-1'],
  ['werkstatt2', 'Sven Schrauber', 'werkstatt', 'Demo-Werkstatt-2'],
];

const now = nowIso();
const insV = db.prepare(`INSERT OR IGNORE INTO vehicles (number, name, plate, type, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)`);
let nv = 0;
for (const [n, name, plate, type] of vehicles) nv += insV.run(n, name, plate, type, now, now).changes;

let nu = 0;
for (const [username, display, role, password] of users) {
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) continue;
  await createUser(db, config, { username, display_name: display, role, password, must_change_password: false });
  nu++;
}
db.close();

console.log(`Demo-Daten: ${nv} Fahrzeug(e) und ${nu} Benutzer neu angelegt.`);
console.log('Testbenutzer (Benutzername / Passwort):');
for (const [u, , role, pw] of users) console.log(`  ${u.padEnd(12)} ${pw.padEnd(18)} (${role})`);
console.log('ACHTUNG: Nur für Tests. Im Echtbetrieb diese Konten deaktivieren oder Passwörter ändern.');
