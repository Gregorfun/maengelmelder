// Kalender (Monatsansicht) der Reparaturtermine: Vorschläge der Dispo gestrichelt, bestätigte fest.
// Route: #/kalender[/JJJJ-MM]
import { api } from '../api.js';
import { ORDER_STATUS, labelOf } from '../constants.js';
import { fmtYmd, html, setHtml, todayYmd } from '../util.js';

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

const ymd = (d) => d.toISOString().slice(0, 10);
const utc = (s) => new Date(`${s}T12:00:00Z`);

/** Wochen des Monats (Montag zuerst) als Listen von JJJJ-MM-TT. */
export function monthWeeks(month) {
  const first = utc(`${month}-01`);
  const start = new Date(first);
  start.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
  const weeks = [];
  const d = new Date(start);
  do {
    const week = [];
    for (let i = 0; i < 7; i++) {
      week.push(ymd(d));
      d.setUTCDate(d.getUTCDate() + 1);
    }
    weeks.push(week);
  } while (d.getUTCMonth() === first.getUTCMonth());
  return weeks;
}

function shift(month, n) {
  const d = utc(`${month}-15`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return ymd(d).slice(0, 7);
}

const STATUS = { vorschlag: 'Vorschlag der Dispo', bestaetigt: 'Bestätigt', auftrag: 'Werkstatt-Termin' };
const READY = { nicht: 'Nicht einsatzbereit', eingeschraenkt: 'Eingeschränkt einsatzbereit' };

/** Große Zusammenfassung (beim Überfahren mit der Maus / Fokus). */
function popContent(a) {
  if (a.kind === 'auftrag') {
    return html`<div class="cal-pop-head">
      <strong>${a.vehicle_number} – ${a.vehicle_name}</strong>${a.vehicle_plate ? html` <span class="muted">(${a.vehicle_plate})</span>` : ''}
      <span class="badge cal-badge-auftrag">${STATUS.auftrag}</span>
    </div>
    <dl class="cal-pop-facts">
      <dt>Termin</dt><dd>${a.period}</dd>
      ${a.duration && a.duration !== '–' ? html`<dt>Dauer (Schätzung)</dt><dd>${a.duration}</dd>` : ''}
      <dt>Auftrag</dt><dd>${a.number} · ${labelOf(ORDER_STATUS, a.order_status)}</dd>
      <dt>Mechaniker</dt><dd>${a.mechanic || 'nicht zugewiesen'}</dd>
      ${a.topic ? html`<dt>Thema</dt><dd>${a.topic}</dd>` : ''}
      ${a.readiness && READY[a.readiness] ? html`<dt>Zustand</dt><dd class="ready-txt-${a.readiness}">${READY[a.readiness]}</dd>` : ''}
    </dl>`;
  }
  return html`<div class="cal-pop-head">
      <strong>${a.vehicle_number} – ${a.vehicle_name}</strong>${a.vehicle_plate ? html` <span class="muted">(${a.vehicle_plate})</span>` : ''}
      <span class="badge cal-badge-${a.status}">${STATUS[a.status] || a.status}</span>
    </div>
    <dl class="cal-pop-facts">
      <dt>Zeitraum</dt><dd>${a.period}</dd>
      <dt>Dauer (Schätzung)</dt><dd>${a.duration}</dd>
      ${a.topic ? html`<dt>Thema</dt><dd>${a.topic}</dd>` : ''}
      ${a.readiness ? html`<dt>Zustand</dt><dd class="ready-txt-${a.readiness}">${READY[a.readiness]}</dd>` : ''}
      <dt>ID</dt><dd>Mängelbericht #${a.request_id}${a.orders.length ? html` · Auftrag ${a.orders.join(', ')}` : ''}${a.report_numbers.length ? html` · ${a.report_numbers.join(', ')}` : ''}</dd>
      ${a.note ? html`<dt>Hinweis Dispo</dt><dd>${a.note}</dd>` : ''}
      ${a.request_note ? html`<dt>Hinweis Werkstatt</dt><dd>${a.request_note}</dd>` : ''}
    </dl>
    ${a.summary ? html`<div class="cal-pop-sum pre">${a.summary}</div>` : ''}`;
}

export async function mount(root, route) {
  let byId = new Map();
  const pop = document.createElement('div');
  pop.className = 'cal-pop';
  pop.setAttribute('role', 'tooltip');
  pop.id = 'cal-pop';
  pop.hidden = true;
  document.body.append(pop);

  function showPop(el) {
    const a = byId.get(el.dataset.appt);
    if (!a) return;
    setHtml(pop, popContent(a));
    pop.hidden = false;
    const r = el.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    let left = Math.min(r.left, window.innerWidth - w - 8);
    left = Math.max(8, left);
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }
  const hidePop = () => { pop.hidden = true; };
  const over = (e) => {
    const el = e.target.closest?.('.cal-item[data-appt]');
    if (el) showPop(el);
  };
  const out = (e) => {
    if (e.target.closest?.('.cal-item[data-appt]') && !e.relatedTarget?.closest?.('.cal-item[data-appt]')) hidePop();
  };
  root.addEventListener('mouseover', over);
  root.addEventListener('mouseout', out);
  root.addEventListener('focusin', over);
  root.addEventListener('focusout', hidePop);
  window.addEventListener('scroll', hidePop, { passive: true });

  let lastRoute = route;
  async function apply(r, { silent = false } = {}) {
    lastRoute = r;
    if (!silent) hidePop();
    const month = /^\d{4}-\d{2}$/.test(r.parts[1] || '') ? r.parts[1] : todayYmd().slice(0, 7);
    const weeks = monthWeeks(month);
    const from = weeks[0][0];
    const to = weeks.at(-1)[6];
    if (!silent) setHtml(root, html`<p class="loading">Wird geladen …</p>`);
    let data;
    try {
      data = await api(`/dispo/calendar?month=${month}&from=${from}&to=${to}`);
      if (silent && (r !== lastRoute || !pop.hidden)) return;
    } catch (e) {
      if (silent) return;
      setHtml(root, html`<section class="page"><div class="card empty"><p>${e.message}</p></div></section>`);
      return;
    }
    // Werkstatt-Termine (Aufträge mit voraussichtlichem Reparaturtermin) stehen fest im Kalender, neben den Dispo-Terminen
    const fallback = `#/kalender/${month}`;
    const items = [
      ...data.appointments.map((a) => ({ ...a, href: `#/dispo/${a.request_id}` })),
      ...(data.orders || []).map((o) => ({
        ...o, kind: 'auftrag', id: `o${o.id}`, status: 'auftrag', order_status: o.status, start_date: o.planned_date, end_date: o.end_date || o.planned_date,
        start_time: null, period: `${fmtYmd(o.planned_date)}${o.end_date && o.end_date !== o.planned_date ? ` – ${fmtYmd(o.end_date)}` : ''}`, href: data.can_open_orders ? `#/werkstatt/board/auftrag/${o.id}` : fallback,
      })),
    ].sort((x, y) => x.start_date.localeCompare(y.start_date));
    byId = new Map(items.map((a) => [String(a.id), a]));
    const today = todayYmd();
    const byDay = new Map();
    for (const a of items) {
      for (let d = utc(a.start_date > from ? a.start_date : from); ymd(d) <= a.end_date && ymd(d) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
        const k = ymd(d);
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(a);
      }
    }
    const [y, m] = month.split('-').map(Number);
    setHtml(root, html`<section class="page wide">
      <div class="page-head"><h1>Kalender <small class="muted">${MONTHS[m - 1]} ${y}</small></h1>
        <div class="row">
          <a class="btn" href="#/kalender/${shift(month, -1)}" aria-label="Vormonat">‹</a>
          <a class="btn" href="#/kalender">Heute</a>
          <a class="btn" href="#/kalender/${shift(month, 1)}" aria-label="Folgemonat">›</a>
          <a class="btn" href="#/dispo">Mängelberichte</a>
        </div></div>
      <p class="small muted"><span class="cal-item cal-vorschlag legend">Vorschlag</span> <span class="cal-item cal-bestaetigt legend">Bestätigt</span> <span class="cal-item cal-auftrag legend">Werkstatt-Termin</span></p>
      <div class="cal" role="table" aria-label="Termine ${MONTHS[m - 1]} ${y}">
        <div class="cal-row cal-headrow" role="row">${DAYS.map((d) => html`<div role="columnheader">${d}</div>`)}</div>
        ${weeks.map((week) => html`<div class="cal-row" role="row">${week.map((day) => html`<div role="cell"
          class="cal-day ${day.slice(0, 7) !== month ? 'other' : ''} ${day === today ? 'today' : ''}">
          <div class="cal-date">${Number(day.slice(8))}.</div>
          ${(byDay.get(day) || []).map((a) => html`<a class="cal-item cal-${a.status}${a.readiness === 'nicht' ? ' cal-urgent' : ''}"
            href="${a.href}" data-appt="${a.id}" aria-describedby="cal-pop"
            aria-label="${a.vehicle_number} ${a.vehicle_name}, ${a.topic}, ${a.period}">
            <span class="cal-line1">${a.start_time && a.start_date === day ? html`<span class="cal-time">${a.start_time}</span> ` : ''}<b>${a.vehicle_number}</b><span class="cal-veh"> ${a.vehicle_name}</span></span>
            ${a.topic ? html`<span class="cal-topic">${a.topic}</span>` : ''}</a>`)}
        </div>`)}</div>`)}
      </div>
      ${items.length ? html`<h2 class="cal-list-head">Termine im Überblick</h2>
        <ul class="cal-list">${items.filter((a) => a.end_date >= `${month}-01` && a.start_date <= `${month}-31`).map((a) => html`<li class="cal-list-item cal-${a.status}">
          <a href="${a.href}">
            <span class="cal-list-date">${fmtYmd(a.start_date)}${a.end_date !== a.start_date ? html` – ${fmtYmd(a.end_date)}` : ''}${a.start_time ? html`<br><small>${a.start_time} Uhr</small>` : ''}</span>
            <span class="cal-list-main"><strong>${a.vehicle_number} – ${a.vehicle_name}</strong>
              <span>${a.topic || '–'}</span>
              <small class="muted">${a.kind === 'auftrag'
    ? `${a.number} · ${labelOf(ORDER_STATUS, a.order_status)} · ${a.mechanic || 'nicht zugewiesen'} · ${STATUS.auftrag}`
    : `#${a.request_id}${a.orders.length ? ` · ${a.orders.join(', ')}` : ''} · ${a.duration} · ${STATUS[a.status] || a.status}`}</small></span>
          </a></li>`)}</ul>`
    : html`<p class="muted">Keine Termine in diesem Zeitraum.</p>`}
    </section>`);
  }
  await apply(route);
  // Alle 60 s still neu laden (nicht, während eine Termin-Info aufgeklappt ist)
  const timer = setInterval(() => {
    if (document.visibilityState === 'visible' && pop.hidden) apply(lastRoute, { silent: true }).catch(() => {});
  }, 60_000);
  return {
    update: (r) => apply(r),
    unmount() {
      clearInterval(timer);
      window.removeEventListener('scroll', hidePop);
      pop.remove();
    },
  };
}
