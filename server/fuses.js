// Sicherung zu einem Fehlercode aus der Sicherungsbelegung des Schaltplans (Tabelle kb_fuse_assignments,
// z. B. „F410 10 A – LSB_BKE1 AUSGÄNGE ( A2.1; A2.2; A2.7-A2.11; A2.15 )“, „F452 – ZENTRALSCHMIERUNG“).
// Zuordnung über drei Merkmale:
//  1. Steuergerät: Kurztext „LSB-BKE1: …“ ↔ „LSB_BKE1 …“, „LSB-EA 4“ ↔ „E/A-MODUL 3+4“, „Meisterschalter2“ ↔ „LSB_AMS2“
//  2. Ausgang:     „Schaltausgang A2.9“ liegt in „A2.7-A2.11“ → genau diese Sicherung
//  3. Verbraucher: gemeinsame Wörter mit Signaltext und Bauteilnamen („Zentralschmierung“, „Fernlicht“)

const norm = (t) => String(t || '').toLowerCase().replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');

/** Steuergerät aus dem Kurztext („LSB-BKE1: …“) als { letters, number }. */
export function deviceOf(shortText) {
  const head = String(shortText || '').split(':')[0];
  if (!head || head.length > 30) return null;
  let m = /^LSB-EA\s*(\d+)$/i.exec(head.trim());
  if (m) return { kind: 'ea', number: m[1] };
  m = /^Meisterschalter\s*(\d+)$/i.exec(head.trim());
  if (m) return { letters: 'lsbams', number: m[1] };
  m = /^([A-Za-z_\- ]+?)\s*(\d+)$/.exec(head.trim());
  if (!m) return null;
  const letters = norm(m[1]).replace(/[^a-z]/g, '');
  return letters.length >= 4 ? { letters, number: m[2] } : null;
}

/** Passt ein Text der Sicherungsbelegung zum Steuergerät? */
export function mentionsDevice(text, dev) {
  if (!dev) return false;
  const t = norm(text);
  if (dev.kind === 'ea') {
    // „E/A-MODUL 3+4 EIN“, „NETZTEIL EA-MODUL 1-4“
    const m = /e\/?a-modul\s*([\d+\-–, ]+)/.exec(t);
    return !!m && numbersIn(m[1]).includes(Number(dev.number));
  }
  for (const tok of t.split(/[\s(]+/)) {
    const m = /^([a-z_\-]+?)-?(\d+)/.exec(tok);
    if (!m || m[2] !== dev.number) continue;
    const letters = m[1].replace(/[^a-z]/g, '');
    if (letters.length >= 4 && (letters.startsWith(dev.letters) || dev.letters.startsWith(letters))) return true;
  }
  return false;
}

/** „3+4“, „1-4“, „1, 2“ → [3, 4] / [1, 2, 3, 4] / [1, 2] */
function numbersIn(s) {
  const out = [];
  for (const part of String(s).split(/[+,]/)) {
    const r = /(\d+)\s*[-–]\s*(\d+)/.exec(part);
    if (r) for (let i = Number(r[1]); i <= Number(r[2]) && i - Number(r[1]) < 40; i++) out.push(i);
    else if (/\d+/.test(part)) out.push(Number(/\d+/.exec(part)[0]));
  }
  return out;
}

/** Ausgang aus dem Kurztext: „Schaltausgang A2.9“ → { group: 2, n: 9 }, „Ausgang A7“ → { group: null, n: 7 } */
export function outputOf(shortText) {
  const m = /ausgang\s+A(\d+)(?:\.(\d+))?/i.exec(shortText || '');
  if (!m) return null;
  return m[2] != null ? { group: Number(m[1]), n: Number(m[2]) } : { group: null, n: Number(m[1]) };
}

/**
 * Ausgänge, die eine Zeile nennt: „AUSGÄNGE ( A2.1; A2.2; A2.7-A2.11 )“, „AUSGÄNGE ( A0 - A7 )“.
 * null, wenn die Zeile keine Ausgänge nennt.
 */
export function outputsIn(text) {
  const m = /AUSG(?:Ä|AE)NGE\s*\(([^)]*)\)/i.exec(text || '');
  if (!m) return null;
  const list = [];
  for (const part of m[1].split(/[;,]/)) {
    const r = /A(\d+)(?:\.(\d+))?\s*[-–]\s*A?(\d+)(?:\.(\d+))?/.exec(part);
    if (r) {
      if (r[2] != null && r[4] != null) for (let i = Number(r[2]); i <= Number(r[4]); i++) list.push({ group: Number(r[1]), n: i });
      else for (let i = Number(r[1]); i <= Number(r[3]); i++) list.push({ group: null, n: i });
      continue;
    }
    const one = /A(\d+)(?:\.(\d+))?/.exec(part);
    if (one) list.push(one[2] != null ? { group: Number(one[1]), n: Number(one[2]) } : { group: null, n: Number(one[1]) });
  }
  return list;
}

