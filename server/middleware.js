import multer from 'multer';
import { HttpError } from './http.js';

/** Sicherheits-Header für alle Antworten. */
export function securityHeaders(config) {
  const csp = [
    "default-src 'self'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "style-src 'self'",
    "script-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return (req, res, next) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=(), payment=()');
    if (config.cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    next();
  };
}

/**
 * CSRF-Schutz: Schreibende Anfragen müssen JSON oder Multipart sein und
 * von derselben Herkunft (Origin-Header bzw. Sec-Fetch-Site) kommen.
 */
export function sameOriginOnly(config) {
  const baseHost = new URL(config.baseUrl).host;
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();

    const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'];
    const type = String(req.headers['content-type'] || '').toLowerCase();
    if (hasBody && !type.startsWith('application/json') && !type.startsWith('multipart/form-data')) {
      throw new HttpError(415, 'Nur JSON- oder Multipart-Anfragen werden angenommen.');
    }

    const origin = req.headers.origin;
    if (origin) {
      let host = null;
      try {
        host = new URL(origin).host;
      } catch {
        /* „null“ oder ungültig */
      }
      if (host && (host === req.headers.host || host === baseHost)) return next();
      throw new HttpError(403, 'Anfrage von fremder Herkunft abgelehnt.', 'CSRF');
    }
    if (req.headers['sec-fetch-site'] === 'same-origin') return next();
    throw new HttpError(403, 'Anfrage ohne Herkunftsangabe abgelehnt.', 'CSRF');
  };
}

/**
 * Einfacher In-Memory-Schutz gegen Brute-Force am Login:
 * max. `perUser` Fehlversuche je Benutzername und `perIp` je IP im Zeitfenster.
 */
export function createLoginLimiter({ windowMs = 15 * 60 * 1000, perIp = 20, perUser = 10 } = {}) {
  const hits = new Map();

  function entry(key, now) {
    let e = hits.get(key);
    if (!e || e.reset <= now) {
      e = { count: 0, reset: now + windowMs };
      hits.set(key, e);
    }
    return e;
  }

  function prune(now) {
    if (hits.size < 5000) return;
    for (const [k, e] of hits) if (e.reset <= now) hits.delete(k);
  }

  const keys = (ip, user) => [`ip:${ip}`, `u:${String(user).toLowerCase()}`];

  return {
    check(ip, user) {
      const now = Date.now();
      prune(now);
      const [ipKey, userKey] = keys(ip, user);
      const a = entry(ipKey, now);
      const b = entry(userKey, now);
      if (a.count >= perIp || b.count >= perUser) {
        const wait = Math.ceil((Math.max(a.count >= perIp ? a.reset : 0, b.count >= perUser ? b.reset : 0) - now) / 1000);
        const err = new HttpError(429, `Zu viele fehlgeschlagene Anmeldeversuche. Bitte in ${Math.ceil(wait / 60)} Minute(n) erneut versuchen.`, 'RATE_LIMIT');
        err.retryAfter = wait;
        throw err;
      }
    },
    fail(ip, user) {
      const now = Date.now();
      for (const k of keys(ip, user)) entry(k, now).count++;
    },
    success(ip, user) {
      hits.delete(keys(ip, user)[1]);
    },
    reset() {
      hits.clear();
    },
  };
}

const MULTER_MESSAGES = {
  LIMIT_FILE_COUNT: 'Zu viele Dateien.',
  LIMIT_UNEXPECTED_FILE: 'Unerwartetes Dateifeld.',
  LIMIT_FIELD_COUNT: 'Zu viele Formularfelder.',
  LIMIT_FIELD_VALUE: 'Ein Formularfeld ist zu lang.',
  LIMIT_PART_COUNT: 'Anfrage hat zu viele Teile.',
};

export function errorHandler(config, logger = console) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    let status = 500;
    let message = 'Interner Serverfehler. Bitte später erneut versuchen.';
    let code;
    if (err instanceof HttpError) {
      ({ status, message, code } = err);
      if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
    } else if (err instanceof multer.MulterError) {
      status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      message = err.code === 'LIMIT_FILE_SIZE'
        ? `Eine Datei ist zu groß (höchstens ${config.maxUploadMb} MB je Datei).`
        : MULTER_MESSAGES[err.code] || 'Fehler beim Hochladen.';
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      message = 'Ungültiges JSON in der Anfrage.';
    } else if (err?.type === 'entity.too.large') {
      status = 413;
      message = 'Anfrage zu groß.';
    } else if (err?.code === 'ECONNABORTED' || err?.message === 'Request aborted') {
      status = 400;
      message = 'Übertragung abgebrochen.';
    } else {
      logger.error(`[Fehler] ${req.method} ${req.originalUrl}:`, err);
    }
    if (res.headersSent) return;
    if (req.originalUrl.startsWith('/api/')) {
      res.status(status).json(code ? { error: message, code } : { error: message });
    } else {
      res.status(status).type('text/plain; charset=utf-8').send(message);
    }
  };
}
