import { html, nothing, type PropertyValues } from 'lit';
import { api, ApiError, type Aspect, type ImportIssue, type ProjectSummary, type User, type Visibility } from '../api';
import { formatDate, t, tMaybe, type MessageKey } from '../i18n';
import { fr } from '../i18n/fr';
import { errorMessage, toast } from '../notify';
import { go } from '../router';
import { closeButton, LightElement, tabs, textField } from './ui';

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

export class ProjectsView extends LightElement {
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
    loadError: { state: true },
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
  declare loadError: string;
  private texSource = '';
  /** Latest list request and latest file pick: older answers are ignored. */
  private listRequest = 0;
  private filePick = 0;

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
    this.loadError = '';
  }

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private $(selector: string) {
    return this.renderRoot.querySelector(selector) as HTMLInputElement | null;
  }

  /** Each dialog is a native <dialog>, opened as a modal while `dialog` names it. */
  updated(changed: PropertyValues<this>) {
    if (!changed.has('dialog')) return;
    for (const name of ['new', 'import', 'delete'] as const) {
      const d = this.renderRoot.querySelector(`#dlg-${name}`) as HTMLDialogElement | null;
      if (!d) continue;
      if (this.dialog === name && !d.open) d.showModal();
      else if (this.dialog !== name && d.open) d.close();
    }
  }

  /** Escape asks to close; nothing closes while a request is running. */
  private onCancel(e: Event) {
    e.preventDefault();
    this.close();
  }

  /** The browser may still close a dialog on its own (a repeated Escape): keep `dialog` in step. */
  private onClosed(e: Event) {
    // The close event arrives a task later: ignore it if the dialog was opened again meanwhile.
    const d = e.target as HTMLDialogElement;
    if (!d.open && d.id === `dlg-${this.dialog}`) this.dialog = 'none';
  }

  private async load() {
    const request = ++this.listRequest;
    this.loading = true;
    this.loadError = '';
    try {
      const items = await api.projects(this.tab);
      if (request !== this.listRequest) return;
      this.items = items;
    } catch (e) {
      if (request !== this.listRequest) return;
      this.items = [];
      this.loadError = errorMessage(e);
      toast(this.loadError, 'negative');
    }
    this.loading = false;
  }

  private selectTab(tab: 'mine' | 'team') {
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
      this.filePick++;
      this.texSource = '';
      this.texName = '';
      this.importAspect = '';
      const area = this.$('#tex-paste');
      if (area) area.value = '';
      const title = this.$('#import-title');
      if (title) title.value = '';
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
    // The file chosen before must not be imported in place of one that is refused.
    const pick = ++this.filePick;
    this.texSource = '';
    this.texName = '';
    this.issues = [];
    if (file.size > MAX_TEX_BYTES) {
      this.formError = t('err_file_too_large');
      return;
    }
    this.formError = '';
    try {
      const source = await file.text();
      if (pick !== this.filePick) return;
      this.texSource = source;
      this.texName = file.name;
    } catch {
      if (pick === this.filePick) this.formError = t('err_file_unreadable');
    }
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

  /** The project's frame, drawn to scale: wide for 16:9, tall for a 9:16 Reel. */
  private renderFormat(aspect: Aspect) {
    const tall = aspect === '9:16';
    return html`<span class="format">
      <span class="frame-slot" aria-hidden="true"><span class="frame ${tall ? 'frame--tall' : 'frame--wide'}"></span></span>
      <span class="measured">${tall ? t('format_916_short') : t('format_169_short')}</span>
    </span>`;
  }

  private renderRow(p: ProjectSummary, showOwner: boolean) {
    return html`<tr>
      <td class="projects__format">${this.renderFormat(p.aspect)}</td>
      <td class="projects__title">${p.title}</td>
      <td data-label=${t('col_visibility')}>
        <span class="chip ${p.visibility === 'private' ? 'chip--private' : 'chip--shared'}">${t(VIS_KEY[p.visibility])}</span>
      </td>
      ${showOwner ? html`<td class="person" data-label=${t('col_owner')}>${p.is_owner ? '' : p.owner_name}</td>` : nothing}
      <td data-label=${t('col_updated')}><time class="measured" datetime=${p.updated_at}>${formatDate(p.updated_at)}</time></td>
      <td class="projects__actions">
        <a class="btn btn--sm projects__open" href=${`#/projects/${p.id}`} aria-label=${`${t('open')} : ${p.title}`}>${t('open')}</a>
        ${p.is_owner
          ? html`<button type="button" class="btn btn--sm btn--text projects__delete" aria-label=${`${t('delete')} : ${p.title}`} @click=${() => this.open('delete', p)}>${t('delete')}</button>`
          : nothing}
      </td>
    </tr>`;
  }

  private renderList() {
    const showOwner = this.tab === 'team';
    const head = html`<thead>
      <tr>
        <th scope="col">${t('format')}</th>
        <th scope="col">${t('col_title')}</th>
        <th scope="col">${t('col_visibility')}</th>
        ${showOwner ? html`<th scope="col">${t('col_owner')}</th>` : nothing}
        <th scope="col">${t('col_updated')}</th>
        <th scope="col"><span class="visually-hidden">${t('col_actions')}</span></th>
      </tr>
    </thead>`;
    if (this.loading) {
      // Placeholder rows in the shape of what is coming.
      const bone = html`<td><span class="bone"></span></td>`;
      return html`<table class="data projects" aria-busy="true">
        <caption class="visually-hidden">${t('loading')}</caption>
        ${head}
        <tbody>
          ${[0, 1, 2].map(() => html`<tr class="is-placeholder">${bone}${bone}${bone}${showOwner ? bone : nothing}${bone}${bone}</tr>`)}
        </tbody>
      </table>`;
    }
    if (this.loadError) return html`<p class="form-error empty" role="alert">${this.loadError}</p>`;
    if (this.items.length === 0) {
      if (this.tab === 'team') return html`<p class="empty">${t('no_team_projects')}</p>`;
      // An empty 16:9 frame with a play sign in dots: the first video, one click away.
      return html`<div class="first-project">
        <button type="button" class="first-project__frame" aria-label=${t('new_project')} @click=${() => this.open('new')}>
          <dot-field shapes="play"></dot-field>
        </button>
        <p>${t('no_projects')}</p>
      </div>`;
    }
    return html`<table class="data projects">
      ${head}
      <tbody>
        ${this.items.map((p) => this.renderRow(p, showOwner))}
      </tbody>
    </table>`;
  }

  private renderError() {
    return html`<p class="form-error" role="alert">${this.formError}</p>`;
  }

  private renderNewDialog() {
    return html`
      <dialog id="dlg-new" class="dlg" aria-labelledby="dlg-new-title" @cancel=${this.onCancel} @close=${this.onClosed}>
        <div class="dlg__head">
          <h2 id="dlg-new-title">${t('new_project')}</h2>
          ${closeButton(() => this.close())}
        </div>
        <div class="dlg__body">
          ${textField({ id: 'new-title', label: t('project_title'), autofocus: true })}
          <fieldset class="choice">
            <legend class="field__label">${t('format')}</legend>
            ${(['16:9', '9:16'] as const).map(
              (a) => html`<label class="choice__item">
                <input
                  type="radio"
                  name="aspect"
                  value=${a}
                  .checked=${this.aspect === a}
                  @change=${() => (this.aspect = a)}
                />
                <span class="frame-slot" aria-hidden="true"><span class="frame ${a === '9:16' ? 'frame--tall' : 'frame--wide'}"></span></span>
                <span>${a === '9:16' ? t('format_916') : t('format_169')}</span>
              </label>`,
            )}
          </fieldset>
          ${this.renderError()}
        </div>
        <div class="dlg__foot">
          <button type="button" class="btn" @click=${this.close}>${t('cancel')}</button>
          <button type="button" class="btn btn--primary" ?disabled=${this.busy} @click=${this.create}>${t('create')}</button>
        </div>
      </dialog>
    `;
  }

  private renderImportDialog() {
    return html`
      <dialog id="dlg-import" class="dlg dlg--lg" aria-labelledby="dlg-import-title" @cancel=${this.onCancel} @close=${this.onClosed}>
        <div class="dlg__head">
          <h2 id="dlg-import-title">${t('start_import')}</h2>
          ${closeButton(() => this.close())}
        </div>
        <div class="dlg__body">
          <p>${t('import_help')} <a class="link" href="#/guide">${t('open_guide')}</a></p>
          <div class="file-row">
            <button type="button" class="btn" autofocus @click=${() => this.$('#tex-file')?.click()}>${t('choose_file')}</button>
            <input id="tex-file" type="file" accept=".tex,.txt,text/x-tex,text/plain" hidden @change=${this.pickFile} />
            <span class="measured">${this.texName}</span>
          </div>
          <div class="field">
            <label class="field__label" for="tex-paste">${t('or_paste')}</label>
            <textarea id="tex-paste" name="tex-paste" class="input textarea mono" rows="8" spellcheck="false"></textarea>
          </div>
          ${textField({ id: 'import-title', label: t('project_title'), helper: t('import_title_hint') })}
          <div class="field">
            <label class="field__label" for="import-aspect">${t('format')}</label>
            <div class="select">
              <select
                id="import-aspect"
                class="input"
                .value=${this.importAspect || 'auto'}
                @change=${(e: Event) => {
                  const v = (e.target as HTMLSelectElement).value;
                  this.importAspect = v === 'auto' ? '' : (v as Aspect);
                }}
              >
                <option value="auto">${t('format_auto')}</option>
                <option value="16:9">${t('format_169')}</option>
                <option value="9:16">${t('format_916')}</option>
              </select>
            </div>
          </div>
          ${this.issues.length
            ? html`<div class="issues" role="alert">
                <p class="issues__title">${t('import_failed')}</p>
                <ul>
                  ${this.issues.map((i) => html`<li>${issueText(i)}</li>`)}
                </ul>
              </div>`
            : nothing}
          ${this.renderError()}
        </div>
        <div class="dlg__foot">
          <button type="button" class="btn" @click=${this.close}>${t('cancel')}</button>
          <button type="button" class="btn btn--primary" ?disabled=${this.busy} @click=${this.importTex}>
            ${this.busy ? t('importing') : t('start_import')}
          </button>
        </div>
      </dialog>
    `;
  }

  private renderDeleteDialog() {
    return html`
      <dialog
        id="dlg-delete"
        class="dlg dlg--sm"
        role="alertdialog"
        aria-labelledby="dlg-delete-title"
        aria-describedby="dlg-delete-body"
        @cancel=${this.onCancel} @close=${this.onClosed}
        @click=${(e: Event) => e.target === e.currentTarget && this.close()}
      >
        <div class="dlg__head">
          <h2 id="dlg-delete-title">${t('delete_project_title', { title: this.target?.title ?? '' })}</h2>
          ${closeButton(() => this.close())}
        </div>
        <div class="dlg__body"><p id="dlg-delete-body">${t('delete_project_body')}</p></div>
        <div class="dlg__foot">
          <button type="button" class="btn" autofocus @click=${this.close}>${t('cancel')}</button>
          <button type="button" class="btn btn--danger" ?disabled=${this.busy} @click=${this.confirmDelete}>
            ${t('confirm_delete')}
          </button>
        </div>
      </dialog>
    `;
  }

  render() {
    return html`
      <div class="container page">
        <div class="page-head">
          <h1>${t('nav_projects')}</h1>
          <div class="page-head__actions">
            <button type="button" class="btn" @click=${() => this.open('import')}>${t('start_import')}</button>
            <button type="button" class="btn btn--primary" @click=${() => this.open('new')}>${t('new_project')}</button>
          </div>
        </div>
        ${tabs(
          t('nav_projects'),
          'projects',
          [
            { value: 'mine' as const, label: t('my_projects') },
            { value: 'team' as const, label: t('team_projects') },
          ],
          this.tab,
          (tab) => this.selectTab(tab),
        )}
        <div class="tabpanel" role="tabpanel" id="projects-panel" aria-labelledby=${`projects-tab-${this.tab}`}>
          ${this.renderList()}
        </div>
      </div>
      ${this.renderNewDialog()} ${this.renderImportDialog()} ${this.renderDeleteDialog()}
    `;
  }
}

customElements.define('projects-view', ProjectsView);
