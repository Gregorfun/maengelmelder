#!/usr/bin/env python3
"""Index aus eingescannten Schaltplänen (z. B. Demag AC, TIF) nach Texterkennung mit Tesseract.

Vorher je Scan (auf einem Rechner mit Tesseract und deutschem Sprachpaket):
  tesseract plan.tif plan -l deu+eng --psm 11 --dpi 400 pdf tsv
Das ergibt plan.pdf (Bild + Textebene, für die Anzeige) und plan.tsv (Wörter mit Lage).

Dann:
  python scripts/scan-index.py ausgabe.json MODELL:DOKUMENT:WAGEN:plan.tsv [...]
  WAGEN: U (Unterwagen), O (Oberwagen) oder - (ohne Blattkennung, z. B. Hydraulikplan)
  Mehrere TSV mit demselben MODELL:DOKUMENT werden in dieser Reihenfolge zu einem Dokument verbunden
  (die PDFs genauso zusammenfügen, z. B. mit pdfunite).

Ausgabe (JSON-Liste je Dokument):
  pages: [{ page_no, sheet_key, text, tags: [{tag, x, y, field}] }]
  → Seiten mit `npm run handbuch:import -- … --seiten ausgabe.json`, Kennzeichen mit `npm run schaltplan:import`.
"""
import csv
import json
import re
import sys

csv.field_size_limit(10_000_000)

# Betriebsmittelkennzeichen in Demag-Plänen: A0203, K9, F5, X313, E306.11, X340.1, R325, S12, Y7 …
TAG_RE = re.compile(r'^([A-Z]{1,2}\d{1,4}(?:\.\d{1,2})?)[,.;:]?$')
CONNECTOR_PIN_RE = re.compile(r'^(X\d{1,3}):([0-9/]+)$')  # „X2:12“ am Gerät (Stecker:Pin)


def read_tsv(path):
    pages = {}
    with open(path, encoding='utf-8') as f:
        for r in csv.DictReader(f, delimiter='\t', quoting=csv.QUOTE_NONE):
            if r['level'] != '5':
                if r['level'] == '1':
                    pages.setdefault(int(r['page_num']), {'w': int(r['width']), 'h': int(r['height']), 'words': []})
                continue
            t = (r['text'] or '').strip()
            if not t or float(r['conf']) < 30:
                continue
            p = pages.setdefault(int(r['page_num']), {'w': 0, 'h': 0, 'words': []})
            p['words'].append({
                't': t, 'x': int(r['left']), 'y': int(r['top']), 'w': int(r['width']), 'h': int(r['height']),
                'line': (int(r['block_num']), int(r['par_num']), int(r['line_num'])),
            })
    return [pages[k] for k in sorted(pages)]


def page_text(words):
    lines = {}
    for w in words:
        lines.setdefault(w['line'], []).append(w)
    ordered = sorted(lines.values(), key=lambda ws: (min(w['y'] for w in ws) // 20, min(w['x'] for w in ws)))
    return '\n'.join(' '.join(w['t'] for w in sorted(ws, key=lambda w: w['x'])) for ws in ordered)


def sheet_title(words, width, height):
    """Blatt-Überschrift: Klartext in der Legendenzeile über dem Schriftfeld (z. B. „ABBLENDLICHT/FERNLICHT LUFTTROCKNER“)."""
    band = [w for w in words if height * 0.83 < w['y'] < height * 0.905 and w['x'] < width * 0.97
            and re.search(r'[A-Za-zÄÖÜ]{3,}', w['t'])]
    band.sort(key=lambda w: (w['y'] // 40, w['x']))
    # nur die deutsche (obere) Zeile der zweisprachigen Legende: Wörter oberhalb der englischen Zeile
    if band:
        top = min(w['y'] for w in band)
        band = [w for w in band if w['y'] < top + height * 0.025]
    title = ' '.join(w['t'] for w in band).replace('—', '-')
    return title[:140]


def grid(words, width, height):
    """Spalten (oben 1…15/1…8) und Zeilen (links A…F) aus den Randbeschriftungen; sonst gleichmäßig."""
    cols = {}
    for w in words:
        if re.fullmatch(r'\d{1,2}', w['t']) and w['y'] < height * 0.035 and 1 <= int(w['t']) <= 20:
            cols.setdefault(int(w['t']), w['x'] + w['w'] / 2)
    rows = {}
    for w in words:
        if re.fullmatch(r'[A-F]', w['t']) and w['x'] < width * 0.07:
            rows.setdefault(w['t'], w['y'] + w['h'] / 2)
    if len(cols) < 5:
        cols = {i + 1: width * (0.06 + 0.93 * (i + 0.5) / 15) for i in range(15)}
    if len(rows) < 4:
        rows = {c: height * (0.08 + 0.75 * (5 - i + 0.5) / 6) for i, c in enumerate('ABCDEF')}
    return cols, rows


def field(g, x, y):
    cols, rows = g
    return min(rows, key=lambda k: abs(rows[k] - y)) + str(min(cols, key=lambda k: abs(cols[k] - x)))


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    docs = {}
    for spec in sys.argv[2:]:
        model, document, wagon, path = spec.split(':', 3)
        doc = docs.setdefault((model, document), {'crane_model': model, 'document': document, 'pages': []})
        for i, p in enumerate(read_tsv(path)):
            words = p['words']
            g = grid(words, p['w'], p['h'])
            tags = []
            for w in words:
                m = TAG_RE.match(w['t']) or CONNECTOR_PIN_RE.match(w['t'])
                if not m or re.fullmatch(r'[A-F]\d?', w['t']):
                    continue
                cx, cy = w['x'] + w['w'] / 2, w['y'] + w['h'] / 2
                # Koordinaten auf A3 quer in Punkt (wie die Liebherr-Pläne), damit Abstände vergleichbar sind
                sx, sy = 842 / max(p['w'], 1), 595 / max(p['h'], 1)
                tags.append({'tag': m.group(1), 'x': round(w['x'] * sx, 1), 'y': round(w['y'] * sy, 1), 'field': field(g, cx, cy)})
            doc['pages'].append({
                'page_no': len(doc['pages']) + 1,
                'sheet_key': f'{wagon}-{i + 1}' if wagon in ('U', 'O') else None,
                'text': '\n'.join(x for x in [sheet_title(words, p['w'], p['h']), page_text(words)] if x),
                'tags': tags, 'pins': [], 'wires': {},
            })
        print(f'{model} {document}: {path} → {i + 1} Seiten', file=sys.stderr)
    with open(sys.argv[1], 'w', encoding='utf-8') as f:
        json.dump(list(docs.values()), f, ensure_ascii=False)


if __name__ == '__main__':
    main()
