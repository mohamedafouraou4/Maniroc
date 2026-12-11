import { css, html, LitElement } from 'lit';
import { api } from '../api';
import { t } from '../i18n';
import { errorMessage } from '../notify';
import { shared } from '../styles';

export class LoginView extends LitElement {
  static properties = { error: { state: true }, busy: { state: true } };
  declare error: string;
  declare busy: boolean;

  static styles = [
    shared,
    css`
      .panel {
        max-width: 28rem;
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
    this.error = '';
    this.busy = false;
  }

  private field(id: string): string {
    return ((this.renderRoot as ShadowRoot).querySelector(`#${id}`) as HTMLInputElement).value;
  }

  private async submit(e: Event) {
    e.preventDefault();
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

  private onKey(e: KeyboardEvent) {
    if (e.key === 'Enter') void this.submit(e);
  }

  render() {
    return html`
      <div class="panel stack">
        <h1>${t('sign_in_title')}</h1>
        <p class="muted">${t('sign_in_intro')}</p>
        <form @submit=${this.submit} @keydown=${this.onKey}>
          <cds-text-input id="email" type="email" autocomplete="username" label=${t('email')}></cds-text-input>
          <cds-password-input
            id="password"
            autocomplete="current-password"
            label=${t('password')}
            show-password-label="Afficher"
            hide-password-label="Masquer"
          ></cds-password-input>
          ${this.error
            ? html`<cds-inline-notification kind="error" title=${this.error} hide-close-button open low-contrast></cds-inline-notification>`
            : null}
          <cds-button ?disabled=${this.busy} @click=${this.submit}>${this.busy ? t('loading') : t('sign_in')}</cds-button>
        </form>
        <p class="muted">${t('forgot_password')}</p>
      </div>
    `;
  }
}

customElements.define('login-view', LoginView);
