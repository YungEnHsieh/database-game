/**
 * v2.36.2: shared pieces for a staff's effects (thunder first; fire and frost can reuse them):
 * - `SparkPool`: a fixed pool of additive sprites flying, shrinking and fading (no allocation after start-up);
 * - `Phases`: a tiny timeline state machine (the current phase and the ms spent in it);
 * - stand-in textures drawn with Canvas gradients, for when a painted sheet is missing or fails to load;
 * - `loadTexture`: an image as a Texture, or null when it does not exist / cannot be decoded (never throws).
 */
import { Container, Sprite, Texture, type Graphics } from 'pixi.js';

/**
 * Clear a Graphics only when it holds something (docs/SPEC-frontend-perf.md §2.2): Pixi v8's `clear()` marks it dirty and
 * rebuilds its GPU geometry even when it was already empty.
 */
export function wipe(g: Graphics): Graphics {
  return g.context.instructions.length ? g.clear() : g;
}

// ---------- additive spark pool ----------

export interface SparkOptions {
  x: number;
  y: number;
  texture: Texture;
  /** Velocity in world units per second. */
  vx?: number;
  vy?: number;
  life: number;
  /** Size in world units (the texture's longer side). */
  size: number;
  /** Size multiplier reached at the end of life. */
  endScale?: number;
  /** Stretch along the flight (1 = round): a streak for fast sparks. */
  stretch?: number;
  color?: number;
  alpha?: number;
  gravity?: number;
  drag?: number;
  /** Turn the sprite to its velocity (for streaks). */
  align?: boolean;
  /** Squash on y (ground glows seen at an angle), 1 = none. */
  squash?: number;
  /** v2.38.2: turning speed in radians per second (leaves); ignored with `align`. */
  spin?: number;
}

interface Spark {
  s: Sprite;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  end: number;
  stretch: number;
  squash: number;
  alpha: number;
  gravity: number;
  drag: number;
  align: boolean;
  spin: number;
}

/** A fixed pool of additive sprites. When it is full new sparks are dropped (like Particles). */
export class SparkPool extends Container {
  private readonly pool: Spark[] = [];
  private free: number[] = [];

  constructor(capacity: number, blend: 'add' | 'normal' = 'add') {
    super();
    for (let i = 0; i < capacity; i++) {
      const s = new Sprite(Texture.WHITE);
      s.anchor.set(0.5);
      s.visible = false;
      s.blendMode = blend;
      this.addChild(s);
      this.pool.push({ s, vx: 0, vy: 0, life: 0, max: 1, size: 1, end: 0, stretch: 1, squash: 1, alpha: 1, gravity: 0, drag: 0, align: false, spin: 0 });
      this.free.push(i);
    }
  }

  get active(): number {
    return this.pool.length - this.free.length;
  }

  spawn(o: SparkOptions): void {
    const i = this.free.pop();
    if (i === undefined) return;
    const p = this.pool[i]!;
    const s = p.s;
    s.texture = o.texture;
    s.tint = o.color ?? 0xffffff;
    s.position.set(o.x, o.y);
    p.vx = o.vx ?? 0;
    p.vy = o.vy ?? 0;
    p.life = p.max = Math.max(1, o.life);
    p.size = o.size / Math.max(1, o.texture.width, o.texture.height);
    p.end = o.endScale ?? 0.2;
    p.stretch = o.stretch ?? 1;
    p.squash = o.squash ?? 1;
    p.alpha = o.alpha ?? 1;
    p.gravity = o.gravity ?? 0;
    p.drag = o.drag ?? 0;
    p.align = o.align ?? false;
    p.spin = o.spin ?? 0;
    s.rotation = p.align ? Math.atan2(p.vy, p.vx) : Math.random() * Math.PI * 2;
    if (p.squash !== 1) s.rotation = 0;
    this.place(p, 1);
    s.visible = true;
  }

  private place(p: Spark, k: number): void {
    const sc = p.size * (p.end + (1 - p.end) * k);
    p.s.scale.set(sc * p.stretch, sc * p.squash);
    p.s.alpha = p.alpha * Math.min(1, k * 2);
  }

