/**
 * docs/SPEC-pve-entrance.md §1.5 (appendix 誰做什麼 → 客戶端 4): what /run's result card shows, worked out from the run's
 * `dgEnd` alone. The reward is never worked out here: the XP bar, the coins and the first-clear mark are `award`'s numbers
 * as the server sent them, and with no `award` (nothing was written) there is none of them. docs/SPEC-pve-grimoire.md §4:
 * the grimoire's block likewise, from `award.grimoire` only. docs/SPEC-pve-flawless.md §4: the flawless headline from
 * `dgEnd.flawless`, its coin line and the frame from `award`, and the "took N damage" hint from `dmgTaken` and whether the
 * account already has the stage's flawless clear (`/api/me`'s `dungeon.flawless` as the page knew it before the run).
 */
import type { DungeonAward } from '@typewizard/shared';
import { endNumbers, type DgEnd, type EndNumbers } from './model.js';

export interface RunCard {
  /** The heading: 通關, 失敗, or (aborted: the server's restart) 這場不計. */
  title: 'cleared' | 'failed' | 'aborted';
  /** The four numbers (time, accuracy, WPM, damage taken); none for an aborted run. */
  numbers: EndNumbers | null;
  /** The XP bar's numbers (award's before / gain / after, levels); null: no bar. */
  xp: Pick<DungeonAward, 'xpBefore' | 'xpGain' | 'xpAfter' | 'levelBefore' | 'levelAfter'> | null;
  /** The coins this run gave (award.coinGain, the flawless coins included); null: no coin line. */
  coins: number | null;
  firstClear: boolean;
  /** A level was gained (the reward page follows the XP bar, as after a match). */
  levelUp: boolean;
  /** docs/SPEC-pve-grimoire.md §4: the grimoire's block (award.grimoire: the book after the run, what the run added); null: none. */
  grimoire: NonNullable<DungeonAward['grimoire']> | null;
  /** docs/SPEC-pve-flawless.md §4: the run is a flawless clear (`dgEnd.flawless`): the big headline and the stamp. */
  flawless: boolean;
  /** The coins of the stage's first flawless clear (award.flawlessCoins: its own line); null: none. */
  flawlessCoins: number | null;
  /** Cleared with HP lost and the stage's flawless clear not had yet: the HP lost (the card's small hint); null: no hint. */
  hurt: number | null;
  /** The avatar frame this run granted (award.frame): its page follows the card, after a level-up's; null: none. */
  frame: string | null;
}

/**
 * A run that ended 'abandoned' has no card (the page goes back to the map); this answers the other three. `hadFlawless`:
 * the account had this stage's flawless clear before the run (no hint then); unknown → false.
 */
export function runCard(end: DgEnd, hadFlawless = false): RunCard {
  const a = end.award;
  // docs/SPEC-pve-grimoire.md §1: the words of every written run count, an aborted one's too
  const g = a?.grimoire;
  const grimoire = g ? { known: g.known, total: g.total, points: g.points, full: g.full, fresh: g.fresh, gained: g.gained, filled: g.filled } : null;
  if (end.result === 'aborted') return { title: 'aborted', numbers: null, xp: null, coins: null, firstClear: false, levelUp: false, grimoire, flawless: false, flawlessCoins: null, hurt: null, frame: null };
  const cleared = end.result === 'cleared';
  const flawless = cleared && !!end.flawless;
  return {
    title: cleared ? 'cleared' : 'failed',
    numbers: endNumbers(end),
    xp: a ? { xpBefore: a.xpBefore, xpGain: a.xpGain, xpAfter: a.xpAfter, levelBefore: a.levelBefore, levelAfter: a.levelAfter } : null,
    coins: a ? a.coinGain : null,
    firstClear: !!a?.firstClear,
    levelUp: !!a && a.levelAfter > a.levelBefore,
    grimoire,
    flawless,
    flawlessCoins: a?.firstFlawless && a.flawlessCoins ? a.flawlessCoins : null,
    hurt: cleared && !flawless && end.dmgTaken > 0 && !hadFlawless ? end.dmgTaken : null,
    frame: a?.frame ?? null,
  };
}
