// Werkzeuge der Reparaturhilfe: geführte Fehlersuche, Hilfe nach Symptom, ähnliche Reparaturen,
// Leitungsweg bestätigen und Ersatzteil zu einem Bauteil suchen. Klicks werden einmal für die ganze App behandelt.
import { api } from './api.js';
import { formDialog, promptDialog } from './dialog.js';
import { fmtYmd, html, setHtml, toast } from './util.js';

const json = (o) => JSON.stringify(o);

/* ---------------------------------------------------------- Geführte Fehlersuche */

const STATE = { ok: ['✓', 'in Ordnung'], nok: ['✗', 'nicht in Ordnung'], uebersprungen: ['–', 'übersprungen'] };

/** Was tun, wenn ein Schritt „nicht in Ordnung“ ist? Allgemeine Werkstattpraxis. */
export function nokHint(text) {
  if (/Sicherung/i.test(text)) return 'Sicherung ersetzen. Fällt sie wieder, Kurzschluss im Stromkreis suchen: Verbraucher abziehen und erneut messen.';
  if (/Stecker|Pin|Kontakt/i.test(text) && !/messen/i.test(text)) return 'Stecker reinigen, Pins richten oder ersetzen, danach Funktion erneut prüfen.';
  if (/Versorgung|Masse|24 V|Spannung/i.test(text)) return 'Versorgung bzw. Masse bis zur Sicherung zurückverfolgen und die Leitung auf Durchgang prüfen.';
  if (/Signal|messen/i.test(text)) return 'Liegt das Signal am Steuergerät an, aber nicht am Bauteil: Leitung und Zwischenstecker prüfen. Fehlt es schon am Steuergerät: Versorgung und Freigaben des Ausgangs prüfen.';
  if (/Durchgang|Leitung|Kabel/i.test(text)) return 'Leitung zwischen den Steckern messen und die defekte Ader instand setzen.';
  return 'Bauteil instand setzen oder tauschen, danach Fehler löschen und Funktion erneut prüfen.';
}

/**
 * Prüfschritte eines Codes oder Signals. rows: Ergebnisse des Auftrags zu diesem Code (null = nur Liste).
 * Der erste offene Schritt ist aufgeklappt; jedes Ergebnis wird sofort im Auftrag gespeichert.
 */
export function guidedSteps(code, checklist, { rows = null, orderId = null, disabled = false } = {}) {
  const tag = (c) => (c.source === 'hersteller' ? html` <span class="tag">Hersteller</span>` : c.source === 'schaltplan' ? html` <span class="tag">Schaltplan</span>` : '');
  const cls = (c) => (c.source === 'hersteller' || c.source === 'schaltplan' ? 'hersteller' : '');
  if (!rows) return html`<ol class="hilfe-schritte">${checklist.map((c) => html`<li class="${cls(c)}">${c.text}${tag(c)}</li>`)}</ol>`;
  // Geführt: erst prüfen, „tauschen“ kommt zuletzt
  const swap = (c) => /\btausch(en)?\b/i.test(c.text) && !/prüfen|messen/i.test(c.text);
  checklist = [...checklist.filter((c) => !swap(c)), ...checklist.filter(swap)];
  const by = new Map(rows.map((r) => [r.step, r]));
  const open = checklist.findIndex((c) => !by.has(c.text));
  const done = checklist.filter((c) => by.has(c.text)).length;
  const btn = (c, result, label, extra = '') => html`<button type="button" class="btn btn-sm ${extra}" data-check="${json({ order: orderId, code, step: c.text, result })}">${label}</button>`;
  return html`<div class="pruef">
    <div class="pruef-stand small"><progress max="${checklist.length}" value="${done}"></progress> ${done} von ${checklist.length} Schritten</div>
    <ol class="hilfe-schritte">${checklist.map((c, i) => {
      const r = by.get(c.text);
      const now = !disabled && i === open;
      return html`<li class="${cls(c)} ${r ? `pruef-${r.result}` : ''} ${now ? 'pruef-jetzt' : ''}">
        ${r ? html`<button type="button" class="pruef-zeichen" data-check="${json({ order: orderId, code, step: c.text, result: null })}" ${disabled ? html`disabled` : ''}
          title="${STATE[r.result][1]} (${r.user}) – antippen zum Zurücksetzen">${STATE[r.result][0]}</button> ` : ''}<span>${c.text}</span>${tag(c)}
        ${r?.note ? html`<div class="small muted">Messwert: ${r.note}</div>` : ''}
        ${r?.result === 'nok' ? html`<div class="pruef-hinweis small">→ ${nokHint(c.text)}
          ${disabled ? '' : html`<div class="row"><button type="button" class="btn btn-sm" data-cause="${json({ code, cause: c.text })}">Das war die Ursache</button></div>`}</div>` : ''}
        ${now ? html`<div class="pruef-knoepfe">
          <input class="pruef-wert" maxlength="200" placeholder="Messwert / Notiz (freiwillig)" aria-label="Messwert oder Notiz">
          <div class="row">${btn(c, 'ok', '✓ In Ordnung', 'btn-primary')}${btn(c, 'nok', '✗ Nicht in Ordnung')}${btn(c, 'uebersprungen', 'Überspringen', 'btn-ghost')}</div></div>` : ''}</li>`;
    })}</ol></div>`;
}

