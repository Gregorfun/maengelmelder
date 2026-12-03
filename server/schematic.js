// Schaltplan-Auswertung: vom Steckerpin im Fehlertext („A44.X3:6 U-106.F2“) über die Leitung
// im Schaltplan bis zum Bauteil. Grundlage ist der Index aus scripts/schaltplan-index.py
// (Tabellen kb_schematic_pins/_wires/_tags): Pin-Nummern stehen im Plan neben senkrechten
// Leitungen; Pins an derselben Leitung gehören zusammen, und über Zwischenstecker (gleiches
// Kennzeichen und gleicher Pin auf einem anderen Blatt) geht es weiter.

const PLUG_RE = /^X[A-Z]?\d/;
const CABLE_RE = /^W\d/;
const BUS_RE = /LSB|CAN/i;
const MAX_PAGES = 6;
const MAX_PLUG_HOPS = 2; // Steuergerät → Stecker → Stecker → Bauteil; mehr führt meist in Verteiler
const GROUND_RE = /^MSP\d|^MP\d/; // Masse-Stützpunkte sind keine Bauteile
const FUSE_RE = /^F\d{1,4}$/;
const MAX_PINS = 60;
const TERMINAL_RE = /^[BEHMNSY]\d/; // Geber, Ventil, Schalter, Motor, Leuchte: hier endet der Leitungsweg

/** Art eines Bauteils nach dem Kennbuchstaben (IEC 81346 / Liebherr-Praxis). */
export const PART_KINDS = {
  A: 'Steuergerät / Baugruppe', B: 'Geber / Sensor', E: 'Leuchte / Heizung', F: 'Sicherung', G: 'Batterie / Generator',
  H: 'Meldeleuchte / Hupe', K: 'Relais', M: 'Motor', N: 'Geber / Messwandler', P: 'Anzeige', R: 'Widerstand',
  S: 'Schalter / Taster', U: 'Wandler', V: 'Diode', Y: 'Ventil / Magnet',
};

export function partKind(bmk) {
  return PART_KINDS[String(bmk || '').charAt(0)] || null;
}

const baseOf = (tag) => String(tag).split('.')[0];

/** Gibt es zu diesem Modell einen Schaltplan-Index? */
export function hasSchematicIndex(db, model, document = 'schaltplan') {
  return !!db.prepare('SELECT 1 FROM kb_schematic_pins WHERE crane_model = ? AND document = ? LIMIT 1').get(model, document);
}

function sheetKeys(db, model, document) {
  const rows = db.prepare('SELECT page_no, sheet_key, id FROM kb_pages WHERE crane_model = ? AND document = ?').all(model, document);
  return new Map(rows.map((r) => [r.page_no, r]));
}

/**
 * Pin im Schaltplan suchen. Gleiches Blatt wie im Fehlertext zuerst, dann ein Eintrag mit
 * Signalname (Steuergeräteseite), sonst der erste.
 */
function findStart(db, model, document, point, pages) {
  const rows = db.prepare(`SELECT * FROM kb_schematic_pins WHERE crane_model = ? AND document = ? AND tag = ? AND pin = ?
    ORDER BY page_no, y`).all(model, document, `${point.component}.${point.connector}`, point.pin);
  if (!rows.length) return null;
  const score = (r) => (point.sheet_key && pages.get(r.page_no)?.sheet_key === point.sheet_key ? 4 : 0)
    + (point.field && r.field === point.field ? 1 : 0) + (r.signal ? 2 : 0);
  return rows.reduce((best, r) => (score(r) > score(best) ? r : best));
}

