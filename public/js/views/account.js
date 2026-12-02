import { api } from '../api.js';
import { labelOf, ROLES } from '../constants.js';
import { $, html, setHtml, toast } from '../util.js';

export function mount(root, route, ctx) {
  const forced = ctx.user.must_change_password;
  setHtml(root, html`
    <section class="page narrow stack">
      <h1>Konto</h1>
      <div class="card">
        <dl class="kv">
          <dt>Name</dt><dd>${ctx.user.display_name}</dd>
          <dt>Benutzername</dt><dd>${ctx.user.username}</dd>
          <dt>Rolle</dt><dd>${labelOf(ROLES, ctx.user.role)}</dd>
        </dl>
      </div>
      <form class="card stack" novalidate>
        <h2>Passwort ändern</h2>
        ${forced ? html`<p class="hint">Bitte legen Sie jetzt ein eigenes Passwort fest. Erst danach können Sie den Mängelmelder nutzen.</p>` : ''}
        <label class="field"><span>Aktuelles Passwort</span>
          <input name="current_password" type="password" autocomplete="current-password" required></label>
        <label class="field"><span>Neues Passwort</span>
          <input name="new_password" type="password" autocomplete="new-password" minlength="8" required>
          <small>Mindestens 8 Zeichen.</small></label>
        <label class="field"><span>Neues Passwort wiederholen</span>
          <input name="repeat" type="password" autocomplete="new-password" minlength="8" required></label>
        <p class="form-error" role="alert" hidden></p>
        <button class="btn btn-primary btn-lg" type="submit">Passwort speichern</button>
      </form>
    </section>`);

  const form = $('form', root);
  const err = $('.form-error', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const fail = (m) => {
      err.textContent = m;
      err.hidden = false;
    };
    if (form.new_password.value.length < 8) return fail('Das neue Passwort muss mindestens 8 Zeichen lang sein.');
    if (form.new_password.value !== form.repeat.value) return fail('Die beiden neuen Passwörter stimmen nicht überein.');
    const btn = $('[type=submit]', form);
    btn.disabled = true;
    try {
      await api('/auth/password', {
        method: 'POST',
        body: { current_password: form.current_password.value, new_password: form.new_password.value },
      });
      toast('Passwort geändert.', 'ok');
      await ctx.refreshUser();
      location.hash = ctx.has('werkstatt_sehen') ? '#/werkstatt' : '#/melden';
    } catch (ex) {
      fail(ex.message);
    } finally {
      btn.disabled = false;
    }
  });
}
