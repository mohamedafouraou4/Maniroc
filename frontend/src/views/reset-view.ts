import { html, nothing } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { authPage, focusInvalid, LightElement, linkFailed, linkProblem, loadingLine, passwordField } from './ui';

/** Page opened from a password reset link that an admin sent. */
export class ResetView extends LightElement {
  static properties = {
    token: { type: String },
    email: { state: true },
    state: { state: true },
    error: { state: true },
    errors: { state: true },
    busy: { state: true },
  };
  declare token: string;
  declare email: string;
  declare state: 'loading' | 'ready' | 'invalid' | 'failed';
  declare error: string;
  declare errors: { password?: string; confirm?: string };
  declare busy: boolean;
  /** Counts the link checks: an answer or a failure that belongs to an earlier one is dropped. */
  private round = 0;

  constructor() {
    super();
    this.token = '';
    this.email = '';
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
    this.email = '';
    this.error = '';
    this.errors = {};
    if (!token) return;
    try {
      const { email } = await api.resetInfo(token);
      if (round !== this.round) return; // another link was opened meanwhile
      this.email = email;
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
    this.errors =
      password.length < 10 ? { password: t('err_password_short') }
      : password !== this.value('confirm') ? { confirm: t('err_password_mismatch') }
      : {};
    if (this.errors.password || this.errors.confirm) {
      void focusInvalid(this);
      return;
    }
    const round = this.round;
    this.busy = true;
    try {
      const user = await api.resetPassword(this.token, password);
      // Even if another link was opened meanwhile: the server has signed this account in.
      window.dispatchEvent(new CustomEvent('maniroc-signed-in', { detail: user }));
    } catch (err) {
      if (round === this.round) this.error = errorMessage(err);
    } finally {
      if (round === this.round) this.busy = false;
    }
  }

  render() {
    const title = t('reset_title');
    if (this.state === 'loading') return authPage(title, nothing, loadingLine());
    if (this.state === 'failed') return authPage(title, nothing, linkFailed(() => void this.check()));
    if (this.state === 'invalid') return authPage(title, nothing, html`<p class="form-error" role="alert">${t('reset_invalid')}</p>`);
    return authPage(
      title,
      html`<p>${t('reset_intro', { email: this.email })}</p>`,
      html`<form class="auth__form" novalidate @submit=${this.submit}>
        <!-- Lets password managers store the new password under the right account. -->
        <input type="email" autocomplete="username" .value=${this.email} hidden readonly />
        ${passwordField({ id: 'password', autocomplete: 'new-password', label: t('new_password'), helper: t('password_hint'), error: this.errors.password })}
        ${passwordField({ id: 'confirm', autocomplete: 'new-password', label: t('confirm_password'), error: this.errors.confirm })}
        <p class="form-error" role="alert">${this.error}</p>
        <button type="submit" class="btn btn--primary btn--block" ?disabled=${this.busy} aria-busy=${this.busy ? 'true' : 'false'}>
          ${t('save_password')}
        </button>
      </form>`,
    );
  }
}

customElements.define('reset-view', ResetView);
