// Übernahme der Werkstatt-Plattform („Hochzeit“): Der Mängelmelder wird Eigentümer aller Daten.
//
// Anders als der frühere Abgleich (legacy.js/syncPlatform) ersetzt die Übernahme nichts, was im
// Mängelmelder gepflegt wird. Sie darf beliebig oft laufen und holt jeweils nur Neues:
//   - Fahrzeuge: fehlende werden angelegt; vorhandene nur beim ersten Lauf aktualisiert
//   - Historie, Datenblätter, Dokumente, Mängellisten: nur Einträge, deren Plattform-ID noch fehlt
//   - Wissensdaten (Fehlercodes, Bauteile, Störmeldungen, Handbuchseiten): komplett ersetzt (nur lesbar)
//   - Benutzer, Meldungen (mit Fotos), Aufträge (mit Zeiten, Material, Verlauf), Dispo-Berichte, Termine:
//     einmalig je Plattform-ID (Zuordnung in platform_map)
//   - Dateien (Handbuch-/Schaltplan-PDFs, Fahrzeugdokumente) werden in die eigene Ablage kopiert
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { applyFleet } from './fleet.js';
import {
  WANTED, findDump, numOrNull as num, platformVehicleRecords, readDump, replaceKnowledge,
} from './legacy.js';
import { berlinDate, nextOrderNumber, nextReportNumber, nowIso } from './services.js';

const TABLES = new Set([
  ...WANTED, 'users', 'defect_reports', 'report_photos', 'work_orders', 'work_order_events', 'work_order_times',
  'work_order_materials', 'dispo_requests', 'appointments',
]);

// Kategorien der Plattform → Bereiche im Mängelmelder
const CATEGORY_AREA = {
  motor: 'motor', hydraulik: 'hydraulik', elektrik: 'elektrik', bremsen: 'bremsen', 'reifen/fahrwerk': 'reifen',
  'karosserie/aufbau': 'karosserie', beleuchtung: 'elektrik', sonstiges: 'sonstiges',
};
const READINESS = new Set(['nicht', 'eingeschraenkt', 'kann_warten']);
const ORDER_STATUS = new Set(['offen', 'in_arbeit', 'wartet_teile', 'erledigt']);
const DISPO_STATUS = new Set(['offen', 'terminiert', 'erledigt', 'zurueckgezogen']);
const APPT_STATUS = new Set(['vorschlag', 'bestaetigt', 'abgelehnt']);
const IMAGE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

/** Zeitstempel aus PostgreSQL („2026-12-01 09:01:01.3956+00“) → ISO. */
export function pgTime(v) {
  if (!v) return null;
  const s = String(v).replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function usernameFrom(email, name, taken) {
  let base = String(email || '').split('@')[0] || String(name || '');
  base = base.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss')
    .replace(/[^A-Za-z0-9._-]+/g, '.').replace(/^[._-]+|[._-]+$/g, '').toLowerCase().slice(0, 36) || 'benutzer';
  if (base.length < 2) base = `${base}x`;
  let u = base;
  for (let i = 2; taken(u); i++) u = `${base}${i}`;
  return u;
}

/** Kopiert einen Verzeichnisbaum; vorhandene Dateien gleicher Größe werden übersprungen. */
export function copyTree(src, dst) {
  const out = { files: 0, bytes: 0, skipped: 0 };
  if (!src || !fs.existsSync(src)) return out;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      const sub = copyTree(s, d);
      out.files += sub.files;
      out.bytes += sub.bytes;
      out.skipped += sub.skipped;
    } else if (entry.isFile()) {
      const size = fs.statSync(s).size;
      if (fs.existsSync(d) && fs.statSync(d).size === size) {
        out.skipped++;
        continue;
      }
      fs.mkdirSync(dst, { recursive: true });
      fs.copyFileSync(s, d);
      out.files++;
      out.bytes += size;
    }
  }
  return out;
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{source: string, config: object, copyFiles?: boolean, logger?: Console}} opts
 */
