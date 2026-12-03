// Fahrauftrag für den Fahrer: überfälliges Fahrzeug zur Prüfstelle bringen (/druck/pruefauftrag/:fahrzeugId).
// Bewusst in einfacher Sprache – der Zettel geht an Fahrer, nicht an die Werkstatt.
import { api } from './api.js';
import { fmtDateTime, fmtNum, fmtYmd, html, setHtml } from './util.js';

const doc = document.getElementById('doc');
const $ = (id) => document.getElementById(id);
$('print-btn').addEventListener('click', () => window.print());
$('close-btn').addEventListener('click', () => window.close());

/** Was die Prüfung ist – in Alltagssprache. */
const PLAIN = {
  uvv: 'Jährliche Sicherheitsprüfung (UVV). Ein Prüfer schaut, ob das Fahrzeug sicher ist.',
  sachverstaendiger: 'Große Prüfung durch einen Sachverständigen (z. B. TÜV oder DEKRA).',
  hu: 'TÜV (Hauptuntersuchung). Danach gibt es eine neue Plakette auf dem Kennzeichen.',
  sp: 'Sicherheitsprüfung. Geprüft werden vor allem Bremsen, Lenkung und Rahmen.',
  tacho: 'Prüfung des Fahrtenschreibers (Tacho).',
  ladekran: 'Prüfung des Ladekrans auf dem LKW.',
  anschlagmittel: 'Prüfung von Ketten, Gurten, Haken und Schäkeln.',
  feuerloescher: 'Feuerlöscher prüfen lassen.',
  wartung: 'Wartung (Inspektion) nach Betriebsstunden.',
  sonstiges: '',
};

function dueLine(i) {
  const parts = [];
  if (i.due_date) {
    const d = i.days_left;
    parts.push(d < 0 ? `Fällig war am ${fmtYmd(i.due_date)} – schon ${-d} Tag${d === -1 ? '' : 'e'} drüber`
      : d === 0 ? `Fällig heute (${fmtYmd(i.due_date)})` : `Fällig am ${fmtYmd(i.due_date)} – in ${d} Tag${d === 1 ? '' : 'en'}`);
  }
  if (i.due_hours != null) {
    parts.push(i.hours_left !== null && i.hours_left <= 0 ? `Fällig bei ${fmtNum(i.due_hours)} Betriebsstunden – schon ${fmtNum(-i.hours_left)} Std. drüber`
      : `Fällig bei ${fmtNum(i.due_hours)} Betriebsstunden`);
  }
  return parts.join(' · ');
}

const blank = (v) => (v ? html`<strong>${v}</strong>` : html`<span class="blank"></span>`);

let data = null;

