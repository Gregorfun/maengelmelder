// Rechte-Matrix: Welche Rolle darf was sehen und bearbeiten. Voreinstellung aus PERMISSION_GROUPS (constants.js),
// Abweichungen speichert die Verwaltung in role_permissions. Admin hat immer alle Rechte (kein Aussperren möglich).
import { PERMISSIONS, PERMISSION_KEYS, ROLES, defaultPermsOf, keysOf, withRequirements } from '../public/js/constants.js';
import { HttpError } from './http.js';

const ROLE_KEYS = keysOf(ROLES);
const LOCKED = new Set(PERMISSIONS.filter((p) => p.locked).map((p) => p.key));
const cache = new WeakMap();

/** Wirksame Rechte je Rolle: { rolle: Set(rechte) } (zwischengespeichert, beim Speichern verworfen). */
export function permissionMatrix(db) {
  let m = cache.get(db);
  if (m) return m;
  const overrides = db.prepare('SELECT role, perm, allowed FROM role_permissions').all();
  m = {};
  for (const role of ROLE_KEYS) {
    const set = new Set(defaultPermsOf(role));
    if (role !== 'admin') {
      for (const o of overrides) {
        if (o.role !== role || !PERMISSION_KEYS.includes(o.perm) || LOCKED.has(o.perm)) continue;
        if (o.allowed) set.add(o.perm);
        else set.delete(o.perm);
      }
    }
    m[role] = withRequirements(set);
  }
  cache.set(db, m);
  return m;
}

export const permsOf = (db, role) => permissionMatrix(db)[role] ?? new Set();

/** Rollen, die ein Recht haben (ohne Admin) – z. B. für Benachrichtigungen an „wer zuordnet“. */
export function rolesWith(db, perm) {
  const m = permissionMatrix(db);
  return ROLE_KEYS.filter((r) => r !== 'admin' && m[r].has(perm));
}

/** Matrix speichern: { rolle: [rechte] } für alle Rollen außer Admin. Voraussetzungen werden ergänzt. */
export function saveMatrix(db, input, userId) {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Rechte-Matrix fehlt.');
  const now = new Date().toISOString();
  const rows = [];
  for (const role of ROLE_KEYS) {
    if (role === 'admin') continue;
    const list = input[role];
    if (!Array.isArray(list)) throw new HttpError(400, `Rechte für die Rolle „${role}“ fehlen.`);
    for (const k of list) if (!PERMISSION_KEYS.includes(k)) throw new HttpError(400, `Unbekanntes Recht: ${k}`);
    const want = withRequirements(list.filter((k) => !LOCKED.has(k)));
    const def = new Set(defaultPermsOf(role));
    for (const k of PERMISSION_KEYS) {
      if (LOCKED.has(k)) continue;
      if (want.has(k) !== def.has(k)) rows.push([role, k, want.has(k) ? 1 : 0]);
    }
  }
  db.transaction(() => {
    db.prepare('DELETE FROM role_permissions').run();
    const ins = db.prepare('INSERT INTO role_permissions (role, perm, allowed, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)');
    for (const [role, perm, allowed] of rows) ins.run(role, perm, allowed, userId, now);
  })();
  cache.delete(db);
  return matrixJson(db);
}

export function resetMatrix(db) {
  db.prepare('DELETE FROM role_permissions').run();
  cache.delete(db);
  return matrixJson(db);
}

export function matrixJson(db) {
  const m = permissionMatrix(db);
  const counts = Object.fromEntries(db.prepare('SELECT role, COUNT(*) AS n FROM users WHERE active = 1 GROUP BY role').all().map((r) => [r.role, r.n]));
  const changed = db.prepare('SELECT COUNT(*) AS n FROM role_permissions').get().n;
  return {
    matrix: Object.fromEntries(ROLE_KEYS.map((r) => [r, [...m[r]]])),
    defaults: Object.fromEntries(ROLE_KEYS.map((r) => [r, [...withRequirements(defaultPermsOf(r))]])),
    user_counts: counts,
    customized: changed > 0,
  };
}
