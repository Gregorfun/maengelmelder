import { Router } from 'express';
import {
  clearSessionCookie, createSession, hashPassword, needsRehash, publicUser, requireLogin, setSessionCookie, verifyPassword,
} from '../auth.js';
import { HttpError, password, text } from '../http.js';
import { MAX_FILES } from '../../public/js/constants.js';

export default function authRoutes({ db, config, limiter }) {
  const r = Router();

  r.post('/login', async (req, res) => {
    const body = req.body ?? {};
    const username = text(body.username, 'Benutzername', { required: true, max: 100 });
    const pw = typeof body.password === 'string' ? body.password : '';
    if (!pw) throw new HttpError(400, 'Passwort fehlt.');
    limiter.check(req.ip, username);

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    const ok = await verifyPassword(pw, user?.password_hash);
    if (!user || !ok || !user.active) {
      limiter.fail(req.ip, username);
      throw new HttpError(401, 'Benutzername oder Passwort ist falsch.');
    }
    limiter.success(req.ip, username);
    if (needsRehash(user.password_hash)) {
      // Konto aus der Werkstatt-Plattform (Argon2id): ab jetzt bcrypt wie alle anderen
      const hash = await hashPassword(pw, config.bcryptRounds);
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hash, new Date().toISOString(), user.id);
    }
    const { token, expires } = createSession(db, user.id, config.sessionDays);
    setSessionCookie(res, config, token, expires);
    res.json({ user: publicUser(user, db), config: clientConfig(config) });
  });

  r.post('/logout', (req, res) => {
    if (req.sessionHash) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionHash);
    clearSessionCookie(res, config);
    res.json({ ok: true });
  });

  // Liefert immer 200 – user ist null, wenn nicht angemeldet.
  r.get('/me', (req, res) => {
    res.json({ user: req.user, config: clientConfig(config) });
  });

  r.post('/password', requireLogin, async (req, res) => {
    const body = req.body ?? {};
    const current = typeof body.current_password === 'string' ? body.current_password : '';
    const next = password(body.new_password, 'Neues Passwort');
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!(await verifyPassword(current, row.password_hash))) {
      throw new HttpError(400, 'Das aktuelle Passwort ist falsch.');
    }
    if (current === next) throw new HttpError(400, 'Das neue Passwort muss sich vom bisherigen unterscheiden.');
    const hash = await hashPassword(next, config.bcryptRounds);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?')
        .run(hash, new Date().toISOString(), req.user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(req.user.id, req.sessionHash);
    })();
    res.json({ user: { ...req.user, must_change_password: false } });
  });

  return r;
}

function clientConfig(config) {
  return {
    max_upload_mb: config.maxUploadMb,
    max_files: MAX_FILES,
    ai_enabled: Boolean(config.aiEnabled),
    telegram_enabled: Boolean(config.telegramBotToken),
    dispo_email: config.dispoEmail,
  };
}
