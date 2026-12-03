#!/usr/bin/env python3
"""Schaltplan-Index: liest aus Liebherr-Schaltplänen (PDF) Kennzeichen mit Lage aus.

Ergebnis ist eine JSON-Datei für `npm run schaltplan:import`. Die PDFs selbst gehören nicht
ins Git (Urheberrecht des Herstellers); in die Datenbank kommen nur Kennzeichen, Pins,
Signalnamen und Positionen.

Aufruf (braucht PyMuPDF: pip install pymupdf):
  python scripts/schaltplan-index.py ausgabe.json MODELL:DOKUMENT:datei.pdf [...]
  z. B. LTM1090-4.2:schaltplan:data/archiv/handbuch/LTM1090-4.2/schaltplan.pdf

Die Schaltpläne (E3-Export) haben oft eine verschobene Zeichenkodierung ohne Unicode-
Zuordnung: Jedes Zeichen steht 29 Stellen zu tief („$“ statt „A“, Steuerzeichen statt Ziffern).
Das Skript erkennt das je Seite und rechnet zurück.
"""
import json
import re
import sys

import pymupdf

TAG_RE = re.compile(r'^-([A-Z]{1,3}\d{1,4}[A-Z]?(?:\.[A-Za-z0-9]+)*)$')
CONNECTOR_RE = re.compile(r'^([A-Z]{1,3}\d{1,4}[A-Z]?)\.(X\d{1,3}[A-Z]?)$')
PIN_RE = re.compile(r'^[0-9]{1,3}[A-Z]?$|^[A-Z][0-9]{0,2}$')
REF_RE = re.compile(r'^/(\d{1,3})\.([A-F])(\d)$')
WORD_RE = re.compile(r'^[A-ZÄÖÜ][A-ZÄÖÜß0-9/()\-.,+ ]*$')
SHIFT = 29
BASE_WIDTH = 842
NEAR = 30  # so weit darf eine Pin-Nummer rechts vom Kennzeichen eines Bauteils stehen
# Umlaute landen nach dem Verschieben auf Steuerzeichen (aus den Plänen ermittelt)
UMLAUT_FIX = {'\x7f': 'Ä', '\x84': 'Ö', '\x85': 'Ü', '\x89': 'ä', '\x9e': 'ü'}


def decode(text):
    out = []
    for ch in text:
        if ch == ' ':
            out.append(' ')
        else:
            c = chr(ord(ch) + SHIFT) if ord(ch) + SHIFT < 0x110000 else ch
            out.append(UMLAUT_FIX.get(c, c))
    return ''.join(out)


def page_matrix(page):
    """Drehung und Maßstab: Alle Abstände unten gelten für A4 quer (842 pt breit); manche Pläne sind als A3 ausgegeben."""
    k = BASE_WIDTH / page.rect.width if page.rect.width > page.rect.height else 1
    return page.rotation_matrix * pymupdf.Matrix(k, k)


def page_words(page):
    """Wörter mit Lage in Leserichtung (Drehung berücksichtigt), roh und zurückgerechnet."""
    m = page_matrix(page)
    raw = page.get_text('rawdict')
    words = []
    for block in raw['blocks']:
        for line in block.get('lines', []):
            for span in line['spans']:
                cur = []
                for ch in span['chars'] + [None]:
                    if ch is None or ch['c'] == ' ':
                        if cur:
                            text = ''.join(c['c'] for c in cur)
                            r = pymupdf.Rect(cur[0]['bbox']) | pymupdf.Rect(cur[-1]['bbox'])
                            r = r * m
                            words.append({'raw': text, 'x': r.x0, 'y': r.y0, 'x1': r.x1, 'y1': r.y1})
                        cur = []
                    else:
                        cur.append(ch)
    return words


