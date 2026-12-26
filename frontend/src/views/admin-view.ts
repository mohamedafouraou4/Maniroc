import { html, nothing } from 'lit';
import { api, type AdminUser, type ConversionRecord, type Invite, type Role, type User } from '../api';
import { formatDate, t, tMaybe } from '../i18n';
import { errorMessage, toast } from '../notify';
import { copyLink, LightElement, textField } from './ui';

export class AdminView extends LightElement {
  static properties = {
    user: { attribute: false },
    invites: { state: true },
    users: { state: true },
    newLink: { state: true },
    inviteRole: { state: true },
    resetLink: { state: true },
    busy: { state: true },
    conversions: { state: true },
    moreConversions: { state: true },
  };
  declare user: User;
  declare invites: Invite[];
  declare users: AdminUser[];
  declare newLink: { id: number; link: string } | null;
  declare inviteRole: Role;
  declare resetLink: { id: number; name: string; link: string } | null;
  declare busy: boolean;
  /** null until they are loaded. */
  declare conversions: ConversionRecord[] | null;
  declare moreConversions: boolean;
  private loadingConversions = false;
  /** The latest reset link asked for; a new object replaces it, so older answers are ignored. */
  private resetRequest: { user: number } | null = null;

  constructor() {
    super();
    this.invites = [];
    this.users = [];
    this.newLink = null;
    this.inviteRole = 'tutor';
    this.resetLink = null;
    this.busy = false;
    this.conversions = null;
    this.moreConversions = false;
  }

  connectedCallback() {
    super.connectedCallback();
    void this.load();
    void this.loadConversions();
  }

  private async loadConversions() {
    if (this.loadingConversions) return;
    this.loadingConversions = true;
    try {
      const page = await api.conversions((this.conversions?.length ?? 0) + 50);
      this.conversions = page.items;
      this.moreConversions = page.more;
    } catch (e) {
      toast(errorMessage(e), 'negative');
    } finally {
      this.loadingConversions = false;
    }
  }

