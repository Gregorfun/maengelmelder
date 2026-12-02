// Eingelesene Hersteller-Unterlagen in die Wissensdaten schreiben: Seiten (Volltext, Blattkennung),
// Fehlercodes und Bauteile. Herkunft je Eintrag in „source“ (= Dokumentname), damit ein erneutes
// Einlesen genau diese Einträge ersetzt und übernommene Daten der Plattform unberührt bleiben.
import fs from 'node:fs';
import path from 'node:path';

let generation = 0;
/** Zähler, der sich bei jedem Einlesen erhöht – für Zwischenspeicher (z. B. Modellliste der Fahrzeugakte). */
export const kbGeneration = () => generation;

/**
 * Seiten eines Dokuments ersetzen. pages: [{ text, sheet_key }] in Seitenreihenfolge.
 * Der Volltextindex wird nur für dieses Dokument nachgeführt (kein Neuaufbau des ganzen Index).
 */
export function replacePages(db, model, document, title, pages) {
  db.transaction(() => {
    const old = db.prepare('SELECT id, text FROM kb_pages WHERE crane_model = ? AND document = ?').all(model, document);
    const ftsDelete = db.prepare(`INSERT INTO kb_pages_fts (kb_pages_fts, rowid, text) VALUES ('delete', ?, ?)`);
    for (const o of old) ftsDelete.run(o.id, o.text);
    db.prepare('DELETE FROM kb_pages WHERE crane_model = ? AND document = ?').run(model, document);
    const ins = db.prepare('INSERT INTO kb_pages (crane_model, document, document_title, page_no, text, sheet_key) VALUES (?, ?, ?, ?, ?, ?)');
    const fts = db.prepare('INSERT INTO kb_pages_fts (rowid, text) VALUES (?, ?)');
    pages.forEach((p, i) => {
      const text = p.text || '';
      const rowId = ins.run(model, document, title, i + 1, text, p.sheet_key ?? null).lastInsertRowid;
      fts.run(rowId, text);
    });
  })();
  generation++;
  return pages.length;
}

/**
 * Fehlercodes einer Liste übernehmen. Einträge derselben Herkunft werden ersetzt.
 * onlyNew: fahrzeugeigene Fassung – nur Codes ergänzen, die das Modell noch nicht kennt.
 */
export function importErrorCodes(db, model, source, codes, { onlyNew = false } = {}) {
  let n = 0;
  db.transaction(() => {
    db.prepare('DELETE FROM kb_error_codes WHERE crane_model = ? AND source = ?').run(model, source);
    const known = onlyNew ? new Set(db.prepare('SELECT code FROM kb_error_codes WHERE crane_model = ?').pluck().all(model)) : new Set();
    const ins = db.prepare(`INSERT INTO kb_error_codes (crane_model, code, short_text, long_text, connector, sheet, lsb_address, lsb_key, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const c of codes) {
      if (known.has(c.code)) continue;
      known.add(c.code);
      ins.run(model, c.code, c.short_text ?? null, c.long_text ?? null, c.connector ?? null, c.sheet ?? null,
        c.lsb_address ?? null, c.lsb_key ?? null, source);
      n++;
    }
  })();
  generation++;
  return n;
}

/** Bauteile einer BMK-Liste übernehmen (wie Fehlercodes: Herkunft ersetzen, onlyNew für fahrzeugeigene Fassung). */
export function importComponents(db, model, source, wagon, components, { onlyNew = false } = {}) {
  let n = 0;
  db.transaction(() => {
    db.prepare('DELETE FROM kb_components WHERE crane_model = ? AND source = ?').run(model, source);
    const known = onlyNew
      ? new Set(db.prepare('SELECT bmk FROM kb_components WHERE crane_model = ? AND wagon = ?').pluck().all(model, wagon))
      : new Set();
    const ins = db.prepare(`INSERT INTO kb_components (crane_model, wagon, bmk, area, group_name, title, description, lsb_address, lsb_key, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`);
    for (const c of components) {
      if (known.has(c.bmk)) continue;
      known.add(c.bmk);
      ins.run(model, wagon, c.bmk, c.area ?? null, c.group_name ?? null, c.title ?? null, c.description ?? null, c.lsb_address ?? null, source);
      n++;
    }
  })();
  generation++;
  return n;
}

/** Zwischengespeicherte Seitenbilder eines Dokuments verwerfen (nach dem Ersetzen der PDF). */
export function clearPageCache(config, model, document) {
  fs.rmSync(path.join(config.dataDir, 'cache', 'seiten', model, document), { recursive: true, force: true });
}
