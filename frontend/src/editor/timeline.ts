import { css, html, LitElement, nothing } from 'lit';
import type { AudioClip, Slide, SlideObject, TimelineItem } from '../api';
import { EFFECTS, formatTime, objectLabel, slideLength, snap } from './model';

/** One thing selected, or several objects (`objects` always holds at least two ids). */
export type Selection = { kind: 'object' | 'item' | 'clip'; id: string } | { kind: 'objects'; ids: string[] } | null;

export function objectSelection(ids: string[]): Selection {
  if (ids.length > 1) return { kind: 'objects', ids };
  return ids.length ? { kind: 'object', id: ids[0] } : null;
}

const LABEL_W = 168;
const RULER_H = 26;
const ROW_H = 38;

type DragMode = 'move' | 'resize' | 'scrub';

/**
 * Multi-track timeline: a ruler with the playhead, one row per object and one clip
 * per effect, and an audio track at the bottom.
 *
 * Events: seek {time}, select {kind,id}, item-move {id,start,key}, item-resize {id,duration,key},
 * clip-move {id,start,key}, clip-resize {id,duration,key}
 */
export class EditorTimeline extends LitElement {
  static properties = {
    slide: { attribute: false },
    time: { type: Number },
    selection: { attribute: false },
    pxPerSec: { type: Number },
    readonly: { type: Boolean },
    effectLabel: { attribute: false },
    emptyLabel: { type: String },
    audioLabel: { type: String },
    assetLabel: { attribute: false },
  };
  declare slide: Slide;
  declare time: number;
  declare selection: Selection;
  declare pxPerSec: number;
  declare readonly: boolean;
  declare effectLabel: (name: string) => string;
  declare emptyLabel: string;
  declare audioLabel: string;
  declare assetLabel: (assetId: string) => string;

  private drag: {
    mode: DragMode;
    item?: TimelineItem;
    clip?: AudioClip;
    x0: number;
    v0: number;
    key: string;
  } | null = null;

  static styles = css`
    :host {
      display: block;
      direction: ltr;
      overflow: auto;
      background: var(--spectrum-background-layer-2-color);
      font-size: var(--spectrum-font-size-75, 12px);
      color: var(--spectrum-gray-800);
      user-select: none;
      position: relative;
    }
    .grid {
      position: relative;
      display: grid;
      grid-template-columns: ${LABEL_W}px 1fr;
      min-width: 100%;
    }
    .corner,
    .label {
      position: sticky;
      left: 0;
      z-index: 2;
      background: var(--spectrum-background-layer-2-color);
      border-inline-end: 1px solid var(--spectrum-gray-200);
    }
    .corner {
      height: ${RULER_H}px;
      top: 0;
      z-index: 3;
      display: flex;
      align-items: center;
      padding-inline: 10px;
      color: var(--spectrum-gray-700);
      font-variant-numeric: tabular-nums;
    }
    .ruler {
      position: sticky;
      top: 0;
      z-index: 1;
      height: ${RULER_H}px;
      background: var(--spectrum-background-layer-2-color);
      border-block-end: 1px solid var(--spectrum-gray-200);
      cursor: ew-resize;
    }
    .tick {
      position: absolute;
      bottom: 0;
      width: 1px;
      background: var(--spectrum-gray-400);
    }
    .tick span {
      position: absolute;
      bottom: 8px;
      left: 4px;
      color: var(--spectrum-gray-600);
      font-size: 11px;
      white-space: nowrap;
    }
    .label {
      height: ${ROW_H}px;
      display: flex;
      align-items: center;
      gap: 6px;
      padding-inline: 10px;
      border-block-end: 1px solid var(--spectrum-gray-100);
      cursor: pointer;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .label.selected {
      background: var(--spectrum-gray-100);
      color: var(--spectrum-gray-900);
    }
    .label .kind {
      flex: none;
      font-weight: 700;
      color: var(--spectrum-gray-600);
      width: 14px;
      text-align: center;
    }
    .label .name {
      overflow: hidden;
      text-overflow: ellipsis;
      font-family: var(--spectrum-code-font-family-stack, monospace);
    }
    .row {
      position: relative;
      height: ${ROW_H}px;
      border-block-end: 1px solid var(--spectrum-gray-100);
    }
    .clip {
      position: absolute;
      top: 5px;
      height: ${ROW_H - 10}px;
      border-radius: var(--spectrum-corner-radius-100, 8px);
      color: #fff;
      display: flex;
      align-items: center;
      padding-inline: 8px;
      box-sizing: border-box;
      overflow: hidden;
      white-space: nowrap;
      cursor: grab;
      outline: none;
    }
    .clip.in {
      background: rgb(var(--spectrum-seafoam-700-rgb));
    }
    .clip.emphasis {
      background: rgb(var(--spectrum-indigo-700-rgb));
    }
    .clip.out {
      background: rgb(var(--spectrum-fuchsia-700-rgb));
    }
    .clip.transform {
      background: rgb(var(--spectrum-orange-800-rgb, 166, 72, 0));
    }
    .clip.audio {
      background: rgb(var(--spectrum-orange-700-rgb, 203, 93, 0));
    }
    .row.audio {
      background: rgb(0 0 0 / 0.12);
    }
    .clip.selected,
    .clip:focus-visible {
      box-shadow: 0 0 0 2px var(--spectrum-gray-900);
    }
    .clip .handle {
      position: absolute;
      right: 0;
      top: 0;
      bottom: 0;
      width: 8px;
      cursor: ew-resize;
    }
    :host([readonly]) .clip,
    :host([readonly]) .clip .handle {
      cursor: pointer;
    }
    .end {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 0;
      border-left: 1px dashed var(--spectrum-gray-500);
      pointer-events: none;
    }
    .playhead {
      position: absolute;
      top: 0;
      bottom: 0;
      width: 2px;
      margin-left: -1px;
      background: var(--spectrum-red-900, #ff4d4d);
      pointer-events: none;
      z-index: 1;
    }
    .playhead::before {
      content: '';
      position: absolute;
      top: 0;
      left: -5px;
      border: 6px solid transparent;
      border-top-color: var(--spectrum-red-900, #ff4d4d);
    }
    .empty {
      grid-column: 1 / -1;
      padding: 16px;
      color: var(--spectrum-gray-600);
    }
  `;

