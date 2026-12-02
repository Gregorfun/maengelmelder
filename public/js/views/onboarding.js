// Neue Fahrzeuge einlesen: Liste der Jobs (#/einlesen) und Checkliste je Fahrzeug (#/einlesen/<id>).
// Wer ein Fahrzeug anlegt, reicht hier die Unterlagen nach; die App bereitet sie auf wie bei den vorhandenen Fahrzeugen.
import { api, upload } from '../api.js';
import { ONBOARDING_DONE, ONBOARDING_MAX_MB, ONBOARDING_STATUS, labelOf } from '../constants.js';
import { promptDialog } from '../dialog.js';
import { editVehicleDialog } from '../vehicle-dialog.js';
import { $, fmtAgo, fmtDateTime, fmtNum, fmtSize, html, setHtml, toast } from '../util.js';

export const instanceKey = (route) => route.parts.slice(0, 2).join('/');

const statusBadge = (key) => {
  const s = ONBOARDING_STATUS.find((x) => x.key === key) || { label: key, color: 'gray' };
  return html`<span class="badge badge-${s.color}">${s.label}</span>`;
};

function progressBar(p) {
  return html`<div class="ob-progress" title="${p.done} von ${p.total} Pflicht-Unterlagen">
    <progress class="ob-bar" max="${p.total || 1}" value="${p.total ? p.done : 1}"></progress><span class="small">${p.done} / ${p.total}</span></div>`;
}

/** Ergebnis der Aufbereitung in einer Zeile. */
function resultLine(d) {
  const r = d.result;
  if (!r) return '';
  if (r.progress) {
    const p = r.progress;
    return html`<p class="small ob-running">⏳ ${p.phase}${p.total ? html` – Seite ${p.done} von ${p.total}` : ' …'}</p>`;
  }
  if (r.stored_in === 'akte') return html`<p class="small">In der Fahrzeugakte unter „Dokumente“ abgelegt.</p>`;
  const parts = [];
  if (r.pages) parts.push(`${fmtNum(r.pages)} Seiten`);
  if (r.scanned) parts.push('eingescannt – Text per Texterkennung');
  if (r.sheets) parts.push(`${fmtNum(r.sheets)} Schaltplan-Blätter`);
  if (r.pins) parts.push(`${fmtNum(r.pins)} Steckerpins`);
  if (r.fuses) parts.push(`${fmtNum(r.fuses)} Sicherungen`);
  if (r.components !== undefined) parts.push(`${fmtNum(r.components)} Bauteile`);
  if (r.codes !== undefined) parts.push(`${fmtNum(r.codes)} Fehlercodes${r.specific ? ' neu' : ''}`);
  if (r.specific) parts.push(`eigene Fassung für dieses Fahrzeug`);
  return html`<p class="small">✓ ${parts.join(' · ')}</p>`;
}

/* ------------------------------------------------------------------ Liste */

