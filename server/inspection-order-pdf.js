// Fahrauftrag als PDF (A4): Fahrer bringt ein Fahrzeug mit überfälligen Prüfungen zur Prüfstelle.
// Bewusst in einfacher Sprache – der Zettel geht an Fahrer, nicht an die Werkstatt.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { printable, wrapLines } from './dispo-pdf.js';

/** Was die Prüfung ist – in Alltagssprache. */
export const PLAIN = {
  uvv: 'Jährliche Sicherheitsprüfung (UVV). Ein Prüfer schaut, ob das Fahrzeug sicher ist.',
  sachverstaendiger: 'Große Prüfung durch einen Sachverständigen (z. B. TÜV oder DEKRA).',
  hu: 'TÜV (Hauptuntersuchung). Danach gibt es eine neue Plakette auf dem Kennzeichen.',
  sp: 'Sicherheitsprüfung. Geprüft werden vor allem Bremsen, Lenkung und Rahmen.',
  tacho: 'Prüfung des Fahrtenschreibers (Tacho).',
  ladekran: 'Prüfung des Ladekrans auf dem LKW.',
  anschlagmittel: 'Prüfung von Ketten, Gurten, Haken und Schäkeln.',
  feuerloescher: 'Feuerlöscher prüfen lassen.',
  wartung: 'Wartung (Inspektion) nach Betriebsstunden.',
  sonstiges: '',
};

const fmtYmd = (s) => (s ? s.split('-').reverse().join('.') : '');
const num = (n) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(n);

export function dueLine(i) {
  const parts = [];
  if (i.due_date) {
    const d = i.days_left;
    parts.push(d < 0 ? `Fällig war am ${fmtYmd(i.due_date)} – schon ${-d} Tag${d === -1 ? '' : 'e'} drüber`
      : d === 0 ? `Fällig heute (${fmtYmd(i.due_date)})` : `Fällig am ${fmtYmd(i.due_date)} – in ${d} Tag${d === 1 ? '' : 'en'}`);
  }
  if (i.due_hours != null) {
    parts.push(i.hours_left !== null && i.hours_left <= 0
      ? `Fällig bei ${num(i.due_hours)} Betriebsstunden – schon ${num(-i.hours_left)} Std. drüber`
      : `Fällig bei ${num(i.due_hours)} Betriebsstunden`);
  }
  return parts.join(' · ');
}

const BLACK = rgb(0.07, 0.07, 0.07);
const GREY = rgb(0.4, 0.4, 0.4);
const LINE = rgb(0.6, 0.6, 0.6);
const RED = rgb(0.77, 0.14, 0.11);
const RED_BG = rgb(0.99, 0.93, 0.92);
const ORANGE = rgb(0.85, 0.48, 0);
const W = 595.276;
const H = 841.89;
const M = 40; // Rand
const CW = W - 2 * M; // Inhaltsbreite

/**
 * PDF-Bytes. vehicle = { number, name, plate, vin, location, type }, inspections = Liste aus listInspections.
 * now = Date (für „Ausgestellt“).
 */
