import { css, html, LitElement } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { shared } from '../styles';

/** Page opened from a password reset link that an admin sent. */
export class ResetView extends LitElement {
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

  static styles = [
    shared,
    css`
      .panel {
        max-width: 30rem;
        margin: var(--cds-spacing-10, 4rem) auto;
      }
      form {
        display: flex;
        flex-direction: column;
        gap: var(--cds-spacing-06, 1.5rem);
      }
      cds-button {
        max-width: none;
        width: 100%;
      }
    `,
  ];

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
    return ((this.renderRoot as ShadowRoot).querySelector(`#${id}`) as HTMLInputElement).value;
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
    if (this.state === 'loading') {
      return html`<div class="panel"><cds-inline-loading>${t('loading')}</cds-inline-loading></div>`;
    }
    if (this.state === 'invalid') {
      return html`<div class="panel stack">
        <h1>${t('reset_title')}</h1>
        <cds-inline-notification kind="error" title=${t('reset_invalid')} hide-close-button open low-contrast></cds-inline-notification>
      </div>`;
    }
    return html`
      <div class="panel stack">
        <h1>${t('reset_title')}</h1>
        <p class="muted">${t('reset_intro', { email: this.email })}</p>
        <form @submit=${this.submit} @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && this.submit(e)}>
          <!-- Lets password managers store the new password under the right account. -->
          <input type="email" autocomplete="username" .value=${this.email} hidden readonly />
          <cds-password-input
            id="password"
            autocomplete="new-password"
            label=${t('new_password')}
            helper-text=${t('password_hint')}
            show-password-label="Afficher"
            hide-password-label="Masquer"
          ></cds-password-input>
          <cds-password-input
            id="confirm"
            autocomplete="new-password"
            label=${t('confirm_password')}
            show-password-label="Afficher"
            hide-password-label="Masquer"
          ></cds-password-input>
          ${this.error
            ? html`<cds-inline-notification kind="error" title=${this.error} hide-close-button open low-contrast></cds-inline-notification>`
            : null}
          <cds-button ?disabled=${this.busy} @click=${this.submit}>${t('save_password')}</cds-button>
        </form>
      </div>
    `;
  }
}

customElements.define('reset-view', ResetView);
