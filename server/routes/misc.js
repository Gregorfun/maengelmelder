import path from 'node:path';
import { Router } from 'express';
import { can, requirePerm, requireUser } from '../auth.js';
import { notFound } from '../http.js';
import { listVehicles } from '../services.js';

/** Dateiabruf (nur angemeldet; Fahrer nur eigene Meldungen) */
export function fileRoutes({ db, config }) {
  const r = Router();
  r.get('/:id', requireUser, (req, res) => {
    if (!/^[a-f0-9]{32}$/.test(req.params.id)) throw notFound('Datei');
    const file = db.prepare(`
      SELECT a.*, r.reporter_id, o.mechanic_id FROM attachments a JOIN reports r ON r.id = a.report_id
      LEFT JOIN orders o ON o.id = r.order_id WHERE a.id = ?`).get(req.params.id);
    // Werkstatt: alle; Mechaniker: Fotos seiner Aufträge; Fahrer: eigene Meldungen
    const allowed = file && (can(req.user, 'werkstatt_sehen') || file.reporter_id === req.user.id
      || (can(req.user, 'auftraege_eigene') && file.mechanic_id === req.user.id));
    if (!allowed) throw notFound('Datei');
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.original_name)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
    res.sendFile(path.join(config.uploadDir, path.basename(file.file_name)), { dotfiles: 'deny' }, (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Datei nicht gefunden.' });
    });
  });
  return r;
}

/** Kennzahlen für die Werkstatt-Ansicht */
export function dashboardRoutes({ db }) {
  const r = Router();
  r.get('/', requirePerm('werkstatt_sehen'), (req, res) => {
    const count = (sql) => db.prepare(sql).get().n;
    const vehicles = listVehicles(db);
    const latest = db.prepare(`
      SELECT r.id, r.number, r.created_at, v.number AS vehicle_number, v.name AS vehicle_name
      FROM reports r JOIN vehicles v ON v.id = r.vehicle_id
      WHERE r.status = 'neu' AND r.readiness = 'nicht'
      ORDER BY r.id DESC LIMIT 1`).get();
    res.json({
      new_reports: count(`SELECT COUNT(*) AS n FROM reports WHERE status = 'neu'`),
      vehicles_not_ready: vehicles.filter((v) => v.status === 'nicht').length,
      orders_open: count(`SELECT COUNT(*) AS n FROM orders WHERE status = 'offen'`),
      orders_in_progress: count(`SELECT COUNT(*) AS n FROM orders WHERE status = 'in_arbeit'`),
      orders_waiting_parts: count(`SELECT COUNT(*) AS n FROM orders WHERE status = 'wartet_teile'`),
      latest_critical: latest ? { ...latest, number: `M-${latest.number}` } : null,
      server_time: new Date().toISOString(),
    });
  });
  return r;
}
