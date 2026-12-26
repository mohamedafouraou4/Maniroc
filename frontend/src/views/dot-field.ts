/**
 * <dot-field shapes="integral pi sigma bell">: a grid of dots that grow to draw a symbol.
 * Dots near the pointer open into a ring around it; a click turns the symbol into the next one,
 * in a wave that starts where the click landed. Decorative: hidden from assistive technology.
 *
 * With picture="/file.webp", the picture comes first, before the symbols: it rests along the bottom of the
 * element, breaks into dots of its own colours around the pointer, and dissolves into them on a click.
 *
 * The symbol is fitted inside the element's CSS padding; the faint grid covers all of it.
 * Nothing is redrawn while nothing moves. Under reduced motion the symbol is drawn still.
 */

type Shape = (c: CanvasRenderingContext2D) => void;

const stroke = (d: string, width: number): Shape => (c) => {
  c.lineWidth = width;
  c.stroke(new Path2D(d));
};
const fill = (d: string): Shape => (c) => c.fill(new Path2D(d));

/** Each symbol, drawn in a 100 x 100 box. */
const SHAPES: Record<string, Shape> = {
  integral: stroke('M78 21 C78 3 57 0 54 24 L46 76 C43 100 22 97 22 79', 10),
  pi: (c) => {
    stroke('M8 31 C14 20 20 19 30 19 L92 19', 13)(c);
    stroke('M36 20 C36 48 33 68 21 89', 13)(c);
    stroke('M66 20 L64 70 C64 88 76 92 87 80', 13)(c);
  },
  sigma: stroke('M82 27 L82 13 L20 13 L55 50 L20 87 L82 87 L82 73', 12),
  bell: fill('M0 88 C26 86 32 14 50 14 C68 14 74 86 100 88 Z'),
  play: fill('M26 14 L84 50 L26 86 Z'),
};

const SAMPLES = 4; // shape samples per grid cell, each way
const REACH = 9; // radius of the disturbed area, in grid cells
const HOLE = 3.4; // radius of the empty ring around the pointer, in grid cells
const WAVE_SPEED = 1.1; // px per ms
const GROW_MS = 520;
const PICTURE = 'picture';
const OPEN = 0.65; // share of the disturbed area where the picture is fully open

const ease = (x: number) => 1 - (1 - x) ** 3;

interface Dot {
  hx: number; hy: number; // place in the grid
  x: number; y: number; vx: number; vy: number;
  from: number; to: number; r: number; // radius: wave start, wave end, now
  rgb: [number, number, number]; // the picture's colour here
  tintFrom: number; tintTo: number; tint: number; // 0: ink, 1: the picture's colour
}

export class DotField extends HTMLElement {
  private canvas = document.createElement('canvas');
  private dots: Dot[] = [];
  private cell = 14;
  private index = 0;
  private frame = 0;
  private last = 0;
  private wave = { x: 0, y: 0, start: 0, end: 0 };
  /** The pointer, followed with a slight lag; `pull` goes from 0 (away) to 1 (over the field). */
  private pointer = { x: 0, y: 0, tx: 0, ty: 0, pull: 0, over: false };
  private image: HTMLImageElement | null = null;
  /** The picture at its size and place in the element, its top faded out. */
  private art: HTMLCanvasElement | null = null;
  /** How much of the picture itself shows, over its dots: `now` runs from `from` to `to`. */
  private reveal = { from: 0, to: 0, now: 0, start: 0, ms: 1 };
  private inkRgb: [number, number, number] = [255, 255, 255];
  private colors = { ink: '', accent: '' };
  private still = matchMedia('(prefers-reduced-motion: reduce)');
  private resizer = new ResizeObserver(() => this.layout());

  connectedCallback() {
    this.setAttribute('aria-hidden', 'true');
    this.replaceChildren(this.canvas);
    this.loadPicture();
    this.resizer.observe(this);
    this.still.addEventListener('change', this.onMotionChange);
    this.addEventListener('pointermove', this.onMove);
    this.addEventListener('pointerleave', this.onLeave);
    this.addEventListener('pointercancel', this.onLeave);
    this.addEventListener('click', this.onClick);
  }

