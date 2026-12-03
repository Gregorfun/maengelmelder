// KI-Reparaturvorschlag (übernommen aus der Werkstatt-Plattform, dort app/ai/claude.py).
// Aus, solange ANTHROPIC_API_KEY fehlt. Der Vorschlag wird nicht gespeichert und ist in der
// Oberfläche durchgehend als Vorschlag gekennzeichnet.
//
// Was an die KI geht: Fahrzeug (Typ, Hersteller/Modell, Baujahr), Mängel des Auftrags (Bereiche,
// Einsatzbereitschaft, Beschreibung, km/Bh), die letzten 15 Einträge der Reparaturhistorie und
// passende Hersteller-Fehlercodes. Namen von Fahrern oder Mechanikern werden NIE übertragen;
// Freitexte gehen allerdings unverändert hinaus.
import Anthropic from '@anthropic-ai/sdk';
import { AREAS, READINESS, labelOf } from '../public/js/constants.js';
import { codesInText, errorScope, measuringPoint, modelsForVehicle, kbModels } from './legacy.js';
import { HttpError } from './http.js';

const SYSTEM = `Du unterstützt die Werkstatt eines Kranverleihs (Mobilkrane, LKW, PKW, Anhänger) bei der Fehlersuche.
Du bekommst ein Fahrzeug, die gemeldeten Mängel, die letzten Einträge der Reparaturhistorie und – falls vorhanden – Hersteller-Fehlercodes mit Messpunkten.
Schlage mögliche Ursachen, sinnvolle Prüfschritte in der richtigen Reihenfolge und wahrscheinlich benötigte Teile vor.
- Schreibe auf Deutsch, knapp und werkstatttauglich.
- Nutze die Historie: Wiederholt sich ein Fehler, sag das ausdrücklich.
- Nenne Fehlercodes, Bauteilkennzeichen (BMK) und Schaltplanblätter, wenn sie vorliegen.
- Erfinde keine Teilenummern. Wenn die Angaben nicht reichen, sag, welche Information fehlt.
- Weise auf Sicherheitsrisiken hin (z. B. Lastmomentbegrenzung, Abstützung, Bremsen, Hydraulikdruck).`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['zusammenfassung', 'ursachen', 'pruefschritte', 'teile', 'sicherheit', 'wiederholung'],
  properties: {
    zusammenfassung: { type: 'string', description: 'Ein bis zwei Sätze zur Einschätzung' },
    ursachen: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ursache', 'wahrscheinlichkeit', 'begruendung'],
        properties: {
          ursache: { type: 'string' },
          wahrscheinlichkeit: { type: 'string', enum: ['hoch', 'mittel', 'gering'] },
          begruendung: { type: 'string' },
        },
      },
    },
    pruefschritte: { type: 'array', items: { type: 'string' } },
    teile: { type: 'array', items: { type: 'string' } },
    sicherheit: { type: 'array', items: { type: 'string' } },
    wiederholung: { type: 'string', description: 'Hinweis auf wiederkehrende Fehler laut Historie, sonst leer' },
  },
};

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)} …` : t;
};

/** Fall als Text für die KI – ohne Personennamen. Für einen Auftrag (alle Meldungen) … */
export function buildCase(db, orderId) {
  const order = db.prepare(`SELECT o.*, v.number AS v_number, v.name AS v_name, v.type AS v_type, v.kb_model AS v_kb_model, v.file_key AS v_file_key, v.year_built AS v_year
    FROM orders o JOIN vehicles v ON v.id = o.vehicle_id WHERE o.id = ?`).get(orderId);
  if (!order) throw new HttpError(404, 'Auftrag nicht gefunden.');
  const reports = reportRows(db, 'r.order_id = ?', [orderId]);
  if (!reports.length) throw new HttpError(400, 'Zu diesem Auftrag gibt es keine Meldung, die beurteilt werden könnte.');
  return composeCase(db, { id: order.vehicle_id, number: order.v_number, name: order.v_name, type: order.v_type, year: order.v_year, kb_model: order.v_kb_model, file_key: order.v_file_key },
    reports, orderId);
}

/** … oder für eine einzelne Meldung (Analyse des Meisters vor der Zuordnung). */
export function buildReportCase(db, reportId) {
  const rep = db.prepare(`SELECT r.vehicle_id, v.number AS v_number, v.name AS v_name, v.type AS v_type, v.kb_model AS v_kb_model, v.file_key AS v_file_key, v.year_built AS v_year
    FROM reports r JOIN vehicles v ON v.id = r.vehicle_id WHERE r.id = ?`).get(reportId);
  if (!rep) throw new HttpError(404, 'Meldung nicht gefunden.');
  return composeCase(db, { id: rep.vehicle_id, number: rep.v_number, name: rep.v_name, type: rep.v_type, year: rep.v_year, kb_model: rep.v_kb_model, file_key: rep.v_file_key },
    reportRows(db, 'r.id = ?', [reportId]), null);
}

function reportRows(db, where, params) {
  return db.prepare(`SELECT r.id, r.readiness, r.description, r.odometer_km, r.operating_hours, r.created_at,
      (SELECT group_concat(area) FROM report_areas WHERE report_id = r.id) AS areas
    FROM reports r WHERE ${where} ORDER BY r.created_at`).all(...params);
}

function composeCase(db, vehicle, reports, orderId) {
  const history = db.prepare(`SELECT date, description, parts FROM legacy_repairs
    WHERE vehicle_number = ? AND (? IS NULL OR order_id IS NULL OR order_id <> ?) ORDER BY date DESC, id DESC LIMIT 15`)
    .all(vehicle.file_key ?? vehicle.number, orderId, orderId);

  const models = modelsForVehicle(vehicle, kbModels(db));
  const codes = codesInText(reports.map((r) => r.description).join(' '));
  const scope = errorScope(db, vehicle, models);
  const errors = codes.length && models.length
    ? db.prepare(`SELECT crane_model, code, short_text, long_text FROM kb_error_codes
        WHERE code IN (${codes.map(() => '?').join(',')}) AND ${scope.sql} LIMIT 10`)
      .all(...codes, ...scope.params)
    : [];

  const lines = [
    `Fahrzeug: ${vehicle.name} (Art: ${vehicle.type}${vehicle.year ? `, Baujahr ${vehicle.year}` : ''})`,
    '',
    'Gemeldete Mängel:',
    ...reports.map((r, i) => [
      `${i + 1}. Bereiche: ${(r.areas || '').split(',').filter(Boolean).map((a) => labelOf(AREAS, a)).join(', ')}; `
        + `Einsatzbereitschaft: ${labelOf(READINESS, r.readiness)}`
        + `${r.odometer_km != null ? `; km-Stand ${r.odometer_km}` : ''}${r.operating_hours != null ? `; Betriebsstunden ${r.operating_hours}` : ''}`,
      `   ${clip(r.description, 2000)}`,
    ].join('\n')),
  ];
  if (errors.length) {
    lines.push('', 'Hersteller-Fehlercodes aus der Meldung:');
    for (const e of errors) {
      const p = measuringPoint(e.long_text);
      lines.push(`- ${e.code} (${e.crane_model}): ${clip(e.short_text, 200)} – ${clip(e.long_text, 600)}`
        + (p ? ` [Messpunkt ${p.component}.${p.connector}${p.pin ? `:${p.pin}` : ''}${p.sheet_key ? `, Schaltplanblatt ${p.sheet_key}` : ''}]` : ''));
    }
  }
  lines.push('', history.length ? 'Letzte Einträge der Reparaturhistorie (neueste zuerst):' : 'Keine Reparaturhistorie vorhanden.');
  for (const h of history) lines.push(`- ${h.date || 'ohne Datum'}: ${clip(h.description, 600)}${h.parts ? ` (Teile: ${clip(h.parts, 200)})` : ''}`);
  return { text: lines.join('\n'), codes: errors.map((e) => e.code), history_count: history.length };
}

/** Holt den Vorschlag. `client` ist für Tests austauschbar. */
export async function suggestRepair(config, caseText, { client } = {}) {
  if (!config.aiEnabled) throw new HttpError(404, 'Der KI-Vorschlag ist nicht eingeschaltet (ANTHROPIC_API_KEY fehlt).');
  const anthropic = client || new Anthropic({ apiKey: config.anthropicApiKey, timeout: 120_000, maxRetries: 2 });
  let response;
  try {
    response = await anthropic.beta.messages.create({
      model: config.aiModel,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{ role: 'user', content: caseText }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      // Lehnt das Modell aus Sicherheitsgründen ab, übernimmt serverseitig ein Ersatzmodell
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new HttpError(502, 'KI-Vorschlag: Der API-Schlüssel wird nicht akzeptiert.');
    if (e instanceof Anthropic.RateLimitError) throw new HttpError(503, 'KI-Vorschlag: Gerade zu viele Anfragen – bitte in einer Minute erneut versuchen.');
    if (e instanceof Anthropic.APIConnectionError) throw new HttpError(502, 'KI-Vorschlag: Der KI-Dienst ist nicht erreichbar.');
    if (e instanceof Anthropic.APIError) throw new HttpError(502, `KI-Vorschlag: Fehler des KI-Dienstes (${e.status ?? 'unbekannt'}).`);
    throw e;
  }
  if (response.stop_reason === 'refusal') throw new HttpError(422, 'Die KI hat diese Anfrage nicht beantwortet.');
  if (response.stop_reason === 'max_tokens') throw new HttpError(502, 'KI-Vorschlag: Die Antwort war zu lang und wurde abgebrochen.');
  const textBlock = response.content.find((b) => b.type === 'text');
  try {
    return { ...JSON.parse(textBlock?.text || ''), model: response.model };
  } catch {
    throw new HttpError(502, 'KI-Vorschlag: Die Antwort war nicht lesbar.');
  }
}
