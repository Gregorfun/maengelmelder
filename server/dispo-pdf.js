// Mängelbericht für die Dispo auf der Firmenvorlage (PDF-Formular), wie in der Werkstatt-Plattform:
// Kopffelder und Mängelliste werden in die Formularfelder geschrieben. Seite 1 bleibt ein
// bearbeitbares Formular; ist die Liste länger, folgen weitere Seiten der Vorlage (ausgefüllt,
// nicht mehr bearbeitbar). Ausgewählte Fotos (JPEG/PNG) kommen als eigene Seiten dazu.
import fs from 'node:fs';
import path from 'node:path';
import {
  PDFDocument, StandardFonts, beginMarkedContent, beginText, endMarkedContent, endText, moveText, popGraphicsState,
  pushGraphicsState, setFontAndSize, showText,
} from 'pdf-lib';
import { ROOT } from './config.js';

export const TEMPLATE = path.join(ROOT, 'server', 'assets', 'maengelbericht_vorlage.pdf');

// Unser Feldname → Feldname in der Vorlage
export const HEADER_FIELDS = {
  datum: 'textfeld 13',
  name: 'textfeld 14',
  typ: 'textfeld 15',
  kennzeichen: 'textfeld 16',
  id_nr: 'textfeld 17',
  km_stand: 'textfeld 18',
  betr_std_ow: 'textfeld 19',
  betr_std_uw: 'textfeld 20',
  hu: 'textfeld 21',
  sp: 'textfeld 22',
  uvv: 'textfeld 23',
  anschlagmittel: 'textfeld 24',
};
export const HEADER_LABELS = {
  datum: 'Datum', name: 'Name', typ: 'Typ', kennzeichen: 'Kennzeichen', id_nr: 'ID.-Nr.', km_stand: 'KM-Stand',
  betr_std_ow: 'Betr.-Std. OW', betr_std_uw: 'Betr.-Std. UW', hu: 'HU', sp: 'SP', uvv: 'UVV', anschlagmittel: 'Anschlagmittel',
};
const BODY_FIELD = 'email 17';
const HEADER_SIZE = 9;
const HEADER_MIN_SIZE = 6;
const BODY_SIZE = 12;
const BODY_WIDTH = 490; // Feld ist 510 pt breit, Betrachter halten einen Innenrand
// Die Vorlage hat 27 Linien im Abstand von 16 pt; die erste liegt 4,7 pt unter dem Feldrand.
// Geschrieben wird auf den Linien 2–27 → 26 Zeilen je Seite.
const RULE_TOP = 4.7;
const RULE_STEP = 16.02;
const BODY_LINES = 26;
const PAGE = { w: 595.276, h: 841.89 };

// Standardschriften können nur WinAnsi (cp1252) – alles andere ersetzen
const CP1252_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
export function printable(s) {
  return String(s ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]/g, ' ')
    .replace(/[^\n -~¡-ÿ]/g, (ch) => (CP1252_EXTRA.includes(ch) ? ch : '?'));
}

