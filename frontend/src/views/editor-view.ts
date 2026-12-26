// Video-editor workspace: top bar, slides panel, stage with transport, inspector,
// and a multi-track timeline with an audio track. Dark Spectrum 2 theme, as in
// Adobe's video tools (the rest of the app uses IBM Carbon). Loaded on demand.
import '@spectrum-web-components/theme/sp-theme.js';
import '@spectrum-web-components/theme/spectrum-two/theme-dark.js';
import '@spectrum-web-components/theme/spectrum-two/scale-medium.js';
import '@spectrum-web-components/action-button/sp-action-button.js';
import '@spectrum-web-components/action-group/sp-action-group.js';
import '@spectrum-web-components/badge/sp-badge.js';
import '@spectrum-web-components/button/sp-button.js';
import '@spectrum-web-components/divider/sp-divider.js';
import '@spectrum-web-components/field-label/sp-field-label.js';
import '@spectrum-web-components/help-text/sp-help-text.js';
import '@spectrum-web-components/link/sp-link.js';
import '@spectrum-web-components/menu/sp-menu-item.js';
import '@spectrum-web-components/number-field/sp-number-field.js';
import '@spectrum-web-components/picker/sp-picker.js';
import '@spectrum-web-components/progress-circle/sp-progress-circle.js';
import '@spectrum-web-components/textfield/sp-textfield.js';
import '@spectrum-web-components/toast/sp-toast.js';
import '@spectrum-web-components/menu/sp-menu-group.js';
import '@spectrum-web-components/slider/sp-slider.js';
import '@spectrum-web-components/swatch/sp-swatch-group.js';
import '@spectrum-web-components/swatch/sp-swatch.js';
import '@spectrum-web-components/tooltip/sp-tooltip.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-add.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-chevron-down.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-chevron-left.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-chevron-up.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-delete.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-download.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-duplicate.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-export.js';
// Spectrum 2 draws only icons it has redrawn (others show as a plain circle): these have S2 versions.
import '@spectrum-web-components/icons-workflow/icons/sp-icon-shapes.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-text-superscript.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-image.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-import.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-microphone.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-pause.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-play.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-redo.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-step-backward.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-stop.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-text-add.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-undo.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-zoom-in.js';
import '@spectrum-web-components/icons-workflow/icons/sp-icon-zoom-out.js';
import '../editor/context-menu';
import '../editor/inspector';
import '../editor/stage';
import '../editor/timeline';

import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  api,
  ApiError,
  objectSource,
  type Asset,
  type LatexError,
  type ObjectKind,
  type Project,
  type ProjectDocument,
  type RenderJob,
  type Resolution,
  type Slide,
  type User,
  type Visibility,
} from '../api';
import type { DocEdit } from '../editor/inspector';
import { cloneSlides, copyObjects, groupShift, memoryClip, objectFromText, pasteObjects, readClip, rememberClip, withoutForeignPictures, writeClip, type Clip } from '../editor/clipboard';
import type { MenuItems } from '../editor/context-menu';
import { History } from '../editor/history';
import type { EditorStage } from '../editor/stage';
import {
  clampClipDuration,
  clampClipStart,
  clampDuration,
  clampSlideEnd,
  clampStart,
  clampTrim,
  centreLimits,
  EFFECTS,
  FIGURE_SAMPLE,
  fitDuration,
  formatTime,
  MAX_AUDIO_CLIPS,
  MAX_ITEMS,
  MAX_OBJECTS,
  MAX_SLIDE_SECONDS,
  MAX_SLIDES,
  newClip,
  newFigure,
  newImage,
  newItem,
  newMath,
  newSlide,
  newText,
  setTransformInto,
  slideLength,
} from '../editor/model';
import { objectSelection, type Selection } from '../editor/timeline';
import { t, type MessageKey } from '../i18n';
import { errorMessage, toast, type ToastVariant } from '../notify';

const SAVE_DELAY_MS = 800;
const CHECK_DELAY_MS = 300;
const POLL_MS = 1000;
const ZOOMS = [20, 40, 60, 80, 120, 160, 240, 320];
const EXPORT_POLL_MS = 1500;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // the server's default limit (MANIROC_MAX_UPLOAD_MB)
const AUDIO_DRIFT_S = 0.3;

type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'stale' | 'invalid';
type View = 'instant' | 'video';

/** What a render was made from, to tell when the video no longer matches the slide (audio is not rendered). */
function signature(doc: ProjectDocument, slide: Slide): string {
  return JSON.stringify([slide.objects, slide.timeline, slide.duration, doc.settings.background, doc.settings.aspect]);
}

/** The entrance an object gets when it is added: formulas are written, figures drawn in code order, text fades in. */
function entranceFor(kind: ObjectKind): string {
  return kind === 'text' || kind === 'image' ? 'FadeIn' : kind === 'figure' ? 'DrawInOrder' : 'Write';
}

function isActive(job: RenderJob | null | undefined): boolean {
  return !!job && (job.status === 'queued' || job.status === 'running');
}

interface EditorToast {
  id: number;
  message: string;
  variant: ToastVariant;
  /** Carries an undo button, so it goes away as soon as another change is the one to undo. */
  undo?: boolean;
}

/** Picture files carried by a paste or a drop. */
function imagesIn(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
}

function isTyping(e: Event): boolean {
  return e.composedPath().some((el) => {
    const tag = (el as HTMLElement).tagName?.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'sp-textfield' || tag === 'sp-number-field' || tag === 'sp-picker';
  });
}

export class EditorView extends LitElement {
  static properties = {
    projectId: { type: String },
    user: { attribute: false },
    project: { state: true },
    doc: { state: true },
    slideIndex: { state: true },
    selection: { state: true },
    time: { state: true },
    playing: { state: true },
    playingAll: { state: true },
    zoom: { state: true },
    view: { state: true },
    saveState: { state: true },
    latexErrors: { state: true },
    jobs: { state: true },
    renderedFrom: { state: true },
    errorOpen: { state: true },
    loadError: { state: true },
    assets: { state: true },
    uploading: { state: true },
    addingImages: { state: true },
    recording: { state: true },
    recordElapsed: { state: true },
    exportJob: { state: true },
    exportRes: { state: true },
    toasts: { state: true },
    selectedSlides: { state: true },
    menu: { state: true },
  };
  declare projectId: string;
  declare user: User;
  declare project: Project | null;
  declare doc: ProjectDocument | null;
  declare slideIndex: number;
  declare selection: Selection;
  declare time: number;
  declare playing: boolean;
  /** Playing the whole video: at a slide's end, playback goes on with the next slide. */
  declare playingAll: boolean;
  declare zoom: number;
  declare view: View;
  declare saveState: SaveState;
  /** Keyed by `${slideId}:${objectId}` (object ids are only unique within a slide). */
  /** Result of the last check per `slide:object`, valid only for the source it checked (undo brings back another). */
  declare latexErrors: Record<string, { source: string; errors: LatexError[] }>;
  /** Latest render job per slide id. */
  declare jobs: Record<string, RenderJob>;
  declare renderedFrom: Record<string, string>;
  declare errorOpen: boolean;
  declare loadError: string;
  declare assets: Asset[];
  declare uploading: boolean;
  declare addingImages: boolean;
  declare recording: boolean;
  declare recordElapsed: number;
  declare exportJob: RenderJob | null;
  declare exportRes: Resolution;
  declare toasts: EditorToast[];
  /** Slides selected in the list (Ctrl/Shift+click), by id; the current slide is always one of them. */
  declare selectedSlides: string[];
  declare menu: { x: number; y: number; items: MenuItems } | null;
  /** Where the last click was: copy, paste and Delete act on slides or on the canvas accordingly. */
  private focusArea: 'slides' | 'stage' = 'stage';
  /** Listens in the capture phase: objects and timeline effects stop their own pointerdown from bubbling. */
  private focusStage = { handleEvent: () => void (this.focusArea = 'stage'), capture: true };

  private history = new History<ProjectDocument>();
  private saveTimer?: number;
  private checkTimers = new Map<string, number>();
  private pollTimers = new Map<string, number>();
  private saving: Promise<void> | null = null;
  private dirty = false;
  private raf = 0;
  private lastFrame = 0;
  /** One <audio> per clip id, playing in step with the playhead. */
  private players = new Map<string, HTMLAudioElement>();
  private starting = new Set<string>();
  private recorder: MediaRecorder | null = null;
  private recordTimer?: number;
  private exportTimer?: number;
  private nextToast = 1;