async function mountList(root, ctx) {
  setHtml(root, html`<section class="page wide">
    <div class="page-head"><h1>Neue Fahrzeuge</h1>
      <button class="btn btn-primary" data-action="new">+ Neues Fahrzeug</button></div>
    <p class="muted small">Jedes neu angelegte Fahrzeug bekommt eine Checkliste der Unterlagen (Schaltplan, BMK-Listen, Fehlercodeliste,
      Anleitungen, Fahrzeugschein …). Die App liest sie ein wie bei den vorhandenen Fahrzeugen – danach funktionieren Fahrzeugakte,
      Schaltplan und Fehlercode-Hilfe auch für das neue Fahrzeug. Fehlt etwas, erinnert die App jeden Morgen.</p>
    <div id="ob-list"><p class="loading">Wird geladen …</p></div>
  </section>`);
  const list = $('#ob-list', root);

  async function load() {
    const { jobs } = await api('/einlesen');
    const open = jobs.filter((j) => !j.completed_at);
    const done = jobs.filter((j) => j.completed_at);
    const card = (j) => html`<a class="card ob-job" href="#/einlesen/${j.vehicle.id}">
      <div class="ob-job-head"><span class="veh-no">${j.vehicle.number}</span>
        <div class="grow"><strong>${j.vehicle.name}</strong>
          <div class="muted small">${j.vehicle.type_label} · Modell ${j.model}${j.created_by ? ` · angelegt von ${j.created_by}` : ''} · ${fmtAgo(j.created_at)}</div></div>
        ${j.busy ? html`<span class="badge badge-blue">wird aufbereitet</span>` : ''}
        ${progressBar(j.progress)}</div>
      ${j.open.length ? html`<p class="small ob-missing">Fehlt noch: ${j.open.join(', ')}</p>` : ''}</a>`;
    setHtml(list, html`
      ${open.length ? open.map(card) : html`<div class="card empty"><p>Keine offenen Fahrzeuge – alle Unterlagen sind eingelesen.</p></div>`}
      ${done.length ? html`<details class="ob-done"><summary>Fertig eingelesen (${done.length})</summary>${done.map(card)}</details>` : ''}`);
  }

  root.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-action=new]')) return;
    const r = await editVehicleDialog(null);
    if (r?.vehicle) {
      toast(`Fahrzeug ${r.vehicle.number} angelegt – jetzt die Unterlagen einlesen.`, 'ok', 5000);
      location.hash = `#/einlesen/${r.vehicle.id}`;
    }
  });
  await load();
  return {};
}

/* ------------------------------------------------------------------ Checkliste */