  disconnectedCallback() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.dots = [];
    this.pointer.over = false;
    this.pointer.pull = 0;
    this.resizer.disconnect();
    this.still.removeEventListener('change', this.onMotionChange);
    this.removeEventListener('pointermove', this.onMove);
    this.removeEventListener('pointerleave', this.onLeave);
    this.removeEventListener('pointercancel', this.onLeave);
    this.removeEventListener('click', this.onClick);
  }

  private get shapes(): string[] {
    const symbols = (this.getAttribute('shapes') ?? 'integral').split(' ').filter((s) => Object.hasOwn(SHAPES, s));
    return this.image ? [PICTURE, ...symbols] : symbols;
  }

  private get shape(): string {
    return this.shapes[this.index % this.shapes.length] ?? 'integral';
  }

  /** The symbols need no picture: if it cannot load, they are simply all there is. */
  private loadPicture() {
    const src = this.getAttribute('picture');
    if (!src || this.image) return;
    const image = new Image();
    image.src = src;
    this.image = image;
    image.decode().catch(() => (this.image = null)).then(() => {
      if (this.isConnected) this.layout();
    });
  }

  private onMotionChange = () => {
    this.pointer.over = false;
    this.pointer.pull = 0; // reduced motion: no opening left around the pointer
    [this.pointer.x, this.pointer.y] = [this.pointer.tx, this.pointer.ty];
    this.layout();
  };

  private onMove = (e: PointerEvent) => {
    if (this.still.matches) return;
    const box = this.getBoundingClientRect();
    const p = this.pointer;
    p.tx = e.clientX - box.left;
    p.ty = e.clientY - box.top;
    if (p.pull < 0.02) [p.x, p.y] = [p.tx, p.ty]; // arriving: start under the pointer
    p.over = true;
    this.wake();
  };

  private onLeave = () => {
    this.pointer.over = false;
    this.wake();
  };

  private onClick = (e: MouseEvent) => {
    if (this.shapes.length < 2) return;
    this.index = (this.index + 1) % this.shapes.length;
    const box = this.getBoundingClientRect();
    this.morph(e.clientX - box.left, e.clientY - box.top);
  };

  /** Rebuilds the grid for the current size. Only the first one grows in. */
  private layout() {
    const w = this.clientWidth;
    const h = this.clientHeight;
    if (!w || !h) return;
    if (this.image && !this.image.naturalWidth) return; // laid out once the picture is here
    const first = this.dots.length === 0;
    this.toggleAttribute('data-ready', true); // from here on the field draws its own pointer
    const ratio = Math.min(devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * ratio);
    this.canvas.height = Math.round(h * ratio);
    this.canvas.getContext('2d')!.setTransform(ratio, 0, 0, ratio, 0, 0);

    const css = getComputedStyle(this);
    const color = (name: string) => css.getPropertyValue(name).trim();
    this.colors = { ink: color('--color-ink'), accent: color('--color-accent-line') };
    this.cell = parseFloat(color('--dot-cell')) || 14;

    const c = this.cell;
    const cols = Math.ceil(w / c);
    const rows = Math.ceil(h / c);
    const [ox, oy] = [(w - (cols - 1) * c) / 2, (h - (rows - 1) * c) / 2];
    this.dots = [];
    for (let i = 0; i < rows * cols; i++) {
      const hx = ox + (i % cols) * c;
      const hy = oy + Math.floor(i / cols) * c;
      this.dots.push({ hx, hy, x: hx, y: hy, vx: 0, vy: 0, from: 0, to: 0, r: 0, rgb: [0, 0, 0], tintFrom: 0, tintTo: 0, tint: 0 });
    }
    this.placePicture(w, h, ratio, cols, rows);
    if (first) this.morph(0, h);
    else {
      this.measure();
      this.settle();
      this.wake();
    }
  }

  /** Jumps to the end of any change under way. */
  private settle() {
    this.wave.end = 0;
    for (const d of this.dots) {
      d.r = d.from = d.to;
      d.tint = d.tintFrom = d.tintTo;
    }
    const shown = this.shape === PICTURE ? 1 : 0;
    this.reveal = { from: shown, to: shown, now: shown, start: 0, ms: 1 };
  }

  /** Draws the picture once at its final size, and reads one colour per dot from it. */
  private placePicture(w: number, h: number, ratio: number, cols: number, rows: number) {
    this.art = null;
    if (!this.image) return;
    const { naturalWidth: iw, naturalHeight: ih } = this.image;
    const art = document.createElement('canvas');
    art.width = this.canvas.width;
    art.height = this.canvas.height;
    const c = art.getContext('2d')!;
    c.scale(ratio, ratio);
    // Full width along the bottom; on a very wide element its top and bottom are cropped.
    const full = (w * ih) / iw;
    const shown = Math.min(full, h * 0.8);
    c.beginPath();
    c.rect(0, h - shown, w, shown);
    c.clip();
    c.imageSmoothingQuality = 'high';
    c.drawImage(this.image, 0, h - shown - (full - shown) / 2, w, full);
    const fade = c.createLinearGradient(0, h - shown, 0, h - shown * 0.72);
    fade.addColorStop(0, 'transparent');
    fade.addColorStop(1, '#000');
    c.globalCompositeOperation = 'destination-in';
    c.fillStyle = fade;
    c.fillRect(0, h - shown, w, shown);
    this.art = art;

    // The grid overshoots the element a little on each side: sample exactly one pixel per dot.
    const small = document.createElement('canvas');
    small.width = cols;
    small.height = rows;
    const sc = small.getContext('2d', { willReadFrequently: true })!;
    sc.imageSmoothingEnabled = false; // the paint under the dot, not a dull average around it
    sc.translate(cols / 2, rows / 2);
    sc.scale(1 / this.cell, 1 / this.cell);
    sc.drawImage(art, -w / 2, -h / 2, w, h);
    const { data } = sc.getImageData(0, 0, cols, rows);
    this.dots.forEach((d, i) => (d.rgb = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]));
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.fillStyle = this.colors.ink;
    sc.fillRect(0, 0, 1, 1);
    const ink = sc.getImageData(0, 0, 1, 1).data;
    this.inkRgb = [ink[0], ink[1], ink[2]];
  }

  /** Sets each dot's final radius from how much of its surroundings the symbol covers. */
  private measure() {
    const max = this.cell * 0.27;
    const min = Math.max(0.5, this.cell * 0.045);
    if (this.shape === PICTURE) {
      // Bright paint makes large dots, the night sky small ones.
      for (const d of this.dots) {
        d.to = min + (max * 1.5 - min) * (Math.max(...d.rgb) / 255) ** 0.8;
        d.tintTo = 1;
      }
      return;
    }
    for (const d of this.dots) d.tintTo = 0;
    const css = getComputedStyle(this);
    const pad = { l: parseFloat(css.paddingLeft), r: parseFloat(css.paddingRight), t: parseFloat(css.paddingTop), b: parseFloat(css.paddingBottom) };
    const w = this.clientWidth - pad.l - pad.r;
    const h = this.clientHeight - pad.t - pad.b;
    const size = Math.max(0, Math.min(w, h));
    const k = SAMPLES / this.cell; // px to samples
    const off = document.createElement('canvas');
    off.width = Math.ceil(this.clientWidth * k);
    off.height = Math.ceil(this.clientHeight * k);
    const c = off.getContext('2d', { willReadFrequently: true })!;
    c.scale(k, k);
    c.translate(pad.l + (w - size) / 2, pad.t + (h - size) / 2);
    c.scale(size / 100, size / 100);
    c.lineJoin = 'round';
    SHAPES[this.shape](c);
    const { data } = c.getImageData(0, 0, off.width, off.height);

    for (const d of this.dots) {
      // Average over 1.5 cells each way, so the edge fades out in smaller dots.
      let sum = 0;
      let n = 0;
      const [cx, cy] = [Math.round(d.hx * k), Math.round(d.hy * k)];
      for (let y = cy - 5; y <= cy + 5; y += 2) {
        for (let x = cx - 5; x <= cx + 5; x += 2) {
          n++;
          if (x >= 0 && y >= 0 && x < off.width && y < off.height) sum += data[(y * off.width + x) * 4 + 3];
        }
      }
      d.to = min + (max - min) * Math.min(1, (sum / n / 255) * 1.35);
    }
  }

  private morph(x: number, y: number) {
    for (const d of this.dots) [d.from, d.tintFrom] = [d.r, d.tint];
    this.measure();
    if (this.still.matches) {
      this.settle();
    } else {
      const start = performance.now();
      const far = Math.hypot(Math.max(x, this.clientWidth - x), Math.max(y, this.clientHeight - y));
      this.wave = { x, y, start, end: start + far / WAVE_SPEED + GROW_MS };
      // The picture leaves at once, baring its dots; it comes back over them once they are drawn.
      const from = this.reveal.now;
      this.reveal = this.shape === PICTURE
        ? { from, to: 1, now: from, start: this.wave.end - GROW_MS, ms: 900 }
        : { from, to: 0, now: from, start, ms: 280 };
    }
    this.wake();
  }

  private wake() {
    if (this.frame || !this.isConnected) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = 0;
    // Motion is tuned at 60 Hz: `step` keeps the same speed on faster or slower screens.
    const step = Math.min(2, Math.max(0.1, (now - this.last) / 16.7));
    this.last = now;
    const moving = this.advance(now, step);
    if (!moving && !this.pointer.pull) for (const d of this.dots) [d.x, d.y, d.vx, d.vy] = [d.hx, d.hy, 0, 0];
    this.draw();
    if (moving) this.frame = requestAnimationFrame(this.tick);
  };

  /** Moves everything one frame on. Returns false once all is at rest. */
  private advance(now: number, step: number): boolean {
    const p = this.pointer;
    const follow = 1 - 0.78 ** step;
    p.x += (p.tx - p.x) * follow;
    p.y += (p.ty - p.y) * follow;
    p.pull += ((p.over ? 1 : 0) - p.pull) * (1 - 0.88 ** step);
    if (!p.over && p.pull < 0.002) p.pull = 0;

    const waving = now < this.wave.end;
    const v = this.reveal;
    v.now = v.from + (v.to - v.from) * Math.min(1, Math.max(0, (now - v.start) / v.ms));
    const reach = REACH * this.cell;
    const hole = HOLE * this.cell * p.pull;
    const damping = 0.72 ** step;
    let moving = waving || v.now !== v.to || Math.hypot(p.tx - p.x, p.ty - p.y) > 0.1 || (p.over ? p.pull < 0.998 : p.pull > 0);

    for (const d of this.dots) {
      if (waving) {
        const delay = Math.hypot(d.hx - this.wave.x, d.hy - this.wave.y) / WAVE_SPEED;
        const part = ease(Math.min(1, Math.max(0, (now - this.wave.start - delay) / GROW_MS)));
        d.r = d.from + (d.to - d.from) * part;
        d.tint = d.tintFrom + (d.tintTo - d.tintFrom) * part;
      } else [d.r, d.tint] = [d.to, d.tintTo];

      // Everything within reach is squeezed outward, between the hole and the edge of the area.
      let [tx, ty] = [d.hx, d.hy];
      const [dx, dy] = [d.hx - p.x, d.hy - p.y];
      const dist = Math.hypot(dx, dy);
      if (hole > 0 && dist < reach && dist > 0.01) {
        const pushed = hole + dist * (1 - hole / reach);
        tx = p.x + (dx / dist) * pushed;
        ty = p.y + (dy / dist) * pushed;
      }
      d.vx = (d.vx + (tx - d.x) * 0.16 * step) * damping;
      d.vy = (d.vy + (ty - d.y) * 0.16 * step) * damping;
      d.x += d.vx * step;
      d.y += d.vy * step;
      if (Math.abs(d.vx) + Math.abs(d.vy) + Math.abs(tx - d.x) + Math.abs(ty - d.y) > 0.05) moving = true;
    }
    return moving;
  }

  private draw() {
    const c = this.canvas.getContext('2d')!;
    const p = this.pointer;
    const reach = REACH * this.cell;
    const shown = this.reveal.now;
    c.clearRect(0, 0, this.clientWidth, this.clientHeight);
    if (this.art && shown > 0) {
      c.globalAlpha = shown;
      c.drawImage(this.art, 0, 0, this.clientWidth, this.clientHeight);
      c.globalAlpha = 1;
      if (p.pull) {
        // Around the pointer the picture gives way to its dots.
        const hole = c.createRadialGradient(p.x, p.y, reach * OPEN, p.x, p.y, reach);
        hole.addColorStop(0, `rgb(6 5 14 / ${p.pull})`);
        hole.addColorStop(1, 'rgb(6 5 14 / 0)');
        c.globalCompositeOperation = 'source-atop';
        c.fillStyle = hole;
        c.fillRect(p.x - reach, p.y - reach, reach * 2, reach * 2);
        c.globalCompositeOperation = 'source-over';
      }
    }
    const faint = new Path2D();
    const ink = new Path2D();
    const limit = this.cell * 0.075;
    for (const d of this.dots) {
      // Dots crowded against the hole swell a little.
      const away = p.pull ? Math.hypot(d.x - p.x, d.y - p.y) / reach : 1;
      const near = Math.max(0, 1 - away);
      const r = d.r * (1 + near * 0.55 * p.pull);
      if (r < 0.1) continue;
      if (d.tint > 0) {
        // Its own colour, wherever the picture does not cover it.
        const bare = Math.max(1 - shown, p.pull * Math.min(1, near / (1 - OPEN)));
        if (bare < 0.01) continue;
        const [cr, cg, cb] = d.rgb.map((x, i) => Math.round(this.inkRgb[i] + (x - this.inkRgb[i]) * d.tint));
        c.fillStyle = `rgb(${cr} ${cg} ${cb} / ${bare})`;
        c.beginPath();
        c.arc(d.x, d.y, r, 0, Math.PI * 2);
        c.fill();
        continue;
      }
      const path = d.r < limit ? faint : ink;
      path.moveTo(d.x + r, d.y);
      path.arc(d.x, d.y, r, 0, Math.PI * 2);
    }
    // Translucent, so the grid shows on the aura as well as on the dark.
    c.fillStyle = this.colors.ink;
    c.globalAlpha = 0.4;
    c.fill(faint);
    c.globalAlpha = 1;
    c.fill(ink);
    if (p.pull > 0.01) {
      c.fillStyle = this.colors.accent;
      c.beginPath();
      c.arc(p.x, p.y, this.cell * 0.45 * p.pull, 0, Math.PI * 2);
      c.fill();
    }
  }
}

customElements.define('dot-field', DotField);
