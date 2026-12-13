/**
 * docs/SPEC-pve-entrance.md §1.6–§1.7: player dungeon runs in SQLite — one transaction per run: the `dungeon_runs` row,
 * the account's XP, its coins (ledger kind 'dungeon', ref = the run's id; 0 coins writes no ledger row, as a match),
 * and its `dungeon_progress` row on a clear. Never the match tables: a run counts for no daily quest, no daily first win,
 * no rating, no trophies, no stats and no match history. No IP. Never throws into the run.
 * docs/SPEC-pve-grimoire.md: and the run's words typed right into the account's grimoire (`dungeon_words`), counted
 * against the book (`Grimoire`).
 * docs/SPEC-pve-flawless.md: a flawless clear counted on the stage's progress (`flawless_at`, `flawless`) and the run's row
 * (`flawless`); the stage's first one's coins in the run's one ledger row, the chapter's frame (user_items, price 0).
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { levelOf, proficiency, isFlawless, DUNGEON_FLAWLESS, GRIMOIRE_FULL, type DungeonAward, type DungeonRewardParts, type DungeonStageProgress, type GrimoireBook, type GrimoireCount } from '@typewizard/shared';
import type { Grimoire } from '../dungeon/grimoire.js';
import type { DungeonSink, StoredDungeonRun } from '../dungeon/sink.js';
import { DungeonRuns, type DungeonRunsOptions } from '../dungeon/DungeonRuns.js';
import { ProgressionQueries } from './progression.js';
import { ShopQueries } from './shop.js';
import type { MatchSink } from './sink.js';
import { SqliteSink, inTransaction } from './store.js';

type Row = Record<string, unknown>;

/** The progress reads (the `enter` check, `/api/me`) and the grimoire's (`/api/me`, `GET /api/me/grimoire`). */
export class DungeonQueries {
  private readonly st: { cleared: StatementSync; progress: StatementSync; words: StatementSync; flawless: StatementSync };

  constructor(
    db: DatabaseSync,
    /** docs/SPEC-pve-grimoire.md §2: the book the account's words are counted against. */
    private readonly book: Grimoire,
  ) {
    this.st = {
      cleared: db.prepare('SELECT stage FROM dungeon_progress WHERE user_id = ? ORDER BY stage'),
      progress: db.prepare('SELECT stage, first_cleared_at, clears, best_ms FROM dungeon_progress WHERE user_id = ? ORDER BY stage'),
      words: db.prepare('SELECT word, count FROM dungeon_words WHERE user_id = ? ORDER BY word'),
      flawless: db.prepare('SELECT stage FROM dungeon_progress WHERE user_id = ? AND flawless_at IS NOT NULL ORDER BY stage'),
    };
  }

  /** docs/SPEC-pve-flawless.md §3: the stage ids this account has cleared flawless (`/api/me`'s `dungeon.flawless`). */
  flawless(userId: number): string[] {
    return (this.st.flawless.all(userId) as Row[]).map((r) => r.stage as string);
  }

  /** The stage ids this account has cleared. */
  cleared(userId: number): string[] {
    return (this.st.cleared.all(userId) as Row[]).map((r) => r.stage as string);
  }

  /** `/api/me`'s `dungeon.stages` for the stage ids given: a stage never cleared is { null, 0, null }. */
  progress(userId: number, stages: readonly string[]): Record<string, DungeonStageProgress> {
    const rows = new Map((this.st.progress.all(userId) as Row[]).map((r) => [r.stage as string, r]));
    return Object.fromEntries(
      stages.map((id) => {
        const r = rows.get(id);
        return [id, r ? { clearedAt: r.first_cleared_at as string, clears: Number(r.clears), bestMs: Number(r.best_ms) } : { clearedAt: null, clears: 0, bestMs: null }];
      }),
    );
  }

  /** docs/SPEC-pve-grimoire.md §4, `GET /api/me/grimoire`: the account's words the book has now, and the book's totals. */
  grimoire(userId: number): GrimoireBook {
    const words: Record<string, number> = {};
    for (const r of this.st.words.all(userId) as Row[]) if (this.book.has(r.word as string)) words[r.word as string] = Number(r.count);
    return { words, totals: { ...this.book.totals } };
  }

