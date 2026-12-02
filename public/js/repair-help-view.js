// Reparaturhilfe zu Fehlercodes: Karte (Auftrag und Fahrzeugakte) und Erfassung beim Abschluss.
import { api } from './api.js';
import { formDialog } from './dialog.js';
import { fmtYmd, html, toast } from './util.js';

const ISSUES = [
  ['bauteil', 'Falsches Bauteil'], ['schritt', 'Prüfschritt falsch oder unklar'],
  ['schaltplan', 'Schaltplan / Stecker stimmt nicht'], ['handbuch', 'Handbuchseite passt nicht'], ['sonstiges', 'Sonstiges'],
];

/** „Fehler melden“: Dialog, dann Nachricht an die Admins. Ein Klick-Handler für alle Karten. */
async function reportIssue(btn) {
  const ctx = JSON.parse(btn.dataset.hilfeMelden || '{}');
  const ok = await formDialog({
    title: `Fehler in der Hilfe zu ${ctx.code} melden`,
    okLabel: 'Melden',
    content: html`<p class="small muted">Die Admins bekommen eine Nachricht und prüfen den Eintrag.</p>
      <label class="field"><span>Was stimmt nicht?</span>
        <select name="issue">${ISSUES.map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label class="field"><span>Beschreibung</span>
        <textarea name="note" rows="4" maxlength="1000" required placeholder="z. B. B50 sitzt an Achse 2, nicht an der Vorderachse"></textarea></label>`,
    onSubmit: (fd) => api('/kb/hilfe-meldung', {
      method: 'POST', body: { ...ctx, issue: fd.get('issue'), note: fd.get('note') },
    }),
  });
  if (ok) toast('Danke – die Admins wurden benachrichtigt.', 'ok');
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest?.('[data-hilfe-melden]');
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    reportIssue(btn);
  }, true);
}

const IMPACT = {
  stark: html`<span class="badge badge-red">Funktion eingeschränkt</span>`,
  keine: html`<span class="badge badge-green">Nur Fehlerspeicher</span>`,
};

/** Abgehakte Prüfschritte eines Auftrags (bleiben im Browser, bis der Auftrag erledigt ist). */
export function loadChecks(orderId, code) {
  try {
    return new Set(JSON.parse(localStorage.getItem(`mm-hilfe-${orderId}-${code}`) || '[]'));
  } catch {
    return new Set();
  }
}

export function saveChecks(orderId, code, checks) {
  try {
    if (checks.size) localStorage.setItem(`mm-hilfe-${orderId}-${code}`, JSON.stringify([...checks]));
    else localStorage.removeItem(`mm-hilfe-${orderId}-${code}`);
  } catch { /* Speicher voll oder gesperrt – Haken gehen dann beim Neuladen verloren */ }
}

const FUSE_REASON = {
  ausgang: 'Sicherungsbelegung: dieser Ausgang',
  steuergeraet: 'Sicherungsbelegung: Versorgung des Steuergeräts',
  lsb: 'Sicherungsbelegung: Versorgung des LSB-Strangs',
  verbraucher: 'Sicherungsbelegung: Verbraucher',
  leitung: 'in der Leitung',
  blatt: 'auf dem Blatt des Stromkreises',
  anleitung: 'Betriebsanleitung: Versorgung des Steuergeräts',
};

/** „WINKELGEBER KANAL B VORDERACHSE“ → „Winkelgeber Kanal B Vorderachse“ (Kürzel bleiben groß). */
function niceLabel(text) {
  return String(text || '').split(' ').map((w) => (w.length <= 3 || /\d/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase())).join(' ');
}

/** Kennzeichen; mit BMK-Seite als Link, der die Seite der Original-BMK-Liste öffnet. */
function bmkLink(bmk, page, act) {
  return page
    ? html`<button type="button" class="link-btn mono" ${act}="page" data-id="${page.page_id}" title="${page.title} S. ${page.page_no} öffnen">${bmk}</button>`
    : html`<strong class="mono">${bmk}</strong>`;
}

