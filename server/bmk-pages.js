// Seite eines Bauteils in der Original-BMK-Liste des Herstellers (Dokumente „bauteilliste-…“):
// die erste Seite, auf der das Kennzeichen vorkommt – dort steht das Bauteil mit Bild und Lage.

const BMK_RE = /^[A-Z]{1,3}\d{1,4}[A-Z]?$/;
const DEFAULT_DOCS = ['bauteilliste-oberwagen', 'bauteilliste-unterwagen'];

/** BMK-Listen eines Modells für ein Fahrzeug (fahrzeugeigene Fassung statt der allgemeinen). */
export function bmkDocuments(docs, model) {
  const own = (docs || []).filter((d) => d.model === model && d.document.startsWith('bauteilliste')).map((d) => d.document);
  return own.length ? own : DEFAULT_DOCS;
}

/**
 * Sucher für BMK-Seiten eines Modells (mit Zwischenspeicher je Aufruf).
 * Ergebnis je Kennzeichen: { page_id, page_no, title } oder null.
 */
export function bmkPageFinder(db, model, documents = DEFAULT_DOCS) {
  const docs = documents.length ? documents : DEFAULT_DOCS;
  const stmt = db.prepare(`
    SELECT p.id, p.page_no, p.document_title AS title FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
    WHERE kb_pages_fts MATCH ? AND p.crane_model = ? AND p.document IN (${docs.map(() => '?').join(',')})
    ORDER BY (p.document LIKE ?) DESC, p.page_no LIMIT 1`);
  const cache = new Map();
  return (bmk, wagon = null) => {
    const tag = String(bmk || '').replace(/\*$/, '').trim();
    if (!BMK_RE.test(tag)) return null;
    const key = `${tag}|${wagon || ''}`;
    if (!cache.has(key)) {
      let row = null;
      try {
        row = stmt.get(`"${tag}"`, model, ...docs, wagon ? `%${wagon}%` : '');
      } catch {
        row = null; // ungültige Suchanfrage – dann eben ohne Seite
      }
      cache.set(key, row ? { page_id: row.id, page_no: row.page_no, title: row.title } : null);
    }
    return cache.get(key);
  };
}

/** Original-Fehlercodelisten (LEC) eines Modells für ein Fahrzeug (fahrzeugeigene Fassung bevorzugt). */
export function errorListDocuments(docs, model) {
  const own = (docs || []).filter((d) => d.model === model && d.document.startsWith('fehlercodeliste')).map((d) => d.document);
  return own.length ? own : ['fehlercodeliste'];
}

/** Seite der Original-Fehlercodeliste, auf der ein Code steht: { page_id, page_no, title } oder null. */
export function errorListPage(db, model, code, documents = ['fehlercodeliste']) {
  if (!/^[0-9A-F]{6}$/i.test(code || '')) return null;
  try {
    const row = db.prepare(`
      SELECT p.id, p.page_no, p.document_title AS title FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
      WHERE kb_pages_fts MATCH ? AND p.crane_model = ? AND p.document IN (${documents.map(() => '?').join(',')})
      ORDER BY p.page_no LIMIT 1`).get(`"${code}"`, model, ...documents);
    return row ? { page_id: row.id, page_no: row.page_no, title: row.title } : null;
  } catch {
    return null;
  }
}
