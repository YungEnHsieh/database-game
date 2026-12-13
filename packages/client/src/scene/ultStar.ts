import { Container, Sprite, type Texture } from 'pixi.js';
import type { WeaponId } from '@typewizard/shared';
import { art } from '../assets/load.js';

/**
 * v2.30.3: a star behind the wizard's waist while an ultimate is ready (the rage bar is full), from the spell-cast
 * sheet's release star (sprites/cast.webp `star`: no new art). A four-point star with its glow (frame 3) sits there,
 * turning slowly and breathing (BREATH_MS); every RAY_EVERY_MS one more burst (frame 4, the eight-point star) leaves it,
 * growing from RAY_FROM to RAY_TO of the star's size while it fades (RAY_LIFE_MS), so light keeps spreading out from
 * the wizard. Tinted a little towards the staff's colour; the star has an added copy
 * over it and the bursts are added too, so the light reads near white. Fades in over IN_MS when the
 * bar fills, out over OUT_MS when the rage is spent. PlayerView puts it behind the figure and places it every frame,
 * so it moves with the wizard (teleport lift, island bob). Sizes in the parent's units.
 */
const COLOR: Record<WeaponId, number> = { wand: 0xb58ae9, fire: 0xf4a365, frost: 0x8dd8e8, thunder: 0xf2dc7a, vine: 0x9ad97a, star: 0xffd96a, wind: 0xd8f3ee };
/** How far the white star is tinted towards the staff's colour. */
const TINT = 0.3;
/** v2.30.3: an added (lighter) copy of the star over it, and added bursts, so the light reads white-ish. */
const GLOW_A = 0.1;
const STAR_FRAME = 2;
const RAY_FRAME = 3;
const STAR_A = 0.7;
const BREATH_MS = 2400;
const TURN_PER_S = 0.25;
const RAY_EVERY_MS = 600;
const RAY_LIFE_MS = 1100;
const RAY_FROM = 0.55;
const RAY_TO = 1.6;
const RAY_A = 0.4;
const RAYS = Math.ceil(RAY_LIFE_MS / RAY_EVERY_MS) + 1;
const IN_MS = 300;
const OUT_MS = 200;

function mixColor(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * t) << s;
  return ch(16) | ch(8) | ch(0);
}

export class UltStar extends Container {
  private readonly star: Sprite;
  private readonly glow: Sprite;
  private readonly rays: { s: Sprite; age: number }[] = [];
  private level = 0;
  private t = 0;
  private nextRay = 0;
  private k = 1;

  constructor() {
    super();
    const frames = art().cast.star;
    const at = (t: Texture) => (t.defaultAnchor ? t.defaultAnchor : { x: 0.5, y: 0.5 });
    for (let i = 0; i < RAYS; i++) {
      const s = new Sprite(frames[RAY_FRAME]!);
      s.anchor.copyFrom(at(frames[RAY_FRAME]!));
      s.blendMode = 'add';
      s.visible = false;
      this.addChild(s);
      this.rays.push({ s, age: -1 });
    }
    this.star = new Sprite(frames[STAR_FRAME]!);
    this.star.anchor.copyFrom(at(frames[STAR_FRAME]!));
    this.glow = new Sprite(frames[STAR_FRAME]!);
    this.glow.anchor.copyFrom(at(frames[STAR_FRAME]!));
    this.glow.blendMode = 'add';
    this.addChild(this.star, this.glow);
    this.visible = false;
  }

  /** The star `w` wide (parent units: its canvas, the glow included). */
  size(w: number): void {
    this.k = w / art().cast.star[STAR_FRAME]!.width;
  }

  /** Gone at once (death, a new match). */
  clear(): void {
    this.level = 0;
    for (const r of this.rays) r.age = -1;
    this.visible = false;
  }

  /** One frame: `ready` (the bar is full), the staff, and the wizard's own opacity. */
  update(dt: number, ready: boolean, weapon: WeaponId, alpha: number): void {
    this.level = ready ? Math.min(1, this.level + dt / IN_MS) : Math.max(0, this.level - dt / OUT_MS);
    this.visible = this.level > 0 && alpha > 0.02;
    if (!this.visible) {
      this.t = 0;
      this.nextRay = 0;
      for (const r of this.rays) r.age = -1;
      return;
    }
    this.t += dt;
    const a = this.level * this.level * (3 - 2 * this.level) * alpha;
    const tint = mixColor(0xffffff, COLOR[weapon], TINT);
    const breath = 0.5 + 0.5 * Math.sin((this.t / BREATH_MS) * Math.PI * 2);
    this.star.tint = tint;
    this.star.rotation = (this.t / 1000) * TURN_PER_S;
    this.star.scale.set(this.k * (0.94 + 0.12 * breath));
    this.star.alpha = a * STAR_A * (0.8 + 0.2 * breath);
    this.glow.tint = tint;
    this.glow.rotation = this.star.rotation;
    this.glow.scale.copyFrom(this.star.scale);
    this.glow.alpha = a * GLOW_A * (0.75 + 0.25 * breath);
    // A new burst leaves the star every RAY_EVERY_MS (only once fully on), each growing and fading on its own.
    this.nextRay -= dt;
    if (this.nextRay <= 0 && ready && this.level >= 1) {
      const free = this.rays.find((r) => r.age < 0);
      if (free) {
        free.age = 0;
        free.s.rotation = Math.random() * Math.PI;
      }
      this.nextRay = RAY_EVERY_MS;
    }
    for (const r of this.rays) {
      if (r.age < 0) {
        r.s.visible = false;
        continue;
      }
      r.age += dt;
      const u = r.age / RAY_LIFE_MS;
      if (u >= 1) {
        r.age = -1;
        r.s.visible = false;
        continue;
      }
      r.s.visible = true;
      r.s.tint = tint;
      r.s.scale.set(this.k * (RAY_FROM + (RAY_TO - RAY_FROM) * (1 - (1 - u) * (1 - u))));
      r.s.alpha = a * RAY_A * Math.min(1, u * 6) * (1 - u) ** 1.5;
    }
  }
}