def choose_encoding(words):
    """Kodierung der Seite: die Variante mit mehr Kennzeichen und Schriftfeld-Wörtern gewinnt."""
    def score(texts):
        return sum(1 for t in texts if TAG_RE.match(t) or t in ('Blatt', 'Datum', 'Name'))
    plain = [w['raw'] for w in words]
    shifted = [decode(w['raw']) for w in words]
    use = shifted if score(shifted) > score(plain) else plain
    for w, t in zip(words, use):
        w['t'] = t.strip()
    return [w for w in words if w['t']]


def grid(words, width, height):
    """Spaltenmitten (1–8) und Zeilenmitten (A–F) aus dem Rahmen der Seite."""
    # Spaltennummern stehen ganz oben im Rahmen (darunter folgen oft Pin-Nummern)
    digits = [w for w in words if re.fullmatch(r'[1-8]', w['t']) and w['y'] < height * 0.04]
    top = min((w['y'] for w in digits), default=0)
    cols = {}
    for w in digits:
        if w['y'] - top < 2:
            cols.setdefault(int(w['t']), []).append((w['x'] + w['x1']) / 2)
    rows = {}
    for w in words:
        if re.fullmatch(r'[A-F]', w['t']) and w['x'] < width * 0.025:
            rows.setdefault(w['t'], []).append((w['y'] + w['y1']) / 2)
    if len(cols) < 6 or len(rows) < 5:
        return None
    return ({k: sum(v) / len(v) for k, v in cols.items()}, {k: sum(v) / len(v) for k, v in rows.items()})


def field(g, x, y):
    if not g:
        return None
    cols, rows = g
    col = min(cols, key=lambda k: abs(cols[k] - x))
    row = min(rows, key=lambda k: abs(rows[k] - y))
    return f'{row}{col}'


def vertical_runs(page):
    """Senkrechte Leitungen der Seite als durchgehende Stücke: {x: [(y0, y1), …]}.
    Kleine Lücken (Steckersymbol, Pin-Nummer) bis 12 pt gelten als durchgehend."""
    m = page_matrix(page)
    by_x = {}
    level = []
    for d in page.get_drawings():
        if (d.get('width') or 0) < 0.3:
            continue  # dünne Linien: Rahmen, Raster, Bemaßung
        for it in d['items']:
            if it[0] != 'l':
                continue
            a, b = it[1] * m, it[2] * m
            if abs(a.x - b.x) < 0.3 and abs(a.y - b.y) > 0.5:
                by_x.setdefault(round(a.x * 2) / 2, []).append((min(a.y, b.y), max(a.y, b.y)))
            elif abs(a.y - b.y) < 0.3 and abs(a.x - b.x) > 2:
                level.append((a.x, b.x, (a.y + b.y) / 2))
    runs = {}
    for x, segs in by_x.items():
        segs.sort()
        merged = [list(segs[0])]
        for y0, y1 in segs[1:]:
            if y0 - merged[-1][1] <= 12:
                merged[-1][1] = max(merged[-1][1], y1)
            else:
                merged.append([y0, y1])
        runs[x] = merged
    return runs, corners(runs, level)


def corners(runs, level):
    """Leitungen, die abknicken: waagrechtes Stück, dessen beide Enden genau an Enden senkrechter Stücke liegen.
    Nur eindeutige Ecken (Abzweige und Kreuzungen nicht). Ergebnis: {Stück: Stück, zu dem es gehört}."""
    ends = []
    for x, merged in runs.items():
        for i, (y0, y1) in enumerate(merged):
            ends.append((x, y0, f'{x}:{i}'))
            ends.append((x, y1, f'{x}:{i}'))

    def at(x, y):
        return {k for ex, ey, k in ends if abs(ex - x) < 0.6 and abs(ey - y) < 0.8}

    touch = {}
    for xa, xb, y in level:
        for x in (xa, xb):
            touch[(round(x), round(y))] = touch.get((round(x), round(y)), 0) + 1
    joined = {}

    def root(k):
        while k in joined:
            k = joined[k]
        return k

    for xa, xb, y in level:
        if touch[(round(xa), round(y))] > 1 or touch[(round(xb), round(y))] > 1:
            continue
        a, b = at(xa, y), at(xb, y)
        if len(a) != 1 or len(b) != 1:
            continue
        ra, rb = root(a.pop()), root(b.pop())
        # kleine Vierecke (Spulen, Symbole) sind keine Leitungen
        if ra != rb:
            joined[rb] = ra
    return {k: root(k) for k in joined}


