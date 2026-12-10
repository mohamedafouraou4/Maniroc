import { css, html, LitElement, nothing } from 'lit';
import { api, ApiError, type Aspect, type ImportIssue, type ProjectSummary, type User, type Visibility } from '../api';
import { formatDate, t, tMaybe, type MessageKey } from '../i18n';
import { fr } from '../i18n/fr';
import { errorMessage, toast } from '../notify';
import { go } from '../router';
import { shared } from '../styles';

const VIS_KEY: Record<Visibility, MessageKey> = {
  private: 'vis_private',
  team: 'vis_team',
  team_copy: 'vis_team_copy',
};

const MAX_TEX_BYTES = 200_000;

type Dialog = 'none' | 'new' | 'import' | 'delete';

/** One import problem, as a readable French sentence with its line number. */
function issueText(i: ImportIssue): string {
  const vars = { detail: i.detail };
  const message = `import_${i.code}` in fr ? tMaybe(`import_${i.code}`, 'err_generic', vars) : tMaybe(`latex_${i.code}`, 'err_generic', vars);
  return i.line > 0 ? t('import_line', { line: i.line, message }) : message;
}

export class ProjectsView extends LitElement {
  static properties = {
    user: { attribute: false },
    tab: { state: true },
    items: { state: true },
    loading: { state: true },
    busy: { state: true },
    dialog: { state: true },
    target: { state: true },
    aspect: { state: true },
    importAspect: { state: true },
    texName: { state: true },
    issues: { state: true },
    formError: { state: true },
  };
  declare user: User;
  declare tab: 'mine' | 'team';
  declare items: ProjectSummary[];
  declare loading: boolean;
  declare busy: boolean;
  declare dialog: Dialog;
  declare target: ProjectSummary | null;
  declare aspect: Aspect;
  declare importAspect: Aspect | '';
  declare texName: string;
  declare issues: ImportIssue[];
  declare formError: string;
  private texSource = '';

  static styles = [
    shared,
    css`
      .head {
        display: flex;
        align-items: flex-end;
        gap: var(--cds-spacing-05, 1rem);
        flex-wrap: wrap;
      }
      .head .actions {
        display: flex;
        gap: 1px;
        margin-inline-start: auto;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
        gap: var(--cds-spacing-05, 1rem);
      }
      cds-tile {
        display: flex;
        flex-direction: column;
        gap: var(--cds-spacing-04, 0.75rem);
        min-height: 11rem;
      }
      cds-tile h3 {
        overflow-wrap: anywhere;
      }
      .tags {
        display: flex;
        flex-wrap: wrap;
        gap: var(--cds-spacing-02, 0.25rem);
        margin-inline-start: calc(-1 * var(--cds-spacing-02, 0.25rem));
      }
      .tile-actions {
        display: flex;
        gap: var(--cds-spacing-03, 0.5rem);
        margin-top: auto;
      }
      .form {
        display: flex;
        flex-direction: column;
        gap: var(--cds-spacing-06, 1.5rem);
      }
      .file-row {
        display: flex;
        align-items: center;
        gap: var(--cds-spacing-04, 0.75rem);
      }
      input[type='file'] {
        display: none;
      }
      .issues {
        margin: 0;
        padding-inline-start: var(--cds-spacing-06, 1.5rem);
        color: var(--cds-text-error);
        font-size: var(--cds-body-compact-01-font-size, 0.875rem);
        line-height: 1.5;
        max-height: 12rem;
        overflow: auto;
      }
      cds-tabs {
        margin-block-end: var(--cds-spacing-03, 0.5rem);
      }
    `,
  ];

  constructor() {
    super();
    this.tab = 'mine';
    this.items = [];
    this.loading = true;
    this.busy = false;
    this.dialog = 'none';
    this.target = null;
    this.aspect = '16:9';
    this.importAspect = '';
    this.texName = '';
    this.issues = [];
    this.formError = '';
  }

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private $(selector: string) {
    return (this.renderRoot as ShadowRoot).querySelector(selector) as HTMLInputElement | null;
  }

  private async load() {
    this.loading = true;
    try {
      this.items = await api.projects(this.tab);
    } catch (e) {
      toast(errorMessage(e), 'negative');
    } finally {
      this.loading = false;
    }
  }

  private selectTab(e: CustomEvent<{ item: HTMLElement & { value: string } }>) {
    const tab = e.detail.item.value as 'mine' | 'team';
    if (tab === this.tab) return;
    this.tab = tab;
    void this.load();
  }

  private open(dialog: Dialog, target: ProjectSummary | null = null) {
    this.dialog = dialog;
    this.target = target;
    this.issues = [];
    this.formError = '';
    if (dialog === 'import') {
      this.texSource = '';
      this.texName = '';
      this.importAspect = '';
      const area = this.$('#tex-paste');
      if (area) area.value = '';
    }
    if (dialog === 'new') {
      const field = this.$('#new-title');
      if (field) field.value = '';
      this.aspect = '16:9';
    }
  }

