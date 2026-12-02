#!/usr/bin/env python3
"""Einsatzberichte des Grove-Kundendienstes (Auftragsbericht_…pdf) in Fälle zerlegen.

Aufruf (braucht PyMuPDF):  python scripts/grove-berichte.py ausgabe.json <Ordner> [<Ordner> …]
Der Ordnername (bzw. ein Ordner darüber) nennt das Fahrzeug: „GMK 3060 L #020“ → 020.
Übernommen werden Datum, Modell, Berichtsnummer, Problem und Lösung. Namen von Technikern und
Ansprechpartnern, Telefonnummern und Anschriften bleiben weg.
→ `npm run grove:import -- --berichte ausgabe.json`
"""
import json
import re
import sys
from pathlib import Path

import pymupdf

CCS_RE = re.compile(r'(?<![\d.])\d{4}\.\d{1,2}\.\d{1,3}\.\d{1,3}(?!\d|\.\d)')
BMK_RE = re.compile(r'(?<![A-Za-z0-9])([SYABKMH]\d{4,5}[A-Z]?)(?![A-Za-z0-9])')
PHONE_RE = re.compile(r'(?:\btel\.?:?\s*)?(?<![\d.])(?:\+49|0)[\d /()-]{8,}\d', re.I)
PERSON_RE = re.compile(r'\b[A-Z]\.(?=[A-ZÄÖÜ][a-zäöü]{3,})[A-ZÄÖÜ][a-zäöüß]+|\b(?:Herrn?|Frau|Hr\.?|Fr\.|Fahrer|Rücksprache mit)\s+(?:[A-ZÄÖÜ][\wäöüß]+\s?){1,2}')


SKIP_RE = re.compile(r'Übergabe|\bCDI\b|Einfahrvorschrift|erste[n]? Wartung|Anfahrt|Kundenbesuch', re.I)


def clean(text, names=()):
    text = PERSON_RE.sub('', PHONE_RE.sub('', text))
    for n in names:
        text = re.sub(rf'\b{re.escape(n)}\b', '', text)
    lines = [' '.join(l.split()) for l in text.split('\n')]
    return '\n'.join(l for l in lines if l).strip()


def cases(path):
    text = '\n'.join(p.get_text() for p in pymupdf.open(path))
    parts = re.split(r'(?=Auftragsbericht \d{5,6} vom \d\d\.\d\d\.\d{4})', text)
    out = []
    for part in parts[1:]:
        m = re.match(r'Auftragsbericht (\d+) vom (\d\d)\.(\d\d)\.(\d{4})', part)
        model = re.search(r'Modell / Gerät:\s*\n\s*(GMK[^\n]+)', part)
        tech = re.search(r'Techniker:\s*\n\s*([^\n]+)\n', part)
        names = [n for n in re.split(r'[,\s]+', tech.group(1)) if len(n) > 3] if tech and ':' not in tech.group(1) else []
        remark = re.search(r'Auftragsbemerkung:(.*?)KD-Nr', part, re.S)
        prob = re.search(r'Einsatzbeschreibung\s*\n(.*?)Lösungsbeschreibung', part, re.S)
        sol = re.search(r'Durchgeführte Arbeiten\s*\n(.*?)(?:Kundenunterschrift|$)', part, re.S)
        remark, prob, sol = (clean(x.group(1), names) if x else '' for x in (remark, prob, sol))
        # reine Anfahrt, Übergabe, Verweise auf andere Berichte: kein Fall
        if len(sol) < 30 or SKIP_RE.search(f'{remark} {prob}') or re.match('siehe', sol, re.I):
            continue
        problem = prob if not remark or remark.lower() in prob.lower() else f'{prob}\n({remark})' if prob else remark
        full = f'{problem}\n{sol}'
        out.append({'report_no': m.group(1), 'date': f'{m.group(4)}-{m.group(3)}-{m.group(2)}',
                    'crane_model': re.sub(r'\s', '', model.group(1)) if model else None,
                    'problem': problem[:1500], 'solution': sol[:3000],
                    'codes': list(dict.fromkeys(CCS_RE.findall(full))), 'bmks': list(dict.fromkeys(BMK_RE.findall(full)))})
    return out


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    rows, seen = [], set()
    for folder in sys.argv[2:]:
        for f in sorted(Path(folder).rglob('*.pdf')):
            if 'bericht' not in f.name.lower():
                continue
            v = next((re.search(r'(?:#|ID\.?)\s*(\d{3,4})', p) for p in reversed(f.parent.parts) if re.search(r'(?:#|ID\.?)\s*(\d{3,4})', p)), None)
            try:
                found = cases(f)
            except Exception as e:  # beschädigte Datei überspringen
                print(f'{f.name}: {e}', file=sys.stderr)
                continue
            for c in found:
                key = (c['report_no'], c['date'], c['solution'])
                if key in seen:
                    continue
                seen.add(key)
                rows.append({'vehicle_number': v.group(1) if v else None, **c})
    Path(sys.argv[1]).write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'{len(rows)} Fälle, {sum(bool(r["codes"]) for r in rows)} mit CCS-Code, {sum(bool(r["bmks"]) for r in rows)} mit Bauteil', file=sys.stderr)


if __name__ == '__main__':
    main()
