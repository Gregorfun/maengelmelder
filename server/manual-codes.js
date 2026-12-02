// Fehlercodes aus Bedienungsanleitungen (Demag/Tadano AC): Die Kransteuerung (LMB/CGC) zeigt Codes wie
// „E502 Längengeber Teleskop defekt“; die Liste steht in Kapitel 15.4.1 der Bedienungsanleitung.
// Diese Einträge kommen als Fehlercodes in kb_error_codes, damit die Fehlercode-Hilfe auch für diese
// Krane funktioniert (ohne Stecker/Blatt – die stehen in der Anleitung nicht).

const CODE_LINE_RE = /^(E\d{3})\s+(.+)$/;
const SOURCE = 'Bedienungsanleitung, Kap. 15.4 Fehlersuche';

/** Text aufräumen: Unicode-Minus, Trennstriche am Zeilenende („Spannungstei-“ + „ler“). */
function tidy(lines) {
  let out = '';
  for (const raw of lines) {
    const l = raw.replace(/−/g, '-').trim();
    if (!l) continue;
    if (/[a-zäöüß]-$/.test(out) && /^[a-zäöüß]/.test(l)) out = out.slice(0, -1) + l;
    else out = out ? `${out} ${l}` : l;
  }
  // alte Schreibweise vereinheitlichen, damit die Fehlerart-Erkennung greift („Kurzschluß“)
  return out.replace(/\s+/g, ' ').replace(/schluß/g, 'schluss').replace(/Meß/g, 'Mess').trim();
}

/** Tabelle „Fehlercode – Fehlerbeschreibung“ aus dem Seitentext: [{ code, text }]. */
export function parseCodeTable(pageText) {
  const lines = String(pageText || '').split('\n');
  const start = lines.findIndex((l) => /Fehlercode\s+Fehlerbeschreibung/i.test(l));
  if (start < 0) return [];
  const out = [];
  let cur = null;
  for (const line of lines.slice(start + 1)) {
    const m = CODE_LINE_RE.exec(line.trim());
    if (m) {
      if (cur) out.push(cur);
      cur = { code: m[1], lines: [m[2]] };
    } else if (cur && line.trim() && !/^\d+\.\d|Stand:|^\s*\d+\s*$/.test(line.trim())) {
      cur.lines.push(line);
    }
  }
  if (cur) out.push(cur);
  return out.map((c) => ({ code: c.code, text: tidy(c.lines) }));
}

/** Fehlercodes aller Bedienungsanleitungen eines Modells mit Fundseite: [{ code, text, page_no }]. */
export function manualCodes(db, model, document = 'bedienungsanleitung') {
  const pages = db.prepare(`SELECT page_no, text FROM kb_pages WHERE crane_model = ? AND document = ?
    AND text LIKE '%Fehlercode%Fehlerbeschreibung%' ORDER BY page_no`).all(model, document);
  const seen = new Map();
  for (const p of pages) {
    for (const c of parseCodeTable(p.text)) if (!seen.has(c.code)) seen.set(c.code, { ...c, page_no: p.page_no });
  }
  return [...seen.values()];
}

/**
 * Codes eines Modells in kb_error_codes ersetzen (nur die aus der Anleitung, erkennbar an sheet = SOURCE).
 * Kurztext mit Herkunft „Kransteuerung (LMB): …“, damit die Fehlerart-Erkennung greift.
 */
export function importManualCodes(db, model) {
  const codes = manualCodes(db, model);
  db.transaction(() => {
    db.prepare('DELETE FROM kb_error_codes WHERE crane_model = ? AND sheet = ?').run(model, SOURCE);
    const ins = db.prepare('INSERT INTO kb_error_codes (crane_model, code, short_text, long_text, connector, sheet) VALUES (?, ?, ?, ?, NULL, ?)');
    for (const c of codes) {
      ins.run(model, c.code, `Kransteuerung (LMB): ${c.text}`,
        `Fehlerliste im Display, jeden Fehler mit der Quit-Taste bestätigen (Bedienungsanleitung S. ${c.page_no})`, SOURCE);
    }
  })();
  return codes.length;
}

/**
 * Fehlercodes aus einer aufbereiteten Liste übernehmen (z. B. Lenkcomputer der Demag AC 40):
 * { crane_model, source, codes: [{ code, short_text, long_text }] }. Ersetzt die Einträge derselben Quelle.
 */
export function importCodeList(db, list) {
  db.transaction(() => {
    db.prepare('DELETE FROM kb_error_codes WHERE crane_model = ? AND sheet = ?').run(list.crane_model, list.source);
    const ins = db.prepare('INSERT INTO kb_error_codes (crane_model, code, short_text, long_text, connector, sheet) VALUES (?, ?, ?, ?, NULL, ?)');
    for (const c of list.codes) ins.run(list.crane_model, c.code, c.short_text, c.long_text ?? '', list.source);
  })();
  return list.codes.length;
}
