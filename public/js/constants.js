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

// Rollen in logischer Abfolge: Fahrer → Mechaniker → Werkstatt → Werkstattleiter → Admin; die Dispo ist ein eigener Zweig.
// Was eine Rolle sehen und bearbeiten darf, steht in der Rechte-Matrix (PERMISSION_GROUPS, änderbar unter Verwaltung → Rollen & Rechte).
export const ROLES = [
  { key: 'fahrer', label: 'Fahrer', hint: 'meldet Mängel und sieht seine eigenen Meldungen' },
  { key: 'mechaniker', label: 'Mechaniker', hint: 'arbeitet die ihm zugewiesenen Aufträge ab, liest die Fahrzeugakte' },
  { key: 'werkstatt', label: 'Werkstatt', hint: 'Werkstatt-Büro: sieht und bearbeitet alle Meldungen, Aufträge und Fahrzeugakten' },
  { key: 'werkstattleiter', label: 'Werkstattleiter', hint: 'wie Werkstatt, ordnet zusätzlich Meldungen den Mechanikern zu und erledigt Prüfungen vorzeitig' },
  { key: 'dispo', label: 'Dispo', hint: 'bekommt Mängelberichte der Werkstatt und schlägt Reparaturtermine vor' },
  { key: 'admin', label: 'Admin', hint: 'darf alles, verwaltet Benutzer, Fahrzeuge und Rechte' },
];

