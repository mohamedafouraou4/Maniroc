// Pictures in the editor: their effects and how they stand at any time. pictureState
// mirrors picture_state in backend/maniroc/render/runtime.py: same formulas, so the video
// shows what the preview showed. Change both together.
import { FRAME_LONG, FRAME_SHORT, RATE, type ObjState, type Role } from './model';
import type { ImageObject, TimelineItem } from '../api';

/** Longest side of a picture at scale 1, in Manim units (runtime.PICTURE_UNITS). */
export const PICTURE_UNITS = 4;

/** Every effect a picture can have, in menu order (schema.PICTURE_EFFECTS). */
export const PICTURE_EFFECTS: Record<string, Role> = {
  FadeIn: 'in',
  SlideIn: 'in',
  GrowFromCenter: 'in',
  ZoomIn: 'in',
  BounceIn: 'in',
  DropIn: 'in',
  SpinInFromNothing: 'in',
  WipeIn: 'in',
  FlipIn: 'in',
  SlowZoom: 'emphasis',
  Pulse: 'emphasis',
  Shake: 'emphasis',
  Swing: 'emphasis',
  Float: 'emphasis',
  Blink: 'emphasis',
  FadeOut: 'out',
  SlideOut: 'out',
  ShrinkToCenter: 'out',
  ZoomOut: 'out',
  SpinOut: 'out',
  WipeOut: 'out',
  FlipOut: 'out',
};

const DIRECTIONS: Record<string, [number, number]> = { up: [0, 1], down: [0, -1], left: [-1, 0], right: [1, 0] };
/** Which way a picture goes when no direction was chosen; these effects always have one. */
export const DEFAULT_DIRECTION: Record<string, string> = { SlideIn: 'up', SlideOut: 'down', WipeIn: 'right', WipeOut: 'right' };
const OPPOSITE: Record<string, string> = { up: 'down', down: 'up', left: 'right', right: 'left' };

/** Falls, then bounces three times, each lower. */
function bounce(p: number): number {
  const n = 7.5625;
  const d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p - 1.5 / d) ** 2 + 0.75;
  if (p < 2.5 / d) return n * (p - 2.25 / d) ** 2 + 0.9375;
  return n * (p - 2.625 / d) ** 2 + 0.984375;
}

function overshoot(p: number): number {
  const c = 2.2;
  return 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** How a picture stands at time t; `items` are its effects in order of start. */
export function pictureState(obj: ImageObject, items: TimelineItem[], t: number, vertical: boolean): ObjState {
  const s: ObjState = {
    visible: true, opacity: 1, reveal: 1, scale: 1, dx: 0, dy: 0, rotate: 0, origin: '50% 50%', tint: null, tintAmount: 0,
    helper: null, flip: 1, cut: 'right',
  };
  const hidden = { ...s, visible: false };
  if (items.length && PICTURE_EFFECTS[items[0].effect] === 'in' && t < items[0].start) return hidden;
  const [x, y] = obj.position;
  /** The way between the picture's place and just outside the frame. */
  const travel = (direction: string, leaving: boolean): [number, number] => {
    const [vx, vy] = DIRECTIONS[direction];
    const along = x * vx + y * vy;
    const side = vx !== 0 === vertical ? FRAME_SHORT : FRAME_LONG;
    const half = (PICTURE_UNITS * obj.scale * s.scale) / 2; // a slow zoom may have enlarged it
    const far = side / 2 + half + (leaving ? -along : along);
    return [vx * far, vy * far];
  };
  for (const a of items) {
    if (t < a.start) break;
    const factor = a.params?.scale;
    if (t >= a.start + a.duration) {
      if (PICTURE_EFFECTS[a.effect] === 'out') return hidden;
      if (a.effect === 'SlowZoom') s.scale *= factor || 1.2; // it keeps its final size
      continue;
    }
    const p = (t - a.start) / a.duration;
    const e = (RATE[a.easing] ?? RATE.smooth)(p);
    const chosen = a.params?.shift ?? 'none';
    const direction = chosen !== 'none' ? chosen : DEFAULT_DIRECTION[a.effect];
    const [nx, ny] = DIRECTIONS[chosen] ?? [0, 0];
    switch (a.effect) {
      case 'FadeIn':
        s.opacity = e;
        s.dx = -nx * 0.5 * (1 - e);
        s.dy = -ny * 0.5 * (1 - e);
        break;
      case 'SlideIn': {
        const [fx, fy] = travel(direction, false);
        s.dx = -fx * (1 - e);
        s.dy = -fy * (1 - e);
        break;
      }
      case 'DropIn':
        s.dy = -travel('down', false)[1] * (1 - bounce(p));
        break;
      case 'BounceIn':
        s.scale *= overshoot(p);
        s.opacity = Math.min(1, p * 4);
        break;
      case 'GrowFromCenter':
        s.scale *= e;
        break;
      case 'ZoomIn':
        s.scale *= 1.8 - 0.8 * e;
        s.opacity = clamp01(2 * e);
        break;
      case 'SpinInFromNothing':
        s.scale *= e;
        s.rotate = -180 * (1 - e);
        break;
      case 'WipeIn':
        s.reveal = e;
        s.cut = direction;
        break;
      case 'FlipIn':
        s.flip = e;
        break;
      case 'FlipOut':
        s.flip = 1 - e;
        break;
      case 'SlowZoom':
        s.scale *= 1 + ((factor || 1.2) - 1) * p;
        break;
      case 'Pulse':
        s.scale *= 1 + ((factor || 1.15) - 1) * RATE.there_and_back(p);
        break;
      case 'Shake': {
        const k = RATE.there_and_back(p);
        s.dx = 0.12 * Math.sin(16 * Math.PI * p) * k;
        s.rotate = 2.5 * Math.sin(12 * Math.PI * p) * k;
        break;
      }
      case 'Swing':
        s.rotate = 12 * Math.sin(4 * Math.PI * p) * (1 - p);
        break;
      case 'Float':
        s.dy = 0.25 * Math.sin(2 * Math.PI * p);
        break;
      case 'Blink':
        s.opacity = Math.floor(p * 4) % 2 === 1 ? 0 : 1;
        break;
      case 'FadeOut':
        s.opacity = 1 - e;
        s.dx = nx * 0.5 * e;
        s.dy = ny * 0.5 * e;
        break;
      case 'SlideOut': {
        const [fx, fy] = travel(direction, true);
        s.dx = fx * e;
        s.dy = fy * e;
        break;
      }
      case 'ShrinkToCenter':
        s.scale *= 1 - e;
        break;
      case 'ZoomOut':
        s.scale *= 1 + 0.8 * e;
        s.opacity = 1 - e;
        break;
      case 'SpinOut':
        s.scale *= 1 - e;
        s.rotate = 180 * e;
        break;
      case 'WipeOut':
        s.reveal = 1 - e;
        s.cut = OPPOSITE[direction];
        break;
    }
    break; // effects on one object never overlap
  }
  s.opacity = clamp01(s.opacity);
  s.reveal = clamp01(s.reveal);
  s.scale = Math.max(0, s.scale);
  return s;
}
