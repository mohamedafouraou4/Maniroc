// Copy and paste of slides and slide objects, through the system clipboard.
// A copy carries two formats: plain text (the LaTeX source, for pasting anywhere)
// and Maniroc's own JSON (objects with their effects, or whole slides), which
// survives between tabs and projects in the same browser.
import type { Aspect, AudioClip, Slide, SlideObject, TimelineItem } from '../api';
import {
  centreLimits, maxScale, EASINGS, effectFits, EFFECTS, MAX_AUDIO_CLIPS, MAX_DURATION, MAX_ITEMS, MAX_OBJECTS, MAX_SLIDE_SECONDS, MAX_SLIDES, MIN_DURATION,
  newFigure, newId, newMath, newText, POS_MAX, randomSlideId, shiftRange, SHIFTS, slideIds, TEXT_WIDTH_MAX, TEXT_WIDTH_MIN,
} from './model';

export const MIME = 'application/x-maniroc+json';
const VERSION = 1;

export type Clip =
  | { kind: 'objects'; objects: SlideObject[]; timeline: TimelineItem[]; from: string }
  | { kind: 'slides'; slides: Slide[] };

/** Last copy, for browsers that drop custom clipboard formats: used when the plain text still matches. */
let memory: { text: string; clip: Clip } | null = null;

function plainText(clip: Clip): string {
  const objectText = (o: SlideObject) => (o.type === 'math' ? `$$${o.latex}$$` : o.type === 'figure' ? o.tikz : o.type === 'text' ? o.text : o.name);
  if (clip.kind === 'objects') return clip.objects.map(objectText).join('\n\n');
  return clip.slides
    .map((s) => [s.title, ...s.objects.map(objectText)].filter(Boolean).join('\n\n'))
    .join('\n\n---\n\n');
}

/** The last copy made in this tab, for the menus' Paste (reading the system clipboard needs a permission). */
export function memoryClip(): Clip | null {
  return memory ? structuredClone(memory.clip) : null;
}

/** Remember a copy made without a clipboard event (menu Copy). */
export function rememberClip(clip: Clip): void {
  memory = { text: plainText(clip), clip: structuredClone(clip) };
  // Also put the readable text on the system clipboard, for pasting elsewhere.
  void navigator.clipboard?.writeText(memory.text).catch(() => undefined);
}

/** Fill a copy/cut event's clipboard with both formats. */
export function writeClip(e: ClipboardEvent, clip: Clip): void {
  const text = plainText(clip);
  e.clipboardData?.setData('text/plain', text);
  e.clipboardData?.setData(MIME, JSON.stringify({ v: VERSION, ...clip }));
  memory = { text, clip: structuredClone(clip) };
}

// Pasted content may come from anywhere: it is held to the server's rules (backend/maniroc/schema.py),
// or the project could no longer be saved. Only what LaTeX is allowed is checked later, like typed LaTeX.
const isId = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(x);
/** Length in characters, as the server counts (an emoji is one). */
const fits = (x: string, max: number) => x.length <= max || (x.length <= 2 * max && [...x].length <= max);
const isSource = (x: unknown, max: number): x is string => typeof x === 'string' && x.length > 0 && fits(x, max);
const inRange = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && n >= lo && n <= hi;
const isColor = (c: unknown) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const isList = <T>(x: unknown, max: number, each: (v: unknown) => v is T): x is T[] =>
  Array.isArray(x) && x.length <= max && x.every(each);

function isObject(o: unknown): o is SlideObject {
  const x = o as SlideObject;
  if (!x || typeof x !== 'object' || !isId(x.id) || !isColor(x.color) || !inRange(x.scale, 0.1, maxScale(x.type === 'image' ? 'image' : 'text'))) return false;
  if (!Array.isArray(x.position) || x.position.length !== 2 || !x.position.every((v) => inRange(v, -POS_MAX, POS_MAX))) return false;
  switch (x.type) {
    case 'math':
      return isSource(x.latex, 2000);
    case 'text':
      return isSource(x.text, 2000) && inRange(x.width, TEXT_WIDTH_MIN, TEXT_WIDTH_MAX) && (x.align === 'left' || x.align === 'center');
    case 'figure':
      return isSource(x.tikz, 6000);
    case 'image':
      return typeof x.asset === 'string' && /^[0-9a-f]{32}$/.test(x.asset) && typeof x.name === 'string' && fits(x.name, 120);
    default:
      return false;
  }
}