// Rechte-Matrix: Gruppen in der Reihenfolge des Arbeitsablaufs. requires = setzt dieses Recht voraus (Bearbeiten braucht Sehen).
// defaults = Voreinstellung je Rolle (Admin hat immer alles); locked = nur Admin, nicht änderbar.
export const PERMISSION_GROUPS = [
  { key: 'melden', label: 'Mängel melden', perms: [
    { key: 'melden', kind: 'bearbeiten', label: 'Mängel melden und eigene Meldungen sehen',
      defaults: ['fahrer', 'mechaniker', 'werkstatt', 'werkstattleiter'] },
    { key: 'melden_nicht_einsatzbereit', kind: 'bearbeiten', label: 'Fahrzeug als „nicht einsatzbereit“ melden', requires: ['melden'],
      defaults: ['mechaniker', 'werkstatt', 'werkstattleiter'] },
  ] },
  { key: 'auftraege', label: 'Eigene Aufträge', perms: [
    { key: 'auftraege_eigene', kind: 'bearbeiten', label: 'Zugewiesene Aufträge sehen und abarbeiten (Zeiten, Material, fertig melden)',
      defaults: ['mechaniker', 'werkstatt', 'werkstattleiter'] },
  ] },
  { key: 'werkstatt', label: 'Werkstatt', perms: [
    { key: 'werkstatt_sehen', kind: 'sehen', label: 'Werkstatt-Bereich: Eingang, Auftragsboard, Archiv, alle Meldungen und Fahrzeuge',
      defaults: ['werkstatt', 'werkstattleiter'] },
    { key: 'werkstatt_bearbeiten', kind: 'bearbeiten', label: 'Alle Aufträge bearbeiten und einplanen', requires: ['werkstatt_sehen'],
      defaults: ['werkstatt', 'werkstattleiter'] },
    { key: 'zuordnen', kind: 'bearbeiten', label: 'Meldungen zuordnen: Auftrag anlegen, Mechaniker zuweisen, ablehnen, Fehleranalyse',
      requires: ['werkstatt_sehen'], defaults: ['werkstattleiter'] },
  ] },
  { key: 'akte', label: 'Fahrzeugakte', perms: [
    { key: 'akte_sehen', kind: 'sehen', label: 'Fahrzeugakte, Schaltpläne und Schulungsunterlagen lesen',
      defaults: ['mechaniker', 'werkstatt', 'werkstattleiter'] },
    { key: 'akte_bearbeiten', kind: 'bearbeiten', label: 'Fahrzeugakte bearbeiten (Historie, Datenblätter, Dokumente)', requires: ['akte_sehen'],
      defaults: ['werkstatt', 'werkstattleiter'] },
    { key: 'fahrzeuge_anlegen', kind: 'bearbeiten', label: 'Neue Fahrzeuge anlegen und ihre Unterlagen einlesen (Schaltplan, BMK, Fehlercodes …)',
      requires: ['akte_sehen'], defaults: ['werkstattleiter'] },
    { key: 'fahrzeuge_verwalten', kind: 'bearbeiten', label: 'Fahrzeuge anlegen, ändern, deaktivieren, Fuhrpark importieren', defaults: [] },
  ] },
  { key: 'pruef', label: 'Prüffristen', perms: [
    { key: 'pruef_sehen', kind: 'sehen', label: 'Prüffristen sehen', defaults: ['mechaniker', 'werkstatt', 'werkstattleiter', 'dispo'] },
    { key: 'pruef_bearbeiten', kind: 'bearbeiten', label: 'Prüffristen anlegen, ändern, fällige erledigen, Excel-Import', requires: ['pruef_sehen'],
      defaults: ['werkstatt', 'werkstattleiter'] },
    { key: 'pruef_vorzeitig', kind: 'bearbeiten', label: 'Noch nicht fällige Prüfungen vorzeitig erledigen', requires: ['pruef_bearbeiten'],
      defaults: ['werkstattleiter'] },
  ] },
  { key: 'dispo', label: 'Dispo & Kalender', perms: [
    { key: 'dispo_sehen', kind: 'sehen', label: 'Dispo-Bereich und Kalender sehen', defaults: ['werkstatt', 'werkstattleiter', 'dispo'] },
    { key: 'dispo_werkstatt', kind: 'bearbeiten', label: 'Mängelberichte an die Dispo senden, Termine bestätigen oder ablehnen', requires: ['dispo_sehen'],
      defaults: ['werkstatt', 'werkstattleiter'] },
    { key: 'dispo_termine', kind: 'bearbeiten', label: 'Reparaturtermine vorschlagen (Dispo)', requires: ['dispo_sehen'], defaults: ['dispo'] },
  ] },
  { key: 'verwaltung', label: 'Verwaltung', perms: [
    { key: 'verwaltung', kind: 'bearbeiten', label: 'Benutzer, Rollen und Rechte verwalten', defaults: [], locked: true },
  ] },
];
export const PERMISSIONS = PERMISSION_GROUPS.flatMap((g) => g.perms);
export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
/** Rechte inklusive aller Voraussetzungen (Bearbeiten ⇒ Sehen). */
export function withRequirements(keys) {
  const out = new Set(keys);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of PERMISSIONS) {
      if (out.has(p.key)) for (const r of p.requires || []) if (!out.has(r)) { out.add(r); grew = true; }
    }
  }
  return out;
}
export const defaultPermsOf = (role) => (role === 'admin' ? PERMISSION_KEYS : PERMISSIONS.filter((p) => p.defaults.includes(role)).map((p) => p.key));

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
  { key: 'fahrzeugschein', label: 'Fahrzeugschein' },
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

/* ------------------------------------------------------------ Neues Fahrzeug einlesen */

