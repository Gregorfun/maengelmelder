// Letzte Inspektion eines Fahrzeugs: jüngster Eintrag der Reparaturhistorie, dessen Text eine
// Inspektion ("Inspektion", "Insp."), ein Stundenintervall ("500 h", "1000h", "1000std."), einen
// Service oder eine Wartung nennt. Hinweise auf eine künftige Inspektion ("bei der nächsten
// Inspektion …", "Nächste 500h Insp.") zählen nicht. Zählerstände wie "5565 h" oder "9 500 h"
// sind kein Intervall.
const FUTURE = /n(?:ä|ae)chste[nrm]?\s+(?:\d+\s*-?\s*(?:h|std)\.?\s*)?(?:inspektion|insp(?![a-zäöüß])\.?|service|wartung)/gi;
const WORD = new RegExp([
  'inspektion',
  'insp(?![a-zäöüß])',
  'wartung(?!sfrei)',
  '(?<![a-zäöüß])(?:öl|motor)?service(?![a-zäöüß])',
  String.raw`(?<![\d.,])(?<!(?<!\d)\d{1,2}\s)(?:500|1000)\s*-?\s*(?:h|std)(?![a-zäöüß])`,
].join('|'), 'i');

export function isInspectionText(text) {
  return WORD.test(String(text ?? '').replace(FUTURE, ' '));
}

// ---------------------------------------------------------------- Betriebsstunden aus dem Text
// In den Einträgen stehen die Stunden oft nur im Text: "Bh: 16 947", "Bh UW:2348 | Bh OW:4668",
// "UW: 2448h", "O.W. 6379 h", "Std.:3455", "6031Bh.", "13443h", "Ges. 1178h".
const NUM = String.raw`(?<![\d.,])(\d{1,3}(?:[ .]\d{3})+|\d+)(?![\d])`;
const UNIT = String.raw`(?:bh|std|h)\.?(?![a-zäöüß])`;
const INTERVAL = /(?<![\d.,])(?<!(?<!\d)\d{1,2}\s)(?:500|1000)\s*-?\s*(?:bh|std|h)\.?(?![a-zäöüß])/gi;
const NEXT = /n(?:ä|ae)chste[^|]*?(?=\s-|\||$)/gi;
const CHECKLIST = /(?<![a-zäöüß])arbeit(?:en)?\s*[:|]|\|\s*(?:erneuer|gewechselt|kontr)/i;
const toNum = (s) => Number(s.replace(/[ .]/g, ''));
const part = (label) => new RegExp(
  String.raw`(?:(bh\.?\s*)|(?<![a-zäöüß]))(?:${label})\s*[:.]?\s*(?:${NUM}\s*km\.?\s*\/?\s*)?${NUM}\s*(${UNIT})?`, 'i');
const UW = part(String.raw`u\.?\s?w\.?|unterwagen`);
const OW = part(String.raw`o\.?\s?w\.?|oberwagen`);
const TOTAL = new RegExp(String.raw`ges(?:amt)?\.?\s*(?:h|bh|std)?\.?\s*:?\s*${NUM}\s*(?:${UNIT})?`, 'i');
const LABELED = new RegExp(String.raw`(?<![a-zäöüß])(?:bh|betr\.?\s*-?\s*std|std)\.?\s*:\s*${NUM}`, 'i');
const SUFFIXED = new RegExp(String.raw`${NUM}\s*${UNIT}`, 'i');

/**
 * Betriebsstunden aus dem Text eines Eintrags. Intervalle ("500 h", "1000 Bh Insp.") und Angaben zur
 * nächsten Inspektion sind keine Zählerstände.
 * @returns {{uw:number|null, ow:number|null, total:number|null, hours:number|null}}
 */