const STOP = new Set(['versorgung', 'ausgaenge', 'eingaenge', 'steuerung', 'kurzschluss', 'leitung', 'diagnose', 'notbetrieb',
  'ventile', 'spannung', 'spannungsversorgung', 'mechanisches', 'funktion', 'datenuebertragung', 'ausgang', 'eingang', 'digitaleingang',
  'schaltausgang', 'analogeingang', 'sensorausfall', 'messwert', 'bereichsueberschreitung', 'bereichsunterschreitung', 'unterbrechung',
  'teilnehmer', 'fehlerhaft', 'verbraucher', 'versorgungsspannung', 'zulaessigem', 'ausserhalb', 'messsystem', 'signalleitungen']);
const COMM_RE = /meldet sich (zeitweise )?nicht|keine Kommunikation|Daten(ue|ü)bertragung|Timeout|Bootphase/i;

const UPPER_RE = /^F4\d\d$/; // Sicherungen des Oberwagens

/**
 * Sicherungsbelegung eines Plans. Fehlt im Plan eines Fahrzeugs die Tabelle des Oberwagens (#1003), wird sie um die
 * Zeilen des Modell-Plans ergänzt – nur Sicherungen, die in diesem Plan gezeichnet sind, und mit Hinweis.
 */
function fuseRows(db, model, document) {
  const read = db.prepare('SELECT fuse, rating, colour, consumer FROM kb_fuse_assignments WHERE crane_model = ? AND document = ?');
  const rows = read.all(model, document);
  const upper = (r) => UPPER_RE.test(r.fuse.match(/F\d+$/)?.[0] ?? r.fuse);
  if (document === 'schaltplan' || rows.some(upper)) return rows;
  const drawn = new Set(db.prepare("SELECT DISTINCT tag FROM kb_schematic_tags WHERE crane_model = ? AND document = ? AND tag GLOB 'F4*'")
    .pluck().all(model, document).map((t) => t.split('.')[0]));
  return [...rows, ...read.all(model, 'schaltplan').filter((r) => upper(r) && drawn.has(r.fuse))
    .map((r) => ({ ...r, other: true }))];
}

/**
 * Passende Sicherungen zu einem Fehler.
 * ctx: { shortText, label (Signaltext am Pin), parts: [Namen], supply: bool (Versorgungsfehler), lsbBus: Nummer }
 * Ergebnis: [{ bmk, rating, colour, consumer, reason }] – höchstens zwei, beste zuerst.
 */
export function fusesFor(db, model, ctx, document = 'schaltplan') {
  const rows = fuseRows(db, model, document);
  if (!rows.length) return [];
  const dev = deviceOf(ctx.shortText);
  const out = outputOf(ctx.shortText);
  // Versorgung des Steuergeräts nur, wenn der Fehler danach aussieht (sonst Rauschen bei jeder Bedienmeldung)
  const supplyLike = ctx.supply || COMM_RE.test(ctx.shortText || '');
  const words = [...new Set(norm(`${ctx.label || ''} ${(ctx.parts || []).join(' ')} ${String(ctx.shortText || '').split(':').slice(1).join(' ')}`)
    .split(/[^a-z0-9]+/).filter((w) => w.length >= 7 && !STOP.has(w)))];
  const scored = [];
  for (const r of rows) {
    let score = 0;
    let reason = null;
    const device = mentionsDevice(r.consumer, dev);
    const outs = outputsIn(r.consumer);
    const bus = /^LSB\s?(\d)(?:\s*\/\s*LSB\s?(\d))?\b/i.exec(r.consumer.trim());
    if (bus) {
      // Versorgung eines LSB-Strangs („LSB3“, „LSB1 / LSB5 GEBER …“) – nur für Teilnehmer an diesem Strang
      if (!ctx.lsbBus || ![bus[1], bus[2]].includes(String(ctx.lsbBus))) continue;
      score = 8;
      reason = 'lsb';
    } else if (device && out && outs) {
      if (!outs.some((o) => o.n === out.n && (o.group == null || out.group == null || o.group === out.group))) continue;
      score = 10;
      reason = 'ausgang';
    } else if (device && out && /AUSG(?:Ä|AE)NGE/i.test(r.consumer)) {
      score = 9; // „VERSORGUNG E/A-MODUL2 AUSGÄNGE“ – alle Ausgänge des Moduls
      reason = 'ausgang';
    } else if (device && !ctx.lsbBus && supplyLike) {
      score = 5;
      reason = 'steuergeraet';
    } else if (!device) {
      const c = norm(r.consumer);
      const hits = words.filter((w) => c.includes(w)).length;
      if (hits) {
        score = 3 + hits;
        reason = 'verbraucher';
      }
    }
    if (score) scored.push({ bmk: r.fuse.match(/F\d+$/)?.[0] ?? r.fuse, rating: r.rating?.replace(/A$/, ' A') ?? null, colour: r.colour, consumer: r.other ? `${r.consumer} (aus dem Plan eines anderen Krans dieses Modells – am Kran prüfen)` : r.consumer, reason, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const best = [];
  for (const s of scored) {
    if (best.some((b) => b.bmk === s.bmk)) continue;
    if (best.length && s.score < best[0].score) break; // nur gleich gute Kandidaten zusätzlich
    best.push(s);
    if (best.length === 2) break;
  }
  return best.map(({ score, ...f }) => f);
}
