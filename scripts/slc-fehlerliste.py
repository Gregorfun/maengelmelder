#!/usr/bin/env python3
"""Fehlerliste des Lenkcomputers SLC 019 103/104 (Mobil Elektronik, Hinterachslenkung Demag AC 40/AC 50).

Liest Kapitel „6 Fehlerliste“ (Ort – Fehlerart – Priorität – Beschreibung, Abhilfe) aus dem PDF und
schreibt Fehlercodes im Format von `npm run fehlercodes:import`:
  python scripts/slc-fehlerliste.py handbuch.pdf ausgabe.json AC40 [AC50 …]

Code: „L<Ort>-<Art>“, z. B. L40-02 = Winkelgeber Achse 1 Bahn 1, Kabelbruch. Der Lenkcomputer zeigt
Ort, Art und Priorität als drei Zahlen („40 02 1“); in der Fahrzeugakte findet die Suche nach „L40-02“,
„Ort 40“ oder „Winkelgeber Kabelbruch“ den Eintrag.
"""
import json
import re
import sys

import pymupdf

HEADER = re.compile(r'^(MOBIL|ELEKTRONIK|GMBH|Bedienungsanleitung|SLC 019|Seite \d+|Ort Fehlerart|Prio|Beschreibung, Abhilfe|6 Fehlerliste)')
NUM = re.compile(r'^(\d{2,3}),?$')
ORT_NAME = re.compile(r'^(\d{3}) ([A-Za-zÄÖÜ].*)$')    # „239 Elektronik“
ORT_ENTRY = re.compile(r'^(\d{3}) (\d{2}) (\S.*)$')   # „176 04 Plausibilität“: Ende eines Bereichs + erster Eintrag
ENTRY = re.compile(r'^(\d{2}) (\S.*)$')
PRIO = re.compile(r'^[0-3]$')
PRIO_TEXT = {
    '0': 'Warnung – Lenkverhalten nicht beeinträchtigt, Fahrbetrieb uneingeschränkt',
    '1': 'Mitlenken der Achse bis zur nächsten Geradeausstellung – eingeschränkter Fahrbetrieb',
    '2': 'Selbstständiges Lenken in die Geradeausstellung – eingeschränkter Fahrbetrieb',
    '3': 'Selbstzentrierung bzw. Sperren der Achse (sicherer Zustand) – eingeschränkter Fahrbetrieb',
}


def lines_of(pdf):
    doc = pymupdf.open(pdf)
    start = next(i for i, p in enumerate(doc) if '6 Fehlerliste' in p.get_text())
    out = []
    for p in doc[start:]:
        t = p.get_text()
        if out and 'Fehlerart' not in t:
            break  # Ende der Tabelle
        for l in t.split('\n'):
            l = l.strip()
            if l and not HEADER.match(l):
                out.append(l)
    return out


