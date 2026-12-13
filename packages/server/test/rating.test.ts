/**
 * Hidden rating (spec v2.28 §2.1, v2.32): the pure Glicko functions in src/rating.ts.
 * Never touches a database. Run with: npm test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIVE_PROFILE, botRatingShift, WORD_TIERS } from '@typewizard/shared';
import { BOT_RD, BOT_WPM_MAX, BOT_WPM_MIN, RATING_START, RD_MIN, RD_START, botRating, botWpmFor, expected, RANKED_TIER_MAX, rankedTierRange, scoreOf, update } from '../src/rating.js';

test('hidden rating', () => {
  assert(RATING_START === botRating(15) && RATING_START === 1000 && RD_START === 350 && RD_MIN === 60 && BOT_RD === 50, 'constants');
  assert(expected(1000, 1000) === 0.5 && expected(1437, 1437) === 0.5, 'equal ratings: E = 0.5');
  const e = expected(1000, 1200);
  assert(Math.abs(e - 0.24) < 0.005, `1000 vs 1200 (RD 0): E ≈ 0.24 (got ${e})`);
  assert(Math.abs(e + expected(1200, 1000) - 1) < 1e-12, 'E(a, b) + E(b, a) = 1');
  assert(expected(1000, 1200, 350) > e && expected(1200, 1000, 350) < 1 - e, 'an unsure opponent (big RD) pulls E toward 0.5');

  // One game: a new account (1000, RD 350) against a bot of equal rating (RD 50).
  const w = update(1000, RD_START, 1000, BOT_RD, 1);
  const l = update(1000, RD_START, 1000, BOT_RD, 0);
  const d = update(1000, RD_START, 1000, BOT_RD, 0.5);
  assert(w.rating > 1150 && w.rating < 1200 && l.rating < 850 && l.rating > 800, `new account moves a lot: ${w.rating} / ${l.rating}`);
  assert(d.rating === 1000, `a draw vs an equal opponent: 1000 (got ${d.rating})`);
  assert(w.rd === l.rd && w.rd === d.rd && w.rd < RD_START && Number.isInteger(w.rating) && Number.isInteger(w.rd), `RD shrinks, ints (RD ${w.rd})`);
  assert(w.rating - 1000 === 1000 - l.rating, 'win and loss are symmetric against an equal opponent');

  // RD only falls (to the floor): after enough games the same result moves the rating far less.
  let rd = RD_START;
  let rating = 1000;
  for (let i = 0; i < 80; i++) {
    const n = update(rating, rd, 1000, BOT_RD, i % 2);
    assert(n.rd <= rd && n.rd >= RD_MIN, `RD ${rd} → ${n.rd} stays within [${RD_MIN}, ${rd}]`);
    rd = n.rd;
    rating = n.rating;
  }
  assert(rd === RD_MIN, `RD reaches the floor (got ${rd})`);
  const settled = update(1000, RD_MIN, 1000, BOT_RD, 1);
  assert(settled.rating - 1000 > 0 && settled.rating - 1000 < 15 && settled.rd === RD_MIN, `a settled account barely moves (${settled.rating})`);

  // A bigger opponent RD makes the same result worth less.
  const sure = update(1000, 200, 1300, 0, 1);
  const unsure = update(1000, 200, 1300, 300, 1);
  assert(unsure.rating < sure.rating, `an unsure opponent teaches less: ${unsure.rating} < ${sure.rating}`);

  // Two humans: each from the other's pre-match values; the stronger side gains less for a win.
  const winner = update(1200, 100, 1000, 350, 1);
  assert(winner.rating >= 1200 && winner.rating < 1220, `expected win by the favourite: small gain (${winner.rating})`);

  // The bot curve (v2.32 §1.1).
  assert(botRating(15) === 1000 && botRating(40) === 2540 && botRating(20) === 1388 && botRating(60) === 3247 && botRating(90) === 3830, 'botRating = round(4368 − 4860 exp(−wpm / 40.9))');
  // docs/SPEC-bot-human4.md §2.4: botWpmFor is the live bot's — the curve's WPM for the rating plus its shift
  const shift = botRatingShift(LIVE_PROFILE);
  assert(botWpmFor(2937 - shift) === 50 && botWpmFor(-5000) === BOT_WPM_MIN && botWpmFor(5000) === BOT_WPM_MAX && botWpmFor(1000 - shift) === 15, 'botWpmFor clamps to 15–90');
  for (let wpm = BOT_WPM_MIN; wpm <= BOT_WPM_MAX; wpm++) assert(botWpmFor(botRating(wpm) - shift) === wpm, `botWpmFor(botRating(${wpm}) − shift)`);
  for (let wpm = BOT_WPM_MIN + 1; wpm <= BOT_WPM_MAX; wpm++) assert(botRating(wpm) > botRating(wpm - 1), `botRating rises with the WPM (${wpm})`);

  // S: win 1, draw 0.5, loss 0; leaving early is a loss.
  assert(scoreOf({ result: 'win', leftEarly: false }) === 1, 'win S = 1');
  assert(scoreOf({ result: 'draw', leftEarly: false }) === 0.5, 'draw S = 0.5');
  assert(scoreOf({ result: 'loss', leftEarly: false }) === 0, 'loss S = 0');
  assert(scoreOf({ result: 'loss', leftEarly: true }) === 0 && scoreOf({ result: 'win', leftEarly: true }) === 0, 'left early S = 0');

  // v2.29 §1.1: the ranked tier range by the humans' mean rating (v2.33.8: TIER_STEPS 2540 / 2707 / 2881 / 3063, the v2.29 steps
  // 1000 / 1150 / 1300 / 1450 as WPM on today's scale).
  for (const [mean, from] of [
    [-1e9, 2], [0, 2], [1000, 2], [2539, 2],
    [2540, 3], [2706, 3],
    [2707, 4], [2880, 4],
    [2881, 5], [3062, 5],
    [3063, 6], [3500, 6], [1e9, 6],
  ] as const) {
    // docs/SPEC-match-limits.md: both ends at most RANKED_TIER_MAX (6)
    const to = Math.min(RANKED_TIER_MAX, from + 2);
    const r = rankedTierRange(mean);
    assert(r.from === from && r.to === to, `rankedTierRange(${mean}) = ${from}–${to} (got ${r.from}–${r.to})`);
  }
  for (let m = -500; m <= 4500; m += 7) {
    const r = rankedTierRange(m);
    assert(r.from >= 2 && r.to <= RANKED_TIER_MAX && RANKED_TIER_MAX <= WORD_TIERS && r.to >= r.from && r.to - r.from <= 2, `rankedTierRange(${m}) inside 2..${RANKED_TIER_MAX}, width at most 3`);
  }
  assert(rankedTierRange(RATING_START).from === 2 && rankedTierRange(2540).from === 3, 'a new account (1000, 15 WPM) draws from 2–4; 2540 (40 WPM) from 3–5');
});
