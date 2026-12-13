/**
 * Balance targets: the WPM ladder, the tier weights and the colouring of a grid run.
 * v2.14 (spec v2.14 §5): every cell is coloured by its point estimate alone (A win %
 * 27–73 green, 13–27 / 73–87 yellow, below 13 or above 87 red); the v2.13 three-gate
 * verdict (home tiers, best tier, floor) is gone. The formal balance standard is still
 * to be decided; the verdict only counts the colours.
 */
import type { WeaponId } from '@typewizard/shared';
import type { SimCell } from './simdb.js';
import type { Behaviour } from './tables.js';
import { wilson, type Interval } from './stats.js';

/**
 * The grid's WPM ladder (balance.ts default `WPMS`). v2.33.5: every 5 where real players are (30–60; v2.31+ duels: p10 45,
 * median 54, p90 63), every 10 at the ends; before: 20, 25, 30, 35, 40, 45, 55, 65, 75, 85 (built for an assumed normal(35, 12)).
 */
export const WPM_LADDER = [20, 30, 35, 40, 45, 50, 55, 60, 70, 80] as const;
/** v2.33.5: the ladders older runs used; the report's pickers accept these too. */
export const LEGACY_LADDERS: readonly (readonly number[])[] = [[20, 25, 30, 35, 40, 45, 55, 65, 75, 85]];
/** The weapon pairs of grid / cross / surface runs (A first). v2.31: every pair of the five weapons, the first three as before. */
export const PAIRS: readonly [WeaponId, WeaponId][] = [
  ['wand', 'fire'],
  ['fire', 'frost'],
  ['wand', 'frost'],
  ['wand', 'thunder'],
  ['fire', 'thunder'],
  ['frost', 'thunder'],
  ['wand', 'vine'],
  ['fire', 'vine'],
  ['frost', 'vine'],
  ['thunder', 'vine'],
  // docs/SPEC-star-staff.md (trial): the star staff against each
  ['star', 'wand'],
  ['star', 'fire'],
  ['star', 'frost'],
  ['star', 'thunder'],
  ['star', 'vine'],
  // docs/SPEC-wind-staff.md (trial): the wind staff against each
  ['wind', 'wand'],
  ['wind', 'fire'],
  ['wind', 'frost'],
  ['wind', 'thunder'],
  ['wind', 'vine'],
  ['wind', 'star'],
];
export const pairKey = (a: WeaponId, b: WeaponId): string => `${a}/${b}`;

/** v2.14 colouring of side A's point estimate (percent): inside → green. */
export const GREEN_BAND: readonly [number, number] = [27, 73];
/** v2.14: outside GREEN_BAND but inside this → yellow; outside → red. */
export const YELLOW_BAND: readonly [number, number] = [13, 87];

/** One line describing the current standard (report header, terminal). */
export const STANDARD_TEXT = `上色門檻 ${GREEN_BAND[0]}–${GREEN_BAND[1]} 綠、${YELLOW_BAND[0]}–${YELLOW_BAND[1]} 黃、其餘紅；正式平衡標準待定`;

/** Where the weights come from (v2.33.5: real players' WPM, normal(52, 8); normal(35, 12) before). */
export const WEIGHTS_SOURCE = 'normal(52,8)';
/**
 * normal(52, 8) density at each ladder point, normalised to sum 1 (server/test/data/analytics.test.ts checks
 * these against stats.normalWeights). The weighted mean is shown for information only.
 */
export const WEIGHTS: Readonly<Record<number, number>> = {
  20: 0.000090,
  30: 0.006121,
  35: 0.028083,
  40: 0.087180,
  45: 0.183125,
  50: 0.260273,
  55: 0.250302,
  60: 0.162874,
  70: 0.021364,
  80: 0.000587,
};

export type Colour = 'green' | 'yellow' | 'red';

/**
 * v2.14: the colour of a point estimate (A win %). 27 ≤ p ≤ 73 green; 13 ≤ p < 27 or
 * 73 < p ≤ 87 yellow; p < 13 or p > 87 red. No estimate (no decided game) → yellow.
 */
export function colourOf(p: number): Colour {
  if (!Number.isFinite(p)) return 'yellow';
  if (p >= GREEN_BAND[0] && p <= GREEN_BAND[1]) return 'green';
  if (p >= YELLOW_BAND[0] && p <= YELLOW_BAND[1]) return 'yellow';
  return 'red';
}

export interface ColourCounts {
  red: number;
  yellow: number;
  green: number;
}

/** "紅 n · 黃 n · 綠 n" (terminal and report header). */
export const countsText = (c: ColourCounts): string => `紅 ${c.red} · 黃 ${c.yellow} · 綠 ${c.green}`;

export interface CellVerdict extends Interval {
  weaponA: WeaponId;
  weaponB: WeaponId;
  wpmA: number;
  wpmB: number;
  /** v2.21.2: side A's measured wpm over the cell's games (null: a run from before v2.21.2). */
  wpmMeasured: number | null;
  winsA: number;
  winsB: number;
  /** Decided games (wins A + wins B). */
  decided: number;
  draws: number;
  /** v2.14: colour of the point estimate `p` (any tier, equal or unequal speed). */
  colour: Colour;
}

export function cellVerdict(c: SimCell): CellVerdict {
  const decided = c.winsA + c.winsB;
  const iv = wilson(c.winsA, decided);
  return {
    weaponA: c.weaponA,
    weaponB: c.weaponB,
    wpmA: c.wpmA,
    wpmB: c.wpmB,
    wpmMeasured: c.metrics.a.wpm || null,
    winsA: c.winsA,
    winsB: c.winsB,
    decided,
    draws: c.draws,
    ...iv,
    colour: colourOf(iv.p),
  };
}

