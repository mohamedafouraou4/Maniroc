import katex from 'katex';
import katexCss from 'katex/dist/katex.min.css?inline';
// Fonts must be registered at document level (@font-face is ignored inside shadow roots).
import 'katex/dist/katex.min.css';
import { css, html, LitElement, nothing, unsafeCSS } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { objectSource, type Aspect, type Asset, type FigureObject, type ImageObject, type Slide, type SlideObject } from '../api';
import { t, tMaybe } from '../i18n';
import { colorSelection, forKatex } from './colors';
import { figureEvents, figurePreview } from './figures';
import { centreLimits, frameSize, maxScale, shiftRange, stateAt, SWATCHES, TEXT_WIDTH_MAX, TEXT_WIDTH_MIN, type Helper, type ObjState } from './model';
import { PICTURE_UNITS } from './pictures';
import { textToHtml } from './textpreview';

const SCALE_MIN = 0.1;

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
/** One TeX point in Manim units, as the render sizes figures (runtime.UNITS_PER_PT). */
const UNITS_PER_PT = 0.04981;
/** While dragging, an object's centre snaps to an alignment line this close (pixels). */
const SNAP_PX = 6;

/**
 * The canvas: draws a slide at a given time with KaTeX and CSS (instant preview),
 * or shows the real Manim video on top when `video` is set. Objects can be
 * selected, dragged, resized with handles, and edited in place (double-click);
 * a double-click on an empty spot adds a text there. Ctrl+click adds an object to the
 * selection or takes it out; dragging one of several selected objects moves them all.
 * Always left-to-right, like the Manim frame.
 *
 * Events: select-object (id), toggle-object {id}, move-objects [{id,x,y}], resize-object {id,scale?,width?},
 * object-menu {id,clientX,clientY}, stage-menu {x,y,clientX,clientY}, add-text-at {x,y},
 * latex-input {objectId,value,step?} (step: not to be merged with typing), edit-done {id,empty}.
 */
export class EditorStage extends LitElement {
  static properties = {
    slide: { attribute: false },
    aspect: { type: String },
    background: { type: String },
    time: { type: Number },
    selected: { attribute: false },
    readonly: { type: Boolean },
    video: { type: String },
    videoTime: { type: Number },
    playing: { type: Boolean },
    invalid: { attribute: false },
    assets: { attribute: false },
  };
  declare slide: Slide;
  declare aspect: Aspect;
  declare background: string;
  declare time: number;
  /** Ids of the selected objects. */
  declare selected: string[];
  declare readonly: boolean;
  declare video: string;
  declare videoTime: number;
  declare playing: boolean;
  /** Ids of objects whose LaTeX the server rejected (shown on the in-place editor). */
  declare invalid: string[];
  /** Files of the project, where pictures find theirs. */
  declare assets: Asset[];

