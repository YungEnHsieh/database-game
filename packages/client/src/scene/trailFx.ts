import { Container, Sprite, Texture } from 'pixi.js';
import { GROUND_S } from './feetRing.js';
import { SpritePool, easeOut, glowTexture, lerp } from './fxKit.js';
import { starTexture, type SkinFxStyle } from './staffSkinFx.js';

/**
 * v2.39.1 the shop's bolt trails (docs/SPEC-v2.39.1.md §1.14): an extra layer behind a bolt whose shooter wears a trail
 * cosmetic, in its colour — the bolt and its staff's own pieces stay as they are (you still read the staff). Every number
 * here; lengths world units, times ms. Emitted by distance, not time, so a slow seed and a fast fireball leave the same
 * density; pooled sprites only (no Graphics redrawn a frame).
 *
 *  ribbon: a soft streak every `step` along the flight, `width` wide, fading and thinning over `life` (normal
 *          blending: additive light washes out to white on the bright sky, the colour must read), with a bright core
 *          down its middle (`core` × as wide, additive, the colour lightened by `coreWhite`);
 *  motes: a twinkling mote every `moteStep`, drifting, `moteSize`, living `moteLife`;
 *  ring: where the bolt lands, a ring on the ground from `ringR0` to `ringR1` in `ringMs`;
 *  size: a bolt's trail is as much bigger as the bolt (an ultimate bolt drawn 1.75 × as big leaves a trail 1.75 × as
 *        wide, motes as much denser, a ring as much bigger); an ultimate's trail also lives `ultLife` × longer
 *        (`ultWidth` / `ultMotes`: an ultimate streak with no bolt size given);
 *  streak: the thunder staff has no bolt in flight — its trail is an afterglow in the lightning's own shape (main path
 *          and branches), laid at once as the bolt is about to go (`streakLife` × the ribbon's life, a ring at its end).
 */
export const TRAIL_FX = {
  step: 6,
  width: 20,
  /** v2.39.1: × the width for a normal bolt's trail and for a bigger (ultimate) bolt's, on top of its size. */
  smallK: 1.2,
  bigK: 1.5,
  life: 430,
  alpha: 0.8,
  /**
   * A bolt's trail is drawn over the bolt, but each piece comes in over `fadeInMs` from clear: right at the bolt's head
   * it is nearly see-through, thickening behind it — a light veil over the bolt rather than a strip covering it.
   */
  fadeInMs: 120,
  moteStep: 20,
  moteSize: 12,
  moteLife: 700,
  moteDrift: 20,
  ringR0: 10,
  ringR1: 46,
  ringMs: 480,
  ringAlpha: 0.95,
  core: 0.32,
  coreWhite: 0.45,
  streakLife: 1.4,
  /** A streak along a bolt: × the bolt's glow width, and its core × the bolt's main-line share of that. */
  boltWidth: 1.15,
  boltCore: 1.4,
  ultWidth: 1.6,
  ultMotes: 2,
  ultLife: 1.5,
  /** At most this many trail sprites alive at once (ribbon + motes + rings): new ones are skipped past it. */
  cap: 900,
  /**
   * docs/SPEC-starry-staff.md §6 the starry trail: the ribbon `starWidth` × as wide (a nebula band), and its motes are little
   * four-point stars, denser (`starStep`), smaller (`starSize`), slower (`starDrift`), lasting `starLife`, lighter (`starWhite`).
   */
  starWidth: 1.25,
  starStep: 11,
  starSize: 10,
  starDrift: 8,
  starLife: 1100,
  starWhite: 0.55,
} as const;

interface Bit {
  s: Sprite;
  age: number;
  life: number;
  kind: 'ribbon' | 'core' | 'mote' | 'ring';
  /** Full scale (x, y) and drift (world units a second). */
  sx: number;
  sy: number;
  vx: number;
  vy: number;
  a: number;
  /** v2.39.1: ms it takes to come in (0: at once) — a bolt's trail is laid at its head, over it, so it must start clear. */
  inMs?: number;
}

/** Where a shot's trail last emitted from, and the distance carried over. */
interface Track {
  x: number;
  y: number;
  ribbon: number;
  mote: number;
}

