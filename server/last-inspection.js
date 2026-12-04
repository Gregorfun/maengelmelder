// Letzte Inspektion eines Fahrzeugs: jüngster Eintrag der Reparaturhistorie, dessen Text eine
// Inspektion, einen Service oder eine Wartung nennt. Hinweise auf eine künftige Inspektion
// ("bei der nächsten Inspektion …") zählen nicht.
const FUTURE = /n(?:ä|ae)chste[nrm]?\s+(?:inspektion|service|wartung)/gi;
const WORD = /inspektion|wartung(?!sfrei)|(?<![a-zäöüß])(?:öl|motor)?service(?![a-zäöüß])/i;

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
