// Previews of TikZ figures: the server compiles them to SVG (as the render does), and
// the stage shows the SVG as an image. While a figure is being typed, its last good
// preview stays on screen and the server is asked again once typing pauses.
import { api, type LatexError } from '../api';

export type FigureState =
  | { status: 'ready'; url: string; widthPt: number; heightPt: number }
  | { status: 'pending' }
  | { status: 'error'; error: LatexError };

const DELAY_MS = 600;
const RETRY_MS = 3000;
const MAX_CACHE = 200;

const cache = new Map<string, FigureState>(); // by colour + source
// By object key: slide id + object id, since object ids repeat from slide to slide.
const lastGood = new Map<string, FigureState & { status: 'ready' }>();
const timers = new Map<string, number>();
const inFlight = new Set<string>();
const failed = new Set<string>(); // sources whose request failed: retried after RETRY_MS

/** Fires `change` when a preview arrives: the stage draws again. */
export const figureEvents = new EventTarget();

function keyOf(tikz: string, color: string): string {
  return `${color}\n${tikz}`;
}

function revokeUnused(url: string) {
  const shown = [...lastGood.values()].some((g) => g.url === url);
  const cached = [...cache.values()].some((c) => c.status === 'ready' && c.url === url);
  if (!shown && !cached) URL.revokeObjectURL(url);
}

/** The last good image of each object, for the most recent MAX_CACHE objects (deleted ones age out). */
function rememberGood(objectKey: string, state: FigureState & { status: 'ready' }) {
  lastGood.delete(objectKey); // re-inserted last: the map's order is the order of use
  lastGood.set(objectKey, state);
  if (lastGood.size > MAX_CACHE) {
    const [oldest, old] = lastGood.entries().next().value as [string, FigureState & { status: 'ready' }];
    lastGood.delete(oldest);
    revokeUnused(old.url);
  }
}

function remember(key: string, state: FigureState) {
  if (!cache.has(key) && cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value as string;
    const old = cache.get(oldest);
    cache.delete(oldest);
    // An image still shown as some object's last good preview keeps its URL.
    if (old?.status === 'ready') revokeUnused(old.url);
  }
  cache.set(key, state);
}

async function load(key: string, tikz: string, color: string) {
  if (inFlight.has(key)) return;
  inFlight.add(key);
  try {
    const r = await api.figurePreview(tikz, color);
    if (r.svg) {
      const url = URL.createObjectURL(new Blob([r.svg], { type: 'image/svg+xml' }));
      remember(key, { status: 'ready', url, widthPt: r.width_pt, heightPt: r.height_pt });
    } else {
      remember(key, { status: 'error', error: r.errors[0] ?? { code: 'tikz_error', position: 0, detail: '' } });
    }
  } catch {
    // Network trouble or a busy server: not cached as an error; asked again a little later.
    failed.add(key);
    window.setTimeout(() => {
      failed.delete(key);
      if (cache.get(key)?.status === 'pending') cache.delete(key);
      figureEvents.dispatchEvent(new Event('change'));
    }, RETRY_MS);
  } finally {
    inFlight.delete(key);
    figureEvents.dispatchEvent(new Event('change'));
  }
}

/**
 * What to draw for an object's figure now. A new source is fetched after a short pause
 * (per object); until then the object's last good image is returned with `stale`.
 * `objectKey` names the object across the project: its slide's id and its own.
 */
export function figurePreview(objectKey: string, tikz: string, color: string): { state: FigureState; stale: boolean } {
  const key = keyOf(tikz, color);
  const known = cache.get(key);
  if (known && known.status !== 'pending') {
    // Back to a known source (an undo, say): a wait for a newer edit is no longer wanted.
    window.clearTimeout(timers.get(objectKey));
    timers.delete(objectKey);
    if (known.status === 'ready' && lastGood.get(objectKey) !== known) rememberGood(objectKey, known);
    return { state: known, stale: false };
  }
  if (!known) {
    cache.set(key, { status: 'pending' });
    window.clearTimeout(timers.get(objectKey));
    // The first preview of an object comes at once; edits wait for a pause in typing.
    const delay = lastGood.has(objectKey) ? DELAY_MS : 0;
    timers.set(
      objectKey,
      window.setTimeout(() => {
        timers.delete(objectKey);
        void load(key, tikz, color);
      }, delay),
    );
  } else if (!inFlight.has(key) && !failed.has(key) && !timers.has(objectKey)) {
    // Pending but superseded earlier: ask now.
    void load(key, tikz, color);
  }
  const good = lastGood.get(objectKey);
  return good ? { state: good, stale: true } : { state: { status: 'pending' }, stale: true };
}
