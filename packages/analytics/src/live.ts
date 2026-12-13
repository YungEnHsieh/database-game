/**
 * Read-only queries on the live match database (spec v2.12.1 §3). Written here on
 * purpose instead of importing server/src/db/read.ts: analytics depends on the
 * file format only. The connection is opened `readOnly: true` (WAL: reading never
 * blocks the dev server writing the same file); the simulation database can be
 * attached to the same connection (`ATTACH DATABASE ? AS sim`) for joins.
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  WEAPON_IDS,
  quantile,
  r1,
  type EndReason,
  type GameMode,
  type MatchRecord,
  type PlayerRecord,
  type WeaponId,
} from '@typewizard/shared';
import { liveDbFile } from './paths.js';

type Row = Record<string, unknown>;

/** A stored match as read back here: the MatchRecord plus its start time and source. */
/** v2.33.7: a stored player with their Glicko rating before / after the match (null: unrated, or a DB without the columns). */
export interface LivePlayer extends PlayerRecord {
  ratingBefore?: number | null;
  ratingAfter?: number | null;
  /** docs/SPEC-mobile-playable.md §1.8: `match_players.phone` (null: not known — old rows, bots; absent: a DB without the column). */
  phone?: boolean | null;
  /** Who played: `u<user_id>` for an account (guests have one too), else `c<client_hash>` (no session), else null. */
  who?: string | null;
}

/**
 * The player a row belongs to: the account first (one account on several browsers is one player; several accounts on one browser
 * are several), the browser only without one. A MatchRecord that was not read here has no `who`: its client hash.
 */
export function whoOf(p: PlayerRecord): string | null {
  const w = (p as LivePlayer).who;
  if (w !== undefined) return w;
  return p.clientId != null ? `c${p.clientId}` : null;
}

export interface LiveMatch extends MatchRecord {
  startedAt: string;
  source: string;
  players: LivePlayer[];
  /** docs/SPEC-ranked-bo3.md: a ranked duel; the series it is a game of, and which game (older databases: none). */
  ranked?: boolean;
  seriesId?: string | null;
  gameNo?: number | null;
}

/** Open the live database read only; null when the file does not exist. */
export function openLiveDb(path = liveDbFile()): DatabaseSync | null {
  if (path !== ':memory:' && !existsSync(path)) return null;
  return new DatabaseSync(path, { readOnly: true });
}

/** Attach the simulation database (read only through a read-only connection) as `sim`. */
export function attachSim(db: DatabaseSync, path: string): void {
  db.prepare('ATTACH DATABASE ? AS sim').run(path);
}

