// Fehleranalyse einer Meldung – fordert der Werkstattmeister vor der Zuordnung an.
// Teil 1 (immer, ohne KI): offene Mängel am Fahrzeug, ähnliche frühere Reparaturen, Häufung im
// selben Bereich, passende Hersteller-Fehlercodes und wer zuletzt Ähnliches repariert hat.
// Teil 2 (nur mit ANTHROPIC_API_KEY): KI-Vorschlag zu Ursachen, Prüfschritten und Teilen.
// Die Analyse wird gespeichert und geht mit dem Auftrag an den Mechaniker.
import { AREAS, labelOf } from '../public/js/constants.js';
import { buildReportCase, suggestRepair } from './ai.js';
import { codesInText, errorScope, kbModels, measuringPoint, modelsForVehicle } from './legacy.js';
import { HttpError } from './http.js';

const STOP = new Set(`aber alle auch beim beim bitte dann dass dem den der des die dies diese doch durch eine einem einen einer eines
  fahrzeug fest geht gibt haben hat hinten immer ist jetzt kann keine links mehr mit nach nicht noch nur oder oben rechts schon
  sehr seit sich sind und unten vorne war wenn werden wieder wird zum zur über unter beim heute morgen gestern`.split(/\s+/));

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)} …` : t;
};

/** Wortstämme (grob): Kleinbuchstaben, ab 4 Zeichen, ohne Füllwörter, Endungen gekürzt. */
export function keywords(text) {
  const words = String(text || '').toLowerCase().normalize('NFC').match(/[a-zäöüß0-9]{4,}/g) || [];
  return [...new Set(words.filter((w) => !STOP.has(w)).map((w) => w.replace(/(ungen|ung|en|er|es|e|n|s)$/, '')).filter((w) => w.length >= 4))];
}

const areaWords = (areas) => areas.flatMap((a) => keywords(labelOf(AREAS, a)));

/** Fakten ohne KI. */
export function analysisFacts(db, reportId) {
  const rep = db.prepare(`SELECT r.*, v.number AS v_number, v.file_key AS v_file_key, v.name AS v_name, v.type AS v_type, v.kb_model AS v_kb_model
    FROM reports r JOIN vehicles v ON v.id = r.vehicle_id WHERE r.id = ?`).get(reportId);
  if (!rep) throw new HttpError(404, 'Meldung nicht gefunden.');
  const areas = db.prepare('SELECT area FROM report_areas WHERE report_id = ?').pluck().all(reportId);
  const descKeys = keywords(rep.description);
  const keys = [...new Set([...descKeys, ...areaWords(areas)])];

  // Weitere offene Mängel am selben Fahrzeug (ggf. schon mit Auftrag und Mechaniker)
  const open = db.prepare(`
    SELECT r.id, r.number, r.readiness, r.description, r.status, o.number AS order_number, m.display_name AS mechanic,
      (SELECT group_concat(area) FROM report_areas WHERE report_id = r.id) AS areas
    FROM reports r LEFT JOIN orders o ON o.id = r.order_id LEFT JOIN users m ON m.id = o.mechanic_id
    WHERE r.vehicle_id = ? AND r.id <> ? AND r.status IN ('neu','auftrag') ORDER BY r.created_at`).all(rep.vehicle_id, reportId)
    .map((x) => ({
      number: `M-${x.number}`, readiness: x.readiness, areas: (x.areas || '').split(',').filter(Boolean),
      description: clip(x.description, 200), order: x.order_number, mechanic: x.mechanic,
    }));

  // Ähnliche frühere Reparaturen (Stichwort-Treffer in Historie)
  const history = db.prepare(`SELECT h.date, h.description, h.parts, h.order_id, m.display_name AS mechanic
    FROM legacy_repairs h LEFT JOIN orders o ON o.id = h.order_id LEFT JOIN users m ON m.id = o.mechanic_id
    WHERE h.vehicle_number = ? ORDER BY h.date DESC, h.id DESC LIMIT 400`).all(rep.v_file_key);
  // Treffer zählen nur mit mindestens einem Stichwort aus der Beschreibung; lange Prüfprotokolle
  // (Inspektionen mit hunderten Wörtern) werden abgewertet, damit gezielte Reparaturen oben stehen.
  const similar = history
    .map((h) => {
      const text = `${h.description} ${h.parts || ''}`.toLowerCase();
      const hits = keys.filter((k) => text.includes(k));
      const descHits = descKeys.filter((k) => text.includes(k)).length;
      const words = text.split(/\s+/).length;
      return { ...h, hits, descHits, score: (descHits * 2 + hits.length) / Math.max(1, Math.log2(words / 20 + 1) + 1) };
    })
    .filter((h) => h.descHits > 0)
    .sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)))
    .slice(0, 5)
    .map((h) => ({ date: h.date, description: clip(h.description, 300), parts: clip(h.parts, 150) || null, matches: h.hits.slice(0, 6), mechanic: h.mechanic || null }));

  // Häufung: Meldungen am Fahrzeug im selben Bereich in den letzten 12 Monaten
  const since = new Date(Date.now() - 365 * 86_400_000).toISOString();
  const repeats = areas.length
    ? db.prepare(`SELECT ra.area, COUNT(DISTINCT r.id) AS n FROM reports r JOIN report_areas ra ON ra.report_id = r.id
        WHERE r.vehicle_id = ? AND r.id <> ? AND r.status <> 'abgelehnt' AND r.created_at >= ?
          AND ra.area IN (${areas.map(() => '?').join(',')}) GROUP BY ra.area`).all(rep.vehicle_id, reportId, since, ...areas)
    : [];

  // Wer hat zuletzt in diesen Bereichen an diesem Fahrzeug gearbeitet (Hilfe für die Zuordnung)
  const lastMechanics = areas.length
    ? db.prepare(`SELECT m.display_name AS mechanic, MAX(o.completed_at) AS last, COUNT(DISTINCT o.id) AS orders
        FROM orders o JOIN users m ON m.id = o.mechanic_id JOIN reports r ON r.order_id = o.id JOIN report_areas ra ON ra.report_id = r.id
        WHERE o.vehicle_id = ? AND o.status = 'erledigt' AND ra.area IN (${areas.map(() => '?').join(',')})
        GROUP BY m.id ORDER BY last DESC LIMIT 3`).all(rep.vehicle_id, ...areas)
    : [];

  // Hersteller-Fehlercodes aus dem Text
  const codes = codesInText(rep.description);
  const models = modelsForVehicle({ number: rep.v_number, name: rep.v_name, type: rep.v_type, kb_model: rep.v_kb_model }, kbModels(db));
  const scope = errorScope(db, { number: rep.v_number }, models);
  const errorCodes = codes.length && models.length
    ? db.prepare(`SELECT crane_model, code, short_text, long_text FROM kb_error_codes
        WHERE code IN (${codes.map(() => '?').join(',')}) AND ${scope.sql} LIMIT 10`)
      .all(...codes, ...scope.params)
      .map((e) => {
        const p = measuringPoint(e.long_text);
        return {
          code: e.code, model: e.crane_model, short: clip(e.short_text, 200), long: clip(e.long_text, 500),
          point: p ? `${p.component}.${p.connector}${p.pin ? `:${p.pin}` : ''}${p.sheet_key ? ` · Blatt ${p.sheet_key}` : ''}` : null,
        };
      })
    : [];

  return {
    keywords: keys.slice(0, 12),
    open_reports: open,
    similar_repairs: similar,
    history_total: history.length,
    repeats: repeats.map((x) => ({ area: x.area, count: x.n })),
    last_mechanics: lastMechanics,
    error_codes: errorCodes,
    unknown_codes: codes.filter((c) => !errorCodes.some((e) => e.code === c)),
  };
}

/** Analyse erstellen (oder erneuern) und speichern. KI nur, wenn eingeschaltet. */
export async function analyzeReport(db, config, reportId, userId, { aiClient, withAi = true } = {}) {
  const facts = analysisFacts(db, reportId);
  let ai = null;
  let aiError = null;
  if (withAi && config.aiEnabled) {
    try {
      ai = await suggestRepair(config, buildReportCase(db, reportId).text, { client: aiClient });
    } catch (e) {
      aiError = e instanceof HttpError ? e.message : 'KI-Vorschlag fehlgeschlagen.';
    }
  }
  db.prepare(`INSERT INTO report_analyses (report_id, facts_json, ai_json, ai_error, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(report_id) DO UPDATE SET facts_json = excluded.facts_json, ai_json = excluded.ai_json, ai_error = excluded.ai_error,
      created_by = excluded.created_by, created_at = excluded.created_at`)
    .run(reportId, JSON.stringify(facts), ai ? JSON.stringify(ai) : null, aiError, userId, new Date().toISOString());
  return getAnalysis(db, reportId);
}

export function getAnalysis(db, reportId) {
  const row = db.prepare(`SELECT a.*, u.display_name AS created_by_name FROM report_analyses a JOIN users u ON u.id = a.created_by
    WHERE a.report_id = ?`).get(reportId);
  if (!row) return null;
  return {
    report_id: row.report_id,
    facts: JSON.parse(row.facts_json),
    ai: row.ai_json ? JSON.parse(row.ai_json) : null,
    ai_error: row.ai_error,
    created_by: row.created_by_name,
    created_at: row.created_at,
  };
}
