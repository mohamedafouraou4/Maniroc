import katex from 'katex';
import katexCss from 'katex/dist/katex.min.css?inline';
// Fonts must be registered at document level (@font-face is ignored inside shadow roots).
import 'katex/dist/katex.min.css';
import { css, html, LitElement, nothing, unsafeCSS } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import type { Aspect, Slide, SlideObject } from '../api';
import { t } from '../i18n';
import { frameSize, POS_MAX, stateAt, TEXT_WIDTH_MAX, TEXT_WIDTH_MIN, type Helper, type ObjState } from './model';
import { textToHtml } from './textpreview';

const SCALE_MIN = 0.1;
const SCALE_MAX = 5;

type Handle = 'nw' | 'ne' | 'sw' | 'se' | 'e' | 'w';
interface Box {
  l: number;
  t: number;
  w: number;
  h: number;
}

// Font sizes in Manim units, measured against renders at the default font_size 48:
// KaTeX display math (which it draws at 1.21em) and 10 pt LaTeX text (1 pt = 0.04981 units).
const EM_MATH = 0.384;
const EM_TEXT = 0.498;

/**
 * The canvas: draws a slide at a given time with KaTeX and CSS (instant preview),
 * or shows the real Manim video on top when `video` is set. Objects can be
 * selected, dragged, resized with handles, and edited in place (double-click);
 * a double-click on an empty spot adds a text there. Always left-to-right, like
 * the Manim frame.
 *
 * Events: select-object (id), move-object {id,x,y}, resize-object {id,scale?,width?},
 * object-menu {id,clientX,clientY}, stage-menu {x,y,clientX,clientY}, add-text-at {x,y},
 * latex-input {objectId,value}, edit-done {id,empty}.
 */
export class EditorStage extends LitElement {
  static properties = {
    slide: { attribute: false },
    aspect: { type: String },
    background: { type: String },
    time: { type: Number },
    selected: { type: String },
    readonly: { type: Boolean },
    video: { type: String },
    videoTime: { type: Number },
    playing: { type: Boolean },
    invalid: { attribute: false },
  };
  declare slide: Slide;
  declare aspect: Aspect;
  declare background: string;
  declare time: number;
  declare selected: string;
  declare readonly: boolean;
  declare video: string;
  declare videoTime: number;
  declare playing: boolean;
  /** Ids of objects whose LaTeX the server rejected (shown on the in-place editor). */
  declare invalid: string[];

  private resize?: ResizeObserver;
  /** Object being edited in place, on which slide, and the text typed so far. */
  private editing: { slideId: string; id: string; value: string } | null = null;
  private selectAllOnEdit = false;
  private box: Box | null = null;
  private resizeDrag: {
    id: string;
    handle: Handle;
    cx: number;
    cy: number;
    px: number;
    d0: number;
    scale0: number;
    width0: number;
  } | null = null;
  private resizePreview: { id: string; scale?: number; width?: number } | null = null;
  private frameHeight = 360;
  private drag: { id: string; x0: number; y0: number; px: number; py: number; moved: boolean } | null = null;
  private dragPos: { id: string; x: number; y: number } | null = null;