export function hoursFromText(text) {
  // Nur der Kopf des Eintrags: in der Checkliste darunter stehen Intervalle ("3000 h"), keine Zählerstände
  const src = String(text ?? '').replace(/\s+/g, ' ').split(CHECKLIST)[0].slice(0, 400);
  let t = src.replace(NEXT, ' ').replace(INTERVAL, ' ');
  const out = { uw: null, ow: null, total: null, hours: null };
  const take = (re, key, valid = () => true) => {
    const m = t.match(re);
    if (!m || !valid(m)) return;
    out[key] = toNum(m.at(key === 'uw' || key === 'ow' ? -2 : -1));
    t = t.replace(m[0], ' | ');
  };
  // mit "Bh" davor oder Einheit dahinter – sonst ist die Zahl kein Stundenstand ("UW: 6225Km")
  const hasUnit = (m) => Boolean(m[1] || m.at(-1));
  take(TOTAL, 'total');
  take(UW, 'uw', hasUnit);
  take(OW, 'ow', hasUnit);
  take(LABELED, 'hours');
  if (out.hours === null) take(SUFFIXED, 'hours');
  if (out.hours !== null) {
    // "2776h / OW: 5335h": die Angabe ohne Kürzel gehört zum anderen Fahrzeugteil
    if (out.ow !== null && out.uw === null) { out.uw = out.hours; out.hours = null; }
    else if (out.uw !== null && out.ow === null) { out.ow = out.hours; out.hours = null; }
    else if (out.uw === null && out.ow === null) {
      // "1000 h Oberwagen" / "500 h Unterwagen": die Inspektion nennt den Fahrzeugteil
      const where = src.match(/(?:500|1000)\s*-?\s*(?:bh|std|h)\.?\s*(ober|unter)wagen/i);
      if (where) { out[where[1].toLowerCase() === 'ober' ? 'ow' : 'uw'] = out.hours; out.hours = null; }
    }
  }
  return out;
}

