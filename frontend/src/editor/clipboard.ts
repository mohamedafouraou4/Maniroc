// Copy and paste of slides and slide objects, through the system clipboard.
// A copy carries two formats: plain text (the LaTeX source, for pasting anywhere)
// and Maniroc's own JSON (objects with their effects, or whole slides), which
// survives between tabs and projects in the same browser.
import type { Aspect, Slide, SlideObject, TimelineItem } from '../api';
import { frameSize, newId, newMath, newText, POS_MAX, randomSlideId, slideIds } from './model';

export const MIME = 'application/x-maniroc+json';
const VERSION = 1;

export type Clip =
  | { kind: 'objects'; objects: SlideObject[]; timeline: TimelineItem[]; from: string }
  | { kind: 'slides'; slides: Slide[] };

/** Last copy, for browsers that drop custom clipboard formats: used when the plain text still matches. */
let memory: { text: string; clip: Clip } | null = null;

function plainText(clip: Clip): string {
  const objectText = (o: SlideObject) => (o.type === 'math' ? `$$${o.latex}$$` : o.text);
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

function isObject(o: unknown): o is SlideObject {
  const x = o as SlideObject;
  return !!x && typeof x.id === 'string' && (x.type === 'math' || x.type === 'text');
}

function isSlide(s: unknown): s is Slide {
  const x = s as Slide;
  return !!x && typeof x.id === 'string' && Array.isArray(x.objects) && Array.isArray(x.timeline) && Array.isArray(x.audio);
}

/** What a paste event carries: Maniroc content, plain text, or nothing usable. */
export function readClip(e: ClipboardEvent): Clip | { kind: 'text'; text: string } | null {
  const raw = e.clipboardData?.getData(MIME);
  if (raw) {
    try {
      const data = JSON.parse(raw);
      if (data?.v === VERSION && data.kind === 'objects' && Array.isArray(data.objects) && data.objects.every(isObject)) {
        return { kind: 'objects', objects: data.objects, timeline: Array.isArray(data.timeline) ? data.timeline : [], from: String(data.from ?? '') };
      }
      if (data?.v === VERSION && data.kind === 'slides' && Array.isArray(data.slides) && data.slides.every(isSlide)) {
        return { kind: 'slides', slides: data.slides };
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
  if (slide.timeline.length + clip.timeline.length > limits.items) return null;
  // Pasting onto the slide it came from: shift the copy so it does not hide the original.
  const offset = clip.from === slide.id ? 0.4 : 0;
  const frame = frameSize(aspect);
  const xMax = Math.min(POS_MAX, frame.w / 2 + 1);
  const yMax = Math.min(POS_MAX, frame.h / 2 + 1);
  const taken = slideIds(slide);
  const rename = new Map<string, string>();
  const added: string[] = [];
  for (const o of clip.objects) {
    const id = newId('o', taken);
    taken.push(id);
    rename.set(o.id, id);
    const copy = structuredClone(o);
    copy.id = id;
    copy.position = [
      Math.round(Math.min(xMax, Math.max(-xMax, o.position[0] + offset)) * 10) / 10,
      Math.round(Math.min(yMax, Math.max(-yMax, o.position[1] - offset)) * 10) / 10,
    ];
    slide.objects.push(copy);
    added.push(id);
  }
  for (const a of clip.timeline) {
    const target = rename.get(a.target);
    if (!target) continue;
    const id = newId('a', taken);
    taken.push(id);
    slide.timeline.push({ ...structuredClone(a), id, target });
  }
  return added;
}

/** Copies of slides with fresh ids; audio clips whose file is not in this project are dropped. */
export function cloneSlides(slides: Slide[], knownAssets: Set<string>): { slides: Slide[]; droppedAudio: number } {
  let droppedAudio = 0;
  const out = slides.map((s) => {
    const copy = structuredClone(s);
    copy.id = randomSlideId();
    const audio = copy.audio.filter((c) => knownAssets.has(c.asset));
    droppedAudio += copy.audio.length - audio.length;
    copy.audio = audio;
    return copy;
  });
  return { slides: out, droppedAudio };
}

/**
 * Plain text pasted from elsewhere: $$...$$ or \[...\] alone becomes a formula,
 * anything else a text block. Long pastes are cut to the server's 2000 characters.
 */
export function objectFromText(slide: Slide, aspect: Aspect, text: string): SlideObject {
  const display = text.match(/^\$\$([\s\S]+)\$\$$/) ?? text.match(/^\\\[([\s\S]+)\\\]$/);
  if (display) return newMath(slide, display[1].trim().slice(0, 2000));
  return newText(slide, aspect, text.slice(0, 2000));
}
