// Deutsch erkennen: Die BMK-Listen wiederholen Einträge in mehreren Sprachen, und der Import konnte sie nicht immer
// trennen. Angezeigt wird nur Deutsch (Wortlisten wie in der Werkstatt-Plattform, app/language.py).
const words = (s) => new Set(s.trim().split(/\s+/));

const SETS = {
  de: words(`
    und für mit der die das von zum zur bei ein aus auf nicht links rechts vorne hinten oben unten schalter ventil geber
    druck fahrerhaus kabelstrang steuerung beleuchtung leuchte stecker steckdose sicherung heizung motor getriebe achse
    abstützung ausleger winde drehwerk bremse lenkung freigabe hydraulik`),
  en: words(`
    and for with the of to at on not left right front rear top bottom switch valve pressure cab driver harness control
    lighting light socket fuse heating engine gearbox axle outrigger boom winch slewing brake steering unit fittings hold
    keyboard controls crane hydraulic ignition sequence sensors monitoring support cylinder relay relays drive fresh metering
    point component carrier resistor diagnosis plug supply luffing pump activation loudspeaker speaker indicator illumination
    sliding beams rotating charge downstream author issue fuel contact gas pedal wiper screen charging operation inductive
    operator shut air central lubrication camera supervise lock door house antenna mirror fan mounting floodlight auxiliary
    remote signal horn seat window washer angle hoist gear head pneumatic connection socket roof plug reservoir
    water ball cock drum cable rope length temperature reading reconditioned down filling lifting draining cooling agent
    cooler coolers vacuum diaphragm impulse tachograph found each tele-pinning pinning feed voltage converter load tilting
    indicators press interior combi contents exchanger heat from oil`),
  fr: words(`
    et pour avec le la les des du de sur gauche droite avant arrière haut bas interrupteur soupape capteur pression cabine
    faisceau commande éclairage prise fusible chauffage moteur boîte essieu flèche treuil frein direction système hydraulique
    côté condition démarreur véhicule équipements spéciaux armoire électrique pneumatique appareil projecteur caméra clavier
    ventilateur essuie-glace unité amortisseur bruit conduite
    dosage refroidissement recevant contour phare claxon`),
  es: words(`
    y para con el la los las del de en izquierda derecha delante detrás arriba abajo interruptor válvula presión cabina mazo
    mando iluminación enchufe fusible calefacción motor caja eje pluma cabrestante freno dirección sistema aire comprimido
    estabilizadores conexión medición equipamiento especial mecanismo cilindro cilindros acumulador codificador depósito
    suspensión generalidades sobre equipo giratorio funciones grado gases escape rojo describe manual instrucciones incluye
    entre otros elementos juego rodillos alternador transmisor tubo mezcla parte trasera lado derecho trampilla activación
    bajar relé requisito bloqueos diferenciales distribuidora vías alimentación temperatura exterior diésel menús pantalla
    táctil columna componentes eléctrico grúa hidráulico filtro faro tramo superior suspendido ventilador unidad teclado
    limpiaparabrisas cámara bloque conector resistencia conmutador flujo carencia descenso difer longitudinal faros
    traseros funcionamiento emergencia embulonado generador intermitente llave paso llenado delantero manguito presostato
    toma corriente transformador cilindrada`),
  it: words(`
    e per con il lo la gli le del di su sinistra destra anteriore posteriore alto basso interruttore valvola sensore
    pressione cabina cablaggio comando illuminazione presa fusibile riscaldamento motore cambio asse braccio argano freno
    sterzo della dotazione speciale impianto idraulico pneumatico connettore armadio elettrico blocco stadio monitoraggio
    posizione commutatore esempi elettrovalvola vie rotazione gru stabilizzazione catena cinematica utilizzatore secondario
    ammortizzatori degli assi trattamento scarico allestimenti addizionali speciali regolazione numero giri vuoto dipendente
    livello veicolo sospensione componenti montaggio collegamenti collegamento cortocircuito pulegge solo trasmettitore
    brandeggio termostato filtro compressore longherone scorrevole lunghezza cavo piattaforma girevole quadro telescopico
    frenante sterzante attivo proiettore telecamera tastiera ventola faro unità tergicristallo alimentazione esterna
    centralina serbatoio codice generatore identificazione zavorra peso luce ingombro pompa dosaggio portata variabile
    raccordo mandata selettore circuito spina trasduttore trasduttori induttivo angolo punta ribaltabile emergenza`),
};
const EINDEUTIG = words('eje'); // kurz, aber sicher nicht deutsch
const NEUTRAL = words('motor signal diesel system sensor horn');
const FOREIGN_ANY = new Set(['en', 'fr', 'es', 'it'].flatMap((l) => [...SETS[l]])); // „ventilador“ enthält „ventil“
const WORD_RE = /[a-zäöüßàâçéèêëîïôûùáíóúñìò]+/g;
const GERMAN_PART = /ventil|pumpe|geber|schalter|zylinder|leuchte|stecker|druck|kabine|behälter|speicher|scheinwerfer|sicherung|relais|anlage|getriebe|schrank|taster|heizung|temperatur|modul|ung$|ungs|keit$|heit$/;
const FOREIGN_LETTERS = /[àâçéèêëîïôûùáíóúñìò]/g;

