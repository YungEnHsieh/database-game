/**
 * docs/SPEC-trophies.md: the visible ranks — trophies from 0, never negative — and the eight wizard ranks they fall into.
 * docs/SPEC-rank-divisions.md: every rank is cut into divisions DIVISION_WIDTH (100) wide — 3, 3, 4, 4, 5, 5, 5 of them, the top rank
 * on without end — shown as the rank's name and a Roman numeral counting up (資深法師 II) and the 0–99 points inside the division.
 * Above ARENA_FLOORED, a loss that would take you under the rank's gate stops you there once (the demotion shield); the next loss
 * takes you down (divisions inside a rank have no shield). docs/SPEC-rank-speed-table.md: a ranked series moves the trophies
 * ±TROPHY_BASE, adjusted by the opponent's trophies, and the ranked fill bot is as strong as a player of the speed table's speed
 * (RANK_SPEED) — so a player settles where the table's speed is theirs. The server settles them; the client draws the same numbers
 * (names in `t.arena.name.<id>`). In code a rank is still an "arena" (the column, the constants); on screen it is 段位.
 */
import { botRating, botRatingShift, wpmForRating } from './botCurve.js';
import { LIVE_PROFILE } from './profiles/index.js';

export const ARENA_IDS = ['apprentice', 'novice', 'mage', 'runecaster', 'elementalist', 'arcanist', 'archmage', 'legend'] as const;
export type ArenaId = (typeof ARENA_IDS)[number];

/** docs/SPEC-rank-divisions.md §1: a division is this many trophies (shown as 0–99 points inside it). */
export const DIVISION_WIDTH = 100;
/** How many divisions each rank below the top has (the top rank's go on without end). */
/** docs/SPEC-rank-division-countdown.md §2: the archmage rank 6 (5 before), so the top rank starts at 3000. */
export const ARENA_DIVISIONS: readonly number[] = [3, 3, 4, 4, 5, 5, 6];
/** The trophies each rank starts at (rank n = index n − 1). */
export const ARENA_GATES: readonly number[] = ARENA_IDS.map((_, i) => ARENA_DIVISIONS.slice(0, i).reduce((a, d) => a + d * DIVISION_WIDTH, 0));
/** Ranks 1..ARENA_FLOORED keep you: the trophies never fall under their gate (and never under 0 anywhere). */
export const ARENA_FLOORED = 3;

/**
 * docs/SPEC-rank-speed-table.md §1.2: a win is TROPHY_BASE + x and a loss −(TROPHY_BASE − x), x = (the opponent's trophies − mine)
 * ÷ TROPHY_DIFF_DIV, each within MIN..MAX (a bot counts as my own trophies: ±TROPHY_BASE).
 */
export const TROPHY_BASE = 30;
export const TROPHY_MIN = 20;
export const TROPHY_MAX = 40;
export const TROPHY_DIFF_DIV = 20;

/**
 * docs/SPEC-rank-divisions.md §2: the speed of a player who settles at each rank's gate (WPM): linear inside a rank towards the
 * next; from the third rank on that is RANK_SPEED_STEP every DIVISION_WIDTH trophies, and so on above the top rank's gate (the first
 * two are steeper: 4 and 3 a division).
 */
export const RANK_SPEED: readonly number[] = [15, 27, 36, 42, 48, 55.5, 63, 72];
export const RANK_SPEED_STEP = 1.5;
/** A real player's hidden rating is about this much under a bot's of the same WPM (docs/SPEC-rank-speed-table.md §2). */
export const RANK_HUMAN_GAP = 190;
/** The ranked fill bot is never faster than this. */
export const RANK_BOT_WPM_MAX = 90;

/**
 * How far below the hidden rating a casual duel's fill bot is, by the player's rank (docs/SPEC-trophies.md §1.5): the higher, the
 * closer to an even match. docs/SPEC-rank-speed-table.md §4: ranked bots follow the speed table (rankBotWpm) instead.
 */
export const ARENA_EASE: readonly number[] = [100, 100, 100, 85, 70, 55, 40, 25];

