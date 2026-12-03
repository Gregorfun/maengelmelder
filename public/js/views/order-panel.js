// Auftragsdetail als Seitenleiste (Desktop) bzw. Vollbild (Handy).
import { api } from '../api.js';
import { ORDER_STATUS, UNITS, labelOf } from '../constants.js';
import {
  analysisView, areaChips, fileThumbs, orderStatusBadge, readinessBadge, reportMeta, typeLabel,
} from '../components.js';
import { confirmDialog } from '../dialog.js';
import {
  errorHelpCard, findingsForm, findingsView, noCodeCard,
} from '../repair-help-view.js';
import { checksText, similarBlock, symptomBlock } from '../repair-tools.js';
import { openPageViewer } from './page-viewer.js';
import { $, fmtDateTime, fmtNum, fmtDuration, fmtYmd, html, setHtml, toast, todayYmd } from '../util.js';

let mechanicsCache = null;
async function mechanics() {
  if (!mechanicsCache) mechanicsCache = (await api('/users/mechanics')).mechanics;
  return mechanicsCache;
}

/**
 * Öffnet die Seitenleiste in `panel`. Gibt { close } zurück.
 * onChanged(): nach jeder Änderung (Board/Kennzahlen neu laden). onClose(): Benutzer schließt.
 */
