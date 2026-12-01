import crypto from 'node:crypto';
import fs from 'node:fs';
import multer from 'multer';
import { HttpError } from './http.js';
import { MAX_FILES } from '../public/js/constants.js';

const EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/3gpp': '.3gp',
  'video/x-matroska': '.mkv',
};

/** Nur Bilder und Videos; SVG ist ausgeschlossen, weil es Skripte enthalten kann. */
export function isAllowedMime(mime) {
  return /^(image|video)\/[a-z0-9.+-]+$/i.test(mime) && !/svg/i.test(mime);
}

export function decodeName(name) {
  // Browser senden UTF-8, Busboy liest Dateinamen teils als latin1 – zurückwandeln, wenn sinnvoll.
  const fixed = Buffer.from(name, 'latin1').toString('utf8');
  const clean = (fixed.includes('�') ? name : fixed).replace(/[\u0000-\u001f\u007f"\\/]/g, '_');
  return clean.slice(0, 200) || 'datei';
}

export function createUpload(config) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
  return multer({
    storage: multer.diskStorage({
      destination: config.uploadDir,
      filename: (req, file, cb) => {
        file.originalname = decodeName(file.originalname);
        cb(null, crypto.randomBytes(16).toString('hex') + (EXT[file.mimetype.toLowerCase()] || ''));
      },
    }),
    limits: {
      fileSize: config.maxUploadMb * 1024 * 1024,
      files: MAX_FILES,
      fields: 40,
      fieldSize: 20_000,
    },
    fileFilter: (req, file, cb) => {
      if (isAllowedMime(file.mimetype)) return cb(null, true);
      cb(new HttpError(415, `„${decodeName(file.originalname)}“ ist kein Bild oder Video und wurde abgelehnt.`));
    },
  });
}

export function removeFiles(files) {
  for (const f of files || []) fs.rm(f.path, { force: true }, () => {});
}
