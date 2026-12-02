// ID-Nr. (Fahrzeugnummer) mehrfach vergeben: erlaubt, wenn das andere Fahrzeug inaktiv ist und eine andere
// Fahrgestellnummer (FIN) hat. Aktiv ist je Nummer höchstens ein Fahrzeug – QR-Code und Suche finden immer dieses.
import { HttpError } from './http.js';

/** FIN vergleichbar machen: Großbuchstaben, ohne Leerzeichen und Bindestriche. */
export const normVin = (vin) => String(vin ?? '').toUpperCase().replace(/[\s-]/g, '');

/** Fahrzeug zu einer Nummer: das aktive, sonst das zuletzt angelegte. */
export function vehicleByNumber(db, number, { activeOnly = false } = {}) {
  return db.prepare(`SELECT * FROM vehicles WHERE number = ? ${activeOnly ? 'AND active = 1' : ''}
    ORDER BY active DESC, id DESC LIMIT 1`).get(String(number ?? '').trim()) || null;
}

const describe = (v) => `${v.number} „${v.name}“${v.vin ? ` (FIN ${v.vin})` : ' (ohne FIN)'}`;

/**
 * Prüft, ob ein Fahrzeug diese Nummer tragen darf. selfId: beim Ändern das Fahrzeug selbst.
 * Fehler mit verständlicher Meldung, sonst nichts.
 */
export function checkNumber(db, { number, vin, active, selfId = null }) {
  const others = db.prepare('SELECT * FROM vehicles WHERE number = ? AND id IS NOT ? ORDER BY active DESC, id DESC').all(number, selfId);
  if (!others.length) return;
  const activeOther = others.find((o) => o.active);
  if (active && activeOther) {
    throw new HttpError(409, `Die ID-Nr. „${number}“ hat schon das aktive Fahrzeug ${describe(activeOther)}. `
      + 'Eine Nummer kann erst neu vergeben werden, wenn das bisherige Fahrzeug inaktiv ist.');
  }
  const mine = normVin(vin);
  if (!mine) {
    throw new HttpError(400, `Die ID-Nr. „${number}“ gehörte schon dem Fahrzeug ${describe(others[0])}. `
      + 'Für eine erneute Vergabe bitte die Fahrgestellnummer (FIN) des neuen Fahrzeugs angeben.');
  }
  const same = others.find((o) => normVin(o.vin) === mine);
  if (same) {
    throw new HttpError(409, `Gleiche FIN wie das ${same.active ? 'aktive' : 'inaktive'} Fahrzeug ${describe(same)} – `
      + `das ist dasselbe Fahrzeug.${same.active ? '' : ' Bitte dieses unter Verwaltung → Fahrzeuge wieder aktivieren.'}`);
  }
}
