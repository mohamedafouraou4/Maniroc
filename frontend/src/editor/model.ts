// Editor model: effect catalogue, Manim rate functions, timeline rules, and the
// instant-preview state of an object at any time. Mirrors backend/maniroc/schema.py
// and backend/maniroc/render/runtime.py.
import type { Aspect, AudioClip, MathObject, Slide, SlideObject, TextObject, TimelineItem } from '../api';

export type Role = 'in' | 'emphasis' | 'out';

export const EFFECTS: Record<string, Role> = {
  Write: 'in',
  Create: 'in',
  FadeIn: 'in',
  GrowFromCenter: 'in',
  DrawBorderThenFill: 'in',
  Indicate: 'emphasis',
  Circumscribe: 'emphasis',
  Flash: 'emphasis',
  Wiggle: 'emphasis',
  FocusOn: 'emphasis',
  ApplyWave: 'emphasis',
  FadeOut: 'out',
  Unwrite: 'out',
  Uncreate: 'out',
  ShrinkToCenter: 'out',
};

export const ROLES: Role[] = ['in', 'emphasis', 'out'];

export function effectsOf(role: Role): string[] {
  return Object.keys(EFFECTS).filter((name) => EFFECTS[name] === role);
}

export const EASINGS = [
  'smooth',
  'linear',
  'rush_into',
  'rush_from',
  'there_and_back',
  'ease_in_out_cubic',
  'ease_in_cubic',
  'ease_out_cubic',
  'ease_out_back',
] as const;

export const SHIFTS = ['none', 'up', 'down', 'left', 'right'] as const;

/** Effects whose parameters the inspector offers. */
export const HAS_SHIFT = new Set(['FadeIn', 'FadeOut']);
export const HAS_COLOR = new Set(['Indicate', 'Circumscribe', 'Flash', 'FocusOn']);
export const HAS_SCALE = new Set(['Indicate', 'Wiggle']);

export const HIGHLIGHT = '#f7d96f'; // Manim's YELLOW, the render default
/** Manim frame size in units: 16:9 is 14.222 × 8, a vertical reel 8 × 14.222. */
export const FRAME_LONG = 14.222;
export const FRAME_SHORT = 8;
export function frameSize(aspect: Aspect): { w: number; h: number } {
  return aspect === '9:16' ? { w: FRAME_SHORT, h: FRAME_LONG } : { w: FRAME_LONG, h: FRAME_SHORT };
}
/** Positions accepted by the server (both axes, both formats). */
export const POS_MAX = 8;
export const TEXT_WIDTH_MIN = 1;
export const TEXT_WIDTH_MAX = 14;
export const MAX_AUDIO_CLIPS = 20;
export const MAX_SLIDE_SECONDS = 600;
export const MIN_DURATION = 0.1;
export const MAX_DURATION = 60;
export const SNAP = 0.1;

export const SWATCHES = ['#ffffff', '#f7d96f', '#fc6255', '#83c167', '#58c4dd', '#9a72ac', '#ff862f', '#888888'];
export const BACKGROUNDS = ['#1e1e1e', '#000000', '#0b1b2b', '#14213d', '#1f2a1f', '#ffffff'];

// ---- ids ------------------------------------------------------------------

export function newId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) {
    const id = `${prefix}${n}`;
    if (!used.has(id)) return id;
  }
}

export function slideIds(slide: Slide): string[] {
  return [...slide.objects.map((o) => o.id), ...slide.timeline.map((a) => a.id), ...slide.audio.map((c) => c.id)];
}

export function randomSlideId(): string {
  return 's' + Math.random().toString(36).slice(2, 10);
}

export function roundTime(t: number): number {
  return Math.round(t * 100) / 100;
}

export function snap(t: number): number {
  return Math.round(t / SNAP) * SNAP;
}

// ---- Manim rate functions (manim/utils/rate_functions.py) ------------------

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function smooth(t: number, inflection = 10): number {
  const error = sigmoid(-inflection / 2);
  return clamp01((sigmoid(inflection * (t - 0.5)) - error) / (1 - 2 * error));
}