  constructor() {
    super();
    this.time = 0;
    this.selection = null;
    this.pxPerSec = 80;
    this.readonly = false;
    this.effectLabel = (n) => n;
    this.emptyLabel = '';
    this.audioLabel = 'Audio';
    this.assetLabel = (id) => id;
  }

  private get length(): number {
    return Math.max(slideLength(this.slide) + 2, 8);
  }

  private emit(name: string, detail: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  private timeAt(clientX: number): number {
    const lane = this.renderRoot.querySelector('.ruler') as HTMLElement;
    const x = clientX - lane.getBoundingClientRect().left;
    return Math.max(0, Math.min(this.length, x / this.pxPerSec));
  }

  private startDrag(e: PointerEvent, mode: DragMode, item?: TimelineItem, clip?: AudioClip) {
    e.stopPropagation();
    if (item && (e.ctrlKey || e.metaKey)) {
      this.emit('toggle-object', { id: item.target }); // an effect stands for its object
      return;
    }
    if (item) this.emit('select', { kind: 'item', id: item.id });
    if (clip) this.emit('select', { kind: 'clip', id: clip.id });
    if (mode !== 'scrub' && this.readonly) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const target = item ?? clip;
    const v0 = mode === 'move' ? target!.start : mode === 'resize' ? target!.duration : 0;
    this.drag = { mode, item, clip, x0: e.clientX, v0, key: `${mode}:${target?.id ?? ''}:${Date.now()}` };
    if (mode === 'scrub') this.emit('seek', { time: this.timeAt(e.clientX) });
  }

  private onMove(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    if (d.mode === 'scrub') {
      this.emit('seek', { time: this.timeAt(e.clientX) });
      return;
    }
    const dt = snap((e.clientX - d.x0) / this.pxPerSec);
    const kind = d.clip ? 'clip' : 'item';
    const id = (d.clip ?? d.item)!.id;
    if (d.mode === 'move') this.emit(`${kind}-move`, { id, start: Math.max(0, d.v0 + dt), key: d.key });
    else this.emit(`${kind}-resize`, { id, duration: d.v0 + dt, key: d.key });
  }

  private endDrag() {
    this.drag = null;
  }

  private onLabelClick(e: MouseEvent, obj: SlideObject) {
    if (e.ctrlKey || e.metaKey) this.emit('toggle-object', { id: obj.id });
    else this.emit('select', { kind: 'object', id: obj.id });
  }

  private onRowDown(e: PointerEvent, obj: SlideObject) {
    if (e.ctrlKey || e.metaKey) {
      this.emit('toggle-object', { id: obj.id });
      return;
    }
    this.emit('select', { kind: 'object', id: obj.id });
    this.emit('seek', { time: snap(this.timeAt(e.clientX)) });
  }

  private onClipKey(e: KeyboardEvent, target: TimelineItem | AudioClip, kind: 'item' | 'clip') {
    if (this.readonly || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const step = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1);
    if (e.altKey) this.emit(`${kind}-resize`, { id: target.id, duration: target.duration + step, key: `key:${target.id}` });
    else this.emit(`${kind}-move`, { id: target.id, start: Math.max(0, target.start + step), key: `key:${target.id}` });
  }

  private renderRuler() {
    const ticks = [];
    const every = this.pxPerSec >= 60 ? 0.5 : 1;
    for (let t = 0; t <= this.length + 1e-9; t += every) {
      const major = Math.abs(t - Math.round(t)) < 1e-9;
      ticks.push(html`<div class="tick" style="left:${t * this.pxPerSec}px;height:${major ? 10 : 5}px">
        ${major ? html`<span>${Math.round(t)}s</span>` : nothing}
      </div>`);
    }
    return ticks;
  }

  private renderClip(item: TimelineItem) {
    const role = EFFECTS[item.effect];
    const sel = this.selection?.kind === 'item' && this.selection.id === item.id;
    return html`<div
      class="clip ${role} ${sel ? 'selected' : ''}"
      style="left:${item.start * this.pxPerSec}px;width:${Math.max(item.duration * this.pxPerSec, 6)}px"
      tabindex="0"
      role="button"
      title=${this.effectLabel(item.effect)}
      aria-label="${this.effectLabel(item.effect)} ${formatTime(item.start)} – ${formatTime(item.start + item.duration)}"
      @pointerdown=${(e: PointerEvent) => this.startDrag(e, 'move', item)}
      @keydown=${(e: KeyboardEvent) => this.onClipKey(e, item, 'item')}
    >
      ${this.effectLabel(item.effect)}
      <div class="handle" @pointerdown=${(e: PointerEvent) => this.startDrag(e, 'resize', item)}></div>
    </div>`;
  }

  private renderAudioClip(clip: AudioClip) {
    const sel = this.selection?.kind === 'clip' && this.selection.id === clip.id;
    const name = this.assetLabel(clip.asset);
    return html`<div
      class="clip audio ${sel ? 'selected' : ''}"
      style="left:${clip.start * this.pxPerSec}px;width:${Math.max(clip.duration * this.pxPerSec, 6)}px"
      tabindex="0"
      role="button"
      title=${name}
      aria-label="${name} ${formatTime(clip.start)} – ${formatTime(clip.start + clip.duration)}"
      @pointerdown=${(e: PointerEvent) => this.startDrag(e, 'move', undefined, clip)}
      @keydown=${(e: KeyboardEvent) => this.onClipKey(e, clip, 'clip')}
    >
      ♪ ${name}
      <div class="handle" @pointerdown=${(e: PointerEvent) => this.startDrag(e, 'resize', undefined, clip)}></div>
    </div>`;
  }

  render() {
    if (!this.slide) return nothing;
    const width = this.length * this.pxPerSec + 40;
    const end = slideLength(this.slide) * this.pxPerSec;
    return html`
      <div class="grid" @pointermove=${this.onMove} @pointerup=${this.endDrag} @pointercancel=${this.endDrag}>
        <div class="corner">${formatTime(this.time)}</div>
        <div class="ruler" style="min-width:${width}px" @pointerdown=${(e: PointerEvent) => this.startDrag(e, 'scrub')}>
          ${this.renderRuler()}
          <div class="playhead" style="left:${this.time * this.pxPerSec}px"></div>
        </div>
        ${this.slide.objects.length === 0 ? html`<div class="empty">${this.emptyLabel}</div>` : nothing}
        ${this.slide.objects.map((obj) => {
          const s = this.selection;
          const sel = s?.kind === 'objects' ? s.ids.includes(obj.id) : s?.kind === 'object' && s.id === obj.id;
          return html`
            <div class="label ${sel ? 'selected' : ''}" @click=${(e: MouseEvent) => this.onLabelClick(e, obj)}>
              <span class="kind">${obj.type === 'math' ? 'ƒ' : obj.type === 'figure' ? '◇' : 'T'}</span>
              <span class="name" dir="auto">${objectLabel(obj)}</span>
            </div>
            <div class="row" style="min-width:${width}px" @pointerdown=${(e: PointerEvent) => this.onRowDown(e, obj)}>
              ${this.slide.timeline.filter((a) => a.target === obj.id).map((a) => this.renderClip(a))}
              <div class="end" style="left:${end}px"></div>
              <div class="playhead" style="left:${this.time * this.pxPerSec}px"></div>
            </div>
          `;
        })}
        <div class="label">
          <span class="kind">♪</span>
          <span>${this.audioLabel}</span>
        </div>
        <div
          class="row audio"
          style="min-width:${width}px"
          @pointerdown=${(e: PointerEvent) => this.emit('seek', { time: snap(this.timeAt(e.clientX)) })}
        >
          ${this.slide.audio.map((c) => this.renderAudioClip(c))}
          <div class="end" style="left:${end}px"></div>
          <div class="playhead" style="left:${this.time * this.pxPerSec}px"></div>
        </div>
      </div>
    `;
  }
}

customElements.define('editor-timeline', EditorTimeline);
