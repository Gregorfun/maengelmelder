// Hilfe nach Symptom („Schiebeholm hinten rechts fährt nicht aus“): passende Signale aus dem Schaltplan mit Bauteil,
// Anschluss, Sicherung, Blatt und Fehlercodes – dazu ähnliche Reparaturen aus Historie und Einsatzberichten.
// Nur Wortvergleich (Wortstämme, Umlaute, Synonyme, seltene Wörter zählen mehr); die Treffer sind Vorschläge.
import { bmkDocuments, bmkPageFinder } from './bmk-pages.js';
import { fusesFor } from './fuses.js';
import { germanName, looksForeign } from './german.js';
import { errorScope } from './legacy.js';
import { partKind, traceSignal } from './schematic.js';

export const norm = (t) => String(t || '').toLowerCase().replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');

const STOP = new Set(`aber alle auch beim bitte dann dass dem den der das des die dies diese doch durch ein eine einem einen einer eines
  fahrzeug kran geht gibt haben hat immer ist jetzt kann kein keine mehr mit nach nicht noch nur oder schon sehr seit sich sind und von vom
  war wenn werden wird zum zur ueber unter heute morgen gestern fehler defekt ohne funktion funktioniert stoerung sporadisch muss laeuft
  terminabsprache firma notwendig moeglich meldung anzeige zeigt kommt fest einmal wieder wegen bei fehlercode faehrt fahren service faellig
  probleme problem maengel mangel ern erneuert gewechselt repariert instand gesetzt kontrolliert geprueft`.split(/\s+/));

// Richtungswörter entscheiden zwischen ähnlichen Signalen, sind aber allein kein Treffer
const PAIRS = [['vorne', 'hinten'], ['links', 'rechts'], ['oben', 'unten'], ['ein', 'aus'], ['auf', 'ab'], ['heben', 'senken']];
const DIRECTION = new Map(PAIRS.flatMap(([a, b]) => [[a, b], [b, a]]));
const DIR_ALIAS = {
  vorn: 'vorne', vordere: 'vorne', vorderer: 'vorne', hintere: 'hinten', hinterer: 'hinten', linke: 'links', linker: 'links', linkes: 'links',
  rechte: 'rechts', rechter: 'rechts', rechtes: 'rechts', einfahren: 'ein', ausfahren: 'aus', hoch: 'auf', runter: 'ab', anheben: 'heben', absenken: 'senken',
};

// Werkstattwort → Wörter in Schaltplänen und BMK-Listen
const SYNONYMS = {
  abstuetzung: ['abstuetzzylinder', 'schiebeholm'], stuetze: ['abstuetzzylinder', 'schiebeholm'], stuetzen: ['abstuetzzylinder', 'schiebeholm'],
  holm: ['schiebeholm'], standheizung: ['zusatzheizung', 'heizung'], schwenkwerk: ['drehwerk', 'drehen'], schwenken: ['drehwerk', 'drehen'],
  winde: ['hubwerk'], hubwinde: ['hubwerk'], seilwinde: ['hubwerk'], hubwerk: ['winde'], adblue: ['harnstoff'], teleskop: ['teleskopieren', 'teleskopierzylinder'],
  ausleger: ['teleskopieren', 'wippen'], ueberhitzt: ['kuehlmitteltemperatur', 'kuehlmittel', 'luefter'], temperatur: ['kuehlmitteltemperatur'],
  licht: ['scheinwerfer', 'beleuchtung'], lampe: ['leuchte', 'scheinwerfer'], bremse: ['bremsdruck', 'betriebsbremse', 'feststellbremse'],
  handbremse: ['feststellbremse'], wischer: ['wischermotor', 'scheibenwischer'], klima: ['klimaanlage'], federung: ['achsfederung'],
  diff: ['querdifferential', 'laengsdifferential'], sperre: ['querdifferential', 'laengsdifferential'], rundumlicht: ['rundumkennleuchte'],
  differenzial: ['querdifferential', 'laengsdifferential'], zentralschmierung: ['schmierung'], gurt: ['gurtanlegekontrolle'],
};

const stem = (w) => w.replace(/(ungen|ung|en|er|es|em|e|n|s)$/, '');

