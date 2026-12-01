// Einzelne PDF-Seiten (Handbücher, Schaltpläne) als PNG – mit pdftoppm (poppler-utils),
// beim ersten Abruf erzeugt und danach aus dem Cache geliefert.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_PARALLEL = 2;
let running = 0;
const queue = [];
const pending = new Map();

function slot() {
  if (running < MAX_PARALLEL) {
    running++;
    return Promise.resolve();
  }
  return new Promise((resolve) => queue.push(resolve));
}
function release() {
  const next = queue.shift();
  if (next) next();
  else running--;
}

/** Datei aus der eigenen Ablage (nach der Übernahme), sonst aus dem Spiegel der Plattform. */
export function archivePath(config, ...parts) {
  for (const base of [config.archiveDir, config.platformUploadDir]) {
    if (!base) continue;
    const p = path.join(base, ...parts);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export const safeVehicleDir = (nr) => String(nr).replace(/[^A-Za-z0-9_-]/g, '_');

export function pdfPath(config, model, document) {
  if (!SAFE.test(model) || !SAFE.test(document)) return null;
  return archivePath(config, 'handbuch', model, `${document}.pdf`);
}

/** Fahrzeugdokument (Einsatzbericht o. Ä.) – eigene Ablage oder Plattform-Spiegel. */
export function documentPath(config, vehicleNumber, storedName) {
  return archivePath(config, 'fahrzeug', safeVehicleDir(vehicleNumber), path.basename(storedName));
}

/**
 * Pfad der PNG-Datei einer Seite; erzeugt sie bei Bedarf. Schaltpläne in höherer Auflösung.
 * Gibt null zurück, wenn es das PDF nicht gibt.
 */
export async function pageImage(config, model, document, pageNo) {
  const source = pdfPath(config, model, document);
  if (!source || !Number.isInteger(pageNo) || pageNo < 1) return null;
  const dpi = document.startsWith('schaltplan') ? 150 : 110;
  const dir = path.join(config.dataDir, 'cache', 'seiten', model, document);
  const target = path.join(dir, `${pageNo}.png`);
  if (fs.existsSync(target)) return target;
  if (pending.has(target)) return pending.get(target);

  const job = (async () => {
    await slot();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const base = path.join(dir, `.tmp-${pageNo}-${process.pid}`);
      await new Promise((resolve, reject) => {
        execFile(config.pdfRenderer, ['-f', String(pageNo), '-l', String(pageNo), '-r', String(dpi), '-png', '-singlefile', source, base],
          { timeout: 60_000 }, (err) => (err ? reject(err) : resolve()));
      });
      fs.renameSync(`${base}.png`, target);
      return target;
    } finally {
      release();
      pending.delete(target);
    }
  })();
  pending.set(target, job);
  return job;
}
