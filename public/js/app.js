// Einstieg der Oberfläche: Anmeldung, Navigation (Hash-Routen), Rollenprüfung.
import { api, onAuthProblem } from './api.js';
import { installLightboxHandler } from './lightbox.js';
import { $, fmtAgo, html, setHtml, store, toast } from './util.js';
import * as loginView from './views/login.js';
import * as reportView from './views/report-form.js';
import * as myReportsView from './views/my-reports.js';
import * as workshopView from './views/workshop.js';
import * as adminView from './views/admin.js';
import * as accountView from './views/account.js';
import * as vehicleView from './views/vehicle.js';
import * as vehiclesView from './views/vehicles.js';
import * as dispoView from './views/dispo.js';
import * as calendarView from './views/calendar.js';
import * as myOrdersView from './views/my-orders.js';
import * as inspectionsView from './views/inspections.js';
import * as trainingView from './views/training.js';
import * as onboardingView from './views/onboarding.js';
import { scanQr } from './media.js';

// Sichtbarkeit nach Rechten aus der Rechte-Matrix (Verwaltung → Rollen & Rechte); der Server prüft jede Aktion zusätzlich.
const ROUTES = {
  // Mechaniker ohne Werkstatt-Bereich: eigene Aufträge und Schulung als eigene Menüpunkte (sonst Reiter unter „Werkstatt“)
  auftraege: { view: myOrdersView, show: (h) => h('auftraege_eigene') && !h('werkstatt_sehen'), label: 'Meine Aufträge' },
  melden: { view: reportView, show: (h) => h('melden'), label: 'Melden' },
  meine: { view: myReportsView, show: (h) => h('melden'), label: 'Meine Meldungen' },
  werkstatt: { view: workshopView, show: (h) => h('werkstatt_sehen'), label: 'Werkstatt' },
  dispo: { view: dispoView, show: (h) => h('dispo_sehen'), label: 'Dispo', badge: true },
  kalender: { view: calendarView, show: (h) => h('dispo_sehen'), label: 'Kalender' },
  pruefungen: { view: inspectionsView, show: (h) => h('pruef_sehen'), label: 'Prüffristen', badge: true },
  // Checkliste „Neues Fahrzeug einlesen“: kein eigener Menüpunkt, erreichbar über Verwaltung → Fahrzeuge (und Links)
  einlesen: { view: onboardingView, show: (h) => h('fahrzeuge_anlegen') || h('fahrzeuge_verwalten'), label: 'Fahrzeug einlesen', hidden: true },
  // Mechaniker ohne Werkstatt-Bereich: Fahrzeug suchen, auch ohne QR-Code (Werkstatt hat dafür den Reiter „Fahrzeuge“)
  fahrzeuge: { view: vehiclesView, show: (h) => h('akte_sehen') && !h('werkstatt_sehen'), label: 'Fahrzeuge' },
  schulung: { view: trainingView, show: (h) => h('akte_sehen') && !h('werkstatt_sehen'), label: 'Schulung' },
  // Werkstattleiter (Fahrzeuge anlegen) sehen dort nur den Reiter „Fahrzeuge“; Zähler = offene Unterlagen-Checklisten
  verwaltung: { view: adminView, show: (h) => h('verwaltung') || h('fahrzeuge_verwalten') || h('fahrzeuge_anlegen'), label: 'Verwaltung', badge: true },
  konto: { view: accountView, show: () => true, label: 'Konto', hidden: true },
  fahrzeug: { view: vehicleView, show: () => true, label: 'Fahrzeug', hidden: true },
};

const state = { user: null, config: { max_upload_mb: 50, max_files: 8 }, current: null, currentName: null };
const main = $('#main');
const topbar = $('#topbar');

const has = (perm) => Boolean(state.user?.perms?.includes(perm));
const allowed = (def) => Boolean(state.user) && def.show(has);
// „Dispo-Sicht“: Dispo-Bereich ja, aber weder melden noch Werkstatt (Badge zählt dann offene Mängelberichte)
const isDispo = () => has('dispo_sehen') && !has('dispo_werkstatt');

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  return { name: parts[0] || '', parts, params: new URLSearchParams(query) };
}

function defaultRoute() {
  for (const name of ['werkstatt', 'auftraege', 'melden', 'dispo', 'pruefungen', 'verwaltung']) if (allowed(ROUTES[name])) return name;
  return 'konto';
}