function isParams(p: unknown): p is TimelineItem['params'] {
  const x = p as TimelineItem['params'];
  return (
    !!x &&
    typeof x === 'object' &&
    !Array.isArray(x) &&
    (x.color == null || isColor(x.color)) &&
    (x.shift === undefined || (SHIFTS as readonly string[]).includes(x.shift)) &&
    (x.scale == null || inRange(x.scale, 0.2, 3)) &&
    (x.into == null || isId(x.into))
  );
}

function isItem(a: unknown): a is TimelineItem {
  const x = a as TimelineItem;
  return (
    !!x &&
    typeof x === 'object' &&
    isId(x.id) &&
    typeof x.effect === 'string' &&
    Object.hasOwn(EFFECTS, x.effect) &&
    isId(x.target) &&
    inRange(x.start, 0, MAX_SLIDE_SECONDS) &&
    inRange(x.duration, MIN_DURATION, MAX_DURATION) &&
    (EASINGS as readonly string[]).includes(x.easing) &&
    isParams(x.params)
  );
}

function isClip(c: unknown): c is AudioClip {
  const x = c as AudioClip;
  return (
    !!x &&
    typeof x === 'object' &&
    isId(x.id) &&
    typeof x.asset === 'string' &&
    /^[0-9a-f]{32}$/.test(x.asset) &&
    inRange(x.start, 0, MAX_SLIDE_SECONDS) &&
    inRange(x.trim, 0, 3600) &&
    inRange(x.duration, MIN_DURATION, MAX_SLIDE_SECONDS) &&
    inRange(x.volume, 0, 2)
  );
}

function isSlide(s: unknown): s is Slide {
  const x = s as Slide;
  return (
    !!x &&
    isId(x.id) &&
    typeof x.title === 'string' &&
    fits(x.title, 200) &&
    typeof x.notes === 'string' &&
    fits(x.notes, 5000) &&
    (x.duration === 'auto' || (inRange(x.duration, 0, MAX_SLIDE_SECONDS) && x.duration > 0)) &&
    isList(x.objects, MAX_OBJECTS, isObject) &&
    isList(x.timeline, MAX_ITEMS, isItem) &&
    isList(x.audio, MAX_AUDIO_CLIPS, isClip) &&
    isConsistent(x)
  );
}

/** The rules between the parts of a slide: Slide._consistent on the server. */
function isConsistent(s: Pick<Slide, 'objects' | 'timeline' | 'audio' | 'duration'>): boolean {
  const near = 1e-9;
  const end = (x: { start: number; duration: number }) => x.start + x.duration;
  const ids = [...s.objects, ...s.timeline, ...s.audio].map((x) => x.id);
  if (new Set(ids).size !== ids.length) return false;
  const objects = new Map(s.objects.map((o) => [o.id, o.type]));
  if ([...s.timeline, ...s.audio].some((x) => end(x) > MAX_SLIDE_SECONDS)) return false;
  if (s.duration !== 'auto' && s.timeline.some((a) => end(a) > (s.duration as number) + near)) return false;
  for (const target of new Set(s.timeline.map((a) => a.target))) {
    const type = objects.get(target);
    if (!type) return false;
    const items = s.timeline.filter((a) => a.target === target).sort((a, b) => a.start - b.start);
    if (!items.every((a) => effectFits(a.effect, type))) return false;
    for (const [i, a] of items.entries()) {
      const role = EFFECTS[a.effect];
      if (i > 0 && (role === 'in' || a.start < end(items[i - 1]) - near)) return false;
      if (i < items.length - 1 && (role === 'out' || role === 'transform')) return false;
    }
  }
  const brought = new Set<string>();
  for (const a of s.timeline) {
    const into = a.params.into;
    if (EFFECTS[a.effect] !== 'transform') {
      if (into != null) return false;
      continue;
    }
    if (into == null || !objects.has(into) || objects.get(into) === 'image' || into === a.target || brought.has(into)) return false;
    brought.add(into);
    if (s.timeline.some((b) => b.target === into && (EFFECTS[b.effect] === 'in' || b.start < end(a) - near))) return false;
  }
  return true;
}