def parse(lines):
    entries = []
    ort = None
    i = 0
    n = len(lines)

    def is_prio(j):
        return j < n and PRIO.match(lines[j])

    while i < n:
        l = lines[i]
        oe = ORT_ENTRY.match(l)
        if oe and ort and is_prio(i + 1):
            last = int(ort['nums'][-1]) if ort['nums'] else int(oe.group(1))
            ort['nums'].extend(f'{k:02d}' for k in range(last + 1, int(oe.group(1)) + 1))
            entries.append({'ort': ort, 'art': oe.group(2), 'name': oe.group(3).strip(), 'prio': lines[i + 1], 'text': []})
            i += 2
            continue
        on = ORT_NAME.match(l)
        if on:
            name = [on.group(2)]
            i += 1
            while i < n and not ENTRY.match(lines[i]) and not NUM.match(lines[i]) and not is_prio(i):
                name.append(lines[i])
                i += 1
            ort = {'nums': [on.group(1)], 'name': ' '.join(name), 'detail': ''}
            continue
        if l in ('X', 'x'):
            i += 1
            continue
        m = ENTRY.match(l)
        # Eintrag: „02 Kabelbruch“ [+ Fortsetzung] + Priorität
        if m and ort and (is_prio(i + 1) or (i + 2 < n and not NUM.match(lines[i + 1]) and is_prio(i + 2))):
            name = m.group(2)
            j = i + 1
            if not is_prio(j):
                name += ' ' + lines[j]
                j += 1
            cur = {'ort': ort, 'art': m.group(1), 'name': name.strip(), 'prio': lines[j], 'text': []}
            entries.append(cur)
            i = j + 1
            continue
        # Eintrag mit Nummer allein auf der Zeile: „31“ / „Geschwindigkeit > 0“ / „1“
        if NUM.match(l) and ort and i + 2 < n and not NUM.match(lines[i + 1]) and is_prio(i + 2) and lines[i + 1] != '...':
            cur = {'ort': ort, 'art': NUM.match(l).group(1), 'name': lines[i + 1], 'prio': lines[i + 2], 'text': []}
            entries.append(cur)
            i += 3
            continue
        # Ort: Nummern (auch „05 … 19“ oder „40, 42, …“), dann Bezeichnung und evtl. Zuordnung „40=Achse1“
        if NUM.match(l):
            nums = []
            while i < n and (NUM.match(lines[i]) or lines[i] in ('...', '…')):
                if lines[i] in ('...', '…') and nums and i + 1 < n and NUM.match(lines[i + 1]):
                    a, b = int(nums[-1]), int(NUM.match(lines[i + 1]).group(1))
                    nums.extend(f'{k:02d}' for k in range(a + 1, b))
                elif NUM.match(lines[i]):
                    nums.append(NUM.match(lines[i]).group(1))
                i += 1
            name, detail = [], []
            while i < n and not ENTRY.match(lines[i]) and not NUM.match(lines[i]) and not ORT_ENTRY.match(lines[i]):
                (detail if '=' in lines[i] else name).append(lines[i])
                i += 1
            ort = {'nums': nums, 'name': ' '.join(name).replace('- ', '-').replace('u ng', 'ung'), 'detail': ' '.join(detail)}
            continue
        if entries:
            entries[-1]['text'].append(l)
        i += 1
    return entries


def detail_for(num, detail):
    m = re.search(rf'(?<!\d)0*{int(num)}\s*=\s*([^,]+)', detail)
    return m.group(1).strip().rstrip('.').strip() if m else None


def codes(entries):
    out = []
    for e in entries:
        name = re.sub(r'\s+', ' ', e['ort']['name']).strip()
        if not name or name.lower().startswith('reserve'):
            continue
        text = re.sub(r'\s+', ' ', ' '.join(e['text'])).strip()
        desc, _, help_ = text.partition('Hilfe')
        help_ = re.sub(r'^n? zu[rm]? Fehlersuche:\s*|^ zur Fehlersuche:\s*', '', help_)
        mapped = '=' in e['ort']['detail']
        for num in e['ort']['nums']:
            where = detail_for(num, e['ort']['detail'])
            # Bereiche mit Zuordnung („05=DA1 …“): Nummern ohne eigene Zuordnung sind Reserve
            if mapped and not where and '...' not in e['ort']['detail'] and '....' not in e['ort']['detail']:
                continue
            subject = f'{name} ({where})' if where else name
            out.append({
                'code': f'L{num}-{e["art"]}',
                'short_text': f'Lenkcomputer: {subject} – {e["name"]} (Ort {num}, Art {e["art"]}, Prio {e["prio"]})',
                'long_text': '\n'.join(x for x in [
                    PRIO_TEXT.get(e['prio'], ''),
                    (desc.strip() + (' ' + help_.strip() if help_ else '')).strip(),
                ] if x),
            })
    return out


def main():
    pdf, target, *models = sys.argv[1:]
    result = codes(parse(lines_of(pdf)))
    with open(target, 'w', encoding='utf-8') as f:
        json.dump([{'crane_model': m, 'source': 'Lenkcomputer SLC 019 103 (Hinterachslenkung)', 'codes': result} for m in models],
                  f, ensure_ascii=False, indent=1)
    print(f'{len(result)} Codes', file=sys.stderr)


if __name__ == '__main__':
    main()