/** > 0: deutsch, < 0: andere Sprache, 0: nicht zu erkennen. */
export function germanScore(text) {
  const t = String(text || '').toLowerCase().replace(/load[ -]sensing/g, ''); // Fachbegriff auch im Deutschen
  const ws = t.match(WORD_RE) || [];
  const german = ws.filter((w) => (SETS.de.has(w) && !NEUTRAL.has(w)) || (GERMAN_PART.test(w) && !FOREIGN_ANY.has(w))).length + 2 * (t.match(/[äöüß]/g) || []).length;
  let foreign = 0;
  for (const lang of ['en', 'fr', 'es', 'it']) {
    const long = ws.filter((w) => (w.length > 3 || EINDEUTIG.has(w)) && !NEUTRAL.has(w) && SETS[lang].has(w)).length;
    // „la“, „de“, „des“ allein beweisen nichts: „Winkelgeber LA 2“ ist deutsch
    const short = long ? ws.filter((w) => w.length <= 3 && SETS[lang].has(w)).length : 0;
    foreign = Math.max(foreign, long + short);
  }
  return german - foreign - 2 * (t.match(FOREIGN_LETTERS) || []).length;
}

export const looksForeign = (text) => germanScore(text) < 0;

// Ab hier folgen in verklebten Beschreibungen LSB-Adressen, Seitenfuß oder Reste anderer Spalten
const STOP_LINE = /^(LSB (\w )?(Adr|Dir)|Hinweis$|liebherr$|LT[MCF][ \d]|\(aus älterer|Copyright|Customer Service|[A-F0-9]$|- ?\d+ ?-$)/i;

// „60 W“, „2 6“, „(sz. fig.)“ sind Reste eines Eintrags, kein Name
const hasWord = (s) => (s.replace(/\(sz\. fig\.\)|liebherr/gi, '').match(/\p{L}{3,}/gu) || []).length > 0;

/** „Druckregelventil PCV Pressure-“: angefangene Übersetzung am Ende der Zeile abschneiden. */
function dropForeignEnd(s) {
  const m = /^(.+?)[\s/]+(\p{L}+)-$/u.exec(s);
  return m && looksForeign(m[2]) ? m[1] : s;
}

/** Deutscher Name eines Bauteils (kb_components) oder '' – fremdsprachige Zeilen fallen weg. */
export function germanName(c, max = 90) {
  // Grove: Titel deutsch, Beschreibung „deutsch\nenglisch“
  if (/^GMK/.test(c.crane_model || '')) return String(c.title || c.description || '').split('\n')[0].trim().slice(0, max);
  const lines = [];
  for (const raw of String(c.description || '').split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (/^liebherr$/i.test(l) && !lines.length) continue;
    if (STOP_LINE.test(l)) break;
    if (lines.length && looksForeign(l)) {
      if (germanScore(dropForeignEnd(lines.join(' '))) <= 0 && looksForeign(`${lines.join(' ')} ${l}`)) return ''; // „Oil filter“ + „from the oil coolers“
      break;
    }
    lines.push(l);
    if (lines.length >= 5) break;
  }
  const name = lines.join(' ').replace(/(\p{Ll})- (?!(?:und|oder|and)\b)(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ').replace(/[\s,;]+$/, '').trim();
  const clean = dropForeignEnd(name);
  if (!hasWord(clean) || looksForeign(clean)) return '';
  return clean.length > max ? `${clean.slice(0, max).replace(/[\s,;(]+\S*$/, '')} …` : clean;
}

/** Ohne sicheren deutschen Namen: erste Zeile, wenn sie nicht fremd ist; Titel oder Gruppe nur ohne Beschreibung. */
export function germanFallback(c) {
  const ok = (t) => t && hasWord(t) && !STOP_LINE.test(t) && !looksForeign(t);
  const first = String(c.description || '').split('\n').map((l) => l.trim()).find((l) => l && !/^LSB/i.test(l) && !/^\d+$/.test(l));
  if (first) return (ok(first) && (germanScore(first) > 0 || !looksForeign(String(c.description).split('\n').slice(0, 3).join(' ')))) || /^F\d+ - F\d+$/.test(first) ? first : '';
  return [c.title, c.group_name].find(ok) || '';
}
