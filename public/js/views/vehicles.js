// Fahrzeuge (Mechaniker ohne Werkstatt-Bereich): Fahrzeug suchen und die Fahrzeugakte öffnen – auch ohne QR-Code.
// Route: #/fahrzeuge. Die Werkstatt hat dafür den Reiter „Fahrzeuge“.
import { api } from '../api.js';
import { typeLabel, vehicleStatusBadge } from '../components.js';
import { $, $$, html, setHtml, store } from '../util.js';

export const instanceKey = () => 'fahrzeuge';

const squash = (x) => String(x ?? '').toLowerCase().replace(/[^0-9a-zäöüß]/g, '');
const bareNr = (x) => squash(x).replace(/^0+(?=.)/, '');

export async function mount(root) {
  let query = store.get('mm_vehicles_q', '', 'session');
  setHtml(root, html`<section class="page">
      <div class="page-head"><h1>Fahrzeuge</h1></div>
      <form class="toolbar" data-form="vehicles" role="search">
        <input type="search" id="vq" name="q" value="${query}" placeholder="🔍 ID-Nr., Kennzeichen, Typ …"
          title="Fahrzeug suchen: ID-Nr., Kennzeichen, Bezeichnung oder Standort – Enter öffnet die Fahrzeugakte"
          aria-label="Fahrzeug suchen" autocomplete="off" enterkeyhint="search">
        <span class="muted small" id="vcount"></span>
      </form>
      <div id="vbody"><p class="loading">Wird geladen …</p></div>
    </section>`);
  const body = $('#vbody', root);
  const input = $('#vq', root);
  if (matchMedia('(pointer: fine)').matches) input.focus();

  const { vehicles } = await api('/vehicles');
  setHtml(body, vehicles.length === 0 ? html`<div class="card empty"><p>Keine Fahrzeuge angelegt.</p></div>` : html`
    <div class="table-wrap"><table class="data responsive">
      <thead><tr><th>Nr.</th><th>Bezeichnung</th><th>Kennzeichen</th><th>Typ</th><th>Standort</th><th>Status</th><th class="right">Offene Mängel</th></tr></thead>
      <tbody>${vehicles.map((v, i) => html`<tr data-i="${i}" class="clickable" data-id="${v.id}" title="Fahrzeugakte öffnen"
        data-nr="${bareNr(v.number)}" data-search="${squash(`${v.number} ${v.plate} ${v.name} ${v.location}`)}">
        <td data-label="Nr."><strong>${v.number}</strong></td>
        <td data-label="Bezeichnung">${v.name}</td>
        <td data-label="Kennzeichen">${v.plate || '–'}</td>
        <td data-label="Typ">${typeLabel(v.type)}</td>
        <td data-label="Standort">${v.location || '–'}</td>
        <td data-label="Status">${vehicleStatusBadge(v.status)}</td>
        <td data-label="Offene Mängel" class="right">${v.open_reports}</td>
      </tr>`)}</tbody>
    </table></div>
    <div class="card empty" id="vnone" hidden><p>Kein Fahrzeug passt zur Suche.</p></div>`);
  const rows = $$('tr[data-search]', body);

  /** Filtern ohne neu zu laden; Fahrzeug mit genau dieser ID-Nr. steht oben. */
  function filter() {
    const q = squash(query);
    const nr = bareNr(query);
    let shown = 0;
    for (const tr of rows) {
      tr.hidden = Boolean(q) && !tr.dataset.search.includes(q) && tr.dataset.nr !== nr;
      if (!tr.hidden) shown++;
    }
    const tbody = rows[0]?.parentElement;
    if (tbody) tbody.append(...[...rows].sort((a, b) => (q && b.dataset.nr === nr) - (q && a.dataset.nr === nr) || a.dataset.i - b.dataset.i));
    $('#vcount', root).textContent = q ? `${shown} von ${rows.length}` : `${rows.length} Fahrzeuge`;
    const none = $('#vnone', root);
    if (none) none.hidden = !(q && rows.length && !shown);
    return rows.filter((tr) => !tr.hidden);
  }
  filter();

  const open = (tr) => { location.hash = `#/fahrzeug/${tr.dataset.id}`; };
  root.addEventListener('input', (e) => {
    if (e.target !== input) return;
    query = input.value;
    store.set('mm_vehicles_q', query, 'session');
    filter();
  });
  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const hits = filter();
    const exact = hits.find((tr) => tr.dataset.nr === bareNr(query));
    if (squash(query) && (exact || hits.length === 1)) open(exact || hits[0]);
  });
  root.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) open(tr);
  });
  return { update() {}, unmount() {} };
}
