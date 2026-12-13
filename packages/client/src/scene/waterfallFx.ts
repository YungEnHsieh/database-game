import { Container, NineSliceSprite, type Sprite, type Texture } from 'pixi.js';
import { SpritePool, roundTexture } from './fxKit.js';

/**
 * v2.23.10 waterfall island (island variant 2): a little flowing water drawn over the painted waterfall, which itself
 * is left as it is. No glows or blurs: 2 bands and at most 5 drops, white shapes made once and tinted (docs/SPEC-frontend-perf.md
 * §2.3: a frame only moves, sizes and fades them).
 *
 * Geometry is in art pixels relative to the island's anchor (like ISLAND_FOOT; 1 art px = ISLAND_TEX texture px of
 * `islands.webp`): the fall runs over x X0…X1 from the lip at TOP to where it meets the splash at BOTTOM, and the
 * splash is centred at (SPLASH_X, BOTTOM).
 */
export const WATERFALL_VARIANT = 2;
const X0 = 2.6;
const X1 = 6.3;
const TOP = 4;
const BOTTOM = 13.6;
/** The painted foam at the foot spans about ±FOAM art px around SPLASH_X; drops start at its edge so they show against the sky. */
const FOAM = 2.4;
const SPLASH_X = 4.5;

/** The two bands: centre (art px, inside X0…X1), width, length, loop time (ms), phase (0…1), alpha. */
const BANDS = [
  { x: 3.7, w: 0.45, len: 2.8, ms: 1150, phase: 0, alpha: 0.38 },
  { x: 5.3, w: 0.35, len: 2.2, ms: 1500, phase: 0.55, alpha: 0.25 },
] as const;
const BAND_COLOR = 0xc5eff8;

/** The splash: this many drops alive at once (3–5), each living LIFE_MS. */
const DROPS_MIN = 3;
const DROPS_MAX = 5;
const LIFE_MS = [400, 700] as const;
const DROP_COLORS = [0xd9f5fc, 0xa9e5f4] as const;
/** Sideways speed (art px / s), first upward speed, gravity (art px / s²); drop radii (art px). */
const DROP_VX = [1.5, 3.2] as const;
const DROP_VY = [-2.6, -1] as const;
const DROP_G = 9;
const DROP_R = [0.28, 0.42] as const;

interface Drop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  r: number;
  s: Sprite;
}

/** The white shapes (texture px): a capsule `CAP` wide whose round ends stay round as a band stretches, and a disc. */
const CAP = 16;
let tex: { band: Texture; drop: Texture } | null = null;

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

export class WaterfallFx extends Container {
  private readonly drops: Drop[] = [];
  private readonly bands: NineSliceSprite[];
  private readonly pool = new SpritePool(this, 'normal');
  /** How many drops to keep alive; picked again now and then so the splash breathes. */
  private target = 4;
  private retarget = 0;

  constructor() {
    super();
    tex ??= { band: roundTexture(CAP, CAP * 2, CAP / 2), drop: roundTexture(CAP, CAP, CAP / 2) };
    const band = tex.band;
    this.bands = BANDS.map((b) => {
      const s = new NineSliceSprite({ texture: band, leftWidth: 0, rightWidth: 0, topHeight: CAP / 2, bottomHeight: CAP / 2, width: CAP });
      s.tint = BAND_COLOR;
      return this.addChild(s);
    });
  }

  /** `k`: screen px per art px (IslandView's scale). */
  draw(now: number, dt: number, k: number): void {
    const span = BOTTOM - TOP;
    // Bands: a segment sliding down the fall and wrapping, clipped to the fall. Drawn in texture px scaled to the band's
    // width, so the stretched middle keeps the round ends round.
    BANDS.forEach((b, i) => {
      const s = this.bands[i]!;
      const t = (now / b.ms + b.phase) % 1;
      const head = TOP + t * (span + b.len);
      const y0 = Math.max(TOP, head - b.len);
      const y1 = Math.min(BOTTOM, head);
      // Hidden by alpha, not `visible`: a visibility flip makes Pixi rebuild the stage's draw list.
      s.alpha = y1 - y0 >= 0.1 ? b.alpha : 0;
      if (!s.alpha) return;
      const x = Math.max(X0, Math.min(X1 - b.w, b.x - b.w / 2));
      const sc = (b.w * k) / CAP;
      s.scale.set(sc);
      s.position.set(x * k, y0 * k);
      s.height = ((y1 - y0) * k) / sc;
    });

    // Drops: thrown out from the foot of the fall, a little up and away, falling back and fading.
    const s = Math.min(dt, 50) / 1000;
    this.retarget -= dt;
    if (this.retarget <= 0) {
      this.target = DROPS_MIN + Math.floor(Math.random() * (DROPS_MAX - DROPS_MIN + 1));
      this.retarget = rand(600, 1200);
    }
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i]!;
      d.age += dt;
      if (d.age >= d.life) {
        this.pool.give(d.s);
        this.drops.splice(i, 1);
        continue;
      }
      d.vy += DROP_G * s;
      d.x += d.vx * s;
      d.y += d.vy * s;
    }
    // At most one new drop per frame, so they leave one after another rather than in bursts.
    if (this.drops.length < this.target) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const s = this.pool.take(tex!.drop);
      s.tint = DROP_COLORS[Math.floor(Math.random() * DROP_COLORS.length)]!;
      this.drops.push({
        x: SPLASH_X + side * rand(FOAM - 0.6, FOAM),
        y: BOTTOM + rand(0.2, 0.9),
        vx: side * rand(...DROP_VX),
        vy: rand(...DROP_VY),
        age: 0,
        life: rand(...LIFE_MS),
        r: rand(...DROP_R),
        s,
      });
    }
    for (const d of this.drops) {
      const sc = (2 * d.r * k) / CAP;
      d.s.position.set(d.x * k, d.y * k);
      d.s.scale.set(sc, sc * 0.75);
      d.s.alpha = 0.9 * (1 - d.age / d.life);
    }
  }

  /** Drop everything (the island froze): the drops start again from nothing when it thaws. */
  reset(): void {
    for (const d of this.drops) this.pool.give(d.s);
    this.drops.length = 0;
  }
}
