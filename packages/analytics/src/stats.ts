/** Interval statistics (spec v2.12.1 §4.1). */

export interface Interval {
  /** Point estimate, percent 0..100. */
  p: number;
  lo: number;
  hi: number;
}

/**
 * Wilson score interval of `wins` out of `games` (decided games — draws are not
 * counted), in percent. `games = 0` gives NaN.
 */
export function wilson(wins: number, games: number, z = 1.96): Interval {
  if (games <= 0) return { p: NaN, lo: NaN, hi: NaN };
  const p = wins / games;
  const z2 = z * z;
  const denom = 1 + z2 / games;
  const centre = (p + z2 / (2 * games)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / games + z2 / (4 * games * games))) / denom;
  return { p: 100 * p, lo: 100 * Math.max(0, centre - half), hi: 100 * Math.min(1, centre + half) };
}

/** Normal density (unnormalised is fine for weights). */
export const normalPdf = (x: number, mean: number, sd: number): number =>
  Math.exp(-((x - mean) ** 2) / (2 * sd * sd)) / (sd * Math.sqrt(2 * Math.PI));

/** Weights proportional to normal(mean, sd) at `xs`, summing to 1. */
export function normalWeights(xs: readonly number[], mean: number, sd: number): number[] {
  const d = xs.map((x) => normalPdf(x, mean, sd));
  const s = d.reduce((a, b) => a + b, 0);
  return d.map((v) => v / s);
}
