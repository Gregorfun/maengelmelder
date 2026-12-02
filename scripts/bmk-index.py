#!/usr/bin/env python3
"""Liebherr-BMK-Liste („BMK – Bauteileübersicht“, PDF) in Bauteile zerlegen.

Jede Seite zeigt eine Baugruppe als Bild mit Beschriftungen. Oben links steht die Gliederung
(„Krankabine:“ / „Steuerstand“ / „LICCON-Monitor, Pedale“), jede Beschriftung ist ein Textblock:
Kennzeichen in der ersten Zeile, darunter die Beschreibung, ggf. eine Tabelle „LSB Adr“ mit
Bus und Adresse (auch als eigener Block direkt darunter).

Aufruf (braucht PyMuPDF):
  python scripts/bmk-index.py ausgabe.json MODELL:QUELLE:WAGEN:datei.pdf [...]
  WAGEN: oberwagen, unterwagen oder motor
Ausgabe (JSON-Liste je Datei, für server/kb-import.js):
  [{ crane_model, source, wagon, components: [{ bmk, area, group_name, title, description, lsb_address }] }]
description hat dieselbe Form wie die bisherigen Daten (Zeilen, „LSB Adr“, dann „Bus Adresse“ je Zeile),
daraus liest die Fehlercode-Hilfe die LSB-Teilnehmer.
"""
import json
import re
import sys

import pymupdf

BMK_RE = re.compile(r'^-?([A-Z]{1,4}\d{1,4}[A-Z]?(?:\.[A-Z0-9]{1,4})?\*?)$')
NUM_RE = re.compile(r'^(?:[A-H] ?)?\d{1,2}(?:\s*-\s*\d{1,2})?(?: \d{1,2})?$')
DOTS_RE = re.compile(r'\.{5,}')
SKIP_RE = re.compile(r'Copyright|Customer Service|Ersteller:|Bauteileübersicht|\bvon\s+\d+\s*$|^liebherr$', re.I)


def block_lines(b):
    """Zeilen eines Textblocks; Silbentrennung (weiches Trennzeichen am Zeilenende) wird zusammengefügt."""
    out = []
    join = False
    for line in b['lines']:
        t = re.sub(r'[ \t]+', ' ', ''.join(s['text'] for s in line['spans'])).strip()
        if not t:
            continue
        soft = t.endswith('\xad')
        t = t.rstrip('\xad').replace('\xad', '')
        if join and out:
            out[-1] += t
        else:
            out.append(t)
        join = soft
    return out


def split_lsb(lines):
    """Beschreibung und LSB-Tabelle („LSB“ „Adr“, dann je Teilnehmer eine Zeile Bus und eine Zeile Adresse)."""
    for i, line in enumerate(lines):
        if line == 'LSB' or re.match(r'LSB Adr\.?', line):
            rest = lines[i + 1:] if line == 'LSB' else [re.sub(r'^LSB Adr\.?', '', line).strip()] + lines[i + 1:]
            if rest and rest[0] in ('Adr', 'Adr.'):
                rest = rest[1:]
            rest = [r for r in rest if r]
            if len(rest) == 1 or any(' ' in r and not re.search(r'\d\s*-\s*\d|^[A-H] \d', r) for r in rest):
                # alles in einer Zeile: „1 20 6 20“
                toks = ' '.join(rest).split()
                rest = toks
            pairs = [f'{rest[k]} {rest[k + 1]}' for k in range(0, len(rest) - 1, 2)]
            return lines[:i], pairs
    return lines, []


def labels_of(lines):
    """Ein Block kann mehrere Beschriftungen enthalten: jede Zeile, die nur ein Kennzeichen ist, beginnt eine neue."""
    out = []
    for i, line in enumerate(lines):
        m = BMK_RE.match(line)
        # mitten im Block nur, wenn noch Beschreibung folgt (sonst ist es Text wie „RS232“)
        if m and (i == 0 or (i + 1 < len(lines) and not out[-1][1] == [] and not BMK_RE.match(lines[i + 1]))
                  or (i + 1 < len(lines) and out and out[-1][1] == [])):
            out.append([m.group(1), []])
        elif out:
            out[-1][1].append(line)
        else:
            return []
    return out


