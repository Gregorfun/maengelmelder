// Gemeinsame Fachkonstanten – werden von Server (Node) und Browser genutzt.

export const AREAS = [
  { key: 'hydraulik', label: 'Hydraulik' },
  { key: 'motor', label: 'Motor / Antrieb' },
  { key: 'bremsen', label: 'Bremsen' },
  { key: 'elektrik', label: 'Elektrik / Beleuchtung' },
  { key: 'reifen', label: 'Reifen / Achsen' },
  { key: 'kranaufbau', label: 'Kranaufbau / Ausleger' },
  { key: 'sicherheit', label: 'Sicherheit (LMB, Abstützung)' },
  { key: 'karosserie', label: 'Karosserie / Aufbau' },
  { key: 'sonstiges', label: 'Sonstiges' },
];

export const READINESS = [
  { key: 'nicht', label: 'Nicht einsatzbereit', desc: 'Fahrzeug darf nicht raus', color: 'red' },
  { key: 'eingeschraenkt', label: 'Eingeschränkt einsatzbereit', desc: 'Einsatz nur mit Einschränkung', color: 'orange' },
  { key: 'kann_warten', label: 'Kann warten', desc: 'Bei nächster Gelegenheit beheben', color: 'green' },
];

export const VEHICLE_TYPES = [
  { key: 'kran', label: 'Kran' },
  { key: 'lkw', label: 'LKW' },
  { key: 'pkw', label: 'PKW' },
  { key: 'anhaenger', label: 'Anhänger' },
];

export const VEHICLE_STATUS = [
  { key: 'nicht', label: 'Nicht einsatzbereit', color: 'red' },
  { key: 'eingeschraenkt', label: 'Eingeschränkt', color: 'orange' },
  { key: 'bereit', label: 'Einsatzbereit', color: 'green' },
];

export const ROLES = [
  { key: 'fahrer', label: 'Fahrer' },
  { key: 'mechaniker', label: 'Mechaniker' },
  { key: 'werkstatt', label: 'Werkstatt' },
  { key: 'dispo', label: 'Dispo' },
  { key: 'admin', label: 'Admin' },
];

// Mängelbericht an die Dispo und Terminvorschläge
export const DISPO_STATUS = [
  { key: 'offen', label: 'Offen', color: 'orange' },
  { key: 'terminiert', label: 'Terminiert', color: 'blue' },
  { key: 'erledigt', label: 'Erledigt', color: 'green' },
  { key: 'zurueckgezogen', label: 'Zurückgezogen', color: 'gray' },
];
export const APPOINTMENT_STATUS = [
  { key: 'vorschlag', label: 'Vorschlag', color: 'orange' },
  { key: 'bestaetigt', label: 'Bestätigt', color: 'green' },
  { key: 'abgelehnt', label: 'Abgelehnt', color: 'gray' },
];

export const DOC_KINDS = [
  { key: 'einsatzbericht', label: 'Einsatzbericht' },
  { key: 'pruefbericht', label: 'Prüfbericht' },
  { key: 'rechnung', label: 'Rechnung' },
  { key: 'sonstiges', label: 'Sonstiges' },
];

export const ORDER_STATUS = [
  { key: 'offen', label: 'Offen' },
  { key: 'in_arbeit', label: 'In Arbeit' },
  { key: 'wartet_teile', label: 'Wartet auf Teile' },
  { key: 'erledigt', label: 'Erledigt' },
];

// Fortschritt einer Meldung aus Sicht des Fahrers
export const PROGRESS = [
  { key: 'gemeldet', label: 'Gemeldet' },
  { key: 'auftrag', label: 'Auftrag angelegt' },
  { key: 'in_arbeit', label: 'In Arbeit' },
  { key: 'wartet_teile', label: 'In Arbeit – wartet auf Teile' },
  { key: 'behoben', label: 'Behoben' },
  { key: 'abgelehnt', label: 'Abgelehnt' },
];

// Prüffristen: Vorlagen mit Start-Intervall (anpassbar je Fahrzeug, maßgeblich ist das Prüfbuch).
// months = Intervall in Monaten, hours = Intervall in Betriebsstunden, types = vorgeschlagen für diese Fahrzeugarten.
export const INSPECTION_KINDS = [
  { key: 'uvv', label: 'UVV-Prüfung (Sachkundiger)', months: 12, types: ['kran', 'lkw', 'pkw', 'anhaenger'] },
  { key: 'sachverstaendiger', label: 'Prüfung durch Sachverständigen', months: 48, types: ['kran'] },
  { key: 'hu', label: 'Hauptuntersuchung (HU)', months: 12, types: ['kran', 'lkw', 'pkw', 'anhaenger'] },
  { key: 'sp', label: 'Sicherheitsprüfung (SP)', months: 6, types: ['lkw', 'anhaenger'] },
  { key: 'tacho', label: 'Tachographenprüfung', months: 24, types: ['kran', 'lkw'] },
  { key: 'ladekran', label: 'UVV Ladekran', months: 12, types: ['lkw'] },
  { key: 'anschlagmittel', label: 'Anschlag- und Lastaufnahmemittel', months: 12, types: ['kran', 'lkw'] },
  { key: 'feuerloescher', label: 'Feuerlöscher', months: 24, types: ['kran', 'lkw'] },
  { key: 'wartung', label: 'Wartung nach Betriebsstunden', hours: 500, types: ['kran'] },
  { key: 'sonstiges', label: 'Sonstige Prüfung / Wartung', types: [] },
];

// Ampel der Prüffristen: Vorwarnung 30 Tage bzw. 50 Betriebsstunden vor Fälligkeit
export const INSPECTION_STATUS = [
  { key: 'ueberfaellig', label: 'Überfällig', color: 'red' },
  { key: 'bald', label: 'Bald fällig', color: 'orange' },
  { key: 'ok', label: 'In Ordnung', color: 'green' },
  { key: 'offen', label: 'Ohne Termin', color: 'grey' },
];
export const INSPECTION_WARN_DAYS = 30;
export const INSPECTION_WARN_HOURS = 50;

// Excel-Import der Prüffristen: Bedeutung einer Spalte. perKind = Wert gehört zu einer Prüfungsart
// (aus der Spalte „Art“ der Zeile oder fest, z. B. Spalte „HU fällig“).
export const INSPECTION_IMPORT_FIELDS = [
  { key: '', label: '– nicht übernehmen –' },
  { key: 'vehicle', label: 'Fahrzeug (Nr., Kennzeichen, Name)' },
  { key: 'kind', label: 'Art der Prüfung' },
  { key: 'last_date', label: 'Letzte Prüfung (Datum)', perKind: true },
  { key: 'due_date', label: 'Nächste Fälligkeit (Datum)', perKind: true },
  { key: 'interval_months', label: 'Intervall (Monate)', perKind: true },
  { key: 'last_hours', label: 'Bh bei letzter Prüfung', perKind: true },
  { key: 'due_hours', label: 'Fällig bei Bh', perKind: true },
  { key: 'interval_hours', label: 'Intervall (Bh)', perKind: true },
  { key: 'notes', label: 'Bemerkung', perKind: true },
];

export const UNITS = ['Stk', 'l', 'kg', 'm', 'Satz', 'Paar', 'Pausch.'];

export const MAX_FILES = 8;

export function find(list, key) {
  return list.find((x) => x.key === key);
}

export function labelOf(list, key) {
  return find(list, key)?.label ?? key ?? '';
}

export const keysOf = (list) => list.map((x) => x.key);