/** Ergebnisse der Prüfschritte als Text für den Abschlussbericht. */
export function checksText(checks) {
  const lines = [];
  for (const code of [...new Set(checks.map((c) => c.code))]) {
    lines.push(`${code}:`);
    for (const c of checks.filter((x) => x.code === code && x.result !== 'uebersprungen')) {
      lines.push(`- ${c.step} → ${STATE[c.result][1]}${c.note ? ` (${c.note})` : ''}`);
    }
  }
  return lines.join('\n');
}

/* ---------------------------------------------------------- Bestätigen */

/** „aus dem Plan gelesen“ / „von uns bestätigt“ mit Knöpfen. */
export function voteLine(v, ctx) {
  if (!v) return '';
  const state = v.no ? html`<span class="badge badge-red">⚠ ${v.no}× „stimmt nicht“ gemeldet</span>`
    : v.yes ? html`<span class="badge badge-green">✓ ${v.yes}× am Kran bestätigt</span>` : html`<span class="badge">aus dem Plan gelesen, nicht bestätigt</span>`;
  const b = (vote, label) => html`<button type="button" class="btn btn-sm ${v.mine === vote ? 'on' : ''}" aria-pressed="${v.mine === vote}" data-vote="${json({ ...ctx, vote })}">${label}</button>`;
  return html`<div class="hilfe-votum small">${state} ${b('stimmt', '👍 Stimmt')}${b('falsch', '👎 Stimmt nicht')}
    ${v.notes.map((n) => html`<div class="muted">„${n.note}“ – ${n.user}</div>`)}</div>`;
}

/* ---------------------------------------------------------- Ersatzteil */

export function partButton(p) {
  if (!p.vehicle_id) return '';
  return html` <button type="button" class="btn btn-sm btn-ghost hilfe-teil" data-part="${json({ vehicle: p.vehicle_id, bmk: p.bmk, q: p.name || p.kind || '', article: p.article?.article_no || '' })}">
    ${p.article ? html`🧩 <span class="mono">${p.article.article_no}</span> ${p.article.name}` : '🧩 Ersatzteil'}</button>`;
}

async function partDialog(ctx, btn) {
  let rows = [];
  const search = async (q, box) => {
    setHtml(box, html`<p class="loading">Wird gesucht …</p>`);
    try {
      rows = (await api(`/vehicles/${ctx.vehicle}/kb/parts?q=${encodeURIComponent(q)}`)).parts;
    } catch (e) {
      setHtml(box, html`<p class="form-error">${e.message}</p>`);
      return;
    }
    setHtml(box, rows.length ? html`<div class="stack">${rows.map((r, i) => html`<label class="teil-zeile"><input type="radio" name="teil" value="${i}">
      <span><strong class="mono">${r.article_no}</strong> ${r.name}<br><span class="small muted">${r.title} S. ${r.page_no}</span></span></label>`)}</div>`
      : html`<p class="muted">Nichts gefunden. Andere Wörter probieren, z. B. nur „Magnetventil“ – die Kataloge schreiben „KUEHLER“, „DRUCKGEBER“.</p>`);
  };
  const pending = formDialog({
    title: `Ersatzteil zu ${ctx.bmk}`,
    okLabel: 'Zuordnen',
    wide: true,
    content: html`<p class="small muted">Vorschläge aus dem Ersatzteilkatalog dieses Fahrzeugs. Der Katalog nennt keine Kennzeichen – bitte vor dem Bestellen mit der Katalogseite vergleichen.</p>
      <div class="row"><input id="teil-suche" value="${ctx.q}" maxlength="100" aria-label="Katalog durchsuchen"><button type="button" class="btn" id="teil-los">Suchen</button></div>
      <div id="teil-liste"></div>
      ${ctx.article ? html`<label class="teil-zeile"><input type="radio" name="teil" value="weg"><span>Zuordnung ${ctx.article} entfernen</span></label>` : ''}`,
    onSubmit: async (fd) => {
      const i = fd.get('teil');
      if (i == null) throw new Error('Bitte ein Teil auswählen.');
      const r = rows[Number(i)];
      const body = i === 'weg' ? { bmk: ctx.bmk, article_no: '' } : { bmk: ctx.bmk, article_no: r.article_no, name: r.name.split(' · ')[0], page_id: r.page_id };
      return (await api(`/vehicles/${ctx.vehicle}/kb/part-link`, { method: 'PUT', body })) || true;
    },
  });
  const dlg = [...document.querySelectorAll('dialog')].pop();
  const box = dlg.querySelector('#teil-liste');
  const input = dlg.querySelector('#teil-suche');
  const go = () => input.value.trim().length >= 3 && search(input.value.trim(), box);
  dlg.querySelector('#teil-los').addEventListener('click', go);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    go();
  });
  go();
  const res = await pending;
  if (!res) return;
  toast(res.link ? 'Ersatzteil gemerkt.' : 'Zuordnung entfernt.', 'ok');
  // Knopf und Daten an Ort und Stelle aktualisieren
  btn.dataset.part = json({ ...ctx, article: res.link?.article_no || '' });
  setHtml(btn, res.link ? html`🧩 <span class="mono">${res.link.article_no}</span> ${res.link.name}` : html`🧩 Ersatzteil`);
}

