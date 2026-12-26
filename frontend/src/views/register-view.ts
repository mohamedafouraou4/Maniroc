import { html, nothing } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { authPage, emailError, focusInvalid, LightElement, linkFailed, linkProblem, loadingLine, passwordField, textField } from './ui';

export class RegisterView extends LightElement {
  static properties = {
    token: { type: String },
    fixedEmail: { state: true },
    state: { state: true },
    error: { state: true },
    errors: { state: true },
    busy: { state: true },
  };
  declare token: string;
  declare fixedEmail: string | null;
  declare state: 'loading' | 'ready' | 'invalid' | 'failed';
  declare error: string;
  declare errors: { name?: string; email?: string; password?: string };
  declare busy: boolean;
  /** Counts the link checks: an answer or a failure that belongs to an earlier one is dropped. */
  private round = 0;

  constructor() {
    super();
    this.token = '';
    this.fixedEmail = null;
    this.state = 'loading';
    this.error = '';
    this.errors = {};
    this.busy = false;
  }

  willUpdate(changed: Map<string, unknown>) {
    if (changed.has('token')) void this.check();
  }

  /** Look up who the link is for. The form only shows for the link it was checked with. */
  private async check() {
    const token = this.token;
    const round = ++this.round;
    this.busy = false;
    this.state = token ? 'loading' : 'invalid';
    this.fixedEmail = null;
    this.error = '';
    this.errors = {};
    if (!token) return;
    try {
      const { email } = await api.inviteInfo(token);
      if (round !== this.round) return; // another link was opened meanwhile
      this.fixedEmail = email;
      this.state = 'ready';
    } catch (e) {
      if (round === this.round) this.state = linkProblem(e);
    }
  }

  private value(id: string): string {
    return (this.renderRoot.querySelector(`#${id}`) as HTMLInputElement).value;
  }

  private async submit(e: Event) {
    e.preventDefault();
    if (this.busy) return;
    const password = this.value('password');
    this.error = '';
    this.errors = {
      name: this.value('name').trim() ? '' : t('err_name_required'),
      email: this.fixedEmail === null ? emailError(this.renderRoot.querySelector('#email') as HTMLInputElement) : '',
      password: password.length < 10 ? t('err_password_short') : '',
    };
    if (this.errors.name || this.errors.email || this.errors.password) {
      void focusInvalid(this);
      return;
    }
    const round = this.round;
    this.busy = true;
    try {
      const user = await api.register({
        token: this.token,
        email: this.fixedEmail ?? this.value('email').trim(),
        display_name: this.value('name').trim(),
        password,
        locale: 'fr',
      });
      // Even if another link was opened meanwhile: the server has signed this account in.
      window.dispatchEvent(new CustomEvent('maniroc-signed-in', { detail: user }));
    } catch (err) {
      if (round === this.round) this.error = errorMessage(err);
    } finally {
      if (round === this.round) this.busy = false;
    }
  }

  render() {
    const title = t('register_title');
    if (this.state === 'loading') return authPage(title, nothing, loadingLine());
    if (this.state === 'failed') return authPage(title, nothing, linkFailed(() => void this.check()));
    if (this.state === 'invalid') return authPage(title, nothing, html`<p class="form-error" role="alert">${t('invite_invalid')}</p>`);
    return authPage(
      title,
      html`<p>${t('register_intro')}</p>`,
      html`<form class="auth__form" novalidate @submit=${this.submit}>
        ${textField({ id: 'name', autocomplete: 'name', label: t('display_name'), error: this.errors.name })}
        ${textField({
          id: 'email',
          type: 'email',
          autocomplete: 'username',
          label: t('email'),
          value: this.fixedEmail ?? '',
          readonly: this.fixedEmail !== null,
          error: this.errors.email,
        })}
        ${passwordField({ id: 'password', autocomplete: 'new-password', label: t('password'), helper: t('password_hint'), error: this.errors.password })}
        <p class="form-error" role="alert">${this.error}</p>
        <button type="submit" class="btn btn--primary btn--block" ?disabled=${this.busy} aria-busy=${this.busy ? 'true' : 'false'}>
          ${t('create_account')}
        </button>
      </form>`,
    );
  }
}

customElements.define('register-view', RegisterView);
