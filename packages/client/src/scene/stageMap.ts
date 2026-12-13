/**
 * docs/SPEC-mobile-playable.md §1.4: the phone's stage. Pure (no DOM, no Pixi): test/stageMap.test.ts.
 *
 * - `phoneStageMap`: where things are drawn. The server's world is 1600 × 900; a phone's stage is tall and narrow. The
 *   art keeps one uniform scale (the width's), but **positions** are stretched: x' = x0 + x·kx, y' = y0 + y·ky with
 *   ky ≥ kx, so the islands use the whole height. The server's coordinates, distances and flight times are unchanged.
 * - `spreadLabels`: the name plates (and the wizards' name + bars) stay inside the stage's left / right edges, and when
 *   two plates cover each other the one farther from my own typing moves aside.
 */
import { WORLD_H, WORLD_W } from '@typewizard/shared';

/** Where things are drawn: (x0 + x·kx, y0 + y·ky) in a stage of w × h world units. */
export interface StageMap {
  x0: number;
  kx: number;
  y0: number;
  ky: number;
  /** The stage as drawn, in world units (WORLD_W × WORLD_H on the desktop). */
  w: number;
  h: number;
}

export interface Bounds {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** The desktop: nothing moves. */
export const IDENTITY_MAP: Readonly<StageMap> = Object.freeze({ x0: 0, kx: 1, y0: 0, ky: 1, w: WORLD_W, h: WORLD_H });

/**
 * Where the server puts island centres (server/src/islands.ts: x from BODY_RX + EDGE_GAP = 165 to WORLD_W − 165; y from
 * 150 to WORLD_H − PLATE_BOTTOM − 5 = 692 in a strict layout, up to WORLD_H − 150 = 750 in a relaxed one). The map stretches
 * this box, widened to whatever a room's islands actually reach (`islandBounds`).
 */
export const ISLAND_BOUNDS: Readonly<Bounds> = Object.freeze({ x0: 165, x1: WORLD_W - 165, y0: 150, y1: WORLD_H - 208 });

/** ISLAND_BOUNDS, grown to take in every point of `pts` (a relaxed or crowded layout goes lower than a strict one). */
export function islandBounds(pts: readonly { x: number; y: number }[]): Bounds {
  const b: Bounds = { ...ISLAND_BOUNDS };
  for (const p of pts) {
    b.x0 = Math.min(b.x0, p.x);
    b.x1 = Math.max(b.x1, p.x);
    b.y0 = Math.min(b.y0, p.y);
    b.y1 = Math.max(b.y1, p.y);
  }
  return b;
}

export interface PhoneStageInput {
  /** The stage (between the top bar and the keyboard) in world units at the art's scale. */
  aw: number;
  ah: number;
  /** World units an island centre needs above it (its wizard and the labels over the hat) and below it (its plate). */
  above: number;
  below: number;
  /** World units an island centre keeps from the left / right edge (its body; the plates are pushed in separately). */
  side: number;
  /** The island centres to spread (ISLAND_BOUNDS or `islandBounds` of a room). */
  bounds?: Bounds;
}

/**
 * §1.4: the phone's map. Each axis spreads the island box over the stage less the room the labels need and is centred;
 * it never closes in (k ≥ 1: closing in across made side-by-side plates overlap in M0). In portrait the width sets the
 * art's scale, so kx comes out 1 and ky well above it.
 */
export function phoneStageMap({ aw, ah, above, below, side, bounds = ISLAND_BOUNDS }: PhoneStageInput): StageMap {
  const bw = Math.max(1, bounds.x1 - bounds.x0);
  const bh = Math.max(1, bounds.y1 - bounds.y0);
  const kx = Math.max(1, (aw - 2 * side) / bw);
  const ky = Math.max(1, (ah - above - below) / bh);
  return {
    x0: aw / 2 - ((bounds.x0 + bounds.x1) / 2) * kx,
    kx,
    y0: (above + ah - below) / 2 - ((bounds.y0 + bounds.y1) / 2) * ky,
    ky,
    w: aw,
    h: ah,
  };
}

/** A server point as drawn. */
export function mapPoint(m: StageMap, p: { x: number; y: number }): { x: number; y: number } {
  return { x: m.x0 + p.x * m.kx, y: m.y0 + p.y * m.ky };
}

/** The identity (nothing to map). */
export function isIdentity(m: StageMap): boolean {
  return m.x0 === 0 && m.y0 === 0 && m.kx === 1 && m.ky === 1;
}

/** One label's box at rest (world units) and how much it wants to stay put (smaller = stays; my own island is 0). */
export interface LabelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  rank: number;
}

/** How far two boxes (shifted by da / db) cover each other across, `gap` included; 0 when apart or in different rows. */
const overlaps = (a: LabelBox, b: LabelBox, da: number, db: number, gap: number): number => {
  if (a.y0 >= b.y1 || b.y0 >= a.y1) return 0;
  const o = Math.min(a.x1 + da, b.x1 + db) - Math.max(a.x0 + da, b.x0 + db);
  return o > -gap ? o + gap : 0;
};