function schematicBlock(tr, act) {
  if (!tr) return '';
  return html`<div class="hilfe-schaltplan">
    <h4>📐 Aus dem Schaltplan${tr.sheet_key ? html` <span class="small muted">Blatt ${tr.sheet_key}${tr.field ? html`, Feld ${tr.field}` : ''}</span>` : ''}</h4>
    <dl class="kv small">
      ${tr.signal || tr.label ? html`<dt>Signal am Pin</dt><dd>${tr.signal ? html`<span class="mono">${tr.signal}</span>` : ''}${tr.signal && tr.label ? ' – ' : ''}${niceLabel(tr.label)}</dd>` : ''}
      ${tr.parts.length ? html`<dt>${tr.parts.length > 1 ? 'Bauteile an der Leitung' : 'Bauteil an der Leitung'}</dt><dd><ul class="plain">${tr.parts.map((p) => html`<li>${bmkLink(p.bmk, p.bmk_page, act)}
        ${p.name || p.kind || ''}${p.area ? html` <span class="muted">· ${p.area}</span>` : ''}${p.via === 'leitung' ? html` <span class="muted">(am Leitungsende, vermutlich)</span>` : ''}</li>`)}</ul></dd>` : ''}
      ${tr.plugs.length ? html`<dt>Zwischenstecker</dt><dd>${tr.plugs.map((p, i) => html`${i ? ', ' : ''}<span class="mono">${p.plug}</span> Pin ${p.pin}${p.sheet_key && p.sheet_key !== tr.sheet_key ? html` <span class="muted">(Blatt ${p.sheet_key})</span>` : ''}`)}</dd>` : ''}
      ${tr.cables.length ? html`<dt>Kabel</dt><dd class="mono">${tr.cables.join(', ')}</dd>` : ''}
      ${tr.refs.length ? html`<dt>Weiter auf</dt><dd>${tr.refs.map((r, i) => html`${i ? ', ' : ''}Blatt ${r.split('.')[0]}, Feld ${r.split('.')[1]}`)}</dd>` : ''}
    </dl>
    ${tr.bus ? html`<p class="small muted">Busleitung (LSB/CAN) – sie führt zu mehreren Teilnehmern; das betroffene Bauteil steht oben beim LSB-Teilnehmer.</p>` : ''}
  </div>`;
}

const pinText = (p) => `${p.device} Stecker ${p.plug} Pin ${p.pin}`;

/** Knopf „Lage am Kran“ (Blatt Anlagenkennzeichnung). */
export function locationButton(l, act) {
  return l ? html`<button type="button" class="btn btn-sm" ${act}="page" data-id="${l.page_id}" title="Blatt ${l.sheet_key || ''}">📍 Lage: ${l.place}</button>` : '';
}

/** Bauteil aus dem Grove-Schaltplan: Kennzeichen, Bezeichnung, Anschluss, Knopf zum Blatt. */
export function grovePart(p, act) {
  return html`<li>${bmkLink(p.bmk, p.bmk_page, act)} ${p.name || p.kind || ''}${p.area ? html` <span class="muted">· ${p.area}</span>` : ''}
    ${p.pins?.length ? html`<div class="small muted">${p.pins.map((x, i) => html`${i ? ', ' : ''}${pinText(x)}`)}</div>` : ''}
    ${p.page ? html`<button type="button" class="btn btn-sm" ${act}="page" data-id="${p.page.page_id}">📐 Schaltplan${p.page.sheet_key ? ` Blatt ${p.page.sheet_key}` : ''}</button>` : ''}
    ${locationButton(p.location, act)}</li>`;
}

