import { css, html, LitElement, nothing } from 'lit';
import type { Aspect, Asset, AudioClip, ImageObject, LatexError, ProjectDocument, Slide, SlideObject, TimelineItem } from '../api';
import { t, tMaybe, type MessageKey } from '../i18n';
import {
  addableRoles,
  audioEnd,
  clampSlideEnd,
  BACKGROUNDS,
  easingsFor,
  EFFECTS,
  effectsOf,
  frameSize,
  formatTime,
  HAS_COLOR,
  HAS_SCALE,
  maxScale,
  HAS_SHIFT,
  HIGHLIGHT,
  itemsOf,
  lastEnd,
  MAX_DURATION,
  MIN_DURATION,
  objectLabel,
  POS_MAX,
  SHIFTS,
  SWATCHES,
  TEXT_WIDTH_MAX,
  TEXT_WIDTH_MIN,
  setTransformInto,
  transformCandidates,
} from './model';
import { colorSelection } from './colors';
import { figureEvents, figurePreview } from './figures';
import { DEFAULT_DIRECTION, PICTURE_UNITS } from './pictures';
import type { Selection } from './timeline';

export type DocEdit = { key: string; fn: (doc: ProjectDocument, slide: Slide) => void };

/**
 * Properties panel. Emits:
 *  edit {key, fn}          change the document (fn mutates a draft copy)
 *  latex-input {objectId, value, step?} (step: not to be merged with typing)
 *  select {kind,id} | null
 *  add-effect {objectId, effect}
 *  delete-object {id}, delete-item {id}, delete-clip {id}
 *  arrange {id, to: 'front' | 'back'}
 *  clip-move {id,start,key}, clip-resize {id,duration,key}, clip-trim {id,trim,key}
 */
export class EditorInspector extends LitElement {
  static properties = {
    doc: { attribute: false },
    slide: { attribute: false },
    selection: { attribute: false },
    readonly: { type: Boolean },
    latexErrors: { attribute: false },
    assets: { attribute: false },
  };
  declare doc: ProjectDocument;
  declare slide: Slide;
  declare selection: Selection;
  declare readonly: boolean;
  declare latexErrors: Record<string, LatexError[]>;
  declare assets: Asset[];

  constructor() {
    super();
    this.assets = [];
    this.latexErrors = {};
  }

  static styles = css`
    :host {
      display: block;
      overflow: auto;
      padding: var(--spectrum-spacing-300);
      color: var(--spectrum-gray-800);
      font-size: var(--spectrum-font-size-100, 14px);
    }
    h2 {
      margin: 0 0 var(--spectrum-spacing-200);
      font-size: var(--spectrum-heading-size-xs, 15px);
      color: var(--spectrum-gray-900);
    }
    section {
      display: flex;
      flex-direction: column;
      gap: var(--spectrum-spacing-200);
      padding-block-end: var(--spectrum-spacing-300);
    }
    section + section {
      border-block-start: 1px solid var(--spectrum-gray-200);
      padding-block-start: var(--spectrum-spacing-300);
    }
    .field {
      display: flex;
      flex-direction: column;
    }
    .pair {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--spectrum-spacing-200);
    }
    sp-textfield,
    sp-picker,
    sp-number-field,
    sp-slider,
    audio {
      width: 100%;
    }
    .inks {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .ink {
      width: 22px;
      height: 22px;
      padding: 0;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.3);
      cursor: pointer;
    }
    .ink:hover,
    .ink:focus-visible {
      outline: 2px solid var(--spectrum-accent-visual-color);
      outline-offset: 1px;
    }
    .ink.none {
      background: var(--spectrum-gray-200);
      color: var(--spectrum-gray-800);
      font: 14px/1 system-ui, sans-serif;
    }
    .mono {
      /* The code only: the help text under it keeps the interface font. */
      --mod-textfield-font-family: ui-monospace, 'IBM Plex Mono', monospace;
    }
    .tex-log {
      margin: 4px 0 0;
      white-space: pre-wrap;
      font: 11px/1.35 ui-monospace, monospace;
      max-height: 8em;
      overflow: auto;
    }
    .ltr {
      direction: ltr;
    }
    .hint {
      color: var(--spectrum-gray-600);
      font-size: var(--spectrum-font-size-75, 12px);
      line-height: 1.4;
    }
    .effects {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .effect-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      border-radius: var(--spectrum-corner-radius-100, 8px);
      background: var(--spectrum-gray-100);
      cursor: pointer;
      border: 0;
      color: inherit;
      font: inherit;
      text-align: start;
    }
    .effect-row:hover {
      background: var(--spectrum-gray-200);
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex: none;
    }
    .dot.in {
      background: rgb(var(--spectrum-seafoam-700-rgb));
    }
    .dot.emphasis {
      background: rgb(var(--spectrum-indigo-700-rgb));
    }
    .dot.out {
      background: rgb(var(--spectrum-fuchsia-700-rgb));
    }
    .dot.transform {
      background: rgb(var(--spectrum-orange-800-rgb, 166, 72, 0));
    }
    .time {
      margin-inline-start: auto;
      color: var(--spectrum-gray-600);
      direction: ltr;
      font-variant-numeric: tabular-nums;
    }
  `;

