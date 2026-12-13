/**
 * The balance report (spec v2.12.1 §5): `npm run report` reads the live match
 * database (read only) with the simulation database attached as `sim`, builds one
 * `ReportData` JSON in Node and writes a single self-contained HTML file
 * (data/report/index.html) — Chart.js UMD and the data inlined, no external
 * requests. The page's script only draws. `--serve` (serve.ts) regenerates it on
 * every request of `/`, binds 127.0.0.1 unless `--host`, and (v2.12.2) embeds a
 * polling script that reloads the page when `/version` changes.
 *
 * Flags: --db <live.sqlite> --sim-db <sim.sqlite> --out <index.html> --run <grid run id> --serve
 *        --allow-run / --no-run (the run buttons: default on only when bound to localhost)
 *        --host <addr> (REPORT_HOST, default 127.0.0.1) --poll <ms> (REPORT_POLL_MS, default 15000, 0 = off)
 * REPORT_AUTH=user:password (v2.23.2) puts HTTP Basic Auth on every path of --serve; unset = no login.
 */
// docs/SPEC-star-staff.md: first, so WEAPON_IDS holds the trial weapons before anything reads it.
import './trialWeapons.js';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { ARENA_IDS, DIVISION_WIDTH, LIVE_PROFILE, PLAYER_MAX_HP, WEAPON_IDS, botRating, divisionOf, roman, wpmForRating, type PlayerRecord, type WeaponId } from '@typewizard/shared';
import {
  accountRanks,
  attachSim,
  clientStats,
  whoOf,
  duelMedianWpm,
  ENGAGED_MIN,
  engaged,
  expectedVsActual,
  hasTable,
  humanDamage,
  humanDuels,
  phoneMatch,
  readLiveMatches,
  wordListCounts,
  wpmHistogram,
  type ClientStats,
  type LiveMatch,
  type LivePlayer,
  type WordListCount,
  type ExpectedRow,
  type HistBin,
} from './live.js';
import { dungeonData, dungeonVersion, type DungeonData } from './dungeon.js';
import { GAME_VERSION_NOTES } from './gameVersions.js';
import { appVersion, likenessFile, liveDbFile, reportFile, simDbFile } from './paths.js';
import { setups } from './setups.js';
import { cellsOf, getRun, listRuns, readResults, type SimCell, type SimRun } from './simdb.js';
import { wilson, type Interval } from './stats.js';
import { BEHAVIOUR_COLUMNS, behaviourOf, groupRows, mixedWinRates, withWeaponGroups, type Behaviour, type Row, type WinCount } from './tables.js';
import {
  GREEN_BAND,
  PAIRS,
  STANDARD_TEXT,
  WEIGHTS,
  YELLOW_BAND,
  WEIGHTS_SOURCE,
  WPM_LADDER,
  LEGACY_LADDERS,
  behaviourTargets,
  cellVerdict,
  pairKey,
  verdict,
  verdictLines,
  type CellVerdict,
  type Verdict,
} from './targets.js';

// ---------------------------------------------------------------- ReportData

export interface RunInfo {
  id: string;
  kind: string;
  version: string;
  commitHash: string;
  dirty: boolean;
  profile: string;
  /** v2.33.5: the set-up the run belongs to (setups.ts). */
  setup: string;
  note: string | null;
  /** v2.33.6: the GAME_PATCH it tried (JSON); null = the game as it is. */
  gamePatch: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  gamesPerBatch: number;
  batches: number;
  cells: number;
  games: number;
}

export interface PairSeries {
  key: string;
  weaponA: WeaponId;
  weaponB: WeaponId;
  cells: CellVerdict[];
}

/** A human duel drawn on a pair chart, from side A's point of view. */
export interface HumanPoint {
  matchId: string;
  at: string;
  /** v2.21.2 §3.2: the chart x — the player's median wpm over ≥ 3 duels (`median`), else `matchWpm`. */
  x: number;
  median: boolean;
  /** The human's wpm in this match. */
  matchWpm: number;
  /** 100 = side A won, 0 = side B won, 50 = draw. */
  y: number;
  humanWeapon: WeaponId;
  humanSide: 'a' | 'b';
  humanResult: string;
  opponent: string;
}

export interface HumanPair {
  key: string;
  weaponA: WeaponId;
  weaponB: WeaponId;
  points: HumanPoint[];
  /** Pooled A win rate of the decided human duels (drawn when ≥ 5 duels). */
  aggregate: (Interval & { wpm: number; wins: number; decided: number; games: number }) | null;
}

export interface MatchRow {
  id: string;
  at: string;
  version: string;
  mode: string;
  source: string;
  durationMs: number;
  endReason: string;
  /** `cid`: a human's client hash (the 玩家 tab picks its player's side by it). */
  players: { nick: string; cid?: string; human: boolean; bot: string | null; weapon: WeaponId; result: string; wpm: number | null; ratingBefore?: number | null; ratingAfter?: number | null; ratingWpm?: number; botProfile?: string | null; botWpm?: number | null; botRating?: number | null }[];
  hpTimeline: Array<[number, ...(number | null)[]]>;
  /** v2.33.7: a private room's match (the 真人對決 list lists those too). */
  priv?: boolean;
  /** A ranked duel; the series it is a game of and which game (the lists group a series' games together). */
  ranked?: boolean;
  seriesId?: string | null;
  gameNo?: number | null;
}

/** The data version the page was built from (spec v2.12.2 §1): newest match end and newest finished sim run. */
export interface ReportVersion {
  live: string | null;
  sim: string | null;
  /** docs/SPEC-pve-launch.md §5: the newest dungeon run's end (absent without one); in the token only when there is one. */
  dungeon?: string | null;
  token: string;
}

/** Only the two MAX queries — cheap enough for `/version` on every poll. */
export function reportVersion(db: DatabaseSync, sim: boolean): ReportVersion {
  const max = (sql: string): string | null => {
    const r = db.prepare(sql).get() as { v: string | null } | undefined;
    return r?.v ?? null;
  };
  const live = hasTable(db, 'matches') ? max('SELECT MAX(ended_at) AS v FROM main.matches') : null;
  const simAt = sim && hasTable(db, 'sim_runs', 'sim') ? max('SELECT MAX(finished_at) AS v FROM sim.sim_runs WHERE finished_at IS NOT NULL') : null;
  const dg = dungeonVersion(db);
  return { live, sim: simAt, ...(dg ? { dungeon: dg } : {}), token: `${live ?? '-'}|${simAt ?? '-'}${dg ? `|${dg}` : ''}` };
}

export interface ReportData {
  generatedAt: string;
  /** v2.33.5: the set-up the 機器人 tab shows, and every set-up the picker offers (built in, setups.json, or seen in a run). */
  /** v2.33.4: the live bot's profile (正式版; the 遊戲版本 tab's bot). */
  liveProfile: string;
  setup: string;
  setups: { id: string; label: string; desc: string; runnable: boolean; twoProfiles: boolean; grid: number; surface: number; likeness: number }[];
  /** The 機器人 tab's data per set-up (the picker swaps these in): newest grid run, its tables and damage, newest surface. */
  bySetup: Record<string, { main: RunInfo | null; verdict: Verdict | null; balance: PairSeries[]; surfaces: NonNullable<ReportData['surface']>[]; damageSim: ReportData['damage']['sim'] }>;
  /** v2.33.5: the `npm run likeness` results (data/likeness.json), newest first; [] when there are none. */
  likeness: unknown[];
  /** v2.31: the weapons the page iterates (shared WEAPON_IDS). */
  weaponIds: WeaponId[];
  /** v2.12.2: embedded as `data-token`; the serve-mode poller compares it with `/version`. */
  version: ReportVersion;
  appVersion: string;
  live: { path: string; exists: boolean; matches: number; humanMatches: number; versions: string[] };
  sim: { path: string; exists: boolean; runs: number; unfinished: number };
  /** The main grid run (--run or the newest finished grid run). */
  main: RunInfo | null;
  cross: RunInfo | null;
  verdict: Verdict | null;
  targets: {
    ladder: number[];
    /** v2.14 colouring (spec v2.14 §5): point estimate inside `green` → green, inside `yellow` → yellow, else red. */
    green: readonly [number, number];
    yellow: readonly [number, number];
    standard: string;
    weights: { wpm: number; weight: number }[];
    weightsSource: string;
    maxHp: number;
  };
  /** Section 2: the main run's equal-speed cells per pair. */
  balance: PairSeries[];
  /** Section 3: every finished grid run, newest first, with its equal-speed cells. */
  runs: { info: RunInfo; pairs: PairSeries[] }[];
  /** v2.33.6, the 遊戲版本 tab: every finished grid run of a report profile (any version, GAME_PATCH runs too), newest first. */
  game: { info: RunInfo; pairs: PairSeries[]; verdict: Verdict; damageSim: ReportData['damage']['sim'] }[];
  /** What changed in each kept game version (gameVersions.ts), shown under its run. */
  gameNotes: Readonly<Record<string, string>>;
  /** Section 4: the cross run's cells per pair (plus the main run's diagonal). */
  /**
   * v2.26.3: the 3D charts. `weapons[w][o][i][j]` = weapon w's win % at `wpms[i]` against weapon o at `wpms[j]` (null = no data):
   * from a `surface` run, each pair seen from both sides (a cell (A, a) vs (B, b) is also (B, b) vs (A, a) at 100 − p).
   */
  surface: { run: RunInfo; wpms: number[]; weapons: Record<WeaponId, Record<WeaponId, (number | null)[][]>> } | null;
  /** The balance overview's run picker: the 8 newest surface runs (any profile / version), newest first; `surface` is the first. */
  surfaces: NonNullable<ReportData['surface']>[];
  /** Tab 1: every public duel of two humans (no names): A's score (1 win, 0.5 draw, 0 loss), both weapons and measured WPMs. */
  hvh: { wa: WeaponId; wb: WeaponId; wpmA: number; wpmB: number; score: number; at: string; priv: boolean; durMs: number }[];
  /**
   * The 玩家 tab: every real player (by client hash), newest first, and each one's latest PLAYER_RECENT matches of any kind
   * (public and private, against people or bots, any word list, abnormal ones included); the match rows are shared by id.
   */
  players: {
    list: { cid: string; nick: string; games: number; hvh: number; hvb: number; priv: number; wins: number; lastAt: string; rating: number | null }[];
    matches: Record<string, MatchRow>;
    recent: Record<string, string[]>;
    /** Every rated match of each player, oldest first: [ended at, rating before, rating after, result]. */
    ratings: Record<string, [string, number, number, string][]>;
    /** wpmForRating at ratings 0, 10, 20, … (the page script cannot import shared): the chart's ≈ WPM axis. */
    wpmAt10: number[];
  };
  /** v2.33.7: the latest 50 duels of two humans (public and private rooms, `priv` marked), newest first. */
  hvhMatches: MatchRow[];
  /** v2.33.7: public duels left out of the 真人 / 人機 charts because a human's wpmRaw / wpm was under `min` (mostly sat still). */
  excludedIdle: { hvh: number; hvb: number; custom: number; all: number; min: number };
  /** Tab 2: every public duel of one human and one bot (the human's view): the human's weapon / WPM, the bot's, the human's score. */
  hvb: { wh: WeaponId; wbot: WeaponId; wpmH: number; wpmBot: number; score: number; at: string; priv: boolean }[];
  crossPairs: { key: string; weaponA: WeaponId; weaponB: WeaponId; cells: (CellVerdict & { diagonal: boolean })[] }[];
  /**
   * v2.29: the public matches per word list (most first) and the list the 真人 tab opens on
   * (`std` when it has human matches, else the one with the most; null without matches).
   */
  wordLists: WordListCount[];
  defaultWordList: string | null;
  /** v2.29: sections 5, 7, 8 and the human damage of section 6, one bundle per word list (the page switches between them). */
  humansByList: Record<string, HumanBundle>;
  /** Section 6: damage shares; `keys` are every dmg* key seen (new sources appear automatically; the human side is in humansByList). */
  damage: {
    keys: string[];
    sim: { weapon: WeaponId; tiers: { wpm: number; dmg: Record<string, number> }[] }[];
    /** v2.33.5: real public duels since v2.31 (every weapon exists): the humans of human-vs-human duels, and both sides of human-vs-bot ones. */
    hvh: { weapon: WeaponId; dmg: Record<string, number> }[];
    hvbHuman: { weapon: WeaponId; dmg: Record<string, number> }[];
    hvbBot: { weapon: WeaponId; dmg: Record<string, number> }[];
  };
  /** docs/SPEC-pve-launch.md §5, the 副本 tab: dungeon runs, progress and grimoires (dungeon.ts); counts only, no names. */
  dungeon: DungeonData;
  chartJs: { version: string; license: string };
  plotly: { version: string; license: string };
}

/** v2.29: everything the 真人 tab (and the human damage chart) draws for one word list. */
export interface HumanBundle {
  matchCount: number;
  humanMatches: number;
  versions: string[];
  /** Section 5. */
  humans: {
    pairs: HumanPair[];
    mixed: { matches: number; human: Record<WeaponId, WinCount>; bot: Record<WeaponId, WinCount> };
    behaviour: { columns: { key: string; head: string; digits: number }[]; rows: { group: string; values: Behaviour }[]; targets: Record<string, [number, number | null]> };
    /** v2.34.3: the 像不像真人 scorecard: each bot (`bot:x`) and the humans of its matches (`human@bot:x`), per weapon too; public only / with private rooms. */
    scorecard: { public: { group: string; values: Behaviour }[]; all: { group: string; values: Behaviour }[]; privateMatches: number };
    expected: ExpectedRow[];
  };
  /** Section 6, human side. */
  damage: { weapon: WeaponId; dmg: Record<string, number> }[];
  /** Section 7. */
  wpm: { histogram: HistBin[]; players: (ClientStats & { ratingWpm: number | null; rank: string | null })[] };
  /** Section 8: the latest 50 human-vs-bot duels, newest first. */
  matches: MatchRow[];
}

export interface BuildOptions {
  /** Main schema = the live database (may have no tables); `sim` attached when `sim` is true. */
  db: DatabaseSync;
  sim: boolean;
  livePath?: string;
  simPath?: string;
  runId?: string;
  /** v2.33.5: the set-up the 機器人 tab shows (`?setup=` in serve mode); default human2 when it has a grid run, else the newest grid run's (or --run's). */
  setup?: string;
  now?: Date;
  chartJs?: { version: string; license: string };
  /** v2.35.0 (`--anon`): every real player as 玩家 1, 2, … (by matches played) instead of their nick and client hash, for a shared copy. */
  anon?: boolean;
}

/**
 * v2.35.0: replaces each real player's nick and client hash with 玩家 N (the same browser is the same N in every match; 1 = the most
 * matches), in place. Bots keep theirs.
 */
function anonymize(matches: readonly LiveMatch[]): void {
  const keyOf = (m: LiveMatch, p: PlayerRecord) => whoOf(p) ?? `m${m.id}:${p.pid}`;
  const count = new Map<string, number>();
  for (const m of matches) for (const p of m.players) if (p.human) count.set(keyOf(m, p), (count.get(keyOf(m, p)) ?? 0) + 1);
  const code = new Map([...count.entries()].sort((a, b) => b[1] - a[1]).map(([k], i) => [k, `玩家 ${i + 1}`]));
  for (const m of matches)
    for (const p of m.players) {
      if (!p.human) continue;
      const c = code.get(keyOf(m, p))!;
      p.nick = c;
      p.clientId = c;
      (p as LivePlayer).who = c;
    }
}

const isDmgKey = (k: string) => k.startsWith('dmg');

function runInfo(run: SimRun, cells: readonly SimCell[]): RunInfo {
  const dur = run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null;
  return {
    id: run.id,
    kind: run.kind,
    version: run.version,
    commitHash: run.commitHash,
    dirty: run.dirty,
    profile: run.profile,
    setup: run.setup,
    note: run.note,
    gamePatch: run.gamePatch,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: dur,
    gamesPerBatch: run.gamesPerBatch,
    batches: run.batches,
    cells: cells.length,
    games: cells.reduce((s, c) => s + c.games, 0),
  };
}

function pairSeries(cells: readonly SimCell[]): PairSeries[] {
  const v = verdict(cells);
  return v.pairs.map((p) => ({ key: pairKey(p.weaponA, p.weaponB), weaponA: p.weaponA, weaponB: p.weaponB, cells: p.cells }));
}

/** Gather everything the page draws (pure apart from reading the connection). */
/** v2.33.5: the likeness results file (an array of runs, oldest first), newest first (at most 30). */
function readLikeness(): unknown[] {
  try {
    const all = JSON.parse(readFileSync(likenessFile(), 'utf8'));
    return Array.isArray(all) ? all.slice(-30).reverse() : [];
  } catch {
    return [];
  }
}

/**
 * The 3D charts' numbers from a surface run (see ReportData.surface). v2.33.4: a run of two profiles ("human vs human2", side A
 * the first) has every ordered cell and is read from A's side only (its cells are not interchangeable, so no mirror).
 */
function surfaceData(run: SimRun, cells: SimCell[]): NonNullable<ReportData['surface']> | null {
  const mixed = run.profile.includes(' vs ');
  if (!cells.length) return null;
  const wpms = [...new Set(cells.flatMap((c) => [c.wpmA, c.wpmB]))].sort((a, b) => a - b);
  const at = new Map(wpms.map((w, i) => [w, i]));
  const grid = (): (number | null)[][] => wpms.map(() => wpms.map(() => null));
  const W = Object.fromEntries(WEAPON_IDS.map((w) => [w, Object.fromEntries(WEAPON_IDS.map((o) => [o, grid()]))])) as NonNullable<ReportData['surface']>['weapons'];
  for (const c of cells) {
    const p = cellVerdict(c).p;
    if (!Number.isFinite(p)) continue;
    const i = at.get(c.wpmA)!;
    const j = at.get(c.wpmB)!;
    W[c.weaponA][c.weaponB][i]![j] = p;
    if (!mixed && !(c.weaponA === c.weaponB && i === j)) W[c.weaponB][c.weaponA][j]![i] = 100 - p;
  }
  return { run: runInfo(run, cells), wpms, weapons: W };
}

/** A match's WPM only means something with enough typing behind it (a 5-keystroke loss has a made-up WPM). */
const MIN_KEYSTROKES = 30;
/** v2.33.7: the key of humansByList for every word list together. */
const ALL_LISTS = '*';
/**
 * v2.33.7: duels dropped from the 真人 / 人機 tabs because a human mostly sat still (live.ts `engaged`); counted per build.
 * v2.35.0: every abnormal match (`abnormal` below) is dropped where the live matches are read, so no block of the report sees one;
 * hvh / hvb count the dropped duels of each kind (public and private), custom the custom word lists among them, all every match.
 */
const excludedIdle = { hvh: 0, hvb: 0, custom: 0, all: 0 };
/**
 * v2.35.0: a match the report leaves out everywhere: a custom word list (private rooms only; its words skew the typing), or a human
 * who was not really playing: under MIN_KEYSTROKES keys, no WPM, or wpmRaw under ENGAGED_MIN of the WPM (live.ts `engaged`).
 * docs/SPEC-mobile-playable.md §1.8: or a player in phone mode (live.ts `phoneMatch`; counted in `all` only).
 */
const abnormal = (m: LiveMatch) =>
  m.wordList === 'custom' || phoneMatch(m) || m.players.some((p) => p.human && (p.keystrokes < MIN_KEYSTROKES || p.wpm == null || !engaged(p)));
function normalOnly(matches: readonly LiveMatch[]): LiveMatch[] {
  const out: LiveMatch[] = [];
  for (const m of matches) {
    if (!abnormal(m)) {
      out.push(m);
      continue;
    }
    excludedIdle.all++;
    // a phone match is not an idle one: only `all` counts it
    if (phoneMatch(m)) continue;
    if (m.wordList === 'custom') excludedIdle.custom++;
    if (isHvh(m)) excludedIdle.hvh++;
    else if (isHvb(m)) excludedIdle.hvb++;
  }
  return out;
}

/** Tab 1: public duels with two human players and a measured WPM each; the first player is A. */
function hvhRows(matches: readonly LiveMatch[], priv: boolean): ReportData['hvh'] {
  const out: ReportData['hvh'] = [];
  for (const m of matches) {
    if (m.mode !== 'duel' || m.players.length !== 2) continue;
    const [a, b] = m.players as [PlayerRecord, PlayerRecord];
    if (!a.human || !b.human || a.wpm == null || b.wpm == null || a.keystrokes < MIN_KEYSTROKES || b.keystrokes < MIN_KEYSTROKES) continue;
    const score = a.leftEarly ? 0 : b.leftEarly ? 1 : a.result === 'win' ? 1 : a.result === 'draw' ? 0.5 : 0;
    out.push({ wa: a.weapon, wb: b.weapon, wpmA: a.wpm, wpmB: b.wpm, score, at: m.at, priv, durMs: m.durationMs });
  }
  return out;
}

/** Tab 2: public duels of one human against one bot, from the human's side. */
function hvbRows(matches: readonly LiveMatch[], priv: boolean): ReportData['hvb'] {
  const out: ReportData['hvb'] = [];
  for (const m of matches) {
    if (m.mode !== 'duel' || m.players.length !== 2) continue;
    const h = m.players.find((q) => q.human);
    const b = m.players.find((q) => !q.human);
    if (!h || !b || h.wpm == null || b.wpm == null || h.keystrokes < MIN_KEYSTROKES || b.keystrokes < MIN_KEYSTROKES) continue;
    const score = h.leftEarly ? 0 : h.result === 'win' ? 1 : h.result === 'draw' ? 0.5 : 0;
    out.push({ wh: h.weapon, wbot: b.weapon, wpmH: h.wpm, wpmBot: b.wpm, score, at: m.at, priv });
  }
  return out;
}

/** A row of a match list (the 人機對戰 and 真人對戰 tabs). */
function matchRow(m: LiveMatch, priv = false): MatchRow {
  return {
    ...(priv ? { priv: true } : {}),
  id: m.id,
  at: m.at,
  version: m.version,
  mode: m.mode,
  source: m.source,
  durationMs: m.durationMs,
  endReason: m.endReason,
  players: m.players.map((p) => ({
    nick: p.nick,
    ...(p.human && whoOf(p) ? { cid: whoOf(p)! } : {}),
    human: p.human,
    bot: p.human ? null : `${p.botProfile ?? '?'} ${p.botWpm ?? '?'}`,
    // v2.36.4: the bot's profile, set WPM and that WPM's rating for the match list's 「(rating ≈ WPM)」 (shared/botCurve.ts)
    ...(p.human ? {} : { botProfile: p.botProfile ?? null, botWpm: p.botWpm ?? null, botRating: p.botWpm != null ? botRating(p.botWpm) : null }),
    weapon: p.weapon,
    result: p.result,
    wpm: p.wpm,
    // …and the WPM a human's rating after the match stands for
    ...(p.ratingAfter != null ? { ratingBefore: p.ratingBefore ?? null, ratingAfter: p.ratingAfter, ratingWpm: Math.max(0, wpmForRating(p.ratingAfter)) } : {}),
  })),
  hpTimeline: m.hpTimeline,
  ...(m.ranked ? { ranked: true } : {}),
  ...(m.seriesId ? { seriesId: m.seriesId, gameNo: m.gameNo ?? null } : {}),
  };
}

/** v2.33.7: duels of one human and one bot / of two humans (the match lists list only these). */
const isHvb = (m: LiveMatch) => m.mode === 'duel' && m.players.length === 2 && m.players.filter((p) => p.human).length === 1;
const isHvh = (m: LiveMatch) => m.mode === 'duel' && m.players.length === 2 && m.players.every((p) => p.human);

/**
 * v2.34.3: the 像不像真人 scorecard's rows: every bot profile of these matches, and the humans of the matches with a bot
 * (`human@bot`: human-only matches left out; one human column for every bot), each with its per-weapon rows.
 */
function scoreRows(matches: readonly LiveMatch[]): { group: string; values: Behaviour }[] {
  const withBot = matches.filter((m) => m.players.some((p) => !p.human));
  const groups = groupRows(withBot);
  const out = new Map<string, Row[]>([['human@bot', groups.get('human') ?? []]]);
  for (const g of [...groups.keys()].filter((k) => k.startsWith('bot:'))) out.set(g, groups.get(g)!);
  const plain = [...withWeaponGroups(out)].filter(([, rs]) => rs.length).map(([group, rows]) => ({ group, values: behaviourOf(rows) }));
  // v2.35.0 (只比相同 WPM 的場): per bot, the humans and the bot at the same speeds: `same@bot:x` / `same:bot:x` (and per weapon)
  const humans = out.get('human@bot')!;
  const same: { group: string; values: Behaviour }[] = [];
  for (const g of [...out.keys()].filter((k) => k.startsWith('bot:'))) {
    for (const w of [null, ...WEAPON_IDS]) {
      const pick = (rs: Row[]) => (w ? rs.filter((r) => r.p.weapon === w) : rs);
      const m = sameSpeed(pick(humans), pick(out.get(g)!));
      if (!m) continue;
      same.push({ group: `same@${g}${w ? ` ${w}` : ''}`, values: m.h }, { group: `same:${g}${w ? ` ${w}` : ''}`, values: m.b });
    }
  }
  return [...plain, ...same];
}

/** v2.35.0: the width of a 只比相同 WPM 的場 bin, and the fewest humans a bin needs to count. */
const SAME_BIN = 5;
const SAME_MIN_HUMANS = 3;
/**
 * v2.35.0: humans and a bot compared at the same speeds: both sides' rows in bins of SAME_BIN WPM (the measured WPM), the bins where
 * both have rows (SAME_MIN_HUMANS humans or more); each metric is its value per bin, averaged over the bins weighted by the bot's rows
 * in them (the humans as fast as the bot was). `rows` is the rows the bins hold. Null when no bin has both.
 */
function sameSpeed(h: Row[], b: Row[]): { h: Behaviour; b: Behaviour } | null {
  const binOf = (r: Row) => (r.p.wpm == null ? null : Math.floor(r.p.wpm / SAME_BIN));
  const bins = new Map<number, { h: Row[]; b: Row[] }>();
  for (const [rs, side] of [[h, 'h'], [b, 'b']] as const)
    for (const r of rs) {
      const k = binOf(r);
      if (k == null) continue;
      if (!bins.has(k)) bins.set(k, { h: [], b: [] });
      bins.get(k)![side].push(r);
    }
  const used = [...bins.values()].filter((x) => x.h.length >= SAME_MIN_HUMANS && x.b.length > 0);
  if (!used.length) return null;
  const per = used.map((x) => ({ wt: x.b.length, h: behaviourOf(x.h), b: behaviourOf(x.b) }));
  const mix = (side: 'h' | 'b'): Behaviour => {
    const out: Record<string, number> = { rows: used.reduce((t, x) => t + x[side].length, 0) };
    for (const k of Object.keys(per[0]![side]) as (keyof Behaviour)[]) {
      if (k === 'rows') continue;
      // a bin counts for a metric only when both sides have it there (so the two sides average over the same bins)
      const ok = per.filter((q) => isFinite(q.h[k]) && isFinite(q.b[k]));
      const wsum = ok.reduce((t, q) => t + q.wt, 0);
      out[k] = wsum ? ok.reduce((t, q) => t + q.wt * q[side][k], 0) / wsum : NaN;
    }
    return out as unknown as Behaviour;
  };
  return { h: mix('h'), b: mix('b') };
}

/** docs/SPEC-rank-divisions.md: the ranks' names as the game shows them (packages/client/src/i18n/zh-TW.ts `arena.name`). */
const RANK_NAMES: Record<string, string> = { apprentice: '學徒', novice: '見習法師', mage: '法師', runecaster: '資深法師', elementalist: '高階法師', arcanist: '導師', archmage: '大法師', legend: '傳說巫師' };
/**
 * 資深法師 II 65 / 100: the rank, its division (counting down to I, docs/SPEC-rank-division-countdown.md) and the points
 * inside it; the top rank has no divisions: 傳說巫師 340 (its points from its gate).
 */
const rankText = (trophies: number) => {
  const d = divisionOf(trophies);
  const name = RANK_NAMES[ARENA_IDS[d.arena - 1]!] ?? d.arena;
  return d.division === null ? `${name} ${d.points}` : `${name} ${roman(d.division)} ${d.points} / ${DIVISION_WIDTH}`;
};

