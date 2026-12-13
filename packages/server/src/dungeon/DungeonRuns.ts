/**
 * docs/SPEC-pve-entrance.md §1.6–§1.8: the player path's dungeon runs (docs/SPEC-pve-launch.md §1: a server with
 * its account database has them, no switch). A run belongs to the account, not
 * to a connection: at most one per account; a connection holds it (gets its messages, types into it) and may let go of it
 * or have it taken by another connection of the same account; with no connection it ticks on (monsters still walk and
 * strike), and after DUNGEON.OFFLINE_ABANDON_MS without one it is given up. The end is written through the injected
 * `DungeonSink` before `dgEnd` goes out (with `award`); without a sink nothing is written and `dgEnd` has no `award`.
 *
 * ws.ts decides who may enter and when a connection takes a run back (the appendix's table); this class only keeps the
 * runs. The dev path (DUNGEON=1, /dungeon) is `DungeonSession`, untouched by any of this.
 */
import { randomUUID } from 'node:crypto';
import {
  CHAPTERS,
  DUNGEON,
  DUNGEON_REWARDS,
  STAGES,
  TICK_MS,
  dungeonRewardFor,
  stageOpen,
  type Cosmetics,
  type DungeonResult,
  type DungeonS2C,
  type DungeonWeaponId,
  type S2C,
  type ChapterTable,
  flawlessFrame,
  type StageDef,
  type StageId,
  type StageReward,
} from '@typewizard/shared';
import { appVersion } from '../matchlog.js';
import { DungeonRoom } from './DungeonRoom.js';
import type { DungeonSink, StoredDungeonRun } from './sink.js';

/** A connection, as far as a run is concerned. */
export interface RunClient {
  send(msg: S2C): void;
}

export interface DungeonRunsOptions {
  /** Where finished runs go (null / absent: nowhere — no `award`). */
  sink?: DungeonSink | null;
  /** Real time (tests pass a fake one). */
  clock?: () => number;
  rng?: () => number;
  /** Tick every run on a timer (default); tests call `tick(now)` themselves. */
  realtime?: boolean;
  /** The stages that can be entered, by id (default STAGES); tests pass made-up ones. */
  stages?: Readonly<Record<string, StageDef>>;
  /** The chapters and their unlock order (default CHAPTERS). */
  chapters?: ChapterTable;
  /** Each stage's reward row (default DUNGEON_REWARDS). */
  rewards?: Readonly<Record<string, StageReward>>;
  /** The game version written on each run (default appVersion). */
  version?: () => string;
}

/** Who enters: the wizard as the account is at the moment of entering (the level stays for the whole run). */
export interface RunWizard {
  nick: string;
  level: number;
  cosmetics: Cosmetics;
}

export class PlayerRun {
  readonly id = randomUUID();
  readonly room: DungeonRoom;
  /** The connection that holds it (null: none — it ticks on; given up DUNGEON.OFFLINE_ABANDON_MS after `releasedAt`). */
  holder: RunClient | null;
  releasedAt = 0;
  private readonly startedAt: string;

  constructor(
    private readonly runs: DungeonRuns,
    readonly userId: number,
    readonly stage: StageDef,
    readonly weapon: DungeonWeaponId,
    readonly wizard: RunWizard,
    holder: RunClient,
    words: readonly string[],
    private readonly clock: () => number,
    rng: () => number,
  ) {
    this.holder = holder;
    this.startedAt = new Date(clock()).toISOString();
    // the room's first message (dgWelcome, phase 'countdown') goes out from its constructor: `run` added on the way
    this.room = new DungeonRoom({ stage, weapon, wizard, words, clock, rng, send: (m) => this.out(m) });
  }

  get live(): boolean {
    return !this.room.ended && !this.room.closed;
  }

  /** The holder's `input` / `submit`; `cts` the message's, for the card's WPM (docs/SPEC-pve-card-wpm.md). */
  input(text: unknown, cts = 0): void {
    this.room.handleInput(text, undefined, cts);
  }
  submit(text: unknown, cts = 0): void {
    this.room.handleSubmit(text, undefined, cts);
  }

  /** §1.8 give up (`abandon`, no connection for too long): `dgEnd` 'abandoned', written, no reward. */
  abandon(now = this.clock()): void {
    this.room.stop('abandoned', now);
  }