  static styles = [
    unsafeCSS(katexCss),
    css`
      :host {
        display: grid;
        place-items: center;
        background: var(--spectrum-background-pasteboard-color, #111);
        overflow: hidden;
        min-height: 0;
        container-type: size;
      }
      .frame {
        position: relative;
        aspect-ratio: 16 / 9;
        width: min(100cqw - 32px, (100cqh - 32px) * 16 / 9);
        overflow: hidden;
      }
      .frame.vertical {
        aspect-ratio: 9 / 16;
        width: min(100cqw - 32px, (100cqh - 32px) * 9 / 16);
      }
      .frame {
        direction: ltr;
        box-shadow: 0 0 0 1px var(--spectrum-gray-300);
        user-select: none;
        touch-action: none;
      }
      .obj {
        position: absolute;
        white-space: nowrap;
        cursor: default;
        line-height: 1.2;
        outline-offset: 6px;
        border-radius: 2px;
      }
      :host(:not([readonly])) .obj {
        cursor: grab;
      }
      .obj.selected {
        outline: 2px dashed var(--spectrum-accent-visual-color, #4b75ff);
      }
      /* Not on screen at this time (shown faintly while paused). */
      .obj.ghost {
        outline: 1px dotted var(--spectrum-gray-500, #777);
      }
      .obj.ghost.selected {
        outline: 2px dotted var(--spectrum-accent-visual-color, #4b75ff);
      }
      .sel {
        position: absolute;
        pointer-events: none;
      }
      .handle {
        position: absolute;
        width: 10px;
        height: 10px;
        margin: -5px 0 0 -5px;
        background: #fff;
        border: 2px solid var(--spectrum-accent-visual-color, #4b75ff);
        border-radius: 2px;
        box-sizing: border-box;
        pointer-events: auto;
        touch-action: none;
      }
      .handle.nw,
      .handle.se {
        cursor: nwse-resize;
      }
      .handle.ne,
      .handle.sw {
        cursor: nesw-resize;
      }
      .handle.e,
      .handle.w {
        cursor: ew-resize;
        height: 18px;
        margin-top: -9px;
        width: 8px;
        margin-left: -4px;
        border-radius: 4px;
      }
      .inline-edit {
        position: absolute;
        z-index: 2;
        display: flex;
        flex-direction: column;
        gap: 4px;
        user-select: text;
      }
      .inline-edit textarea {
        box-sizing: border-box;
        width: 100%;
        min-height: 3.2em;
        max-height: 12em;
        resize: vertical;
        padding: 6px 8px;
        font: 13px/1.4 ui-monospace, 'IBM Plex Mono', monospace;
        color: var(--spectrum-gray-900, #eee);
        background: var(--spectrum-gray-75, #1d1d1d);
        border: 2px solid var(--spectrum-accent-visual-color, #4b75ff);
        border-radius: 6px;
        outline: none;
        box-shadow: 0 4px 16px rgb(0 0 0 / 0.5);
      }
      .inline-edit.invalid textarea {
        border-color: var(--spectrum-negative-visual-color, #ff5c4d);
      }
      .inline-edit .hint {
        font: 11px/1.3 system-ui, sans-serif;
        color: var(--spectrum-gray-700, #bbb);
        text-shadow: 0 1px 2px #000;
      }
      .inline-edit.invalid .hint {
        color: var(--spectrum-negative-content-color-default, #ff8a80);
      }
      .obj .katex-display {
        margin: 0;
      }
      .obj.text {
        white-space: normal;
        font-family: KaTeX_Main, 'Latin Modern Roman', 'Times New Roman', serif;
        line-height: 1.2;
        overflow-wrap: break-word;
      }
      .obj.text p {
        margin: 0;
      }
      .obj.text p + p {
        margin-top: 0.4em; /* \parskip 4pt */
      }
      .obj.text .katex {
        font-size: 1em; /* inline math is the size of the text, as in LaTeX */
      }
      .katex-error {
        color: #ff8a80;
        font-family: monospace;
        font-size: 0.5em;
      }
      svg.helpers {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        overflow: visible;
      }
      video {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        background: #000;
      }
    `,
  ];

  constructor() {
    super();
    this.aspect = '16:9';
    this.background = '#1e1e1e';
    this.time = 0;
    this.selected = '';
    this.readonly = false;
    this.video = '';
    this.videoTime = 0;
    this.playing = false;
    this.invalid = [];
  }

  firstUpdated() {
    const frame = this.renderRoot.querySelector('.frame') as HTMLElement;
    this.resize = new ResizeObserver(() => {
      this.frameHeight = frame.clientHeight || 360;
      this.requestUpdate();
    });
    this.resize.observe(frame);
  }

  disconnectedCallback() {
    this.resize?.disconnect();
    super.disconnectedCallback();
  }

