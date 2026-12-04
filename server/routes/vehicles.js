import { Router } from 'express';
import QRCode from 'qrcode';
import { can, requirePerm } from '../auth.js';
import { HttpError, bool, id, notFound, number, oneOf, text, vehicleNumber } from '../http.js';
import { getVehicle, listVehicles, nowIso } from '../services.js';
import { importFleet } from '../fleet.js';
import { createJob } from '../onboarding.js';
import { checkNumber, vehicleByNumber } from '../vehicle-numbers.js';
import { VEHICLE_TYPES, keysOf } from '../../public/js/constants.js';

const TYPE_KEYS = keysOf(VEHICLE_TYPES);

export function vehicleUrl(config, number) {
  return `${config.baseUrl}/?v=${encodeURIComponent(number)}`;
}

export default function vehicleRoutes({ db, config, logger }) {
  const r = Router();
  const admin = requirePerm('fahrzeuge_verwalten');
  // Anlegen dürfen auch Werkstattleiter (Recht „Neue Fahrzeuge anlegen“) – danach folgt das Einlesen der Unterlagen
  const creator = requirePerm('fahrzeuge_anlegen', 'fahrzeuge_verwalten');

  // Fahrzeugliste nur für Werkstatt/Admin – Fahrer wählen per QR-Code oder Kennzeichen (/vehicles/lookup)
  // Fahrzeugliste auch für Prüffristen-Bearbeiter (Auswahl beim Anlegen) und Mechaniker (Fahrzeugakte ohne QR-Code finden)
  r.get('/', requirePerm('werkstatt_sehen', 'pruef_bearbeiten', 'fahrzeuge_verwalten', 'fahrzeuge_anlegen', 'akte_sehen'), (req, res) => {
    // Inaktive nur für die Werkstatt – die Akte eines inaktiven Fahrzeugs öffnet sich ohnehin nur dort
    const includeInactive = bool(req.query.all) && ['werkstatt_sehen', 'pruef_bearbeiten', 'fahrzeuge_verwalten', 'fahrzeuge_anlegen'].some((p) => can(req.user, p));
    res.json({ vehicles: listVehicles(db, { includeInactive }) });
  });

  // Fuhrpark-Stammdaten (FIN, Baujahr, Standort, Notizen) – nur übernehmen, was mitgeschickt wurde
  function masterData(b, v = {}) {
    const pick = (key, fn) => (b[key] !== undefined ? fn(b[key]) : v[key]);
    return {
      vin: pick('vin', (x) => text(x, 'Fahrgestellnummer', { max: 40 }).toUpperCase()) ?? '',
      year_built: pick('year_built', (x) => number(x, 'Baujahr', { integer: true, min: 1900, max: 2100 })) ?? null,
      location: pick('location', (x) => text(x, 'Standort', { max: 100 })) ?? '',
      notes: pick('notes', (x) => text(x, 'Notizen', { max: 2000 })) ?? '',
    };
  }

  r.post('/', creator, (req, res) => {
    const b = req.body ?? {};
    const nr = vehicleNumber(b.number);
    const m = masterData(b);
    // ID-Nr. eines inaktiven Fahrzeugs darf neu vergeben werden, wenn die FIN eine andere ist
    checkNumber(db, { number: nr, vin: m.vin, active: b.active === undefined || bool(b.active) });
    const now = nowIso();
    const info = db.prepare(`
      INSERT INTO vehicles (number, name, plate, type, active, vin, year_built, location, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      nr,
      text(b.name, 'Bezeichnung', { required: true, max: 120 }),
      text(b.plate, 'Kennzeichen', { max: 20 }).toUpperCase(),
      oneOf(b.type, 'Fahrzeugtyp', TYPE_KEYS),
      b.active === undefined || bool(b.active) ? 1 : 0,
      m.vin, m.year_built, m.location, m.notes,
      now, now,
    );
    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(info.lastInsertRowid);
    const job = createJob(db, config, vehicle, req.user.id, { logger });
    res.status(201).json({ vehicle: getVehicle(db, vehicle.id), onboarding: Boolean(job) });
  });

  // Fuhrpark aus CSV übernehmen (Export der Werkstatt-Plattform). dry_run = nur prüfen.
  r.post('/import', admin, (req, res) => {
    const b = req.body ?? {};
    if (typeof b.csv !== 'string' || !b.csv.trim()) throw new HttpError(400, 'Keine CSV-Daten übermittelt.');
    const result = importFleet(db, b.csv, {
      dryRun: bool(b.dry_run),
      defaultType: b.default_type || null,
      deactivateMissing: bool(b.deactivate_missing),
    });
    // neu übernommene Fahrzeuge bekommen ebenfalls die Unterlagen-Checkliste
    if (!result.dry_run) {
      for (const c of result.created) {
        const v = vehicleByNumber(db, c.number);
        if (v) createJob(db, config, v, req.user.id, { logger });
      }
    }
    res.json({ result });
  });

  r.patch('/:id', admin, (req, res) => {
    const vehicleId = id(req.params.id, 'Fahrzeug');
    const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId);
    if (!v) throw notFound('Fahrzeug');
    const b = req.body ?? {};
    const nr = b.number !== undefined ? vehicleNumber(b.number) : v.number;
    const m = masterData(b, v);
    const active = b.active !== undefined ? (bool(b.active) ? 1 : 0) : v.active;
    // Nummer, FIN oder Aktivierung geändert: Regeln für mehrfach vergebene ID-Nr. prüfen
    if (nr.toLowerCase() !== v.number.toLowerCase() || m.vin !== v.vin || (active && !v.active)) {
      checkNumber(db, { number: nr, vin: m.vin, active, selfId: vehicleId });
    }
    // Die Fahrzeugakte (Historie, Dokumente …) hängt am festen Aktenschlüssel und bleibt beim Umbenennen erhalten
    db.prepare(`UPDATE vehicles SET number = ?, name = ?, plate = ?, type = ?, active = ?,
      vin = ?, year_built = ?, location = ?, notes = ?, updated_at = ? WHERE id = ?`).run(
      nr,
      b.name !== undefined ? text(b.name, 'Bezeichnung', { required: true, max: 120 }) : v.name,
      b.plate !== undefined ? text(b.plate, 'Kennzeichen', { max: 20 }).toUpperCase() : v.plate,
      b.type !== undefined ? oneOf(b.type, 'Fahrzeugtyp', TYPE_KEYS) : v.type,
      active,
      m.vin, m.year_built, m.location, m.notes,
      nowIso(),
      vehicleId,
    );
    res.json({ vehicle: getVehicle(db, vehicleId) });
  });

  // QR-Code als SVG (für Aufkleber)
  r.get('/:id/qr.svg', requirePerm('werkstatt_sehen', 'fahrzeuge_verwalten'), async (req, res) => {
    const v = db.prepare('SELECT number FROM vehicles WHERE id = ?').get(id(req.params.id, 'Fahrzeug'));
    if (!v) throw notFound('Fahrzeug');
    const svg = await QRCode.toString(vehicleUrl(config, v.number), {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 1,
      color: { dark: '#000000', light: '#ffffff' },
    });
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.type('image/svg+xml').send(svg);
  });

  return r;
}
