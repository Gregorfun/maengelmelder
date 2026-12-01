// Kalender (Monatsansicht) der Reparaturtermine: Vorschläge der Dispo gestrichelt, bestätigte fest.
// Route: #/kalender[/JJJJ-MM]
import { api } from '../api.js';
import { html, setHtml, todayYmd } from '../util.js';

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

export async function mount(root, route) {
  async function apply(r) {
    const month = /^\d{4}-\d{2}$/.test(r.parts[1] || '') ? r.parts[1] : todayYmd().slice(0, 7);
    const weeks = monthWeeks(month);
    const from = weeks[0][0];
    const to = weeks.at(-1)[6];
    setHtml(root, html`<p class="loading">Wird geladen …</p>`);
    let data;
    try {
      data = await api(`/dispo/calendar?month=${month}&from=${from}&to=${to}`);
    } catch (e) {
      setHtml(root, html`<section class="page"><div class="card empty"><p>${e.message}</p></div></section>`);
      return;
    }
    const today = todayYmd();
    const byDay = new Map();
    for (const a of data.appointments) {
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
      <p class="small muted"><span class="cal-item cal-vorschlag legend">Vorschlag</span> <span class="cal-item cal-bestaetigt legend">Bestätigt</span></p>
      <div class="cal" role="table" aria-label="Termine ${MONTHS[m - 1]} ${y}">
        <div class="cal-row cal-headrow" role="row">${DAYS.map((d) => html`<div role="columnheader">${d}</div>`)}</div>
        ${weeks.map((week) => html`<div class="cal-row" role="row">${week.map((day) => html`<div role="cell"
          class="cal-day ${day.slice(0, 7) !== month ? 'other' : ''} ${day === today ? 'today' : ''}">
          <div class="cal-date">${Number(day.slice(8))}.</div>
          ${(byDay.get(day) || []).map((a) => html`<a class="cal-item cal-${a.status}" href="#/dispo/${a.request_id}"
            title="${a.vehicle_number} ${a.vehicle_name} – ${a.period}${a.note ? ` – ${a.note}` : ''}">
            ${a.start_time && a.start_date === day ? html`<span class="cal-time">${a.start_time}</span> ` : ''}${a.vehicle_number}</a>`)}
        </div>`)}</div>`)}
      </div>
      ${data.appointments.length ? '' : html`<p class="muted">Keine Termine in diesem Zeitraum.</p>`}
    </section>`);
  }
  await apply(route);
  return { update: apply };
}