def wire_of(runs, x0, y):
    """Leitung, an der eine Pin-Nummer steht (die Nummer steht rechts neben der Linie)."""
    best = None
    for x, merged in runs.items():
        if not (x0 - 4.5 <= x <= x0 + 1):
            continue
        for i, (a, b) in enumerate(merged):
            if a - 12 <= y <= b + 12:
                d = abs(x0 - 1.5 - x)
                if best is None or d < best[0]:
                    best = (d, f'{x}:{i}')
    return best[1] if best else None


FUSE_RE = re.compile(r'^-?(?:A?F\d{1,4})(?:\.F\d{1,3})?$')
RATING_RE = re.compile(r'^\d{1,3}(?:[.,]\d)?A$')


def fuse_table(words):
    """Sicherungsbelegung: Tabelle „BESCHREIBUNG SICHERUNG | BMK | WERT | FARBE“ (oft zweispaltig).
    Ergebnis: [{fuse, rating, colour, text}] – eine Zeile je Verbraucher."""
    heads = [w for w in words if w['t'] == 'BMK']
    values = [w for w in words if w['t'] == 'WERT']
    if not heads or not values:
        return []
    rows = []
    for h in heads:
        v = min(values, key=lambda w: abs(w['x'] - h['x']))
        if not (0 < v['x'] - h['x'] < 120) or abs(v['y'] - h['y']) > 3:
            continue
        colour_x = v['x'] + (v['x'] - h['x']) * 0.8
        # Beschreibung steht links vom BMK: ab der Farbspalte der Tabellenhälfte davor bzw. ab dem Rahmen
        left = [o for o in heads if o['x'] < h['x'] - 50]
        desc_from = (max(o['x'] for o in left) + (v['x'] - h['x']) * 1.8 + 40) if left else 45
        cells = []
        for w in words:
            if w['y'] <= h['y'] + 4 or w['x'] > colour_x + 60 or w['x'] < desc_from:
                continue
            if w['x'] > h['x'] + 260:
                continue
            cells.append(w)
        for fuse in sorted((w for w in cells if abs(w['x'] - h['x']) < 25 and FUSE_RE.match(w['t'])), key=lambda w: w['y']):
            line = [w for w in cells if abs(w['y'] - fuse['y']) < 2]
            rating = next((w['t'] for w in line if abs(w['x'] - v['x']) < 25 and RATING_RE.match(w['t'])), None)
            colour = next((w['t'] for w in line if abs(w['x'] - colour_x) < 30 and re.fullmatch(r'[A-Z]{2,3}', w['t'])), None)
            text = ' '.join(w['t'] for w in sorted(line, key=lambda w: w['x']) if w['x'] < h['x'] - 10).strip()
            if text:
                rows.append({'fuse': fuse['t'].lstrip('-'), 'rating': rating, 'colour': colour, 'text': text[:120]})
    return rows


def join_words(words):
    """Beschriftungen als Wortgruppen („AUS HINTEN RECHTS“): manche Pläne trennen an Leerzeichen."""
    out = []
    for w in sorted(words, key=lambda w: (round(w['y']), w['x'])):
        prev = next((o for o in reversed(out[-6:]) if abs(o['y'] - w['y']) < 1 and 0 <= w['x'] - o['x1'] < 3.5), None)
        if prev and re.match(r'^[A-ZÄÖÜ0-9(/]', w['t']) and re.match(r'^[A-ZÄÖÜ]', prev['t']):
            prev['t'] += ' ' + w['t']
            prev['x1'] = w['x1']
        else:
            out.append(dict(w))
    return out