// Unterlagen, die beim Anlegen eines Fahrzeugs nachgereicht werden (je Fahrzeugtyp).
// scope „modell“: gehört zum Kranmodell (alle Fahrzeuge dieses Modells nutzen sie), „fahrzeug“: nur dieses Fahrzeug.
// process: wie die Datei aufbereitet wird – schaltplan (Blätter, Leitungen, Sicherungen), bmk (Bauteile),
// fehlercodes (LICCON-Tabelle), seiten (Volltext, bei Scans mit Texterkennung), ablage (nur Fahrzeugakte).
const DOC = {
  schaltplan: { label: 'Schaltplan Elektrik', process: 'schaltplan', scope: 'modell',
    hint: 'E-Plan als PDF (Unter- und Oberwagen). Daraus entstehen der Reiter „Schaltplan“, die Leitungsverfolgung und die Sicherungsbelegung.' },
  'bauteilliste-oberwagen': { label: 'BMK-Liste Oberwagen', process: 'bmk', wagon: 'oberwagen', scope: 'modell',
    hint: 'Liebherr „BMK – Bauteileübersicht“ Oberwagen. Bei Grove/Demag gibt es keine – dann „Gibt es nicht“.' },
  'bauteilliste-unterwagen': { label: 'BMK-Liste Unterwagen', process: 'bmk', wagon: 'unterwagen', scope: 'modell',
    hint: 'Liebherr „BMK – Bauteileübersicht“ Unterwagen. Bei Grove/Demag gibt es keine – dann „Gibt es nicht“.' },
  fehlercodeliste: { label: 'Original-Fehlercodeliste', process: 'fehlercodes', scope: 'modell',
    hint: 'LICCON-Fehlercodeliste (Liebherr) – daraus entsteht die Fehlercode-Hilfe. Andere Hersteller: Störmeldungsliste, wird durchsuchbar.' },
  betriebsanleitung: { label: 'Betriebsanleitung', process: 'seiten', scope: 'modell', hint: 'Wird durchsuchbar (Volltextsuche in der Fahrzeugakte).' },
  wartungsanleitung: { label: 'Wartungsanleitung / Schmierplan', process: 'seiten', scope: 'modell', hint: 'Wartungsintervalle, Schmierstellen, Füllmengen.' },
  hydraulikplan: { label: 'Hydraulikplan', process: 'seiten', scope: 'modell', hint: 'PDF, auch eingescannt (Texterkennung läuft automatisch).' },
  pneumatikplan: { label: 'Pneumatikplan', process: 'seiten', scope: 'modell', hint: 'PDF, auch eingescannt (Texterkennung läuft automatisch).' },
  fahrzeugschein: { label: 'Fahrzeugschein', process: 'ablage', scope: 'fahrzeug', images: true,
    hint: 'Zulassungsbescheinigung Teil I als PDF oder Foto – kommt in die Fahrzeugakte unter „Dokumente“.' },
  'bauteilliste-motor': { label: 'BMK-Liste Motor', process: 'seiten', scope: 'modell', hint: 'Liebherr-Motoren (D846/D934/D9508).' },
  betriebsstoffe: { label: 'Betriebsstoffe und Füllmengen', process: 'seiten', scope: 'modell', hint: '' },
  diagnosehandbuch: { label: 'Diagnosehandbuch', process: 'seiten', scope: 'modell', hint: 'z. B. LICCON 2 Diagnosehandbuch.' },
};
const need = (key, required = true) => ({ key, required, ...DOC[key] });

export const ONBOARDING_DOCS = {
  kran: [
    need('schaltplan'), need('bauteilliste-oberwagen'), need('bauteilliste-unterwagen'), need('fehlercodeliste'),
    need('betriebsanleitung'), need('wartungsanleitung'), need('hydraulikplan'), need('pneumatikplan'), need('fahrzeugschein'),
    need('bauteilliste-motor', false), need('betriebsstoffe', false), need('diagnosehandbuch', false),
  ],
  lkw: [need('fahrzeugschein'), need('betriebsanleitung', false), need('wartungsanleitung', false), need('schaltplan', false)],
  pkw: [need('fahrzeugschein'), need('betriebsanleitung', false)],
  anhaenger: [need('fahrzeugschein'), need('betriebsanleitung', false)],
};

export const ONBOARDING_STATUS = [
  { key: 'offen', label: 'Fehlt', color: 'orange' },
  { key: 'wartet', label: 'Wartet auf Aufbereitung', color: 'blue' },
  { key: 'laeuft', label: 'Wird aufbereitet …', color: 'blue' },
  { key: 'fertig', label: 'Eingelesen', color: 'green' },
  { key: 'uebernommen', label: 'Vom Modell übernommen', color: 'green' },
  { key: 'entfaellt', label: 'Gibt es nicht', color: 'gray' },
  { key: 'fehler', label: 'Fehler beim Einlesen', color: 'red' },
];
/** Status, mit denen eine Unterlage als erledigt gilt. */
export const ONBOARDING_DONE = ['fertig', 'uebernommen', 'entfaellt'];
export const ONBOARDING_MAX_MB = 250;
