/**
 * docs/SPEC-pve-launch.md §5: the report's 副本 tab — read-only queries on `dungeon_runs`, `dungeon_progress` and
 * `dungeon_words` (server migrations 031, 034, 035 (`dungeon_runs.wpm`) and 036 (docs/SPEC-pve-flawless.md: `dungeon_runs.flawless`,
 * `dungeon_progress.flawless_at` / `flawless`)); the SQL is written here, analytics never imports the server) and the
 * numbers the tab shows. No IP, no email, no name: accounts are only ever counted.
 *
 * What the tables hold (packages/server/src/db/dungeon.ts): one `dungeon_runs` row per player run that ENDED, written at its
 * end with one of four results — cleared, failed (HP 0), abandoned (the player gave up, or was offline too long), aborted (the
 * restart drain ran out of time). A run under way, or one lost to a crash, has no row: 「開始」 here is every row.
 * `user_id` is NULL once the account was deleted (its progress and words go with it; the run stays).
 */
import type { DatabaseSync } from 'node:sqlite';
import { CHAPTERS, GRIMOIRE_FULL, STAGES, WEAPON_IDS, inGrimoire, proficiency, quantile, sortNum } from '@typewizard/shared';
import { hasTable } from './live.js';
import { wilson, type Interval } from './stats.js';

type Row = Record<string, unknown>;

export type DungeonRunResult = 'cleared' | 'failed' | 'abandoned' | 'aborted';

/** One `dungeon_runs` row, with the account's kind now (`users.kind`). */
export interface DungeonRunRow {
  id: string;
  /** null: the account was deleted since. */
  userId: number | null;
  /** `users.kind` NOW (a guest who signed in later is 'full' for every run); null without an account. */
  kind: 'guest' | 'full' | null;
  stage: string;
  weapon: string;
  level: number;
  result: DungeonRunResult;
  /** Countdown's end → the last wave cleared (failed: HP 0; abandoned / aborted: the stop). */
  ms: number;
  /** The latest wave started, from 0 (−1: stopped in the countdown). */
  wave: number;
  wavesCleared: number;
  firstClear: boolean;
  /** The run's own card wpm (`dgEnd.wpm`, migration 035); null: no measurable keys, a row from before 035, or an older database. */
  wpm: number | null;
  /** docs/SPEC-pve-flawless.md: a flawless clear (`dungeon_runs.flawless`, migration 036); false in an older database. */
  flawless: boolean;
  version: string;
  startedAt: string;
  endedAt: string;
}

/** Every stored run, oldest first; [] without the table (a database from before migration 031). */
export function readDungeonRuns(db: DatabaseSync, schema = 'main'): DungeonRunRow[] {
  if (!hasTable(db, 'dungeon_runs', schema)) return [];
  const users = hasTable(db, 'users', schema);
  // a database from before migration 035 has no `wpm` column: every run then has none
  const cols = (db.prepare(`PRAGMA ${schema}.table_info(dungeon_runs)`).all() as Row[]).map((c) => c.name);
  const hasWpm = cols.includes('wpm');
  // …and one from before migration 036 no `flawless`: no run then was one
  const hasFlawless = cols.includes('flawless');
  const rows = db
    .prepare(
      `SELECT r.id, r.user_id, r.stage, r.weapon, r.level, r.result, r.ms, r.wave, r.waves_cleared, r.first_clear, r.version, r.started_at, r.ended_at,
              ${hasWpm ? 'r.wpm' : 'NULL'} AS wpm, ${hasFlawless ? 'r.flawless' : '0'} AS flawless,
              ${users ? 'u.kind' : 'NULL'} AS kind
         FROM ${schema}.dungeon_runs r ${users ? `LEFT JOIN ${schema}.users u ON u.id = r.user_id` : ''}
        ORDER BY r.started_at, r.id`,
    )
    .all() as Row[];
  return rows.map((r) => ({
    id: String(r.id),
    userId: r.user_id == null ? null : Number(r.user_id),
    kind: r.user_id == null ? null : r.kind === 'full' ? 'full' : r.kind === 'guest' ? 'guest' : null,
    stage: String(r.stage),
    weapon: String(r.weapon),
    level: Number(r.level),
    result: String(r.result) as DungeonRunResult,
    ms: Number(r.ms),
    wave: Number(r.wave),
    wavesCleared: Number(r.waves_cleared),
    firstClear: Number(r.first_clear) === 1,
    wpm: r.wpm == null ? null : Number(r.wpm),
    flawless: Number(r.flawless) === 1,
    version: String(r.version),
    startedAt: String(r.started_at),
    endedAt: String(r.ended_at),
  }));
}

