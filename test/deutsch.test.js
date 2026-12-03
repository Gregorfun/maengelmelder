// Bauteilnamen nur auf Deutsch (BMK-Listen und Grove-Schaltpläne enthalten mehrere Sprachen).
import assert from 'node:assert/strict';
import { test } from 'node:test';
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
