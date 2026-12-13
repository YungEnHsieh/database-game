/**
 * The simulation results database (spec v2.12.1 §2): DATA_DIR/sim.sqlite, separate
 * from the live match database (different life cycle and source; the live file is
 * later replaced by snapshots from the game server). `balance.ts` writes it through
 * this module only; the report reads it next to the live database with ATTACH.
 *
 * Every read/write function takes the schema name (`main` when the sim file is the
 * connection's main database, `sim` when it is attached to the live connection).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MatchRecord, PlayerRecord, WeaponId } from '@typewizard/shared';
import { ROOT, appVersion, simDbFile } from './paths.js';

export const SIM_MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE sim_runs (
  id            TEXT PRIMARY KEY,
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  commit_hash   TEXT NOT NULL,
  dirty         INTEGER NOT NULL,
  version       TEXT NOT NULL,
  profile       TEXT NOT NULL,
  kind          TEXT NOT NULL,
  games_per_batch INTEGER NOT NULL,
  batches       INTEGER NOT NULL,
  note          TEXT
);
CREATE TABLE sim_results (
  run_id    TEXT NOT NULL REFERENCES sim_runs(id) ON DELETE CASCADE,
  weapon_a  TEXT NOT NULL,
  weapon_b  TEXT NOT NULL,
  wpm_a     INTEGER NOT NULL,
  wpm_b     INTEGER NOT NULL,
  batch     INTEGER NOT NULL,
  games     INTEGER NOT NULL,
  wins_a    INTEGER NOT NULL,
  wins_b    INTEGER NOT NULL,
  draws     INTEGER NOT NULL,
  play_ms   INTEGER NOT NULL,
  metrics   TEXT NOT NULL,
  PRIMARY KEY (run_id, weapon_a, weapon_b, wpm_a, wpm_b, batch)
);
CREATE INDEX sim_results_cell ON sim_results(weapon_a, weapon_b, wpm_a, wpm_b);
`,
  },
  // v2.33.5: the bot set-up a run belongs to (the report's 機器人 tab picks one: a profile, or a profile with an experimental
  // PATCH, or two profiles against each other). NULL = older runs: their profile is their set-up.
  { version: 2, sql: 'ALTER TABLE sim_runs ADD COLUMN setup TEXT;' },
  // v2.33.6: the weapon numbers a run tried (GAME_PATCH, JSON); NULL = the game as it is. Only the 遊戲版本 tab shows these runs.
  { version: 3, sql: 'ALTER TABLE sim_runs ADD COLUMN game_patch TEXT;' },
];

/** Apply the migrations not yet recorded in `<schema>.schema_migrations` (one transaction). */
export function migrateSim(db: DatabaseSync, schema = 'main'): void {
  // CREATE in an attached schema: the index name takes the schema prefix, its table must not.
  db.exec(`CREATE TABLE IF NOT EXISTS ${schema}.schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`);
  const done = new Set(
    (db.prepare(`SELECT version FROM ${schema}.schema_migrations`).all() as { version: number }[]).map((r) => Number(r.version)),
  );
  const todo = SIM_MIGRATIONS.filter((m) => !done.has(m.version));
  if (!todo.length) return;
  db.exec('BEGIN');
  try {
    for (const m of todo) {
      const sql =
        schema === 'main'
          ? m.sql
          : m.sql
              .replace(/CREATE TABLE (\w+)/g, `CREATE TABLE ${schema}.$1`)
              .replace(/CREATE INDEX (\w+)/g, `CREATE INDEX ${schema}.$1`)
              .replace(/ALTER TABLE (\w+)/g, `ALTER TABLE ${schema}.$1`);
      db.exec(sql);
      db.prepare(`INSERT INTO ${schema}.schema_migrations (version, applied_at) VALUES (?, ?)`).run(m.version, new Date().toISOString());
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Open (and create / migrate) the simulation database. WAL, foreign keys on. */
export function openSimDb(path = simDbFile()): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 2000;');
  migrateSim(db);
  return db;
}

// ---------------------------------------------------------------- types

export type SimKind = 'grid' | 'cross' | 'matrix' | 'pair' | 'surface';

export interface SimRun {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  commitHash: string;
  dirty: boolean;
  version: string;
  profile: string;
  /** v2.33.5: the set-up id (see setups.ts); older runs: their profile. */
  setup: string;
  kind: SimKind;
  gamesPerBatch: number;
  batches: number;
  note: string | null;
  /** v2.33.6: GAME_PATCH (JSON) the run was played with; null = the game as it is. */
  gamePatch: string | null;
}

/**
 * One side's numbers over a batch (spec §2.1). Counts are sums over the batch's
 * games; `dodgeRate` is pooled (dodgedAway / incoming). New damage sources get a
 * new `dmg*` key — readers treat every `dmg*` key as a damage slice.
 */
export type SideMetrics = Record<string, number>;

export interface BatchMetrics {
  a: SideMetrics;
  b: SideMetrics;
  shared: { timeouts: number; avgPlayMs: number };
}

export interface SimResult {
  runId: string;
  weaponA: WeaponId;
  weaponB: WeaponId;
  wpmA: number;
  wpmB: number;
  batch: number;
  games: number;
  winsA: number;
  winsB: number;
  draws: number;
  playMs: number;
  metrics: BatchMetrics;
}

/** One (pair, speeds) cell: its batches summed. */
export type SimCell = Omit<SimResult, 'runId' | 'batch'> & { batches: number };

// ---------------------------------------------------------------- per-batch accumulation

/** The derived side keys; everything else in SideMetrics is a plain sum. */
const DERIVED = new Set(['dodgeRate', 'wpm']);

/** One side's numbers from its PlayerRecord (`p`) and the opponent's (`o`). */
export function sideOf(p: PlayerRecord, o: PlayerRecord): SideMetrics {
  return {
    shots: p.shots,
    hits: p.hits,
    blocked: p.blocked,
    dodged: p.dodged,
    empty: p.empty,
    ults: p.ults,
    teleports: p.teleports,
    teleportsUnderFire: p.teleportsUnderFire,
    shields: p.shieldsUsed,
    /** Freezes this side caused on the opponent (third frost stack / frost ultimate). */
    stackFreezes: o.frozenByStacks,
    ultFreezes: o.frozenByUlt,
    /** v2.18.4: frozen opponents whose ice was shattered, credited to this side (v2.20: whoever froze them; any projectile); old runs lack it (read as 0). */
    thaws: p.thawsDealt ?? 0,
    deaths: p.deaths,
    /** v2.13: teleports of the opponent this side cancelled with a freeze. */
    channelCancels: o.teleportsCancelled ?? 0,
    /** Damage dealt by non-ultimate projectiles (v2.13: without the shatter). */
    dmgDirect: p.dmgDealt - p.ultDmgDealt - p.scorchDealt - (p.shatterDealt ?? 0) - (p.vineDealt ?? 0),
    /** Shatter damage (擊碎): v2.20 the thaw shatter credited to the freezer; v2.13–v2.19 also the third-stack shatter. */
    dmgShatter: p.shatterDealt ?? 0,
    /** Direct damage of ultimate projectiles. */
    dmgUlt: p.ultDmgDealt,
    /** Scorched-ground damage over time. */
    dmgScorch: p.scorchDealt,
    /** v2.31: vine damage over time (old runs lack it). */
    dmgVine: p.vineDealt ?? 0,
    /** v2.31: thunder-ultimate stuns landed, HP drained back by vines. */
    stuns: p.stunsDealt ?? 0,
    healed: p.healed ?? 0,
    incoming: p.incoming,
    dodgedAway: Math.round((p.dodgeRate ?? 0) * p.incoming),
    stackLeaveAt1: p.stackLeave.at1,
    stackLeaveAt2: p.stackLeave.at2,
    /** v2.21.2: measured wpm summed over the games that have one (→ derived `wpm`); old runs lack both. */
    wpmSum: p.wpm ?? 0,
    wpmGames: p.wpm === null ? 0 : 1,
  };
}

function addInto(into: SideMetrics, from: SideMetrics): void {
  for (const [k, v] of Object.entries(from)) if (!DERIVED.has(k)) into[k] = (into[k] ?? 0) + v;
}
function finishSide(s: SideMetrics): SideMetrics {
  return {
    ...s,
    dodgeRate: s.incoming ? Math.round((1000 * (s.dodgedAway ?? 0)) / s.incoming) / 1000 : 0,
    wpm: s.wpmGames ? Math.round((10 * (s.wpmSum ?? 0)) / s.wpmGames) / 10 : 0,
  };
}

/** Sums the duels of one batch; `row()` is the sim_results row (minus run / batch ids). */
export class BatchAccumulator {
  games = 0;
  winsA = 0;
  winsB = 0;
  draws = 0;
  playMs = 0;
  timeouts = 0;
  private readonly a: SideMetrics = {};
  private readonly b: SideMetrics = {};

  /** One finished duel; `aPid` is side A's player id. */
  add(rec: MatchRecord, aPid: string): void {
    const pa = rec.players.find((p) => p.pid === aPid);
    const pb = rec.players.find((p) => p.pid !== aPid);
    if (!pa || !pb) throw new Error(`duel ${rec.id} lacks a player`);
    this.games++;
    this.playMs += rec.durationMs;
    if (rec.endReason === 'time') this.timeouts++;
    if (pa.result === 'win') this.winsA++;
    else if (pb.result === 'win') this.winsB++;
    else this.draws++;
    addInto(this.a, sideOf(pa, pb));
    addInto(this.b, sideOf(pb, pa));
  }

  metrics(): BatchMetrics {
    return {
      a: finishSide(this.a),
      b: finishSide(this.b),
      shared: { timeouts: this.timeouts, avgPlayMs: this.games ? Math.round(this.playMs / this.games) : 0 },
    };
  }
}

/** Sum the batches of one cell (counts add; dodgeRate / wpm / avgPlayMs are re-pooled). */
export function mergeMetrics(parts: { games: number; metrics: BatchMetrics }[]): BatchMetrics {
  const a: SideMetrics = {};
  const b: SideMetrics = {};
  let timeouts = 0;
  let ms = 0;
  let games = 0;
  for (const p of parts) {
    addInto(a, p.metrics.a);
    addInto(b, p.metrics.b);
    timeouts += p.metrics.shared.timeouts;
    ms += p.metrics.shared.avgPlayMs * p.games;
    games += p.games;
  }
  return { a: finishSide(a), b: finishSide(b), shared: { timeouts, avgPlayMs: games ? Math.round(ms / games) : 0 } };
}

// ---------------------------------------------------------------- writing

/** commit hash (short), dirty flag: provenance of a run. */
export function gitState(cwd = ROOT): { commitHash: string; dirty: boolean } {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    return { commitHash: git('rev-parse', '--short', 'HEAD') || 'unknown', dirty: git('status', '--porcelain') !== '' };
  } catch {
    return { commitHash: 'unknown', dirty: false };
  }
}

export interface StartRun {
  kind: SimKind;
  profile: string;
  gamesPerBatch: number;
  batches: number;
  note?: string | null;
  /** v2.33.5: the set-up id; default the profile. */
  setup?: string;
  /** v2.33.6: GAME_PATCH (JSON). */
  gamePatch?: string | null;
  /** Defaults: git state of the repo, root package.json version, now, a new UUID. */
  commitHash?: string;
  dirty?: boolean;
  version?: string;
  startedAt?: string;
  id?: string;
}

export function startRun(db: DatabaseSync, o: StartRun, schema = 'main'): SimRun {
  const git = o.commitHash === undefined || o.dirty === undefined ? gitState() : null;
  const run: SimRun = {
    id: o.id ?? randomUUID(),
    startedAt: o.startedAt ?? new Date().toISOString(),
    finishedAt: null,
    commitHash: o.commitHash ?? git!.commitHash,
    dirty: o.dirty ?? git!.dirty,
    version: o.version ?? appVersion(),
    profile: o.profile,
    setup: o.setup ?? o.profile,
    kind: o.kind,
    gamesPerBatch: o.gamesPerBatch,
    batches: o.batches,
    note: o.note ?? null,
    gamePatch: o.gamePatch ?? null,
  };
  db.prepare(
    `INSERT INTO ${schema}.sim_runs (id, started_at, finished_at, commit_hash, dirty, version, profile, setup, kind, games_per_batch, batches, note, game_patch)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(run.id, run.startedAt, run.commitHash, run.dirty ? 1 : 0, run.version, run.profile, run.setup, run.kind, run.gamesPerBatch, run.batches, run.note, run.gamePatch);
  return run;
}

export function insertResult(db: DatabaseSync, r: SimResult, schema = 'main'): void {
  db.prepare(
    `INSERT INTO ${schema}.sim_results (run_id, weapon_a, weapon_b, wpm_a, wpm_b, batch, games, wins_a, wins_b, draws, play_ms, metrics)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(r.runId, r.weaponA, r.weaponB, r.wpmA, r.wpmB, r.batch, r.games, r.winsA, r.winsB, r.draws, r.playMs, JSON.stringify(r.metrics));
}

/** Set finished_at: only then does the report use the run. */
export function finishRun(db: DatabaseSync, id: string, at = new Date().toISOString(), schema = 'main'): void {
  db.prepare(`UPDATE ${schema}.sim_runs SET finished_at = ? WHERE id = ?`).run(at, id);
}

// ---------------------------------------------------------------- reading

type Row = Record<string, unknown>;

const toRun = (r: Row): SimRun => ({
  id: r.id as string,
  startedAt: r.started_at as string,
  finishedAt: (r.finished_at as string | null) ?? null,
  commitHash: r.commit_hash as string,
  dirty: Number(r.dirty) === 1,
  version: r.version as string,
  profile: r.profile as string,
  setup: ((r.setup as string | null) ?? null) || (r.profile as string),
  kind: r.kind as SimKind,
  gamesPerBatch: Number(r.games_per_batch),
  batches: Number(r.batches),
  note: (r.note as string | null) ?? null,
  gamePatch: (r.game_patch as string | null) ?? null,
});

/** Runs, newest first (finished only unless `all`). */
export function listRuns(db: DatabaseSync, opts: { kind?: SimKind; all?: boolean } = {}, schema = 'main'): SimRun[] {
  const where: string[] = [];
  const args: string[] = [];
  if (!opts.all) where.push('finished_at IS NOT NULL');
  if (opts.kind) (where.push('kind = ?'), args.push(opts.kind));
  const sql = `SELECT * FROM ${schema}.sim_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY started_at DESC, id`;
  return (db.prepare(sql).all(...args) as Row[]).map(toRun);
}

export function getRun(db: DatabaseSync, id: string, schema = 'main'): SimRun | null {
  const r = db.prepare(`SELECT * FROM ${schema}.sim_runs WHERE id = ?`).get(id) as Row | undefined;
  return r ? toRun(r) : null;
}

export function readResults(db: DatabaseSync, runId: string, schema = 'main'): SimResult[] {
  const rows = db
    .prepare(`SELECT * FROM ${schema}.sim_results WHERE run_id = ? ORDER BY weapon_a, weapon_b, wpm_a, wpm_b, batch`)
    .all(runId) as Row[];
  return rows.map((r) => ({
    runId: r.run_id as string,
    weaponA: r.weapon_a as WeaponId,
    weaponB: r.weapon_b as WeaponId,
    wpmA: Number(r.wpm_a),
    wpmB: Number(r.wpm_b),
    batch: Number(r.batch),
    games: Number(r.games),
    winsA: Number(r.wins_a),
    winsB: Number(r.wins_b),
    draws: Number(r.draws),
    playMs: Number(r.play_ms),
    metrics: JSON.parse(r.metrics as string) as BatchMetrics,
  }));
}

/** Batches of each (pair, speeds) cell summed, in first-seen order. */
export function cellsOf(results: readonly SimResult[]): SimCell[] {
  const by = new Map<string, SimResult[]>();
  for (const r of results) {
    const k = `${r.weaponA}|${r.weaponB}|${r.wpmA}|${r.wpmB}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(r);
  }
  return [...by.values()].map((rs) => {
    const f = rs[0]!;
    const sum = (k: 'games' | 'winsA' | 'winsB' | 'draws' | 'playMs') => rs.reduce((s, r) => s + r[k], 0);
    return {
      weaponA: f.weaponA,
      weaponB: f.weaponB,
      wpmA: f.wpmA,
      wpmB: f.wpmB,
      batches: rs.length,
      games: sum('games'),
      winsA: sum('winsA'),
      winsB: sum('winsB'),
      draws: sum('draws'),
      playMs: sum('playMs'),
      metrics: mergeMetrics(rs),
    };
  });
}