/** v2.29: the 真人 tab's numbers for one word list's matches (privateHvb: that list's private-room matches with a bot, for the scorecard). */
function humanBundle(
  matches: readonly LiveMatch[],
  medians: ReadonlyMap<string, number>,
  targetsJson: Record<string, [number, number | null]>,
  expected: ExpectedRow[],
  privateHvb: readonly LiveMatch[] = [],
  ranks: ReadonlyMap<string, { trophies: number; arena: number }> = new Map(),
): HumanBundle {
  // v2.33.7: only humans who were actually playing (live.ts `engaged`)
  const duels = humanDuels(matches).filter((d) => engaged(d.human));
  const pairs: HumanPair[] = PAIRS.map(([a, b]) => {
    const points: HumanPoint[] = [];
    for (const d of duels) {
      const hw = d.human.weapon;
      const ow = d.opponent.weapon;
      let side: 'a' | 'b';
      if (hw === a && ow === b) side = 'a';
      else if (hw === b && ow === a) side = 'b';
      else continue;
      if (d.human.wpm === null) continue;
      const aRes = side === 'a' ? d.human.result : d.opponent.result;
      const who = whoOf(d.human);
      const med = who === null ? undefined : medians.get(who);
      points.push({
        matchId: d.matchId,
        at: d.at,
        x: med ?? d.human.wpm,
        median: med !== undefined,
        matchWpm: d.human.wpm,
        y: aRes === 'win' ? 100 : aRes === 'loss' ? 0 : 50,
        humanWeapon: hw,
        humanSide: side,
        humanResult: d.human.result,
        opponent: d.opponent.human ? `human ${d.opponent.nick}` : `bot:${d.opponent.botProfile ?? '?'} ${d.opponent.botWpm ?? '?'} WPM`,
      });
    }
    const wins = points.filter((p) => p.y === 100).length;
    const decided = points.filter((p) => p.y !== 50).length;
    const wpms = points.map((p) => p.x).sort((x, y) => x - y);
    const aggregate =
      points.length >= 5 && decided > 0
        ? { ...wilson(wins, decided), wpm: wpms[Math.floor(wpms.length / 2)]!, wins, decided, games: points.length }
        : null;
    return { key: pairKey(a, b), weaponA: a, weaponB: b, points, aggregate };
  });

  const groups = groupRows(matches);
  // v2.20: each group followed by its per-weapon rows.
  // v2.34.3: every bot of these matches (the live one changed from human to human2x; the scorecard picks one), most players first
  const botGroups = [...groups.keys()].filter((g) => g.startsWith('bot:')).sort((a, b) => groups.get(b)!.length - groups.get(a)!.length);
  const behaviourGroups = withWeaponGroups(new Map(['human', ...botGroups].filter((g) => groups.has(g)).map((g) => [g, groups.get(g)!])));
  const behaviourRows = [...behaviourGroups].map(([g, rows]) => ({ group: g, values: behaviourOf(rows) }));
  const hd = humanDamage(matches);
  // v2.33.7: human-vs-bot duels only
  // v2.37.1: private rooms too (marked 私人), as the 真人對戰 list
  const latest = [...matches.filter(isHvb).map((m) => ({ m, priv: false })), ...privateHvb.filter(isHvb).map((m) => ({ m, priv: true }))]
    .sort((x, y) => y.m.at.localeCompare(x.m.at))
    .slice(0, 50);
  return {
    matchCount: matches.length,
    humanMatches: matches.filter((m) => m.humans > 0).length,
    versions: [...new Set(matches.map((m) => m.version))].sort(),
    humans: {
      pairs,
      mixed: mixedWinRates(matches),
      behaviour: { columns: BEHAVIOUR_COLUMNS.map((c) => ({ ...c })), rows: behaviourRows, targets: targetsJson },
      scorecard: { public: scoreRows(matches), all: scoreRows([...matches, ...privateHvb]), privateMatches: privateHvb.length },
      expected,
    },
    damage: WEAPON_IDS.map((w) => ({ weapon: w, dmg: hd[w] })),
    // v2.38.2: each player's rating now and the WPM it stands for
    // docs/SPEC-trophies.md: and its rank now (name and rank points; the account's, placed in the current season)
    wpm: {
      histogram: wpmHistogram(matches, 5),
      players: clientStats(matches, ranks).map((c) => ({
        ...c,
        ratingWpm: c.rating !== null ? Math.max(0, wpmForRating(c.rating)) : null,
        rank: c.trophies !== null ? rankText(c.trophies) : null,
      })),
    },
    matches: latest.map(({ m, priv }) => matchRow(m, priv)),
  };
}

/** The 玩家 tab: how many of a player's latest matches it lists. */
const PLAYER_RECENT = 50;

function playersData(pub: readonly LiveMatch[], priv: readonly LiveMatch[]): ReportData['players'] {
  const by = new Map<string, { m: LiveMatch; priv: boolean; p: LiveMatch['players'][number] }[]>();
  for (const [ms, pv] of [[pub, false], [priv, true]] as const)
    for (const m of ms)
      for (const p of m.players) {
        const who = p.human ? whoOf(p) : null;
        if (!who) continue;
        const rows = by.get(who) ?? by.set(who, []).get(who)!;
        // the same browser twice in one match (two tabs) counts once
        if (rows.at(-1)?.m !== m) rows.push({ m, priv: pv, p });
      }
  const matches: Record<string, MatchRow> = {};
  const recent: Record<string, string[]> = {};
  const ratings: ReportData['players']['ratings'] = {};
  const list: ReportData['players']['list'] = [];
  for (const [cid, rows] of by) {
    rows.sort((x, y) => y.m.at.localeCompare(x.m.at));
    const rated = rows.find((r) => r.p.ratingAfter != null);
    list.push({
      cid,
      nick: rows[0]!.p.nick,
      games: rows.length,
      hvh: rows.filter((r) => r.m.players.filter((q) => q.human).length > 1).length,
      hvb: rows.filter((r) => r.m.players.some((q) => !q.human)).length,
      priv: rows.filter((r) => r.priv).length,
      wins: rows.filter((r) => r.p.result === 'win').length,
      lastAt: rows[0]!.m.at,
      rating: rated ? rated.p.ratingAfter! : null,
    });
    const rh = rows.filter((r) => r.p.ratingAfter != null && r.p.ratingBefore != null).reverse();
    if (rh.length) ratings[cid] = rh.map((r) => [r.m.at, Math.round(r.p.ratingBefore!), Math.round(r.p.ratingAfter!), r.p.result]);
    recent[cid] = rows.slice(0, PLAYER_RECENT).map((r) => {
      matches[r.m.id] ??= matchRow(r.m, r.priv);
      return r.m.id;
    });
  }
  list.sort((x, y) => y.lastAt.localeCompare(x.lastAt));
  const top = Math.max(1000, ...Object.values(ratings).flatMap((h) => h.flatMap((r) => [r[1], r[2]]))) + 100;
  const wpmAt10 = Array.from({ length: Math.ceil(top / 10) + 1 }, (_, i) => Math.round(10 * Math.max(0, wpmForRating(i * 10))) / 10);
  return { list, matches, recent, ratings, wpmAt10 };
}

export function buildReportData(o: BuildOptions): ReportData {
  excludedIdle.hvh = 0;
  excludedIdle.hvb = 0;
  excludedIdle.custom = 0;
  excludedIdle.all = 0;
  const db = o.db;
  const now = o.now ?? new Date();
  const liveOk = hasTable(db, 'matches');
  const simOk = o.sim && hasTable(db, 'sim_runs', 'sim');
  const S = 'sim';

  // --- simulation side
  const allRuns = simOk ? listRuns(db, { all: true }, S) : [];
  // v2.33.6: runs that tried other weapon numbers (GAME_PATCH) are not this version's game: only the 遊戲版本 tab reads them
  // "newest" = the newest game version first, then the newest run (a later rerun of an older version must not become the main run)
  const vk = (v: string) => v.split('.').map((x) => parseInt(x, 10)).reduce((a, x) => a * 1000 + (x || 0), 0);
  const finishedAll = allRuns.filter((r) => r.finishedAt).sort((a, b) => vk(b.version) - vk(a.version) || b.startedAt.localeCompare(a.startedAt));
  const finished = finishedAll.filter((r) => !r.gamePatch);
  let mainRun: SimRun | null = null;
  if (simOk && o.runId) {
    mainRun = getRun(db, o.runId, S);
    if (!mainRun) throw new Error(`no sim run ${o.runId}`);
  }
  // v2.33.5: the set-up the 機器人 tab shows; its newest grid run is the main run.
  const known = setups();
  const likenessRuns = readLikeness() as any[];
  const sel =
    o.setup && known.some((s) => s.id === o.setup)
      ? o.setup
      : (mainRun?.setup ?? (finished.some((r) => r.kind === 'grid' && r.setup === LIVE_PROFILE) ? LIVE_PROFILE : (finished.find((r) => r.kind === 'grid')?.setup ?? 'human')));
  if (!mainRun) mainRun = finished.find((r) => r.kind === 'grid' && r.setup === sel) ?? null;
  const crossRun = finished.find((r) => r.kind === 'cross') ?? null;
  const surfaceRun = finished.find((r) => r.kind === 'surface') ?? null;
  const cellCache = new Map<string, SimCell[]>();
  const cellsFor = (id: string) => {
    if (!cellCache.has(id)) cellCache.set(id, cellsOf(readResults(db, id, S)));
    return cellCache.get(id)!;
  };
  const mainCells = mainRun ? cellsFor(mainRun.id) : [];
  const mainVerdict = mainRun ? verdict(mainCells) : null;
  const balance = mainRun ? pairSeries(mainCells) : [];
  const verKeyOf = (v: string) => v.split('.').map((x) => parseInt(x, 10)).reduce((a, x) => a * 1000 + (x || 0), 0);
  // The 比較 block's candidates: grid runs at the current weapon numbers (v2.32.1 on) of a report profile.
  // only runs on the standard WPM ladder, all of it or some tiers (older ladders were rerun on it; they stay in sim.sqlite)
  const onLadder = (cells: readonly SimCell[]) => cells.every((c) => (WPM_LADDER as readonly number[]).includes(c.wpmA));
  const runs = finished
    .filter((r) => r.kind === 'grid' && verKeyOf(r.version) >= verKeyOf('2.32.1') && known.some((s) => s.id === r.setup) && onLadder(cellsFor(r.id)))
    .map((r) => ({ info: runInfo(r, cellsFor(r.id)), pairs: pairSeries(cellsFor(r.id)) }));
  // The balance overview's picker: surface runs at the current weapon numbers (v2.32.1 on) on the standard WPM ladder only
  // (dense runs for the rating curve and older weapon numbers stay in sim.sqlite, out of the picker); newest 8.
  const verKey = (v: string) => v.split('.').map(Number).reduce((a, x) => a * 1000 + (x || 0), 0);
  // the standard ladder, or an older one (LEGACY_LADDERS): dense runs for the rating curve stay out
  const ladders = [WPM_LADDER, ...LEGACY_LADDERS].map((l) => l.join(','));
  const surfaces = finished
    .filter((r) => r.kind === 'surface' && r.setup === sel && verKey(r.version) >= verKey('2.32.1'))
    .flatMap((r) => {
      const d = surfaceData(r, cellsFor(r.id));
      return d && ladders.includes(d.wpms.join(',')) ? [d] : [];
    })
    .slice(0, 8);
  const surface: ReportData['surface'] = surfaceRun ? (surfaces[0] ?? null) : null;

  const crossPairs: ReportData['crossPairs'] = [];
  if (crossRun) {
    const cc = cellsFor(crossRun.id);
    for (const [a, b] of PAIRS) {
      const cells = cc.filter((c) => c.weaponA === a && c.weaponB === b).map((c) => ({ ...cellVerdict(c), diagonal: false }));
      if (!cells.length) continue;
      const speeds = new Set(cells.flatMap((c) => [c.wpmA, c.wpmB]));
      const diag = mainCells
        .filter((c) => c.weaponA === a && c.weaponB === b && c.wpmA === c.wpmB && speeds.has(c.wpmA))
        .map((c) => ({ ...cellVerdict(c), diagonal: true }));
      crossPairs.push({ key: pairKey(a, b), weaponA: a, weaponB: b, cells: [...cells, ...diag] });
    }
  }

  // damage shares of a grid run per weapon and tier
  const dmgKeys = new Set<string>();
  const damageOf = (cells: readonly SimCell[]) => WEAPON_IDS.map((w) => {
    const tiers = new Map<number, Record<string, number>>();
    for (const c of cells) {
      if (c.wpmA !== c.wpmB) continue;
      for (const [side, weapon] of [['a', c.weaponA], ['b', c.weaponB]] as const) {
        if (weapon !== w) continue;
        const m = c.metrics[side];
        const t = tiers.get(c.wpmA) ?? {};
        for (const [k, v] of Object.entries(m)) {
          if (!isDmgKey(k)) continue;
          dmgKeys.add(k);
          t[k] = (t[k] ?? 0) + v;
        }
        tiers.set(c.wpmA, t);
      }
    }
    return { weapon: w, tiers: [...tiers].sort((x, y) => x[0] - y[0]).map(([wpm, dmg]) => ({ wpm, dmg })) };
  });
  const simDamage = damageOf(mainCells);
  // v2.33.6, the 遊戲版本 tab: each run with everything its own blocks draw
  const game = finishedAll
    // only the live bot's runs: the tab shows nothing else (the other set-ups' runs were ~0.9 MB of the page for nothing)
    .filter((r) => r.kind === 'grid' && r.setup === LIVE_PROFILE && onLadder(cellsFor(r.id)))
    // newest game version first (a later rerun of an older version stays under it), then newest first
    .sort((a, b) => verKeyOf(b.version) - verKeyOf(a.version) || b.startedAt.localeCompare(a.startedAt))
    .map((r) => ({ info: runInfo(r, cellsFor(r.id)), pairs: pairSeries(cellsFor(r.id)), verdict: verdict(cellsFor(r.id)), damageSim: damageOf(cellsFor(r.id)) }));
  // v2.33.5: what the 機器人 tab draws for every set-up, so the picker switches without a reload.
  const bySetup: ReportData['bySetup'] = {};
  for (const id of known.map((x) => x.id)) {
    const g = finished.find((r) => r.kind === 'grid' && r.setup === id) ?? null;
    const gc = g ? cellsFor(g.id) : [];
    const surf = finished
      .filter((r) => r.kind === 'surface' && r.setup === id && verKey(r.version) >= verKey('2.32.1'))
      .map((r) => surfaceData(r, cellsFor(r.id)))
      .find((d) => d && ladders.includes(d.wpms.join(','))) ?? null;
    if (!g && !surf) continue;
    bySetup[id] = { main: g ? runInfo(g, gc) : null, verdict: g ? verdict(gc) : null, balance: g ? pairSeries(gc) : [], surfaces: surf ? [surf] : [], damageSim: damageOf(gc) };
  }

  // --- live side (v2.29: one bundle per word list)
  // v2.35.0: abnormal matches never get past here (normalOnly)
  // the 玩家 tab lists abnormal matches too (a player's own history), so it reads before normalOnly; one anonymize for both
  // docs/SPEC-mobile-playable.md §1.8: phone matches too (a player's history); normalOnly drops them from everything else
  const rawPublic = liveOk ? readLiveMatches(db, 'main', { withPhone: true }) : [];
  const rawPrivate = liveOk ? readLiveMatches(db, 'main', { privateOnly: true, withPhone: true }) : [];
  if (o.anon) anonymize([...rawPublic, ...rawPrivate]);
  const allMatches = normalOnly(rawPublic);
  const privateMatches = normalOnly(rawPrivate);
  const listOf = (m: LiveMatch) => m.wordList ?? 'std';
  // the scorecard's private rooms: with a human and a bot, on a built-in word list (a custom list skews the typing)
  const privateHvb = privateMatches.filter((m) => m.players.some((p) => p.human) && m.players.some((p) => !p.human));
  const wordLists = liveOk ? wordListCounts(db) : [];
  // docs/SPEC-trophies.md: each account's rank now (the 真人 WPM players' table)
  const ranks = liveOk && !o.anon ? accountRanks(db) : new Map<string, { trophies: number; arena: number }>();
  const bt = behaviourTargets(50);
  const targetsJson: Record<string, [number, number | null]> = {};
  for (const [k, v] of Object.entries(bt)) if (k !== 'wpm' && k !== 'wpmIntra' && v) targetsJson[k] = [v[0], Number.isFinite(v[1]) ? v[1] : null];
  const humansByList: Record<string, HumanBundle> = {};
  for (const wl of wordLists) {
    const matches = allMatches.filter((m) => listOf(m) === wl.wordList);
    const ids = new Set(matches.map((m) => m.id));
    const medians = duelMedianWpm(matches);
    // expectedVsActual reads every list's duels; keep this list's rows, x = medians within this list.
    const expected = mainRun && simOk ? expectedVsActual(db, mainRun.id, medians).filter((r) => ids.has(r.matchId)) : [];
    const b = humanBundle(matches, medians, targetsJson, expected, privateHvb.filter((m) => listOf(m) === wl.wordList), ranks);
    for (const h of b.damage) for (const k of Object.keys(h.dmg)) dmgKeys.add(k);
    humansByList[wl.wordList] = b;
  }
  // v2.33.7: every word list together (the default: most bot duels are on the tier lists, std alone hides them)
  if (wordLists.length > 1) {
    const medians = duelMedianWpm(allMatches);
    const expected = mainRun && simOk ? expectedVsActual(db, mainRun.id, medians) : [];
    humansByList[ALL_LISTS] = humanBundle(allMatches, medians, targetsJson, expected, privateHvb, ranks);
  }
  // v2.33.5: damage sources of real duels for the 真人對戰 / 人機對戰 tabs (v2.31 on: all five weapons, today's damage kinds).
  const recentDuels = allMatches.filter((m) => m.mode === 'duel' && m.players.length === 2 && verKey(m.version) >= verKey('2.31.0'));
  const byWeapon = (d: Record<WeaponId, Record<string, number>>) => WEAPON_IDS.map((w) => ({ weapon: w, dmg: d[w] }));
  const privateDuels = privateMatches.filter((m) => m.mode === 'duel' && m.players.length === 2 && verKey(m.version) >= verKey('2.31.0'));
  const dmgHvh = byWeapon(humanDamage([...recentDuels, ...privateDuels].filter((m) => m.players.every((p) => p.human) && m.players.every(engaged))));
  const hvbDuels = recentDuels.filter((m) => m.players.some((p) => p.human) && m.players.some((p) => !p.human));
  const dmgHvbHuman = byWeapon(humanDamage(hvbDuels));
  const dmgHvbBot = byWeapon(humanDamage(hvbDuels, (p) => !p.human));
  for (const r of [...dmgHvh, ...dmgHvbHuman, ...dmgHvbBot]) for (const k of Object.keys(r.dmg)) dmgKeys.add(k);
  const withHumans = wordLists.filter((c) => c.humanMatches > 0);
  const defaultWordList = humansByList[ALL_LISTS]
    ? ALL_LISTS
    : withHumans.some((c) => c.wordList === 'std')
      ? 'std'
      : ([...withHumans].sort((a, b) => b.humanMatches - a.humanMatches)[0]?.wordList ?? wordLists[0]?.wordList ?? null);
  const keyOrder = ['dmgDirect', 'dmgUlt', 'dmgScorch', 'dmgShatter', 'dmgVine'];
  const keys = [...dmgKeys].sort((x, y) => {
    const i = keyOrder.indexOf(x);
    const j = keyOrder.indexOf(y);
    return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || x.localeCompare(y);
  });

  // before the object below: building them counts excludedIdle
  // v2.33.7: private rooms count for the 真人對戰 tab too (the page can leave them out)
  const hvhList = [...hvhRows(allMatches, false), ...hvhRows(privateMatches, true)];
  const hvbList = [...hvbRows(allMatches, false), ...hvbRows(privateMatches, true)];
  return {
    generatedAt: now.toISOString(),
    weaponIds: [...WEAPON_IDS],
    version: reportVersion(db, !!simOk),
    appVersion: appVersion(),
    live: {
      path: o.anon ? basename(o.livePath ?? '') : (o.livePath ?? ''),
      exists: liveOk,
      matches: allMatches.length,
      humanMatches: allMatches.filter((m) => m.humans > 0).length,
      versions: [...new Set(allMatches.map((m) => m.version))].sort(),
    },
    sim: { path: o.anon ? basename(o.simPath ?? '') : (o.simPath ?? ''), exists: simOk, runs: finished.length, unfinished: allRuns.length - finished.length },
    main: mainRun ? runInfo(mainRun, mainCells) : null,
    cross: crossRun ? runInfo(crossRun, cellsFor(crossRun.id)) : null,
    verdict: mainVerdict,
    targets: {
      ladder: [...WPM_LADDER],
      green: GREEN_BAND,
      yellow: YELLOW_BAND,
      standard: STANDARD_TEXT,
      weights: WPM_LADDER.map((wpm) => ({ wpm, weight: WEIGHTS[wpm]! })),
      weightsSource: WEIGHTS_SOURCE,
      maxHp: PLAYER_MAX_HP,
    },
    balance,
    runs,
    game,
    gameNotes: GAME_VERSION_NOTES,
    surface,
    surfaces,
    likeness: likenessRuns,
    setup: sel,
    liveProfile: LIVE_PROFILE,
    bySetup,
    // only the set-ups setups.ts / setups.json define (runs of others stay in sim.sqlite, out of the tab)
    setups: known.map((s) => s.id).map((id) => {
      const s = known.find((x) => x.id === id);
      const count = (k: string) => finished.filter((r) => r.kind === k && r.setup === id && verKeyOf(r.version) >= verKeyOf('2.32.1')).length;
  return {
        id,
        label: s?.label ?? id,
        desc: s?.desc ?? '',
        runnable: !!s,
        twoProfiles: !!s?.profileB || id.includes(' vs '),
        grid: count('grid'),
        surface: count('surface'),
        likeness: likenessRuns.filter((r: any) => r.profiles.some((p: any) => (p.setup ?? p.id) === id)).length,
      };
    }),
    hvh: hvhList,
    excludedIdle: { ...excludedIdle, min: ENGAGED_MIN },
    // v2.33.7: public and private duels of two humans together, private ones marked
    hvhMatches: [...allMatches.filter(isHvh).map((m) => ({ m, priv: false })), ...privateMatches.filter(isHvh).map((m) => ({ m, priv: true }))]
      .sort((x, y) => y.m.at.localeCompare(x.m.at))
      .slice(0, 50)
      .map(({ m, priv }) => matchRow(m, priv)),
    hvb: hvbList,
    players: playersData(rawPublic, rawPrivate),
    crossPairs,
    wordLists,
    defaultWordList,
    humansByList,
    damage: { keys, sim: simDamage, hvh: dmgHvh, hvbHuman: dmgHvbHuman, hvbBot: dmgHvbBot },
    // docs/SPEC-pve-launch.md §5: the 跟模擬對照 block buckets each run by its own card wpm (`dungeon_runs.wpm`)
    dungeon: dungeonData(db),
    chartJs: o.chartJs ?? chartJsInfo(),
    plotly: plotlyInfo(),
  };
}

// ---------------------------------------------------------------- Chart.js (vendored from node_modules)

const require = createRequire(import.meta.url);
function chartJsDir(): string {
  return dirname(require.resolve('chart.js')); // …/node_modules/chart.js/dist
}
export function chartJsInfo(): { version: string; license: string } {
  try {
    const pkg = JSON.parse(readFileSync(join(chartJsDir(), '..', 'package.json'), 'utf8'));
    return { version: String(pkg.version), license: String(pkg.license) };
  } catch {
    return { version: '?', license: 'MIT' };
  }
}
function plotlyDir(): string {
  return dirname(require.resolve('plotly.js-gl3d-dist-min/package.json'));
}
export function plotlyInfo(): { version: string; license: string } {
  try {
    const pkg = JSON.parse(readFileSync(join(plotlyDir(), 'package.json'), 'utf8'));
    return { version: String(pkg.version), license: String(pkg.license) };
  } catch {
    return { version: '?', license: 'MIT' };
  }
}
/** Plotly.js (the 3D build): only embedded when the report has a surface run, since it is 1.7 MB. */
/** The Plotly.js file itself (served as `plotly.js` by `--serve`, which loads it when the 3D tab is first opened). */
export function plotlyFile(): string {
  return join(plotlyDir(), 'plotly-gl3d.min.js');
}

