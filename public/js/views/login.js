import { api } from '../api.js';
import { $, html, setHtml, store } from '../util.js';

export function mount(root, { onLoggedIn }) {
  const pending = store.get('mm_pending_vehicle', null, 'session');
  setHtml(root, html`
    <section class="login-wrap">
      <form class="card login-card" novalidate>
        <div class="brand-big">
          <img src="/icons/icon.svg" alt="" width="52" height="52">
          <h1>Mängelmelder</h1>
        </div>
        ${pending ? html`<p class="hint">Nach der Anmeldung wird Fahrzeug <strong>${pending}</strong> übernommen.</p>` : ''}
        <label class="field"><span>Benutzername</span>
          <input name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>
        </label>
        <label class="field"><span>Passwort</span>
          <input name="password" type="password" autocomplete="current-password" required>
        </label>
        <p class="form-error" role="alert" hidden></p>
        <button class="btn btn-primary btn-lg btn-block" type="submit">Anmelden</button>
      </form>
    </section>`);

  const form = $('form', root);
  const err = $('.form-error', root);
  const btn = $('[type=submit]', root);
  form.username.focus();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const username = form.username.value.trim();
    const password = form.password.value;
    if (!username || !password) {
      err.textContent = 'Bitte Benutzername und Passwort eingeben.';
      err.hidden = false;
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Anmelden …';
    try {
      const data = await api('/auth/login', { method: 'POST', body: { username, password } });
      onLoggedIn(data);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      form.password.select();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Anmelden';
    }
  });
}