function renderTopbar(active) {
  if (!state.user) {
    topbar.hidden = true;
    return;
  }
  topbar.hidden = false;
  const links = Object.entries(ROUTES).filter(([, r]) => !r.hidden && allowed(r));
  setHtml(topbar, html`
    <a class="brand" href="#/${defaultRoute()}"><img src="/icons/icon.svg" alt="" width="30" height="30"><span>Mängelmelder</span></a>
    <nav class="nav" aria-label="Hauptnavigation">
      ${state.user.must_change_password ? '' : links.map(([name, r]) => html`<a href="#/${name}" class="${name === active ? 'active' : ''}">${r.label}${r.badge ? html`<span class="nav-badge" data-badge="${name}" hidden></span>` : ''}</a>`)}
    </nav>
    <div class="userbox">
      ${state.user.must_change_password || !(has('melden') || has('akte_sehen') || has('werkstatt_sehen')) ? '' : html`<button class="btn btn-sm btn-scan" data-action="scan" title="Fahrzeug-QR-Code scannen">📷 <span class="scan-label">Scannen</span></button>`}
      <a href="#/konto" title="Konto / Passwort ändern">👤 <span class="uname">${state.user.display_name}</span></a>
      <button class="btn btn-sm" data-action="logout">Abmelden</button>
      ${state.user.must_change_password ? '' : html`<div class="mailbox">
        <button class="btn btn-sm mail-btn" data-action="mailbox" aria-haspopup="true" aria-expanded="false" aria-controls="mail-panel" title="Posteingang">
          <span aria-hidden="true">✉️</span><span class="sr-only">Posteingang</span><span class="nav-badge mail-badge" data-badge="mail" hidden></span>
        </button>
        <div class="mail-panel" id="mail-panel" hidden></div>
      </div>`}
    </div>`);
  refreshBadges();
}

const setBadge = (el, n, title) => {
  if (!el) return;
  el.textContent = n > 99 ? '99+' : String(n);
  el.hidden = !n;
  el.title = title;
};

/**
 * Zähler oben: Briefkasten = ungelesene Nachrichten; Menüpunkt „Dispo“: Dispo = Berichte ohne
 * Terminvorschlag, Werkstatt = Vorschläge ohne Entscheidung. Alle 60 s.
 */
let badgeTimer = null;
let lastUnread = null;
async function refreshBadges() {
  clearTimeout(badgeTimer);
  if (!state.user || state.user.must_change_password) return;
  const dispoEl = topbar.querySelector('[data-badge=dispo]');
  const inspEl = topbar.querySelector('[data-badge=pruefungen]');
  const obEl = topbar.querySelector('[data-badge=verwaltung]');
  const jobs = [api('/messages/count'), dispoEl ? api('/dispo/counts') : null, inspEl ? api('/inspections/counts') : null,
    obEl ? api('/einlesen/counts') : null, has('werkstatt_sehen') ? api('/dashboard') : null];
  const [mail, dispo, insp, ob, dash] = await Promise.allSettled(jobs);
  // Zahl im Titel des Browser-Tabs: neue Meldungen (Werkstatt) bzw. ungelesene Nachrichten – sichtbar, auch wenn ein anderer Tab vorn ist
  const waiting = dash.status === 'fulfilled' && dash.value ? dash.value.new_reports : mail.status === 'fulfilled' ? mail.value.unread : 0;
  document.title = waiting ? `(${waiting}) Mängelmelder` : 'Mängelmelder';
  if (obEl && ob.status === 'fulfilled' && ob.value) {
    setBadge(obEl, ob.value.open, `${ob.value.open} Fahrzeug(e) mit fehlenden Unterlagen (Verwaltung → Fahrzeuge)`);
  }
  if (inspEl && insp.status === 'fulfilled' && insp.value) {
    const c = insp.value;
    setBadge(inspEl, c.ueberfaellig + c.bald, `${c.ueberfaellig} Prüffrist(en) überfällig, ${c.bald} bald fällig`);
    inspEl.classList.toggle('badge-alarm', c.ueberfaellig > 0);
  }
  if (mail.status === 'fulfilled') {
    const n = mail.value.unread;
    setBadge(topbar.querySelector('[data-badge=mail]'), n, `${n} ungelesene Nachricht(en)`);
    if (lastUnread !== null && n > lastUnread) toast(n - lastUnread === 1 ? 'Neue Nachricht im Posteingang ✉️' : `${n - lastUnread} neue Nachrichten im Posteingang ✉️`, 'info', 4000);
    lastUnread = n;
  }
  if (dispoEl && dispo.status === 'fulfilled' && dispo.value) {
    const c = dispo.value;
    const n = isDispo() ? c.dispo : c.werkstatt;
    setBadge(dispoEl, n, isDispo() ? `${n} Mängelbericht(e) ohne Terminvorschlag` : `${n} Terminvorschlag/-vorschläge der Dispo warten auf Entscheidung`);
  }
  badgeTimer = setTimeout(refreshBadges, 60_000);
}

