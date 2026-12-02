#!/usr/bin/env python3
"""LICCON-Fehlercodeliste (Liebherr, PDF) in Fehlercodes zerlegen.

Die Liste ist eine Tabelle „Fehler-Nr. | Fehlertext / Reaktion / Behebung | Stecker | Blatt | K | W“:
in der Zeile mit dem Code steht der Kurztext, darunter Reaktion und Behebung.

Aufruf (braucht PyMuPDF):
  python scripts/fehlercodeliste-index.py ausgabe.json MODELL:QUELLE:datei.pdf [...]
Ausgabe (JSON-Liste je Datei, für server/kb-import.js):
  [{ crane_model, source, codes: [{ code, short_text, long_text, connector, sheet, lsb_address, lsb_key }] }]
long_text hat dieselbe Form wie die bisherigen Daten („Reaktion\\nBehebung\\nStecker Blatt K W“),
daraus liest die Fehlercode-Hilfe den Messpunkt.
"""
import json
import re
import sys

import pymupdf

CODE_RE = re.compile(r'^[0-9A-F]{6}$')
FOOTER_RE = re.compile(r'Seite\s+\d+\s+von\s+\d+')
LSB_RE = re.compile(r'\bLSB([A-H])\s+Teilnehmer\s+Adr\.?\s*(\d{1,2})\b')


def lines_of(page):
    """Wörter zu Zeilen gruppiert: [(y, [(x0, x1, text), …])]."""
    words = sorted(page.get_text('words'), key=lambda w: (round(w[1]), w[0]))
    lines = []
    for w in words:
        y = (w[1] + w[3]) / 2
        if lines and abs(lines[-1][0] - y) < 2.5:
            lines[-1][1].append((w[0], w[2], w[4]))
        else:
            lines.append([y, [(w[0], w[2], w[4])]])
    for line in lines:
        line[1].sort()
    return lines


def columns(lines):
    """Spaltengrenzen aus der Kopfzeile der Seite."""
    for y, ws in lines:
        texts = [t for _, _, t in ws]
        if 'Fehler-Nr.' in texts and 'Stecker' in texts and 'Blatt' in texts:
            pos = {t: x0 for x0, _, t in ws}
            # Köpfe stehen mittig über der Spalte, die Werte beginnen links davon
            return {
                'header_y': y,
                'text': pos['Fehler-Nr.'] + 45,
                'stecker': pos['Stecker'] - 45,
                'blatt': pos['Blatt'] - 35,
                'k': pos.get('K', pos['Blatt'] + 60) - 8,
                'w': pos.get('W', pos['Blatt'] + 80) - 8,
            }
    return None


def split_line(ws, col):
    cells = {'code': [], 'text': [], 'stecker': [], 'blatt': [], 'k': [], 'w': []}
    for x0, x1, t in ws:
        if x0 < col['text']:
            cells['code'].append(t)
        elif x0 < col['stecker']:
            cells['text'].append(t)
        elif x0 < col['blatt']:
            cells['stecker'].append(t)
        elif x0 < col['k']:
            cells['blatt'].append(t)
        elif x0 < col['w']:
            cells['k'].append(t)
        else:
            cells['w'].append(t)
    return {k: ' '.join(v) for k, v in cells.items()}


def parse(path):
    doc = pymupdf.open(path)
    entries = []
    cur = None
    col = None
    for page in doc:
        lines = lines_of(page)
        col = columns(lines) or col
        if not col:
            continue
        for y, ws in lines:
            if y <= col.get('header_y', 0) + 1 and columns([(y, ws)]):
                continue
            joined = ' '.join(t for _, _, t in ws)
            if FOOTER_RE.search(joined):
                cur = None
                continue
            c = split_line(ws, col)
            if CODE_RE.match(c['code']):
                cur = {'code': c['code'], 'short': c['text'], 'more': [], 'stecker': c['stecker'], 'blatt': c['blatt'],
                       'k': c['k'], 'w': c['w']}
                entries.append(cur)
            elif cur is not None and not c['code'] and c['text']:
                cur['more'].append(c['text'])
                # Stecker/Blatt stehen manchmal eine Zeile tiefer, wenn der Kurztext umbricht
                for key in ('stecker', 'blatt', 'k', 'w'):
                    if c[key] and not cur[key]:
                        cur[key] = c[key]
    out = []
    seen = set()
    for e in entries:
        if e['code'] in seen:
            continue
        seen.add(e['code'])
        tail = ' '.join(x for x in (e['stecker'], e['blatt'], e['k'], e['w']) if x)
        long_lines = [m for m in e['more'] if m] + ([tail] if tail else [])
        lsb = LSB_RE.search(e['short'])
        out.append({
            'code': e['code'],
            'short_text': e['short'],
            'long_text': ' \n'.join(long_lines) or None,
            'connector': e['stecker'] or None,
            'sheet': e['blatt'] or None,
            'lsb_address': f'LSB{lsb.group(1)} Teilnehmer Adr. {lsb.group(2)}' if lsb else None,
            'lsb_key': f'LSB{"ABCDEFGH".index(lsb.group(1)) + 1}-{lsb.group(2)}' if lsb else None,
        })
    return out


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    out = []
    for spec in sys.argv[2:]:
        model, source, path = spec.split(':', 2)
        codes = parse(path)
        out.append({'crane_model': model, 'source': source, 'codes': codes})
        print(f'{model} {source}: {len(codes)} Fehlercodes', file=sys.stderr)
    with open(sys.argv[1], 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)


if __name__ == '__main__':
    main()