/** Only the fields the server knows: it refuses any other. */
function pick<T extends object>(x: T, keys: string[]): T {
  return Object.fromEntries(Object.entries(x).filter(([k]) => keys.includes(k))) as T;
}
const cleanObject = (o: SlideObject) =>
  pick(o, ['id', 'type', 'position', 'scale', 'color', ...(o.type === 'math' ? ['latex'] : o.type === 'text' ? ['text', 'width', 'align'] : o.type === 'figure' ? ['tikz'] : ['asset', 'name'])]);
const cleanItem = (a: TimelineItem): TimelineItem => ({
  ...pick(a, ['id', 'effect', 'target', 'start', 'duration', 'easing']),
  params: pick(a.params, ['color', 'shift', 'scale', 'into']),
});
const cleanSlide = (s: Slide): Slide => ({
  ...pick(s, ['id', 'title', 'notes', 'duration']),
  objects: s.objects.map(cleanObject),
  timeline: s.timeline.map(cleanItem),
  audio: s.audio.map((c) => pick(c, ['id', 'asset', 'start', 'trim', 'duration', 'volume'])),
});

/** The effects that come along with copied objects: none when they do not hold together. */
function clipTimeline(objects: SlideObject[], raw: unknown): TimelineItem[] {
  if (!isList(raw, MAX_ITEMS, isItem)) return [];
  const ids = new Set(objects.map((o) => o.id));
  // A transform into an object that was not copied stays behind.
  const timeline = raw.filter((a) => ids.has(a.target) && (a.params.into == null || ids.has(a.params.into))).map(cleanItem);
  return isConsistent({ objects, timeline, audio: [], duration: 'auto' }) ? timeline : [];
}

/** What a paste event carries: Maniroc content, plain text, or nothing usable. */
export function readClip(e: ClipboardEvent): Clip | { kind: 'text'; text: string } | null {
  const raw = e.clipboardData?.getData(MIME);
  if (raw) {
    try {
      const data = JSON.parse(raw);
      if (data?.v === VERSION && data.kind === 'objects' && isList(data.objects, MAX_OBJECTS, isObject)) {
        const objects = data.objects.map(cleanObject);
        return { kind: 'objects', objects, timeline: clipTimeline(objects, data.timeline), from: String(data.from ?? '') };
      }
      if (data?.v === VERSION && data.kind === 'slides' && isList(data.slides, MAX_SLIDES, isSlide)) {
        return { kind: 'slides', slides: data.slides.map(cleanSlide) };
      }
    } catch {
      // not ours after all: fall back to the text
    }
  }
  const text = e.clipboardData?.getData('text/plain') ?? '';
  if (memory && text === memory.text) return structuredClone(memory.clip);
  return text.trim() ? { kind: 'text', text: text.trim() } : null;
}

/** Objects of a slide with the effects that animate them. */
export function copyObjects(slide: Slide, ids: string[]): Clip {
  const keep = new Set(ids);
  return {
    kind: 'objects',
    objects: slide.objects.filter((o) => keep.has(o.id)),
    timeline: slide.timeline.filter((a) => keep.has(a.target)),
    from: slide.id,
  };
}

/**
 * Moves objects together by (dx, dy), less where one of them would leave the area objects
 * may be in, so that the group keeps its layout. Returns where a position ends up.
 */
