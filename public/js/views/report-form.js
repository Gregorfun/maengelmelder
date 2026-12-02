// Fahrer-App: Mangel melden (mobile-first). Mit ctx.guest ohne Anmeldung: Name (Pflicht) und Telefon statt Konto.
import { api, upload } from '../api.js';
import { AREAS, MAX_FILES, READINESS } from '../constants.js';
import { typeLabel } from '../components.js';
import { canScanQr, scanQr, shrinkImage, vehicleFromQr } from '../media.js';
import { $, $$, fmtSize, html, setHtml, store, toast } from '../util.js';

export async function mount(root, route, ctx) {
  const guest = Boolean(ctx.guest);
  const maxMb = ctx.config.max_upload_mb;
  const maxFiles = ctx.config.max_files || MAX_FILES;
  await canScanQr(); // lädt ggf. den QR-Decoder vor

  let selected = null;
  let attachments = []; // { id, original, prepared: Promise<File>, url, busy }
  let geo = null;
  let sending = false;
  let nextId = 1;

  /** Fahrzeug über QR-Inhalt/Nummer oder Kennzeichen suchen (keine Fahrzeugliste mehr). */
  async function findVehicle(value, { plate = false } = {}) {
    const q = String(value || '').trim();
    if (!q) return null;
    try {
      const base = guest ? '/reports/public/vehicle' : '/vehicles/lookup';
      const { vehicle } = await api(`${base}?${plate ? 'kennzeichen' : 'nr'}=${encodeURIComponent(q)}`);
      return vehicle.active ? vehicle : null;
    } catch {
      return null;
    }
  }

  function renderForm() {
    setHtml(root, html`
      <section class="page narrow">
        <h1>Mangel melden</h1>
        ${guest ? html`<p class="small muted">Ohne Anmeldung · <a href="#/anmelden">Anmelden</a> (Werkstatt, Dispo, Verwaltung)</p>` : ''}
        <form id="report-form" novalidate>
          ${guest ? html`<fieldset class="step">
            <legend>Wer meldet?</legend>
            <div class="grid2">
              <label class="field"><span>Ihr Name *</span>
                <input name="reporter_name" maxlength="80" autocomplete="name" required placeholder="Vor- und Nachname" value="${store.get('mm_reporter_name', '')}"></label>
              <label class="field"><span>Telefon für Rückfragen</span>
                <input name="reporter_phone" type="tel" maxlength="40" autocomplete="tel" placeholder="freiwillig" value="${store.get('mm_reporter_phone', '')}"></label>
            </div>
            <label class="hp" aria-hidden="true">Website <input name="website" tabindex="-1" autocomplete="off"></label>
          </fieldset>` : ''}
          <fieldset class="step">
            <legend><span class="step-no">1</span> Fahrzeug</legend>
            <div id="vehicle-box"></div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">2</span> Betroffene Bereiche <small>(Mehrfachauswahl)</small></legend>
            <div class="chips">
              ${AREAS.map((a) => html`<label class="chip"><input type="checkbox" name="areas" value="${a.key}"><span>${a.label}</span></label>`)}
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">3</span> Einsatzbereitschaft</legend>
            <div class="ready-options">
              ${READINESS.map((r) => {
                const locked = r.key === 'nicht' && !ctx.has('melden_nicht_einsatzbereit');
                return html`<label class="ready-opt ready-${r.color}${locked ? ' locked' : ''}">
                <input type="radio" name="readiness" value="${r.key}" ${locked ? 'disabled' : ''}>
                <span><i class="dot"></i><span class="t">${r.label}${locked ? html` <small class="lock">🔒 nur Werkstatt</small>` : ''}</span>
                  <span class="d">${locked ? 'Setzt die Werkstatt nach Prüfung. Bei Gefahr sofort die Werkstatt anrufen.' : r.desc}</span></span>
              </label>`;
              })}
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">4</span> Beschreibung</legend>
            <label class="field"><span class="sr-only">Beschreibung</span>
              <textarea name="description" rows="4" maxlength="4000" placeholder="Was ist passiert? Was fällt auf? Seit wann?"></textarea>
            </label>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">5</span> Fotos / Videos <small>(max. ${maxFiles})</small></legend>
            <div class="file-buttons">
              <label class="btn btn-lg"><input class="visually-hidden" type="file" accept="image/*" capture="environment" data-files>📷 Foto aufnehmen</label>
              <label class="btn btn-lg"><input class="visually-hidden" type="file" accept="image/*,video/*" multiple data-files>🖼️ Datei wählen</label>
            </div>
            <div id="previews" class="thumbs"></div>
            <p class="muted small">Bilder und Videos, höchstens ${maxMb} MB je Datei. Fotos werden vor dem Senden verkleinert.</p>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">6</span> Kilometerstand / Betriebsstunden</legend>
            <div class="grid2">
              <label class="field"><span>km-Stand</span>
                <input name="odometer_km" type="number" inputmode="numeric" min="0" step="1" placeholder="z. B. 184500"></label>
              <label class="field"><span>Betriebsstunden</span>
                <input name="operating_hours" type="number" inputmode="decimal" min="0" step="0.1" placeholder="z. B. 12450"></label>
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">7</span> Standort</legend>
            <label class="field"><span class="sr-only">Standort</span>
              <input name="location_text" maxlength="300" placeholder="z. B. Baustelle Hafenstraße, Betriebshof"></label>
            <div class="row">
              <button type="button" class="btn" data-action="geo">📍 Aktuellen Standort übernehmen</button>
              <span id="geo-status" class="muted small"></span>
            </div>
          </fieldset>

          <p class="form-error" role="alert" hidden></p>
          <div class="submit-bar">
            <progress class="upload-progress" max="1" value="0" hidden></progress>
            <button class="btn btn-primary btn-lg btn-block" type="submit">Meldung senden</button>
          </div>
        </form>
      </section>`);
    renderVehicle();
    renderPreviews();
  }

  function renderVehicle() {
    const box = $('#vehicle-box', root);
    if (selected) {
      setHtml(box, html`<div class="veh-selected">
        <span class="veh-no">${selected.number}</span>
        <div class="grow"><div class="veh-name">${selected.name}</div>
          <div class="muted small">${typeLabel(selected.type)}${selected.plate ? html` · ${selected.plate}` : ''}</div></div>
        <button type="button" class="btn" data-action="change-vehicle">Ändern</button>
      </div>`);
      return;
    }
    setHtml(box, html`
      <div class="veh-pick">
        <button type="button" class="btn btn-primary btn-lg btn-block" data-action="scan-form">📷 QR-Code am Fahrzeug scannen</button>
        <div class="veh-or"><span>oder</span></div>
        <div class="veh-plate-form">
          <label class="field grow"><span>Kennzeichen oder ID-Nr. eingeben</span>
            <input type="text" data-plate maxlength="20" autocapitalize="characters" autocomplete="off" spellcheck="false"
              placeholder="z. B. SO-FB 4004 / 1036" enterkeyhint="search"></label>
          <button type="button" class="btn" data-action="plate">Übernehmen</button>
        </div>
        <p class="small muted">Die Fahrzeugauswahl erfolgt nur über den QR-Code, das Kennzeichen oder die ID-Nr. des Fahrzeugs.</p>
      </div>`);
  }

  function renderPreviews() {
    const box = $('#previews', root);
    if (!box) return;
    setHtml(box, attachments.map((a) => {
      const video = a.original.type.startsWith('video/');
      return html`<div class="thumb" data-lb data-src="${a.url}" data-mime="${a.original.type}" title="${a.original.name}">
        ${video ? html`<video src="${a.url}" muted playsinline preload="metadata"></video><span class="thumb-play">▶</span>`
          : html`<img src="${a.url}" alt="${a.original.name}">`}
        ${a.busy ? html`<span class="thumb-busy">verkleinere …</span>` : ''}
        <button type="button" class="thumb-remove" data-action="remove-file" data-id="${a.id}" aria-label="Datei entfernen">×</button>
      </div>`;
    }));
  }

  function addFiles(fileList) {
    for (const file of fileList) {
      if (attachments.length >= maxFiles) {
        toast(`Höchstens ${maxFiles} Dateien pro Meldung.`, 'error');
        break;
      }
      if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
        toast(`„${file.name}“ ist kein Bild oder Video.`, 'error');
        continue;
      }
      if (file.type.startsWith('video/') && file.size > maxMb * 1024 * 1024) {
        toast(`„${file.name}“ ist zu groß (${fmtSize(file.size)}, max. ${maxMb} MB).`, 'error', 5000);
        continue;
      }
      const a = { id: nextId++, original: file, url: URL.createObjectURL(file), busy: file.type.startsWith('image/') };
      a.prepared = shrinkImage(file).finally(() => {
        a.busy = false;
        renderPreviews();
      });
      attachments.push(a);
    }
    renderPreviews();
  }

  function selectVehicle(v) {
    selected = v;
    store.remove('mm_pending_vehicle', 'session');
    renderVehicle();
  }

  function showError(msg) {
    const err = $('.form-error', root);
    err.textContent = msg;
    err.hidden = false;
    err.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function submit(form) {
    if (sending) return;
    $('.form-error', root).hidden = true;
    const areas = $$('input[name=areas]:checked', form).map((i) => i.value);
    const readiness = form.querySelector('input[name=readiness]:checked')?.value;
    const description = form.description.value.trim();
    const reporterName = guest ? form.reporter_name.value.trim() : '';
    if (guest && reporterName.length < 2) {
      form.reporter_name.focus();
      return showError('Bitte Ihren Namen angeben – die Werkstatt muss wissen, wer gemeldet hat.');
    }
    if (!selected) return showError('Bitte zuerst das Fahrzeug auswählen.');
    if (!areas.length) return showError('Bitte mindestens einen betroffenen Bereich auswählen.');
    if (!readiness) return showError('Bitte die Einsatzbereitschaft angeben.');
    if (description.length < 3) return showError('Bitte den Mangel kurz beschreiben.');

    sending = true;
    const btn = $('[type=submit]', form);
    const bar = $('progress', form);
    btn.disabled = true;
    btn.textContent = 'Wird vorbereitet …';
    try {
      const files = await Promise.all(attachments.map((a) => a.prepared));
      const tooBig = files.find((f) => f.size > maxMb * 1024 * 1024);
      if (tooBig) throw new Error(`„${tooBig.name}“ ist zu groß (${fmtSize(tooBig.size)}, max. ${maxMb} MB).`);

      const fd = new FormData();
      fd.set('vehicle_id', String(selected.id));
      for (const a of areas) fd.append('areas', a);
      fd.set('readiness', readiness);
      fd.set('description', description);
      fd.set('odometer_km', form.odometer_km.value);
      fd.set('operating_hours', form.operating_hours.value);
      fd.set('location_text', form.location_text.value.trim());
      if (geo) {
        fd.set('latitude', String(geo.lat));
        fd.set('longitude', String(geo.lng));
      }
      for (const f of files) fd.append('files', f, f.name);
      if (guest) {
        fd.set('reporter_name', reporterName);
        fd.set('reporter_phone', form.reporter_phone.value.trim());
        fd.set('website', form.website.value);
        store.set('mm_reporter_name', reporterName);
        store.set('mm_reporter_phone', form.reporter_phone.value.trim());
      }

      bar.hidden = files.length === 0;
      btn.textContent = 'Wird gesendet …';
      const data = await upload(guest ? '/reports/public' : '/reports', fd, (p) => {
        bar.value = p;
        btn.textContent = `Wird gesendet … ${Math.round(p * 100)} %`;
      });
      showSuccess(data.report);
    } catch (e) {
      showError(e.message);
      btn.disabled = false;
      btn.textContent = 'Erneut senden';
      bar.hidden = true;
    } finally {
      sending = false;
    }
  }

  function showSuccess(report) {
    for (const a of attachments) URL.revokeObjectURL(a.url);
    attachments = [];
    geo = null;
    setHtml(root, html`<section class="page narrow">
      <div class="card success-card">
        <div class="big">✅</div>
        <p>Ihre Meldung wurde an die Werkstatt gesendet.</p>
        <p class="nr">${report.number}</p>
        <p class="muted">${report.vehicle.number} · ${report.vehicle.name}</p>
        <div class="stack">
          <button class="btn btn-primary btn-lg btn-block" data-action="again">Weitere Meldung erfassen</button>
          ${guest ? html`<p class="small muted">Bitte die Nummer notieren, falls Sie bei der Werkstatt nachfragen.</p>`
            : html`<a class="btn btn-lg btn-block" href="#/meine">Meine Meldungen ansehen</a>`}
        </div>
      </div>
    </section>`);
  }

  function locate() {
    const status = $('#geo-status', root);
    if (!navigator.geolocation) {
      status.textContent = 'Standortbestimmung wird von diesem Gerät nicht unterstützt.';
      return;
    }
    status.textContent = 'Standort wird ermittelt …';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        geo = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        status.textContent = `Position erfasst (± ${Math.round(pos.coords.accuracy)} m)`;
      },
      (err) => {
        geo = null;
        status.textContent = err.code === 1
          ? 'Zugriff auf den Standort wurde verweigert.'
          : 'Standort konnte nicht ermittelt werden (ggf. HTTPS nötig).';
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  }

  // ---------- Ereignisse
  root.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    if (action === 'change-vehicle') {
      selected = null;
      renderVehicle();
    } else if (action === 'plate') {
      choosePlate();
    } else if (action === 'scan-form') {
      const number = vehicleFromQr(await scanQr());
      if (!number) return;
      const v = (await findVehicle(number)) || (await findVehicle(number, { plate: true }));
      if (v) selectVehicle(v);
      else toast(`Fahrzeug „${number}“ ist nicht bekannt oder nicht aktiv.`, 'error');
    } else if (action === 'remove-file') {
      e.stopPropagation();
      const id = Number(el.dataset.id);
      const a = attachments.find((x) => x.id === id);
      if (a) URL.revokeObjectURL(a.url);
      attachments = attachments.filter((x) => x.id !== id);
      renderPreviews();
    } else if (action === 'geo') locate();
    else if (action === 'again') {
      selected = null;
      renderForm();
      window.scrollTo(0, 0);
    }
  });

  async function choosePlate() {
    const input = $('[data-plate]', root);
    const value = input?.value.trim();
    if (!value) {
      toast('Bitte das Kennzeichen oder die ID-Nr. eingeben.', 'error');
      input?.focus();
      return;
    }
    // erst als ID-Nr., dann als Kennzeichen suchen
    const v = (await findVehicle(value)) || (await findVehicle(value, { plate: true }));
    if (v) selectVehicle(v);
    else toast(`Kein aktives Fahrzeug mit Kennzeichen oder ID-Nr. „${value}“ gefunden. Bitte vollständig eingeben oder den QR-Code scannen.`, 'error', 5000);
  }

  // Enter im Kennzeichenfeld darf das Formular nicht absenden
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-plate]')) {
      e.preventDefault();
      choosePlate();
    }
  });

  root.addEventListener('change', (e) => {
    const errBox = $('.form-error', root);
    if (errBox) errBox.hidden = true;
    if (e.target.matches('[data-files]')) {
      addFiles([...e.target.files]);
      e.target.value = '';
    }
  });

  root.addEventListener('submit', (e) => {
    e.preventDefault();
    submit(e.target);
  });

  // ---------- Start
  renderForm();
  const pending = store.get('mm_pending_vehicle', null, 'session');
  if (pending) {
    const v = await findVehicle(pending);
    if (v) selectVehicle(v);
    else {
      store.remove('mm_pending_vehicle', 'session');
      toast(`Fahrzeug „${pending}“ ist nicht bekannt oder nicht aktiv.`, 'error', 5000);
    }
  }

  // Aufruf von der Fahrzeugseite: #/melden?fahrzeug=<id>
  async function preselectFromRoute(r) {
    const vid = Number(r.params.get('fahrzeug'));
    if (!vid || selected?.id === vid) return;
    if (guest) return;
    try {
      const { vehicle } = await api(`/vehicles/${vid}/status`);
      if (vehicle?.active !== false) selectVehicle(vehicle);
    } catch { /* unbekannt – Auswahl bleibt leer */ }
  }
  await preselectFromRoute(route);

  return {
    update: preselectFromRoute, // gleiche Seite – Formular bleibt erhalten
    unmount() {
      for (const a of attachments) URL.revokeObjectURL(a.url);
    },
  };
}