  private async load() {
    try {
      [this.invites, this.users] = await Promise.all([api.invites(), api.users()]);
      // The link shown may have been used, or revoked elsewhere, since it was made.
      if (this.newLink && !this.invites.some((i) => i.id === this.newLink!.id && !i.used)) this.newLink = null;
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  private async createInvite() {
    const root = this.renderRoot;
    const email = (root.querySelector('#invite-email') as HTMLInputElement).value.trim();
    const days = Math.min(60, Math.max(1, Number((root.querySelector('#invite-days') as HTMLInputElement).value) || 7));
    this.busy = true;
    this.newLink = null; // never leave an older link to be copied by mistake
    try {
      const inv = await api.createInvite({ email: email || undefined, days, role: this.inviteRole });
      this.newLink = { id: inv.id, link: `${location.origin}/#/register/${inv.token}` };
      await this.load();
    } catch (e) {
      toast(errorMessage(e), 'negative');
    } finally {
      this.busy = false;
    }
  }

  private async revoke(inv: Invite) {
    try {
      await api.revokeInvite(inv.id);
      if (this.newLink?.id === inv.id) this.newLink = null;
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
    await this.load();
  }

  private async changeUser(u: AdminUser, patch: { is_active?: boolean; role?: Role }) {
    try {
      await api.updateUser(u.id, patch);
      if (patch.is_active === false) {
        if (this.resetLink?.id === u.id) this.resetLink = null;
        if (this.resetRequest?.user === u.id) this.resetRequest = null;
      }
      await this.load();
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  private async makeResetLink(u: AdminUser) {
    const request = { user: u.id };
    this.resetRequest = request;
    this.resetLink = null;
    try {
      const { token } = await api.createResetLink(u.id);
      if (request !== this.resetRequest) return; // another account was chosen, or this one was deactivated
      this.resetLink = { id: u.id, name: u.display_name, link: `${location.origin}/#/reset/${token}` };
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  /** Buttons for one account. Nobody changes their own account here, and the main admin is protected. */
  private actions(u: AdminUser) {
    if (u.id === this.user.id || u.is_main_admin) return nothing;
    return html`<div class="row-actions">
      ${u.is_active
        ? html`<button type="button" class="btn btn--sm btn--text" @click=${() => this.makeResetLink(u)}>${t('reset_link')}</button>`
        : nothing}
      <button
        type="button"
        class="btn btn--sm btn--text"
        @click=${() => this.changeUser(u, { role: u.role === 'admin' ? 'tutor' : 'admin' })}
      >
        ${u.role === 'admin' ? t('make_tutor') : t('make_admin')}
      </button>
      <button
        type="button"
        class="btn btn--sm btn--text ${u.is_active ? 'btn--destructive' : ''}"
        @click=${() => this.changeUser(u, { is_active: !u.is_active })}
      >
        ${u.is_active ? t('deactivate') : t('activate')}
      </button>
    </div>`;
  }

  private renderInvite() {
    return html`<section class="panel admin__invite" aria-labelledby="invite-title">
      <h2 id="invite-title">${t('invite_tutor')}</h2>
      <form class="stack" novalidate @submit=${(e: Event) => (e.preventDefault(), this.createInvite())}>
        ${textField({ id: 'invite-email', type: 'email', autocomplete: 'off', label: t('invite_email_optional') })}
        <div class="admin__pair">
          <div class="field">
            <label class="field__label" for="invite-days">${t('invite_days')}</label>
            <input class="input measured" id="invite-days" name="invite-days" type="number" inputmode="numeric" value="7" min="1" max="60" />
          </div>
          <div class="field">
            <label class="field__label" for="invite-role">${t('invite_role')}</label>
            <div class="select">
              <select
                id="invite-role"
                class="input"
                .value=${this.inviteRole}
                @change=${(e: Event) => (this.inviteRole = (e.target as HTMLSelectElement).value as Role)}
              >
                <option value="tutor">${t('role_tutor')}</option>
                <option value="admin">${t('role_admin')}</option>
              </select>
            </div>
          </div>
        </div>
        <button type="submit" class="btn btn--primary btn--block" ?disabled=${this.busy}>${t('invite_create')}</button>
      </form>
      ${this.newLink
        ? html`<div class="stack stack--tight">
            <p>${t('invite_link')}</p>
            ${copyLink(this.newLink.link)}
          </div>`
        : nothing}
    </section>`;
  }

  private renderConversions() {
    const rows = this.conversions;
    if (!rows) return nothing;
    const chip = { running: '', done: 'chip--ok', failed: 'chip--bad', cancelled: 'chip--private' };
    return html`<section class="stack" aria-labelledby="conversions-title">
      <h2 id="conversions-title">${t('conversions')}</h2>
      <p class="notes">${t('conversions_help')}</p>
      ${rows.length === 0
        ? html`<p class="empty">${t('no_conversions')}</p>`
        : html`<table class="data data--top" id="conversions">
            <thead>
              <tr>
                <th scope="col">${t('conv_tutor')}</th>
                <th scope="col">${t('conv_request')}</th>
                <th scope="col">${t('conv_result')}</th>
                <th scope="col">${t('conv_ai')}</th>
                <th scope="col">${t('conv_date')}</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(
                (c) => html`<tr>
                  <td class="cell-name" title=${c.user_email}>${c.user_name}</td>
                  <td class="cell-text" data-label=${t('conv_request')}>
                    <p>${c.file_name || t('conv_unnamed')}</p>
                    <p class="notes notes--typed">${c.instructions || t('conv_no_instructions')}</p>
                  </td>
                  <td data-label=${t('conv_result')}>
                    <span class="chip ${chip[c.status]}">${t(`conv_${c.status}`)}</span>
                    ${c.error ? html`<p class="notes">${tMaybe(`conv_err_${c.error}`, 'conv_err_generic')}</p>` : nothing}
                  </td>
                  <td data-label=${t('conv_ai')}>
                    ${c.models.length
                      ? html`${c.models.map((m) => html`<p>${m}</p>`)}
                          ${c.tokens
                            ? html`<p class="notes">${t('conv_tokens', { n: c.tokens.toLocaleString('fr-FR') })}</p>`
                            : nothing}`
                      : '–'}
                  </td>
                  <td data-label=${t('conv_date')}><span class="measured">${formatDate(c.created_at)}</span></td>
                </tr>`,
              )}
            </tbody>
          </table>`}
      ${this.moreConversions
        ? html`<div><button type="button" class="btn btn--sm" @click=${this.loadConversions}>${t('conv_more')}</button></div>`
        : nothing}
    </section>`;
  }

  render() {
    return html`
      <div class="container page">
        <div class="page-head"><h1>${t('nav_admin')}</h1></div>
        <div class="admin">
          ${this.renderInvite()}
          <div class="admin__records">
            <section class="stack" aria-labelledby="invites-title">
              <h2 id="invites-title">${t('invites')}</h2>
              ${this.invites.length === 0
                ? html`<p class="empty">${t('no_invites')}</p>`
                : html`<table class="data">
                    <thead>
                      <tr>
                        <th scope="col">${t('email')}</th>
                        <th scope="col">${t('status')}</th>
                        <th scope="col"><span class="visually-hidden">${t('col_actions')}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${this.invites.map(
                        (i) => html`<tr>
                          <td>${i.email ?? t('any_email')}</td>
                          <td data-label=${t('status')}>
                            ${i.used
                              ? html`<span class="chip">${t('used')}</span>`
                              : html`<span class="measured">${t('expires', { date: formatDate(i.expires_at) })}</span>`}
                          </td>
                          <td class="cell-actions">
                            ${i.used
                              ? nothing
                              : html`<button type="button" class="btn btn--sm btn--text" @click=${() => this.revoke(i)}>${t('revoke')}</button>`}
                          </td>
                        </tr>`,
                      )}
                    </tbody>
                  </table>`}
            </section>

            <section class="stack" aria-labelledby="users-title">
              <h2 id="users-title">${t('users')}</h2>
              ${this.resetLink
                ? html`<div class="stack stack--tight">
                    <p>${t('reset_link_for', { name: this.resetLink.name })}</p>
                    ${copyLink(this.resetLink.link)}
                  </div>`
                : nothing}
              <table class="data">
                <thead>
                  <tr>
                    <th scope="col">${t('name')}</th>
                    <th scope="col">${t('email')}</th>
                    <th scope="col">${t('role')}</th>
                    <th scope="col">${t('status')}</th>
                    <th scope="col"><span class="visually-hidden">${t('col_actions')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  ${this.users.map(
                    (u) => html`<tr>
                      <td class="cell-name">${u.display_name}</td>
                      <td data-label=${t('email')}>${u.email}</td>
                      <td data-label=${t('role')}>
                        ${u.is_main_admin ? t('main_admin') : u.role === 'admin' ? t('role_admin') : t('role_tutor')}
                      </td>
                      <td data-label=${t('status')}>
                        <span class="chip ${u.is_active ? 'chip--ok' : ''}">${u.is_active ? t('active') : t('inactive')}</span>
                      </td>
                      <td class="cell-actions">${this.actions(u)}</td>
                    </tr>`,
                  )}
                </tbody>
              </table>
            </section>
            ${this.renderConversions()}
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define('admin-view', AdminView);
