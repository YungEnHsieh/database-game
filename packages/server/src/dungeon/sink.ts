/**
 * docs/SPEC-pve-entrance.md §1.7: where a finished player run goes. The run directory (`DungeonRuns`) and `DungeonRoom`
 * only know this interface, never the database (as a match's `MatchSink`): the server passes a `SqliteDungeonSink`
 * (db/dungeon.ts); tests and the simulator pass nothing, and then nothing is written and `dgEnd` carries no `award`.
 */
import type { DungeonAward, DungeonResult, DungeonRewardParts, DungeonWeaponId } from '@typewizard/shared';

/** One `dungeon_runs` row (the account's XP / coins before and after are worked out by the sink). */
export interface StoredDungeonRun {
  /** UUID; also the coin ledger's `ref`. */
  id: string;
  userId: number;
  stage: string;
  weapon: DungeonWeaponId;
  /** The account's level when it entered (the run's HP and attack). */
  level: number;
  result: DungeonResult;
  /** `dgEnd.ms`, `dgEnd.wave` (−1: given up in the countdown), the waves cleared and the `dgEnd` counters. */
  ms: number;
  wave: number;
  wavesCleared: number;
  submits: number;
  misses: number;
  chars: number;
  dmgTaken: number;
  /** docs/SPEC-pve-launch.md §5: `dgEnd.wpm` (the result card's WPM); null when the run had no measurable keys. */
  wpm: number | null;
  /**
   * docs/SPEC-pve-grimoire.md §1: the run's words typed right (lower case) and how many times each (`DungeonRoom.typedRight`),
   * added to the account's grimoire (`dungeon_words`) with the run.
   */
  words: ReadonlyMap<string, number>;
  /** The game version (as `matches.version`). */
  version: string;
  /** ISO times. */
  startedAt: string;
  endedAt: string;
}

export interface DungeonSink {
  /** The stage ids this account has cleared (a `dungeon_progress` row); [] on any failure. */
  cleared(userId: number): string[];
  /**
   * Writes the run, its reward and the account's XP / coins / progress in one transaction. `reward` is called inside it
   * with whether the account had cleared this stage before (`dungeon_progress`), and must be the shared reward function
   * (`dungeonReward` / `dungeonRewardFor`). Must not throw: a failed write is logged and rolled back (null). null also
   * when the account no longer exists (the row is written anonymised, nothing is paid, no word recorded). docs/SPEC-pve-grimoire.md:
   * the run's `words` go into the account's grimoire in the same transaction, and the award carries `grimoire`.
   *
   * docs/SPEC-pve-flawless.md §2–§3: a flawless clear (`isFlawless(run.result, run.dmgTaken)`) is counted on the stage's
   * progress; the stage's first one adds DUNGEON_FLAWLESS.firstCoins to the run's coins (the same ledger row) and, when
   * `frameFor` (called with the account's flawless stage ids, this run's included) names a frame the account does not own
   * yet, grants it (user_items, price 0) — all in the same transaction (`award.firstFlawless`, `flawlessCoins`, `frame`).
   */
  write(run: StoredDungeonRun, reward: (clearedBefore: boolean) => DungeonRewardParts, frameFor?: (flawless: readonly string[]) => string | null): DungeonAward | null;
}