def index_page(page):
    k = page_matrix(page).a if page.rotation == 0 else 1
    width, height = page.rect.width * k, page.rect.height * k
    words = choose_encoding(page_words(page))
    g = grid(words, width, height)
    runs, bends = vertical_runs(page)
    phrases = join_words(words)
    wire_ids = {}
    tags = []
    tag_words = []
    for w in words:
        m = TAG_RE.match(w['t'])
        if m:
            tags.append({'tag': m.group(1), 'x': round(w['x'], 1), 'y': round(w['y'], 1), 'field': field(g, w['x'], w['y'])})
            tag_words.append((m.group(1), w))
    # Pin-Nummern gehören zum nächsten Kennzeichen links davon auf etwa gleicher Höhe:
    # „-A44.X3 6“ (Stecker am Steuergerät) oder „-X7.S“ mit mehreren Pins darüber.
    pins = []
    for o in words:
        if not PIN_RE.match(o['t']) or len(o['t']) > 3:
            continue
        owners = [(tag, w) for tag, w in tag_words if -10 <= o['y'] - w['y'] <= 3 and 0 <= o['x'] - w['x1'] < 120]
        # Klemmen im Symbol („X1“ an der Ventilspule) haben links kein Kennzeichen; das nächste gehört zum Nachbarbauteil.
        # Über größeren Abstand zählen deshalb nur Stecker („-X7.S“, „-B50.X“ mit mehreren Pins nebeneinander).
        owners = [(tag, w) for tag, w in owners if o['x'] - w['x1'] < NEAR or tag[0] == 'X' or '.' in tag]
        if not owners:
            continue
        tag, w = min(owners, key=lambda tw: (o['x'] - tw[1]['x1']) + 4 * abs(o['y'] - tw[1]['y']))
        px = (o['x'] + o['x1']) / 2
        rec = {'tag': tag, 'pin': o['t'], 'x': round(px, 1), 'y': round(o['y'], 1), 'field': field(g, px, o['y'])}
        wire = wire_of(runs, o['x'], (o['y'] + o['y1']) / 2)
        if wire:
            wire = bends.get(wire, wire)
            rec['w'] = wire_ids.setdefault(wire, len(wire_ids) + 1)
        c = CONNECTOR_RE.match(tag)
        if c and o['x'] - w['x1'] < 25 and abs(o['y'] - w['y']) < 2.5:
            # Signalname des Steuergeräts („A44.E0.1“) steht unter (Eingang) oder über (Ausgang) dem Stecker
            near = [s for s in words if s['t'].startswith(c.group(1) + '.') and not s['t'].startswith(tag)
                    and 8 < abs(s['y'] - w['y']) < 35 and w['x'] - 40 < s['x'] < o['x1'] + 70]
            cx = (w['x'] + o['x1']) / 2
            signal = min(near, key=lambda s: abs((s['x'] + s['x1']) / 2 - cx)) if near else None
            if signal:
                rec['signal'] = signal['t']
                down = signal['y'] > w['y']
                sy = signal['y']
                lines = [s for s in phrases if (4 < s['y'] - sy < 40 if down else 4 < sy - s['y'] < 40)
                         and signal['x'] - 25 < s['x'] < signal['x'] + 45
                         and WORD_RE.match(s['t']) and not s['t'].startswith('LSB-') and s['t'] != 'PWM']
                label = ' '.join(s['t'] for s in sorted(lines, key=lambda s: (round(s['y']), s['x'])))
                if label:
                    rec['label'] = label[:120]
            refs = sorted({s['t'][1:] for s in words if REF_RE.match(s['t']) and abs(s['y'] - w['y']) < 22
                           and w['x'] - 10 < s['x'] < o['x1'] + 40})
            if refs:
                rec['refs'] = refs
        pins.append(rec)
    # Lage der benutzten Leitungen: Nummer → [x, y oben, y unten]
    wires = {}
    for key, num in wire_ids.items():
        x, i = key.split(':')
        y0, y1 = runs[float(x)][int(i)]
        wires[num] = [float(x), round(y0, 1), round(y1, 1)]
    return {'width': round(width), 'height': round(height), 'tags': tags, 'pins': pins, 'wires': wires,
            'fuses': fuse_table(words)}


