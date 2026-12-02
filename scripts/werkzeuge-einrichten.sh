#!/bin/sh
# Werkzeuge für das Einlesen neuer Fahrzeuge (Schaltplan, BMK-Liste, Fehlercodeliste):
# PyMuPDF in einer eigenen Python-Umgebung im Projektordner (.venv) – ohne Root-Rechte.
# Daneben nötig (Systempakete): poppler-utils (pdftotext, pdftoppm, pdfinfo) und tesseract-ocr mit deu.
set -e
cd "$(dirname "$0")/.."
python3 -m venv .venv
.venv/bin/pip install --quiet --upgrade pip
.venv/bin/pip install --quiet pymupdf
.venv/bin/python -c "import pymupdf; print('PyMuPDF', pymupdf.__version__, 'bereit in .venv')"
for t in pdftotext pdftoppm pdfinfo tesseract; do
  command -v "$t" >/dev/null || echo "Fehlt: $t (Paket poppler-utils bzw. tesseract-ocr tesseract-ocr-deu)"
done
tesseract --list-langs 2>/dev/null | grep -qx deu || echo "Fehlt: deutsches Sprachpaket für Tesseract (tesseract-ocr-deu)"
