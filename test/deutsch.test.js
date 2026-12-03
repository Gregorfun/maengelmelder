// Bauteilnamen nur auf Deutsch (BMK-Listen und Grove-Schaltpläne enthalten mehrere Sprachen).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { componentName } from '../server/legacy.js';
import { germanName, looksForeign } from '../server/german.js';

const name = (description, o = {}) => germanName({ crane_model: 'LTM1090-4.2', description, ...o });

test('fremdsprachige Namen fallen weg', () => {
  for (const t of ['Proiettore\ntelecamera, 20 W', 'Wiper motor front screen,\n60 W', 'Unidad de teclado TE1 derecha', 'Pedal sensor gas pedal', 'Faro suspendido en el tramo superior, 40 W']) assert.equal(name(t), '', t);
});

test('deutsche Namen bleiben, Anhänge fallen weg', () => {
  assert.equal(name('Magnetventil,\nZuschaltung Kühlwasser-\nheizung'), 'Magnetventil, Zuschaltung Kühlwasserheizung');
  assert.equal(name('Winkelgeber LA 2\nLSB Adr\n1 4'), 'Winkelgeber LA 2');
  assert.equal(name('Wischermotor\nFrontscheibe,\n60 W\nliebherr\nE\nD'), 'Wischermotor Frontscheibe, 60 W');
  assert.equal(looksForeign('Motor Öldruck'), false);
  assert.equal(looksForeign('Horn links'), false);
  assert.equal(looksForeign('Drehwerk'), false);
});

test('Grove: nur der deutsche Teil', () => {
  assert.equal(name('Drehwerksbremse rechts\nslewing gear brake right', { crane_model: 'GMK5150XL', title: 'Drehwerksbremse rechts' }), 'Drehwerksbremse rechts');
});

test('Reiter Bauteile: keine fremden Namen und keine Reste', () => {
  const tab = (description, o = {}) => componentName({ crane_model: 'LTM1110-5.1', description, ...o });
  for (const t of ['Angle sensor, base', 'Angle sensor', 'Pneumatic connection for', 'Hoist gear 1', 'Wiper motor roof, 60 W', 'Ventilador, 5 W', 'Eje 1', 'Llave de paso', 'Pompa portata variabile', 'Cable drum LT 300/379', 'Wiper motor front screen,\n60 W', 'Proiettore\ntelecamera, 20 W\n(sz. fig.)\nliebherr', '60 W']) assert.equal(tab(t), '', t);
  assert.equal(tab('Druckregelventil PCV Pressure-'), 'Druckregelventil PCV');
  assert.equal(tab(null, { group_name: 'NOTBETRIEB Widerstände' }), 'NOTBETRIEB Widerstände');
  for (const t of ['Freigabe Hydraulik (Load Sensing)', 'Motor Gebläse', 'Wischermotor Dach, 60 W', 'Bluetooth Terminal (BTT)', 'Generator', 'Bedien- und Kontrolleinheit']) assert.equal(tab(t), t, t);
  assert.equal(tab('Magnetventil,\nAusleger'), 'Magnetventil, Ausleger');
});