  /** Changes with the same key in quick succession (a slider, arrows in a number) are one undo step; '' is always its own. */
  private edit(key: string, fn: DocEdit['fn']) {
    this.dispatchEvent(new CustomEvent<DocEdit>('edit', { detail: { key, fn } }));
  }

  private emit(name: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  private editObject(obj: SlideObject, key: string, fn: (o: SlideObject) => void) {
    this.edit(key && `${key}:${obj.id}`, (_doc, slide) => {
      const o = slide.objects.find((x) => x.id === obj.id);
      if (o) fn(o);
    });
  }

  private editClip(clip: AudioClip, key: string, fn: (c: AudioClip) => void) {
    this.edit(key && `${key}:${clip.id}`, (_doc, slide) => {
      const c = slide.audio.find((x) => x.id === clip.id);
      if (c) fn(c);
    });
  }

  private editItem(item: TimelineItem, key: string, fn: (a: TimelineItem) => void) {
    this.edit(key && `${key}:${item.id}`, (_doc, slide) => {
      const a = slide.timeline.find((x) => x.id === item.id);
      if (a) fn(a);
    });
  }

  private num(e: Event): number {
    return Number((e.target as HTMLInputElement).value);
  }

  private val(e: Event): string {
    return (e.target as HTMLInputElement).value;
  }

  private swatches(selected: string, onPick: (c: string) => void, colors = SWATCHES) {
    return html`<sp-swatch-group
      selects="single"
      rounding="full"
      density="compact"
      .selected=${selected ? [selected.toLowerCase()] : []}
      ?disabled=${this.readonly}
      @change=${(e: Event) => {
        const picked = (e.target as HTMLElement & { selected: string[] }).selected[0];
        if (picked) onPick(picked);
      }}
    >
      ${colors.map((c) => html`<sp-swatch size="s" color=${c} value=${c} label=${c} ?disabled=${this.readonly}></sp-swatch>`)}
    </sp-swatch-group>`;
  }

  // ---- sections ------------------------------------------------------------

  private renderSlide() {
    const s = this.slide;
    const auto = s.duration === 'auto';
    return html`
      <section>
        <h2>${t('slide_settings')}</h2>
        <div class="field">
          <sp-field-label for="st">${t('slide_title')}</sp-field-label>
          <sp-textfield id="st" .value=${s.title} ?readonly=${this.readonly}
            @change=${(e: Event) => this.edit('slide-title', (_d, sl) => (sl.title = this.val(e).slice(0, 200)))}></sp-textfield>
        </div>
        <div class="field">
          <sp-field-label for="sd">${t('slide_duration')}</sp-field-label>
          <sp-picker id="sd" label=${t('slide_duration')} .value=${auto ? 'auto' : 'fixed'} ?disabled=${this.readonly}
            @change=${(e: Event) =>
              this.edit('', (_d, sl) => {
                const end = Math.max(1, lastEnd(sl), audioEnd(sl));
                sl.duration = this.val(e) === 'auto' ? 'auto' : Math.min(600, Math.ceil(end));
              })}>
            <sp-menu-item value="auto">${t('duration_auto')}</sp-menu-item>
            <sp-menu-item value="fixed">${t('duration_fixed')}</sp-menu-item>
          </sp-picker>
          <p class="hint">${t('duration_hint')}</p>
        </div>
        ${auto
          ? nothing
          : html`<div class="field">
              <sp-field-label for="sdf">${t('duration')}</sp-field-label>
              <sp-number-field id="sdf" min="1" max="600" step="0.1" .value=${s.duration as number}
                ?disabled=${this.readonly} .formatOptions=${{ maximumFractionDigits: 1 }}
                @change=${(e: Event) =>
                  this.edit('slide-duration-value', (_d, sl) => {
                    if (Number.isFinite(this.num(e))) sl.duration = clampSlideEnd(sl, this.num(e));
                  })}></sp-number-field>
            </div>`}
        <div class="field">
          <sp-field-label for="notes">${t('notes')}</sp-field-label>
          <sp-textfield id="notes" multiline grows .value=${s.notes} ?readonly=${this.readonly} maxlength="5000"
            @change=${(e: Event) => this.edit('slide-notes', (_d, sl) => (sl.notes = this.val(e).slice(0, 5000)))}>
            <sp-help-text slot="help-text">${t('notes_hint')}</sp-help-text>
          </sp-textfield>
        </div>
      </section>
      <section>
        <h2>${t('project_settings')}</h2>
        <div class="field">
          <sp-field-label for="aspect">${t('format')}</sp-field-label>
          <sp-picker id="aspect" label=${t('format')} .value=${this.doc.settings.aspect} ?disabled=${this.readonly}
            @change=${(e: Event) => this.edit('', (d) => (d.settings.aspect = this.val(e) as Aspect))}>
            <sp-menu-item value="16:9">${t('format_169')}</sp-menu-item>
            <sp-menu-item value="9:16">${t('format_916')}</sp-menu-item>
          </sp-picker>
          <p class="hint">${t('format_change_hint')}</p>
        </div>
        <div class="field">
          <sp-field-label>${t('background')}</sp-field-label>
          ${this.swatches(this.doc.settings.background, (c) => this.edit('', (d) => (d.settings.background = c)), BACKGROUNDS)}
          <p class="hint">${t('background_hint')}</p>
        </div>
      </section>
      <section>
        <p class="hint">${t('no_selection_hint')}</p>
      </section>
    `;
  }

  /** An error under a source box; a TikZ compile error shows TeX's own first lines. */
  private errorText(e: LatexError) {
    if (e.code === 'tikz_error') return html`${t('figure_tikz_error')}<pre class="tex-log">${e.detail}</pre>`;
    return tMaybe(`latex_${e.code}`, 'err_generic', { detail: e.detail });
  }

  private onFigures = () => this.requestUpdate();
  private inkHint = '';

  /** Colour the words selected in the source field (the whole object when none are selected). */
  private inkSelection(obj: SlideObject, color: string | null) {
    const field = this.renderRoot.querySelector('sp-textfield.src');
    const ta = field?.shadowRoot?.querySelector('textarea');
    if (!ta) return;
    if (ta.selectionStart === ta.selectionEnd) {
      if (color) this.editObject(obj, '', (o) => (o.color = color));
      this.inkHint = color ? '' : t('ink_hint');
      this.requestUpdate();
      return;
    }
    const r = colorSelection(ta.value, ta.selectionStart, ta.selectionEnd, color);
    this.inkHint = r ? '' : color ? t('ink_cut') : t('ink_hint');
    this.requestUpdate();
    if (!r) return;
    this.emit('latex-input', { objectId: obj.id, value: r.value, step: true });
    // Keep the coloured words selected, to change their colour again.
    void this.updateComplete.then(() => {
      ta.focus();
      ta.setSelectionRange(r.start, r.end);
    });
  }

  connectedCallback() {
    super.connectedCallback();
    figureEvents.addEventListener('change', this.onFigures);
  }

  disconnectedCallback() {
    figureEvents.removeEventListener('change', this.onFigures);
    super.disconnectedCallback();
  }

  private renderObject(obj: SlideObject) {
    let errors = this.latexErrors[obj.id] ?? [];
    if (obj.type === 'figure' && errors.length === 0) {
      // Allowed but not valid TikZ: show TeX's message from the preview compile.
      const { state, stale } = figurePreview(`${this.slide.id}/${obj.id}`, obj.tikz, obj.color);
      if (state.status === 'error' && !stale) errors = [state.error];
    }
    const roles = this.readonly ? [] : addableRoles(this.slide, obj.id);
    return html`
      <section>
        <h2>${obj.type === 'image' ? t('image_object') : obj.type === 'math' ? t('formula') : obj.type === 'figure' ? t('figure_object') : t('text_object')}</h2>
        ${obj.type === 'image'
          ? this.renderPicture(obj)
          : obj.type === 'figure'
          ? html`<sp-textfield class="ltr mono" multiline grows spellcheck="false" label=${t('figure_object')} .value=${obj.tikz}
              ?readonly=${this.readonly} ?invalid=${errors.length > 0}
              @input=${(e: Event) => this.emit('latex-input', { objectId: obj.id, value: this.val(e) })}>
              ${errors.length
                ? html`<sp-help-text slot="negative-help-text">${this.errorText(errors[0])}</sp-help-text>`
                : html`<sp-help-text slot="help-text">${t('figure_help')}</sp-help-text>`}
            </sp-textfield>`
          : obj.type === 'math'
          ? html`<sp-textfield class="ltr src" multiline grows spellcheck="false" label=${t('formula')} .value=${obj.latex}
              ?readonly=${this.readonly} ?invalid=${errors.length > 0}
              @input=${(e: Event) => this.emit('latex-input', { objectId: obj.id, value: this.val(e) })}>
              ${errors.length
                ? html`<sp-help-text dir="auto" slot="negative-help-text">
                    ${tMaybe(`latex_${errors[0].code}`, 'err_generic', { detail: errors[0].detail })}</sp-help-text>`
                : html`<sp-help-text dir="auto" slot="help-text">${t('formula_help')}</sp-help-text>`}
            </sp-textfield>`
          : html`<sp-textfield class="src" multiline grows spellcheck="true" lang="fr" label=${t('text_object')} .value=${obj.text}
                ?readonly=${this.readonly} ?invalid=${errors.length > 0}
                @input=${(e: Event) => this.emit('latex-input', { objectId: obj.id, value: this.val(e) })}>
                ${errors.length
                  ? html`<sp-help-text slot="negative-help-text">
                      ${tMaybe(`latex_${errors[0].code}`, 'err_generic', { detail: errors[0].detail })}</sp-help-text>`
                  : html`<sp-help-text slot="help-text">${t('text_help')}</sp-help-text>`}
              </sp-textfield>
              <sp-slider label=${t('text_width')} min=${TEXT_WIDTH_MIN} max=${TEXT_WIDTH_MAX} step="0.5" .value=${obj.width}
                ?disabled=${this.readonly} .formatOptions=${{ maximumFractionDigits: 1 }}
                @input=${(e: Event) => this.editObject(obj, 'width', (o) => ((o as typeof obj).width = this.num(e)))}></sp-slider>
              <div class="field">
                <sp-field-label for="align">${t('align')}</sp-field-label>
                <sp-picker id="align" label=${t('align')} .value=${obj.align} ?disabled=${this.readonly}
                  @change=${(e: Event) =>
                    this.editObject(obj, '', (o) => ((o as typeof obj).align = this.val(e) as 'left' | 'center'))}>
                  <sp-menu-item value="center">${t('align_center')}</sp-menu-item>
                  <sp-menu-item value="left">${t('align_left')}</sp-menu-item>
                </sp-picker>
              </div>`}
        ${obj.type === 'figure' || obj.type === 'image' || this.readonly
          ? nothing
          : html`<div class="field">
              <sp-field-label>${t('ink_selection')}</sp-field-label>
              <div class="inks">
                ${SWATCHES.map(
                  (c) => html`<button class="ink" style="background:${c}" title=${c} aria-label=${c}
                    @pointerdown=${(e: Event) => e.preventDefault()} @click=${() => this.inkSelection(obj, c)}></button>`,
                )}
                <button class="ink none" title=${t('ink_remove')} aria-label=${t('ink_remove')}
                  @pointerdown=${(e: Event) => e.preventDefault()} @click=${() => this.inkSelection(obj, null)}>×</button>
              </div>
              <p class="hint">${this.inkHint || t('ink_hint')}</p>
            </div>`}
        ${obj.type === 'image'
          ? nothing
          : html`<div class="field">
          <sp-field-label>${obj.type === 'figure' ? t('figure_color') : t('color')}</sp-field-label>
          ${this.swatches(obj.color, (c) => this.editObject(obj, '', (o) => (o.color = c)))}
          ${obj.type === 'figure' ? html`<p class="hint">${t('figure_color_hint')}</p>` : nothing}
        </div>`}
        <div class="pair">
          <div class="field">
            <sp-field-label for="px">${t('position_x')}</sp-field-label>
            <sp-number-field id="px" min=${-POS_MAX} max=${POS_MAX} step="0.1" .value=${obj.position[0]} ?disabled=${this.readonly}
              .formatOptions=${{ maximumFractionDigits: 1 }}
              @change=${(e: Event) => this.editObject(obj, 'x', (o) => (o.position = [this.num(e), o.position[1]]))}></sp-number-field>
          </div>
          <div class="field">
            <sp-field-label for="py">${t('position_y')}</sp-field-label>
            <sp-number-field id="py" min=${-POS_MAX} max=${POS_MAX} step="0.1" .value=${obj.position[1]} ?disabled=${this.readonly}
              .formatOptions=${{ maximumFractionDigits: 1 }}
              @change=${(e: Event) => this.editObject(obj, 'y', (o) => (o.position = [o.position[0], this.num(e)]))}></sp-number-field>
          </div>
        </div>
        <sp-slider label=${t('scale')} min="0.1" max=${maxScale(obj.type)} step="0.1" .value=${obj.scale} ?disabled=${this.readonly}
          .formatOptions=${{ maximumFractionDigits: 1 }}
          @input=${(e: Event) => this.editObject(obj, 'scale', (o) => (o.scale = this.num(e)))}></sp-slider>
      </section>
      <section>
        <h2>${t('effects_of_object')}</h2>
        <div class="effects">
          ${itemsOf(this.slide, obj.id).map(
            (a) => html`<button class="effect-row" @click=${() => this.emit('select', { kind: 'item', id: a.id })}>
              <span class="dot ${EFFECTS[a.effect]}"></span>
              <span>${t(`effect_${a.effect}` as MessageKey)}</span>
              <span class="time">${formatTime(a.start)}</span>
            </button>`,
          )}
        </div>
        ${roles.length
          ? html`<sp-picker label=${t('add_effect')} .value=${''}
              @change=${(e: Event) => {
                const picker = e.target as HTMLInputElement;
                const effect = picker.value;
                picker.value = '';
                if (effect) this.emit('add-effect', { objectId: obj.id, effect });
              }}>
              ${roles.map(
                (role) => html`<sp-menu-group>
                  <span slot="header">${t(`role_${role}` as MessageKey)}</span>
                  ${effectsOf(role, obj.type).map((name) => html`<sp-menu-item value=${name}>${t(`effect_${name}` as MessageKey)}</sp-menu-item>`)}
                </sp-menu-group>`,
              )}
            </sp-picker>`
          : nothing}
        ${this.readonly
          ? nothing
          : html`<sp-button variant="negative" treatment="outline" size="s"
              @click=${() => this.emit('delete-objects', { ids: [obj.id] })}>${t('delete_object')}</sp-button>`}
      </section>
    `;
  }

  /** A picture's own settings: its file, and its place among the other objects. */
  private renderPicture(obj: ImageObject) {
    const asset = this.assets.find((a) => a.id === obj.asset);
    if (this.readonly) return html`<p class="hint">${obj.name}</p>`;
    return html`<p class="hint">${obj.name}</p>
      <div class="inks">
        <sp-button size="s" variant="secondary" treatment="outline" ?disabled=${!asset?.height} @click=${() => {
          const f = frameSize(this.doc.settings.aspect);
          const ratio = asset!.width / asset!.height;
          const [w, h] = [PICTURE_UNITS * Math.min(1, ratio), PICTURE_UNITS * Math.min(1, 1 / ratio)];
          this.editObject(obj, '', (o) => {
            o.scale = Math.min(maxScale('image'), Math.ceil(Math.max(f.w / w, f.h / h) * 100) / 100);
            o.position = [0, 0];
          });
        }}>${t('image_fill')}</sp-button>
        <sp-button size="s" variant="secondary" treatment="outline" @click=${() => this.emit('arrange', { id: obj.id, to: 'front' })}>${t('to_front')}</sp-button>
        <sp-button size="s" variant="secondary" treatment="outline" @click=${() => this.emit('arrange', { id: obj.id, to: 'back' })}>${t('to_back')}</sp-button>
      </div>`;
  }

  /** Several objects selected: what can be done to all of them at once. */
  private renderObjects(objs: SlideObject[]) {
    const ids = objs.map((o) => o.id);
    const coloured = objs.some((o) => o.type !== 'image');
    const same = objs.every((o) => o.color.toLowerCase() === objs[0].color.toLowerCase());
    return html`
      <section>
        <h2>${t('objects_selected', { n: objs.length })}</h2>
        ${coloured ? html`<div class="field">
          <sp-field-label>${t('color')}</sp-field-label>
          ${this.swatches(same ? objs[0].color : '', (c) =>
            this.edit('', (_doc, slide) => {
              for (const o of slide.objects) if (ids.includes(o.id)) o.color = c;
            }),
          )}
        </div>` : nothing}
        <p class="hint">${t('objects_hint')}</p>
        ${this.readonly
          ? nothing
          : html`<sp-button variant="negative" treatment="outline" size="s"
              @click=${() => this.emit('delete-objects', { ids })}>${t('delete_objects', { n: objs.length })}</sp-button>`}
      </section>
    `;
  }

  private renderItem(item: TimelineItem) {
    const role = EFFECTS[item.effect];
    const type = this.slide.objects.find((o) => o.id === item.target)?.type ?? 'text';
    return html`
      <section>
        <h2>${t('effect')} · ${t(`role_${role}` as MessageKey)}</h2>
        <div class="field">
          <sp-field-label for="ef">${t('effect')}</sp-field-label>
          <sp-picker id="ef" label=${t('effect')} .value=${item.effect} ?disabled=${this.readonly}
            @change=${(e: Event) => this.editItem(item, '', (a) => (a.effect = this.val(e)))}>
            ${effectsOf(role, type).map((name) => html`<sp-menu-item value=${name}>${t(`effect_${name}` as MessageKey)}</sp-menu-item>`)}
          </sp-picker>
        </div>
        <div class="pair">
          <div class="field">
            <sp-field-label for="es">${t('start')}</sp-field-label>
            <sp-number-field id="es" min="0" max="600" step="0.1" .value=${item.start} ?disabled=${this.readonly}
              .formatOptions=${{ maximumFractionDigits: 2 }}
              @change=${(e: Event) => this.emit('item-move', { id: item.id, start: this.num(e), key: `start:${item.id}` })}></sp-number-field>
          </div>
          <div class="field">
            <sp-field-label for="ed">${t('duration')}</sp-field-label>
            <sp-number-field id="ed" min=${MIN_DURATION} max=${MAX_DURATION} step="0.1" .value=${item.duration}
              ?disabled=${this.readonly} .formatOptions=${{ maximumFractionDigits: 2 }}
              @change=${(e: Event) => this.emit('item-resize', { id: item.id, duration: this.num(e), key: `dur:${item.id}` })}></sp-number-field>
          </div>
        </div>
        ${role === 'emphasis' || !easingsFor(item.effect, type).length
          ? nothing
          : html`<div class="field">
              <sp-field-label for="ee">${t('easing')}</sp-field-label>
              <sp-picker id="ee" label=${t('easing')} .value=${item.easing} ?disabled=${this.readonly}
                @change=${(e: Event) => this.editItem(item, '', (a) => (a.easing = this.val(e)))}>
                ${easingsFor(item.effect, type).map((name) => html`<sp-menu-item value=${name}>${t(`easing_${name}` as MessageKey)}</sp-menu-item>`)}
              </sp-picker>
            </div>`}
        ${role === 'transform' ? this.renderInto(item) : nothing}
        ${item.effect === 'GrowFromEdge'
          ? html`<div class="field">
              <sp-field-label for="sh">${t('grow_edge')}</sp-field-label>
              <sp-picker id="sh" label=${t('grow_edge')} .value=${(item.params?.shift ?? 'none') === 'none' ? 'down' : item.params.shift}
                ?disabled=${this.readonly}
                @change=${(e: Event) => this.editItem(item, '', (a) => (a.params = { ...a.params, shift: this.val(e) }))}>
                ${(['down', 'up', 'left', 'right'] as const).map(
                  (s) => html`<sp-menu-item value=${s}>${t(`edge_${s}` as MessageKey)}</sp-menu-item>`,
                )}
              </sp-picker>
            </div>`
          : HAS_SHIFT.has(item.effect)
          ? html`<div class="field">
              <sp-field-label for="sh">${t('shift')}</sp-field-label>
              <sp-picker id="sh" label=${t('shift')} 
                .value=${(item.params?.shift ?? 'none') === 'none' ? (DEFAULT_DIRECTION[item.effect] ?? 'none') : item.params.shift} ?disabled=${this.readonly}
                @change=${(e: Event) => this.editItem(item, '', (a) => (a.params = { ...a.params, shift: this.val(e) }))}>
                ${SHIFTS.filter((s) => s !== 'none' || !DEFAULT_DIRECTION[item.effect]).map((s) => html`<sp-menu-item value=${s}>${t(`shift_${s}` as MessageKey)}</sp-menu-item>`)}
              </sp-picker>
            </div>`
          : nothing}
        ${HAS_COLOR.has(item.effect)
          ? html`<div class="field">
              <sp-field-label>${t('highlight_color')}</sp-field-label>
              ${this.swatches(item.params?.color ?? HIGHLIGHT, (c) =>
                this.editItem(item, '', (a) => (a.params = { ...a.params, color: c })),
              )}
            </div>`
          : nothing}
        ${HAS_SCALE[item.effect]
          ? html`<sp-slider label=${t('size_factor')} min="0.2" max="3" step="0.05"
              .value=${item.params?.scale ?? HAS_SCALE[item.effect]} ?disabled=${this.readonly}
              .formatOptions=${{ maximumFractionDigits: 2 }}
              @input=${(e: Event) => this.editItem(item, 'pscale', (a) => (a.params = { ...a.params, scale: this.num(e) }))}></sp-slider>`
          : nothing}
        ${this.readonly
          ? nothing
          : html`<sp-button variant="negative" treatment="outline" size="s"
              @click=${() => this.emit('delete-item', { id: item.id })}>${t('delete_effect')}</sp-button>`}
      </section>
    `;
  }

  /** A transform's other object: what this one becomes. */
  private renderInto(item: TimelineItem) {
    const choices = transformCandidates(this.slide, item.target, item.start + item.duration, item.id);
    return html`<div class="field">
      <sp-field-label for="into">${t('transform_into')}</sp-field-label>
      <sp-picker id="into" label=${t('transform_into')} .value=${item.params?.into ?? ''} ?disabled=${this.readonly}
        @change=${(e: Event) =>
          this.edit('', (_doc, slide) => {
            const a = slide.timeline.find((x) => x.id === item.id);
            if (a) setTransformInto(slide, a, this.val(e));
          })}>
        ${choices.map((o) => html`<sp-menu-item value=${o.id}>${objectLabel(o)}</sp-menu-item>`)}
      </sp-picker>
      <p class="hint">${t('transform_hint')}</p>
    </div>`;
  }

  private renderClip(clip: AudioClip) {
    const asset = this.assets.find((a) => a.id === clip.asset);
    return html`
      <section>
        <h2>${t('audio_clip')}</h2>
        <p class="hint">${t('audio_file')} : ${asset?.name ?? clip.asset}${asset ? ` (${formatTime(asset.duration)})` : ''}</p>
        ${asset ? html`<audio controls preload="none" src=${asset.url}></audio>` : nothing}
        <div class="pair">
          <div class="field">
            <sp-field-label for="cs">${t('start')}</sp-field-label>
            <sp-number-field id="cs" min="0" max="600" step="0.1" .value=${clip.start} ?disabled=${this.readonly}
              .formatOptions=${{ maximumFractionDigits: 2 }}
              @change=${(e: Event) => this.emit('clip-move', { id: clip.id, start: this.num(e), key: `cstart:${clip.id}` })}></sp-number-field>
          </div>
          <div class="field">
            <sp-field-label for="cd">${t('duration')}</sp-field-label>
            <sp-number-field id="cd" min=${MIN_DURATION} max="600" step="0.1" .value=${clip.duration} ?disabled=${this.readonly}
              .formatOptions=${{ maximumFractionDigits: 2 }}
              @change=${(e: Event) => this.emit('clip-resize', { id: clip.id, duration: this.num(e), key: `cdur:${clip.id}` })}></sp-number-field>
          </div>
        </div>
        <div class="field">
          <sp-field-label for="ct">${t('audio_trim')}</sp-field-label>
          <sp-number-field id="ct" min="0" max="3600" step="0.1" .value=${clip.trim} ?disabled=${this.readonly}
            .formatOptions=${{ maximumFractionDigits: 2 }}
            @change=${(e: Event) => this.emit('clip-trim', { id: clip.id, trim: this.num(e), key: `ctrim:${clip.id}` })}></sp-number-field>
        </div>
        <sp-slider label=${t('volume')} min="0" max="2" step="0.05" .value=${clip.volume} ?disabled=${this.readonly}
          .formatOptions=${{ style: 'percent', maximumFractionDigits: 0 }}
          @input=${(e: Event) => this.editClip(clip, 'volume', (c) => (c.volume = this.num(e)))}></sp-slider>
        ${this.readonly
          ? nothing
          : html`<sp-button variant="negative" treatment="outline" size="s"
              @click=${() => this.emit('delete-clip', { id: clip.id })}>${t('delete_clip')}</sp-button>`}
      </section>
    `;
  }

  render() {
    if (!this.slide || !this.doc) return nothing;
    const sel = this.selection;
    if (sel?.kind === 'object') {
      const obj = this.slide.objects.find((o) => o.id === sel.id);
      if (obj) return this.renderObject(obj);
    }
    if (sel?.kind === 'objects') {
      const objs = this.slide.objects.filter((o) => sel.ids.includes(o.id));
      if (objs.length > 1) return this.renderObjects(objs);
      if (objs.length) return this.renderObject(objs[0]);
    }
    if (sel?.kind === 'item') {
      const item = this.slide.timeline.find((a) => a.id === sel.id);
      if (item) return this.renderItem(item);
    }
    if (sel?.kind === 'clip') {
      const clip = this.slide.audio.find((c) => c.id === sel.id);
      if (clip) return this.renderClip(clip);
    }
    return this.renderSlide();
  }
}

customElements.define('editor-inspector', EditorInspector);
