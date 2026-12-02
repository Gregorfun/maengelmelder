// Schulung: Schulungsunterlagen (LICCON-Test-/Einstellprogramme, Lenkung, SCR, Allison …) nach Hersteller,
// mit Volltextsuche. Gilt für alle Fahrzeuge – deshalb nicht mehr in den Handbüchern jedes Fahrzeugs.
// Route: #/schulung
import { api } from '../api.js';
import { $, debounce, html, markSnippet, setHtml } from '../util.js';
import { openPageViewer } from './page-viewer.js';

export const instanceKey = () => 'schulung';

/** Eigene Seite (für Mechaniker, die keinen Werkstatt-Bereich haben). */
export async function mount(root) {
  setHtml(root, html`<section class="page">
      <div class="page-head"><h1>Schulung</h1></div>
      <div id="tr-host"></div>
    </section>`);
  await renderTraining($('#tr-host', root));
  return { update() {}, unmount() {} };
}

/**
 * Inhalt der Rubrik in einen Container zeichnen (eigene Seite oder Reiter „Schulung“ in der Werkstatt).
 * Die Ereignisse hängen an einem eigenen inneren Element – beim Reiterwechsel verschwinden sie mit ihm.
 */
export async function renderTraining(container) {
  const state = { q: '', doc: '' };
  setHtml(container, html`<div class="training">
      <p class="small muted">Schulungsunterlagen der Hersteller – gelten für alle Fahrzeuge der jeweiligen Marke.</p>
      <div class="tr-body"><p class="loading">Wird geladen …</p></div>
    </div>`);
  const root = $('.training', container);
  const body = $('.tr-body', root);
  const { groups } = await api('/kb/training');
  const all = groups.flatMap((g) => g.documents);

  async function render() {
    let hits = null;
    if (state.q) hits = (await api(`/kb/training/search?q=${encodeURIComponent(state.q)}&doc=${encodeURIComponent(state.doc)}`)).hits;
    setHtml(body, html`
      <form class="toolbar" data-form="training" role="search">
        <input type="search" name="q" value="${state.q}" placeholder="Volltextsuche (z. B. Testprogramm Abstützung)" aria-label="Schulungsunterlagen durchsuchen">
        <select name="doc" aria-label="Dokument">
          <option value="">alle Unterlagen</option>
          ${all.map((d) => html`<option value="${d.document}" ${state.doc === d.document ? html`selected` : ''}>${d.title}</option>`)}
        </select>
        <button class="btn" type="submit">Suchen</button>
      </form>
      ${hits ? html`<h2 class="section-title">Treffer (${hits.length}${hits.length >= 60 ? '+' : ''})</h2>
        ${hits.length ? html`<ul class="hit-list">${hits.map((h) => html`<li><button class="hit" data-action="page" data-id="${h.id}">
          <span class="hit-head"><strong>${h.title}</strong> · Seite ${h.page_no}</span>
          <span class="hit-snippet">${markSnippet(h.snippet)}</span></button></li>`)}</ul>`
          : html`<p class="muted">Keine Treffer. Alle Wörter müssen auf einer Seite vorkommen.</p>`}` : ''}
      ${groups.length ? groups.map((g) => html`<h2 class="section-title">${g.maker}</h2>
        <div class="doc-grid">${g.documents.map((d) => html`<div class="card doc-card">
          <strong>${d.title}</strong>
          <span class="muted small">${d.pages} ${d.pages === 1 ? 'Seite' : 'Seiten'}</span>
          <div class="row">
            <button class="btn btn-sm" data-action="doc-start" data-doc="${d.document}">Durchsuchen</button>
            <button class="btn btn-sm" data-action="page" data-id="${d.first_page_id}">Seite 1</button>
            ${d.has_pdf ? html`<a class="btn btn-sm" href="/api/kb/pages/${d.first_page_id}/pdf" target="_blank" rel="noopener">PDF öffnen</a>` : ''}
          </div></div>`)}</div>`)
        : html`<div class="card empty"><p>Keine Schulungsunterlagen vorhanden.</p></div>`}`);
  }

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    if (el.dataset.action === 'page') openPageViewer(Number(el.dataset.id));
    else if (el.dataset.action === 'doc-start') {
      const form = $('form[data-form=training]', body);
      form.doc.value = el.dataset.doc;
      form.q.focus();
      form.q.scrollIntoView({ block: 'center' });
    }
  });

  root.addEventListener('submit', (e) => {
    const f = e.target.closest('form[data-form=training]');
    if (!f) return;
    e.preventDefault();
    state.q = f.q.value.trim();
    state.doc = f.doc.value;
    const typing = document.activeElement === f.q ? f.q.selectionStart : null;
    render().then(() => {
      if (typing == null) return;
      const input = $('form[data-form=training] input[name=q]', body);
      input.focus();
      input.setSelectionRange(typing, typing);
    }).catch((err) => setHtml(body, html`<div class="card empty"><p>${err.message}</p></div>`));
  });
  const live = debounce((form) => form.requestSubmit(), 450);
  root.addEventListener('input', (e) => {
    const f = e.target.closest('form[data-form=training]');
    if (f && e.target.name === 'q') live(f);
  });

  await render();
}
