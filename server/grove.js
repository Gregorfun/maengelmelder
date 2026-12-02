// Grove GMK: Reparaturhilfe zur Kransteuerung CCS.
// Fehlercodes haben vier Teile („6415.2.30.52“): laut Betriebsanleitung die fehlerhafte Komponente, die Fehlerart,
// die Steuereinheit, die den Fehler erkannt hat, und den Index in der Fehlergruppe. Eine Liste dazu gibt es vom
// Hersteller nicht. Die Steuereinheit ist über ihre Nummer im Schaltplan zu finden (30 → IOL30); Bauteil und
// Lösung kommen aus gelösten Fällen (Einsatzberichte, Tabelle kb_service_cases).
// Schaltplan: Index aus scripts/grove-index.py (Signal am Steuergeräte-Pin = Kennzeichen des Bauteils).
import { bmkPageFinder, bmkDocuments } from './bmk-pages.js';
import { CCS_ONE } from './ccs-code.js';
import { partKind } from './schematic.js';


export const isGrove = (model) => /^GMK/i.test(model || '');

/** „6415.2.30.52“ → { component, kind, unit, index } oder null. */
export function parseCcs(code) {
  const m = CCS_ONE.exec(String(code || '').trim());
  return m ? { component: m[1], kind: m[2], unit: Number(m[3]), index: m[4] } : null;
}

// Fehlerarten, soweit sie in Einsatzberichten im Klartext vorkommen (nicht vom Hersteller bestätigt)
const KIND_TEXT = { 2: 'Kabelbruch / Unterbrechung', 7: 'Sensorwert außerhalb des Messbereichs' };

const DEVICE_NAME = { 10: 'CCM10', 11: 'CCM11', 20: 'IOS20', 21: 'IOS21', 22: 'IOS22', 30: 'IOL30', 31: 'IOL31', 32: 'IOL32', 33: 'IOL33', 34: 'IOL34', 36: 'IOL36' };

/** Steuergerät zur Nummer der Steuereinheit. */
export const deviceOfUnit = (unit) => DEVICE_NAME[unit] || null;

const planDocument = (schematic, model) => (schematic?.model === model ? schematic.document : 'schaltplan');

/** Anschluss eines Bauteils am Steuergerät: [{ device, plug, pin, page_id, sheet_key, field, label }]. */
export function pinsOfPart(db, model, bmk, document) {
  return db.prepare(`SELECT s.base AS device, s.tag, s.pin, s.field, s.label, p.id AS page_id, p.sheet_key
    FROM kb_schematic_pins s JOIN kb_pages p ON p.crane_model = s.crane_model AND p.document = s.document AND p.page_no = s.page_no
    WHERE s.crane_model = ? AND s.document = ? AND s.signal = ? ORDER BY s.page_no, s.x LIMIT 4`).all(model, document, bmk)
    .map(({ tag, ...r }) => ({ ...r, plug: tag.split('.')[1] }));
}

/** Seite im Schaltplan, auf der ein Kennzeichen gezeichnet ist. */
export function planPage(db, model, document, tag) {
  const r = db.prepare(`SELECT p.id AS page_id, p.sheet_key, t.field FROM kb_schematic_tags t
    JOIN kb_pages p ON p.crane_model = t.crane_model AND p.document = t.document AND p.page_no = t.page_no
    WHERE t.crane_model = ? AND t.document = ? AND t.tag = ? ORDER BY t.page_no LIMIT 1`).get(model, document, tag);
  return r || null;
}

const ZONE_SIDE = { L: 'links', M: 'Mitte', R: 'rechts' };

/**
 * Lage am Kran aus den Blättern „Anlagenkennzeichnung“: { page_id, sheet_key, place } oder null.
 * Bereiche „UL1“ … „UR5“: Unterwagen links/Mitte/rechts, von vorn gezählt.
 */