/* ---------- Posteingang (Briefkasten oben rechts) */
const KIND_ICON = { meldung: '🔔', auftrag: '🛠️', zuweisung: '👉', dispo: '📝', termin: '📅', abgelehnt: '✖️', behoben: '✅', pruefung: '⏰', einlesen: '📥' };

function mailParts() {
  return { btn: topbar.querySelector('[data-action=mailbox]'), panel: topbar.querySelector('#mail-panel') };
}

function closeMailbox() {
  const { btn, panel } = mailParts();
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  btn.setAttribute('aria-expanded', 'false');
}

async function openMailbox() {
  const { btn, panel } = mailParts();
  if (!panel) return;
  panel.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  setHtml(panel, html`<p class="mail-empty muted">Wird geladen …</p>`);
  let data;
  try {
    data = await api('/messages');
  } catch (e) {
    setHtml(panel, html`<p class="mail-empty">${e.message}</p>`);
    return;
  }
  renderMailbox(panel, data);
}

function renderMailbox(panel, data) {
  lastUnread = data.unread;
  setBadge(topbar.querySelector('[data-badge=mail]'), data.unread, `${data.unread} ungelesene Nachricht(en)`);
  setHtml(panel, html`<div class="mail-head"><strong>Posteingang</strong>
      ${data.unread ? html`<button class="link-btn" data-mail="read-all">Alle als gelesen markieren</button>` : ''}</div>
    ${data.messages.length ? html`<ul class="mail-list">${data.messages.map((m) => html`<li>
      <button class="mail-item ${m.read_at ? '' : 'unread'}" data-mail="open" data-id="${m.id}" data-route="${m.route || ''}">
        <span class="mail-icon" aria-hidden="true">${KIND_ICON[m.kind] || '✉️'}</span>
        <span class="mail-text"><span class="mail-title">${m.title}</span>
          ${m.body ? html`<span class="mail-body">${m.body}</span>` : ''}
          <span class="mail-time">${fmtAgo(m.created_at)}</span></span>
      </button></li>`)}</ul>`
    : html`<p class="mail-empty muted">Keine Nachrichten. Hier erscheinen neue Meldungen, Aufträge, Zuweisungen und Termine.</p>`}`);
}

topbar.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-mail]');
  if (!t) return;
  e.stopPropagation();
  const panel = topbar.querySelector('#mail-panel');
  try {
    if (t.dataset.mail === 'read-all') {
      await api('/messages/read-all', { method: 'POST' });
      renderMailbox(panel, await api('/messages'));
    } else if (t.dataset.mail === 'open') {
      if (t.classList.contains('unread')) {
        const r = await api(`/messages/${t.dataset.id}/read`, { method: 'POST' });
        lastUnread = r.unread;
        setBadge(topbar.querySelector('[data-badge=mail]'), r.unread, `${r.unread} ungelesene Nachricht(en)`);
        t.classList.remove('unread');
      }
      if (t.dataset.route) {
        closeMailbox();
        location.hash = `#/${t.dataset.route}`;
      }
    }
  } catch (err) {
    toast(err.message, 'error');
  }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.mailbox')) closeMailbox();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMailbox();
});

/** Jede Ansicht bekommt einen neuen Container – so verschwinden alte Event-Listener mit ihm. */
function freshHost() {
  const host = document.createElement('div');
  main.replaceChildren(host);
  return host;
}

async function unmountCurrent() {
  try {
    state.current?.unmount?.();
  } catch (e) {
    console.error(e);
  }
  state.current = null;
  state.currentName = null;
}