const EPS = 0.01;

/**
 * The sideways shift (world units) for each box so that (1) every box lies inside [left, right] (a box wider than that
 * is centred), and (2) boxes do not cover each other (`gap` apart). Boxes are placed in `rank` order (smallest first: my
 * own island's plate, then the ones nearest my typing); a box that would cover one already placed moves aside — to the
 * nearest free spot beside it, or, when the stage's edge leaves no room on that side, as far as the edge lets it while the
 * placed box gives way the rest (whichever moves the two less in all). Boxes only ever move sideways, and never so far
 * that their middle `hold` stops being over where they belong (a plate stays under its island: at most half its width
 * less `hold`; no limit when it is not given). A box with no such free spot keeps its edge-clamped spot and the overlap stays (`labelTrouble` counts it).
 */
export function spreadLabels(boxes: readonly LabelBox[], left: number, right: number, gap = 0, hold = -Infinity): number[] {
  const dx = boxes.map((b) => clampShift(b, 0, left, right));
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a]!.rank - boxes[b]!.rank || a - b);
  const placed: number[] = [];
  // how far each may go (the edge's push always allowed)
  const reach = boxes.map((b, i) => Math.max(Math.abs(dx[i]!), (b.x1 - b.x0) / 2 - hold));
  const inside = (i: number, s: number) => Math.abs(clampShift(boxes[i]!, s, left, right) - s) < EPS && Math.abs(s) <= reach[i]! + EPS;
  /** box i at shift s covers none of `placed` (but `skip`, whose shift may be overridden by `alt`) */
  const free = (i: number, s: number, skip = -1, alt = 0) => placed.every((p) => overlaps(boxes[i]!, boxes[p]!, s, p === skip ? alt : dx[p]!, gap) <= EPS);
  for (const i of order) {
    const b = boxes[i]!;
    const base = dx[i]!;
    if (free(i, base)) {
      placed.push(i);
      continue;
    }
    let best: { cost: number; s: number; p?: number; ps?: number } | null = null;
    const take = (cost: number, s: number, p?: number, ps?: number) => {
      if (!best || cost < best.cost - EPS) best = { cost, s, ...(p === undefined ? {} : { p, ps }) };
    };
    for (const p of placed) {
      const a = boxes[p]!;
      if (a.y0 >= b.y1 || b.y0 >= a.y1) continue;
      // beside p, either side
      for (const s of [a.x1 + dx[p]! + gap - b.x0, a.x0 + dx[p]! - gap - b.x1]) if (inside(i, s) && free(i, s)) take(Math.abs(s - base), s);
      // p gives way: i goes as far from p as the edge lets it, p moves the rest the other way
      const o = overlaps(a, b, dx[p]!, base, gap);
      if (o <= EPS) continue;
      const dir = (b.x0 + b.x1) / 2 + base >= (a.x0 + a.x1) / 2 + dx[p]! ? 1 : -1;
      const s = clampShift(b, base + dir * o, left, right);
      const ps = dx[p]! - dir * (o - Math.abs(s - base));
      if (!inside(p, ps)) continue;
      const others = placed.filter((q) => q !== p);
      const pClear = others.every((q) => overlaps(a, boxes[q]!, ps, dx[q]!, gap) <= EPS);
      if (pClear && free(i, s, p, ps)) take(Math.abs(s - base) + Math.abs(ps - dx[p]!), s, p, ps);
    }
    const pick = best as { cost: number; s: number; p?: number; ps?: number } | null;
    if (pick) {
      dx[i] = pick.s;
      if (pick.p !== undefined) dx[pick.p] = pick.ps!;
    }
    placed.push(i);
  }
  return dx;
}

/** `want`, limited so the box stays inside [left, right] (a box wider than that: centred). */
function clampShift(b: LabelBox, want: number, left: number, right: number): number {
  const w = b.x1 - b.x0;
  if (w >= right - left) return (left + right) / 2 - (b.x0 + b.x1) / 2;
  return Math.min(right - b.x1, Math.max(left - b.x0, want));
}

/** How many pairs of boxes (after `dx`) still cover each other, and how many boxes poke out of [left, right]. */
export function labelTrouble(boxes: readonly LabelBox[], dx: readonly number[], left: number, right: number): { overlaps: number; outside: number } {
  let o = 0;
  let out = 0;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    if (b.x0 + dx[i]! < left - 0.01 || b.x1 + dx[i]! > right + 0.01) out++;
    for (let j = i + 1; j < boxes.length; j++) if (overlaps(b, boxes[j]!, dx[i]!, dx[j]!, 0) > 0.01) o++;
  }
  return { overlaps: o, outside: out };
}