def heading(blocks, width):
    """Gliederung oben links: „Bereich:“, Gruppe, Titel."""
    cand = [b for b in blocks if b['bbox'][1] < 120 and b['bbox'][0] < width * 0.4]
    for b in sorted(cand, key=lambda b: b['bbox'][1]):
        lines = block_lines(b)
        if lines and lines[0].endswith(':') and not BMK_RE.match(lines[0]):
            area = lines[0].rstrip(':').strip()
            group = lines[1] if len(lines) > 1 else None
            title = ', '.join(lines[2:]) if len(lines) > 2 else None
            return b, area, group, title
    return None, None, None, None


def parse(path):
    doc = pymupdf.open(path)
    out = []
    seen = {}
    area = group = title = None
    for page in doc:
        width, height = page.rect.width, page.rect.height
        blocks = [b for b in page.get_text('dict')['blocks'] if b['type'] == 0]
        blocks = [b for b in blocks if height * 0.06 < b['bbox'][1] < height * 0.92]
        blocks = [b for b in blocks if not any(SKIP_RE.search(l) for l in block_lines(b)[:1])]
        head, a, g, t = heading(blocks, width)
        if head is not None:
            area, group, title = a, g, t
        labels = []
        tables = []
        numbers = []
        for b in blocks:
            if b is head:
                continue
            lines = block_lines(b)
            if not lines or any(DOTS_RE.search(l) for l in lines):
                continue  # Stichwortverzeichnis („K400........ 18“)
            if lines[0] == 'LSB' or re.match(r'LSB Adr\.?', lines[0]):
                tables.append({'bbox': b['bbox'], 'pairs': split_lsb(lines)[1]})
                continue
            if all(NUM_RE.match(l) for l in lines):
                numbers.append({'bbox': b['bbox'], 'lines': lines})
                continue
            found = labels_of(lines)
            for k, (bmk, rest) in enumerate(found):
                desc, pairs = split_lsb(rest)
                # nur die letzte Beschriftung im Block kann die LSB-Tabelle darunter haben
                labels.append({'bmk': bmk, 'bbox': b['bbox'], 'desc': desc, 'pairs': pairs, 'last': k == len(found) - 1})
        # Zahlen der Tabelle als eigener Block unter dem Kopf „LSB Adr“
        for nb in numbers:
            x0, y0, _, _ = nb['bbox']
            near = [t for t in tables if not t['pairs'] and 0 <= y0 - t['bbox'][3] < 10 and t['bbox'][0] - 10 < x0 < t['bbox'][2]]
            if near:
                vals = ' '.join(nb['lines']).split() if len(nb['lines']) == 1 else nb['lines']
                near[0]['pairs'] = [f'{vals[k]} {vals[k + 1]}' for k in range(0, len(vals) - 1, 2)]
        # eigene LSB-Tabelle direkt unter der Beschriftung
        for tb in tables:
            x0, y0, x1, _ = tb['bbox']
            near = [l for l in labels if l['last'] and -4 <= y0 - l['bbox'][3] < 14 and l['bbox'][0] - 30 < x0 < l['bbox'][2]]
            if near:
                lab = min(near, key=lambda l: (y0 - l['bbox'][3]) + abs(x0 - l['bbox'][0]) / 10)
                lab['pairs'] += [p for p in tb['pairs'] if p not in lab['pairs']]
        for lab in sorted(labels, key=lambda l: (round(l['bbox'][1]), l['bbox'][0])):
            desc = list(lab['desc'])
            if lab['pairs']:
                desc += ['LSB Adr'] + lab['pairs']
            comp = {
                'bmk': lab['bmk'],
                'area': area,
                'group_name': group,
                'title': title,
                'description': '\n'.join(desc) or None,
                'lsb_address': lab['pairs'][0] if lab['pairs'] else None,
            }
            key = lab['bmk'].rstrip('*')
            if key in seen:
                # dasselbe Bauteil auf mehreren Seiten: die ausführlichere Beschriftung gewinnt
                prev = seen[key]
                if len(comp['description'] or '') > len(prev['description'] or ''):
                    prev.update(comp)
                continue
            seen[key] = comp
            out.append(comp)
    return out


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    out = []
    for spec in sys.argv[2:]:
        model, source, wagon, path = spec.split(':', 3)
        comps = parse(path)
        out.append({'crane_model': model, 'source': source, 'wagon': wagon, 'components': comps})
        print(f'{model} {source}: {len(comps)} Bauteile', file=sys.stderr)
    with open(sys.argv[1], 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)


if __name__ == '__main__':
    main()
