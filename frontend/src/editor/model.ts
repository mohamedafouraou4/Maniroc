// Editor model: effect catalogue, Manim rate functions, timeline rules, and the
// instant-preview state of an object at any time. Mirrors backend/maniroc/schema.py
// and backend/maniroc/render/runtime.py.
import { stripColors } from './colors';
import { DEFAULT_DIRECTION, PICTURE_EFFECTS, pictureState } from './pictures';
import type { Aspect, Asset, AudioClip, FigureObject, ImageObject, MathObject, Slide, SlideObject, TextObject, TimelineItem } from '../api';

export type Role = 'in' | 'emphasis' | 'out' | 'transform';

export const EFFECTS: Record<string, Role> = {
  Write: 'in',
  Create: 'in',
  FadeIn: 'in',
  GrowFromCenter: 'in',
  GrowFromEdge: 'in',
  SpinInFromNothing: 'in',
  SpiralIn: 'in',
  AddTextLetterByLetter: 'in',
  DrawInOrder: 'in',
  DrawBorderThenFill: 'in',
  Indicate: 'emphasis',
  Circumscribe: 'emphasis',
  Flash: 'emphasis',
  Wiggle: 'emphasis',
  FocusOn: 'emphasis',
  ApplyWave: 'emphasis',
  Blink: 'emphasis',
  FadeToColor: 'emphasis',
  ShowPassingFlash: 'emphasis',
  FadeOut: 'out',
  Unwrite: 'out',
  Uncreate: 'out',
  ShrinkToCenter: 'out',
  TransformMatchingShapes: 'transform',
  ReplacementTransform: 'transform',
  FadeTransform: 'transform',
  // For pictures only (see pictures.ts).
  SlideIn: 'in',
  ZoomIn: 'in',
  BounceIn: 'in',
  DropIn: 'in',
  WipeIn: 'in',
  FlipIn: 'in',
  SlowZoom: 'emphasis',
  Pulse: 'emphasis',
  Shake: 'emphasis',
  Swing: 'emphasis',
  Float: 'emphasis',
  SlideOut: 'out',
  ZoomOut: 'out',
  SpinOut: 'out',
  WipeOut: 'out',
  FlipOut: 'out',
};
const PICTURE_ONLY = new Set(['SlideIn', 'ZoomIn', 'BounceIn', 'DropIn', 'WipeIn', 'FlipIn', 'SlowZoom', 'Pulse', 'Shake', 'Swing',
  'Float', 'SlideOut', 'ZoomOut', 'SpinOut', 'WipeOut', 'FlipOut']);

/** Whether this kind of object can have this effect (the server refuses the others). */
export function effectFits(effect: string, type: SlideObject['type']): boolean {
  return type === 'image' ? Object.hasOwn(PICTURE_EFFECTS, effect) : Object.hasOwn(EFFECTS, effect) && !PICTURE_ONLY.has(effect);
}

export const ROLES: Role[] = ['in', 'emphasis', 'out', 'transform'];

