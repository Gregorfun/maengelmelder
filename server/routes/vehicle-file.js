// Fahrzeugseite (Fahrer: Status aller Mängel) und Fahrzeugakte (Werkstatt: Historie,
// Datenblatt, Dokumente, Fehlercodes, Schaltplan, Bauteile, Handbücher).
import { currentHours, lastInspection, nextInspection } from '../last-inspection.js';
import { Router } from 'express';
import { can, requirePerm, requireUser } from '../auth.js';
import { HttpError, id, notFound, number, oneOf, text } from '../http.js';
import { kbGeneration } from '../kb-import.js';
import { ONBOARDING_DONE } from '../../public/js/constants.js';
import { notify } from '../notify.js';
import { addOrderEvent, berlinDate, getVehicle, likePattern, listOrders, listReports } from '../services.js';
import {
  codesInText, componentName, documentsForVehicle, errorScope, kbModels, modelsForVehicle, sheetTitle,
  syncInfo, trainingDocuments,
} from '../legacy.js';
import { documentPath, pageImage, pdfPath } from '../pdfpages.js';
import { bmkDocuments, bmkPageFinder } from '../bmk-pages.js';
import { knownCcsCodes, locationOf, messageParts, parseCcs, planPage, pinsOfPart, isGrove } from '../grove.js';
import { partKind } from '../schematic.js';
import { decorate, partSearch, savePartLink, saveVote } from '../help-extras.js';
import { ccsCard, errorCard, errorDetails, groveModel, helpFor, symptomForText } from '../repair-help.js';
import { AREAS } from '../../public/js/constants.js';

const RANK = `CASE r.readiness WHEN 'nicht' THEN 0 WHEN 'eingeschraenkt' THEN 1 ELSE 2 END`;
const DAY = 24 * 3600 * 1000;