/** Text in Zeilen umbrechen, die in die Linien des Formulars passen. Leere Zeilen bleiben. */
export function wrapLines(textValue, font, size = BODY_SIZE, width = BODY_WIDTH) {
  const lines = [];
  const fits = (s) => font.widthOfTextAtSize(s, size) <= width;
  for (const para of printable(textValue).split('\n')) {
    const words = para.split(' ').filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let cur = '';
    for (let w of words) {
      while (!fits(w)) { // ein Wort breiter als die Zeile: hart trennen
        let cut = w.length - 1;
        while (cut > 1 && !fits(w.slice(0, cut))) cut--;
        if (cur) lines.push(cur);
        cur = '';
        lines.push(w.slice(0, cut));
        w = w.slice(cut);
      }
      const cand = cur ? `${cur} ${w}` : w;
      if (fits(cand)) cur = cand;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    lines.push(cur);
  }
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines;
}

/** Mängelliste auf Seiten verteilen (je Seite höchstens BODY_LINES Zeilen). */
export function paginate(textValue, font) {
  const lines = wrapLines(textValue, font);
  const pages = [];
  for (let i = 0; i < lines.length; i += BODY_LINES) {
    const page = lines.slice(i, i + BODY_LINES);
    while (page.length && !page[0]) page.shift(); // Seite nicht mit Leerzeilen beginnen
    if (page.length) pages.push(page);
  }
  return pages.length ? pages : [[]];
}

function fitHeader(value, font, width) {
  let size = HEADER_SIZE;
  while (size > HEADER_MIN_SIZE && font.widthOfTextAtSize(value, size) > width - 5) size -= 0.5;
  return size;
}

/**
 * Eigenes Aussehen des Mängelfelds: jede Zeile genau auf eine Linie der Vorlage.
 * Die Standarddarstellung von pdf-lib hat einen anderen Zeilenabstand.
 */
function ruledAppearance(lines) {
  return (field, widget, font) => {
    const rect = widget.getRectangle();
    const ops = [beginMarkedContent('Tx'), pushGraphicsState(), beginText(), setFontAndSize(font.name, BODY_SIZE)];
    ops.push(moveText(3, rect.height - RULE_TOP - RULE_STEP + 2.5));
    lines.forEach((line, i) => {
      if (i > 0) ops.push(moveText(0, -RULE_STEP));
      if (line) ops.push(showText(font.encodeText(line)));
    });
    ops.push(endText(), popGraphicsState(), endMarkedContent());
    return ops;
  };
}

async function filledTemplate(templateBytes, header, lines, { flatten }) {
  const doc = await PDFDocument.load(templateBytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  for (const [key, fieldName] of Object.entries(HEADER_FIELDS)) {
    const field = form.getTextField(fieldName);
    const value = printable(header[key] || '').replace(/\s+/g, ' ').trim();
    field.setText(value);
    field.setFontSize(fitHeader(value, font, field.acroField.getWidgets()[0].getRectangle().width));
  }
  const bodyField = form.getTextField(BODY_FIELD);
  bodyField.enableMultiline();
  bodyField.setFontSize(BODY_SIZE);
  // Wert = Text der Seite (bleibt in PDF-Programmen bearbeitbar), Aussehen = Zeilen auf den Linien
  bodyField.setText(lines.join('\n'));
  form.updateFieldAppearances(font);
  bodyField.updateAppearances(font, ruledAppearance(lines));
  if (flatten) form.flatten();
  return doc;
}

/**
 * @param {{header: Record<string,string>, body: string, photos?: {caption: string, file: string, mime: string}[], title?: string}} report
 * @returns {Promise<Uint8Array>}
 */
export async function buildDispoPdf(report, { template = TEMPLATE } = {}) {
  const templateBytes = fs.readFileSync(template);
  const probe = await PDFDocument.create();
  const measureFont = await probe.embedFont(StandardFonts.Helvetica);
  const pages = paginate(report.body, measureFont);

  const doc = await filledTemplate(templateBytes, report.header, pages[0], { flatten: false });
  for (const body of pages.slice(1)) {
    const extra = await filledTemplate(templateBytes, report.header, body, { flatten: true });
    const [p] = await doc.copyPages(extra, [0]);
    doc.addPage(p);
  }

  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const photo of report.photos || []) {
    let img;
    try {
      const bytes = fs.readFileSync(photo.file);
      img = /png$/i.test(photo.mime) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    } catch {
      continue; // unlesbar oder kein JPEG/PNG – Seite auslassen
    }
    const page = doc.addPage([PAGE.w, PAGE.h]);
    const margin = 42.5;
    const caption = printable(photo.caption);
    page.drawText(caption, { x: margin, y: PAGE.h - margin - 11, size: 11, font: bold });
    const boxW = PAGE.w - 2 * margin;
    const boxH = PAGE.h - 2 * margin - 30;
    const scale = Math.min(boxW / img.width, boxH / img.height, 1.5);
    const w = img.width * scale;
    const h = img.height * scale;
    page.drawImage(img, { x: margin + (boxW - w) / 2, y: PAGE.h - margin - 30 - h, width: w, height: h });
  }
  doc.setTitle(printable(report.title || `Mängelbericht ${report.header.id_nr || ''}`.trim()));
  doc.setProducer('Mängelmelder');
  return doc.save();
}