async function mountJob(root, vehicleId, ctx) {
  let job = null;
  let timer = null;
  const uploading = new Map(); // kind → Anteil 0..1

  setHtml(root, html`<section class="page">
    <p><a href="#/einlesen">← Neue Fahrzeuge</a></p>
    <div id="ob-job"><p class="loading">Wird geladen …</p></div>
  </section>`);
  const host = $('#ob-job', root);

  function docCard(d) {
    const busy = d.status === 'wartet' || d.status === 'laeuft';
    const up = uploading.get(d.kind);
    const accept = d.images ? '.pdf,application/pdf,image/jpeg,image/png' : '.pdf,application/pdf';
    const fileBtn = (label, variant, primary) => html`<label class="btn btn-sm ${primary ? 'btn-primary' : ''} ob-file">${label}
      <input type="file" accept="${accept}" data-upload="${d.kind}" data-variant="${variant}" hidden></label>`;
    let actions = '';
    if (up !== undefined) {
      actions = html`<progress class="upload-progress" max="1" value="${up}"></progress><span class="small">Wird hochgeladen … ${Math.round(up * 100)} %</span>`;
    } else if (busy) {
      actions = '';
    } else if (d.status === 'offen' || d.status === 'fehler') {
      const adopt = d.own_version || d.available;
      actions = html`
        ${adopt ? html`<button class="btn btn-sm btn-primary" data-act="adopt" data-kind="${d.kind}"
            title="Die vorhandene Unterlage des Modells gilt auch für dieses Fahrzeug">✓ Passt zur Seriennummer – übernehmen</button>
          ${fileBtn('Eigene Fassung hochladen', 'fahrzeug', false)}`
        : fileBtn(d.images ? 'PDF oder Foto hochladen' : 'PDF hochladen', 'modell', true)}
        ${d.status === 'fehler' && d.file_name ? html`<button class="btn btn-sm" data-act="retry" data-kind="${d.kind}">Erneut versuchen</button>` : ''}
        <button class="btn btn-sm btn-ghost" data-act="skip" data-kind="${d.kind}">Gibt es nicht …</button>`;
    } else if (d.status === 'fertig') {
      actions = html`${fileBtn('Neue Fassung hochladen', d.document && d.document !== d.kind ? 'fahrzeug' : 'modell', false)}`;
    } else {
      actions = html`<button class="btn btn-sm btn-ghost" data-act="reopen" data-kind="${d.kind}">Rückgängig</button>`;
    }
    const avail = (d.status === 'offen' || d.status === 'fehler') && (d.own_version || d.available);
    return html`<li class="card ob-doc ob-${d.status}" data-kind="${d.kind}">
      <div class="ob-doc-head"><strong>${d.label}</strong>${d.required ? '' : html` <span class="muted small">(optional)</span>`}
        <span class="grow"></span>${statusBadge(d.status)}</div>
      ${d.hint ? html`<p class="muted small">${d.hint}</p>` : ''}
      ${avail ? html`<p class="small ob-avail">Vom Modell ${job.model} vorhanden: „${(d.own_version || d.available).title || d.label}“
        (${fmtNum((d.own_version || d.available).pages)} Seiten). Passt sie zur Seriennummer dieses Fahrzeugs, einfach übernehmen.</p>` : ''}
      ${d.file_name && d.status !== 'offen' ? html`<p class="small muted">📄 ${d.file_name}${d.size ? ` (${fmtSize(d.size)})` : ''}${d.updated_by ? ` · ${d.updated_by}` : ''}${d.updated_at ? ` · ${fmtDateTime(d.updated_at)}` : ''}</p>` : ''}
      ${d.status === 'entfaellt' ? html`<p class="small">Begründung: ${d.note}${d.updated_by ? html` <span class="muted">(${d.updated_by})</span>` : ''}</p>` : ''}
      ${d.status === 'uebernommen' ? html`<p class="small">Übernommen: ${d.document}${d.updated_by ? html` <span class="muted">(${d.updated_by})</span>` : ''}</p>` : ''}
      ${d.status === 'wartet' ? html`<p class="small ob-running">⏳ In der Warteschlange – die Aufbereitung startet gleich.</p>` : ''}
      ${resultLine(d)}
      ${d.error ? html`<p class="form-error small">${d.error}</p>` : ''}
      <div class="row ob-actions">${actions}</div>
    </li>`;
  }

  function render() {
    const j = job;
    const required = j.docs.filter((d) => d.required);
    const optional = j.docs.filter((d) => !d.required);
    setHtml(host, html`
      <div class="card ob-head">
        <div class="ob-job-head"><span class="veh-no">${j.vehicle.number}</span>
          <div class="grow"><h1 class="ob-title">${j.vehicle.name}</h1>
            <div class="muted small">${j.vehicle.type_label}${j.created_by ? ` · angelegt von ${j.created_by}` : ''} · ${fmtDateTime(j.created_at)}
              · <a href="#/fahrzeug/${j.vehicle.id}">Fahrzeugakte</a></div></div>
          ${progressBar(j.progress)}</div>
        ${j.completed_at ? html`<p class="ob-complete">✓ Alle Pflicht-Unterlagen sind da (${fmtDateTime(j.completed_at)}). Fahrzeugakte, Schaltplan und
            Fehlercode-Hilfe nutzen sie.</p>`
          : html`<p class="small">Bitte jede Pflicht-Unterlage hochladen – oder, wenn es sie für dieses Fahrzeug nicht gibt, kurz begründen.
            Große PDFs (bis ${ONBOARDING_MAX_MB} MB) sind kein Problem; die Aufbereitung läuft im Hintergrund, die Seite muss nicht offen bleiben.</p>`}
      </div>
      <div class="card ob-model">
        <div class="row between"><div><strong>Modell für die Unterlagen:</strong> <code>${j.model}</code></div>
          ${j.model_locked ? '' : html`<button class="btn btn-sm" data-act="model">Ändern</button>`}</div>
        <p class="small muted">${j.model_known
          ? `Dieses Modell ist schon im System${j.same_model.length ? ` (Fahrzeug ${j.same_model.join(', ')})` : ''}. Vorhandene Unterlagen können übernommen werden, wenn sie zur Seriennummer passen – sonst eine eigene Fassung hochladen.`
          : 'Neues Modell – alle Fahrzeuge dieses Modells nutzen später dieselben Unterlagen (z. B. LTM1070-4.2, GMK4100L).'}
          ${j.model_locked ? ' Es sind schon Unterlagen eingelesen, das Modell bleibt deshalb fest.' : ''}</p>
      </div>
      <h2 class="small-head">Pflicht-Unterlagen</h2>
      <ul class="ob-docs">${required.map(docCard)}</ul>
      ${optional.length ? html`<h2 class="small-head">Optional</h2><ul class="ob-docs">${optional.map(docCard)}</ul>` : ''}`);
  }

  async function load() {
    try {
      job = (await api(`/einlesen/${vehicleId}`)).job;
    } catch (e) {
      if (e.status !== 404 || !(ctx.has('fahrzeuge_anlegen') || ctx.has('fahrzeuge_verwalten'))) throw e;
      setHtml(host, html`<div class="card empty"><p>Für dieses Fahrzeug gibt es noch keine Unterlagen-Checkliste.</p>
        <button class="btn btn-primary" data-act="start">Checkliste anlegen</button></div>`);
      return;
    }
    render();
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (job?.busy) timer = setTimeout(() => load().catch(() => {}), 3000);
  }

  async function act(fn, okMsg) {
    try {
      job = (await fn()).job;
      if (okMsg) toast(okMsg, 'ok');
      ctx.refreshBadges?.();
    } catch (ex) {
      toast(ex.message, 'error', 6000);
    }
    render();
    schedule();
  }

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const kind = b.dataset.kind;
    const path = `/einlesen/${vehicleId}/docs/${kind}`;
    switch (b.dataset.act) {
      case 'start':
        try {
          await api(`/einlesen/${vehicleId}`, { method: 'POST' });
          await load();
        } catch (ex) {
          toast(ex.message, 'error');
        }
        return;
      case 'adopt': return act(() => api(`${path}/adopt`, { method: 'POST' }), 'Übernommen.');
      case 'retry': return act(() => api(`${path}/retry`, { method: 'POST' }), 'Aufbereitung startet erneut.');
      case 'reopen': return act(() => api(`${path}/reopen`, { method: 'POST' }));
      case 'skip': {
        const d = job.docs.find((x) => x.kind === kind);
        const note = await promptDialog({ title: `${d.label} gibt es nicht`, label: 'Kurze Begründung (z. B. „bei Grove nicht vorhanden“, „beim Hersteller angefragt“)', okLabel: 'Speichern' });
        if (note) await act(() => api(`${path}/skip`, { method: 'POST', body: { note } }));
        return;
      }
      case 'model': {
        const model = await promptDialog({ title: 'Modell für die Unterlagen', label: 'Modell (z. B. LTM1070-4.2, GMK4100L, AC40)', value: job.model, okLabel: 'Speichern' });
        if (model && model !== job.model) await act(() => api(`/einlesen/${vehicleId}`, { method: 'PATCH', body: { model } }), 'Modell geändert.');
        return;
      }
      default:
    }
  });

  root.addEventListener('change', async (e) => {
    const input = e.target.closest('input[data-upload]');
    if (!input?.files?.length) return;
    const f = input.files[0];
    const kind = input.dataset.upload;
    if (f.size > ONBOARDING_MAX_MB * 1024 * 1024) {
      toast(`Die Datei ist zu groß (höchstens ${ONBOARDING_MAX_MB} MB).`, 'error', 6000);
      return;
    }
    const fd = new FormData();
    fd.append('variant', input.dataset.variant);
    fd.append('file', f, f.name);
    uploading.set(kind, 0);
    render();
    try {
      const r = await upload(`/einlesen/${vehicleId}/docs/${kind}/upload`, fd, (p) => {
        uploading.set(kind, p);
        const card = host.querySelector(`.ob-doc[data-kind="${CSS.escape(kind)}"]`);
        const bar = card?.querySelector('progress');
        if (bar) {
          bar.value = p;
          const label = bar.nextElementSibling;
          if (label) label.textContent = `Wird hochgeladen … ${Math.round(p * 100)} %`;
        }
      });
      job = r.job;
      toast(`„${f.name}“ hochgeladen – wird jetzt aufbereitet.`, 'ok', 4000);
    } catch (ex) {
      toast(ex.message, 'error', 7000);
    } finally {
      uploading.delete(kind);
    }
    render();
    schedule();
  });

  await load();
  return { unmount: () => clearTimeout(timer) };
}

export async function mount(root, route, ctx) {
  const id = Number(route.parts[1]);
  return Number.isInteger(id) && id > 0 ? mountJob(root, id, ctx) : mountList(root, ctx);
}
