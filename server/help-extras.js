// Zusätze der Reparaturhilfe: geführte Prüfschritte je Auftrag, „stimmt / stimmt nicht“ zu Leitungswegen
// und Ersatzteilnummern aus den Katalogen der Fahrzeuge.
import { HttpError, oneOf, text } from './http.js';
import { norm } from './symptoms.js';

/* ------------------------------------------------ Prüfschritte eines Auftrags */

const RESULTS = ['ok', 'nok', 'uebersprungen'];

export function checksForOrder(db, orderId) {
  return db.prepare(`SELECT c.code, c.step, c.result, c.note, c.created_at, u.display_name AS user FROM order_checks c
    JOIN users u ON u.id = c.user_id WHERE c.order_id = ? ORDER BY c.created_at`).all(orderId);
}

export function saveCheck(db, orderId, userId, b, now) {
  const code = text(b.code, 'Code', { required: true, max: 60 });
  const step = text(b.step, 'Prüfschritt', { required: true, max: 600 });
  if (!b.result) {
    db.prepare('DELETE FROM order_checks WHERE order_id = ? AND code = ? AND step = ?').run(orderId, code, step);
    return;
  }
  const result = oneOf(b.result, 'Ergebnis', RESULTS);
  const note = text(b.note, 'Messwert', { max: 200 });
  if (db.prepare('SELECT COUNT(*) FROM order_checks WHERE order_id = ?').pluck().get(orderId) >= 300) throw new HttpError(400, 'Zu viele Prüfschritte.');
  db.prepare(`INSERT INTO order_checks (order_id, code, step, result, note, user_id, created_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(order_id, code, step) DO UPDATE SET result = excluded.result, note = excluded.note, user_id = excluded.user_id, created_at = excluded.created_at`)
    .run(orderId, code, step, result, note || null, userId, now);
}

/* ------------------------------------------------ Leitungsweg bestätigen */

/** { yes, no, mine, notes } zu einem Anschluss. */
export function votesFor(db, model, document, point, userId = null) {
  const rows = db.prepare(`SELECT v.vote, v.note, v.user_id, v.created_at, u.display_name AS user FROM kb_confirmations v JOIN users u ON u.id = v.user_id
    WHERE v.crane_model = ? AND v.document = ? AND v.point = ? ORDER BY v.created_at DESC`).all(model, document, point);
  return {
    yes: rows.filter((r) => r.vote === 'stimmt').length,
    no: rows.filter((r) => r.vote === 'falsch').length,
    mine: rows.find((r) => r.user_id === userId)?.vote ?? null,
    notes: rows.filter((r) => r.note).slice(0, 3).map((r) => ({ note: r.note, user: r.user, created_at: r.created_at })),
  };
}

export function saveVote(db, userId, b, now) {
  const model = text(b.model, 'Kranmodell', { required: true, max: 40 });
  const document = text(b.document, 'Schaltplan', { required: true, max: 80 });
  const point = text(b.point, 'Anschluss', { required: true, max: 60 });
  const m = /^([A-Z]{1,3}\d{1,4}[A-Z]?\.\w+):(\w+)$/.exec(point);
  if (!m || !db.prepare('SELECT 1 FROM kb_schematic_pins WHERE crane_model = ? AND document = ? AND tag = ? AND pin = ? LIMIT 1').get(model, document, m[1], m[2])) {
    throw new HttpError(400, 'Dieser Anschluss ist im Schaltplan nicht bekannt.');
  }
  const vote = oneOf(b.vote, 'Bewertung', ['stimmt', 'falsch']);
  const note = text(b.note, 'Hinweis', { max: 300 });
  if (vote === 'falsch' && !note) throw new HttpError(400, 'Bitte kurz schreiben, was nicht stimmt.');
  db.prepare(`INSERT INTO kb_confirmations (crane_model, document, point, vote, note, user_id, created_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(crane_model, document, point, user_id) DO UPDATE SET vote = excluded.vote, note = excluded.note, created_at = excluded.created_at`)
    .run(model, document, point, vote, note || null, userId, now);
  return votesFor(db, model, document, point, userId);
}

/* ------------------------------------------------ Ersatzteile */

const ROW_RE = /^\s*(?:\d{1,4}[A-Z]?)\s+(\d{6,12})\s+([\d.,]+)\s+(\S.*?)\s*$/;
const SKIP = new Set(['links', 'rechts', 'vorne', 'hinten', 'oben', 'unten', 'fuer', 'und', 'mit', 'der', 'die', 'das', 'von', 'zum', 'zur', 'ein', 'aus']);

