/**
 * v2.36.4: the bot rating curve, moved here from server/src/rating.ts so the report reads the same numbers (analytics may not
 * import server). The live bot's rating from its WPM, on the scale of its games against real players (docs/SPEC-v2.33.8.md §1):
 * the v2.32 curve (2218 − 4639 exp(−wpm / 29.9), the old live bot against itself) − 140 (what real players' ranked bot duels
 * show) + the live bot's Elo against the old one at the same WPM (balance:grid), fitted over 20–90 WPM (error under 10), shifted
 * up by SCALE_SHIFT (2509 → 4368) so that a 15 WPM bot is 1000.
 */
export function botRating(wpm: number): number {
  return Math.round(4368 - 4860 * Math.exp(-wpm / 40.9));
}

/**
 * docs/SPEC-bot-human4.md §2.4: how far a bot profile's strength sits under botRating at the same WPM (the curve is human3's):
 * human4 wins 40 % against human3 at equal speed, about 70 rating points less. Used wherever a bot's WPM is picked for a rating
 * and wherever a bot is a rated opponent.
 */
export const BOT_RATING_SHIFT: Readonly<Partial<Record<string, number>>> = { human4: 70 };
export function botRatingShift(profile: string | null | undefined): number {
  return BOT_RATING_SHIFT[profile ?? ''] ?? 0;
}

/** The WPM a rating stands for (the inverse of botRating), unrounded and unclamped; ratings from 4308 up count as 4308. */
export function wpmForRating(rating: number): number {
  return -40.9 * Math.log((4368 - Math.min(rating, 4308)) / 4860);
}