/** @returns {{id:number,date:string|null,mileage_km:number|null,operating_hours:number|null,hours_uw:number|null,hours_ow:number|null,hours_total:number|null}|null} */
export function lastInspection(db, fileKey) {
  const rows = db.prepare(`SELECT id, date, description, description_html, mileage_km, operating_hours
    FROM legacy_repairs WHERE vehicle_number = ? ORDER BY date DESC, id DESC`).iterate(fileKey);
  for (const row of rows) {
    const text = textOf(row);
    if (isInspectionText(text)) {
      const h = hoursFromText(text);
      const known = [h.uw, h.ow, h.total];
      // Das gepflegte Stundenfeld geht vor; steht es schon als UW/OW/gesamt im Text, nicht doppelt zeigen
      const plain = row.operating_hours ?? h.hours;
      return {
        id: row.id, date: row.date, mileage_km: row.mileage_km,
        operating_hours: known.includes(plain) ? null : plain,
        hours_uw: h.uw, hours_ow: h.ow, hours_total: h.total,
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------- Nächste Inspektion
// Regel der Werkstatt: jährlich oder nach 1000 Betriebsstunden. Halbjährlich oder nach 500 h bei
// ID 174, ID 020, ID 126 und den AC-Kranen (AC 30, AC 40 …).
const HALF_YEAR_IDS = new Set(['174', '020', '126']);

/** PKW und LKW: jährlich oder nach 30.000 km (keine Stunden). @returns {{months:number, hours:number|null, km:number|null}} */
export function inspectionInterval(vehicle) {
  if (vehicle?.type === 'pkw' || vehicle?.type === 'lkw') return { months: 12, hours: null, km: 30000 };
  const short = HALF_YEAR_IDS.has(String(vehicle?.number ?? '').trim())
    || (vehicle?.type === 'kran' && /(?<![a-zäöüß])AC\s?\d/i.test(vehicle?.name ?? ''));
  return short ? { months: 6, hours: 500, km: null } : { months: 12, hours: 1000, km: null };
}

const textOf = (row) => row.description || String(row.description_html ?? '').replace(/<[^>]+>/g, ' ');

/**
 * Aktuelle Stundenstände seit der letzten Inspektion: aus den Mängelmeldungen (Feld Betriebsstunden)
 * und den späteren Einträgen der Reparaturhistorie (Stundenfeld oder Text). Eine Angabe ohne Kürzel
 * gehört zu dem Zähler (UW/OW), dessen Stand bei der Inspektion sie als höchsten erreicht hat.
 * Dazu der Kilometerstand (Schlüssel km) aus Meldungen und dem Kilometerfeld der Reparaturhistorie.
 * @returns {Record<string, {value:number, date:string}>}  Schlüssel: hours | uw | ow | km
 */
export function currentHours(db, vehicle, last) {
  const out = {};
  if (!last || !/^\d{4}-\d{2}-\d{2}$/.test(last.date ?? '')) return out;
  const base = { hours: last.operating_hours, uw: last.hours_uw, ow: last.hours_ow };
  const keys = Object.keys(base).filter((k) => base[k] != null).sort((a, b) => base[b] - base[a]);
  const put = (key, value, date) => {
    if (base[key] == null || value < base[key] || value > base[key] + 20000) return;
    if (!out[key] || value > out[key].value) out[key] = { value, date };
  };
  const loose = (value, date) => {
    if (value == null) return;
    const key = keys.find((k) => value >= base[k]);
    if (key) put(key, value, date);
  };
  const km = (value, date) => {
    if (value == null || last.mileage_km == null || value < last.mileage_km || value > last.mileage_km + 300000) return;
    if (!out.km || value > out.km.value) out.km = { value, date };
  };
  for (const r of db.prepare(`SELECT operating_hours, odometer_km, substr(created_at, 1, 10) AS date FROM reports
    WHERE vehicle_id = ? AND status <> 'abgelehnt' AND substr(created_at, 1, 10) >= ?`).all(vehicle.id, last.date)) {
    loose(r.operating_hours, r.date);
    km(r.odometer_km, r.date);
  }
  for (const r of db.prepare(`SELECT date, description, description_html, operating_hours, mileage_km FROM legacy_repairs
    WHERE vehicle_number = ? AND date >= ? AND id <> ?`).all(vehicle.file_key ?? vehicle.number, last.date, last.id)) {
    const h = hoursFromText(textOf(r));
    if (h.uw != null) put('uw', h.uw, r.date);
    if (h.ow != null) put('ow', h.ow, r.date);
    const plain = r.operating_hours ?? h.hours;
    if (![h.uw, h.ow, h.total].includes(plain)) loose(plain, r.date);
    km(r.mileage_km, r.date);
  }
  return out;
}

const HOUR_LABEL = { hours: '', uw: 'UW', ow: 'OW' };

/**
 * Fälligkeit der nächsten Inspektion aus der letzten. Beim Datum zählt der Monat; bei den Stunden der
 * Stand der Inspektion + Intervall, verglichen mit dem zuletzt gemeldeten Stand.
 * @param {string} today  heutiges Datum (JJJJ-MM-TT)
 * @param {Record<string, {value:number, date:string}>} current  aus currentHours()
 */
export function nextInspection(last, vehicle, today, current = {}) {
  if (!last) return null;
  const iv = inspectionInterval(vehicle);
  let dueMonth = null;
  let months = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(last.date ?? '')) {
    const [y, m] = last.date.split('-').map(Number);
    const idx = y * 12 + (m - 1) + iv.months;
    dueMonth = `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
    months = idx - (Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1);
  }
  const base = { hours: last.operating_hours, uw: last.hours_uw, ow: last.hours_ow };
  const hours = !iv.hours ? [] : Object.keys(base).filter((k) => base[k] != null).map((k) => {
    const due = base[k] + iv.hours;
    const cur = current[k] ?? null;
    return {
      key: k, label: HOUR_LABEL[k], due,
      current: cur?.value ?? null, current_date: cur?.date ?? null,
      remaining: cur ? due - cur.value : null,
    };
  });
  let km = null;
  if (iv.km && last.mileage_km != null) {
    const due = last.mileage_km + iv.km;
    const cur = current.km ?? null;
    km = { due, current: cur?.value ?? null, current_date: cur?.date ?? null, remaining: cur ? due - cur.value : null };
  }
  return { interval_months: iv.months, interval_hours: iv.hours, interval_km: iv.km, due_month: dueMonth, months, hours, km };
}
