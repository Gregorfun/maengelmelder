// Dialog „Neues Fahrzeug“ / „Fahrzeug bearbeiten“ – genutzt in der Verwaltung und unter „Neue Fahrzeuge“.
import { api } from './api.js';
import { VEHICLE_TYPES } from './constants.js';
import { formDialog } from './dialog.js';
import { html } from './util.js';

/** Liefert die Antwort des Servers ({ vehicle, onboarding }) oder null bei Abbruch. */
export function editVehicleDialog(v = null) {
  return formDialog({
    title: v ? `Fahrzeug ${v.number} bearbeiten` : 'Neues Fahrzeug',
    okLabel: v ? 'Speichern' : 'Anlegen',
    content: html`
      <label class="field"><span>Interne Nr.</span><input name="number" value="${v?.number ?? ''}" maxlength="20" required placeholder="z. B. 1070"></label>
      <label class="field"><span>Bezeichnung</span><input name="name" value="${v?.name ?? ''}" maxlength="120" required placeholder="Hersteller und Typ, z. B. Liebherr LTM 1070-4.2"></label>
      <label class="field"><span>Kennzeichen</span><input name="plate" value="${v?.plate ?? ''}" maxlength="20" placeholder="z. B. SO-FB 1070"></label>
      <label class="field"><span>Typ</span><select name="type">${VEHICLE_TYPES.map((t) => html`<option value="${t.key}" ${v?.type === t.key ? html`selected` : ''}>${t.label}</option>`)}</select></label>
      <div class="grid2">
        <label class="field"><span>Fahrgestellnummer (FIN)</span><input name="vin" value="${v?.vin ?? ''}" maxlength="40"></label>
        <label class="field"><span>Baujahr</span><input name="year_built" type="number" min="1900" max="2100" value="${v?.year_built ?? ''}"></label>
      </div>
      <label class="field"><span>Standort</span><input name="location" value="${v?.location ?? ''}" maxlength="100" placeholder="z. B. Halle Nord"></label>
      <label class="field"><span>Notizen</span><textarea name="notes" rows="2" maxlength="2000">${v?.notes ?? ''}</textarea></label>
      ${v ? html`<p class="muted small">Achtung: Wird die Nummer geändert, passen bereits gedruckte QR-Aufkleber nicht mehr.</p>`
        : html`<p class="muted small">Nach dem Anlegen fragt die App nach den Unterlagen (Schaltplan, BMK-Listen, Fehlercodeliste, Anleitungen, Fahrzeugschein …) und liest sie ein wie bei den vorhandenen Fahrzeugen.</p>`}`,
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
}
