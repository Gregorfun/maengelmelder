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

/** @returns {{id:number,date:string|null,mileage_km:number|null,operating_hours:number|null}|null} */
export function lastInspection(db, fileKey) {
  const rows = db.prepare(`SELECT id, date, description, description_html, mileage_km, operating_hours
    FROM legacy_repairs WHERE vehicle_number = ? ORDER BY date DESC, id DESC`).iterate(fileKey);
  for (const row of rows) {
    const text = row.description || String(row.description_html ?? '').replace(/<[^>]+>/g, ' ');
    if (isInspectionText(text)) {
      return { id: row.id, date: row.date, mileage_km: row.mileage_km, operating_hours: row.operating_hours };
    }
  }
  return null;
}
