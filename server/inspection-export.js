// Prüffristen als Excel-Liste: Blatt „Prüffristen“ (eine Zeile je Frist, dringendste zuerst)
// und Blatt „Je Fahrzeug“ (Zusammenfassung mit nächster Fälligkeit).
import { INSPECTION_STATUS, VEHICLE_TYPES, labelOf } from '../public/js/constants.js';
import { writeXlsx } from './xlsx-write.js';

const STATUS_STYLE = { ueberfaellig: 'red', bald: 'orange', ok: 'green', offen: 'grey' };
const fmtYmd = (s) => (s ? s.split('-').reverse().join('.') : '');
const num = (n) => (n === null || n === undefined ? null : Number(n));

function statusText(i) {
  if (i.status === 'offen' && i.due_hours != null && !i.current_hours) return 'Bh-Stand fehlt';
  return labelOf(INSPECTION_STATUS, i.status);
}

/** „seit 12 Tagen überfällig“, „in 20 Tagen“, „40 Bh drüber“ … */
export function restText(i) {
  const parts = [];
  if (i.days_left !== null && i.days_left !== undefined) {
    const d = i.days_left;
    parts.push(d < 0 ? `seit ${-d} Tag${d === -1 ? '' : 'en'} überfällig` : d === 0 ? 'heute fällig' : `in ${d} Tag${d === 1 ? '' : 'en'}`);
  }
  if (i.hours_left !== null && i.hours_left !== undefined) {
    parts.push(i.hours_left <= 0 ? `${-i.hours_left} Bh drüber` : `noch ${i.hours_left} Bh`);
  }
  return parts.join(', ');
}

const intervalText = (i) => [i.interval_months ? `${i.interval_months} Monate` : '', i.interval_hours ? `${i.interval_hours} Bh` : '']
  .filter(Boolean).join(' / ');

export function inspectionWorkbook(list, { today, filterText = '' }) {
  const c = { ueberfaellig: 0, bald: 0, ok: 0, offen: 0 };
  for (const i of list) c[i.status]++;
  const summary = `Überfällig: ${c.ueberfaellig} · Bald fällig: ${c.bald} · In Ordnung: ${c.ok}${c.offen ? ` · Ohne Termin: ${c.offen}` : ''}`
    + `${filterText ? ` · Filter: ${filterText}` : ''}`;

  const head = ['Status', 'Nr.', 'Fahrzeug', 'Kennzeichen', 'Art', 'Prüfung', 'Fällig am', 'Restzeit', 'Fällig bei Bh', 'Bh aktuell',
    'Letzte Prüfung', 'Bh letzte Prüfung', 'Intervall', 'Notiz'];
  const rows = [
    { cells: [{ v: `Prüffristen – Stand ${fmtYmd(today)}`, style: 'title' }], height: 22 },
    [{ v: summary, style: 'note' }],
    head.map((h) => ({ v: h, style: 'head' })),
    ...list.map((i) => [
      { v: statusText(i), style: STATUS_STYLE[i.status] },
      { v: String(i.vehicle.number), style: 'bold' },
      i.vehicle.name,
      i.vehicle.plate || '',
      labelOf(VEHICLE_TYPES, i.vehicle.type),
      i.label,
      i.due_date ? { v: i.due_date, date: true } : '',
      restText(i),
      num(i.due_hours),
      num(i.current_hours?.hours),
      i.last_date ? { v: i.last_date, date: true } : '',
      num(i.last_hours),
      intervalText(i),
      i.notes || '',
    ]),
  ];
  const sheet1 = {
    name: 'Prüffristen',
    columns: [13, 8, 30, 14, 10, 32, 12, 24, 12, 11, 13, 12, 16, 40].map((width) => ({ width })),
    rows,
    freeze: 3,
    autoFilter: `A3:N${Math.max(3, rows.length)}`,
    merges: ['A1:N1', 'A2:N2'],
  };

  // Je Fahrzeug: dringendste Frist zuerst (Liste ist bereits nach Dringlichkeit sortiert)
  const byVehicle = new Map();
  for (const i of list) {
    const v = byVehicle.get(i.vehicle.id) || { vehicle: i.vehicle, items: [] };
    v.items.push(i);
    byVehicle.set(i.vehicle.id, v);
  }
  const vRows = [...byVehicle.values()];
  const rank = { ueberfaellig: 3, bald: 2, ok: 1, offen: 0 };
  vRows.sort((a, b) => rank[b.items[0].status] - rank[a.items[0].status]
    || String(a.vehicle.number).localeCompare(String(b.vehicle.number), 'de', { numeric: true }));
  const head2 = ['Status', 'Nr.', 'Fahrzeug', 'Kennzeichen', 'Überfällig', 'Bald fällig', 'Prüfungen gesamt', 'Was ist fällig / als Nächstes'];
  const rows2 = [
    { cells: [{ v: `Prüffristen je Fahrzeug – Stand ${fmtYmd(today)}`, style: 'title' }], height: 22 },
    [{ v: summary, style: 'note' }],
    head2.map((h) => ({ v: h, style: 'head' })),
    ...vRows.map(({ vehicle, items }) => {
      const top = items[0];
      const due = items.filter((i) => i.status === 'ueberfaellig' || i.status === 'bald');
      const what = (due.length ? due : [top]).map((i) => `${i.label}${i.due_date ? ` (${fmtYmd(i.due_date)})` : ''}${restText(i) ? ` – ${restText(i)}` : ''}`).join('\n');
      return [
        { v: statusText(top), style: STATUS_STYLE[top.status] },
        { v: String(vehicle.number), style: 'bold' },
        vehicle.name,
        vehicle.plate || '',
        items.filter((i) => i.status === 'ueberfaellig').length,
        items.filter((i) => i.status === 'bald').length,
        items.length,
        what,
      ];
    }),
  ];
  const sheet2 = {
    name: 'Je Fahrzeug',
    columns: [13, 8, 30, 14, 11, 11, 10, 70].map((width) => ({ width })),
    rows: rows2,
    freeze: 3,
    autoFilter: `A3:H${Math.max(3, rows2.length)}`,
    merges: ['A1:H1', 'A2:H2'],
  };
  return writeXlsx([sheet1, sheet2]);
}