/** Wörter eines Textes: { words: Wortstämme, dirs: Richtungen, alts: Wortstamm → Synonyme }. */
export function analyse(text) {
  const words = new Set();
  const dirs = new Set();
  const alts = new Map();
  for (const raw of norm(text).match(/[a-z0-9]+/g) || []) {
    const d = DIR_ALIAS[raw] ?? raw;
    if (DIRECTION.has(d)) {
      dirs.add(d);
      continue;
    }
    if (raw.length < 4 || STOP.has(raw)) continue;
    const w = stem(raw);
    if (w.length < 4) continue;
    words.add(w);
    for (const [k, list] of Object.entries(SYNONYMS)) {
      if (raw === k || (k.length >= 6 && raw.startsWith(k))) alts.set(w, [...(alts.get(w) || []), ...list.map(stem)]);
    }
  }
  return { words: [...words], dirs: [...dirs], alts };
}

/** Passt ein Wortstamm zu einem Wort der Gegenseite? Zusammensetzungen zählen (Kühlmittel ↔ Kühlmitteltemperatur). */
const fits = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)))
  || (Math.min(a.length, b.length) >= 6 && (a.includes(b) || b.includes(a)));

/** Texte nach Übereinstimmung ordnen: [{ i, score, hits }], seltene Wörter zählen mehr. */
function rank(query, entries) {
  const match = (q, e) => {
    if (e.words.some((w) => fits(q, w))) return 1;
    const i = (query.alts.get(q) || []).findIndex((s) => e.words.some((w) => fits(s, w)));
    return i < 0 ? 0 : i === 0 ? 0.9 : 0.6; // das erste Synonym ist das treffendste
  };
  const df = new Map();
  for (const e of entries) for (const q of query.words) if (match(q, e)) df.set(q, (df.get(q) || 0) + 1);
  const idf = (q) => Math.log(1 + entries.length / (1 + (df.get(q) || 0)));
  return entries.map((e, i) => {
    const hits = [];
    let score = 0;
    for (const q of query.words) {
      const m = match(q, e);
      if (!m) continue;
      hits.push(q);
      score += m * idf(q);
    }
    if (hits.length) for (const d of query.dirs) score += e.dirs.includes(d) ? 1 : e.dirs.includes(DIRECTION.get(d)) ? -2.5 : 0;
    return { i, score, hits };
  }).filter((x) => x.hits.length && x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i);
}

/** „TASTATUREINHEIT TASTATUREINHEIT HEIZUNG“ → jedes Wort einmal */
const tidy = (label) => [...new Set(String(label || '').split(' '))].join(' ');

/** Schaltplan, dessen Anschlüsse ausgewertet sind: der eigene des Fahrzeugs, sonst der des Modells. */
function planOf(db, schematic) {
  if (!schematic) return null;
  const has = db.prepare('SELECT 1 FROM kb_schematic_pins WHERE crane_model = ? AND document = ? LIMIT 1');
  return [schematic.document, 'schaltplan'].find((d) => has.get(schematic.model, d)) ?? null;
}

/** Prüfschritte zu einem Signal (ohne Fehlercode). */
function signalSteps(s) {
  const out = [];
  if (s.fuses.length) out.push(`Sicherung ${s.fuses.map((f) => `${f.bmk}${f.rating ? ` (${f.rating})` : ''}`).join(', ')} prüfen.`);
  const part = s.parts[0];
  if (part) out.push(`${part.bmk}${part.name ? ` (${part.name})` : ''}: Stecker abziehen, auf Feuchtigkeit, Korrosion und zurückgeschobene Pins prüfen.`);
  if (s.output) out.push(`Funktion auslösen und am Bauteil messen: Kommt das Signal „${s.label}“ an?`);
  out.push(`Am Steuergerät ${s.component}, Stecker ${s.connector} Pin ${s.pin} messen: Liegt das Signal dort an?`);
  for (const p of s.plugs.slice(0, 2)) out.push(`Zwischenstecker ${p.plug} Pin ${p.pin}${p.sheet_key ? ` (Blatt ${p.sheet_key})` : ''} prüfen.`);
  if (part) out.push(`${part.bmk} selbst prüfen (${/^Y/.test(part.bmk) ? 'Spulenwiderstand, Ventil klemmt' : /^[BS]/.test(part.bmk) ? 'Abstand, Einstellung, Signalwechsel' : 'Durchgang, Versorgung, Masse'}).`);
  return out.map((text) => ({ text, source: 'schaltplan' }));
}