export function locationOf(db, model, document, bmk) {
  const r = planPage(db, model, document, `@${bmk}`);
  if (!r) return null;
  const z = /^U([LMR])(\d)$/.exec(r.field || '');
  return { page_id: r.page_id, sheet_key: r.sheet_key, place: z ? `${r.field} – Unterwagen ${ZONE_SIDE[z[1]]}, Abschnitt ${z[2]} von vorn` : `Feld ${r.field}` };
}

/** Bauteil mit Bezeichnung, Anschluss und Seiten. */
export function groveParts(db, model, bmks, { document, docs }) {
  const page = bmkPageFinder(db, model, bmkDocuments(docs, model));
  const comp = db.prepare('SELECT * FROM kb_components WHERE crane_model = ? AND bmk = ? ORDER BY id LIMIT 1');
  return bmks.map((bmk) => {
    const c = comp.get(model, bmk);
    const pins = pinsOfPart(db, model, bmk, document);
    return {
      bmk, name: c?.title || null, area: c?.group_name || null, kind: partKind(bmk), known: Boolean(c), pins,
      page: pins[0] ? { page_id: pins[0].page_id, sheet_key: pins[0].sheet_key } : planPage(db, model, document, bmk),
      bmk_page: page(bmk),
      location: locationOf(db, model, document, bmk),
    };
  });
}

/** Sicherungen eines Steuergeräts aus der Sicherungstabelle der Betriebsanleitung („Steuereinheit UB 1 IOL 32“). */
export function deviceFuses(db, model, device) {
  const m = /^([A-Z]+)(\d+)$/.exec(device || '');
  if (!m) return [];
  const re = new RegExp(`\\b${m[1]}\\s?${m[2]}\\b`, 'i');
  return db.prepare(`SELECT fuse, rating, consumer, page_no FROM kb_fuse_assignments WHERE crane_model = ? AND document LIKE 'betriebsanleitung%' ORDER BY id`)
    .all(model).filter((f) => re.test(f.consumer))
    .map((f) => ({ bmk: f.fuse, rating: f.rating ? `${f.rating} A` : null, consumer: f.consumer, reason: 'anleitung' }));
}

/** Fehlerfälle aus den Einsatzberichten: gleicher Code zuerst eigenes Modell, sonst andere GMK. */
export function serviceCases(db, { code = null, component = null, bmk = null, limit = 6 }) {
  const cond = [];
  const params = [];
  if (code) { cond.push('codes LIKE ?'); params.push(`% ${code} %`); }
  if (component) { cond.push('codes LIKE ?'); params.push(`% ${component}.%`); }
  if (bmk) { cond.push('bmks LIKE ?'); params.push(`% ${bmk} %`); }
  if (!cond.length) return [];
  return db.prepare(`SELECT id, vehicle_number, crane_model, date, report_no, codes, bmks, problem, solution FROM kb_service_cases
    WHERE ${cond.join(' OR ')} ORDER BY date DESC, id DESC LIMIT ?`).all(...params, limit)
    .map((c) => ({ ...c, codes: c.codes.trim() ? c.codes.trim().split(' ') : [], bmks: c.bmks.trim() ? c.bmks.trim().split(' ') : [] }));
}

/** Alle Codes, zu denen es Einsatzberichte gibt. */
export function knownCcsCodes(db) {
  const out = new Map();
  for (const s of db.prepare(`SELECT codes FROM kb_service_cases WHERE codes <> ' ' ORDER BY date DESC`).pluck().all()) {
    for (const c of s.trim().split(' ')) out.set(c, (out.get(c) || 0) + 1);
  }
  return out;
}

