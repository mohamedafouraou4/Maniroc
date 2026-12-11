import '@spectrum-web-components/menu/sp-menu.js';
import '@spectrum-web-components/menu/sp-menu-divider.js';
import '@spectrum-web-components/menu/sp-menu-item.js';
import '@spectrum-web-components/popover/sp-popover.js';
import { css, html, LitElement, nothing } from 'lit';

export interface MenuEntry {
  label: string;
  /** Keyboard shortcut shown on the right, e.g. "Ctrl+C". */
  keys?: string;
  disabled?: boolean;
  danger?: boolean;
  run: () => void;
}
/** `null` draws a divider. */
export type MenuItems = (MenuEntry | null)[];

/**
 * Right-click menu (Spectrum popover + menu) at a point of the window. Closes on a
 * choice, Escape, a click elsewhere, scrolling or resizing; fires `close` then.
 */
export class EditorContextMenu extends LitElement {
  static properties = {
    x: { type: Number },
    y: { type: Number },
    items: { attribute: false },
  };
  declare x: number;
  declare y: number;
  declare items: MenuItems;

  static styles = css`
    :host {
      position: fixed;
      inset: 0;
      z-index: 50;
    }
    sp-popover {
      position: fixed;
      min-width: 13rem;
    }
    .keys {
      color: var(--spectrum-gray-600);
      font-size: 0.85em;
    }
    .danger {
      color: var(--spectrum-negative-content-color-default, #ff7a6b);
    }
  `;

  constructor() {
    super();
    this.x = 0;
    this.y = 0;
    this.items = [];
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('resize', this.close);
    window.addEventListener('blur', this.close);
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('resize', this.close);
    window.removeEventListener('blur', this.close);
    super.disconnectedCallback();
  }

  private close = () => this.dispatchEvent(new CustomEvent('close'));

  private onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  async firstUpdated() {
    // Keep the menu inside the window, then put the keyboard focus in it.
    const pop = this.renderRoot.querySelector('sp-popover') as HTMLElement;
    const r = pop.getBoundingClientRect();
    pop.style.left = `${Math.max(4, Math.min(this.x, innerWidth - r.width - 4))}px`;
    pop.style.top = `${Math.max(4, Math.min(this.y, innerHeight - r.height - 4))}px`;
    const menu = this.renderRoot.querySelector('sp-menu') as HTMLElement & { updateComplete?: Promise<unknown> };
    await menu.updateComplete;
    menu.focus();
  }

  private choose(entry: MenuEntry) {
    if (entry.disabled) return;
    this.close();
    entry.run();
  }

  render() {
    return html`<div
      style="position:fixed;inset:0"
      @pointerdown=${(e: PointerEvent) => e.target === e.currentTarget && this.close()}
      @contextmenu=${(e: Event) => {
        e.preventDefault();
        this.close();
      }}
      @wheel=${this.close}
    >
      <sp-popover open style="left:${this.x}px;top:${this.y}px">
        <sp-menu label="Menu">
          ${this.items.map((it) =>
            it === null
              ? html`<sp-menu-divider></sp-menu-divider>`
              : html`<sp-menu-item ?disabled=${!!it.disabled} @click=${() => this.choose(it)}>
                  <span class=${it.danger ? 'danger' : ''}>${it.label}</span>
                  ${it.keys ? html`<span slot="value" class="keys">${it.keys}</span>` : nothing}
                </sp-menu-item>`,
          )}
        </sp-menu>
      </sp-popover>
    </div>`;
  }
}

customElements.define('editor-context-menu', EditorContextMenu);