/** A public duel's fill bot level, by the player's rank: uniform in [lo, hi] (docs/SPEC-trophies.md §1.7). */
export const ARENA_BOT_LEVELS: readonly (readonly [number, number])[] = [
  [1, 3],
  [4, 7],
  [8, 11],
  [10, 14],
  [13, 17],
  [15, 20],
  [18, 26],
  [22, 35],
];

/** The rank the trophies reach (1-based). */
export function arenaOfTrophies(trophies: number): number {
  let a = 1;
  while (a < ARENA_GATES.length && trophies >= ARENA_GATES[a]!) a++;
  return a;
}

/** The trophies above the rank's gate (the top rank has no ceiling). */
export function rankPoints(trophies: number, arena: number): number {
  return Math.max(0, trophies - ARENA_GATES[Math.min(ARENA_GATES.length, Math.max(1, arena)) - 1]!);
}

export interface Division {
  /** The rank, 1-based. */
  arena: number;
  /**
   * docs/SPEC-rank-division-countdown.md: the division inside it, counting down to I at the top (a rank of 4: IV, III, II, I);
   * null in the top rank, which has none.
   */
  division: number | null;
  /** How many divisions the rank has (null: the top rank). */
  of: number | null;
  /** The points inside the division, 0..DIVISION_WIDTH − 1 (the top rank: the trophies above its gate). */
  points: number;
  /** The trophies the division (the top rank: the rank) starts at. */
  gate: number;
}

/** docs/SPEC-rank-divisions.md §1, docs/SPEC-rank-division-countdown.md: where these trophies are — rank, division, the points inside it. */
export function divisionOf(trophies: number): Division {
  const t = Math.max(0, Math.floor(trophies));
  const arena = arenaOfTrophies(t);
  const rankGate = ARENA_GATES[arena - 1]!;
  if (arena > ARENA_DIVISIONS.length) return { arena, division: null, of: null, points: t - rankGate, gate: rankGate };
  const d = Math.floor((t - rankGate) / DIVISION_WIDTH);
  const of = ARENA_DIVISIONS[arena - 1]!;
  const gate = rankGate + d * DIVISION_WIDTH;
  return { arena, division: of - d, of, points: t - gate, gate };
}

/** A division's Roman numeral (1 → I, 4 → IV, 14 → XIV). */
export function roman(n: number): string {
  const R: [number, string][] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let v = Math.max(1, Math.floor(n));
  let out = '';
  for (const [k, r] of R) for (; v >= k; v -= k) out += r;
  return out;
}

/** docs/SPEC-rank-divisions.md §2: the speed of a player who settles at these trophies (the speed table, unrounded). */
export function rankSpeed(trophies: number): number {
  const t = Math.max(0, trophies);
  const a = arenaOfTrophies(t);
  const from = RANK_SPEED[a - 1]!;
  if (a === RANK_SPEED.length) return from + ((t - ARENA_GATES[a - 1]!) / DIVISION_WIDTH) * RANK_SPEED_STEP;
  return from + ((t - ARENA_GATES[a - 1]!) / (ARENA_GATES[a]! - ARENA_GATES[a - 1]!)) * (RANK_SPEED[a]! - from);
}

/** The inverse of rankSpeed: the trophies where the table's speed is `wpm` (0 at or under the slowest). */
export function trophiesForSpeed(wpm: number): number {
  if (!(wpm > RANK_SPEED[0]!)) return 0;
  for (let i = 0; i < RANK_SPEED.length - 1; i++) {
    const lo = RANK_SPEED[i]!;
    const hi = RANK_SPEED[i + 1]!;
    if (wpm <= hi) return ARENA_GATES[i]! + ((wpm - lo) / (hi - lo)) * (ARENA_GATES[i + 1]! - ARENA_GATES[i]!);
  }
  const top = RANK_SPEED.length - 1;
  return ARENA_GATES[top]! + ((wpm - RANK_SPEED[top]!) / RANK_SPEED_STEP) * DIVISION_WIDTH;
}

