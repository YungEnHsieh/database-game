/**
 * Balance probe: headless duels between two bots on a fake clock. Prints numbers
 * only — no assertions — for tuning.
 *
 * GRID=1 (npm run balance:grid, v2.12.1): every pair of PAIRS (v2.31: all 10 weapon pairs) at equal speed for every
 * tier of WPMS (default 20,25,30,35,40,45,55,65,75,85), BATCHES (default 1, v2.32.1) ×
 * GAMES (default 2000, v2.32.1; was 5 × 200) duels per cell, with the Wilson 95 % band, the
 * green / yellow / red mark of the point estimate (v2.14: 27–73 green, 13–87
 * yellow, else red), the weighted means (info only) and the red / yellow / green
 * counts per pair and overall (analytics targets.ts).
 *
 * CROSS=1 (npm run balance:cross, v2.12.1): the pairs at unequal speeds —
 * every base of CROSS_BASES (default 25,35,45) against base + each gap of
 * CROSS_GAPS (default 10,20), both directions (A slow / A fast): 12 cells per pair.
 *
 * SURFACE=1 (npm run balance:surface, v2.26.3): the data of the report's 3D charts: every weapon against every weapon
 * (itself included) at every speed of WPMS against every speed of WPMS (default the ladder: 10 × 10). The pair (A, B) at
 * (a, b) and (B, A) at (b, a) are the same duels seen from the other side, so only one of them is run: the different
 * pairs in full (100 cells each) and each weapon against itself for a <= b (55 cells each): v2.31 10 × 100 + 5 × 55 = 1275 cells.
 *
 * QUICK=1 = 1 batch × 200 games (±7 points: a feel check, never a number to ship). Both modes write data/sim.sqlite (SIM_DB_FILE
 * overrides; SAVE=0 turns it off). One run = one sim_runs row (SIM_NOTE = its note);
 * every batch is one sim_results row with the per-side metrics derived by summarize
 * (the MatchRecord the Room builds from its events). finished_at is set only when
 * every cell is done.
 *
 * PARALLEL (v2.19.4, default os.availableParallelism()): each cell (one runCell: a
 * weapon pair, its speeds, all BATCHES) goes to a pool of that many worker_threads
 * (this same file, `isMainThread` false); a worker takes the next cell when it
 * finishes one. Progress lines come as cells finish (with the worker number); the
 * table, the colour counts and the sim.sqlite rows keep the cell order, and only the
 * main thread writes sim.sqlite — the whole run at the end, in one transaction (a
 * failing cell prints which one, stops every worker, exits 1, writes nothing).
 *
 * BOT_PROFILE=human (default) | optimal picks both bots' reaction model.
 * LEVEL_A / LEVEL_B (v2.16, default 1): the bots' levels (HP cap 150 + level − 1);
 * at the default every number is the v2.15 one.
 * Never touches the live match database. (v2.22.1: the single-pair and MATRIX modes
 * are gone — a grid tier is the same thing, e.g. `WPMS=50 BATCHES=1 GRID=1`.)
 */
import { TICK_MS, WEAPON_IDS, WEAPONS, enableTrialWeapons, type MatchRecord, type S2C, type WeaponId } from '@typewizard/shared';
import {
  BatchAccumulator,
  PAIRS,
  STANDARD_TEXT,
  colourCounts,
  countsText,
  WEIGHTS_SOURCE,
  WPM_LADDER,
  cellVerdict,
  cellsOf,
  finishRun,
  insertResult,
  openSimDb,
  startRun,
  verdict,
  verdictLines,
  type CellVerdict,
  type Colour,
  type SimCell,
  type SimKind,
  type SimResult,
  type SimRun,
} from '@typewizard/analytics';
import { availableParallelism } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { BOT_PROFILES, parseBotProfile, patchProfile } from '../src/Bot.js';
import { readFileSync } from 'node:fs';
import { Room } from '../src/Room.js';
import { loadWordLists } from '../src/words.js';

