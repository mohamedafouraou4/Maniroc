import { css, html, LitElement, nothing } from 'lit';
import { api, ApiError, type User } from './api';
import { t } from './i18n';
import type { ToastVariant } from './notify';
import { go, parseRoute, type Route } from './router';
import { shared } from './styles';
import './views/login-view';
import './views/projects-view';
import './views/register-view';
import './views/reset-view';

interface Toast {
  id: number;
  message: string;
  variant: ToastVariant;
}

const TOAST_KIND: Record<ToastVariant, string> = { negative: 'error', positive: 'success', info: 'info' };

export class ManirocApp extends LitElement {
  static properties = {
    user: { state: true },
    route: { state: true },
    ready: { state: true },
    toasts: { state: true },
  };

  declare user: User | null;
  declare route: Route;
  declare ready: boolean;
  declare toasts: Toast[];
  private nextToast = 1;

  static styles = [
    shared,
    css`
      main.with-header {
        padding-block-start: 3rem;
      }
      .user {
        display: flex;
        align-items: center;
        padding-inline: var(--cds-spacing-05, 1rem);
        color: var(--cds-text-secondary);
        font-size: var(--cds-body-compact-01-font-size, 0.875rem);
        white-space: nowrap;
      }
      .toasts {
        position: fixed;
        inset-block-start: 3.5rem;
        inset-inline-end: var(--cds-spacing-05, 1rem);
        display: flex;
        flex-direction: column;
        gap: var(--cds-spacing-03, 0.5rem);
        z-index: 9000;
      }
      .center {
        display: grid;
        place-items: center;
        min-height: 60vh;
      }
    `,
  ];

  constructor() {
    super();
    this.user = null;
    this.route = parseRoute();
    this.ready = false;
    this.toasts = [];
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('hashchange', this.onHash);
    window.addEventListener('maniroc-toast', this.onToast as EventListener);
    window.addEventListener('maniroc-signed-in', this.onSignedIn as EventListener);
    void this.loadUser();
  }

  disconnectedCallback(): void {
    window.removeEventListener('hashchange', this.onHash);
    window.removeEventListener('maniroc-toast', this.onToast as EventListener);
    window.removeEventListener('maniroc-signed-in', this.onSignedIn as EventListener);
    super.disconnectedCallback();
  }

  private onHash = () => {
    this.route = parseRoute();
    this.guard();
    this.loadRouteCode();
  };

  /** Heavier pages load on first visit: the editor (Spectrum, KaTeX), the guide, the admin tables. */
  private loadRouteCode() {
    const lazy: Partial<Record<Route['name'], () => Promise<unknown>>> = {
      editor: () => import('./views/editor-view'),
      guide: () => import('./views/guide-view'),
      admin: () => import('./views/admin-view'),
    };
    const load = lazy[this.route.name];
    if (load && !customElements.get(`${this.route.name}-view`)) load().catch((e) => console.error(e));
  }

  /** The editor shows its own (Spectrum) toasts; every other page uses Carbon ones. */
  private onToast = (e: CustomEvent<{ message: string; variant: ToastVariant }>) => {
    if (this.route.name === 'editor') return;
    const toast = { id: this.nextToast++, ...e.detail };
    this.toasts = [...this.toasts, toast];
    setTimeout(() => this.dismiss(toast.id), 6000);
  };

  private onSignedIn = (e: CustomEvent<User>) => {
    this.user = e.detail;
    go('projects');
  };

  private dismiss(id: number) {
    this.toasts = this.toasts.filter((x) => x.id !== id);
  }

  private async loadUser() {
    try {
      this.user = await api.me();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      this.user = null;
    }
    this.ready = true;
    this.guard();
    this.loadRouteCode();
  }

  /** Send signed-out visitors to the login page, and tutors away from admin pages. */
  private guard() {
    if (!this.ready) return;
    const publicRoute = this.route.name === 'login' || this.route.name === 'register' || this.route.name === 'reset';
    if (!this.user && !publicRoute) go('login');
    else if (this.user && this.route.name === 'login') go('projects');
    else if (this.user && this.route.name === 'admin' && this.user.role !== 'admin') go('projects');
  }

  private async signOut() {
    await api.logout().catch(() => undefined);
    this.user = null;
    go('login');
  }

  private renderRoute() {
    const r = this.route;
    switch (r.name) {
      case 'login':
        return html`<login-view></login-view>`;
      case 'register':
        return html`<register-view .token=${r.token}></register-view>`;
      case 'reset':
        return html`<reset-view .token=${r.token}></reset-view>`;
      case 'projects':
        return this.user ? html`<projects-view .user=${this.user}></projects-view>` : nothing;
      case 'editor':
        return this.user ? html`<editor-view .projectId=${r.id} .user=${this.user}></editor-view>` : nothing;
      case 'admin':
        return this.user?.role === 'admin' ? html`<admin-view .user=${this.user}></admin-view>` : nothing;
      case 'guide':
        return this.user ? html`<guide-view></guide-view>` : nothing;
    }
  }

  render() {
    const editor = this.route.name === 'editor' && this.user;
    return html`
      ${editor ? nothing : this.renderHeader()}
      <main class=${editor ? '' : 'with-header'}>
        ${this.ready
          ? this.renderRoute()
          : html`<div class="center"><cds-loading description=${t('loading')}></cds-loading></div>`}
      </main>
      <div class="toasts" role="status" aria-live="polite">
        ${this.toasts.map(
          (x) => html`<cds-toast-notification
            open
            kind=${TOAST_KIND[x.variant]}
            title=${x.message}
            timeout="0"
            @cds-notification-closed=${() => this.dismiss(x.id)}
          ></cds-toast-notification>`,
        )}
      </div>
    `;
  }

  /** The editor is a full-screen workspace with its own top bar. */
  private renderHeader() {
    const r = this.route.name;
    return html`
      <cds-header aria-label=${t('app_name')}>
        <cds-header-name href="#/projects" prefix="">${t('app_name')}</cds-header-name>
        ${this.user
          ? html`<cds-header-nav menu-bar-label=${t('main_nav')}>
              <cds-header-nav-item href="#/projects" ?is-active=${r === 'projects'}>${t('nav_projects')}</cds-header-nav-item>
              <cds-header-nav-item href="#/guide" ?is-active=${r === 'guide'}>${t('nav_guide')}</cds-header-nav-item>
              ${this.user.role === 'admin'
                ? html`<cds-header-nav-item href="#/admin" ?is-active=${r === 'admin'}>${t('nav_admin')}</cds-header-nav-item>`
                : nothing}
            </cds-header-nav>`
          : nothing}
        ${this.user
          ? html`<div class="cds--header__global" style="display:flex;margin-inline-start:auto">
              <span class="user">${this.user.display_name}</span>
              <cds-button kind="ghost" size="lg" @click=${this.signOut} class="signout">${t('sign_out')}</cds-button>
            </div>`
          : nothing}
      </cds-header>
    `;
  }
}

customElements.define('maniroc-app', ManirocApp);