export function groupShift(
  objects: SlideObject[],
  dx: number,
  dy: number,
  aspect: Aspect,
): (p: [number, number]) => [number, number] {
  const limits = centreLimits(aspect);
  const clamp = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));
  const sx = clamp(dx, shiftRange(objects.map((o) => o.position[0]), limits.x));
  const sy = clamp(dy, shiftRange(objects.map((o) => o.position[1]), limits.y));
  const round = (v: number) => Math.min(POS_MAX, Math.max(-POS_MAX, Math.round(v * 10) / 10));
  return ([x, y]) => [round(x + sx), round(y + sy)];
}

/**
 * Add copied objects (and their effects) to a slide under new ids. Returns the new
 * object ids, or null when they do not fit (object and effect limits).
 */
export function pasteObjects(
  slide: Slide,
  clip: Extract<Clip, { kind: 'objects' }>,
  aspect: Aspect,
  limits: { objects: number; items: number },
): string[] | null {
  if (slide.objects.length + clip.objects.length > limits.objects) return null;
  // An effect comes along only with its object, a transform only with the object it turns into.
  const ids = new Set(clip.objects.map((o) => o.id));
  const timeline = clip.timeline.filter((a) => ids.has(a.target) && (!a.params?.into || ids.has(a.params.into)));
  if (slide.timeline.length + timeline.length > limits.items) return null;
  // Pasting onto the slide it came from: shift the copy so it does not hide the original.
  const offset = clip.from === slide.id ? 0.4 : 0;
  const shift = groupShift(clip.objects, offset, -offset, aspect);
  const taken = slideIds(slide);
  const rename = new Map<string, string>();
  const added: string[] = [];
  for (const o of clip.objects) {
    const id = newId('o', taken);
    taken.push(id);
    rename.set(o.id, id);
    const copy = structuredClone(o);
    copy.id = id;
    copy.position = shift(o.position);
    slide.objects.push(copy);
    added.push(id);
  }
  for (const a of timeline) {
    const target = rename.get(a.target)!;
    const into = a.params?.into ? rename.get(a.params.into) : undefined;
    const id = newId('a', taken);
    taken.push(id);
    const copy = { ...structuredClone(a), id, target };
    if (into) copy.params = { ...copy.params, into };
    slide.timeline.push(copy);
  }
  return added;
}

/** Without the pictures (and their effects) whose file is not in this project. */
export function withoutForeignPictures<T extends { objects: SlideObject[]; timeline: TimelineItem[] }>(part: T, knownAssets: Set<string>): T {
  const gone = new Set(part.objects.filter((o) => o.type === 'image' && !knownAssets.has(o.asset)).map((o) => o.id));
  if (!gone.size) return part;
  return { ...part, objects: part.objects.filter((o) => !gone.has(o.id)), timeline: part.timeline.filter((a) => !gone.has(a.target)) };
}

/** Copies of slides with fresh ids; audio clips and pictures whose file is not in this project are dropped. */
export function cloneSlides(slides: Slide[], knownAssets: Set<string>): { slides: Slide[]; dropped: number } {
  let dropped = 0;
  const out = slides.map((s) => {
    const copy = withoutForeignPictures(structuredClone(s), knownAssets);
    dropped += s.objects.length - copy.objects.length;
    copy.id = randomSlideId();
    const audio = copy.audio.filter((c) => knownAssets.has(c.asset));
    dropped += copy.audio.length - audio.length;
    copy.audio = audio;
    return copy;
  });
  return { slides: out, dropped };
}

/**
 * Plain text pasted from elsewhere: a tikzpicture becomes a figure, $$...$$ or \[...\]
 * alone a formula, anything else a text block. Long pastes are cut to the server's limits.
 */
export function objectFromText(slide: Slide, aspect: Aspect, text: string): SlideObject {
  if (/^\\begin\s*\{tikzpicture\}[\s\S]*\\end\s*\{tikzpicture\}$/.test(text)) return newFigure(slide, text.slice(0, 6000));
  const display = text.match(/^\$\$([\s\S]+)\$\$$/) ?? text.match(/^\\\[([\s\S]+)\\\]$/);
  if (display) return newMath(slide, display[1].trim().slice(0, 2000));
  return newText(slide, aspect, text.slice(0, 2000));
}