export function plotlySource(): string {
  return readFileSync(join(plotlyDir(), 'plotly-gl3d.min.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
}
export function chartJsSource(): string {
  return readFileSync(join(chartJsDir(), 'chart.umd.js'), 'utf8');
}

// ---------------------------------------------------------------- HTML

const CSS = `
:root{color-scheme:light;--bg:#f3f4f8;--panel:#fff;--line:#e3e6ed;--text:#1d2330;--muted:#667085;--accent:#3b5bdb;
--green:#cdeedb;--res-up:#12a150;--res-down:#d92d3a;--yellow:#fbe9a8;--red:#f7caca;--wand:#7e68c4;--fire:#d4764b;--frost:#3f94bb;--thunder:#b8920f;--vine:#4f9a2c;--star:#cfa300;--wind:#5f9e95}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans TC",sans-serif}
/* phones must not enlarge some blocks on their own (iOS text size adjust, Android font boosting): every size here is set */
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
main{max-width:1240px;margin:0 auto;padding:32px 24px 48px}
h1{font-size:24px;margin:0 0 14px;letter-spacing:.2px}h2{font-size:18px;margin:0 0 18px;color:var(--text)}h3{font-size:14px;margin:18px 0 10px;color:var(--muted);font-weight:600}
section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:24px 28px;margin:0 0 24px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
section>h2{cursor:pointer;user-select:none;display:flex;align-items:center;justify-content:space-between;gap:12px}
section>h2::after{content:'';flex:none;width:20px;height:20px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23667085' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 7.5l5 5 5-5'/%3E%3C/svg%3E") center/contain no-repeat;transition:transform .15s}
section.collapsed>h2::after{transform:rotate(-90deg)}section.collapsed>:not(h2){display:none!important}section.collapsed>h2{margin-bottom:0}
.muted{color:var(--muted)}.small{font-size:12.5px}
p.small{margin:8px 0}
/* auto-fill: a block with one or two charts keeps them one column wide instead of stretching them across */
.grid3{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr));gap:28px}
.grid3>*{min-width:0}h3{overflow-wrap:anywhere}.grid3>div>h3{margin-top:0}
.chart{position:relative;height:300px}
.tbl{overflow-x:auto;max-width:100%;margin:6px 0}
table{border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid var(--line);padding:7px 12px;text-align:right;white-space:nowrap}
th:first-child,td:first-child{text-align:left}th{color:var(--muted);font-weight:600}
td.green{background:var(--green)}td.yellow{background:var(--yellow)}td.red{background:var(--red)}
.badge.red{background:var(--red)}.badge.yellow{background:var(--yellow)}.badge.green{background:var(--green)}
td.out{background:var(--red)}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-weight:700}
.kv{display:grid;grid-template-columns:max-content 1fr;gap:6px 20px;font-size:13.5px}
.kv div:nth-child(odd){color:var(--muted)}
.heat td{min-width:48px;text-align:center;color:#111;font-weight:600}.heat td.empty{background:transparent}
.heat td.diag{outline:2px dashed #98a2b3;outline-offset:-3px}
select{background:#fff;color:var(--text);border:1px solid var(--line);border-radius:6px;padding:5px 8px;max-width:100%;font:inherit}
.none{color:var(--muted);font-style:italic;padding:10px 0}
.w-wand{color:var(--wand)}.w-fire{color:var(--fire)}.w-frost{color:var(--frost)}.w-thunder{color:var(--thunder)}.w-vine{color:var(--vine)}.w-star{color:var(--star)}.w-wind{color:var(--wind)}
code{font-size:12px;color:#475467;word-break:break-all}
/* 3D charts */
.plot3d{height:520px}
.surfaces{grid-template-columns:repeat(auto-fill,minmax(min(330px,100%),1fr));gap:12px}
/* Tabs: the sections are grouped into panels, one visible at a time (the header and the run block stay above them). The bar sticks to the top, and every panel is at least one screen tall so switching tabs does not make the page jump. */
.tabs{position:sticky;top:0;z-index:20;display:flex;gap:4px;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:none;margin:0 0 20px;padding-top:8px;background:var(--bg);box-shadow:inset 0 -1px 0 var(--line);-webkit-overflow-scrolling:touch}.tabs::-webkit-scrollbar{display:none}
.panel{min-height:100vh}
.tabs button{font:inherit;font-weight:600;color:var(--muted);background:none;border:0;border-bottom:3px solid transparent;padding:10px 18px;cursor:pointer;white-space:nowrap}
.tabs button:hover{color:var(--text)}
tr.in-series td:first-child{position:relative}tr.in-series td:first-child::before{content:'';position:absolute;left:0;top:-1px;bottom:-1px;width:3px;background:var(--accent);z-index:2}tr.series-start td:first-child::before{top:5px}tr.series-end td:first-child::before{bottom:5px}th.sortable{cursor:pointer;user-select:none}th.sortable:hover,th.sorted{color:var(--accent)}tr.pick{cursor:pointer}tr.pick:hover td{background:var(--hover,rgba(59,91,219,.08))}
.mine-bar{display:flex;flex-direction:column;align-items:flex-start;gap:10px;margin:10px 0 6px}
.setup-bar{margin:4px 0 24px;padding:14px 22px;border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.setup-radios{display:flex;flex-wrap:wrap;gap:6px 18px;align-items:center}
.setup-radios label{display:inline-flex;gap:5px;align-items:center;cursor:pointer}
.setup-radios input{margin:0;accent-color:var(--accent)}
.game-bot{font-size:14px;color:var(--muted);margin:0 0 6px}.game-bot b{color:var(--text);margin-left:6px}
.game-runs{display:grid;gap:6px;margin:0 0 8px}
.game-run{display:grid;grid-template-columns:16px 1fr;column-gap:12px;align-items:start;cursor:pointer}
.game-run input{margin:3px 0 0;accent-color:var(--accent)}
.game-run .head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px}.game-run .head b{font-weight:600}
.game-run .when{font-size:13px;color:var(--muted)}
.game-run .note{grid-column:2;margin-top:1px;font-size:13px;line-height:1.4;color:var(--muted)}
.game-help{font-size:12.5px;line-height:1.6;color:var(--muted);margin:0}.game-help code{white-space:normal;overflow-wrap:anywhere}
.setup-bar p{margin:6px 0 0}
.sec-tools{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;margin:2px 0 10px}
.run-btn{display:none;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:4px 10px;cursor:pointer;font:inherit}
.can-run .run-btn{display:inline-block}
.run-btn:hover:not(:disabled){border-color:var(--accent)}
.run-btn:disabled{opacity:.5;cursor:progress}
.cmp-pick{display:grid;grid-template-columns:max-content minmax(0,max-content);gap:6px 14px;align-items:center;margin:6px 0 10px}.cmp-row{display:contents}.ci.strong{color:inherit;font-weight:600}
.sw{display:inline-block;width:12px;height:12px;border-radius:3px;margin:0 6px -1px 2px}
.ci{display:block;font-size:11px;font-weight:400;color:var(--muted);white-space:nowrap}
.mine-slider{display:flex;align-items:center;gap:12px;flex:0 1 auto;font-size:13px;color:var(--muted)}.mine-slider input{width:200px;max-width:100%;margin:0}.mine-slider .mine-wpm{min-width:3.6em}
.mine-legend{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px;margin:8px 0 28px}
.mine-legend [data-w]{cursor:pointer;user-select:none}#sc .sc-sep{border-left:1px solid var(--line)}.mine-legend .off{opacity:.35;text-decoration:line-through}
.mine-charts h3{text-align:center}.mine-legend i{display:inline-block;width:18px;height:3px;vertical-align:middle;margin-right:6px;border-radius:2px}
.tabs button[aria-selected="true"]{color:var(--text);border-bottom-color:var(--accent)}
.tabs button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;border-radius:6px}
/* Nothing is shown until the scripts have drawn every section (the last script adds .ready); if one fails, the CSS shows the page after 3 s anyway. */
@keyframes show{to{visibility:visible}}
body:not(.ready) main{visibility:hidden;animation:show 0s 3s forwards}
@media (max-width:600px){main{padding:16px 12px 32px}section{padding:18px 16px;margin-bottom:16px}.grid3{grid-template-columns:1fr;gap:20px}.chart{height:250px}}
`;

/** The page script: draws ReportData with Chart.js. Serialised with toString(), so it must be self-contained. */
/* eslint-disable */
function clientMain(D: any, Chart: any): void {
  const WC: Record<string, string> = { wand: '#9078d6', fire: '#e58c62', frost: '#5aa9cf', thunder: '#d4ad1f', vine: '#6cb945', star: '#f5c518', wind: '#7fc8bd' };
  const SER = ['#3b5bdb', '#d99a00', '#0ca678', '#d6336c'];
  const DMG: Record<string, string> = { dmgDirect: '#7a96d6', dmgUlt: '#e6b655', dmgScorch: '#e0817a', dmgShatter: '#5fb7a8', dmgVine: '#7cbf5a' };
  // v2.20: dmgShatter is the thaw shatter (擊碎); before v2.20 it also held the third-stack shatter.
  const DMG_LABEL: Record<string, string> = { dmgDirect: '普攻', dmgUlt: '大招', dmgScorch: '焦土', dmgShatter: '擊碎', dmgVine: '藤蔓' };
  const dmgColour = (k: string, i: number) => DMG[k] || ['#9a85c9', '#a3c26b', '#d98cb3', '#8fa3ad'][i % 4];
  const $ = (id: string) => document.getElementById(id)!;
  const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const f1 = (v: number | null | undefined) => (v === null || v === undefined || !isFinite(v) ? '–' : v.toFixed(1));
  const fd = (v: number | null | undefined, d: number) => (v === null || v === undefined || !isFinite(v) ? '–' : v.toFixed(d));
  // v2.33.7: in the viewer's time zone (the data is UTC ISO); YYYY-MM-DD HH:MM
  const when = (iso: string | null) => {
    if (!iso) return '–';
    const t = new Date(iso);
    if (isNaN(t.getTime())) return iso;
    const p2 = (n: number) => String(n).padStart(2, '0');
    return `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${p2(t.getHours())}:${p2(t.getMinutes())}`;
  };
  // v2.33.5: the 機器人 tab's set-up, the data line and run button of each of its blocks.
  const setupLabel = (id: string) => D.setups.find((x: any) => x.id === id)?.label ?? id;
  const cur = () => D.setups.find((x: any) => x.id === D.setup);
  const runLine = (r: any) => `資料：${esc(setupLabel(r.setup))}${r.note ? ` · ${esc(r.note)}` : ''} · 版本 ${esc(r.version)} · ${esc(when(r.startedAt))} · 每格 ${r.gamesPerBatch * r.batches} 局`;
  // The run button only shows when the block has no data for this set-up (`kind` null otherwise).
  const tools = (host: HTMLElement, info: string, kind: string | null, eta: string) => {
    const d = document.createElement('div');
    d.className = 'sec-tools small';
    d.innerHTML = `<span class="muted">${info}</span>${kind && cur()?.runnable ? `<button type="button" class="run-btn" data-run="${kind}" data-setup="${esc(D.setup)}">用「${esc(setupLabel(D.setup))}」執行（${eta}）</button>` : ''}`;
    (host.querySelector('h2') ?? host).after(d);
  };
  const dur = (ms: number | null) => (ms === null ? '–' : ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${(ms / 1000).toFixed(1)} s`);
  const none = (msg = '尚無資料') => `<div class="none">${esc(msg)}</div>`;
  // a player's id as shown: an account's number, a browser's first 8 hex (no account), or --anon's 玩家 N as it is
  const whoLabel = (who: string | null | undefined) => (!who ? '(none)' : who.startsWith('u') ? `#${who.slice(1)}` : who.startsWith('c') ? who.slice(1, 9) : who);
  const runLabel = (r: any) => `${r.version} · ${r.commitHash}${r.dirty ? '+dirty' : ''} · ${r.note ?? '—'} · ${when(r.startedAt)}`;
  const alpha = (hex: string, a: number) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };

  Chart.defaults.color = '#475467';
  Chart.defaults.borderColor = '#e3e6ed';
  Chart.defaults.font.family = 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';
  Chart.defaults.animation = false;
  Chart.defaults.maintainAspectRatio = false;

  const T0 = D.targets;
  // Hover mode for lines whose points sit at different x (the real-game charts): snap to the nearest x of any point and list every
  // line that has a point exactly there ('index' would pair points by array position, so the lines would show different x's).
  (Chart as any).Interaction.modes.snapX = (chart: any, e: any) => {
    const pos = (Chart as any).helpers.getRelativePosition(e, chart);
    let best = Infinity;
    let bestX = 0;
    chart.data.datasets.forEach((_: any, di: number) => {
      if (!chart.isDatasetVisible(di)) return;
      chart.getDatasetMeta(di).data.forEach((el: any) => {
        const d = Math.abs(el.x - pos.x);
        if (d < best) {
          best = d;
          bestX = el.x;
        }
      });
    });
    const items: any[] = [];
    if (best === Infinity) return items;
    chart.data.datasets.forEach((_: any, di: number) => {
      if (!chart.isDatasetVisible(di)) return;
      chart.getDatasetMeta(di).data.forEach((el: any, i: number) => {
        if (Math.abs(el.x - bestX) < 0.5) items.push({ element: el, datasetIndex: di, index: i });
      });
    });
    return items;
  };
  // Every chart card's title (the h3 above the chart) is centred over the plot area, so it lines up with the x axis title.
  Chart.register({
    id: 'alignCardTitle',
    afterLayout(chart: any) {
      let h: Element | null = chart.canvas.closest('.chart')?.previousElementSibling ?? null;
      while (h && h.tagName !== 'H3') h = h.previousElementSibling;
      const a = chart.chartArea;
      if (!h || !a || a.right - a.left < 20) return;
      const el = h as HTMLElement;
      el.style.textAlign = 'center';
      el.style.marginLeft = `${a.left}px`;
      el.style.width = `${a.right - a.left}px`;
    },
  });
  const bandPlugin = {
    id: 'targetBand',
    beforeDatasetsDraw(chart: any) {
      const { ctx, chartArea: a, scales } = chart;
      const y = scales.y;
      if (!y || !a) return;
      ctx.save();
      // v2.14 colour thresholds: 27 / 73 (green edges) and 13 / 87 (yellow edges), plus 50.
      const line = (v: number, colour: string, dash: number[]) => {
        if (v < y.min || v > y.max) return;
        const py = y.getPixelForValue(v);
        ctx.strokeStyle = colour;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(a.left, py);
        ctx.lineTo(a.right, py);
        ctx.stroke();
      };
      for (const v of T0.green) line(v, 'rgba(22,140,80,0.75)', [6, 4]);
      for (const v of T0.yellow) line(v, 'rgba(204,150,0,0.85)', [3, 4]);
      line(50, 'rgba(16,24,40,0.25)', [2, 6]);
      ctx.restore();
    },
  };

  /** Line + Wilson band per series; extra datasets appended (human points). */
  /**
   * One weapon's win % against another, from a run's pair series (A's view): when the weapon is B the cell is mirrored
   * (p, band and wins flip; draws stay out). Null when the run has no such pair.
   */
  function weaponVs(pairs: any[], w: string, o: string): any[] | null {
    const pair = pairs.find((q: any) => (q.weaponA === w && q.weaponB === o) || (q.weaponA === o && q.weaponB === w));
    if (!pair) return null;
    // No x of its own: a point sits at the wpm the bots really typed (`wpmMeasured`, v2.21.3), see xOf in balanceChart.
    return pair.weaponA === w ? pair.cells : pair.cells.map((c: any) => ({ ...c, p: 100 - c.p, lo: 100 - c.hi, hi: 100 - c.lo, winsA: c.decided - c.winsA }));
  }
  /** v2.31: every weapon (shared WEAPON_IDS, from the data). */
  const WEAPONS3: string[] = D.weaponIds;
  /** A dashed vertical line at the hovered tier (index-mode charts). */
  const crosshairPlugin = {
    id: 'crosshair',
    afterDatasetsDraw(chart: any) {
      const act = chart.tooltip?.getActiveElements?.() ?? [];
      if (!act.length) return;
      const { top, bottom } = chart.chartArea;
      const c = chart.ctx;
      c.save();
      c.strokeStyle = 'rgba(16,24,40,0.28)';
      c.lineWidth = 1;
      c.setLineDash([4, 3]);
      c.beginPath();
      c.moveTo(act[0].element.x, top);
      c.lineTo(act[0].element.x, bottom);
      c.stroke();
      c.restore();
    },
  };

  function balanceChart(canvas: HTMLCanvasElement, series: { label: string; colour: string; cells: any[]; dash?: number[]; band?: boolean }[], extra: any[] = [], yRange?: [number, number], yTitle = 'A win %', pointRadius = 4, index = false, xAxis: { title?: string; tip?: (x: number) => string; legend?: boolean; animate?: boolean; onLayout?: (chart: any) => void; labelOf?: (item: any) => string; xRange?: [number, number]; xStep?: number; emptyText?: string; snapX?: boolean; hollowBelow?: number; markX?: () => number | null; yTags?: boolean; sync?: { x: number | null; charts: any[] }; guides?: boolean; counts?: boolean } = {}) {
    const ds: any[] = [];
    // v2.21.3: a tier sits at its measured wpm (the bots type slower than the set value above 65); old runs without one fall back to the set value.
    const xOf = (c: any) => c.wpmMeasured ?? c.wpmA;
    for (const s of series) {
      const pts = s.cells.filter((c: any) => isFinite(c.p));
      if (s.band !== false) {
        ds.push({ label: `${s.label} hi`, data: pts.map((c: any) => ({ x: xOf(c), y: c.hi })), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill: false, _band: true });
        ds.push({ label: `${s.label} band`, data: pts.map((c: any) => ({ x: xOf(c), y: c.lo })), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill: '-1', backgroundColor: alpha(s.colour, 0.22), _band: true });
      }
      ds.push({
        label: s.label,
        data: pts.map((c: any) => ({ x: xOf(c), y: c.p, c })),
        borderColor: s.colour,
        borderDash: s.dash ?? [],
        backgroundColor: s.colour,
        pointBackgroundColor: xAxis.hollowBelow ? (ctx: any) => (ctx.raw?.c?.n < xAxis.hollowBelow! ? '#ffffff' : s.colour) : s.colour,
        pointBorderColor: s.colour,
        pointBorderWidth: 2,
        pointRadius,
        pointHoverRadius: xAxis.yTags ? pointRadius : index ? pointRadius + 2.5 : pointRadius + 2,
        tension: 0,
        fill: false,
      });
    }
    ds.push(...extra);
    const allY = ds.flatMap((d) => d.data.map((p: any) => p.y)).filter((v: number) => isFinite(v));
    const allX = ds.flatMap((d) => d.data.map((p: any) => p.x)).filter((v: number) => isFinite(v));
    const xmin = Math.min(15, Math.floor((Math.min(...allX, 20) - 5) / 5) * 5);
    const xmax = Math.max(90, Math.ceil((Math.max(...allX, 85) + 5) / 5) * 5);
    const [ymin, ymax] = yRange ?? [Math.max(0, Math.min(35, Math.floor((Math.min(...allY) - 3) / 5) * 5)), Math.min(100, Math.max(65, Math.ceil((Math.max(...allY) + 3) / 5) * 5))];
    // The tooltip of an index-mode chart: the tier as the title, one clean line per weapon (best first), the measured wpm as the footer.
    const indexTooltipCallbacks = {
      title: (items: any[]) => (xAxis.tip ? xAxis.tip(items[0].raw.x) : `設定 ${items[0].raw.c?.wpmA ?? items[0].raw.x} WPM`),
      label: (i: any) => (xAxis.labelOf ? xAxis.labelOf(i) : ` ${i.dataset.label}　${i.raw.y.toFixed(1)}%`),
      footer: (items: any[]) => {
        const ms = items.map((i) => i.raw.c?.wpmMeasured).filter((v) => v != null);
        return ms.length ? `機器人實測約 ${(ms.reduce((a: number, b: number) => a + b, 0) / ms.length).toFixed(1)} WPM` : '';
      },
    };
    return new Chart(canvas, {
      type: 'line',
      data: { datasets: ds },
      // guides: false (v2.35.0, a y axis that is no win %): no 13 / 27 / 50 / 73 / 87 lines
      plugins: [...(xAxis.guides === false ? [] : [bandPlugin]), ...(index && !xAxis.yTags ? [crosshairPlugin] : []),
        // counts (v2.35.0): at the hovered WPM (sync.x, as yTags), each point's match count (`c.n`) just left of it, black on a white halo
        ...(xAxis.counts
          ? [{
              id: 'counts',
              afterDatasetsDraw: (c: any) => {
                const hx = xAxis.sync?.x ?? null;
                if (hx == null) return;
                const g = c.ctx;
                g.save();
                g.font = `600 11px ${c.options.font?.family ?? 'system-ui,sans-serif'}`;
                g.textAlign = 'right';
                g.textBaseline = 'middle';
                g.lineJoin = 'round';
                const tags: { x: number; py: number; ly: number; n: number }[] = [];
                c.data.datasets.forEach((d: any, i: number) => {
                  if (d._band || !c.isDatasetVisible(i)) return;
                  c.getDatasetMeta(i).data.forEach((el: any, j: number) => {
                    const pt = d.data[j];
                    if (pt?.x === hx && pt.c?.n != null) tags.push({ x: el.x, py: el.y, ly: el.y, n: pt.c.n });
                  });
                });
                // crowded ones step apart, as the values on the right do
                const a = c.chartArea;
                const H = 12;
                tags.sort((p, q) => p.py - q.py);
                for (let i = 0; i < tags.length; i++) tags[i]!.ly = Math.max(tags[i]!.py, i ? tags[i - 1]!.ly + H : a.top + H / 2);
                for (let i = tags.length - 1; i >= 0; i--) tags[i]!.ly = Math.min(tags[i]!.ly, i < tags.length - 1 ? tags[i + 1]!.ly - H : a.bottom - H / 2);
                for (const t of tags) {
                  const text = String(t.n);
                  g.strokeStyle = '#ffffff';
                  g.lineWidth = 3;
                  g.strokeText(text, t.x - 9, t.ly);
                  g.fillStyle = '#101828';
                  g.fillText(text, t.x - 9, t.ly);
                }
                g.restore();
              },
            }]
          : []), ...(xAxis.onLayout ? [{ id: 'onLayout', afterLayout: (c: any) => xAxis.onLayout!(c) }] : []),
        // v2.33.5: a dashed vertical line at markX() (the balance overview: my WPM when it is fixed), the hover line's style; hidden
        // while a WPM is hovered (that one has its own line)
        ...(xAxis.markX
          ? [{
              id: 'markX',
              beforeDatasetsDraw: (c: any) => {
                const v = xAxis.markX!();
                if (v == null || (xAxis.sync?.x ?? null) != null) return;
                const x = c.scales.x.getPixelForValue(v);
                const { top, bottom } = c.chartArea;
                const g = c.ctx;
                g.save();
                g.strokeStyle = '#344054';
                g.lineWidth = 1;
                g.setLineDash([4, 3]);
                g.beginPath();
                g.moveTo(x, top);
                g.lineTo(x, bottom);
                g.stroke();
                g.restore();
              },
            }]
          : []),
        // v2.33.5 (yTags): no tooltip. At the hovered WPM (shared by the charts of `sync`, so hovering one marks them all), else at
        // markX: a dashed line, every line's value beside its point, and the WPM on the x axis as a tag in the axis' own font and place.
        ...(xAxis.yTags
          ? [{
              id: 'yTags',
              afterDatasetsDraw: (c: any) => {
                const hx = xAxis.sync?.x ?? null;
                if (hx == null) return;
                const x = c.scales.x.getPixelForValue(hx);
                const g = c.ctx;
                g.save();
                g.strokeStyle = '#344054';
                g.lineWidth = 1;
                g.setLineDash([4, 3]);
                g.beginPath();
                g.moveTo(x, c.chartArea.top);
                g.lineTo(x, c.chartArea.bottom);
                g.stroke();
                g.restore();
              },
              afterDraw: (c: any) => {
                const xv = xAxis.sync?.x ?? xAxis.markX?.() ?? null;
                if (xv == null) return;
                const a = c.chartArea;
                const g = c.ctx;
                // one tag: the text exactly where the axis writes its labels (same font, alignment and baseline), on a box
                const tag = (text: string, item: any, x: number, y: number, fill: string) => {
                  if (!item) return;
                  g.font = item.font.string;
                  const w = g.measureText(text).width;
                  const h = item.font.size;
                  const align = item.options.textAlign;
                  const left = align === 'right' ? x - w : align === 'left' ? x : x - w / 2;
                  const base = item.options.textBaseline;
                  const top = base === 'top' ? y : base === 'bottom' ? y - h : y - h / 2;
                  // square boxes, h + 2 tall: stacked tags touch with no gap (the spacing below is the same h + 2). A pale tint of the
                  // colour over white (it hides the tick label underneath), the number in the colour itself.
                  g.fillStyle = '#ffffff';
                  g.fillRect(left - 2, top - 1, w + 4, h + 2);
                  g.fillStyle = fill.startsWith('#') ? alpha(fill, 0.16) : fill;
                  g.fillRect(left - 2, top - 1, w + 4, h + 2);
                  g.fillStyle = fill;
                  g.textAlign = align;
                  g.textBaseline = base;
                  g.fillText(text, x, y);
                };
                const yi = c.scales.y._labelItems?.[0];
                const xi = c.scales.x._labelItems?.[0];
                const tags: { py: number; ly: number; v: number; colour: string }[] = [];
                c.data.datasets.forEach((d: any, k: number) => {
                  if (d._band || !c.isDatasetVisible(k)) return;
                  const pt = d.data.find((p: any) => Math.abs(p.x - xv) < 1e-6);
                  if (pt && isFinite(pt.y)) {
                    const py = c.scales.y.getPixelForValue(pt.y);
                    tags.push({ py, ly: py, v: pt.y, colour: d.borderColor });
                  }
                });
                g.save();
                if (tags.length) {
                  // the values sit beside the points on the line (right of it in the left half, else left), in the line's colour with
                  // a white halo; crowded ones step apart
                  const size = yi?.font.size ?? 12;
                  const fam = yi?.font.family ?? 'system-ui,sans-serif';
                  const H = size + 1;
                  const px = c.scales.x.getPixelForValue(xv);
                  // with counts (left of the points) the values always go right
                  const right = xAxis.counts || px < (a.left + a.right) / 2;
                  const lx = px + (right ? 9 : -9);
                  tags.sort((p, q) => p.py - q.py);
                  for (let i = 0; i < tags.length; i++) tags[i]!.ly = Math.max(tags[i]!.py, i ? tags[i - 1]!.ly + H : a.top + H / 2);
                  for (let i = tags.length - 1; i >= 0; i--) tags[i]!.ly = Math.min(tags[i]!.ly, i < tags.length - 1 ? tags[i + 1]!.ly - H : a.bottom - H / 2);
                  g.font = `600 ${size}px ${fam}`;
                  g.textAlign = right ? 'left' : 'right';
                  g.textBaseline = 'middle';
                  g.lineJoin = 'round';
                  for (const t of tags) {
                    const text = String(Math.round(t.v));
                    g.strokeStyle = '#ffffff';
                    g.lineWidth = 3;
                    g.strokeText(text, lx, t.ly);
                    g.fillStyle = t.colour;
                    g.fillText(text, lx, t.ly);
                  }
                }
                if (xi) tag(String(xv), xi, c.scales.x.getPixelForValue(xv), xi.options.translation[1] + (xi.textOffset ?? 0), '#344054');
                g.restore();
              },
            }]
          : []),
        ...(xAxis.emptyText
          ? [
              {
                id: 'emptyText',
                afterDraw: (c: any) => {
                  const a = c.chartArea;
                  c.ctx.save();
                  c.ctx.fillStyle = '#98a2b3';
                  c.ctx.font = '13px system-ui, sans-serif';
                  c.ctx.textAlign = 'center';
                  c.ctx.textBaseline = 'middle';
                  c.ctx.fillText(xAxis.emptyText!, (a.left + a.right) / 2, (a.top + a.bottom) / 2);
                  c.ctx.restore();
                },
              },
            ]
          : []),
      ],
      options: {
        parsing: true,
        animation: xAxis.animate !== false,
        // v2.33.5: the hovered WPM goes to every chart of the sync group
        ...(xAxis.sync
          ? {
              onHover: (e: any, act: any[], chart: any) => {
                const sync = xAxis.sync!;
                const v = e.type === 'mouseout' || !act.length ? null : (chart.data.datasets[act[0].datasetIndex].data[act[0].index]?.x ?? null);
                if (v === sync.x) return;
                sync.x = v;
                for (const ch of sync.charts) if (ch !== chart) ch.draw();
              },
            }
          : {}),
        // index mode: hovering anywhere over the chart picks the tier whose x is nearest, and the tooltip lists every line at that tier.
        ...(index ? { interaction: { mode: xAxis.snapX ? 'snapX' : 'index', intersect: false, axis: 'x' } } : {}),
        scales: {
          x: {
            type: 'linear',
            min: xAxis.xRange?.[0] ?? xmin,
            max: xAxis.xRange?.[1] ?? xmax,
            ticks: { stepSize: xAxis.xStep ?? 5, autoSkip: false, maxRotation: 0, font: { size: 10 } },
            title: { display: true, text: xAxis.title ?? 'WPM' },
          },
          y: { min: ymin, max: ymax, title: { display: true, text: yTitle } },
        },
        plugins: {
          legend: { display: xAxis.legend !== false, labels: { filter: (i: any, d: any) => !d.datasets[i.datasetIndex]._band, boxWidth: 12 } },
          tooltip: {
            enabled: !xAxis.yTags,
            filter: (i: any) => !i.dataset._band,
            ...(index
              ? {
                  itemSort: (a: any, b: any) => b.raw.y - a.raw.y,
                  backgroundColor: '#ffffff',
                  titleColor: '#1d2330',
                  bodyColor: '#344054',
                  footerColor: '#667085',
                  borderColor: '#d0d5dd',
                  borderWidth: 1,
                  padding: 10,
                  cornerRadius: 8,
                  boxPadding: 5,
                  boxWidth: 7,
                  boxHeight: 7,
                  usePointStyle: true,
                  titleFont: { size: 12, weight: '700' },
                  bodyFont: { size: 12 },
                  footerFont: { size: 11, weight: '400' },
                }
              : {}),
            callbacks: index ? indexTooltipCallbacks : {
              label: (i: any) => {
                const c = i.raw.c;
                if (c) return `${i.dataset.label}: ${c.p.toFixed(1)}% [${c.lo.toFixed(1)}–${c.hi.toFixed(1)}] ${c.winsA}/${c.decided} ${c.colour}（設定 ${c.wpmA}${c.wpmMeasured != null ? ` → 實測 ${c.wpmMeasured.toFixed(1)}` : ''}）`;
                if (i.raw.tip) return i.raw.tip;
                return `${i.dataset.label}: ${f1(i.raw.y)}`;
              },
            },
          },
        },
      },
    });
  }

  // ---- 1 header
  {
    const v = D.verdict;
    const m = D.main;
    const rows: [string, string][] = [
      ['產出時間', `${when(D.generatedAt)}（${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}）`],
      ['App version', D.appVersion],
      ['真人 DB', `<code>${esc(D.live.path)}</code> — ${D.live.exists ? `公開局 ${D.live.matches} 場（${D.wordLists.map((c: any) => `${esc(c.wordList)} ${c.matches}`).join('、') || '—'}；含真人 ${D.live.humanMatches}；版本 ${esc(D.live.versions.join(', '))}）；真人分頁依單字表分開看` : '尚無資料'}`],
      ['模擬 DB', `<code>${esc(D.sim.path)}</code> — ${D.sim.exists ? `${D.sim.runs} 個完成的 run${D.sim.unfinished ? `（另有 ${D.sim.unfinished} 個未完成，略過）` : ''}` : '尚無資料'}`],
    ];
    if (m) {
      rows.push(['主 run（grid）', `<code>${esc(m.id)}</code>`]);
      rows.push(['commit / version', `${esc(m.commitHash)}${m.dirty ? ' (dirty)' : ''} / ${esc(m.version)}`]);
      rows.push(['profile / note', `${esc(m.profile)} / ${esc(m.note ?? '—')}`]);
      rows.push(['規模 / 耗時', `${m.cells} 格 × ${m.batches} batch × ${m.gamesPerBatch} 局 = ${m.games} 局 / ${dur(m.durationMs)}`]);
    }
    if (D.cross) rows.push(['交叉 run', `<code>${esc(D.cross.id)}</code> — ${D.cross.cells} 格，${D.cross.games} 局，${dur(D.cross.durationMs)}`]);
    const counts = (c: any) => `<span class="badge red">紅 ${c.red}</span> <span class="badge yellow">黃 ${c.yellow}</span> <span class="badge green">綠 ${c.green}</span>`;
    const vHtml = v
      ? `${counts(v)}<br><span class="small">${v.pairs.map((p: any) => `${p.weaponA}/${p.weaponB} 紅 ${p.red} · 黃 ${p.yellow} · 綠 ${p.green}`).join('　')}</span><br><span class="small">${esc(D.targets.standard)}</span>`
      : '尚無資料';
    rows.push(['上色', vHtml]);
    // v2.35.0: what the real-match blocks leave out
    const X = D.excludedIdle;
    rows.push(['不算的對局', `${X.all} 場 (自訂單字表 ${X.custom} 場；其餘是有真人沒在打：按鍵不到 30、沒有 WPM，或整場的打字速度 wpm_raw 不到這場 WPM 的 ${Math.round(X.min * 100)}%)。報表裡所有真人對局的區塊都不算這些場`]);
    const pollMs = Number(document.body.dataset.poll ?? 0);
    const pollText = document.body.dataset.serve !== '1' ? '靜態檔案，不自動更新' : pollMs > 0 ? `每 ${Math.round(pollMs / 100) / 10} 秒檢查，尚未檢查` : '已關閉（--poll 0）';
    rows.push(['自動更新', `<span id="poll-status">${pollText}</span>`]);
    $('hdr').innerHTML = `<h1>TypeWizard 平衡報表</h1><div class="kv">${rows.map(([k, x]) => `<div>${k}</div><div>${x}</div>`).join('')}</div>`;
  }

  // ---- 0 the six charts for real games (tab 1: human vs human, tab 2: human vs bot), drawn like the balance tab's
  type Sample = { me: string; opp: string; d: number; s: number; priv: boolean };
  const drawSix = (host: HTMLElement, rows: Sample[], introOf: (rows: Sample[]) => string, note: string, ids: { avg: string; opp: (w: string) => string; skipSame?: boolean; privateSwitch?: boolean; twoSided?: boolean; mine?: string; x?: string; flip?: { button: [string, string]; avg: string; opp: (w: string) => string; mine: string; x: string } }) => {
    // x = my wpm − the opponent's, in bins of 10; a bin's rate is the mean score, with a Wilson 95 % band.
    const BIN = 10;
    const zz = 1.96;
    const interval = (s: number, n: number): [number, number] => {
      const p0 = s / n;
      const den = 1 + (zz * zz) / n;
      const c = (p0 + (zz * zz) / (2 * n)) / den;
      const h = (zz * Math.sqrt((p0 * (1 - p0)) / n + (zz * zz) / (4 * n * n))) / den;
      return [Math.max(0, c - h) * 100, Math.min(1, c + h) * 100];
    };
    const cellsOf = (rs: Sample[]) => {
      const bins = new Map<number, { n: number; s: number }>();
      for (const r of rs) {
        const k = Math.round(r.d / BIN) * BIN;
        const b2 = bins.get(k) ?? { n: 0, s: 0 };
        b2.n++;
        b2.s += r.s;
        bins.set(k, b2);
      }
      return [...bins.entries()]
        .sort((x, y) => x[0] - y[0])
        .map(([k, b2]) => {
          const [lo, hi] = interval(b2.s, b2.n);
          return { wpmA: k, p: (b2.s / b2.n) * 100, lo, hi, n: b2.n };
        });
    };
    const id = `six-${Math.random().toString(36).slice(2, 8)}`;
    // twoSided (真人對戰): every match is two rows, one from each side
    const extra = rows.filter((r) => r.priv).length / (ids.twoSided ? 2 : 1);
    host.insertAdjacentHTML(
      'beforeend',
      `<div class="small" id="${id}-top"></div>${ids.flip ? `<div class="setup-radios small" id="${id}-flip" style="margin:2px 0 4px">${ids.flip.button.map((b, i) => `<label><input type="radio" name="${id}-flip" value="${i}"${i ? '' : ' checked'}>${b}</label>`).join('')}</div>` : ''}${ids.privateSwitch ? `<label class="small" style="display:inline-flex;gap:6px;align-items:center;margin:2px 0 4px"><input type="checkbox" id="${id}-priv" checked>含私人房 / 練習局${extra ? ` (多 ${extra} ${ids.twoSided ? '場' : '筆'})` : ''}</label>` : ''}` +
        `<div class="mine-legend"><span class="muted" id="${id}-mine">${ids.mine ?? '我的武器'}</span>${WEAPONS3.map((o) => `<span><i style="background:${WC[o]}"></i>${o}</span>`).join('')}</div><div id="${id}" class="grid3"></div><p class="small muted">${note}</p>`,
    );
    let charts: any[] = [];
    const render = () => {
      charts.forEach((c) => c.destroy());
      charts = [];
      const shown = ids.privateSwitch && (document.getElementById(`${id}-priv`) as HTMLInputElement).checked ? rows : rows.filter((r) => !r.priv);
      document.getElementById(`${id}-top`)!.innerHTML = introOf(shown);
      // v2.34.3: the flip switch shows the other side (人機對戰: the bot's win %, lines by the bot's weapon, a chart per human weapon)
      const flipped = !!ids.flip && (document.querySelector(`input[name="${id}-flip"]:checked`) as HTMLInputElement).value === '1';
      const useRows = flipped ? shown.map((r) => ({ ...r, me: r.opp, opp: r.me, d: -r.d, s: 1 - r.s })) : shown;
      const names = flipped ? ids.flip! : ids;
      document.getElementById(`${id}-mine`)!.textContent = flipped ? ids.flip!.mine : (ids.mine ?? '我的武器');
      const g = document.getElementById(id)!;
      g.innerHTML = '';
      const span = Math.max(30, Math.ceil(Math.max(...useRows.map((r) => Math.abs(r.d))) / BIN) * BIN + BIN);
      for (const kind of ['avg', ...WEAPONS3]) {
        const lines = WEAPONS3.map((w) => ({
          label: kind === w ? `${w}（同武器）` : w,
          colour: WC[w]!,
          dash: kind === w ? [5, 4] : undefined,
          cells: cellsOf(useRows.filter((r) => r.me === w && (kind === 'avg' ? !(ids.skipSame && r.opp === w) : r.opp === kind))),
        })).filter((l) => l.cells.length);
        const cell = document.createElement('div');
        cell.innerHTML = `<h3>${kind === 'avg' ? names.avg : names.opp(kind)}</h3><div class="chart" style="height:260px"><canvas></canvas></div>`;
        g.appendChild(cell);
        charts.push(
          balanceChart(cell.querySelector('canvas')!, lines, [], [0, 100], kind === 'avg' ? '平均勝率' : '勝率', 3.5, true, {
            title: names.x ?? '我的 WPM − 對手的 WPM',
            xRange: [-span, span] as [number, number],
            xStep: span > 50 ? 20 : 10,
            tip: (x: number) => `WPM 差 ${x > 0 ? '+' : ''}${x}`,
            legend: false,
            animate: false,
            snapX: true,
            hollowBelow: 3,
            labelOf: (i: any) => ` ${i.dataset.label}　${i.raw.y.toFixed(0)}%（${i.raw.c.n} 場）`,
            emptyText: lines.length ? undefined : '沒有資料',
          }),
        );
      }
    };
    if (ids.privateSwitch) document.getElementById(`${id}-priv`)!.addEventListener('change', render);
    if (ids.flip) document.getElementById(`${id}-flip`)!.addEventListener('change', render);
    render();
  };
  const pairCounts = (names: [string, string][]) => {
    const m = new Map<string, number>();
    for (const [x, y] of names) {
      const k = [x, y].sort().join('/');
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join(' · ');
  };
  // tab 1: every match seen from both sides, so the same weapon against itself is always 50 %
  {
    const H: { wa: string; wb: string; wpmA: number; wpmB: number; score: number; priv: boolean }[] = D.hvh;
    // v2.33.7: private rooms included (a switch leaves them out)
    drawSix(
      $('hvh'),
      H.flatMap((m) => [
        { me: m.wa, opp: m.wb, d: m.wpmA - m.wpmB, s: m.score, priv: m.priv },
        { me: m.wb, opp: m.wa, d: m.wpmB - m.wpmA, s: 1 - m.score, priv: m.priv },
      ]),
      (rs) => {
        const n = rs.length / 2;
        const pc = pairCounts(rs.filter((_, i) => i % 2 === 0).map((r) => [r.me, r.opp]));
        return `共 <b>${n}</b> 場兩位真人的 duel${n ? `：${pc}` : ''}`;
      },
      '橫軸是「我的 WPM − 對手的 WPM」(每 10 一格，WPM 是各自這場量到的)；陰影是 Wilson 95% 區間，空心點是場數少於 3 的 (很不準)，hover 看場數。只算兩邊都打了 30 個按鍵以上的場 (按鍵太少時量到的 WPM 沒有意義)，也不算有人大部分時間沒在打的場 (整場的打字速度 wpm_raw 不到這場 WPM 的一半；這種場 WPM 很高也會輸) 和自訂單字表的場：真人對決公開與私人共 ' + D.excludedIdle.hvh + ' 場不算。每場從兩邊各算一次，所以同武器對打一定是 50%。真人只有這麼多場，場數少的點很不準，也混著玩家本身的強弱。私人房也算 (上面可以取消)。',
      { avg: '我的勝率', opp: (w) => `對手是 <span class="w-${w}">${w}</span>，我的勝率`, skipSame: true, privateSwitch: true, twoSided: true },
    );
  }
  // tab 2: one human against one bot (the human's side only)
  {
    const V: { wh: string; wbot: string; wpmH: number; wpmBot: number; score: number; priv: boolean }[] = D.hvb;
    drawSix(
      $('hvb'),
      V.map((m) => ({ me: m.wh, opp: m.wbot, d: m.wpmH - m.wpmBot, s: m.score, priv: m.priv })),
      (rs) => `共 <b>${rs.length}</b> 場真人對機器人的 duel${rs.length ? ` (真人的武器 / 機器人的武器)：${pairCounts(rs.map((r) => [r.me, r.opp]))}` : ''}`,
      '「我」是真人，對手是機器人 (切到「機器人的勝率」時反過來：線是機器人的武器、每張圖是真人的一種武器，橫軸變成「機器人的 WPM − 真人的 WPM」)；橫軸是「真人的 WPM − 機器人的 WPM」(各自這場量到的)，陰影是 Wilson 95% 區間，空心點是場數少於 3 的 (很不準)，hover 看場數。只算兩邊都打了 30 個按鍵以上的場 (按鍵太少時量到的 WPM 沒有意義)，也不算真人大部分時間沒在打的場 (整場的打字速度 wpm_raw 不到這場 WPM 的一半) 和自訂單字表的場：人機對決公開與私人共 ' + D.excludedIdle.hvb + ' 場不算。這裡只看真人那一邊，同武器對打不一定是 50%。私人房裡機器人的武器和速度是房主選的，不是配對補位的。',
      {
        avg: '真人的勝率',
        opp: (w) => `對手是機器人 <span class="w-${w}">${w}</span>，真人的勝率`,
        privateSwitch: true,
        mine: '真人的武器',
        x: '真人的 WPM − 機器人的 WPM',
        flip: { button: ['真人的勝率', '機器人的勝率'], avg: '機器人的勝率', opp: (w) => `對手是真人 <span class="w-${w}">${w}</span>，機器人的勝率`, mine: '機器人的武器', x: '機器人的 WPM − 真人的 WPM' },
      },
    );
  }

  // ---- 2 balance overview (v2.33.5: drawn again when the set-up picker changes)
  // the WPM x axis: a tick every 5 WPM (evenly spaced), from the multiple of 5 just under the lowest tier to the one just over the highest
  const wpmRange = (xs: number[]): [number, number] => [Math.floor((Math.min(...xs) - 1) / 5) * 5, Math.ceil((Math.max(...xs) + 1) / 5) * 5];
  const ladderAxis = (series: { cells: any[] }[]) => {
    const xs = series.flatMap((x) => x.cells.map((c: any) => c.wpmA as number));
    return xs.length ? { xRange: wpmRange(xs) } : {};
  };
  // v2.33.6: the grid run's own blocks, drawn for the 機器人 tab and the 遊戲版本 tab
  // per weapon: each other weapon's win % against it, and each weapon against all the others (the tab without a surface run)
  const gridCharts = (host: HTMLElement, pairs: any[]) => {
    const g = document.createElement('div');
    g.className = 'grid3';
    host.appendChild(g);
    // One chart per weapon w: each other weapon's win % against w, a line per weapon in that weapon's own colour.
    for (const w of WEAPONS3) {
      const series = WEAPONS3.filter((o) => o !== w).flatMap((o) => {
        const cells = weaponVs(pairs, o, w);
        return cells ? [{ label: o, colour: WC[o]!, cells }] : [];
      });
      if (!series.length) continue;
      const box = document.createElement('div');
      box.innerHTML = `<h3>各武器對 <span class="w-${w}">${w}</span> 的勝率</h3><div class="chart"><canvas></canvas></div>`;
      g.appendChild(box);
      balanceChart(box.querySelector('canvas')!, series, [], [0, 100], `勝率 %（對 ${w}）`, 2.5, true, ladderAxis(series));
    }
    host.insertAdjacentHTML('beforeend', '<p class="small muted">橫軸是機器人實際打出來的 WPM (每一格自己的實測值，65 以上比設定慢)，所以不同線同一階的點會有一點點左右差；設定值在 hover 的說明裡，也是下面表格的欄。</p>');
  // each weapon against all the others at every WPM tier (mean over the opponents, equal weight)
  {
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const tierSet = [...new Set<number>(pairs.flatMap((q: any) => q.cells.map((c: any) => c.wpmA)))].sort((x, y) => x - y);
    const lines = WEAPONS3.map((w) => {
      const vs = WEAPONS3.filter((o) => o !== w).map((o) => weaponVs(pairs, w, o)).filter((x): x is any[] => !!x);
      const cells = tierSet.flatMap((tier) => {
        const cs = vs.map((v) => v.find((c: any) => c.wpmA === tier)).filter((c: any) => c && isFinite(c.p));
        if (!cs.length) return [];
        const ms = cs.map((c: any) => c.wpmMeasured).filter((v: any) => v != null);
        return [{ wpmA: tier, wpmMeasured: ms.length ? mean(ms) : undefined, p: mean(cs.map((c: any) => c.p)), lo: NaN, hi: NaN }];
      });
      return { label: w, colour: WC[w]!, cells, band: false };
    }).filter((s) => s.cells.length);
    if (lines.length) {
      const box = document.createElement('div');
      box.innerHTML = `<h3>各武器對全部對手的平均勝率</h3><p class="small">每一階 WPM，一把武器對其他所有武器的勝率取平均 (各對手等權)。越靠近 50 % 越平衡；hover 看每把武器在那一階的數字。</p><div class="chart" style="height:320px"><canvas></canvas></div>`;
      const g1 = document.createElement('div');
      g1.className = 'grid3';
      host.appendChild(g1);
      g1.appendChild(box);
      balanceChart(box.querySelector('canvas')!, lines, [], [0, 100], '對其他武器的平均勝率 %', 3.5, true, ladderAxis(lines));
    }
  }
  };
  // 三色格子 and the weapon-vs-weapon matrix
  const gridTables = (gridHost: HTMLElement, pairs: any[], verdict: any) => {
  // The grid run's tables (三色格子 and the weapon-vs-weapon matrix) are their own block, under the overview charts.
  // v2.19.4: the columns are the main run's own tiers (a WPMS= run has other tiers), else the ladder.
  const tiers = [...new Set<number>(verdict.pairs.flatMap((pv: any) => pv.cells.map((c: any) => c.wpmA)))].sort((x, y) => x - y);
  const ladder = tiers.length ? tiers : D.targets.ladder;
  const T = D.targets;
  let t =
    `<h3>三色格子（v2.14：只看點估計）</h3>` +
    `<p class="small">A 勝率 ${T.green[0]}–${T.green[1]} % 綠；${T.yellow[0]}–${T.green[0]} 或 ${T.green[1]}–${T.yellow[1]} % 黃；${T.yellow[0]} 以下或 ${T.yellow[1]} 以上紅。所有層都上色；正式平衡標準待定。` +
    `hover 看 wins/games 與 Wilson 95% 帶。加權平均只供參考。曲線圖的虛線 = ${T.green[0]}/${T.green[1]}（綠）與 ${T.yellow[0]}/${T.yellow[1]}（黃）。</p>` +
    `<div class="tbl"><table><tr><th>pair</th>${ladder.map((w: number) => `<th>${w}</th>`).join('')}<th>紅/黃/綠</th><th>加權平均</th></tr>`;
  for (const pv of verdict.pairs) {
    t += `<tr><td>${pv.weaponA}/${pv.weaponB}</td>`;
    for (const w of ladder) {
      const c = pv.cells.find((x: any) => x.wpmA === w);
      if (!c) {
        t += '<td></td>';
        continue;
      }
      t += `<td class="${c.colour}" title="${c.winsA}/${c.decided} decided (draws ${c.draws}); Wilson 95% ${c.lo.toFixed(1)}–${c.hi.toFixed(1)}">${c.p.toFixed(1)}</td>`;
    }
    t += `<td>${pv.red}/${pv.yellow}/${pv.green}</td><td>${f1(pv.weightedMean)}</td></tr>`;
  }
  // v2.21.2: the bots' measured wpm per tier (mean over the pairs), next to the set value of the column.
  const measured = (w: number) => {
    const ms = verdict.pairs.flatMap((pv: any) => pv.cells.filter((c: any) => c.wpmA === w && c.wpmMeasured != null).map((c: any) => c.wpmMeasured));
    return ms.length ? ms.reduce((s: number, x: number) => s + x, 0) / ms.length : null;
  };
  t += `<tr><td class="muted">實測 WPM</td>${ladder.map((w: number) => `<td class="muted">${f1(measured(w))}</td>`).join('')}<td></td><td></td></tr>`;
  t += '</table></div>';
  const wl = verdict.pairs.map((pv: any) => `${pv.weaponA}/${pv.weaponB} ${f1(pv.weightedMean)}%`).join(' · ');
  t += `<p class="small">加權平均（${esc(T.weightsSource)}，只供參考）：${wl}</p>`;
  const tbl = document.createElement('div');
  tbl.innerHTML = t;
  gridHost.appendChild(tbl);
  // Every weapon against every weapon in one table: the row weapon's win % against the column weapon, averaged over the
  // run's WPM tiers (each tier counts the same), coloured with the same thresholds; the last column averages the row.
  const colourOf = (p: number) => (p >= T.green[0] && p <= T.green[1] ? 'green' : p >= T.yellow[0] && p <= T.yellow[1] ? 'yellow' : 'red');
  const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const weighted = (w: string, o: string) => {
    const pv = verdict.pairs.find((q: any) => (q.weaponA === w && q.weaponB === o) || (q.weaponA === o && q.weaponB === w));
    return pv ? (pv.weaponA === w ? pv.weightedMean : 100 - pv.weightedMean) : null;
  };
  let m =
    `<h3>武器對武器平均勝率（所有 WPM 階的平均）</h3>` +
    `<p class="small">格子 = 列的武器對欄的武器，在每一階 WPM 的勝率取平均（各階等權），顏色用同一組門檻；hover 看最低–最高與加權平均。最右欄是該武器對所有其他武器的平均。</p>` +
    `<div class="tbl"><table><tr><th>列 vs 欄</th>${WEAPONS3.map((o) => `<th><span class="w-${o}">${o}</span></th>`).join('')}<th>對全部平均</th></tr>`;
  for (const w of WEAPONS3) {
    const means: number[] = [];
    m += `<tr><td><span class="w-${w}">${w}</span></td>`;
    for (const o of WEAPONS3) {
      if (o === w) {
        m += '<td class="muted">—</td>';
        continue;
      }
      const cells = weaponVs(pairs, w, o);
      if (!cells || !cells.length) {
        m += '<td></td>';
        continue;
      }
      const ps = cells.map((c: any) => c.p as number);
      const mean = avg(ps);
      means.push(mean);
      m += `<td class="${colourOf(mean)}" title="${cells.length} 階，最低 ${Math.min(...ps).toFixed(1)}、最高 ${Math.max(...ps).toFixed(1)}；加權平均 ${f1(weighted(w, o))}">${mean.toFixed(1)}</td>`;
    }
    m += means.length ? `<td class="${colourOf(avg(means))}"><b>${avg(means).toFixed(1)}</b></td></tr>` : '<td></td></tr>';
  }
  m += '</table></div>';
  const avgTbl = document.createElement('div');
  avgTbl.innerHTML = m;
  gridHost.appendChild(avgTbl);
  };
  // The balance overview (v2.33.5): a "my WPM" picker and the opponent's WPM on the x axis, from a surface run (`weapons[mine]
  // [theirs][my wpm][their wpm]`). sameOnly (v2.33.6, a grid run: equal speeds only): the picker stays on 同對手, hidden.
  const overview = (host: HTMLElement, SF: any, sameOnly = false) => {
    const box = document.createElement('div');
    box.innerHTML =
      `<div class="mine-bar"><div class="mine-slider"${sameOnly ? ' style="display:none"' : ''}><span>我的 WPM</span>` +
      `<input type="range" min="0" max="${SF.wpms.length}" step="1" value="0" aria-label="我的 WPM"><span class="mine-wpm"></span></div></div>` +
      `<div class="mine-legend"><span class="muted">我的武器</span>${WEAPONS3.map((o) => `<span data-w="${o}" title="點一下拿掉／加回這把武器"><i style="background:${WC[o]}"></i>${o}</span>`).join('')}${sameOnly ? '' : '<span class="muted">虛線 = 同武器</span>'}</div>` +
      `<div class="grid3 mine-charts"></div>` +
      ``;
    host.appendChild(box);
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    // v2.33.5: my WPM is picked and the x axis is the opponent's (it was the other way round).
    // stop 0 = 同對手 (both sides at the same WPM); stop k = my WPM is wpms[k - 1]
    let same = true;
    let stop = 0;
    let mineCharts: { kind: string; chart: any; cell: HTMLElement }[] = [];
    // The weapons in play (the legend toggles them): 'avg' is against the mean of the others still on, and an off weapon's
    // line and its own chart are hidden. At least two stay on.
    const on = new Set<string>(WEAPONS3);
    const slider = box.querySelector('.mine-slider input') as HTMLInputElement;
    // The lines of one chart at index i (my WPM; x = the opponent's, index j): 'avg' = each weapon against the mean of the
    // others; else each weapon against that base weapon. weapons[mine][theirs][my wpm][their wpm].
    const mineSeries = (kind: string, i: number) =>
      kind === 'avg'
        ? WEAPONS3.map((w) => ({
            label: w,
            colour: WC[w]!,
            band: false,
            cells: SF.wpms.map((x: number, j: number) => {
              const ps = WEAPONS3.filter((o) => o !== w && on.has(o)).map((o) => SF.weapons[w]?.[o]?.[same ? j : i]?.[j]).filter((v: any) => v != null && isFinite(v));
              return { wpmA: x, p: ps.length ? mean(ps as number[]) : NaN, lo: NaN, hi: NaN };
            }),
          }))
        : WEAPONS3.map((o) => ({
            label: o === kind ? `${o}（同武器）` : o,
            colour: WC[o]!,
            dash: o === kind ? [5, 4] : undefined,
            band: false,
            cells: SF.wpms.map((x: number, j: number) => ({ wpmA: x, p: SF.weapons[o]?.[kind]?.[same ? j : i]?.[j] ?? NaN, lo: NaN, hi: NaN })),
          }));
    // The charts are built once; picking another WPM only swaps their data (nothing is rebuilt, so nothing flickers or jumps).
    const sync: { x: number | null; charts: any[] } = { x: null, charts: [] };
    const buildMine = () => {
      mineCharts.forEach((c) => c.chart.destroy());
      mineCharts = [];
      sync.x = null;
      sync.charts = [];
      const g2 = box.querySelector('.mine-charts') as HTMLElement;
      g2.innerHTML = '';
      for (const kind of ['avg', ...WEAPONS3]) {
        const cell = document.createElement('div');
        cell.innerHTML = `<h3>${kind === 'avg' ? '我的勝率' : `對手是 <span class="w-${kind}">${kind}</span>，我的勝率`}</h3><div class="chart" style="height:260px"><canvas></canvas></div>`;
        g2.appendChild(cell);
        // The title sits over the plot area (not the whole canvas), so it lines up with the x axis title below.
        const h3 = cell.querySelector('h3') as HTMLElement;
        const alignTitle = (c: any) => {
          h3.style.marginLeft = `${c.chartArea.left}px`;
          h3.style.width = `${c.chartArea.right - c.chartArea.left}px`;
        };
        const axis = { xRange: wpmRange(SF.wpms), title: '對手的 WPM', tip: (x: number) => (same ? `雙方 ${x} WPM` : `對手 ${x} WPM`), legend: false, animate: false, onLayout: alignTitle, markX: () => (same ? null : SF.wpms[stop - 1]), yTags: true, sync };
        const yTitle = kind === 'avg' ? '平均勝率' : '勝率';
        const chart = balanceChart(cell.querySelector('canvas')!, mineSeries(kind, 0), [], [0, 100], yTitle, 3, true, axis);
        mineCharts.push({ kind, chart, cell });
        sync.charts.push(chart);
        // leaving a chart clears the mark everywhere (mouseout does not always reach onHover)
        chart.canvas.addEventListener('mouseleave', () => {
          sync.x = null;
          for (const ch of sync.charts) ch.draw();
        });
      }
      refreshMine();
    };
    const refreshMine = () => {
      same = stop === 0;
      const i = same ? 0 : stop - 1;
      (box.querySelector('.mine-wpm') as HTMLElement).textContent = same ? '同對手' : String(SF.wpms[i]);
      for (const { kind, chart, cell } of mineCharts) {
        cell.style.display = kind === 'avg' || on.has(kind) ? '' : 'none';
        const series = mineSeries(kind, i);
        chart.data.datasets.forEach((d: any, k: number) => {
          d.data = on.has(WEAPONS3[k]!) ? series[k]!.cells.filter((c: any) => isFinite(c.p)).map((c: any) => ({ x: c.wpmMeasured ?? c.wpmA, y: c.p, c })) : [];
        });
        chart.update('none');
      }
    };
    slider.addEventListener('input', () => {
      stop = +slider.value;
      refreshMine();
    });
    box.querySelectorAll<HTMLElement>('.mine-legend [data-w]').forEach((el) =>
      el.addEventListener('click', () => {
        const w = el.dataset.w!;
        if (on.has(w)) {
          if (on.size <= 2) return;
          on.delete(w);
        } else on.add(w);
        el.classList.toggle('off', !on.has(w));
        refreshMine();
      }),
    );
    buildMine();
  };
  // a grid run as an overview's data: only the equal-speed diagonal
  const gridAsSurface = (pairs: any[]) => {
    const wpms = [...new Set<number>(pairs.flatMap((q: any) => q.cells.map((c: any) => c.wpmA)))].sort((x, y) => x - y);
    const weapons: any = {};
    for (const w of WEAPONS3) {
      weapons[w] = {};
      for (const o of WEAPONS3) {
        const cells = w === o ? null : weaponVs(pairs, w, o);
        weapons[w][o] = wpms.map((_, i) => wpms.map((x, j) => (i === j ? (cells?.find((c: any) => c.wpmA === x)?.p ?? null) : null)));
      }
    }
    return { wpms, weapons };
  };
  const drawBal = () => {
    const host = $('bal');
    // Every weapon against every weapon (surface run): a my-WPM picker, or both sides at the same WPM.
    const SFS: any[] = D.surfaces;
    const SF = SFS[0];
    tools(host, SF ? runLine(SF.run) : '這個設定還沒有平衡總覽的資料（surface：每個速度對每個速度）', SF ? null : 'surface', '約 3–6 分鐘');
    tools($('balGrid'), D.main ? runLine(D.main) : '這個設定還沒有三色格子的資料（grid：同速）', D.main ? null : 'grid', '約 30 秒');
    if (SF) overview(host, SF);
    if (!D.balance.length) $('balGrid').insertAdjacentHTML('beforeend', none());
    else {
      if (!SF) gridCharts(host, D.balance);
      gridTables($('balGrid'), D.balance, D.verdict);
    }
  };
  drawBal();

  // ---- 3 compare (v2.33.5): this set-up against any other grid runs (several at once), and how human each one plays
  const likeOf = (id: string) => {
    for (const run of D.likeness as any[]) for (const p of run.profiles) if ((p.setup ?? p.id) === id) return { run, p };
    return null;
  };
  const scoreCls = (v: number) => (!isFinite(v) ? '' : v >= 80 ? 'green' : v >= 50 ? 'yellow' : 'red');
  const aucCls = (v: number) => (v <= 0.6 ? 'green' : v <= 0.75 ? 'yellow' : 'red');
  const swatch = (c: string) => `<i class="sw" style="background:${c}"></i>`;
  // v2.33.5: the model's one number (older results have no `total`): the mean of 身體, 比例, 結果, 時機 and 分辨 on 0–100
  const totalOf = (p: any) =>
    p.total ?? (p.layers.body + p.layers.decision + p.layers.outcome + Math.max(0, Math.min(100, p.decision.score)) + Math.max(0, Math.min(100, 100 * (1 - (p.auc - 0.5) / 0.5)))) / 5;
  // a 95 % interval under the number (scores capped to 0–100 for display)
  const ciTxt = (c: [number, number] | undefined, d = 0) =>
    !c ? '' : !d && c[1] < 0 ? '<span class="ci">&lt; 0</span>' : `<span class="ci">${d ? c[0].toFixed(d) : c[0] < 0 ? '&lt; 0' : Math.round(c[0])}–${d ? c[1].toFixed(d) : Math.round(Math.min(100, c[1]))}</span>`;
  const PAL = ['#7a5af8', '#e04f5f', '#12b76a', '#f79009', '#2e90fa', '#ee46bc', '#0e9384', '#a15c07'];
  const CUR = '#101828';
  // each weapon's equal-speed win % against the other four, per WPM tier (the 比較 block and the 遊戲版本 tab)
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const avgLine = (pairs: any[], w: string) => {
    const vs = WEAPONS3.filter((o) => o !== w).map((o) => weaponVs(pairs, w, o)).filter((v): v is any[] => !!v);
    const tiers = [...new Set<number>(pairs.flatMap((q: any) => q.cells.map((c: any) => c.wpmA)))].sort((a, b) => a - b);
    return tiers.flatMap((tier) => {
      const cs = vs.map((v) => v.find((c: any) => c.wpmA === tier)).filter((c: any) => c && isFinite(c.p));
      return cs.length ? [{ wpmA: tier, p: mean(cs.map((c: any) => c.p)), lo: NaN, hi: NaN }] : [];
    });
  };
  const drawCmp = () => {
    const host = $('cmp');
    const main = D.main;
    // v2.33.6: one row per profile of the report (its place in the list = its colour; the current one dark, ticked, fixed).
    // v2.33.4: the game is always the live one: each profile's newest run of it (no version pickers)
    const runsOf = (id: string) => (D.runs as any[]).filter((r) => r.info.setup === id);
    const verLabel = (r: any) => `${r.note && r.note !== setupLabel(r.setup) ? `${esc(r.note)} · ` : ''}版本 ${esc(r.version)} · ${esc(when(r.startedAt))}`;
    const profs = (D.setups as any[]).map((s, i) => ({ id: s.id as string, cur: s.id === D.setup, colour: s.id === D.setup ? CUR : PAL[i % PAL.length]!, runs: runsOf(s.id) }));
    host.insertAdjacentHTML(
      'beforeend',
      `<p class="small">勾選要一起比較的 profile（可以多選），都是在線上版本的遊戲上跑的；顏色固定，圖上的線跟這裡的色塊一樣。</p>` +
        `<div class="cmp-pick small">` +
        profs
          .map((p) => {
            const sel = p.runs.length ? `<span class="muted">${verLabel(p.runs[0].info)}</span>` : '<span class="muted">還沒有 grid 的資料</span>';
            return `<label><input type="checkbox" data-p="${esc(p.id)}" checked${p.cur ? ' disabled' : ''}> ${swatch(p.colour)}${esc(setupLabel(p.id))}${p.cur ? '（目前的設定）' : ''}</label> ${sel}`;
          })
          .map((row) => `<div class="cmp-row">${row}</div>`)
          .join('') +
        `</div>` +
        `<h3>每把武器對其他四把的同速平均勝率</h3><div class="grid3" id="cmpCharts"></div><h3>像不像真人</h3><div id="cmpLikeTools"></div><div class="tbl" id="cmpLike"></div><div id="cmpLikeNote"></div><div class="tbl" id="cmpLikeDetail"></div>`,
    );
    const x0 = likeOf(D.setup);
    if (!cur()?.twoProfiles && !x0) tools($('cmpLikeTools'), '目前的設定還沒有「像不像真人」的資料', 'likeness', '約 10 秒');
    let charts: any[] = [];
    const draw = () => {
      charts.forEach((c) => c.destroy());
      charts = [];
      const picked = profs
        .filter((p) => host.querySelector<HTMLInputElement>(`.cmp-pick input[data-p="${p.id}"]`)?.checked)
        .map((p) => ({ ...p, r: p.runs[0] as any }));
      const g = $('cmpCharts');
      g.innerHTML = '';
      if (main) {
        for (const w of WEAPONS3) {
          const series = picked
            .filter((p) => p.r)
            .map((p) => ({ label: `${setupLabel(p.id)} ${p.r.info.version}`, colour: p.colour, ...(p.cur ? {} : { dash: [5, 4] }), cells: avgLine(p.r.pairs, w), band: false }))
            .filter((x) => x.cells.length);
          const box = document.createElement('div');
          box.innerHTML = `<h3><span class="w-${w}">${w}</span></h3><div class="chart"><canvas></canvas></div>`;
          g.appendChild(box);
          charts.push(balanceChart(box.querySelector('canvas')!, series, [], [0, 100], '平均勝率 %', 2.5, true, { title: 'WPM', legend: false, ...ladderAxis(series) }));
        }
      } else g.innerHTML = '<p class="small muted">目前的設定還沒有 grid 的資料（上面的三色格子可以執行）</p>';
      // likeness: the current set-up and every ticked run's set-up (once each), newest result of each
      const rows = picked.map((p) => ({ id: p.id, colour: p.colour, x: likeOf(p.id) }));
      $('cmpLike').innerHTML =
        '<table><tr><th>設定</th><th>總分</th><th>身體</th><th>比例</th><th>結果</th><th>時機</th><th>分辨</th><th>最容易露餡</th><th>資料</th></tr>' +
        rows
          .map(({ id, colour, x }) =>
            !x
              ? `<tr><td>${swatch(colour)}${esc(setupLabel(id))}</td><td colspan="8" class="muted" style="text-align:left">${D.setups.find((s: any) => s.id === id)?.twoProfiles ? '兩個 profile 對打，沒有這個分數' : '還沒有資料'}</td></tr>`
              : `<tr><td>${swatch(colour)}${esc(setupLabel(id))}</td>` +
                `<td class="${scoreCls(totalOf(x.p))}"><b>${Math.round(totalOf(x.p))}</b>${ciTxt(x.p.ci?.total)}</td>` +
                ['body', 'decision', 'outcome'].map((k) => `<td class="${scoreCls(x.p.layers[k])}">${Math.round(x.p.layers[k])}${ciTxt(x.p.ci?.[k])}</td>`).join('') +
                `<td class="${scoreCls(x.p.decision.score)}">${x.p.decision.score < 0 ? '&lt; 0' : Math.round(Math.min(100, x.p.decision.score))}${ciTxt(x.p.ci?.timing)}</td>` +
                `<td class="${aucCls(x.p.auc)}">${x.p.auc.toFixed(2)}${ciTxt(x.p.ci?.auc, 2)}</td>` +
                `<td class="small">${x.p.top.slice(0, 3).map((t: any) => `${esc(t.label)}（${t.dir}）`).join('、')}</td>` +
                `<td class="small muted">真人 ${x.run.matches} 場、${(x.run.players ?? []).length} 位玩家 · 版本 ${esc(x.run.version)} · ${esc(when(x.run.at))} · 重播 ${x.run.K} 次</td></tr>`,
          )
          .join('') +
        '</table>';
      // v2.35.0: scores from different real-player data (another snapshot: other matches, other players) do not compare
      const basisOf = (x: any) => `${x.run.matches}|${(x.run.players ?? []).join(',')}|${x.run.minVersion ?? ''}`;
      const bases = [...new Set(rows.filter((r) => r.x).map((r) => basisOf(r.x)))];
      if (bases.length > 1)
        $('cmpLike').insertAdjacentHTML(
          'afterbegin',
          `<p class="small" style="color:var(--res-down)">這幾個分數用的真人資料不同 (見最後一欄的場數和玩家數)，不能直接比：真人的基準變了，同一個機器人的分數也會變。在同一份資料上重跑一次再比。</p>`,
        );
      const any = rows.find((r) => r.x)?.x;
      $('cmpLikeNote').innerHTML = any
        ? `<ul class="small">` +
          `<li><b>總分</b>：身體、比例、結果、時機、分辨五項的平均（時機截在 0–100；分辨換成 0–100：AUC 0.5 = 100、1 = 0）。</li>` +
          `<li>格子下面的小字是 95% 區間：bootstrap，每位真人的對局連同機器人的重播一起重抽（舊的結果沒有區間）。兩個設定的區間重疊很多時，差距可能只是雜訊。</li>` +
          `<li><b>身體</b>：怎麼打字、等多久（字間停頓、每鍵時間、退格、打錯、對射擊的反應、字打到一半出事時放不放棄）。</li>` +
          `<li><b>比例</b>：傳送、開盾、大招各佔所有動作的幾成，射完再射同一座島的比例（不看當時的狀態）。</li>` +
          `<li><b>結果</b>：勝率、命中率、每分鐘傷害、躲過的比例、局長。</li>` +
          `<li>以上三個：每個指標 z = (機器人 − 真人) / 真人彼此之間的差距，分數 100 × e^(−z²/2)（z = 0 → 100、±1 → 61、±2 → 14），再取平均。</li>` +
          `<li><b>時機</b>：在同樣的狀態下（滿怒、對手被凍、腳下有藤、在島上多久、血量差、武器、對手冰霜層數）選不選真人選的那個動作；0 = 跟只看整體比例一樣、100 = 跟真人自己一樣，負的 = 比只看比例還差。</li>` +
          `<li><b>分辨</b>：用每一場的指標訓練分類器分辨真人和機器人的 AUC；0.5 = 分不出來，越高越容易被認出是機器人。</li>` +
          `<li>資料：每一場真人對局（v${esc(any.run.minVersion)} 以後）讓機器人坐真人的位子重打：同一張字表、真人那場的 WPM 和武器；對手照原本。方法見 docs/SPEC-v2.33.5.md。真人只有幾位時尺很寬，看大方向就好。</li></ul>`
        : '';
      // per metric: one column per set-up with a result
      const withX = rows.filter((r) => r.x);
      if (!withX.length) {
        $('cmpLikeDetail').innerHTML = '';
        return;
      }
      const num = (v: number) => (v == null || !isFinite(v) ? '–' : Math.abs(v) < 1 ? v.toFixed(3) : Math.abs(v) < 20 ? v.toFixed(1) : String(Math.round(v)));
      const zCls = (z: number) => (!isFinite(z) ? '' : Math.abs(z) < 1 ? 'green' : Math.abs(z) < 2 ? 'yellow' : 'red');
      const ref = withX[0]!.x!.run;
      const layerName: Record<string, string> = { body: '身體', decision: '比例', outcome: '結果' };
      let t = `<table><tr><th>指標</th><th>真人（玩家平均，範圍）</th>${withX.map((r) => `<th>${swatch(r.colour)}${esc(setupLabel(r.id))}（z）</th>`).join('')}</tr>`;
      let layer = '';
      for (const m of ref.metrics) {
        if (m.layer !== layer) {
          layer = m.layer;
          t += `<tr><td colspan="${2 + withX.length}" class="muted"><b>${layerName[layer]}</b></td></tr>`;
        }
        const re = ref.real[m.key];
        t += `<tr><td>${esc(m.label)}</td><td>${num(re.mean)}（${num(re.min)}–${num(re.max)}）</td>${withX.map((r) => { const v = r.x!.p.metrics[m.key]; return v ? `<td class="${zCls(v.z)}">${num(v.v)}（${v.z >= 0 ? '+' : ''}${isFinite(v.z) ? v.z.toFixed(1) : '–'}）</td>` : '<td></td>'; }).join('')}</tr>`;
      }
      $('cmpLikeDetail').innerHTML = t + '</table><p class="small muted">綠 |z| &lt; 1（在真人範圍內）、黃 1–2、紅 2 以上。</p>';
    };
    // onchange, not addEventListener: drawCmp runs again on every set-up switch
    host.onchange = (e) => {
      if ((e.target as HTMLElement).closest('.cmp-pick')) draw();
    };
    draw();
  };
  drawCmp();

  // ---- v2.33.6 the 遊戲版本 tab, laid out like the 機器人 tab: the run this page looks at (one of the live bot's grid runs:
  // a game version or a GAME_PATCH try), that run's own blocks, then a comparison against its other runs.
  // v2.33.4: the bot is always the live one (正式版; v2.33.4 `human2x`)
  const GAME_BOT: string = D.liveProfile;
  const drawGame = (pickId?: string) => {
    const prof = GAME_BOT;
    const panel = document.querySelector('.panel[data-panel="game"]')!;
    for (const k of Object.keys(Chart.instances)) {
      const c = Chart.instances[k];
      if (c && panel.contains(c.canvas)) c.destroy();
    }
    for (const sid of ['gameRun', 'gameGrid', 'gameDmg', 'gameCmp']) [...$(sid).children].forEach((ch) => { if (ch.tagName !== 'H2') ch.remove(); });
    const runs = (D.game as any[]).filter((r) => r.info.setup === prof);
    // the bot is said once above the list: a run's name is its game version (a GAME_PATCH try: its note)
    const name = (r: any) => (r.gamePatch ? `試改：${esc(r.note ?? r.gamePatch)}` : `遊戲 v${esc(r.version)}`);
    // default: this profile's newest run of the game as it is
    let cur = runs.findIndex((r) => r.info.id === pickId);
    if (cur < 0) cur = Math.max(0, runs.findIndex((r) => !r.info.gamePatch));
    const run = runs[cur];
    $('gameBar').innerHTML =
      `<div class="game-bot">機器人<b>${esc(setupLabel(prof))}</b></div>` +
      (runs.length
        ? `<div class="game-runs">${runs
            .map((r, i) => {
              // what this version changed, under its name (a GAME_PATCH try shows its own patch instead)
              // and the run's own note (SIM_NOTE), so two runs of one version tell apart
              const note = [r.info.gamePatch ? `試改的內容：${r.info.gamePatch}` : D.gameNotes[r.info.version] ?? '', r.info.gamePatch ? '' : r.info.note ?? ''].filter(Boolean).join('；');
              return `<label class="game-run"><input type="radio" name="gameRunPick" value="${esc(r.info.id)}"${i === cur ? ' checked' : ''}><span class="head"><b>${name(r.info)}</b><span class="when">${esc(when(r.info.startedAt))}</span></span>${note ? `<span class="note">${esc(note)}</span>` : ''}</label>`;
            })
            .join('')}</div>`
        : '') +
      `<p class="game-help">${run?.info.gamePatch ? `試改的內容：<code>${esc(run.info.gamePatch)}</code>。` : ''}下面每個區塊都只顯示這一次 run 的資料；試改武器數字：` +
      `<code>GAME_PATCH='{"vine":{"power":50}}' SIM_NOTE='vine 威力 −10' BOT_PROFILE=${esc(prof)} SETUP=${esc(prof)} npm run balance:grid</code>（見 docs/SPEC-v2.33.6.md）。</p>`;
    $('gameBar').onchange = (e) => {
      const el = e.target as HTMLInputElement;
      if (el.name === 'gameRunPick') drawGame(el.value);
    };
    if (!run) {
      for (const sid of ['gameRun', 'gameGrid', 'gameDmg', 'gameCmp']) $(sid).insertAdjacentHTML('beforeend', '<p class="small muted">正式版還沒有 grid 的資料</p>');
      return;
    }
    $('gameRun').insertAdjacentHTML('beforeend', `<p class="small muted">${runLine(run.info)}</p>`);
    overview($('gameRun'), gridAsSurface(run.pairs), true);
    gridTables($('gameGrid'), run.pairs, run.verdict);
    dmgSimCharts($('gameDmg'), run.damageSim);

    // comparison: this run (dark, ticked, fixed) against the profile's other runs, colours fixed by place
    const host = $('gameCmp');
    const colour = (i: number) => (i === cur ? CUR : PAL[(i < cur ? i : i - 1) % PAL.length]!);
    // ticked at first: the tries (newest 3) when this is the game as it is, else the game as it is; none → the version before
    const tries = runs.map((r, i) => (r.info.gamePatch && i !== cur ? i : -1)).filter((i) => i >= 0).slice(0, 3);
    const plain = runs.findIndex((r, i) => i !== cur && !r.info.gamePatch && (run.info.gamePatch || r.info.version !== run.info.version));
    const on = new Set(run.info.gamePatch ? (plain >= 0 ? [plain] : []) : tries.length ? tries : plain >= 0 ? [plain] : []);
    host.insertAdjacentHTML(
      'beforeend',
      `<p class="small">勾選要一起比較的 run（可以多選）；顏色固定，圖上的線跟這裡的色塊一樣。表上的小字是跟這一頁的 run 的差。</p>` +
        `<div class="cmp-pick small">` +
        runs
          .map((r, i) =>
            i === cur
              ? `<div class="cmp-row"><label><input type="checkbox" checked disabled> ${swatch(CUR)}${name(r.info)}（這一頁）</label><span class="muted">${esc(when(r.info.startedAt))}</span></div>`
              : `<div class="cmp-row"><label><input type="checkbox" data-g="${i}"${on.has(i) ? ' checked' : ''}> ${swatch(colour(i))}${name(r.info)}</label><span class="muted">${esc(when(r.info.startedAt))}</span></div>`,
          )
          .join('') +
        `</div>` +
        `<h3>每把武器的各檔平均勝率</h3><div class="tbl" id="gameTbl"></div>` +
        `<h3>每把武器對其他四把的同速平均勝率</h3><div class="grid3" id="gameCharts"></div>` +
        `<h3>一把武器對每一把武器 <select id="gameOne">${WEAPONS3.map((w) => `<option value="${w}">${w}</option>`).join('')}</select></h3>` +
        `<p class="small">選的武器對每一把武器的同速勝率：顏色是對手，實線是這一頁的 run、虛線是勾選的其他 run。預設是試改動到的那把。</p>` +
        `<div class="mine-legend" id="gameOneLegend"></div><div class="chart" id="gameOneChart" style="height:380px;max-width:760px"><canvas></canvas></div>`,
    );
    {
      const tried = [cur, ...on].map((i) => runs[i]!.info.gamePatch).find((g: string | null) => g);
      const w0 = tried ? Object.keys(JSON.parse(tried))[0] : null;
      if (w0 && WEAPONS3.includes(w0)) ($('gameOne') as HTMLSelectElement).value = w0;
    }
    let charts: any[] = [];
    const tierMean = (pairs: any[], w: string) => {
      const l = avgLine(pairs, w);
      return l.length ? mean(l.map((c: any) => c.p)) : NaN;
    };
    const T = D.targets;
    const band = (p: number) => (!isFinite(p) ? '' : p >= T.green[0] && p <= T.green[1] ? 'green' : p >= T.yellow[0] && p <= T.yellow[1] ? 'yellow' : 'red');
    const draw = () => {
      charts.forEach((c) => c.destroy());
      charts = [];
      const idx = [cur, ...[...host.querySelectorAll<HTMLInputElement>('.cmp-pick input[data-g]:checked')].map((el) => +el.dataset.g!)];
      const bm = Object.fromEntries(WEAPONS3.map((w) => [w, tierMean(run.pairs, w)]));
      let t = `<table><tr><th>run</th>${WEAPONS3.map((w) => `<th><span class="w-${w}">${w}</span></th>`).join('')}<th>試改的內容</th></tr>`;
      for (const i of idx) {
        const r = runs[i]!;
        t += `<tr><td style="text-align:left">${swatch(colour(i))}${name(r.info)}${i === cur ? ' <span class="muted">（這一頁）</span>' : ''}</td>`;
        for (const w of WEAPONS3) {
          const v = tierMean(r.pairs, w);
          const d = v - bm[w]!;
          const dTxt = i === cur || !isFinite(d) ? '' : `<span class="ci${Math.abs(d) <= 3 ? '' : ' strong'}">${d > -0.05 ? '+' : '−'}${Math.abs(d).toFixed(1)}</span>`;
          t += `<td class="${band(v)}">${isFinite(v) ? v.toFixed(1) : '–'}${dTxt}</td>`;
        }
        t += `<td class="small" style="text-align:left">${r.info.gamePatch ? `<code>${esc(r.info.gamePatch)}</code>` : '<span class="muted">沒有（那一版的遊戲）</span>'}</td></tr>`;
      }
      $('gameTbl').innerHTML =
        t +
        '</table><p class="small muted">格子 = 該武器對其他四把的同速勝率，各檔 WPM 等權平均；顏色用平衡的門檻。小字是跟這一頁的 run 的差，3 點以內是灰色（每格 2000 局時兩組實驗差 3 點以內算雜訊）。</p>';
      const g = $('gameCharts');
      g.innerHTML = '';
      for (const w of WEAPONS3) {
        const series = idx
          .map((i) => ({ label: name(runs[i]!.info), colour: colour(i), ...(i === cur ? {} : { dash: [5, 4] }), cells: avgLine(runs[i]!.pairs, w), band: false }))
          .filter((x) => x.cells.length);
        const box = document.createElement('div');
        box.innerHTML = `<h3><span class="w-${w}">${w}</span></h3><div class="chart"><canvas></canvas></div>`;
        g.appendChild(box);
        charts.push(balanceChart(box.querySelector('canvas')!, series, [], [0, 100], '平均勝率 %', 2.5, true, { title: 'WPM', legend: false, ...ladderAxis(series) }));
      }
      // one weapon against each other weapon in one chart: colour = the opponent, line style = the run (this page's solid)
      // (at the set WPM, so the runs line up)
      const one = ($('gameOne') as HTMLSelectElement).value;
      const DASHES = [[6, 4], [2, 3], [10, 3, 2, 3], [1, 5]];
      const styleOf = (k: number) => (k === 0 ? {} : { dash: DASHES[(k - 1) % DASHES.length]! });
      const series = WEAPONS3.filter((o) => o !== one).flatMap((o) =>
        idx.map((i, k) => ({
          label: `對 ${o} · ${name(runs[i]!.info)}`,
          colour: WC[o]!,
          ...styleOf(k),
          band: false,
          cells: (weaponVs(runs[i]!.pairs, one, o) ?? []).map((c: any) => ({ ...c, wpmMeasured: undefined })),
        })),
      ).filter((x) => x.cells.length);
      const line = (k: number) => `<svg width="28" height="8" style="vertical-align:middle;margin-right:6px"><line x1="0" y1="4" x2="28" y2="4" stroke="currentColor" stroke-width="2"${k ? ` stroke-dasharray="${DASHES[(k - 1) % DASHES.length]!.join(' ')}"` : ''}/></svg>`;
      $('gameOneLegend').innerHTML =
        `<span class="muted">對手</span>${WEAPONS3.filter((o) => o !== one).map((o) => `<span><i style="background:${WC[o]}"></i>${o}</span>`).join('')}` +
        `<span class="muted">線</span>${idx.map((i, k) => `<span>${line(k)}${name(runs[i]!.info)}</span>`).join('')}`;
      const c1 = $('gameOneChart').querySelector('canvas')!;
      charts.push(balanceChart(c1, series, [], [0, 100], `${one} 勝率 %`, 2.5, true, { title: 'WPM', legend: false, ...ladderAxis(series) }));
    };
    host.onchange = (e) => {
      const el = e.target as HTMLElement;
      if (el.closest('.cmp-pick') || el.id === 'gameOne') draw();
    };
    draw();
  };

  // ---- the set-up picker at the top of the 機器人 tab: swaps in that set-up's data and draws the tab's blocks again
  {
    const bar = $('setupBar');
    bar.innerHTML =
      `<div class="setup-radios">${(D.setups as any[])
        .map((x) => `<label><input type="radio" name="setupPick" value="${esc(x.id)}"${x.id === D.setup ? ' checked' : ''}> ${esc(x.label)}${x.grid + x.surface + x.likeness ? '' : '<span class="muted">（還沒有資料）</span>'}</label>`)
        .join('')}</div><p class="small muted" id="setupDesc"></p>`;
    const desc = () => {
      const x = D.setups.find((s: any) => s.id === D.setup);
      $('setupDesc').textContent = `${x?.desc ? `${x.desc}。` : ''}下面每個區塊都只顯示這個設定的資料。`;
    };
    desc();
    bar.addEventListener('change', (e) => {
      const el = e.target as HTMLInputElement;
      if (el.name !== 'setupPick') return;
      const id = el.value;
      const v = D.bySetup[id] ?? { main: null, verdict: null, balance: [], surfaces: [], damageSim: [] };
      D.setup = id;
      desc();
      D.main = v.main;
      D.verdict = v.verdict;
      D.balance = v.balance;
      D.surfaces = v.surfaces;
      D.damage.sim = v.damageSim;
      const panel = document.querySelector('.panel[data-panel="bvb"]')!;
      for (const k of Object.keys(Chart.instances)) {
        const c = Chart.instances[k];
        if (c && panel.contains(c.canvas)) c.destroy();
      }
      for (const sid of ['bal', 'balGrid', 'dmg', 'cmp']) {
        const sec = $(sid);
        [...sec.children].forEach((ch) => { if (ch.tagName !== 'H2') ch.remove(); });
      }
      drawBal();
      drawDmgSim();
      drawCmp();
      // the link keeps the choice (a reload or a shared link opens the same set-up); nothing reloads now
      try { history.replaceState(null, '', `${location.pathname}?setup=${encodeURIComponent(id)}#bvb`); } catch (err) {}
    });
  }

  // ---- 3D: one chart per weapon, three translucent layers (one per opponent weapon)
  {
    const host = $('surf');
    const S3 = D.surface;
    if (!S3) host.innerHTML += none() + '<p class="small muted">還沒有 3D 的資料。跑一次 <code>npm run balance:surface</code> (約 1 分鐘)。</p>';
    else {
      host.insertAdjacentHTML(
        'beforeend',
        '<p class="small muted">每把武器一張圖，三層半透明的曲面，每一層是一把對手武器 (顏色是對手的顏色，包含自己打自己)。' +
          'x 是自己的設定 WPM，y 是對手的設定 WPM，高度是勝率 (%)，灰色的平面是 50%。拖曳旋轉、滾輪縮放，點圖例可以隱藏一層。' +
          `資料：run <code>${esc(S3.run.id.slice(0, 8))}</code>，每格 ${S3.run.batches} × ${S3.run.gamesPerBatch} 局。</p>`,
      );
      const wrap = document.createElement('div');
      wrap.className = 'grid3 surfaces';
      host.appendChild(wrap);
      const plots: [string, HTMLElement][] = WEAPONS3.map((w) => {
        const box = document.createElement('div');
        box.innerHTML = `<h3><span class="w-${w}">${w}</span> 的勝率</h3><div class="plot3d"></div>`;
        wrap.appendChild(box);
        return [w, box.querySelector('.plot3d') as HTMLElement];
      });
      let drawn = false;
      const draw = () => {
        if (drawn) return;
        if (!(window as any).Plotly) {
          // served: Plotly comes on first use (body data-plotly); a standalone file has it inlined
          const src = document.body.dataset.plotly;
          if (src && !document.getElementById('plotly')) {
            // until it is here, each chart's box says so (a failed load says to reload)
            const say = (text: string) => plots.forEach(([, el]) => (el.innerHTML = `<div class="none">${text}</div>`));
            say('載入 3D 圖表套件中…');
            const tag = document.createElement('script');
            tag.id = 'plotly';
            // relative to the page as a folder: behind a path (Funnel's /report, no trailing slash) as at the root
            const dir = location.pathname.replace(/\/[^/]*\.[^/]*$/, '/').replace(/\/?$/, '/');
            tag.src = dir + src;
            tag.onload = draw;
            tag.onerror = () => {
              tag.remove();
              say('3D 圖表套件載入失敗，請重新整理');
            };
            document.head.appendChild(tag);
          }
          return;
        }
        drawn = true;
        for (const [w, el] of plots) {
          el.innerHTML = '';
          // Plotly's surface wants z[row = y][column = x]; ours is z[my wpm][their wpm], so x = my wpm is the column.
          const transpose = (m: (number | null)[][]) => S3.wpms.map((_: number, j: number) => S3.wpms.map((__: number, i: number) => m[i]![j]));
          const layers: any[] = WEAPONS3.map((o) => ({
            type: 'surface',
            name: `vs ${o}`,
            x: S3.wpms,
            y: S3.wpms,
            z: transpose(S3.weapons[w][o]),
            showscale: false,
            showlegend: true,
            opacity: 0.45,
            colorscale: [[0, WC[o]!], [1, WC[o]!]],
            lighting: { ambient: 0.9, diffuse: 0.4, specular: 0.05, roughness: 0.9 },
            hovertemplate: `${w} vs ${o}<br>自己 %{x} WPM、對手 %{y} WPM<br>勝率 %{z:.1f}%<extra></extra>`,
          }));
          layers.push({
            type: 'surface',
            name: '50%',
            x: S3.wpms,
            y: S3.wpms,
            z: S3.wpms.map(() => S3.wpms.map(() => 50)),
            showscale: false,
            showlegend: true,
            opacity: 0.18,
            colorscale: [[0, '#667085'], [1, '#667085']],
            hoverinfo: 'skip',
          });
          (window as any).Plotly.newPlot(
            el,
            layers,
            {
              margin: { l: 44, r: 8, t: 0, b: 0 },
              paper_bgcolor: 'rgba(0,0,0,0)',
              legend: { orientation: 'h', y: 1.02, x: 0 },
              scene: {
                xaxis: { title: { text: '自己 WPM' }, tickvals: S3.wpms },
                yaxis: { title: { text: '對手 WPM' }, tickvals: S3.wpms },
                zaxis: { title: { text: '勝率 %' }, range: [0, 100] },
                aspectmode: 'manual',
                aspectratio: { x: 1, y: 1, z: 0.8 },
                // The view from the opposite side (the first one turned half a circle about the z axis): (-x, -y) instead of (x, y).
                camera: { eye: { x: -2.2, y: 2.2, z: 1.2 }, center: { x: 0, y: 0, z: -0.12 } },
              },
            },
            { responsive: true, displaylogo: false },
          );
        }
      };
      // Plotly measures its container, so the charts are drawn when the tab is first shown.
      document.addEventListener('tabshown', (e: any) => {
        if (e.detail === 'surface') draw();
      });
    }
  }

  // v2.29: charts of the 真人 tab, destroyed when the word list changes.
  const humanCharts: any[] = [];
  const track = (c: any) => {
    humanCharts.push(c);
    return c;
  };
  let curList = '';

  // ---- 5 humans vs bots (v2.29: drawn per word list by drawHumans)
  const drawHum = (B: any) => {
    const host = $('hum');
    host.innerHTML = '<h2>真人 vs 機器人</h2>';
    if (!B || !B.matchCount) host.innerHTML += none();
    else {
      const g = document.createElement('div');
      g.className = 'grid3';
      host.appendChild(g);
      for (const hp of B.humans.pairs) {
        const sim = D.balance.find((p: any) => p.key === hp.key);
        const extra: any[] = [];
        for (const w of Object.keys(WC)) {
          const pts = hp.points.filter((q: any) => q.humanWeapon === w);
          if (!pts.length) continue;
          extra.push({
            type: 'scatter',
            label: `真人用 ${w}`,
            data: pts.map((q: any) => ({ x: q.x, y: q.y, tip: `${when(q.at)} human ${q.humanWeapon} ${q.median ? `中位 ${f1(q.x)}（這場 ${f1(q.matchWpm)}）` : f1(q.matchWpm)} WPM ${q.humanResult} vs ${q.opponent}` })),
            backgroundColor: alpha(WC[w]!, 0.75),
            borderColor: '#000',
            pointRadius: 5,
            pointStyle: 'triangle',
          });
        }
        if (hp.aggregate) {
          const a = hp.aggregate;
          extra.push({ label: '真人聚合 band', data: [{ x: a.wpm, y: a.lo }, { x: a.wpm, y: a.hi }], borderColor: '#101828', borderWidth: 3, pointRadius: 0, fill: false, _band: true });
          extra.push({ type: 'scatter', label: `真人聚合（${a.decided} 場）`, data: [{ x: a.wpm, y: a.p, tip: `humans ${a.wins}/${a.decided}: ${a.p.toFixed(1)}% [${a.lo.toFixed(1)}–${a.hi.toFixed(1)}]` }], backgroundColor: '#101828', pointRadius: 7, pointStyle: 'rectRot' });
        }
        const box = document.createElement('div');
        box.innerHTML = `<h3>${hp.key}：模擬線 + 真人 duel（${hp.points.length} 場；y = A 方結果 100/0）</h3><div class="chart"><canvas></canvas></div>`;
        g.appendChild(box);
        track(balanceChart(box.querySelector('canvas')!, sim ? [{ label: `sim ${hp.key}`, colour: WC[hp.weaponA]!, cells: sim.cells }] : [], extra, [-5, 105]));
      }
      // mixed table
      const mx = B.humans.mixed;
      const cell = (c: any) => (c.games ? `${((100 * c.wins) / c.games).toFixed(1)}% (${c.games})` : '–');
      const W = Object.keys(WC);
      let t = `<h3>真人 vs 機器人：各武器勝率（${mx.matches} 場混合對局；括號 = 場數）</h3><div class="tbl"><table><tr><th>side</th>${W.map((w) => `<th class="w-${w}">${w}</th>`).join('')}</tr>`;
      t += `<tr><td>human</td>${W.map((w) => `<td>${cell(mx.human[w])}</td>`).join('')}</tr><tr><td>bot</td>${W.map((w) => `<td>${cell(mx.bot[w])}</td>`).join('')}</tr></table></div>`;
      // behaviour
      const bh = B.humans.behaviour;
      t += `<h3>行為欄：真人 vs 機器人，各自再分武器（calibrate 的行為欄；紅 = 在真人目標區間外，目標是不分武器的那組）</h3>`;
      if (!bh.rows.length) t += none();
      else {
        t += `<div class="tbl"><table><tr><th>group</th><th>rows</th>${bh.columns.map((c: any) => `<th>${esc(c.head)}</th>`).join('')}</tr>`;
        for (const r of bh.rows) {
          t += `<tr><td>${esc(r.group)}</td><td>${r.values.rows}</td>`;
          for (const c of bh.columns) {
            const v = r.values[c.key];
            const tg = bh.targets[c.key];
            const out = tg && isFinite(v) && (v < tg[0] || (tg[1] !== null && v > tg[1]));
            t += `<td class="${out ? 'out' : ''}" title="${tg ? `target ${tg[0]}–${tg[1] ?? '∞'}` : ''}">${fd(v, c.digits)}</td>`;
          }
          t += '</tr>';
        }
        t += `<tr><td class="muted">target</td><td></td>${bh.columns.map((c: any) => {
          const tg = bh.targets[c.key];
          return `<td class="muted">${tg ? `${fd(tg[0], c.digits)}–${tg[1] === null ? '∞' : fd(tg[1], c.digits)}` : ''}</td>`;
        }).join('')}</tr></table></div>`;
      }
      // join: expected vs actual
      const ex = B.humans.expected;
      t += `<h3>真人 duel 對照模擬預期（同武器配對；層 = 最接近玩家跨場中位 WPM 的同速層，不足 3 場用該場 WPM）</h3>`;
      if (!ex.length) t += none();
      else {
        t += `<div class="tbl"><table><tr><th>時間</th><th>真人武器</th><th>對手</th><th>WPM</th><th>跨場中位</th><th>層</th><th>模擬勝率</th><th>結果</th></tr>`;
        for (const r of ex.slice(0, 30)) {
          const sim = r.simDecided ? `${((100 * r.simWins) / r.simDecided).toFixed(1)}%` : '–';
          t += `<tr><td>${when(r.at)}</td><td class="w-${r.weapon}">${r.weapon}</td><td>${r.opponentHuman ? 'human' : `bot ${r.opponentBotWpm ?? ''}`} <span class="w-${r.opponentWeapon}">${r.opponentWeapon}</span></td><td>${f1(r.wpm)}</td><td>${r.x === r.wpm ? '–' : f1(r.x)}</td><td>${r.tier ?? '–'}</td><td>${sim}</td><td>${esc(r.result)}</td></tr>`;
        }
        t += '</table></div>';
      }
      host.insertAdjacentHTML('beforeend', t);
    }
   };

  // ---- 6 damage sources (v2.33.5: one block in each of the 真人對戰 / 人機對戰 / 機器人 tabs; the 機器人 one follows the set-up)
  let drawDmgSim = () => {};
  let dmgSimCharts = (_host: HTMLElement, _damage: any[]) => {};
  {
    const keys: string[] = D.damage.keys;
    const share = (d: Record<string, number>) => {
      const tot = keys.reduce((s, k) => s + (d[k] || 0), 0);
      return keys.map((k) => (tot ? (100 * (d[k] || 0)) / tot : 0));
    };
    const stacked = (canvas: HTMLCanvasElement, labels: string[], rows: Record<string, number>[], xTitle: string) =>
      new Chart(canvas, {
        type: 'bar',
        data: {
          labels,
          datasets: keys.map((k, i) => ({ label: DMG_LABEL[k] ?? k, data: rows.map((r) => share(r)[i]), backgroundColor: dmgColour(k, i), _raw: rows.map((r) => r[k] || 0) })),
        },
        options: {
          scales: { x: { stacked: true, title: { display: true, text: xTitle } }, y: { stacked: true, min: 0, max: 100, title: { display: true, text: '傷害佔比 %' } } },
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: (i: any) => `${i.dataset.label}: ${i.raw.toFixed(1)}%（${Math.round(i.dataset._raw[i.dataIndex])}）` } } },
        },
      });
    // One chart: x = weapon, the weapons that dealt any damage.
    const byWeapon = (box: HTMLElement, title: string, rows: { weapon: string; dmg: Record<string, number> }[]) => {
      const rs = rows.filter((h) => keys.some((k) => h.dmg[k]));
      box.innerHTML = `<h3>${title}</h3>${rs.length ? '<div class="chart"><canvas></canvas></div>' : none()}`;
      if (rs.length) stacked(box.querySelector('canvas')!, rs.map((h) => h.weapon), rs.map((h) => h.dmg), '武器');
    };
    const note = '<p class="small muted">v2.31 以後的 duel（五把武器都在；真人對戰含私人房、不含大部分時間沒在打的場，人機對戰只算公開局），各武器造成的傷害依來源分；hover 看百分比與傷害總數。</p>';
    // one legend per block instead of one per chart
    const dmgLegend = () => `<div class="mine-legend"><span class="muted">傷害來源</span>${keys.map((k, i) => `<span><i style="background:${dmgColour(k, i)}"></i>${esc(DMG_LABEL[k] ?? k)}</span>`).join('')}</div>`;
    {
      const host = $('dmgHvh');
      host.insertAdjacentHTML('beforeend', dmgLegend());
      const g = document.createElement('div');
      g.className = 'grid3';
      host.appendChild(g);
      const box = document.createElement('div');
      g.appendChild(box);
      byWeapon(box, '真人對真人：真人造成的傷害', D.damage.hvh);
      host.insertAdjacentHTML('beforeend', note);
    }
    {
      const host = $('dmgHvb');
      host.insertAdjacentHTML('beforeend', dmgLegend());
      const g = document.createElement('div');
      g.className = 'grid3';
      host.appendChild(g);
      for (const [title, rows] of [['人機對戰：真人造成的傷害', D.damage.hvbHuman], ['人機對戰：機器人造成的傷害', D.damage.hvbBot]] as const) {
        const box = document.createElement('div');
        g.appendChild(box);
        byWeapon(box, title, rows);
      }
      host.insertAdjacentHTML('beforeend', note);
    }
    // a grid run's damage shares per weapon (the 機器人 tab and the 遊戲版本 tab)
    dmgSimCharts = (host: HTMLElement, damage: any[]) => {
      const sims = damage.filter((s: any) => s.tiers.length);
      if (!sims.length) host.insertAdjacentHTML('beforeend', none());
      else {
        host.insertAdjacentHTML('beforeend', dmgLegend());
        const g = document.createElement('div');
        g.className = 'grid3';
        host.appendChild(g);
        for (const s of sims) {
          const box = document.createElement('div');
          box.innerHTML = `<h3><span class="w-${s.weapon}">${s.weapon}</span>（同速格，所有對手合計）</h3><div class="chart"><canvas></canvas></div>`;
          g.appendChild(box);
          stacked(box.querySelector('canvas')!, s.tiers.map((t: any) => String(t.wpm)), s.tiers.map((t: any) => t.dmg), 'WPM');
        }
      }
    };
    drawDmgSim = () => {
      const host = $('dmg');
      tools(host, D.main ? runLine(D.main) : '這個設定還沒有 grid 的資料', D.main ? null : 'grid', '約 30 秒');
      dmgSimCharts(host, D.damage.sim);
    };
    drawDmgSim();
  }
  // opens on the profile of the newest GAME_PATCH try (that is what one comes here to see), else the 機器人 tab's
  drawGame();

  // ---- 7 WPM distribution (v2.29: per word list)
  // the 玩家 tab (its own word-list picker; its chart is not one of the 人機對戰 tab's)
  let wpmChart: any = null;
  let pickPlayer: (cid: string) => void = () => {};
  const drawWpm = (B: any, listPicker = '') => {
    const host = $('wpm');
    host.innerHTML = '<h2>真人 WPM 分佈</h2>' + listPicker;
    wpmChart?.destroy();
    wpmChart = null;
    const H = B ? B.wpm.histogram : [];
    if (!H.length) host.innerHTML += none();
    else {
      const lo = Math.min(H[0].from, 20);
      const hi = Math.max(H[H.length - 1].to, 90);
      const bins: any[] = [];
      for (let f = lo; f < hi; f += 5) bins.push(H.find((b: any) => b.from === f) ?? { from: f, to: f + 5, count: 0 });
      const n = H.reduce((s: number, b: any) => s + b.count, 0);
      const pdf = (x: number) => Math.exp(-((x - 35) ** 2) / (2 * 144)) / (12 * Math.sqrt(2 * Math.PI));
      const box = document.createElement('div');
      box.innerHTML = `<h3>真人 WPM（每列一位玩家一場；寬 5）與權重曲線 ${esc(D.targets.weightsSource)}（按 ${n} 列縮放成期望列數）${H.some((b: any) => b.over) ? '；150 以上合併成一格' : ''}</h3><div class="chart"><canvas></canvas></div>`;
      const g = document.createElement('div');
      g.className = 'grid3';
      host.appendChild(g);
      g.appendChild(box);
      wpmChart = (new Chart(box.querySelector('canvas'), {
        type: 'bar',
        data: {
          labels: bins.map((b) => (b.over ? `${b.from}+` : `${b.from}–${b.to}`)),
          datasets: [
            { type: 'line', label: `權重 ${D.targets.weightsSource}`, data: bins.map((b) => n * 5 * pdf(b.from + 2.5)), borderColor: '#d99a00', pointRadius: 0, tension: 0.3 },
            { label: '真人列數', data: bins.map((b) => b.count), backgroundColor: '#3b5bdb' },
          ],
        },
        options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }, plugins: { legend: { labels: { boxWidth: 12 } } } },
      }));
    }
    const P = B ? B.wpm.players : [];
    // v2.38.2: a checkbox hides the players with no rating (remembered in this browser)
    let t = `<h3>玩家（帳號編號 #n；沒有帳號的對局：瀏覽器 client_hash 前 8 碼）</h3><label class="small"><input type="checkbox" id="wpmRatedOnly"> 只看有 Glicko 的</label>`;
    if (!P.length) t += none();
    else {
      // the sortable columns: click a heading (again: the other way); a player without the value goes last either way
      const sortTh = (label: string, key: string) => `<th class="sortable" data-sort="${key}">${label}<span class="sort-mark"></span></th>`;
      t += `<div class="tbl"><table id="wpmPlayers"><thead><tr><th>玩家</th><th>nick（最近）</th>${sortTh('場數', 'games')}${sortTh('WPM 中位', 'wpm')}${sortTh('Glicko (≈ WPM)', 'rating')}${sortTh('段位（現在）', 'trophies')}${sortTh('勝率', 'winRate')}<th>武器</th>${sortTh('最近一場', 'lastAt')}</tr></thead><tbody>`;
      for (const p of P) {
        const v = { games: p.games, wpm: p.medianWpm, rating: p.rating, trophies: p.trophies, winRate: p.games ? p.wins / p.games : null, lastAt: p.lastAt ? Date.parse(p.lastAt) : null };
        // (data-win-rate → dataset.winRate: attribute names are lower case)
        const data = Object.entries(v).map(([k, x]) => (x == null ? '' : ` data-${k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}="${x}"`)).join('');
        t += `<tr class="pick"${data}${p.who ? ` data-cid="${esc(p.who)}"` : ''}${p.rating == null ? ' data-unrated="1"' : ''}><td><code>${esc(whoLabel(p.who))}</code></td><td>${esc(p.nick)}</td><td>${p.games}</td><td>${f1(p.medianWpm)}</td><td>${p.rating != null ? `${Math.round(p.rating)}${p.ratingWpm != null ? ` <span class="muted small">(${Math.round(p.ratingWpm)})</span>` : ''}` : '<span class="muted">—</span>'}</td><td>${p.rank != null ? `${esc(p.rank)} <span class="muted small">(${p.trophies})</span>` : '<span class="muted">—</span>'}</td><td>${((100 * p.wins) / p.games).toFixed(0)}%</td><td>${p.weapons.map((w: string) => `<span class="w-${w}">${w}</span>`).join(' ')}</td><td>${when(p.lastAt)}</td></tr>`;
      }
      t += '</tbody></table></div>';
    }
    t += '<p class="small muted">點一列看那位玩家最近的對局（下面）；點欄位名稱排序。</p>';
    host.insertAdjacentHTML('beforeend', t);
    // sorting (remembered in this browser): the rows re-ordered in place
    const tbl = host.querySelector('#wpmPlayers') as HTMLTableElement | null;
    if (tbl) {
      const sortBy = (key: string, dir: number, save = true) => {
        const body = tbl.tBodies[0]!;
        const rows = [...body.rows];
        const val = (r: HTMLTableRowElement) => (r.dataset[key] === undefined ? null : Number(r.dataset[key]));
        rows.sort((a, b) => {
          const x = val(a);
          const y = val(b);
          if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
          return (y - x) * dir;
        });
        for (const r of rows) body.appendChild(r);
        tbl.querySelectorAll('th.sortable').forEach((th) => {
          const on = (th as HTMLElement).dataset.sort === key;
          th.classList.toggle('sorted', on);
          (th.querySelector('.sort-mark') as HTMLElement).textContent = on ? (dir > 0 ? ' ▼' : ' ▲') : '';
        });
        if (!save) return;
        try {
          localStorage.setItem('tw-report-players-sort', JSON.stringify({ key, dir }));
        } catch {}
      };
      let cur: { key: string; dir: number } | null = null;
      try {
        cur = JSON.parse(localStorage.getItem('tw-report-players-sort') ?? 'null');
      } catch {}
      tbl.querySelectorAll('th.sortable').forEach((th) =>
        th.addEventListener('click', () => {
          const key = (th as HTMLElement).dataset.sort!;
          cur = { key, dir: cur?.key === key ? -cur.dir : 1 };
          sortBy(cur.key, cur.dir);
        }),
      );
      if (cur && tbl.querySelector(`th[data-sort="${cur.key}"]`)) sortBy(cur.key, cur.dir);
      else {
        // the server's order: most games first (ties: the latest first; the sort is stable, so it stays), marked as such
        cur = { key: 'games', dir: 1 };
        sortBy('games', 1, false);
      }
    }
    host.querySelectorAll('tr[data-cid]').forEach((r) => r.addEventListener('click', () => pickPlayer((r as HTMLElement).dataset.cid!)));
    const only = host.querySelector('#wpmRatedOnly') as HTMLInputElement;
    const apply = () => host.querySelectorAll('tr[data-unrated]').forEach((r) => ((r as HTMLElement).hidden = only.checked));
    try {
      only.checked = localStorage.getItem('tw-report-wpm-rated') === '1';
    } catch {}
    only.addEventListener('change', () => {
      try {
        localStorage.setItem('tw-report-wpm-rated', only.checked ? '1' : '0');
      } catch {}
      apply();
    });
    apply();
  };

  // ---- 8 match list (v2.29: per word list)
  // v2.33.7: heads = the two player columns (人機對局: 玩家 / 機器人)
  // `first`: a client hash whose side goes in the first column (the 玩家 tab); otherwise the human first
  const matTable = (host: HTMLElement, M: any[], heads: [string, string] = ['玩家 A', '玩家 B'], humanWpm = false, first: string | null = null) => {
    if (!M.length) host.innerHTML += none();
    else {
      // v2.33.7: player A (solid line) and B (dashed): the human first in a human-vs-bot match; the HP chart is as wide as the match
      // is long (the longest match of the table gets SPARK_W)
      const SPARK_W = 240;
      const rank = (p: any) => (first !== null && p.cid === first ? 2 : 0) + Number(p.human);
      const order = (m: any) => m.players.map((p: any, i: number) => ({ p, i })).sort((x: any, y: any) => rank(y.p) - rank(x.p));
      const maxDur = Math.max(1, ...M.map((m: any) => Math.max(m.durationMs, m.hpTimeline.at(-1)?.[0] ?? 0)));
      const spark = (m: any) => {
        const Hh = 32;
        const tl = m.hpTimeline;
        if (!tl.length) return '';
        const W = Math.max(12, Math.round((Math.max(m.durationMs, tl[tl.length - 1][0]) / maxDur) * SPARK_W));
        const lines = order(m).map(({ p, i }: any, k: number) => {
          const pts = tl.filter((e: any) => e[i + 1] !== null && e[i + 1] !== undefined).map((e: any) => `${((e[0] / maxDur) * SPARK_W).toFixed(1)},${(Hh - 1 - ((e[i + 1] / D.targets.maxHp) * (Hh - 2))).toFixed(1)}`);
          return `<polyline fill="none" stroke="${WC[p.weapon] ?? '#ccc'}" stroke-width="1.5" ${k === 0 ? '' : 'stroke-dasharray="3 2"'} points="${pts.join(' ')}"/>`;
        });
        return `<svg width="${W}" height="${Hh}" viewBox="0 0 ${W} ${Hh}" style="background:#eef0f5;border-radius:4px;display:block">${lines.join('')}</svg>`;
      };
      // the winner gets a crown; a loss nothing; a draw (D)
      const who = (p: any) => {
        if (!p) return '';
        // the mark always takes the same width, so the names line up with or without a crown
        const mark = p.result === 'win' ? '👑' : p.result === 'draw' ? '<span class="muted" style="font-size:11px">D</span>' : '';
        // v2.36.4: [name] [this match's WPM] [Glicko change] ([rating after] ≈ [the WPM it stands for]); a bot:
        // [its profile's name] [this match's WPM] ([the rating of its set WPM] ≈ [the set WPM])
        const wpm = p.wpm != null ? ` <span class="muted">${Math.round(p.wpm)}</span>` : '';
        let tail = '';
        if (p.human) {
          const d = p.ratingAfter != null && p.ratingBefore != null ? p.ratingAfter - p.ratingBefore : null;
          if (d !== null) tail = ` <span class="small" style="color:${d >= 0 ? 'var(--res-up)' : 'var(--res-down)'}">${d >= 0 ? '+' : '−'}${Math.abs(Math.round(d))}</span><span class="muted small"> (${Math.round(p.ratingAfter)} ≈ ${Math.round(p.ratingWpm)})</span>`;
        } else if (p.botWpm != null) tail = `<span class="muted small"> (${p.botRating} ≈ ${Math.round(p.botWpm)})</span>`;
        const name = p.human ? esc(p.nick) : esc(p.botProfile ? setupLabel(p.botProfile).replace(/（.*?）/g, '') : `bot:${p.bot}`);
        return `<span style="display:inline-block;width:1.5em">${mark}</span><span class="w-${p.weapon}">${name}</span>${wpm}${tail}`;
      };
      let t = `<div class="tbl"><table><tr><th>時間</th><th>版本</th><th>模式</th><th style="text-align:left;padding-left:calc(12px + 1.5em)">${heads[0]} (實線)</th><th style="text-align:left;padding-left:calc(12px + 1.5em)">${heads[1]} (虛線)</th><th>時長</th><th style="text-align:left">HP</th></tr>`;
      const row = (m: any, game: number | null, edge: { start: boolean; end: boolean } = { start: false, end: false }) => {
        const [A, Bp] = order(m).map((x: any) => x.p);
        const mode = game !== null ? `第 ${game} 局` : `${m.ranked ? '排位 ' : ''}${m.mode}`;
        const cls = game === null ? '' : ` class="in-series${edge.start ? ' series-start' : ''}${edge.end ? ' series-end' : ''}"`;
        return `<tr${cls}><td>${when(m.at)}</td><td>${esc(m.version)}</td><td>${m.priv ? '<span class="muted">私人</span> ' : ''}${mode}${m.source !== 'live' ? ` <span class="muted">(${esc(m.source)})</span>` : ''}</td><td style="text-align:left">${who(A)}</td><td style="text-align:left">${who(Bp)}</td><td>${(m.durationMs / 1000).toFixed(0)} s</td><td style="text-align:left">${spark(m)}</td></tr>`;
      };
      // a ranked series' games together (where its first game in the list is), a line down their left (a gap between two series)
      const done = new Set<string>();
      for (const m of M) {
        if (!m.seriesId) {
          t += row(m, null);
          continue;
        }
        if (done.has(m.seriesId)) continue;
        done.add(m.seriesId);
        const games = M.filter((x: any) => x.seriesId === m.seriesId);
        games.forEach((g: any, i: number) => (t += row(g, g.gameNo ?? null, { start: i === 0, end: i === games.length - 1 })));
      }
      t += '</table></div>';
      host.insertAdjacentHTML('beforeend', t);
    }
  };
  const drawMat = (B: any) => {
    const host = $('mat');
    host.innerHTML = '<h2>人機對局（最近 50 場，公開與私人）</h2>';
    matTable(host, B ? B.matches : [], ['玩家', '機器人'], true);
  };

  // ---- v2.33.7 the 真人對戰 tab: how long the duels last, both players' WPM, the latest 50 duels
  {
    const H: any[] = D.hvh;
    // one chart per series, all on the same bins (so the weapons compare with the whole and each other)
    const bars = (hostId: string, width: number, unit: string, series: { title: string; values: number[]; colour: string }[]) => {
      const host = $(hostId);
      const all = series[0]!.values;
      if (!all.length) return void host.insertAdjacentHTML('beforeend', none());
      const lo = Math.floor(Math.min(...all) / width) * width;
      const hi = Math.floor(Math.max(...all) / width) * width;
      const froms: number[] = [];
      for (let f = lo; f <= hi; f += width) froms.push(f);
      const g = document.createElement('div');
      g.className = 'grid3';
      host.appendChild(g);
      for (const { title, values, colour } of series) {
        const sorted = [...values].sort((x, y) => x - y);
        const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
        const box = document.createElement('div');
        box.innerHTML =
          `<h3>${title}（${values.length} 筆${values.length ? `，中位 ${Math.round(q(0.5))}、p10 ${Math.round(q(0.1))}、p90 ${Math.round(q(0.9))}` : ''}）</h3>` +
          `<div class="chart"><canvas></canvas></div>`;
        g.appendChild(box);
        // not track(): those are the word-list charts of the 人機對戰 tab, destroyed when its list changes
        new Chart(box.querySelector('canvas'), {
          type: 'bar',
          data: { labels: froms.map((f) => `${f}–${f + width}`), datasets: [{ label: '場數', data: froms.map((f) => values.filter((v) => v >= f && v < f + width).length), backgroundColor: colour }] },
          options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }, plugins: { legend: { display: false } } },
        });
      }
      host.insertAdjacentHTML('beforeend', `<p class="small muted">每格寬 ${width} ${unit}；六張圖用同一組格子。</p>`);
    };
    // v2.35.0: how long the duels last as the balance overview draws win rates: x = the faster player's WPM (bins of 10; in the
    // surface sims it explains the duel time far better than the mean or the slower one: R² 0.85 / 0.61 / 0.06), y = the
    // mean duel time; 我的平均時間 = my weapon against the other weapons still on, then one chart per opponent weapon. Every duel
    // counts from both sides (a same-weapon duel once). The legend toggles weapons.
    {
      const host = $('hvhDur');
      const BIN = 10;
      const rows = H.flatMap((r) => {
        const x = Math.round(Math.max(r.wpmA, r.wpmB) / BIN) * BIN;
        const sec = r.durMs / 1000;
        // a same-weapon duel once (both sides would be the same point, and its count would double)
        return r.wa === r.wb ? [{ me: r.wa, opp: r.wb, x, sec }] : [{ me: r.wa, opp: r.wb, x, sec }, { me: r.wb, opp: r.wa, x, sec }];
      });
      if (!rows.length) host.insertAdjacentHTML('beforeend', none());
      else {
        const box = document.createElement('div');
        box.innerHTML =
          `<div class="mine-legend"><span class="muted">我的武器</span>${WEAPONS3.map((o) => `<span data-w="${o}" title="點一下拿掉／加回這把武器"><i style="background:${WC[o]}"></i>${o}</span>`).join('')}<span class="muted">虛線 = 同武器</span></div>` +
          `<div class="grid3 mine-charts"></div>` +
          `<p class="small muted">共 ${H.length} 場真人對決 (公開與私人)。橫軸是這場較快那位玩家的 WPM (每 10 一格；一場打多久主要看快的那方，模擬裡它能解釋 85% 的對決時間，平均只有 61%、慢的那方 6%)，縱軸是這一格的對決平均秒數；hover 時點左邊的黑字是場數，空心點是場數少於 3 的 (很不準)。` +
          `每場從兩邊各算一次 (同武器的場只算一次)：「平均時間」是拿這把武器打其他武器的場，標題括號是這張圖所有場的平均與中位數秒數 (點 legend 可以拿掉武器，只算剩下的)，其他圖是對手拿那把武器時。對決最長 3 分鐘。</p>`;
        host.appendChild(box);
        const on = new Set<string>(WEAPONS3);
        const xs = rows.map((r) => r.x);
        const xRange: [number, number] = [Math.min(...xs) - BIN, Math.max(...xs) + BIN];
        const cellsOf = (rs: { x: number; sec: number }[]) => {
          const m = new Map<number, { n: number; s: number }>();
          for (const r of rs) {
            const b = m.get(r.x) ?? { n: 0, s: 0 };
            b.n++;
            b.s += r.sec;
            m.set(r.x, b);
          }
          return [...m.entries()].sort((p, q) => p[0] - q[0]).map(([x, b]) => ({ wpmA: x, p: b.s / b.n, lo: NaN, hi: NaN, n: b.n }));
        };
        const seriesOf = (kind: string) =>
          WEAPONS3.map((w) => ({
            label: kind !== 'avg' && w === kind ? `${w}（同武器）` : w,
            colour: WC[w]!,
            dash: kind !== 'avg' && w === kind ? [5, 4] : undefined,
            band: false,
            cells: !on.has(w) ? [] : cellsOf(rows.filter((r) => r.me === w && (kind === 'avg' ? r.opp !== w && on.has(r.opp) : r.opp === kind))),
          }));
        // one y range for all six charts: the highest cell of any weapon pair
        const yMax = Math.ceil(Math.max(60, ...WEAPONS3.flatMap((w) => WEAPONS3.flatMap((o) => cellsOf(rows.filter((r) => r.me === w && r.opp === o)).map((c) => c.p + 5)))) / 20) * 20;
        let charts: any[] = [];
        const sync: { x: number | null; charts: any[] } = { x: null, charts: [] };
        const draw = () => {
          charts.forEach((c) => c.destroy());
          charts = [];
          sync.x = null;
          sync.charts = [];
          const g2 = box.querySelector('.mine-charts') as HTMLElement;
          g2.innerHTML = '';
          for (const kind of ['avg', ...WEAPONS3.filter((w) => on.has(w))]) {
            // the title ends with the mean and median seconds of every duel the chart draws (the weapons still on)
            const inChart = rows.filter((r) => on.has(r.me) && (kind === 'avg' ? r.opp !== r.me && on.has(r.opp) : r.opp === kind));
            const meanSec = inChart.length ? Math.round(inChart.reduce((t, r) => t + r.sec, 0) / inChart.length) : null;
            const secs = inChart.map((r) => r.sec).sort((p, q) => p - q);
            const h = secs.length >> 1;
            const medSec = secs.length ? Math.round(secs.length % 2 ? secs[h]! : (secs[h - 1]! + secs[h]!) / 2) : null;
            const cell = document.createElement('div');
            cell.innerHTML = `<h3>${kind === 'avg' ? '平均時間' : `對手是 <span class="w-${kind}">${kind}</span>，平均時間`}${meanSec == null ? '' : ` (平均 ${meanSec} 秒、中位數 ${medSec} 秒)`}</h3><div class="chart" style="height:260px"><canvas></canvas></div>`;
            g2.appendChild(cell);
            const h3 = cell.querySelector('h3') as HTMLElement;
            const alignTitle = (c: any) => {
              h3.style.marginLeft = `${c.chartArea.left}px`;
              h3.style.width = `${c.chartArea.right - c.chartArea.left}px`;
            };
            const series = seriesOf(kind);
            const chart = balanceChart(cell.querySelector('canvas')!, series, [], [0, yMax], '平均秒數', 3.5, true, {
              xRange, xStep: BIN, title: '較快那方的 WPM', legend: false, animate: false, onLayout: alignTitle, yTags: true, sync, hollowBelow: 3, guides: false, counts: true,
              // the lines' points sit at different WPMs: hover snaps to the nearest point ('index' pairs points by position)
              snapX: true,
              emptyText: series.some((x) => x.cells.length) ? undefined : '沒有資料',
            });
            charts.push(chart);
            sync.charts.push(chart);
            chart.canvas.addEventListener('mouseleave', () => {
              sync.x = null;
              for (const ch of sync.charts) ch.draw();
            });
          }
        };
        box.querySelectorAll<HTMLElement>('.mine-legend [data-w]').forEach((el) =>
          el.addEventListener('click', () => {
            const w = el.dataset.w!;
            if (on.has(w)) {
              if (on.size <= 2) return;
              on.delete(w);
            } else on.add(w);
            el.classList.toggle('off', !on.has(w));
            draw();
          }),
        );
        draw();
      }
    }
    // a player's WPM goes under the weapon they played
    bars('hvhWpm', 5, 'WPM', [
      { title: '每位玩家的 WPM（每場兩筆）', values: H.flatMap((r) => [r.wpmA, r.wpmB]), colour: '#12b76a' },
      ...WEAPONS3.map((w) => ({ title: `拿 <span class="w-${w}">${w}</span> 的玩家`, values: H.flatMap((r) => [...(r.wa === w ? [r.wpmA] : []), ...(r.wb === w ? [r.wpmB] : [])]), colour: WC[w]! })),
    ]);
    matTable($('hvhMat'), D.hvhMatches);
  }

  // ---- 5–8 (v2.29): the word-list picker of the 真人 tab; switching redraws from D.humansByList (no regeneration)
  {
    const one: any[] = D.wordLists;
    // v2.33.7: 全部單字表 first (the default) when there are several lists
    const lists: any[] = D.humansByList['*']
      ? [{ wordList: '*', matches: one.reduce((a: number, c: any) => a + c.matches, 0), humanMatches: one.reduce((a: number, c: any) => a + c.humanMatches, 0) }, ...one]
      : one;
    // A served page holds 全部單字表 (and the default list) only; the others (null here) come from the server by the page's token,
    // one at a time while the browser is idle, or as soon as a word-list picker is pointed at or opened — so nothing is fetched
    // or parsed in one big block. A pick that has not arrived yet says so, and draws when it does.
    const token = document.body.dataset.token || '';
    const listLoads = new Map<string, Promise<any>>();
    const loadList = (id: string): Promise<any> => {
      if (D.humansByList[id] !== null) return Promise.resolve(D.humansByList[id]);
      let pr = listLoads.get(id);
      if (!pr) {
        pr = fetch(`part?list=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`)
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
          .then((b) => (D.humansByList[id] = b));
        pr.catch(() => listLoads.delete(id));
        listLoads.set(id, pr);
      }
      return pr;
    };
    const idle = (f: () => void) => ((window as any).requestIdleCallback ? (window as any).requestIdleCallback(f, { timeout: 5000 }) : setTimeout(f, 300));
    let warming = false;
    const warm = () => {
      if (warming) return;
      warming = true;
      const step = () => {
        const id = Object.keys(D.humansByList).find((k) => D.humansByList[k] === null && !listLoads.has(k));
        if (!id) return void (warming = false);
        loadList(id).catch(() => {}).finally(() => idle(step));
      };
      idle(step);
    };
    const hot = (el: HTMLElement | null) => {
      if (!el) return;
      for (const ev of ['pointerenter', 'focus', 'pointerdown']) el.addEventListener(ev, warm, { once: true });
    };
    /** `host` shows that list `id` is on its way (or gone: the page is older than the server's data); `redraw` once it is here. */
    const waitFor = (id: string, host: HTMLElement, redraw: () => void, still: () => boolean) => {
      host.querySelector('.lazy-note')?.remove();
      host.insertAdjacentHTML('beforeend', ' <span class="lazy-note small muted">載入中…</span>');
      loadList(id).then(
        () => still() && redraw(),
        () => {
          if (!still()) return;
          host.querySelector('.lazy-note')?.remove();
          host.insertAdjacentHTML('beforeend', ' <span class="lazy-note small muted">這個單字表的資料過期了，請重新整理頁面</span>');
        },
      );
    };
    const pick = $('hum-pick');
    const counts = one.map((c: any) => `${esc(c.wordList)} ${c.matches}`).join('、');
    pick.innerHTML = lists.length
      ? `<label class="small">單字表 <select id="hum-list">${lists
          .map((c: any) => `<option value="${esc(c.wordList)}"${c.wordList === D.defaultWordList ? ' selected' : ''}>${c.wordList === '*' ? '全部單字表' : esc(c.wordList)}（真人 ${c.humanMatches} / 共 ${c.matches} 場）</option>`)
          .join('')}</select></label> <span class="small muted">公開局 ${D.live.matches} 場（${counts}）。模擬線用標準表；各 tier 的 grid 另開。</span>`
      : '';

    // Tab 2's scorecard: the real players' behaviour against the fill bots in the same real matches, metric by metric.
    let scWeapon = 'all';
    let scPriv = true;
    let scSame = true;
    const SC_LABEL: Record<string, string> = {
      wpm: '速度 (WPM)', wpmIntra: '字內速度 (WPM)', wordMs: '每個字用時 (ms)', accuracy: '準確度', reaction: '被打後反應 (ms)',
      dodgeRate: '閃避率', shieldRate: '開盾率', ignoreRate: '無視率', tpPerMin: '每分鐘傳送', underFire: '被打時傳送比例',
      stayMs: '停在一座島 (ms)', at1ToAt2: '冰霜 1 層→2 層', frozenPerMin: '每分鐘被凍次數', thawsPerMin: '每分鐘擊碎次數',
      stunsPerMin: '每分鐘僵直次數', vinePerMin: '每分鐘藤蔓傷害', healedPerMin: '每分鐘吸血', rageFull: '怒氣滿的時間比例', ultAimedEmpty: '要瞄準的大招落空率', globalUltAtEnemy: '火杖／藤杖大招打敵人島的比例', shieldsPerMin: '每分鐘開盾次數',
    };
    // v2.34.3: the scorecard's metrics: the behaviour columns with the per-game counts swapped for their per-minute twins
    const PER_MIN: Record<string, [string, number]> = {
      frozenByStacks: ['frozenPerMin', 2], thawsDealt: ['thawsPerMin', 2], stunsDealt: ['stunsPerMin', 2],
      vineDealt: ['vinePerMin', 1], healed: ['healedPerMin', 1], shieldsPerGame: ['shieldsPerMin', 2],
    };
    const drawScore = (B: any) => {
      const host = $('sc');
      host.innerHTML = '<h2>機器人像不像真人</h2>';
      if (!B || !B.matchCount) {
        host.insertAdjacentHTML('beforeend', none());
        return;
      }
      const bh = B.humans.behaviour;
      const SCx = B.humans.scorecard;
      const scRows = scPriv ? SCx.all : SCx.public;
      const grp = (g: string) => scRows.find((r: any) => r.group === g)?.values;
      // v2.34.3: every bot side by side (in the set-ups' order), every metric listed; a metric a side has no data for is —
      const order = (g: string) => {
        const i = (D.setups as any[]).findIndex((x) => x.id === g.slice(4));
        return i < 0 ? 99 : i;
      };
      const bots: string[] = scRows
        .filter((r: any) => r.group.startsWith('bot:') && !r.group.includes(' '))
        .map((r: any) => r.group)
        .sort((x: string, y: string) => order(x) - order(y));
      const ws = ['wand', 'fire', 'frost', 'thunder', 'vine'].filter((w) => grp(`human@bot ${w}`) && bots.some((g) => grp(`${g} ${w}`)));
      if (scWeapon !== 'all' && !ws.includes(scWeapon)) scWeapon = 'all';
      const sub = (g: string) => grp(scWeapon === 'all' ? g : `${g} ${scWeapon}`);
      // every bot against the same humans: the humans of the matches with a bot; 只比相同 WPM 的場: each bot against the humans at
      // its own speeds (its own human column)
      const H = sub('human@bot');
      const Bs = bots.map((g) => ({ g, h: scSame ? sub(`same@${g}`) : H, v: scSame ? sub(`same:${g}`) : sub(g) }));
      if (!H || !bots.length) {
        host.insertAdjacentHTML('beforeend', none('這份資料裡沒有真人或機器人的行為資料'));
        return;
      }
      const verdictOf = (h: number, b: number) => {
        const tol = Math.max(Math.abs(h) * 0.1, Math.max(Math.abs(h), Math.abs(b)) <= 1 ? 0.03 : 0);
        const loose = Math.max(Math.abs(h) * 0.25, Math.max(Math.abs(h), Math.abs(b)) <= 1 ? 0.06 : 0);
        const d = Math.abs(b - h);
        return d <= tol ? 'green' : d <= loose ? 'yellow' : 'red';
      };
      const tally = Bs.map(() => ({ green: 0, yellow: 0, red: 0, none: 0 }));
      const ok = (x: any) => x != null && isFinite(x);
      let rows = '';
      // v2.35.0: 大招落空率 split into the aimed ultimates' and the fire / vine ones' (at the enemy's island)
      const cols = bh.columns.flatMap((c: any) => (c.key === 'ultEmpty' ? [{ ...c, key: 'ultAimedEmpty' }, { ...c, key: 'globalUltAtEnemy' }] : [c]));
      for (const c0 of cols) {
        const c = PER_MIN[c0.key] ? { ...c0, key: PER_MIN[c0.key]![0], digits: PER_MIN[c0.key]![1] } : c0;
        const f = (x: any) => (ok(x) ? x.toFixed(c.digits) : '—');
        rows += `<tr><td>${SC_LABEL[c.key] ?? c.head}</td>${scSame ? '' : `<td>${f(H[c.key])}</td>`}`;
        Bs.forEach(({ h: hv, v }, k) => {
          const h = hv?.[c.key];
          const b = v?.[c.key];
          if (!ok(h) || !ok(b)) {
            tally[k]!.none++;
            rows += `${scSame ? `<td class="sc-sep">${f(h)}</td>` : ''}<td${scSame ? '' : ' class="sc-sep"'}>${f(b)}</td><td class="muted">沒有資料</td>`;
            return;
          }
          const vd = verdictOf(h, b);
          tally[k]![vd]++;
          const rel = h !== 0 ? `${b - h >= 0 ? '+' : ''}${(((b - h) / Math.abs(h)) * 100).toFixed(0)}%` : '—';
          rows += `${scSame ? `<td class="sc-sep">${f(h)}</td>` : ''}<td${scSame ? '' : ' class="sc-sep"'}>${f(b)}</td><td class="${vd}">${rel}</td>`;
        });
        rows += '</tr>';
      }
      const name = (g: string) => esc(setupLabel(g.slice(4)));
      host.insertAdjacentHTML(
        'beforeend',
        `<div class="small" style="display:flex;gap:6px 18px;flex-wrap:wrap;margin:0 0 6px"><label style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="sc-priv"${scPriv ? ' checked' : ''}>含私人房 / 練習局${SCx.privateMatches ? ` (多 ${SCx.privateMatches} 場)` : ''}</label>` +
          `<label style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" id="sc-same"${scSame ? ' checked' : ''}>只比相同 WPM 的場</label></div>` +
          `<div class="small" style="display:flex;gap:8px 18px;flex-wrap:wrap;align-items:center"><label>武器 <select id="sc-weapon"><option value="all">全部</option>${ws.map((w) => `<option value="${w}"${w === scWeapon ? ' selected' : ''}>${w}</option>`).join('')}</select></label>` +
          Bs.map(({ g }, k) => `<span>${name(g)} <span class="badge green">接近 ${tally[k]!.green}</span> <span class="badge yellow">有差 ${tally[k]!.yellow}</span> <span class="badge red">差很多 ${tally[k]!.red}</span>${tally[k]!.none ? ` <span class="muted">沒有資料 ${tally[k]!.none}</span>` : ''}</span>`).join('') +
          `</div>` +
          (scSame
            ? `<div class="tbl"><table><tr><th rowspan="2">指標</th>${Bs.map(({ g }) => `<th colspan="3" class="sc-sep" style="text-align:center">${esc(setupLabel(g.slice(4)).replace(/（.*?）/g, ''))}</th>`).join('')}</tr>` +
              `<tr>${Bs.map(({ h, v }) => `<th class="sc-sep">真人 (${h?.rows ?? 0})</th><th>機器人 (${v?.rows ?? 0})</th><th>差</th>`).join('')}</tr>${rows}</table></div>`
            : `<div class="tbl"><table><tr><th>指標</th><th>真人 (${H.rows})</th>${Bs.map(({ g, v }) => `<th class="sc-sep">${esc(setupLabel(g.slice(4)).replace(/（.*?）/g, ''))} (${v?.rows ?? 0})</th><th>差</th>`).join('')}</tr>${rows}</table></div>`) +
          `<p class="small muted">真人 = 有機器人的場裡的真人 (真人對真人的場不算)，每個機器人都跟同一欄真人比。勾「只比相同 WPM 的場」時，兩邊依這場量到的 WPM 每 5 分一格，只用兩邊都有的格子 (真人至少 3 筆)，每格各算一次，再照機器人在各格的筆數加權平均：每個機器人跟「和它一樣快的真人」比，所以各有一欄真人；反應、每個字用時、開盾這些會跟著打字速度變的指標，速度造成的差就不算在裡面。私人房也算 (上面可以取消)；不正常的對局 (自訂單字表、真人沒在打) 不算，場數見最上面的「不算的對局」；私人房裡機器人的武器和速度是房主選的。機器人 = 這些真人對局裡的補位機器人 (它的速度依真人的 rating 決定，不一定和真人同速，所以速度那一列也要看)。「差」欄的顏色：綠 = 差在 ±10% 內 (比例類的指標至少放寬 0.03)，黃 = ±25% 內，紅 = 其餘。「每分鐘」的指標 = 次數 ÷ 那些場的總時間 (每場的次數會跟著一場的長短變)；「沒有資料」= 那一邊這個指標算不出來 (例如冰霜那兩列要對手拿冰杖才有)。</p>`,
      );
      const sel = document.getElementById('sc-weapon') as HTMLSelectElement;
      sel.addEventListener('change', () => {
        scWeapon = sel.value;
        drawScore(B);
      });
      document.getElementById('sc-priv')!.addEventListener('change', (e) => {
        scPriv = (e.target as HTMLInputElement).checked;
        drawScore(B);
      });
      document.getElementById('sc-same')!.addEventListener('change', (e) => {
        scSame = (e.target as HTMLInputElement).checked;
        drawScore(B);
      });
    };
    const draw = (id: string | null) => {
      curList = id ?? '';
      if (id && D.humansByList[id] === null) return waitFor(id, pick, () => draw(id), () => curList === id);
      pick.querySelector('.lazy-note')?.remove();
      const B = id ? D.humansByList[id] : null;
      while (humanCharts.length) humanCharts.pop().destroy();
      drawScore(B);
      drawHum(B);
      drawMat(B);
    };
    draw(D.defaultWordList);
    const sel = document.getElementById('hum-list') as HTMLSelectElement | null;
    if (sel) sel.addEventListener('change', () => draw(sel.value));
    hot(sel);
    warm();

    // ---- the 玩家 tab: the WPM table (its own word-list picker) and one player's latest matches of any kind
    const P = D.players;
    const plKey = 'tw-report-player';
    let plChart: any = null;
    // rating → WPM from the shipped table (linear between the 10-point steps)
    const rWpm = (r: number) => {
      const T: number[] = P.wpmAt10;
      const x = Math.max(0, Math.min(r, (T.length - 1) * 10)) / 10;
      const i = Math.min(T.length - 2, Math.floor(x));
      return T[i]! + (T[i + 1]! - T[i]!) * (x - i);
    };
    const drawPlayer = (cid: string) => {
      const host = $('plGames');
      const p = P.list.find((x: any) => x.cid === cid) ?? P.list[0];
      host.innerHTML =
        '<h2>玩家的對局</h2>' +
        (P.list.length
          ? `<label class="small">玩家 <select id="pl-sel">${P.list
              .map((x: any) => `<option value="${esc(x.cid)}"${x === p ? ' selected' : ''}>${esc(x.nick)}（${esc(whoLabel(x.cid))}，${x.games} 場，最近 ${when(x.lastAt)}）</option>`)
              .join('')}</select></label>`
          : none());
      if (!p) return;
      try {
        localStorage.setItem(plKey, p.cid);
      } catch {}
      const ids: string[] = P.recent[p.cid] ?? [];
      plChart?.destroy();
      plChart = null;
      const R: any[] = P.ratings[p.cid] ?? [];
      if (R.length) {
        // x = the n-th match that moved the rating (0 = the rating before the first one); y = the rating after it
        const box = document.createElement('div');
        box.innerHTML = `<h3>積分變化（${R.length} 場有積分變化；${R[0][1]} → ${R[R.length - 1][2]}，右軸是換算的 WPM）</h3><div class="chart"><canvas></canvas></div>`;
        host.appendChild(box);
        const ys = [R[0][1], ...R.map((r) => r[2])];
        // both axes on one fixed range (whole hundreds), so the ≈ WPM ticks sit on the rating ticks
        const lo = Math.floor((Math.min(...ys) - 20) / 100) * 100, hi = Math.ceil((Math.max(...ys) + 20) / 100) * 100;
        plChart = new Chart(box.querySelector('canvas'), {
          type: 'line',
          data: {
            labels: ys.map((_, i) => i),
            datasets: [{ label: '積分', data: ys, borderColor: '#3b5bdb', backgroundColor: '#3b5bdb', pointRadius: R.length > 80 ? 0 : 2, tension: 0, pointBackgroundColor: ys.map((_, i) => (i === 0 ? '#999' : R[i - 1][3] === 'win' ? '#2b8a3e' : R[i - 1][3] === 'draw' ? '#999' : '#c92a2a')) }],
          },
          options: {
            interaction: { mode: 'index', intersect: false },
            scales: {
              x: { title: { display: true, text: '第幾場有積分變化' }, ticks: { maxTicksLimit: 12 } },
              y: { title: { display: true, text: '積分' }, min: lo, max: hi },
              y2: { position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: '≈ WPM' }, min: lo, max: hi, afterBuildTicks: (ax: any) => (ax.ticks = ax.chart.scales.y.ticks.map((t: any) => ({ value: t.value }))), ticks: { callback: (v: any) => Math.round(rWpm(v)) } },
            },
            plugins: {
              legend: { display: false },
              tooltip: { callbacks: { title: (it: any) => (it[0].dataIndex === 0 ? '第一場之前' : `第 ${it[0].dataIndex} 場 · ${when(R[it[0].dataIndex - 1][0])}`), label: (it: any) => { const i = it.dataIndex; if (i === 0) return `積分 ${ys[0]}`; const d = R[i - 1][2] - R[i - 1][1]; return `積分 ${ys[i]}（${d >= 0 ? '+' : '−'}${Math.abs(d)}，${R[i - 1][3] === 'win' ? '勝' : R[i - 1][3] === 'draw' ? '平' : '負'}）≈ ${Math.round(rWpm(ys[i]))} WPM`; } } },
            },
          },
        });
      }
      host.insertAdjacentHTML(
        'beforeend',
        `<p class="small">共 ${p.games} 場：對真人 ${p.hvh}、對機器人 ${p.hvb}、私人房 ${p.priv}；勝 ${p.wins}（${((100 * p.wins) / p.games).toFixed(0)}%）${p.rating != null ? `；積分 ${Math.round(p.rating)}` : ''}。下面是最近 ${ids.length} 場（公開與私人、對真人與機器人、任何單字表，不正常的對局也列）。</p>`,
      );
      matTable(host, ids.map((id) => P.matches[id]), ['這位玩家', '對手'], false, p.cid);
      (document.getElementById('pl-sel') as HTMLSelectElement).addEventListener('change', (e) => drawPlayer((e.target as HTMLSelectElement).value));
    };
    pickPlayer = (cid: string) => {
      drawPlayer(cid);
      $('plGames').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    const plPicker = (cur: string) =>
      lists.length
        ? `<label class="small">單字表 <select id="pl-list">${lists
            .map((c: any) => `<option value="${esc(c.wordList)}"${c.wordList === cur ? ' selected' : ''}>${c.wordList === '*' ? '全部單字表' : esc(c.wordList)}（真人 ${c.humanMatches} / 共 ${c.matches} 場）</option>`)
            .join('')}</select></label>`
        : '';
    let plList = '';
    const drawPlWpm = (id: string | null) => {
      plList = id ?? '';
      const ps0 = document.getElementById('pl-list') as HTMLSelectElement | null;
      if (id && D.humansByList[id] === null && ps0) return waitFor(id, ps0.parentElement!.parentElement as HTMLElement, () => drawPlWpm(id), () => plList === id);
      drawWpm(id ? D.humansByList[id] : null, plPicker(id ?? ''));
      const ps = document.getElementById('pl-list') as HTMLSelectElement | null;
      if (ps) ps.addEventListener('change', () => drawPlWpm(ps.value));
      hot(ps);
    };
    drawPlWpm(D.defaultWordList);
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(plKey);
    } catch {}
    drawPlayer(saved ?? '');
  }

  // ---- docs/SPEC-pve-launch.md §5 the 副本 tab: tables only, redrawn when the game version is switched (D.dungeon.byVersion)
  {
    const G = D.dungeon;
    const ALL = '*';
    const ids = ['dgDays', 'dgStages', 'dgSim', 'dgStaffs', 'dgFunnel', 'dgBook'];
    const heads: Record<string, string> = {};
    for (const id of ids) heads[id] = $(id).innerHTML;
    const pct = (v: number | null | undefined) => (v === null || v === undefined || !isFinite(v) ? '–' : `${v.toFixed(1)}%`);
    // a clear rate with its Wilson 95 % band under it
    const rate = (r: any, n: number) => (n > 0 ? `${pct(r.p)}<span class="ci">${f1(r.lo)}–${f1(r.hi)}</span>` : '–');
    const secs = (ms: number | null) => (ms === null || ms === undefined || !isFinite(ms) ? '–' : `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}`);
    const share = (n: number, d: number) => (d > 0 ? `${n}<span class="ci">${((100 * n) / d).toFixed(1)}%</span>` : String(n));
    const table = (head: string[], rows: string[][]) => `<div class="tbl"><table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>`;
    const draw = (ver: string) => {
      for (const id of ids) $(id).innerHTML = heads[id]!;
      const B = G.byVersion[ver] ?? G.byVersion[ALL];
      if (!B) {
        const msg = G.tables ? '還沒有資料（沒有任何副本紀錄）' : '還沒有資料（這個資料庫沒有副本的表）';
        for (const id of ids) $(id).insertAdjacentHTML('beforeend', none(msg));
        return;
      }
      $('dgDays').insertAdjacentHTML(
        'beforeend',
        `<p class="small muted">一列是一天（UTC，依開始時間）。場數是結束後寫進資料庫的每一場（通關、失敗、放棄、中止都算；打到一半伺服器當掉的沒有紀錄）。帳號依現在的種類分訪客與正式（訪客之後登入就算正式）。「第一次玩」是那個帳號的第一場副本（不分版本）在這一天。帳號已刪除的場只算場數${B.deletedRuns ? `（共 ${B.deletedRuns} 場）` : ''}。</p>` +
          table(
            ['日期', '場數', '帳號', '訪客', '正式', '第一次玩'],
            [...B.days].reverse().map((d: any) => [esc(d.day), String(d.runs), String(d.accounts), String(d.guests), String(d.full), String(d.firstTimers)]),
          ),
      );
      const maxWaves = Math.max(0, ...B.stages.map((s: any) => s.failAt.length));
      const waveHeads = Array.from({ length: maxWaves }, (_, i) => `死在第 ${i + 1} 段`);
      $('dgStages').insertAdjacentHTML(
        'beforeend',
        `<p class="small muted">通關率 = 通關 ÷（通關 + 失敗），下面是 Wilson 95% 帶；放棄與中止（伺服器重啟）不算進分母，另外列。「死在第 n 段」是失敗的場血量歸零時所在的那一段。通關時間是通關的場從倒數結束到最後一段清完（不含淨化文）。首通是那個帳號第一次通這一關的場數。無傷率 = 通關的場裡無傷通關（整場沒掉血）的比例（docs/SPEC-pve-flawless.md，migration 036 之前的場一律不算無傷）；無傷帳號是有一場無傷通關這一關的帳號數。</p>` +
          table(
            ['關卡', '開始', '帳號', '通關', '失敗', '通關率', ...waveHeads, '放棄', '中止', '通關時間中位', 'P90', '首通', '無傷', '無傷率', '無傷帳號'],
            B.stages.map((s: any) => [
              esc(s.stage),
              String(s.started),
              String(s.accounts),
              String(s.cleared),
              String(s.failed),
              rate(s.rate, s.cleared + s.failed),
              ...waveHeads.map((_, i) => (i < s.failAt.length ? share(s.failAt[i], s.failed) : '')),
              String(s.abandoned),
              String(s.aborted),
              secs(s.clearMsMedian),
              secs(s.clearMsP90),
              String(s.firstClears),
              String(s.flawless),
              rate(s.flawlessRate, s.cleared),
              String(s.flawlessAccounts),
            ]),
          ) +
          (B.stages.some((s: any) => s.abandoned > 0)
            ? `<h3>放棄的場停在哪裡</h3>` +
              table(
                ['關卡', '放棄', '倒數中', ...Array.from({ length: maxWaves }, (_, i) => `第 ${i + 1} 段`)],
                B.stages.map((s: any) => [esc(s.stage), String(s.abandoned), ...Array.from({ length: maxWaves + 1 }, (_, i) => (i < s.abandonAt.length ? String(s.abandonAt[i]) : ''))]),
              )
            : '') +
          (G.progress.length
            ? `<h3>現有帳號的進度（dungeon_progress，不分版本；帳號刪除後不在這裡）</h3>` +
              table(['關卡', '通過的帳號', '通關次數合計', '最佳時間中位', '無傷過的帳號', '無傷次數合計'], G.progress.map((p: any) => [esc(p.stage), String(p.accounts), String(p.clears), secs(p.bestMsMedian), String(p.flawlessAccounts), String(p.flawless)]))
            : ''),
      );
      const S = B.speed;
      const half = G.bucket / 2;
      $('dgSim').insertAdjacentHTML(
        'beforeend',
        `<p class="small muted">打字速度 = <b>那一場自己</b>的 WPM（結算卡上的數字，<code>dungeon_runs.wpm</code>，migration 035 起才有）；模擬那一欄用的是模擬每格的 card wpm，同一個尺度。每 ${G.bucket} 字一桶（25 = ${25 - half}–${25 + half}），「模擬」是模擬的點在桶中心的線性內插，超出模擬的點的範圍就是「—」（不外插）。只算分出勝負的場（通關 + 失敗）。真人不限法杖與等級，「只看基礎杖」那兩欄跟模擬的條件比較接近。模擬：${esc(G.simNote)}。</p>` +
          `<p class="small muted">模擬的點（card wpm → 通關率）：${Object.entries(G.simPoints)
            .map(([stage, pts]: [string, any]) => `${esc(stage)} ${pts.map((p: any) => `${p.wpm.toFixed(1)} → ${p.clear.toFixed(1)}%`).join('、')}`)
            .join('；')}。</p>` +
          (S.rows.length
            ? table(
                ['關卡', '打字速度', '場數', '帳號', '通關率', '只看基礎杖：場數', '通關率', '模擬'],
                S.rows.map((r: any) => [
                  esc(r.stage),
                  `${r.wpm}<span class="ci">${r.wpm - half}–${r.wpm + half}</span>`,
                  String(r.runs),
                  String(r.accounts),
                  rate(r.rate, r.runs),
                  String(r.wandRuns),
                  r.wandRuns > 0 ? pct((100 * r.wandCleared) / r.wandRuns) : '–',
                  r.sim === null ? '—' : pct(r.sim),
                ]),
              )
            : none()) +
          `<p class="small muted">沒有記到打字速度而沒列進來的（migration 035 之前的場，或那一場沒有量得到的按鍵）：${S.noSpeedRuns} 場（${S.noSpeedAccounts} 個帳號${B.deletedRuns ? '，另含已刪除帳號的場' : ''}）。</p>`,
      );
      $('dgStaffs').insertAdjacentHTML(
        'beforeend',
        table(
          ['法杖', '場數', '帳號', '通關', '失敗', '通關率', '放棄', '中止'],
          B.staffs.map((w: any) => [`<span class="w-${esc(w.weapon)}">${esc(w.weapon)}</span>`, String(w.runs), String(w.accounts), String(w.cleared), String(w.failed), rate(w.rate, w.cleared + w.failed), String(w.abandoned), String(w.aborted)]),
        ),
      );
      const F = B.funnel;
      $('dgFunnel').insertAdjacentHTML(
        'beforeend',
        `<p class="small muted">以帳號計（已刪除的帳號不算）。百分比是佔玩過副本的帳號。「通過」= 有一場通關的紀錄。</p>` +
          table(
            ['', '帳號'],
            [
              ['玩過副本（至少 1 場）', share(F.played, F.played)],
              ['打超過 1 場', share(F.repeat, F.played)],
              ...F.cleared.map((c: any) => [`通過 ${esc(c.stage)}`, share(c.accounts, F.played)]),
              ['第一章全無傷（每一關都有一場無傷通關）', share(F.chapter1Flawless ?? 0, F.played)],
            ],
          ),
      );
      const K = G.grimoire;
      $('dgBook').insertAdjacentHTML(
        'beforeend',
        K && K.accounts > 0
          ? `<p class="small muted">現在的 dungeon_words（不分版本）。熟練度 = 每個字打對的次數（最多 ${K.fullCount}）加總；一個字打對 ${K.fullCount} 次算練滿。只算長度在魔導書範圍內的字。</p>` +
              table(
                ['有記字的帳號', '訪客', '正式', '字數中位', '字數 P90', '熟練度中位', '熟練度 P90', '熟練度最高', '至少練滿 1 個字的帳號'],
                [[String(K.accounts), String(K.guests), String(K.full), f1(K.wordsMedian), f1(K.wordsP90), f1(K.pointsMedian), f1(K.pointsP90), f1(K.pointsMax), share(K.withFull, K.accounts)]],
              )
          : none('還沒有資料'),
      );
    };
    const versions: string[] = G.versions;
    $('dgBar').innerHTML =
      versions.length > 1
        ? `<label class="small">遊戲版本 <select id="dg-ver"><option value="${ALL}">全部版本（${G.byVersion[ALL].runs} 場）</option>${versions.map((v) => `<option value="${esc(v)}">${esc(v)}（${G.byVersion[v].runs} 場）</option>`).join('')}</select></label>`
        : `<span class="small muted">${versions.length ? `遊戲版本 ${esc(versions[0])} · ${G.byVersion[ALL].runs} 場` : '副本：還沒有資料'}</span>`;
    const sel = document.getElementById('dg-ver') as HTMLSelectElement | null;
    if (sel) sel.addEventListener('change', () => draw(sel.value));
    draw(ALL);
  }

  // ---- 9 footer
  {
    const T = D.targets;
    $('foot').innerHTML =
      `<h2>定義</h2><p class="small">勝率 = 已分勝負的場（平手不計），Wilson 95% 帶。上色（v2.14，只看點估計）：A 勝率 ${T.green[0]}–${T.green[1]}% 綠、${T.yellow[0]}–${T.green[0]} 或 ${T.green[1]}–${T.yellow[1]}% 黃、其餘紅（${esc(T.standard)}）；同速 grid 與交叉格都這樣上色，沒有 pass／fail。加權平均照算照顯示，只供參考。200 局的帶約 ±7%，1000 局約 ±3%。</p>` +
      `<p class="small"><b>wpm</b> = 打字時間內的字母數 ÷ 5 ÷ 分鐘，字母間隔（含送出 → 下一字第一個字母）超過 2 秒不算打字時間。` +
      `<b>wpm intra</b>（v2.21.2）= 只算同一個字裡相鄰兩個字母的間隔（≤ 2 秒），每個字的第一個字母不產生間隔；通常 ≥ wpm。` +
      `<b>橫軸</b>：線的 x 是該階機器人的實測平均 wpm（v2.21.3 起 20–55 設定值 ≈ 實測值；沒有實測值的舊 run 用設定值）；表格的欄仍是設定值，實測平均另列在三色格子表的「實測 WPM」列與點的 tooltip。真人點 = 該玩家（client）跨場 duel 的 wpm 中位數，不足 3 場用該場值。` +
      `已知限制：65 以上機器人實測仍低於設定（換名後要先看到新名字，這段感知延遲不隨速度縮），「對照模擬預期」的階以設定值配，頂端幾階會差幾 WPM。</p>` +
      `<div class="tbl"><table><tr><th>WPM</th>${T.weights.map((w: any) => `<th>${w.wpm}</th>`).join('')}</tr><tr><td>權重 ${esc(T.weightsSource)}</td>${T.weights.map((w: any) => `<td>${w.weight.toFixed(4)}</td>`).join('')}</tr></table></div>` +
      `<p class="small muted">Chart.js v${esc(D.chartJs.version)}（${esc(D.chartJs.license)} License, © Chart.js Contributors），內嵌於本檔。${D.surface ? ` 3D 圖用 Plotly.js v${esc(D.plotly.version)}（${esc(D.plotly.license)} License），${document.body.dataset.plotly ? '點進 3D 分頁時才載入' : '也內嵌於本檔'}。` : ''}TypeWizard ${esc(D.appVersion)}。</p>`;
  }
}

const jsonForScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/**
 * The serve-mode poller (spec v2.12.2 §1), embedded only when the page is generated
 * by `--serve` with a poll interval > 0: every `data-poll` ms (not while the tab is
 * hidden; once immediately on returning) fetch `/version`; a different token → save
 * scrollY to sessionStorage and reload; a failed fetch → say so and stop.
 */
const POLL_SCRIPT = `(function () {
  var body = document.body, token = body.dataset.token, ms = Number(body.dataset.poll), KEY = 'tw-report-scrollY';
  var el = document.getElementById('poll-status'), stopped = false, busy = false, timer = 0;
  try {
    var y = sessionStorage.getItem(KEY);
    if (y !== null) { sessionStorage.removeItem(KEY); window.scrollTo(0, Number(y) || 0); }
  } catch (e) {}
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var say = function (t) { if (el) el.textContent = t; };
  var stop = function () { stopped = true; clearInterval(timer); };
  function check() {
    if (stopped || busy || document.hidden) return;
    busy = true;
    fetch('/version', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (v) {
        busy = false;
        if (stopped) return;
        var d = new Date();
        say('每 ' + Math.round(ms / 100) / 10 + ' 秒檢查，上次檢查 ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()));
        if (v && v.token !== token) {
          stop();
          say('有新資料，重新載入…');
          try { sessionStorage.setItem(KEY, String(window.scrollY)); } catch (e) {}
          location.reload();
        }
      })
      .catch(function () { busy = false; stop(); say('連線中斷，停止自動更新'); });
  }
  timer = setInterval(check, ms);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  check();
})();`;

