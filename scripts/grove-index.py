#!/usr/bin/env python3
"""Index aus Grove-GMK-Schaltplänen (PDF mit echtem Text, SEE-Export von Manitowoc).

Aufruf (braucht PyMuPDF):
  python scripts/grove-index.py ausgabe.json MODELL:DOKUMENT:datei.pdf [...]
  z. B. GMK5150XL:schaltplan:GMK_5150XL_ele.pdf  GMK5120L:schaltplan-004:GMK_5120L_ele.pdf

Ausgabe (JSON-Liste je Dokument):
  pages: [{page_no, sheet_key, text, tags, pins, wires}]  (wie schaltplan-index.py)
  components: [{bmk, title, title_en, area}]
Seiten mit `npm run handbuch:import -- … --seiten`, Kennzeichen/Pins mit `npm run schaltplan:import`,
Bauteile mit `npm run bauteile:import`. Blattkennung „23/4“ = Anlage 23, Blatt 4 (im Plan: =23\\4.6).

Im Steuergerätekasten steht der Signalname (das Kennzeichen des Bauteils, „Y2304“), darüber oder
darunter die Pinnummer am Stecker („-IOL30_2“). Unten auf dem Blatt stehen die Funktionen,
deutsch über englisch.
"""
import json
import re
import sys

import pymupdf

TAG_RE = re.compile(r'^-([A-Z]{1,3}\d{4,5}[A-Z]?|(?:CCM|IOL|IOS|MMI)_?\d\d|F\d{1,2}_\d\d|X[PS][A-Z]?\d{1,4})$')
PART_RE = re.compile(r'^[A-Z]{1,2}\d{4,5}[A-Z]?$')
PLUG_RE = re.compile(r'^-?(CCM|IOL|IOS|MMI)_?(\d\d)(?:_(\d))?$')


