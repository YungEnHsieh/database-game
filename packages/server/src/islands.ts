import { ISLAND_RADIUS, WORLD_H, WORLD_W, type Island } from '@typewizard/shared';

/** getRandomValues fills at most 65,536 bytes per call. */
const RANDOM_CHUNK = 16_384;

/**
 * v2.23 §1.12: a function that hands out `n` crypto-random numbers in [0, 1), filled in bulk
 * (one getRandomValues per 16,384 values); past `n` it refills. One per queue.
 */
function secureRandom(n: number): () => number {
  let buf = new Uint32Array(0);
  let i = 0;
  return () => {
    if (i >= buf.length) {
      buf = new Uint32Array(Math.max(n, 1));
      for (let o = 0; o < buf.length; o += RANDOM_CHUNK) globalThis.crypto.getRandomValues(buf.subarray(o, o + RANDOM_CHUNK));
      i = 0;
    }
    return buf[i++]! / 2 ** 32;
  };
}

/** Fisher–Yates, in place. */
export function shuffle<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

/**
 * v2.23 §1.12: a room's island names, one shuffled round of the whole list. Every word comes
 * once before any repeats; a new round leaves out the names still live.
 */
export class NameQueue {
  private q: string[] = [];
  private readonly rng: () => number;
  constructor(
    private readonly words: readonly string[],
    rng?: () => number,
  ) {
    this.rng = rng ?? secureRandom(words.length);
  }
  /** Next unused name. `live` = names on the map or still in grace; only read when a round runs out. */
  next(live: Iterable<string>): string {
    if (!this.q.length) {
      const taken = new Set(live);
      this.q = shuffle(this.words.filter((w) => !taken.has(w)), this.rng);
      if (!this.q.length) this.q = shuffle([...this.words], this.rng); // list smaller than the map: allow reuse
    }
    return this.q.pop()!;
  }
}

type Pt = { x: number; y: number };

/** Random layouts tried per room; the most even one (smallest empty gap) wins. */
const LAYOUT_TRIES = 16;
const GAP_GRID = 50;

/**
 * Client footprint (v2.22.2, world units at the reference 1280×800 window: painted island
 * 7.5 units per art pixel, name font 28 px regular Nunito, label scale ≈ 1.19; see
 * docs/SPEC-v2.22.2.md §1). The name plate hangs under the island (top ≈ +81, capsule
 * ≈ 55 units tall), v2.24: then the next-name line (17 px: 2 + 21 label units × 1.19 ≈ 28),
 * and my HP / rage bars hang under that (bottom ≈ 175 + 28 = 203). The server only needs
 * this to space islands so no body or plate overlaps another; `ISLAND_RADIUS` (collision)
 * is unchanged.
 */
const PLATE_TOP = 81;
export const PLATE_BOTTOM = 203;
/**
 * Half the plate width for the longest name of the room's list (v2.19): ≈ 11 units a letter
 * + 16 (v2.22.2: 9 letters → 115, 12 letters → 148). Measured on bold Lexend (11 covers the
 * 90th-percentile word, 18.1 px a letter at 28 px, × label scale 1.19 / 2); regular Nunito is narrower.
 */
export function plateHalfW(maxLen: number): number {
  return Math.round(16 + 11 * maxLen);
}
/**
 * Visible island body (v2.22.2): an ellipse, the painted islands are about twice as wide as
 * they are tall (±16.5 art px across, −8..+9 down to where the rock narrows).
 */
export const BODY_RX = 125;
const BODY_RY = 70;
/** Strict layouts leave at least this much sky between two island bodies. */
export const BODY_GAP = 40;
/** Strict layouts keep every island body at least this far from the left / right edge. */
export const EDGE_GAP = 40;
/** v2.9: minimum centre spacing 3.2 → 3.4 × ISLAND_RADIUS (the sprite grew from 3 to 3.5 art-px). */
const MIN_DIST = ISLAND_RADIUS * 3.4;
/** Pre-v2.9 spacing, used only when the strict layout cannot fit (crowded FFA maps). */
const MIN_DIST_RELAXED = ISLAND_RADIUS * 3.2;

/**
 * v2.22.2: strict = spacing + sky between bodies + plates clear; relaxed = bodies may touch but
 * not overlap; crowded = centre spacing only (the pre-v2.22.2 relaxed rule, for FFA maps).
 */
type Tier = 'strict' | 'relaxed' | 'crowded';