export interface PairVerdict extends ColourCounts {
  weaponA: WeaponId;
  weaponB: WeaponId;
  /** Equal-speed cells by tier, ascending. */
  cells: CellVerdict[];
  /** The tiers of each colour. */
  tiers: Record<Colour, number[]>;
  /** Σ w·p over the tiers present, weights renormalised over them (percent). Information only. */
  weightedMean: number | null;
}

/** v2.14: no pass / fail — the colour counts per weapon pair and overall. */
export interface Verdict extends ColourCounts {
  pairs: PairVerdict[];
}

/** Weighted mean of the cells' A win rate over the tiers present (weights renormalised). */
export function weightedMean(cells: readonly Pick<CellVerdict, 'wpmA' | 'p'>[]): number | null {
  let s = 0;
  let w = 0;
  for (const c of cells) {
    const wt = WEIGHTS[c.wpmA];
    if (wt === undefined || !Number.isFinite(c.p)) continue;
    s += wt * c.p;
    w += wt;
  }
  return w > 0 ? s / w : null;
}

/** Colour counts of some cells. */
export function colourCounts(cells: readonly Pick<CellVerdict, 'colour'>[]): ColourCounts {
  const n = (k: Colour) => cells.filter((c) => c.colour === k).length;
  return { red: n('red'), yellow: n('yellow'), green: n('green') };
}

/**
 * The colouring of a grid run (spec v2.14 §5): per weapon pair the equal-speed cells,
 * their colours and the (informational) weighted mean, plus the overall counts.
 * Unequal-speed cells are ignored (cross runs colour their cells with `cellVerdict`).
 */
export function verdict(cells: readonly SimCell[]): Verdict {
  const equal = cells.filter((c) => c.wpmA === c.wpmB).map(cellVerdict);
  const keys: [WeaponId, WeaponId][] = [];
  for (const c of equal) if (!keys.some(([a, b]) => a === c.weaponA && b === c.weaponB)) keys.push([c.weaponA, c.weaponB]);
  const order = (k: [WeaponId, WeaponId]) => {
    const i = PAIRS.findIndex(([a, b]) => a === k[0] && b === k[1]);
    return i < 0 ? 99 : i;
  };
  keys.sort((x, y) => order(x) - order(y));
  const pairs = keys.map(([a, b]): PairVerdict => {
    const cs = equal.filter((c) => c.weaponA === a && c.weaponB === b).sort((x, y) => x.wpmA - y.wpmA);
    const tiers = (k: Colour) => cs.filter((c) => c.colour === k).map((c) => c.wpmA);
    return {
      weaponA: a,
      weaponB: b,
      cells: cs,
      ...colourCounts(cs),
      tiers: { red: tiers('red'), yellow: tiers('yellow'), green: tiers('green') },
      weightedMean: weightedMean(cs),
    };
  });
  const n = (k: Colour) => pairs.reduce((s, p) => s + p[k], 0);
  return { pairs, red: n('red'), yellow: n('yellow'), green: n('green') };
}

/** Text summary (terminal): the overall counts and the standard, then per pair its counts, tiers and weighted mean. */
export function verdictLines(v: Verdict): string[] {
  const out = [`colours: ${countsText(v)} — ${STANDARD_TEXT}`];
  for (const p of v.pairs) {
    const wm = p.weightedMean === null ? '–' : `${p.weightedMean.toFixed(1)}%`;
    out.push(
      `  ${pairKey(p.weaponA, p.weaponB).padEnd(11)} ${countsText(p)}  red [${p.tiers.red.join(', ')}]  yellow [${p.tiers.yellow.join(', ')}]  green [${p.tiers.green.join(', ')}]` +
        `  weighted mean ${wm} (${WEIGHTS_SOURCE}, info only)`,
    );
  }
  return out;
}

// ---------------------------------------------------------------- bot behaviour targets (v2.11.1)


export type BehaviourKey = Exclude<keyof Behaviour, 'rows'>;

/**
 * Human target ranges of the behaviour columns (spec v2.11.1 §3, from real duels at
 * ≈ 50 WPM); `wordMs` scales with 50 / wpm. Used by `npm run calibrate` and the report.
 * v2.20: `weapon` narrows the per-weapon columns to the 2026-10 humans (tp/min wand / fire
 * 11–15, frost 7–10; without a weapon 7–15); `ultEmpty` < 0.20 and `shieldsPerGame` 0.3–0.6.
 * v2.21.2: `wpmIntra` 1.45–1.75 × wpm (real humans' in-word / stored ratio, median 1.50–1.68).
 */
export function behaviourTargets(wpm = 50, weapon?: WeaponId): Partial<Record<BehaviourKey, [number, number]>> {
  const scale = 50 / wpm;
  const tpPerMin: [number, number] = weapon === 'frost' ? [7, 10] : weapon ? [11, 15] : [7, 15];
  return {
    wpm: [wpm - 3, wpm + 3],
    wpmIntra: [1.45 * wpm, 1.75 * wpm],
    wordMs: [600 * scale, 950 * scale],
    accuracy: [0.9, 1.0],
    reaction: [550, 950],
    dodgeRate: [0.12, 0.25],
    shieldRate: [0, 0.06],
    ignoreRate: [0.7, 0.88],
    tpPerMin,
    underFire: [0.25, 0.5],
    stayMs: [2500, 7000],
    at1ToAt2: [1.5, 4],
    frozenByStacks: [0.3, Infinity],
    rageFull: [0.12, 0.35],
    ultEmpty: [0, 0.2],
    shieldsPerGame: [0.3, 0.6],
  };
}