  private position(obj: SlideObject): [number, number] {
    return this.dragPos?.id === obj.id ? [this.dragPos.x, this.dragPos.y] : obj.position;
  }

  private get editable(): boolean {
    return !this.readonly && !this.video;
  }

  private get unit(): number {
    return this.frameHeight / frameSize(this.aspect).h; // px per Manim unit
  }

  /** A window point as Manim coordinates, kept where the server accepts positions. */
  private toManim(clientX: number, clientY: number): { x: number; y: number } {
    const frameEl = this.renderRoot.querySelector('.frame') as HTMLElement;
    const r = frameEl.getBoundingClientRect();
    const f = frameSize(this.aspect);
    const xMax = Math.min(POS_MAX, f.w / 2 + 1);
    const yMax = Math.min(POS_MAX, f.h / 2 + 1);
    const x = ((clientX - r.left) / r.width - 0.5) * f.w;
    const y = (0.5 - (clientY - r.top) / r.height) * f.h;
    return {
      x: Math.round(Math.min(xMax, Math.max(-xMax, x)) * 10) / 10,
      y: Math.round(Math.min(yMax, Math.max(-yMax, y)) * 10) / 10,
    };
  }

  // ---- in-place editing ---------------------------------------------------------

  /** Open the in-place editor on an object; `selectAll` for a new object, so typing replaces the sample. */
  startEditing(id: string, selectAll = false) {
    const obj = this.slide?.objects.find((o) => o.id === id);
    if (!obj || !this.editable) return;
    this.editing = { slideId: this.slide.id, id, value: obj.type === 'math' ? obj.latex : obj.text };
    this.selectAllOnEdit = selectAll;
    this.dispatchEvent(new CustomEvent('select-object', { detail: id }));
    this.requestUpdate();
  }

  private finishEditing() {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    this.requestUpdate();
    this.dispatchEvent(new CustomEvent('edit-done', { detail: { id: ed.id, empty: !ed.value.trim() } }));
  }

  private onEditInput(e: Event) {
    if (!this.editing) return;
    const value = (e.target as HTMLTextAreaElement).value;
    this.editing.value = value;
    // An empty object is not valid: keep the last text until something is typed (or delete it on close).
    if (value.trim()) {
      this.dispatchEvent(new CustomEvent('latex-input', { detail: { objectId: this.editing.id, value } }));
    }
  }