function render() {
  const { vehicle, inspections } = data;
  const overdue = inspections.filter((i) => i.status === 'ueberfaellig');
  const soonAll = inspections.filter((i) => i.status === 'bald');
  const soon = $('f-soon').checked ? soonAll : [];
  const driver = $('f-driver').value.trim();
  const place = $('f-place').value.trim();
  const when = $('f-when').value ? fmtDateTime($('f-when').value) : '';
  const isKran = vehicle.type === 'kran';
  const item = (i, must) => html`<li class="pa-item ${must ? 'must' : ''}">
    <span class="pa-box"></span>
    <div><div class="pa-title">${i.label}${must ? html` <span class="pa-tag">ÜBERFÄLLIG</span>` : html` <span class="pa-tag soon">bald fällig</span>`}</div>
      ${PLAIN[i.kind] ? html`<div>${PLAIN[i.kind]}</div>` : ''}
      <div class="pa-due">${dueLine(i)}</div>
      ${i.notes ? html`<div class="small muted pre">Hinweis: ${i.notes}</div>` : ''}</div></li>`;

  document.title = `Fahrauftrag Prüfung – ${vehicle.number}`;
  setHtml(doc, html`
    <header class="doc-head">
      <div><h1>Fahrauftrag: Fahrzeug zur Prüfung</h1>
        <div>Zettel mitnehmen, nach der Fahrt in der Werkstatt abgeben.</div></div>
      <div class="meta nowrap">Ausgestellt:<br>${fmtDateTime(new Date().toISOString())}</div>
    </header>

    <div class="pa-vehicle">
      <div class="pa-nr">${vehicle.number}</div>
      <div><div class="pa-name">${vehicle.name}</div>
        <div>Kennzeichen: <strong>${vehicle.plate || '–'}</strong>${vehicle.vin ? html` · FIN: ${vehicle.vin}` : ''}</div></div>
    </div>

    <dl class="kv pa-kv pa-2col">
      <dt>Fahrer</dt><dd>${blank(driver)}</dd>
      <dt>Termin</dt><dd>${blank(when)}</dd>
      <dt>Abholen bei</dt><dd>${blank(vehicle.location)}</dd>
      <dt>Fahren zu</dt><dd>${blank(place)}</dd>
    </dl>

    ${overdue.length ? html`<p class="pa-warn">⚠ Prüfung abgelaufen: nur direkt zur Prüfstelle und zurück fahren – keine anderen Fahrten oder Einsätze.</p>` : ''}

    <h2>Das muss geprüft werden</h2>
    <ul class="pa-list">${overdue.length ? overdue.map((i) => item(i, true)) : soonAll.map((i) => item(i, false))}</ul>
    ${overdue.length && soon.length ? html`<h2>Wenn möglich gleich mit erledigen <span class="small muted">(bald fällig – an der Prüfstelle fragen)</span></h2>
      <ul class="pa-list">${soon.map((i) => item(i, false))}</ul>` : ''}

    <h2>Bitte mitnehmen</h2>
    <ul class="pa-check pa-2col">
      <li><span class="pa-box"></span> Fahrzeugschein</li>
      ${isKran ? html`<li><span class="pa-box"></span> Prüfbuch des Krans</li>` : ''}
      <li><span class="pa-box"></span> Letzten Prüfbericht</li>
      <li><span class="pa-box"></span> Diesen Zettel</li>
    </ul>

    <h2>Ergebnis <span class="small muted">(an der Prüfstelle ausfüllen – „Nächste Prüfung“ steht auf Bericht bzw. Plakette)</span></h2>
    <div class="pa-result">
      <div><span class="pa-box"></span> Bestanden – keine Mängel</div>
      <div><span class="pa-box"></span> Bestanden mit Mängeln</div>
      <div><span class="pa-box"></span> Nicht bestanden</div>
    </div>
    <dl class="kv pa-kv pa-2col">
      <dt>Geprüft am</dt><dd>${blank()}</dd>
      <dt>Betriebsstunden</dt><dd>${blank()}</dd>
      <dt>Nächste Prüfung</dt><dd>${blank()}</dd>
      <dt>Prüfer / Stelle</dt><dd>${blank()}</dd>
    </dl>
    <div class="box pre pa-notes">Mängel / Bemerkungen:</div>

    <p class="pa-back"><strong>Nach der Fahrt:</strong> Prüfbericht und diesen Zettel in der Werkstatt abgeben.
      Wurden Mängel festgestellt, bitte zusätzlich in der App als Mangel melden.</p>

    <div class="sign pa-sign"><div>Datum, Unterschrift Fahrer</div><div>Datum, Unterschrift Werkstatt</div></div>`);
}

async function main() {
  const id = Number(location.pathname.split('/').pop());
  try {
    data = await api(`/inspections/vehicle/${id}`);
  } catch (e) {
    setHtml(doc, html`<p>${e.message}</p>${e.status === 401 ? html`<p><a href="/">Zur Anmeldung</a></p>` : ''}`);
    return;
  }
  if (!data.inspections.some((i) => i.status === 'ueberfaellig' || i.status === 'bald')) {
    setHtml(doc, html`<p>Für ${data.vehicle.number} ${data.vehicle.name} ist im Moment keine Prüfung fällig.</p>`);
    return;
  }
  render();
  for (const el of ['f-driver', 'f-place', 'f-when', 'f-soon']) $(el).addEventListener('input', render);
}

main();
