import { Container, Sprite } from 'pixi.js';
import { art } from '../assets/load.js';

/** The sizes and speeds below are tuned for a window this tall; they scale with the real height. */
const REF_H = 880;
const MAX_CLOUDS = 10;

/** A cloud drifting left to right. `fx`/`fy` are fractions of the screen so a resize keeps the layout. */
interface Cloud {
  sprite: Sprite;
  layer: Container;
  fx: number;
  fy: number;
  /** px/s at REF_H. */
  speed: number;
  /** Sprite scale at REF_H. */
  base: number;
}

/**
 * Drifting sky effects for the scene background: soft clouds (two depth layers, nearer = bigger,
 * brighter, faster). Everything is screen-space and sits behind the game world, so it never gets in the way
 * of play. With "reduce motion" on, the clouds crawl. v2.23.4: the flocks of birds are gone.
 */
export class SkyFx extends Container {
  private readonly far = new Container();
  private readonly near = new Container();
  private clouds: Cloud[] = [];
  private w = 1;
  private h = 1;
  private u = 1;
  private last = 0;
  private calm = false;
  private ready = false;

  /** Build the layer (call once the art is loaded). */
  init(): void {
    this.calm = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.addChild(this.far, this.near);
    const n = this.calm ? 6 : MAX_CLOUDS;
    for (let i = 0; i < n; i++) {
      const sprite = new Sprite(art().clouds[0]!);
      sprite.anchor.set(0.5);
      const cloud: Cloud = { sprite, layer: this.far, fx: 0, fy: 0, speed: 0, base: 1 };
      this.rollCloud(cloud, Math.random(), true);
      this.clouds.push(cloud);
    }
    this.ready = true;
  }

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.u = Math.max(0.5, Math.min(1.8, h / REF_H));
    for (const c of this.clouds) c.sprite.scale.set(c.base * this.u);
  }

  update(t: number): void {
    if (!this.ready) return;
    const dt = this.last ? Math.min(100, t - this.last) : 16;
    this.last = t;
    const sec = dt / 1000;
    const calmK = this.calm ? 0.3 : 1;

    for (const c of this.clouds) {
      c.fx += (c.speed * this.u * calmK * sec) / this.w;
      if (c.fx * this.w - c.sprite.width / 2 > this.w + 20) this.rollCloud(c, Math.random(), false);
      c.sprite.position.set(c.fx * this.w, c.fy * this.h);
    }
  }

  /** Give a cloud a new look, depth and height (d: 0 = far, 1 = near); `spread` places it anywhere, otherwise just off the left edge. */
  private rollCloud(c: Cloud, d: number, spread: boolean): void {
    const tex = art().clouds;
    c.sprite.texture = tex[Math.floor(Math.random() * tex.length)]!;
    c.base = 0.4 + 0.8 * d * (0.85 + 0.3 * Math.random());
    c.speed = 6 + 22 * d;
    c.sprite.alpha = 0.35 + 0.5 * d;
    c.sprite.scale.set(c.base * this.u);
    const layer = d < 0.5 ? this.far : this.near;
    if (layer !== c.layer || !c.sprite.parent) {
      c.layer = layer;
      layer.addChild(c.sprite);
    }
    // Mostly the top and bottom bands, so the middle (where the islands are) stays calmer.
    const r = Math.random();
    c.fy = r < 0.4 ? 0.02 + 0.3 * Math.random() : r < 0.8 ? 0.62 + 0.36 * Math.random() : 0.3 + 0.32 * Math.random();
    c.fx = spread ? -0.1 + 1.2 * Math.random() : -(c.sprite.width / 2 + 40) / this.w;
  }
}
