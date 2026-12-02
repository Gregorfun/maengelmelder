import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Lädt <Projekt>/.env, falls vorhanden. Bereits gesetzte Umgebungsvariablen haben Vorrang. */
export function loadEnvFile() {
  const file = path.join(ROOT, '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

function int(name, value, def, min, max) {
  if (value === undefined || value === '') return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Konfiguration: ${name} muss eine ganze Zahl zwischen ${min} und ${max} sein (ist: "${value}").`);
  }
  return n;
}

function bool(value) {
  return /^(1|true|yes|ja|on)$/i.test(String(value).trim());
}

function trustProxy(value) {
  if (value === undefined || value === '') return 'loopback, linklocal, uniquelocal';
  if (/^(false|0|no|nein|off)$/i.test(value)) return false;
  if (/^(true|yes|ja|on)$/i.test(value)) return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

export function readConfig(env = process.env) {
  const port = int('PORT', env.PORT, 3000, 1, 65535);
  const baseUrl = (env.BASE_URL || `http://localhost:${port}`).trim().replace(/\/+$/, '');
  try {
    const u = new URL(baseUrl);
    if (!/^https?:$/.test(u.protocol)) throw new Error();
  } catch {
    throw new Error(`Konfiguration: BASE_URL ist keine gültige http(s)-URL ("${baseUrl}").`);
  }
  const dataDir = path.resolve(ROOT, env.DATA_DIR || 'data');
  return {
    port,
    host: env.HOST || '0.0.0.0',
    baseUrl,
    baseUrlSet: Boolean(env.BASE_URL),
    dataDir,
    dbFile: path.join(dataDir, 'maengelmelder.db'),
    uploadDir: path.join(dataDir, 'uploads'),
    adminPassword: env.ADMIN_PASSWORD || '',
    cookieSecure: env.COOKIE_SECURE !== undefined && env.COOKIE_SECURE !== ''
      ? bool(env.COOKIE_SECURE)
      : baseUrl.startsWith('https://'),
    maxUploadMb: int('MAX_UPLOAD_MB', env.MAX_UPLOAD_MB, 50, 1, 4000),
    sessionDays: int('SESSION_DAYS', env.SESSION_DAYS, 90, 1, 3650),
    trustProxy: trustProxy(env.TRUST_PROXY),
    bcryptRounds: int('BCRYPT_ROUNDS', env.BCRYPT_ROUNDS, 12, 4, 15),
    backupDir: path.resolve(ROOT, env.BACKUP_DIR || path.join(dataDir, 'backups')),
    backupKeep: int('BACKUP_KEEP', env.BACKUP_KEEP, 14, 0, 10000),
    // Werkstatt-Plattform: Ordner mit deren Datenbanksicherungen und Spiegel der hochgeladenen Dateien
    platformBackupDir: env.PLATFORM_BACKUP_DIR ?? '/var/backups/werkstatt',
    platformUploadDir: env.PLATFORM_UPLOAD_DIR ?? '/var/backups/werkstatt/uploads/uploads',
    pdfRenderer: env.PDF_RENDERER ?? 'pdftoppm',
    // Eigene Ablage für Handbücher, Schaltpläne und Fahrzeugdokumente (nach der Übernahme)
    archiveDir: path.resolve(ROOT, env.ARCHIVE_DIR || path.join(dataDir, 'archiv')),
    // Python mit PyMuPDF für die Aufbereitung neuer Unterlagen (scripts/werkzeuge-einrichten.sh legt .venv an)
    pythonBin: env.PYTHON_BIN || (fs.existsSync(path.join(ROOT, '.venv', 'bin', 'python')) ? path.join(ROOT, '.venv', 'bin', 'python') : 'python3'),
    // Telegram-Benachrichtigung (leer = aus)
    telegramBotToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
    // Voreingestellter Empfänger für den Mängelbericht an die Dispo (mailto-Link)
    dispoEmail: (env.DISPO_EMAIL || '').trim(),
    // KI-Reparaturvorschlag: an, sobald ein API-Schlüssel gesetzt ist (AI_ENABLED=false schaltet ab)
    anthropicApiKey: (env.ANTHROPIC_API_KEY || '').trim(),
    aiEnabled: Boolean((env.ANTHROPIC_API_KEY || '').trim()) && !/^(0|false|no|nein|off)$/i.test(env.AI_ENABLED || ''),
    aiModel: (env.AI_MODEL || 'claude-opus-5-5').trim(),
  };
}