function caseItem(c) {
  return html`<li><strong>${c.date ? fmtYmd(c.date) : ''}</strong> · Fzg. ${c.vehicle_number || '–'} (${c.crane_model})${c.codes.length ? html` · <span class="mono">${c.codes.join(', ')}</span>` : ''}
    ${c.problem ? html`<div class="pre"><span class="muted">Problem:</span> ${c.problem}</div>` : ''}<div class="pre"><span class="muted">Lösung:</span> ${c.solution}</div></li>`;
}

/** Deutung eines Grove-CCS-Codes. */
function ccsBlock(d, act) {
  if (!d) return '';
  return html`<div class="hilfe-schaltplan">
    <h4>🧩 So ist der Code aufgebaut</h4>
    <dl class="kv small">
      <dt>Komponente</dt><dd class="mono">${d.component}</dd>
      <dt>Fehlerart</dt><dd><span class="mono">${d.kind}</span>${d.kind_text ? html` – ${d.kind_text} <span class="muted">(aus Einsatzberichten)</span>` : ''}</dd>
      <dt>Erkannt von</dt><dd><span class="mono">${d.unit}</span>${d.device ? html` – vermutlich Steuergerät <strong>${d.device}</strong>` : ''}
        ${d.device_page ? html` <button type="button" class="btn btn-sm" ${act}="page" data-id="${d.device_page.page_id}">📐 Blatt ${d.device_page.sheet_key || ''}</button>` : ''}
        ${locationButton(d.device_location, act)}</dd>
      <dt>Index</dt><dd class="mono">${d.index}</dd>
    </dl>
    ${d.manual?.harmless ? html`<p class="small">ℹ️ Dieser Code steht in der Betriebsanleitung: normal nach der Demontage von Stützträgern, keine Auswirkung auf den Fahrbetrieb.</p>` : ''}
  </div>
  ${d.parts.length ? html`<div class="hilfe-bauteil"><h4>🎯 ${d.cases.length ? 'Betroffenes Bauteil' : 'Vermutliches Bauteil'}</h4>
    <ul class="plain">${d.parts.map((p) => grovePart(p, act))}</ul>
    <p class="small muted">${d.parts[0].confirmed ? `Aus Einsatzberichten; im Schaltplan an ${d.device} angeschlossen.` : 'Aus Einsatzberichten.'}${d.other_parts.length ? ` Dort auch genannt: ${d.other_parts.map((p) => p.bmk).join(', ')}.` : ''}</p></div>` : ''}
  ${d.cases.length ? html`<div class="hilfe-erfahrung"><h4>🧾 Einsatzberichte zu diesem Code (${d.cases.length})</h4><ul class="plain small">${d.cases.map(caseItem)}</ul></div>` : ''}
  ${d.similar.length ? html`<details><summary class="small">Einsatzberichte zur gleichen Komponente ${d.component} (${d.similar.length})</summary><ul class="plain small">${d.similar.map(caseItem)}</ul></details>` : ''}
  ${d.device_parts.length ? html`<details><summary class="small">Bauteile an ${d.device} (${d.device_parts.length})</summary>
    <ul class="plain small">${d.device_parts.map((p) => html`<li><button type="button" class="link-btn mono" ${act}="page" data-id="${p.page_id}" title="Schaltplan Blatt ${p.sheet_key || ''}">${p.bmk}</button> ${p.name} <span class="muted">· Stecker ${p.plug} Pin ${p.pin}</span></li>`)}</ul></details>` : ''}`;
}

function classLabel(h) {
  if (h.fault_class === 'B') return 'Bedienmeldung (B)';
  if (h.fault_class === 'E') return `Fehler E${h.fault_level != null ? ` ${h.fault_level}` : ''}`;
  return null;
}

/**
 * Karte zu einem Fehlercode.
 * act: Attribut für Knöpfe („data-action“ in der Fahrzeugakte, „data-panel“ im Auftrag).
 * checks: Set der abgehakten Schritte (nur im Auftrag; ohne → Liste ohne Haken).
 */
