import { html, nothing } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { authPage, LightElement, loadingLine, passwordField, textField } from './ui';

export class RegisterView extends LightElement {
  static properties = {
    token: { type: String },
    fixedEmail: { state: true },
    state: { state: true },
    error: { state: true },
    busy: { state: true },
  };
  declare token: string;
  declare fixedEmail: string | null;
  declare state: 'loading' | 'ready' | 'invalid';
  declare error: string;
  declare busy: boolean;

  constructor() {
    super();
    this.token = '';
    this.fixedEmail = null;
    this.state = 'loading';
    this.error = '';
    this.busy = false;
  }

  willUpdate(changed: Map<string, unknown>) {
    if (changed.has('token') && this.token) void this.check();
  }

  private async check() {
    try {
      this.fixedEmail = (await api.inviteInfo(this.token)).email;
      this.state = 'ready';
    } catch {
      this.state = 'invalid';
    }
  }

  private value(id: string): string {
    return (this.renderRoot.querySelector(`#${id}`) as HTMLInputElement).value;
  }

  private async submit(e: Event) {
    e.preventDefault();
    if (this.busy) return;
    const password = this.value('password');
    if (password.length < 10) {
      this.error = t('err_password_short');
      return;
    }
    this.busy = true;
    this.error = '';
    try {
      const user = await api.register({
        token: this.token,
        email: this.fixedEmail ?? this.value('email').trim(),
        display_name: this.value('name').trim(),
        password,
        locale: 'fr',
      });
      window.dispatchEvent(new CustomEvent('maniroc-signed-in', { detail: user }));
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.busy = false;
    }
  }

  render() {
    const title = t('register_title');
    if (this.state === 'loading') return authPage(title, nothing, loadingLine());
    if (this.state === 'invalid') return authPage(title, nothing, html`<p class="form-error" role="alert">${t('invite_invalid')}</p>`);
    return authPage(
      title,
      html`<p>${t('register_intro')}</p>`,
      html`<form class="auth__form" novalidate @submit=${this.submit}>
        ${textField({ id: 'name', autocomplete: 'name', label: t('display_name') })}
        ${textField({
          id: 'email',
          type: 'email',
          autocomplete: 'username',
          label: t('email'),
          value: this.fixedEmail ?? '',
          readonly: this.fixedEmail !== null,
        })}
        ${passwordField({ id: 'password', autocomplete: 'new-password', label: t('password'), helper: t('password_hint') })}
        <p class="form-error" role="alert">${this.error}</p>
        <button type="submit" class="btn btn--primary btn--block" ?disabled=${this.busy} aria-busy=${this.busy ? 'true' : 'false'}>
          ${t('create_account')}
        </button>
      </form>`,
    );
  }
}

customElements.define('register-view', RegisterView);
