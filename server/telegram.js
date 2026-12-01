// Telegram-Benachrichtigung (wie in der Werkstatt-Plattform): reiner Text über die Bot-API,
// keine zusätzliche Abhängigkeit. Aus, solange TELEGRAM_BOT_TOKEN leer ist.
// Fehler werden protokolliert und brechen nie die Anfrage ab, die die Nachricht ausgelöst hat.

const API = 'https://api.telegram.org';
const MAX_TEXT = 3500; // Telegram erlaubt 4096 Zeichen je Nachricht

export class TelegramError extends Error {}

export async function callTelegram(config, method, payload = {}, { fetchImpl = fetch } = {}) {
  if (!config.telegramBotToken) throw new TelegramError('Telegram ist nicht eingerichtet (TELEGRAM_BOT_TOKEN fehlt).');
  let res;
  try {
    res = await fetchImpl(`${API}/bot${config.telegramBotToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    // Die URL enthält das Token – nie die Fehlermeldung mit URL weitergeben
    throw new TelegramError(`Telegram ist nicht erreichbar (${e.name}).`);
  }
  let body = null;
  try {
    body = await res.json();
  } catch { /* leer */ }
  if (!res.ok || !body?.ok) throw new TelegramError(`Telegram hat die Nachricht abgelehnt (HTTP ${res.status}${body?.description ? `: ${body.description}` : ''}).`);
  return body.result;
}

export function sendTelegram(config, chatId, text, opts) {
  const msg = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT).trimEnd()} …` : text;
  return callTelegram(config, 'sendMessage', { chat_id: chatId, text: msg, disable_web_page_preview: true }, opts);
}

/**
 * Schickt eine Nachricht an alle aktiven Benutzer der genannten Rollen mit verknüpftem Chat.
 * Läuft im Hintergrund; gibt die Anzahl der Empfänger zurück.
 */
export function notifyRoles(db, config, roles, text, { logger = console, excludeUserId = null } = {}) {
  if (!config.telegramBotToken) return 0;
  const chats = db.prepare(`
    SELECT DISTINCT telegram_chat_id FROM users
    WHERE active = 1 AND telegram_chat_id IS NOT NULL AND telegram_chat_id <> ''
      AND role IN (${roles.map(() => '?').join(',')}) AND id IS NOT ?`).pluck().all(...roles, excludeUserId);
  for (const chat of chats) {
    sendTelegram(config, chat, text).catch((e) => logger.error?.(`Telegram an Chat ${chat}: ${e.message}`));
  }
  return chats.length;
}

/** Link in die App (Hash-Route). */
export const appLink = (config, route) => `${config.baseUrl}/#/${route}`;