  /** §1.8 the restart drain ran out of time: `dgEnd` 'aborted', written, no reward (the drain's `abort`). */
  abort(now = this.clock()): void {
    if (this.live) console.log(`[dungeon] aborted run ${this.id} (${this.stage.id}, wave ${this.room.wave})`);
    this.room.stop('aborted', now);
  }

  /** The whole state again, to `to` (a connection taken back to it). */
  welcome(to: RunClient, now = this.clock()): void {
    to.send({ t: 'dgWelcome', state: this.room.state(now), run: { resumed: true } });
  }

  tick(now: number): void {
    try {
      if (this.holder === null && now - this.releasedAt >= DUNGEON.OFFLINE_ABANDON_MS) return this.abandon(now);
      this.room.tick(now);
    } catch (err) {
      // as a match's tick error: only this run stops (not written — its state is unknown)
      console.error(`[dungeon] tick error in run ${this.id}`, err);
      this.room.close();
      this.runs.forget(this);
    }
  }

  private out(m: DungeonS2C): void {
    if (m.t === 'dgWelcome') return this.holder?.send({ ...m, run: { resumed: false } });
    if (m.t !== 'dgEnd') return this.holder?.send(m);
    // the end: written first (decision 7), then `dgEnd` with the award to whoever holds it now
    const award = this.runs.write(this, m.result, m);
    this.runs.forget(this);
    this.holder?.send(award ? { ...m, award } : m);
  }

  /** Its `dungeon_runs` row. */
  record(result: DungeonResult, end: Extract<DungeonS2C, { t: 'dgEnd' }>, version: string, now: number): StoredDungeonRun {
    return {
      id: this.id,
      userId: this.userId,
      stage: this.stage.id,
      weapon: this.weapon,
      level: this.wizard.level,
      result,
      ms: end.ms,
      wave: end.wave,
      wavesCleared: this.room.wavesCleared,
      submits: end.submits,
      misses: end.misses,
      chars: end.chars,
      dmgTaken: end.dmgTaken,
      wpm: end.wpm,
      words: this.room.typedRight,
      version,
      startedAt: this.startedAt,
      endedAt: new Date(now).toISOString(),
    };
  }
}

/** docs/SPEC-pve-launch.md §1: runs one account may start in any START_WINDOW_MS (`mayStart`). */
export const START_LIMIT = 6;
export const START_WINDOW_MS = 60_000;

export class DungeonRuns {
  /** The live run of each account. */
  private readonly byUser = new Map<number, PlayerRun>();
  /** Which run each connection holds. */
  private readonly held = new Map<RunClient, PlayerRun>();
  private readonly sink: DungeonSink | null;
  private readonly clock: () => number;
  private readonly rng: () => number;
  private readonly stages: Readonly<Record<string, StageDef>>;
  private readonly chapters: ChapterTable;
  private readonly rewards: Readonly<Record<string, StageReward>>;
  private readonly version: () => string;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** §1.8: the server is restarting — no new runs (taking one back still works). */
  draining = false;
  /** docs/SPEC-pve-launch.md §1: when each account's recent runs started (the last START_WINDOW_MS). */
  private readonly starts = new Map<number, number[]>();

  constructor(
    /** The words of circle and monster names (the standard list). */
    private readonly words: readonly string[],
    opts: DungeonRunsOptions = {},
  ) {
    this.sink = opts.sink ?? null;
    this.clock = opts.clock ?? Date.now;
    this.rng = opts.rng ?? Math.random;
    this.stages = opts.stages ?? STAGES;
    this.chapters = opts.chapters ?? CHAPTERS;
    this.rewards = opts.rewards ?? DUNGEON_REWARDS;
    this.version = opts.version ?? appVersion;
    if (opts.realtime ?? true) {
      this.timer = setInterval(() => this.tick(this.clock()), TICK_MS);
      this.timer.unref?.();
    }
  }

  /** The account's live run (null: none). */
  liveOf(userId: number): PlayerRun | null {
    return this.byUser.get(userId) ?? null;
  }

  /** `/api/me`'s `dungeon.live`: the stage of the account's live run. */
  liveStage(userId: number): StageId | null {
    return (this.byUser.get(userId)?.stage.id as StageId | undefined) ?? null;
  }

  /** The run this connection holds (null: none). */
  heldBy(client: RunClient): PlayerRun | null {
    return this.held.get(client) ?? null;
  }

  /** The stage ids this account has cleared ([] without a sink). */
  cleared(userId: number): string[] {
    return this.sink?.cleared(userId) ?? [];
  }

