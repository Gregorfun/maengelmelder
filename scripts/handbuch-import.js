// Hersteller-Dokument (PDF) in die Wissensdaten übernehmen: Datei ins Handbuch-Archiv, Seitentext für
// Anzeige und Volltextsuche (kb_pages). Ein vorhandenes Dokument gleichen Namens wird ersetzt.
// Aufruf: npm run handbuch:import -- <Modell> <Dokument> "<Titel>" <datei.pdf>
//   z. B. LTM1090-4.2 fehlercodeliste "LICCON Fehlercodeliste (Original)" lec_089292.pdf
//   Fahrzeugeigene Fassung: Dokumentname mit Fahrzeugnummer, z. B. fehlercodeliste-1030
// Braucht pdftotext (poppler-utils). Läuft auch bei laufendem Server.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadEnvFile, readConfig } from '../server/config.js';
import { openDb } from '../server/db.js';

const SAFE = /^[A-Za-z0-9._-]+$/;

/** Seitentexte eines PDF (pdftotext trennt Seiten mit Seitenvorschub). */
export function pdfPageTexts(file) {
  const out = execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'], { maxBuffer: 512 * 1024 * 1024 }).toString('utf8');
  const pages = out.split('\f');
  if (pages.length && !pages[pages.length - 1].trim()) pages.pop();
  return pages.map((p) => p.replace(/[ \t]+$/gm, '').trim());
}

/** Dokument ersetzen: Seiten neu schreiben, Volltextindex neu aufbauen. */
export function replaceDocument(db, model, document, title, texts) {
  db.transaction(() => {
    db.prepare('DELETE FROM kb_pages WHERE crane_model = ? AND document = ?').run(model, document);
    const ins = db.prepare('INSERT INTO kb_pages (crane_model, document, document_title, page_no, text) VALUES (?, ?, ?, ?, ?)');
    texts.forEach((t, i) => ins.run(model, document, title, i + 1, t));
  })();
  db.prepare(`INSERT INTO kb_pages_fts(kb_pages_fts) VALUES ('rebuild')`).run();
  return texts.length;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('handbuch-import.js')) {
  loadEnvFile();
  const [model, document, title, file] = process.argv.slice(2);
  if (!model || !document || !title || !file || !fs.existsSync(file) || !SAFE.test(model) || !SAFE.test(document)) {
    console.error('Aufruf: npm run handbuch:import -- <Modell> <Dokument> "<Titel>" <datei.pdf>');
    process.exit(1);
  }
  const config = readConfig();
  const texts = pdfPageTexts(file);
  const dir = path.join(config.archiveDir, 'handbuch', model);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, `${document}.pdf`));
  const db = openDb(config.dbFile);
  const n = replaceDocument(db, model, document, title, texts);
  db.close();
  console.log(`${model} ${document}: ${n} Seiten übernommen („${title}“)`);
}
