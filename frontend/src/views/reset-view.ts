import { html } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { LightElement, loadingLine, passwordField } from './ui';

/** Page opened from a password reset link that an admin sent. */
export class ResetView extends LightElement {
  static properties = {
    token: { type: String },
    email: { state: true },
    state: { state: true },
    error: { state: true },
    busy: { state: true },
  };
  declare token: string;
  declare email: string;
  declare state: 'loading' | 'ready' | 'invalid';
  declare error: string;
  declare busy: boolean;

  constructor() {
    super();
    this.token = '';
    this.email = '';
    this.state = 'loading';
    this.error = '';
    this.busy = false;
  }

  willUpdate(changed: Map<string, unknown>) {
    if (changed.has('token') && this.token) void this.check();
  }

  private async check() {
    this.state = 'loading';
    try {
      this.email = (await api.resetInfo(this.token)).email;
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
    if (password !== this.value('confirm')) {
      this.error = t('err_password_mismatch');
      return;
    }
    this.busy = true;
    this.error = '';
    try {
      const user = await api.resetPassword(this.token, password);
      window.dispatchEvent(new CustomEvent('maniroc-signed-in', { detail: user }));
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.busy = false;
    }
  }

  render() {
    if (this.state === 'loading') return html`<div class="container auth">${loadingLine()}</div>`;
    if (this.state === 'invalid') {
      return html`<div class="container auth">
        <div class="auth__head">
          <h1>${t('reset_title')}</h1>
          <p class="form-error" role="alert">${t('reset_invalid')}</p>
        </div>
      </div>`;
    }
    return html`
      <div class="container auth">
        <div class="auth__head">
          <h1>${t('reset_title')}</h1>
          <p class="lead">${t('reset_intro', { email: this.email })}</p>
        </div>
        <form class="auth__form" novalidate @submit=${this.submit}>
          <!-- Lets password managers store the new password under the right account. -->
          <input type="email" autocomplete="username" .value=${this.email} hidden readonly />
          ${passwordField({ id: 'password', autocomplete: 'new-password', label: t('new_password'), helper: t('password_hint') })}
          ${passwordField({ id: 'confirm', autocomplete: 'new-password', label: t('confirm_password') })}
          <p class="form-error" role="alert">${this.error}</p>
          <button type="submit" class="btn btn--primary btn--block" ?disabled=${this.busy} aria-busy=${this.busy ? 'true' : 'false'}>
            ${t('save_password')}
          </button>
        </form>
      </div>
    `;
  }
}

customElements.define('reset-view', ResetView);
