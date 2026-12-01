// Verwaltung (nur Admin): Benutzer und Fahrzeuge.
import { api } from '../api.js';
import { ROLES, VEHICLE_TYPES, labelOf } from '../constants.js';
import { typeLabel, vehicleStatusBadge } from '../components.js';
import { confirmDialog, formDialog } from '../dialog.js';
import { $, html, setHtml, toast } from '../util.js';

const SECTIONS = [
  { key: 'benutzer', label: 'Benutzer' },
  { key: 'fahrzeuge', label: 'Fahrzeuge' },
];

function randomPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(12);
  crypto.getRandomValues(buf);
  return [...buf].map((n) => chars[n % chars.length]).join('');
}

export async function mount(root, route, ctx) {
  let section = 'benutzer';
  let users = [];
  let vehicles = [];

  setHtml(root, html`<section class="page wide">
    <div class="page-head"><h1>Verwaltung</h1></div>
    <nav class="subtabs" id="subtabs"></nav>
    <div id="admin-body"><p class="loading">Wird geladen …</p></div>
  </section>`);
  const body = $('#admin-body', root);

  function renderNav() {
    setHtml($('#subtabs', root), SECTIONS.map((s) => html`<a href="#/verwaltung/${s.key}" class="${s.key === section ? 'active' : ''}">${s.label}</a>`));
  }

  /* ---------- Benutzer */
  async function loadUsers() {
    users = (await api('/users')).users;
    setHtml(body, html`
      <div class="toolbar"><button class="btn btn-primary" data-action="new-user">+ Neuer Benutzer</button></div>
      <div class="table-wrap"><table class="data responsive">
        <thead><tr><th>Name</th><th>Benutzername</th><th>Rolle</th><th>Status</th><th>Telegram</th><th>Aktionen</th></tr></thead>
        <tbody>${users.map((u) => html`<tr class="${u.active ? '' : 'inactive'}">
          <td data-label="Name"><strong>${u.display_name}</strong>${u.id === ctx.user.id ? html` <span class="badge badge-blue">Sie</span>` : ''}
            ${u.email ? html`<div class="small muted">${u.email}</div>` : ''}</td>
          <td data-label="Benutzername" class="mono">${u.username}</td>
          <td data-label="Rolle">
            <select data-role-select="${u.id}" aria-label="Rolle von ${u.display_name}">
              ${ROLES.map((r) => html`<option value="${r.key}" ${u.role === r.key ? html`selected` : ''}>${r.label}</option>`)}
            </select>
            ${u.role === 'werkstatt' ? html`<label class="check small meister-check"><input type="checkbox" data-meister="${u.id}" ${u.meister_flag ? 'checked' : ''}>
              Werkstattmeister / Vertretung</label>` : ''}</td>
          <td data-label="Status">${u.active ? html`<span class="badge badge-green">aktiv</span>` : html`<span class="badge">deaktiviert</span>`}
            ${u.must_change_password ? html`<span class="badge badge-orange">muss PW ändern</span>` : ''}</td>
          <td data-label="Telegram">${u.telegram_chat_id ? html`<span class="badge badge-green" title="Chat ${u.telegram_chat_id}">verknüpft</span>
            ${ctx.config.telegram_enabled ? html`<button class="link-btn small" data-action="tg-test" data-id="${u.id}">Test</button>` : ''}` : html`<span class="muted small">–</span>`}</td>
          <td data-label="Aktionen"><div class="row">
            <button class="btn btn-sm" data-action="edit-user" data-id="${u.id}">Bearbeiten</button>
            <button class="btn btn-sm" data-action="reset-pw" data-id="${u.id}">Passwort</button>
            <button class="btn btn-sm" data-action="toggle-user" data-id="${u.id}">${u.active ? 'Deaktivieren' : 'Aktivieren'}</button>
          </div></td>
        </tr>`)}</tbody>
      </table></div>
      <p class="muted small">Rollen: Fahrer = melden und eigene Meldungen sehen ·
      Mechaniker = nur die eigenen, vom Meister zugeordneten Aufträge bearbeiten, Fahrzeugakte lesen, melden ·
      Werkstatt = alle Meldungen, Aufträge und Fahrzeugakten; mit Haken <strong>Werkstattmeister / Vertretung</strong> zusätzlich
      Fehleranalyse und Zuordnung der Meldungen an die Mechaniker (mehrere möglich, z. B. Meister und Vertreter) ·
      Dispo = nur Mängelberichte der Werkstatt und Kalender, schlägt Reparaturtermine vor · Admin = alles, darf auch zuordnen, zusätzlich Verwaltung.
      ${ctx.config.telegram_enabled ? 'Telegram: Werkstatt und Admins bekommen neue Meldungen und Terminvorschläge, die Dispo neue Mängelberichte.' : 'Telegram ist nicht eingerichtet (TELEGRAM_BOT_TOKEN in .env).'}</p>`);
  }

  function userForm({ withPassword = true } = {}) {
    const pw = randomPassword();
    return html`
      <label class="field"><span>Name (wird angezeigt)</span><input name="display_name" maxlength="100" required></label>
      <label class="field"><span>Benutzername</span><input name="username" maxlength="40" autocapitalize="none" autocorrect="off" spellcheck="false" required>
        <small>2–40 Zeichen: Buchstaben ohne Umlaute, Ziffern, . _ -</small></label>
      <label class="field"><span>Rolle</span><select name="role">${ROLES.map((r) => html`<option value="${r.key}">${r.label}</option>`)}</select></label>
      <label class="check"><input type="checkbox" name="is_meister"> Werkstattmeister / Vertretung <small class="muted">(nur Rolle Werkstatt: ordnet Meldungen den Mechanikern zu)</small></label>
      ${withPassword ? html`<label class="field"><span>Start-Passwort</span><input name="password" value="${pw}" minlength="8" required autocomplete="off">
        <small>Bitte notieren und dem Benutzer mitteilen.</small></label>
      <label class="check"><input type="checkbox" name="must_change_password" checked> Passwort bei erster Anmeldung ändern</label>` : ''}`;
  }

  async function newUser() {
    const result = await formDialog({
      title: 'Neuer Benutzer',
      content: userForm(),
      okLabel: 'Anlegen',
      onSubmit: (fd) => api('/users', {
        method: 'POST',
        body: {
          display_name: fd.get('display_name'),
          username: fd.get('username'),
          role: fd.get('role'),
          is_meister: fd.get('is_meister') === 'on',
          password: fd.get('password'),
          must_change_password: fd.get('must_change_password') === 'on',
        },
      }).then((r) => ({ ...r, password: fd.get('password') })),
    });
    if (result) {
      toast(`Benutzer ${result.user.username} angelegt.`, 'ok');
      await loadUsers();
    }
  }

  async function editUser(u) {
    const r = await formDialog({
      title: `Benutzer bearbeiten: ${u.username}`,
      content: html`<label class="field"><span>Name</span><input name="display_name" value="${u.display_name}" maxlength="100" required></label>
        <label class="field"><span>E-Mail (optional)</span><input type="email" name="email" value="${u.email}" maxlength="200" autocomplete="off"></label>
        <label class="field"><span>Telegram-Chat-ID (optional)</span><input name="telegram_chat_id" value="${u.telegram_chat_id}" maxlength="32" inputmode="numeric" autocomplete="off">
          <small>Die Person schreibt dem Bot in Telegram „/start“, danach hier „Chats abrufen“.</small></label>
        ${ctx.config.telegram_enabled ? html`<button type="button" class="btn btn-sm" data-tg-chats>Chats abrufen</button><div data-tg-list class="small"></div>` : ''}`,
      onSubmit: (fd) => api(`/users/${u.id}`, {
        method: 'PATCH',
        body: { display_name: fd.get('display_name'), email: fd.get('email'), telegram_chat_id: fd.get('telegram_chat_id') },
      }),
    });
    if (r) await loadUsers();
  }

  // „Chats abrufen“ im Bearbeiten-Dialog: letzte Chats mit dem Bot, Klick übernimmt die ID
  document.addEventListener('click', onTelegramClick);
  async function onTelegramClick(e) {
    const btn = e.target.closest('[data-tg-chats], [data-tg-pick]');
    if (!btn) return;
    const dlg = btn.closest('dialog');
    if (btn.dataset.tgPick !== undefined) {
      dlg.querySelector('[name=telegram_chat_id]').value = btn.dataset.tgPick;
      return;
    }
    const list = dlg.querySelector('[data-tg-list]');
    setHtml(list, html`<p class="muted">Wird abgerufen …</p>`);
    try {
      const { chats } = await api('/users/telegram/chats');
      setHtml(list, chats.length ? html`<ul class="plain">${chats.map((c) => html`<li><button type="button" class="link-btn" data-tg-pick="${c.id}">${c.name || c.username || c.id}</button>
        <span class="muted">(${c.id}${c.linked_to ? `, verknüpft mit ${c.linked_to}` : ''})</span></li>`)}</ul>`
        : html`<p class="muted">Keine neuen Chats. Bitte dem Bot zuerst „/start“ schreiben.</p>`);
    } catch (ex) {
      setHtml(list, html`<p class="form-error">${ex.message}</p>`);
    }
  }

  async function resetPassword(u) {
    const pw = randomPassword();
    const r = await formDialog({
      title: `Passwort zurücksetzen: ${u.display_name}`,
      okLabel: 'Passwort setzen',
      content: html`
        <label class="field"><span>Neues Passwort</span><input name="password" value="${pw}" minlength="8" required autocomplete="off">
          <small>Bitte notieren und dem Benutzer mitteilen. Bestehende Anmeldungen werden beendet.</small></label>
        <label class="check"><input type="checkbox" name="must_change_password" checked> Passwort bei nächster Anmeldung ändern</label>`,
      onSubmit: (fd) => api(`/users/${u.id}/password`, {
        method: 'POST',
        body: { password: fd.get('password'), must_change_password: fd.get('must_change_password') === 'on' },
      }),
    });
    if (r) {
      toast('Passwort gesetzt.', 'ok');
      await loadUsers();
    }
  }

  async function patchUser(u, body, msg) {
    try {
      await api(`/users/${u.id}`, { method: 'PATCH', body });
      toast(msg, 'ok');
    } catch (e) {
      toast(e.message, 'error', 5000);
    }
    await loadUsers();
  }

  /* ---------- Fahrzeuge */
  async function loadVehicles() {
    vehicles = (await api('/vehicles?all=1')).vehicles;
    setHtml(body, html`
      <div class="toolbar">
        <button class="btn btn-primary" data-action="new-vehicle">+ Neues Fahrzeug</button>
        <button class="btn" data-action="import-fleet">⇪ Fuhrpark importieren (CSV)</button>
        <a class="btn" href="/druck/qr-aufkleber" target="_blank" rel="noopener">🖨️ QR-Aufkleber drucken</a>
      </div>
      ${vehicles.length === 0 ? html`<div class="card empty"><p>Noch keine Fahrzeuge angelegt.</p></div>` : html`
      <div class="table-wrap"><table class="data responsive">
        <thead><tr><th>Nr.</th><th>Bezeichnung</th><th>Kennzeichen</th><th>Typ</th><th>Standort</th><th>Status</th><th>Aktiv</th><th>Aktionen</th></tr></thead>
        <tbody>${vehicles.map((v) => html`<tr class="${v.active ? '' : 'inactive'}">
          <td data-label="Nr."><strong>${v.number}</strong></td>
          <td data-label="Bezeichnung">${v.name}</td>
          <td data-label="Kennzeichen">${v.plate || '–'}</td>
          <td data-label="Typ">${typeLabel(v.type)}</td>
          <td data-label="Standort">${v.location || '–'}</td>
          <td data-label="Status">${vehicleStatusBadge(v.status)}</td>
          <td data-label="Aktiv">${v.active ? 'ja' : 'nein'}</td>
          <td data-label="Aktionen"><div class="row">
            <button class="btn btn-sm" data-action="edit-vehicle" data-id="${v.id}">Bearbeiten</button>
            <a class="btn btn-sm" href="/api/vehicles/${v.id}/qr.svg" target="_blank" rel="noopener">QR</a>
            <button class="btn btn-sm" data-action="toggle-vehicle" data-id="${v.id}">${v.active ? 'Deaktivieren' : 'Aktivieren'}</button>
          </div></td>
        </tr>`)}</tbody>
      </table></div>`}
      <p class="muted small">Deaktivierte Fahrzeuge erscheinen nicht mehr in der Fahrer-App; ihre Meldungen und Aufträge bleiben erhalten.</p>`);
  }

  async function vehicleDialog(v) {
    const r = await formDialog({
      title: v ? `Fahrzeug ${v.number} bearbeiten` : 'Neues Fahrzeug',
      okLabel: v ? 'Speichern' : 'Anlegen',
      content: html`
        <label class="field"><span>Interne Nr.</span><input name="number" value="${v?.number ?? ''}" maxlength="20" required placeholder="z. B. K-07, L-11, P-02"></label>
        <label class="field"><span>Bezeichnung</span><input name="name" value="${v?.name ?? ''}" maxlength="120" required placeholder="z. B. Liebherr LTM 1050"></label>
        <label class="field"><span>Kennzeichen</span><input name="plate" value="${v?.plate ?? ''}" maxlength="20" placeholder="z. B. HH-AB 123"></label>
        <label class="field"><span>Typ</span><select name="type">${VEHICLE_TYPES.map((t) => html`<option value="${t.key}" ${v?.type === t.key ? html`selected` : ''}>${t.label}</option>`)}</select></label>
        <div class="grid2">
          <label class="field"><span>Fahrgestellnummer (FIN)</span><input name="vin" value="${v?.vin ?? ''}" maxlength="40"></label>
          <label class="field"><span>Baujahr</span><input name="year_built" type="number" min="1900" max="2100" value="${v?.year_built ?? ''}"></label>
        </div>
        <label class="field"><span>Standort</span><input name="location" value="${v?.location ?? ''}" maxlength="100" placeholder="z. B. Halle Nord"></label>
        <label class="field"><span>Notizen</span><textarea name="notes" rows="2" maxlength="2000">${v?.notes ?? ''}</textarea></label>
        ${v ? html`<p class="muted small">Achtung: Wird die Nummer geändert, passen bereits gedruckte QR-Aufkleber nicht mehr.</p>` : ''}`,
      onSubmit: (fd) => {
        const body = {
          number: fd.get('number'),
          name: fd.get('name'),
          plate: fd.get('plate'),
          type: fd.get('type'),
          vin: fd.get('vin'),
          year_built: fd.get('year_built'),
          location: fd.get('location'),
          notes: fd.get('notes'),
        };
        return v ? api(`/vehicles/${v.id}`, { method: 'PATCH', body }) : api('/vehicles', { method: 'POST', body });
      },
    });
    if (r) {
      toast(v ? 'Fahrzeug gespeichert.' : `Fahrzeug ${r.vehicle.number} angelegt.`, 'ok');
      await loadVehicles();
    }
  }

  /* ---------- Fuhrpark-Import (CSV-Export der Werkstatt-Plattform) */
  function importSummary(r) {
    const tl = (k) => typeLabel(k);
    return html`
      <p>${r.dry_run ? 'Prüfung' : 'Ergebnis'}: ${r.total} Zeile(n) in der Datei.</p>
      <ul>
        <li><strong>${r.created.length}</strong> neu</li>
        <li><strong>${r.updated.length}</strong> aktualisiert${r.updated.length ? html` (${r.updated.join(', ')})` : ''}</li>
        <li><strong>${r.unchanged.length}</strong> unverändert</li>
        ${r.deactivated.length ? html`<li><strong>${r.deactivated.length}</strong> werden deaktiviert (${r.deactivated.join(', ')})</li>` : ''}
        ${r.errors.length ? html`<li><strong>${r.errors.length}</strong> fehlerhaft – werden übersprungen</li>` : ''}
      </ul>
      ${r.deactivation_skipped ? html`<p class="form-error">Wegen fehlerhafter Zeilen werden keine Fahrzeuge deaktiviert.</p>` : ''}
      ${r.created.length ? html`<div class="table-wrap"><table class="data"><thead><tr><th>Nr.</th><th>Bezeichnung</th><th>Kategorie</th></tr></thead>
        <tbody>${r.created.map((c) => html`<tr><td class="nowrap">${c.number}</td><td>${c.name}</td><td>${tl(c.type)}${c.source !== 'kategorie' ? html` <span class="badge badge-orange">${c.source}</span>` : ''}</td></tr>`)}</tbody></table></div>
        ${r.created.some((c) => c.source !== 'kategorie') ? html`<p class="muted small">„erkannt“ = aus Modell/Notizen abgeleitet, „standard“ = gewählte Standard-Kategorie. Bei Bedarf nach dem Import unter „Bearbeiten“ korrigieren.</p>` : ''}` : ''}
      ${r.errors.length ? html`<div class="rc-reject"><strong>Fehlerhafte Zeilen</strong><ul>${r.errors.map((e) => html`<li>Zeile ${e.line}: ${e.message}</li>`)}</ul></div>` : ''}`;
  }

  async function importFleetDialog() {
    let payload = null;
    const preview = await formDialog({
      title: 'Fuhrpark importieren',
      okLabel: 'Prüfen',
      content: html`
        <p class="muted small">CSV-Export der Werkstatt-Plattform (Spalten: id, typ, hersteller, kennzeichen, fahrgestellnummer, baujahr, standort, notizen; optional kategorie).
          Vorhandene Fahrzeuge (gleiche Nummer) werden aktualisiert, neue angelegt. Im nächsten Schritt sehen Sie eine Vorschau.</p>
        <label class="field"><span>CSV-Datei</span><input type="file" name="file" accept=".csv,text/csv,text/plain" required></label>
        <label class="field"><span>Kategorie, wenn nicht erkennbar</span>
          <select name="default_type"><option value="">– als Fehler melden –</option>${VEHICLE_TYPES.map((t) => html`<option value="${t.key}">${t.label}</option>`)}</select></label>
        <label class="check"><input type="checkbox" name="deactivate_missing"> Fahrzeuge, die nicht in der Datei stehen, deaktivieren</label>`,
      onSubmit: async (fd) => {
        const file = fd.get('file');
        if (!file || !file.size) throw new Error('Bitte eine CSV-Datei auswählen.');
        if (file.size > 1_800_000) throw new Error('Die Datei ist zu groß (max. ca. 1,8 MB).');
        payload = {
          csv: await file.text(),
          default_type: fd.get('default_type') || null,
          deactivate_missing: fd.get('deactivate_missing') === 'on',
        };
        return (await api('/vehicles/import', { method: 'POST', body: { ...payload, dry_run: true } })).result;
      },
    });
    if (!preview) return;
    const nothing = !preview.created.length && !preview.updated.length && !preview.deactivated.length;
    const done = await formDialog({
      title: 'Vorschau Fuhrpark-Import',
      okLabel: nothing ? 'Schließen' : 'Jetzt importieren',
      content: importSummary(preview),
      onSubmit: async () => (nothing ? null : (await api('/vehicles/import', { method: 'POST', body: payload })).result),
    });
    if (done && done !== true) {
      toast(`Fuhrpark übernommen: ${done.created.length} neu, ${done.updated.length} aktualisiert.`, 'ok', 5000);
      await loadVehicles();
    }
  }

  /* ---------- Ereignisse */
  root.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const id = Number(el.dataset.id);
    const u = users.find((x) => x.id === id);
    const v = vehicles.find((x) => x.id === id);
    switch (el.dataset.action) {
      case 'new-user': return newUser();
      case 'edit-user': return editUser(u);
      case 'reset-pw': return resetPassword(u);
      case 'tg-test':
        try {
          await api(`/users/${u.id}/telegram-test`, { method: 'POST' });
          toast('Testnachricht gesendet.', 'ok');
        } catch (ex) {
          toast(ex.message, 'error', 6000);
        }
        return;
      case 'toggle-user':
        if (u.active && !(await confirmDialog(`${u.display_name} deaktivieren? Die Person wird sofort abgemeldet.`, { okLabel: 'Deaktivieren', danger: true }))) return;
        return patchUser(u, { active: !u.active }, u.active ? 'Benutzer deaktiviert.' : 'Benutzer aktiviert.');
      case 'new-vehicle': return vehicleDialog(null);
      case 'import-fleet': return importFleetDialog();
      case 'edit-vehicle': return vehicleDialog(v);
      case 'toggle-vehicle':
        try {
          await api(`/vehicles/${v.id}`, { method: 'PATCH', body: { active: !v.active } });
          toast(v.active ? 'Fahrzeug deaktiviert.' : 'Fahrzeug aktiviert.', 'ok');
        } catch (ex) {
          toast(ex.message, 'error');
        }
        return loadVehicles();
      default:
    }
  });

  root.addEventListener('change', async (e) => {
    const meister = e.target.closest('[data-meister]');
    if (meister) {
      const mu = users.find((x) => x.id === Number(meister.dataset.meister));
      await patchUser(mu, { is_meister: meister.checked },
        meister.checked ? `${mu.display_name} ist Werkstattmeister / Vertretung.` : `${mu.display_name} ordnet nicht mehr zu.`);
      return;
    }
    const sel = e.target.closest('[data-role-select]');
    if (!sel) return;
    const u = users.find((x) => x.id === Number(sel.dataset.roleSelect));
    await patchUser(u, { role: sel.value }, `Rolle geändert: ${labelOf(ROLES, sel.value)}.`);
  });

  async function apply(r) {
    section = SECTIONS.some((s) => s.key === r.parts[1]) ? r.parts[1] : 'benutzer';
    renderNav();
    setHtml(body, html`<p class="loading">Wird geladen …</p>`);
    try {
      if (section === 'benutzer') await loadUsers();
      else await loadVehicles();
    } catch (e) {
      setHtml(body, html`<div class="card empty"><p>${e.message}</p></div>`);
    }
  }

  await apply(route);
  return { update: apply, unmount: () => document.removeEventListener('click', onTelegramClick) };
}
