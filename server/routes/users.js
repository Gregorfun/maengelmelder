import { Router } from 'express';
import { hashPassword, publicUser, requireRole } from '../auth.js';
import { HttpError, bool, id, notFound, oneOf, password, text, username } from '../http.js';
import { createUser, nowIso } from '../services.js';
import { TelegramError, callTelegram, sendTelegram } from '../telegram.js';
import { ROLES, keysOf } from '../../public/js/constants.js';

const ROLE_KEYS = keysOf(ROLES);

export default function userRoutes({ db, config }) {
  const r = Router();
  const admin = requireRole('admin');

  const userJson = (u) => ({
    ...publicUser(u), meister_flag: Boolean(u.is_meister), active: Boolean(u.active), created_at: u.created_at, email: u.email || '', telegram_chat_id: u.telegram_chat_id || '',
  });
  const email = (v) => {
    const s = text(v, 'E-Mail', { max: 200 });
    if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, 'E-Mail: ungültige Adresse.');
    return s;
  };
  const chatId = (v) => {
    const s = text(v === null ? '' : String(v ?? ''), 'Telegram-Chat', { max: 32 });
    if (s && !/^-?\d{1,20}$|^@[A-Za-z0-9_]{5,32}$/.test(s)) throw new HttpError(400, 'Telegram-Chat: bitte die Chat-ID (Zahl) eintragen.');
    return s || null;
  };
  const load = (userId) => db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  const activeAdmins = () => db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1`).get().n;

  // Mechaniker-Auswahl für Aufträge und Zeitbuchung: Mechaniker zuerst, dann Werkstatt/Admin
  r.get('/mechanics', requireRole('mechaniker'), (req, res) => {
    const rows = db.prepare(`
      SELECT id, display_name, role FROM users WHERE active = 1 AND role IN ('mechaniker','werkstatt','admin') AND username <> 'plattform'
      ORDER BY CASE role WHEN 'mechaniker' THEN 0 ELSE 1 END, display_name COLLATE NOCASE`).all();
    res.json({ mechanics: rows });
  });

  r.get('/', admin, (req, res) => {
    const rows = db.prepare('SELECT * FROM users ORDER BY active DESC, role, display_name COLLATE NOCASE').all();
    res.json({ users: rows.map(userJson) });
  });

  r.post('/', admin, async (req, res) => {
    const b = req.body ?? {};
    const userId = await createUser(db, config, {
      username: username(b.username),
      display_name: text(b.display_name, 'Name', { required: true, max: 100 }),
      role: oneOf(b.role, 'Rolle', ROLE_KEYS),
      password: password(b.password),
      must_change_password: b.must_change_password === undefined ? true : bool(b.must_change_password),
    });
    const role = db.prepare('SELECT role FROM users WHERE id = ?').pluck().get(userId);
    db.prepare('UPDATE users SET email = ?, telegram_chat_id = ?, is_meister = ? WHERE id = ?')
      .run(email(b.email), chatId(b.telegram_chat_id), role === 'werkstatt' && bool(b.is_meister) ? 1 : 0, userId);
    res.status(201).json({ user: userJson(load(userId)) });
  });

  r.patch('/:id', admin, (req, res) => {
    const userId = id(req.params.id, 'Benutzer');
    const user = load(userId);
    if (!user) throw notFound('Benutzer');
    const b = req.body ?? {};
    const display = b.display_name !== undefined ? text(b.display_name, 'Name', { required: true, max: 100 }) : user.display_name;
    const role = b.role !== undefined ? oneOf(b.role, 'Rolle', ROLE_KEYS) : user.role;
    const active = b.active !== undefined ? (bool(b.active) ? 1 : 0) : user.active;
    const mail = b.email !== undefined ? email(b.email) : user.email;
    const chat = b.telegram_chat_id !== undefined ? chatId(b.telegram_chat_id) : user.telegram_chat_id;
    // Werkstattmeister/Vertretung gibt es nur in der Rolle Werkstatt (Admins dürfen ohnehin zuordnen)
    const meister = role === 'werkstatt' && (b.is_meister !== undefined ? bool(b.is_meister) : Boolean(user.is_meister)) ? 1 : 0;

    const losesAdmin = user.role === 'admin' && user.active && (role !== 'admin' || !active);
    if (losesAdmin && userId === req.user.id) {
      throw new HttpError(400, 'Sie können sich nicht selbst die Admin-Rolle entziehen oder sich deaktivieren.');
    }
    if (losesAdmin && activeAdmins() <= 1) {
      throw new HttpError(400, 'Es muss mindestens ein aktiver Admin bestehen bleiben.');
    }
    db.transaction(() => {
      db.prepare('UPDATE users SET display_name = ?, role = ?, active = ?, email = ?, telegram_chat_id = ?, is_meister = ?, updated_at = ? WHERE id = ?')
        .run(display, role, active, mail, chat, meister, nowIso(), userId);
      if (!active || role !== user.role) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    })();
    res.json({ user: userJson(load(userId)) });
  });

  // Telegram: Chats, die dem Bot zuletzt geschrieben haben (zum Verknüpfen mit einem Benutzer)
  r.get('/telegram/chats', admin, async (req, res) => {
    if (!config.telegramBotToken) throw new HttpError(404, 'Telegram ist nicht eingerichtet (TELEGRAM_BOT_TOKEN fehlt in .env).');
    let updates;
    try {
      updates = await callTelegram(config, 'getUpdates', { limit: 100, allowed_updates: ['message', 'my_chat_member'] });
    } catch (e) {
      throw new HttpError(502, e instanceof TelegramError ? e.message : 'Telegram ist nicht erreichbar.');
    }
    const chats = new Map();
    for (const u of updates || []) {
      const chat = u.message?.chat || u.my_chat_member?.chat;
      if (!chat) continue;
      const name = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || '';
      chats.set(String(chat.id), { id: String(chat.id), name, type: chat.type, username: chat.username || '' });
    }
    const linked = new Map(db.prepare(`SELECT telegram_chat_id, display_name FROM users WHERE telegram_chat_id IS NOT NULL`).all()
      .map((x) => [x.telegram_chat_id, x.display_name]));
    res.json({ chats: [...chats.values()].map((c) => ({ ...c, linked_to: linked.get(c.id) || null })) });
  });

  r.post('/:id/telegram-test', admin, async (req, res) => {
    const user = load(id(req.params.id, 'Benutzer'));
    if (!user) throw notFound('Benutzer');
    if (!user.telegram_chat_id) throw new HttpError(400, 'Für diesen Benutzer ist kein Telegram-Chat eingetragen.');
    try {
      await sendTelegram(config, user.telegram_chat_id, `Mängelmelder: Testnachricht für ${user.display_name}. Benachrichtigungen kommen ab jetzt in diesen Chat.`);
    } catch (e) {
      throw new HttpError(502, e instanceof TelegramError ? e.message : 'Telegram ist nicht erreichbar.');
    }
    res.json({ ok: true });
  });

  r.post('/:id/password', admin, async (req, res) => {
    const userId = id(req.params.id, 'Benutzer');
    if (!load(userId)) throw notFound('Benutzer');
    const b = req.body ?? {};
    const hash = await hashPassword(password(b.password, 'Neues Passwort'), config.bcryptRounds);
    const mustChange = b.must_change_password === undefined ? true : bool(b.must_change_password);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = ?')
        .run(hash, mustChange ? 1 : 0, nowIso(), userId);
      // alle Sitzungen beenden (außer der eigenen, falls der Admin sich selbst zurücksetzt)
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, req.sessionHash);
    })();
    res.json({ ok: true });
  });

  return r;
}
