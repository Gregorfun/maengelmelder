import fs from 'node:fs';
import { loadEnvFile, readConfig } from './config.js';
import { openDb } from './db.js';
import { createApp, VERSION } from './app.js';
import { purgeExpiredSessions } from './auth.js';
import { ensureInitialAdmin } from './services.js';
import { checkInspectionReminders } from './inspections.js';
import { remindOpenJobs } from './onboarding.js';

loadEnvFile();
const config = readConfig();

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

const db = openDb(config.dbFile);
await ensureInitialAdmin(db, config, console);
purgeExpiredSessions(db);
setInterval(() => purgeExpiredSessions(db), 6 * 3600 * 1000).unref();

// Prüffristen: stündlich prüfen, ob eine Frist bald fällig oder überfällig wurde (je Stufe nur eine Nachricht)
function inspectionReminders() {
  try {
    const r = checkInspectionReminders(db, config);
    if (r.overdue || r.soon) console.log(`Prüffristen: ${r.overdue} überfällig, ${r.soon} bald fällig – ${r.sent} Nachricht(en).`);
  } catch (e) {
    console.error(`Prüffristen-Erinnerung: ${e.message}`);
  }
}
setTimeout(inspectionReminders, 30_000).unref();
setInterval(inspectionReminders, 3600 * 1000).unref();

// Neue Fahrzeuge: täglich an fehlende Unterlagen erinnern
function onboardingReminders() {
  try {
    const n = remindOpenJobs(db, config);
    if (n) console.log(`Einlesen: ${n} Erinnerung(en) an fehlende Unterlagen.`);
  } catch (e) {
    console.error(`Einlesen-Erinnerung: ${e.message}`);
  }
}
setTimeout(onboardingReminders, 60_000).unref();
setInterval(onboardingReminders, 3600 * 1000).unref();

const app = createApp({ config, db });
const server = app.listen(config.port, config.host, () => {
  console.log(`Mängelmelder ${VERSION} läuft auf Port ${config.port} – Adresse: ${config.baseUrl}`);
  console.log(`Datenordner: ${config.dataDir}`);
  if (!config.baseUrl.startsWith('https://')) {
    console.log('Hinweis: Ohne HTTPS funktionieren PWA-Installation und Kamera/Standort auf dem Handy nicht (siehe README).');
  }
  if (!config.baseUrlSet) console.log('Hinweis: BASE_URL ist nicht gesetzt – QR-Codes zeigen auf localhost.');
});
// Große Video-Uploads über Mobilfunk dürfen dauern
server.requestTimeout = 60 * 60 * 1000;

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} empfangen – fahre herunter …`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => {
    db.close();
    process.exit(0);
  }, 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