/** docs/SPEC-rank-divisions.md §2: a ranked fill bot's WPM (unrounded) at these trophies — even with a player of rankSpeed. */
export function rankBotWpm(trophies: number): number {
  // docs/SPEC-bot-human4.md §2.4: the live bot is weaker than the curve by its shift, so it types that much faster (190 − 70 = 120)
  return Math.min(RANK_BOT_WPM_MAX, wpmForRating(botRating(rankSpeed(trophies)) - RANK_HUMAN_GAP + botRatingShift(LIVE_PROFILE)));
}

/**
 * This series' change: score 1 win, 0 loss, 0.5 draw (0). `opp` is the opponent's trophies before it (a bot: mine). docs/SPEC-
 * ranked-bo3.md §5: `mult` scales it and its range (a 2 : 0 series, BO3_SWEEP).
 */
export function trophyDelta(trophies: number, opp: number, score: number, mult = 1): number {
  if (score === 0.5) return 0;
  const x = (opp - trophies) / TROPHY_DIFF_DIV;
  const clamp = (v: number) => Math.max(Math.round(TROPHY_MIN * mult), Math.min(Math.round(TROPHY_MAX * mult), Math.round(v * mult)));
  return score > 0.5 ? clamp(TROPHY_BASE + x) : -clamp(TROPHY_BASE - x);
}

export interface RankState {
  trophies: number;
  arena: number;
  /** 1: the demotion shield is up (a loss under 0 points stops at 0); 0: used, the next loss under 0 takes you down. */
  shields: number;
}

/**
 * The rank after a series: the delta (against `opp` trophies); then a kept rank's floor (and 0); above ARENA_FLOORED a loss that
 * would go under the gate uses the shield (you stay at 0 points) or, already used, takes you down. The shield is up again whenever
 * you have points above 0 (and on a promotion).
 */
export function settleTrophies(s: RankState, opp: number, score: number, mult = 1): RankState {
  const arena = Math.min(ARENA_GATES.length, Math.max(1, s.arena));
  const gate = ARENA_GATES[arena - 1]!;
  let t = Math.max(0, s.trophies + trophyDelta(s.trophies, opp, score, mult));
  let shield = s.shields > 0;
  if (t < gate) {
    if (arena <= ARENA_FLOORED) t = gate;
    else if (shield) {
      t = gate;
      shield = false;
    }
  }
  const a = arenaOfTrophies(t);
  const up = a > ARENA_FLOORED && (t > ARENA_GATES[a - 1]! || a > arena || (shield && a === arena));
  return { trophies: t, arena: a, shields: up ? 1 : 0 };
}

/** A casual duel's fill bot ease for a player in `arena` (1-based, clamped). */
export function arenaEase(arena: number): number {
  return ARENA_EASE[Math.min(ARENA_EASE.length, Math.max(1, Math.floor(arena))) - 1]!;
}

/** A fill bot level for a player in `arena`; `rng` in [0, 1). */
export function arenaBotLevel(arena: number, rng: () => number = Math.random): number {
  const [lo, hi] = ARENA_BOT_LEVELS[Math.min(ARENA_BOT_LEVELS.length, Math.max(1, Math.floor(arena))) - 1]!;
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/** docs/SPEC-ranked-season.md §2: ranked duels need this many weapons (unlocked or bought). */
export const RANKED_MIN_WEAPONS = 3;
/** docs/SPEC-ranked-season.md §4.3: two humans meet in a ranked duel only within this many trophies (docs/SPEC-rank-divisions.md §4: about four divisions), never relaxed. */
export const RANKED_TROPHY_GAP = 400;

/**
 * docs/SPEC-rank-divisions.md §2: the trophies an account starts a season with — where the speed table's speed is the one its hidden
 * rating stands for (a player of rating r types about wpmForRating(r + RANK_HUMAN_GAP)).
 */
export function seedTrophies(rating: number): number {
  return Math.round(trophiesForSpeed(wpmForRating(rating + RANK_HUMAN_GAP)));
}