/**
 * The "run a simulation" block (only in a page generated with `run`, i.e. `--serve` with the run buttons on): two buttons
 * that POST /run, a status line and the tail of the output. It follows GET /run once a second while something runs and
 * reloads the page (keeping the scroll position) when a run that it saw running finishes with exit code 0.
 */
const RUN_SCRIPT = `(function () {
  // v2.33.5: the run buttons live in the blocks (button[data-run][data-setup]); this block only shows what is running.
  var hdr = document.getElementById('hdr'), KEY = 'tw-report-scrollY', timer = 0, sawRunning = false;
  if (!hdr) return;
  document.body.classList.add('can-run');
  var NAME = { grid: 'grid', surface: '平衡總覽（surface）', likeness: '像不像真人（likeness）', cross: 'cross', snapshot: '更新真人資料' };
  // v2.38.2: the VPS snapshot pull (serve.ts SNAPSHOT_CMD), next to the title
  var h1 = hdr.querySelector('h1');
  if (h1 && document.body.dataset.snapshot === '1') {
    var sb = document.createElement('button');
    sb.type = 'button';
    sb.dataset.run = 'snapshot';
    sb.textContent = '更新真人資料';
    sb.title = '叫 VPS 更新快照再拉回來（約 10 秒），跑完自動重新整理';
    sb.style.cssText = 'margin-left:12px;font-size:14px;vertical-align:middle';
    h1.appendChild(sb);
  }
  var sec = document.createElement('section');
  sec.id = 'run';
  sec.hidden = true;
  sec.innerHTML = '<h2>模擬</h2><span id="run-status" class="muted small"></span><pre id="run-tail" class="small muted" style="overflow-x:auto;margin:8px 0 0" hidden></pre>';
  hdr.after(sec);
  var status = sec.querySelector('#run-status'), tail = sec.querySelector('#run-tail');
  var setBusy = function (b) { var bs = document.querySelectorAll('button[data-run]'); for (var i = 0; i < bs.length; i++) bs[i].disabled = b; };
  function show(v) {
    if (v.tail && v.tail.length) { tail.hidden = false; tail.textContent = v.tail.join('\\n'); }
    var what = (NAME[v.kind] || v.kind) + (v.setup ? '，設定 ' + v.setup : '');
    if (v.running) {
      sec.hidden = false;
      sawRunning = true;
      setBusy(true);
      status.textContent = '執行中：' + what + '（' + Math.round((Date.now() - v.startedAt) / 1000) + ' 秒）';
      clearTimeout(timer);
      timer = setTimeout(poll, 1000);
      return;
    }
    setBusy(false);
    if (v.exitCode === null || v.exitCode === undefined) return;
    sec.hidden = false;
    if (v.exitCode === 0) {
      status.textContent = what + ' 跑完了';
      if (sawRunning) {
        try { sessionStorage.setItem(KEY, String(window.scrollY)); } catch (e) {}
        location.reload();
      }
    } else status.textContent = what + ' 失敗（exit ' + v.exitCode + '）';
  }
  function poll() {
    fetch('/run', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(show).catch(function () { status.textContent = '連線中斷'; setBusy(false); });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button[data-run]');
    if (!b || b.disabled) return;
    setBusy(true);
    sec.hidden = false;
    status.textContent = '啟動中…';
    fetch('/run?kind=' + encodeURIComponent(b.dataset.run) + '&setup=' + encodeURIComponent(b.dataset.setup || ''), { method: 'POST', headers: { 'x-tw-report': '1' } })
      .then(function (r) { if (r.status === 202 || r.status === 409) return poll(); status.textContent = '無法啟動（HTTP ' + r.status + '）'; setBusy(false); })
      .catch(function () { status.textContent = '連線中斷'; setBusy(false); });
  });
  poll();
})();`;

