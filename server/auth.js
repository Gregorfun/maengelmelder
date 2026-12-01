import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { argon2Verify } from 'hash-wasm';
import { HttpError } from './http.js';

export const SESSION_COOKIE = 'mm_session';
// Rangfolge Fahrer < Mechaniker < Werkstatt < Admin. Die Dispo steht außerhalb: Sie sieht nur
// Dispo-Berichte und Kalender (requireAnyRole), aber keine Fahrer- oder Werkstattseiten.
// Mechaniker melden wie Fahrer, sehen die Fahrzeugakte und bearbeiten nur ihre eigenen Aufträge.
// Werkstattmeister (users.is_meister, Rolle Werkstatt) und Admins ordnen Meldungen zu.
const LEVEL = { fahrer: 1, mechaniker: 2, werkstatt: 3, admin: 4 };
const DAY_MS = 24 * 60 * 60 * 1000;

// Vergleichs-Hash für unbekannte Benutzernamen (gleiche Antwortzeit wie bei echtem Konto)
const DUMMY_HASH = bcrypt.hashSync('kein-echtes-passwort', 10);

export const hashPassword = (pw, rounds) => bcrypt.hash(pw, rounds);
/**
 * Prüft ein Passwort. Neben bcrypt werden Argon2id-Hashes verstanden: Konten aus der
 * Werkstatt-Plattform behalten so ihr Passwort (beim ersten Login wird auf bcrypt umgestellt).
 */
export async function verifyPassword(pw, hash) {
  if (typeof hash === 'string' && hash.startsWith('$argon2')) {
    try {
      return await argon2Verify({ password: pw, hash });
    } catch {
      return false;
    }
  }
  return bcrypt.compare(pw, hash || DUMMY_HASH);
}

export const needsRehash = (hash) => typeof hash === 'string' && !hash.startsWith('$2');

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function hasRole(user, role) {
  return Boolean(user) && (LEVEL[user.role] ?? 0) >= LEVEL[role];
}

/** Werkstattmeister bzw. Vertretung – oder Admin: darf Meldungen zuordnen. */
export function isMeister(user) {
  return Boolean(user) && (user.role === 'admin' || (user.role === 'werkstatt' && Boolean(user.is_meister)));
}

export function requireMeister(req, res, next) {
  if (!req.user) throw new HttpError(401, 'Bitte melden Sie sich an.', 'UNAUTHENTICATED');
  if (req.user.must_change_password) throw new HttpError(403, 'Bitte legen Sie zuerst ein neues Passwort fest.', 'PASSWORD_CHANGE_REQUIRED');
  if (!isMeister(req.user)) throw new HttpError(403, 'Meldungen zuordnen darf nur der Werkstattmeister bzw. seine Vertretung.', 'FORBIDDEN');
  next();
}

export function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    role: u.role,
    is_meister: isMeister(u),
    must_change_password: Boolean(u.must_change_password),
  };
}

/** Rolle gehört zu den genannten – Admins dürfen immer. */
export function hasAnyRole(user, roles) {
  return Boolean(user) && (user.role === 'admin' || roles.includes(user.role));
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (key in out) continue;
    const val = part.slice(i + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function createSession(db, userId, days) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + days * DAY_MS);
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
  ).run(sha256(token), userId, now.toISOString(), expires.toISOString(), now.toISOString());
  return { token, expires };
}

function cookieOptions(config) {
  return { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' };
}

export function setSessionCookie(res, config, token, expires) {
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(config), expires });
}

export function clearSessionCookie(res, config) {
  res.clearCookie(SESSION_COOKIE, cookieOptions(config));
}

/** Liest das Session-Cookie und setzt req.user. Verlängert die Sitzung höchstens einmal pro Tag. */
export function sessionMiddleware(db, config) {
  const find = db.prepare(`
    SELECT s.token_hash, s.expires_at, s.last_seen_at,
           u.id, u.username, u.display_name, u.role, u.active, u.must_change_password, u.is_meister
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?`);
  const del = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const touch = db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?');

  return (req, res, next) => {
    req.user = null;
    req.sessionHash = null;
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return next();
    const hash = sha256(token);
    const row = find.get(hash);
    if (!row) {
      clearSessionCookie(res, config);
      return next();
    }
    const now = new Date();
    if (!row.active || new Date(row.expires_at) <= now) {
      del.run(hash);
      clearSessionCookie(res, config);
      return next();
    }
    if (now - new Date(row.last_seen_at) > DAY_MS) {
      const expires = new Date(now.getTime() + config.sessionDays * DAY_MS);
      touch.run(expires.toISOString(), now.toISOString(), hash);
      setSessionCookie(res, config, token, expires);
    }
    req.user = publicUser(row);
    req.sessionHash = hash;
    next();
  };
}

/** Prüft Anmeldung und Mindestrolle (Fahrer < Werkstatt < Admin). */
export function requireRole(role = 'fahrer') {
  return (req, res, next) => {
    if (!req.user) throw new HttpError(401, 'Bitte melden Sie sich an.', 'UNAUTHENTICATED');
    if (req.user.must_change_password) {
      throw new HttpError(403, 'Bitte legen Sie zuerst ein neues Passwort fest.', 'PASSWORD_CHANGE_REQUIRED');
    }
    if (!hasRole(req.user, role)) {
      throw new HttpError(403, 'Für diese Aktion fehlt Ihnen die Berechtigung.', 'FORBIDDEN');
    }
    next();
  };
}

/** Anmeldung + eine der genannten Rollen (Admin immer erlaubt), z. B. requireAnyRole('dispo', 'werkstatt'). */
export function requireAnyRole(...roles) {
  return (req, res, next) => {
    if (!req.user) throw new HttpError(401, 'Bitte melden Sie sich an.', 'UNAUTHENTICATED');
    if (req.user.must_change_password) {
      throw new HttpError(403, 'Bitte legen Sie zuerst ein neues Passwort fest.', 'PASSWORD_CHANGE_REQUIRED');
    }
    if (!hasAnyRole(req.user, roles)) {
      throw new HttpError(403, 'Für diese Aktion fehlt Ihnen die Berechtigung.', 'FORBIDDEN');
    }
    next();
  };
}

export function requireLogin(req, res, next) {
  if (!req.user) throw new HttpError(401, 'Bitte melden Sie sich an.', 'UNAUTHENTICATED');
  next();
}

export function purgeExpiredSessions(db) {
  return db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString()).changes;
}