def lines_of(page):
    """Textzeilen mit Lage (doppelt gedruckte und unsichtbare Zeilen nur einmal)."""
    seen = {}
    for block in page.get_text('dict')['blocks']:
        for line in block.get('lines', []):
            spans = line['spans']
            size = max(s['size'] for s in spans)
            if size < 3 or size > 40:
                continue
            text = ' '.join(''.join(s['text'] for s in spans).split())
            if not text:
                continue
            x0, y0, x1, y1 = line['bbox']
            seen.setdefault((round(x0 / 2), round(y0 / 2), text), {
                't': text, 'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1, 'size': size, 'h': abs(line['dir'][0]) > 0.9})
    return list(seen.values())


def words_of(page):
    seen = {}
    for w in page.get_text('words'):
        seen.setdefault((round(w[0] / 2), round(w[1] / 2), w[4]), {'t': w[4], 'x0': w[0], 'y0': w[1], 'x1': w[2], 'y1': w[3]})
    return list(seen.values())


def mid(o):
    return (o['x0'] + o['x1']) / 2, (o['y0'] + o['y1']) / 2


def title_block(lines, words):
    """Anlage (=23), Blatt (4/6), Zeichnungsnummer und deutscher Titel aus dem Schriftfeld."""
    low = [l for l in lines if l['h'] and l['y0'] > 755]
    head = next((l for l in low if l['t'].startswith('Title in primary')), None)
    draw = next((l for l in low if l['t'].startswith('Drawing No.')), None)
    sheet = next((l for l in low if l['t'].startswith('Sheet / Feuille')), None)
    out = {'group': None, 'sheet': None, 'drawing': None, 'title': ''}
    if head:
        t = [l for l in low if 2 < l['y0'] - head['y0'] < 32 and -3 < l['x0'] - head['x0'] < 60 and l['size'] > 7]
        title = ' '.join(l['t'] for l in sorted(t, key=lambda l: l['y0'])).strip()
        out['title'] = re.sub(r'^(Plan, E-Schalt-|E\.?-?\s?-?SCHALTPLAN)\s*', '', title, flags=re.I).strip() or title
        if out['title'].isupper():
            out['title'] = ' '.join(w if len(w) <= 3 else w.capitalize() for w in out['title'].split())
    if draw:
        d = next((l for l in low if re.fullmatch(r'\d{8}', l['t']) and abs(l['y0'] - draw['y0']) < 20 and l['x0'] > draw['x0']), None)
        out['drawing'] = d['t'] if d else None
        g = [l for l in low if re.fullmatch(r'=?\s?\d\d', l['t']) and 0 <= l['x0'] - draw['x0'] < 20 and 20 < l['y0'] - draw['y0'] < 40]
        out['group'] = re.sub(r'\D', '', g[0]['t']) if g else None
    if sheet:
        n = [w for w in words if re.fullmatch(r'\d{1,3}', w['t']) and 2 < w['y0'] - sheet['y0'] < 16 and -5 < w['x0'] - sheet['x0'] < 40]
        if n:
            out['sheet'] = int(min(n, key=lambda w: w['x0'])['t'])
    return out


def field(x, y, width, height):
    col = min(8, max(1, int((x - width * 0.093) / (width * 0.878 / 8)) + 1))
    row = min(5, max(0, int((y - height * 0.04) / (height * 0.87 / 6))))
    return 'ABCDEF'[row] + str(col)


NOISE = re.compile(r'^(\(|\*\)|[<>]|=|\+BE|-?X[PS]|SP_|LP_|BE\d|Title|Sheet|Drawing|Design|Depart|Date|Modif|ECO|Desc|Size|Revision|Manitowoc|TEEW)')


def arrows_of(page, top):
    """Gezeichnete Klammerpfeile „<“ und „>“ als [(zeichen, x, y)]."""
    ends = {}
    for d in page.get_cdrawings():
        for it in d['items']:
            if it[0] != 'l':
                continue
            (x0, y0), (x1, y1) = it[1], it[2]
            if y0 < top or not (2 < abs(x0 - x1) < 10 and 1 < abs(y0 - y1) < 8):
                continue
            ends.setdefault((round(x0), round(y0)), []).append((x1 - x0, y1 - y0))
            ends.setdefault((round(x1), round(y1)), []).append((x0 - x1, y0 - y1))
    out = []
    for (x, y), v in ends.items():
        if any(a[1] > 0 for a in v) and any(a[1] < 0 for a in v):
            if all(a[0] > 0 for a in v):
                out.append(('<', x, y))
            elif all(a[0] < 0 for a in v):
                out.append(('>', x, y))
    return out


def labels_of(lines, top, arrows):
    """Funktionstexte unten auf dem Blatt: deutsche Zeile mit englischer Zeile darunter."""
    cand = [l for l in lines if l['h'] and 5.5 < l['size'] < 9.5 and top < l['y0'] < 762
            and re.search('[A-Za-zÄÖÜäöüß]{3,}', l['t']) and not NOISE.match(l['t'])
            and not re.fullmatch(r'[-=+]?[A-Z]{1,4}_?\d.*', l['t'])]
    cand.sort(key=lambda l: (l['y0'], l['x0']))
    used, out = set(), []
    for i, a in enumerate(cand):
        if i in used:
            continue
        ax = (a['x0'] + a['x1']) / 2
        best = None
        for j in range(i + 1, len(cand)):
            b = cand[j]
            if j in used or not 6 < b['y0'] - a['y0'] < 14:
                continue
            if (abs((b['x0'] + b['x1']) / 2 - ax) < 14 or abs(b['x0'] - a['x0']) < 3) and (best is None or b['y0'] < cand[best]['y0']):
                best = j
        if best is None:
            out.append({'de': a['t'], 'en': '', 'x0': a['x0'], 'x1': a['x1'], 'y': a['y0'], 'single': True})
            continue
        used.update((i, best))
        b = cand[best]
        out.append({'de': a['t'], 'en': b['t'], 'x0': min(a['x0'], b['x0']), 'x1': max(a['x1'], b['x1']), 'y': a['y0']})
    # Bereich der Klammerpfeile „< … >“ auf gleicher Höhe
    for o in out:
        near = [m for m in arrows if -4 < m[2] - o['y'] < 24]
        left = [m[1] for m in near if m[0] == '<' and m[1] <= o['x0'] + 3]
        right = [m[1] for m in near if m[0] == '>' and m[1] >= o['x1'] - 3]
        o['marked'] = bool(left and right)
        o['l'] = max(left, default=o['x0'] - 25)
        o['r'] = min(right, default=o['x1'] + 25)
    # nur einsprachige Texte zwischen Klammerpfeilen zählen als Funktion
    return [o for o in out if o['marked'] or not o.get('single')]


def label_for(labels, x):
    """Engster Funktionstext über dem Bauteil, dazu der umfassende („Abstützzylinder Aus – vorne links“)."""
    hit = [o for o in labels if o['l'] - 6 <= x <= o['r'] + 6]
    if not hit:
        return None
    own = min(hit, key=lambda o: (round((o['r'] - o['l']) / 40), -o['y']))
    wide = own['r'] - own['l']
    over = [o for o in hit if o['marked'] and o['r'] - o['l'] > wide * 1.4 and o['l'] <= own['l'] + 12 and o['r'] >= own['r'] - 12
            and o['de'].lower() not in own['de'].lower()]
    if not over:
        return own
    top = min(over, key=lambda o: o['r'] - o['l'])
    return {'de': f"{own['de']} – {top['de']}", 'en': f"{own['en']} – {top['en']}".strip(' –')}


def index_page(page):
    width, height = page.rect.width, page.rect.height
    lines, words = lines_of(page), words_of(page)
    tb = title_block(lines, words)
    labels = labels_of(lines, height * 0.60, arrows_of(page, height * 0.60))
    tags, parts, pins = [], {}, []
    words = [w for w in words if w['y0'] < 765]
    for w in words:
        m = TAG_RE.match(w['t'])
        if not m:
            continue
        cx, cy = mid(w)
        tag = re.sub(r'^(CCM|IOL|IOS|MMI)_', r'\1', m.group(1))
        tags.append({'tag': tag, 'x': round(w['x0'], 1), 'y': round(w['y0'], 1), 'field': field(cx, cy, width, height)})
        if PART_RE.match(tag) and tag[0] in 'ABEGHKMRSYU' and not tag.startswith(('BE', 'SP')):
            parts.setdefault(tag, w['x1'] + 12)  # das Symbol steht rechts neben dem Kennzeichen
    plugs = [(mid(w), PLUG_RE.match(w['t'])) for w in words if PLUG_RE.match(w['t'])]
    nums = [w for w in words if re.fullmatch(r'\d{1,2}', w['t'])]
    for w in words:
        if not PART_RE.match(w['t']) or w['t'][0] not in 'ABEGHIKMRSY':
            continue
        x, y = mid(w)
        near = [(abs(mid(n)[1] - y) + 3 * abs(mid(n)[0] - x), n) for n in nums if abs(mid(n)[0] - x) < 9 and 8 < abs(mid(n)[1] - y) < 55]
        if not near:
            continue
        n = min(near, key=lambda e: e[0])[1]
        nx, ny = mid(n)
        # Steckername mit Steckernummer („-IOL30_2“) links auf Höhe der Pinnummer
        c = [(x - p[0], g) for p, g in plugs if g.group(3) and -5 < x - p[0] < 1000 and abs(p[1] - ny) < 45]
        c = c or [(x - p[0], g) for p, g in plugs if not g.group(3) and -5 < x - p[0] < 1000 and abs(p[1] - ny) < 60]
        if not c:
            continue
        g = min(c, key=lambda e: e[0])[1]
        lab = label_for(labels, nx)
        pins.append({'tag': f'{g.group(1)}{g.group(2)}.{g.group(3) or "1"}', 'pin': n['t'], 'x': round(nx, 1), 'y': round(ny, 1),
                     'field': field(nx, ny, width, height), 'signal': w['t'],
                     'label': lab['de'][:120] if lab else None, 'label_en': lab['en'][:120] if lab else None})
    # Schreibfehler im Plan: zweimal dasselbe Signal, an der zweiten Leitung hängt aber ein anderes Bauteil
    for p in pins:
        if sum(q['signal'] == p['signal'] for q in pins) > 1:
            under = [t for t, x in parts.items() if abs(x - p['x']) < 16 and t[0] == p['signal'][0]]
            if len(under) == 1:
                p['signal'] = under[0]
    comps = {}
    for bmk, x in parts.items():
        p = next((p for p in pins if p['signal'] == bmk and p['label']), None)
        lab = label_for(labels, x)
        comps[bmk] = (p['label'], p['label_en']) if p else (lab['de'], lab['en']) if lab else (None, None)
    body = [l['t'] for l in sorted(lines, key=lambda l: (round(l['y0'] / 6), l['x0'])) if l['x0'] > 100 and l['y0'] < 765]
    text = '\n'.join(x for x in [' – '.join(x for x in [tb['title'], ', '.join(dict.fromkeys(o['de'] for o in labels))[:100]] if x), *body] if x)
    return tb, text, tags, pins, comps


LOCATION_RE = re.compile(r'^([ABHKMSY]\d{4,5}[A-Z]?|(?:CCM|IOL|IOS)\d\d)(?:\*\))?$')


def locations_of(page):
    """Blatt „Anlagenkennzeichnung“: wo sitzt welches Bauteil? Ergebnis ([(bmk, x, y, feld/bereich)], ist_tabelle).
    Entweder Pfeile auf Ansichten (Feld im Blatt) oder eine Tabelle je Bereich („UL1“ … „UR5“)."""
    words = [w for w in words_of(page) if w['y0'] < 765]
    zones = [w for w in words if re.fullmatch(r'U[LMR]\d', w['t'])]
    rows = {}
    for w in zones:
        rows.setdefault(round(w['y0'] / 4), []).append(w)
    head = max(rows.values(), key=len, default=[])
    # Tabelle: alle Bereiche stehen nebeneinander in einer Kopfzeile
    table = len({w['t'] for w in head}) >= 9
    out = {}
    for w in words:
        m = LOCATION_RE.match(w['t'])
        if not m:
            continue
        x, y = mid(w)
        where = min(head, key=lambda z: abs(mid(z)[0] - x))['t'] if table else field(x, y, page.rect.width, page.rect.height)
        out.setdefault(m.group(1), (m.group(1), round(x, 1), round(y, 1), where))
    return list(out.values()), table


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    out = []
    for spec in sys.argv[2:]:
        model, document, path = spec.split(':', 2)
        pages, comps, used = [], {}, set()
        map_page = None  # Übersicht der Bereiche UL1 … UR5 zur Tabelle auf dem Folgeblatt
        for i, page in enumerate(pymupdf.open(path)):
            tb, text, tags, pins, found = index_page(page)
            if 'legende' in tb['title'].lower():
                found = {}  # Beispiele der Zeichenerklärung sind keine Bauteile des Krans
            head = tb['group'] or tb['drawing']
            key = f"{head}/{tb['sheet']}" if head and tb['sheet'] else None
            if key in used and tb['drawing']:
                key = f"{key} ({tb['drawing'][-5:]})"  # gleiche Anlage in mehreren Zeichnungen
            if key in used:
                key = None
            used.add(key)
            for bmk, (de, en) in found.items():
                c = comps.setdefault(bmk, {'bmk': bmk, 'title': None, 'title_en': None, 'area': None, 'pin': False})
                has_pin = any(p['signal'] == bmk for p in pins)
                if de and (not c['title'] or (has_pin and not c['pin'])):
                    c.update(title=de[:120], title_en=(en or '')[:120])
                if not c['area'] or (has_pin and not c['pin']):
                    c['area'] = tb['title']
                c['pin'] = c['pin'] or has_pin
            for p in pins:
                p.pop('label_en')
            pages.append({'page_no': i + 1, 'sheet_key': key, 'text': text, 'tags': tags, 'pins': pins, 'wires': {}})
            if tb['title'].startswith('Anlagenkennzeichnung'):
                places, table = locations_of(page)
                if tb['sheet'] == 1:
                    map_page = pages[-1]
                target = map_page if table and map_page else pages[-1]
                # „@“ = Lage am Kran (kein Schaltplan-Kennzeichen)
                target['tags'].extend({'tag': f'@{b}', 'x': x, 'y': y, 'field': where} for b, x, y, where in places)
                for b, *_ in places:
                    if PART_RE.match(b):
                        comps.setdefault(b, {'bmk': b, 'title': None, 'title_en': None, 'area': tb['title'].split()[-1], 'pin': False})
        out.append({'crane_model': model, 'document': document, 'pages': pages,
                    'components': [{k: v for k, v in c.items() if k != 'pin'} for _, c in sorted(comps.items())]})
        print(f"{model} {document}: {len(pages)} Seiten, {sum(len(p['pins']) for p in pages)} Pins, {len(comps)} Bauteile, "
              f"{sum(1 for c in comps.values() if c['title'])} mit Bezeichnung, {sum(1 for p in pages if p['sheet_key'])} Blattkennungen", file=sys.stderr)
    with open(sys.argv[1], 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)


if __name__ == '__main__':
    main()
