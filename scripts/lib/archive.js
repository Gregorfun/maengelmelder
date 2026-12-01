// Minimale Archiv-Schreiber ohne Fremdpakete:
//  - writeTarGz: streamend (auch für große Upload-Ordner), Format ustar + gzip
//  - buildZip:   im Speicher (für das kleine Programmpaket)
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

/* ------------------------------------------------------------------ TAR */

function tarHeader(name, size, mtime, type = '0', mode = 0o644) {
  const h = Buffer.alloc(512);
  let prefix = '';
  let base = name;
  if (Buffer.byteLength(name) > 100) {
    const i = name.lastIndexOf('/', 155);
    if (i <= 0 || Buffer.byteLength(name.slice(i + 1)) > 100) throw new Error(`Pfad zu lang für tar: ${name}`);
    prefix = name.slice(0, i);
    base = name.slice(i + 1);
  }
  const put = (str, off, len) => h.write(str, off, len, 'utf8');
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  put(base, 0, 100);
  put(oct(mode, 8), 100, 8);
  put(oct(0, 8), 108, 8);
  put(oct(0, 8), 116, 8);
  put(oct(size, 12), 124, 12);
  put(oct(Math.floor(mtime / 1000), 12), 136, 12);
  put('        ', 148, 8);
  put(type, 156, 1);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return h;
}

/** entries: [{ name: 'pfad/im/archiv', file: '/absoluter/pfad' }] (Ordner werden rekursiv aufgenommen) */
export async function writeTarGz(target, entries) {
  async function* generate() {
    for (const e of entries) yield* walk(e.name, e.file);
    yield Buffer.alloc(1024); // Archivende
  }
  async function* walk(name, file) {
    const st = fs.statSync(file);
    if (st.isDirectory()) {
      yield tarHeader(`${name}/`, 0, st.mtimeMs, '5', 0o755);
      for (const child of fs.readdirSync(file).sort()) yield* walk(`${name}/${child}`, path.join(file, child));
      return;
    }
    if (!st.isFile()) return;
    yield tarHeader(name, st.size, st.mtimeMs);
    let written = 0;
    for await (const chunk of fs.createReadStream(file)) {
      written += chunk.length;
      yield chunk;
    }
    if (written !== st.size) throw new Error(`Datei hat sich während des Backups geändert: ${file}`);
    const pad = (512 - (st.size % 512)) % 512;
    if (pad) yield Buffer.alloc(pad);
  }
  await pipeline(Readable.from(generate()), zlib.createGzip({ level: 6 }), fs.createWriteStream(target));
}

/* ------------------------------------------------------------------ ZIP */

function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** files: [{ name, data: Buffer, mtime: Date }] → Buffer (ZIP, Deflate) */
export function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = zlib.crc32(f.data) >>> 0;
    const comp = zlib.deflateRawSync(f.data, { level: 9 });
    const useStore = comp.length >= f.data.length;
    const body = useStore ? f.data : comp;
    const method = useStore ? 0 : 8;
    const { time, date } = dosTime(f.mtime || new Date());

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8-Dateinamen
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x031e, 4); // erstellt unter Unix, Version 3.0
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(f.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(((f.mode || 0o644) | 0o100000) << 16 >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);

    offset += lh.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