export async function takeOver(db, { source, config, copyFiles = true, logger = console }) {
  const file = findDump(source);
  const t = await readDump(file, TABLES);
  const now = nowIso();
  const first = !db.prepare('SELECT taken_over_at FROM legacy_sync WHERE id = 1').pluck().get();
  const stats = {
    first, file, vehicles: null, repairs: 0, datasheets: 0, documents: 0, defect_lists: 0, knowledge: null,
    users: 0, reports: 0, photos: 0, orders: 0, dispo: 0, appointments: 0, skipped: [], files: null,
  };

  const mapGet = db.prepare('SELECT local_id FROM platform_map WHERE kind = ? AND platform_id = ?').pluck();
  const mapSet = db.prepare('INSERT INTO platform_map (kind, platform_id, local_id) VALUES (?, ?, ?)');
  const mapped = (kind, pid) => (pid == null ? null : mapGet.get(kind, String(pid)) ?? null);
  const vehicleId = db.prepare('SELECT id FROM vehicles WHERE number = ? ORDER BY active DESC, id DESC LIMIT 1').pluck();
  const copiedPhotos = [];

  db.transaction(() => {
    /* ---------- Fahrzeuge */
    const records = platformVehicleRecords(t);
    const todo = first ? records : records.filter((r) => !vehicleId.get(r.values.number));
    const present = new Set(['number', 'model', 'manufacturer', 'plate', 'vin', 'year', 'location', 'notes', 'category']);
    stats.vehicles = applyFleet(db, todo, present, { defaultType: 'lkw' });

    /* ---------- Fahrzeugakte: nur neue Einträge (Plattform-ID fehlt noch) */
    const has = (table) => db.prepare(`SELECT 1 FROM ${table} WHERE platform_id = ?`).pluck();
    const hasRepair = has('legacy_repairs');
    const insRepair = db.prepare(`INSERT INTO legacy_repairs (platform_id, vehicle_number, date, description, description_html, parts,
      labor_hours, mileage_km, operating_hours, source) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const r of t.repairs) {
      if (hasRepair.get(num(r.id))) continue;
      insRepair.run(num(r.id), r.vehicle_id, r.date, r.description || '', r.description_html, r.parts, num(r.labor_hours),
        num(r.mileage_km), num(r.operating_hours), r.source);
      stats.repairs++;
    }
    const hasSheet = has('legacy_datasheets');
    const insSheet = db.prepare(`INSERT INTO legacy_datasheets (platform_id, vehicle_number, title, source_file, rows_json, html, imported_at)
      VALUES (?,?,?,?,?,?,?)`);
    for (const r of t.vehicle_data_sheets) {
      if (hasSheet.get(num(r.id))) continue;
      insSheet.run(num(r.id), r.vehicle_id, r.title, r.source_file, r.rows_json, r.html, pgTime(r.imported_at));
      stats.datasheets++;
    }
    const hasDoc = has('legacy_documents');
    const insDoc = db.prepare(`INSERT INTO legacy_documents (platform_id, vehicle_number, kind, title, doc_date, stored_name, original_name)
      VALUES (?,?,?,?,?,?,?)`);
    for (const r of t.vehicle_documents) {
      if (hasDoc.get(num(r.id))) continue;
      insDoc.run(num(r.id), r.vehicle_id, r.kind, r.title, r.doc_date, r.stored_name, r.original_name);
      stats.documents++;
    }
    const hasList = has('legacy_defect_lists');
    const insList = db.prepare(`INSERT INTO legacy_defect_lists (platform_id, vehicle_number, list_date, title, text, html, source_file)
      VALUES (?,?,?,?,?,?,?)`);
    for (const r of t.archived_defect_lists) {
      if (hasList.get(num(r.id))) continue;
      insList.run(num(r.id), r.vehicle_id, r.list_date, r.title, r.text, r.html, r.source_file);
      stats.defect_lists++;
    }

    /* ---------- Wissensdaten */
    stats.knowledge = replaceKnowledge(db, t);

    /* ---------- Benutzer (Passwort bleibt gültig: Argon2id wird beim Login geprüft) */
    const findUser = db.prepare(`SELECT * FROM users WHERE (email <> '' AND email = ? COLLATE NOCASE) OR username = ?`);
    const takenName = (u) => Boolean(db.prepare('SELECT 1 FROM users WHERE username = ?').get(u));
    for (const u of t.users) {
      if (mapped('user', u.id)) continue;
      const local = findUser.get(u.email || '', String(u.email || '').split('@')[0]);
      if (local) {
        db.prepare(`UPDATE users SET email = CASE WHEN email = '' THEN ? ELSE email END,
          telegram_chat_id = COALESCE(telegram_chat_id, ?) WHERE id = ?`).run(u.email || '', u.telegram_chat_id || null, local.id);
        mapSet.run('user', String(u.id), local.id);
        continue;
      }
      const role = u.is_admin === 't' ? 'admin' : ['fahrer', 'werkstatt', 'dispo'].includes(u.role) ? u.role : 'werkstatt';
      const info = db.prepare(`INSERT INTO users (username, display_name, password_hash, role, active, must_change_password,
        created_at, updated_at, email, telegram_chat_id) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`)
        .run(usernameFrom(u.email, u.name, takenName), u.name || u.email, u.password_hash, role, u.is_active === 'f' ? 0 : 1,
          now, now, u.email || '', u.telegram_chat_id || null);
      mapSet.run('user', String(u.id), info.lastInsertRowid);
      stats.users++;
    }
    // Platzhalter für Meldende/Ersteller ohne Konto (z. B. Meldungen über die Fremd-App)
    let systemUser = db.prepare(`SELECT id FROM users WHERE username = 'plattform'`).pluck().get();
    const ensureSystem = () => {
      if (!systemUser) {
        systemUser = db.prepare(`INSERT INTO users (username, display_name, password_hash, role, active, must_change_password, created_at, updated_at)
          VALUES ('plattform', 'Werkstatt-Plattform (übernommen)', ?, 'fahrer', 0, 0, ?, ?)`)
          .run(bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 4), now, now).lastInsertRowid;
      }
      return systemUser;
    };
    const userOr = (pid) => mapped('user', pid) ?? ensureSystem();
    const mechanicOf = (pid) => {
      const uid = mapped('user', pid);
      return uid && db.prepare(`SELECT 1 FROM users WHERE id = ? AND role IN ('werkstatt','werkstattleiter','admin')`).get(uid) ? uid : null;
    };

    /* ---------- Aufträge */
    for (const o of t.work_orders) {
      if (mapped('order', o.id)) continue;
      const vid = vehicleId.get(o.vehicle_id);
      if (!vid) {
        stats.skipped.push(`Auftrag ${o.number}: Fahrzeug ${o.vehicle_id} fehlt`);
        continue;
      }
      const created = pgTime(o.created_at) || now;
      const closed = pgTime(o.closed_at);
      const status = ORDER_STATUS.has(o.status) ? o.status : 'offen';
      const creator = userOr(o.created_by_id);
      const info = db.prepare(`INSERT INTO orders (number, vehicle_id, status, mechanic_id, final_report, created_by, created_at, updated_at,
        completed_at, completed_by, planned_date) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(nextOrderNumber(db, new Date(created)), vid, status, mechanicOf(o.mechanic_id), o.closing_report || '', creator, created,
          closed || created, status === 'erledigt' ? closed || created : null, status === 'erledigt' ? creator : null, o.expected_date || null);
      const oid = info.lastInsertRowid;
      mapSet.run('order', String(o.id), oid);
      const ev = db.prepare('INSERT INTO order_events (order_id, user_id, text, created_at) VALUES (?, ?, ?, ?)');
      ev.run(oid, null, `Übernommen aus der Werkstatt-Plattform (dort ${o.number}): ${o.title}`, created);
      for (const e of t.work_order_events.filter((x) => x.order_id === o.id)) {
        ev.run(oid, null, `${e.user_name}: ${e.text}`, pgTime(e.created_at) || created);
      }
      for (const w of t.work_order_times.filter((x) => x.order_id === o.id)) {
        db.prepare(`INSERT INTO time_entries (order_id, mechanic_id, work_date, hours, activity, created_by, created_at) VALUES (?,?,?,?,?,?,?)`)
          .run(oid, mechanicOf(w.mechanic_id) ?? creator, w.work_date, Math.min(24, Math.max(0.01, num(w.hours) || 0.01)),
            w.note || 'Arbeitszeit', creator, pgTime(w.created_at) || created);
      }
      for (const m of t.work_order_materials.filter((x) => x.order_id === o.id)) {
        db.prepare(`INSERT INTO materials (order_id, article_no, name, quantity, unit, created_by, created_at) VALUES (?, '', ?, ?, ?, ?, ?)`)
          .run(oid, m.name, Math.max(0.001, num(m.quantity) || 1), m.unit || 'Stk', creator, pgTime(m.created_at) || created);
      }
      stats.orders++;
    }

    /* ---------- Meldungen mit Fotos */
    for (const r of t.defect_reports) {
      if (mapped('report', r.id)) continue;
      const vid = vehicleId.get(r.vehicle_id);
      if (!vid) {
        stats.skipped.push(`Meldung ${r.id}: Fahrzeug ${r.vehicle_id} fehlt`);
        continue;
      }
      const created = pgTime(r.created_at) || now;
      const closed = pgTime(r.closed_at);
      const orderId = mapped('order', r.order_id);
      let status = 'neu';
      if (r.status === 'erledigt') status = 'behoben';
      else if (r.status === 'abgelehnt') status = 'abgelehnt';
      else if (orderId) status = 'auftrag';
      const reporterId = mapped('user', r.reporter_id);
      const note = [r.reporter && !reporterId ? `gemeldet von ${r.reporter}` : '', `Meldung ${r.id} der Werkstatt-Plattform`]
        .filter(Boolean).join(', ');
      const description = `${r.description}${r.closing_report && status === 'behoben' ? `\n\nAbschluss: ${r.closing_report}` : ''}\n\n(${note})`;
      const info = db.prepare(`INSERT INTO reports (number, vehicle_id, reporter_id, readiness, description, odometer_km, operating_hours,
        location_text, status, order_id, reject_reason, decided_at, resolved_at, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(nextReportNumber(db), vid, reporterId ?? ensureSystem(), READINESS.has(r.readiness) ? r.readiness : 'kann_warten',
          description.slice(0, 8000), num(r.mileage_km), num(r.operating_hours), r.place || '', status, orderId,
          status === 'abgelehnt' ? r.reject_reason || 'In der Werkstatt-Plattform abgelehnt' : null,
          status !== 'neu' ? closed || created : null, status === 'behoben' || status === 'abgelehnt' ? closed || created : null,
          created, closed || created);
      const rid = info.lastInsertRowid;
      mapSet.run('report', String(r.id), rid);
      db.prepare('INSERT INTO report_areas (report_id, area) VALUES (?, ?)')
        .run(rid, CATEGORY_AREA[String(r.category || '').toLowerCase()] || 'sonstiges');
      for (const p of t.report_photos.filter((x) => x.report_id === r.id)) {
        const src = path.join(config.platformUploadDir, 'meldungen', String(r.id), path.basename(p.stored_name));
        if (!fs.existsSync(src)) {
          stats.skipped.push(`Foto ${p.stored_name} zu Meldung ${r.id}: Datei fehlt im Spiegel`);
          continue;
        }
        const fid = crypto.randomBytes(16).toString('hex');
        const fileName = fid + (IMAGE_EXT[p.content_type] || '');
        copiedPhotos.push({ src, dst: path.join(config.uploadDir, fileName) });
        db.prepare(`INSERT INTO attachments (id, report_id, file_name, original_name, mime, size, created_at) VALUES (?,?,?,?,?,?,?)`)
          .run(fid, rid, fileName, p.original_name || p.stored_name, p.content_type, num(p.size_bytes) || 0, created);
        stats.photos++;
      }
      stats.reports++;
    }

    /* ---------- Dispo-Berichte und Termine */
    for (const d of t.dispo_requests) {
      if (mapped('dispo', d.id)) continue;
      const vid = vehicleId.get(d.vehicle_id);
      if (!vid) {
        stats.skipped.push(`Dispo-Bericht ${d.id}: Fahrzeug ${d.vehicle_id} fehlt`);
        continue;
      }
      const created = pgTime(d.created_at) || now;
      const info = db.prepare(`INSERT INTO dispo_requests (vehicle_id, created_by, created_at, header_json, body, report_ids, attachment_ids,
        duration_days, duration_hours, note, status, updated_at) VALUES (?,?,?,?,?,'[]','[]',?,?,?,?,?)`)
        .run(vid, userOr(d.created_by_id), created, d.header_json || '{}', d.body || '', num(d.duration_days), num(d.duration_hours),
          d.note || '', DISPO_STATUS.has(d.status) ? d.status : 'offen', created);
      const did = info.lastInsertRowid;
      mapSet.run('dispo', String(d.id), did);
      stats.dispo++;
      for (const a of t.appointments.filter((x) => x.request_id === d.id)) {
        db.prepare(`INSERT INTO appointments (request_id, start_date, end_date, start_time, end_time, note, status, created_by, created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(did, a.start_date, a.end_date || a.start_date, a.start_time || null, a.end_time || null,
          a.note || '', APPT_STATUS.has(a.status) ? a.status : 'vorschlag', userOr(a.created_by_id), pgTime(a.created_at) || created);
        stats.appointments++;
      }
    }

    /* ---------- Vermerk */
    const counts = JSON.stringify({ vehicles: t.vehicles.length, repairs: t.repairs.length, ...stats.knowledge });
    db.prepare(`INSERT INTO legacy_sync (id, synced_at, source_file, source_time, counts_json, taken_over_at) VALUES (1, ?, ?, NULL, ?, ?)
      ON CONFLICT(id) DO UPDATE SET synced_at = excluded.synced_at, source_file = excluded.source_file, counts_json = excluded.counts_json,
        taken_over_at = COALESCE(legacy_sync.taken_over_at, excluded.taken_over_at)`)
      .run(now, path.basename(file), counts, now);
  })();

  // Fotos erst nach erfolgreichem Eintrag kopieren
  fs.mkdirSync(config.uploadDir, { recursive: true });
  for (const p of copiedPhotos) fs.copyFileSync(p.src, p.dst);

  if (copyFiles) {
    const a = copyTree(path.join(config.platformUploadDir, 'handbuch'), path.join(config.archiveDir, 'handbuch'));
    const b = copyTree(path.join(config.platformUploadDir, 'fahrzeug'), path.join(config.archiveDir, 'fahrzeug'));
    stats.files = { files: a.files + b.files, bytes: a.bytes + b.bytes, skipped: a.skipped + b.skipped };
  }
  logger.log?.(`Übernahme aus ${path.basename(file)} (${berlinDate()})`);
  return stats;
}
