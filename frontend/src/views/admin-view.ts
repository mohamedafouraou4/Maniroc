import '@carbon/web-components/es/components/data-table/table.js';
import '@carbon/web-components/es/components/data-table/table-head.js';
import '@carbon/web-components/es/components/data-table/table-header-row.js';
import '@carbon/web-components/es/components/data-table/table-header-cell.js';
import '@carbon/web-components/es/components/data-table/table-body.js';
import '@carbon/web-components/es/components/data-table/table-row.js';
import '@carbon/web-components/es/components/data-table/table-cell.js';
import '@carbon/web-components/es/components/number-input/number-input.js';
import '@carbon/web-components/es/components/code-snippet/code-snippet.js';
import { css, html, LitElement, nothing } from 'lit';
import { api, type AdminUser, type Invite, type User } from '../api';
import { formatDate, t } from '../i18n';
import { errorMessage, toast } from '../notify';
import { shared } from '../styles';

export class AdminView extends LitElement {
  static properties = {
    user: { attribute: false },
    invites: { state: true },
    users: { state: true },
    newLink: { state: true },
    busy: { state: true },
  };
  declare user: User;
  declare invites: Invite[];
  declare users: AdminUser[];
  declare newLink: string;
  declare busy: boolean;

  static styles = [
    shared,
    css`
      .invite-form {
        display: grid;
        grid-template-columns: minmax(12rem, 2fr) minmax(8rem, 1fr) auto;
        gap: var(--cds-spacing-05, 1rem);
        align-items: end;
      }
      @media (max-width: 42rem) {
        .invite-form {
          grid-template-columns: 1fr;
        }
      }
      cds-code-snippet {
        max-width: 100%;
      }
      section {
        display: flex;
        flex-direction: column;
        gap: var(--cds-spacing-05, 1rem);
      }
    `,
  ];

  constructor() {
    super();
    this.invites = [];
    this.users = [];
    this.newLink = '';
    this.busy = false;
  }

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private async load() {
    try {
      [this.invites, this.users] = await Promise.all([api.invites(), api.users()]);
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  private async createInvite() {
    const root = this.renderRoot as ShadowRoot;
    const email = (root.querySelector('#invite-email') as HTMLInputElement).value.trim();
    const days = Math.min(60, Math.max(1, Number((root.querySelector('#invite-days') as HTMLInputElement).value) || 7));
    this.busy = true;
    try {
      const inv = await api.createInvite({ email: email || undefined, days });
      this.newLink = `${location.origin}/#/register/${inv.token}`;
      await this.load();
    } catch (e) {
      toast(errorMessage(e), 'negative');
    } finally {
      this.busy = false;
    }
  }

  private async revoke(inv: Invite) {
    await api.revokeInvite(inv.id).catch((e) => toast(errorMessage(e), 'negative'));
    await this.load();
  }

  private async toggle(u: AdminUser) {
    try {
      await api.updateUser(u.id, { is_active: !u.is_active });
      await this.load();
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  render() {
    return html`
      <div class="page stack">
        <h1>${t('nav_admin')}</h1>

        <section class="panel">
          <h2>${t('invite_tutor')}</h2>
          <div class="invite-form">
            <cds-text-input id="invite-email" type="email" label=${t('invite_email_optional')}></cds-text-input>
            <cds-number-input id="invite-days" label=${t('invite_days')} value="7" min="1" max="60"></cds-number-input>
            <cds-button ?disabled=${this.busy} @click=${this.createInvite}>${t('invite_tutor')}</cds-button>
          </div>
          ${this.newLink
            ? html`<p>${t('invite_link')}</p>
                <cds-code-snippet type="single" feedback=${t('copied')} copy-text=${this.newLink}>${this.newLink}</cds-code-snippet>`
            : nothing}
        </section>

        <section>
          <h2>${t('invites')}</h2>
          ${this.invites.length === 0
            ? html`<p class="muted">${t('no_invites')}</p>`
            : html`<cds-table size="md">
                <cds-table-head>
                  <cds-table-header-row>
                    <cds-table-header-cell>${t('email')}</cds-table-header-cell>
                    <cds-table-header-cell>${t('status')}</cds-table-header-cell>
                    <cds-table-header-cell></cds-table-header-cell>
                  </cds-table-header-row>
                </cds-table-head>
                <cds-table-body>
                  ${this.invites.map(
                    (i) => html`<cds-table-row>
                      <cds-table-cell>${i.email ?? t('any_email')}</cds-table-cell>
                      <cds-table-cell>${i.used ? t('used') : t('expires', { date: formatDate(i.expires_at) })}</cds-table-cell>
                      <cds-table-cell>
                        ${i.used
                          ? nothing
                          : html`<cds-button kind="ghost" size="sm" @click=${() => this.revoke(i)}>${t('revoke')}</cds-button>`}
                      </cds-table-cell>
                    </cds-table-row>`,
                  )}
                </cds-table-body>
              </cds-table>`}
        </section>

        <section>
          <h2>${t('users')}</h2>
          <cds-table size="md">
            <cds-table-head>
              <cds-table-header-row>
                <cds-table-header-cell>${t('name')}</cds-table-header-cell>
                <cds-table-header-cell>${t('email')}</cds-table-header-cell>
                <cds-table-header-cell>${t('role')}</cds-table-header-cell>
                <cds-table-header-cell>${t('status')}</cds-table-header-cell>
                <cds-table-header-cell></cds-table-header-cell>
              </cds-table-header-row>
            </cds-table-head>
            <cds-table-body>
              ${this.users.map(
                (u) => html`<cds-table-row>
                  <cds-table-cell>${u.display_name}</cds-table-cell>
                  <cds-table-cell>${u.email}</cds-table-cell>
                  <cds-table-cell>${u.role === 'admin' ? t('role_admin') : t('role_tutor')}</cds-table-cell>
                  <cds-table-cell>
                    <cds-tag size="sm" type=${u.is_active ? 'green' : 'gray'}>${u.is_active ? t('active') : t('inactive')}</cds-tag>
                  </cds-table-cell>
                  <cds-table-cell>
                    ${u.id === this.user.id
                      ? nothing
                      : html`<cds-button kind="ghost" size="sm" @click=${() => this.toggle(u)}>
                          ${u.is_active ? t('deactivate') : t('activate')}
                        </cds-button>`}
                  </cds-table-cell>
                </cds-table-row>`,
              )}
            </cds-table-body>
          </cds-table>
        </section>
      </div>
    `;
  }
}

customElements.define('admin-view', AdminView);
