// Rollen & Rechte (nur Verwaltung): Matrix lesen, speichern, auf Voreinstellung zurücksetzen.
import { Router } from 'express';
import { requirePerm } from '../auth.js';
import { matrixJson, resetMatrix, saveMatrix } from '../permissions.js';

export default function roleRoutes({ db }) {
  const r = Router();
  r.use(requirePerm('verwaltung'));
  r.get('/', (req, res) => res.json(matrixJson(db)));
  r.put('/', (req, res) => res.json(saveMatrix(db, req.body?.matrix, req.user.id)));
  r.delete('/', (req, res) => res.json(resetMatrix(db)));
  return r;
}
