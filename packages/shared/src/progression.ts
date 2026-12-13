/**
 * Progression (v2.16; reworked in spec xp-model): career XP → level 1..35. Each level brings two stats
 * (docs/SPEC-level-stats.md): HP +2 per level (1500 at Lv1, 1568 at Lv35) and attack +1 every 10 levels (100 → 103).
 * XP per finished match 100..160 (0 for leaving early).
 * The level is never stored: it is always `levelOf(xp)`.
 */
import { ATTACK_BASE, PLAYER_MAX_HP } from './constants.js';
import type { CoinBreakdown } from './economy.js';
import type { PlayerRecord } from './protocol.js';

export const LEVEL_CAP = 35;
/** spec level-stats: HP per level, and levels per attack point. */
export const HP_PER_LEVEL = 2;
export const ATTACK_LEVELS_PER_POINT = 10;
export const XP_MIN_PER_MATCH = 100; // finished, lost, accuracy ≤ 75%, no damage dealt
export const XP_MAX_PER_MATCH = 160; // won, accuracy 100%, dealt the opponent's full HP
/**
 * XP needed to go from level i+1 to i+2 (34 entries). Index 0 = Lv1→2.
 * Source (spec xp-model §1): level L takes about m(L) matches, m = 1, 1, 2, 3 (Lv1–4), L (Lv5–19), 25 (Lv20 on);
 * xpToNext(L) = L === 1 ? 100 : max(200, round50(125 × m(L))), 125 = the average match under this formula.
 */
export const LEVEL_XP: readonly number[] = [
  100, 200, 250, 400, // 2..5
  650, 750, 900, 1000, 1150, 1250, 1400, 1500, 1650, 1750, // 6..15
  1900, 2000, 2150, 2250, 2400, // 16..20
  3150, 3150, 3150, 3150, 3150, 3150, 3150, 3150, 3150, 3150, // 21..30
  3150, 3150, 3150, 3150, 3150, // 31..35
];
export const XP_TOTAL = 70_900; // sum(LEVEL_XP); asserted by a test

/** Career XP needed to reach each level (index 0 = Lv1 = 0). */
const LEVEL_START: readonly number[] = LEVEL_XP.reduce<number[]>((acc, n) => (acc.push(acc.at(-1)! + n), acc), [0]);

const cleanXp = (xp: number): number => (Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0);

/** 1..35; negative or NaN xp counts as 0. */
export function levelOf(xp: number): number {
  const x = cleanXp(xp);
  let level = 1;
  while (level < LEVEL_CAP && x >= LEVEL_START[level]!) level++;
  return level;
}

/** Progress inside the current level; `need` null = max level. */
export function xpIntoLevel(xp: number): { level: number; into: number; need: number | null } {
  const level = levelOf(xp);
  if (level >= LEVEL_CAP) return { level, into: cleanXp(xp) - LEVEL_START[LEVEL_CAP - 1]!, need: null };
  return { level, into: cleanXp(xp) - LEVEL_START[level - 1]!, need: LEVEL_XP[level - 1]! };
}

/** Level clamped to 1..LEVEL_CAP (NaN = 1). */
const statLevel = (level: number): number => (Number.isFinite(level) ? Math.min(LEVEL_CAP, Math.max(1, Math.floor(level))) : 1);

/** 1500 + 2 × (L − 1), L clamped to 1..LEVEL_CAP: Lv35 = 1568. */
export function hpMaxFor(level: number): number {
  return PLAYER_MAX_HP + HP_PER_LEVEL * (statLevel(level) - 1);
}

/** ATTACK_BASE + floor(L / 10), L clamped to 1..LEVEL_CAP: Lv10 101, Lv20 102, Lv30..35 103. */
export function attackFor(level: number): number {
  return ATTACK_BASE + Math.floor(statLevel(level) / ATTACK_LEVELS_PER_POINT);
}

/** One match's XP and how it is made up (spec xp-model §1). */
export interface XpBreakdown {
  /** 100; 0 for leaving early. */
  base: number;
  /** win 30, draw 15, otherwise 0. */
  outcome: number;
  /** 0..20 = round(20 × clamp((accuracy − 0.75) / 0.25, 0, 1)); no accuracy → 0. */
  accuracy: number;
  /** 0..10 = round(10 × clamp(dmgDealt / enemyHpMax, 0, 1)); enemyHpMax ≤ 0 → 0. */
  damage: number;
  /** docs/SPEC-ranked-bo3.md §5: a 2 : 0 series winner's bonus, on its last game (absent: none). */
  sweep?: number;
  total: number;
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/** XP for one finished match (spec xp-model §1): 0, or 100..160. */
export function xpForMatch(p: PlayerRecord, ctx: { enemyHpMax: number }): XpBreakdown {
  if (p.leftEarly) return { base: 0, outcome: 0, accuracy: 0, damage: 0, total: 0 };
  const base = XP_MIN_PER_MATCH;
  const outcome = p.result === 'win' ? 30 : p.result === 'draw' ? 15 : 0;
  const accuracy = p.accuracy === null ? 0 : Math.round(20 * clamp01((p.accuracy - 0.75) / 0.25));
  const damage = ctx.enemyHpMax > 0 ? Math.round(10 * clamp01(p.dmgDealt / ctx.enemyHpMax)) : 0;
  return { base, outcome, accuracy, damage, total: base + outcome + accuracy + damage };
}

/** Personal records a match can break (spec v2.16 §3.4). */
export type RecordKind = 'wpm' | 'accuracy' | 'fastestWin' | 'winStreak';

/** One account's result of a finished match (S2C `end.award`). */
export interface PlayerAward {
  xpBefore: number;
  xpGain: number;
  xpAfter: number;
  levelBefore: number;
  levelAfter: number;
  /** spec xp-model: how xpGain is made up. */
  xp: XpBreakdown;
  newRecords: RecordKind[];
  /** v2.18: coins before / gained / after this match, and how the gain is made up. */
  coinsBefore: number;
  coinGain: number;
  coinsAfter: number;
  coins: CoinBreakdown;
  /** docs/SPEC-trophies.md: a public duel's trophies and arena before / after (absent: the match moved no trophies). */
  trophies?: { before: number; gain: number; after: number; arenaBefore: number; arenaAfter: number; shieldsBefore: number; shieldsAfter: number };
}
/** pid → award (only humans with an account). */
export type MatchAward = Record<string, PlayerAward>;

/** `/api/me` and `/api/me/profile` progression block. */
export interface Progression {
  xp: number;
  level: number;
  into: number;
  need: number | null;
  hpMax: number;
  /** spec level-stats: attack at this level. */
  attack: number;
  /** docs/SPEC-trophies.md: the visible trophies, rank and demotion shields left (`/api/me` only). */
  trophies?: number;
  arena?: number;
  shields?: number;
}

export function progressionOf(xp: number): Progression {
  const x = cleanXp(xp);
  const { level, into, need } = xpIntoLevel(x);
  return { xp: x, level, into, need, hpMax: hpMaxFor(level), attack: attackFor(level) };
}