export function vehicleFileRoutes({ db, config }) {
  const r = Router();
  const anyUser = requireUser;
  // Fahrzeugakte lesen: Werkstatt und Mechaniker (bearbeiten nur Werkstatt, siehe vehicle-edit.js)
  const workshop = requirePerm('akte_sehen');

  // Wissensmodelle werden je Abgleich einmal ermittelt
  let modelCache = { key: null, models: [] };
  function allModels() {
    const key = `${syncInfo(db)?.synced_at ?? 'none'}|${kbGeneration()}`;
    if (modelCache.key !== key) modelCache = { key, models: kbModels(db) };
    return modelCache.models;
  }

  function loadVehicle(req) {
    const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(id(req.params.id, 'Fahrzeug'));
    if (!v || (!v.active && !can(req.user, 'werkstatt_sehen'))) throw notFound('Fahrzeug');
    return v;
  }

  function kbContext(v) {
    const models = modelsForVehicle(v, allModels());
    const docs = documentsForVehicle(db, v, models);
    const schematic = docs.find((d) => d.document.startsWith('schaltplan') && d.sheets > 0) || null;
    return { models, docs, schematic };
  }
  const inList = (list) => list.map(() => '?').join(',') || "''";

  // QR-Inhalt, Nummer oder Kennzeichen → Fahrzeug. Versteht „004|GMK 5120 L|SO-FB 4004“ (Plattform-Aufkleber).
  // Kennzeichen ohne Rücksicht auf Groß-/Kleinschreibung, Leerzeichen und Bindestriche („so fb 4004“ = „SO-FB 4004“).
  r.get('/lookup', anyUser, (req, res) => {
    const raw = text(req.query.nr ?? req.query.kennzeichen, 'Fahrzeugnummer oder Kennzeichen', { required: true, max: 200 });
    let nr = raw.split('|')[0].trim();
    try {
      nr = new URL(raw).searchParams.get('v') || nr;
    } catch { /* keine URL */ }
    const cols = 'SELECT id, number, name, plate, type, active FROM vehicles';
    const plateKey = nr.toUpperCase().replace(/[\s-]+/g, '');
    const v = (req.query.kennzeichen === undefined ? db.prepare(`${cols} WHERE number = ? ORDER BY active DESC, id DESC LIMIT 1`).get(nr) : null)
      || (plateKey ? db.prepare(`${cols} WHERE REPLACE(REPLACE(UPPER(plate), ' ', ''), '-', '') = ? AND plate <> ''
          ORDER BY active DESC, id LIMIT 1`).get(plateKey) : null);
    if (!v || (!v.active && !can(req.user, 'werkstatt_sehen'))) {
      throw new HttpError(404, `Fahrzeug „${nr}“ ist nicht bekannt oder nicht aktiv.`);
    }
    res.json({ vehicle: { ...v, active: Boolean(v.active) } });
  });

  // Fahrerseite nach dem Scan: alle offenen Mängel des Fahrzeugs + kürzlich erledigte, mit Termin
  r.get('/:id/status', anyUser, (req, res) => {
    const v = loadVehicle(req);
    const since = new Date(Date.now() - 30 * DAY).toISOString();
    const reports = listReports(db, {
      where: `r.vehicle_id = ? AND (r.status IN ('neu','auftrag')
              OR (r.status IN ('behoben','abgelehnt') AND COALESCE(r.resolved_at, r.decided_at) >= ?))`,
      params: [v.id, since],
      order: `CASE WHEN r.status IN ('neu','auftrag') THEN 0 ELSE 1 END, ${RANK}, r.created_at DESC`,
    });
    const ws = can(req.user, 'werkstatt_sehen');
    const view = reports.map((rep) => {
      const mine = rep.reporter.id === req.user.id;
      if (ws) return { ...rep, mine };
      return {
        id: rep.id, number: rep.number, areas: rep.areas, readiness: rep.readiness, description: rep.description,
        status: rep.status, progress: rep.progress, created_at: rep.created_at, resolved_at: rep.resolved_at,
        order: rep.order ? { number: rep.order.number, status: rep.order.status, planned_date: rep.order.planned_date } : null,
        reject_reason: mine ? rep.reject_reason : null,
        mine,
        files: mine ? rep.files : [],
      };
    });
    res.json({ vehicle: getVehicle(db, v.id), reports: view });
  });

  // ------------------------------------------------------------ Fahrzeugakte (Werkstatt)

  r.get('/:id/file', workshop, (req, res) => {
    const v = loadVehicle(req);
    const nr = v.file_key; // Fahrzeugakte hängt am Aktenschlüssel (bei neu vergebener ID-Nr. ≠ Nummer)
    const { models, docs, schematic } = kbContext(v);
    const count = (sql, ...p) => db.prepare(sql).pluck().get(...p);
    const areaStats = db.prepare(`
      SELECT ra.area, COUNT(*) AS total,
        SUM(CASE WHEN r.created_at >= ? THEN 1 ELSE 0 END) AS last_year
      FROM report_areas ra JOIN reports r ON r.id = ra.report_id
      WHERE r.vehicle_id = ? AND r.status <> 'abgelehnt'
      GROUP BY ra.area ORDER BY total DESC`).all(new Date(Date.now() - 365 * DAY).toISOString(), v.id);
    const m = inList(models);
    const lastInsp = lastInspection(db, nr);
    const scope = errorScope(db, v, models);
    const job = db.prepare('SELECT id, completed_at FROM onboarding_jobs WHERE vehicle_id = ?').get(v.id);
    const jobDocs = job ? db.prepare('SELECT status FROM onboarding_docs WHERE job_id = ? AND required = 1').pluck().all(job.id) : [];
    res.json({
      vehicle: getVehicle(db, v.id),
      models,
      // Unterlagen-Checkliste (neu angelegte Fahrzeuge): Stand für den Hinweis in der Übersicht
      onboarding: job ? {
        completed: Boolean(job.completed_at),
        done: jobDocs.filter((x) => ONBOARDING_DONE.includes(x)).length,
        total: jobDocs.length,
        busy: jobDocs.some((x) => x === 'wartet' || x === 'laeuft'),
      } : null,
      schematic: schematic ? { model: schematic.model, document: schematic.document, title: schematic.title, pages: schematic.pages } : null,
      counts: {
        orders_open: count(`SELECT COUNT(*) FROM orders WHERE vehicle_id = ? AND status <> 'erledigt'`, v.id),
        orders_done: count(`SELECT COUNT(*) FROM orders WHERE vehicle_id = ? AND status = 'erledigt'`, v.id),
        reports_open: count(`SELECT COUNT(*) FROM reports WHERE vehicle_id = ? AND status IN ('neu','auftrag')`, v.id),
        repairs: count('SELECT COUNT(*) FROM legacy_repairs WHERE vehicle_number = ?', nr),
        defect_lists: count('SELECT COUNT(*) FROM legacy_defect_lists WHERE vehicle_number = ?', nr),
        datasheets: count('SELECT COUNT(*) FROM legacy_datasheets WHERE vehicle_number = ?', nr),
        documents: count('SELECT COUNT(*) FROM legacy_documents WHERE vehicle_number = ?', nr),
        // Grove: keine Herstellerliste, Codes werden gedeutet – Reiter trotzdem zeigen
        error_codes: count(`SELECT COUNT(*) FROM kb_error_codes WHERE ${scope.sql}`, ...scope.params)
          || (groveModel(models) ? Math.max(1, knownCcsCodes(db).size) : 0),
        components: count(`SELECT COUNT(*) FROM kb_components WHERE crane_model IN (${m})`, ...models),
        messages: count(`SELECT COUNT(*) FROM kb_messages WHERE crane_model IN (${m})`, ...models),
        manuals: docs.filter((d) => !d.document.startsWith('schaltplan')).length,
      },
      area_stats: areaStats,
      last_inspection: lastInsp ? { ...lastInsp, next: nextInspection(lastInsp, v, berlinDate(), currentHours(db, v, lastInsp)) } : null,
      sync: syncInfo(db),
    });
  });

  // Aufträge & Historie: Mängelmelder-Aufträge/Meldungen, Reparaturhistorie und Mängellisten der Plattform
  r.get('/:id/history', workshop, (req, res) => {
    const v = loadVehicle(req);
    const q = text(req.query.q, 'Suche', { max: 100 });
    const p = q ? likePattern(q) : null;
    const like = (cols) => (p ? ` AND (${cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})` : '');
    const params = (cols) => (p ? cols.map(() => p) : []);

    // Bereiche, deren Bezeichnung zur Suche passt (z. B. „Beleuchtung“ → elektrik)
    const areaKeys = q ? AREAS.filter((a) => a.label.toLowerCase().includes(q.toLowerCase())).map((a) => a.key) : [];
    const areaCond = (reportAlias) => (areaKeys.length
      ? ` OR EXISTS (SELECT 1 FROM report_areas ra WHERE ra.report_id = ${reportAlias}.id AND ra.area IN (${areaKeys.map(() => '?').join(',')}))`
      : '');
    const orderCols = ['o.number', 'o.final_report', `(SELECT group_concat(description, ' ') FROM reports WHERE order_id = o.id)`];
    const orderWhere = p
      ? ` AND (${orderCols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')}${areaKeys.length
        ? ` OR EXISTS (SELECT 1 FROM reports rr WHERE rr.order_id = o.id AND (0${areaCond('rr')}))` : ''})`
      : '';
    const orders = listOrders(db, {
      where: `o.vehicle_id = ?${orderWhere}`,
      params: [v.id, ...params(orderCols), ...areaKeys],
      order: `CASE WHEN o.status = 'erledigt' THEN 1 ELSE 0 END, COALESCE(o.completed_at, o.created_at) DESC`,
      limit: 300,
    });
    const reports = listReports(db, {
      where: `r.vehicle_id = ? AND r.order_id IS NULL${p ? ` AND (r.description LIKE ? ESCAPE '\\'${areaCond('r')})` : ''}`,
      params: [v.id, ...(p ? [p, ...areaKeys] : [])],
      limit: 300,
    });
    const repCols = ['description', 'parts'];
    const repairs = db.prepare(`
      SELECT id, date, description, parts, labor_hours, mileage_km, operating_hours, source, order_id, description_html IS NOT NULL AS has_html
      FROM legacy_repairs WHERE vehicle_number = ?${like(repCols)} ORDER BY date DESC, id DESC LIMIT 500`)
      .all(v.file_key, ...params(repCols));
    const listCols = ['title', 'text'];
    const defectLists = db.prepare(`
      SELECT id, list_date, title, substr(text, 1, 300) AS excerpt
      FROM legacy_defect_lists WHERE vehicle_number = ?${like(listCols)} ORDER BY list_date DESC, id DESC LIMIT 500`)
      .all(v.file_key, ...params(listCols));
    res.json({ orders, reports, repairs, defect_lists: defectLists });
  });

  r.get('/:id/repairs/:rid', workshop, (req, res) => {
    const v = loadVehicle(req);
    const row = db.prepare('SELECT * FROM legacy_repairs WHERE id = ? AND vehicle_number = ?').get(id(req.params.rid, 'Reparatur'), v.file_key);
    if (!row) throw notFound('Reparatur');
    res.json({ repair: row });
  });

  r.get('/:id/defect-lists/:lid', workshop, (req, res) => {
    const v = loadVehicle(req);
    const row = db.prepare('SELECT * FROM legacy_defect_lists WHERE id = ? AND vehicle_number = ?').get(id(req.params.lid, 'Mängelliste'), v.file_key);
    if (!row) throw notFound('Mängelliste');
    res.json({ defect_list: row });
  });

  r.get('/:id/datasheets', workshop, (req, res) => {
    const v = loadVehicle(req);
    const rows = db.prepare('SELECT id, title, source_file, rows_json, html, imported_at, updated_at FROM legacy_datasheets WHERE vehicle_number = ? ORDER BY id').all(v.file_key);
    res.json({ datasheets: rows.map((d) => ({ ...d, rows: JSON.parse(d.rows_json || '[]'), rows_json: undefined })) });
  });

  r.get('/:id/documents', workshop, (req, res) => {
    const v = loadVehicle(req);
    const rows = db.prepare(`SELECT id, kind, title, doc_date, original_name, stored_name FROM legacy_documents
      WHERE vehicle_number = ? ORDER BY doc_date DESC, id DESC`).all(v.file_key);
    res.json({ documents: rows.map(({ stored_name: s, ...d }) => ({ ...d, available: Boolean(documentPath(config, v.file_key, s)) })) });
  });

  r.get('/:id/documents/:docId/file', workshop, (req, res) => {
    const v = loadVehicle(req);
    const d = db.prepare('SELECT * FROM legacy_documents WHERE id = ? AND vehicle_number = ?').get(id(req.params.docId, 'Dokument'), v.file_key);
    if (!d) throw notFound('Dokument');
    const file = documentPath(config, v.file_key, d.stored_name);
    if (!file) throw new HttpError(404, 'Die Datei ist nicht vorhanden.');
    sendPdf(res, file, d.original_name || `${d.title}.pdf`);
  });

  // ------------------------------------------------------------ Wissensdaten

  // Fehlercode mit Reparaturhilfe. Handbuchseiten und eigene Erfahrung nur für die ersten
  // Treffer (Stichwortsuchen liefern bis zu 50 Einträge).
  function errorJson(e, ctx, full = true) {
    return full ? errorCard(db, e, ctx.schematic, { docs: ctx.docs }) : { ...errorDetails(db, e, ctx.schematic, { withTrace: false, docs: ctx.docs }), help: helpFor(e) };
  }

  r.get('/:id/kb/errors', workshop, (req, res) => {
    const v = loadVehicle(req);
    const ctx = kbContext(v);
    if (!ctx.models.length) return res.json({ models: [], mentioned: [], errors: [] });
    const scope = errorScope(db, v, ctx.models);
    const q = text(req.query.q, 'Suche', { max: 100 });
    let rows;
    let mentioned = [];
    if (q) {
      const p = likePattern(q);
      rows = db.prepare(`SELECT * FROM kb_error_codes WHERE ${scope.sql}
        AND (code LIKE ? ESCAPE '\\' OR short_text LIKE ? ESCAPE '\\' OR long_text LIKE ? ESCAPE '\\')
        ORDER BY code = ? DESC, code LIKE ? DESC, crane_model, code LIMIT 50`)
        .all(...scope.params, p, p, p, q.toUpperCase(), `${q.toUpperCase()}%`);
    } else {
      // Codes aus offenen Meldungen des Fahrzeugs
      mentioned = codesInText(db.prepare(`SELECT description FROM reports WHERE vehicle_id = ? AND status IN ('neu','auftrag')`).pluck().all(v.id).join(' '));
      rows = mentioned.length
        ? db.prepare(`SELECT * FROM kb_error_codes WHERE ${scope.sql} AND code IN (${inList(mentioned)}) ORDER BY code`)
          .all(...scope.params, ...mentioned)
        : [];
    }
    // Grove CCS: Codes aus der Suche bzw. den Meldungen deuten, dazu die aus Einsatzberichten bekannten
    const grove = groveModel(ctx.models);
    const known = grove ? [...knownCcsCodes(db)].map(([code, n]) => ({ code, count: n })) : null;
    let ccs = [];
    if (grove) {
      const exact = parseCcs(q.trim());
      ccs = q ? (exact ? [q.trim()] : known.map((k) => k.code).filter((c) => c.includes(q.trim()))) : mentioned.filter(parseCcs);
      ccs = ccs.slice(0, 5).map((c) => ccsCard(db, grove, c, ctx.schematic, { docs: ctx.docs }));
    }
    const errors = [...ccs, ...rows.map((e, i) => errorJson(e, ctx, i < 5))];
    // Suche nach einem Symptom statt nach einem Code: Signale, Bauteile und ähnliche Reparaturen
    const help = q && !/^[0-9A-F]{4,6}$|^E\d{1,3}$|^\d{4}\./i.test(q.trim()) ? symptomForText(db, v, q) : { symptom: null, similar: null };
    decorate(db, { cards: errors, symptom: help.symptom }, { vehicleId: v.id, userId: req.user.id });
    res.json({ models: ctx.models, mentioned, known_ccs: known, errors, ...help });
  });

  r.get('/:id/kb/components', workshop, (req, res) => {
    const v = loadVehicle(req);
    const { models, docs, schematic } = kbContext(v);
    if (!models.length) return res.json({ components: [] });
    const finders = new Map(models.map((m) => [m, bmkPageFinder(db, m, bmkDocuments(docs, m))]));
    const q = text(req.query.q, 'Suche', { max: 100 });
    const p = likePattern(q);
    const rows = db.prepare(`SELECT * FROM kb_components WHERE crane_model IN (${inList(models)})
      ${q ? `AND (bmk LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR area LIKE ? ESCAPE '\\' OR lsb_address LIKE ? ESCAPE '\\')` : ''}
      ORDER BY ${q ? 'bmk = ? DESC, bmk LIKE ? DESC,' : ''} wagon, bmk LIMIT 150`)
      .all(...models, ...(q ? [`${q}%`, p, p, p, p, q.toUpperCase(), `${q.toUpperCase()}%`] : []));
    // Dieselbe BMK steht oft in mehreren Sprachen da: Einträge ohne deutschen Namen nur, wenn es keinen anderen gibt
    const named = new Set(rows.filter((c) => componentName(c)).map((c) => `${c.crane_model}|${c.wagon}|${c.bmk}`));
    res.json({
      more: rows.length >= 150,
      components: rows.filter((c) => componentName(c) || !named.has(`${c.crane_model}|${c.wagon}|${c.bmk}`)).map((c) => ({
        id: c.id, model: c.crane_model, wagon: c.wagon, bmk: c.bmk, name: componentName(c) || partKind(c.bmk) || '', area: c.area,
        group: c.group_name, description: c.description, lsb_address: c.lsb_address,
        bmk_page: finders.get(c.crane_model)(c.bmk, c.wagon),
        ...(isGrove(c.crane_model) && schematic?.model === c.crane_model ? {
          pins: pinsOfPart(db, c.crane_model, c.bmk, schematic.document),
          location: locationOf(db, c.crane_model, schematic.document, c.bmk),
          plan_page: planPage(db, c.crane_model, schematic.document, c.bmk),
        } : {}),
      })),
    });
  });

  r.get('/:id/kb/schematic', workshop, (req, res) => {
    const v = loadVehicle(req);
    const { schematic } = kbContext(v);
    if (!schematic) return res.json({ schematic: null, sheets: [] });
    const q = text(req.query.q, 'Suche', { max: 100 });
    const p = likePattern(q);
    const rows = db.prepare(`SELECT id, page_no, sheet_key, text FROM kb_pages WHERE crane_model = ? AND document = ?
      ${q ? `AND (text LIKE ? ESCAPE '\\' OR sheet_key LIKE ? ESCAPE '\\')` : ''} ORDER BY page_no`)
      .all(schematic.model, schematic.document, ...(q ? [p, p] : []));
    res.json({
      schematic: { model: schematic.model, document: schematic.document, title: schematic.title, has_pdf: Boolean(pdfPath(config, schematic.model, schematic.document)) },
      sheets: rows.map((s) => ({ id: s.id, page_no: s.page_no, sheet_key: s.sheet_key, title: sheetTitle(s.text) })),
    });
  });

  r.get('/:id/kb/docs', workshop, (req, res) => {
    const v = loadVehicle(req);
    const { docs } = kbContext(v);
    const first = db.prepare('SELECT id FROM kb_pages WHERE crane_model = ? AND document = ? ORDER BY page_no LIMIT 1').pluck();
    res.json({
      documents: docs.map((d) => ({
        ...d, has_pdf: Boolean(pdfPath(config, d.model, d.document)), first_page_id: first.get(d.model, d.document),
      })),
    });
  });

  // Volltextsuche in den Handbüchern/Schaltplänen des Fahrzeugs
  r.get('/:id/kb/search', workshop, (req, res) => {
    const v = loadVehicle(req);
    const { docs } = kbContext(v);
    const q = text(req.query.q, 'Suche', { required: true, max: 100 });
    const words = q.split(/\s+/).map((w) => w.replace(/["*^:()]/g, '')).filter(Boolean);
    if (!words.length) return res.json({ hits: [] });
    const match = words.map((w) => `"${w}"*`).join(' ');
    let scope = docs;
    if (req.query.doc) scope = docs.filter((d) => `${d.model}/${d.document}` === req.query.doc);
    if (!scope.length) return res.json({ hits: [] });
    const cond = scope.map(() => '(p.crane_model = ? AND p.document = ?)').join(' OR ');
    const hits = db.prepare(`
      SELECT p.id, p.crane_model AS model, p.document, p.document_title AS title, p.page_no, p.sheet_key,
        snippet(kb_pages_fts, 0, char(1), char(2), ' … ', 24) AS snippet
      FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
      WHERE kb_pages_fts MATCH ? AND (${cond})
      ORDER BY p.document LIKE 'ersatzteilkatalog%', rank LIMIT 60`).all(match, ...scope.flatMap((d) => [d.model, d.document]));
    res.json({ hits });
  });

  // Ersatzteile: Suche in den Katalogen des Fahrzeugs, Zuordnung zu einem Kennzeichen merken
  r.get('/:id/kb/parts', workshop, (req, res) => {
    const v = loadVehicle(req);
    res.json({ parts: partSearch(db, kbContext(v).docs, text(req.query.q, 'Suche', { required: true, max: 100 })) });
  });

  r.put('/:id/kb/part-link', workshop, (req, res) => {
    const v = loadVehicle(req);
    res.json({ link: savePartLink(db, v.id, req.user.id, req.body ?? {}, new Date().toISOString()) });
  });

  r.get('/:id/kb/messages', workshop, (req, res) => {
    const v = loadVehicle(req);
    const { models, docs, schematic } = kbContext(v);
    if (!models.length) return res.json({ messages: [] });
    const q = text(req.query.q, 'Suche', { max: 100 });
    const p = likePattern(q);
    const rows = db.prepare(`
      SELECT m.*, (SELECT id FROM kb_pages pg WHERE pg.crane_model = m.crane_model AND pg.document = 'stoermeldungen'
                   AND pg.page_no = m.page_no) AS page_id
      FROM kb_messages m WHERE m.crane_model IN (${inList(models)})
      ${q ? `AND (m.title LIKE ? ESCAPE '\\' OR m.details LIKE ? ESCAPE '\\' OR m.remedy LIKE ? ESCAPE '\\')` : ''}
      ORDER BY m.page_no, m.id LIMIT 300`).all(...models, ...(q ? [p, p, p] : []));
    res.json({ messages: rows.map((x) => ({ id: x.id, model: x.crane_model, title: x.title, details: x.details, remedy: x.remedy, page_no: x.page_no, page_id: x.page_id,
      parts: messageParts(db, x.crane_model, x.title, { schematic, docs }) })) });
  });

  return r;
}

/** Einzelne Seiten (Text, Bild, Original-PDF) – nur Werkstatt. */
export const HELP_ISSUES = {
  bauteil: 'Falsches Bauteil',
  schritt: 'Prüfschritt falsch oder unklar',
  schaltplan: 'Schaltplan / Stecker stimmt nicht',
  handbuch: 'Handbuchseite passt nicht',
  sonstiges: 'Sonstiges',
};

export function kbRoutes({ db, config, logger }) {
  const r = Router();
  r.use(requirePerm('akte_sehen'));

  // Rubrik „Schulung“: Schulungsunterlagen nach Hersteller, unabhängig vom Fahrzeug
  r.get('/training', (req, res) => {
    const groups = trainingDocuments(db).map((g) => ({
      ...g,
      documents: g.documents.map((d) => ({ ...d, has_pdf: Boolean(pdfPath(config, 'Schulung', d.document)) })),
    }));
    res.json({ groups });
  });

  r.get('/training/search', (req, res) => {
    const q = text(req.query.q, 'Suche', { required: true, max: 100 });
    const words = q.split(/\s+/).map((w) => w.replace(/["*^:()]/g, '')).filter(Boolean);
    if (!words.length) return res.json({ hits: [] });
    const doc = text(req.query.doc, 'Dokument', { max: 100 });
    const hits = db.prepare(`
      SELECT p.id, p.document, p.document_title AS title, p.page_no,
        snippet(kb_pages_fts, 0, char(1), char(2), ' … ', 24) AS snippet
      FROM kb_pages_fts JOIN kb_pages p ON p.id = kb_pages_fts.rowid
      WHERE kb_pages_fts MATCH ? AND p.crane_model = 'Schulung' ${doc ? 'AND p.document = ?' : ''}
      ORDER BY rank LIMIT 60`).all(words.map((w) => `"${w}"*`).join(' '), ...(doc ? [doc] : []));
    res.json({ hits });
  });

  // „stimmt“ / „stimmt nicht“ zu einem Leitungsweg aus dem Schaltplan
  r.post('/bestaetigen', (req, res) => {
    res.json({ votes: saveVote(db, req.user.id, req.body ?? {}, new Date().toISOString()) });
  });

  // „Fehler melden“ auf einer Karte der Fehlercode-Hilfe → Nachricht an alle Admins
  r.post('/hilfe-meldung', (req, res) => {
    const b = req.body ?? {};
    const code = text(b.code, 'Fehlercode', { required: true, max: 20 }).toUpperCase();
    const model = text(b.model, 'Kranmodell', { required: true, max: 40 });
    const issue = oneOf(b.issue ?? 'sonstiges', 'Art', Object.keys(HELP_ISSUES));
    const note = text(b.note, 'Beschreibung', { required: true, max: 1000 });
    const e = db.prepare('SELECT short_text FROM kb_error_codes WHERE crane_model = ? AND code = ? LIMIT 1').get(model, code);
    if (!e && !(isGrove(model) && parseCcs(code))) throw notFound('Fehlercode');
    const orderId = number(b.order_id, 'Auftrag', { integer: true, min: 1 });
    const vehicleId = number(b.vehicle_id, 'Fahrzeug', { integer: true, min: 1 });
    const order = orderId ? db.prepare('SELECT id, vehicle_id FROM orders WHERE id = ?').get(orderId) : null;
    if (orderId && !order) throw notFound('Auftrag');
    const vid = order?.vehicle_id ?? vehicleId;
    const v = vid ? db.prepare('SELECT id, number, name FROM vehicles WHERE id = ?').get(vid) : null;
    const where = [order ? `Auftrag #${order.id}` : null, v ? `Fahrzeug ${v.number}${v.name ? ` (${v.name})` : ''}` : null].filter(Boolean).join(', ');
    const who = req.user.display_name || req.user.username;
    const body = [
      `${HELP_ISSUES[issue]} – gemeldet von ${who}${where ? ` (${where})` : ''}`,
      `Code ${code} · ${model}: ${e?.short_text || 'CCS-Code'}`,
      '',
      note,
    ].join('\n');
    const sent = notify(db, config, {
      kind: 'hilfe-meldung',
      title: `Fehlercode-Hilfe: Fehler bei ${code} gemeldet`,
      body,
      route: order ? `werkstatt/board/auftrag/${order.id}` : v ? `fahrzeug/${v.id}` : null,
      roles: ['admin'],
      exclude: req.user.id,
      telegram: `⚠️ Fehlercode-Hilfe ${code} (${model}): ${HELP_ISSUES[issue]}\n${who}${where ? `, ${where}` : ''}: ${note}`,
    }, { logger });
    if (order) addOrderEvent(db, order.id, req.user.id, `Fehler in der Fehlercode-Hilfe zu ${code} gemeldet`);
    res.status(201).json({ sent });
  });

  function loadPage(req) {
    const p = db.prepare('SELECT * FROM kb_pages WHERE id = ?').get(id(req.params.pageId, 'Seite'));
    if (!p) throw notFound('Seite');
    return p;
  }

  r.get('/pages/:pageId', (req, res) => {
    const p = loadPage(req);
    const nb = (op, dir) => db.prepare(`SELECT id FROM kb_pages WHERE crane_model = ? AND document = ? AND page_no ${op} ?
      ORDER BY page_no ${dir} LIMIT 1`).pluck().get(p.crane_model, p.document, p.page_no) ?? null;
    res.json({
      page: {
        id: p.id, model: p.crane_model, document: p.document, title: p.document_title, page_no: p.page_no,
        sheet_key: p.sheet_key, sheet_title: p.sheet_key ? sheetTitle(p.text) : null, text: p.text,
        prev_id: nb('<', 'DESC'), next_id: nb('>', 'ASC'),
        has_pdf: Boolean(pdfPath(config, p.crane_model, p.document)),
      },
    });
  });

  r.get('/pages/:pageId/image', async (req, res) => {
    const p = loadPage(req);
    let file;
    try {
      file = await pageImage(config, p.crane_model, p.document, p.page_no);
    } catch (e) {
      throw new HttpError(500, `Seite konnte nicht dargestellt werden (${e.code === 'ENOENT' ? 'pdftoppm fehlt' : 'Fehler beim Umwandeln'}).`);
    }
    if (!file) throw new HttpError(404, 'Zu dieser Seite liegt kein Original-PDF vor.');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type('image/png').sendFile(file);
  });

  r.get('/pages/:pageId/pdf', (req, res) => {
    const p = loadPage(req);
    const file = pdfPath(config, p.crane_model, p.document);
    if (!file) throw new HttpError(404, 'Zu dieser Seite liegt kein Original-PDF vor.');
    sendPdf(res, file, `${p.document_title}.pdf`);
  });

  return r;
}

export function sendPdf(res, file, name) {
  // Der PDF-Betrachter des Browsers verträgt die strenge CSP der App nicht; PDFs führen keine App-Skripte aus.
  res.removeHeader('Content-Security-Policy');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.type('application/pdf').sendFile(file);
}
