import { Sprite } from 'pixi.js';
import { art } from '../assets/load.js';
import { SMOOTH_SHEETS, STILLS, type StillName } from '../assets/manifest.js';

/**
 * Pixel-art scale. The world is letterboxed at a continuous scale `s` (screen
 * px per world unit); sprites are scaled so one art pixel covers a whole
 * number of screen pixels: `px(target)` = world units per art pixel, close to
 * `target` but snapped so `px * s` is an integer (≥ 1).
 */
let worldScale = 1;

export function setWorldScale(s: number): void {
  worldScale = s > 0 ? s : 1;
}

export function px(target = 3): number {
  const n = Math.max(1, Math.round(target * worldScale - 0.01));
  return n / worldScale;
}

/** Screen pixels per art pixel for screen-space layers (ocean). */
export function screenPx(target = 3): number {
  return Math.max(1, Math.round(target * worldScale - 0.01));
}

/**
 * v2.23.12: whether a sprite from `file` snaps to whole screen pixels. Only pixel art does (nearest sampling between
 * pixels would make it shimmer); painted sheets move smoothly. Pixi reads this when the sprite is first drawn, so set
 * it when the sprite is made.
 */
export function snaps(file: string): boolean {
  return !SMOOTH_SHEETS.has(file);
}

export function still(name: StillName): Sprite {
  const d = STILLS[name];
  const s = new Sprite(art().stills[name]);
  s.anchor.set(d.anchor.x, d.anchor.y);
  s.roundPixels = snaps(d.file);
  return s;
}