/** Zeilen der Ersatzteilkataloge eines Fahrzeugs, die zu einem Suchtext passen. */
export function partSearch(db, docs, query, limit = 12) {
  const cats = docs.filter((d) => d.document.startsWith('ersatzteilkatalog'));
  const words = [...new Set(norm(query).match(/[a-z0-9]{3,}/g) || [])].filter((w) => !SKIP.has(w)).slice(0, 8);
  if (!cats.length || !words.length) return [];
  const cond = cats.map(() => '(p.crane_model = ? AND p.document = ?)').join(' OR ');
  const pages = db.prepare(`SELECT p.id, p.page_no, p.document_title AS title, p.text FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
    WHERE kb_pages_fts MATCH ? AND (${cond}) ORDER BY rank LIMIT 250`).all(words.map((w) => `"${w}"*`).join(' OR '), ...cats.flatMap((d) => [d.model, d.document]));
  const out = new Map();
  for (const p of pages) {
    for (const line of p.text.split('\n')) {
      const m = ROW_RE.exec(line);
      if (!m) continue;
      const t = norm(m[3]);
      const hits = words.filter((w) => t.includes(w) || (/^\d+$/.test(w) && m[1].startsWith(w))).length;
      if (!hits) continue;
      const old = out.get(m[1]);
      if (old && old.hits >= hits) continue;
      out.set(m[1], { article_no: m[1], name: m[3].replace(/\s{2,}/g, ' · ').slice(0, 120), page_id: p.id, page_no: p.page_no, title: p.title, hits });
    }
  }
  return [...out.values()].sort((a, b) => b.hits - a.hits || a.page_no - b.page_no).slice(0, limit);
}

/** Gemerkte Ersatzteile eines Fahrzeugs: { [BMK]: {...} }. */
export function partLinks(db, vehicleId) {
  return Object.fromEntries(db.prepare('SELECT bmk, article_no, name, page_id FROM part_links WHERE vehicle_id = ?').all(vehicleId).map((r) => [r.bmk, r]));
}

export function savePartLink(db, vehicleId, userId, b, now) {
  const bmk = text(b.bmk, 'Kennzeichen', { required: true, max: 12 });
  if (!/^[A-Z]{1,3}\d{1,5}[A-Z]?\*?$/.test(bmk)) throw new HttpError(400, 'Kennzeichen ist ungültig.');
  const article = text(b.article_no, 'Artikelnummer', { max: 30 });
  if (!article) {
    db.prepare('DELETE FROM part_links WHERE vehicle_id = ? AND bmk = ?').run(vehicleId, bmk);
    return null;
  }
  const name = text(b.name, 'Bezeichnung', { max: 120 }) || '';
  const pageId = Number.isInteger(b.page_id) && db.prepare('SELECT 1 FROM kb_pages WHERE id = ?').get(b.page_id) ? b.page_id : null;
  db.prepare(`INSERT INTO part_links (vehicle_id, bmk, article_no, name, page_id, user_id, created_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(vehicle_id, bmk) DO UPDATE SET article_no = excluded.article_no, name = excluded.name, page_id = excluded.page_id,
      user_id = excluded.user_id, created_at = excluded.created_at`)
    .run(vehicleId, bmk, article, name, pageId, userId, now);
  return { bmk, article_no: article, name, page_id: pageId };
}

/** Zusätze an die Karten hängen (Bewertung des Leitungswegs, gemerkte Ersatzteile). */
export function decorate(db, { cards = [], symptom = null }, { vehicleId, userId }) {
  const links = partLinks(db, vehicleId);
  const parts = (list) => {
    for (const p of list || []) {
      p.vehicle_id = vehicleId;
      if (links[p.bmk]) p.article = links[p.bmk];
    }
  };
  for (const c of cards) {
    if (c.trace && c.measuring_point?.pin) {
      c.trace.point = `${c.measuring_point.component}.${c.measuring_point.connector}:${c.measuring_point.pin}`;
      c.trace.votes = votesFor(db, c.model, c.trace.document, c.trace.point, userId);
    }
    parts(c.trace?.parts);
    parts(c.lsb?.components);
    parts(c.ccs?.parts);
  }
  for (const s of symptom?.signals || []) {
    s.votes = votesFor(db, s.model, s.document, s.key, userId);
    parts(s.parts);
  }
  parts(symptom?.components);
}