  private onEditKey(e: KeyboardEvent) {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      e.stopPropagation();
      this.finishEditing();
    }
  }

  willUpdate() {
    // Leave the editor when its object or slide is gone (undo, another slide).
    const ed = this.editing;
    if (ed && (!this.editable || this.slide?.id !== ed.slideId || !this.slide.objects.some((o) => o.id === ed.id))) {
      this.editing = null;
    }
  }

  // ---- pointer ------------------------------------------------------------------

  private onDblClick(e: MouseEvent, obj: SlideObject | null) {
    if (!this.editable) return;
    e.stopPropagation();
    if (obj) this.startEditing(obj.id);
    else this.dispatchEvent(new CustomEvent('add-text-at', { detail: this.toManim(e.clientX, e.clientY) }));
  }

  private onContextMenu(e: MouseEvent, obj: SlideObject | null) {
    if (this.video && !obj) return; // the video keeps its own menu
    e.preventDefault();
    e.stopPropagation();
    if (this.editing) this.finishEditing();
    if (obj) {
      this.dispatchEvent(new CustomEvent('select-object', { detail: obj.id }));
      this.dispatchEvent(new CustomEvent('object-menu', { detail: { id: obj.id, clientX: e.clientX, clientY: e.clientY } }));
    } else {
      this.dispatchEvent(new CustomEvent('select-object', { detail: '' }));
      this.dispatchEvent(new CustomEvent('stage-menu', {
        detail: { ...this.toManim(e.clientX, e.clientY), clientX: e.clientX, clientY: e.clientY },
      }));
    }
  }

  private onHandleDown(e: PointerEvent, handle: Handle) {
    const obj = this.slide.objects.find((o) => o.id === this.selected);
    const frameEl = this.renderRoot.querySelector('.frame') as HTMLElement;
    if (!obj || !this.box || e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const fr = frameEl.getBoundingClientRect();
    const cx = fr.left + this.box.l + this.box.w / 2;
    const cy = fr.top + this.box.t + this.box.h / 2;
    this.resizeDrag = {
      id: obj.id,
      handle,
      cx,
      cy,
      px: e.clientX,
      d0: Math.max(4, Math.hypot(e.clientX - cx, e.clientY - cy)),
      scale0: obj.scale,
      width0: obj.type === 'text' ? obj.width : 0,
    };
  }

  private onResizeMove(e: PointerEvent) {
    const r = this.resizeDrag!;
    if (r.handle === 'e' || r.handle === 'w') {
      // Text wraps at `width` units around its centre: each side moves half the change.
      const dx = (e.clientX - r.px) * (r.handle === 'e' ? 2 : -2);
      const width = Math.round(Math.min(TEXT_WIDTH_MAX, Math.max(TEXT_WIDTH_MIN, r.width0 + dx / this.unit)) * 10) / 10;
      this.resizePreview = { id: r.id, width };
    } else {
      const d = Math.hypot(e.clientX - r.cx, e.clientY - r.cy);
      const scale = Math.round(Math.min(SCALE_MAX, Math.max(SCALE_MIN, (r.scale0 * d) / r.d0)) * 100) / 100;
      this.resizePreview = { id: r.id, scale };
    }
    this.requestUpdate();
  }

  private onPointerDown(e: PointerEvent, obj: SlideObject) {
    e.stopPropagation();
    if (this.editing && this.editing.id !== obj.id) this.finishEditing();
    this.dispatchEvent(new CustomEvent('select-object', { detail: obj.id }));
    if (this.readonly || this.video || e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.drag = { id: obj.id, x0: obj.position[0], y0: obj.position[1], px: e.clientX, py: e.clientY, moved: false };
  }

  private onPointerMove(e: PointerEvent) {
    if (this.resizeDrag) {
      this.onResizeMove(e);
      return;
    }
    if (!this.drag) return;
    const frame = frameSize(this.aspect);
    const unit = this.frameHeight / frame.h; // px per Manim unit
    const dx = (e.clientX - this.drag.px) / unit;
    const dy = -(e.clientY - this.drag.py) / unit;
    if (!this.drag.moved && Math.hypot(dx, dy) * unit < 3) return;
    this.drag.moved = true;
    // Keep the centre near the frame (at most a unit outside it), within what the server accepts.
    const xMax = Math.min(POS_MAX, frame.w / 2 + 1);
    const yMax = Math.min(POS_MAX, frame.h / 2 + 1);
    const x = Math.round(Math.min(xMax, Math.max(-xMax, this.drag.x0 + dx)) * 10) / 10;
    const y = Math.round(Math.min(yMax, Math.max(-yMax, this.drag.y0 + dy)) * 10) / 10;
    this.dragPos = { id: this.drag.id, x, y };
    this.requestUpdate();
  }

  private onPointerUp() {
    if (this.resizeDrag) {
      if (this.resizePreview) this.dispatchEvent(new CustomEvent('resize-object', { detail: { ...this.resizePreview } }));
      this.resizeDrag = null;
      this.resizePreview = null;
      this.requestUpdate();
      return;
    }
    if (this.drag?.moved && this.dragPos) {
      this.dispatchEvent(new CustomEvent('move-object', { detail: { ...this.dragPos } }));
    }
    this.drag = null;
    this.dragPos = null;
    this.requestUpdate();
  }

  updated() {
    // KaTeX for math objects; re-render only when the LaTeX changed.
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>('.obj[data-latex]')) {
      const latex = el.dataset.latex!;
      if (el.dataset.rendered === latex) continue;
      katex.render(latex || '\\;', el, {
        displayMode: true, throwOnError: false, trust: false, strict: 'ignore', maxSize: 20, maxExpand: 200,
      });
      el.dataset.rendered = latex;
    }
    this.drawHelpers();
    this.measureSelection();
    const ta = this.renderRoot.querySelector<HTMLTextAreaElement>('.inline-edit textarea');
    if (ta && this.renderRoot instanceof ShadowRoot && this.renderRoot.activeElement !== ta && ta.dataset.focused !== '1') {
      ta.dataset.focused = '1';
      ta.focus();
      if (this.selectAllOnEdit) ta.select();
      else ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    const video = this.renderRoot.querySelector('video');
    if (video) {
      if (this.playing && video.paused) {
        video.currentTime = this.videoTime;
        void video.play().catch(() => undefined);
      }
      if (!this.playing) {
        if (!video.paused) video.pause();
        if (Math.abs(video.currentTime - this.videoTime) > 0.04) video.currentTime = this.videoTime;
      }
    }
  }

  /** Where the selected object is drawn (frame pixels), for the handles and the in-place editor. */
  private measureSelection() {
    const frameEl = this.renderRoot.querySelector('.frame') as HTMLElement | null;
    const id = this.editing?.id || this.selected;
    const el = id ? this.renderRoot.querySelector<HTMLElement>(`.obj[data-id="${CSS.escape(id)}"]`) : null;
    let box: Box | null = null;
    if (frameEl && el) {
      const fb = frameEl.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      box = { l: b.left - fb.left, t: b.top - fb.top, w: b.width, h: b.height };
    }
    const same =
      (!box && !this.box) ||
      (box && this.box && Math.abs(box.l - this.box.l) < 0.5 && Math.abs(box.t - this.box.t) < 0.5 &&
        Math.abs(box.w - this.box.w) < 0.5 && Math.abs(box.h - this.box.h) < 0.5);
    if (!same) {
      this.box = box;
      this.requestUpdate();
    }
  }

  /** Circumscribe / Flash / FocusOn approximations, drawn around the target's box. */
  private drawHelpers() {
    const svg = this.renderRoot.querySelector('svg.helpers') as SVGSVGElement | null;
    const frame = this.renderRoot.querySelector('.frame') as HTMLElement | null;
    if (!svg || !frame || !this.slide) return;
    const fb = frame.getBoundingClientRect();
    let out = '';
    for (const obj of this.slide.objects) {
      const h = stateAt(this.slide, obj, this.time).helper;
      if (!h) continue;
      const el = this.renderRoot.querySelector<HTMLElement>(`.obj[data-id="${CSS.escape(obj.id)}"]`);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      out += helperSvg(h, b.left - fb.left, b.top - fb.top, b.width, b.height, fb.height);
    }
    svg.innerHTML = out;
  }

  /**
   * While paused, objects that are not on screen at this time (before their entrance,
   * after their exit) stay faintly visible, so they can be seen, clicked and edited.
   * Playback shows the real timing.
   */
  private ghost(obj: SlideObject, st: ObjState): ObjState | null {
    if (this.playing || this.video) return null;
    if (st.visible && st.opacity >= 0.35 && st.reveal >= 1 && st.scale >= 0.5) return null;
    const active = obj.id === this.selected || obj.id === this.editing?.id;
    return { ...st, visible: true, opacity: active ? 0.45 : 0.25, reveal: 1, scale: 1, dx: 0, dy: 0, rotate: 0 };
  }

  private renderObject(obj: SlideObject) {
    let st = stateAt(this.slide, obj, this.time);
    const ghost = this.ghost(obj, st);
    if (ghost) st = ghost;
    const [x, y] = this.position(obj);
    const frame = frameSize(this.aspect);
    const unit = this.frameHeight / frame.h;
    const left = 50 + ((x + st.dx) / frame.w) * 100;
    const top = 50 - ((y + st.dy) / frame.h) * 100;
    const preview = this.resizePreview?.id === obj.id ? this.resizePreview : null;
    const scale = preview?.scale ?? obj.scale;
    const width = preview?.width ?? (obj.type === 'text' ? obj.width : 0);
    const size = unit * (obj.type === 'math' ? EM_MATH : EM_TEXT) * scale;
    const color = st.tint ? `color-mix(in srgb, ${obj.color}, ${st.tint} ${Math.round(st.tintAmount * 100)}%)` : obj.color;
    const style = [
      `left:${left}%`,
      `top:${top}%`,
      `font-size:${size}px`,
      `color:${color}`,
      `opacity:${st.visible ? st.opacity : 0}`,
      `transform:translate(-50%,-50%) scale(${st.scale}) rotate(${st.rotate}deg)`,
      // Write/Create reveal from the left; no clipping otherwise (scale effects may overflow the box).
      st.reveal < 1 ? `clip-path:inset(0 ${Math.round((1 - st.reveal) * 1000) / 10}% 0 0)` : 'clip-path:none',
      `visibility:${st.visible ? 'visible' : 'hidden'}`,
      // The render wraps text in a minipage `width` units wide, whatever the scale.
      obj.type === 'text' ? `width:${width * unit}px;text-align:${obj.align}` : '',
    ].join(';');
    const cls = `obj ${obj.type} ${obj.id === this.selected ? 'selected' : ''} ${ghost ? 'ghost' : ''}`;
    const down = (e: PointerEvent) => this.onPointerDown(e, obj);
    const dbl = (e: MouseEvent) => this.onDblClick(e, obj);
    const menu = (e: MouseEvent) => this.onContextMenu(e, obj);
    return obj.type === 'math'
      ? html`<div class=${cls} data-id=${obj.id} data-latex=${obj.latex} style=${style}
          @pointerdown=${down} @dblclick=${dbl} @contextmenu=${menu}></div>`
      : html`<div class=${cls} data-id=${obj.id} style=${style}
          @pointerdown=${down} @dblclick=${dbl} @contextmenu=${menu}>${unsafeHTML(textToHtml(obj.text))}</div>`;
  }

  /** Resize handles around the selected object: corners scale it, the sides of a text set its width. */
  private renderHandles() {
    const obj = this.slide.objects.find((o) => o.id === this.selected);
    const b = this.box;
    if (!obj || !b || !this.editable || this.playing || this.editing || this.drag?.moved) return nothing;
    const handles: [Handle, number, number][] = [
      ['nw', 0, 0],
      ['ne', 1, 0],
      ['sw', 0, 1],
      ['se', 1, 1],
    ];
    if (obj.type === 'text') handles.push(['w', 0, 0.5], ['e', 1, 0.5]);
    // The dashed outline sits 6 px outside the box; the handles go on it.
    return html`<div class="sel" style="left:${b.l - 6}px;top:${b.t - 6}px;width:${b.w + 12}px;height:${b.h + 12}px">
      ${handles.map(
        ([h, fx, fy]) => html`<div
          class="handle ${h}"
          style="left:${fx * 100}%;top:${fy * 100}%"
          title=${h === 'e' || h === 'w' ? t('stage_resize_width') : t('stage_resize')}
          @pointerdown=${(e: PointerEvent) => this.onHandleDown(e, h)}
        ></div>`,
      )}
    </div>`;
  }

  /** The source of the edited object, in a box under it (above it near the bottom of the frame). */
  private renderEditor() {
    const ed = this.editing;
    const b = this.box;
    if (!ed || !b) return nothing;
    const obj = this.slide.objects.find((o) => o.id === ed.id);
    if (!obj) return nothing;
    const frameW = (this.renderRoot.querySelector('.frame') as HTMLElement | null)?.clientWidth ?? 640;
    const w = Math.min(frameW - 16, Math.max(280, b.w));
    const left = Math.max(8, Math.min(frameW - w - 8, b.l + b.w / 2 - w / 2));
    const below = b.t + b.h + 14;
    const fits = below + 120 < this.frameHeight;
    const pos = fits ? `top:${below}px` : `bottom:${Math.max(8, this.frameHeight - b.t + 14)}px`;
    const invalid = this.invalid.includes(ed.id);
    return html`<div
      class="inline-edit ${invalid ? 'invalid' : ''}"
      style="left:${left}px;width:${w}px;${pos}"
      @pointerdown=${(e: Event) => e.stopPropagation()}
      @dblclick=${(e: Event) => e.stopPropagation()}
      @contextmenu=${(e: Event) => e.stopPropagation()}
    >
      <textarea
        spellcheck="false"
        aria-label=${obj.type === 'math' ? t('formula') : t('text_object')}
        rows=${Math.min(8, Math.max(2, ed.value.split('\n').length))}
        .value=${ed.value}
        @input=${this.onEditInput}
        @keydown=${this.onEditKey}
        @blur=${() => this.finishEditing()}
      ></textarea>
      <span class="hint">${invalid ? t('stage_edit_invalid') : obj.type === 'math' ? t('stage_edit_hint_math') : t('stage_edit_hint_text')}</span>
    </div>`;
  }

  render() {
    if (!this.slide) return nothing;
    return html`
      <div
        class="frame ${this.aspect === '9:16' ? 'vertical' : ''}"
        style="background:${this.background}"
        @pointermove=${this.onPointerMove}
        @pointerup=${this.onPointerUp}
        @pointercancel=${this.onPointerUp}
        @pointerdown=${(e: PointerEvent) => {
          if (e.button !== 0) return;
          if (this.editing) this.finishEditing();
          this.dispatchEvent(new CustomEvent('select-object', { detail: '' }));
        }}
        @dblclick=${(e: MouseEvent) => this.onDblClick(e, null)}
        @contextmenu=${(e: MouseEvent) => this.onContextMenu(e, null)}
      >
        ${this.slide.objects.map((o) => this.renderObject(o))}
        <svg class="helpers" aria-hidden="true"></svg>
        ${this.video ? html`<video src=${this.video} muted playsinline preload="auto"></video>` : nothing}
        ${this.video ? nothing : this.renderHandles()} ${this.video ? nothing : this.renderEditor()}
      </div>
    `;
  }
}

function helperSvg(h: Helper, x: number, y: number, w: number, hgt: number, frameH: number): string {
  const pad = frameH * 0.02;
  const stroke = Math.max(1.5, frameH * 0.006);
  if (h.kind === 'circumscribe') {
    // A short dash travelling once round the box (Manim's ShowPassingFlash).
    const per = 2 * (w + hgt + 4 * pad);
    const len = per * 0.3;
    const offset = -h.progress * (per + len) + len;
    return `<rect x="${x - pad}" y="${y - pad}" width="${w + 2 * pad}" height="${hgt + 2 * pad}" fill="none"
      stroke="${h.color}" stroke-width="${stroke}" stroke-dasharray="${len} ${per}" stroke-dashoffset="${offset}"/>`;
  }
  const cx = x + w / 2;
  const cy = y + hgt / 2;
  if (h.kind === 'flash') {
    const r0 = Math.max(w, hgt) * 0.3;
    const r1 = r0 + frameH * 0.12;
    const a = Math.min(1, h.progress * 2);
    const b = Math.max(0, h.progress * 2 - 1);
    let lines = '';
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * 2 * Math.PI;
      const ra = r0 + (r1 - r0) * b;
      const rb = r0 + (r1 - r0) * a;
      lines += `<line x1="${cx + Math.cos(ang) * ra}" y1="${cy + Math.sin(ang) * ra}" x2="${cx + Math.cos(ang) * rb}"
        y2="${cy + Math.sin(ang) * rb}" stroke="${h.color}" stroke-width="${stroke}" stroke-linecap="round"/>`;
    }
    return lines;
  }
  // focus: a large translucent disc shrinking onto the object
  const r = (1 - h.progress) * frameH * 1.2 + Math.max(w, hgt) * 0.1;
  const op = 0.2 * Math.sin(Math.PI * h.progress) + 0.05;
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${h.color}" fill-opacity="${op}"/>`;
}

customElements.define('editor-stage', EditorStage);