async function render() {
  const route = parseRoute();
  document.documentElement.lang = 'de'; // nur die Melde-Seite stellt eine andere Sprache ein

  if (!state.user) {
    await unmountCurrent();
    renderTopbar();
    // Ohne Anmeldung: QR-Link (#/fahrzeug/nr/…) und #/melden führen direkt zum Meldeformular (Name statt Konto)
    if (route.name === 'melden' || route.name === 'fahrzeug') {
      const host = freshHost();
      const ctx = { user: null, guest: true, config: state.config, has: () => false };
      try {
        state.current = (await reportView.mount(host, route, ctx)) || {};
        state.currentName = 'gast-melden';
      } catch (e) {
        setHtml(host, html`<div class="card empty"><p>${e.message}</p><button class="btn" data-action="reload">Neu laden</button></div>`);
      }
      return;
    }
    loginView.mount(freshHost(), { onLoggedIn });
    return;
  }

  if (state.user.must_change_password && route.name !== 'konto') {
    location.replace('#/konto');
    return;
  }

  const def = ROUTES[route.name];
  if (!def || !allowed(def)) {
    location.replace(`#/${defaultRoute()}`);
    return;
  }

  renderTopbar(route.name === 'einlesen' ? 'verwaltung' : route.name); // Checkliste gehört zu Verwaltung → Fahrzeuge
  const ctx = { user: state.user, config: state.config, refreshUser, has, refreshBadges };
  const key = def.view.instanceKey ? def.view.instanceKey(route) : route.name;
  if (state.currentName === key && state.current?.update) {
    state.current.update(route);
    return;
  }
  await unmountCurrent();
  const host = freshHost();
  try {
    state.current = (await def.view.mount(host, route, ctx)) || {};
    state.currentName = key;
  } catch (e) {
    console.error(e);
    setHtml(host, html`<div class="card empty"><p>Die Seite konnte nicht geladen werden.</p><p class="muted">${e.message}</p>
      <button class="btn" data-action="reload">Neu laden</button></div>`);
  }
}

async function refreshUser() {
  const me = await api('/auth/me');
  state.user = me.user;
  if (me.config) state.config = me.config;
  return state.user;
}

function onLoggedIn(data) {
  state.user = data.user;
  if (data.config) state.config = data.config;
  // QR-Link wartet als #/fahrzeug/nr/<Nummer> – die Route bleibt nach dem Login einfach stehen
  store.remove('mm_pending_vehicle', 'session');
  if (!location.hash || location.hash === '#/' || location.hash === '#') {
    location.hash = `#/${defaultRoute()}`;
  }
  render();
}

async function logout() {
  try {
    await api('/auth/logout', { method: 'POST' });
  } catch { /* trotzdem abmelden */ }
  state.user = null;
  lastUnread = null;
  location.hash = '';
  render();
}

onAuthProblem({
  unauthorized() {
    if (!state.user) return;
    state.user = null;
    toast('Sitzung abgelaufen – bitte erneut anmelden.', 'error');
    render();
  },
  passwordChange() {
    if (state.user) state.user.must_change_password = true;
    location.replace('#/konto');
  },
});

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-action]');
  if (!a) return;
  if (a.dataset.action === 'logout') logout();
  if (a.dataset.action === 'reload') location.reload();
  if (a.dataset.action === 'scan') scanVehicle();
  if (a.dataset.action === 'mailbox') {
    if (mailParts().panel?.hidden) openMailbox();
    else closeMailbox();
  }
});

/** QR-Code scannen (oder Nummer eingeben) → Fahrzeugseite: Fahrer sehen offene Mängel, Werkstatt die Akte. */
async function scanVehicle() {
  const raw = await scanQr();
  if (!raw) return;
  try {
    let vehicle;
    try {
      ({ vehicle } = await api(`/vehicles/lookup?nr=${encodeURIComponent(raw)}`));
    } catch {
      // Eingabe im Scan-Dialog ist meist ein Kennzeichen
      ({ vehicle } = await api(`/vehicles/lookup?kennzeichen=${encodeURIComponent(raw)}`));
    }
    location.hash = `#/fahrzeug/${vehicle.id}`;
  } catch (e) {
    toast(e.message, 'error', 5000);
  }
}

async function start() {
  // QR-Code-Link: /?v=K-07 → Fahrzeugseite (über den Login hinweg; Hinweis im Login)
  const params = new URLSearchParams(location.search);
  const v = params.get('v');
  if (v) {
    store.set('mm_pending_vehicle', v.slice(0, 40), 'session');
    history.replaceState(null, '', `/#/fahrzeug/nr/${encodeURIComponent(v.slice(0, 40))}`);
  }

  installLightboxHandler();
  window.addEventListener('hashchange', render);

  try {
    await refreshUser();
  } catch (e) {
    setHtml(main, html`<div class="card empty"><p>${e.message}</p><button class="btn" data-action="reload">Erneut versuchen</button></div>`);
    return;
  }
  await render();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('Service Worker:', e));
  }
}

start();