/**
 * The tab bar: shows one panel at a time, keeps the choice in the URL hash (#hvh, #hvb, #bvb, #surface, #defs) so a
 * reload (a finished run, the auto update) and a shared link land on the same tab, and asks the charts to measure
 * themselves again once their panel is visible (a chart drawn inside a hidden panel has no size).
 */
const TABS_SCRIPT = `(function () {
  var nav = document.getElementById('tabs');
  if (!nav) return;
  var btns = nav.querySelectorAll('button[data-tab]'), panels = document.querySelectorAll('.panel[data-panel]');
  var names = [].map.call(btns, function (b) { return b.dataset.tab; });
  var renamed = { humans: 'hvb', balance: 'bvb', damage: 'bvb' }; // v2.33.5: old links keep working
  function show(name) {
    if (renamed[name]) name = renamed[name];
    if (names.indexOf(name) < 0) name = names[0];
    [].forEach.call(btns, function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); });
    [].forEach.call(panels, function (p) { p.hidden = p.dataset.panel !== name; });
    if (window.Chart && Chart.instances) Object.keys(Chart.instances).forEach(function (k) { Chart.instances[k].resize(); });
    document.dispatchEvent(new CustomEvent('tabshown', { detail: name }));
    return name;
  }
  nav.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button[data-tab]');
    if (!b) return;
    var name = show(b.dataset.tab);
    // Scrolled past the bar: land at the top of the new panel (just under the bar), not wherever the old scroll position falls.
    var panel = document.querySelector('.panel:not([hidden])');
    var top = panel.getBoundingClientRect().top + window.scrollY - nav.offsetHeight - 20;
    if (window.scrollY > top) window.scrollTo(0, Math.max(0, top));
    try { history.replaceState(null, '', '#' + name); } catch (err) {}
  });
  window.addEventListener('hashchange', function () { show(location.hash.slice(1)); });
  show(location.hash.slice(1));
})();
(function () {
  var KEY = 'tw-report-collapsed';
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (err) {}
  document.addEventListener('click', function (e) {
    var h = e.target.closest && e.target.closest('section > h2');
    if (!h) return;
    var s = h.parentElement;
    s.classList.toggle('collapsed');
    if (s.id) saved[s.id] = s.classList.contains('collapsed');
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (err) {}
    window.dispatchEvent(new Event('resize'));
  });
  [].forEach.call(document.querySelectorAll('section[id]'), function (s) { if (saved[s.id]) s.classList.add('collapsed'); });
})();`;

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export interface RenderOptions {
  /** Plotly.js source for the 3D charts (tests inject a stub; default: the real one, only read when the report has a surface run). */
  plotly?: string;
  /** Generated by `--serve` (spec v2.12.2 §1). */
  serve?: boolean;
  /** Poll interval in ms; 0 = no polling script. Only used with `serve`. */
  pollMs?: number;
  /** The run buttons are on: `data-run="1"` and the run block's script. Only used with `serve`. */
  run?: boolean;
  /** v2.38.2: the 更新真人資料 button (SNAPSHOT_CMD set). Only used with `run`. */
  snapshot?: boolean;
}