/** One simulation point: at this card wpm, this clear rate (percent). */
export interface DungeonSimPoint {
  /** The sim cell's `card wpm`: the same number as a run's `dgEnd.wpm` / `dungeon_runs.wpm` (docs/SPEC-pve-card-wpm.md). */
  wpm: number;
  clear: number;
}

/**
 * The simulation's clear rates the 跟模擬對照 block lists next to the real ones: docs/SPEC-pve-view-35.md §3, the final table
 * (after docs/SPEC-pve-spore-flies.md and woods-3's second greathorn at 20 s) — `npm run dungeon:sim`, the wand, Lv1, default
 * accuracy, SEED=7, 2000 runs a cell (95 % ≈ ±2 points); per stage the policy that did better at the target speed (`basic`
 * stands still: woods-2; `dodge` moves: woods-1, woods-3). Each point is a cell's `card wpm` (the result card's WPM, the scale
 * `dungeon_runs.wpm` is on; the sim's `WPM` column — a duel's result-screen speed — was 20/25/30, 30/35/40, 35/40/45) → its
 * clear rate in percent. Ascending wpm. A bucket's sim number is interpolated between points (`simClearAt`).
 */
export const DUNGEON_SIM_CLEAR: Readonly<Record<string, readonly DungeonSimPoint[]>> = {
  'woods-1': [{ wpm: 17.4, clear: 4.3 }, { wpm: 21.5, clear: 76.7 }, { wpm: 25.6, clear: 98.9 }],
  'woods-2': [{ wpm: 25.8, clear: 1.7 }, { wpm: 30.2, clear: 61.4 }, { wpm: 34.5, clear: 98.0 }],
  'woods-3': [{ wpm: 30.5, clear: 24.1 }, { wpm: 34.7, clear: 64.3 }, { wpm: 39.0, clear: 91.1 }],
};
/** The conditions of DUNGEON_SIM_CLEAR, for the tab's caption. */
export const DUNGEON_SIM_NOTE = 'docs/SPEC-pve-view-35.md §3：dungeon:sim，基礎杖 Lv1、準確率預設、SEED=7、每格 2000 場；森林 1、3 用 dodge，森林 2 用 basic（在目標速度通關率較高的那一種）；速度是模擬每格的 card wpm';

/**
 * The simulation's clear rate of `stage` at card wpm `wpm`: linear between the two points around it; null outside the points'
 * range (no extrapolation) or for a stage without points.
 */
export function simClearAt(stage: string, wpm: number): number | null {
  const pts = DUNGEON_SIM_CLEAR[stage];
  if (!pts?.length || wpm < pts[0]!.wpm || wpm > pts[pts.length - 1]!.wpm) return null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (wpm <= b.wpm) return a.clear + ((b.clear - a.clear) * (wpm - a.wpm)) / (b.wpm - a.wpm);
  }
  return pts[pts.length - 1]!.clear;
}

/** The width of a typing-speed bucket of the 跟模擬對照 block; a bucket is centred on a multiple of it (25 = 22.5 ≤ wpm < 27.5). */
export const DUNGEON_WPM_BUCKET = 5;
export const dungeonWpmBucket = (wpm: number): number => Math.floor((wpm + DUNGEON_WPM_BUCKET / 2) / DUNGEON_WPM_BUCKET) * DUNGEON_WPM_BUCKET;

/** The key of `DungeonData.byVersion` for every game version together. */
export const DUNGEON_ALL = '*';

export interface DungeonDay {
  /** The UTC day the runs started (YYYY-MM-DD). */
  day: string;
  runs: number;
  /** Distinct accounts with a run that day (guests + full; deleted accounts are not accounts any more). */
  accounts: number;
  guests: number;
  full: number;
  /** Accounts whose first dungeon run ever (any version, any stage) started that day. */
  firstTimers: number;
  /** Runs of accounts deleted since (in `runs`, in no account count). */
  deletedRuns: number;
}