// docs/SPEC-star-staff.md: the balance runs cover the trial weapons too (PAIRS has the star staff's)
enableTrialWeapons();
const GRID = process.env.GRID === '1';
const CROSS = process.env.CROSS === '1';
const QUICK = process.env.QUICK === '1';
const SURFACE = process.env.SURFACE === '1';
const KIND: SimKind = GRID ? 'grid' : SURFACE ? 'surface' : 'cross';
// v2.32.1: one batch of 2000 duels per cell (Wilson ±2.2 at 50 %); batches are only storage granularity (cellsOf sums them).
const GAMES = Number(process.env.GAMES ?? (QUICK ? 200 : 2000));
const BATCHES = QUICK ? 1 : Number(process.env.BATCHES ?? 1);
const SAVE = process.env.SAVE !== '0';
// v2.33.6: GAME_PATCH / GAME_PATCH_FILE tries other weapon numbers ('{"vine":{"power":50}}'; onHit / ult merge field by field).
// Applied at load, so the main thread and every worker play with them. A run with it is stored with its patch and only the
// report's 遊戲版本 tab shows it. A weapon or field WEAPONS does not have is an error (a typo must not run the game unchanged).
const GAME_PATCH_TEXT = process.env.GAME_PATCH_FILE ? readFileSync(process.env.GAME_PATCH_FILE, 'utf8') : process.env.GAME_PATCH || null;
const GAME_PATCH = GAME_PATCH_TEXT ? JSON.stringify(JSON.parse(GAME_PATCH_TEXT)) : null;
if (GAME_PATCH) {
  // optional WeaponDef fields no weapon has live (experimental mechanics, spec v2.33.6)
  const OPTIONAL_FIELDS = ['ult.markMs'];
  // a field is known when some weapon has it at that place (or it is in OPTIONAL_FIELDS) (so an optional field another weapon uses can be added)
  const at = (o: unknown, keys: string[]) => keys.reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), o);
  const merge = (into: Record<string, unknown>, p: Record<string, unknown>, keys: string[], id: string) => {
    for (const [k, v] of Object.entries(p)) {
      const path = [...keys, k];
      if (!OPTIONAL_FIELDS.includes(path.join('.')) && !WEAPON_IDS.some((w) => at(WEAPONS[w], path) !== undefined)) throw new Error(`GAME_PATCH: ${id}.${path.join('.')} is not a field of WEAPONS`);
      if (v && typeof v === 'object' && !Array.isArray(v)) merge((into[k] ??= {}) as Record<string, unknown>, v as Record<string, unknown>, path, id);
      else into[k] = v;
    }
  };
  for (const [id, p] of Object.entries(JSON.parse(GAME_PATCH) as Record<string, Record<string, unknown>>)) {
    if (!(id in WEAPONS)) throw new Error(`GAME_PATCH: no weapon "${id}"`);
    merge(WEAPONS[id as WeaponId] as unknown as Record<string, unknown>, p, [], id);
  }
}
const NOTE = process.env.SIM_NOTE ?? GAME_PATCH;
const list = (v: string | undefined, d: readonly number[]) => (v ? v.split(',').map((x) => Number(x.trim())).filter((x) => Number.isFinite(x) && x > 0) : [...d]);
const WPMS = list(process.env.WPMS, WPM_LADDER);
const CROSS_BASES = list(process.env.CROSS_BASES, [25, 35, 45]);
const CROSS_GAPS = list(process.env.CROSS_GAPS, [10, 20]);
// The cell being run (set by runCell before every duel).
let WPM_A = 0;
let WPM_B = 0;
let WEAPON_A: WeaponId = 'wand';
let WEAPON_B: WeaponId = 'wand';
const PROFILE = parseBotProfile(process.env.BOT_PROFILE);
// PATCH / PATCH_FILE: profile overrides for this run, as in botcompare ('{"human2":{"brain":{...}}}'); every worker applies them.
const PATCH = process.env.PATCH_FILE ? readFileSync(process.env.PATCH_FILE, 'utf8') : process.env.PATCH;
if (PATCH) for (const [id, p] of Object.entries(JSON.parse(PATCH))) patchProfile(BOT_PROFILES[parseBotProfile(id)], p as object);
// v2.33.4: BOT_PROFILE_B gives side B another profile (A keeps BOT_PROFILE). The grid then runs every ordered weapon pair,
// mirrors included (5 × 5), since the two sides are no longer interchangeable; the run's profile reads "human vs human2".
const PROFILE_B = process.env.BOT_PROFILE_B ? parseBotProfile(process.env.BOT_PROFILE_B) : PROFILE;
const MIXED = PROFILE_B !== PROFILE;
const RUN_PROFILE = MIXED ? `${PROFILE} vs ${PROFILE_B}` : PROFILE;
// v2.38.2: WEAPON=vine keeps only the pairs with that weapon (a quicker run when one weapon's bot changes).
const ONLY = process.env.WEAPON as WeaponId | undefined;
const GRID_PAIRS: readonly (readonly [WeaponId, WeaponId])[] = (
  MIXED ? WEAPON_IDS.flatMap((a) => WEAPON_IDS.map((b) => [a, b] as const)) : PAIRS
).filter(([a, b]) => !ONLY || a === ONLY || b === ONLY);
const LEVEL_A = Number(process.env.LEVEL_A ?? 1);
const LEVEL_B = Number(process.env.LEVEL_B ?? 1);
const PARALLEL = Math.max(1, Math.floor(Number(process.env.PARALLEL ?? availableParallelism())) || 1);

