/**
 * Hidden rating (spec v2.28 §1.1, v2.32): Glicko, server only — matchmaking and the fill
 * bot's WPM. Never sent to a client, never in an API response.
 */

import { LIVE_PROFILE, botRating, botRatingShift, wpmForRating } from '@typewizard/shared';

/**
 * v2.33.8: a new account starts judged as strong as a START_WPM bot and climbs from there; the scale is shifted so that this is
 * 1000 (botRating(15), docs/SPEC-v2.33.8.md §3).
 */
export const START_WPM = 15;
export const RATING_START = botRating(START_WPM);
/**
 * v2.33.8: how far the rating scale moved up (botRating(15) from −859 to 1000). Existing accounts keep their number (no migration):
 * on this scale it stands for a slower bot, and they climb back (wpmBoostedRd makes that fast for a strong player).
 */
export const SCALE_SHIFT = 1859;
/**
 * v2.33.8 (docs/SPEC-v2.33.8.md §4): a ranked bot duel in which the player typed much faster than their rating says (the match's WPM
 * as a bot rating, minus the rating) is updated with a larger RD — so a player who is far better than their rating moves faster.
 * Win or loss still decides the direction; only matches the player really typed count. v2.34.3 (docs/SPEC-v2.34.3.md): the boosted RD
 * is WPM_RD_BASE + WPM_RD_GAIN × the gap, no cap (was WPM_RD_GAIN × the gap, at most 250: it only worked once the gap was over 10 × RD,
 * so the RD settled long before the rating did).
 */
export const WPM_RD_BASE = 40;
export const WPM_RD_GAIN = 0.1;
/** Rating deviation of a new account (how unsure the rating is). */
export const RD_START = 350;
/** The floor of an account's RD: an old account still moves, a far-off one still converges. */
export const RD_MIN = 60;
/** A bot's RD: how far off the WPM → rating curve may be. Bots are never updated. */
export const BOT_RD = 50;
/** Fill bots type at most this fast (past it the measured WPM and the rating barely grow). */
export const BOT_WPM_MAX = 90;
export const BOT_WPM_MIN = 15; // v2.33.8: a new account's first bots (20 before)
/** v2.33.8: the fill bot's WPM is the matched one ± this (uniform integers; was ±5, which drowned the rating's own effect). */
export const BOT_WPM_JITTER = 2;

const Q = Math.LN10 / 400;

function g(rd: number): number {
  return 1 / Math.sqrt(1 + (3 * Q * Q * rd * rd) / (Math.PI * Math.PI));
}

/** Expected score of `ra` against `rb`, whose RD is `rdb` (0 = known exactly, the plain Elo formula). */
export function expected(ra: number, rb: number, rdb = 0): number {
  return 1 / (1 + 10 ** ((-g(rdb) * (ra - rb)) / 400));
}

/**
 * Glicko (one game per rating period): the new (rating, rd) of an account at (ra, rda) after
 * scoring `score` (1 win, 0.5 draw, 0 loss / left early) against (rb, rdb). Both rounded to ints.
 */
export function update(ra: number, rda: number, rb: number, rdb: number, score: number): { rating: number; rd: number } {
  const e = expected(ra, rb, rdb);
  const gb = g(rdb);
  const d2 = 1 / (Q * Q * gb * gb * e * (1 - e));
  const v = 1 / (1 / (rda * rda) + 1 / d2);
  return { rating: Math.round(ra + Q * v * gb * (score - e)), rd: Math.round(Math.max(RD_MIN, Math.sqrt(v))) };
}

/** The live bot's rating from its WPM (v2.36.4: the curve lives in shared/botCurve.ts, which the report reads too). */
export { botRating };

/** The WPM of the live bot that breaks even with rating `rating` (inverse of botRating, docs/SPEC-bot-human4.md §2.4: and its shift), 20–90. */
export function botWpmFor(rating: number): number {
  const wpm = Math.round(wpmForRating(rating + botRatingShift(LIVE_PROFILE)));
  return Math.min(BOT_WPM_MAX, Math.max(BOT_WPM_MIN, wpm));
}

/**
 * v2.29 §1.1: the word tiers a public duel may draw from, by the group's mean human rating: from = 2 + the TIER_STEPS passed,
 * to = from + 2, both at most RANKED_TIER_MAX (docs/SPEC-match-limits.md; tier 1 is never ranked). v2.33.8: the steps are where the v2.29 formula
 * (clamp(2 + floor((mean − 850) / 150))) stepped on the v2.32 scale — 40, 43.9, 48.4, 53.8 WPM — as ratings of today's scale.
 */
export const TIER_STEPS = [2540, 2707, 2881, 3063];
/** docs/SPEC-match-limits.md: the hardest tier a public duel draws (tiers 7–8 are too hard for now; WORD_TIERS brings them back). */
export const RANKED_TIER_MAX = 6;
export function rankedTierRange(mean: number): { from: number; to: number } {
  const passed = Number.isFinite(mean) ? TIER_STEPS.filter((t) => mean >= t).length : 0;
  const from = Math.min(RANKED_TIER_MAX, 2 + passed);
  return { from, to: Math.min(RANKED_TIER_MAX, from + 2) };
}

/**
 * v2.33.8 §4, v2.34.3: the RD to update a ranked bot duel with: max(rd, WPM_RD_BASE + WPM_RD_GAIN × delta), delta = botRating(the
 * match's WPM, at most 90) − rating. A delta under 200 (or negative) leaves rd (the boost is then under RD_MIN). Only a match the
 * player really typed: 30 keys or more and wpmRaw at least half the WPM (a few fast words after sitting still would look like a fast
 * player).
 */
export function wpmBoostedRd(rating: number, rd: number, p: { wpm: number | null; wpmRaw?: number | null; keystrokes: number }): number {
  if (p.wpm == null || p.wpm <= 0 || p.keystrokes < 30 || (p.wpmRaw != null && p.wpmRaw / p.wpm < 0.5)) return rd;
  const gap = botRating(Math.min(BOT_WPM_MAX, p.wpm)) - rating;
  return Math.max(rd, WPM_RD_BASE + WPM_RD_GAIN * gap);
}

/**
 * docs/SPEC-newbie-bot.md: while an account's RD is over NEWBIE_RD its rating has not caught up with it yet, so its duel fill bot is
 * at least as fast as its last NEWBIE_RECENT real matches say: the median WPM as a rating (botRating + NEWBIE_WPM_OFFSET: a settled
 * player sits about 190 under the bot rating of their WPM, and 100 more errs on the easy side), less the arena's ease
 * (docs/SPEC-trophies.md §1.5).
 */
export const NEWBIE_RD = 100;
export const NEWBIE_RECENT = 5;
export const NEWBIE_WPM_OFFSET = -290;

/** The slowest fill-bot WPM for a player whose recent real matches measured `recent` (null: no matches yet). */
export function newbieFloorWpm(recent: readonly number[], ease: number): number | null {
  if (!recent.length) return null;
  const s = [...recent].sort((a, b) => a - b);
  const med = s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
  return botWpmFor(botRating(Math.min(BOT_WPM_MAX, med)) + NEWBIE_WPM_OFFSET - ease);
}

/** S of a match row: win 1, draw 0.5, loss 0; leaving early is a loss. */
export function scoreOf(p: { result: string; leftEarly: boolean }): number {
  return p.leftEarly ? 0 : p.result === 'win' ? 1 : p.result === 'draw' ? 0.5 : 0;
}