/** Vorschläge zu einem Text. Ergebnis: { signals, components, messages } oder null. */
export function symptomHelp(db, { vehicle, models, docs, schematic }, text, { limit = 4 } = {}) {
  const query = analyse(text);
  if (!query.words.length || !models.length) return null;
  const doc = planOf(db, schematic);
  const model = schematic?.model ?? models[0];
  const signals = [];
  if (doc) {
    const rows = db.prepare(`SELECT tag, pin, signal, label FROM kb_schematic_pins
      WHERE crane_model = ? AND document = ? AND label IS NOT NULL AND tag GLOB '[A-Z]*.*' GROUP BY tag, pin`).all(model, doc);
    const ranked = rank(query, rows.map((r) => analyse(r.label)));
    const best = ranked[0]?.score ?? 0;
    const bmkPage = bmkPageFinder(db, model, bmkDocuments(docs, model));
    const compRows = db.prepare('SELECT * FROM kb_components WHERE crane_model = ? AND bmk IN (?, ?) ORDER BY area IS NULL, id');
    const comp = (bmk) => {
      const list = compRows.all(model, bmk, `${bmk}*`);
      return list.find((c) => germanName(c)) ?? list[0]; // dieselbe BMK steht oft in mehreren Sprachen da
    };
    const scope = errorScope(db, vehicle, [model]);
    const codes = db.prepare(`SELECT code, short_text FROM kb_error_codes WHERE ${scope.sql} AND (long_text LIKE ? OR long_text LIKE ?) ORDER BY code LIMIT 4`);
    const seen = new Set();
    for (const x of ranked) {
      if (signals.length >= limit || x.score < best * 0.7) break;
      const r = rows[x.i];
      const [component, connector] = r.tag.split('.');
      const label = tidy(r.label);
      const own = `${component}|${label}`;
      if (!connector || seen.has(own)) continue;
      const trace = traceSignal(db, model, { component, connector, pin: r.pin }, doc);
      if (!trace) continue;
      seen.add(own);
      let parts = trace.bus ? [] : trace.parts.filter((p) => p.bmk !== component);
      // Grove: Das Signal heißt wie das Bauteil (Y2304)
      if (!parts.length && /^[A-Z]{1,2}\d{3,5}[A-Z]?$/.test(r.signal || '')) parts = [{ bmk: r.signal, via: 'pin' }];
      // Geber, Ventil, Schalter vor Steuergeräten
      parts = [...parts].sort((a, b) => /^A\d/.test(a.bmk) - /^A\d/.test(b.bmk)).slice(0, 3).map((p) => {
        const c = comp(p.bmk);
        return { bmk: p.bmk, via: p.via, kind: partKind(p.bmk), name: c ? germanName(c) : '', area: c?.area ?? null, bmk_page: bmkPage(p.bmk) };
      });
      const known = codes.all(...scope.params, `%${r.tag}:${r.pin} %`, `%${r.tag}:${r.pin}`);
      const s = {
        key: `${r.tag}:${r.pin}`, model, document: doc, component, connector, pin: r.pin, signal: r.signal, label,
        output: /\.A\d/.test(r.signal || ''), parts, plugs: trace.plugs, sheet_key: trace.sheet_key, page_id: trace.page_id, marks: trace.marks, pages: trace.pages,
        // ohne Code wäre die Sicherung nur über Wörter geraten
        fuses: !known.length && doc && /^LT/.test(model) ? [] : fusesFor(db, model, { shortText: known[0]?.short_text ?? '', label, parts: parts.map((p) => p.name) }, doc).map((f) => ({ ...f, bmk_page: bmkPage(f.bmk) })),
        codes: known,
        hits: x.hits, strong: x.hits.length >= 2,
      };
      signals.push({ ...s, checklist: signalSteps(s) });
    }
    // Treffer mit Bauteil zuerst
    signals.sort((a, b) => (b.parts.length > 0) - (a.parts.length > 0));
  }
  // Bauteile der BMK-Liste (auch ohne Schaltplan-Signal)
  const shown = new Set(signals.flatMap((s) => s.parts.map((p) => p.bmk)));
  const marks = models.map(() => '?').join(',');
  const comps = db.prepare(`SELECT * FROM kb_components WHERE crane_model IN (${marks})`).all(...models);
  const cr = rank(query, comps.map((c) => analyse(`${germanName(c)} ${looksForeign(c.group_name) ? '' : c.group_name || ''}`)));
  const components = [];
  const finders = new Map();
  for (const x of cr) {
    if (components.length >= 5 || x.score < cr[0].score * 0.75) break;
    const c = comps[x.i];
    if (shown.has(c.bmk) || !germanName(c)) continue;
    shown.add(c.bmk);
    if (!finders.has(c.crane_model)) finders.set(c.crane_model, bmkPageFinder(db, c.crane_model, bmkDocuments(docs, c.crane_model)));
    components.push({ bmk: c.bmk, model: c.crane_model, name: germanName(c), area: c.area, kind: partKind(c.bmk), bmk_page: finders.get(c.crane_model)(c.bmk, c.wagon) });
  }
  // Grove: Meldungen der Kransteuerung
  const msgs = db.prepare(`SELECT title, remedy FROM kb_messages WHERE crane_model IN (${marks}) GROUP BY title`).all(...models);
  const mr = rank(query, msgs.map((m) => analyse(m.title)));
  const messages = mr.filter((x) => x.score >= mr[0].score * 0.8).slice(0, 3).map((x) => ({ title: msgs[x.i].title, remedy: msgs[x.i].remedy }));
  return signals.length || components.length || messages.length ? { signals, components, messages } : null;
}