export function effectsOf(role: Role, type: SlideObject['type']): string[] {
  return Object.keys(type === 'image' ? PICTURE_EFFECTS : EFFECTS).filter((name) => EFFECTS[name] === role && effectFits(name, type));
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
export const HAS_SHIFT = new Set(['FadeIn', 'FadeOut', 'GrowFromEdge', 'SlideIn', 'SlideOut', 'WipeIn', 'WipeOut']);
export const HAS_COLOR = new Set(['Indicate', 'Circumscribe', 'Flash', 'FocusOn', 'FadeToColor', 'ShowPassingFlash']);
/** The largest scale of an object (the server has the same limits). */
export const maxScale = (type: SlideObject['type']) => (type === 'image' ? 10 : 5);
/** Effects with a movement of their own, whatever the easing. */
const OWN_MOTION = new Set(['DropIn', 'BounceIn', 'SlowZoom', 'Pulse', 'Shake', 'Swing', 'Float', 'Blink']);

/** The easings that change something for an effect, on this kind of object. */
export function easingsFor(effect: string, type: SlideObject['type']): readonly string[] {
  if (type !== 'image') return EASINGS;
  // A picture that comes in and goes back out would then appear at once.
  return OWN_MOTION.has(effect) ? [] : EASINGS.filter((name) => name !== 'there_and_back');
}

/** Effects with a size factor, and the one they use when none is set. */
export const HAS_SCALE: Record<string, number> = { Indicate: 1.2, Wiggle: 1.1, SlowZoom: 1.2, Pulse: 1.15 };

export const HIGHLIGHT = '#f7d96f'; // Manim's YELLOW, the render default
/** Manim frame size in units: 16:9 is 14.222 × 8, a vertical reel 8 × 14.222. */
export const FRAME_LONG = 14.222;
export const FRAME_SHORT = 8;
export function frameSize(aspect: Aspect): { w: number; h: number } {
  return aspect === '9:16' ? { w: FRAME_SHORT, h: FRAME_LONG } : { w: FRAME_LONG, h: FRAME_SHORT };
}
/** Positions accepted by the server (both axes, both formats). */
export const POS_MAX = 8;
/** How far from the frame's centre an object's centre may go: a unit outside the frame at most. */
export function centreLimits(aspect: Aspect): { x: number; y: number } {
  const f = frameSize(aspect);
  return { x: Math.min(POS_MAX, f.w / 2 + 1), y: Math.min(POS_MAX, f.h / 2 + 1) };
}
/**
 * How far a group may shift along one axis so that every centre stays within `limit`
 * and the group keeps its shape. A group too spread out for that (made in the other
 * format) is only kept where the server accepts positions.
 */
export function shiftRange(coords: number[], limit: number): [number, number] {
  const lo = -limit - Math.min(...coords);
  const hi = limit - Math.max(...coords);
  if (lo <= hi || limit >= POS_MAX) return [Math.min(lo, hi), hi];
  return shiftRange(coords, POS_MAX);
}
export const TEXT_WIDTH_MIN = 1;
export const TEXT_WIDTH_MAX = 14;
export const MAX_SLIDES = 100;
export const MAX_OBJECTS = 50; // per slide, like the two below
export const MAX_ITEMS = 200;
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

/** Where a slide may be made to end: from 1 s, and never before its last effect or voice clip. */
export function clampSlideEnd(slide: Slide, end: number): number {
  const least = Math.max(1, Math.ceil(Math.max(lastEnd(slide), audioEnd(slide)) * 100 - 1e-6) / 100);
  return Math.min(MAX_SLIDE_SECONDS, Math.max(least, roundTime(end)));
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
  // A figure shows its first drawing command: "\draw[->] (0,0) -- (2,0)".
  const raw =
    obj.type === 'image'
      ? obj.name || 'Image'
      : obj.type === 'math'
      ? obj.latex
      : obj.type === 'figure'
        ? obj.tikz.replace(/\\begin\s*\{tikzpicture\}(\[[^\]]*\])?/, '').replace(/%[^\n]*/g, '').trim() || 'TikZ'
        : stripColors(obj.text)
            .replace(/\\(textbf|textit|emph|underline|textrm|textsf|texttt|textsc)\b/g, '')
            .replace(/[{}]/g, '');
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat.length > 28 ? flat.slice(0, 27) + '…' : flat;
}

/** Free interval around an item on its object's track. */
/** The transform that brings this object on screen, if one does. */
export function transformInto(slide: Slide, objectId: string): TimelineItem | undefined {
  return slide.timeline.find((a) => EFFECTS[a.effect] === 'transform' && a.params?.into === objectId);
}

/**
 * Objects `objectId` may be turned into by a transform ending at `end`: another object,
 * not already brought on screen by an entrance or another transform, whose effects all
 * come after `end`. `except` is a transform being edited (its own "into" stays possible).
 */
