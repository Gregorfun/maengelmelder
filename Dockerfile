# Mängelmelder – Container-Image
# Debian-slim statt Alpine: better-sqlite3 bringt dafür fertige Binaries mit (glibc).

FROM node:22-bookworm-slim AS deps
WORKDIR /app
# Build-Werkzeuge nur als Rückfall, falls kein fertiges better-sqlite3-Binary geladen werden kann
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim
# poppler-utils (pdftoppm): Handbuch- und Schaltplanseiten als Bild
# tesseract + PyMuPDF: neue Fahrzeuge einlesen (Texterkennung bei Scans, Schaltplan/BMK/Fehlercodes aufbereiten)
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-deu python3 python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir pymupdf
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data \
    PYTHON_BIN=/opt/venv/bin/python
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY server ./server
COPY public ./public
COPY scripts ./scripts
# Datenordner gehört dem Nicht-root-Benutzer „node“ (UID 1000) aus dem offiziellen Image
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
