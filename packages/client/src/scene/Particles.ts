import { Container, Graphics, Sprite, type Renderer, type Texture } from 'pixi.js';
import { art } from '../assets/load.js';
import { vineArt } from '../assets/vineArt.js';
import { SIZES } from '../theme.js';

/** v2.23.4: `flame` and `ember` are the fire staff's painted fragments and sparks (sprites/fire.webp, a random one of each
 * per particle; spawn them with color 0xffffff). */
export type ParticleShape = 'dot' | 'diamond' | 'spark' | 'flame' | 'ember' | 'shard' | 'mote' | 'twinkle' | 'chip' | 'leaf' | 'petal' | 'pollen' | 'star';
/** Direction the painted flame fragments' tips point in their textures (up, leaning right). */
const FLAME_TIP = -Math.PI / 3;

export interface EmitOptions {
  x: number;
  y: number;
  color: number;
  /** Velocity in world units per second. */
  vx?: number;
  vy?: number;
  life?: number;
  size?: number;
  /** Size multiplier reached at the end of life. */
  endScale?: number;
  gravity?: number;
  drag?: number;
  alpha?: number;
  shape?: ParticleShape;
  spin?: number;
  /** The tint it ends its life in (it goes from `color` to this; a tint, nothing is drawn again). */
  endColor?: number;
}

interface P {
  sprite: Sprite;
  active: boolean;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  endScale: number;
  gravity: number;
  drag: number;
  alpha: number;
  spin: number;
  color: number;
  /** -1: it keeps its colour. */
  endColor: number;
}

/** a → b by k (0..1), per channel. */
function mix(a: number, b: number, k: number): number {
  const ch = (s: number) => {
    const x = (a >> s) & 0xff;
    const y = (b >> s) & 0xff;
    return Math.round(x + (y - x) * k) << s;
  };
  return ch(16) | ch(8) | ch(0);
}

/**
 * Fixed-size particle pool (SIZES.maxParticles sprites, created once). Shapes
 * are small textures generated from Graphics at start-up, plus (v2.23.4) the fire staff's two painted ones.
 * When the pool is full new particles are dropped.
 */
export class Particles extends Container {
  private readonly pool: P[] = [];
  private readonly textures: Record<ParticleShape, Texture | readonly Texture[]>;
  private free: number[] = [];

  constructor(renderer: Renderer) {
    super();
    const dot = new Graphics().circle(16, 16, 16).fill(0xffffff);
    const diamond = new Graphics().poly([16, 0, 28, 16, 16, 32, 4, 16]).fill(0xffffff);
    const spark = new Graphics().ellipse(16, 16, 16, 6).fill(0xffffff);
    this.textures = {
      dot: renderer.generateTexture({ target: dot, resolution: 1 }),
      diamond: renderer.generateTexture({ target: diamond, resolution: 1 }),
      spark: renderer.generateTexture({ target: spark, resolution: 1 }),
      flame: art().fire.flame,
      ember: art().fire.spark,
      // v2.23.4 the wand's pieces: violet shards, motes and little four-point stars.
      shard: art().arcane.shard,
      mote: art().arcane.mote,
      twinkle: art().arcane.twinkle,
      // v2.23.6 the frost staff's ice chips (the loose crystals of its sheet).
      chip: art().frost.chip,
      // v2.38.2 the vine staff's leaves and pollen (assets/vineArt.ts); petals are leaves too.
      leaf: vineArt().leaves,
      petal: vineArt().leaves,
      pollen: vineArt().pollen,
      // the cast sheet's star frames (loaded for every match, whatever the staffs)
      star: art().cast.star,
    };
    dot.destroy();
    diamond.destroy();
    spark.destroy();
    for (let i = 0; i < SIZES.maxParticles; i++) {
      const sprite = new Sprite(this.textures.dot as Texture);
      sprite.anchor.set(0.5);
      sprite.visible = false;
      this.addChild(sprite);
      this.pool.push({ sprite, active: false, vx: 0, vy: 0, life: 0, maxLife: 1, size: 1, endScale: 0, gravity: 0, drag: 0, alpha: 1, spin: 0, color: 0xffffff, endColor: -1 });
      this.free.push(i);
    }
  }

  spawn(o: EmitOptions): void {
    const idx = this.free.pop();
    if (idx === undefined) return;
    const p = this.pool[idx]!;
    p.active = true;
    p.vx = o.vx ?? 0;
    p.vy = o.vy ?? 0;
    p.maxLife = p.life = o.life ?? 600;
    const set = this.textures[o.shape ?? 'dot'];
    const tex = Array.isArray(set) ? set[Math.floor(Math.random() * set.length)]! : (set as Texture);
    p.size = (o.size ?? 4) / Math.max(tex.width, tex.height);
    p.endScale = o.endScale ?? 0.2;
    p.gravity = o.gravity ?? 0;
    p.drag = o.drag ?? 0;
    p.alpha = o.alpha ?? 1;
    p.spin = o.spin ?? 0;
    p.color = o.color;
    p.endColor = o.endColor ?? -1;
    const s = p.sprite;
    s.texture = tex;
    s.tint = o.color;
    s.position.set(o.x, o.y);
    s.scale.set(p.size);
    // Sparks and (v2.23.4) flame fragments point along their flight (a fragment licks out the way it flies).
    s.rotation = o.shape === 'spark' ? Math.atan2(p.vy, p.vx) : o.shape === 'flame' ? Math.atan2(p.vy, p.vx) - FLAME_TIP : Math.random() * Math.PI;
    s.alpha = p.alpha;
    s.visible = true;
  }

  /** Radial burst of `n` particles. */
  burst(x: number, y: number, n: number, color: number, speed: number, extra: Partial<EmitOptions> = {}): void {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const v = speed * (0.5 + Math.random() * 0.7);
      this.spawn({ x, y, color, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 2.5, ...extra });
    }
  }

  update(dtMs: number): void {
    const dt = dtMs / 1000;
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i]!;
      if (!p.active) continue;
      p.life -= dtMs;
      const s = p.sprite;
      if (p.life <= 0) {
        p.active = false;
        s.visible = false;
        this.free.push(i);
        continue;
      }
      const k = p.life / p.maxLife; // 1 → 0
      if (p.drag) {
        const d = Math.max(0, 1 - p.drag * dt);
        p.vx *= d;
        p.vy *= d;
      }
      p.vy += p.gravity * dt;
      s.x += p.vx * dt;
      s.y += p.vy * dt;
      s.rotation += p.spin * dt;
      s.scale.set(p.size * (p.endScale + (1 - p.endScale) * k));
      s.alpha = p.alpha * Math.min(1, k * 2.5);
      if (p.endColor >= 0) s.tint = mix(p.color, p.endColor, 1 - k);
    }
  }

  clearAll(): void {
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i]!;
      if (!p.active) continue;
      p.active = false;
      p.sprite.visible = false;
      this.free.push(i);
    }
  }
}