interface Bounds {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Plates are spaced for at least this many letters (the spacing every map had before v2.19). */
const MIN_SPACING_LEN = 9;

/** Longest word of a list, at least MIN_SPACING_LEN. */
function longest(words: readonly string[]): number {
  let n = MIN_SPACING_LEN;
  for (const w of words) if (w.length > n) n = w.length;
  return n;
}

/**
 * `maxLen` (v2.19): the longest name the plates must leave room for — by default the longest
 * word of `words`, never under 9 (the default list and short custom lists keep the old
 * spacing; a list with longer words, up to 14 letters since v2.23, spreads the islands more).
 */
export function generateIslands(
  n: number,
  words: readonly string[],
  maxLen = longest(words),
  rng: () => number = Math.random,
  names = new NameQueue(words),
): Island[] {
  const halfW = plateHalfW(Math.max(maxLen, 1));
  // v2.22.2: the painted island is ±125 wide; keep EDGE_GAP of sky beside it.
  const side = BODY_RX + EDGE_GAP;
  const top = 150;
  // The plate, the next-name line and the status bars hang ~203 units under the centre: keep them on screen.
  const strict: Bounds = { x0: side, x1: WORLD_W - side, y0: top, y1: WORLD_H - PLATE_BOTTOM - 5 };
  const relaxed: Bounds = { x0: side, x1: WORLD_W - side, y0: top, y1: WORLD_H - top };
  // Plain rejection sampling clumps small maps (duel, 6 islands) on one side,
  // so generate a few layouts and keep the one with the smallest empty region.
  // Strict = the label-aware spacing; maps where it does not fit fall back tier by tier.
  let pts: Pt[] | null = null;
  let bestGap = Infinity;
  for (const [bounds, tier] of [
    [strict, 'strict'],
    [relaxed, 'relaxed'],
    [relaxed, 'crowded'],
  ] as const) {
    let fails = 0;
    for (let i = 0; i < LAYOUT_TRIES; i++) {
      const cand = randomLayout(n, bounds, tier, halfW, rng);
      if (!cand) {
        // Crowded map (FFA): stop burning CPU on a layout that rarely fits.
        if (++fails >= 4 && !pts) break;
        continue;
      }
      const gap = largestGap(cand, bounds);
      if (gap < bestGap) {
        pts = cand;
        bestGap = gap;
      }
    }
    if (pts) break;
  }
  pts ??= gridLayout(n, relaxed);
  // v2.24: two names per island, every current name first, then every nextName; none repeats.
  const taken: string[] = [];
  const draw = () => {
    const name = names.next(taken);
    taken.push(name);
    return name;
  };
  const current = pts.map(draw);
  const next = pts.map(draw);
  return pts.map((p, id) => {
    return {
      id,
      x: Math.round(p.x),
      y: Math.round(p.y),
      name: current[id]!,
      nextName: next[id]!,
      graceNames: [],
      ownerId: null,
      vacatedAt: 0,
      renamedAt: 0,
      vacatedBy: null,
      scorches: [],
      vines: [],
    };
  });
}

/**
 * Label-aware spacing (v2.9): plates never overlap each other or another island's body.
 * `halfW` (v2.19): the plate half width (`plateHalfW` of the list's longest name). Exported for the tests.
 */
export function labelsClear(a: Pt, b: Pt, halfW = plateHalfW(9)): boolean {
  const dx = Math.abs(a.x - b.x);
  if (dx >= halfW * 2 && dx >= halfW + BODY_RX) return true;
  // Plate vs plate (same size: overlap iff the offsets are within the plate size).
  if (dx < halfW * 2 && Math.abs(a.y - b.y) < PLATE_BOTTOM - PLATE_TOP) return false;
  return !plateHitsBody(a, b, halfW) && !plateHitsBody(b, a, halfW);
}

/** Does the plate under island `p` touch the body ellipse of island `c`? */
function plateHitsBody(p: Pt, c: Pt, halfW: number): boolean {
  // Nearest plate point to the centre; exact for an axis-aligned ellipse (scaling y keeps the clamp).
  const nx = Math.max(p.x - halfW, Math.min(c.x, p.x + halfW));
  const ny = Math.max(p.y + PLATE_TOP, Math.min(c.y, p.y + PLATE_BOTTOM));
  return ((nx - c.x) / BODY_RX) ** 2 + ((ny - c.y) / BODY_RY) ** 2 < 1;
}

/**
 * v2.22.2: two island bodies (same ellipse) are at least `gap` apart: the centre offset lies
 * outside the doubled ellipse grown by `gap` (exact for gap 0, exact along the axes otherwise).
 * Exported for the tests.
 */
export function bodiesClear(a: Pt, b: Pt, gap = BODY_GAP): boolean {
  return ((a.x - b.x) / (2 * BODY_RX + gap)) ** 2 + ((a.y - b.y) / (2 * BODY_RY + gap)) ** 2 >= 1;
}

/** Can `p` join `q` in a layout of this tier? */
function spaced(p: Pt, q: Pt, tier: Tier, halfW: number): boolean {
  if (Math.hypot(q.x - p.x, q.y - p.y) < (tier === 'strict' ? MIN_DIST : MIN_DIST_RELAXED)) return false;
  if (tier === 'strict') return bodiesClear(p, q) && labelsClear(p, q, halfW);
  if (tier === 'relaxed') return bodiesClear(p, q, 0);
  return true;
}

/** Rejection sampling with the tier's spacing rules; null if it cannot fit. */
function randomLayout(n: number, b: Bounds, tier: Tier, halfW: number, rng: () => number): Pt[] | null {
  const pts: Pt[] = [];
  let tries = 0;
  while (pts.length < n && tries++ < (tier === 'strict' ? 2500 : 5000)) {
    // v2.20: whole units here already (islands are rounded anyway), so the spacing checks see
    // the final positions and a rounded pair can no longer overlap by a unit.
    const p = { x: Math.round(b.x0 + rng() * (b.x1 - b.x0)), y: Math.round(b.y0 + rng() * (b.y1 - b.y0)) };
    if (pts.every((q) => spaced(p, q, tier, halfW))) pts.push(p);
  }
  return pts.length === n ? pts : null;
}

/** Fallback grid if random packing failed. */
function gridLayout(n: number, b: Bounds): Pt[] {
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  return Array.from({ length: n }, (_, i) => ({
    x: b.x0 + ((i % cols) + 0.5) * ((b.x1 - b.x0) / cols),
    y: b.y0 + (Math.floor(i / cols) + 0.5) * ((b.y1 - b.y0) / rows),
  }));
}

/** Distance from the emptiest spot of the playfield to its nearest island. */
function largestGap(pts: readonly Pt[], b: Bounds): number {
  let gap = 0;
  for (let x = b.x0; x <= b.x1; x += GAP_GRID) {
    for (let y = b.y0; y <= b.y1; y += GAP_GRID) {
      let d = Infinity;
      for (const p of pts) d = Math.min(d, Math.hypot(p.x - x, p.y - y));
      if (d > gap) gap = d;
    }
  }
  return gap;
}