export function transformCandidates(slide: Slide, objectId: string, end: number, except?: string): SlideObject[] {
  if (slide.objects.find((o) => o.id === objectId)?.type === 'image') return [];
  return slide.objects.filter((o) => {
    if (o.id === objectId || o.type === 'image') return false; // pictures cannot be morphed
    const from = transformInto(slide, o.id);
    if (from && from.id !== except) return false;
    // No cycle: the object turning into this one cannot be what this one turns into.
    if (transformInto(slide, objectId)?.target === o.id) return false;
    // Its entrance is replaced by the transform (see setTransformInto); its other effects must come after.
    return itemsOf(slide, o.id).every((a) => EFFECTS[a.effect] === 'in' || a.start >= end - 1e-9);
  });
}

/** Make a transform turn its object into `into`, which then loses its own entrance. */
export function setTransformInto(slide: Slide, item: TimelineItem, into: string | null): void {
  item.params = { ...item.params, into };
  if (into) slide.timeline = slide.timeline.filter((a) => !(a.target === into && EFFECTS[a.effect] === 'in'));
}

function bounds(slide: Slide, item: TimelineItem): { min: number; max: number } {
  const siblings = itemsOf(slide, item.target).filter((a) => a.id !== item.id);
  let min = 0;
  let max = MAX_SLIDE_SECONDS;
  // An object brought by a transform acts after it; a transform ends before the effects of what it brings.
  const from = transformInto(slide, item.target);
  if (from) min = from.start + from.duration;
  if (EFFECTS[item.effect] === 'transform' && item.params?.into) {
    for (const a of itemsOf(slide, item.params.into)) max = Math.min(max, a.start);
  }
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
  if (items.some((a) => EFFECTS[a.effect] === 'out' || EFFECTS[a.effect] === 'transform')) return [];
  // An object a transform brings on screen has no entrance of its own.
  const roles: Role[] = items.length === 0 && !transformInto(slide, objectId) ? ['in', 'emphasis', 'out'] : ['emphasis', 'out'];
  const after = items.reduce((m, a) => Math.max(m, a.start + a.duration), 0);
  if (transformCandidates(slide, objectId, after + 1.5).length) roles.push('transform');
  return roles;
}