/** Alle Pins, die über Leitung und Zwischenstecker mit dem Startpin verbunden sind. */
function connected(db, model, document, start, followPlugs, sheets) {
  // Steckernamen wiederholen sich zwischen Ober- und Unterwagen: nur im selben Wagen weiter
  const wagon = (pageNo) => (sheets.get(pageNo)?.sheet_key || '').charAt(0);
  const startWagon = wagon(start.page_no);
  const onWire = db.prepare('SELECT * FROM kb_schematic_pins WHERE crane_model = ? AND document = ? AND page_no = ? AND wire = ?');
  const onPlug = db.prepare('SELECT * FROM kb_schematic_pins WHERE crane_model = ? AND document = ? AND base = ? AND pin = ?');
  const seen = new Set([start.id]);
  const out = [start];
  const pages = new Set([start.page_no]);
  const hops = new Map([[start.id, 0]]);
  const queue = [start];
  while (queue.length && out.length < MAX_PINS) {
    const p = queue.shift();
    const hop = hops.get(p.id);
    const next = [];
    if (p.wire != null) next.push(...onWire.all(model, document, p.page_no, p.wire).map((n) => [n, hop]));
    // XM… sind Masseverteiler – darüber hängt fast alles zusammen
    if (followPlugs && PLUG_RE.test(p.base) && !/^XM\d/.test(p.base) && hop < MAX_PLUG_HOPS) {
      next.push(...onPlug.all(model, document, p.base, p.pin).map((n) => [n, hop + 1]));
    }
    for (const [n, h] of next) {
      if (seen.has(n.id)) continue;
      if (startWagon && wagon(n.page_no) && wagon(n.page_no) !== startWagon) continue;
      if (!pages.has(n.page_no)) {
        if (pages.size >= MAX_PAGES) continue;
        pages.add(n.page_no);
      }
      seen.add(n.id);
      hops.set(n.id, h);
      out.push(n);
      queue.push(n);
    }
  }
  // Ist ein Bauteil erreicht, führen weitere Sprünge über gleichnamige Stecker nur zu Nachbarn und Varianten
  const reached = Math.min(...out.filter((p) => p.base !== start.base && TERMINAL_RE.test(p.base)).map((p) => hops.get(p.id)));
  return Number.isFinite(reached) ? out.filter((p) => hops.get(p.id) <= reached) : out;
}

/** Bauteile an den Enden der benutzten Leitungen (Kennzeichen in der Nähe des Leitungsendes). */
function partsAtWireEnds(db, model, document, pins, exclude) {
  const wireRow = db.prepare('SELECT * FROM kb_schematic_wires WHERE crane_model = ? AND document = ? AND page_no = ? AND wire = ?');
  const near = db.prepare(`SELECT tag, x, y FROM kb_schematic_tags WHERE crane_model = ? AND document = ? AND page_no = ?
    AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?`);
  const found = [];
  const done = new Set();
  for (const p of pins) {
    if (p.wire == null || done.has(`${p.page_no}:${p.wire}`)) continue;
    done.add(`${p.page_no}:${p.wire}`);
    const w = wireRow.get(model, document, p.page_no, p.wire);
    if (!w) continue;
    for (const y of [w.y0, w.y1]) {
      const tags = near.all(model, document, p.page_no, w.x - 60, w.x + 60, y - 40, y + 40)
        .filter((t) => !t.tag.includes('.') && !PLUG_RE.test(t.tag) && !CABLE_RE.test(t.tag) && !GROUND_RE.test(t.tag)
          && !FUSE_RE.test(t.tag) && !exclude.has(t.tag));
      if (!tags.length) continue;
      const t = tags.reduce((a, b) => (Math.abs(b.x - w.x) + Math.abs(b.y - y) < Math.abs(a.x - w.x) + Math.abs(a.y - y) ? b : a));
      found.push(t.tag);
    }
  }
  return found;
}

/**
 * Leitungsweg zu einem Messpunkt aus dem Fehlertext.
 * point: { component, connector, pin, sheet_key, field } (aus measuringPoint)
 * Ergebnis: Signalname und Klartext am Steuergerät, Zwischenstecker, Kabel, Bauteile und die
 * Seite, auf der der Pin im Plan steht – oder null, wenn der Pin nicht im Index ist.
 */