/** Besondere Meldungen, die in der Betriebsanleitung aufgelistet sind (nach Demontage von Stützträgern). */
function manualPage(db, model, code) {
  try {
    const rows = db.prepare(`SELECT p.id, p.page_no, p.document_title AS title, p.text FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
      WHERE kb_pages_fts MATCH ? AND p.crane_model = ? AND p.document LIKE 'betriebsanleitung%' ORDER BY p.page_no LIMIT 3`).all(`"${code}"`, model);
    const r = rows.find((x) => x.text.includes(code));
    return r ? { page_id: r.id, page_no: r.page_no, title: r.title, original: false, harmless: /Demontage von Stütz/i.test(r.text.replace(/-\s*\n/g, '').replace(/\s+/g, ' ')) } : null;
  } catch {
    return null;
  }
}

/**
 * Deutung eines CCS-Codes.
 * Ergebnis: { component, kind, kind_text, unit, device, device_page, parts, device_parts, cases, similar, manual, fuses }
 */
export function ccsDetails(db, model, code, { schematic = null, docs = null } = {}) {
  const ccs = parseCcs(code);
  if (!ccs) return null;
  const document = planDocument(schematic, model);
  const device = deviceOfUnit(ccs.unit);
  const cases = serviceCases(db, { code });
  const similar = cases.length ? [] : serviceCases(db, { component: ccs.component }).filter((c) => !c.codes.includes(code));
  // Bauteile aus den Fällen, häufigste zuerst; an diesem Steuergerät angeschlossene vor anderen
  const count = new Map();
  for (const c of [...cases, ...similar]) for (const b of c.bmks) count.set(b, (count.get(b) || 0) + 1);
  const parts = groveParts(db, model, [...count.keys()], { document, docs })
    .map((p) => ({ ...p, count: count.get(p.bmk), confirmed: Boolean(device && p.pins.some((x) => x.device === device)) }))
    .sort((a, b) => b.confirmed - a.confirmed || b.count - a.count);
  const top = parts[0];
  // Nebenbauteile eines Falls nur behalten, wenn sie so oft wie das erste genannt sind
  const main = top ? parts.filter((p) => p === top || (p.count >= top.count && p.confirmed === top.confirmed)) : [];
  const others = parts.filter((p) => !main.includes(p));
  const deviceParts = device ? db.prepare(`SELECT DISTINCT s.signal AS bmk, s.tag, s.pin, s.label, p.id AS page_id, p.sheet_key FROM kb_schematic_pins s
    JOIN kb_pages p ON p.crane_model = s.crane_model AND p.document = s.document AND p.page_no = s.page_no
    WHERE s.crane_model = ? AND s.document = ? AND s.base = ? AND s.signal IS NOT NULL ORDER BY s.signal LIMIT 80`).all(model, document, device) : [];
  const name = db.prepare('SELECT title FROM kb_components WHERE crane_model = ? AND bmk = ? LIMIT 1').pluck();
  return {
    ...ccs, kind_text: KIND_TEXT[ccs.kind] || null, device,
    device_location: device ? locationOf(db, model, document, device) : null,
    device_page: device ? planPage(db, model, document, device) : null,
    parts: main, other_parts: others.slice(0, 4),
    device_parts: deviceParts.map((d) => ({ bmk: d.bmk, name: name.get(model, d.bmk) || d.label || '', plug: d.tag.split('.')[1], pin: d.pin, page_id: d.page_id, sheet_key: d.sheet_key })),
    cases, similar, manual: manualPage(db, model, code),
    fuses: device ? deviceFuses(db, model, device) : [],
  };
}

