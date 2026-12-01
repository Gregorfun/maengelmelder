// Zwei Konten derselben Person zusammenführen.
//   npm run benutzer:zusammenfuehren -- <von-benutzer> <nach-benutzer> [--passwort-uebernehmen]
// Das Konto <von> wird deaktiviert; <nach> bekommt alle Meldungen, Aufträge, Nachrichten usw.
// Mit --passwort-uebernehmen meldet man sich danach als <nach> mit dem Passwort von <von> an.
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { mergeUsers } from '../server/merge-users.js';

loadEnvFile();
const args = process.argv.slice(2);
const [fromName, toName] = args.filter((a) => !a.startsWith('--'));
if (!fromName || !toName) {
  console.error('Aufruf: npm run benutzer:zusammenfuehren -- <von-benutzer> <nach-benutzer> [--passwort-uebernehmen]');
  process.exit(1);
}
const db = openDb(readConfig().dbFile);
const idOf = (u) => db.prepare('SELECT id FROM users WHERE username = ?').pluck().get(u) ?? (() => { throw new Error(`Benutzer „${u}“ gibt es nicht.`); })();
try {
  const r = mergeUsers(db, idOf(fromName), idOf(toName), { takePassword: args.includes('--passwort-uebernehmen') });
  console.log(`${r.from} → ${r.to} zusammengeführt. ${r.from} ist deaktiviert.`);
  for (const [k, n] of Object.entries(r.moved)) console.log(`  ${k.padEnd(28)} ${n}`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  db.close();
}
