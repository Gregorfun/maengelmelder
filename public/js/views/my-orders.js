// Meine Aufträge (Mechaniker): die vom Werkstattmeister zugeordneten Aufträge, dringendste zuerst.
// Route: #/auftraege[/<Auftrags-ID>] – mit ID öffnet sich der Auftrag samt Fehleranalyse.
import { api } from '../api.js';
import { areaChips, orderStatusBadge, readinessBadge } from '../components.js';
import { $, fmtAgo, fmtNum, fmtYmd, html, setHtml } from '../util.js';
import { openOrderPanel } from './order-panel.js';

export const instanceKey = () => 'auftraege';

export async function mount(root, route, ctx) {
  let orderId = null;
  let panelCtl = null;
  let openedInApp = false;
  let timer = null;

  setHtml(root, html`<section class="page">
      <div class="page-head"><h1>Meine Aufträge</h1>
        <button class="btn btn-sm" data-action="refresh">↻ Aktualisieren</button></div>
      <p class="small muted">Hier stehen die Aufträge, die dir der Werkstattmeister zugeordnet hat – mit seiner Fehleranalyse.</p>
      <div id="mo-body"><p class="loading">Wird geladen …</p></div>
    </section>
    <div class="panel-backdrop" id="panel-backdrop" hidden></div>
    <aside class="panel" id="panel" hidden aria-label="Auftragsdetail"></aside>`);
  const body = $('#mo-body', root);

  function card(o) {
    return html`<button class="order-card ${o.readiness && o.status !== 'erledigt' ? `r-${o.readiness}` : ''}" data-action="open-order" data-id="${o.id}">
      <div class="oc-top"><strong>${o.number}</strong> ${orderStatusBadge(o.status)}
        ${o.readiness && o.status !== 'erledigt' ? readinessBadge(o.readiness, { short: true }) : ''}</div>
      <div class="oc-veh">${o.vehicle.number} · ${o.vehicle.name}${o.vehicle.plate ? html` <span class="muted small">(${o.vehicle.plate})</span>` : ''}</div>
      ${o.areas.length ? html`<div class="oc-meta">${areaChips(o.areas)}</div>` : ''}
      <div class="oc-meta">${o.report_count} Meldung(en)${o.total_hours ? html` · ${fmtNum(o.total_hours)} h gebucht` : ''}</div>
      <div class="oc-meta">${o.status === 'erledigt' ? html`erledigt ${fmtAgo(o.completed_at)}`
        : html`zugeordnet ${fmtAgo(o.created_at)}${o.planned_date ? html` · 📅 ${fmtYmd(o.planned_date)}` : ''}`}</div>
    </button>`;
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      const { orders } = await api('/orders/mine');
      const open = orders.filter((o) => o.status !== 'erledigt');
      const done = orders.filter((o) => o.status === 'erledigt');
      setHtml(body, html`
        ${open.length ? html`<div class="cards my-orders">${open.map(card)}</div>`
          : html`<div class="card empty"><p>Keine offenen Aufträge. 👍</p></div>`}
        ${done.length ? html`<h2 class="small-head">Erledigt (30 Tage)</h2><div class="cards my-orders">${done.map(card)}</div>` : ''}`);
    } catch (e) {
      setHtml(body, html`<div class="card empty"><p>${e.message}</p></div>`);
    }
    timer = setTimeout(refresh, 60_000);
  }

  async function syncPanel() {
    if (orderId && !panelCtl) {
      panelCtl = { pending: true };
      panelCtl = await openOrderPanel($('#panel', root), $('#panel-backdrop', root), orderId, {
        user: ctx.user,
        config: ctx.config,
        onChanged: refresh,
        onClose: closePanel,
      });
    } else if (!orderId && panelCtl && !panelCtl.pending) {
      panelCtl.close();
      panelCtl = null;
    }
  }

  function closePanel() {
    if (openedInApp) {
      openedInApp = false;
      history.back();
    } else {
      location.replace('#/auftraege');
    }
  }

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el || el.closest('#panel')) return;
    if (el.dataset.action === 'refresh') refresh();
    if (el.dataset.action === 'open-order') {
      openedInApp = true;
      location.hash = `#/auftraege/${el.dataset.id}`;
    }
  });

  async function apply(r) {
    const next = Number(r.parts[1]) || null;
    if (next !== orderId && panelCtl && !panelCtl.pending) {
      panelCtl.close();
      panelCtl = null;
    }
    orderId = next;
    await syncPanel();
  }

  await refresh();
  await apply(route);
  return {
    update: apply,
    unmount() {
      clearTimeout(timer);
      if (panelCtl && !panelCtl.pending) panelCtl.close();
    },
  };
}
