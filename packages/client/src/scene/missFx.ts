import { Container } from 'pixi.js';
import { art } from '../assets/load.js';
import { MISS_REF } from '../assets/missArt.js';
import { FrameLoop } from './frameLoop.js';

/**
 * v2.30.3 the miss puff where a shot lands on an empty island (sprites/miss_puff.webp, the owner's violet smoke sheet):
 * its ten frames once, by time (FRAME_MS each, so the frame rate does not change its length), WIDTH world units across.
 * Pooled; it replaces the pixel smoke puffs.
 */
const FRAME_MS = 60;
const WIDTH = 110;

export class MissFx extends Container {
  private readonly live: { s: FrameLoop; age: number }[] = [];

  /** A puff at (x, y). */
  play(x: number, y: number): void {
    let p = this.live.find((q) => q.age < 0);
    if (!p) {
      p = { s: new FrameLoop(art().miss.puff, MISS_REF.puff, WIDTH), age: -1 };
      this.addChild(p.s);
      this.live.push(p);
    }
    p.age = 0;
    p.s.position.set(x, y);
    p.s.show(0);
    p.s.visible = true;
  }

  update(dt: number): void {
    for (const p of this.live) {
      if (p.age < 0) continue;
      p.age += dt;
      const f = Math.floor(p.age / FRAME_MS);
      if (f >= p.s.count) {
        p.age = -1;
        p.s.visible = false;
      } else p.s.show(f);
    }
  }

  clearAll(): void {
    for (const p of this.live) {
      p.age = -1;
      p.s.visible = false;
    }
  }
}
