import { html, LitElement, nothing } from 'lit';
import { api, ApiError, type User } from './api';
import { t } from './i18n';
import { toast, type ToastVariant } from './notify';
import { go, parseRoute, type Route } from './router';
import { closeButton, loadingLine } from './views/ui';
import './views/login-view';
import './views/projects-view';
import './views/register-view';
import './views/reset-view';

interface Toast {
  id: number;
  message: string;
  variant: ToastVariant;
}

export class ManirocApp extends LitElement {
  static properties = {
    user: { state: true },
    route: { state: true },
    ready: { state: true },
    toasts: { state: true },
    pageFailed: { state: true },
  };

  declare user: User | null;
  declare route: Route;
  declare ready: boolean;
  declare toasts: Toast[];
  /** The code of the page asked for could not be downloaded. */
  declare pageFailed: boolean;
  private nextToast = 1;

  /** Light DOM, so styles/app.css reaches the top bar; the editor view keeps its own shadow DOM. */
  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
    this.user = null;
    this.route = parseRoute();
    this.ready = false;
    this.toasts = [];
    this.pageFailed = false;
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
    this.pageFailed = false;
    const lazy: Partial<Record<Route['name'], () => Promise<unknown>>> = {
      editor: () => import('./views/editor-view'),
      guide: () => import('./views/guide-view'),
      admin: () => import('./views/admin-view'),
    };
    const name = this.route.name;
    const load = lazy[name];
    if (!load || customElements.get(`${name}-view`)) return;
    load().catch((e) => {
      console.error(e);
      if (this.route.name === name) this.pageFailed = true;
    });
  }

  /** The editor shows its own (Spectrum) toasts; every other page uses Carbon ones. */
  private onToast = (e: CustomEvent<{ message: string; variant: ToastVariant }>) => {
    if (this.route.name === 'editor' && !this.pageFailed) return;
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
    try {
      await api.logout();
    } catch (e) {
      // 401: the session had already ended. Anything else may have left it open, so say so.
      if (!(e instanceof ApiError && e.status === 401)) {
        toast(t('sign_out_failed'), 'negative');
        return;
      }
    }
    this.user = null;
    go('login');
  }

  private renderRoute() {
    const r = this.route;
    if (this.pageFailed && this.user) {
      return html`<div class="container page">
        <p class="form-error" role="alert">${t('page_failed')}</p>
        <p><button type="button" class="btn" @click=${() => location.reload()}>${t('page_reload')}</button></p>
      </div>`;
    }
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

  /** Tells the stylesheet which page is showing, so the editor keeps the page defaults it was built on. */
  updated() {
    document.documentElement.dataset.route = this.pageFailed ? 'failed' : this.route.name;
  }

  render() {
    const editor = this.route.name === 'editor' && this.user && !this.pageFailed;
    return html`
      ${editor ? nothing : this.renderHeader()}
      <main id="main">${this.ready ? this.renderRoute() : html`<div class="container page">${loadingLine()}</div>`}</main>
      <div class="toasts" role="status" aria-live="polite">
        ${this.toasts.map(
          (x) => html`<div class="toast toast--${x.variant}">
            <p class="toast__text">${x.message}</p>
            ${closeButton(() => this.dismiss(x.id))}
          </div>`,
        )}
      </div>
    `;
  }

  /** The editor is a full-screen workspace with its own top bar. */
  private renderHeader() {
    const r = this.route.name;
    const link = (route: Route['name'], label: string) =>
      html`<a class="bar__link" href=${`#/${route}`} aria-current=${r === route ? 'page' : nothing}>${label}</a>`;
    return html`
      <header class="bar">
        <div class="container bar__inner">
          <a class="bar__brand" href="#/projects"><img src="/logo.svg" width="131" height="40" alt=${t('logo_alt')} /></a>
          ${this.user
            ? html`<nav class="bar__nav" aria-label=${t('main_nav')}>
                  ${link('projects', t('nav_projects'))} ${link('guide', t('nav_guide'))}
                  ${this.user.role === 'admin' ? link('admin', t('nav_admin')) : nothing}
                </nav>
                <div class="bar__user">
                  <span class="bar__name">${this.user.display_name}</span>
                  <button type="button" class="btn btn--sm btn--quiet" @click=${this.signOut}>${t('sign_out')}</button>
                </div>`
            : nothing}
        </div>
      </header>
    `;
  }
}

customElements.define('maniroc-app', ManirocApp);