/**
 * The single-file page: CSS, Chart.js, the data and the drawing script inlined (plus the poller in serve mode). Served (`--serve`,
 * no injected stub), Plotly is not inlined: the 3D tab fetches `plotly.js` (the server's, cached by the browser) the first time.
 */
/**
 * A served page leaves out the 真人 tabs' per-word-list bundles but 全部單字表 (and the default list): the page asks for them
 * at `part?list=<id>&t=<token>` while idle or when the picker is pointed at (they were most of its ~8 MB). They are kept
 * here by page token for the server (serve.ts) — the last few builds, so a page a little older still gets its own.
 */
const LAZY_KEEP = 4;
const lazyParts = new Map<string, Record<string, HumanBundle>>();
export function lazyListPart(token: string, list: string): HumanBundle | undefined {
  return lazyParts.get(token)?.[list];
}
function lazyPage(data: ReportData): ReportData {
  const keep = new Set([ALL_LISTS, data.defaultWordList ?? '']);
  const humansByList: Record<string, HumanBundle | null> = {};
  const parts: Record<string, HumanBundle> = {};
  for (const [id, b] of Object.entries(data.humansByList)) {
    if (keep.has(id)) humansByList[id] = b;
    else {
      humansByList[id] = null;
      parts[id] = b;
    }
  }
  lazyParts.delete(data.version.token);
  lazyParts.set(data.version.token, parts);
  while (lazyParts.size > LAZY_KEEP) lazyParts.delete(lazyParts.keys().next().value!);
  return { ...data, humansByList: humansByList as Record<string, HumanBundle> };
}