/* ---------------------------------------------------------- Symptom und ähnliche Reparaturen */

const nice = (t) => String(t || '').split(' ').map((w) => (w.length <= 3 || /\d/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase())).join(' ');

/** Knöpfe zu den Schaltplanseiten eines Leitungswegs, mit Markierung. */
export function pathButtons(t, act) {
  const list = t.pages?.length ? t.pages : t.page_id ? [{ page_id: t.page_id, sheet_key: t.sheet_key }] : [];
  return list.map((p, i) => html`<button type="button" class="btn btn-sm" ${act}="page" data-id="${p.page_id}" ${p.marks?.length ? html`data-marks="${json(p.marks)}"` : ''}>📐 ${i ? 'weiter auf ' : ''}Blatt ${p.sheet_key || ''}${p.marks?.length ? ' (Weg markiert)' : ''}</button>`);
}

/** Hilfe ohne Fehlercode. checksFor(code) liefert die Ergebnisse (null = nur Liste). */
export function symptomBlock(s, { act = 'data-action', checksFor = null, orderId = null, disabled = false } = {}) {
  if (!s) return '';
  const bmk = (p) => (p.bmk_page ? html`<button type="button" class="link-btn mono" ${act}="page" data-id="${p.bmk_page.page_id}" title="${p.bmk_page.title} S. ${p.bmk_page.page_no} öffnen">${p.bmk}</button>` : html`<strong class="mono">${p.bmk}</strong>`);
  return html`<div class="stack">
    ${s.signals.map((x, i) => html`<details class="card hilfe symptom" ${i === 0 ? html`open` : ''}>
      <summary><strong>${nice(x.label)}</strong> <span class="small muted">${x.parts.length ? `→ ${x.parts.map((p) => p.bmk).join(', ')}` : ''} · Stecker ${x.component}.${x.connector} Pin ${x.pin}</span></summary>
      <dl class="kv small">
        ${x.parts.length ? html`<dt>${x.parts.length > 1 ? 'Bauteile' : 'Bauteil'}</dt><dd><ul class="plain">${x.parts.map((p) => html`<li>${bmk(p)} ${p.name || p.kind || ''}${p.area ? html` <span class="muted">· ${p.area}</span>` : ''}${p.via === 'leitung' ? html` <span class="muted">(am Leitungsende, vermutlich)</span>` : ''}${partButton(p)}</li>`)}</ul></dd>` : ''}
        <dt>Anschluss</dt><dd>Steuergerät <strong class="mono">${x.component}</strong>, Stecker ${x.connector}, Pin ${x.pin}${x.signal ? html` <span class="mono muted">${x.signal}</span>` : ''}</dd>
        ${x.plugs.length ? html`<dt>Zwischenstecker</dt><dd>${x.plugs.map((p, j) => html`${j ? ', ' : ''}<span class="mono">${p.plug}</span> Pin ${p.pin}`)}</dd>` : ''}
        ${x.fuses.length ? html`<dt>Sicherung</dt><dd>${x.fuses.map((f, j) => html`${j ? ', ' : ''}<strong class="mono">${f.bmk}</strong>${f.rating ? ` ${f.rating}` : ''}${f.consumer ? html` <span class="muted">${nice(f.consumer)}</span>` : ''}`)}</dd>` : ''}
        ${x.codes.length ? html`<dt>Mögliche Codes</dt><dd>${x.codes.map((c) => html`<div><span class="mono">${c.code}</span> <span class="muted">${c.short_text}</span></div>`)}</dd>` : ''}
      </dl>
      <div class="rc-actions">${pathButtons(x, act)}</div>
      ${voteLine(x.votes, { model: x.model, document: x.document, point: x.key })}
      <h4>Prüfschritte</h4>${guidedSteps(x.key, x.checklist, { rows: checksFor ? checksFor(x.key) : null, orderId, disabled })}
    </details>`)}
    ${s.components.length ? html`<details class="card hilfe"><summary>Passende Bauteile aus der BMK-Liste (${s.components.length})</summary>
      <ul class="plain">${s.components.map((p) => html`<li>${bmk(p)} ${p.name || p.kind || ''}${p.area ? html` <span class="small muted">· ${p.area}</span>` : ''}${partButton(p)}</li>`)}</ul></details>` : ''}
    ${s.messages.length ? html`<details class="card hilfe"><summary>Meldungen der Kransteuerung (${s.messages.length})</summary>
      <ul class="plain">${s.messages.map((m) => html`<li><strong>${m.title}</strong>${m.remedy ? html`<div class="small pre">${m.remedy}</div>` : ''}</li>`)}</ul></details>` : ''}
  </div>`;
}

