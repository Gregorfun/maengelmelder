// Hilfsfunktionen: sicheres HTML-Templating, Formatierung, Toasts, Speicher.

class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export function esc(v) {
  return String(v ?? '').replace(/[&<>"'`]/g, (c) => ESC[c]);
}

function render(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

/**
 * Tagged Template: Alle eingesetzten Werte werden escaped, außer sie stammen
 * selbst aus html`…`. So kann kein Benutzertext als HTML interpretiert werden.
 */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

export function setHtml(el, content) {
  el.innerHTML = render(content);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const TZ = 'Europe/Berlin';
const dtFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const dFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const tFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const ymdFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const numFmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });

export function fmtDateTime(iso) {
  return iso ? `${dtFmt.format(new Date(iso))} Uhr` : '';
}
export function fmtDate(iso) {
  return iso ? dFmt.format(new Date(iso)) : '';
}
export function fmtTime(iso) {
  return iso ? tFmt.format(new Date(iso)) : '';
}
/** 'JJJJ-MM-TT' → 'TT.MM.JJJJ' */
export function fmtYmd(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-');
  return `${d}.${m}.${y}`;
}
export function todayYmd() {
  return ymdFmt.format(new Date());
}
export function fmtNum(n) {
  return n === null || n === undefined ? '' : numFmt.format(n);
}
/** Geschätzte Dauer als Text, z. B. „2 Tage + 3 Std.“ (leer, wenn nichts angegeben). */
export function fmtDuration(days, hours) {
  const parts = [];
  if (days) parts.push(`${fmtNum(days)} ${days === 1 ? 'Tag' : 'Tage'}`);
  if (hours) parts.push(`${fmtNum(hours)} Std.`);
  return parts.join(' + ');
}
export function fmtAgo(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'gerade eben';
  if (s < 3600) return `vor ${Math.floor(s / 60)} Min.`;
  if (s < 86400) return `vor ${Math.floor(s / 3600)} Std.`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'vor 1 Tag' : `vor ${d} Tagen`;
}
export function fmtSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${numFmt.format(Math.round(bytes / 1024 / 1024 * 10) / 10)} MB`;
}

export function toast(message, type = 'info', ms = 3000) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = message;
  box.append(el);
  while (box.children.length > 3) box.firstElementChild.remove();
  setTimeout(() => el.remove(), ms);
}

export function debounce(fn, ms = 300) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** localStorage/sessionStorage mit Fehlerschutz (privater Modus, gesperrte Speicher). */
export const store = {
  get(key, fallback = null, area = 'local') {
    try {
      const v = (area === 'session' ? sessionStorage : localStorage).getItem(key);
      return v === null ? fallback : v;
    } catch {
      return fallback;
    }
  },
  set(key, value, area = 'local') {
    try {
      (area === 'session' ? sessionStorage : localStorage).setItem(key, String(value));
    } catch { /* egal */ }
  },
  remove(key, area = 'local') {
    try {
      (area === 'session' ? sessionStorage : localStorage).removeItem(key);
    } catch { /* egal */ }
  },
};

export function navigate(hash, { replace = false } = {}) {
  if (replace) location.replace(hash);
  else location.hash = hash;
}

const SAFE_TAGS = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SUB', 'SUP', 'SPAN', 'DIV',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH',
  'CAPTION', 'COLGROUP', 'COL', 'HR', 'PRE', 'BLOCKQUOTE']);
const VOID_TAGS = new Set(['BR', 'HR', 'COL']);

/**
 * HTML aus der Werkstatt-Plattform (Reparaturhistorie, Datenblätter, Mängellisten) sicher
 * übernehmen: Es bleiben nur Text und eine Positivliste harmloser Elemente; Attribute nur
 * colspan/rowspan als Zahl. Skripte, Links, Bilder, Styles usw. fallen weg.
 */
export function legacyHtml(source) {
  const doc = new DOMParser().parseFromString(String(source || ''), 'text/html');
  const walk = (node) => {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) out += esc(child.nodeValue);
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE') continue;
        if (!SAFE_TAGS.has(tag)) {
          out += walk(child);
          continue;
        }
        let attrs = '';
        for (const a of ['colspan', 'rowspan']) {
          const v = child.getAttribute(a);
          if (v && /^\d{1,3}$/.test(v)) attrs += ` ${a}="${v}"`;
        }
        const t = tag.toLowerCase();
        out += VOID_TAGS.has(tag) ? `<${t}${attrs}>` : `<${t}${attrs}>${walk(child)}</${t}>`;
      }
    }
    return out;
  };
  return new SafeHtml(walk(doc.body));
}

/** Suchtreffer-Ausschnitt: Markierungen \u0001…\u0002 (vom Server) als <mark>, Rest escaped. */
export function markSnippet(s) {
  return new SafeHtml(esc(s).replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>'));
}
