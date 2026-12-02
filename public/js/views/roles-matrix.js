// Verwaltung → Rollen & Rechte: Matrix zum Anhaken, welche Rolle was sehen und bearbeiten darf.
// Bearbeiten setzt Sehen voraus: Beim Anhaken werden Voraussetzungen mit angehakt, beim Abwählen abhängige Rechte mit abgewählt.
import { api } from '../api.js';
import { PERMISSIONS, PERMISSION_GROUPS, ROLES } from '../constants.js';
import { confirmDialog } from '../dialog.js';
import { html, setHtml, toast } from '../util.js';

const EDITABLE = ROLES.filter((r) => r.key !== 'admin');
const LADDER = ['fahrer', 'mechaniker', 'werkstatt', 'werkstattleiter', 'admin'];

/** Alle Rechte, die (direkt oder indirekt) das gegebene voraussetzen. */
function dependents(key) {
  const out = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of PERMISSIONS) {
      if (out.has(p.key)) continue;
      if ((p.requires || []).some((r) => r === key || out.has(r))) {
        out.add(p.key);
        grew = true;
      }
    }
  }
  return out;
}
function requirementsOf(key) {
  const out = new Set();
  const walk = (k) => {
    for (const r of PERMISSIONS.find((p) => p.key === k)?.requires || []) if (!out.has(r)) { out.add(r); walk(r); }
  };
  walk(key);
  return out;
}

export async function mountRoles(container, { onChanged } = {}) {
  const wrap = document.createElement('div');
  container.replaceChildren(wrap);
  let data = await api('/roles');
  let edit = clone(data.matrix);

  function clone(m) {
    return Object.fromEntries(Object.entries(m).map(([r, list]) => [r, new Set(list)]));
  }
  const dirty = () => EDITABLE.some(({ key }) => {
    const a = edit[key];
    const b = new Set(data.matrix[key]);
    return a.size !== b.size || [...a].some((k) => !b.has(k));
  });

  function render() {
    const roleCell = (r) => html`<th class="rm-role" scope="col"><span>${r.label}</span>
      <small class="muted">${data.user_counts[r.key] || 0} Pers.</small></th>`;
    setHtml(wrap, html`
      <div class="card rm-intro">
        <p><strong>Abfolge der Rollen</strong> – jede Stufe kann (in der Voreinstellung) alles der vorigen und etwas mehr:</p>
        <ol class="rm-ladder">${LADDER.map((k) => {
          const r = ROLES.find((x) => x.key === k);
          return html`<li><strong>${r.label}</strong><span class="small muted">${r.hint}</span></li>`;
        })}</ol>
        <p class="small"><strong>Dispo</strong> ist ein eigener Zweig neben der Werkstatt: ${ROLES.find((x) => x.key === 'dispo').hint}.</p>
        <p class="small muted">Haken setzen = Rolle darf das. „Bearbeiten“ setzt „Sehen“ voraus und wird automatisch mit gesetzt bzw. entfernt.
          Änderungen gelten sofort für alle Personen der Rolle (nach dem nächsten Neuladen der Seite). Admins dürfen immer alles.
          Die Rolle einer Person stellt ihr unter „Benutzer“ ein.</p>
      </div>
      <div class="table-wrap rm-wrap"><table class="data rm-table">
        <thead><tr><th scope="col">Recht</th>${ROLES.map(roleCell)}</tr></thead>
        <tbody>${PERMISSION_GROUPS.map((g) => html`
          <tr class="rm-group"><th colspan="${ROLES.length + 1}" scope="rowgroup">${g.label}</th></tr>
          ${g.perms.map((p) => html`<tr>
            <th scope="row" class="rm-perm"><span class="rm-kind rm-${p.kind}">${p.kind === 'sehen' ? 'sehen' : 'bearbeiten'}</span> ${p.label}</th>
            ${ROLES.map((r) => {
              const on = r.key === 'admin' || edit[r.key].has(p.key);
              const fixed = r.key === 'admin' || p.locked;
              const changed = !fixed && on !== data.matrix[r.key].includes(p.key);
              const nonDefault = !fixed && on !== data.defaults[r.key].includes(p.key);
              return html`<td class="rm-cell ${changed ? 'rm-changed' : ''} ${nonDefault ? 'rm-custom' : ''}">
                <input type="checkbox" data-role="${r.key}" data-perm="${p.key}" ${on ? 'checked' : ''} ${fixed ? 'disabled' : ''}
                  aria-label="${r.label}: ${p.label}" title="${fixed ? (r.key === 'admin' ? 'Admins dürfen immer alles' : 'Nur Admin') : nonDefault ? 'Abweichend von der Voreinstellung' : ''}"></td>`;
            })}</tr>`)}`)}</tbody>
      </table></div>
      <div class="row rm-actions">
        <button class="btn btn-primary" data-rm="save" ${dirty() ? '' : 'disabled'}>Rechte speichern</button>
        <button class="btn" data-rm="discard" ${dirty() ? '' : 'disabled'}>Änderungen verwerfen</button>
        <button class="btn btn-ghost" data-rm="reset" ${data.customized || dirty() ? '' : 'disabled'}>Auf Voreinstellung zurücksetzen</button>
        <span class="small muted">${dirty() ? 'Ungespeicherte Änderungen (gelb markiert).' : data.customized ? 'Blau umrandet = abweichend von der Voreinstellung.' : 'Voreinstellung aktiv.'}</span>
      </div>`);
  }

  wrap.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-perm]');
    if (!cb) return;
    const set = edit[cb.dataset.role];
    if (cb.checked) {
      set.add(cb.dataset.perm);
      for (const r of requirementsOf(cb.dataset.perm)) set.add(r);
    } else {
      set.delete(cb.dataset.perm);
      for (const d of dependents(cb.dataset.perm)) set.delete(d);
    }
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  });

  wrap.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    try {
      if (b.dataset.rm === 'save') {
        b.disabled = true;
        data = await api('/roles', { method: 'PUT', body: { matrix: Object.fromEntries(EDITABLE.map((r) => [r.key, [...edit[r.key]]])) } });
        edit = clone(data.matrix);
        toast('Rechte gespeichert. Sie gelten ab dem nächsten Neuladen der Seite.', 'ok', 5000);
        onChanged?.();
      } else if (b.dataset.rm === 'discard') {
        edit = clone(data.matrix);
      } else if (b.dataset.rm === 'reset') {
        if (!await confirmDialog('Alle Rechte auf die Voreinstellung zurücksetzen? Eigene Anpassungen gehen verloren.', { okLabel: 'Zurücksetzen', danger: true })) return;
        data = await api('/roles', { method: 'DELETE' });
        edit = clone(data.matrix);
        toast('Voreinstellung wiederhergestellt.', 'ok');
        onChanged?.();
      }
      render();
    } catch (ex) {
      toast(ex.message, 'error', 5000);
      b.disabled = false;
    }
  });

  render();
  return { isDirty: dirty };
}