export interface DungeonStageRow {
  stage: string;
  /** Every row: the runs that ended (all four results). */
  started: number;
  cleared: number;
  failed: number;
  abandoned: number;
  aborted: number;
  /** cleared ÷ (cleared + failed), Wilson 95 %: abandoned and aborted runs are not decided (the simulation has neither). */
  rate: Interval;
  /** Failed runs by the wave they died in (`wave`, index 0 = 第 1 段); as long as the stage's waves (longer if the data says so). */
  failAt: number[];
  /** Abandoned runs by the wave they stopped in; index 0 = the countdown (`wave` −1), index n = 第 n 段. */
  abandonAt: number[];
  /** `ms` of the cleared runs. */
  clearMsMedian: number;
  clearMsP90: number;
  /** Runs with `first_clear` = 1: one per account and stage (deleted accounts' too). */
  firstClears: number;
  /** Distinct accounts with a run of the stage (deleted accounts not counted). */
  accounts: number;
  /** docs/SPEC-pve-flawless.md §6: cleared runs that were flawless. */
  flawless: number;
  /** flawless ÷ cleared, Wilson 95 % (the 無傷率). */
  flawlessRate: Interval;
  /** Distinct accounts with a flawless run of the stage (deleted accounts not counted). */
  flawlessAccounts: number;
}

export interface DungeonSpeedRow {
  stage: string;
  /** The bucket's centre (DUNGEON_WPM_BUCKET wide). */
  wpm: number;
  /** Decided runs (cleared + failed) whose own card wpm (`dungeon_runs.wpm`) is in the bucket. */
  runs: number;
  cleared: number;
  rate: Interval;
  accounts: number;
  /** The same, the wand only (the staff the simulation holds). */
  wandRuns: number;
  wandCleared: number;
  /** The simulation's clear rate at the bucket's centre (`simClearAt`, percent); null outside the sim points' range. */
  sim: number | null;
}

export interface DungeonStaffRow {
  weapon: string;
  runs: number;
  cleared: number;
  failed: number;
  abandoned: number;
  aborted: number;
  rate: Interval;
  accounts: number;
}

export interface DungeonBundle {
  runs: number;
  /** Runs of accounts deleted since. */
  deletedRuns: number;
  days: DungeonDay[];
  stages: DungeonStageRow[];
  speed: {
    rows: DungeonSpeedRow[];
    /** Decided runs left out: no card wpm (`dungeon_runs.wpm` NULL — nothing measurable, or written before migration 035). */
    noSpeedRuns: number;
    noSpeedAccounts: number;
  };
  staffs: DungeonStaffRow[];
  /**
   * By account (deleted ones left out): played ≥ 1 run, > 1 run, has a cleared run of each stage; docs/SPEC-pve-flawless.md
   * §6: has a flawless run of every stage of chapter 1 (its nodes with stage data, as the chapter is now).
   */
  funnel: { played: number; repeat: number; cleared: { stage: string; accounts: number }[]; chapter1Flawless: number };
}

export interface DungeonData {
  /** `dungeon_runs` exists (false: a database from before migration 031). */
  tables: boolean;
  /** The game versions the runs carry, newest first. */
  versions: string[];
  /** One bundle per game version, and DUNGEON_ALL for all of them; empty without a run. */
  byVersion: Record<string, DungeonBundle>;
  /** `dungeon_progress` now, per stage: the accounts holding a clear, their clears together, the median of their best times. */
  progress: { stage: string; accounts: number; clears: number; bestMsMedian: number; flawlessAccounts: number; flawless: number }[];
  /** `dungeon_words` now, per account; null without the table (before migration 034). */
  grimoire: {
    /** Accounts with at least one recorded word. */
    accounts: number;
    guests: number;
    full: number;
    /** Distinct words per account. */
    wordsMedian: number;
    wordsP90: number;
    /** Proficiency points per account: Σ min(count, GRIMOIRE_FULL) over its words. */
    pointsMedian: number;
    pointsP90: number;
    pointsMax: number;
    /** Accounts with ≥ 1 word at GRIMOIRE_FULL. */
    withFull: number;
    fullCount: number;
  } | null;
  simNote: string;
  /** DUNGEON_SIM_CLEAR, for the caption (the sim's raw points). */
  simPoints: Readonly<Record<string, readonly DungeonSimPoint[]>>;
  bucket: number;
}