const words = loadWordLists().std;

/** One duel; returns summarize's record of it (Room `onRecord`) and side A's player id. */
function play(): { rec: MatchRecord; aId: string } {
  let now = 5_000_000;
  let rec: MatchRecord | null = null;
  const room = new Room('balance', 'duel', words, now, { botProfile: PROFILE, onRecord: (r) => (rec = r) });
  const a = room.addBot(WPM_A, WEAPON_A, now, true, LEVEL_A);
  room.addBot(WPM_B, WEAPON_B, now, true, LEVEL_B, PROFILE_B);
  let ended = false;
  room.onEvent = (m: S2C) => {
    if (m.t === 'end') ended = true;
  };
  while (!ended) {
    now += TICK_MS;
    room.tick(now);
  }
  room.close();
  if (!rec) throw new Error('duel ended without a record');
  return { rec, aId: a.id };
}

// ------------------------------------------------------------ sim.sqlite (v2.12.1)

/** Batches waiting to be written (v2.19.4: the whole run goes in at the end, main thread only). */
const pending: Omit<SimResult, 'runId'>[] = [];
const startedAt = new Date().toISOString();

function saveBatch(r: Omit<SimResult, 'runId'>): void {
  if (SAVE) pending.push(r);
}

/** Write the run (sim_runs + every batch, finished) in one transaction and print the total line. */
function closeRun(t0: number, workers?: number): void {
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const par = workers === undefined ? '' : ` — parallel ${workers}${workers < PARALLEL ? ` (PARALLEL=${PARALLEL}, one worker per cell at most)` : ''}`;
  if (!SAVE) {
    console.log(`total ${secs} s — not saved (SAVE=0)${par}`);
    return;
  }
  const db: DatabaseSync = openSimDb();
  let run: SimRun;
  db.exec('BEGIN');
  try {
    run = startRun(db, { kind: KIND, profile: RUN_PROFILE, setup: process.env.SETUP || RUN_PROFILE, gamesPerBatch: GAMES, batches: BATCHES, note: NOTE, gamePatch: GAME_PATCH, startedAt });
    for (const r of pending) insertResult(db, { ...r, runId: run.id });
    finishRun(db, run.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    db.close();
    throw e;
  }
  db.close();
  console.log(`total ${secs} s — run_id ${run.id} (${KIND}, ${BATCHES} × ${GAMES} games per cell, saved to sim.sqlite${NOTE ? `, note "${NOTE}"` : ''})${par}`);
}

/** One unit of work: a fixed weapon pair at the given speeds, BATCHES × GAMES duels. */
interface Job {
  wa: WeaponId;
  wb: WeaponId;
  wpmA: number;
  wpmB: number;
}
interface CellResult {
  cell: SimCell;
  batches: Omit<SimResult, 'runId'>[];
  ms: number;
}
type FromWorker = { i: number; ok: true; res: CellResult } | { i: number; ok: false; error: string };

const jobText = (j: Job) => `${j.wa} ${j.wpmA} vs ${j.wb} ${j.wpmB}`;

/** BATCHES × GAMES duels of one fixed weapon pair at the given speeds (runs in a worker). */
function runCell({ wa, wb, wpmA, wpmB }: Job): CellResult {
  WEAPON_A = wa;
  WEAPON_B = wb;
  WPM_A = wpmA;
  WPM_B = wpmB;
  const t0 = Date.now();
  const batches: Omit<SimResult, 'runId'>[] = [];
  for (let batch = 0; batch < BATCHES; batch++) {
    const acc = new BatchAccumulator();
    for (let i = 0; i < GAMES; i++) {
      const { rec, aId } = play();
      acc.add(rec, aId);
    }
    batches.push({ weaponA: wa, weaponB: wb, wpmA, wpmB, batch, games: acc.games, winsA: acc.winsA, winsB: acc.winsB, draws: acc.draws, playMs: acc.playMs, metrics: acc.metrics() });
  }
  const cell = cellsOf(batches.map((b) => ({ ...b, runId: '' })))[0]!;
  return { cell, batches, ms: Date.now() - t0 };
}

/** Workers actually started for `n` jobs. */
const poolSize = (n: number) => Math.max(1, Math.min(PARALLEL, n));

/**
 * Run the cells on a pool of worker threads (a simple queue: a worker that finishes a
 * cell takes the next one). Results come back in job order; their batches are queued
 * for sim.sqlite in that order. A failing cell stops every worker and rejects.
 */
function runCells(jobs: Job[]): Promise<CellResult[]> {
  const n = poolSize(jobs.length);
  const out: CellResult[] = new Array(jobs.length);
  return new Promise((resolve, reject) => {
    if (!jobs.length) return resolve(out);
    let next = 0;
    let done = 0;
    let failed = false;
    const workers: Worker[] = [];
    const current: (number | null)[] = [];
    const stopAll = () => {
      for (const w of workers) void w.terminate();
    };
    const fail = (msg: string) => {
      if (failed) return;
      failed = true;
      stopAll();
      reject(new Error(msg));
    };
    const feed = (k: number) => {
      if (next >= jobs.length) {
        current[k] = null;
        void workers[k]!.terminate();
        return;
      }
      const i = next++;
      current[k] = i;
      workers[k]!.postMessage({ i, job: jobs[i] });
    };
    for (let k = 0; k < n; k++) {
      const w = new Worker(new URL(import.meta.url));
      workers.push(w);
      current.push(null);
      w.on('message', (m: FromWorker) => {
        if (failed) return;
        const job = jobs[m.i]!;
        if (!m.ok) return fail(`cell ${jobText(job)} failed in worker ${k}:\n${m.error}`);
        out[m.i] = m.res;
        const v = cellVerdict(m.res.cell);
        console.error(`  ${jobText(job)}: ${BATCHES} × ${GAMES} games in ${m.res.ms} ms — A ${band(v)} ${v.colour} (worker ${k}, ${++done}/${jobs.length})`);
        if (done === jobs.length) {
          stopAll();
          resolve(out);
        } else feed(k);
      });
      w.on('error', (e) => {
        const i = current[k];
        fail(`worker ${k} crashed${i === null || i === undefined ? '' : ` on cell ${jobText(jobs[i]!)}`}:\n${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      });
      w.on('exit', (code) => {
        const i = current[k];
        if (!failed && i !== null && i !== undefined) fail(`worker ${k} exited (code ${code}) on cell ${jobText(jobs[i]!)}`);
      });
      feed(k);
    }
  }).then((res) => {
    for (const r of res as CellResult[]) for (const b of r.batches) saveBatch(b);
    return res as CellResult[];
  });
}

const tty = process.stdout.isTTY;
const ANSI: Record<Colour, string> = { green: '\x1b[42;30m', yellow: '\x1b[43;30m', red: '\x1b[41;97m' };
const MARK: Record<Colour, string> = { green: 'G', yellow: 'Y', red: 'R' };
const band = (v: CellVerdict) => `${v.p.toFixed(1)}% [${v.lo.toFixed(1)}–${v.hi.toFixed(1)}]`;
/** "52.3 [49.2–55.4] G" — coloured on a terminal (colour of the point estimate). */
const mark = (v: CellVerdict) => {
  const s = `${band(v)} ${MARK[v.colour]}`;
  return tty ? `${ANSI[v.colour]}${s}\x1b[0m` : s;
};

function printTable(head: string[], rows: string[][]): void {
  // eslint-disable-next-line no-control-regex
  const vis = (v: string) => v.replace(/\x1b\[[0-9;]*m/g, '').length;
  const widths = head.map((h, c) => Math.max(h.length, ...rows.map((r) => vis(r[c]!))));
  const line = (r: string[]) => '| ' + r.map((v, c) => v + ' '.repeat(widths[c]! - vis(v))).join(' | ') + ' |';
  console.log(line(head));
  console.log('|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|');
  for (const r of rows) console.log(line(r));
}

async function runGrid(): Promise<number> {
  const cells: SimCell[] = [];
  const rows: string[][] = [];
  const jobs = WPMS.flatMap((wpm) => GRID_PAIRS.map(([wa, wb]): Job => ({ wa, wb, wpmA: wpm, wpmB: wpm })));
  const res = await runCells(jobs);
  let j = 0;
  for (const wpm of WPMS) {
    const row = [`${wpm} vs ${wpm}`];
    let playMs = 0;
    let games = 0;
    let draws = 0;
    for (const _pair of GRID_PAIRS) {
      const { cell } = res[j++]!;
      cells.push(cell);
      row.push(mark(cellVerdict(cell)));
      playMs += cell.playMs;
      games += cell.games;
      draws += cell.draws;
    }
    row.push(`${(playMs / games / 1000).toFixed(1)} s`, `${draws}`);
    rows.push(row);
  }
  const v = verdict(cells);
  rows.push(['weighted mean (info)', ...v.pairs.map((p) => (p.weightedMean === null ? '–' : `${p.weightedMean.toFixed(1)}%`)), '', '']);
  console.log(
    `TypeWizard balance grid [bot profile ${RUN_PROFILE}] — ${BATCHES} × ${GAMES} duels per cell, equal speed per tier ` +
      `(A win % of decided games, Wilson 95 % band; G/Y/R = colour of the point estimate, ${STANDARD_TEXT}; weights ${WEIGHTS_SOURCE})`,
  );
  printTable(['WPM tier', ...GRID_PAIRS.map(([a, b]) => `${a} / ${b}`), 'avg length', 'draws'], rows);
  for (const l of verdictLines(v)) console.log(l);
  return poolSize(jobs.length);
}

/** The cross cells: each pair × each base vs base + gap × both directions. */
function crossCells(): [WeaponId, number, WeaponId, number][] {
  const out: [WeaponId, number, WeaponId, number][] = [];
  for (const [wa, wb] of PAIRS) {
    for (const base of CROSS_BASES) {
      for (const gap of CROSS_GAPS) {
        out.push([wa, base, wb, base + gap]); // A slow
        out.push([wa, base + gap, wb, base]); // A fast
      }
    }
  }
  return out;
}

/** The surface cells: every different pair at every (a, b), and each weapon against itself for a <= b. */
function surfaceCells(): [WeaponId, number, WeaponId, number][] {
  const out: [WeaponId, number, WeaponId, number][] = [];
  // v2.33.4: two profiles (BOT_PROFILE_B): every ordered pair at every (a, b), mirrors included — side A is always BOT_PROFILE.
  if (MIXED) {
    for (const [wa, wb] of GRID_PAIRS) for (const a of WPMS) for (const b of WPMS) out.push([wa, a, wb, b]);
    return out;
  }
  for (const [wa, wb] of PAIRS) for (const a of WPMS) for (const b of WPMS) out.push([wa, a, wb, b]);
  for (const w of WEAPON_IDS) for (const a of WPMS) for (const b of WPMS) if (a <= b) out.push([w, a, w, b]);
  return out;
}

async function runSurface(): Promise<number> {
  const jobs = surfaceCells().map(([wa, wpmA, wb, wpmB]): Job => ({ wa, wb, wpmA, wpmB }));
  const res = await runCells(jobs);
  const vs = res.map((r) => cellVerdict(r.cell));
  console.log(`TypeWizard balance surface [bot profile ${RUN_PROFILE}] — ${BATCHES} × ${GAMES} duels per cell, ${jobs.length} cells (${WPMS.join('/')} against ${WPMS.join('/')}); the report draws them as 3D charts`);
  console.log(`colours: ${countsText(colourCounts(vs))}`);
  return poolSize(jobs.length);
}

async function runCross(): Promise<number> {
  const vs: CellVerdict[] = [];
  const jobs = crossCells().map(([wa, wpmA, wb, wpmB]): Job => ({ wa, wb, wpmA, wpmB }));
  const res = await runCells(jobs);
  const rows = jobs.map(({ wa, wpmA: a, wb, wpmB: b }, j) => {
    const { cell } = res[j]!;
    const v = cellVerdict(cell);
    vs.push(v);
    return [`${wa} ${a} vs ${wb} ${b}`, `${a < b ? 'A slow' : 'A fast'} (${Math.abs(a - b)})`, mark(v), `${(cell.playMs / cell.games / 1000).toFixed(1)} s`, `${cell.draws}`];
  });
  console.log(
    `TypeWizard balance cross [bot profile ${PROFILE}] — ${BATCHES} × ${GAMES} duels per cell, bases ${CROSS_BASES.join('/')} × gaps ${CROSS_GAPS.join('/')}, both directions ` +
      `(A win % of decided games, Wilson 95 % band; G/Y/R = colour of the point estimate, ${STANDARD_TEXT})`,
  );
  printTable(['matchup (A vs B)', 'direction', 'A win % [95%] mark', 'avg length', 'draws'], rows);
  console.log(`colours: ${countsText(colourCounts(vs))}`);
  for (const [wa, wb] of PAIRS) console.log(`  ${`${wa}/${wb}`.padEnd(11)} ${countsText(colourCounts(vs.filter((v) => v.weaponA === wa && v.weaponB === wb)))}`);
  return poolSize(jobs.length);
}

if (!isMainThread) {
  // Worker (v2.19.4): run the cells the main thread sends; never print a table or touch sim.sqlite.
  parentPort!.on('message', ({ i, job }: { i: number; job: Job }) => {
    let msg: FromWorker;
    try {
      msg = { i, ok: true, res: runCell(job) };
    } catch (e) {
      msg = { i, ok: false, error: e instanceof Error ? (e.stack ?? e.message) : String(e) };
    }
    parentPort!.postMessage(msg);
  });
} else {
  const t0 = Date.now();
  try {
    if (!GRID && !CROSS && !SURFACE) throw new Error('set GRID=1, CROSS=1 or SURFACE=1 (npm run balance:grid / balance:cross / balance:surface)');
    closeRun(t0, await (GRID ? runGrid() : SURFACE ? runSurface() : runCross()));
  } catch (e) {
    console.error(`balance failed — nothing written to sim.sqlite\n${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
