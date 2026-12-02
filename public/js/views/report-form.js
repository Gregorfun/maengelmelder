// Fahrer-App: Mangel melden (mobile-first). Mit ctx.guest ohne Anmeldung: Name (Pflicht) und Telefon statt Konto.
// Sprache wählbar oben rechts (Deutsch, Englisch, Türkisch, Polnisch) – siehe i18n.js.
import { api, upload } from '../api.js';
import { AREAS, MAX_FILES, READINESS } from '../constants.js';
import { LANGS, getLang, setLang, translator } from '../i18n.js';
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
  let t = translator();
  document.documentElement.lang = t.lang;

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

  function langSelect() {
    return html`<label class="lang-select"><span class="sr-only">${t('lang')}</span>
      <select data-lang aria-label="${t('lang')}">${LANGS.map((l) => html`<option value="${l.key}" ${l.key === t.lang ? 'selected' : ''}>${l.flag} ${l.label}</option>`)}</select></label>`;
  }

  function qrTexts() {
    return {
      title: t('qr_title'), ok: t('apply'), cancel: t('cancel'), close: t('close'), live: t('qr_live'), photoHint: t('qr_photo_hint'),
      photo: t('qr_photo'), manual: t('qr_manual'), manualPh: `${t('eg')} SO-FB 4004 / 1036`, manualErr: t('qr_manual_err'),
      reading: t('qr_reading'), none: t('qr_none'), photoFail: '', camFail: t('qr_cam_fail'),
    };
  }

  /** Sprache wechseln: Formular neu beschriften, Eingaben bleiben erhalten. */
  function switchLang(lang) {
    setLang(lang);
    t = translator(lang);
    document.documentElement.lang = t.lang;
    const form = $('#report-form', root);
    if (!form) {
      renderForm();
      return;
    }
    const values = [...form.elements].filter((el) => el.name && el.type !== 'file')
      .map((el) => ({ name: el.name, value: el.value, checked: el.checked, type: el.type }));
    const plate = $('[data-plate]', root)?.value || '';
    const geoText = $('#geo-status', root)?.textContent || '';
    renderForm();
    const f2 = $('#report-form', root);
    for (const v of values) {
      for (const el of f2.querySelectorAll(`[name="${CSS.escape(v.name)}"]`)) {
        if (el.type === 'checkbox' || el.type === 'radio') {
          if (el.value === v.value) el.checked = v.checked;
        } else el.value = v.value;
      }
    }
    if ($('[data-plate]', root)) $('[data-plate]', root).value = plate;
    if (geo) $('#geo-status', root).textContent = geoText;
  }

  function renderForm() {
    setHtml(root, html`
      <section class="page narrow">
        <div class="page-head report-head"><h1>${t('title')}</h1>${langSelect()}</div>
        ${guest ? html`<p class="small muted">${t('guest_note')} · <a href="#/anmelden">${t('login')}</a> ${t('login_hint')}</p>` : ''}
        <form id="report-form" novalidate>
          ${guest ? html`<fieldset class="step">
            <legend>${t('who')}</legend>
            <div class="grid2">
              <label class="field"><span>${t('name')}</span>
                <input name="reporter_name" maxlength="80" autocomplete="name" required placeholder="${t('name_ph')}" value="${store.get('mm_reporter_name', '')}"></label>
              <label class="field"><span>${t('phone')}</span>
                <input name="reporter_phone" type="tel" maxlength="40" autocomplete="tel" placeholder="${t('optional')}" value="${store.get('mm_reporter_phone', '')}"></label>
            </div>
            <label class="hp" aria-hidden="true">Website <input name="website" tabindex="-1" autocomplete="off"></label>
          </fieldset>` : ''}
          <fieldset class="step">
            <legend><span class="step-no">1</span> ${t('s_vehicle')}</legend>
            <div id="vehicle-box"></div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">2</span> ${t('s_areas')} <small>${t('multi')}</small></legend>
            <div class="chips">
              ${AREAS.map((a) => html`<label class="chip"><input type="checkbox" name="areas" value="${a.key}"><span>${t.area(a.key, a.label)}</span></label>`)}
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">3</span> ${t('s_ready')}</legend>
            <div class="ready-options">
              ${READINESS.map((r) => {
                const locked = r.key === 'nicht' && !ctx.has('melden_nicht_einsatzbereit');
                return html`<label class="ready-opt ready-${r.color}${locked ? ' locked' : ''}">
                <input type="radio" name="readiness" value="${r.key}" ${locked ? 'disabled' : ''}>
                <span><i class="dot"></i><span class="t">${t.ready(r.key, r.label)}${locked ? html` <small class="lock">🔒 ${t('only_ws')}</small>` : ''}</span>
                  <span class="d">${locked ? t('locked_desc') : t.readyDesc(r.key, r.desc)}</span></span>
              </label>`;
              })}
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">4</span> ${t('s_desc')}</legend>
            <label class="field"><span class="sr-only">${t('s_desc')}</span>
              <textarea name="description" rows="4" maxlength="4000" placeholder="${t('desc_ph')}"></textarea>
            </label>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">5</span> ${t('s_media')} <small>(${t('max_n', { n: maxFiles })})</small></legend>
            <div class="file-buttons">
              <label class="btn btn-lg"><input class="visually-hidden" type="file" accept="image/*" capture="environment" data-files>📷 ${t('take_photo')}</label>
              <label class="btn btn-lg"><input class="visually-hidden" type="file" accept="image/*,video/*" multiple data-files>🖼️ ${t('choose_file')}</label>
            </div>
            <div id="previews" class="thumbs"></div>
            <p class="muted small">${t('media_hint', { mb: maxMb })}</p>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">6</span> ${t('s_km')}</legend>
            <div class="grid2">
              <label class="field"><span>${t('km')}</span>
                <input name="odometer_km" type="number" inputmode="numeric" min="0" step="1" placeholder="${t('eg')} 184500"></label>
              <label class="field"><span>${t('hours')}</span>
                <input name="operating_hours" type="number" inputmode="decimal" min="0" step="0.1" placeholder="${t('eg')} 12450"></label>
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step-no">7</span> ${t('s_loc')}</legend>
            <label class="field"><span class="sr-only">${t('s_loc')}</span>
              <input name="location_text" maxlength="300" placeholder="${t('loc_ph')}"></label>
            <div class="row">
              <button type="button" class="btn" data-action="geo">📍 ${t('geo_btn')}</button>
              <span id="geo-status" class="muted small"></span>
            </div>
          </fieldset>

          <p class="form-error" role="alert" hidden></p>
          <div class="submit-bar">
            <progress class="upload-progress" max="1" value="0" hidden></progress>
            <button class="btn btn-primary btn-lg btn-block" type="submit">${t('send')}</button>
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
          <div class="muted small">${t.type(selected.type)}${selected.plate ? html` · ${selected.plate}` : ''}</div></div>
        <button type="button" class="btn" data-action="change-vehicle">${t('change')}</button>
      </div>`);
      return;
    }
    setHtml(box, html`
      <div class="veh-pick">
        <button type="button" class="btn btn-primary btn-lg btn-block" data-action="scan-form">📷 ${t('scan_btn')}</button>
        <div class="veh-or"><span>${t('or')}</span></div>
        <div class="veh-plate-form">
          <label class="field grow"><span>${t('plate_label')}</span>
            <input type="text" data-plate maxlength="20" autocapitalize="characters" autocomplete="off" spellcheck="false"
              placeholder="${t('eg')} SO-FB 4004 / 1036" enterkeyhint="search"></label>
          <button type="button" class="btn" data-action="plate">${t('apply')}</button>
        </div>
        <p class="small muted">${t('pick_hint')}</p>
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
        ${a.busy ? html`<span class="thumb-busy">${t('shrinking')}</span>` : ''}
        <button type="button" class="thumb-remove" data-action="remove-file" data-id="${a.id}" aria-label="${t('remove_file')}">×</button>
      </div>`;
    }));
  }

  function addFiles(fileList) {
    for (const file of fileList) {
      if (attachments.length >= maxFiles) {
        toast(t('err_max_files', { n: maxFiles }), 'error');
        break;
      }
      if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
        toast(t('err_not_media', { name: file.name }), 'error');
        continue;
      }
      if (file.type.startsWith('video/') && file.size > maxMb * 1024 * 1024) {
        toast(t('err_too_big', { name: file.name, size: fmtSize(file.size), mb: maxMb }), 'error', 5000);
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
      return showError(t('err_name'));
    }
    if (!selected) return showError(t('err_vehicle'));
    if (!areas.length) return showError(t('err_areas'));
    if (!readiness) return showError(t('err_ready'));
    if (description.length < 3) return showError(t('err_desc'));

    sending = true;
    const btn = $('[type=submit]', form);
    const bar = $('progress', form);
    btn.disabled = true;
    btn.textContent = t('preparing');
    try {
      const files = await Promise.all(attachments.map((a) => a.prepared));
      const tooBig = files.find((f) => f.size > maxMb * 1024 * 1024);
      if (tooBig) throw new Error(t('err_too_big', { name: tooBig.name, size: fmtSize(tooBig.size), mb: maxMb }));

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
      btn.textContent = t('sending');
      const data = await upload(guest ? '/reports/public' : '/reports', fd, (p) => {
        bar.value = p;
        btn.textContent = `${t('sending')} ${Math.round(p * 100)} %`;
      });
      showSuccess(data.report);
    } catch (e) {
      showError(e.message);
      btn.disabled = false;
      btn.textContent = t('resend');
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
        <p>${t('sent')}</p>
        <p class="nr">${report.number}</p>
        <p class="muted">${report.vehicle.number} · ${report.vehicle.name}</p>
        <div class="stack">
          <button class="btn btn-primary btn-lg btn-block" data-action="again">${t('again')}</button>
          ${guest ? html`<p class="small muted">${t('note_nr')}</p>`
            : html`<a class="btn btn-lg btn-block" href="#/meine">${t('my_reports')}</a>`}
        </div>
      </div>
    </section>`);
  }

  function locate() {
    const status = $('#geo-status', root);
    if (!navigator.geolocation) {
      status.textContent = t('geo_unsupported');
      return;
    }
    status.textContent = t('geo_busy');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        geo = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        status.textContent = t('geo_ok', { m: Math.round(pos.coords.accuracy) });
      },
      (err) => {
        geo = null;
        status.textContent = err.code === 1
          ? t('geo_denied')
          : t('geo_fail');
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
      const number = vehicleFromQr(await scanQr({ texts: qrTexts() }));
      if (!number) return;
      const v = (await findVehicle(number)) || (await findVehicle(number, { plate: true }));
      if (v) selectVehicle(v);
      else toast(t('veh_unknown', { nr: number }), 'error');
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
      toast(t('plate_empty'), 'error');
      input?.focus();
      return;
    }
    // erst als ID-Nr., dann als Kennzeichen suchen
    const v = (await findVehicle(value)) || (await findVehicle(value, { plate: true }));
    if (v) selectVehicle(v);
    else toast(t('plate_none', { v: value }), 'error', 5000);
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
    if (e.target.matches('[data-lang]')) {
      switchLang(e.target.value);
      return;
    }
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
      toast(t('veh_unknown', { nr: pending }), 'error', 5000);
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
      document.documentElement.lang = 'de';
      for (const a of attachments) URL.revokeObjectURL(a.url);
    },
  };
}
