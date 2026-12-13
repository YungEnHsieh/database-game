/**
 * docs/SPEC-pve-run-polish.md §3: the purification — the inscription's scroll and what plays once its last word is typed
 * (the scroll glows and rolls shut, a ring of gold light spreads from every circle over the ground, dull motes rise and
 * turn gold, the circles go gold and the wizard's flashes last), and how long the result card waits for it. Pure (no Pixi,
 * no DOM): the scene and the pages read the same numbers.
 */
import type { DungeonResult } from '@typewizard/shared';

/** The scroll unrolls from its middle over this long when the inscription starts. */
export const SCROLL_OPEN_MS = 500;

/**
 * The purification's moments, ms from the stage cleared: the sentence all gold and the scroll glowing for `glowMs`, rolled
 * shut by `rollMs`; the rings leave the circles at `sweepAt` and have swept the ground `sweepMs` later (the circles go gold
 * with them); the wizard's circle flashes from `flashAt` for `flashMs`; all of it is over by `totalMs`.
 */
export const PURIFY = { glowMs: 180, rollMs: 600, sweepAt: 450, sweepMs: 1200, flashAt: 1900, flashMs: 500, totalMs: 2500, motes: 40 } as const;

/**
 * docs/SPEC-pve-flawless.md §4: a flawless clear's scroll, inside the same purification (PURIFY.totalMs unchanged): over
 * `goldMs` from the last word the parchment turns gold; the seal stamps down from `stampAt` over `stampMs` (big and faint →
 * its size, a small bounce); the scroll then holds `holdMs` longer before it rolls shut (its roll still ends long before
 * PURIFY.totalMs).
 */
export const FLAWLESS_SCROLL = { goldMs: 220, stampAt: 140, stampMs: 260, holdMs: 520 } as const;

/** When the scroll rolls shut, ms from the last word: [start, end] — later on a flawless clear (FLAWLESS_SCROLL.holdMs). */
export function scrollRoll(flawless: boolean): [number, number] {
  const hold = flawless ? FLAWLESS_SCROLL.holdMs : 0;
  return [PURIFY.glowMs + hold, PURIFY.rollMs + hold];
}

/**
 * docs/SPEC-pve-flawless.md §4: the stamp's scale and alpha `t` ms after the last word (null: not on the scroll yet). From
 * 1.8× and clear to 1× and solid, overshooting a little below 1 on the way in.
 */
export function stampAt(t: number): { scale: number; alpha: number } | null {
  const { stampAt: at, stampMs } = FLAWLESS_SCROLL;
  if (t < at) return null;
  const k = span(t, at, stampMs);
  const down = Math.min(1, k / 0.6);
  const scale = k < 0.6 ? 1.8 - 0.9 * down ** 2 : 0.9 + 0.1 * span(k, 0.6, 0.4);
  return { scale, alpha: Math.min(1, k / 0.35) };
}

/** The result card never waits longer than this for the purification. */
export const RESULTS_HOLD_CAP_MS = 3000;
/** The card's wait after a stage cleared with no purification to play, and after a failure (a beat). */
const CLEARED_MS = 1600;
const FAILED_MS = 500;

/**
 * How long after the run's end the result card comes up: cleared with the inscription typed, once the purification has
 * played (never past the cap); a failure (death, time) after a beat, as before; a run given up or dropped, at once.
 */
export function resultsHoldMs(result: DungeonResult, inscribed: boolean): number {
  if (result === 'cleared') return inscribed ? Math.min(PURIFY.totalMs, RESULTS_HOLD_CAP_MS) : CLEARED_MS;
  return result === 'failed' ? FAILED_MS : 0;
}

/** The inscription is typed to its last word. */
export function inscribed(ins: { words: readonly string[]; done: number } | null): boolean {
  return !!ins && ins.done >= ins.words.length;
}

/**
 * The sentence on the scroll: words of these `widths` (a `space` between two) set in as few lines as fit `maxW`, the lines
 * as even as they can be (the widest as narrow as that count of lines allows). Each line is its words' indexes; a word wider
 * than `maxW` has a line to itself.
 */
export function wrapWords(widths: readonly number[], space: number, maxW: number): number[][] {
  const fill = (limit: number): number[][] => {
    const lines: number[][] = [];
    let w = 0;
    for (const [i, ww] of widths.entries()) {
      const cur = lines[lines.length - 1];
      if (cur && w + space + ww <= limit) {
        cur.push(i);
        w += space + ww;
      } else {
        lines.push([i]);
        w = ww;
      }
    }
    return lines;
  };
  const greedy = fill(maxW);
  if (greedy.length <= 1) return greedy;
  // every width a line could have, narrowest first: the first that still gives as few lines is the most even
  const cands = new Set<number>();
  for (let i = 0; i < widths.length; i++) {
    let w = 0;
    for (let j = i; j < widths.length; j++) {
      w += widths[j]! + (j > i ? space : 0);
      if (w > maxW) break;
      cands.add(w);
    }
  }
  for (const limit of [...cands].sort((a, b) => a - b)) {
    const lines = fill(limit);
    if (lines.length === greedy.length && lines.every((l) => lineWidth(l, widths, space) <= limit)) return lines;
  }
  return greedy;
}

/** A line's width: its words and the spaces between them. */
export function lineWidth(line: readonly number[], widths: readonly number[], space: number): number {
  return line.reduce((a, i) => a + widths[i]!, 0) + space * Math.max(0, line.length - 1);
}

type Pt = { x: number; y: number };

/**
 * The dull motes the light lifts off the ground: `n` ground points in `box` (world units; `rnd` 0..1), each rising when
 * the ring from its nearest circle reaches it — `at` ms after the rings leave, the rings growing `speed` world units per
 * ms. Sorted by `at`.
 */
export function moteSchedule(circles: readonly Pt[], box: { x0: number; x1: number; y0: number; y1: number }, n: number, speed: number, rnd: () => number): { x: number; y: number; at: number }[] {
  const out: { x: number; y: number; at: number }[] = [];
  for (let i = 0; i < n; i++) {
    const x = box.x0 + (box.x1 - box.x0) * rnd();
    const y = box.y0 + (box.y1 - box.y0) * rnd();
    const d = Math.min(...circles.map((c) => Math.hypot(c.x - x, c.y - y)));
    out.push({ x, y, at: Number.isFinite(d) ? d / speed : 0 });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** 0..1 of a moment that starts `at` ms in and lasts `ms`. */
export function span(t: number, at: number, ms: number): number {
  return Math.max(0, Math.min(1, (t - at) / ms));
}

/**
 * How far the rings must grow (world units) for their light to have passed over all of `box`: the furthest any of its
 * corners is from its nearest circle.
 */
export function sweepRadius(circles: readonly Pt[], box: { x0: number; x1: number; y0: number; y1: number }): number {
  if (!circles.length) return 0;
  let r = 0;
  for (const x of [box.x0, box.x1]) for (const y of [box.y0, box.y1]) r = Math.max(r, Math.min(...circles.map((c) => Math.hypot(c.x - x, c.y - y))));
  return r;
}
