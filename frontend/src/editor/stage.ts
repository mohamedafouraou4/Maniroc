import katex from 'katex';
import katexCss from 'katex/dist/katex.min.css?inline';
// Fonts must be registered at document level (@font-face is ignored inside shadow roots).
import 'katex/dist/katex.min.css';
import { css, html, LitElement, nothing, unsafeCSS } from 'lit';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import type { Aspect, Slide, SlideObject } from '../api';
import { frameSize, POS_MAX, stateAt, type Helper } from './model';
import { textToHtml } from './textpreview';

// Font sizes in Manim units, measured against renders at the default font_size 48:
// KaTeX display math (which it draws at 1.21em) and 10 pt LaTeX text (1 pt = 0.04981 units).
const EM_MATH = 0.384;
const EM_TEXT = 0.498;

/**
 * The canvas: draws a slide at a given time with KaTeX and CSS (instant preview),
 * or shows the real Manim video on top when `video` is set. Objects can be
 * selected and dragged. Always left-to-right, like the Manim frame.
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

  private resize?: ResizeObserver;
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

  private onPointerDown(e: PointerEvent, obj: SlideObject) {
    e.stopPropagation();
    this.dispatchEvent(new CustomEvent('select-object', { detail: obj.id }));
    if (this.readonly || this.video) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.drag = { id: obj.id, x0: obj.position[0], y0: obj.position[1], px: e.clientX, py: e.clientY, moved: false };
  }

  private onPointerMove(e: PointerEvent) {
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

  private renderObject(obj: SlideObject) {
    const st = stateAt(this.slide, obj, this.time);
    const [x, y] = this.position(obj);
    const frame = frameSize(this.aspect);
    const unit = this.frameHeight / frame.h;
    const left = 50 + ((x + st.dx) / frame.w) * 100;
    const top = 50 - ((y + st.dy) / frame.h) * 100;
    const size = unit * (obj.type === 'math' ? EM_MATH : EM_TEXT) * obj.scale;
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
      obj.type === 'text' ? `width:${obj.width * unit}px;text-align:${obj.align}` : '',
    ].join(';');
    const cls = `obj ${obj.type} ${obj.id === this.selected ? 'selected' : ''}`;
    return obj.type === 'math'
      ? html`<div class=${cls} data-id=${obj.id} data-latex=${obj.latex} style=${style}
          @pointerdown=${(e: PointerEvent) => this.onPointerDown(e, obj)}></div>`
      : html`<div class=${cls} data-id=${obj.id} style=${style}
          @pointerdown=${(e: PointerEvent) => this.onPointerDown(e, obj)}>${unsafeHTML(textToHtml(obj.text))}</div>`;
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
        @pointerdown=${() => this.dispatchEvent(new CustomEvent('select-object', { detail: '' }))}
      >
        ${this.slide.objects.map((o) => this.renderObject(o))}
        <svg class="helpers" aria-hidden="true"></svg>
        ${this.video ? html`<video src=${this.video} muted playsinline preload="auto"></video>` : nothing}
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
