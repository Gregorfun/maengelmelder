// Erzeugt die PNG-Icons (192/512, maskable) ohne externe Bibliotheken.
// Gleiches Motiv wie public/icons/icon.svg. Aufruf: npm run icons
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from '../server/config.js';

const BG = [0x0f, 0x2a, 0x44];
const FG = [0xff, 0xb3, 0x00];

function crcChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crcChunk('IHDR', ihdr),
    crcChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    crcChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Motiv in Einheitskoordinaten 0..512 (wie SVG). scale < 1 = Sicherheitszone für maskable.
function shape(u, v, { rounded, scale }) {
  const c = 256;
  const X = c + (u - c) / scale;
  const Y = c + (v - c) / scale;
  // Hintergrund (abgerundet oder vollflächig)
  if (rounded) {
    const r = 96;
    const dx = Math.max(r - u, 0, u - (512 - r));
    const dy = Math.max(r - v, 0, v - (512 - r));
    if (dx * dx + dy * dy > r * r) return 'none';
  }
  // Ausrufezeichen
  if (X >= 234 && X <= 278 && Y >= 190 && Y <= 312) {
    const cy = Math.min(Math.max(Y, 212), 290);
    if ((X - 256) ** 2 + (Y - cy) ** 2 <= 22 * 22 || (Y >= 212 && Y <= 290)) return 'bg';
  }
  if ((X - 256) ** 2 + (Y - 356) ** 2 <= 26 * 26) return 'bg';
  // Warndreieck (mit Kontur ~18 px = abgerundete Ecken angenähert)
  const pad = 18;
  const inTri = (px, py) => {
    if (py > 404 + pad || py < 92 - pad * 1.6) return false;
    const half = ((py - 92) / 312) * 180 + pad * 1.15;
    return Math.abs(px - 256) <= half;
  };
  if (inTri(X, Y)) return 'fg';
  return 'bg';
}

function render(size, opts) {
  const ss = 4; // Supersampling für Kantenglättung
  return png(size, (x, y) => {
    let r = 0; let g = 0; let b = 0; let a = 0;
    for (let i = 0; i < ss; i++) {
      for (let j = 0; j < ss; j++) {
        const u = ((x + (i + 0.5) / ss) / size) * 512;
        const v = ((y + (j + 0.5) / ss) / size) * 512;
        const s = shape(u, v, opts);
        if (s === 'none') continue;
        const col = s === 'fg' ? FG : BG;
        r += col[0]; g += col[1]; b += col[2]; a += 255;
      }
    }
    const n = ss * ss;
    const alpha = a / n;
    if (alpha === 0) return [0, 0, 0, 0];
    const k = 255 / a;
    return [Math.round(r * k), Math.round(g * k), Math.round(b * k), Math.round(alpha)];
  });
}

const dir = path.join(ROOT, 'public', 'icons');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'icon-192.png'), render(192, { rounded: false, scale: 0.92 }));
fs.writeFileSync(path.join(dir, 'icon-512.png'), render(512, { rounded: false, scale: 0.92 }));
fs.writeFileSync(path.join(dir, 'icon-maskable-512.png'), render(512, { rounded: false, scale: 0.72 }));
console.log('Icons erzeugt in', dir);
