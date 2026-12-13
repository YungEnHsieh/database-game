import { ColorMatrixFilter, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { COLORS } from '../theme.js';

/** One feedback channel: a colour and a 0..1 strength. The strongest one is shown. */
export interface VignetteChannel {
  color: number;
  strength: number;
}

/** v2.28.4: how far my own death washes the stage towards grey (1 = fully grey; it keeps some colour). */
const DEATH_GREY = 0.35;

/**
 * Full-screen state feedback in screen space: a radial edge vignette (one
 * sprite stretched over the window, tinted per frame), frost in the corners
 * while frozen, and a greyscale fade on death. Channels are recomputed by the
 * scene each frame; flashes decay here.
 */
export class Vignette extends Container {
  private readonly edge: Sprite;
  private readonly frost = new Graphics();
  private w = 0;
  private h = 0;
  /** Decaying flashes: [color, strength, remaining ms, total ms]. */
  private flashes: { color: number; strength: number; left: number; total: number }[] = [];
  /** Dead: the stage stays washed out (DEATH_GREY of the way to grey, v2.28.4) until the respawn (`holdGrey(false)`). */
  private greyHold = false;
  private greyAlpha = 0;
  private readonly greyFilter = new ColorMatrixFilter();

  constructor() {
    super();
    this.edge = new Sprite(makeEdgeTexture());
    this.edge.alpha = 0;
    this.frost.alpha = 0;
    this.addChild(this.edge, this.frost);
    this.greyFilter.desaturate();
  }

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.edge.width = w;
    this.edge.height = h;
    this.drawFrost();
  }

  /** Short pulse (miss, hurt, ultimate ready). */
  flash(color: number, strength: number, ms: number): void {
    this.flashes.push({ color, strength, left: ms, total: ms });
  }

  /** Keep the stage grey (I am dead) until `holdGrey(false)`: it fades back over 300 ms. */
  holdGrey(on: boolean): void {
    this.greyHold = on;
  }

  clear(): void {
    this.flashes = [];
    this.greyHold = false;
    this.greyAlpha = 0;
  }

  /**
   * Show the strongest of the persistent `channels` and the live flashes.
   * `frost` 0..1 drives the corner ice; `target` receives the greyscale filter.
   */
  update(channels: VignetteChannel[], frost: number, dt: number, target: Container): void {
    let best: VignetteChannel = { color: COLORS.enemy, strength: 0 };
    for (const c of channels) if (c.strength > best.strength) best = c;
    this.flashes = this.flashes.filter((f) => (f.left -= dt) > 0);
    for (const f of this.flashes) {
      const k = f.left / f.total;
      const s = f.strength * Math.min(1, k * 1.5);
      if (s > best.strength) best = { color: f.color, strength: s };
    }
    this.edge.tint = best.color;
    this.edge.alpha = Math.min(1, best.strength);
    this.frost.alpha = frost;

    const wantGrey = this.greyHold ? DEATH_GREY : 0;
    this.greyAlpha = wantGrey > this.greyAlpha ? wantGrey : Math.max(wantGrey, this.greyAlpha - dt / 300);
    if (this.greyAlpha > 0) {
      this.greyFilter.alpha = this.greyAlpha;
      if (!target.filters || (target.filters as unknown[]).length === 0) target.filters = [this.greyFilter];
    } else if (target.filters && (target.filters as unknown[]).length) {
      target.filters = [];
    }
  }

  /** Ice crystals stacked in the four corners (triangles, drawn on resize). */
  private drawFrost(): void {
    const g = this.frost.clear();
    const s = Math.min(this.w, this.h) * 0.22;
    const corners: [number, number, number, number][] = [
      [0, 0, 1, 1],
      [this.w, 0, -1, 1],
      [0, this.h, 1, -1],
      [this.w, this.h, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      for (let i = 0; i < 9; i++) {
        const a = (i / 8) * (Math.PI / 2);
        const len = s * (0.45 + ((i * 37) % 11) / 16);
        const wd = s * 0.11;
        const dx = Math.cos(a);
        const dy = Math.sin(a);
        const px = -dy;
        const py = dx;
        g.poly([cx + sx * px * wd, cy + sy * py * wd, cx + sx * dx * len, cy + sy * dy * len, cx - sx * px * wd, cy - sy * py * wd]).fill({
          color: i % 2 ? COLORS.ice : COLORS.frost,
          alpha: 0.35 + (i % 3) * 0.12,
        });
      }
      g.circle(cx, cy, s * 0.42).fill({ color: COLORS.ice, alpha: 0.28 });
    }
  }
}

/** White at the edges, transparent in the middle (tinted per channel). */
function makeEdgeTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(128, 128, 70, 128, 128, 182);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,1)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  return Texture.from(c);
}