  update(dtMs: number): void {
    const dt = dtMs / 1000;
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i]!;
      if (!p.s.visible) continue;
      p.life -= dtMs;
      if (p.life <= 0) {
        p.s.visible = false;
        this.free.push(i);
        continue;
      }
      if (p.drag) {
        const d = Math.max(0, 1 - p.drag * dt);
        p.vx *= d;
        p.vy *= d;
      }
      p.vy += p.gravity * dt;
      p.s.x += p.vx * dt;
      p.s.y += p.vy * dt;
      if (p.align) p.s.rotation = Math.atan2(p.vy, p.vx);
      else if (p.spin) p.s.rotation += p.spin * dt;
      this.place(p, p.life / p.max);
    }
  }

  clearAll(): void {
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i]!;
      if (!p.s.visible) continue;
      p.s.visible = false;
      this.free.push(i);
    }
  }
}

/** Pooled plain sprites (glows, bursts, clouds) handed out and given back by the effect that owns them. */
export class SpritePool {
  private readonly spare: Sprite[] = [];

  constructor(
    private readonly layer: Container,
    private readonly blend: 'add' | 'normal' = 'add',
  ) {}

  take(texture: Texture): Sprite {
    let s = this.spare.pop();
    if (!s) {
      s = new Sprite(texture);
      s.anchor.set(0.5);
      s.blendMode = this.blend;
      this.layer.addChild(s);
    }
    s.texture = texture;
    s.visible = true;
    s.alpha = 1;
    s.tint = 0xffffff;
    s.rotation = 0;
    s.scale.set(1);
    return s;
  }

  give(s: Sprite): void {
    s.visible = false;
    this.spare.push(s);
  }
}

// ---------- timeline ----------

/** A timeline state machine: the current phase and how long it has run (ms). */
export class Phases<P extends string> {
  phase: P;
  /** ms spent in the current phase. */
  t = 0;

  constructor(first: P) {
    this.phase = first;
  }

  go(p: P): void {
    this.phase = p;
    this.t = 0;
  }

  update(dt: number): void {
    this.t += dt;
  }

  /** Progress through the current phase if it lasts `ms` (0..1). */
  u(ms: number): number {
    return Math.min(1, this.t / Math.max(1, ms));
  }
}

export const easeOut = (u: number): number => 1 - (1 - u) * (1 - u);
export const easeIn = (u: number): number => u * u;
export const lerp = (a: number, b: number, u: number): number => a + (b - a) * u;

// ---------- stand-in textures (Canvas gradients) ----------

function canvas(w: number, h = w): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

const rgba = (hex: number, a: number): string => `rgba(${(hex >> 16) & 255},${(hex >> 8) & 255},${hex & 255},${a})`;

/** A solid white rounded rect, corner radius `r` (`w = h = 2r`: a disc), to tint and scale (docs/SPEC-frontend-perf.md §2.3). */
export function roundTexture(w: number, h: number, r: number): Texture {
  const [c, g] = canvas(w, h);
  g.fillStyle = '#fff';
  g.beginPath();
  g.roundRect(0, 0, w, h, r);
  g.fill();
  return Texture.from(c);
}

/** A soft round glow: `stops` are [position 0..1, colour, alpha] from the centre out (ends transparent). Black-free, for additive use. */
export function glowTexture(size: number, stops: readonly (readonly [number, number, number])[]): Texture {
  const [c, g] = canvas(size);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  for (const [at, color, a] of stops) grad.addColorStop(at, rgba(color, a));
  grad.addColorStop(1, rgba(stops[stops.length - 1]?.[1] ?? 0xffffff, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return Texture.from(c);
}

/** A star-shaped flare: a glow with thin rays (`rays` of them), for hit sparks and bursts. */
export function flareTexture(size: number, rays: number, core: number, color: number): Texture {
  const [c, g] = canvas(size);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r * 0.55);
  grad.addColorStop(0, rgba(core, 1));
  grad.addColorStop(0.3, rgba(color, 0.8));
  grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = 'lighter';
  for (let k = 0; k < rays; k++) {
    const a = (k / rays) * Math.PI * 2 + (k % 2) * 0.2;
    const len = r * (k % 2 ? 0.6 : 0.98);
    g.save();
    g.translate(r, r);
    g.rotate(a);
    const lg = g.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, rgba(core, 0.9));
    lg.addColorStop(1, rgba(color, 0));
    g.fillStyle = lg;
    g.beginPath();
    g.moveTo(0, -size * 0.02);
    g.lineTo(len, 0);
    g.lineTo(0, size * 0.02);
    g.closePath();
    g.fill();
    g.restore();
  }
  return Texture.from(c);
}

