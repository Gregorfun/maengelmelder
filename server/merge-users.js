// Zwei Benutzerkonten derselben Person zusammenführen: Alle Verweise (Meldungen, Aufträge, Zeiten,
// Material, Verlauf, Akte, Dispo, Termine, Posteingang) wandern vom Quell- ins Zielkonto, das
// Quellkonto wird deaktiviert und abgemeldet. Optional übernimmt das Ziel das Passwort der Quelle.
import { HttpError } from './http.js';

/** Spalten, die auf users.id zeigen (Sitzungen werden gelöscht, nicht umgehängt). */
export const USER_REFS = [
  ['orders', 'mechanic_id'], ['orders', 'created_by'], ['orders', 'completed_by'],
  ['reports', 'reporter_id'], ['reports', 'decided_by'],
  ['time_entries', 'mechanic_id'], ['time_entries', 'created_by'],
  ['materials', 'created_by'], ['order_events', 'user_id'],
  ['legacy_repairs', 'created_by'], ['legacy_documents', 'created_by'],
  ['dispo_requests', 'created_by'], ['appointments', 'created_by'], ['appointments', 'decided_by'],
  ['messages', 'user_id'], ['report_analyses', 'created_by'], ['repair_findings', 'created_by'], ['order_checks', 'user_id'], ['part_links', 'user_id'], ['kb_confirmations', 'user_id'],
  ['inspections', 'created_by'], ['inspection_log', 'created_by'],
  ['inspection_imports', 'created_by'], ['inspection_imports', 'undone_by'], ['role_permissions', 'updated_by'],
  ['onboarding_jobs', 'created_by'], ['onboarding_docs', 'updated_by'],
];

const RANK = { fahrer: 1, mechaniker: 2, werkstatt: 3, werkstattleiter: 4, admin: 5 };

export function mergeUsers(db, fromId, toId, { takePassword = false } = {}) {
  if (fromId === toId) throw new HttpError(400, 'Quell- und Zielkonto sind identisch.');
  const from = db.prepare('SELECT * FROM users WHERE id = ?').get(fromId);
  const to = db.prepare('SELECT * FROM users WHERE id = ?').get(toId);
  if (!from || !to) throw new HttpError(404, 'Benutzer nicht gefunden.');
  // Alle Tabellen mit Fremdschlüssel auf users müssen hier bekannt sein – sonst lieber abbrechen
  const known = new Set([...USER_REFS.map(([t, c]) => `${t}.${c}`), 'sessions.user_id']);
  const fks = db.prepare(`SELECT m.name AS t, p."from" AS c FROM sqlite_master m, pragma_foreign_key_list(m.name) p
    WHERE m.type = 'table' AND p."table" = 'users'`).all();
  const unknown = fks.map((f) => `${f.t}.${f.c}`).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`Unbekannte Verweise auf Benutzer: ${unknown.join(', ')}`);

  const moved = {};
  const now = new Date().toISOString();
  db.transaction(() => {
    // dieselbe Stelle von beiden Konten bewertet: die Bewertung des Zielkontos bleibt
    db.prepare(`DELETE FROM kb_confirmations WHERE user_id = ? AND EXISTS (SELECT 1 FROM kb_confirmations k WHERE k.user_id = ?
      AND k.crane_model = kb_confirmations.crane_model AND k.document = kb_confirmations.document AND k.point = kb_confirmations.point)`).run(fromId, toId);
    for (const [t, c] of USER_REFS) {
      const n = db.prepare(`UPDATE ${t} SET ${c} = ? WHERE ${c} = ?`).run(toId, fromId).changes;
      if (n) moved[`${t}.${c}`] = n;
    }
    // Rolle: die höhere; Dispo bleibt Dispo, wenn beide Dispo sind
    const role = (RANK[from.role] ?? 0) > (RANK[to.role] ?? 0) ? from.role : to.role;
    db.prepare(`UPDATE users SET role = ?, email = COALESCE(NULLIF(email, ''), ?),
        telegram_chat_id = COALESCE(NULLIF(telegram_chat_id, ''), ?), active = 1, updated_at = ?
      ${takePassword ? ', password_hash = ?, must_change_password = ?' : ''} WHERE id = ?`)
      .run(role, from.email || '', from.telegram_chat_id || null, now,
        ...(takePassword ? [from.password_hash, from.must_change_password] : []), toId);
    db.prepare(`UPDATE users SET active = 0, telegram_chat_id = NULL, updated_at = ? WHERE id = ?`).run(now, fromId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(fromId);
    if (takePassword) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(toId);
  })();
  return { from: from.username, to: to.username, moved };
}
