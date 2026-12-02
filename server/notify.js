// Benachrichtigungen: Eintrag im Posteingang (Briefkasten oben rechts) und – wo gewünscht – Telegram.
// Empfänger sind aktive Benutzer bestimmter Rollen und/oder einzelne Benutzer; wer die Aktion
// ausgelöst hat, bekommt keine Nachricht. Fehler beim Versand brechen nie die auslösende Anfrage ab.
import { sendTelegram } from './telegram.js';
import { rolesWith } from './permissions.js';

const KEEP_DAYS = 90;
const MAX_BODY = 2000;

/**
 * @param {object} msg  { kind, title, body?, route?, roles?: string[], meister?: true, userIds?: number[], exclude?: id|id[],
 *                        telegram?: string | false }  telegram = Text für Telegram (false/leer = nur Posteingang)
 * @returns {number} Anzahl der Empfänger
 */
export function notify(db, config, msg, { logger = console } = {}) {
  const { userIds = [] } = msg;
  // „Werkstatt“ schließt den Werkstattleiter ein
  const roles = [...new Set((msg.roles ?? []).flatMap((r) => (r === 'werkstatt' ? ['werkstatt', 'werkstattleiter'] : [r])))];
  const exclude = [].concat(msg.exclude ?? []).filter((x) => x != null).map(Number);
  const conds = [];
  const params = [];
  if (roles.length) {
    conds.push(`role IN (${roles.map(() => '?').join(',')})`);
    params.push(...roles);
  }
  // Wer Meldungen zuordnet (laut Rechte-Matrix, i. d. R. Werkstattleiter); gibt es niemanden, die ganze Werkstatt
  if (msg.meister) {
    const leads = rolesWith(db, 'zuordnen');
    const any = leads.length && db.prepare(`SELECT 1 FROM users WHERE active = 1 AND role IN (${leads.map(() => '?').join(',')})`).get(...leads);
    const target = any ? leads : ['werkstatt', 'werkstattleiter'];
    conds.push(`role IN (${target.map(() => '?').join(',')})`);
    params.push(...target);
  }
  const ids = userIds.filter((x) => x != null).map(Number).filter(Number.isInteger);
  if (ids.length) {
    conds.push(`id IN (${ids.map(() => '?').join(',')})`);
    params.push(...ids);
  }
  if (!conds.length) return 0;
  const users = db.prepare(`
    SELECT id, telegram_chat_id FROM users
    WHERE active = 1 AND username <> 'plattform' AND (${conds.join(' OR ')})`).all(...params)
    .filter((u) => !exclude.includes(u.id));
  if (!users.length) return 0;

  const now = new Date().toISOString();
  const body = String(msg.body ?? '').slice(0, MAX_BODY);
  const insert = db.prepare(`INSERT INTO messages (user_id, kind, title, body, route, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
  db.transaction(() => {
    for (const u of users) insert.run(u.id, msg.kind, msg.title.slice(0, 200), body, msg.route ?? null, now);
  })();
  pruneOld(db);

  if (msg.telegram && config.telegramBotToken) {
    const chats = new Set(users.map((u) => u.telegram_chat_id).filter(Boolean));
    for (const chat of chats) {
      sendTelegram(config, chat, msg.telegram).catch((e) => logger.error?.(`Telegram an Chat ${chat}: ${e.message}`));
    }
  }
  return users.length;
}

let lastPrune = 0;
function pruneOld(db) {
  if (Date.now() - lastPrune < 6 * 3600_000) return;
  lastPrune = Date.now();
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
  db.prepare('DELETE FROM messages WHERE created_at < ? AND read_at IS NOT NULL').run(cutoff);
}

/** Ziel-Route eines Auftrags für einen Empfänger: Mechaniker → „Meine Aufträge“, sonst Werkstatt-Board. */
export function orderRouteFor(db, userId, orderId) {
  const role = db.prepare('SELECT role FROM users WHERE id = ?').pluck().get(userId);
  return role === 'mechaniker' ? `auftraege/${orderId}` : `werkstatt/board/auftrag/${orderId}`;
}