export function errorHelpCard(e, { act = 'data-action', checks = null, disabled = false, report = {} } = {}) {
  const h = e.help;
  const mp = e.measuring_point;
  const lsb = e.lsb;
  const btn = (action, id, label) => html`<button type="button" class="btn btn-sm" ${act}="${action}" data-id="${id}">${label}</button>`;
  const cls = classLabel(h);
  const exp = e.experience;
  return html`<article class="card kb-error hilfe" data-code="${e.code}">
    <div class="rc-head"><span class="code">${e.code}</span><span class="muted small">${e.model}</span>
      ${IMPACT[h.impact] || ''}${cls ? html`<span class="badge">${cls}</span>` : ''}</div>
    <p><strong>${h.title}</strong></p>
    ${h.types.length ? html`<div class="chips-static">${h.types.map((t) => html`<span class="chip-static">${t.label}</span>`)}</div>` : ''}
    <dl class="kv small">
      ${h.reaction ? html`<dt>Auswirkung</dt><dd>${h.reaction}</dd>` : ''}
      ${h.spn != null ? html`<dt>SAE J1939</dt><dd>SPN ${h.spn} · FMI ${h.fmi}${h.fmi_text ? html` – ${h.fmi_text}` : ''}</dd>` : ''}
      ${mp ? html`<dt>${lsb ? 'Meldet (Busanschluss)' : e.trace ? 'Meldet' : 'Messpunkt'}</dt><dd>${lsb || e.trace ? 'Steuergerät' : 'Bauteil'} ${bmkLink(mp.component, mp.bmk_page, act)}, Stecker ${mp.connector}${mp.pin ? html`, Pin ${mp.pin}` : ''}${mp.sheet ? html` – ${mp.wagon}, Blatt ${mp.sheet}, Feld ${mp.field}` : ''}</dd>`
        : h.location ? html`<dt>Steuergerät / Ort</dt><dd class="mono">${h.location}</dd>` : ''}
      ${e.connector ? html`<dt>Stecker</dt><dd>${e.connector}</dd>` : ''}
      ${e.sheet ? html`<dt>${/^[OU]?-?\d/.test(e.sheet) ? 'Schaltplan-Blatt' : 'Quelle'}</dt><dd>${e.sheet}</dd>` : ''}
      ${e.lsb_address && !lsb ? html`<dt>LSB-Adresse</dt><dd>${e.lsb_address}</dd>` : ''}
      ${h.service_ref ? html`<dt>Servicenummer</dt><dd class="mono">${h.service_ref}</dd>` : ''}
      ${e.fuses?.length ? html`<dt>${e.fuses.length > 1 ? 'Sicherungen' : 'Sicherung'}</dt><dd><ul class="plain">${e.fuses.map((f) => html`<li>${bmkLink(f.bmk, f.bmk_page, act)}
        ${f.rating ? html` <strong>${f.rating}</strong>` : ''}${f.consumer ? html` – ${f.reason === 'anleitung' ? f.consumer : niceLabel(f.consumer)}` : f.name ? html` ${f.name}` : ''}
        <span class="small muted">(${FUSE_REASON[f.reason] || 'Schaltplan'})</span></li>`)}</ul></dd>` : ''}
    </dl>

    ${lsb ? html`<div class="hilfe-bauteil">
      <h4>🎯 Betroffener LSB-Teilnehmer: ${lsb.label}</h4>
      ${lsb.components.length ? html`<ul class="plain">${lsb.components.map((c) => html`<li>${bmkLink(c.bmk, c.bmk_page, act)} ${c.name}
        <span class="small muted">${[c.area, c.wagon === 'unterwagen' ? 'Unterwagen' : c.wagon === 'oberwagen' ? 'Oberwagen' : '', c.optional ? 'Sonderausstattung' : ''].filter(Boolean).join(' · ')}</span></li>`)}</ul>`
        : html`<p class="small">In der BMK-Liste von ${e.model} steht unter ${lsb.label} kein Bauteil (oft Sonderausstattung oder ein anderer Ausbaustand).</p>`}
      ${mp ? html`<p class="small muted">Stecker ${mp.component}.${mp.connector}${mp.pin ? html`:${mp.pin}` : ''} ist nur der Busanschluss am meldenden Steuergerät – das Schadteil ist der Teilnehmer oben oder die Busleitung dorthin.</p>` : ''}
      ${lsb.components.some((c) => c.page) ? html`<div class="rc-actions">${lsb.components.filter((c) => c.page).map((c) => btn('page', c.page.page_id, `📐 ${c.bmk} im Schaltplan${c.page.sheet_key ? ` (Blatt ${c.page.sheet_key})` : ''}`))}</div>` : ''}
    </div>` : ''}
    ${ccsBlock(e.ccs, act)}
    ${schematicBlock(e.trace, act)}
    ${e.shared?.length ? html`<div class="hilfe-gemeinsam small">${e.shared.map((x) => html`<p>🔗 <strong>${x.label}</strong> betrifft auch ${x.codes.join(', ')} – gemeinsame Ursache möglich, dort zuerst prüfen.</p>`)}</div>` : ''}

    ${exp?.causes?.length ? html`<div class="hilfe-erfahrung">
      <h4>🧰 Erfahrung der Werkstatt (${exp.total} ${exp.total === 1 ? 'Auftrag' : 'Aufträge'})</h4>
      <ul class="plain">${exp.causes.map((c) => html`<li><strong>${c.cause}</strong> – ${c.count}×${c.resolved ? html`, ${c.resolved}× danach behoben` : ''}
        ${c.parts.length ? html`<span class="small muted"> · Teil: ${c.parts.join(', ')}</span>` : ''}</li>`)}</ul>
    </div>` : ''}

    ${h.checklist.length ? html`<h4>Prüfschritte</h4>
      <ol class="hilfe-schritte">${h.checklist.map((c, i) => html`<li class="${c.source === 'hersteller' || c.source === 'schaltplan' ? 'hersteller' : ''}">
        ${checks ? html`<label><input type="checkbox" data-hilfe-check="${e.code}" value="${i}" ${checks.has(i) ? html`checked` : ''} ${disabled ? html`disabled` : ''}>
          <span>${c.text}</span></label>` : c.text}
        ${c.source === 'hersteller' ? html` <span class="tag">Hersteller</span>` : c.source === 'schaltplan' ? html` <span class="tag">Schaltplan</span>` : ''}</li>`)}</ol>
      <p class="small muted">⚠ ${h.safety}</p>`
    : html`<p class="small muted">Zu diesem Code gibt es keine Prüfschritte.</p>`}

    ${e.components?.length ? html`<div class="chips-static">${e.components.map((c) => html`<span class="chip-static" title="${c.area || ''}">${bmkLink(c.bmk, c.bmk_page, act)} ${c.name}</span>`)}</div>` : ''}
    ${e.diagram_page_id || e.manual_pages?.length || e.error_list_page ? html`<div class="rc-actions">
      ${e.error_list_page ? btn('page', e.error_list_page.page_id, `📄 ${e.error_list_page.original === false ? e.error_list_page.title : 'Originalliste'} S. ${e.error_list_page.page_no}`) : ''}
      ${e.diagram_page_id ? btn('page', e.diagram_page_id, `📐 Schaltplan${mp?.sheet_key || e.trace?.sheet_key || e.diagram_sheet ? ` Blatt ${mp?.sheet_key || e.trace?.sheet_key || e.diagram_sheet}` : ''}${e.diagram_by_word ? ' (Stichwort)' : ''}`) : ''}
      ${(e.manual_pages || []).map((p) => btn('page', p.id, `📖 ${p.title} S. ${p.page_no}`))}
    </div>` : ''}

    ${exp?.history?.length ? html`<details class="hilfe-historie"><summary>Historie mit diesem Code (${exp.history.length})</summary>
      <ul class="plain small">${exp.history.map((x) => html`<li><strong>${x.date ? fmtYmd(x.date) : 'ohne Datum'}</strong> · Fzg. ${x.vehicle_number} – ${x.description}
        ${x.parts ? html`<span class="muted"> · Teile: ${x.parts}</span>` : ''}</li>`)}</ul></details>` : ''}
    ${e.long_text ? html`<details><summary class="small">Herstellertext</summary><p class="pre small">${e.long_text}</p></details>` : ''}
    <div class="hilfe-melden"><button type="button" class="btn btn-sm btn-ghost" data-hilfe-melden="${JSON.stringify({ code: e.code, model: e.model, ...report })}">⚠ Fehler melden</button></div>
  </article>`;
}

