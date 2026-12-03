// Reparaturhilfe zu Fehlercodes: zerlegt die Herstellertexte (LEC) in Auswirkung, Abhilfe und
// Messstelle, ordnet den Fehler einer Fehlerart zu und liefert dazu einen festen Prüfablauf.
// Die Prüfabläufe sind allgemeine Werkstattpraxis (Messen, Stecker, Kabelbaum) und die
// genormten Fehlerarten (FMI) aus SAE J1939 – keine Herstellerangaben.
// Dazu kommt die Erfahrung der eigenen Werkstatt: Beim Abschluss eines Auftrags werden zu den
// Fehlercodes Ursache, getauschtes Teil und Ergebnis erfasst (Tabelle repair_findings).
import { HttpError, oneOf, text } from './http.js';
import {
  bmkRefs, codesInText, componentName, documentsForVehicle, errorScope, kbModels, measuringPoint, modelsForVehicle,
} from './legacy.js';
import { bmkDocuments, bmkPageFinder, errorListDocuments, errorListPage } from './bmk-pages.js';
import { ccsDetails, ccsSteps, ccsTitle, isGrove, parseCcs } from './grove.js';
import { fusesFor } from './fuses.js';
import { germanName, looksForeign } from './german.js';
import { similarCases, symptomHelp } from './symptoms.js';
import { hasSchematicIndex, partKind, partPage, traceSignal } from './schematic.js';

/* ------------------------------------------------------------------ Text zerlegen */

const SPN_RE = /SPN\s*=\s*(\d+)\s*,\s*FMI\s*=\s*(\d+)/i;
const CLASS_RE = /(?:^|\s)([EB])(?:\s*(\d))?\s*$/;
const DEVICE_RE = /^-?([A-Z]{1,3}\d{1,4}[A-Z]?)(?=[.\s:/]|$)/;
const SERVICE_REF_RE = /^(\d{6}):\s*/;
const REMEDY_VERB_RE = /pr(ue|ü)f|tausch|schalten|starten|l(oe|ö)sch|einbau|anschlie|befestig|abzieh|ersetz|erneuer|laden|kontroll|reinig|einstell|kalibr|kundendienst|entfern|korrigier|wechsel|auslesen|abgleich|mitteilen|benachrichtig|zuweisen|messen|nachziehen|bef(ue|ü)llen/i;

// Häufige Wörter der Herstellertexte mit ue/ae/oe in lesbarer Schreibweise. Bewusst nur
// eine feste Liste: eine allgemeine Ersetzung würde Wörter wie „neue“ oder „Quelle“ zerstören.
const UMLAUTS = [
  ['Ueberpruefung', 'Überprüfung'], ['ueberpruefen', 'überprüfen'], ['Ueberpruefen', 'Überprüfen'],
  ['ueberprueft', 'überprüft'], ['Pruefung', 'Prüfung'], ['pruefen', 'prüfen'], ['Pruefen', 'Prüfen'],
  ['Pruefsumme', 'Prüfsumme'], ['Steuergeraetes', 'Steuergerätes'], ['Steuergeraete', 'Steuergeräte'],
  ['Steuergeraet', 'Steuergerät'], ['Geraet', 'Gerät'], ['Zuendung', 'Zündung'], ['Ueber', 'Über'], ['ueber', 'über'],
  ['Massnahmen', 'Maßnahmen'], ['moeglich', 'möglich'], ['gewaehrleistet', 'gewährleistet'], ['fuer', 'für'],
  ['Fuer', 'Für'], ['Endwiderstaende', 'Endwiderstände'],
  ['Datenuebertragung', 'Datenübertragung'], ['zugehoeriger', 'zugehöriger'],
  ['Zugehoeriger', 'Zugehöriger'], ['ungueltig', 'ungültig'], ['ungueltige', 'ungültige'], ['Laenge', 'Länge'],
  ['laeuft', 'läuft'], ['Sekundaermassnahmen', 'Sekundärmaßnahmen'], ['noetig', 'nötig'], ['Fuellstand', 'Füllstand'],
  ['Ausfuehrung', 'Ausführung'], ['durchfuehren', 'durchführen'], ['zurueck', 'zurück'], ['hoeher', 'höher'],
  ['Hoehe', 'Höhe'], ['Oel', 'Öl'], ['oel', 'öl'], ['Waerme', 'Wärme'], ['Kuehl', 'Kühl'], ['kuehl', 'kühl'],
  ['Schluessel', 'Schlüssel'], ['Ventilsteuergeraet', 'Ventilsteuergerät'], ['Ueberbrueckung', 'Überbrückung'],
  ['Druecken', 'Drücken'], ['druecken', 'drücken'], ['Bruecke', 'Brücke'], ['Rueckmeldung', 'Rückmeldung'],
  ['Stoerung', 'Störung'], ['gestoert', 'gestört'], ['Kurzschluesse', 'Kurzschlüsse'], ['koennen', 'können'],
  ['muessen', 'müssen'], ['haeufig', 'häufig'], ['Haeufig', 'Häufig'], ['uneingeschraenkt', 'uneingeschränkt'],
  ['eingeschraenkt', 'eingeschränkt'], ['verfuegbar', 'verfügbar'], ['zulaessig', 'zulässig'], ['Rueck', 'Rück'],
  ['rueck', 'rück'], ['waehrend', 'während'], ['Waehrend', 'Während'], ['fuehr', 'führ'], ['Fuehr', 'Führ'],
  ['Pruef', 'Prüf'], ['pruef', 'prüf'], ['Geraete', 'Geräte'], ['Aenderung', 'Änderung'], ['aendern', 'ändern'],
  ['Ausloes', 'Auslös'], ['ausloes', 'auslös'], ['hoechst', 'höchst'], ['Haenge', 'Hänge'], ['Laengen', 'Längen'],
];
const UMLAUT_RE = new RegExp(`(?<![A-Za-zÄÖÜäöüß])(${UMLAUTS.map(([a]) => a).sort((a, b) => b.length - a.length).join('|')})`, 'g');
const UMLAUT_MAP = new Map(UMLAUTS);

// Wortteile, die auch mitten in zusammengesetzten Wörtern sicher sind („Motorsteuergeraet“)
const INWORD = [['geraet', 'gerät'], ['Geraet', 'Gerät'], ['pruef', 'prüf'], ['uebertrag', 'übertrag'], ['ueberwach', 'überwach']];

/** Lesbarere Schreibweise (ue → ü nur bei bekannten Wörtern und Wortteilen). */
export function readable(text) {
  if (!text) return text;
  let s = String(text).replace(UMLAUT_RE, (w) => UMLAUT_MAP.get(w) ?? w);
  for (const [a, b] of INWORD) s = s.replaceAll(a, b);
  return s;
}

/** Abhilfetext in einzelne Schritte teilen; Teile ohne Tätigkeit werden mit dem nächsten verbunden. */
export function remedySteps(remedy) {
  if (!remedy) return [];
  // Nach Abkürzungen („ggf.“, „bzw.“) ist der Punkt kein Satzende
  const parts = remedy.split(/,\s+|;\s+|(?<!\b(?:ggf|evtl|bzw|ca|max|min|Nr|Adr|z\.B|u\.a|usw))\.\s+(?=[A-ZÄÖÜ])/)
    .map((p) => p.trim().replace(/(?<!\b(?:ggf|evtl|bzw|ca|usw|z\.B))\.$/, '')).filter(Boolean);
  const steps = [];
  let pending = [];
  for (const p of parts) {
    pending.push(p);
    if (REMEDY_VERB_RE.test(p)) {
      steps.push(pending.join(', '));
      pending = [];
    }
  }
  if (pending.length) {
    if (steps.length) steps[steps.length - 1] += `, ${pending.join(', ')}`;
    else steps.push(pending.join(', '));
  }
  return steps.map((s) => s.charAt(0).toUpperCase() + s.slice(1));
}