const INSPECTION = /\bInsp\b|Gewechselt \||Erneuern \||\| ?Kontrolliert|Inspektion|UVV|Hauptuntersuchung/i;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)} …` : s);

/**
 * Ähnliche Reparaturen (Historie aller Fahrzeuge, Einsatzberichte, erfasste Ursachen), gleiches Fahrzeug und Modell zuerst.
 * Ergebnis: { cases: [...], total, same_vehicle, same_model } oder null.
 */
export function similarCases(db, { vehicle, models }, text, { excludeOrder = null, limit = 6 } = {}) {
  const query = analyse(text);
  if (!query.words.length) return null;
  const entries = [];
  const add = (e, line) => {
    const a = analyse(line);
    if (a.words.length && !/\|.*\|/.test(line)) entries.push({ ...e, text: clip(line.trim().replace(/^[-–•\s]+/, ''), 240), words: a.words, dirs: a.dirs });
  };
  const base = (n) => norm(n).replace(/[^a-z0-9]/g, '');
  const rows = db.prepare(`SELECT h.date, h.description, h.parts, h.vehicle_number, h.order_id, v.number, v.name, f.cause
    FROM legacy_repairs h LEFT JOIN vehicles v ON v.file_key = h.vehicle_number
    LEFT JOIN (SELECT order_id, group_concat(cause, '; ') AS cause FROM repair_findings WHERE cause IS NOT NULL GROUP BY order_id) f ON f.order_id = h.order_id`).all();
  for (const h of rows) {
    if (excludeOrder && h.order_id === excludeOrder) continue;
    if (INSPECTION.test(String(h.description || '').slice(0, 400))) continue;
    const e = {
      source: 'historie', date: h.date, vehicle: h.number ?? h.vehicle_number, same_vehicle: h.vehicle_number === vehicle.file_key,
      same_model: Boolean(h.name) && base(h.name) === base(vehicle.name), parts: h.parts, cause: h.cause,
    };
    if (h.order_id) add(e, h.description.replace(/\s*\n\s*/g, ' · '));
    else for (const line of String(h.description || '').split('\n')) add(e, line);
  }
  for (const c of db.prepare('SELECT * FROM kb_service_cases').all()) {
    add({ source: 'bericht', date: c.date, vehicle: c.vehicle_number, same_vehicle: c.vehicle_number === vehicle.number, same_model: models.includes(c.crane_model), parts: null, cause: null },
      `${c.problem ? `${c.problem} → ` : ''}${c.solution}`.replace(/\s*\n\s*/g, ' '));
  }
  const ranked = rank(query, entries).map((x) => ({ ...x, e: entries[x.i] }))
    .map((x) => ({ ...x, score: x.score * (x.e.same_vehicle ? 1.35 : x.e.same_model ? 1.2 : 1) })).sort((a, b) => b.score - a.score);
  // ein einzelnes häufiges Wort reicht nicht
  const need = Math.min(2, query.words.length);
  const good = ranked.filter((x) => x.hits.length >= need || (x.hits.some((h) => h.length >= 6) && x.score >= 3.5)).filter((x) => x.score >= ranked[0].score * 0.6);
  if (!good.length) return null;
  return {
    same_vehicle: good.filter((x) => x.e.same_vehicle).length,
    same_model: good.filter((x) => x.e.same_model && !x.e.same_vehicle).length,
    total: good.length,
    cases: good.slice(0, limit).map(({ e, hits }) => ({
      source: e.source, date: e.date, vehicle: e.vehicle, same_vehicle: e.same_vehicle, same_model: e.same_model, text: e.text,
      parts: e.parts ? clip(e.parts, 150) : null, cause: e.cause, hits,
    })),
  };
}