/**
 * Felder beim Abschluss: je Code Ursache, getauschtes Teil, ob der Fehler danach weg war.
 * values: { [code]: { cause, part, resolved } } – bleibt beim Neuzeichnen erhalten.
 */
export function findingsForm(cards, values, materials = []) {
  const parts = [...new Set(materials.map((m) => m.name))];
  return html`<div class="hilfe-abschluss">
    <p class="small muted">Was war die Ursache? Die Angaben erscheinen beim nächsten Auftrag mit diesem Code als Erfahrung der Werkstatt (freiwillig).</p>
    ${cards.map((c) => {
      const v = values[c.code] || {};
      return html`<fieldset class="hilfe-fund" data-code="${c.code}">
        <legend><span class="mono">${c.code}</span> <span class="small muted">${c.help.title}</span></legend>
        <label class="field"><span>Ursache war</span>
          <input name="cause" maxlength="300" list="hilfe-ursachen-${c.code}" value="${v.cause || ''}" placeholder="z. B. Stecker korrodiert"></label>
        <datalist id="hilfe-ursachen-${c.code}">
          ${(c.experience?.causes || []).map((x) => html`<option value="${x.cause}"></option>`)}
          ${c.help.checklist.map((x) => html`<option value="${x.text}"></option>`)}
        </datalist>
        <label class="field"><span>Getauschtes Teil</span>
          <input name="part" maxlength="200" list="hilfe-teile" value="${v.part || ''}" placeholder="leer, wenn nichts getauscht"></label>
        <label class="field"><span>Fehler danach weg?</span>
          <select name="resolved">
            ${[['', '– bitte wählen –'], ['ja', 'Ja'], ['nein', 'Nein'], ['unbekannt', 'Weiß nicht']].map(([k, l]) => html`<option value="${k}" ${(v.resolved || '') === k ? html`selected` : ''}>${l}</option>`)}
          </select></label>
      </fieldset>`;
    })}
    <datalist id="hilfe-teile">${parts.map((p) => html`<option value="${p}"></option>`)}</datalist>
  </div>`;
}

/** Erfasste Angaben eines erledigten Auftrags. */
export function findingsView(findings) {
  const res = { ja: 'Fehler danach weg', nein: 'Fehler blieb', unbekannt: 'Ergebnis unbekannt' };
  return html`<ul class="plain hilfe-abschluss">${findings.map((f) => html`<li><strong class="mono">${f.code}</strong>
    ${f.cause ? html` – Ursache: ${f.cause}` : ''}${f.part ? html` · Teil: ${f.part}` : ''} · <span class="muted">${res[f.resolved]}</span></li>`)}</ul>`;
}

/** Abgehakte Schritte als Text für den Abschlussbericht. */
export function checkedStepsText(cards, checksFor) {
  const lines = [];
  for (const c of cards) {
    const checks = checksFor(c.code);
    const done = c.help.checklist.filter((_, i) => checks.has(i)).map((x) => `- ${x.text}`);
    if (done.length) lines.push(`Fehlercode ${c.code} – geprüft:`, ...done);
  }
  return lines.join('\n');
}
