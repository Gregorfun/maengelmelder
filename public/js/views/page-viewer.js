// Vollbild-Ansicht einer Handbuch- oder Schaltplanseite: Bild (aus dem Original-PDF), Text,
// Blättern, Zoom, Original-PDF öffnen.
import { api } from '../api.js';
import { html, setHtml } from '../util.js';

/** marks: Markierungen des Leitungswegs als JSON ([{ x, y, l, s } | { x, y, y1 }] in Prozent der Seite), gelten nur für diese Seite. */
export function openPageViewer(pageId, marks = null) {
  const path = marks ? JSON.parse(marks) : [];
  const dlg = document.createElement('dialog');
  dlg.className = 'viewer';
  document.body.append(dlg);
  let page = null;
  let zoom = 1;
  let showText = false;

  async function load(id) {
    setHtml(dlg, html`<div class="viewer-bar"><span>Seite wird geladen …</span><button class="icon-btn" data-v="close" aria-label="Schließen">×</button></div>`);
    try {
      ({ page } = await api(`/kb/pages/${id}`));
      render();
    } catch (e) {
      setHtml(dlg, html`<div class="viewer-bar"><span>${e.message}</span><button class="icon-btn" data-v="close" aria-label="Schließen">×</button></div>`);
    }
  }

  function render() {
    const label = page.sheet_key ? html`Blatt ${page.sheet_key} · ${page.sheet_title}` : html`Seite ${page.page_no}`;
    setHtml(dlg, html`
      <div class="viewer-bar">
        <div class="viewer-title"><strong>${page.title}</strong> <span class="muted">(${page.model})</span><br><span class="small">${label} · PDF-Seite ${page.page_no}</span></div>
        <div class="row">
          <button class="btn btn-sm" data-v="prev" ${page.prev_id ? '' : html`disabled`} aria-label="Vorherige Seite">‹</button>
          <button class="btn btn-sm" data-v="next" ${page.next_id ? '' : html`disabled`} aria-label="Nächste Seite">›</button>
          ${page.has_pdf ? html`
            <button class="btn btn-sm" data-v="out" aria-label="Verkleinern">−</button>
            <button class="btn btn-sm" data-v="in" aria-label="Vergrößern">+</button>` : ''}
          <button class="btn btn-sm" data-v="text" aria-pressed="${showText}">${showText ? 'Bild' : 'Text'}</button>
          ${page.has_pdf ? html`<a class="btn btn-sm" href="/api/kb/pages/${page.id}/pdf#page=${page.page_no}" target="_blank" rel="noopener">PDF</a>` : ''}
          <button class="icon-btn" data-v="close" aria-label="Schließen">×</button>
        </div>
      </div>
      <div class="viewer-body">
        ${showText || !page.has_pdf
          ? html`${page.has_pdf ? '' : html`<p class="hint">Zu diesem Dokument liegt kein Original-PDF vor – es wird der ausgelesene Text gezeigt.</p>`}<pre class="viewer-text">${page.text}</pre>`
          : html`<p class="muted small viewer-loading">Seite wird aufbereitet …</p>
                 <div class="viewer-sheet"><img class="viewer-img" alt="${page.title}, Seite ${page.page_no}" src="/api/kb/pages/${page.id}/image">
                 ${page.id === pageId && path.length ? html`<svg class="viewer-marks" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                   ${path.filter((m) => m.y1 !== undefined).map((m) => html`<line x1="${m.x}" x2="${m.x}" y1="${m.y}" y2="${m.y1}"></line>`)}
                   ${path.filter((m) => m.y1 === undefined).map((m) => html`<ellipse class="${m.s ? 'start' : ''}" cx="${m.x}" cy="${m.y}" rx="0.9" ry="1.27"><title>${m.l}</title></ellipse>`)}
                 </svg>` : ''}</div>`}
      </div>`);
    const img = dlg.querySelector('.viewer-img');
    if (img) {
      img.parentElement.style.width = `${zoom * 100}%`;
      img.addEventListener('load', () => {
        dlg.querySelector('.viewer-loading')?.remove();
        dlg.querySelector('.viewer-marks .start')?.scrollIntoView({ block: 'center', inline: 'center' });
      });
      img.addEventListener('error', () => {
        const p = dlg.querySelector('.viewer-loading');
        if (p) p.textContent = 'Bild konnte nicht erzeugt werden – bitte „Text“ oder „PDF“ nutzen.';
      });
    }
  }

  dlg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    const a = b.dataset.v;
    if (a === 'close') dlg.close();
    else if (a === 'prev' && page.prev_id) load(page.prev_id);
    else if (a === 'next' && page.next_id) load(page.next_id);
    else if (a === 'text') {
      showText = !showText;
      render();
    } else if (a === 'in' || a === 'out') {
      zoom = Math.min(4, Math.max(0.5, zoom * (a === 'in' ? 1.4 : 1 / 1.4)));
      const img = dlg.querySelector('.viewer-img');
      if (img) img.parentElement.style.width = `${zoom * 100}%`;
    }
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' && page?.prev_id) load(page.prev_id);
    if (e.key === 'ArrowRight' && page?.next_id) load(page.next_id);
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  load(pageId);
}
