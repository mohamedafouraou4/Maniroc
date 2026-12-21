import { html } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { LightElement, passwordField, textField } from './ui';

export class LoginView extends LightElement {
  static properties = { error: { state: true }, busy: { state: true } };
  declare error: string;
  declare busy: boolean;

  constructor() {
    super();
    this.error = '';
    this.busy = false;
  }

  private field(id: string): string {
    return (this.renderRoot.querySelector(`#${id}`) as HTMLInputElement).value;
  }

  private async submit(e: Event) {
    e.preventDefault();
    if (this.busy) return;
    const email = this.field('email').trim();
    const password = this.field('password');
    if (!email || !password) return;
    this.busy = true;
    this.error = '';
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
    return html`
      <div class="container auth">
        <div class="auth__head">
          <h1>${t('sign_in_title')}</h1>
          <p class="lead">${t('sign_in_intro')}</p>
        </div>
        <form class="auth__form" novalidate @submit=${this.submit}>
          ${textField({ id: 'email', type: 'email', autocomplete: 'username', label: t('email') })}
          ${passwordField({ id: 'password', autocomplete: 'current-password', label: t('password') })}
          <p class="form-error" role="alert">${this.error}</p>
          <button type="submit" class="btn btn--primary btn--block" ?disabled=${this.busy} aria-busy=${this.busy ? 'true' : 'false'}>
            ${this.busy ? t('loading') : t('sign_in')}
          </button>
          <p class="auth__note">${t('forgot_password')}</p>
        </form>
      </div>
    `;
  }
}

customElements.define('login-view', LoginView);