/** A new effect; a transform turns the object into the first possible other object. */
export function newItem(slide: Slide, objectId: string, effect: string, at: number): TimelineItem {
  const items = itemsOf(slide, objectId);
  const from = transformInto(slide, objectId);
  const after = items.reduce((m, a) => Math.max(m, a.start + a.duration), from ? from.start + from.duration : 0);
  const role = EFFECTS[effect];
  // Drawing a figure in code order takes longer, at a steady pen speed.
  const duration = effect === 'DrawInOrder' || effect === 'SlowZoom' ? 4 : effect === 'Float' ? 2 : role === 'emphasis' ? 1 : 1.5;
  // At the playhead (early enough to fit in the slide), or after the object's last effect.
  const start = roundTime(Math.max(after, Math.min(at, MAX_SLIDE_SECONDS - duration)));
  const easing = effect === 'DrawInOrder' ? 'linear' : 'smooth';
  const params: TimelineItem['params'] = { shift: DEFAULT_DIRECTION[effect] ?? 'none' };
  // The caller sets params.into with setTransformInto, which also removes that object's entrance.
  if (role === 'transform') params.into = transformCandidates(slide, objectId, start + duration)[0]?.id ?? null;
  return { id: newId('a', slideIds(slide)), effect, target: objectId, start, duration, easing, params };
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

/** Axes and a parabola: a starting point to edit. */
export const FIGURE_SAMPLE = String.raw`\begin{tikzpicture}
  \draw[->] (-2,0) -- (2,0) node[right] {$x$};
  \draw[->] (0,-0.5) -- (0,3) node[above] {$y$};
  \draw[thick, orange, domain=-1.6:1.6, smooth] plot (\x, {\x*\x});
\end{tikzpicture}`;

export function newFigure(slide: Slide, tikz = FIGURE_SAMPLE): FigureObject {
  return { id: newId('o', slideIds(slide)), type: 'figure', tikz, position: [0, 0], scale: 1, color: '#ffffff' };
}

export function newImage(slide: Slide, asset: Asset): ImageObject {
  return {
    id: newId('o', slideIds(slide)), type: 'image', asset: asset.id, name: asset.name, position: [0, 0], scale: 1, color: '#ffffff',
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
  kind: 'circumscribe' | 'flash' | 'focus' | 'underline';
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
  /** CSS transform-origin for the scale (GrowFromEdge grows from an edge). */
  origin: string;
  tint: string | null;
  tintAmount: number;
  helper: Helper | null;
  /** Pictures: horizontal stretch (turning over), and the side missing while `reveal` < 1. */
  flip?: number;
  cut?: string;
}

/** GrowFromEdge: the edge the object grows from ("none" is Manim's default, the bottom). */
const EDGE_ORIGIN: Record<string, string> = {
  none: '50% 100%',
  down: '50% 100%',
  up: '50% 0%',
  left: '0% 50%',
  right: '100% 50%',
};

const SHIFT_VEC: Record<string, [number, number]> = {
  none: [0, 0],
  up: [0, 0.5],
  down: [0, -0.5],
  left: [-0.5, 0],
  right: [0.5, 0],
};

/** Approximate what Manim shows for one object at time t (seconds from slide start). */
export function stateAt(slide: Slide, obj: SlideObject, t: number, aspect: Aspect): ObjState {
  if (obj.type === 'image') return pictureState(obj, itemsOf(slide, obj.id), t, aspect === '9:16');
  const s: ObjState = {
    visible: true, opacity: 1, reveal: 1, scale: 1, dx: 0, dy: 0, rotate: 0, origin: '50% 50%', tint: null, tintAmount: 0,
    helper: null,
  };
  const items = itemsOf(slide, obj.id);
  if (items.length && EFFECTS[items[0].effect] === 'in' && t < items[0].start) {
    s.visible = false;
    return s;
  }
  // Brought by a transform: hidden before it, then arriving from the other object's place.
  // (The render matches shapes or morphs them; the preview fades one into the other.)
  const from = transformInto(slide, obj.id);
  if (from) {
    if (t < from.start) {
      s.visible = false;
      return s;
    }
    if (t < from.start + from.duration) {
      const e = (RATE[from.easing] ?? RATE.smooth)((t - from.start) / from.duration);
      const src = slide.objects.find((o) => o.id === from.target);
      s.opacity = e;
      if (src) {
        s.dx = (src.position[0] - obj.position[0]) * (1 - e);
        s.dy = (src.position[1] - obj.position[1]) * (1 - e);
      }
      return s;
    }
  }
  for (const a of items) {
    if (t < a.start) break;
    const end = a.start + a.duration;
    const role = EFFECTS[a.effect];
    if (t >= end) {
      if (role === 'out' || role === 'transform') {
        s.visible = false;
        return s;
      }
      if (a.effect === 'FadeToColor') {
        s.tint = a.params?.color || HIGHLIGHT; // the new colour stays
        s.tintAmount = 1;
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
      case 'GrowFromEdge':
        s.scale = e;
        s.origin = EDGE_ORIGIN[a.params?.shift ?? 'none'] ?? EDGE_ORIGIN.none;
        break;
      case 'SpinInFromNothing':
        s.scale = e;
        s.rotate = -90 * (1 - e);
        break;
      case 'SpiralIn':
        s.scale = e;
        s.opacity = e;
        s.rotate = -180 * (1 - e);
        break;
      case 'AddTextLetterByLetter':
        s.reveal = p; // Manim reveals letters at a steady pace
        break;
      case 'DrawInOrder':
        s.reveal = e; // the render draws part by part in code order; the preview reveals left to right
        break;
      case 'Blink':
        s.opacity = Math.floor(p * 4) % 2 === 1 ? 0 : 1;
        break;
      case 'FadeToColor':
        s.tint = color;
        s.tintAmount = e;
        break;
      case 'ShowPassingFlash':
        s.helper = { kind: 'underline', progress: p, color };
        break;
      case 'TransformMatchingShapes':
      case 'ReplacementTransform':
      case 'FadeTransform': {
        const into = slide.objects.find((o) => o.id === a.params?.into);
        s.opacity = 1 - e;
        if (into) {
          s.dx = (into.position[0] - obj.position[0]) * e;
          s.dy = (into.position[1] - obj.position[1]) * e;
        }
        break;
      }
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