let tex: { glow: Texture; mote: Texture; ring: Texture } | null = null;
function textures(): { glow: Texture; mote: Texture; ring: Texture } {
  if (tex) return tex;
  const ring = document.createElement('canvas');
  ring.width = ring.height = 128;
  const g = ring.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.62, 'rgba(255,255,255,0.08)');
  grad.addColorStop(0.82, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.92, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  tex = {
    glow: glowTexture(64, [
      [0, 0xffffff, 0.95],
      [0.4, 0xffffff, 0.5],
      [0.8, 0xffffff, 0.1],
    ]),
    mote: glowTexture(24, [
      [0, 0xffffff, 1],
      [0.25, 0xffffff, 0.9],
      [0.6, 0xffffff, 0.25],
    ]),
    ring: Texture.from(ring),
  };
  return tex;
}

/** `c` mixed `u` of the way to white. */
function lighten(c: number, u: number): number {
  const ch = (sh: number) => Math.round(((c >> sh) & 255) * (1 - u) + 255 * u);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** The bolt trails of every shot in flight (Projectiles feeds it each frame). */
export class TrailFx extends Container {
  /** The ribbon (normal blending, under) and the motes and rings (additive light, over). */
  private readonly soft = new Container();
  private readonly light = new Container();
  private readonly softPool = new SpritePool(this.soft, 'normal');
  private readonly pool = new SpritePool(this.light, 'add');

  constructor() {
    super();
    this.addChild(this.soft, this.light);
  }
  private bits: Bit[] = [];
  private readonly tracks = new Map<number, Track>();
  /** docs/SPEC-starry-staff.md: per shot, its staff skin's trail style (none: the plain trail). */
  private readonly styles = new Map<number, SkinFxStyle>();

  /** docs/SPEC-starry-staff.md: shot `id`'s trail is drawn in `style`. */
  setStyle(id: number, style: SkinFxStyle): void {
    this.styles.set(id, style);
  }

  private give(b: { s: Sprite; kind: Bit['kind'] }): void {
    (b.kind === 'ribbon' ? this.softPool : this.pool).give(b.s);
  }

  private add(b: Omit<Bit, 'age'>): void {
    if (this.bits.length >= TRAIL_FX.cap) {
      this.give(b);
      return;
    }
    // Shown from this frame on, before the next update sets its alpha: a piece that comes in starts clear (the pool hands
    // sprites out opaque, and a bolt's newest pieces sit right on its head).
    b.s.alpha = b.inMs ? 0 : b.a;
    this.bits.push({ ...b, age: 0 });
  }

  /** Shot `id`'s bolt is at (x, y) now, drawn `size` × a normal bolt, its shooter's trail colour `color` (an ultimate when `ult`). */
  follow(id: number, x: number, y: number, color: number, size: number, ult: boolean): void {
    const T = TRAIL_FX;
    const t = textures();
    let tr = this.tracks.get(id);
    if (!tr) {
      this.tracks.set(id, { x, y, ribbon: 0, mote: 0 });
      return;
    }
    const dx = x - tr.x;
    const dy = y - tr.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.01) return;
    const dir = Math.atan2(dy, dx);
    const starry = this.styles.get(id) === 'stars';
    const width = T.width * size * (size > 1 ? T.bigK : T.smallK) * (starry ? T.starWidth : 1);
    const life = T.life * (ult ? T.ultLife : 1);
    // Ribbon pieces, each spanning one step, laid along what was flown since the last frame.
    tr.ribbon += d;
    while (tr.ribbon >= T.step) {
      tr.ribbon -= T.step;
      const back = tr.ribbon / d;
      const px = x - dx * back;
      const py = y - dy * back;
      const s = this.softPool.take(t.glow);
      s.tint = color;
      s.position.set(px, py);
      s.rotation = dir;
      const sx = (T.step * 2.2) / t.glow.width;
      const sy = width / t.glow.height;
      s.scale.set(sx, sy);
      this.add({ s, life, kind: 'ribbon', sx, sy, vx: 0, vy: 0, a: T.alpha, inMs: T.fadeInMs });
      const c = this.pool.take(t.glow);
      c.tint = lighten(color, T.coreWhite);
      c.position.set(px, py);
      c.rotation = dir;
      c.scale.set(sx, sy * T.core);
      this.add({ s: c, life: life * 0.8, kind: 'core', sx, sy: sy * T.core, vx: 0, vy: 0, a: 0.9, inMs: T.fadeInMs });
    }
    // Motes, now and then, drifting off (docs/SPEC-starry-staff.md: little twinkling stars for the starry trail).
    tr.mote += d * size;
    const step = starry ? T.starStep : T.moteStep;
    while (tr.mote >= step) {
      tr.mote -= step;
      const mt = starry ? starTexture() : t.mote;
      const s = this.pool.take(mt);
      s.tint = starry ? lighten(color, T.starWhite) : color;
      s.position.set(x + (Math.random() - 0.5) * width, y + (Math.random() - 0.5) * width);
      const k = ((starry ? T.starSize : T.moteSize) * (0.7 + Math.random() * 0.6)) / mt.width;
      s.scale.set(k);
      s.rotation = starry ? Math.random() * Math.PI : 0;
      const a = Math.random() * Math.PI * 2;
      const drift = starry ? T.starDrift : T.moteDrift;
      const life = (starry ? T.starLife : T.moteLife) * (ult ? T.ultLife : 1);
      this.add({ s, life, kind: 'mote', sx: k, sy: k, vx: Math.cos(a) * drift, vy: Math.sin(a) * drift - (starry ? 4 : 10), a: 1, inMs: T.fadeInMs });
    }
    tr.x = x;
    tr.y = y;
  }

  /**
   * v2.39.1 thunder: the trail as an afterglow in the lightning's own shape, laid at once — its main path (x, y, x, y, …
   * from the staff to the target) and its branches (`branchK` × as wide, `branchAlpha` × as strong) — then a ring at
   * the main path's end. `bolt`: the lightning's widths (the afterglow is as wide); none: the usual trail width.
   */
  streak(
    l: { main: readonly number[]; branches: readonly (readonly number[])[] },
    color: number,
    ult: boolean,
    bolt?: { glow: number; main: number },
    branchK = 0.4,
    branchAlpha = 0.6,
  ): void {
    const T = TRAIL_FX;
    // As wide as the bolt it follows (its glow; the core as wide as its main line), else the usual trail width.
    const width = bolt ? bolt.glow * T.boltWidth : T.width * (ult ? T.ultWidth : 1);
    const core = bolt ? Math.min(0.6, (bolt.main / bolt.glow) * T.boltCore) : T.core;
    const life = T.life * T.streakLife * (ult ? T.ultLife : 1);
    this.layPath(l.main, color, width, core, life, 1, ult ? T.ultMotes : 1);
    for (const b of l.branches) this.layPath(b, color, width * branchK, core, life * 0.85, branchAlpha, 0.4);
    const n = l.main.length;
    // The ring as much bigger as the bolt (the thunder strike's is far wider than its chain).
    if (n >= 2) this.end(-1, { x: l.main[n - 2]!, y: l.main[n - 1]!, color, ult, size: Math.max(1, width / T.width) });
  }

  /** Lay ribbon (and core) pieces along a polyline at once, `alpha` × as strong, motes `moteK` × as dense. */
  private layPath(pts: readonly number[], color: number, width: number, core: number, life: number, alpha: number, moteK: number): void {
    const T = TRAIL_FX;
    const t = textures();
    let carry = 0;
    let mote = 0;
    for (let k = 2; k + 1 < pts.length; k += 2) {
      const x0 = pts[k - 2]!;
      const y0 = pts[k - 1]!;
      const x1 = pts[k]!;
      const y1 = pts[k + 1]!;
      const d = Math.hypot(x1 - x0, y1 - y0);
      if (d < 0.01) continue;
      const dir = Math.atan2(y1 - y0, x1 - x0);
      // Short pieces where the path bends sharply, so the jags keep their shape.
      const step = Math.min(T.step, Math.max(2, d / 2));
      let at = step - carry;
      for (; at <= d; at += step) {
        const px = x0 + ((x1 - x0) * at) / d;
        const py = y0 + ((y1 - y0) * at) / d;
        // Further along it lasts a little longer: the glow fades from the staff to the target.
        const along = k / pts.length;
        const s = this.softPool.take(t.glow);
        s.tint = color;
        s.position.set(px, py);
        s.rotation = dir;
        const sx = (step * 2.2) / t.glow.width;
        const sy = width / t.glow.height;
        s.scale.set(sx, sy);
        this.add({ s, life: life * (0.8 + 0.4 * along), kind: 'ribbon', sx, sy, vx: 0, vy: 0, a: T.alpha * alpha });
        const c = this.pool.take(t.glow);
        c.tint = lighten(color, T.coreWhite);
        c.position.set(px, py);
        c.rotation = dir;
        c.scale.set(sx, sy * core);
        this.add({ s: c, life: life * 0.8 * (0.8 + 0.4 * along), kind: 'core', sx, sy: sy * core, vx: 0, vy: 0, a: 0.9 * alpha });
        mote += step * moteK;
        if (mote >= T.moteStep) {
          mote -= T.moteStep;
          const m = this.pool.take(t.mote);
          m.tint = color;
          m.position.set(px + (Math.random() - 0.5) * width, py + (Math.random() - 0.5) * width);
          const mk = (T.moteSize * (0.7 + Math.random() * 0.6)) / t.mote.width;
          m.scale.set(mk);
          const a = Math.random() * Math.PI * 2;
          this.add({ s: m, life: T.moteLife, kind: 'mote', sx: mk, sy: mk, vx: Math.cos(a) * T.moteDrift, vy: Math.sin(a) * T.moteDrift - 10, a: 1 });
        }
      }
      carry = d - (at - step);
    }
  }

  /** Shot `id` is over; it landed at (x, y) when `landed` (a ring there in `color`). */
  end(id: number, landed: { x: number; y: number; color: number; ult: boolean; size?: number } | null): void {
    this.tracks.delete(id);
    this.styles.delete(id);
    if (!landed) return;
    const T = TRAIL_FX;
    const t = textures();
    const s = this.pool.take(t.ring);
    s.tint = landed.color;
    s.position.set(landed.x, landed.y);
    // `sx` carries the ring's size (× the radii).
    this.add({ s, life: T.ringMs, kind: 'ring', sx: landed.size ?? (landed.ult ? T.ultWidth : 1), sy: 0, vx: 0, vy: 0, a: T.ringAlpha * (landed.ult ? 1.2 : 1) });
  }

  update(dt: number): void {
    const T = TRAIL_FX;
    const ringTex = textures().ring;
    this.bits = this.bits.filter((b) => {
      b.age += dt;
      const u = b.age / b.life;
      if (u >= 1) {
        this.give(b);
        return false;
      }
      // Coming in from clear (a bolt's trail: see-through at the bolt's head), then fading out.
      const r0 = b.inMs ? Math.min(1, b.age / b.inMs) : 1;
      const come = r0 * r0 * (3 - 2 * r0);
      if (b.kind === 'ribbon' || b.kind === 'core') {
        b.s.alpha = b.a * (1 - u) * come;
        b.s.scale.set(b.sx, b.sy * (1 - 0.7 * u));
      } else if (b.kind === 'mote') {
        b.s.x += (b.vx * dt) / 1000;
        b.s.y += (b.vy * dt) / 1000;
        // A twinkle: a quick flicker as it fades.
        b.s.alpha = (1 - u) * (0.65 + 0.35 * Math.sin(b.age / 45)) * come;
        b.s.scale.set(b.sx * (1 - 0.5 * u));
      } else {
        const r = lerp(T.ringR0, T.ringR1, easeOut(u)) * b.sx;
        b.s.scale.set((r * 2) / ringTex.width, (r * 2 * GROUND_S) / ringTex.height);
        b.s.alpha = b.a * (1 - u);
      }
      return true;
    });
  }

  clearAll(): void {
    for (const b of this.bits) this.give(b);
    this.bits = [];
    this.tracks.clear();
  }
}