  private close() {
    if (!this.busy) this.dialog = 'none';
  }

  private async create() {
    const title = this.$('#new-title')?.value.trim() ?? '';
    if (!title) {
      this.formError = t('project_title');
      return;
    }
    this.busy = true;
    try {
      const p = await api.createProject(title, this.aspect);
      this.dialog = 'none';
      go(`projects/${p.id}`);
    } catch (err) {
      this.formError = errorMessage(err);
    } finally {
      this.busy = false;
    }
  }

  private async pickFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_TEX_BYTES) {
      this.formError = t('err_file_too_large');
      return;
    }
    this.texSource = await file.text();
    this.texName = file.name;
    this.formError = '';
    this.issues = [];
  }

  private async importTex() {
    const pasted = this.$('#tex-paste')?.value ?? '';
    const latex = pasted.trim() ? pasted : this.texSource;
    if (!latex.trim()) {
      this.formError = t('import_empty');
      return;
    }
    const title = this.$('#import-title')?.value.trim() || undefined;
    this.busy = true;
    this.formError = '';
    this.issues = [];
    try {
      const p = await api.importProject({ latex, title, aspect: this.importAspect || undefined });
      this.dialog = 'none';
      go(`projects/${p.id}`);
    } catch (err) {
      const issues = err instanceof ApiError ? (err.detail as { issues?: ImportIssue[] } | null)?.issues : undefined;
      if (issues?.length) this.issues = issues;
      else this.formError = errorMessage(err);
    } finally {
      this.busy = false;
    }
  }

  private async confirmDelete() {
    const p = this.target;
    if (!p) return;
    this.busy = true;
    try {
      await api.deleteProject(p.id);
      this.items = this.items.filter((x) => x.id !== p.id);
      this.dialog = 'none';
    } catch (err) {
      toast(errorMessage(err), 'negative');
    } finally {
      this.busy = false;
    }
  }

  private renderTile(p: ProjectSummary) {
    return html`
      <cds-tile>
        <h3>${p.title}</h3>
        <div class="tags">
          <cds-tag size="sm" type=${p.aspect === '9:16' ? 'purple' : 'cool-gray'}>
            ${p.aspect === '9:16' ? t('format_916_short') : t('format_169_short')}
          </cds-tag>
          <cds-tag size="sm" type=${p.visibility === 'private' ? 'gray' : 'blue'}>${t(VIS_KEY[p.visibility])}</cds-tag>
        </div>
        <p class="muted">
          ${p.is_owner ? nothing : html`${t('by', { name: p.owner_name })} · `}${t('updated', {
            date: formatDate(p.updated_at),
          })}
        </p>
        <div class="tile-actions">
          <cds-button size="sm" kind="tertiary" href=${`#/projects/${p.id}`}>${t('open')}</cds-button>
          ${p.is_owner
            ? html`<cds-button size="sm" kind="ghost" @click=${() => this.open('delete', p)}>${t('delete')}</cds-button>`
            : nothing}
        </div>
      </cds-tile>
    `;
  }

  private renderList() {
    if (this.loading) return html`<cds-inline-loading>${t('loading')}</cds-inline-loading>`;
    if (this.items.length === 0) {
      return html`<p class="muted">${this.tab === 'mine' ? t('no_projects') : t('no_team_projects')}</p>`;
    }
    return html`<div class="grid">${this.items.map((p) => this.renderTile(p))}</div>`;
  }

  private renderError() {
    return this.formError
      ? html`<cds-inline-notification kind="error" title=${this.formError} hide-close-button open low-contrast></cds-inline-notification>`
      : nothing;
  }

  private renderNewDialog() {
    return html`
      <cds-modal ?open=${this.dialog === 'new'} @cds-modal-closed=${this.close} prevent-close-on-click-outside>
        <cds-modal-header>
          <cds-modal-close-button></cds-modal-close-button>
          <cds-modal-heading>${t('new_project')}</cds-modal-heading>
        </cds-modal-header>
        <cds-modal-body>
          <div class="form">
            <cds-text-input id="new-title" label=${t('project_title')} data-modal-primary-focus></cds-text-input>
            <cds-radio-button-group
              legend-text=${t('format')}
              name="aspect"
              orientation="vertical"
              value=${this.aspect}
              @cds-radio-button-group-changed=${(e: CustomEvent<{ value: Aspect }>) => (this.aspect = e.detail.value)}
            >
              <cds-radio-button label-text=${t('format_169')} value="16:9" ?checked=${this.aspect === '16:9'}></cds-radio-button>
              <cds-radio-button label-text=${t('format_916')} value="9:16" ?checked=${this.aspect === '9:16'}></cds-radio-button>
            </cds-radio-button-group>
            ${this.renderError()}
          </div>
        </cds-modal-body>
        <cds-modal-footer>
          <cds-modal-footer-button kind="secondary" data-modal-close>${t('cancel')}</cds-modal-footer-button>
          <cds-modal-footer-button kind="primary" ?disabled=${this.busy} @click=${this.create}>${t('create')}</cds-modal-footer-button>
        </cds-modal-footer>
      </cds-modal>
    `;
  }

  private renderImportDialog() {
    return html`
      <cds-modal size="lg" ?open=${this.dialog === 'import'} @cds-modal-closed=${this.close} prevent-close-on-click-outside>
        <cds-modal-header>
          <cds-modal-close-button></cds-modal-close-button>
          <cds-modal-heading>${t('start_import')}</cds-modal-heading>
        </cds-modal-header>
        <cds-modal-body>
          <div class="form">
            <p>${t('import_help')} <cds-link href="#/guide">${t('open_guide')}</cds-link></p>
            <div class="file-row">
              <cds-button kind="tertiary" size="md" @click=${() => this.$('#tex-file')?.click()}>${t('choose_file')}</cds-button>
              <input id="tex-file" type="file" accept=".tex,.txt,text/x-tex,text/plain" @change=${this.pickFile} />
              <span class="mono">${this.texName}</span>
            </div>
            <cds-textarea id="tex-paste" label=${t('or_paste')} rows="8" class="mono"></cds-textarea>
            <cds-text-input id="import-title" label=${t('project_title')} helper-text=${t('import_title_hint')}></cds-text-input>
            <cds-select
              label-text=${t('format')}
              value=${this.importAspect || 'auto'}
              @cds-select-selected=${(e: CustomEvent<{ value: string }>) =>
                (this.importAspect = e.detail.value === 'auto' ? '' : (e.detail.value as Aspect))}
            >
              <cds-select-item value="auto">${t('format_auto')}</cds-select-item>
              <cds-select-item value="16:9">${t('format_169')}</cds-select-item>
              <cds-select-item value="9:16">${t('format_916')}</cds-select-item>
            </cds-select>
            ${this.issues.length
              ? html`<cds-inline-notification kind="error" title=${t('import_failed')} hide-close-button open low-contrast>
                  </cds-inline-notification>
                  <ul class="issues">
                    ${this.issues.map((i) => html`<li>${issueText(i)}</li>`)}
                  </ul>`
              : nothing}
            ${this.renderError()}
          </div>
        </cds-modal-body>
        <cds-modal-footer>
          <cds-modal-footer-button kind="secondary" data-modal-close>${t('cancel')}</cds-modal-footer-button>
          <cds-modal-footer-button kind="primary" ?disabled=${this.busy} @click=${this.importTex}>
            ${this.busy ? t('importing') : t('start_import')}
          </cds-modal-footer-button>
        </cds-modal-footer>
      </cds-modal>
    `;
  }

  private renderDeleteDialog() {
    return html`
      <cds-modal size="sm" alert ?open=${this.dialog === 'delete'} @cds-modal-closed=${this.close}>
        <cds-modal-header>
          <cds-modal-close-button></cds-modal-close-button>
          <cds-modal-heading>${t('delete_project_title', { title: this.target?.title ?? '' })}</cds-modal-heading>
        </cds-modal-header>
        <cds-modal-body><p>${t('delete_project_body')}</p></cds-modal-body>
        <cds-modal-footer>
          <cds-modal-footer-button kind="secondary" data-modal-close>${t('cancel')}</cds-modal-footer-button>
          <cds-modal-footer-button kind="danger" ?disabled=${this.busy} @click=${this.confirmDelete}>
            ${t('confirm_delete')}
          </cds-modal-footer-button>
        </cds-modal-footer>
      </cds-modal>
    `;
  }

  render() {
    return html`
      <div class="page stack">
        <div class="head">
          <h1>${t('nav_projects')}</h1>
          <div class="actions">
            <cds-button kind="tertiary" @click=${() => this.open('import')}>${t('start_import')}</cds-button>
            <cds-button kind="primary" @click=${() => this.open('new')}>${t('new_project')}</cds-button>
          </div>
        </div>
        <cds-tabs value=${this.tab} @cds-tabs-selected=${this.selectTab}>
          <cds-tab value="mine">${t('my_projects')}</cds-tab>
          <cds-tab value="team">${t('team_projects')}</cds-tab>
        </cds-tabs>
        ${this.renderList()}
      </div>
      ${this.renderNewDialog()} ${this.renderImportDialog()} ${this.renderDeleteDialog()}
    `;
  }
}

customElements.define('projects-view', ProjectsView);