/** Prüfschritte zu einem CCS-Code. */
export function ccsSteps(d) {
  const steps = [];
  const add = (text, source = 'schaltplan') => steps.push({ text, source });
  if (d.manual?.harmless) add('Sind Stützträger demontiert? Dann ist die Meldung normal und verschwindet nach der Montage (Betriebsanleitung)', 'hersteller');
  add('Alle angezeigten Codes notieren, quittieren und prüfen, ob der Code sofort wiederkommt', 'standard');
  for (const p of d.parts.slice(0, 2)) {
    const what = `${p.bmk}${p.name ? ` (${p.name})` : ''}`;
    const pin = p.pins.find((x) => x.device === d.device) || p.pins[0];
    add(`Stecker an ${what} abziehen: Wasser, Korrosion, fehlende Dichtung, verbogene Kontakte?`, 'standard');
    if (/^Y/.test(p.bmk)) add(`Spulenwiderstand von ${what} messen und mit einem baugleichen Ventil vergleichen (hochohmig = Spule defekt)`, 'standard');
    else if (/^[SB]/.test(p.bmk)) add(`Versorgung und Signal am Sensor ${what} messen, Einstellung bzw. Abgleich prüfen`, 'standard');
    if (pin) add(`Leitung durchmessen (Zündung aus, Stecker ab): ${pin.device} Stecker ${pin.plug} Pin ${pin.pin} → ${p.bmk}${pin.sheet_key ? ` (Blatt ${pin.sheet_key}, Feld ${pin.field})` : ''}`);
  }
  if (d.cases.length && !d.parts.length) add('Lösungen aus den Einsatzberichten oben der Reihe nach prüfen', 'standard');
  if (!d.parts.length && d.device) add(`Stecker an ${d.device} prüfen und die angeschlossenen Bauteile (Liste unten) nach dem betroffenen Bauteil durchsehen`);
  if (d.fuses.length) {
    const groups = [...new Set(d.fuses.map((f) => f.bmk))];
    const place = /\((Krankabine|Unterwagen)\)$/.exec(d.fuses[0].consumer)?.[1];
    add(`Versorgung von ${d.device} prüfen: Sicherung${groups.length > 1 ? 'en' : ''} ${groups.join(', ')}${place ? ` (${place})` : ''}`, 'hersteller');
  }
  if (d.device) add(`Erst wenn Bauteil, Stecker und Leitung in Ordnung sind: ${d.device} in Betracht ziehen`, 'standard');
  return steps;
}

/** Zeilentitel einer Karte: „Y2304 – Drehwerksbremse Lösen: Kabelbruch / Unterbrechung“. */
export function ccsTitle(d) {
  const p = d.parts[0];
  const what = p ? `${p.bmk}${p.name ? ` – ${p.name}` : ''}` : d.device ? `CCS-Fehler, erkannt von ${d.device}` : 'CCS-Fehler';
  return `${p && !d.cases.length ? 'Vermutlich ' : ''}${what}${d.kind_text && (p || d.cases.length) ? `: ${d.kind_text}` : ''}`;
}

/* ------------------------------------------------------------ Warn- und Störmeldungen → Bauteile */