const dayOf = (iso: string) => iso.slice(0, 10);
const distinct = <T>(xs: Iterable<T>) => new Set(xs).size;
const decided = (r: DungeonRunRow) => r.result === 'cleared' || r.result === 'failed';
const count = (rs: readonly DungeonRunRow[], result: DungeonRunResult) => rs.filter((r) => r.result === result).length;
const accountsOf = (rs: readonly DungeonRunRow[]) => distinct(rs.flatMap((r) => (r.userId == null ? [] : [r.userId])));
const stageOrder = (stages: Iterable<string>) => {
  const known = Object.keys(STAGES);
  const rank = (s: string) => (known.indexOf(s) < 0 ? known.length : known.indexOf(s));
  return [...new Set(stages)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
};

/**
 * The run-derived blocks of `runs` (one game version's, or all).
 * `firstDay`: each account's first run's day over EVERY run (a version's bundle still counts the account's real first day).
 */
export function dungeonBundle(runs: readonly DungeonRunRow[], firstDay: ReadonlyMap<number, string>): DungeonBundle {
  // --- per day
  const byDay = new Map<string, DungeonRunRow[]>();
  for (const r of runs) {
    const d = dayOf(r.startedAt);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(r);
  }
  const days: DungeonDay[] = [...byDay]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, rs]) => {
      const kinds = new Map<number, 'guest' | 'full' | null>();
      for (const r of rs) if (r.userId != null) kinds.set(r.userId, r.kind);
      return {
        day,
        runs: rs.length,
        accounts: kinds.size,
        guests: [...kinds.values()].filter((k) => k === 'guest').length,
        full: [...kinds.values()].filter((k) => k === 'full').length,
        firstTimers: [...kinds.keys()].filter((u) => firstDay.get(u) === day).length,
        deletedRuns: rs.filter((r) => r.userId == null).length,
      };
    });

  // --- per stage
  const stages: DungeonStageRow[] = stageOrder(runs.map((r) => r.stage)).map((stage) => {
    const rs = runs.filter((r) => r.stage === stage);
    const cleared = count(rs, 'cleared');
    const failed = count(rs, 'failed');
    const waves = STAGES[stage as keyof typeof STAGES]?.waves.length ?? 0;
    const failAt = new Array<number>(Math.max(waves, ...rs.map((r) => r.wave + 1), 0)).fill(0);
    const abandonAt = new Array<number>(failAt.length + 1).fill(0);
    for (const r of rs) {
      if (r.result === 'failed') failAt[Math.max(0, r.wave)]!++;
      else if (r.result === 'abandoned') abandonAt[Math.max(0, r.wave + 1)]!++;
    }
    const clearMs = sortNum(rs.filter((r) => r.result === 'cleared').map((r) => r.ms));
    return {
      stage,
      started: rs.length,
      cleared,
      failed,
      abandoned: count(rs, 'abandoned'),
      aborted: count(rs, 'aborted'),
      rate: wilson(cleared, cleared + failed),
      failAt,
      abandonAt,
      clearMsMedian: quantile(clearMs, 0.5),
      clearMsP90: quantile(clearMs, 0.9),
      firstClears: rs.filter((r) => r.firstClear).length,
      accounts: accountsOf(rs),
      flawless: rs.filter((r) => r.flawless).length,
      flawlessRate: wilson(rs.filter((r) => r.flawless).length, cleared),
      flawlessAccounts: accountsOf(rs.filter((r) => r.flawless)),
    };
  });

  // --- against the simulation: decided runs by their own card wpm (the sim's points are on the same scale)
  const cells = new Map<string, DungeonRunRow[]>();
  const noSpeed: DungeonRunRow[] = [];
  for (const r of runs.filter(decided)) {
    const w = r.wpm;
    if (w === null) {
      noSpeed.push(r);
      continue;
    }
    const k = `${r.stage}|${dungeonWpmBucket(w)}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k)!.push(r);
  }
  const speedRows: DungeonSpeedRow[] = [];
  for (const stage of stageOrder([...stages.map((s) => s.stage), ...(runs.length ? Object.keys(DUNGEON_SIM_CLEAR) : [])])) {
    // the buckets with live runs, and every bucket whose centre the sim's points cover
    const pts = DUNGEON_SIM_CLEAR[stage] ?? [];
    const buckets = new Set<number>();
    if (pts.length) {
      for (let c = Math.ceil(pts[0]!.wpm / DUNGEON_WPM_BUCKET) * DUNGEON_WPM_BUCKET; c <= pts[pts.length - 1]!.wpm; c += DUNGEON_WPM_BUCKET) buckets.add(c);
    }
    for (const k of cells.keys()) if (k.startsWith(`${stage}|`)) buckets.add(Number(k.slice(stage.length + 1)));
    for (const wpm of [...buckets].sort((a, b) => a - b)) {
      const rs = cells.get(`${stage}|${wpm}`) ?? [];
      const wand = rs.filter((r) => r.weapon === 'wand');
      speedRows.push({
        stage,
        wpm,
        runs: rs.length,
        cleared: count(rs, 'cleared'),
        rate: wilson(count(rs, 'cleared'), rs.length),
        accounts: accountsOf(rs),
        wandRuns: wand.length,
        wandCleared: count(wand, 'cleared'),
        sim: simClearAt(stage, wpm),
      });
    }
  }

  // --- staffs (the game's order first, anything else after)
  const order = WEAPON_IDS as readonly string[];
  const rankW = (w: string) => (order.indexOf(w) < 0 ? order.length : order.indexOf(w));
  const staffs: DungeonStaffRow[] = [...new Set(runs.map((r) => r.weapon))]
    .sort((a, b) => rankW(a) - rankW(b) || a.localeCompare(b))
    .map((weapon) => {
      const rs = runs.filter((r) => r.weapon === weapon);
      const cleared = count(rs, 'cleared');
      const failed = count(rs, 'failed');
      return { weapon, runs: rs.length, cleared, failed, abandoned: count(rs, 'abandoned'), aborted: count(rs, 'aborted'), rate: wilson(cleared, cleared + failed), accounts: accountsOf(rs) };
    });

  // --- funnel, by account
  const perAccount = new Map<number, DungeonRunRow[]>();
  for (const r of runs) {
    if (r.userId == null) continue;
    if (!perAccount.has(r.userId)) perAccount.set(r.userId, []);
    perAccount.get(r.userId)!.push(r);
  }
  const funnelStages = stageOrder([...Object.keys(STAGES), ...runs.map((r) => r.stage)]);
  const funnel = {
    played: perAccount.size,
    repeat: [...perAccount.values()].filter((rs) => rs.length > 1).length,
    cleared: funnelStages.map((stage) => ({ stage, accounts: [...perAccount.values()].filter((rs) => rs.some((r) => r.stage === stage && r.result === 'cleared')).length })),
    chapter1Flawless: [...perAccount.values()].filter((rs) => CHAPTER1.every((stage) => rs.some((r) => r.stage === stage && r.flawless))).length,
  };

  return {
    runs: runs.length,
    deletedRuns: runs.filter((r) => r.userId == null).length,
    days,
    stages,
    speed: { rows: speedRows, noSpeedRuns: noSpeed.length, noSpeedAccounts: accountsOf(noSpeed) },
    staffs,
    funnel,
  };
}

/** docs/SPEC-pve-flawless.md §6: the first chapter's stages (its nodes with stage data), for the funnel's last step. */
const CHAPTER1: readonly string[] = Object.values(CHAPTERS)[0]!.nodes.flatMap((n) => (n.stage === null ? [] : [n.stage]));

const verKey = (v: string) => v.split('.').map((x) => parseInt(x, 10)).reduce((a, x) => a * 1000 + (x || 0), 0);

/**
 * Everything the 副本 tab draws. A database without the tables or columns (before migrations 031 / 034 / 035) gives empty
 * data (or runs without a card wpm), never an error.
 */
export function dungeonData(db: DatabaseSync, schema = 'main'): DungeonData {
  const tables = hasTable(db, 'dungeon_runs', schema);
  const runs = readDungeonRuns(db, schema);
  const firstDay = new Map<number, string>();
  for (const r of runs) if (r.userId != null && !firstDay.has(r.userId)) firstDay.set(r.userId, dayOf(r.startedAt)); // runs are oldest first
  const versions = [...new Set(runs.map((r) => r.version))].sort((a, b) => verKey(b) - verKey(a) || b.localeCompare(a));
  const byVersion: Record<string, DungeonBundle> = {};
  if (runs.length) {
    byVersion[DUNGEON_ALL] = dungeonBundle(runs, firstDay);
    if (versions.length > 1) for (const v of versions) byVersion[v] = dungeonBundle(runs.filter((r) => r.version === v), firstDay);
  }

  const progress: DungeonData['progress'] = [];
  if (hasTable(db, 'dungeon_progress', schema)) {
    // docs/SPEC-pve-flawless.md §6: before migration 036 the table has no flawless columns (nobody has one then)
    const has = (db.prepare(`PRAGMA ${schema}.table_info(dungeon_progress)`).all() as Row[]).some((c) => c.name === 'flawless_at');
    const rows = db.prepare(`SELECT stage, clears, best_ms, ${has ? 'flawless_at, flawless' : 'NULL AS flawless_at, 0 AS flawless'} FROM ${schema}.dungeon_progress`).all() as Row[];
    for (const stage of stageOrder(rows.map((r) => String(r.stage)))) {
      const rs = rows.filter((r) => r.stage === stage);
      progress.push({
        stage,
        accounts: rs.length,
        clears: rs.reduce((t, r) => t + Number(r.clears), 0),
        bestMsMedian: quantile(sortNum(rs.map((r) => Number(r.best_ms))), 0.5),
        flawlessAccounts: rs.filter((r) => r.flawless_at != null).length,
        flawless: rs.reduce((t, r) => t + Number(r.flawless), 0),
      });
    }
  }

  let grimoire: DungeonData['grimoire'] = null;
  if (hasTable(db, 'dungeon_words', schema)) {
    const users = hasTable(db, 'users', schema);
    const rows = db
      .prepare(`SELECT w.user_id, w.word, w.count, ${users ? 'u.kind' : 'NULL'} AS kind FROM ${schema}.dungeon_words w ${users ? `LEFT JOIN ${schema}.users u ON u.id = w.user_id` : ''}`)
      .all() as Row[];
    const per = new Map<number, { kind: unknown; words: number; points: number; full: number }>();
    for (const r of rows) {
      // the book only holds words of the lengths a dungeon names with (shared `inGrimoire`); whether the word list still has
      // the word is the server's to know (its list), not checked here
      if (!inGrimoire(String(r.word))) continue;
      const a = per.get(Number(r.user_id)) ?? { kind: r.kind, words: 0, points: 0, full: 0 };
      a.words++;
      a.points += proficiency(Number(r.count));
      if (Number(r.count) >= GRIMOIRE_FULL) a.full++;
      per.set(Number(r.user_id), a);
    }
    const accounts = [...per.values()];
    const words = sortNum(accounts.map((a) => a.words));
    const points = sortNum(accounts.map((a) => a.points));
    grimoire = {
      accounts: accounts.length,
      guests: accounts.filter((a) => a.kind === 'guest').length,
      full: accounts.filter((a) => a.kind === 'full').length,
      wordsMedian: quantile(words, 0.5),
      wordsP90: quantile(words, 0.9),
      pointsMedian: quantile(points, 0.5),
      pointsP90: quantile(points, 0.9),
      pointsMax: points.length ? points[points.length - 1]! : NaN,
      withFull: accounts.filter((a) => a.full > 0).length,
      fullCount: GRIMOIRE_FULL,
    };
  }
  return { tables, versions, byVersion, progress, grimoire, simNote: DUNGEON_SIM_NOTE, simPoints: DUNGEON_SIM_CLEAR, bucket: DUNGEON_WPM_BUCKET };
}

/** The newest run's end (the `--serve` page reloads when it changes); null without the table or a run. */
export function dungeonVersion(db: DatabaseSync, schema = 'main'): string | null {
  if (!hasTable(db, 'dungeon_runs', schema)) return null;
  const r = db.prepare(`SELECT MAX(ended_at) AS v FROM ${schema}.dungeon_runs`).get() as { v: string | null } | undefined;
  return r?.v ?? null;
}