def title_block(words):
    """Schriftfeld unten rechts: Blattnummer, Anlage (=U Unterwagen …) und Zeichnungsnummer."""
    if not words:
        return None
    height = max(w['y1'] for w in words)
    low = [w for w in words if w['y'] > height * 0.85]

    def right_of(label, dx, dy0, dy1, pattern=None):
        labs = [w for w in low if w['t'] == label]
        if not labs:
            return None
        lab = max(labs, key=lambda w: w['x'])
        cand = [w for w in low if w is not lab and 0 < w['x'] - lab['x1'] < dx and dy0 <= w['y'] - lab['y'] <= dy1
                and (pattern is None or re.fullmatch(pattern, w['t']))]
        if not cand:
            return None
        return min(cand, key=lambda w: (w['x'] - lab['x1']) + 3 * abs(w['y'] - lab['y']))['t']

    blatt = right_of('Blatt', 30, -10, 2, r'\d{1,4}')
    if not blatt:
        return None
    anlage = right_of('Anlage', 45, -4, 4, r'=?[A-Z]{1,2}')
    zeich = right_of('Zeich-Nr.', 160, -8, 1)
    return {'blatt': int(blatt), 'anlage': anlage.lstrip('=') if anlage else None, 'zeich': zeich}


def sheet_keys(doc):
    """Blattkennung je Seite („O-60“, „U-128“) wie in den Fehlertexten. Ein Plan enthält meist zwei
    Zeichnungen (Ober- und Unterwagen); die mit Anlage U ist der Unterwagen. Seiten ohne Anlage
    (Deckblatt, Inhaltsverzeichnis) bekommen keine Kennung."""
    blocks = {}
    for i, page in enumerate(doc):
        tb = title_block(choose_encoding(page_words(page)))
        if tb:
            blocks[i + 1] = tb
    # Liebherr-Zeichnungsnummern: „…-920.…“ Unterwagen, „…-932.…“ Oberwagen; sonst entscheidet die Mehrheit der Anlagen
    votes = {}
    for tb in blocks.values():
        if tb['zeich'] and tb['anlage']:
            v = votes.setdefault(tb['zeich'], [0, 0])
            v[0 if tb['anlage'] == 'U' else 1] += 1
    lower = set()
    for zeich, (u, other) in votes.items():
        group = re.search(r'-(\d{3})\.', zeich)
        if (group and group.group(1) == '920') or (not (group and group.group(1) == '932') and u > other):
            lower.add(zeich)
    keys = {}
    seen = set()
    for page_no, tb in sorted(blocks.items()):
        if not tb['anlage'] or not tb['zeich']:
            continue
        key = f"{'U' if tb['zeich'] in lower else 'O'}-{tb['blatt']}"
        if key in seen:
            continue
        seen.add(key)
        keys[page_no] = key
    return keys


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    out = []
    for spec in sys.argv[2:]:
        model, document, path = spec.split(':', 2)
        doc = pymupdf.open(path)
        pages = []
        for i, page in enumerate(doc):
            p = index_page(page)
            if p['tags'] or p['fuses']:
                pages.append({'page_no': i + 1, **p})
        out.append({'crane_model': model, 'document': document, 'pages': pages, 'sheet_keys': sheet_keys(doc)})
        print(f'{model} {document}: {len(pages)} Seiten, {sum(len(p["pins"]) for p in pages)} Pins, '
              f'{sum(len(p["tags"]) for p in pages)} Kennzeichen', file=sys.stderr)
    with open(sys.argv[1], 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)


if __name__ == '__main__':
    main()
