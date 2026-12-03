// Fehlerklasse und Eingabe-Validierung für die API.

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const notFound = (what = 'Eintrag') => new HttpError(404, `${what} nicht gefunden.`);

/** Text: trimmt, prüft Pflicht und Länge. Gibt '' zurück, wenn leer und nicht Pflicht. */
export function text(value, label, { required = false, min = 0, max = 2000 } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new HttpError(400, `${label}: ungültiger Wert.`);
  }
  const s = String(value).trim();
  if (!s) {
    if (required) throw new HttpError(400, `${label} fehlt.`);
    return '';
  }
  if (s.length < min) throw new HttpError(400, `${label} ist zu kurz (mindestens ${min} Zeichen).`);
  if (s.length > max) throw new HttpError(400, `${label} ist zu lang (höchstens ${max} Zeichen).`);
  return s;
}

/** Zahl (auch mit Dezimalkomma). Gibt null zurück, wenn leer und nicht Pflicht. */
export function number(value, label, { required = false, min = -Infinity, max = Infinity, integer = false } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (required) throw new HttpError(400, `${label} fehlt.`);
    return null;
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n))) {
    throw new HttpError(400, `${label}: bitte eine gültige ${integer ? 'ganze ' : ''}Zahl angeben.`);
  }
  if (n < min || n > max) throw new HttpError(400, `${label} muss zwischen ${min} und ${max} liegen.`);
  return n;
}

export function oneOf(value, label, allowed) {
  if (!allowed.includes(value)) throw new HttpError(400, `${label}: ungültige Auswahl.`);
  return value;
}

export function bool(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

/** ID aus der URL; ungültige IDs werden wie „nicht gefunden“ behandelt. */
export function id(value, what) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw notFound(what);
  return n;
}

/** Datum im Format JJJJ-MM-TT. */
export function isoDate(value, label, { required = false } = {}) {
  const s = text(value, label, { required, max: 10 });
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) {
    throw new HttpError(400, `${label}: ungültiges Datum.`);
  }
  return s;
}

/** Geschätzte Reparaturdauer aus { duration_days, duration_hours }; nur angegebene Felder kommen zurück (leer = null). */
export function durationFields(b) {
  const out = {};
  const empty = (v) => v === null || v === '';
  if (b.duration_days !== undefined) out.duration_days = empty(b.duration_days) ? null : number(b.duration_days, 'Dauer in Tagen', { min: 0.1, max: 365 });
  if (b.duration_hours !== undefined) out.duration_hours = empty(b.duration_hours) ? null : number(b.duration_hours, 'Dauer in Stunden', { min: 0.1, max: 999 });
  return out;
}

/** Termin der Planung: gültiges Datum mit plausiblem Jahr (fängt Tippfehler wie 14.12.0002 ab). */
export function planDate(value, label) {
  const s = isoDate(value, label);
  if (s && (s < '2020-01-01' || s > '2099-12-31')) {
    throw new HttpError(400, `${label}: Bitte das Jahr vierstellig angeben (z. B. ${new Date().getFullYear()}).`);
  }
  return s;
}

export function password(value, label = 'Passwort') {
  if (typeof value !== 'string' || value.length < 8) {
    throw new HttpError(400, `${label} muss mindestens 8 Zeichen lang sein.`);
  }
  if (Buffer.byteLength(value, 'utf8') > 72) {
    throw new HttpError(400, `${label} ist zu lang (höchstens 72 Byte).`);
  }
  return value;
}

export function username(value) {
  const s = text(value, 'Benutzername', { required: true, max: 40 });
  if (!/^[A-Za-z0-9._-]{2,40}$/.test(s)) {
    throw new HttpError(400, 'Benutzername: 2–40 Zeichen, nur Buchstaben (ohne Umlaute), Ziffern, Punkt, Binde- und Unterstrich.');
  }
  return s;
}

export function vehicleNumber(value) {
  const s = text(value, 'Fahrzeugnummer', { required: true, max: 20 });
  if (!/^[A-Za-z0-9ÄÖÜäöü][A-Za-z0-9ÄÖÜäöü ._-]*$/.test(s)) {
    throw new HttpError(400, `Fahrzeugnummer „${s}“: nur Buchstaben, Ziffern, Leerzeichen, Punkt, Binde- und Unterstrich.`);
  }
  return s;
}
