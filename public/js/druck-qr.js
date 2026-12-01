// QR-Aufkleber drucken (/druck/qr-aufkleber) – Raster für A4.
import { api } from './api.js';
import { html, setHtml } from './util.js';

const sheet = document.getElementById('sheet');
const typeSel = document.getElementById('type-filter');
const copies = document.getElementById('copies');
let vehicles = [];

function render() {
  const n = Math.min(20, Math.max(1, Number(copies.value) || 1));
  const list = vehicles.filter((v) => !typeSel.value || v.type === typeSel.value).flatMap((v) => Array(n).fill(v));
  if (!list.length) {
    setHtml(sheet, html`<p>Keine aktiven Fahrzeuge vorhanden.</p>`);
    return;
  }
  setHtml(sheet, list.map((v) => html`<div class="label">
    <img src="/api/vehicles/${v.id}/qr.svg" alt="QR-Code ${v.number}">
    <div><div class="nr">${v.number}</div><div class="plate">${v.plate}</div><div class="name">${v.name}</div></div>
    <div class="cta">Mangel melden: QR-Code mit dem Handy scannen</div>
  </div>`));
}

async function main() {
  try {
    ({ vehicles } = await api('/vehicles'));
  } catch (e) {
    setHtml(sheet, html`<p>${e.message}</p>${e.status === 401 ? html`<p><a href="/">Zur Anmeldung</a></p>` : ''}`);
    return;
  }
  render();
}

typeSel.addEventListener('change', render);
copies.addEventListener('input', render);
document.getElementById('print-btn').addEventListener('click', () => window.print());
main();