  private resize?: ResizeObserver;
  /** Object being edited in place, on which slide, and the text typed so far. */
  private editing: { slideId: string; id: string; value: string } | null = null;
  private selectAllOnEdit = false;
  private box: Box | null = null;
  private resizeDrag: {
    pointer: number; // the finger or mouse that started it: the others are ignored
    slide: string;
    id: string;
    handle: Handle;
    cx: number;
    cy: number;
    px: number;
    d0: number;
    scale0: number;
    scaleMax: number;
    width0: number;
  } | null = null;
  private resizePreview: { id: string; scale?: number; width?: number } | null = null;
  private frameHeight = 360;
  /** The object held, and every object that moves with it (itself included) with where each one started. */
  private drag: { pointer: number; slide: string; id: string; from: Map<string, [number, number]>; px: number; py: number; moved: boolean } | null = null;
  /** A short message under the inline editor's colours (selection that cannot be coloured...). */
  private inkHint = '';
  /** Alignment lines shown while dragging (Manim units): where the object snapped. */
  private guides: { x: number[]; y: number[] } = { x: [], y: [] };
  private dragPos: Map<string, [number, number]> | null = null;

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
      .inks {
        display: flex;
        align-items: center;
        gap: 5px;
        font: 11px/1 system-ui, sans-serif;
        color: var(--spectrum-gray-700, #bbb);
        text-shadow: 0 1px 2px #000;
      }
      .ink {
        width: 18px;
        height: 18px;
        padding: 0;
        border-radius: 50%;
        border: 1px solid rgba(255, 255, 255, 0.35);
        cursor: pointer;
      }
      .ink:hover,
      .ink:focus-visible {
        outline: 2px solid var(--spectrum-accent-visual-color, #4b75ff);
        outline-offset: 1px;
      }
      .ink.none {
        background: var(--spectrum-gray-200, #333);
        color: var(--spectrum-gray-800, #ddd);
        font: 13px/1 system-ui, sans-serif;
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
      .obj.figure {
        white-space: normal;
        line-height: 0;
      }
      .obj.figure img,
      .obj.image img {
        display: block;
        pointer-events: none;
        -webkit-user-drag: none;
      }
      .obj.figure.stale img {
        opacity: 0.6;
      }
      .figure-box {
        display: grid;
        place-items: center;
        box-sizing: border-box;
        border: 1px dashed var(--spectrum-gray-500, #777);
        border-radius: 4px;
        font: 12px/1.3 system-ui, sans-serif;
        color: var(--spectrum-gray-700, #bbb);
        padding: 8px;
        text-align: center;
        white-space: normal;
      }
      .figure-box.error {
        border-color: var(--spectrum-negative-visual-color, #ff5c4d);
        color: var(--spectrum-negative-content-color-default, #ff8a80);
      }
      .katex-error {
        color: #ff8a80;
        font-family: monospace;
        font-size: 0.5em;
      }
      .guide {
        position: absolute;
        z-index: 1;
        pointer-events: none;
        background: #ff4fd8;
        opacity: 0.75;
      }
      .guide.v {
        top: 0;
        bottom: 0;
        width: 1px;
        transform: translateX(-0.5px);
      }
      .guide.h {
        left: 0;
        right: 0;
        height: 1px;
        transform: translateY(-0.5px);
      }
      .guide.center {
        opacity: 1;
        box-shadow: 0 0 0 0.5px #ff4fd8;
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
    this.selected = [];
    this.readonly = false;
    this.video = '';
    this.videoTime = 0;
    this.playing = false;
    this.invalid = [];
    this.assets = [];
  }

  private onFigures = () => this.requestUpdate();

  connectedCallback() {
    super.connectedCallback();
    figureEvents.addEventListener('change', this.onFigures);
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
    figureEvents.removeEventListener('change', this.onFigures);
    this.resize?.disconnect();
    super.disconnectedCallback();
  }

  private position(obj: SlideObject): [number, number] {
    return this.dragPos?.get(obj.id) ?? obj.position;
  }

  private get editable(): boolean {
    return !this.readonly && !this.video;
  }

  private get unit(): number {
    return this.frameHeight / frameSize(this.aspect).h; // px per Manim unit
  }

  /** A window point as Manim coordinates, kept where the server accepts positions. */
  toManim(clientX: number, clientY: number): { x: number; y: number } {
    const frameEl = this.renderRoot.querySelector('.frame') as HTMLElement;
    const r = frameEl.getBoundingClientRect();
    const f = frameSize(this.aspect);
    const { x: xMax, y: yMax } = centreLimits(this.aspect);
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
    if (!obj || !this.editable || obj.type === 'image') return;
    this.editing = { slideId: this.slide.id, id, value: objectSource(obj) };
    this.inkHint = '';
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
    this.inkHint = '';
    // An empty object is not valid: keep the last text until something is typed (or delete it on close).
    if (value.trim()) {
      this.dispatchEvent(new CustomEvent('latex-input', { detail: { objectId: this.editing.id, value, step: this.inking } }));
    }
  }

  /** A colour button of the inline editor: the selected words, or the whole object when nothing is selected. */
  private inking = false;

  private inkSelection(obj: SlideObject, color: string | null) {
    const ta = this.renderRoot.querySelector<HTMLTextAreaElement>('.inline-edit textarea');
    if (!ta || !this.editing) return;
    if (ta.selectionStart === ta.selectionEnd) {
      if (color) this.dispatchEvent(new CustomEvent('color-object', { detail: { id: obj.id, color } }));
      this.inkHint = color ? '' : t('ink_hint');
      this.requestUpdate();
      return;
    }
    const r = colorSelection(ta.value, ta.selectionStart, ta.selectionEnd, color);
    if (!r) {
      this.inkHint = color ? t('ink_cut') : t('ink_hint');
      this.requestUpdate();
      return;
    }
    this.inkHint = '';
    ta.value = r.value;
    ta.setSelectionRange(r.start, r.end);
    this.inking = true;
    ta.dispatchEvent(new Event('input')); // the same path as typing, as an undo step of its own
    this.inking = false;
    ta.focus();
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
    const held = this.resizeDrag ?? this.drag;
    if (held && (!this.editable || this.slide?.id !== held.slide)) this.cancelDrag();
  }

  // ---- pointer ------------------------------------------------------------------

  private onDblClick(e: MouseEvent, obj: SlideObject | null) {
    if (!this.editable) return;
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) return; // two quick Ctrl+clicks only change the selection
    if (obj) this.startEditing(obj.id);
    else this.dispatchEvent(new CustomEvent('add-text-at', { detail: this.toManim(e.clientX, e.clientY) }));
  }

  private onContextMenu(e: MouseEvent, obj: SlideObject | null) {
    if (this.video && !obj) return; // the video keeps its own menu
    e.preventDefault();
    e.stopPropagation();
    if (this.editing) this.finishEditing();
    if (obj) {
      if (!this.inGroup(obj.id)) this.dispatchEvent(new CustomEvent('select-object', { detail: obj.id }));
      this.dispatchEvent(new CustomEvent('object-menu', { detail: { id: obj.id, clientX: e.clientX, clientY: e.clientY } }));
    } else {
      this.dispatchEvent(new CustomEvent('select-object', { detail: '' }));
      this.dispatchEvent(new CustomEvent('stage-menu', {
        detail: { ...this.toManim(e.clientX, e.clientY), clientX: e.clientX, clientY: e.clientY },
      }));
    }
  }

  /** The object is one of several selected: a click or a right-click on it keeps the group. */
  private inGroup(id: string): boolean {
    return this.selected.length > 1 && this.selected.includes(id);
  }

  /** The selected object when there is only one (handles act on one object). */
  private get single(): SlideObject | undefined {
    return this.selected.length === 1 ? this.slide.objects.find((o) => o.id === this.selected[0]) : undefined;
  }

  private onHandleDown(e: PointerEvent, handle: Handle) {
    const obj = this.single;
    const frameEl = this.renderRoot.querySelector('.frame') as HTMLElement;
    if (!obj || !this.box || e.button !== 0) return;
    e.stopPropagation();
    if (this.drag || this.resizeDrag) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const fr = frameEl.getBoundingClientRect();
    const cx = fr.left + this.box.l + this.box.w / 2;
    const cy = fr.top + this.box.t + this.box.h / 2;
    this.resizeDrag = {
      pointer: e.pointerId,
      slide: this.slide.id,
      id: obj.id,
      handle,
      cx,
      cy,
      px: e.clientX,
      d0: Math.max(4, Math.hypot(e.clientX - cx, e.clientY - cy)),
      scale0: obj.scale,
      scaleMax: maxScale(obj.type),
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
      const scale = Math.round(Math.min(r.scaleMax, Math.max(SCALE_MIN, (r.scale0 * d) / r.d0)) * 100) / 100;
      this.resizePreview = { id: r.id, scale };
    }
    this.requestUpdate();
  }

  private onPointerDown(e: PointerEvent, obj: SlideObject) {
    e.stopPropagation();
    if (this.drag || this.resizeDrag) return; // a second finger
    const toggle = e.button === 0 && (e.ctrlKey || e.metaKey);
    if (this.editing && (toggle || this.editing.id !== obj.id)) this.finishEditing();
    if (toggle) {
      this.dispatchEvent(new CustomEvent('toggle-object', { detail: { id: obj.id } }));
      return;
    }
    const movable = this.editable && e.button === 0;
    // Pressing on a group keeps it, to drag it; a plain click (onPointerUp) then selects this object alone.
    const group = this.inGroup(obj.id);
    if (!group || (e.button === 0 && !movable)) this.dispatchEvent(new CustomEvent('select-object', { detail: obj.id }));
    if (!movable) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const moving = group ? this.slide.objects.filter((o) => this.selected.includes(o.id)) : [obj];
    this.drag = {
      pointer: e.pointerId,
      slide: this.slide.id,
      id: obj.id,
      from: new Map(moving.map((o) => [o.id, [...o.position]])),
      px: e.clientX,
      py: e.clientY,
      moved: false,
    };
  }

  /** This pointer is not the one that drags or resizes. */
  private foreign(e: PointerEvent): boolean {
    const held = this.resizeDrag ?? this.drag;
    return !!held && held.pointer !== e.pointerId;
  }

  private onPointerMove(e: PointerEvent) {
    if (this.foreign(e)) return;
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
    // Keep every centre near the frame (at most a unit outside it), within what the server accepts.
    const { from } = this.drag;
    const [x0, y0] = from.get(this.drag.id)!;
    const limits = centreLimits(this.aspect);
    const xs = shiftRange([...from.values()].map((p) => p[0]), limits.x).map((d) => x0 + d);
    const ys = shiftRange([...from.values()].map((p) => p[1]), limits.y).map((d) => y0 + d);
    let x = Math.min(xs[1], Math.max(xs[0], Math.round((x0 + dx) * 10) / 10));
    let y = Math.min(ys[1], Math.max(ys[0], Math.round((y0 + dy) * 10) / 10));
    // Snap the held object's centre to the frame's centre lines and to the centres of the
    // objects that stay, within a few pixels; Alt held moves freely.
    this.guides = { x: [], y: [] };
    if (!e.altKey) {
      const others = this.slide.objects.filter((o) => !from.has(o.id));
      const snap = (v: number, targets: number[], [lo, hi]: number[]) => {
        let best: number | null = null;
        for (const tgt of targets) {
          if (tgt < lo || tgt > hi) continue;
          if (Math.abs(v - tgt) * unit <= SNAP_PX && (best === null || Math.abs(v - tgt) < Math.abs(v - best))) best = tgt;
        }
        return best;
      };
      const sx = snap(x, [0, ...others.map((o) => o.position[0])], xs);
      const sy = snap(y, [0, ...others.map((o) => o.position[1])], ys);
      if (sx !== null) {
        x = sx;
        this.guides.x.push(sx);
      }
      if (sy !== null) {
        y = sy;
        this.guides.y.push(sy);
      }
    }
    // The others follow by the same shift (rounded only to drop floating-point noise).
    const shifted = (v: number, by: number) => Math.round((v + by) * 1000) / 1000;
    this.dragPos = new Map([...from].map(([id, [ox, oy]]) => [id, [shifted(ox, x - x0), shifted(oy, y - y0)]]));
    this.requestUpdate();
  }

  /** The alignment lines of the current drag: the frame's centre lines stand out. */
  private renderGuides() {
    if (!this.drag?.moved || (!this.guides.x.length && !this.guides.y.length)) return nothing;
    const frame = frameSize(this.aspect);
    const unit = this.frameHeight / frame.h;
    return html`${this.guides.x.map(
      (gx) => html`<div class="guide v ${gx === 0 ? 'center' : ''}" style="left:${(frame.w / 2 + gx) * unit}px"></div>`,
    )}${this.guides.y.map(
      (gy) => html`<div class="guide h ${gy === 0 ? 'center' : ''}" style="top:${(frame.h / 2 - gy) * unit}px"></div>`,
    )}`;
  }

  private onPointerUp(e: PointerEvent) {
    if (this.foreign(e)) return;
    if (this.resizeDrag) {
      if (this.resizePreview) this.dispatchEvent(new CustomEvent('resize-object', { detail: { ...this.resizePreview } }));
    } else if (this.drag?.moved && this.dragPos) {
      this.dispatchEvent(new CustomEvent('move-objects', { detail: [...this.dragPos].map(([id, [x, y]]) => ({ id, x, y })) }));
    } else if (this.drag && !this.drag.moved && this.drag.from.size > 1) {
      this.dispatchEvent(new CustomEvent('select-object', { detail: this.drag.id }));
    }
    this.cancelDrag();
  }

  /** Cancelled or taken away. After a normal release nothing is held any more: this changes nothing. */
  private onPointerLost(e: PointerEvent) {
    if ((this.drag || this.resizeDrag) && !this.foreign(e)) this.cancelDrag();
  }

  /** Ends a drag or a resize, dropping what was not applied (the system took the pointer away). */
  private cancelDrag() {
    this.resizeDrag = null;
    this.resizePreview = null;
    this.drag = null;
    this.dragPos = null;
    this.guides = { x: [], y: [] };
    this.requestUpdate();
  }

  updated() {
    // KaTeX for math objects; re-render only when the LaTeX changed.
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>('.obj[data-latex]')) {
      const latex = el.dataset.latex!;
      if (el.dataset.rendered === latex) continue;
      katex.render(forKatex(latex) || '\\;', el, {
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

  /** Where the object selected alone is drawn (frame pixels), for the handles and the in-place editor. */
  private measureSelection() {
    const frameEl = this.renderRoot.querySelector('.frame') as HTMLElement | null;
    const id = this.editing?.id ?? this.single?.id;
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
      const h = stateAt(this.slide, obj, this.time, this.aspect).helper;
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
    // A picture sliding in or out is shown where it is, as long as its centre is in the frame.
    const f = frameSize(this.aspect);
    const inside = Math.abs(obj.position[0] + st.dx) < f.w / 2 && Math.abs(obj.position[1] + st.dy) < f.h / 2;
    if (st.visible && st.opacity >= 0.35 && st.reveal >= 1 && st.scale >= 0.5 && (st.flip ?? 1) >= 0.5 && (obj.type !== 'image' || inside)) {
      return null;
    }
    const active = this.selected.includes(obj.id) || obj.id === this.editing?.id;
    return { ...st, visible: true, opacity: active ? 0.45 : 0.25, reveal: 1, scale: 1, dx: 0, dy: 0, rotate: 0, flip: 1 };
  }

  private renderObject(obj: SlideObject) {
    let st = stateAt(this.slide, obj, this.time, this.aspect);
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
      `transform:translate(-50%,-50%) scale(${st.scale}) rotate(${st.rotate}deg)${st.flip === undefined || st.flip === 1 ? '' : ` scaleX(${st.flip})`}`,
      `transform-origin:${st.origin}`,
      // Write/Create reveal from the left; no clipping otherwise (scale effects may overflow the box).
      st.reveal < 1 ? `clip-path:${cutAway(st.cut ?? 'right', Math.round((1 - st.reveal) * 1000) / 10)}` : 'clip-path:none',
      `visibility:${st.visible ? 'visible' : 'hidden'}`,
      // The render wraps text in a minipage `width` units wide, whatever the scale.
      obj.type === 'text' ? `width:${width * unit}px;text-align:${obj.align}` : '',
    ].join(';');
    const cls = `obj ${obj.type} ${this.selected.includes(obj.id) ? 'selected' : ''} ${ghost ? 'ghost' : ''}`;
    const down = (e: PointerEvent) => this.onPointerDown(e, obj);
    const dbl = (e: MouseEvent) => this.onDblClick(e, obj);
    const menu = (e: MouseEvent) => this.onContextMenu(e, obj);
    if (obj.type === 'image') {
      return html`<div class=${cls} data-id=${obj.id} style=${style}
        @pointerdown=${down} @dblclick=${dbl} @contextmenu=${menu}>${this.pictureBody(obj, unit * scale)}</div>`;
    }
    if (obj.type === 'figure') {
      const { body, stale } = this.figureBody(obj, unit * scale);
      return html`<div class="${cls} ${stale ? 'stale' : ''}" data-id=${obj.id} style=${style}
        @pointerdown=${down} @dblclick=${dbl} @contextmenu=${menu}>${body}</div>`;
    }
    return obj.type === 'math'
      ? html`<div class=${cls} data-id=${obj.id} data-latex=${obj.latex} style=${style}
          @pointerdown=${down} @dblclick=${dbl} @contextmenu=${menu}></div>`
      : html`<div class=${cls} data-id=${obj.id} style=${style}
          @pointerdown=${down} @dblclick=${dbl} @contextmenu=${menu}>${unsafeHTML(textToHtml(obj.text))}</div>`;
  }

  /** A picture at its render size, or a box while the list of files loads (or when the file is gone). */
  private pictureBody(obj: ImageObject, pxPerUnit: number) {
    const asset = this.assets.find((a) => a.id === obj.asset);
    const side = PICTURE_UNITS * pxPerUnit;
    if (!asset?.width || !asset.height) {
      return html`<div class="figure-box" style="width:${side}px;height:${side * 0.6}px">${obj.name || t('image_object')}</div>`;
    }
    const k = side / Math.max(asset.width, asset.height);
    return html`<img src=${asset.url} alt=${obj.name} draggable="false" style="width:${asset.width * k}px;height:${asset.height * k}px" />`;
  }

  /** A figure's preview image at its render size, or a box while it loads or when TikZ fails. */
  private figureBody(obj: FigureObject, pxPerUnit: number) {
    const { state, stale } = figurePreview(`${this.slide.id}/${obj.id}`, obj.tikz, obj.color);
    if (state.status === 'ready') {
      const w = state.widthPt * UNITS_PER_PT * pxPerUnit;
      const h = state.heightPt * UNITS_PER_PT * pxPerUnit;
      return { body: html`<img src=${state.url} alt="" style="width:${w}px;height:${h}px" />`, stale };
    }
    const box = `width:${4 * pxPerUnit}px;min-height:${2 * pxPerUnit}px`;
    if (state.status === 'error') {
      const e = state.error;
      const message = e.code === 'tikz_error' ? t('figure_tikz_error') : tMaybe(`latex_${e.code}`, 'err_generic', { detail: e.detail });
      return { body: html`<div class="figure-box error" style=${box}>${message}</div>`, stale: false };
    }
    return { body: html`<div class="figure-box" style=${box}>${t('figure_loading')}</div>`, stale: false };
  }

  /** Resize handles around an object selected alone: corners scale it, the sides of a text set its width. */
  private renderHandles() {
    const obj = this.single;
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
    const w = Math.min(frameW - 16, Math.max(obj.type === 'figure' ? 420 : 280, b.w));
    const left = Math.max(8, Math.min(frameW - w - 8, b.l + b.w / 2 - w / 2));
    // Under the object, else above it; a tall object (a figure) leaves no room: then at the frame's bottom, over it.
    const rows = Math.min(obj.type === 'figure' ? 14 : 8, Math.max(2, ed.value.split('\n').length));
    const height = rows * 18 + (obj.type === 'figure' ? 44 : 70); // the colour row under texts and formulas
    const below = b.t + b.h + 14;
    const pos =
      below + height <= this.frameHeight - 4
        ? `top:${below}px`
        : b.t - 14 - height >= 4
          ? `bottom:${this.frameHeight - b.t + 14}px`
          : `bottom:8px`;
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
        aria-label=${obj.type === 'math' ? t('formula') : obj.type === 'figure' ? t('figure_object') : t('text_object')}
        rows=${rows}
        .value=${ed.value}
        @input=${this.onEditInput}
        @keydown=${this.onEditKey}
        @blur=${() => this.finishEditing()}
      ></textarea>
      ${obj.type === 'figure'
        ? nothing
        : html`<div class="inks" role="group" aria-label=${t('ink_selection')}>
            <span>${t('ink_label')}</span>
            ${SWATCHES.map(
              (c) => html`<button class="ink" style="background:${c}" title=${c} aria-label=${c}
                @pointerdown=${(e: Event) => e.preventDefault()} @click=${() => this.inkSelection(obj, c)}></button>`,
            )}
            <button class="ink none" title=${t('ink_remove')} aria-label=${t('ink_remove')}
              @pointerdown=${(e: Event) => e.preventDefault()} @click=${() => this.inkSelection(obj, null)}>×</button>
          </div>`}
      <span class="hint">${this.inkHint
        ? this.inkHint
        : invalid
        ? t('stage_edit_invalid')
        : obj.type === 'math'
          ? t('stage_edit_hint_math')
          : obj.type === 'figure'
            ? t('stage_edit_hint_figure')
            : t('stage_edit_hint_text')}</span>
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
        @pointercancel=${this.onPointerLost}
        @lostpointercapture=${this.onPointerLost}
        @pointerdown=${(e: PointerEvent) => {
          if (e.button !== 0 || this.drag || this.resizeDrag) return;
          if (this.editing) this.finishEditing();
          if (e.ctrlKey || e.metaKey) return; // a Ctrl+click that missed keeps the selection
          this.dispatchEvent(new CustomEvent('select-object', { detail: '' }));
        }}
        @dblclick=${(e: MouseEvent) => this.onDblClick(e, null)}
        @contextmenu=${(e: MouseEvent) => this.onContextMenu(e, null)}
      >
        ${this.slide.objects.map((o) => this.renderObject(o))}
        <svg class="helpers" aria-hidden="true"></svg>
        ${this.renderGuides()}
        ${this.video ? html`<video src=${this.video} muted playsinline preload="auto"></video>` : nothing}
        ${this.video ? nothing : this.renderHandles()} ${this.video ? nothing : this.renderEditor()}
      </div>
    `;
  }
}

/** The CSS clip that hides `percent` of an element on one side. */
function cutAway(side: string, percent: number): string {
  const cut = (s: string) => (s === side ? `${percent}%` : '0');
  return `inset(${cut('up')} ${cut('right')} ${cut('down')} ${cut('left')})`;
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
  if (h.kind === 'underline') {
    // A short stretch of light running along a line under the object (ShowPassingFlash).
    const ly = y + hgt + pad;
    const a = x + w * Math.max(0, h.progress * 1.5 - 0.5);
    const b = x + w * Math.min(1, h.progress * 1.5);
    return b > a
      ? `<line x1="${a}" y1="${ly}" x2="${b}" y2="${ly}" stroke="${h.color}" stroke-width="${stroke * 1.5}" stroke-linecap="round"/>`
      : '';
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