/**
 * A magic circle seen from above (concentric rings, runic ticks, a hexagram), glowing on transparent, for additive use.
 * v2.38: bold lines — it is drawn squashed to under half its height on the ground, so thin ones vanish.
 */
export function circleTexture(size: number, core: number, color: number): Texture {
  const [c, g] = canvas(size);
  const r = size / 2;
  g.translate(r, r);
  // A soft disc of light under it all.
  const disc = g.createRadialGradient(0, 0, 0, 0, 0, r * 0.95);
  disc.addColorStop(0, rgba(color, 0.35));
  disc.addColorStop(0.7, rgba(color, 0.18));
  disc.addColorStop(1, rgba(color, 0));
  g.fillStyle = disc;
  g.fillRect(-r, -r, size, size);
  const stroke = (w: number, draw: () => void) => {
    // Each line twice: a wide golden glow, then the bright line.
    g.shadowBlur = 0;
    g.strokeStyle = rgba(color, 0.55);
    g.lineWidth = w * 2.6;
    draw();
    g.strokeStyle = rgba(core, 1);
    g.lineWidth = w;
    draw();
  };
  const ring = (rr: number) => () => {
    g.beginPath();
    g.arc(0, 0, rr, 0, Math.PI * 2);
    g.stroke();
  };
  stroke(size * 0.03, ring(r * 0.9));
  stroke(size * 0.016, ring(r * 0.76));
  stroke(size * 0.018, ring(r * 0.4));
  // Runic ticks between the two outer rings.
  stroke(size * 0.014, () => {
    g.beginPath();
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const r0 = r * (k % 2 ? 0.79 : 0.77);
      g.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      g.lineTo(Math.cos(a) * r * 0.87, Math.sin(a) * r * 0.87);
    }
    g.stroke();
  });
  // A hexagram: two triangles.
  stroke(size * 0.02, () => {
    for (const off of [-Math.PI / 2, Math.PI / 2]) {
      g.beginPath();
      for (let k = 0; k <= 3; k++) {
        const a = off + (k / 3) * Math.PI * 2;
        const x = Math.cos(a) * r * 0.74;
        const y = Math.sin(a) * r * 0.74;
        if (k === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
    }
  });
  return Texture.from(c);
}

/** A soft cloud of overlapping puffs (deterministic per `seed`), dark on top of a lighter belly, for normal blending. */
export function cloudTexture(w: number, h: number, seed: number, top: number, belly: number): Texture {
  const [c, g] = canvas(w, h);
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  // Soft edges: everything is drawn blurred (puffs melt into one mass instead of a row of balls).
  g.filter = `blur(${Math.round(h * 0.05)}px)`;
  // A flat dark base along the bottom…
  g.fillStyle = rgba(top, 0.92);
  g.beginPath();
  g.ellipse(w * 0.5, h * 0.66, w * 0.36, h * 0.16, 0, 0, Math.PI * 2);
  g.fill();
  // …then puffs of mixed sizes scattered over it, bigger towards the middle, the tallest ones off-centre.
  const puffs = 16;
  for (let k = 0; k < puffs; k++) {
    const f = rnd();
    const x = w * (0.16 + 0.68 * f);
    const mid = Math.sin(f * Math.PI);
    const r = h * (0.1 + 0.16 * mid) * (0.7 + rnd() * 0.6);
    const y = h * 0.66 - mid * h * (0.12 + rnd() * 0.16);
    const grad = g.createRadialGradient(x - r * 0.25, y - r * 0.35, r * 0.05, x, y, r);
    grad.addColorStop(0, rgba(belly, 0.95));
    grad.addColorStop(0.55, rgba(top, 0.95));
    grad.addColorStop(1, rgba(top, 0));
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  return Texture.from(c);
}

// ---------- loading ----------

/** An image file as a Texture, or null when it is missing or cannot be decoded (never throws). */
export async function loadTexture(url: string): Promise<Texture | null> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth) return null;
    return Texture.from(img);
  } catch {
    return null;
  }
}