// Meldung (Titel) → Kennzeichen. Nur Bauteile, die im Plan des Modells wirklich vorkommen, werden angezeigt;
// die Bedeutung der Kennzeichen ist in den Plänen von 4080 L, 5120 L und 5150 XL gleich.
const MESSAGE_PARTS = [
  [/^Kühlflüssigkeitsstand/i, ['S0291Q']],
  [/^Kraftstoff-Tank/i, ['S0209Q', 'S0215Q']],
  [/Luftfilter wechseln/i, ['S0203P']],
  [/^Luftansaugsperre/i, ['Y0206', 'A0205']],
  [/^Vorratsdruck|^Bremskreisdruck/i, ['S4120P']],
  [/^Verteilergetriebe Öldruck/i, ['S4127P']],
  [/^Verteilergetriebe nicht im Kranbetrieb/i, ['S4125M', 'S4110M', 'S4128T', 'Y4125', 'Y4126']],
  [/^Hydrauliköl (zu heiß|wird)|^Hydrauliköltemperatur/i, ['S0143T', 'M0201', 'M0202']],
  [/^Hydraulikölfilter/i, ['S0102P', 'S0109P', 'S0210P']],
  [/^Winkelgetriebe Öl/i, ['S0204T', 'S4129Q', 'M4101']],
  [/^Lenkkreis Filter/i, ['S4901P', 'S4902P', 'S4903P']],
  [/^Not-Aus-Schalter/i, ['S3709', 'S3601', 'S3602']],
  [/Seitenneigung/i, ['A4401']],
  [/Betriebsdruck Federung/i, ['S4320P', 'S4321P', 'S4322P', 'S4323P']],
  [/^Gegengewicht - Vorspann/i, ['S2201P', 'S2204P']],
  [/^Abweichung Gegengewicht/i, ['A2201', 'A2202']],
  [/^Abweichung Stützbasis/i, ['S4401L', 'S4402L', 'S4403L', 'S4404L']],
  [/^Stützdruck zu gering/i, ['S4405P', 'S4406P', 'S4407P', 'S4408P']],
  [/^Oberwagenverriegelung/i, ['S2311N', 'S2312N', 'Y2311', 'Y2312']],
  [/^Windmesser/i, ['M3709', 'A3709']],
  [/^Klappspitze/i, ['S2405N']],
  [/^Heizung -\s?Tank/i, ['S3401Q']],
  [/^Teleskopierwerk – Druck/i, ['S2103P']],
  [/^Unbekannte Teleskopierung|^Teleskopierzylinder - Endlage/i, ['S2110N', 'S2111N', 'S2112N', 'S2113N', 'S2114N', 'S2115N']],
  [/^Hubendschalter/i, ['S3703M', 'S3704M']],
  [/^Sitzkontaktschalter/i, ['S3701']],
  [/^Lastmomentberechnung|^Wippzylinder – Druck|^Spitzenausleger nicht wippbar/i, ['A3701', 'A3702', 'A3703']],
  [/zulässiger Drehwinkel|^Drehbereich/i, ['A3706']],
  [/^Hubseilwegbegrenzung/i, ['A1101', 'A1201']],
  [/^Kopfstück|^Zusatzrollenkopf/i, ['S2407N']],
  [/^Zentralschmieranlage Unterwagen/i, ['A0201']],
  [/^Zentralschmieranlage Oberwagen/i, ['A0102']],
  [/^Demontierbarer Stützkasten/i, ['H0323', 'H0324', 'H0329', 'H0330']],
];

/** Bauteile zu einer Meldung (leer, wenn keine eindeutige Zuordnung bekannt ist). */
export function messageParts(db, model, title, { schematic = null, docs = null } = {}) {
  const hit = MESSAGE_PARTS.find(([re]) => re.test(title || ''));
  if (!hit || !isGrove(model)) return [];
  return groveParts(db, model, hit[1], { document: planDocument(schematic, model), docs })
    .filter((p) => p.known)
    .map((p) => ({ ...p, fuses: p.pins[0] ? deviceFuses(db, model, p.pins[0].device).slice(0, 4) : [] }));
}

/* ------------------------------------------------------------ Import */

/** Bauteile eines Modells aus dem Schaltplan-Index ersetzen (mehrere Pläne eines Modells werden zusammengeführt). */
export function importGroveComponents(db, docs) {
  const byModel = new Map();
  for (const d of docs) {
    const m = byModel.get(d.crane_model) ?? new Map();
    for (const c of d.components || []) if (!m.has(c.bmk) || (!m.get(c.bmk).title && c.title)) m.set(c.bmk, c);
    byModel.set(d.crane_model, m);
  }
  const ins = db.prepare(`INSERT INTO kb_components (crane_model, wagon, bmk, area, group_name, title, description, source) VALUES (?,?,?,?,?,?,?,'grove-schaltplan')`);
  const counts = {};
  db.transaction(() => {
    for (const [model, comps] of byModel) {
      db.prepare(`DELETE FROM kb_components WHERE crane_model = ? AND source = 'grove-schaltplan'`).run(model);
      for (const c of comps.values()) {
        const wagon = / UW$|Fahrerhaus|^E\. - Lenkung|Lenkung|Niveau|Abstütz|Fahrantrieb/.test(c.area || '') ? 'unterwagen' : 'oberwagen';
        ins.run(model, wagon, c.bmk, c.area || null, c.area || null, c.title || '', [c.title, c.title_en].filter(Boolean).join('\n'));
      }
      counts[model] = comps.size;
    }
  })();
  return counts;
}

