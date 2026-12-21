import { html } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { LightElement, loadingLine, passwordField, textField } from './ui';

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
    if (this.state === 'loading') return html`<div class="container auth">${loadingLine()}</div>`;
    if (this.state === 'invalid') {
      return html`<div class="container auth">
        <div class="auth__head">
          <h1>${t('register_title')}</h1>
          <p class="form-error" role="alert">${t('invite_invalid')}</p>
        </div>
      </div>`;
    }
    return html`
      <div class="container auth">
        <div class="auth__head">
          <h1>${t('register_title')}</h1>
          <p class="lead">${t('register_intro')}</p>
        </div>
        <form class="auth__form" novalidate @submit=${this.submit}>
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
        </form>
      </div>
    `;
  }
}

customElements.define('register-view', RegisterView);