export function traceSignal(db, model, point, document = 'schaltplan') {
  if (!point?.component || !point.connector || !point.pin) return null;
  const pages = sheetKeys(db, model, document);
  const start = findStart(db, model, document, point, pages);
  if (!start) return null;
  // Bus-Leitungen (LSB, CAN) laufen zu vielen Teilnehmern – dort nur das Startblatt
  const bus = BUS_RE.test(start.signal || '') || BUS_RE.test(start.label || '');
  const pins = connected(db, model, document, start, !bus, pages);
  const plugs = [];
  const cables = [];
  const direct = [];
  const fuses = [];
  for (const p of pins) {
    if (p.base === point.component) continue;
    if (FUSE_RE.test(p.base)) {
      if (!fuses.some((f) => f.bmk === p.base)) fuses.push({ bmk: p.base, via: 'leitung' });
      continue;
    }
    if (PLUG_RE.test(p.base)) {
      if (!plugs.some((x) => x.plug === p.base && x.pin === p.pin)) plugs.push({ plug: p.base, pin: p.pin, sheet_key: pages.get(p.page_no)?.sheet_key || null });
    } else if (CABLE_RE.test(p.base)) {
      if (!cables.includes(p.base)) cables.push(p.base);
    } else if (!GROUND_RE.test(p.base) && !direct.includes(p.base)) {
      direct.push(p.base);
    }
  }
  const exclude = new Set([point.component, ...direct]);
  // Kennzeichen in der Nähe nur, wenn kein Bauteil mit Anschluss an der Leitung steht
  const ends = bus || direct.some((b) => TERMINAL_RE.test(b)) ? [] : partsAtWireEnds(db, model, document, pins, exclude);
  const parts = [...direct.map((bmk) => ({ bmk, via: 'pin' })), ...[...new Set(ends)].map((bmk) => ({ bmk, via: 'leitung' }))];
  // Sicherungen auf den Blättern des Stromkreises (Versorgung von Geber/Verbraucher)
  if (!bus) {
    const onPage = db.prepare(`SELECT tag, MIN(y) AS y FROM kb_schematic_tags WHERE crane_model = ? AND document = ? AND page_no = ?
      AND (tag GLOB 'F[0-9]*') GROUP BY tag ORDER BY y`);
    for (const pageNo of [...new Set(pins.map((p) => p.page_no))]) {
      for (const t of onPage.all(model, document, pageNo)) {
        const bmk = baseOf(t.tag);
        if (FUSE_RE.test(bmk) && !fuses.some((f) => f.bmk === bmk)) fuses.push({ bmk, via: 'blatt', sheet_key: pages.get(pageNo)?.sheet_key || null });
      }
    }
  }
  const rating = db.prepare(`SELECT pin FROM kb_schematic_pins WHERE crane_model = ? AND document = ? AND base = ?
    AND pin GLOB '[0-9]*A' LIMIT 1`).pluck();
  for (const f of fuses) f.rating = rating.get(model, document, f.bmk)?.replace(/A$/, ' A') ?? null;
  const page = pages.get(start.page_no);
  const marked = marksOf(db, model, document, pins, start, pages);
  return {
    document,
    page_id: page?.id ?? null,
    sheet_key: page?.sheet_key ?? null,
    field: start.field,
    signal: start.signal,
    label: start.label,
    refs: start.refs ? start.refs.split(',') : [],
    bus,
    plugs: plugs.slice(0, 8),
    cables: cables.slice(0, 4),
    parts: parts.slice(0, 6),
    fuses: fuses.slice(0, 4),
    marks: marked.find((m) => m.page_id === page?.id)?.marks ?? null,
    pages: marked,
  };
}

const PAGE = { w: 842, h: 595 }; // A4 quer, darauf rechnet scripts/schaltplan-index.py um

/** Leitungsweg je Seite als Markierungen in Prozent der Seite (nur Liebherr-Pläne im Maß A4 quer). */
function marksOf(db, model, document, pins, start, pages) {
  if (!/^LT/.test(model)) return [];
  const wire = db.prepare('SELECT x, y0, y1 FROM kb_schematic_wires WHERE crane_model = ? AND document = ? AND page_no = ? AND wire = ?');
  const pct = (v, full) => Math.round((v / full) * 1000) / 10;
  const out = new Map();
  for (const p of [start, ...pins]) {
    const pg = pages.get(p.page_no);
    if (!pg || p.x > PAGE.w + 2 || p.y > PAGE.h + 2) continue;
    if (!out.has(p.page_no)) out.set(p.page_no, { page_id: pg.id, sheet_key: pg.sheet_key, marks: [], wires: new Set() });
    const o = out.get(p.page_no);
    if (o.marks.length < 24 && !o.marks.some((m) => m.l === `${p.tag}:${p.pin}`)) {
      o.marks.push({ x: pct(p.x, PAGE.w), y: pct(p.y, PAGE.h), l: `${p.tag}:${p.pin}`, s: p.id === start.id || undefined });
    }
    if (p.wire != null && !o.wires.has(p.wire)) {
      o.wires.add(p.wire);
      const w = wire.get(model, document, p.page_no, p.wire);
      if (w) o.marks.push({ x: pct(w.x, PAGE.w), y: pct(w.y0, PAGE.h), y1: pct(w.y1, PAGE.h) });
    }
  }
  return [...out.values()].map(({ wires, ...o }) => o).slice(0, 4);
}

