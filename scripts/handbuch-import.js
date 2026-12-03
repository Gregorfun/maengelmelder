// Hersteller-Dokument (PDF) in die Wissensdaten übernehmen: Datei ins Handbuch-Archiv, Seitentext für
// Anzeige und Volltextsuche (kb_pages). Ein vorhandenes Dokument gleichen Namens wird ersetzt.
// Aufruf: npm run handbuch:import -- <Modell> <Dokument> "<Titel>" <datei.pdf> [--seiten <index.json>]
//   z. B. LTM1090-4.2 fehlercodeliste "LICCON Fehlercodeliste (Original)" lec_089292.pdf
//   Schaltplan: --blaetter <index.json> ergänzt die Blattkennungen aus scripts/schaltplan-index.py
//   Fahrzeugeigene Fassung: Dokumentname mit Fahrzeugnummer, z. B. fehlercodeliste-1030
// Seitentext kommt aus pdftotext; bei Scans statt dessen aus der Texterkennung (--seiten: Ausgabe von
// scripts/scan-index.py, dort stehen auch die Blattkennungen „U-21“ für den Reiter „Schaltplan“).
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

/** Dokument ersetzen: Seiten neu schreiben, Volltextindex neu aufbauen. pages: Texte oder { text, sheet_key }. */
export function replaceDocument(db, model, document, title, pages) {
  db.transaction(() => {
    db.prepare('DELETE FROM kb_pages WHERE crane_model = ? AND document = ?').run(model, document);
    const ins = db.prepare('INSERT INTO kb_pages (crane_model, document, document_title, page_no, text, sheet_key) VALUES (?, ?, ?, ?, ?, ?)');
    pages.forEach((p, i) => ins.run(model, document, title, i + 1, typeof p === 'string' ? p : p.text || '', typeof p === 'string' ? null : p.sheet_key ?? null));
  })();
  db.prepare(`INSERT INTO kb_pages_fts(kb_pages_fts) VALUES ('rebuild')`).run();
  return pages.length;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('handbuch-import.js')) {
  loadEnvFile();
  const args = process.argv.slice(2);
  const at = args.indexOf('--seiten');
  const pagesFile = at >= 0 ? args.splice(at, 2)[1] : null;
  // --blaetter: Blattkennungen („U-110“) aus der Ausgabe von scripts/schaltplan-index.py
  const bl = args.indexOf('--blaetter');
  const keysFile = bl >= 0 ? args.splice(bl, 2)[1] : null;
  const [model, document, title, file] = args;
  if (!model || !document || !title || !file || !fs.existsSync(file) || !SAFE.test(model) || !SAFE.test(document)) {
    console.error('Aufruf: npm run handbuch:import -- <Modell> <Dokument> "<Titel>" <datei.pdf>');
    process.exit(1);
  }
  const config = readConfig();
  let texts = pdfPageTexts(file);
  if (pagesFile) {
    const doc = JSON.parse(fs.readFileSync(pagesFile, 'utf8')).find((d) => d.crane_model === model && d.document === document);
    if (!doc) {
      console.error(`${pagesFile} enthält ${model} ${document} nicht.`);
      process.exit(1);
    }
    if (doc.pages.length !== texts.length) console.warn(`Achtung: PDF hat ${texts.length} Seiten, Index ${doc.pages.length}.`);
    texts = doc.pages.map((p) => ({ text: p.text, sheet_key: p.sheet_key }));
  }
  if (keysFile) {
    const keys = JSON.parse(fs.readFileSync(keysFile, 'utf8')).find((d) => d.crane_model === model && d.document === document)?.sheet_keys;
    if (!keys) {
      console.error(`${keysFile} enthält ${model} ${document} nicht.`);
      process.exit(1);
    }
    texts = texts.map((text, i) => ({ text, sheet_key: keys[i + 1] ?? null }));
  }
  const dir = path.join(config.archiveDir, 'handbuch', model);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, `${document}.pdf`));
  const db = openDb(config.dbFile);
  const n = replaceDocument(db, model, document, title, texts);
  db.close();
  console.log(`${model} ${document}: ${n} Seiten übernommen („${title}“)`);
}
