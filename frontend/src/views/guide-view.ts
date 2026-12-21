import { html } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { marked } from 'marked';
import { t } from '../i18n';
import { LightElement, loadingLine, tabs } from './ui';

// The guide and the prompt are static files we ship (public/guide/), not user content.
const FORMAT_URL = '/guide/format-latex.md';
const PROMPT_URL = '/guide/prompt-llm.md';
const EXAMPLE_URL = '/guide/exemple.tex';

export class GuideView extends LightElement {
  static properties = {
    tab: { state: true },
    guideHtml: { state: true },
    prompt: { state: true },
    failed: { state: true },
    copied: { state: true },
  };
  declare tab: 'format' | 'prompt';
  declare guideHtml: string;
  declare prompt: string;
  declare failed: boolean;
  declare copied: boolean;

  constructor() {
    super();
    this.tab = 'format';
    this.guideHtml = '';
    this.prompt = '';
    this.failed = false;
    this.copied = false;
  }

  connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private async load() {
    try {
      const [guide, prompt] = await Promise.all(
        [FORMAT_URL, PROMPT_URL].map(async (url) => {
          const res = await fetch(url);
          if (!res.ok) throw new Error(url);
          return res.text();
        }),
      );
      this.guideHtml = marked.parse(guide, { async: false });
      this.prompt = prompt;
    } catch {
      this.failed = true;
    }
  }

  private async copyPrompt() {
    try {
      await navigator.clipboard.writeText(this.prompt);
      // The button's own label says it worked, for 2.5 s.
      this.copied = true;
      setTimeout(() => (this.copied = false), 2500);
    } catch {
      // Clipboard blocked (insecure context): select the text so it can be copied by hand.
      const pre = this.renderRoot.querySelector('.prompt');
      if (pre) getSelection()?.selectAllChildren(pre);
    }
  }

  private renderBody() {
    if (this.failed) return html`<p class="form-error" role="alert">${t('guide_load_failed')}</p>`;
    if (!this.guideHtml) return loadingLine();
    if (this.tab === 'format') return html`<article class="prose">${unsafeHTML(this.guideHtml)}</article>`;
    return html`<div class="stack guide__prompt">
      <p>
        Copiez ce texte dans un assistant IA, puis joignez votre cours en PDF ou en LaTeX à la
        suite. Pour une vidéo verticale, ajoutez « Format reel ». Importez ensuite le fichier obtenu dans
        <strong>Projets → Importer un fichier LaTeX</strong>, et relisez les formules.
      </p>
      <div>
        <button type="button" class="btn btn--primary" @click=${this.copyPrompt}>
          ${this.copied ? t('copied') : t('guide_copy_prompt')}
        </button>
      </div>
      <pre class="prompt" tabindex="0" aria-label=${t('guide_tab_prompt')}>${this.prompt}</pre>
    </div>`;
  }

  render() {
    return html`
      <div class="container page">
        <div class="page-head">
          <h1>${t('guide_title')}</h1>
          <div class="page-head__actions">
            <a class="btn" href=${EXAMPLE_URL} download="exemple.tex">${t('guide_download_example')}</a>
          </div>
        </div>
        ${tabs(
          t('guide_title'),
          'guide',
          [
            { value: 'format' as const, label: t('guide_tab_format') },
            { value: 'prompt' as const, label: t('guide_tab_prompt') },
          ],
          this.tab,
          (tab) => (this.tab = tab),
        )}
        <div class="tabpanel" role="tabpanel" id="guide-panel" aria-labelledby=${`guide-tab-${this.tab}`}>${this.renderBody()}</div>
      </div>
    `;
  }
}

customElements.define('guide-view', GuideView);