export async function openOrderPanel(panel, backdrop, orderId, { user, config = {}, onChanged, onClose }) {
  let order = null;
  let draft = null; // ungespeicherter Abschlussbericht
  let busy = false;
  let ai = null; // { loading } | { data } | { error } – KI-Vorschlag bleibt beim Neuzeichnen erhalten
  let findingsDraft = {}; // Angaben zu den Fehlercodes beim Abschluss – bleiben beim Neuzeichnen erhalten

  panel.hidden = false;
  backdrop.hidden = false;
  document.body.style.overflow = 'hidden';
  setHtml(panel, html`<div class="panel-head"><h2>Auftrag</h2>
    <button class="icon-btn" data-panel="close" aria-label="Schließen">×</button></div>
    <div class="panel-body"><p class="loading">Wird geladen …</p></div>`);

  async function load() {
    const [{ order: o }, mech] = await Promise.all([api(`/orders/${orderId}`), mechanics()]);
    order = o;
    render(mech);
  }

  function render(mech) {
    const body = $('.panel-body', panel);
    const scroll = body ? body.scrollTop : 0;
    const textarea = $('textarea[name=final_report]', panel);
    if (textarea) draft = textarea.value;
    findingsDraft = readFindings();
    const done = order.status === 'erledigt';
    const reportText = draft ?? order.final_report;
    const checksFor = (code) => (order.checks || []).filter((c) => c.code === code);

    setHtml(panel, html`
      <div class="panel-head">
        <h2>${order.number} ${orderStatusBadge(order.status)}</h2>
        <a class="btn btn-sm" href="#/fahrzeug/${order.vehicle.id}/uebersicht" data-panel="file" title="Fahrzeugakte: Historie, Schaltplan, Fehlercodes, Handbücher">📁 Fahrzeugakte</a>
        ${order.can_dispo && !done ? html`<a class="btn btn-sm" href="#/dispo/neu/${order.vehicle.id}" title="${order.dispo ? 'Neuen Stand als weiteren Mängelbericht an die Dispo übergeben' : 'Mängelbericht mit allen offenen Meldungen des Fahrzeugs an die Dispo übergeben'}">📝 ${order.dispo ? 'Dispo-Update' : 'An Dispo'}</a>` : ''}
        <a class="btn btn-sm" href="/druck/auftrag/${order.id}" target="_blank" rel="noopener">🖨️ Drucken</a>
        <button class="icon-btn" data-panel="close" aria-label="Schließen">×</button>
      </div>
      <div class="panel-body">
        <section class="card">
          <dl class="kv">
            <dt>Fahrzeug</dt><dd><strong>${order.vehicle.number}</strong> · ${order.vehicle.name}
              <span class="muted">(${typeLabel(order.vehicle.type)}${order.vehicle.plate ? html`, ${order.vehicle.plate}` : ''})</span></dd>
            ${order.vehicle.vin || order.vehicle.year_built ? html`<dt>FIN / Baujahr</dt><dd>${order.vehicle.vin || '–'} / ${order.vehicle.year_built ?? '–'}</dd>` : ''}
            ${order.vehicle.location ? html`<dt>Standort</dt><dd>${order.vehicle.location}</dd>` : ''}
            <dt>Dringlichkeit</dt><dd>${order.readiness ? readinessBadge(order.readiness) : '–'}</dd>
            <dt>Angelegt</dt><dd>${fmtDateTime(order.created_at)} von ${order.created_by}</dd>
            ${order.dispo ? html`<dt>Dispo</dt><dd><a class="badge badge-green" href="#/dispo/${order.dispo.id}">✓ ${order.dispo.status === 'terminiert' ? 'Termin bestätigt' : 'Bericht gesendet'}</a>
              <span class="muted small">Bericht #${order.dispo.id} vom ${fmtDateTime(order.dispo.created_at)}</span></dd>` : ''}
            ${done ? html`<dt>Abgeschlossen</dt><dd>${fmtDateTime(order.completed_at)} von ${order.completed_by}</dd>` : ''}
          </dl>
        </section>

        <section>
          <h3>Status</h3>
          ${done ? html`<div class="done-box">✅ Auftrag erledigt. Alle verknüpften Meldungen sind behoben.</div>` : html`
            <div class="status-seg" role="group" aria-label="Status setzen">
              ${ORDER_STATUS.filter((s) => s.key !== 'erledigt').map((s) => html`<button type="button"
                class="btn ${order.status === s.key ? 'on' : ''}" aria-pressed="${order.status === s.key}"
                data-panel="status" data-status="${s.key}">${s.label}</button>`)}
            </div>`}
          ${order.can_assign ? html`<label class="field"><span>Mechaniker <small>(ordnet der Werkstattmeister zu)</small></span>
            <select data-panel="mechanic" ${done ? html`disabled` : ''}>
              <option value="">– nicht zugewiesen –</option>
              ${mech.map((m) => html`<option value="${m.id}" ${order.mechanic?.id === m.id ? html`selected` : ''}>${m.display_name}${m.role === 'mechaniker' ? '' : ' (Werkstatt)'}</option>`)}
              ${order.mechanic && !mech.some((m) => m.id === order.mechanic.id)
                ? html`<option value="${order.mechanic.id}" selected>${order.mechanic.name} (inaktiv)</option>` : ''}
            </select>
          </label>` : html`<dl class="kv"><dt>Mechaniker</dt><dd>${order.mechanic?.name || '– nicht zugewiesen –'}</dd></dl>`}
          ${order.can_plan ? html`<label class="field"><span>Voraussichtlicher Reparaturtermin <small>(sehen die Fahrer, steht im Kalender)</small></span>
            <input type="date" data-panel="planned" min="2020-01-01" max="2099-12-31" value="${order.planned_date || ''}" ${done ? html`disabled` : ''}>
          </label>
          <div class="inline-form">
            <label class="field"><span>Geschätzte Dauer in Tagen</span><input data-panel="duration" name="duration_days" inputmode="decimal" maxlength="6" placeholder="z. B. 1 oder 0,5"
              value="${order.duration_days != null ? String(order.duration_days).replace('.', ',') : ''}" ${done ? html`disabled` : ''}></label>
            <label class="field"><span>bei Bedarf Stunden</span><input data-panel="duration" name="duration_hours" inputmode="decimal" maxlength="6" placeholder="z. B. 3"
              value="${order.duration_hours != null ? String(order.duration_hours).replace('.', ',') : ''}" ${done ? html`disabled` : ''}></label>
          </div>` : html`<dl class="kv"><dt>Termin</dt><dd>${order.planned_date ? fmtYmd(order.planned_date) : '–'}</dd>
            <dt>Geschätzte Dauer</dt><dd>${fmtDuration(order.duration_days, order.duration_hours) || '–'}</dd></dl>`}
        </section>

        <section>
          <h3>Meldungen (${order.reports.length})</h3>
          <div class="stack">${order.reports.map((r) => html`
            <article class="card report-card r-${r.readiness}">
              <div class="rc-head"><span class="nr">${r.number}</span>${readinessBadge(r.readiness, { short: true })}
                ${r.status === 'behoben' ? html`<span class="badge badge-green">Behoben</span>` : ''}</div>
              ${areaChips(r.areas)}
              <p class="rc-desc">${r.description}</p>
              ${reportMeta(r)}
              ${fileThumbs(r.files)}
            </article>`)}</div>
        </section>
        ${order.analyses?.length ? html`<section class="ai-box">
          <h3>Fehleranalyse</h3>
          ${order.analyses.map((a) => analysisView(a, { reportNumber: order.reports.find((r) => r.id === a.report_id)?.number }))}
        </section>` : ''}
        ${order.error_help?.length ? html`<section class="ai-box">
          <h3>🔧 Fehlercode-Hilfe</h3>
          <p class="small muted">Aus den Herstellerdaten, allgemeinen Prüfabläufen und der Erfahrung der Werkstatt. Ergebnisse der Prüfschritte werden im Auftrag gespeichert.</p>
          <div class="stack">${order.error_help.map((c) => errorHelpCard(c, { act: 'data-panel', checks: checksFor(c.code), orderId: order.id, disabled: done, report: { order_id: order.id } }))}</div>
        </section>` : ''}
        ${order.symptom ? html`<section class="ai-box">
          <h3>🔎 Hilfe nach Symptom</h3>
          <p class="small muted">Vorschläge aus den Wörtern der Meldung – bitte prüfen, ob sie passen.</p>
          ${order.error_help?.length ? html`<details><summary>Vorschläge anzeigen (${order.symptom.signals.length + order.symptom.components.length})</summary>${symptomBlock(order.symptom, { act: 'data-panel', checksFor, orderId: order.id, disabled: done })}</details>`
            : symptomBlock(order.symptom, { act: 'data-panel', checksFor, orderId: order.id, disabled: done })}
        </section>` : ''}
        ${order.similar ? html`<section class="ai-box"><h3>🧾 Ähnliche Reparaturen</h3>${similarBlock(order.similar)}</section>` : ''}
        ${!done && order.checks?.length ? html`<div class="row"><button class="btn btn-sm" data-panel="hilfe-bericht">Prüfergebnisse in den Abschlussbericht übernehmen</button></div>` : ''}
        ${config.ai_enabled && order.reports.length ? aiSection() : ''}

        <section>
          <h3>Arbeitszeiten <span class="muted small">Summe: ${fmtNum(order.total_hours)} h</span></h3>
          ${order.time_entries.length ? html`<div class="table-wrap"><table class="data responsive">
            <thead><tr><th>Datum</th><th>Mechaniker</th><th class="right">Std.</th><th>Tätigkeit</th>${done ? '' : html`<th></th>`}</tr></thead>
            <tbody>${order.time_entries.map((t) => html`<tr>
              <td data-label="Datum" class="nowrap">${fmtYmd(t.work_date)}</td>
              <td data-label="Mechaniker">${t.mechanic_name}</td>
              <td data-label="Stunden" class="right">${fmtNum(t.hours)}</td>
              <td data-label="Tätigkeit">${t.activity}</td>
              ${done ? '' : html`<td><button class="btn btn-sm btn-ghost" data-panel="del-time" data-id="${t.id}" aria-label="Zeiteintrag löschen">🗑️</button></td>`}
            </tr>`)}</tbody></table></div>` : html`<p class="muted small">Noch keine Zeiten gebucht.</p>`}
          ${done ? '' : html`<form class="inline-form" data-form="time">
            ${order.can_plan ? html`<label class="field"><span>Mechaniker</span><select name="mechanic_id" required>
              ${mech.map((m) => html`<option value="${m.id}" ${(order.mechanic?.id ?? user.id) === m.id ? html`selected` : ''}>${m.display_name}</option>`)}
            </select></label>` : ''}
            <label class="field"><span>Datum</span><input type="date" name="work_date" value="${todayYmd()}" required></label>
            <label class="field"><span>Stunden</span><input type="number" name="hours" min="0.05" max="24" step="any" inputmode="decimal" required></label>
            <label class="field wide"><span>Tätigkeit</span><input name="activity" maxlength="500" required placeholder="z. B. Hydraulikschlauch getauscht"></label>
            <button class="btn btn-primary" type="submit">Zeit buchen</button>
          </form>`}
        </section>

        <section>
          <h3>Material / Teile</h3>
          ${order.materials.length ? html`<div class="table-wrap"><table class="data responsive">
            <thead><tr><th>Artikel-Nr.</th><th>Bezeichnung</th><th class="right">Menge</th><th>Einheit</th>${done ? '' : html`<th></th>`}</tr></thead>
            <tbody>${order.materials.map((m) => html`<tr>
              <td data-label="Artikel-Nr." class="mono">${m.article_no || '–'}</td>
              <td data-label="Bezeichnung">${m.name}</td>
              <td data-label="Menge" class="right">${fmtNum(m.quantity)}</td>
              <td data-label="Einheit">${m.unit}</td>
              ${done ? '' : html`<td><button class="btn btn-sm btn-ghost" data-panel="del-material" data-id="${m.id}" aria-label="Material löschen">🗑️</button></td>`}
            </tr>`)}</tbody></table></div>` : html`<p class="muted small">Noch kein Material gebucht.</p>`}
          ${done ? '' : html`<form class="inline-form" data-form="material">
            <label class="field"><span>Artikel-Nr.</span><input name="article_no" maxlength="60"></label>
            <label class="field wide"><span>Bezeichnung</span><input name="name" maxlength="200" required></label>
            <label class="field"><span>Menge</span><input type="number" name="quantity" min="0.001" step="any" inputmode="decimal" value="1" required></label>
            <label class="field"><span>Einheit</span><input name="unit" list="units" value="Stk" maxlength="20" required></label>
            <datalist id="units">${UNITS.map((u) => html`<option value="${u}"></option>`)}</datalist>
            <button class="btn btn-primary" type="submit">Material buchen</button>
          </form>`}
        </section>

        <section>
          <h3>Abschlussbericht</h3>
          ${done ? html`<div class="card pre">${order.final_report}</div>
            ${order.findings?.length ? findingsView(order.findings) : ''}` : html`
            <label class="field"><span class="sr-only">Abschlussbericht</span>
              <textarea name="final_report" rows="5" maxlength="10000" placeholder="Was wurde gemacht? Ergebnis, Prüfungen, Hinweise …">${reportText}</textarea></label>
            ${findingsForm(order.error_help?.length ? order.error_help : [noCodeCard()], findingsDraft, order.materials)}
            <div class="row">
              <button class="btn" data-panel="save-report" title="Speichert nur den Text des Abschlussberichts. Status, Mechaniker und Termin werden oben sofort beim Ändern gespeichert.">Bericht zwischenspeichern</button>
              <button class="btn btn-primary" data-panel="complete">✅ Auftrag abschließen</button>
            </div>`}
        </section>

        <section>
          <h3>Verlauf</h3>
          <ul class="events">${order.events.map((ev) => html`<li><span class="muted">${fmtDateTime(ev.created_at)}</span> · ${ev.text}${ev.user_name ? html` <span class="muted">(${ev.user_name})</span>` : ''}</li>`)}</ul>
        </section>
      </div>`);
    const newBody = $('.panel-body', panel);
    if (newBody) newBody.scrollTop = scroll;
  }

  async function run(fn, okMsg) {
    if (busy) return;
    busy = true;
    try {
      const res = await fn();
      // Änderungen liefern den Auftrag ohne Reparaturhilfe und Rechte – die bleiben erhalten
      if (res?.order?.reports) order = { ...order, ...res.order };
      else await load().catch(() => {});
      render(await mechanics());
      if (okMsg) toast(okMsg, 'ok');
      onChanged?.();
      return true;
    } catch (e) {
      toast(e.message, 'error', 5000);
      return false;
    } finally {
      busy = false;
    }
  }

  const patch = (body) => api(`/orders/${orderId}`, { method: 'PATCH', body });

  /** Angaben aus den Feldern „Ursache war …“ (nur ausgefüllte). */
  function readFindings() {
    const out = {};
    for (const fs of panel.querySelectorAll('.hilfe-fund')) {
      const get = (n) => fs.querySelector(`[name=${n}]`)?.value.trim() || '';
      out[fs.dataset.code] = { cause: get('cause'), part: get('part'), resolved: get('resolved') };
    }
    return Object.keys(out).length ? out : findingsDraft;
  }

  function close() {
    panel.hidden = true;
    backdrop.hidden = true;
    document.body.style.overflow = '';
    panel.removeEventListener('click', onClick);
    panel.removeEventListener('change', onChange);
    panel.removeEventListener('submit', onSubmit);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('mm-checks', onChecks);
    document.removeEventListener('mm-cause', onCause);
    backdrop.removeEventListener('click', onCloseClick);
    setHtml(panel, '');
  }

  function aiSection() {
    const d = ai?.data;
    const prob = { hoch: 'badge-red', mittel: 'badge-orange', gering: 'badge' };
    return html`<section class="ai-box">
      <h3>KI-Reparaturvorschlag</h3>
      ${!ai ? html`<p class="small muted">Mögliche Ursachen, Prüfschritte und Teile – aus Mängeln, Historie und Fehlercodes. Namen werden nicht übertragen.</p>
        <button class="btn" data-panel="ai">💡 Vorschlag anfordern</button>` : ''}
      ${ai?.loading ? html`<p class="loading">Die KI wertet den Fall aus … (bis zu einer Minute)</p>` : ''}
      ${ai?.error ? html`<p class="form-error">${ai.error}</p><button class="btn btn-sm" data-panel="ai">Erneut versuchen</button>` : ''}
      ${d ? html`<div class="ai-result">
        <p class="ai-flag">⚠ Vorschlag der KI – vor der Reparatur fachlich prüfen.</p>
        <p><strong>${d.zusammenfassung}</strong></p>
        ${d.wiederholung ? html`<p class="notice">🔁 ${d.wiederholung}</p>` : ''}
        ${d.ursachen?.length ? html`<h4>Mögliche Ursachen</h4><ul>${d.ursachen.map((u) => html`<li><span class="badge ${prob[u.wahrscheinlichkeit] || 'badge'}">${u.wahrscheinlichkeit}</span>
          <strong>${u.ursache}</strong><div class="small">${u.begruendung}</div></li>`)}</ul>` : ''}
        ${d.pruefschritte?.length ? html`<h4>Prüfschritte</h4><ol>${d.pruefschritte.map((x) => html`<li>${x}</li>`)}</ol>` : ''}
        ${d.teile?.length ? html`<h4>Wahrscheinliche Teile</h4><ul>${d.teile.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
        ${d.sicherheit?.length ? html`<h4>Sicherheit</h4><ul>${d.sicherheit.map((x) => html`<li>${x}</li>`)}</ul>` : ''}
        <p class="small muted">Grundlage: ${ai.basis.history_count} Einträge Historie${ai.basis.codes.length ? `, Fehlercodes ${ai.basis.codes.join(', ')}` : ''} · Modell ${d.model}. Wird nicht gespeichert.</p>
        <button class="btn btn-sm" data-panel="ai">Neu anfordern</button>
      </div>` : ''}
    </section>`;
  }

  async function requestSuggestion() {
    ai = { loading: true };
    render(await mechanics());
    try {
      const res = await api(`/orders/${orderId}/suggestion`, { method: 'POST' });
      ai = { data: res.suggestion, basis: res.basis };
    } catch (e) {
      ai = { error: e.message };
    }
    if (!panel.hidden) render(await mechanics());
  }

  function onCloseClick() {
    onClose?.();
  }

  async function onClick(e) {
    const el = e.target.closest('[data-panel]');
    if (!el || el.tagName === 'SELECT') return;
    const a = el.dataset.panel;
    if (a === 'close') onClose?.();
    else if (a === 'ai') requestSuggestion();
    else if (a === 'page') openPageViewer(Number(el.dataset.id), el.dataset.marks);
    else if (a === 'hilfe-bericht') {
      const textValue = checksText(order.checks || []);
      const ta = $('textarea[name=final_report]', panel);
      ta.value = ta.value.trim() ? `${ta.value.trim()}

${textValue}` : textValue;
      draft = ta.value;
      ta.focus();
      toast('In den Abschlussbericht übernommen – bitte noch ergänzen und speichern.', 'ok');
    }
    else if (a === 'status') {
      await run(() => patch({ status: el.dataset.status }), `Status: ${labelOf(ORDER_STATUS, el.dataset.status)}`);
    } else if (a === 'del-time') {
      if (await confirmDialog('Diesen Zeiteintrag löschen?', { okLabel: 'Löschen', danger: true })) {
        await run(() => api(`/orders/${orderId}/time/${el.dataset.id}`, { method: 'DELETE' }), 'Zeiteintrag gelöscht.');
      }
    } else if (a === 'del-material') {
      if (await confirmDialog('Diesen Materialeintrag löschen?', { okLabel: 'Löschen', danger: true })) {
        await run(() => api(`/orders/${orderId}/material/${el.dataset.id}`, { method: 'DELETE' }), 'Material gelöscht.');
      }
    } else if (a === 'save-report') {
      const value = $('textarea[name=final_report]', panel).value;
      if (await run(() => patch({ final_report: value }), 'Bericht zwischengespeichert.')) draft = null;
    } else if (a === 'complete') {
      const value = $('textarea[name=final_report]', panel).value.trim();
      if (value.length < 3) {
        toast('Bitte zuerst den Abschlussbericht schreiben.', 'error');
        $('textarea[name=final_report]', panel).focus();
        return;
      }
      const ok = await confirmDialog(
        `Auftrag ${order.number} abschließen? Alle ${order.reports.length} verknüpften Meldung(en) werden als „Behoben“ markiert. Danach sind keine Änderungen mehr möglich.`,
        { title: 'Auftrag abschließen', okLabel: 'Abschließen' },
      );
      if (ok) {
        const findings = Object.entries(readFindings()).map(([code, f]) => ({ code, ...f }))
          .filter((f) => f.cause || f.part || f.resolved);
        const body = { final_report: value };
        if (findings.length) body.findings = findings;
        // Antwort ohne Reparaturhilfe → run() lädt den Auftrag neu (mit erfassten Angaben)
        if (await run(() => api(`/orders/${orderId}/complete`, { method: 'POST', body }).then(() => null), 'Auftrag abgeschlossen.')) {
          draft = null;
          findingsDraft = {};
        }
      }
    }
  }

  async function onChange(e) {
    if (e.target.matches('[data-panel=planned]')) {
      const v = e.target.value;
      await run(() => patch({ planned_date: v || null }), v ? 'Termin gespeichert.' : 'Termin entfernt.');
      return;
    }
    if (e.target.matches('[data-panel=duration]')) {
      const s = e.target.value.trim().replace(',', '.');
      if (s && !(Number(s) > 0)) {
        toast('Bitte die Dauer als Zahl angeben, z. B. 1 oder 0,5.', 'error');
        return;
      }
      await run(() => patch({ [e.target.name]: s ? Number(s) : null }), s ? 'Geschätzte Dauer gespeichert.' : 'Geschätzte Dauer entfernt.');
      return;
    }
    if (e.target.matches('[data-panel=mechanic]')) {
      const v = e.target.value;
      await run(() => patch({ mechanic_id: v ? Number(v) : null }), v ? 'Mechaniker zugewiesen.' : 'Zuweisung entfernt.');
    }
  }

  async function onSubmit(e) {
    e.preventDefault();
    const form = e.target;
    if (!form.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form));
    if (form.dataset.form === 'time') {
      await run(() => api(`/orders/${orderId}/time`, { method: 'POST', body: data }), 'Zeit gebucht.');
    } else if (form.dataset.form === 'material') {
      await run(() => api(`/orders/${orderId}/material`, { method: 'POST', body: data }), 'Material gebucht.');
    }
  }

  /** Ergebnis eines Prüfschritts gespeichert → neu zeichnen. */
  async function onChecks(e) {
    if (Number(e.detail.orderId) !== Number(orderId) || !order) return;
    order.checks = e.detail.checks;
    // aufgeklappte Vorschläge bleiben offen
    const open = [...panel.querySelectorAll('details')].map((d) => d.open);
    render(await mechanics());
    [...panel.querySelectorAll('details')].forEach((d, i) => { if (open[i] !== undefined) d.open = open[i]; });
  }

  /** „Das war die Ursache“ → in das Feld beim Abschluss übernehmen. */
  function onCause(e) {
    const { code, cause } = e.detail;
    const fs = [...panel.querySelectorAll('.hilfe-fund')].find((f) => f.dataset.code === code) || panel.querySelector('.hilfe-fund');
    if (!fs) return;
    const input = fs.querySelector('[name=cause]');
    input.value = cause.slice(0, 300);
    findingsDraft = readFindings();
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input.focus();
    toast('Als Ursache übernommen – bitte kurz ergänzen, was gefunden wurde.', 'ok');
  }

  function onKey(e) {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose?.();
  }

  panel.addEventListener('click', onClick);
  panel.addEventListener('change', onChange);
  panel.addEventListener('submit', onSubmit);
  document.addEventListener('keydown', onKey);
  document.addEventListener('mm-checks', onChecks);
  document.addEventListener('mm-cause', onCause);
  backdrop.addEventListener('click', onCloseClick);

  try {
    await load();
    $('.panel-head .icon-btn', panel)?.focus();
  } catch (e) {
    setHtml($('.panel-body', panel), html`<div class="empty"><p>${e.message}</p></div>`);
  }

  return { close, reload: () => load().catch(() => {}) };
}
