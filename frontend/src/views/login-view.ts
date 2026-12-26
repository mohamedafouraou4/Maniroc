import { html, nothing } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { authPage, emailError, focusInvalid, LightElement, passwordField, textField } from './ui';

export class LoginView extends LightElement {
  static properties = { error: { state: true }, errors: { state: true }, busy: { state: true } };
  declare error: string;
  declare errors: { email?: string; password?: string };
  declare busy: boolean;

  constructor() {
    super();
    this.error = '';
    this.errors = {};
    this.busy = false;
  }

  private field(id: string): HTMLInputElement {
    return this.renderRoot.querySelector(`#${id}`) as HTMLInputElement;
  }

  private async submit(e: Event) {
    e.preventDefault();
    if (this.busy) return;
    const email = this.field('email').value.trim();
    const password = this.field('password').value;
    this.error = '';
    this.errors = { email: emailError(this.field('email')), password: password ? '' : t('err_password_required') };
    if (this.errors.email || this.errors.password) {
      void focusInvalid(this);
      return;
    }
    this.busy = true;
    try {
      const user = await api.login(email, password);
      window.dispatchEvent(new CustomEvent('maniroc-signed-in', { detail: user }));
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.busy = false;
    }
  }

  render() {
    return authPage(
      t('sign_in_title'),
      nothing,
      html`<form class="auth__form" novalidate @submit=${this.submit}>
        ${textField({ id: 'email', type: 'email', autocomplete: 'username', label: t('email'), error: this.errors.email })}
        ${passwordField({ id: 'password', autocomplete: 'current-password', label: t('password'), error: this.errors.password })}
        <p class="form-error" role="alert">${this.error}</p>
        <button type="submit" class="btn btn--primary btn--block" ?disabled=${this.busy} aria-busy=${this.busy ? 'true' : 'false'}>
          ${this.busy ? t('loading') : t('sign_in')}
        </button>
        <p class="auth__note">${t('forgot_password')}</p>
      </form>`,
    );
  }
}

customElements.define('login-view', LoginView);