  /**
   * §3, `/api/me`'s `dungeon.grimoire`: how many of the book's words the account holds, their proficiency together and how
   * many are full (a word out of the book: not counted).
   */
  grimoireCount(userId: number): GrimoireCount {
    let known = 0;
    let points = 0;
    let full = 0;
    for (const r of this.st.words.all(userId) as Row[]) {
      if (!this.book.has(r.word as string)) continue;
      const count = Number(r.count);
      known++;
      points += proficiency(count);
      if (count >= GRIMOIRE_FULL) full++;
    }
    return { known, total: this.book.total, points, full };
  }
}

export class SqliteDungeonSink implements DungeonSink {
  private readonly q: DungeonQueries;
  private readonly pq: ProgressionQueries;
  private readonly shop: ShopQueries;
  private readonly st: { run: StatementSync; had: StatementSync; progress: StatementSync; word: StatementSync };

  constructor(
    readonly db: DatabaseSync,
    /** docs/SPEC-pve-grimoire.md §2: the book (`award.grimoire` is counted against it; every word typed right is stored). */
    private readonly book: Grimoire,
    private readonly opts: { quiet?: boolean } = {},
  ) {
    this.q = new DungeonQueries(db, book);
    this.pq = new ProgressionQueries(db);
    this.shop = new ShopQueries(db);
    this.st = {
      run: db.prepare(`INSERT INTO dungeon_runs (id, user_id, stage, weapon, level, result, ms, wave, waves_cleared, submits, misses, chars,
          dmg_taken, xp_gain, coin_gain, first_clear, version, started_at, ended_at, wpm, flawless)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      had: db.prepare('SELECT flawless_at FROM dungeon_progress WHERE user_id = ? AND stage = ?'),
      // a clear: the first one makes the row; later ones count up and keep the fastest. docs/SPEC-pve-flawless.md §3: a
      // flawless one (flawless_at the run's end, flawless 1) counts up `flawless`, and the first one's time stays
      progress: db.prepare(`INSERT INTO dungeon_progress (user_id, stage, first_cleared_at, clears, best_ms, flawless_at, flawless) VALUES (?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT (user_id, stage) DO UPDATE SET clears = clears + 1, best_ms = MIN(best_ms, excluded.best_ms),
          flawless = flawless + excluded.flawless, flawless_at = COALESCE(flawless_at, excluded.flawless_at)`),
      // docs/SPEC-pve-grimoire.md (appendix): a word's first run makes the row (first_at), later ones add to its count; the
      // count after comes back (equal to the run's own: the row is new)
      word: db.prepare(`INSERT INTO dungeon_words (user_id, word, count, first_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, word) DO UPDATE SET count = count + excluded.count RETURNING count`),
    };
  }

  cleared(userId: number): string[] {
    try {
      return this.q.cleared(userId);
    } catch (err) {
      console.error(`[db] reading dungeon progress of user ${userId} failed:`, err);
      return [];
    }
  }

  write(run: StoredDungeonRun, reward: (clearedBefore: boolean) => DungeonRewardParts, frameFor?: (flawless: readonly string[]) => string | null): DungeonAward | null {
    const t0 = performance.now();
    try {
      const award = inTransaction(this.db, (): DungeonAward | null => {
        const xpBefore = this.pq.xp(run.userId);
        if (xpBefore === null) {
          // a deleted (or unknown) account: the run is kept anonymised, nothing paid (as a match's deleted player)
          this.insert(run, null, 0, 0, false, isFlawless(run.result, run.dmgTaken));
          return null;
        }
        const had = this.st.had.get(run.userId, run.stage) as Row | undefined;
        const r = reward(!!had);
        // docs/SPEC-pve-flawless.md §2: the stage's first flawless clear pays its coins with the run's (one ledger row)
        const flawless = isFlawless(run.result, run.dmgTaken);
        const firstFlawless = flawless && (had?.flawless_at ?? null) === null;
        const flawlessCoins = firstFlawless ? DUNGEON_FLAWLESS.firstCoins : 0;
        const xp = r.xp.total;
        const coins = r.coins.total + flawlessCoins;
        if (xp !== 0 && !this.pq.addXp(run.userId, xp)) throw new Error(`xp for user ${run.userId} not written`);
        const coinsBefore = this.shop.coins(run.userId) ?? 0;
        if (coins !== 0 && !this.shop.addCoins(run.userId, coins, 'dungeon', run.id, run.endedAt)) throw new Error(`coins for user ${run.userId} not written`);
        if (run.result === 'cleared') this.st.progress.run(run.userId, run.stage, run.endedAt, run.ms, flawless ? run.endedAt : null, flawless ? 1 : 0);
        this.insert(run, run.userId, xp, coins, r.firstClear, flawless);
        // §2: every stage of the chapter flawless now — its frame, unless the account has it already (granted once, kept)
        let frame: string | null = null;
        if (flawless && frameFor) {
          const f = frameFor(this.q.flawless(run.userId));
          if (f !== null && this.shop.grantItem(run.userId, f, run.endedAt) === 'ok') frame = f;
        }
        // docs/SPEC-pve-grimoire.md §1: every result records its words; `fresh` counts the book's words new to the account.
        // §3: `gained` is the proficiency the book's words took this run (before = the count after less the run's own; a word
        // already full gains none), `filled` the book's words that reached GRIMOIRE_FULL in this run
        let fresh = 0;
        let gained = 0;
        let filled = 0;
        for (const [word, n] of run.words) {
          const row = this.st.word.get(run.userId, word, n, run.endedAt) as Row | undefined;
          if (!this.book.has(word)) continue;
          const after = Number(row?.count);
          const before = after - n;
          if (before === 0) fresh++;
          gained += proficiency(after) - proficiency(before);
          if (before < GRIMOIRE_FULL && after >= GRIMOIRE_FULL) filled++;
        }
        const xpAfter = xpBefore + xp;
        return {
          ...r,
          xpBefore,
          xpGain: xp,
          xpAfter,
          levelBefore: levelOf(xpBefore),
          levelAfter: levelOf(xpAfter),
          coinsBefore,
          coinGain: coins,
          coinsAfter: coinsBefore + coins,
          grimoire: { fresh, gained, filled, ...this.q.grimoireCount(run.userId) },
          ...(firstFlawless ? { firstFlawless: true as const, flawlessCoins } : {}),
          ...(frame !== null ? { frame } : {}),
        };
      });
      if (!this.opts.quiet) console.log(`[db] dungeon run ${run.id} (${run.stage}, ${run.result}) written in ${(performance.now() - t0).toFixed(1)} ms`);
      return award;
    } catch (err) {
      console.error(`[db] writing dungeon run ${run.id} failed:`, err);
      return null;
    }
  }

  private insert(run: StoredDungeonRun, userId: number | null, xp: number, coins: number, firstClear: boolean, flawless: boolean): void {
    this.st.run.run(
      run.id,
      userId,
      run.stage,
      run.weapon,
      run.level,
      run.result,
      run.ms,
      run.wave,
      run.wavesCleared,
      run.submits,
      run.misses,
      run.chars,
      run.dmgTaken,
      xp,
      coins,
      firstClear ? 1 : 0,
      run.version,
      run.startedAt,
      run.endedAt,
      run.wpm,
      flawless ? 1 : 0,
    );
  }
}

/**
 * docs/SPEC-pve-launch.md §1: what decides whether this server has the player path into the dungeons — its account
 * database, nothing else (no environment variable). `sink` is the server's match sink: the SQLite one → a run directory
 * that writes into the same database; anything else (null: MATCH_DB=0, or the database could not be opened) → null, and
 * then `/api/me` and `/api/auth/providers` carry no `dungeon` and `enter` / `abandon` answer `dungeon_off`.
 */
export function openPlayerDungeons(sink: MatchSink | null, words: readonly string[], book: Grimoire, opts: Omit<DungeonRunsOptions, 'sink'> = {}, sinkOpts: { quiet?: boolean } = {}): DungeonRuns | null {
  return sink instanceof SqliteSink ? new DungeonRuns(words, { ...opts, sink: new SqliteDungeonSink(sink.db, book, sinkOpts) }) : null;
}
