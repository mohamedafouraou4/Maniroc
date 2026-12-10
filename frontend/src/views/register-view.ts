import { css, html, LitElement } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { shared } from '../styles';

export class RegisterView extends LitElement {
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
    return ((this.renderRoot as ShadowRoot).querySelector(`#${id}`) as HTMLInputElement).value;
  }

  private async submit(e: Event) {
    e.preventDefault();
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
    if (this.state === 'loading') {
      return html`<div class="panel"><cds-inline-loading>${t('loading')}</cds-inline-loading></div>`;
    }
    if (this.state === 'invalid') {
      return html`<div class="panel stack">
        <h1>${t('register_title')}</h1>
        <cds-inline-notification kind="error" title=${t('invite_invalid')} hide-close-button open low-contrast></cds-inline-notification>
      </div>`;
    }
    return html`
      <div class="panel stack">
        <h1>${t('register_title')}</h1>
        <p class="muted">${t('register_intro')}</p>
        <form @submit=${this.submit} @keydown=${(e: KeyboardEvent) => e.key === 'Enter' && this.submit(e)}>
          <cds-text-input id="name" autocomplete="name" label=${t('display_name')}></cds-text-input>
          <cds-text-input
            id="email"
            type="email"
            autocomplete="username"
            label=${t('email')}
            value=${this.fixedEmail ?? ''}
            ?readonly=${this.fixedEmail !== null}
          ></cds-text-input>
          <cds-password-input
            id="password"
            autocomplete="new-password"
            label=${t('password')}
            helper-text=${t('password_hint')}
            show-password-label="Afficher"
            hide-password-label="Masquer"
          ></cds-password-input>
          ${this.error
            ? html`<cds-inline-notification kind="error" title=${this.error} hide-close-button open low-contrast></cds-inline-notification>`
            : null}
          <cds-button ?disabled=${this.busy} @click=${this.submit}>${t('create_account')}</cds-button>
        </form>
      </div>
    `;
  }
}

customElements.define('register-view', RegisterView);