/**
 * Herstellertext zerlegen. Aufbau meist: Auswirkung ⏎ Abhilfe ⏎ Messstelle + Klasse („A750 E 1“).
 * Bei Motor-/Getriebefehlern steht vorn „Fehlercode SAE J1939: SPN=…, FMI=…“.
 */
export function parseErrorText(longText) {
  const result = {
    reaction: null, remedy: null, steps: [], service_ref: null, device: null, location: null,
    fault_class: null, fault_level: null, spn: null, fmi: null,
  };
  let lines = String(longText || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return result;

  // Messstelle/Klasse in der letzten Zeile (Fortsetzungen wie „72.E7“ davor gehören dazu)
  const last = lines.at(-1);
  if (CLASS_RE.test(last) || DEVICE_RE.test(last)) {
    let loc = lines.pop();
    while (lines.length > 1 && /^[-A-Z]{0,3}\d+[.:/]/.test(lines.at(-1)) && !REMEDY_VERB_RE.test(lines.at(-1))) {
      loc = `${lines.pop()} ${loc}`;
    }
    const cm = CLASS_RE.exec(loc);
    if (cm) {
      result.fault_class = cm[1];
      result.fault_level = cm[2] ? Number(cm[2]) : null;
      loc = loc.slice(0, cm.index).trim();
    }
    result.location = loc || null;
    result.device = DEVICE_RE.exec(loc)?.[1] ?? null;
  }

  // Genormter Motor-/Getriebecode
  const spnLine = lines.findIndex((l) => SPN_RE.test(l));
  if (spnLine >= 0) {
    const m = SPN_RE.exec(lines[spnLine]);
    result.spn = Number(m[1]);
    result.fmi = Number(m[2]);
    lines.splice(spnLine, 1);
  }

  if (lines.length === 1) {
    if (REMEDY_VERB_RE.test(lines[0])) result.remedy = lines[0];
    else result.reaction = lines[0];
  } else if (lines.length > 1) {
    result.reaction = lines[0];
    result.remedy = lines.slice(1).join(' ');
  }
  if (result.remedy) {
    const ref = SERVICE_REF_RE.exec(result.remedy);
    if (ref) {
      result.service_ref = ref[1];
      result.remedy = result.remedy.slice(ref[0].length);
    }
    if (/^kein Behebungstext$/i.test(result.remedy.trim())) result.remedy = null;
  }
  result.reaction = readable(result.reaction);
  result.remedy = readable(result.remedy);
  result.steps = remedySteps(result.remedy);
  return result;
}

/* ------------------------------------------------------------ Auswirkung bewerten */

const IMPACT_STRONG = /nicht (mehr )?gestartet|motorabschaltung|abschalt|keine (kran)?bewegung|stillstand|notlauf|notbetrieb|leistungsreduz|momentreduz|drehmomentbegrenz|gesperrt|\bstop\b|nicht angesteuert|nicht m(oe|ö)glich|neutralstellung|ausfall/i;
const IMPACT_NONE = /^(keine reaktion|keine ma(ss|ß)nahmen)|sonst keine reaktion|^eintrag in fehlerspeicher\.?$/i;

/** „stark“ (Funktion eingeschränkt), „keine“ (nur Fehlerspeicher) oder null (unklar). */
export function impactOf(parsed) {
  const r = parsed.reaction || '';
  if (!r) return null;
  if (IMPACT_STRONG.test(r)) return 'stark';
  if (IMPACT_NONE.test(r)) return 'keine';
  return null;
}

/* ---------------------------------------------------------- Fehlerarten und Abläufe */

// FMI nach SAE J1939-73 (genormt, herstellerübergreifend)
export const FMI_TEXT = {
  0: 'Wert gültig, aber über dem Normalbereich (schwerwiegend)',
  1: 'Wert gültig, aber unter dem Normalbereich (schwerwiegend)',
  2: 'Wert sprunghaft, zeitweise oder falsch',
  3: 'Spannung zu hoch oder Kurzschluss nach Plus',
  4: 'Spannung zu niedrig oder Kurzschluss nach Masse',
  5: 'Strom zu niedrig oder Leitung unterbrochen',
  6: 'Strom zu hoch oder Kurzschluss nach Masse',
  7: 'Mechanisches System reagiert nicht richtig',
  8: 'Frequenz, Pulsweite oder Periode fehlerhaft',
  9: 'Daten kommen nicht im erwarteten Takt (Bus)',
  10: 'Wert ändert sich unnormal schnell',
  11: 'Ursache nicht bekannt',
  12: 'Gerät oder Bauteil defekt',
  13: 'Nicht kalibriert',
  14: 'Besondere Anweisung des Herstellers',
  15: 'Wert über dem Normalbereich (gering)',
  16: 'Wert über dem Normalbereich (mittel)',
  17: 'Wert unter dem Normalbereich (gering)',
  18: 'Wert unter dem Normalbereich (mittel)',
  19: 'Fehlerhafte Daten über den Bus empfangen',
  31: 'Zustand liegt vor',
};

/**
 * Fehlerarten in der Reihenfolge der Prüfung. `text` prüft den Kurztext (ohne Gerätegruppe),
 * `fmi` die genormte Fehlerart. Ein Fehler kann zu zwei Arten gehören („Kurzschluss oder Drahtbruch“).
 */
export const FAULT_TYPES = [
  {
    key: 'bedienung',
    label: 'Bedien- oder Abschaltmeldung',
    test: (t, p) => p.fault_class === 'B',
    steps: [
      'Meldung genau lesen: Oft ist es ein Hinweis zu Rüstzustand, Betriebsart, Ballast oder Endschalter und kein Defekt.',
      'Eingestellten Rüstzustand im LICCON mit dem tatsächlichen Zustand des Krans vergleichen.',
      'Beteiligte Geber und Endschalter auf Funktion, Verschmutzung und Befestigung prüfen.',
      'Bleibt die Meldung trotz richtigem Zustand, wie einen Geberfehler behandeln (Stecker, Leitung, Geber).',
    ],
  },
  {
    key: 'software',
    label: 'Software / Konfiguration',
    test: (t) => /softwareversion|konfigur|parameter|pr(ue|ü)fsumme|checksum|flash|blocktransfer|systemfehler|konvertierungsdatei|datensatz|systemdaten|magnetdaten/i.test(t),
    fmi: [12, 13, 14],
    steps: [
      'Zündung aus- und wieder einschalten und prüfen, ob der Fehler bleibt.',
      'Fehlerspeicher und Softwarestände der Teilnehmer mit dem Testsystem auslesen.',
      'Wurde kürzlich ein Teil getauscht? Ersatzteile können einen falschen Softwarestand oder eine falsche Adresse haben.',
      'Software und Parameter nur mit dem Liebherr-Testsystem oder über den Kundendienst laden.',
    ],
  },
  {
    key: 'steuergeraet',
    label: 'Steuergerät intern',
    test: (t) => /eeprom|ram-test|rom-test|interner fehler|programmfehler|watchdog|cpu\d? (defekt|fehler)|speicherfehler/i.test(t),
    steps: [
      'Zündung aus- und wieder einschalten und prüfen, ob der Fehler bleibt.',
      'Versorgung und Masse direkt am Steuergerät messen, auch beim Starten (Spannungseinbruch).',
      'Steuergerät auf Feuchtigkeit und Korrosion an den Steckern prüfen.',
      'Bleibt der Fehler: Tausch des Steuergeräts mit dem Kundendienst abstimmen (Software und Parameter müssen danach geladen werden).',
    ],
  },
  {
    key: 'lsb',
    label: 'LSB-Teilnehmer (Liebherr-Systembus)',
    test: (t) => /teilnehmer/i.test(t) && /meldet|selbsttest|angebaut|adr\.?\s*\d|antwortet|fehlt/i.test(t),
    steps: [
      'Betroffenen Teilnehmer bestimmen: Die Adresse steht im Fehlertext, das Bauteil findet sich über die LSB-Adresse in der Bauteilliste.',
      'Stecker am Teilnehmer und die LSB-Leitung prüfen (Feuchtigkeit, Korrosion, zurückgeschobene Pins).',
      'Versorgungsspannung direkt am Teilnehmer messen.',
      { if: /angebaut/i, text: 'Rüstzustand prüfen: Passt der angebaute Teilnehmer zur gewählten Betriebsart?' },
      { if: /selbsttest|softwareversion|kompatib/i, text: 'Bei Selbsttest- oder Versionsfehler: Teilnehmer nach Herstellertext tauschen bzw. Software laden lassen.' },
    ],
  },
  {
    key: 'can',
    label: 'Datenbus (CAN)',
    test: (t) => /\bcan\b|can[- ]?[a-z0-9]|datenuebertragung|datenübertragung|timeout|busverbindung|bus[- ]?off|kommunikation|botschaft|digsy|st(oe|ö)rung von cgc/i.test(t),
    fmi: [9, 19],
    steps: [
      'Sind alle Steuergeräte am Bus versorgt? Sicherungen und Spannung prüfen.',
      'Bei Zündung aus den Widerstand zwischen CAN-High und CAN-Low messen: etwa 60 Ω ist richtig (zwei Abschlusswiderstände à 120 Ω). Etwa 120 Ω: ein Abschluss fehlt oder die Leitung ist unterbrochen. Nahe 0 Ω: Kurzschluss zwischen den Leitungen.',
      'CAN-High und CAN-Low einzeln gegen Masse und gegen Plus auf Kurzschluss prüfen.',
      'Stecker entlang des Busses prüfen, besonders an Übergängen (Drehdurchführung, Ober-/Unterwagen, Anbauteile).',
      'Stört ein Teilnehmer den ganzen Bus, die Teilnehmer nacheinander abstecken, bis der Bus wieder läuft.',
    ],
  },
  {
    key: 'kurzschluss_masse',
    label: 'Kurzschluss nach Masse',
    test: (t) => /kurzschluss (nach|gegen) masse|masseschluss/i.test(t),
    fmi: [4, 6],
    steps: [
      'Zündung aus, Stecker am Bauteil und am Steuergerät abziehen.',
      'Signalleitung gegen Masse messen: Bei abgezogenen Steckern darf kein Durchgang bestehen.',
      'Kabelbaum auf Scheuer- und Quetschstellen prüfen (Schellen, Kanten, bewegte Teile, Drehdurchführung).',
      'Bauteil selbst prüfen: Isolation gegen Gehäuse bzw. Innenwiderstand; notfalls ein Tauschteil probeweise anstecken.',
    ],
  },
  {
    key: 'kurzschluss_plus',
    label: 'Kurzschluss nach Plus',
    test: (t) => /kurzschluss (nach|gegen) (versorgung|plus|ubat|batterie|\+)|fremdeinspeisung|fremdspannung/i.test(t),
    fmi: [3],
    steps: [
      'Stecker am Bauteil und am Steuergerät abziehen, Zündung ein.',
      'Signalleitung auf Fremdspannung messen: Bei abgezogenen Steckern muss sie spannungsfrei sein.',
      'Kabelbaum auf Scheuerstellen zu Plus führenden Leitungen prüfen (gemeinsame Kabelstränge, Stecker mit Wasser).',
      'Bauteil prüfen: Innenwiderstand mit Sollwert vergleichen.',
    ],
  },
  {
    key: 'unterbrechung',
    label: 'Leitung unterbrochen',
    test: (t) => /drahtbruch|kabelbruch|unterbrech|leitungsbruch|\boffen\b|offene leitung|leitungen offen|open load/i.test(t),
    fmi: [5],
    steps: [
      'Zündung aus, Stecker am Bauteil und am Steuergerät abziehen.',
      'Jede Ader einzeln auf Durchgang messen (wenige Ohm). Dabei am Kabelbaum wackeln.',
      'Pins auf festen Sitz und aufgeweitete Kontakte prüfen.',
      'Widerstand des Bauteils mit dem Sollwert vergleichen; unendlich heißt: Bauteil unterbrochen.',
    ],
  },
  {
    key: 'versorgung',
    label: 'Versorgungsspannung',
    test: (t) => /versorgungsspannung|bordnetz|unterspannung|(ue|ü)berspannung|batteriespannung|spannung (zu|unter|ober)/i.test(t)
      && !/kurzschluss/i.test(t),
    steps: [
      'Batteriespannung im Stand und bei laufendem Motor messen (Ladespannung).',
      'Sicherung und Versorgungsleitung zum Bauteil prüfen.',
      'Masseverbindungen prüfen: Massebänder und Massepunkte fest, sauber, ohne Korrosion.',
      'Spannung direkt am Bauteilstecker unter Last messen.',
    ],
  },
  {
    key: 'strom',
    label: 'Ausgang / Strom',
    test: (t) => /strom|kurz?schluss der last|endstufe|magnet|spule|injektor|einspritzung|ansteuerung|ausgesteuert|schaltausgang|ausgang [a-z]?\d|pwm-ausgang/i.test(t),
    steps: [
      'Widerstand des Verbrauchers (Spule, Magnet, Ventil) messen und mit dem Sollwert vergleichen: zu niedrig heißt Windungsschluss, unendlich heißt Unterbrechung.',
      'Leitung zum Verbraucher auf Kurzschluss und Unterbrechung prüfen.',
      'Verbraucher mechanisch prüfen: klemmt das Ventil oder der Anker?',
    ],
  },
  {
    key: 'abgas',
    label: 'Abgasnachbehandlung (AdBlue / SCR)',
    test: (t) => /harnstoff|adblue|\bnox\b|\bscr\b|partikel|\bdpf\b|abgasnachbehandlung|dosier/i.test(t),
    steps: [
      'AdBlue-Füllstand und -Qualität prüfen (Refraktometer, Sollwert etwa 32,5 % Harnstoff).',
      'AdBlue-Leitungen, Pumpe und Heizung auf Kristallbildung, Frost und Undichtigkeit prüfen.',
      'NOx-Sensoren, deren Stecker und Leitungen prüfen.',
      'Solche Fehler führen oft später zu Leistungsreduzierung – zeitnah beheben.',
    ],
  },
  {
    key: 'temperatur',
    label: 'Temperatur',
    test: (t) => /temperatur|(ue|ü)bertemp|zu hei(ss|ß)/i.test(t),
    steps: [
      'Prüfen, ob es wirklich zu warm ist: Kühlmittel- bzw. Ölstand, Kühler verschmutzt, Lüfter.',
      'Anzeige im Display mit einer Handmessung vergleichen (Infrarot-Thermometer).',
      'Unrealistische Werte deuten auf Sensor oder Leitung hin: wie Kurzschluss/Unterbrechung prüfen.',
    ],
  },
  {
    key: 'druck',
    label: 'Druck',
    test: (t) => /druck/i.test(t),
    steps: [
      'Druck mit einem Manometer am Messanschluss messen und mit der Anzeige vergleichen. Vor Arbeiten an der Hydraulik drucklos machen.',
      'Stimmen beide Werte: echtes Druckproblem (Ölstand, Filter, Pumpe, Ventile, Leckage).',
      'Weichen sie ab: Drucksensor, Stecker und Leitung prüfen.',
    ],
  },
  {
    key: 'kalibrierung',
    label: 'Kalibrierung / Einstellung',
    test: (t) => /kalibr|abgleich|nullpunkt|einstellwert|teach|einlern/i.test(t),
    fmi: [13],
    steps: [
      'Geber mit dem Testsystem kalibrieren bzw. das passende Einstellprogramm durchführen (Handbücher: LICCON Test- und Einstellprogramme).',
      'Vorher die mechanische Lage des Gebers prüfen (Befestigung, Anschlag, Spiel).',
    ],
  },
  {
    key: 'signal',
    label: 'Signal unplausibel',
    test: (t) => /plausib|au(ss|ß)erhalb|messbereich|bereichs(ue|ü)ber|bereichsunter|(ue|ü)berschritten|unterschritten|unterhalb|oberhalb|signal|messwert|messsystem|geber|sensor|wegaufnehmer|r(ue|ü)ckmeldung|position|stellung|kreuzvergleich|ungleich|anderes ergebnis|abweich|digitaleingang|analogeingang/i.test(t),
    fmi: [0, 1, 2, 7, 8, 10, 15, 16, 17, 18],
    steps: [
      'Messwert im Display oder Testsystem beobachten: springt er, steht er still, liegt er außerhalb des Bereichs?',
      'Geber mechanisch prüfen: Befestigung, Verschmutzung, Spiel, richtige Position.',
      'Stecker und Leitung prüfen; Wackeltest bei laufender Anzeige.',
      'Geber kalibrieren oder tauschen.',
    ],
  },
];

/** Höchstzahl allgemeiner Prüfschritte je Karte (die Herstellerschritte kommen immer dazu). */
const MAX_GENERIC = 6;

const SAFETY = 'Vor Arbeiten: Kran sicher abstellen, Zündung aus (für Messungen nur so lange wie nötig ein), Hydraulik drucklos. Sicherheitseinrichtungen wie LMB oder Abschaltungen nie überbrücken.';

/** Teil hinter der Gerätegruppe („Motor Oberwagen: …“ → „…“). */
function subjectOf(shortText) {
  const s = String(shortText || '');
  const i = s.indexOf(':');
  return i > 0 && i < 40 ? s.slice(i + 1).trim() : s;
}

/** Fehlerarten zu einem Eintrag (höchstens zwei, wichtigste zuerst). */
export function faultTypes(shortText, parsed) {
  const t = subjectOf(shortText);
  const found = [];
  for (const ft of FAULT_TYPES) {
    if (ft.test(t, parsed) || (parsed.fmi != null && ft.fmi?.includes(parsed.fmi))) found.push(ft);
    if (found.length === 2) break;
  }
  // Bedienmeldungen nicht mit Gerätefehlern mischen
  if (found[0]?.key === 'bedienung') return found.slice(0, 1);
  return found;
}

/** Suchbegriffe für Handbuchseiten: lange Hauptwörter aus dem Kurztext. */
export function searchWords(shortText) {
  const stop = /^(kurzschluss|masse|versorgungsspannung|unterbrechung|drahtbruch|fehler|fehlerhaft|signal|teilnehmer|oberwagen|unterwagen|steuergeraet|steuerung|bedienung|abschaltung|spannung|leitung|ausserhalb|unplausibel|gestoert|meldet|nicht|wurde|zwischen|betriebszustand|einstellungen|parameter|konfiguriert|softwareversion|kompatibel|laufzeit|abgezogen|selbsttest|tolerierbaren|blocktransfer|angebaut|besitzt|ungueltig|ungueltige|maximaler|minimaler|ueberschritten|unterschritten)$/i;
  const words = subjectOf(shortText).split(/[^A-Za-zÄÖÜäöüß-]+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w.length >= 7 && !stop.test(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
}

/** Alles, was die Karte aus dem Herstellereintrag selbst ableiten kann (ohne Datenbank). */
export function helpFor(error) {
  const parsed = parseErrorText(error.long_text);
  const types = faultTypes(error.short_text, parsed);
  const seen = new Set();
  const checklist = [];
  for (const s of parsed.steps) {
    checklist.push({ text: s, source: 'hersteller' });
    seen.add(s.toLowerCase());
  }
  const subject = subjectOf(error.short_text);
  let generic = 0;
  for (const ft of types) {
    for (const step of ft.steps) {
      const s = typeof step === 'string' ? step : step.if.test(subject) ? step.text : null;
      if (!s || seen.has(s.toLowerCase()) || generic >= MAX_GENERIC) continue;
      checklist.push({ text: s, source: ft.key });
      seen.add(s.toLowerCase());
      generic++;
    }
  }
  return {
    title: readable(error.short_text),
    reaction: parsed.reaction,
    impact: impactOf(parsed),
    remedy: parsed.remedy,
    service_ref: parsed.service_ref,
    device: parsed.device,
    location: parsed.location,
    fault_class: parsed.fault_class,
    fault_level: parsed.fault_level,
    spn: parsed.spn,
    fmi: parsed.fmi,
    fmi_text: parsed.fmi != null ? FMI_TEXT[parsed.fmi] ?? null : null,
    types: types.map((t) => ({ key: t.key, label: t.label })),
    checklist,
    safety: SAFETY,
  };
}

/* ------------------------------------------------------------ Schaltplan → Prüfschritte */

// Fehlerarten, bei denen Leitung, Zwischenstecker und Bauteil die üblichen Verdächtigen sind
const FUSE_TYPES = new Set(['versorgung', 'kurzschluss_masse', 'strom', 'unterbrechung']);
const WIRING_TYPES = new Set(['kurzschluss_masse', 'kurzschluss_plus', 'unterbrechung', 'signal', 'strom', 'versorgung', 'temperatur', 'druck']);

/** Schritt „Sicherung prüfen“ – bei Versorgungs-, Strom- und Unterbrechungsfehlern und bei LSB-Teilnehmern. */
export function fuseStep(fuses, types, lsb, shortText = '') {
  const f = fuses?.[0];
  if (!f) return null;
  // LSB-Teilnehmer: nur wenn er sich nicht (mehr) meldet – bei falscher Software o. Ä. hilft die Sicherung nicht
  const lsbSilent = lsb && /meldet sich (zeitweise )?nicht|nicht mehr|nicht am Bus/i.test(shortText);
  if (!lsbSilent && !types.some((t) => FUSE_TYPES.has(t.key)) && f.reason !== 'ausgang') return null;
  if (lsb && !lsbSilent) return null;
  return `Sicherung ${f.bmk}${f.rating ? ` (${f.rating})` : ''}${f.consumer ? ` – ${f.consumer}` : ''} prüfen: Sichtprüfung, Durchgang, Spannung auf beiden Seiten gegen Masse`;
}

/** Konkrete Schritte aus dem Leitungsweg im Schaltplan (Stecker und Bauteil mit Kennzeichen). */
export function schematicSteps(trace, point, types) {
  if (!trace || trace.bus || !point) return [];
  if (types.length && !types.some((t) => WIRING_TYPES.has(t.key))) return [];
  const steps = [];
  const start = `${point.component}.${point.connector} Pin ${point.pin}`;
  // Bauteil nur nennen, wenn der Weg eindeutig ist (ein bis zwei Kandidaten)
  const top = trace.parts[0];
  // Bauteile vom Leitungsende (nur Nähe im Plan) nur, wenn auch der Signaltext dazu passt
  // Steuergeräte/Baugruppen (A…) hängen oft nur über gemeinsame Leitungen dran: nur bei klarem Text
  const part = top && (top.via === 'pin' || top.match > 0) && (!top.bmk.startsWith('A') || top.match >= 2)
    && (top.match > (trace.parts[1]?.match ?? 0) || trace.parts.length <= 2) ? top : null;
  const way = [start, ...trace.plugs.slice(0, 3).map((p) => `${p.plug} Pin ${p.pin}`), ...(part ? [part.bmk] : [])];
  if (way.length > 1) {
    steps.push(`Leitung durchmessen (Zündung aus, Stecker abgezogen): ${way.join(' → ')}`);
  }
  for (const p of trace.plugs.slice(0, 2)) {
    steps.push(`Zwischenstecker ${p.plug}${p.sheet_key ? ` (Blatt ${p.sheet_key})` : ''} öffnen: Pin ${p.pin} auf Korrosion, Feuchtigkeit und festen Sitz prüfen`);
  }
  if (part) {
    steps.push(`${part.via === 'pin' ? 'Bauteil' : 'Vermutliches Bauteil'} ${part.bmk}${part.name ? ` (${part.name})` : ''} prüfen bzw. probeweise tauschen`);
  }
  return steps;
}

/* ------------------------------------------------------------ Datenbank: Karten */

const inList = (list) => list.map(() => '?').join(',') || "''";

/** Handbücher des Kranmodells, in denen Prüfabläufe stehen (Stichwortsuche). */
const MANUAL_DOCS = ['diagnosehandbuch'];

/* ------------------------------------------------------------------ LSB-Teilnehmer → BMK */

// Fehlertexte nennen den Bus mit Buchstaben („LSBB Teilnehmer Adr. 19“), die BMK-Liste mit
// Nummer („LSB Adr 2 19“): A = 1, B = 2 … H = 8. Stecker und Pin im Fehlertext gehören zum
// meldenden Steuergerät (Busanschluss), nicht zum Teilnehmer, der den Fehler hat.
const LSB_PARTICIPANT_RE = /\bLSB([A-Z])\s+Teilnehmer\s+Adr\.?\s*(\d{1,2})\b/;
const LSB_BUSES = 'ABCDEFGH';

/** LSB-Teilnehmer aus dem Kurztext: { bus: 'B', bus_no: 2, address: 19 } oder null. */
export function lsbParticipant(shortText) {
  const m = LSB_PARTICIPANT_RE.exec(shortText || '');
  if (!m) return null;
  const i = LSB_BUSES.indexOf(m[1]);
  return { bus: m[1], bus_no: i >= 0 ? i + 1 : null, address: Number(m[2]) };
}

/** Adressen einer BMK-Zeile als [[Bus, Adresse], …] – manche Bauteile hängen an zwei Bussen. */
export function componentLsbAddresses(c) {
  const out = [];
  const add = (bus, adr) => {
    if (bus >= 1 && bus <= 8 && adr >= 0 && adr <= 31 && !out.some(([b, a]) => b === bus && a === adr)) out.push([bus, adr]);
  };
  const first = /^\s*(\d{1,2})\s+(\d{1,2})\b/.exec(c.lsb_address || '');
  if (first) add(Number(first[1]), Number(first[2]));
  // weitere Paare stehen in der Beschreibung in den Zeilen nach „LSB Adr“
  const lines = String(c.description || '').split('\n').map((l) => l.trim());
  const at = lines.findIndex((l) => /^LSB Adr$/i.test(l));
  if (at >= 0) {
    for (const l of lines.slice(at + 1)) {
      const m = /^(\d{1,2})\s+(\d{1,2})$/.exec(l);
      if (!m) break;
      add(Number(m[1]), Number(m[2]));
    }
  }
  return out;
}

/** Bezeichnung eines LSB-Teilnehmers aus der BMK-Beschreibung (alle Zeilen vor „LSB Adr“). */
function lsbPartName(c) {
  const lines = [];
  for (const line of String(c.description || '').split('\n')) {
    const l = line.trim();
    if (/^LSB Adr/i.test(l) || /^Hinweis$/i.test(l) || /^LT[MCF]\s?\d/.test(l)) break;
    if (l) lines.push(l);
  }
  // getrennte Wörter wieder zusammensetzen („Bedien- und Kontrollein-“ + „heit“)
  let name = lines.join(' ').replace(/(\p{Ll})- (\p{Ll})/gu, '$1$2').trim();
  // manche Listen haben Punkte statt Leerzeichen („Näherungsschalter.für.Endanschlag“)
  if (/\p{L}\.\p{L}/u.test(name) && (name.match(/[\p{L},]\.(?=[\p{L}\s]|$)/gu) || []).length >= 3) {
    name = name.replace(/([\p{L},])\.(?=[\p{L}\s]|$)/gu, '$1 ');
  }
  return name.replace(/\s+/g, ' ').trim() || componentName(c);
}

// Beim PDF-Import sind Spalten manchmal zusammengerutscht: In der Beschreibung steht dann ein
// zweites Kennzeichen („LMB-Warnleuchte S304 RFID …“), und die LSB-Adresse gehört zu diesem.
const EMBEDDED_BMK_RE = /(?:^|[\s\p{Ll}])([A-Z]\d{2,4})\*?(?=\s)/u;

function lsbEntry(c) {
  const own = c.bmk.replace(/\*$/, '');
  const name = lsbPartName(c);
  const m = EMBEDDED_BMK_RE.exec(name);
  if (m && m[1] !== own) {
    const rest = name.slice(m.index + m[0].length).replace(/^\*?\s*(?:[A-Z]\d{2,4}\*?\s+)*/, '');
    const next = rest.search(/\b[A-Z]\d{2,4}\*?\s/);
    const partName = (next > 0 ? rest.slice(0, next) : rest).trim();
    if (partName) return { bmk: m[1], name: partName, optional: /^\S+\*/.test(name.slice(m.index).trim()) };
  }
  return { bmk: own, name, optional: c.bmk.endsWith('*') };
}

/** BMK-Bauteile mit dieser LSB-Adresse im Kranmodell. */
export function lsbComponents(db, model, participant) {
  if (!participant?.bus_no) return [];
  const rows = db.prepare(`SELECT id, bmk, wagon, area, group_name, title, description, lsb_address FROM kb_components
    WHERE crane_model = ? AND lsb_address IS NOT NULL ORDER BY area IS NULL, id`).all(model);
  const seen = new Set();
  const out = [];
  for (const c of rows) {
    if (!componentLsbAddresses(c).some(([b, a]) => b === participant.bus_no && a === participant.address)) continue;
    const { bmk, name, optional } = lsbEntry(c);
    if (seen.has(bmk)) continue; // gleiche Liste auch auf Englisch/Französisch
    seen.add(bmk);
    out.push({ id: c.id, bmk, name: looksForeign(name) ? '' : name, wagon: c.wagon, area: c.area, group: c.group_name, optional });
  }
  return out;
}

// Fehler der Versorgung (nicht „Kurzschluss nach Versorgungsspannung“ – das ist ein Leitungsfehler)
const SUPPLY_RE = /Versorgungsspannung (fehlt|zu (niedrig|hoch)|unterhalb|oberhalb|ausserhalb)|Spannung ausserhalb|Unterspannung|Ueberspannung|Spannungsversorgung/i;

/** Schaltplanblatt über Stichworte des Kurztextes („Längengeber“, „Joystick“) – für Codes ohne Messstelle. */
function schematicPageByWords(db, model, document, shortText) {
  const words = searchWords(String(shortText || '').split(':').slice(-1)[0]).map((w) => w.replace(/["*^:()]/g, '')).filter(Boolean);
  if (!words.length) return null;
  const find = (match) => db.prepare(`SELECT p.id, p.sheet_key FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
    WHERE kb_pages_fts MATCH ? AND p.crane_model = ? AND p.document = ? ORDER BY rank LIMIT 1`).get(match, model, document);
  try {
    return find(words.map((w) => `"${w}"`).join(' ')) || (words.length > 1 ? find(`"${words[0]}"`) : null) || null;
  } catch {
    return null;
  }
}

/** Name und Bereich eines Bauteils aus der BMK-Liste (deutsche Zeile bevorzugt). */
function bmkInfo(db, model, bmk) {
  const rows = db.prepare(`SELECT * FROM kb_components WHERE crane_model = ? AND bmk IN (?, ?) AND (area IS NULL OR area != 'ADR')
    ORDER BY area IS NULL, id`).all(model, bmk, `${bmk}*`);
  if (!rows.length) return { name: null, area: null, in_bmk: false };
  const c = rows.find((r) => germanName(r)) ?? rows[0];
  const name = shortName(lsbPartName(c));
  return { name: looksForeign(name) ? germanName(c) : name, area: c.area, in_bmk: true };
}

const norm = (t) => String(t || '').toLowerCase().replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');

/**
 * Bauteile nach Übereinstimmung mit dem Signaltext ordnen: „STRASSENGANG VERTEILERGETRIEBE“
 * passt zu „Y64 3/2-Wegeventil, Verteilergetriebe Straßengang“ besser als zu Y65.
 * match = Anzahl gemeinsamer Wörter (ab 5 Buchstaben).
 */
export function rankParts(parts, text) {
  const words = [...new Set(norm(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 5))];
  const scored = parts.map((p, i) => {
    const name = norm(p.name);
    const tokens = new Set(name.split(/[^a-z0-9]+/));
    // Wortteil zählt (Querdifferentialsperre), ganzes Wort etwas mehr (Pumpe ≠ Pumpenstrom)
    return { ...p, match: words.filter((w) => name.includes(w)).length + 0.5 * words.filter((w) => tokens.has(w)).length, i };
  });
  return scored.sort((a, b) => b.match - a.match || a.i - b.i).map(({ i, ...p }) => p);
}

/** BMK-Beschreibungen sind manchmal mit Nachbarspalten verklebt: auf den Anfang kürzen. */
function shortName(name) {
  let n = String(name || '').replace(/\s*(liebherr Customer Service|Produced by:).*$/i, '').replace(/\s*•.*$/, '').trim();
  if (n.length > 70) n = `${n.slice(0, 70).replace(/[\s,;(]+\S*$/, '')} …`;
  return n;
}

/** Bauteile, Messpunkt und Schaltplan-Blatt zu einem Herstellereintrag (wie in der Fahrzeugakte). */
export function errorDetails(db, e, schematic = null, { withTrace = true, docs = null } = {}) {
  const bmkPage = bmkPageFinder(db, e.crane_model, bmkDocuments(docs, e.crane_model));
  const point = measuringPoint(e.long_text);
  const participant = lsbParticipant(e.short_text);
  const lsb = participant
    ? { ...participant, label: participant.bus_no ? `LSB${participant.bus_no} Adr. ${participant.address}` : `LSB${participant.bus} Adr. ${participant.address}`,
      components: lsbComponents(db, e.crane_model, participant) }
    : null;
  const refs = bmkRefs(`${e.short_text || ''} ${e.long_text || ''}`);
  const cond = [];
  const params = [e.crane_model];
  if (refs.length) {
    cond.push(`bmk IN (${inList(refs)})`);
    params.push(...refs);
  }
  if (e.lsb_key) {
    cond.push('lsb_key = ?');
    params.push(e.lsb_key);
  }
  const components = cond.length
    ? db.prepare(`SELECT * FROM kb_components WHERE crane_model = ? AND (${cond.join(' OR ')}) ORDER BY bmk LIMIT 8`).all(...params)
    : [];
  // Leitungsweg im Schaltplan des Modells (darauf beziehen sich Blatt und Feld im Fehlertext)
  // (bei fahrzeugeigener Fehlercodeliste auf den Plan dieses Fahrzeugs)
  const listOf = /^fehlercodeliste(-.+)$/.exec(e.source || '')?.[1];
  const plan = listOf && schematic?.model === e.crane_model && schematic.document === `schaltplan${listOf}`
    && hasSchematicIndex(db, e.crane_model, schematic.document) ? schematic.document : 'schaltplan';
  const trace = point && withTrace ? traceSignal(db, e.crane_model, point, plan) : null;
  if (trace) trace.parts = rankParts(trace.parts.map((p) => ({ ...p, ...bmkInfo(db, e.crane_model, p.bmk), kind: partKind(p.bmk) })),
    `${trace.label || ''} ${e.short_text || ''}`);
  if (trace) {
    for (const p of trace.parts) p.bmk_page = bmkPage(p.bmk);
  }
  if (lsb) {
    for (const c of lsb.components) {
      if (withTrace) c.page = partPage(db, e.crane_model, c.bmk, plan);
      c.bmk_page = bmkPage(c.bmk, c.wagon);
    }
  }
  // Sicherungen: zuerst aus der Sicherungsbelegung (Steuergerät, Ausgang, Verbraucher), dazu die im Stromkreis gezeichneten
  let fuses = [];
  if (withTrace) {
    const fuseCtx = {
      shortText: e.short_text,
      label: trace?.label,
      parts: [...(trace?.parts || []).map((p) => p.name || ''), ...(lsb?.components || []).map((c) => c.name || '')],
      supply: SUPPLY_RE.test(e.short_text || ''),
      lsbBus: lsb?.bus_no ?? null,
    };
    fuses = fusesFor(db, e.crane_model, fuseCtx, plan);
    // direkt in der Leitung gezeichnete Sicherung, wenn die Sicherungsbelegung nichts liefert
    for (const f of fuses.length ? [] : (trace?.fuses || []).filter((x) => x.via === 'leitung')) {
      if (!fuses.some((x) => x.bmk === f.bmk)) fuses.push({ bmk: f.bmk, rating: f.rating, colour: null, consumer: null, reason: f.via === 'leitung' ? 'leitung' : 'blatt', sheet_key: f.sheet_key ?? null });
    }
    fuses = fuses.slice(0, 3).map((f) => ({ ...f, name: bmkInfo(db, e.crane_model, f.bmk).name, bmk_page: bmkPage(f.bmk) }));
  }
  // Knopf „Schaltplan“: im fahrzeugeigenen Plan die Seite, auf der der Pin wirklich steht
  // (Blattnummern weichen dort ab), sonst das Blatt aus dem Fehlertext im Modell-Plan
  const own = schematic && schematic.model === e.crane_model && schematic.document !== plan ? schematic.document : null;
  let diagram = null;
  if (own && point && withTrace) diagram = traceSignal(db, e.crane_model, { ...point, sheet_key: null, field: null }, own)?.page_id ?? null;
  if (!diagram && !own && trace?.page_id) diagram = trace.page_id;
  if (!diagram && point?.sheet_key) {
    diagram = db.prepare('SELECT id FROM kb_pages WHERE crane_model = ? AND document = ? AND sheet_key = ? ORDER BY page_no LIMIT 1')
      .pluck().get(e.crane_model, own || plan, point.sheet_key) ?? null;
  }
  // Ohne Messstelle im Fehlertext (z. B. Demag „E502 Längengeber Teleskop defekt“): Blatt über Stichworte suchen
  let diagramByWord = null;
  if (!diagram && !point && withTrace && /^E\d{3}$/.test(e.code)) {
    diagramByWord = schematicPageByWords(db, e.crane_model, own || plan, e.short_text);
    diagram = diagramByWord?.id ?? null;
  }
  return {
    id: e.id, model: e.crane_model, code: e.code, short_text: e.short_text, long_text: e.long_text,
    connector: e.connector, sheet: e.sheet, lsb_address: e.lsb_address,
    measuring_point: point ? { ...point, bmk_page: bmkPage(point.component) } : null, diagram_page_id: diagram, lsb, trace, fuses,
    diagram_sheet: diagramByWord?.sheet_key ?? null, diagram_by_word: Boolean(diagramByWord),
    error_list_page: errorListPage(db, e.crane_model, e.code, errorListDocuments(docs, e.crane_model)),
    components: [
      ...components.filter((c, i) => components.findIndex((x) => x.bmk === c.bmk && x.wagon === c.wagon) === i)
        .map((c) => ({ id: c.id, bmk: c.bmk, name: componentName(components.find((x) => x.bmk === c.bmk && germanName(x)) ?? c), wagon: c.wagon, area: c.area, bmk_page: bmkPage(c.bmk, c.wagon) })),
      // Kennzeichen aus dem Fehlertext, die nicht in der Kran-BMK-Liste stehen, aber in einer anderen BMK-Liste
      // (z. B. Motorbauteile B713/Y731 in der Motor-BMK) – als Link auf deren Seite
      ...refs.filter((r) => !components.some((c) => c.bmk.replace(/\*$/, '') === r) && r !== point?.component)
        .map((r) => ({ bmk: r, page: bmkPage(r) })).filter((x) => x.page)
        .map((x) => ({ id: null, bmk: x.bmk, name: '', wagon: null, area: null, bmk_page: x.page })),
    ].slice(0, 8),
  };
}

/** Passende Seiten im Diagnosehandbuch des Modells (Stichwortsuche). Schulungsunterlagen haben eine eigene Rubrik. */
export function manualPages(db, model, shortText, limit = 3) {
  const words = searchWords(shortText).map((w) => w.replace(/["*^:()]/g, '')).filter(Boolean);
  if (!words.length) return [];
  const find = (match) => db.prepare(`
    SELECT p.id, p.document_title AS title, p.page_no
    FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
    WHERE kb_pages_fts MATCH ? AND p.crane_model = ? AND p.document IN (${inList(MANUAL_DOCS)})
    ORDER BY rank LIMIT ?`).all(match, model, ...MANUAL_DOCS, limit);
  try {
    let hits = find(words.map((w) => `"${w}"`).join(' '));
    if (!hits.length && words.length > 1) hits = find(`"${words[0]}"`);
    return hits;
  } catch {
    return []; // ungültige Suchanfrage – lieber keine Treffer als ein Fehler auf der Karte
  }
}

/** Erfahrungen der eigenen Werkstatt zu einem Code: erfasste Ursachen und Historie mit dem Code. */
export function experienceFor(db, model, code) {
  const findings = db.prepare(`
    SELECT f.cause, f.part, f.resolved FROM repair_findings f
    WHERE f.code = ? AND f.crane_model = ? ORDER BY f.created_at DESC`).all(code, model);
  const causes = new Map();
  for (const f of findings) {
    if (!f.cause) continue;
    const key = f.cause.trim().toLowerCase();
    const c = causes.get(key) ?? { cause: f.cause.trim(), count: 0, resolved: 0, parts: new Set() };
    c.count++;
    if (f.resolved === 1) c.resolved++;
    if (f.part) c.parts.add(f.part.trim());
    causes.set(key, c);
  }
  const history = db.prepare(`
    SELECT h.date, COALESCE(v.number, h.vehicle_number) AS vehicle_number, substr(h.description, 1, 400) AS description, h.parts
    FROM legacy_repairs h LEFT JOIN vehicles v ON v.file_key = h.vehicle_number
    WHERE h.description LIKE ? ORDER BY h.date DESC, h.id DESC LIMIT 5`).all(`%${code}%`);
  return {
    total: findings.length,
    causes: [...causes.values()].sort((a, b) => b.count - a.count).slice(0, 5)
      .map((c) => ({ cause: c.cause, count: c.count, resolved: c.resolved, parts: [...c.parts].slice(0, 3) })),
    history,
  };
}

/** Vollständige Karte zu einem Herstellereintrag. */
export function errorCard(db, e, schematic = null, { docs = null } = {}) {
  const details = errorDetails(db, e, schematic, { docs });
  const help = helpFor(e);
  // Schritte aus dem Schaltplan direkt nach den Herstellerschritten
  const extra = [fuseStep(details.fuses, help.types, details.lsb, e.short_text), ...schematicSteps(details.trace, details.measuring_point, help.types)]
    .filter(Boolean)
    .filter((t) => !help.checklist.some((c) => c.text === t)).map((text) => ({ text, source: 'schaltplan' }));
  if (extra.length) {
    const at = help.checklist.filter((c) => c.source === 'hersteller').length;
    help.checklist.splice(at, 0, ...extra);
  }
  return {
    ...details,
    help,
    manual_pages: manualPages(db, e.crane_model, e.short_text),
    experience: experienceFor(db, e.crane_model, e.code),
  };
}

/** Karte zu einem CCS-Code (Grove): es gibt keine Herstellerliste, die Deutung kommt aus Schaltplan und Einsatzberichten. */
export function ccsCard(db, model, code, schematic = null, { docs = null } = {}) {
  const ccs = ccsDetails(db, model, code, { schematic, docs });
  if (!ccs) return null;
  return {
    id: null, model, code, short_text: ccsTitle(ccs), long_text: null, connector: null, sheet: null, lsb_address: null,
    measuring_point: null, diagram_page_id: null, lsb: null, trace: null, fuses: ccs.fuses.slice(0, 6), diagram_sheet: null, diagram_by_word: false,
    error_list_page: ccs.manual, components: [], ccs,
    help: {
      title: ccsTitle(ccs), impact: null, reaction: null, service_ref: null, device: null, location: null, fault_class: null, fault_level: null,
      spn: null, fmi: null, fmi_text: null, types: [], checklist: ccsSteps(ccs), safety: SAFETY,
    },
    manual_pages: [],
    experience: experienceFor(db, model, code),
  };
}

/** Grove-Modell eines Fahrzeugs (für CCS-Codes) oder null. */
export const groveModel = (models) => models.find(isGrove) ?? null;

/** Hilfe nach Symptom und ähnliche Reparaturen zu den Meldungen eines Auftrags. */
export function symptomForOrder(db, orderId) {
  const v = db.prepare('SELECT v.* FROM orders o JOIN vehicles v ON v.id = o.vehicle_id WHERE o.id = ?').get(orderId);
  if (!v) return { symptom: null, similar: null };
  const text = db.prepare('SELECT description FROM reports WHERE order_id = ? ORDER BY created_at').pluck().all(orderId).join('\n');
  return symptomForText(db, v, text, { excludeOrder: orderId });
}

export function symptomForText(db, v, text, { excludeOrder = null } = {}) {
  const models = modelsForVehicle(v, kbModels(db));
  const docs = documentsForVehicle(db, v, models);
  const schematic = docs.find((d) => d.document.startsWith('schaltplan') && d.sheets > 0) || null;
  const ctx = { vehicle: v, models, docs, schematic };
  // Meldungen mit mehreren Punkten („- …“) einzeln auswerten, sonst vermischen sich die Wörter
  const items = text.split(/\n+/).map((l) => l.trim()).filter((l) => l.length >= 5).slice(0, 8);
  const many = items.length > 1;
  const uniq = (list, key) => [...new Map(list.map((x) => [x[key], x])).values()];
  const found = items.map((i) => symptomHelp(db, ctx, i, { limit: many ? 2 : 4 })).filter(Boolean);
  const symptom = found.length ? {
    signals: uniq(found.flatMap((f) => f.signals), 'key').slice(0, 6),
    components: uniq(found.flatMap((f) => f.components), 'bmk').slice(0, 6),
    messages: uniq(found.flatMap((f) => f.messages), 'title').slice(0, 4),
  } : null;
  const sims = items.map((i) => similarCases(db, ctx, i, { excludeOrder, limit: many ? 3 : 6 })).filter(Boolean);
  const cases = uniq(sims.flatMap((s) => s.cases), 'text').slice(0, 8);
  const sum = (k) => sims.reduce((n, s) => n + s[k], 0);
  return { symptom, similar: cases.length ? { cases, total: sum('total'), same_vehicle: sum('same_vehicle'), same_model: sum('same_model') } : null };
}

/** Karten zu allen Fehlercodes, die in den Meldungen eines Auftrags stehen (je Code ein Eintrag). */
export function errorCardsForOrder(db, orderId) {
  const v = db.prepare('SELECT v.id, v.number, v.name, v.type, v.kb_model FROM orders o JOIN vehicles v ON v.id = o.vehicle_id WHERE o.id = ?').get(orderId);
  if (!v) return [];
  const codes = codesInText(db.prepare('SELECT description FROM reports WHERE order_id = ? ORDER BY created_at').pluck().all(orderId).join(' '));
  if (!codes.length) return [];
  const models = modelsForVehicle(v, kbModels(db));
  if (!models.length) return [];
  const docs = documentsForVehicle(db, v, models);
  const schematic = docs.find((d) => d.document.startsWith('schaltplan') && d.sheets > 0) || null;
  const scope = errorScope(db, v, models);
  const rows = db.prepare(`SELECT * FROM kb_error_codes WHERE ${scope.sql} AND code IN (${inList(codes)})
    ORDER BY crane_model, id`).all(...scope.params, ...codes);
  const byCode = new Map();
  for (const r of rows) if (!byCode.has(r.code)) byCode.set(r.code, r);
  const grove = groveModel(models);
  const cards = codes.filter((c) => byCode.has(c) || (grove && parseCcs(c))).slice(0, 6)
    .map((c) => (byCode.has(c) ? errorCard(db, byCode.get(c), schematic, { docs }) : ccsCard(db, grove, c, schematic, { docs })));
  return markShared(cards);
}

/**
 * Mehrere Codes im Auftrag, die über denselben Zwischenstecker, dasselbe Bauteil oder dasselbe
 * Steuergerät laufen, haben oft eine gemeinsame Ursache – das steht dann auf jeder Karte.
 */
export function markShared(cards) {
  const uses = new Map();
  const add = (key, label, code) => {
    const u = uses.get(key) ?? { label, codes: new Set() };
    u.codes.add(code);
    uses.set(key, u);
  };
  for (const c of cards) {
    for (const p of c.trace?.plugs || []) add(`stecker:${p.plug}`, `Zwischenstecker ${p.plug}`, c.code);
    for (const p of c.trace?.parts || []) add(`teil:${p.bmk}`, `Bauteil ${p.bmk}${p.name ? ` (${p.name})` : ''}`, c.code);
    for (const p of c.ccs?.parts || []) add(`teil:${p.bmk}`, `Bauteil ${p.bmk}${p.name ? ` (${p.name})` : ''}`, c.code);
    if (c.ccs?.device) add(`ccs:${c.ccs.device}`, `Steuergerät ${c.ccs.device}`, c.code);
    for (const p of c.lsb?.components || []) add(`teil:${p.bmk}`, `Bauteil ${p.bmk}${p.name ? ` (${p.name})` : ''}`, c.code);
    for (const f of c.ccs ? [] : c.fuses || []) add(`sicherung:${f.bmk}`, `Sicherung ${f.bmk}${f.rating ? ` (${f.rating})` : ''}`, c.code);
    if (c.measuring_point?.component) add(`gerät:${c.measuring_point.component}.${c.measuring_point.connector}`, `Stecker ${c.measuring_point.component}.${c.measuring_point.connector}`, c.code);
  }
  for (const c of cards) {
    c.shared = [...uses.values()].filter((u) => u.codes.size > 1 && u.codes.has(c.code))
      .map((u) => ({ label: u.label, codes: [...u.codes].filter((x) => x !== c.code) })).slice(0, 3);
  }
  return cards;
}

/* -------------------------------------------------------- Erfahrung beim Abschluss */

const RESOLVED = { ja: 1, nein: 0, unbekannt: null };

export const NO_CODE = 'OHNE CODE';

/**
 * Angaben beim Abschluss prüfen: [{ code, cause, part, resolved: 'ja'|'nein'|'unbekannt' }].
 * Nur Codes aus den Meldungen des Auftrags; ganz leere Angaben werden übergangen.
 */
export function cleanFindings(raw, cards) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, 'Angaben zu den Fehlercodes sind ungültig.');
  const known = new Map(cards.map((c) => [c.code, c.model]));
  known.set(NO_CODE, null); // Auftrag ohne Fehlercode: Ursache zum Symptom
  const out = [];
  for (const f of raw.slice(0, 10)) {
    const code = String(f?.code || '').toUpperCase();
    if (!known.has(code)) throw new HttpError(400, `Fehlercode ${code || '(leer)'} gehört nicht zu diesem Auftrag.`);
    const cause = text(f.cause, 'Ursache', { max: 300 });
    const part = text(f.part, 'Getauschtes Teil', { max: 200 });
    const resolved = f.resolved == null || f.resolved === '' ? 'unbekannt' : oneOf(f.resolved, 'Fehler behoben', Object.keys(RESOLVED));
    if (!cause && !part && resolved === 'unbekannt') continue;
    out.push({ code, model: known.get(code), cause: cause || null, part: part || null, resolved: RESOLVED[resolved] });
  }
  return out;
}

export function saveFindings(db, orderId, userId, findings, now) {
  const st = db.prepare(`INSERT INTO repair_findings (order_id, code, crane_model, cause, part, resolved, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(order_id, code) DO UPDATE SET crane_model = excluded.crane_model, cause = excluded.cause, part = excluded.part,
      resolved = excluded.resolved, created_by = excluded.created_by, created_at = excluded.created_at`);
  for (const f of findings) st.run(orderId, f.code, f.model, f.cause, f.part, f.resolved, userId, now);
}

export function findingsForOrder(db, orderId) {
  return db.prepare(`SELECT f.code, f.cause, f.part, f.resolved, f.created_at, u.display_name AS created_by
    FROM repair_findings f JOIN users u ON u.id = f.created_by WHERE f.order_id = ? ORDER BY f.code`).all(orderId)
    .map((f) => ({ ...f, resolved: f.resolved === 1 ? 'ja' : f.resolved === 0 ? 'nein' : 'unbekannt' }));
}
