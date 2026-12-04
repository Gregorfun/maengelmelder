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
    const text = row.description || String(row.description_html ?? '').replace(/<[^>]+>/g, ' ');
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
// ID 174, ID 020 und den AC-Kranen (AC 30, AC 40 …).
const HALF_YEAR_IDS = new Set(['174', '020']);

/** @returns {{months:number, hours:number}} */
export function inspectionInterval(vehicle) {
  const short = HALF_YEAR_IDS.has(String(vehicle?.number ?? '').trim())
    || (vehicle?.type === 'kran' && /(?<![a-zäöüß])AC\s?\d/i.test(vehicle?.name ?? ''));
  return short ? { months: 6, hours: 500 } : { months: 12, hours: 1000 };
}

function addMonths(ymd, months) {
  const [y, m, d] = ymd.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/**
 * Fälligkeit der nächsten Inspektion aus der letzten: Datum + Intervall, Stundenstände + Intervall.
 * @param {string} today  heutiges Datum (JJJJ-MM-TT)
 */
export function nextInspection(last, vehicle, today) {
  if (!last) return null;
  const iv = inspectionInterval(vehicle);
  const plus = (h) => (h == null ? null : h + iv.hours);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(last.date ?? '');
  const due = valid ? addMonths(last.date, iv.months) : null;
  return {
    interval_months: iv.months,
    interval_hours: iv.hours,
    due_date: due,
    days: due ? Math.round((Date.parse(due) - Date.parse(today)) / 86400000) : null,
    due_hours: plus(last.operating_hours),
    due_hours_uw: plus(last.hours_uw),
    due_hours_ow: plus(last.hours_ow),
  };
}
