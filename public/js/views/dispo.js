// Dispo-Bereich (aus der Werkstatt-Plattform übernommen):
//   #/dispo                  aktive Mängelberichte          #/dispo/abgeschlossen   erledigt/zurückgezogen
//   #/dispo/<id>             Bericht mit Terminen           #/dispo/neu/<fahrzeugId> Bericht erstellen (Werkstatt)
import { api, ApiError } from '../api.js';
import { APPOINTMENT_STATUS, DISPO_STATUS, find } from '../constants.js';
import { orderStatusBadge } from '../components.js';
import { confirmDialog } from '../dialog.js';
import { $, fmtDateTime, html, setHtml, toast, todayYmd } from '../util.js';

const HEADER = [
  ['datum', 'Datum'], ['name', 'Name'], ['typ', 'Typ'], ['kennzeichen', 'Kennzeichen'], ['id_nr', 'ID.-Nr.'],
  ['km_stand', 'KM-Stand'], ['betr_std_ow', 'Betr.-Std. OW'], ['betr_std_uw', 'Betr.-Std. UW'],
  ['hu', 'HU'], ['sp', 'SP'], ['uvv', 'UVV'], ['anschlagmittel', 'Anschlagmittel'],
];

const statusBadge = (list, key) => {
  const s = find(list, key);
  return s ? html`<span class="badge badge-${s.color}">${s.label}</span>` : '';
};
const addDays = (ymd, n) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** PDF per POST holen und herunterladen (fetch, weil die API JSON erwartet). */
async function downloadPdf(path, body, filename) {
  const res = await fetch(`/api${path}`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/pdf' }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = `PDF konnte nicht erzeugt werden (${res.status}).`;
    try {
      msg = (await res.json()).error || msg;
    } catch { /* leer */ }
    throw new ApiError(msg, res.status);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function mount(root, route, ctx) {
  const isWorkshop = ctx.user.perms.includes('dispo_werkstatt');
  const isDispo = ctx.user.perms.includes('dispo_termine');
  let current = null; // geladener Bericht (Detail) oder Formulardaten

  let listMode = null; // 'aktiv' | 'abgeschlossen', solange die Liste angezeigt wird (aktualisiert sich selbst)
  async function apply(r) {
    const [, a, b] = r.parts;
    listMode = null;
    setHtml(root, html`<p class="loading">Wird geladen …</p>`);
    try {
      if (a === 'neu' && b) {
        if (!isWorkshop) throw new Error('Mängelberichte erstellt die Werkstatt.');
        await renderForm(Number(b));
      } else if (a && /^\d+$/.test(a)) await renderDetail(Number(a));
      else {
        await renderList(a === 'abgeschlossen');
        listMode = a === 'abgeschlossen' ? 'abgeschlossen' : 'aktiv';
      }
    } catch (e) {
      setHtml(root, html`<section class="page"><div class="card empty"><p>${e.message}</p><a class="btn" href="#/dispo">Zur Übersicht</a></div></section>`);
    }
  }

  /* ------------------------------------------------------------ Liste */

  async function renderList(done) {
    const { requests } = await api(`/dispo${done ? '?status=abgeschlossen' : ''}`);
    setHtml(root, html`<section class="page wide">
      <div class="page-head"><h1>Dispo – Mängelberichte</h1>
        <a class="btn" href="#/kalender">📅 Kalender</a></div>
      <nav class="subtabs"><a href="#/dispo" class="${done ? '' : 'active'}">Aktiv</a><a href="#/dispo/abgeschlossen" class="${done ? 'active' : ''}">Abgeschlossen</a></nav>
      ${requests.length ? html`<div class="table-wrap"><table class="data responsive">
        <thead><tr><th>Fahrzeug</th><th>Übergeben</th><th>Dauer</th><th>Termin</th><th>Status</th></tr></thead>
        <tbody>${requests.map((q) => html`<tr class="clickable" data-href="#/dispo/${q.id}">
          <td data-label="Fahrzeug"><strong>${q.vehicle.number}</strong> ${q.vehicle.name}<div class="small muted">${q.vehicle.plate}</div></td>
          <td data-label="Übergeben">${fmtDateTime(q.created_at)}<div class="small muted">${q.created_by}</div></td>
          <td data-label="Dauer">${q.duration}</td>
          <td data-label="Termin">${q.confirmed ? html`<strong>${q.confirmed.period}</strong>`
            : q.pending ? html`<span class="badge badge-orange">${q.pending} Vorschlag${q.pending > 1 ? 'e' : ''}</span>` : html`<span class="muted">noch keiner</span>`}</td>
          <td data-label="Status">${statusBadge(DISPO_STATUS, q.status)}</td></tr>`)}</tbody></table></div>`
        : html`<div class="card empty"><p>${done ? 'Keine abgeschlossenen Berichte.' : 'Keine offenen Mängelberichte.'}</p>
          ${isWorkshop && !done ? html`<p class="muted">Ein Bericht wird in der Fahrzeugakte über „Mängelbericht für die Dispo“ erstellt.</p>` : ''}</div>`}
    </section>`);
  }

  /* ------------------------------------------------------------ Detail */

  async function renderDetail(requestId) {
    const { request: q } = await api(`/dispo/${requestId}`);
    current = q;
    const open = q.status === 'offen' || q.status === 'terminiert';
    setHtml(root, html`<section class="page wide">
      <p><a href="#/dispo">← Alle Mängelberichte</a></p>
      <div class="page-head"><h1>Mängelbericht ${q.vehicle.number} <small class="muted">${q.vehicle.name}</small></h1>
        <div class="row">${statusBadge(DISPO_STATUS, q.status)}
          <a class="btn" href="/api/dispo/${q.id}/pdf" target="_blank" rel="noopener">📄 PDF</a></div></div>
      <div class="grid-2">
        <section class="card">
          <h2>Bericht</h2>
          <dl class="kv">
            <dt>Übergeben</dt><dd>${fmtDateTime(q.created_at)} von ${q.created_by}</dd>
            <dt>Geschätzte Dauer</dt><dd><strong>${q.duration}</strong></dd>
            ${q.note ? html`<dt>Hinweis</dt><dd>${q.note}</dd>` : ''}
            ${HEADER.filter(([k]) => q.header[k]).map(([k, label]) => html`<dt>${label}</dt><dd>${q.header[k]}</dd>`)}
            ${q.photo_count ? html`<dt>Fotos</dt><dd>${q.photo_count} im PDF</dd>` : ''}
          </dl>
          <h3>Mängel</h3>
          <div class="pre">${q.body}</div>
          ${q.reports.length ? html`<h3>Zugehörige Meldungen</h3><ul class="plain">${q.reports.map((rep) => html`<li>
            <strong>${rep.number}</strong> ${rep.order ? html`· Auftrag ${isWorkshop ? html`<a href="#/fahrzeug/${q.vehicle.id}/auftrag/${rep.order.id}">${rep.order.number}</a>` : rep.order.number} ${orderStatusBadge(rep.order.status)}` : html`· <span class="muted">noch ohne Auftrag</span>`}</li>`)}</ul>` : ''}
          ${isWorkshop ? html`<div class="row wrap">
            ${open ? html`<button class="btn" data-status="erledigt">✔ Als erledigt markieren</button>
              <button class="btn" data-status="zurueckgezogen">Zurückziehen</button>`
              : html`<button class="btn" data-status="offen">Wieder öffnen</button>`}
            <a class="btn" href="#/fahrzeug/${q.vehicle.id}">📁 Fahrzeugakte</a></div>` : ''}
        </section>
        <section class="card">
          <h2>Reparaturtermin</h2>
          ${q.appointments.length ? html`<ul class="appt-list">${q.appointments.map((a) => html`<li class="appt appt-${a.status}">
            <div><strong>${a.period}</strong> ${statusBadge(APPOINTMENT_STATUS, a.status)}</div>
            ${a.note ? html`<div class="small">${a.note}</div>` : ''}
            <div class="small muted">vorgeschlagen von ${a.created_by_name}, ${fmtDateTime(a.created_at)}${a.decided_by_name ? html` · ${a.status === 'bestaetigt' ? 'bestätigt' : 'abgelehnt'} von ${a.decided_by_name}` : ''}</div>
            <div class="row">
              ${isWorkshop && a.status === 'vorschlag' ? html`<button class="btn btn-sm btn-primary" data-appt="${a.id}" data-act="bestaetigen">Bestätigen</button>
                <button class="btn btn-sm" data-appt="${a.id}" data-act="ablehnen">Ablehnen</button>` : ''}
              ${isWorkshop && a.status === 'bestaetigt' && open ? html`<button class="btn btn-sm" data-appt="${a.id}" data-act="ablehnen">Termin absagen</button>` : ''}
              ${isDispo && a.status === 'vorschlag' ? html`<button class="btn btn-sm" data-appt="${a.id}" data-act="zurueckziehen">Vorschlag zurückziehen</button>` : ''}
            </div></li>`)}</ul>`
            : html`<p class="muted">Noch kein Terminvorschlag.</p>`}
          ${isWorkshop && !isDispo ? html`<p class="small muted">Termine schlägt die Dispo vor. Ein bestätigter Termin wird zum voraussichtlichen Reparaturtermin der Aufträge – den sehen die Fahrer beim Scan.</p>` : ''}
          ${isDispo && open ? html`<form class="stack" data-form="propose">
            <h3>Termin vorschlagen</h3>
            <div class="grid-2">
              <label class="field"><span>Beginn</span><input type="date" name="start_date" value="${addDays(todayYmd(), 1)}" required></label>
              <label class="field"><span>Ende (leer = nach Dauer)</span><input type="date" name="end_date"></label>
              <label class="field"><span>Uhrzeit von (optional)</span><input type="time" name="start_time"></label>
              <label class="field"><span>bis (optional)</span><input type="time" name="end_time"></label>
            </div>
            <label class="field"><span>Hinweis (optional)</span><input name="note" maxlength="500"></label>
            <button class="btn btn-primary" type="submit">Vorschlagen</button>
          </form>` : ''}
        </section>
      </div>
    </section>`);
  }

  /* ------------------------------------------------------------ Formular (Werkstatt) */

  async function renderForm(vehicleId) {
    const f = await api(`/dispo/form/${vehicleId}`);
    current = f;
    const v = f.vehicle;
    const subject = `Mängelbericht ${v.number}${v.plate ? ` – ${v.plate}` : ''}`;
    const mailBody = `Hallo,\n\nim Anhang der Mängelbericht zu ${v.number}${v.plate ? ` (${v.plate})` : ''}.\n\nViele Grüße\n${ctx.user.display_name}`;
    setHtml(root, html`<section class="page wide">
      <p><a href="#/fahrzeug/${v.id}">← Fahrzeugakte ${v.number}</a></p>
      <div class="page-head"><h1>Mängelbericht für die Dispo – ${v.number} <small class="muted">${v.name}</small></h1></div>
      ${f.active_requests.length ? html`<p class="notice">Für dieses Fahrzeug liegt schon ein aktiver Bericht bei der Dispo:
        ${f.active_requests.map((x) => html`<a href="#/dispo/${x.id}">Bericht ${x.id}</a> `)}</p>` : ''}
      <p class="muted">${f.reports.length ? `Vorausgefüllt aus ${f.reports.length} offenen Meldung${f.reports.length === 1 ? '' : 'en'}. Alle Felder lassen sich ändern; an den Meldungen selbst ändert das nichts.`
        : 'Zu diesem Fahrzeug gibt es keine offenen Meldungen. Der Bericht kann trotzdem von Hand ausgefüllt werden.'}</p>
      <form class="card stack" data-form="report">
        <div class="grid-4">${HEADER.map(([k, label]) => html`<label class="field"><span>${label}</span><input name="h_${k}" value="${f.header[k] || ''}" maxlength="200"></label>`)}</div>
        <label class="field"><span>Mängel</span><textarea name="body" rows="12" maxlength="20000">${f.body}</textarea></label>
        ${f.photos.length ? html`<fieldset class="photo-choice"><legend>Fotos in den Bericht aufnehmen (je Foto eine eigene Seite im PDF)</legend>
          <div class="photo-grid">${f.photos.map((p) => html`<label class="photo-option"><input type="checkbox" name="photo" value="${p.id}">
            <img src="/api/files/${encodeURIComponent(p.id)}" alt="Foto zu ${p.report}" loading="lazy"><span>${p.report}</span></label>`)}</div></fieldset>` : ''}
        <h2>An die Dispo übergeben</h2>
        <div class="grid-3">
          <label class="field"><span>Geschätzte Reparaturdauer in Tagen</span><input name="duration_days" inputmode="decimal" placeholder="z. B. 1 oder 0,5" maxlength="6" value="${f.duration_days != null ? String(f.duration_days).replace('.', ',') : ''}"></label>
          <label class="field"><span>bei Bedarf Stunden</span><input name="duration_hours" inputmode="decimal" placeholder="z. B. 3" maxlength="6" value="${f.duration_hours != null ? String(f.duration_hours).replace('.', ',') : ''}"></label>
          <label class="field"><span>Hinweis für die Dispo</span><input name="note" maxlength="500"></label>
        </div>
        <div class="row wrap">
          <button class="btn btn-primary" type="submit" name="act" value="handover">An Dispo übergeben</button>
          <button class="btn" type="submit" name="act" value="pdf">Nur PDF herunterladen</button>
          <a class="btn" href="mailto:${f.dispo_email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(mailBody)}">✉ Mail an ${f.dispo_email || 'die Dispo'} öffnen</a>
        </div>
        <p class="small muted">Übergeben: Die Dispo sieht den Bericht im Mängelmelder, bekommt eine Telegram-Nachricht (falls verknüpft) und schlägt einen Termin vor.
          Alternativ das PDF herunterladen und an die Mail anhängen.</p>
      </form>
    </section>`);
  }

  function formPayload(form) {
    const fd = new FormData(form);
    const header = Object.fromEntries(HEADER.map(([k]) => [k, String(fd.get(`h_${k}`) || '')]));
    const dec = (v) => {
      const s = String(v || '').trim().replace(',', '.');
      return s ? Number(s) : null;
    };
    return {
      vehicle_id: current.vehicle.id,
      header,
      body: String(fd.get('body') || ''),
      attachment_ids: fd.getAll('photo'),
      duration_days: dec(fd.get('duration_days')),
      duration_hours: dec(fd.get('duration_hours')),
      note: String(fd.get('note') || ''),
    };
  }

  /* ------------------------------------------------------------ Ereignisse */

  root.addEventListener('click', async (e) => {
    const row = e.target.closest('tr[data-href]');
    if (row) {
      location.hash = row.dataset.href;
      return;
    }
    const st = e.target.closest('[data-status]');
    if (st && current?.id) {
      const labels = { erledigt: 'als erledigt markieren', zurueckgezogen: 'zurückziehen', offen: 'wieder öffnen' };
      if (st.dataset.status !== 'offen' && !(await confirmDialog(`Bericht ${labels[st.dataset.status]}?`))) return;
      try {
        await api(`/dispo/${current.id}/status`, { method: 'POST', body: { status: st.dataset.status } });
        toast('Gespeichert.', 'ok');
        ctx.refreshBadges?.();
        await renderDetail(current.id);
      } catch (ex) {
        toast(ex.message, 'error', 5000);
      }
      return;
    }
    const ap = e.target.closest('[data-appt]');
    if (ap) {
      const act = ap.dataset.act;
      if (act !== 'bestaetigen' && !(await confirmDialog(act === 'zurueckziehen' ? 'Vorschlag zurückziehen?' : 'Termin ablehnen?', { danger: true }))) return;
      ap.disabled = true;
      try {
        const res = await api(`/dispo/appointments/${ap.dataset.appt}`, { method: 'POST', body: { action: act } });
        toast(act === 'bestaetigen'
          ? `Termin bestätigt${res.orders_updated ? ` – bei ${res.orders_updated} Auftrag/Aufträgen als voraussichtlicher Termin eingetragen` : ''}.`
          : 'Gespeichert.', 'ok', 5000);
        ctx.refreshBadges?.();
        await renderDetail(current.id);
      } catch (ex) {
        toast(ex.message, 'error', 5000);
        ap.disabled = false;
      }
    }
  });

  root.addEventListener('submit', async (e) => {
    const form = e.target;
    e.preventDefault();
    const btn = e.submitter;
    if (btn) btn.disabled = true;
    try {
      if (form.dataset.form === 'propose') {
        const fd = new FormData(form);
        await api(`/dispo/${current.id}/appointments`, { method: 'POST', body: Object.fromEntries(fd) });
        toast('Termin vorgeschlagen – die Werkstatt wird benachrichtigt.', 'ok');
        ctx.refreshBadges?.();
        await renderDetail(current.id);
      } else if (form.dataset.form === 'report') {
        const payload = formPayload(form);
        if (btn?.value === 'pdf') {
          await downloadPdf('/dispo/pdf', payload, `Maengelbericht_${current.vehicle.number}_${todayYmd()}.pdf`);
        } else {
          const { request } = await api('/dispo', { method: 'POST', body: payload });
          toast('An die Dispo übergeben.', 'ok');
          location.hash = `#/dispo/${request.id}`;
        }
      }
    } catch (ex) {
      toast(ex.message, 'error', 6000);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  await apply(route);
  // Liste alle 60 s neu laden, damit neue Berichte und Terminvorschläge ohne Klick erscheinen
  const timer = setInterval(() => {
    if (listMode && document.visibilityState === 'visible') renderList(listMode === 'abgeschlossen').catch(() => {});
  }, 60_000);
  return { update: apply, unmount: () => clearInterval(timer) };
}