/**
 * Sicherungstabellen der Betriebsanleitung: „F2/1 15 Steuereinheit UB 1 IOL 32“, beim 4080 L auch „F24 15 …“.
 * Ober- und Unterwagen haben gleichnamige Sicherungen, deshalb steht der Ort in Klammern dahinter.
 */
export function parseFuseTable(text) {
  if (!/Bezeichnung\s+Stärke/i.test(text || '')) return [];

  const place = /Sicherungen in der Krankabine/i.test(text) ? 'Krankabine' : /Sicherungen am Unterwagen/i.test(text) ? 'Unterwagen' : null;
  const out = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    const m = /^([A-Z]\d{1,2}(?:\/\d{1,2})?) (\d{1,3}(?:,\d)?|[–-])(?: (.*))?$/.exec(line);
    if (m) {
      cur = { fuse: m[1], rating: /\d/.test(m[2]) ? m[2] : null, consumer: m[3] || '' };
      out.push(cur);
    } else if (cur && !cur.consumer.endsWith(')') && /^(Klemme|Steuereinheit|Luft-|Wasser-|Warn|Überw|Neigung|[A-ZÄÖÜ][a-zäöü]+[ -])/.test(line) && !/^(Bezeichnung|Betriebs|Beachten|Sicherung|Zusatzausr)/.test(line)) {
      if (cur.consumer.length < 90) cur.consumer = `${cur.consumer}; ${line}`.replace(/^; /, '');
    } else {
      cur = null;
    }
  }
  return out.filter((f) => f.consumer && !/^frei\b/i.test(f.consumer))
    .map((f) => ({ ...f, consumer: `${f.consumer.slice(0, 110)}${place ? ` (${place})` : ''}` }));
}

export function importGroveFuses(db, model) {
  const ins = db.prepare('INSERT INTO kb_fuse_assignments (crane_model, document, page_no, fuse, rating, colour, consumer) VALUES (?,?,?,?,?,NULL,?)');
  let n = 0;
  db.transaction(() => {
    db.prepare(`DELETE FROM kb_fuse_assignments WHERE crane_model = ? AND document LIKE 'betriebsanleitung%'`).run(model);
    const seen = new Set();
    for (const p of db.prepare(`SELECT document, page_no, text FROM kb_pages WHERE crane_model = ? AND document LIKE 'betriebsanleitung%' ORDER BY document, page_no`).all(model)) {
      for (const f of parseFuseTable(p.text)) {
        if (seen.has(`${f.fuse}|${f.consumer}`)) continue;
        seen.add(`${f.fuse}|${f.consumer}`);
        ins.run(model, p.document, p.page_no, f.fuse, f.rating, f.consumer);
        n++;
      }
    }
  })();
  return n;
}

/** Fälle aus den Einsatzberichten komplett ersetzen (codes/bmks mit Leerzeichen umschlossen, für die Suche). */
export function importServiceCases(db, rows) {
  const ins = db.prepare(`INSERT INTO kb_service_cases (vehicle_number, crane_model, date, report_no, codes, bmks, problem, solution) VALUES (?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    db.prepare('DELETE FROM kb_service_cases').run();
    for (const r of rows) ins.run(r.vehicle_number ?? null, r.crane_model ?? '', r.date ?? null, r.report_no ?? null, ` ${(r.codes || []).join(' ')} `.replace(/^ {2}$/, ' '), ` ${(r.bmks || []).join(' ')} `.replace(/^ {2}$/, ' '), r.problem || '', r.solution || '');
  })();
  return rows.length;
}