  static styles = css`
    :host {
      display: block;
      height: 100vh;
    }
    sp-theme {
      height: 100%;
      display: grid;
      grid-template-columns: 220px minmax(0, 1fr) 300px;
      grid-template-rows: auto minmax(0, 1fr) auto minmax(170px, 34vh);
      grid-template-areas:
        'top top top'
        'slides stage inspector'
        'tools tools tools'
        'timeline timeline timeline';
      background: var(--spectrum-background-base-color);
      color: var(--spectrum-gray-800);
      font-family: var(--spectrum-sans-font-family-stack);
      --spectrum-sans-font-family-stack: adobe-clean, 'Source Sans Pro', -apple-system, BlinkMacSystemFont, 'Segoe UI',
        Roboto, Ubuntu, sans-serif;
      overflow: hidden;
    }
    .center {
      grid-column: 1 / -1;
      grid-row: 1 / -1;
      display: grid;
      place-items: center;
      align-content: center;
      gap: var(--spectrum-spacing-300);
    }

    /* top bar */
    .top {
      grid-area: top;
      display: flex;
      align-items: center;
      gap: var(--spectrum-spacing-200);
      padding: var(--spectrum-spacing-100) var(--spectrum-spacing-300);
      background: var(--spectrum-background-layer-1-color);
      border-block-end: 1px solid var(--spectrum-gray-200);
      min-height: 48px;
    }
    .top .logo {
      flex: none;
    }
    .top .title {
      width: min(320px, 30vw);
    }
    .top h1 {
      margin: 0;
      font-size: var(--spectrum-heading-size-xs, 16px);
      color: var(--spectrum-gray-900);
    }
    .spacer {
      flex: 1;
    }
    .muted {
      color: var(--spectrum-gray-600);
      font-size: var(--spectrum-font-size-75, 12px);
    }
    .error {
      color: var(--spectrum-negative-visual-color);
      font-size: var(--spectrum-font-size-75, 12px);
    }
    .status {
      display: flex;
      align-items: center;
      gap: var(--spectrum-spacing-100);
    }

    /* panels */
    .slides,
    .inspector {
      background: var(--spectrum-background-layer-1-color);
      min-height: 0;
      overflow: auto;
    }
    .slides {
      grid-area: slides;
      border-inline-end: 1px solid var(--spectrum-gray-200);
      display: flex;
      flex-direction: column;
    }
    .inspector {
      grid-area: inspector;
      border-inline-start: 1px solid var(--spectrum-gray-200);
    }
    .panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: var(--spectrum-spacing-100) var(--spectrum-spacing-200) var(--spectrum-spacing-100) var(--spectrum-spacing-300);
      font-weight: 700;
      font-size: var(--spectrum-font-size-75, 12px);
      color: var(--spectrum-gray-700);
    }
    .slide-list {
      list-style: none;
      margin: 0;
      padding: 0 var(--spectrum-spacing-200);
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex: 1;
    }
    .slide-btn {
      all: unset;
      box-sizing: border-box;
      width: 100%;
      display: grid;
      grid-template-columns: 22px 1fr auto;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-radius: var(--spectrum-corner-radius-100, 8px);
      cursor: pointer;
      color: var(--spectrum-gray-800);
      font-size: var(--spectrum-font-size-100, 14px);
    }
    .slide-btn:hover {
      background: var(--spectrum-gray-100);
    }
    .slide-btn:focus-visible {
      outline: 2px solid var(--spectrum-focus-indicator-color, #4b75ff);
    }
    .slide-btn[aria-current='true'] {
      background: var(--spectrum-gray-200);
      color: var(--spectrum-gray-900);
    }
    .slide-btn.chosen {
      box-shadow: inset 3px 0 0 var(--spectrum-accent-visual-color, #4b75ff);
      background: var(--spectrum-gray-200);
    }
    .slide-btn .n {
      color: var(--spectrum-gray-600);
      font-variant-numeric: tabular-nums;
    }
    .slide-btn .name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .slide-btn .len {
      color: var(--spectrum-gray-600);
      font-size: 11px;
      direction: ltr;
      font-variant-numeric: tabular-nums;
    }
    .slide-actions {
      display: flex;
      justify-content: center;
      padding: var(--spectrum-spacing-100);
      border-block-start: 1px solid var(--spectrum-gray-200);
    }

    /* stage column */
    .stage-col {
      grid-area: stage;
      position: relative;
      display: grid;
      grid-template-rows: minmax(0, 1fr) auto auto;
      min-height: 0;
      min-width: 0;
    }
    editor-stage {
      min-height: 0;
    }
    .transport {
      display: flex;
      align-items: center;
      gap: var(--spectrum-spacing-200);
      padding: var(--spectrum-spacing-75, 4px) var(--spectrum-spacing-300);
      background: var(--spectrum-background-layer-1-color);
      border-block-start: 1px solid var(--spectrum-gray-200);
    }
    .clock {
      direction: ltr;
      font-variant-numeric: tabular-nums;
      color: var(--spectrum-gray-900);
      min-width: 110px;
      font-size: var(--spectrum-font-size-100, 14px);
    }
    .clock .total {
      color: var(--spectrum-gray-600);
    }
    .render-error {
      padding: var(--spectrum-spacing-200) var(--spectrum-spacing-300);
      background: var(--spectrum-background-layer-2-color);
      border-block-start: 2px solid var(--spectrum-negative-visual-color);
    }
    .render-error pre {
      direction: ltr;
      text-align: start;
      white-space: pre-wrap;
      margin: var(--spectrum-spacing-100) 0 0;
      max-height: 120px;
      overflow: auto;
      font-size: 11px;
      color: var(--spectrum-gray-700);
    }

    /* timeline */
    .tools {
      grid-area: tools;
      display: flex;
      align-items: center;
      gap: var(--spectrum-spacing-100);
      padding: var(--spectrum-spacing-75, 4px) var(--spectrum-spacing-300);
      background: var(--spectrum-background-layer-1-color);
      border-block: 1px solid var(--spectrum-gray-200);
    }
    .tools sp-divider {
      height: 20px;
      align-self: center;
    }
    editor-timeline {
      grid-area: timeline;
      min-height: 0;
    }
    .export {
      display: flex;
      align-items: center;
      gap: var(--spectrum-spacing-100);
    }
    .export sp-picker {
      min-width: 0;
      width: 92px;
    }
    /* While recording, the notes replace the inspector so the slide stays fully visible. */
    .recorder {
      display: flex;
      flex-direction: column;
      gap: var(--spectrum-spacing-300);
      padding: var(--spectrum-spacing-300);
      box-shadow: inset 3px 0 0 #ff4d4d;
    }
    .recorder .head {
      display: flex;
      align-items: center;
      gap: var(--spectrum-spacing-200);
      color: var(--spectrum-gray-900);
      font-variant-numeric: tabular-nums;
    }
    .recorder .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #ff4d4d;
      animation: blink 1s steps(2, start) infinite;
    }
    @media (prefers-reduced-motion: reduce) {
      .recorder .dot {
        animation: none;
      }
    }
    @keyframes blink {
      to {
        visibility: hidden;
      }
    }
    .recorder .notes {
      overflow: auto;
      white-space: pre-wrap;
      font-size: 18px;
      line-height: 1.5;
      color: var(--spectrum-gray-900);
    }
    input[type='file'] {
      display: none;
    }
    .toasts {
      position: fixed;
      inset-block-end: 24px;
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      flex-direction: column;
      gap: 8px;
      z-index: 10;
    }
    .readonly-banner {
      color: var(--spectrum-gray-700);
      font-size: var(--spectrum-font-size-75, 12px);
    }
  `;

