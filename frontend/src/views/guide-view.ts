import { css, html, LitElement, nothing } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { marked } from 'marked';
import { t } from '../i18n';
import { toast } from '../notify';
import { shared } from '../styles';

// The guide and the prompt are static files we ship (public/guide/), not user content.
const FORMAT_URL = '/guide/format-latex.md';
const PROMPT_URL = '/guide/prompt-llm.md';
const EXAMPLE_URL = '/guide/exemple.tex';

export class GuideView extends LitElement {
  static properties = {
    tab: { state: true },
    guideHtml: { state: true },
    prompt: { state: true },
    failed: { state: true },
  };
  declare tab: 'format' | 'prompt';
  declare guideHtml: string;
  declare prompt: string;
  declare failed: boolean;

  static styles = [
    shared,
    css`
      .page {
        max-width: 56rem;
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: var(--cds-spacing-05, 1rem);
      }
      .head cds-button {
        margin-inline-start: auto;
      }
      article {
        font-size: var(--cds-body-02-font-size, 1rem);
        line-height: var(--cds-body-02-line-height, 1.5);
      }
      article h1 {
        display: none; /* the page already has a title */
      }
      article h2 {
        margin-block: var(--cds-spacing-08, 2.5rem) var(--cds-spacing-04, 0.75rem);
      }
      article h3 {
        margin-block: var(--cds-spacing-06, 1.5rem) var(--cds-spacing-03, 0.5rem);
      }
      article p,
      article li {
        font-size: inherit;
        line-height: inherit;
        margin-block: 0 var(--cds-spacing-04, 0.75rem);
      }
      article ul {
        padding-inline-start: var(--cds-spacing-06, 1.5rem);
      }
      article a {
        color: var(--cds-link-primary);
      }
      article code {
        font-size: 0.875em;
        background: var(--cds-layer-02, #fff);
        padding: 0 0.25em;
      }
      article pre {
        background: var(--cds-layer-01);
        padding: var(--cds-spacing-05, 1rem);
        overflow: auto;
        border-inline-start: 3px solid var(--cds-border-interactive);
      }
      article pre code {
        background: none;
        padding: 0;
      }
      article table {
        width: 100%;
        border-collapse: collapse;
        margin-block: 0 var(--cds-spacing-05, 1rem);
        font-size: var(--cds-body-compact-01-font-size, 0.875rem);
      }
      article th,
      article td {
        text-align: start;
        padding: var(--cds-spacing-03, 0.5rem) var(--cds-spacing-04, 0.75rem);
        border-block-end: 1px solid var(--cds-border-subtle-01);
        vertical-align: top;
      }
      article th {
        background: var(--cds-layer-accent-01, #e0e0e0);
        font-weight: 600;
      }
      .prompt {
        white-space: pre-wrap;
        font-family: 'IBM Plex Mono', ui-monospace, monospace;
        font-size: 0.8125rem;
        line-height: 1.5;
        background: var(--cds-layer-01);
        padding: var(--cds-spacing-05, 1rem);
        max-height: 60vh;
        overflow: auto;
        margin: 0;
      }
    `,
  ];

  constructor() {
    super();
    this.tab = 'format';
    this.guideHtml = '';
    this.prompt = '';
    this.failed = false;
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
      toast(t('copied'), 'positive');
    } catch {
      // Clipboard blocked (insecure context): select the text so it can be copied by hand.
      const pre = (this.renderRoot as ShadowRoot).querySelector('.prompt');
      if (pre) getSelection()?.selectAllChildren(pre);
    }
  }

  private renderBody() {
    if (this.failed) {
      return html`<cds-inline-notification kind="error" title=${t('guide_load_failed')} hide-close-button open low-contrast></cds-inline-notification>`;
    }
    if (!this.guideHtml) return html`<cds-inline-loading>${t('loading')}</cds-inline-loading>`;
    if (this.tab === 'format') return html`<article>${unsafeHTML(this.guideHtml)}</article>`;
    return html`<div class="stack">
      <p>
        Copiez ce texte dans un assistant IA, puis joignez votre cours en PDF ou en LaTeX à la
        suite. Pour une vidéo verticale, ajoutez « Format reel ». Importez ensuite le fichier obtenu dans
        <strong>Projets → Importer un fichier LaTeX</strong>, et relisez les formules.
      </p>
      <div class="row">
        <cds-button kind="primary" size="md" @click=${this.copyPrompt}>${t('guide_copy_prompt')}</cds-button>
      </div>
      <pre class="prompt">${this.prompt}</pre>
    </div>`;
  }

  render() {
    return html`
      <div class="page stack">
        <div class="head">
          <h1>${t('guide_title')}</h1>
          <cds-button kind="tertiary" size="md" href=${EXAMPLE_URL} download="exemple.tex">
            ${t('guide_download_example')}
          </cds-button>
        </div>
        <cds-tabs
          value=${this.tab}
          @cds-tabs-selected=${(e: CustomEvent<{ item: { value: string } }>) =>
            (this.tab = e.detail.item.value as 'format' | 'prompt')}
        >
          <cds-tab value="format">${t('guide_tab_format')}</cds-tab>
          <cds-tab value="prompt">${t('guide_tab_prompt')}</cds-tab>
        </cds-tabs>
        ${this.renderBody()} ${nothing}
      </div>
    `;
  }
}

customElements.define('guide-view', GuideView);
