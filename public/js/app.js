// Einstieg der Oberfläche: Anmeldung, Navigation (Hash-Routen), Rollenprüfung.
import { api, onAuthProblem } from './api.js';
import { installLightboxHandler } from './lightbox.js';
import { $, html, setHtml, store, toast } from './util.js';
import * as loginView from './views/login.js';
import * as reportView from './views/report-form.js';
import * as myReportsView from './views/my-reports.js';
import * as workshopView from './views/workshop.js';
import * as adminView from './views/admin.js';
import * as accountView from './views/account.js';
import * as vehicleView from './views/vehicle.js';
import * as dispoView from './views/dispo.js';
import * as calendarView from './views/calendar.js';
import { scanQr } from './media.js';

// Fahrer < Werkstatt < Admin. Die Dispo steht außerhalb der Rangfolge (nur Dispo-Bereich und Kalender).
const LEVEL = { fahrer: 1, werkstatt: 2, admin: 3 };
const ROUTES = {
  melden: { view: reportView, role: 'fahrer', label: 'Melden' },
  meine: { view: myReportsView, role: 'fahrer', label: 'Meine Meldungen' },
  werkstatt: { view: workshopView, role: 'werkstatt', label: 'Werkstatt' },
  dispo: { view: dispoView, roles: ['dispo', 'werkstatt'], label: 'Dispo', badge: true },
  kalender: { view: calendarView, roles: ['dispo', 'werkstatt'], label: 'Kalender' },
  verwaltung: { view: adminView, role: 'admin', label: 'Verwaltung' },
  konto: { view: accountView, roles: ['fahrer', 'werkstatt', 'dispo'], label: 'Konto', hidden: true },
  fahrzeug: { view: vehicleView, role: 'fahrer', label: 'Fahrzeug', hidden: true },
};

const state = { user: null, config: { max_upload_mb: 50, max_files: 8 }, current: null, currentName: null };
const main = $('#main');
const topbar = $('#topbar');

const can = (role) => Boolean(state.user) && (LEVEL[state.user.role] ?? 0) >= LEVEL[role];
const allowed = (def) => Boolean(state.user)
  && (def.roles ? state.user.role === 'admin' || def.roles.includes(state.user.role) || def.roles.some((r) => r !== 'dispo' && can(r)) : can(def.role));
const isDispo = () => state.user?.role === 'dispo';

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  return { name: parts[0] || '', parts, params: new URLSearchParams(query) };
}

function defaultRoute() {
  if (isDispo()) return 'dispo';
  return can('werkstatt') ? 'werkstatt' : 'melden';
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
      ${state.user.must_change_password || isDispo() ? '' : html`<button class="btn btn-sm btn-scan" data-action="scan" title="Fahrzeug-QR-Code scannen">📷 <span class="scan-label">Scannen</span></button>`}
      <a href="#/konto" title="Konto / Passwort ändern">👤 <span class="uname">${state.user.display_name}</span></a>
      <button class="btn btn-sm" data-action="logout">Abmelden</button>
    </div>`);
  refreshBadges();
}

/** Zahl am Menüpunkt „Dispo“: Dispo = Berichte ohne Terminvorschlag, Werkstatt = Vorschläge ohne Entscheidung. */
let badgeTimer = null;
async function refreshBadges() {
  clearTimeout(badgeTimer);
  const el = topbar.querySelector('[data-badge=dispo]');
  if (!el || state.user?.must_change_password) return;
  try {
    const c = await api('/dispo/counts');
    const n = isDispo() ? c.dispo : c.werkstatt;
    el.textContent = n > 99 ? '99+' : String(n);
    el.hidden = !n;
    el.title = isDispo() ? `${n} Mängelbericht(e) ohne Terminvorschlag` : `${n} Terminvorschlag/-vorschläge der Dispo warten auf Entscheidung`;
  } catch { /* still */ }
  badgeTimer = setTimeout(refreshBadges, 60_000);
}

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

  if (!state.user) {
    await unmountCurrent();
    renderTopbar();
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

  renderTopbar(route.name);
  const ctx = { user: state.user, config: state.config, refreshUser, can, refreshBadges };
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
});

/** QR-Code scannen (oder Nummer eingeben) → Fahrzeugseite: Fahrer sehen offene Mängel, Werkstatt die Akte. */
async function scanVehicle() {
  const raw = await scanQr();
  if (!raw) return;
  try {
    const { vehicle } = await api(`/vehicles/lookup?nr=${encodeURIComponent(raw)}`);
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
