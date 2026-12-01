// Fahrer: Meine Meldungen mit Bearbeitungsstand.
import { api } from '../api.js';
import { areaChips, fileThumbs, plannedInfo, progressStepper, readinessBadge, reportMeta } from '../components.js';
import { html, setHtml } from '../util.js';

export async function mount(root) {
  let timer;

  async function load() {
    const { reports } = await api('/reports/mine');
    setHtml(root, html`<section class="page narrow">
      <div class="page-head">
        <h1>Meine Meldungen</h1>
        <button class="btn btn-sm" data-action="refresh">↻ Aktualisieren</button>
      </div>
      ${reports.length === 0
        ? html`<div class="card empty"><p>Sie haben noch keine Mängel gemeldet.</p><a class="btn btn-primary" href="#/melden">Mangel melden</a></div>`
        : html`<div class="stack">${reports.map((r) => html`
          <article class="card report-card r-${r.readiness}">
            <div class="rc-head">
              <span class="nr">${r.number}</span>
              ${readinessBadge(r.readiness, { short: true })}
              ${r.order ? html`<span class="muted small">Auftrag ${r.order.number}</span>` : ''}
            </div>
            <div class="rc-veh"><a href="#/fahrzeug/${r.vehicle.id}">${r.vehicle.number} · ${r.vehicle.name}</a></div>
            ${areaChips(r.areas)}
            <p class="rc-desc">${r.description}</p>
            ${reportMeta(r, { showReporter: false })}
            ${fileThumbs(r.files)}
            ${progressStepper(r)}
            ${plannedInfo(r)}
          </article>`)}</div>`}
    </section>`);
  }

  const onClick = (e) => {
    if (e.target.closest('[data-action=refresh]')) load().catch(() => {});
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') load().catch(() => {});
  };
  root.addEventListener('click', onClick);
  document.addEventListener('visibilitychange', onVisible);
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') load().catch(() => {});
  }, 60_000);

  await load();

  return {
    unmount() {
      clearInterval(timer);
      root.removeEventListener('click', onClick);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