export function renderReportHtml(data: ReportData, chartJs: string = chartJsSource(), o: RenderOptions = {}): string {
  if (o.serve) data = lazyPage(data);
  const poll = o.serve ? Math.max(0, Math.floor(o.pollMs ?? DEFAULT_POLL_MS)) : 0;
  const lazyPlotly = !!data.surface && !!o.serve && o.plotly === undefined;
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TypeWizard Balance Report</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%F0%9F%93%8A%3C/text%3E%3C/svg%3E">
<style>${CSS}</style>
</head>
<body data-token="${attr(data.version.token)}" data-serve="${o.serve ? 1 : 0}" data-poll="${poll}" data-run="${o.serve && o.run ? 1 : 0}" data-snapshot="${o.serve && o.run && o.snapshot ? 1 : 0}"${lazyPlotly ? ` data-plotly="plotly.js?v=${attr(data.plotly.version)}"` : ''}>
<main>
<section id="hdr"></section>
<nav class="tabs" id="tabs" role="tablist" aria-label="報表分頁">
<button type="button" role="tab" data-tab="hvh">真人對戰</button>
<button type="button" role="tab" data-tab="hvb">人機對戰</button>
<button type="button" role="tab" data-tab="players">玩家</button>
<button type="button" role="tab" data-tab="dungeon">副本</button>
<button type="button" role="tab" data-tab="bvb">機器人</button>
<button type="button" role="tab" data-tab="game">遊戲版本</button>
<button type="button" role="tab" data-tab="surface">3D</button>
<button type="button" role="tab" data-tab="defs">定義</button>
</nav>
<div class="panel" role="tabpanel" data-panel="hvh">
<section id="hvh"><h2>真人對真人</h2></section>
<section id="dmgHvh"><h2>傷害來源</h2></section>
<section id="hvhDur"><h2>對決時間分布</h2></section>
<section id="hvhWpm"><h2>WPM 分布</h2></section>
<section id="hvhMat"><h2>真人對決（最近 50 場，公開與私人）</h2></section>
</div>
<div class="panel" role="tabpanel" data-panel="hvb" hidden>
<section id="hum-pick"></section>
<section id="sc"><h2>機器人像不像真人</h2></section>
<section id="hvb"><h2>真人對機器人的勝率</h2></section>
<section id="dmgHvb"><h2>傷害來源</h2></section>
<section id="hum"><h2>真人 vs 機器人</h2></section>
<section id="mat"><h2>對局列表（最近 50 場）</h2></section>
</div>
<div class="panel" role="tabpanel" data-panel="players" hidden>
<section id="wpm"><h2>真人 WPM 分佈</h2></section>
<section id="plGames"><h2>玩家的對局</h2></section>
</div>
<div class="panel" role="tabpanel" data-panel="dungeon" hidden>
<div id="dgBar" class="setup-bar"></div>
<section id="dgDays"><h2>總覽（每天）</h2></section>
<section id="dgStages"><h2>每一關</h2></section>
<section id="dgSim"><h2>跟模擬對照</h2></section>
<section id="dgStaffs"><h2>法杖</h2></section>
<section id="dgFunnel"><h2>留存（漏斗）</h2></section>
<section id="dgBook"><h2>魔導書</h2></section>
</div>
<div class="panel" role="tabpanel" data-panel="bvb" hidden>
<div id="setupBar" class="setup-bar"></div>
<section id="bal"><h2>平衡總覽</h2></section>
<section id="balGrid"><h2>三色格子與武器對武器</h2></section>
<section id="dmg"><h2>傷害來源（模擬）</h2></section>
<section id="cmp"><h2>比較與像不像真人</h2></section>
</div>
<div class="panel" role="tabpanel" data-panel="game" hidden>
<div id="gameBar" class="setup-bar"></div>
<section id="gameRun"><h2>平衡總覽（同速）</h2></section>
<section id="gameGrid"><h2>三色格子與武器對武器</h2></section>
<section id="gameDmg"><h2>傷害來源（模擬）</h2></section>
<section id="gameCmp"><h2>比較</h2></section>
</div>
<div class="panel" role="tabpanel" data-panel="surface" hidden>
<section id="surf"><h2>武器對武器的勝率 (3D)</h2></section>
</div>
<div class="panel" role="tabpanel" data-panel="defs" hidden>
<section id="foot"></section>
</div>
</main>
<script>${chartJs}</script>
${data.surface && !lazyPlotly ? `<script id="plotly">${o.plotly ?? plotlySource()}</script>` : ''}
<script id="report-data" type="application/json">${jsonForScript(data)}</script>
<script>
var __name = function (f) { return f; };
(${clientMain.toString()})(JSON.parse(document.getElementById('report-data').textContent), window.Chart);
</script>${poll > 0 ? `\n<script id="report-poll">${POLL_SCRIPT}</script>` : ''}${o.serve && o.run ? `\n<script id="report-run">${RUN_SCRIPT}</script>` : ''}
<script id="report-tabs">${TABS_SCRIPT}</script>
<script>document.body.classList.add('ready');</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------- CLI

export const DEFAULT_POLL_MS = 15_000;

export interface ReportPaths {
  live: string;
  sim: string;
  out: string;
  runId?: string;
  /** v2.12.2: generated for `--serve` → the page embeds the poller (when pollMs > 0). */
  serve?: boolean;
  pollMs?: number;
  /** The run buttons are on (see RUN_SCRIPT). */
  run?: boolean;
  /** v2.38.2: the 更新真人資料 button (serve.ts SNAPSHOT_CMD). */
  snapshot?: boolean;
  /** v2.35.0 `--anon`: real players as 玩家 N (a copy to share). */
  anon?: boolean;
}

/** The live DB read only (an empty in-memory one when missing) with the sim DB attached when it exists. */
export function openReportDb(p: Pick<ReportPaths, 'live' | 'sim'>): { db: DatabaseSync; sim: boolean } {
  const db = existsSync(p.live) ? new DatabaseSync(p.live, { readOnly: true }) : new DatabaseSync(':memory:');
  try {
    if (existsSync(p.sim)) {
      attachSim(db, p.sim);
      return { db, sim: true };
    }
    return { db, sim: false };
  } catch (e) {
    db.close();
    throw e;
  }
}

/** Read both databases, write the HTML; returns the data and the file size. */
export function writeReport(p: ReportPaths, setup?: string): { data: ReportData; bytes: number } {
  const { db, sim } = openReportDb(p);
  try {
    const data = buildReportData({ db, sim, livePath: p.live, simPath: p.sim, runId: p.runId, setup, anon: p.anon });
    const html = renderReportHtml(data, chartJsSource(), { serve: p.serve, pollMs: p.pollMs, run: p.run, snapshot: p.snapshot });
    mkdirSync(dirname(p.out), { recursive: true });
    writeFileSync(p.out, html);
    return { data, bytes: statSync(p.out).size };
  } finally {
    db.close();
  }
}

/** The terminal summary of a report. */
export function reportSummary(data: ReportData, bytes: number, out: string): string[] {
  const lines = [`report → ${out} (${(bytes / 1024).toFixed(0)} KB)`];
  lines.push(`live: ${data.live.exists ? `${data.live.matches} matches (${data.live.humanMatches} with humans)` : 'no data'} — ${data.live.path}`);
  lines.push(`sim:  ${data.sim.exists ? `${data.sim.runs} finished runs` : 'no data'} — ${data.sim.path}`);
  if (data.main) lines.push(`main grid run ${data.main.id} (${data.main.version} ${data.main.commitHash}${data.main.dirty ? '+dirty' : ''}, ${data.main.note ?? 'no note'})`);
  if (data.cross) lines.push(`cross run ${data.cross.id}`);
  if (data.verdict) {
    lines.push(...verdictLines(data.verdict));
  } else lines.push('verdict: no finished grid run yet (npm run balance:grid)');
  return lines;
}

/** v2.23.2: one HTTP Basic Auth pair from REPORT_AUTH (`user:password`); unset = no login. */
export interface ReportAuth {
  user: string;
  pass: string;
}

/** Parse REPORT_AUTH. Throws on a bad value without echoing it. */
export function parseReportAuth(raw: string | undefined): ReportAuth | undefined {
  if (raw === undefined || raw === '') return undefined;
  const i = raw.indexOf(':');
  if (i <= 0 || i === raw.length - 1) throw new Error('REPORT_AUTH must be user:password (both non-empty; the user may not contain a colon)');
  return { user: raw.slice(0, i), pass: raw.slice(i + 1) };
}

function argValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function parseReportArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ReportPaths & { serve: boolean; pollMs: number; host: string; run: boolean | undefined; auth: ReportAuth | undefined } {
  const base = env.INIT_CWD ?? process.cwd();
  const path = (v: string | undefined, d: string) => (v ? resolve(base, v) : d);
  const pollRaw = argValue(argv, '--poll') ?? env.REPORT_POLL_MS;
  const pollMs = pollRaw === undefined || pollRaw === '' ? DEFAULT_POLL_MS : Number(pollRaw);
  if (!Number.isFinite(pollMs) || pollMs < 0) throw new Error(`bad poll interval ${pollRaw} (ms, 0 = off)`);
  return {
    live: path(argValue(argv, '--db'), liveDbFile()),
    sim: path(argValue(argv, '--sim-db'), simDbFile()),
    out: path(argValue(argv, '--out'), reportFile()),
    runId: argValue(argv, '--run'),
    serve: argv.includes('--serve'),
    pollMs: Math.floor(pollMs),
    host: argValue(argv, '--host') ?? (env.REPORT_HOST || '127.0.0.1'),
    run: argv.includes('--no-run') ? false : argv.includes('--allow-run') ? true : undefined,
    auth: parseReportAuth(env.REPORT_AUTH),
    anon: argv.includes('--anon'),
  };
}

async function main(): Promise<void> {
  const args = parseReportArgs(process.argv.slice(2));
  const { data, bytes } = writeReport(args);
  for (const l of reportSummary(data, bytes, args.out)) console.log(l);
  if (args.serve) {
    const { serveReport } = await import('./serve.js');
    serveReport(args, { host: args.host, pollMs: args.pollMs, run: args.run, auth: args.auth });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