  constructor() {
    super();
    this.projectId = '';
    this.project = null;
    this.doc = null;
    this.slideIndex = 0;
    this.selection = null;
    this.time = 0;
    this.playing = false;
    this.playingAll = false;
    this.zoom = 80;
    this.view = 'instant';
    this.saveState = 'idle';
    this.latexErrors = {};
    this.jobs = {};
    this.renderedFrom = {};
    this.errorOpen = false;
    this.loadError = '';
    this.assets = [];
    this.uploading = false;
    this.addingImages = false;
    this.recording = false;
    this.recordElapsed = 0;
    this.exportJob = null;
    this.exportRes = '1080p';
    this.toasts = [];
    this.selectedSlides = [];
    this.menu = null;
  }

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('copy', this.onCopy);
    window.addEventListener('cut', this.onCut);
    window.addEventListener('paste', this.onPaste);
    window.addEventListener('maniroc-toast', this.onToast as EventListener);
  }

  disconnectedCallback() {
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('copy', this.onCopy);
    window.removeEventListener('cut', this.onCut);
    window.removeEventListener('paste', this.onPaste);
    window.removeEventListener('maniroc-toast', this.onToast as EventListener);
    const pending = this.dirty;
    this.stopRecording(true);
    this.stopTimers();
    if (pending) void this.flushSave();
    super.disconnectedCallback();
  }

  /** The app shell hides its (Carbon) toasts on this page; the editor shows Spectrum ones. */
  private onToast = (e: CustomEvent<{ message: string; variant: ToastVariant }>) => this.addToast(e.detail, 6000);

  private addToast(toast: Omit<EditorToast, 'id'>, ms: number) {
    const item = { id: this.nextToast++, ...toast };
    this.toasts = [...this.toasts, item];
    window.setTimeout(() => (this.toasts = this.toasts.filter((x) => x.id !== item.id)), ms);
  }

  private dropUndoToasts() {
    if (this.toasts.some((x) => x.undo)) this.toasts = this.toasts.filter((x) => !x.undo);
  }

  // This view is created before its code loads, so the id arrives after connectedCallback.
  willUpdate(changed: Map<string, unknown>) {
    if (changed.has('projectId') && this.projectId) void this.load();
  }

  private stopTimers() {
    this.pause();
    window.clearTimeout(this.saveTimer);
    this.checkTimers.forEach((id) => window.clearTimeout(id));
    this.checkTimers.clear();
    this.pollTimers.forEach((id) => window.clearTimeout(id));
    this.pollTimers.clear();
    window.clearTimeout(this.exportTimer);
    this.players.forEach((el) => el.pause());
    this.players.clear();
  }

  private async load() {
    this.stopTimers();
    this.history.clear();
    this.dropUndoToasts();
    this.latexErrors = {};
    this.jobs = {};
    this.renderedFrom = {};
    this.dirty = false;
    this.saveState = 'idle';
    this.loadError = '';
    this.selection = null;
    this.time = 0;
    this.view = 'instant';
    this.errorOpen = false;
    this.assets = [];
    this.exportJob = null;
    try {
      this.project = await api.project(this.projectId);
      this.doc = structuredClone(this.project.document);
      this.slideIndex = 0;
    } catch (e) {
      this.loadError = errorMessage(e);
      return;
    }
    const id = this.project.id;
    const here = () => this.project?.id === id; // or another project was opened meanwhile
    await Promise.all([
      api.assets(id).then((assets) => {
        // Files sent while the list was on its way are kept.
        if (here()) this.assets = [...assets, ...this.assets.filter((a) => !assets.some((b) => b.id === a.id))];
      }).catch(() => {}),
      api.latestExport(id).then((latest) => {
        if (latest && here()) this.trackExport(latest);
      }).catch(() => {}),
    ]);
  }

  /** Files of this project: those listed, and those it uses already (the list may still be loading). */
  private knownAssets(): Set<string> {
    const used = (this.doc?.slides ?? []).flatMap((s) => [
      ...s.audio.map((c) => c.asset),
      ...s.objects.flatMap((o) => (o.type === 'image' ? [o.asset] : [])),
    ]);
    return new Set([...this.assets.map((a) => a.id), ...used]);
  }

  private get canEdit(): boolean {
    return !!this.project?.is_owner;
  }

  private get slide(): Slide | undefined {
    return this.doc?.slides[this.slideIndex];
  }

  // ---- editing --------------------------------------------------------------

  /**
   * Change the document through a draft copy; edits with the same key (typing, dragging a
   * value) merge into one undo step. An empty key never merges: each deletion, paste or move is its own step.
   * When nothing changed in the end: no undo step, no save, and the undo message stays.
   */
  private mutate(key: string, fn: (doc: ProjectDocument, slide: Slide) => void) {
    if (!this.doc || !this.canEdit || this.saveState === 'stale') return;
    const prev = this.doc;
    const next = structuredClone(prev);
    const slide = next.slides[this.slideIndex];
    fn(next, slide);
    for (const s of next.slides) fitDuration(s);
    if (JSON.stringify(next) === JSON.stringify(prev)) return;
    this.history.record(prev, key && `${slide?.id}:${key}`); // objects of two slides may share an id
    this.dropUndoToasts();
    this.doc = next;
    this.scheduleSave();
  }

  /** A recording belongs to the slide shown: the slide list and the history stay put until it ends. */
  private lockedByRecording(): boolean {
    if (this.recording) toast(t('recording_locked'), 'info');
    return this.recording;
  }

  private undo() {
    if (!this.doc || !this.canEdit || this.lockedByRecording()) return;
    const prev = this.history.undo(this.doc);
    if (prev) this.restore(prev);
  }

  private redo() {
    if (!this.doc || !this.canEdit || this.lockedByRecording()) return;
    const next = this.history.redo(this.doc);
    if (next) this.restore(next);
  }

  /** Show another version of the document (undo, redo): on the slides it brings back, or else on the same slide. */
  private restore(doc: ProjectDocument) {
    const before = new Set(this.doc?.slides.map((s) => s.id));
    const current = this.slide?.id;
    const back = doc.slides.filter((s) => !before.has(s.id)).map((s) => s.id);
    this.dropUndoToasts();
    this.doc = doc;
    const same = doc.slides.findIndex((s) => s.id === current);
    this.slideIndex = same >= 0 ? same : Math.min(this.slideIndex, doc.slides.length - 1);
    this.selectedSlides = [doc.slides[this.slideIndex].id];
    if (back.length) {
      this.selectSlide(doc.slides.findIndex((s) => s.id === back[0]));
      this.selectedSlides = back;
      this.revealSlide();
    } else if (same < 0) {
      this.selectSlide(this.slideIndex); // the slide shown is gone: start the next one afresh
    }
    this.scheduleSave();
  }

  /** Scroll the slide list to the current slide. */
  private revealSlide() {
    void this.updateComplete.then(() =>
      this.shadowRoot?.querySelector('.slide-btn[aria-current="true"]')?.scrollIntoView({ block: 'nearest' }),
    );
  }

  private selectSlide(i: number) {
    if (this.recording) return; // the recording belongs to the slide shown
    this.pause();
    this.slideIndex = i;
    this.selectedSlides = this.doc?.slides[i] ? [this.doc.slides[i].id] : [];
    this.selection = null;
    this.time = 0;
    this.errorOpen = false;
  }

  /** Click in the slide list: alone, with Ctrl (add/remove one) or with Shift (a range). */
  private clickSlide(e: MouseEvent, i: number) {
    if (this.recording) return; // the recording belongs to the slide shown
    const slides = this.doc!.slides;
    const id = slides[i].id;
    if (e.shiftKey) {
      const [a, b] = [Math.min(this.slideIndex, i), Math.max(this.slideIndex, i)];
      const range = slides.slice(a, b + 1).map((s) => s.id);
      this.selectSlide(i);
      this.selectedSlides = range;
    } else if (e.ctrlKey || e.metaKey) {
      const chosen = this.chosenSlides().map((s) => s.id);
      if (chosen.includes(id) && chosen.length > 1) {
        const rest = chosen.filter((x) => x !== id);
        if (i === this.slideIndex) this.selectSlide(slides.findIndex((s) => s.id === rest[0]));
        this.selectedSlides = rest;
      } else {
        this.selectSlide(i);
        this.selectedSlides = [...chosen.filter((x) => x !== id), id];
      }
    } else {
      this.selectSlide(i);
    }
  }

  /** Selected slides in document order (at least the current one). */
  private chosenSlides(): Slide[] {
    const slides = this.doc?.slides ?? [];
    const ids = new Set(this.selectedSlides);
    const out = slides.filter((s) => ids.has(s.id));
    const current = slides[this.slideIndex];
    return out.length ? out : current ? [current] : [];
  }

  private addSlide() {
    if (!this.doc || this.doc.slides.length >= MAX_SLIDES || this.lockedByRecording()) return;
    const at = this.slideIndex + 1;
    this.mutate('', (d) => d.slides.splice(at, 0, newSlide()));
    this.selectSlide(at);
  }

  private duplicateSlide() {
    if (!this.doc) return;
    this.insertSlides(this.chosenSlides());
  }

  /** Put copies of slides after the last selected one and select them. */
  private insertSlides(source: Slide[]) {
    if (!this.doc || !this.canEdit || !source.length || this.lockedByRecording()) return;
    if (this.doc.slides.length + source.length > MAX_SLIDES) {
      toast(t('too_many_slides', { max: MAX_SLIDES }), 'negative');
      return;
    }
    const { slides, dropped } = cloneSlides(source, this.knownAssets());
    const chosen = new Set(this.chosenSlides().map((s) => s.id));
    const last = this.doc.slides.reduce((m, s, i) => (chosen.has(s.id) ? i : m), this.slideIndex);
    const at = last + 1;
    this.mutate('', (d) => d.slides.splice(at, 0, ...slides));
    this.selectSlide(at);
    this.selectedSlides = slides.map((s) => s.id);
    // Pasted LaTeX is checked like typed LaTeX.
    for (const s of slides) for (const o of s.objects) this.checkLatex(s.id, o.id, o.type, objectSource(o));
    if (dropped) toast(t('paste_files_dropped'), 'info');
  }

  private moveSlide(by: -1 | 1) {
    const from = this.slideIndex;
    const to = from + by;
    if (!this.doc || to < 0 || to >= this.doc.slides.length || this.lockedByRecording()) return;
    this.mutate('', (d) => {
      const [s] = d.slides.splice(from, 1);
      d.slides.splice(to, 0, s);
    });
    this.slideIndex = to;
  }

  /** Delete the selected slides (a project keeps at least one). */
  private deleteSlide() {
    if (!this.doc || this.lockedByRecording()) return;
    const gone = new Set(this.chosenSlides().map((s) => s.id));
    if (gone.size >= this.doc.slides.length) {
      toast(t('keep_one_slide'), 'negative');
      return;
    }
    const first = this.doc.slides.findIndex((s) => gone.has(s.id));
    const before = this.doc;
    this.mutate('', (d) => {
      d.slides = d.slides.filter((s) => !gone.has(s.id));
    });
    if (this.doc === before) return; // not editable now
    this.selectSlide(Math.max(0, Math.min(first - 1, this.doc.slides.length - 1)));
    const message = gone.size > 1 ? t('slides_deleted', { n: gone.size }) : t('slide_deleted');
    this.addToast({ message, variant: 'info', undo: true }, 10000);
  }

  /** Add a formula or text (at a point of the frame, or the centre) with an entrance at the playhead. */
  private addObject(kind: ObjectKind, at?: { x: number; y: number }, sample?: string): string {
    const slide = this.slide;
    if (!slide || !this.canEdit) return '';
    if (slide.objects.length >= MAX_OBJECTS || slide.timeline.length >= MAX_ITEMS) {
      toast(t('slide_full'), 'negative');
      return '';
    }
    const time = Math.min(this.time, MAX_SLIDE_SECONDS - 2);
    let id = '';
    this.mutate('', (_d, s) => {
      const obj =
        kind === 'math' ? newMath(s, sample) : kind === 'figure' ? newFigure(s, sample) : newText(s, this.doc!.settings.aspect, sample);
      if (at) obj.position = [at.x, at.y];
      s.objects.push(obj);
      id = obj.id;
      s.timeline.push(newItem(s, obj.id, entranceFor(kind), time));
    });
    if (id) {
      this.focusArea = 'stage';
      this.selection = { kind: 'object', id };
    }
    return id;
  }

  /** Add an object and open its in-place editor with the sample selected, so typing replaces it. */
  private async addAndEdit(kind: ObjectKind, at?: { x: number; y: number }) {
    if (this.view === 'video') this.view = 'instant';
    const sample = kind === 'math' ? 'x^2' : kind === 'figure' ? FIGURE_SAMPLE : t('new_text_sample');
    const id = this.addObject(kind, at, sample);
    if (!id) return;
    await this.updateComplete;
    // A figure's sample is a starting point to edit, not a placeholder to type over.
    this.stage?.startEditing(id, kind !== 'figure');
  }

  private get stage(): EditorStage | null {
    return this.renderRoot.querySelector('editor-stage');
  }

  /** Objects of the slide chosen on the canvas, or through one of their effects in the timeline. */
  private selectedObjectIds(): string[] {
    const sel = this.selection;
    const slide = this.slide;
    if (!sel || !slide || sel.kind === 'clip') return [];
    const ids =
      sel.kind === 'objects' ? sel.ids : [sel.kind === 'object' ? sel.id : slide.timeline.find((a) => a.id === sel.id)?.target];
    return slide.objects.filter((o) => ids.includes(o.id)).map((o) => o.id);
  }

  /** Ctrl+click on an object: add it to the selection, or take it out. */
  private toggleObject(id: string) {
    if (!this.slide?.objects.some((o) => o.id === id)) return;
    const ids = this.selectedObjectIds();
    this.selection = objectSelection(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  }

  private addEffect(objectId: string, effect: string) {
    const slide = this.slide;
    if (!slide || slide.timeline.length >= MAX_ITEMS || !(effect in EFFECTS)) return;
    const at = Math.min(this.time, MAX_SLIDE_SECONDS - 2);
    let id = '';
    this.mutate('', (_d, s) => {
      const item = newItem(s, objectId, effect, at);
      if (item.start + item.duration > MAX_SLIDE_SECONDS) return;
      if (EFFECTS[effect] === 'transform' && !item.params.into) return; // nothing it could become
      s.timeline.push(item);
      if (item.params.into) setTransformInto(s, item, item.params.into);
      id = item.id;
    });
    if (id) {
      this.focusArea = 'stage';
      this.selection = { kind: 'item', id };
    }
  }

  /** Delete objects of the slide, in one undo step. */
  private deleteObjects(ids: string[]) {
    const slideId = this.slide?.id;
    const gone = new Set(ids);
    if (gone.size) {
      this.mutate('', (_d, s) => {
        s.objects = s.objects.filter((o) => !gone.has(o.id));
        // Their effects go, and so do the transforms that turned another object into one of them.
        s.timeline = s.timeline.filter((a) => !gone.has(a.target) && !(a.params?.into && gone.has(a.params.into)));
      });
      const keys = new Set(ids.map((id) => `${slideId}:${id}`));
      this.latexErrors = Object.fromEntries(Object.entries(this.latexErrors).filter(([k]) => !keys.has(k)));
    }
    this.selection = null;
  }

  private deleteItem(id: string) {
    const target = this.slide?.timeline.find((a) => a.id === id)?.target;
    this.mutate('', (_d, s) => {
      s.timeline = s.timeline.filter((a) => a.id !== id);
    });
    this.selection = target ? { kind: 'object', id: target } : null;
  }

  private deleteSelection() {
    const sel = this.selection;
    if (!sel) return;
    if (sel.kind === 'object' || sel.kind === 'objects') this.deleteObjects(this.selectedObjectIds());
    else if (sel.kind === 'clip') this.deleteClip(sel.id);
    else this.deleteItem(sel.id);
  }

  // ---- copy and paste ------------------------------------------------------------

  /** What Ctrl+C would copy now: the selected slides (slide list) or the selected objects (canvas). */
  private currentClip(): Clip | null {
    const slide = this.slide;
    if (!slide) return null;
    if (this.focusArea === 'slides') return { kind: 'slides', slides: structuredClone(this.chosenSlides()) };
    const ids = this.selectedObjectIds();
    return ids.length ? copyObjects(slide, ids) : null;
  }

  /** Copy and paste are left to the browser in text fields and when text is selected on the page. */
  private nativeClipboard(e: ClipboardEvent): boolean {
    return isTyping(e) || !!window.getSelection()?.toString() || !!this.menu || !this.doc;
  }

  private onCopy = (e: ClipboardEvent) => {
    if (this.nativeClipboard(e)) return;
    const clip = this.currentClip();
    if (!clip) return;
    e.preventDefault();
    writeClip(e, clip);
  };

  private onCut = (e: ClipboardEvent) => {
    if (this.nativeClipboard(e) || !this.canEdit) return;
    const clip = this.currentClip();
    if (!clip) return;
    e.preventDefault();
    writeClip(e, clip);
    this.removeClipSource(clip);
  };

  private onPaste = (e: ClipboardEvent) => {
    if (this.nativeClipboard(e) || !this.canEdit) return;
    const clip = readClip(e);
    // A screenshot, or a picture copied elsewhere. Copied text can bring a picture of itself: the text wins.
    const images = clip ? [] : imagesIn(e.clipboardData);
    if (images.length) {
      e.preventDefault();
      this.addImages(images);
      return;
    }
    if (!clip) return;
    e.preventDefault();
    this.paste(clip);
  };

  private removeClipSource(clip: Clip) {
    if (clip.kind === 'slides') this.deleteSlide();
    else this.deleteObjects(clip.objects.map((o) => o.id));
  }

  /** Copy from a menu: same as Ctrl+C, without a clipboard event. */
  private copyNow(cut = false) {
    const clip = this.currentClip();
    if (!clip) return;
    rememberClip(clip);
    if (cut && this.canEdit) this.removeClipSource(clip);
  }

  /** Paste from a menu: the last copy made here, or else the text on the system clipboard. */
  private async pasteNow(at?: { x: number; y: number }) {
    const clip = memoryClip();
    if (clip) {
      this.paste(clip, at);
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) this.paste({ kind: 'text', text }, at);
      else toast(t('paste_empty'), 'info');
    } catch {
      toast(t('paste_use_keys'), 'info');
    }
  }

  /**
   * Slides go after the selected ones (whatever was clicked last), objects and text
   * onto the current slide (at `at` when given: the first object lands there).
   */
  private paste(clip: Clip | { kind: 'text'; text: string }, at?: { x: number; y: number }) {
    const slide = this.slide;
    if (!slide || !this.doc) return;
    if (clip.kind === 'slides') {
      this.insertSlides(clip.slides);
      return;
    }
    if (clip.kind === 'objects') {
      const known = withoutForeignPictures(clip, this.knownAssets());
      if (known.objects.length < clip.objects.length) toast(t('paste_files_dropped'), 'info');
      if (!known.objects.length) return;
      clip = known;
    }
    const aspect = this.doc.settings.aspect;
    const limits = { objects: MAX_OBJECTS, items: MAX_ITEMS };
    let added: string[] | null = null;
    const time = Math.min(this.time, MAX_SLIDE_SECONDS - 2);
    this.mutate('', (_d, s) => {
      if (clip.kind === 'text') {
        if (s.objects.length >= limits.objects || s.timeline.length >= limits.items) return;
        const obj = objectFromText(s, aspect, clip.text);
        if (at) obj.position = [at.x, at.y];
        s.objects.push(obj);
        s.timeline.push(newItem(s, obj.id, entranceFor(obj.type), time));
        added = [obj.id];
        return;
      }
      added = pasteObjects(s, clip, aspect, limits);
      if (added?.length && at) {
        // Move the pasted group so its first object sits at the clicked point (or as near as the group fits).
        const pasted = s.objects.filter((o) => added!.includes(o.id));
        const [x0, y0] = pasted[0].position;
        const shift = groupShift(pasted, at.x - x0, at.y - y0, aspect);
        for (const o of pasted) o.position = shift(o.position);
      }
    });
    const ids = added as string[] | null;
    if (!ids?.length) {
      toast(t('slide_full'), 'negative');
      return;
    }
    if (this.view === 'video') this.view = 'instant';
    this.focusArea = 'stage';
    this.selection = objectSelection(ids);
    // Pasted LaTeX is checked like typed LaTeX.
    const current = this.slide!;
    for (const o of current.objects.filter((x) => ids.includes(x.id))) {
      this.checkLatex(current.id, o.id, o.type, objectSource(o));
    }
  }

  /** Ctrl+D: copies of the selected slides, or of the selected objects on the same slide. */
  private duplicateSelection() {
    if (!this.canEdit) return;
    if (this.focusArea === 'slides') {
      this.duplicateSlide();
      return;
    }
    const clip = this.currentClip();
    if (clip) this.paste(clip);
  }

  // ---- right-click menus ------------------------------------------------------------

  private openMenu(x: number, y: number, items: MenuItems) {
    this.pause();
    this.menu = { x, y, items };
  }

  private slideMenu(e: MouseEvent, i: number) {
    e.preventDefault();
    this.focusArea = 'slides';
    const slides = this.doc!.slides;
    if (!this.chosenSlides().some((s) => s.id === slides[i].id)) this.selectSlide(i);
    const n = this.chosenSlides().length;
    const edit = this.canEdit;
    const items: MenuItems = edit
      ? [
          { label: t('add_slide'), run: () => this.addSlide(), disabled: slides.length >= MAX_SLIDES },
          { label: n > 1 ? t('menu_duplicate_n', { n }) : t('duplicate_slide'), keys: 'Ctrl+D', run: () => this.duplicateSlide(),
            disabled: slides.length + n > MAX_SLIDES },
          null,
          { label: t('menu_copy'), keys: 'Ctrl+C', run: () => this.copyNow() },
          { label: t('menu_cut'), keys: 'Ctrl+X', run: () => this.copyNow(true), disabled: n >= slides.length },
          { label: t('menu_paste_after'), keys: 'Ctrl+V', run: () => void this.pasteNow(), disabled: memoryClip()?.kind !== 'slides' },
          null,
          { label: t('move_slide_up'), run: () => this.moveSlide(-1), disabled: n > 1 || this.slideIndex === 0 },
          { label: t('move_slide_down'), run: () => this.moveSlide(1), disabled: n > 1 || this.slideIndex >= slides.length - 1 },
          null,
          { label: n > 1 ? t('menu_delete_n', { n }) : t('remove_slide'), keys: t('key_delete'), danger: true,
            run: () => this.deleteSlide(), disabled: n >= slides.length },
        ]
      : [{ label: t('menu_copy'), keys: 'Ctrl+C', run: () => this.copyNow() }];
    this.openMenu(e.clientX, e.clientY, items);
  }

  private objectMenu(id: string, x: number, y: number) {
    this.focusArea = 'stage';
    const obj = this.slide?.objects.find((o) => o.id === id);
    if (!obj) return;
    const ids = this.selectedObjectIds();
    const n = ids.length;
    const editLabel = obj.type === 'math' ? 'menu_edit_formula' : obj.type === 'figure' ? 'menu_edit_figure' : 'menu_edit_text';
    const edit: MenuItems =
      n > 1 || obj.type === 'image' ? [] : [{ label: t(editLabel), keys: t('key_dblclick'), run: () => this.stage?.startEditing(id) }, null];
    const items: MenuItems = this.canEdit
      ? [
          ...edit,
          { label: t('menu_copy'), keys: 'Ctrl+C', run: () => this.copyNow() },
          { label: t('menu_cut'), keys: 'Ctrl+X', run: () => this.copyNow(true) },
          { label: t('menu_paste'), keys: 'Ctrl+V', run: () => void this.pasteNow() },
          { label: n > 1 ? t('menu_duplicate_objects', { n }) : t('menu_duplicate'), keys: 'Ctrl+D', run: () => this.duplicateSelection() },
          null,
          ...(n === 1 && this.slide!.objects.some((o) => o.type === 'image')
            ? [
                { label: t('to_front'), run: () => this.arrange(id, 'front') },
                { label: t('to_back'), run: () => this.arrange(id, 'back') },
                null,
              ]
            : []),
          { label: n > 1 ? t('delete_objects', { n }) : t('delete'), keys: t('key_delete'), danger: true,
            run: () => this.deleteObjects(n > 1 ? ids : [id]) },
        ]
      : [{ label: t('menu_copy'), keys: 'Ctrl+C', run: () => this.copyNow() }];
    this.openMenu(x, y, items);
  }

  private stageMenu(at: { x: number; y: number }, cx: number, cy: number) {
    this.focusArea = 'stage';
    if (!this.canEdit) return;
    this.openMenu(cx, cy, [
      { label: t('menu_add_text_here'), keys: t('key_dblclick'), run: () => void this.addAndEdit('text', at) },
      { label: t('menu_add_formula_here'), run: () => void this.addAndEdit('math', at) },
      { label: t('menu_add_figure_here'), run: () => void this.addAndEdit('figure', at) },
      { label: t('menu_add_image_here'), run: () => this.pickImages(at), disabled: this.addingImages },
      null,
      { label: t('menu_paste_here'), keys: 'Ctrl+V', run: () => void this.pasteNow(at) },
    ]);
  }

  // ---- pictures ----------------------------------------------------------------

  /** Resolves when every picture chosen so far is on its slide. */
  private imageQueue: Promise<void> = Promise.resolve();
  private imageBatches = 0;

  /** Upload pictures and put them on the slide shown now, at the time shown now (the user may move on meanwhile). */
  private addImages(files: File[], at = { x: 0, y: 0 }) {
    const project = this.project;
    const slideId = this.slide?.id;
    if (!project || !slideId || !this.canEdit) return;
    const time = Math.min(this.time, MAX_SLIDE_SECONDS - 2);
    this.imageBatches += 1;
    this.addingImages = true;
    this.imageQueue = this.imageQueue
      .then(() => this.sendImages(files, project.id, slideId, time, at))
      .catch((e) => toast(errorMessage(e), 'negative'))
      .then(() => {
        this.imageBatches -= 1;
        this.addingImages = this.imageBatches > 0;
      });
  }

  private async sendImages(files: File[], projectId: string, slideId: string, time: number, at: { x: number; y: number }) {
    const failed = new Map<string, string[]>(); // what went wrong -> the files
    let placed = 0;
    for (const file of files) {
      if (this.project?.id !== projectId) return; // another project was opened meanwhile
      const name = file.name || t('image_object');
      try {
        if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, 'file_too_large', null);
        const asset = await api.uploadImage(projectId, file, name);
        if (this.project?.id !== projectId) return;
        this.assets = [...this.assets, asset];
        // Several at once: each a little lower and to the right, so that all can be seen.
        if (!this.placeImage(slideId, asset, time, { x: at.x + placed * 0.4, y: at.y - placed * 0.4 })) break;
        placed += 1;
      } catch (e) {
        const why = errorMessage(e);
        failed.set(why, [...(failed.get(why) ?? []), name]);
      }
    }
    for (const [why, names] of failed) toast(files.length > 1 ? `${why} (${names.join(', ')})` : why, 'negative');
  }

  private placeImage(slideId: string, asset: Asset, time: number, at: { x: number; y: number }): boolean {
    let id = '';
    let full = false;
    this.mutate('', (d) => {
      const s = d.slides.find((x) => x.id === slideId);
      if (!s) return;
      full = s.objects.length >= MAX_OBJECTS || s.timeline.length >= MAX_ITEMS;
      if (full) return;
      const obj = newImage(s, asset);
      const { x, y } = centreLimits(d.settings.aspect);
      const near = (v: number, limit: number) => Math.round(Math.min(limit, Math.max(-limit, v)) * 10) / 10;
      obj.position = [near(at.x, x), near(at.y, y)];
      s.objects.push(obj);
      s.timeline.push(newItem(s, obj.id, entranceFor('image'), time));
      id = obj.id;
    });
    if (full) toast(t('slide_full'), 'negative');
    if (id && this.slide?.id === slideId) {
      if (this.view === 'video') this.view = 'instant';
      this.focusArea = 'stage';
      this.selection = { kind: 'object', id };
    }
    return !!id;
  }

  private imagesAt: { x: number; y: number } | undefined;

  private pickImages(at?: { x: number; y: number }) {
    this.imagesAt = at;
    (this.renderRoot.querySelector('#image-file') as HTMLInputElement | null)?.click();
  }

  private onImageFiles(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) this.addImages(files, this.imagesAt);
  }

  /** Pictures dropped on the canvas from the computer land where they are dropped. */
  private onDragOver(e: DragEvent) {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = this.canEdit ? 'copy' : 'none';
  }

  private onDrop(e: DragEvent) {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault(); // or the browser would leave the editor to show the file
    if (!this.canEdit) return;
    const files = imagesIn(e.dataTransfer);
    if (files.length) this.addImages(files, this.stage?.toManim(e.clientX, e.clientY));
    else toast(t('err_image_unreadable'), 'negative');
  }

  /** Objects are painted in the slide's order: the last one is in front. */
  private arrange(id: string, to: 'front' | 'back') {
    this.mutate('', (_d, s) => {
      const obj = s.objects.find((o) => o.id === id);
      if (!obj) return;
      const rest = s.objects.filter((o) => o.id !== id);
      s.objects = to === 'front' ? [...rest, obj] : [obj, ...rest];
    });
  }

  /** The line that ends the slide was moved. */
  private setSlideEnd(end: number | 'auto', key: string) {
    if (end !== 'auto' && !Number.isFinite(end)) return;
    this.mutate(key, (_d, s) => {
      if (end === 'auto') {
        s.duration = 'auto';
        return;
      }
      const next = clampSlideEnd(s, end);
      if (Math.abs(next - slideLength(s)) > 1e-6) s.duration = next;
    });
    if (this.time > this.length) this.seek(this.length);
  }

  // ---- audio clips -------------------------------------------------------------

  private assetSeconds(assetId: string): number {
    return this.assets.find((a) => a.id === assetId)?.duration ?? MAX_SLIDE_SECONDS;
  }

  private moveClip(id: string, start: number, key: string) {
    if (!Number.isFinite(start)) return;
    this.mutate(key, (_d, s) => {
      const c = s.audio.find((x) => x.id === id);
      if (c) c.start = clampClipStart(c, start);
    });
  }

  private resizeClip(id: string, duration: number, key: string) {
    if (!Number.isFinite(duration)) return;
    this.mutate(key, (_d, s) => {
      const c = s.audio.find((x) => x.id === id);
      if (c) c.duration = clampClipDuration(c, duration, this.assetSeconds(c.asset));
    });
  }

  private trimClip(id: string, trim: number, key: string) {
    if (!Number.isFinite(trim)) return;
    this.mutate(key, (_d, s) => {
      const c = s.audio.find((x) => x.id === id);
      if (!c) return;
      const seconds = this.assetSeconds(c.asset);
      c.trim = clampTrim(c, trim, seconds);
      c.duration = clampClipDuration(c, c.duration, seconds);
    });
  }

  private deleteClip(id: string) {
    this.mutate('', (_d, s) => {
      s.audio = s.audio.filter((c) => c.id !== id);
    });
    this.selection = null;
    this.syncAudio();
  }

  /** Place an audio file of the project on a slide (by id: the user may have moved on). */
  private placeClip(slideId: string, asset: Asset, at: number) {
    let id = '';
    this.mutate('', (d) => {
      const s = d.slides.find((x) => x.id === slideId);
      if (!s || s.audio.length >= MAX_AUDIO_CLIPS) return;
      const clip = newClip(s, asset.id, asset.duration, at);
      s.audio.push(clip);
      id = clip.id;
    });
    if (!id) {
      toast(t('err_generic'), 'negative');
      return;
    }
    if (this.slide?.id === slideId) this.selection = { kind: 'clip', id };
  }

  private async uploadAudio(file: Blob, name: string, slideId: string, at: number) {
    if (!this.project) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      toast(t('err_file_too_large'), 'negative');
      return;
    }
    this.uploading = true;
    try {
      const asset = await api.uploadAsset(this.project.id, file, name);
      this.assets = [...this.assets, asset];
      this.placeClip(slideId, asset, at);
    } catch (e) {
      toast(errorMessage(e), 'negative');
    } finally {
      this.uploading = false;
    }
  }

  private pickAudio() {
    (this.renderRoot.querySelector('#audio-file') as HTMLInputElement | null)?.click();
  }

  private onAudioFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file && this.slide) void this.uploadAudio(file, file.name, this.slide.id, this.time);
  }

  private async startRecording() {
    const slide = this.slide;
    if (!slide || this.recording || this.uploading) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast(t('mic_unsupported'), 'negative');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      toast(t('mic_denied'), 'negative');
      return;
    }
    // The browser may have asked for permission for a while: the slide or the page can have changed.
    if (!this.isConnected || this.recording || this.slide?.id !== slide.id) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const at = this.time >= this.length - 1e-3 ? 0 : this.time;
    const slideId = slide.id;
    const slideNo = this.slideIndex + 1;
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (ev) => {
      if (ev.data.size) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      if (recorder.state === 'inactive' && (recorder as MediaRecorder & { discard?: boolean }).discard) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      const stamp = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if (blob.size) void this.uploadAudio(blob, `Voix diapo ${slideNo} ${stamp}`, slideId, at);
    };
    this.recorder = recorder;
    recorder.start(1000);
    this.recording = true;
    this.recordElapsed = 0;
    const began = performance.now();
    this.recordTimer = window.setInterval(() => (this.recordElapsed = (performance.now() - began) / 1000), 250);
    // The slide plays while you speak, so the voice follows the animation.
    this.seek(at);
    this.play();
  }

  /** Stop recording; `discard` drops it (when leaving the editor). */
  private stopRecording(discard = false) {
    const recorder = this.recorder;
    if (!recorder) return;
    window.clearInterval(this.recordTimer);
    this.recorder = null;
    this.recording = false;
    this.pause();
    (recorder as MediaRecorder & { discard?: boolean }).discard = discard;
    if (recorder.state !== 'inactive') recorder.stop();
  }

  // ---- export ---------------------------------------------------------------------

  private async exportVideo() {
    if (!this.project || isActive(this.exportJob)) return;
    const id = this.project.id;
    await this.imageQueue; // pictures on their way belong in the video
    if (this.project?.id !== id || isActive(this.exportJob)) return;
    await this.flushSave();
    if (this.saveState === 'invalid' || this.saveState === 'stale' || this.saveState === 'error') {
      toast(t('fix_before_render'), 'negative');
      return;
    }
    try {
      this.trackExport(await api.exportProject(this.project.id, this.exportRes));
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  private trackExport(job: RenderJob) {
    if (!this.isConnected) return;
    const before = this.exportJob;
    this.exportJob = job;
    window.clearTimeout(this.exportTimer);
    if (before?.id === job.id && before.status !== job.status) {
      if (job.status === 'done') toast(t('export_done'), 'positive');
      if (job.status === 'failed') toast(t('export_failed'), 'negative');
    }
    if (!isActive(job)) return;
    this.exportTimer = window.setTimeout(async () => {
      let next = job;
      try {
        next = await api.renderStatus(job.id);
      } catch {
        /* retry on the next tick */
      }
      if (this.exportJob?.id === job.id) this.trackExport(next);
    }, EXPORT_POLL_MS);
  }

  private async cancelExport() {
    const job = this.exportJob;
    if (!job) return;
    try {
      this.trackExport(await api.cancelRender(job.id));
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  private moveItem(id: string, start: number, key: string) {
    if (!Number.isFinite(start)) return;
    this.mutate(key, (_d, s) => {
      const a = s.timeline.find((x) => x.id === id);
      if (a) a.start = clampStart(s, a, start);
    });
  }

  private resizeItem(id: string, duration: number, key: string) {
    if (!Number.isFinite(duration)) return;
    this.mutate(key, (_d, s) => {
      const a = s.timeline.find((x) => x.id === id);
      if (a) a.duration = clampDuration(s, a, duration);
    });
  }

  /** Formula or text source typed in the inspector: apply it, then check it on the server. */
  private onLatexInput(objectId: string, value: string, step = false) {
    const slideId = this.slide?.id;
    const kind = this.slide?.objects.find((x) => x.id === objectId)?.type;
    if (!slideId || !kind) return;
    this.mutate(step ? '' : `latex:${objectId}`, (_d, s) => {
      const o = s.objects.find((x) => x.id === objectId);
      if (o?.type === 'math') o.latex = value;
      else if (o?.type === 'text') o.text = value;
      else if (o?.type === 'figure') o.tikz = value;
    });
    this.checkLatex(slideId, objectId, kind, value);
  }

  /** Ask the server whether an object's LaTeX is allowed (shortly after the last change). */
  private checkLatex(slideId: string, objectId: string, kind: ObjectKind, value: string) {
    if (kind === 'image') return;
    const key = `${slideId}:${objectId}`;
    window.clearTimeout(this.checkTimers.get(key));
    this.checkTimers.set(
      key,
      window.setTimeout(async () => {
        this.checkTimers.delete(key);
        const current = () => {
          const o = this.doc?.slides.find((s) => s.id === slideId)?.objects.find((x) => x.id === objectId);
          return o ? objectSource(o) : undefined;
        };
        try {
          const { errors } = await api.checkLatex(value, kind);
          // A newer edit superseded this check. An object that is gone may come back (redo): keep its result.
          if (![value, undefined].includes(current())) return;
          this.latexErrors = { ...this.latexErrors, [key]: { source: value, errors } };
          if (errors.length === 0 && this.saveState === 'invalid') this.scheduleSave();
        } catch {
          if (current() !== value) return;
          // Could not check here: let the server validate on save.
          const { [key]: _dropped, ...rest } = this.latexErrors;
          this.latexErrors = rest;
        }
      }, CHECK_DELAY_MS),
    );
  }

  private slideLatexErrors(slide: Slide): Record<string, LatexError[]> {
    const out: Record<string, LatexError[]> = {};
    for (const o of slide.objects) {
      const check = this.latexErrors[`${slide.id}:${o.id}`];
      if (check?.errors.length && check.source === objectSource(o)) out[o.id] = check.errors;
    }
    return out;
  }

  private async saveMeta(patch: { title?: string; visibility?: Visibility }) {
    await this.flushSave();
    if (!this.project || this.saveState === 'stale') return;
    try {
      this.project = await api.updateProject(this.project.id, { revision: this.project.revision, ...patch });
    } catch (e) {
      this.handleSaveError(e);
    }
  }

  // ---- saving ---------------------------------------------------------------

  private hasLatexErrors(): boolean {
    return (this.doc?.slides ?? []).some((s) => Object.keys(this.slideLatexErrors(s)).length > 0);
  }

  private scheduleSave() {
    this.dirty = true;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.flushSave(), SAVE_DELAY_MS);
  }

  /** Save now if there are unsaved changes; saves never overlap. */
  private async flushSave(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    while (this.saving) await this.saving;
    if (!this.dirty || !this.project || !this.doc || this.saveState === 'stale') return;
    if (this.hasLatexErrors()) {
      this.saveState = 'invalid';
      return;
    }
    this.dirty = false;
    this.saveState = 'saving';
    const doc = this.doc;
    this.saving = (async () => {
      try {
        this.project = await api.updateProject(this.project!.id, { revision: this.project!.revision, document: doc });
        this.saveState = this.dirty ? 'saving' : 'saved';
      } catch (e) {
        this.dirty = true;
        this.handleSaveError(e);
      } finally {
        this.saving = null;
      }
    })();
    await this.saving;
    if (this.dirty && this.saveState === 'saving') await this.flushSave();
  }

  private handleSaveError(e: unknown) {
    if (e instanceof ApiError && e.status === 409) this.saveState = 'stale';
    else if (e instanceof ApiError && e.status === 422) this.saveState = 'invalid';
    else {
      this.saveState = 'error';
      toast(errorMessage(e), 'negative');
    }
  }

  // ---- playback -------------------------------------------------------------

  private get length(): number {
    return this.slide ? slideLength(this.slide) : 1;
  }

  private play() {
    if (this.playing || !this.slide) return;
    if (this.time >= this.length - 1e-3) this.time = 0;
    this.playing = true;
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.tick);
    this.syncAudio();
  }

  private pause() {
    this.playing = false;
    this.playingAll = false;
    cancelAnimationFrame(this.raf);
    this.players.forEach((el) => el.pause());
    this.starting.clear();
  }

  /** Play every slide in order from the first, in the instant preview, with their audio. */
  private playAll() {
    if (this.recording || !this.doc) return;
    if (this.view === 'video') this.view = 'instant';
    this.selectSlide(0);
    this.playingAll = true;
    this.play();
  }

  /** Where the current slide starts in the whole video, and the video's length. */
  private videoClock(): { offset: number; total: number } {
    const slides = this.doc?.slides ?? [];
    let offset = 0;
    slides.slice(0, this.slideIndex).forEach((s) => (offset += slideLength(s)));
    const total = slides.reduce((sum, s) => sum + slideLength(s), 0);
    return { offset, total };
  }

  private tick = (now: number) => {
    const next = this.time + (now - this.lastFrame) / 1000;
    this.lastFrame = now;
    if (next >= this.length) {
      const slides = this.doc?.slides ?? [];
      if (this.playingAll && this.slideIndex < slides.length - 1) {
        // On to the next slide, keeping the time that ran past this one's end.
        const over = next - this.length;
        this.slideIndex += 1;
        this.selectedSlides = [slides[this.slideIndex].id];
        this.selection = null;
        this.time = Math.min(over, 0.1);
        this.syncAudio();
        this.revealSlide();
        this.raf = requestAnimationFrame(this.tick);
        return;
      }
      this.time = this.length;
      this.pause();
      return;
    }
    this.time = next;
    this.syncAudio();
    this.raf = requestAnimationFrame(this.tick);
  };

  /**
   * Keep each clip's <audio> in step with the playhead: playing while the playhead is
   * inside the clip, at file time trim + (time - start). Silent while recording, so the
   * microphone does not pick the clips up again.
   */
  private syncAudio() {
    const slide = this.slide;
    const clips = slide?.audio ?? [];
    for (const [id, el] of this.players) {
      if (!clips.some((c) => c.id === id)) {
        el.pause();
        this.players.delete(id);
      }
    }
    for (const clip of clips) {
      const asset = this.assets.find((a) => a.id === clip.asset);
      const inside =
        this.playing && !this.recording && !!asset && this.time >= clip.start && this.time < clip.start + clip.duration;
      let el = this.players.get(clip.id);
      if (!inside || !asset) {
        if (el && !el.paused) el.pause();
        continue;
      }
      if (!el || el.dataset.src !== asset.url) {
        el?.pause();
        el = new Audio(asset.url);
        el.preload = 'auto';
        el.dataset.src = asset.url;
        this.players.set(clip.id, el);
      }
      el.volume = Math.min(1, clip.volume); // the export applies volumes above 100 %
      const want = clip.trim + (this.time - clip.start);
      if (this.starting.has(clip.id)) continue;
      if (el.paused || Math.abs(el.currentTime - want) > AUDIO_DRIFT_S) el.currentTime = want;
      if (el.paused) {
        this.starting.add(clip.id);
        const player = el;
        void player
          .play()
          .catch(() => undefined)
          .finally(() => this.starting.delete(clip.id));
      }
    }
  }

  private seek(time: number) {
    this.pause();
    this.time = Math.max(0, Math.min(time, MAX_SLIDE_SECONDS));
  }

  private onKey = (e: KeyboardEvent) => {
    if (!this.doc || e.defaultPrevented || this.menu) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && (key === 'z' || key === 'y')) {
      if (isTyping(e)) return; // text fields keep their own undo
      e.preventDefault();
      if (key === 'y' || e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key === 'd' && !isTyping(e)) {
      e.preventDefault(); // not the browser's bookmark
      this.duplicateSelection();
      return;
    }
    if (isTyping(e) || mod || e.altKey) return;
    switch (e.key) {
      case ' ':
        e.preventDefault();
        if (this.recording) this.stopRecording();
        else if (this.playing) this.pause();
        else this.play();
        break;
      case 'Home':
        e.preventDefault();
        this.seek(0);
        break;
      case 'End':
        e.preventDefault();
        this.seek(this.length);
        break;
      case 'Delete':
      case 'Backspace':
        if (!this.canEdit) break;
        if (this.focusArea === 'slides') {
          e.preventDefault();
          this.deleteSlide();
        } else if (this.selection) {
          e.preventDefault();
          this.deleteSelection();
        }
        break;
      case 'Escape':
        if (this.recording) this.stopRecording();
        else this.selection = null;
        break;
    }
  };

  // ---- rendering ------------------------------------------------------------

  private async renderSlide() {
    const id = this.slide?.id;
    await this.imageQueue; // pictures on their way belong in the video
    const slide = this.doc?.slides.find((s) => s.id === id);
    if (!slide || !this.doc) return;
    const sig = signature(this.doc, slide);
    await this.flushSave();
    if (this.saveState === 'invalid' || this.saveState === 'stale' || this.saveState === 'error') {
      toast(t('fix_before_render'), 'negative');
      return;
    }
    try {
      const job = await api.render(this.project!.id, slide.id);
      this.renderedFrom = { ...this.renderedFrom, [slide.id]: sig };
      this.errorOpen = false;
      this.trackJob(slide.id, job);
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  private trackJob(slideId: string, job: RenderJob) {
    if (!this.isConnected) return;
    const before = this.jobs[slideId];
    this.jobs = { ...this.jobs, [slideId]: job };
    window.clearTimeout(this.pollTimers.get(slideId));
    const finished = before?.id !== job.id || before.status !== job.status;
    if (finished && job.status === 'done' && this.slide?.id === slideId) {
      this.view = 'video';
      this.seek(0);
    }
    if (finished && job.status === 'failed' && this.slide?.id === slideId) this.errorOpen = true;
    if (job.status !== 'queued' && job.status !== 'running') return;
    this.pollTimers.set(
      slideId,
      window.setTimeout(async () => {
        let next = job;
        try {
          next = await api.renderStatus(job.id);
        } catch {
          /* keep the last known state and retry on the next tick */
        }
        if (this.jobs[slideId]?.id === job.id) this.trackJob(slideId, next);
      }, POLL_MS),
    );
  }

  private async cancel(job: RenderJob) {
    try {
      this.trackJob(job.slide_id, await api.cancelRender(job.id));
    } catch (e) {
      toast(errorMessage(e), 'negative');
    }
  }

  // ---- view -----------------------------------------------------------------

  private iconButton(label: string, icon: TemplateResult, onClick: () => void, opts: { disabled?: boolean } = {}) {
    return html`<sp-action-button quiet size="s" label=${label} ?disabled=${opts.disabled} @click=${onClick}>
      ${icon}
      <sp-tooltip self-managed placement="top">${label}</sp-tooltip>
    </sp-action-button>`;
  }

  private renderSaveState() {
    switch (this.saveState) {
      case 'saving':
        return html`<span class="muted">${t('saving')}</span>`;
      case 'saved':
        return html`<span class="muted">${t('saved')}</span>`;
      case 'error':
        return html`<span class="error">${t('save_failed')}</span>`;
      case 'invalid':
        return html`<span class="error">${t('save_blocked')}</span>`;
      case 'stale':
        return html`<span class="error">${t('stale')}</span>
          <sp-button size="s" variant="secondary" @click=${() => void this.load()}>${t('reload')}</sp-button>`;
      default:
        return nothing;
    }
  }

  private renderTop(job: RenderJob | undefined) {
    const p = this.project!;
    const busy = !!job && (job.status === 'queued' || job.status === 'running');
    return html`<header class="top">
      <img class="logo" src="/favicon.svg" width="28" height="28" alt="" />
      <sp-action-button quiet href="#/projects" label=${t('back')}>
        <sp-icon-chevron-left slot="icon"></sp-icon-chevron-left>
        <sp-tooltip self-managed placement="bottom">${t('back')}</sp-tooltip>
      </sp-action-button>
      ${this.canEdit
        ? html`<sp-textfield quiet class="title" label=${t('project_title')} .value=${p.title}
              @change=${(e: Event) => {
                const title = (e.target as HTMLInputElement).value.trim();
                if (title && title !== p.title) void this.saveMeta({ title });
              }}></sp-textfield>
            <sp-picker quiet label=${t('visibility')} .value=${p.visibility}
              @change=${(e: Event) => {
                const v = (e.target as HTMLInputElement).value as Visibility;
                if (v !== p.visibility) void this.saveMeta({ visibility: v });
              }}>
              <sp-menu-item value="private">${t('vis_private')}</sp-menu-item>
              <sp-menu-item value="team">${t('vis_team')}</sp-menu-item>
              <sp-menu-item value="team_copy">${t('vis_team_copy')}</sp-menu-item>
            </sp-picker>`
        : html`<h1>${p.title}</h1>
            <sp-badge size="s" variant="neutral">${t('read_only_badge')}</sp-badge>
            <span class="readonly-banner">${t('read_only', { name: p.owner_name })}</span>`}
      <span class="spacer"></span>
      <span class="status">${this.renderSaveState()}</span>
      ${busy
        ? html`<span class="status">
            <sp-progress-circle size="s" indeterminate label=${t('rendering')}></sp-progress-circle>
            <span class="muted">${job!.status === 'queued' ? t('queued', { n: job!.queue_position ?? 0 }) : t('rendering')}</span>
            <sp-action-button quiet size="s" @click=${() => this.cancel(job!)}>${t('cancel')}</sp-action-button>
          </span>`
        : nothing}
      ${this.canEdit
        ? html`<sp-button variant="secondary" treatment="outline" ?disabled=${busy} @click=${() => this.renderSlide()}>
              ${t('render')}</sp-button>
            ${this.renderExport()}`
        : nothing}
    </header>`;
  }

  private renderExport() {
    const job = this.exportJob;
    const active = isActive(job);
    return html`<span class="export">
      ${active
        ? html`<sp-progress-circle size="s" progress=${Math.round((job!.progress ?? 0) * 100)} label=${t('export')}></sp-progress-circle>
            <span class="muted">${t('exporting', { percent: Math.round((job!.progress ?? 0) * 100) })}</span>
            <sp-action-button quiet size="s" @click=${() => this.cancelExport()}>${t('cancel')}</sp-action-button>`
        : nothing}
      ${job?.status === 'done' && job.video_url
        ? html`<sp-button variant="secondary" href=${job.video_url} download>
            <sp-icon-download slot="icon"></sp-icon-download>${t('download')}</sp-button>`
        : nothing}
      ${job?.status === 'failed' ? html`<span class="error" title=${job.error ?? ''}>${t('export_failed')}</span>` : nothing}
      <sp-picker quiet label=${t('export_resolution')} .value=${this.exportRes} ?disabled=${active}
        @change=${(e: Event) => (this.exportRes = (e.target as HTMLInputElement).value as Resolution)}>
        <sp-menu-item value="1080p">1080p</sp-menu-item>
        <sp-menu-item value="720p">720p</sp-menu-item>
      </sp-picker>
      <sp-button variant="accent" ?disabled=${active} @click=${() => this.exportVideo()}>
        <sp-icon-export slot="icon"></sp-icon-export>${t('export')}</sp-button>
    </span>`;
  }

  private renderSlides() {
    const slides = this.doc!.slides;
    return html`<nav class="slides" aria-label=${t('slides')}>
      <div class="panel-head">
        <span>${t('slides')}</span>
        ${this.canEdit
          ? this.iconButton(t('add_slide'), html`<sp-icon-add slot="icon"></sp-icon-add>`, () => this.addSlide(), {
              disabled: slides.length >= MAX_SLIDES,
            })
          : nothing}
      </div>
      <ol class="slide-list" @pointerdown=${() => (this.focusArea = 'slides')}>
        ${slides.map(
          (s, i) => html`<li>
            <button
              class="slide-btn ${this.selectedSlides.includes(s.id) && this.selectedSlides.length > 1 ? 'chosen' : ''}"
              aria-current=${i === this.slideIndex ? 'true' : 'false'}
              aria-pressed=${this.selectedSlides.includes(s.id) ? 'true' : 'false'}
              title=${t('slide_list_hint')}
              @click=${(e: MouseEvent) => this.clickSlide(e, i)}
              @contextmenu=${(e: MouseEvent) => this.slideMenu(e, i)}
            >
              <span class="n">${i + 1}</span>
              <span class="name" dir="auto">${s.title || t('slide_n', { n: i + 1 })}</span>
              <span class="len">${formatTime(slideLength(s))}</span>
            </button>
          </li>`,
        )}
      </ol>
      ${this.canEdit
        ? html`<div class="slide-actions">
            ${this.iconButton(t('move_slide_up'), html`<sp-icon-chevron-up slot="icon"></sp-icon-chevron-up>`, () => this.moveSlide(-1), {
              disabled: this.slideIndex === 0,
            })}
            ${this.iconButton(t('move_slide_down'), html`<sp-icon-chevron-down slot="icon"></sp-icon-chevron-down>`, () => this.moveSlide(1), {
              disabled: this.slideIndex >= slides.length - 1,
            })}
            ${this.iconButton(t('duplicate_slide'), html`<sp-icon-duplicate slot="icon"></sp-icon-duplicate>`, () => this.duplicateSlide(), {
              disabled: slides.length >= MAX_SLIDES,
            })}
            ${this.iconButton(t('remove_slide'), html`<sp-icon-delete slot="icon"></sp-icon-delete>`, () => this.deleteSlide(), {
              disabled: this.chosenSlides().length >= slides.length,
            })}
          </div>`
        : nothing}
    </nav>`;
  }

  private renderStageColumn(slide: Slide, job: RenderJob | undefined) {
    const hasVideo = job?.status === 'done' && !!job.video_url;
    const video = this.view === 'video' && hasVideo ? job!.video_url! : '';
    const outdated = hasVideo && this.renderedFrom[slide.id] !== signature(this.doc!, slide);
    return html`<div class="stage-col">
      <editor-stage
        .slide=${slide}
        .aspect=${this.doc!.settings.aspect}
        .background=${this.doc!.settings.background}
        .time=${this.time}
        .selected=${this.selectedObjectIds()}
        ?readonly=${!this.canEdit}
        .video=${video}
        .videoTime=${this.time}
        .playing=${this.playing}
        .invalid=${Object.keys(this.slideLatexErrors(slide))}
        .assets=${this.assets}
        @dragover=${this.onDragOver}
        @drop=${this.onDrop}
        @pointerdown=${this.focusStage}
        @select-object=${(e: CustomEvent<string>) => (this.selection = e.detail ? { kind: 'object', id: e.detail } : null)}
        @toggle-object=${(e: CustomEvent<{ id: string }>) => this.toggleObject(e.detail.id)}
        @resize-object=${(e: CustomEvent<{ id: string; scale?: number; width?: number }>) =>
          this.mutate('', (_d, s) => {
            const o = s.objects.find((x) => x.id === e.detail.id);
            if (!o) return;
            if (e.detail.scale !== undefined) o.scale = e.detail.scale;
            if (e.detail.width !== undefined && o.type === 'text') o.width = e.detail.width;
          })}
        @latex-input=${(e: CustomEvent<{ objectId: string; value: string; step?: boolean }>) =>
          this.onLatexInput(e.detail.objectId, e.detail.value, e.detail.step)}
        @edit-done=${(e: CustomEvent<{ id: string; empty: boolean }>) => e.detail.empty && this.deleteObjects([e.detail.id])}
        @add-text-at=${(e: CustomEvent<{ x: number; y: number }>) => void this.addAndEdit('text', e.detail)}
        @object-menu=${(e: CustomEvent<{ id: string; clientX: number; clientY: number }>) =>
          this.objectMenu(e.detail.id, e.detail.clientX, e.detail.clientY)}
        @stage-menu=${(e: CustomEvent<{ x: number; y: number; clientX: number; clientY: number }>) =>
          this.stageMenu({ x: e.detail.x, y: e.detail.y }, e.detail.clientX, e.detail.clientY)}
        @move-objects=${(e: CustomEvent<{ id: string; x: number; y: number }[]>) =>
          this.mutate('', (_d, s) => {
            for (const m of e.detail) {
              const o = s.objects.find((x) => x.id === m.id);
              if (o) o.position = [m.x, m.y];
            }
          })}
        @color-object=${(e: CustomEvent<{ id: string; color: string }>) =>
          this.mutate('', (_d, s) => {
            const o = s.objects.find((x) => x.id === e.detail.id);
            if (o) o.color = e.detail.color;
          })}
      ></editor-stage>
      ${this.errorOpen && job?.status === 'failed'
        ? html`<div class="render-error" role="alert">
            <div class="status">
              <span class="error">${t('render_failed')}</span>
              <span class="spacer"></span>
              <sp-action-button quiet size="s" @click=${() => (this.errorOpen = false)}>${t('close')}</sp-action-button>
            </div>
            ${job.error ? html`<pre>${job.error}</pre>` : nothing}
          </div>`
        : nothing}
      <div class="transport">
        ${this.iconButton(t('to_start'), html`<sp-icon-step-backward slot="icon"></sp-icon-step-backward>`, () => this.seek(0))}
        ${this.playing
          ? this.iconButton(t('pause'), html`<sp-icon-pause slot="icon"></sp-icon-pause>`, () => this.pause())
          : this.iconButton(t('play'), html`<sp-icon-play slot="icon"></sp-icon-play>`, () => this.play())}
        ${this.playingAll
          ? html`<span class="clock">${formatTime(this.videoClock().offset + this.time)}
              <span class="total">/ ${formatTime(this.videoClock().total)} · ${t('play_all_slide', {
                n: String(this.slideIndex + 1),
                total: String(this.doc!.slides.length),
              })}</span></span>`
          : html`<span class="clock">${formatTime(this.time)} <span class="total">/ ${formatTime(slideLength(slide))}</span></span>`}
        <sp-action-button quiet size="s" ?selected=${this.playingAll} ?disabled=${this.recording}
          @click=${() => (this.playingAll ? this.pause() : this.playAll())}>
          ${this.playingAll ? html`<sp-icon-pause slot="icon"></sp-icon-pause>` : html`<sp-icon-play slot="icon"></sp-icon-play>`}
          ${this.playingAll ? t('play_all_stop') : t('play_all')}
          <sp-tooltip self-managed placement="top">${t('play_all_hint')}</sp-tooltip>
        </sp-action-button>
        <span class="spacer"></span>
        ${outdated && video ? html`<sp-badge size="s" variant="notice">${t('video_outdated')}</sp-badge>` : nothing}
        <sp-action-group
          size="s"
          selects="single"
          compact
          label=${t('preview')}
          .selected=${[video ? 'video' : 'instant']}
          @change=${(e: Event) => {
            const v = (e.target as HTMLElement & { selected: string[] }).selected[0] as View | undefined;
            if (v && v !== this.view) {
              this.pause();
              this.view = v;
            }
          }}
        >
          <sp-action-button value="instant">${t('instant_preview')}</sp-action-button>
          <sp-action-button value="video" ?disabled=${!hasVideo}>${t('rendered_video')}</sp-action-button>
        </sp-action-group>
      </div>
    </div>`;
  }

  private renderTools(slide: Slide) {
    const full = slide.objects.length >= MAX_OBJECTS || slide.timeline.length >= MAX_ITEMS;
    const zi = ZOOMS.indexOf(this.zoom);
    return html`<div class="tools">
      ${this.canEdit
        ? html`
            <sp-action-button quiet size="s" ?disabled=${full} @click=${() => this.addObject('math')}>
              <sp-icon-text-superscript slot="icon"></sp-icon-text-superscript>${t('add_formula')}
            </sp-action-button>
            <sp-action-button quiet size="s" ?disabled=${full} @click=${() => this.addObject('text')}>
              <sp-icon-text-add slot="icon"></sp-icon-text-add>${t('add_text')}
            </sp-action-button>
            <sp-action-button quiet size="s" ?disabled=${full} @click=${() => void this.addAndEdit('figure')}>
              <sp-icon-shapes slot="icon"></sp-icon-shapes>${t('add_figure')}
            </sp-action-button>
            <sp-action-button quiet size="s" ?disabled=${full || this.addingImages} @click=${() => this.pickImages()}>
              <sp-icon-image slot="icon"></sp-icon-image>${this.addingImages ? t('adding_images') : t('add_image')}
            </sp-action-button>
            <input id="image-file" type="file" accept="image/*" multiple @change=${this.onImageFiles} />
            <sp-divider size="s" vertical></sp-divider>
            <sp-action-button quiet size="s" ?disabled=${this.uploading || this.recording || slide.audio.length >= MAX_AUDIO_CLIPS}
              @click=${() => this.pickAudio()}>
              <sp-icon-import slot="icon"></sp-icon-import>${this.uploading ? t('uploading_audio') : t('import_audio')}
            </sp-action-button>
            <input id="audio-file" type="file" accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.opus,.webm" @change=${this.onAudioFile} />
            <sp-action-button quiet size="s" ?disabled=${this.uploading || slide.audio.length >= MAX_AUDIO_CLIPS}
              @click=${() => (this.recording ? this.stopRecording() : void this.startRecording())}>
              ${this.recording
                ? html`<sp-icon-stop slot="icon"></sp-icon-stop>${t('stop_recording')}`
                : html`<sp-icon-microphone slot="icon"></sp-icon-microphone>${t('record')}`}
            </sp-action-button>
            ${this.assets.some((a) => a.kind === 'audio')
              ? html`<sp-picker quiet size="s" label=${t('reuse_audio')} .value=${''} ?disabled=${slide.audio.length >= MAX_AUDIO_CLIPS}
                  @change=${(e: Event) => {
                    const picker = e.target as HTMLInputElement;
                    const asset = this.assets.find((a) => a.id === picker.value);
                    picker.value = '';
                    if (asset) this.placeClip(slide.id, asset, this.time);
                  }}>
                  ${this.assets.filter((a) => a.kind === 'audio').map((a) => html`<sp-menu-item value=${a.id}>${a.name} (${formatTime(a.duration)})</sp-menu-item>`)}
                </sp-picker>`
              : nothing}
            <sp-divider size="s" vertical></sp-divider>
            ${this.iconButton(t('undo'), html`<sp-icon-undo slot="icon"></sp-icon-undo>`, () => this.undo(), {
              disabled: !this.history.canUndo,
            })}
            ${this.iconButton(t('redo'), html`<sp-icon-redo slot="icon"></sp-icon-redo>`, () => this.redo(), {
              disabled: !this.history.canRedo,
            })}
            ${this.iconButton(t('delete_selection'), html`<sp-icon-delete slot="icon"></sp-icon-delete>`, () => this.deleteSelection(), {
              disabled: !this.selection,
            })}
          `
        : nothing}
      <span class="spacer"></span>
      <span class="muted">${t('timeline_hint')}</span>
      ${this.iconButton(t('zoom_out'), html`<sp-icon-zoom-out slot="icon"></sp-icon-zoom-out>`, () => (this.zoom = ZOOMS[zi - 1]), {
        disabled: zi <= 0,
      })}
      ${this.iconButton(t('zoom_in'), html`<sp-icon-zoom-in slot="icon"></sp-icon-zoom-in>`, () => (this.zoom = ZOOMS[zi + 1]), {
        disabled: zi >= ZOOMS.length - 1,
      })}
    </div>`;
  }

  private renderRecorder(slide: Slide) {
    return html`<aside class="inspector recorder" role="status" aria-live="off">
      <div class="head">
        <span class="dot"></span><span>${t('recording')} ${formatTime(this.recordElapsed)}</span>
        <span class="spacer"></span>
        <sp-button variant="negative" size="s" @click=${() => this.stopRecording()}>
          <sp-icon-stop slot="icon"></sp-icon-stop>${t('stop_recording')}</sp-button>
      </div>
      ${slide.notes ? html`<div class="notes">${slide.notes}</div>` : html`<p class="muted">${t('notes_hint')}</p>`}
    </aside>`;
  }

  private renderInspector(slide: Slide) {
    return html`      <editor-inspector
        @pointerdown=${this.focusStage}
        class="inspector"
        .doc=${this.doc}
        .slide=${slide}
        .selection=${this.selection}
        ?readonly=${!this.canEdit}
        .latexErrors=${this.slideLatexErrors(slide)}
        .assets=${this.assets}
        @clip-move=${(e: CustomEvent<{ id: string; start: number; key: string }>) => this.moveClip(e.detail.id, e.detail.start, e.detail.key)}
        @clip-resize=${(e: CustomEvent<{ id: string; duration: number; key: string }>) =>
          this.resizeClip(e.detail.id, e.detail.duration, e.detail.key)}
        @arrange=${(e: CustomEvent<{ id: string; to: 'front' | 'back' }>) => this.arrange(e.detail.id, e.detail.to)}
        @clip-trim=${(e: CustomEvent<{ id: string; trim: number; key: string }>) => this.trimClip(e.detail.id, e.detail.trim, e.detail.key)}
        @delete-clip=${(e: CustomEvent<{ id: string }>) => this.deleteClip(e.detail.id)}
        @edit=${(e: CustomEvent<DocEdit>) => this.mutate(e.detail.key, e.detail.fn)}
        @latex-input=${(e: CustomEvent<{ objectId: string; value: string; step?: boolean }>) =>
          this.onLatexInput(e.detail.objectId, e.detail.value, e.detail.step)}
        @select=${(e: CustomEvent<Selection>) => (this.selection = e.detail)}
        @add-effect=${(e: CustomEvent<{ objectId: string; effect: string }>) => this.addEffect(e.detail.objectId, e.detail.effect)}
        @delete-objects=${(e: CustomEvent<{ ids: string[] }>) => this.deleteObjects(e.detail.ids)}
        @delete-item=${(e: CustomEvent<{ id: string }>) => this.deleteItem(e.detail.id)}
        @item-move=${(e: CustomEvent<{ id: string; start: number; key: string }>) => this.moveItem(e.detail.id, e.detail.start, e.detail.key)}
        @item-resize=${(e: CustomEvent<{ id: string; duration: number; key: string }>) =>
          this.resizeItem(e.detail.id, e.detail.duration, e.detail.key)}
      ></editor-inspector>`;
  }

  render() {
    const theme = (body: unknown) => html`<sp-theme system="spectrum-two" color="dark" scale="medium">${body}</sp-theme>`;
    if (this.loadError) {
      return theme(html`<div class="center">
        <p class="error">${this.loadError}</p>
        <sp-link href="#/projects">${t('back')}</sp-link>
      </div>`);
    }
    const slide = this.slide;
    if (!this.project || !this.doc || !slide) {
      return theme(html`<div class="center"><sp-progress-circle indeterminate label=${t('loading')}></sp-progress-circle></div>`);
    }
    const job = this.jobs[slide.id];
    return theme(html`
      ${this.renderTop(job)} ${this.renderSlides()} ${this.renderStageColumn(slide, job)}
      ${this.recording ? this.renderRecorder(slide) : this.renderInspector(slide)}
      ${this.renderTools(slide)}
      <editor-timeline
        @pointerdown=${this.focusStage}
        .slide=${slide}
        .time=${this.time}
        .selection=${this.selection}
        .pxPerSec=${this.zoom}
        ?readonly=${!this.canEdit}
        .effectLabel=${(n: string) => t(`effect_${n}` as MessageKey)}
        .emptyLabel=${t('timeline_empty')}
        .audioLabel=${t('audio_track')}
        .assetLabel=${(id: string) => this.assets.find((a) => a.id === id)?.name ?? id}
        @clip-move=${(e: CustomEvent<{ id: string; start: number; key: string }>) => this.moveClip(e.detail.id, e.detail.start, e.detail.key)}
        @clip-resize=${(e: CustomEvent<{ id: string; duration: number; key: string }>) =>
          this.resizeClip(e.detail.id, e.detail.duration, e.detail.key)}
        .endLabel=${t('slide_end_hint')}
        @slide-end=${(e: CustomEvent<{ end: number; key: string }>) => this.setSlideEnd(e.detail.end, e.detail.key)}
        @slide-auto=${() => this.setSlideEnd('auto', '')}
        @seek=${(e: CustomEvent<{ time: number }>) => this.seek(e.detail.time)}
        @select=${(e: CustomEvent<Selection>) => (this.selection = e.detail)}
        @toggle-object=${(e: CustomEvent<{ id: string }>) => this.toggleObject(e.detail.id)}
        @item-move=${(e: CustomEvent<{ id: string; start: number; key: string }>) => this.moveItem(e.detail.id, e.detail.start, e.detail.key)}
        @item-resize=${(e: CustomEvent<{ id: string; duration: number; key: string }>) =>
          this.resizeItem(e.detail.id, e.detail.duration, e.detail.key)}
      ></editor-timeline>
      ${this.menu
        ? html`<editor-context-menu .x=${this.menu.x} .y=${this.menu.y} .items=${this.menu.items}
            @close=${() => (this.menu = null)}></editor-context-menu>`
        : nothing}
      <div class="toasts" role="status" aria-live="polite">
        ${this.toasts.map(
          (x) => html`<sp-toast open variant=${x.variant}
            @close=${() => (this.toasts = this.toasts.filter((y) => y.id !== x.id))}>${x.message}${x.undo
              ? html`<sp-button slot="action" static-color="white" variant="secondary" treatment="outline" size="s"
                  @click=${() => this.undo()}>${t('undo')}</sp-button>`
              : nothing}</sp-toast>`,
        )}
      </div>
    `);
  }
}

customElements.define('editor-view', EditorView);
