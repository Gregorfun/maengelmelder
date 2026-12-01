// Erzeugt dist/maengelmelder-<version>.zip – ohne node_modules, Datenordner und .env.
// Aufruf: npm run package
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/config.js';
import { buildZip } from './lib/archive.js';

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const top = `maengelmelder-${pkg.version}`;

const INCLUDE = [
  'server', 'public', 'scripts', 'test',
  'package.json', 'package-lock.json',
  'Dockerfile', 'docker-compose.yml', '.dockerignore', 'Caddyfile', '.env.example', '.gitignore',
  'README.md', 'deploy',
];
const SKIP = new Set(['node_modules', 'data', 'dist', '.env', '.git', 'backups']);

const files = [];
function add(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    for (const child of fs.readdirSync(abs).sort()) {
      if (!SKIP.has(child)) add(path.join(rel, child));
    }
  } else if (st.isFile()) {
    files.push({
      name: `${top}/${rel.split(path.sep).join('/')}`,
      data: fs.readFileSync(abs),
      mtime: st.mtime,
      mode: st.mode & 0o777,
    });
  }
}
for (const p of INCLUDE) add(p);

const out = path.join(ROOT, 'dist', `${top}.zip`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, buildZip(files));
console.log(`Paket erstellt: ${path.relative(ROOT, out)} (${files.length} Dateien, ${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