  /** §1.4: `stage` has data and is open to an account that has cleared `cleared` (decision 10: anything unknown is not). */
  canEnter(stage: unknown, cleared: readonly string[]): stage is StageId {
    return typeof stage === 'string' && Object.hasOwn(this.stages, stage) && stageOpen(stage, cleared, this.chapters);
  }

  /**
   * docs/SPEC-pve-launch.md §1: whether `userId` may start one more run now — at most START_LIMIT runs started in any
   * START_WINDOW_MS (every run, however it ended, writes a row; a client looping enter / abandon is refused
   * `dungeon_rate_limited`). Allowed: the start is counted. Taking a live run back is not a start and never asks.
   */
  mayStart(userId: number, now = this.clock()): boolean {
    const recent = (this.starts.get(userId) ?? []).filter((t) => now - t < START_WINDOW_MS);
    if (this.starts.size > 10_000) for (const [u, ts] of this.starts) if (ts.every((t) => now - t >= START_WINDOW_MS)) this.starts.delete(u);
    if (recent.length >= START_LIMIT) {
      this.starts.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.starts.set(userId, recent);
    return true;
  }

  /** A new run of `userId`, held by `client` (its `dgWelcome`, `resumed: false`, goes out now). The caller checked everything. */
  start(client: RunClient, userId: number, stage: StageId, weapon: DungeonWeaponId, wizard: RunWizard): PlayerRun {
    if (this.byUser.has(userId)) throw new Error(`user ${userId} already has a live dungeon run`);
    this.release(client);
    const run = new PlayerRun(this, userId, this.stages[stage]!, weapon, wizard, client, this.words, this.clock, this.rng);
    this.byUser.set(userId, run);
    this.held.set(client, run);
    return run;
  }

  /**
   * `client` takes `run` (whoever held it lets go — the caller tells that one `joined_elsewhere` first) and gets its whole
   * state (`dgWelcome`, `resumed: true`). The offline count starts over when it is let go again.
   */
  take(client: RunClient, run: PlayerRun, now = this.clock()): void {
    if (run.holder && run.holder !== client) this.held.delete(run.holder);
    this.release(client, now);
    run.holder = client;
    this.held.set(client, run);
    run.welcome(client, now);
  }

  /** The connection lets go of the run it holds (closed, or went to a private room, a sandbox or a dev run): it ticks on. */
  release(client: RunClient, now = this.clock()): void {
    const run = this.held.get(client);
    if (!run) return;
    this.held.delete(client);
    if (run.holder === client) {
      run.holder = null;
      run.releasedAt = now;
    }
  }

  tick(now: number): void {
    for (const run of [...this.byUser.values()]) run.tick(now);
  }

  /** §1.8: no new runs from now on (`enter` answers `draining`); the live ones are waited for like matches. */
  drain(): void {
    this.draining = true;
  }

  /** The live runs (the drain waits for these, then `abort`s them). */
  liveRuns(): PlayerRun[] {
    return [...this.byUser.values()].filter((r) => r.live);
  }

  closeAll(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const run of this.byUser.values()) run.room.close();
    this.byUser.clear();
    this.held.clear();
  }

  /** @internal The run is over: no longer live, nobody holds it. */
  forget(run: PlayerRun): void {
    if (this.byUser.get(run.userId) === run) this.byUser.delete(run.userId);
    if (run.holder) this.held.delete(run.holder);
  }

  /** @internal Writes the ended run (§1.6: the reward only from the shared function); null: not written. */
  write(run: PlayerRun, result: DungeonResult, end: Extract<DungeonS2C, { t: 'dgEnd' }>) {
    if (!this.sink) return null;
    const row = this.rewards[run.stage.id];
    if (!row) {
      console.error(`[dungeon] no reward row for stage ${run.stage.id}: run ${run.id} not written`);
      return null;
    }
    const waves = run.stage.waves.length;
    const wavesCleared = run.room.wavesCleared;
    return this.sink.write(
      run.record(result, end, this.version(), this.clock()),
      (clearedBefore) => dungeonRewardFor(row, waves, { result, wavesCleared, clearedBefore }),
      // docs/SPEC-pve-flawless.md §2: the chapter's frame, by this directory's chapter table
      (flawless) => flawlessFrame(run.stage.id, flawless, this.chapters),
    );
  }
}
