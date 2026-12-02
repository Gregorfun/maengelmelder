// Modale Dialoge auf Basis von <dialog>.
import { html, setHtml } from './util.js';

/**
 * Formular-Dialog. onSubmit(formData, form) darf einen Fehler werfen –
 * die Meldung wird im Dialog angezeigt. Ergebnis: Rückgabewert von onSubmit, sonst null.
 */
export function formDialog({ title, content, okLabel = 'Speichern', cancelLabel = 'Abbrechen', closeLabel = 'Schließen', danger = false, wide = false, onSubmit }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = wide ? 'dlg dlg-wide' : 'dlg';
    setHtml(dlg, html`
      <form class="dlg-form" novalidate>
        <header class="dlg-head">
          <h2>${title}</h2>
          <button type="button" class="icon-btn" data-close aria-label="${closeLabel}">×</button>
        </header>
        <div class="dlg-body">
          ${content}
          <p class="form-error" role="alert" hidden></p>
        </div>
        <footer class="dlg-foot">
          <button type="button" class="btn" data-close>${cancelLabel}</button>
          <button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${okLabel}</button>
        </footer>
      </form>`);
    document.body.append(dlg);
    const form = dlg.querySelector('form');
    const errEl = dlg.querySelector('.form-error');
    const submitBtn = dlg.querySelector('[type=submit]');
    let done = false;

    const close = (value) => {
      if (done) return;
      done = true;
      dlg.close();
      dlg.remove();
      resolve(value);
    };
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });
    dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(null)));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!form.reportValidity()) return;
      submitBtn.disabled = true;
      errEl.hidden = true;
      try {
        const result = onSubmit ? await onSubmit(new FormData(form), form) : true;
        close(result ?? true);
      } catch (err) {
        errEl.textContent = err.message || String(err);
        errEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    });
    dlg.showModal();
    dlg.querySelector('input:not([type=hidden]), textarea, select')?.focus();
  });
}

export async function confirmDialog(message, { title = 'Bitte bestätigen', okLabel = 'OK', danger = false } = {}) {
  const r = await formDialog({ title, content: html`<p>${message}</p>`, okLabel, danger });
  return Boolean(r);
}

/** Textabfrage, z. B. Ablehnungsgrund. Gibt den Text oder null zurück. */
export async function promptDialog({ title, label, okLabel = 'OK', multiline = false, required = true, danger = false, value = '' }) {
  return formDialog({
    title,
    okLabel,
    danger,
    content: html`<label class="field"><span>${label}</span>
      ${multiline
        ? html`<textarea name="value" rows="4" maxlength="1000" ${required ? html`required` : ''}>${value}</textarea>`
        : html`<input name="value" value="${value}" maxlength="1000" ${required ? html`required` : ''}>`}
    </label>`,
    onSubmit: (fd) => {
      const v = String(fd.get('value') || '').trim();
      if (required && !v) throw new Error('Bitte ausfüllen.');
      return v;
    },
  });
}
