import { Container, Graphics } from 'pixi.js';
import type { WeaponId } from '@typewizard/shared';
import { F, I, L, PINK, S, T, V } from './boltArt.js';
import { ISLAND_PX } from './IslandView.js';
import { px } from './art.js';
import { wipe } from './fxKit.js';

const hex = (c: string): number => parseInt(c.slice(1), 16);
/** [white-hot, hot, mid, dark] per weapon, as colour numbers. */
const PAL: Record<WeaponId, readonly [number, number, number, number]> = {
  wand: [hex(V[0]), hex(V[1]), hex(V[2]), hex(V[3])],
  fire: [hex(F[0]), hex(F[1]), hex(F[2]), hex(F[3])],
  frost: [hex(I[0]), hex(I[1]), hex(I[3]), hex(I[4])],
  thunder: [hex(T[0]), hex(T[1]), hex(T[2]), hex(T[3])],
  vine: [hex(L[0]), hex(L[1]), hex(L[2]), hex(L[3])],
  star: [hex(S[0]), hex(S[1]), hex(S[2]), hex(S[3])],
  wind: [0xffffff, 0xeefbf8, 0xd8f3ee, 0x9fd3ca],
};

interface Fx {
  kind: 'boom';
  weapon: WeaponId;
  ult: boolean;
  x: number;
  y: number;
  /** Milliseconds since it started (negative = waiting for its turn). */
  age: number;
  seed: number;
}

const BOOM_MS = 360;
const BOOM_ULT_MS = 520;

/**
 * Pixel-art one-shot effects (impact bursts): every effect pixel is one island art pixel and
 * sits on the island's pixel grid. All live effects are redrawn into one `Graphics` each frame.
 */
export class PixelFx extends Container {
  private readonly g = new Graphics();
  private live: Fx[] = [];

  constructor() {
    super();
    this.addChild(this.g);
  }

  /** A shot landing: a small burst for a normal shot, a bigger one for an ultimate. */
  boom(weapon: WeaponId, ult: boolean, x: number, y: number): void {
    this.live.push({ kind: 'boom', weapon, ult, x, y, age: 0, seed: Math.random() * Math.PI * 2 });
  }

  clearAll(): void {
    this.live = [];
    this.g.clear();
  }

  update(dt: number): void {
    if (!this.live.length && !this.visible) return;
    const g = wipe(this.g);
    const k = px(ISLAND_PX);
    for (const f of this.live) f.age += dt;
    this.live = this.live.filter((f) => f.age < (f.ult ? BOOM_ULT_MS : BOOM_MS));
    for (const f of this.live) {
      if (f.age < 0) continue;
      const ax = Math.round(f.x / k) * k;
      const ay = Math.round(f.y / k) * k;
      const dot = (ix: number, iy: number, c: number): void => {
        g.rect(ax + Math.round(ix) * k - k / 2, ay + Math.round(iy) * k - k / 2, k, k).fill(c);
      };
      this.drawBoom(dot, f);
    }
  }

  private drawBoom(dot: (x: number, y: number, c: number) => void, f: Fx): void {
    const u = f.age / (f.ult ? BOOM_ULT_MS : BOOM_MS);
    drawBoomFrame(dot, f.weapon, f.ult, u, f.seed);
  }


}

type Dot = (x: number, y: number, c: number) => void;

/**
 * One frame of an impact explosion, `u` in 0..1 through its life, in island-pixel units around (0, 0): a hard
 * flash, then chunky bits thrown out in arcs. Colours follow the weapon (the wand's bits twinkle pink).
 */
function drawBoomFrame(dot: Dot, weapon: WeaponId, ult: boolean, u: number, seed: number): void {
  const pal = PAL[weapon];
  const R = ult ? 5 : 2;
  const e = 1 - (1 - u) * (1 - u);
  if (u < 0.2) {
    const r = ult ? 2 : 1;
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) if (i * i + j * j <= r * r + 1) dot(i, j, u < 0.1 ? pal[0] : pal[1]);
  }
  const bits = ult ? 14 : 7;
  for (let i = 0; i < bits; i++) {
    if (u > 0.75 && i % 2) continue;
    const a = seed + i * 2.399 - Math.PI / 2 + ((i % 3) - 1) * 0.35;
    const v = (R + 2) * (0.9 + (i % 4) * 0.22);
    const x = Math.cos(a) * v * e * 1.3;
    const y = Math.sin(a) * v * e * 1.3 + u * u * (ult ? 7 : 4);
    const c = i % 3 === 0 ? (weapon === 'wand' && i % 2 === 0 ? hex(PINK) : pal[0]) : u < 0.45 ? pal[1] : pal[2];
    dot(x, y, c);
    if (i % 2 === 0 && u < 0.6) dot(x + 1, y, c); // chunkier pieces: two pixels wide
  }
}