export async function buildInspectionOrderPdf({ vehicle, inspections, now = new Date() }) {
  const overdue = inspections.filter((i) => i.status === 'ueberfaellig');
  const soon = inspections.filter((i) => i.status === 'bald');
  const must = overdue.length ? overdue : soon;
  const extra = overdue.length ? soon : [];

  const pdf = await PDFDocument.create();
  pdf.setTitle(`Fahrauftrag Prüfung – ${vehicle.number}`);
  pdf.setCreator('Mängelmelder');
  const reg = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([W, H]);
  let y = H - M;

  const text = (s, x, yy, { size = 10.5, font = reg, color = BLACK } = {}) => page.drawText(printable(s), { x, y: yy, size, font, color });
  const width = (s, size, font = reg) => font.widthOfTextAtSize(printable(s), size);
  const ensure = (h) => {
    if (y - h < M) {
      page = pdf.addPage([W, H]);
      y = H - M;
    }
  };
  const para = (s, { size = 10.5, font = reg, color = BLACK, x = M, w = CW, gap = 3 } = {}) => {
    for (const ln of wrapLines(s, font, size, w)) {
      ensure(size + gap);
      y -= size;
      text(ln, x, y, { size, font, color });
      y -= gap;
    }
  };
  const heading = (s, hint = '') => {
    ensure(40);
    y -= 8;
    text(s, M, y - 12, { size: 12, font: bold });
    if (hint) text(hint, M + width(s, 12, bold) + 6, y - 12, { size: 8.5, color: GREY });
    y -= 17;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE });
    y -= 6;
  };
  const checkbox = (x, yy, size = 11) => page.drawRectangle({ x, y: yy, width: size, height: size, borderWidth: 1.2, borderColor: BLACK });
  /** Felder in zwei Spalten: [Bezeichnung, Wert oder leer → Schreiblinie] */
  const fields = (pairs) => {
    const colW = CW / 2;
    const labelW = 88;
    for (let n = 0; n < pairs.length; n += 2) {
      ensure(26);
      y -= 24;
      for (const [k, [label, value]] of pairs.slice(n, n + 2).entries()) {
        const x = M + k * colW;
        text(label, x, y, { color: GREY });
        if (value) text(value, x + labelW, y, { font: bold });
        else page.drawLine({ start: { x: x + labelW, y: y - 2 }, end: { x: x + colW - 14, y: y - 2 }, thickness: 0.8, color: BLACK });
      }
    }
  };

  // Kopf
  const issued = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    .format(now);
  text('Fahrauftrag: Fahrzeug zur Prüfung', M, y - 18, { size: 18, font: bold });
  text('Ausgestellt:', W - M - width('Ausgestellt:', 8.5), y - 8, { size: 8.5, color: GREY });
  text(`${issued} Uhr`, W - M - width(`${issued} Uhr`, 8.5), y - 19, { size: 8.5, color: GREY });
  y -= 34;
  text('Zettel mitnehmen, nach der Fahrt in der Werkstatt abgeben.', M, y, { size: 10.5 });
  y -= 8;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.5, color: BLACK });
  y -= 10;

  // Fahrzeug
  const boxH = 50;
  page.drawRectangle({ x: M, y: y - boxH, width: CW, height: boxH, borderWidth: 2, borderColor: BLACK });
  const nrSize = 28;
  text(vehicle.number, M + 14, y - 36, { size: nrSize, font: bold });
  const nx = M + 14 + width(vehicle.number, nrSize, bold) + 18;
  const nameLines = wrapLines(vehicle.name, bold, 14, W - M - nx - 10);
  text(nameLines[0] || '', nx, y - 22, { size: 14, font: bold });
  const plateLine = `Kennzeichen: ${vehicle.plate || '–'}${vehicle.vin ? `  ·  FIN: ${vehicle.vin}` : ''}`;
  text(plateLine, nx, y - 38, { size: 10.5 });
  y -= boxH + 4;

  fields([['Fahrer', ''], ['Termin', ''], ['Abholen bei', vehicle.location || ''], ['Fahren zu', '']]);
  y -= 10;

  // Warnung
  if (overdue.length) {
    const lines = wrapLines('ACHTUNG – Prüfung abgelaufen: Nur direkt zur Prüfstelle und zurück fahren. Keine anderen Fahrten oder Einsätze.', bold, 10.5, CW - 20);
    const h = lines.length * 14 + 10;
    ensure(h);
    page.drawRectangle({ x: M, y: y - h, width: CW, height: h, color: RED_BG, borderColor: RED, borderWidth: 1.5 });
    lines.forEach((ln, n) => text(ln, M + 10, y - 17 - n * 14, { font: bold }));
    y -= h;
  }

  const item = (i, isOverdue) => {
    const innerX = M + 34;
    const innerW = CW - 44;
    const plain = PLAIN[i.kind] ? wrapLines(PLAIN[i.kind], reg, 10.5, innerW) : [];
    const notes = i.notes ? wrapLines(`Hinweis: ${i.notes}`, reg, 8.5, innerW) : [];
    const due = wrapLines(dueLine(i), bold, 10.5, innerW);
    const h = 10 + 16 + plain.length * 13.5 + due.length * 13.5 + notes.length * 11 + 6;
    ensure(h + 6);
    const top = y;
    page.drawRectangle({ x: M, y: top - h, width: CW, height: h, borderWidth: 0.8, borderColor: LINE });
    page.drawRectangle({ x: M, y: top - h, width: 5, height: h, color: isOverdue ? RED : ORANGE });
    checkbox(M + 14, top - 24, 12);
    let yy = top - 22;
    text(i.label, innerX, yy, { size: 12.5, font: bold });
    const tag = isOverdue ? 'ÜBERFÄLLIG' : 'bald fällig';
    const tx = innerX + width(i.label, 12.5, bold) + 8;
    const tw = width(tag, 8, bold) + 8;
    page.drawRectangle({ x: tx, y: yy - 2, width: tw, height: 11, color: isOverdue ? RED : ORANGE });
    text(tag, tx + 4, yy + 0.5, { size: 8, font: bold, color: rgb(1, 1, 1) });
    yy -= 4;
    for (const ln of plain) text(ln, innerX, (yy -= 13.5), {});
    for (const ln of due) text(ln, innerX, (yy -= 13.5), { font: bold });
    for (const ln of notes) text(ln, innerX, (yy -= 11), { size: 8.5, color: GREY });
    y = top - h - 6;
  };

  heading('Das muss geprüft werden');
  for (const i of must) item(i, i.status === 'ueberfaellig');
  if (extra.length) {
    heading('Wenn möglich gleich mit erledigen', '(bald fällig – an der Prüfstelle fragen)');
    for (const i of extra) item(i, false);
  }

  // Mitnehmen
  const inline = (labels) => {
    ensure(22);
    y -= 16;
    let x = M;
    for (const l of labels) {
      checkbox(x, y - 2);
      text(l, x + 17, y);
      x += 17 + width(l, 10.5) + 28;
    }
    y -= 4;
  };
  heading('Bitte mitnehmen');
  inline(['Fahrzeugschein', ...(vehicle.type === 'kran' ? ['Prüfbuch des Krans'] : []), 'Letzten Prüfbericht', 'Diesen Zettel']);

  // Ergebnis
  heading('Ergebnis', '(an der Prüfstelle ausfüllen – „Nächste Prüfung“ steht auf Bericht bzw. Plakette)');
  inline(['Bestanden – keine Mängel', 'Bestanden mit Mängeln', 'Nicht bestanden']);
  fields([['Geprüft am', ''], ['Betriebsstunden', ''], ['Nächste Prüfung', ''], ['Prüfer / Stelle', '']]);
  y -= 12;
  ensure(50);
  page.drawRectangle({ x: M, y: y - 44, width: CW, height: 44, borderWidth: 0.8, borderColor: LINE });
  text('Mängel / Bemerkungen:', M + 6, y - 14);
  y -= 56;

  ensure(30);
  const back = 'Nach der Fahrt: ';
  const backLines = wrapLines(`${back}Prüfbericht und diesen Zettel in der Werkstatt abgeben. Wurden Mängel festgestellt, bitte zusätzlich in der App als Mangel melden.`,
    reg, 10.5, CW);
  backLines.forEach((ln, n) => {
    y -= 13.5;
    if (n === 0 && ln.startsWith(back)) {
      text(back, M, y, { font: bold });
      text(ln.slice(back.length), M + width(back, 10.5, bold), y);
    } else text(ln, M, y);
  });

  // Unterschriften
  // Unterschriften dürfen in den unteren Rand ragen (Linie bleibt > 2 cm über der Kante)
  if (y - 34 < M - 10) {
    page = pdf.addPage([W, H]);
    y = H - M;
  }
  y -= 34;
  const sw = (CW - 40) / 2;
  for (const [k, label] of ['Datum, Unterschrift Fahrer', 'Datum, Unterschrift Werkstatt'].entries()) {
    const x = M + k * (sw + 40);
    page.drawLine({ start: { x, y }, end: { x: x + sw, y }, thickness: 0.8, color: BLACK });
    text(label, x, y - 11, { size: 8.5 });
  }

  return pdf.save();
}
