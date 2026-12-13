import type { FillInput, Graphics } from 'pixi.js';
import { ISLAND_FOOT } from '../assets/manifest.js';

/**
 * v2.25.1: numbers shared by the wizard's feet ring (PlayerView `updateCdRing`) and the intent-lock countdown that
 * lies over it on an island the enemy just left (IslandView `drawLockRing`), so the two always coincide.
 */

/**
 * v2.38.1: how flat a circle lying on the ground looks (ry / rx), from the island surface (ISLAND_FOOT, 6 / 16 = 0.375,
 * the ground seen about 22° from level). Every ring on the ground uses it.
 */
export const GROUND_S = ISLAND_FOOT[0]!.ry / ISLAND_FOOT[0]!.rx;

/** PlayerView draws the whole wizard (figure, ground shadow, feet ring) scaled by this. */
export const BODY = 1.45;

/**
 * Where a teleport's departure (its effect and ghost) stands inside the body: `dx`, `dy` = the old spot minus the new
 * one, in the units of the view's parent; `sx`, `sy` = the view's own scale (1 in a duel; the dungeon draws the wizard
 * bigger). The body is BODY big inside the view, so a parent unit is 1 / (BODY × scale) body units.
 */
export function departureOffset(dx: number, dy: number, sx = 1, sy = 1): { x: number; y: number } {
  return { x: dx / (BODY * (sx || 1)), y: dy / (BODY * (sy || 1)) };
}

/**
 * Scene pixel target (world units per art pixel before snapping), shared by islands, wizards,
 * bolts and pixel effects. v2.9: 3 → 3.5; v2.22.2: 4.7. (Here rather than in IslandView, which re-exports it, so the page's effect
 * previews have it without the scene's code: docs/SPEC-shop-fx-preview.md §1.)
 */
export const ISLAND_PX = 4.7;

/** An enemy's feet ring, in the wizard's own (unscaled) units: radii and its centre's drop below the feet (v2.28.3: 1.2× larger). */
export const ENEMY_FEET_RING = { rx: 30, ry: 30 * GROUND_S, y: 2 } as const;
/** v2.28.3: my own feet ring (same units): the same size as an enemy's. */
export const SELF_FEET_RING = ENEMY_FEET_RING;
/**
 * Line widths of the feet rings (same units): the ring itself, the cooldown arc / solid ring when ready (the
 * intent-lock countdown uses this one too), the dark track under the ring, the ready flash. v2.28.3: 1.5× the v2.25.1
 * ones; v2.38.1: 1.5× again, since the ground bands are only a third as wide at the front and back, then the ring, arc and
 * flash 1.5× once more without the dark track.
 */
export const FEET_RING_W = { line: 6.75, arc: 8.4, track: 7.9, flash: 10 } as const;

/**
 * v2.38.1: a band of width `w` lying flat on the ground along the ring's ellipse (rx, ry, centre (0, cy)): a tilted
 * circle, so it is `w` wide at the sides but only `w · ry / rx` at the front and back (a stroked ellipse would be `w`
 * all round). `k` of a turn from angle `a0` (k ≥ 1: the whole ring), centred (cx, cy), filled with `style`.
 */
export function groundBand(g: Graphics, rx: number, ry: number, cy: number, w: number, style: FillInput, k = 1, a0 = -Math.PI / 2, cx = 0): Graphics {
  const s = ry / rx;
  const ro = rx + w / 2;
  const ri = Math.max(0, rx - w / 2);
  if (k >= 1) return g.ellipse(cx, cy, ro, ro * s).fill(style).ellipse(cx, cy, ri, ri * s).cut();
  const n = Math.max(2, Math.ceil(64 * k));
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (i / n) * Math.PI * 2 * k;
    pts.push(cx + Math.cos(a) * ro, cy + Math.sin(a) * ro * s);
  }
  for (let i = n; i >= 0; i--) {
    const a = a0 + (i / n) * Math.PI * 2 * k;
    pts.push(cx + Math.cos(a) * ri, cy + Math.sin(a) * ri * s);
  }
  return g.poly(pts).fill(style);
}