export function similarBlock(s) {
  if (!s) return '';
  return html`<p class="small">${s.same_vehicle ? html`<strong>${s.same_vehicle}×</strong> an diesem Fahrzeug, ` : ''}${s.same_model ? html`<strong>${s.same_model}×</strong> am gleichen Modell, ` : ''}${s.total} ähnliche Einträge insgesamt.</p>
    <ul class="plain aehnlich">${s.cases.map((c) => html`<li><span class="badge ${c.same_vehicle ? 'badge-green' : c.same_model ? 'badge-blue' : ''}">Fzg. ${c.vehicle || '–'}</span>
      <strong>${c.date ? fmtYmd(c.date) : ''}</strong>${c.source === 'bericht' ? html` <span class="small muted">Einsatzbericht</span>` : ''} ${c.text}
      ${c.cause ? html`<div class="small">Ursache: <strong>${c.cause}</strong></div>` : ''}${c.parts ? html`<div class="small muted">Teile: ${c.parts}</div>` : ''}</li>`)}</ul>`;
}

/* ---------------------------------------------------------- Klicks */

async function onCheck(btn) {
  const c = JSON.parse(btn.dataset.check);
  const note = btn.closest('.pruef-knoepfe')?.querySelector('.pruef-wert')?.value.trim() || '';
  btn.disabled = true;
  try {
    const { checks } = await api(`/orders/${c.order}/checks`, { method: 'POST', body: { code: c.code, step: c.step, result: c.result, note } });
    document.dispatchEvent(new CustomEvent('mm-checks', { detail: { orderId: c.order, checks } }));
  } catch (e) {
    btn.disabled = false;
    toast(e.message, 'error', 5000);
  }
}

async function onVote(btn) {
  const ctx = JSON.parse(btn.dataset.vote);
  let note = '';
  if (ctx.vote === 'falsch') {
    note = await promptDialog({ title: `${ctx.point}: Was stimmt nicht?`, label: 'Was habt ihr am Kran gefunden?', okLabel: 'Melden', multiline: true });
    if (!note) return;
  }
  try {
    const { votes } = await api('/kb/bestaetigen', { method: 'POST', body: { ...ctx, note } });
    const box = btn.closest('.hilfe-votum');
    const tmp = document.createElement('div');
    setHtml(tmp, voteLine(votes, { model: ctx.model, document: ctx.document, point: ctx.point }));
    box.replaceWith(tmp.firstElementChild);
    toast('Danke – gespeichert.', 'ok');
  } catch (e) {
    toast(e.message, 'error', 5000);
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest?.('[data-check],[data-vote],[data-part],[data-cause]');
    if (!el) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (el.dataset.check) onCheck(el);
    else if (el.dataset.vote) onVote(el);
    else if (el.dataset.part) partDialog(JSON.parse(el.dataset.part), el);
    else document.dispatchEvent(new CustomEvent('mm-cause', { detail: JSON.parse(el.dataset.cause) }));
  }, true);
}
