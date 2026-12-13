/**
 * v2.36.2: lightning paths by midpoint displacement — pure geometry, no Pixi, so any staff's effect can use it.
 *
 * The segment from start to end is halved again and again; each new midpoint moves sideways (perpendicular to its
 * segment) by a random amount that shrinks with every level, giving the jagged, natural zigzag. Branches split off the
 * main path at random points, leaning away from it, and are made the same way but shorter.
 */

export interface PathOptions {
  /** Largest sideways move of the first midpoint, as a share of the whole length. */
  roughness: number;
  /** Stop halving once segments are this short (world units). */
  minSeg: number;
  /** How much the sideways move shrinks per level (0.5 = halves). */
  decay?: number;
  rand?: () => number;
}

export interface BranchOptions {
  /** How many branches: [min, max] inclusive. */
  count: readonly [number, number];
  /** Branch length as a share of the main path's length: [min, max]. */
  length: readonly [number, number];
  /** How far a branch leans away from the main path (radians): [min, max], to either side. */
  angle: readonly [number, number];
  /** Branches start between these shares of the main path (not at its very ends). */
  span?: readonly [number, number];
  /**
   * v2.38.2: the branches' own path options (default: the main path's, 1.3× rougher, 0.8× the segment length), so a
   * smooth main path can keep jagged branches.
   */
  path?: PathOptions;
}

export interface Lightning {
  /** Flat [x0, y0, x1, y1, …] from start to end. */
  main: number[];
  branches: number[][];
}

/** A jagged path from (x0, y0) to (x1, y1), its ends exactly there. */
export function boltPath(x0: number, y0: number, x1: number, y1: number, o: PathOptions): number[] {
  const rand = o.rand ?? Math.random;
  const decay = o.decay ?? 0.5;
  let pts = [x0, y0, x1, y1];
  let disp = Math.hypot(x1 - x0, y1 - y0) * o.roughness;
  let seg = Math.hypot(x1 - x0, y1 - y0);
  // A hard cap on levels keeps a degenerate minSeg from looping forever (2^9 = 512 segments).
  for (let level = 0; level < 9 && seg > o.minSeg; level++) {
    const next: number[] = [pts[0]!, pts[1]!];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i]!;
      const ay = pts[i + 1]!;
      const bx = pts[i + 2]!;
      const by = pts[i + 3]!;
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy) || 1;
      const off = (rand() * 2 - 1) * disp;
      // The perpendicular of (dx, dy) is (-dy, dx).
      next.push((ax + bx) / 2 + (-dy / len) * off, (ay + by) / 2 + (dx / len) * off, bx, by);
    }
    pts = next;
    disp *= decay;
    seg /= 2;
  }
  return pts;
}

/** The main path plus its branches (each a shorter, rougher path leaning away from the main one). */
export function lightning(x0: number, y0: number, x1: number, y1: number, o: PathOptions, b: BranchOptions): Lightning {
  const rand = o.rand ?? Math.random;
  const main = boltPath(x0, y0, x1, y1, o);
  const total = Math.hypot(x1 - x0, y1 - y0);
  const points = main.length / 2;
  const [s0, s1] = b.span ?? [0.15, 0.8];
  const n = b.count[0] + Math.floor(rand() * (b.count[1] - b.count[0] + 1));
  const branches: number[][] = [];
  if (points < 3) return { main, branches };
  for (let k = 0; k < n; k++) {
    const idx = Math.min(points - 2, Math.max(1, Math.floor((s0 + rand() * (s1 - s0)) * (points - 1))));
    const sx = main[idx * 2]!;
    const sy = main[idx * 2 + 1]!;
    // The main path's direction here (from this point to the next).
    const dir = Math.atan2(main[idx * 2 + 3]! - sy, main[idx * 2 + 2]! - sx);
    const lean = (b.angle[0] + rand() * (b.angle[1] - b.angle[0])) * (rand() < 0.5 ? -1 : 1);
    const len = total * (b.length[0] + rand() * (b.length[1] - b.length[0]));
    const a = dir + lean;
    branches.push(boltPath(sx, sy, sx + Math.cos(a) * len, sy + Math.sin(a) * len, b.path ? { ...b.path, rand } : { ...o, roughness: o.roughness * 1.3, minSeg: o.minSeg * 0.8 }));
  }
  return { main, branches };
}