export const RATE: Record<string, (t: number) => number> = {
  linear: (t) => t,
  smooth: (t) => smooth(t),
  rush_into: (t) => 2 * smooth(t / 2),
  rush_from: (t) => 2 * smooth(t / 2 + 0.5) - 1,
  there_and_back: (t) => smooth(t < 0.5 ? 2 * t : 2 * (1 - t)),
  ease_in_cubic: (t) => t * t * t,
  ease_out_cubic: (t) => 1 - Math.pow(1 - t, 3),
  ease_in_out_cubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  ease_out_back: (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
};

// ---- slide helpers -----------------------------------------------------------

export function itemsOf(slide: Slide, objectId: string): TimelineItem[] {
  return slide.timeline.filter((a) => a.target === objectId).sort((a, b) => a.start - b.start);
}

export function lastEnd(slide: Slide): number {
  return slide.timeline.reduce((m, a) => Math.max(m, a.start + a.duration), 0);
}

export function audioEnd(slide: Slide): number {
  return slide.audio.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
}

/** Slide length as the render computes it (auto = last effect or audio end, at least 1 s). */
export function slideLength(slide: Slide): number {
  if (slide.duration === 'auto') return Math.max(1, lastEnd(slide), audioEnd(slide));
  return slide.duration;
}

/** A fixed slide length never cuts off an effect (the server rejects that) or a voice clip. */
export function fitDuration(slide: Slide): void {
  if (slide.duration === 'auto') return;
  const end = Math.max(lastEnd(slide), audioEnd(slide));
  if (slide.duration < end - 1e-9) slide.duration = Math.min(MAX_SLIDE_SECONDS, Math.ceil(end * 10) / 10);
}

// ---- audio clips -------------------------------------------------------------------

/** A clip placed at `at`, covering the whole file (or what fits in a slide). */
export function newClip(slide: Slide, asset: string, fileSeconds: number, at: number): AudioClip {
  const start = roundTime(Math.max(0, Math.min(at, MAX_SLIDE_SECONDS - MIN_DURATION)));
  return {
    id: newId('c', slideIds(slide)),
    asset,
    start,
    trim: 0,
    duration: roundTime(Math.max(MIN_DURATION, Math.min(fileSeconds, MAX_SLIDE_SECONDS - start))),
    volume: 1,
  };
}

/** Clips may overlap (they are mixed); they only have to stay inside the file and the slide limit. */
export function clampClipStart(clip: AudioClip, start: number): number {
  return roundTime(Math.min(Math.max(0, start), MAX_SLIDE_SECONDS - clip.duration));
}

export function clampClipDuration(clip: AudioClip, duration: number, fileSeconds: number): number {
  const limit = Math.min(MAX_SLIDE_SECONDS - clip.start, Math.max(MIN_DURATION, fileSeconds - clip.trim));
  return roundTime(Math.max(MIN_DURATION, Math.min(duration, limit)));
}

export function clampTrim(_clip: AudioClip, trim: number, fileSeconds: number): number {
  return roundTime(Math.max(0, Math.min(trim, Math.max(0, fileSeconds - MIN_DURATION))));
}

export function objectLabel(obj: SlideObject): string {
  // Text labels drop formatting commands and braces: "\textbf{Définition.}" reads "Définition.".
  const raw =
    obj.type === 'math'
      ? obj.latex
      : obj.text.replace(/\\(textbf|textit|emph|underline|textrm|textsf|texttt|textsc)\b/g, '').replace(/[{}]/g, '');
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat.length > 28 ? flat.slice(0, 27) + '…' : flat;
}

/** Free interval around an item on its object's track. */
function bounds(slide: Slide, item: TimelineItem): { min: number; max: number } {
  const siblings = itemsOf(slide, item.target).filter((a) => a.id !== item.id);
  let min = 0;
  let max = MAX_SLIDE_SECONDS;
  for (const s of siblings) {
    const end = s.start + s.duration;
    if (end <= item.start + 1e-9) min = Math.max(min, end);
    else if (s.start >= item.start - 1e-9) max = Math.min(max, s.start);
  }
  return { min, max };
}

/** Move an item without overlapping its neighbours on the same object (keeps their order). */
export function clampStart(slide: Slide, item: TimelineItem, start: number): number {
  const { min, max } = bounds(slide, item);
  return roundTime(Math.min(Math.max(start, min), Math.max(min, max - item.duration)));
}

export function clampDuration(slide: Slide, item: TimelineItem, duration: number): number {
  const { max } = bounds(slide, item);
  const limit = Math.min(MAX_DURATION, max - item.start);
  return roundTime(Math.max(MIN_DURATION, Math.min(duration, limit)));
}

/** Which kinds of effect can be appended to an object now. */
export function addableRoles(slide: Slide, objectId: string): Role[] {
  const items = itemsOf(slide, objectId);
  if (items.some((a) => EFFECTS[a.effect] === 'out')) return [];
  return items.length === 0 ? ['in', 'emphasis', 'out'] : ['emphasis', 'out'];
}

export function newItem(slide: Slide, objectId: string, effect: string, at: number): TimelineItem {
  const items = itemsOf(slide, objectId);
  const after = items.reduce((m, a) => Math.max(m, a.start + a.duration), 0);
  return {
    id: newId('a', slideIds(slide)),
    effect,
    target: objectId,
    start: roundTime(Math.max(after, at)), // at the playhead, or after the object's last effect
    duration: EFFECTS[effect] === 'emphasis' ? 1 : 1.5,
    easing: 'smooth',
    params: { shift: 'none' },
  };
}

export function newMath(slide: Slide, latex = 'f(x) = x^2'): MathObject {
  return { id: newId('o', slideIds(slide)), type: 'math', latex, position: [0, 0], scale: 1, color: '#ffffff' };
}

export function newText(slide: Slide, aspect: Aspect, text = 'Soit $f$ une fonction continue sur $[a,b]$.'): TextObject {
  return {
    id: newId('o', slideIds(slide)),
    type: 'text',
    text,
    width: aspect === '9:16' ? 6.5 : 10,
    align: 'center',
    position: [0, 0],
    scale: 1,
    color: '#ffffff',
  };
}

export function newSlide(): Slide {
  const slide: Slide = { id: randomSlideId(), title: '', notes: '', objects: [], timeline: [], audio: [], duration: 'auto' };
  const obj = newMath(slide, 'a^2 + b^2 = c^2');
  slide.objects.push(obj);
  slide.timeline.push({ id: 'a1', effect: 'Write', target: obj.id, start: 0, duration: 2, easing: 'smooth', params: { shift: 'none' } });
  return slide;
}

// ---- instant preview state -------------------------------------------------------

export interface Helper {
  kind: 'circumscribe' | 'flash' | 'focus';
  progress: number;
  color: string;
}

export interface ObjState {
  visible: boolean;
  opacity: number;
  /** Fraction revealed from the left (Write/Create and their reverses). */
  reveal: number;
  scale: number;
  dx: number; // Manim units
  dy: number;
  rotate: number; // degrees
  tint: string | null;
  tintAmount: number;
  helper: Helper | null;
}

const SHIFT_VEC: Record<string, [number, number]> = {
  none: [0, 0],
  up: [0, 0.5],
  down: [0, -0.5],
  left: [-0.5, 0],
  right: [0.5, 0],
};

/** Approximate what Manim shows for one object at time t (seconds from slide start). */
export function stateAt(slide: Slide, obj: SlideObject, t: number): ObjState {
  const s: ObjState = {
    visible: true, opacity: 1, reveal: 1, scale: 1, dx: 0, dy: 0, rotate: 0, tint: null, tintAmount: 0, helper: null,
  };
  const items = itemsOf(slide, obj.id);
  if (items.length && EFFECTS[items[0].effect] === 'in' && t < items[0].start) {
    s.visible = false;
    return s;
  }
  for (const a of items) {
    if (t < a.start) break;
    const end = a.start + a.duration;
    const role = EFFECTS[a.effect];
    if (t >= end) {
      if (role === 'out') {
        s.visible = false;
        return s;
      }
      continue;
    }
    const p = (t - a.start) / a.duration;
    const e = (RATE[a.easing] ?? RATE.smooth)(p);
    const [sx, sy] = SHIFT_VEC[a.params?.shift ?? 'none'] ?? [0, 0];
    const color = a.params?.color || HIGHLIGHT;
    switch (a.effect) {
      case 'Write':
      case 'Create':
      case 'DrawBorderThenFill':
        s.reveal = e;
        break;
      case 'FadeIn':
        s.opacity = e;
        s.dx = -sx * (1 - e);
        s.dy = -sy * (1 - e);
        break;
      case 'GrowFromCenter':
        s.scale = e;
        break;
      case 'FadeOut':
        s.opacity = 1 - e;
        s.dx = sx * e;
        s.dy = sy * e;
        break;
      case 'Unwrite':
      case 'Uncreate':
        s.reveal = 1 - e;
        break;
      case 'ShrinkToCenter':
        s.scale = 1 - e;
        break;
      case 'Indicate': {
        const k = RATE.there_and_back(p);
        s.scale = 1 + ((a.params?.scale ?? 1.2) - 1) * k;
        s.tint = color;
        s.tintAmount = k;
        break;
      }
      case 'Wiggle': {
        const k = RATE.there_and_back(p);
        s.scale = 1 + ((a.params?.scale ?? 1.1) - 1) * k;
        s.rotate = Math.sin(p * 6 * 2 * Math.PI) * 3.6 * k;
        break;
      }
      case 'ApplyWave':
        s.dy = 0.2 * Math.sin(Math.PI * p);
        break;
      case 'Circumscribe':
        s.helper = { kind: 'circumscribe', progress: p, color };
        break;
      case 'Flash':
        s.helper = { kind: 'flash', progress: p, color };
        break;
      case 'FocusOn':
        s.helper = { kind: 'focus', progress: p, color };
        break;
    }
    return s; // effects on one object never overlap
  }
  return s;
}

export function formatTime(t: number): string {
  const m = Math.floor(t / 60);
  const sec = t - m * 60;
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
}