/** Seite im Schaltplan, auf der ein Bauteil gezeichnet ist (für den Knopf am LSB-Teilnehmer). */
export function partPage(db, model, bmk, document = 'schaltplan') {
  const row = db.prepare(`SELECT t.page_no, p.id, p.sheet_key, t.field FROM kb_schematic_tags t
    JOIN kb_pages p ON p.crane_model = t.crane_model AND p.document = t.document AND p.page_no = t.page_no
    WHERE t.crane_model = ? AND t.document = ? AND t.tag = ? ORDER BY p.sheet_key IS NULL, t.page_no LIMIT 1`).get(model, document, bmk);
  return row ? { page_id: row.id, sheet_key: row.sheet_key, field: row.field } : null;
}

/** Index eines Schaltplans ersetzen (Import aus der JSON-Datei von schaltplan-index.py). */
export function importSchematicIndex(db, doc) {
  const { crane_model: model, document } = doc;
  const insPin = db.prepare(`INSERT INTO kb_schematic_pins (crane_model, document, page_no, tag, base, pin, x, y, field, wire, signal, label, refs)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insWire = db.prepare('INSERT INTO kb_schematic_wires (crane_model, document, page_no, wire, x, y0, y1) VALUES (?,?,?,?,?,?,?)');
  const insTag = db.prepare('INSERT INTO kb_schematic_tags (crane_model, document, page_no, tag, x, y, field) VALUES (?,?,?,?,?,?,?)');
  const insFuse = db.prepare('INSERT INTO kb_fuse_assignments (crane_model, document, page_no, fuse, rating, colour, consumer) VALUES (?,?,?,?,?,?,?)');
  let pins = 0;
  let tags = 0;
  let fuses = 0;
  db.transaction(() => {
    for (const t of ['kb_schematic_pins', 'kb_schematic_wires', 'kb_schematic_tags', 'kb_fuse_assignments']) {
      db.prepare(`DELETE FROM ${t} WHERE crane_model = ? AND document = ?`).run(model, document);
    }
    const seenFuses = new Set();
    for (const page of doc.pages) {
      const seenTags = new Set();
      for (const t of page.tags) {
        const key = `${t.tag}|${Math.round(t.x)}|${Math.round(t.y)}`;
        if (seenTags.has(key)) continue;
        seenTags.add(key);
        insTag.run(model, document, page.page_no, t.tag, t.x, t.y, t.field ?? null);
        tags++;
      }
      for (const p of page.pins) {
        insPin.run(model, document, page.page_no, p.tag, baseOf(p.tag), p.pin, p.x, p.y, p.field ?? null, p.w ?? null,
          p.signal ?? null, p.label ?? null, p.refs?.length ? p.refs.join(',') : null);
        pins++;
      }
      for (const [num, [x, y0, y1]] of Object.entries(page.wires || {})) {
        insWire.run(model, document, page.page_no, Number(num), x, y0, y1);
      }
      // Sicherungsbelegung; dieselbe Tabelle steht oft mehrfach im Plan (Varianten) → nur einmal
      for (const f of page.fuses || []) {
        const key = `${f.fuse}|${f.text}`;
        if (seenFuses.has(key)) continue;
        seenFuses.add(key);
        insFuse.run(model, document, page.page_no, f.fuse, f.rating ?? null, f.colour ?? null, f.text);
        fuses++;
      }
    }
  })();
  return { pins, tags, fuses };
}