export function hasTable(db: DatabaseSync, table: string, schema = 'main'): boolean {
  return !!db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

/** v2.19: does `table` have `column` (a DB from before migration 005 has no `matches.private`)? */
export function hasColumn(db: DatabaseSync, table: string, column: string, schema = 'main'): boolean {
  return (db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as Row[]).some((c) => c.name === column);
}

/**
 * v2.19: `AND m.private = 0` when the column exists (private-room matches never enter the statistics).
 * v2.23–v2.28 also kept only `word_list = 'std'`; v2.29 ranked duels draw a tier, so the list is no
 * longer filtered here — callers group by it (`readLiveMatches(…, { wordList })`, `wordListCounts`).
 */
function publicOnly(db: DatabaseSync, schema = 'main', alias = 'm'): string {
  return hasColumn(db, 'matches', 'private', schema) ? ` AND ${alias}.private = 0` : '';
}

/**
 * docs/SPEC-mobile-playable.md §1.8: `AND NOT EXISTS (a seat of the match played in phone mode)` when the column exists. A phone
 * match leaves the balance / calibration data whole (both seats: a desktop player's numbers against a phone player are not a
 * desktop duel either); phone = 0 and NULL (old rows, older clients, bots) stay in.
 */
export function noPhone(db: DatabaseSync, schema = 'main', alias = 'm'): string {
  return hasColumn(db, 'match_players', 'phone', schema)
    ? ` AND NOT EXISTS (SELECT 1 FROM ${schema}.match_players ph WHERE ph.match_id = ${alias}.id AND ph.phone = 1)`
    : '';
}

/**
 * docs/SPEC-game-guide.md §1.8 (docs/SPEC-first-match-teaches.md §1.8): `AND word_list NOT LIKE 'guide%'` when the column
 * exists — the game-guide matches (guide1–guide3: short words, the guide bot or a softened fill bot, not the real one) stay out
 * of what fits or checks the bot model against real matches: calibrate, botcompare, likeness, botbody and the report's
 * `expectedVsActual`. The report itself keeps them.
 */
export function noGuide(db: DatabaseSync, schema = 'main', alias = 'm'): string {
  return hasColumn(db, 'matches', 'word_list', schema) ? ` AND ${alias}.word_list NOT LIKE 'guide%'` : '';
}

/** docs/SPEC-mobile-playable.md §1.8: a match read with `withPhone` that a phone-mode player was in. */
export function phoneMatch(m: { players: readonly LivePlayer[] }): boolean {
  return m.players.some((p) => p.phone === true);
}

export interface LiveReadOptions {
  /** v2.29: only matches on this word list ('std', 'tier:4-4'…); a DB without the column is all 'std'. */
  wordList?: string;
  /** Only the private-room / practice matches (the default reads only public ones). The report's real-game charts show them next to the public ones. */
  privateOnly?: boolean;
  /**
   * docs/SPEC-mobile-playable.md §1.8: keep the matches a phone-mode player was in (the default leaves them out, `noPhone`);
   * each player then carries `phone` — for a reader that lists a player's own history and drops them itself (`phoneMatch`).
   */
  withPhone?: boolean;
  /** docs/SPEC-game-guide.md §1.8: leave the game-guide matches out (`word_list` guide1–guide3; the default keeps them) — the bot-model tools. */
  noGuide?: boolean;
}

/**
 * Every stored public match, oldest first; players in seat order, `clientId` = the client hash.
 * v2.19: private-room / practice matches are left out (custom word lists skew WPM and hit rates);
 * v2.29: every word list unless `opts.wordList` (each match carries its `wordList`).
 * docs/SPEC-mobile-playable.md §1.8: matches a phone-mode player was in are left out too, unless `opts.withPhone`.
 * docs/SPEC-game-guide.md §1.8: the game-guide matches (`word_list` guide1–guide3) are read too, unless `opts.noGuide`.
 */
export function readLiveMatches(db: DatabaseSync, schema = 'main', opts: LiveReadOptions = {}): LiveMatch[] {
  if (!hasTable(db, 'matches', schema)) return [];
  const phoneCol = hasColumn(db, 'match_players', 'phone', schema);
  const hasList = hasColumn(db, 'matches', 'word_list', schema);
  if (opts.wordList !== undefined && !hasList && opts.wordList !== 'std') return [];
  const byList = opts.wordList !== undefined && hasList;
  const matches = db
    .prepare(`SELECT * FROM ${schema}.matches m WHERE 1 = 1${opts.privateOnly ? (hasColumn(db, 'matches', 'private', schema) ? ' AND m.private = 1' : ' AND 0') : publicOnly(db, schema)}${byList ? ' AND m.word_list = ?' : ''}${opts.withPhone ? '' : noPhone(db, schema)}${opts.noGuide ? noGuide(db, schema) : ''} ORDER BY ended_at, id`)
    .all(...(byList ? [opts.wordList!] : [])) as Row[];
  const rated = hasColumn(db, 'match_players', 'rating_after', schema);
  const players = db.prepare(
    `SELECT client_hash, user_id, summary${rated ? ', rating_before, rating_after' : ''}${phoneCol ? ', phone' : ''} FROM ${schema}.match_players WHERE match_id = ? ORDER BY seat`,
  );
  return matches.map((m) => {
    const ps = (players.all(m.id as string) as Row[]).map((r) => ({
      ...(JSON.parse(r.summary as string) as PlayerRecord),
      clientId: (r.client_hash as string | null) ?? null,
      who: r.user_id != null ? `u${r.user_id}` : r.client_hash != null ? `c${r.client_hash}` : null,
      ...(rated ? { ratingBefore: r.rating_before == null ? null : Number(r.rating_before), ratingAfter: r.rating_after == null ? null : Number(r.rating_after) } : {}),
      ...(phoneCol ? { phone: r.phone == null ? null : Number(r.phone) === 1 } : {}),
    }));
    return {
      schema: Number(m.schema) as MatchRecord['schema'],
      id: m.id as string,
      version: m.version as string,
      at: m.ended_at as string,
      startedAt: m.started_at as string,
      source: m.source as string,
      roomId: m.room_id as string,
      mode: m.mode as GameMode,
      islands: Number(m.islands),
      islandNames: JSON.parse(m.island_names as string),
      durationMs: Number(m.duration_ms),
      endReason: m.end_reason as EndReason,
      winner: ps.find((p) => p.result === 'win')?.pid ?? null,
      humans: Number(m.humans),
      bots: Number(m.bots),
      botProfile: ps.find((p) => !p.human)?.botProfile ?? null,
      hpTimeline: JSON.parse(m.hp_timeline as string),
      firstHitAt: m.first_hit_ms === null ? null : Number(m.first_hit_ms),
      players: ps,
      ...(m.word_list !== undefined ? { wordList: m.word_list as string } : {}),
      ...(m.ranked !== undefined ? { ranked: Number(m.ranked) === 1 } : {}),
      ...(m.series_id !== undefined ? { seriesId: (m.series_id as string | null) ?? null, gameNo: m.game_no == null ? null : Number(m.game_no) } : {}),
    };
  });
}

/** v2.29: public matches per word list (a DB without the column: all 'std'), most matches first; no phone matches (`noPhone`); docs/SPEC-game-guide.md §1.8: the game-guide matches count (guide1–guide3 each a list of its own). */
export interface WordListCount {
  wordList: string;
  matches: number;
  humanMatches: number;
}

export function wordListCounts(db: DatabaseSync, schema = 'main'): WordListCount[] {
  if (!hasTable(db, 'matches', schema)) return [];
  const col = hasColumn(db, 'matches', 'word_list', schema) ? 'm.word_list' : "'std'";
  const rows = db
    .prepare(
      `SELECT ${col} AS word_list, COUNT(*) AS n, SUM(CASE WHEN m.humans > 0 THEN 1 ELSE 0 END) AS h
         FROM ${schema}.matches m WHERE 1 = 1${publicOnly(db, schema)}${noPhone(db, schema)} GROUP BY 1 ORDER BY n DESC, word_list`,
    )
    .all() as Row[];
  return rows.map((r) => ({ wordList: String(r.word_list), matches: Number(r.n), humanMatches: Number(r.h ?? 0) }));
}

/** v2.29: one line for people — 'std 12、tier:4-4 3' (human matches in brackets when fewer). */
export function wordListCountsLine(counts: readonly WordListCount[]): string {
  return counts.map((c) => `${c.wordList} ${c.matches}${c.humanMatches !== c.matches ? `（真人 ${c.humanMatches}）` : ''}`).join('、');
}

// ---------------------------------------------------------------- derived views

/** A duel with at least one human: the human (first human seat) and the opponent. */
export interface HumanDuel {
  matchId: string;
  at: string;
  version: string;
  human: PlayerRecord;
  opponent: PlayerRecord;
}

/** v2.21.2 §3.2: the x of a player's duels = their median wpm over ≥ 3 duels with one (by player, `whoOf`). */
export function duelMedianWpm(matches: readonly MatchRecord[]): Map<string, number> {
  const duels = matches.filter((m) => m.mode === 'duel' && m.players.length === 2);
  return new Map(clientStats(duels).flatMap((c) => (c.who !== null && c.wpmGames >= 3 ? [[c.who, r1(c.medianWpm!)] as const] : [])));
}

/**
 * v2.33.7: a human who was actually playing: the match log's `wpm` leaves pauses over 2 s out, so a player who mostly sat still and
 * typed a few fast words still shows a high WPM; `wpmRaw` counts the whole match. Below ENGAGED_MIN of their own WPM the match says
 * nothing about their speed (the "40 WPM faster and lost" matches). No wpmRaw (old records): kept.
 */
export const ENGAGED_MIN = 0.5;
export function engaged(p: Pick<PlayerRecord, 'wpm' | 'wpmRaw'>): boolean {
  return p.wpm == null || p.wpmRaw == null || p.wpm <= 0 || p.wpmRaw / p.wpm >= ENGAGED_MIN;
}

export function humanDuels(matches: readonly MatchRecord[]): HumanDuel[] {
  const out: HumanDuel[] = [];
  for (const m of matches) {
    if (m.mode !== 'duel' || m.players.length !== 2) continue;
    const human = m.players.find((p) => p.human);
    if (!human) continue;
    out.push({ matchId: m.id, at: m.at, version: m.version, human, opponent: m.players.find((p) => p !== human)! });
  }
  return out;
}

export interface ClientStats {
  /** The player (`whoOf`: u<account> or c<client hash>; null: humans without either, pooled). */
  who: string | null;
  /** The most recent nick. */
  nick: string;
  games: number;
  medianWpm: number | null;
  /** v2.21.2: rows with a wpm (the ones medianWpm is over). */
  wpmGames: number;
  wins: number;
  weapons: WeaponId[];
  lastAt: string;
  /** v2.38.2: the rating after their latest rated match (now: it only moves with rated matches); null: never rated. */
  rating: number | null;
  /** docs/SPEC-trophies.md: the account's trophies and rank now (`users`); null: no account, or no rank yet. */
  trophies: number | null;
  arena: number | null;
}

/**
 * docs/SPEC-trophies.md: each live account's trophies and rank now, by `whoOf` key (u<id>). docs/SPEC-ranked-season.md §3.1:
 * where seasons exist, only accounts placed in the current one (the others' trophies are left over from before).
 */
export function accountRanks(db: DatabaseSync, schema = 'main'): Map<string, { trophies: number; arena: number }> {
  const out = new Map<string, { trophies: number; arena: number }>();
  if (!hasTable(db, 'users', schema) || !hasColumn(db, 'users', 'trophies', schema)) return out;
  const seasons = hasTable(db, 'seasons', schema) && hasColumn(db, 'users', 'season_placed_at', schema);
  const start = seasons
    ? ((db.prepare(`SELECT starts_at FROM ${schema}.seasons WHERE starts_at <= ? ORDER BY starts_at DESC LIMIT 1`).get(new Date().toISOString()) as Row | undefined)?.starts_at as string | undefined)
    : undefined;
  const rows = db.prepare(`SELECT id, trophies, arena${seasons ? ', season_placed_at' : ''} FROM ${schema}.users WHERE deleted_at IS NULL`).all() as Row[];
  for (const r of rows) {
    if (seasons && (start === undefined || r.season_placed_at == null || String(r.season_placed_at) < start)) continue;
    out.set(`u${r.id}`, { trophies: Number(r.trophies), arena: Number(r.arena) });
  }
  return out;
}

/** Per player (`whoOf`: the account, else the browser): games, latest nick, median WPM, wins, weapons used — most games first. */
export function clientStats(matches: readonly MatchRecord[], ranks: ReadonlyMap<string, { trophies: number; arena: number }> = new Map()): ClientStats[] {
  // v2.38.2: LivePlayer (a stored match's player carries its rating; a MatchRecord's never does)
  const by = new Map<string | null, { m: MatchRecord; p: LivePlayer }[]>();
  for (const m of matches) {
    for (const p of m.players) {
      if (!p.human) continue;
      const k = whoOf(p);
      if (!by.has(k)) by.set(k, []);
      by.get(k)!.push({ m, p });
    }
  }
  return [...by]
    .map(([who, rows]) => {
      const latest = rows.reduce((a, b) => (b.m.at > a.m.at ? b : a));
      const wpms = rows.flatMap((r) => (r.p.wpm === null ? [] : [r.p.wpm])).sort((a, b) => a - b);
      const used = new Set(rows.map((r) => r.p.weapon));
      const rated = rows.filter((r) => r.p.ratingAfter != null);
      const lastRated = rated.length ? rated.reduce((a, b) => (b.m.at > a.m.at ? b : a)) : null;
      return {
        who,
        nick: latest.p.nick,
        games: rows.length,
        medianWpm: wpms.length ? quantile(wpms, 0.5) : null,
        wpmGames: wpms.length,
        wins: rows.filter((r) => r.p.result === 'win').length,
        weapons: WEAPON_IDS.filter((w) => used.has(w)),
        lastAt: latest.m.at,
        rating: lastRated ? lastRated.p.ratingAfter! : null,
        trophies: who === null ? null : (ranks.get(who)?.trophies ?? null),
        arena: who === null ? null : (ranks.get(who)?.arena ?? null),
      };
    })
    .sort((a, b) => b.games - a.games || b.lastAt.localeCompare(a.lastAt));
}

export interface HistBin {
  from: number;
  to: number;
  count: number;
  /** The last bin: every WPM from `from` up (a broken row can hold tens of thousands; it must not stretch the axis). */
  over?: boolean;
}

/** Above this the histogram stops: nobody types this fast, so those rows land in one "150+" bin. */
export const WPM_HIST_CAP = 150;

/** Human rows' WPM in bins of `width` (aligned to multiples of it, so to the ladder's 5s). */
export function wpmHistogram(matches: readonly MatchRecord[], width = 5, cap = WPM_HIST_CAP): HistBin[] {
  const wpms = matches.flatMap((m) => m.players.filter((p) => p.human && p.wpm !== null).map((p) => p.wpm!));
  if (!wpms.length) return [];
  const lo = Math.floor(Math.min(...wpms, cap) / width) * width;
  const hi = Math.floor(Math.min(Math.max(...wpms), cap) / width) * width;
  const bins: HistBin[] = [];
  for (let f = lo; f <= hi; f += width) bins.push({ from: f, to: f + width, count: 0 });
  for (const w of wpms) {
    if (w >= cap) {
      const last = bins[bins.length - 1]!;
      if (last.from === cap) last.over = true;
      else bins.push({ from: cap, to: cap + width, count: 0, over: true });
      bins[bins.length - 1]!.count++;
    } else bins[Math.floor((w - lo) / width)]!.count++;
  }
  return bins;
}

/**
 * Damage dealt per weapon, split into direct / ult / scorch / shatter / vine (same keys as sim metrics), by the players `pick`
 * keeps (default: the humans; v2.33.5 also the bots of human-vs-bot duels).
 */
export function humanDamage(matches: readonly MatchRecord[], pick: (p: MatchRecord['players'][number]) => boolean = (p) => p.human): Record<WeaponId, Record<string, number>> {
  const out = Object.fromEntries(WEAPON_IDS.map((w): [string, Record<string, number>] => [w, { dmgDirect: 0, dmgUlt: 0, dmgScorch: 0, dmgShatter: 0, dmgVine: 0 }])) as Record<WeaponId, Record<string, number>>;
  for (const m of matches) {
    for (const p of m.players) {
      if (!pick(p)) continue;
      const d = out[p.weapon];
      if (!d) continue;
      // Records before v2.13 have no shatter field.
      const shatter = p.shatterDealt ?? 0;
      const vine = p.vineDealt ?? 0;
      d.dmgDirect! += p.dmgDealt - p.ultDmgDealt - p.scorchDealt - shatter - vine;
      d.dmgUlt! += p.ultDmgDealt;
      d.dmgScorch! += p.scorchDealt;
      d.dmgShatter! += shatter;
      d.dmgVine! += vine;
    }
  }
  return out;
}

// ---------------------------------------------------------------- live × sim join

/** A human duel next to what the simulation predicts for the human's weapon at the nearest equal-speed tier. */
export interface ExpectedRow {
  matchId: string;
  at: string;
  pid: string;
  weapon: WeaponId;
  opponentWeapon: WeaponId;
  opponentHuman: boolean;
  opponentBotWpm: number | null;
  /** This match's wpm. */
  wpm: number;
  /** v2.21.2: the x the tier is matched on — the player's median over their duels (duelMedianWpm), else this match's wpm. */
  x: number;
  result: string;
  /** The ladder tier `x` was matched to (null: no sim cell for this weapon pair). */
  tier: number | null;
  /** Simulated wins of the human's weapon / decided games at that tier. */
  simWins: number | null;
  simDecided: number | null;
}

/**
 * Every human duel row of `main` next to the equal-speed cell of run `runId` in the
 * attached `sim` schema — same weapon pair (either order), tier nearest to the
 * human's x (`medians` by player — the account, else the client hash — else the match's wpm; ties → the lower tier).
 * v2.21.2: SQL reads the rows, the tier choice is here (SQLite has no median), which
 * replaces v2.12.1's single cross-database query. Phone matches are left out (`noPhone`); docs/SPEC-game-guide.md §1.8: so are
 * the game-guide matches (`noGuide` — their bot does not play as its `bot_wpm` says).
 */
export function expectedVsActual(db: DatabaseSync, runId: string, medians: ReadonlyMap<string, number> = new Map()): ExpectedRow[] {
  if (!hasTable(db, 'matches') || !hasTable(db, 'sim_results', 'sim')) return [];
  const rows = db
    .prepare(
      `SELECT m.id AS match_id, m.ended_at AS at, h.pid, h.client_hash, h.user_id, h.weapon AS weapon, h.wpm AS wpm, h.result AS result,
              o.weapon AS o_weapon, o.human AS o_human, o.bot_wpm AS o_bot_wpm
         FROM main.matches m
         JOIN main.match_players h ON h.match_id = m.id AND h.human = 1
         JOIN main.match_players o ON o.match_id = m.id AND o.pid <> h.pid
        WHERE m.mode = 'duel' AND m.humans + m.bots = 2 AND h.wpm IS NOT NULL${publicOnly(db)}${noPhone(db)}${noGuide(db)}
        ORDER BY m.ended_at DESC, h.pid`,
    )
    .all() as Row[];
  const cells = db
    .prepare(
      `SELECT weapon_a, weapon_b, wpm_a, SUM(wins_a) AS wa, SUM(wins_b) AS wb
         FROM sim.sim_results WHERE run_id = ? AND wpm_a = wpm_b GROUP BY weapon_a, weapon_b, wpm_a ORDER BY wpm_a`,
    )
    .all(runId) as Row[];
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => {
    const weapon = r.weapon as WeaponId;
    const ow = r.o_weapon as WeaponId;
    const wpm = Number(r.wpm);
    const who = r.user_id != null ? `u${r.user_id}` : r.client_hash != null ? `c${r.client_hash}` : null;
    const x = (who !== null ? medians.get(who) : undefined) ?? wpm;
    let c: Row | null = null;
    for (const k of cells) {
      if (!((k.weapon_a === weapon && k.weapon_b === ow) || (k.weapon_a === ow && k.weapon_b === weapon))) continue;
      if (!c || Math.abs(Number(k.wpm_a) - x) < Math.abs(Number(c.wpm_a) - x)) c = k;
    }
    return {
      matchId: r.match_id as string,
      at: r.at as string,
      pid: r.pid as string,
      weapon,
      opponentWeapon: ow,
      opponentHuman: Number(r.o_human) === 1,
      opponentBotWpm: n(r.o_bot_wpm),
      wpm,
      x,
      result: r.result as string,
      tier: c ? Number(c.wpm_a) : null,
      simWins: c ? Number(c.weapon_a === weapon ? c.wa : c.wb) : null,
      simDecided: c ? Number(c.wa) + Number(c.wb) : null,
    };
  });
}
