import type { LogNormal, Range } from './profile.js';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** Uniform in [min, max). */
export function roll([min, max]: Range, rng: () => number = Math.random): number {
  return min + rng() * (max - min);
}

/** Z_0.9 of the standard normal. */
const Z90 = 1.2815515655446004;

/** Log-normal sample matching the median exactly and p10 / p90 through a split sigma. */
export function logNormal({ median, p10, p90 }: LogNormal, rng: () => number = Math.random): number {
  const u1 = rng() || 1e-12;
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  const sigma = z < 0 ? Math.log(median / p10) / Z90 : Math.log(p90 / median) / Z90;
  return median * Math.exp(sigma * z);
}

/** Per-key speed noise, ±30%. */
export function jitter(): number {
  return 0.7 + Math.random() * 0.6;
}

export function pick<T>(arr: T[]): T | undefined {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function randomOtherLetter(not: string): string {
  let ch = not;
  while (ch === not) ch = LETTERS[Math.floor(Math.random() * 26)]!;
  return ch;
}
