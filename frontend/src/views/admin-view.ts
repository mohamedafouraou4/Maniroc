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
import { api, type AdminUser, type Invite, type Role, type User } from '../api';
import { formatDate, t } from '../i18n';
import { errorMessage, toast } from '../notify';
import { shared } from '../styles';

export class AdminView extends LitElement {
  static properties = {
    user: { attribute: false },
    invites: { state: true },
    users: { state: true },
    newLink: { state: true },
    inviteRole: { state: true },
    resetLink: { state: true },
    busy: { state: true },
  };
  declare user: User;
  declare invites: Invite[];
  declare users: AdminUser[];
  declare newLink: string;
  declare inviteRole: Role;
  declare resetLink: { name: string; link: string } | null;
  declare busy: boolean;

  static styles = [
    shared,
    css`
      .invite-form {
        display: grid;
        grid-template-columns: minmax(12rem, 2fr) minmax(8rem, 1fr) minmax(8rem, 1fr) auto;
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
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--cds-spacing-02, 0.25rem);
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
    this.inviteRole = 'tutor';
    this.resetLink = null;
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
      const inv = await api.createInvite({ email: email || undefined, days, role: this.inviteRole });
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

  private async changeUser(u: AdminUser, patch: { is_active?: boolean; role?: Role }) {
    try {
      await api.updateUser(u.id, patch);
      await this.load();
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  private async makeResetLink(u: AdminUser) {
    try {
      const { token } = await api.createResetLink(u.id);
      this.resetLink = { name: u.display_name, link: `${location.origin}/#/reset/${token}` };
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  /** Buttons for one account. Nobody changes their own account here, and the main admin is protected. */
  private actions(u: AdminUser) {
    if (u.id === this.user.id || u.is_main_admin) return nothing;
    return html`<div class="actions">
      ${u.is_active
        ? html`<cds-button kind="ghost" size="sm" @click=${() => this.makeResetLink(u)}>${t('reset_link')}</cds-button>`
        : nothing}
      <cds-button kind="ghost" size="sm" @click=${() => this.changeUser(u, { role: u.role === 'admin' ? 'tutor' : 'admin' })}>
        ${u.role === 'admin' ? t('make_tutor') : t('make_admin')}
      </cds-button>
      <cds-button kind="ghost" size="sm" @click=${() => this.changeUser(u, { is_active: !u.is_active })}>
        ${u.is_active ? t('deactivate') : t('activate')}
      </cds-button>
    </div>`;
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
            <cds-select
              label-text=${t('invite_role')}
              value=${this.inviteRole}
              @cds-select-selected=${(e: CustomEvent<{ value: string }>) => (this.inviteRole = e.detail.value as Role)}
            >
              <cds-select-item value="tutor">${t('role_tutor')}</cds-select-item>
              <cds-select-item value="admin">${t('role_admin')}</cds-select-item>
            </cds-select>
            <cds-button ?disabled=${this.busy} @click=${this.createInvite}>${t('invite_create')}</cds-button>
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
          ${this.resetLink
            ? html`<p>${t('reset_link_for', { name: this.resetLink.name })}</p>
                <cds-code-snippet type="single" feedback=${t('copied')} copy-text=${this.resetLink.link}>${this.resetLink.link}</cds-code-snippet>`
            : nothing}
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
                  <cds-table-cell>${u.is_main_admin ? t('main_admin') : u.role === 'admin' ? t('role_admin') : t('role_tutor')}</cds-table-cell>
                  <cds-table-cell>
                    <cds-tag size="sm" type=${u.is_active ? 'green' : 'gray'}>${u.is_active ? t('active') : t('inactive')}</cds-tag>
                  </cds-table-cell>
                  <cds-table-cell>${this.actions(u)}</cds-table-cell>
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
