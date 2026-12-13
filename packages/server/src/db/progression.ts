/**
 * v2.16 progression queries (spec v2.16 §3.4, §3.5): an account's history in
 * `match_players` / `matches` — the WPM average and personal records that the
 * match sink needs to award XP, and the profile panel's numbers. No extra
 * tables, no cache: everything is read from the match rows.
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import {
  COIN_DAILY_UTC_OFFSET_MIN,
  WEAPON_IDS,
  progressionOf,
  r1,
  type DailyProgress,
  type GameMode,
  type MatchResult,
  type Progression,
  type RankState,
  ARENA_FLOORED,
  arenaOfTrophies,
  seedTrophies,
  type WeaponId,
} from '@typewizard/shared';

type Row = Record<string, unknown>;

export const RECENT_MATCHES = 40;

export interface RecordValue {
  value: number;
  /** ISO end time of the match. */
  at: string;
  /** Duel opponent's nick at the time; null in FFA. */
  vs: string | null;
}

/** Personal records before the match being written (null = no data). */
export interface UserRecords {
  matches: number;
  bestWpm: number | null;
  bestAccuracy: number | null;
  fastestWin: number | null;
  bestWinStreak: number;
  currentWinStreak: number;
}

export interface Profile {
  progression: Progression;
  totals: { matches: number; wins: number; losses: number; draws: number };
  records: {
    bestWpm: RecordValue | null;
    bestAccuracy: RecordValue | null;
    fastestWin: RecordValue | null;
    bestWinStreak: number;
    currentWinStreak: number;
  };
  weapons: { weapon: WeaponId; matches: number; wins: number; avgWpm: number | null }[];
  recent: {
    matchId: string;
    at: string;
    mode: GameMode;
    weapon: WeaponId;
    result: MatchResult;
    wpm: number | null;
    accuracy: number | null;
    durationMs: number;
    xpGain: number;
    opponents: { nick: string; weapon: WeaponId; level: number }[];
  }[];
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Longest and trailing run of wins (draws and losses both break a run). */
export function winStreaks(results: readonly string[]): { best: number; current: number } {
  let best = 0;
  let current = 0;
  for (const r of results) {
    current = r === 'win' ? current + 1 : 0;
    if (current > best) best = current;
  }
  return { best, current };
}

/** docs/SPEC-newbie-bot.md (+ docs/SPEC-mobile-playable.md §1.8: `device` picks phone / other matches). */
const recentWpmSql = (device: string) =>
  `SELECT mp.wpm FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = ? AND m.private = 0 AND m.mode = 'duel'
    AND mp.wpm IS NOT NULL AND mp.keystrokes >= 30 AND (mp.wpm_raw IS NULL OR mp.wpm_raw >= 0.5 * mp.wpm) AND ${device}
    ORDER BY m.ended_at DESC, m.rowid DESC LIMIT ?`;

/** docs/SPEC-ranked-season.md §3.1: a row of `seasons`. */
export interface Season {
  id: number;
  number: number;
  startsAt: string;
}

export class ProgressionQueries {
  private readonly st: Record<
    'xp' | 'addXp' | 'rating' | 'setRating' | 'count' | 'results' | 'today' | 'bestWpm' | 'bestAcc' | 'fastestWin' | 'duelOpponent' | 'totals' | 'weapons' | 'recent' | 'opponents' | 'recentWpmPhone' | 'recentWpmOther' | 'trophies' | 'setTrophies' | 'season' | 'seasonAt' | 'place' | 'seen',
    StatementSync
  >;

  constructor(readonly db: DatabaseSync) {
    // ended_at ties (same instant) fall back to insertion order.
    // v2.19: private-room / practice matches never count (averages, records, totals, recent).
    const day = `+${COIN_DAILY_UTC_OFFSET_MIN} minutes`;
    const mine = 'FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = ? AND m.private = 0';
    this.st = {
      xp: db.prepare('SELECT xp, deleted_at FROM users WHERE id = ?'),
      addXp: db.prepare('UPDATE users SET xp = xp + ? WHERE id = ? AND deleted_at IS NULL'),
      rating: db.prepare('SELECT rating, rating_dev, rated_games FROM users WHERE id = ? AND deleted_at IS NULL'),
      // docs/SPEC-newbie-bot.md: the WPM of the latest public duels really typed (as wpmBoostedRd counts them), newest first.
      // docs/SPEC-mobile-playable.md §1.8: on the same kind of device only — phone mode (phone = 1), or not (0 and the old NULL)
      recentWpmPhone: db.prepare(recentWpmSql('mp.phone = 1')),
      recentWpmOther: db.prepare(recentWpmSql('mp.phone IS NOT 1')),
      trophies: db.prepare('SELECT trophies, rank_shields FROM users WHERE id = ? AND deleted_at IS NULL'),
      setTrophies: db.prepare('UPDATE users SET trophies = ?, arena = ?, rank_shields = ? WHERE id = ? AND deleted_at IS NULL'),
      // docs/SPEC-ranked-season.md §3.1: the season current at a time = the latest one started by then
      season: db.prepare('SELECT id, number, starts_at FROM seasons WHERE starts_at <= ? ORDER BY starts_at DESC, id DESC LIMIT 1'),
      seasonAt: db.prepare('SELECT season_placed_at, season_seen_at, rating FROM users WHERE id = ? AND deleted_at IS NULL'),
      place: db.prepare('UPDATE users SET trophies = ?, arena = ?, rank_shields = ?, season_placed_at = ? WHERE id = ? AND deleted_at IS NULL'),
      seen: db.prepare('UPDATE users SET season_seen_at = ? WHERE id = ? AND deleted_at IS NULL'),
      setRating: db.prepare('UPDATE users SET rating = ?, rating_dev = ?, rated_games = rated_games + 1 WHERE id = ? AND deleted_at IS NULL'),
      count: db.prepare(`SELECT COUNT(*) n ${mine}`),
      results: db.prepare(`SELECT mp.result, mp.left_early ${mine} ORDER BY m.ended_at, m.rowid`),
      today: db.prepare(
        `SELECT COALESCE(MAX(mp.result = 'win'), 0) won, COUNT(*) matches, COALESCE(SUM(mp.hits), 0) hits ${mine}
         AND mp.left_early = 0 AND date(m.ended_at, '${day}') = date(?, '${day}')`,
      ),
      bestWpm: db.prepare(`SELECT mp.wpm value, m.ended_at at, m.id, m.mode, mp.pid ${mine} AND mp.wpm IS NOT NULL ORDER BY mp.wpm DESC, m.ended_at, m.rowid LIMIT 1`),
      bestAcc: db.prepare(
        `SELECT mp.accuracy value, m.ended_at at, m.id, m.mode, mp.pid ${mine} AND mp.accuracy IS NOT NULL ORDER BY mp.accuracy DESC, m.ended_at, m.rowid LIMIT 1`,
      ),
      fastestWin: db.prepare(
        `SELECT m.duration_ms value, m.ended_at at, m.id, m.mode, mp.pid ${mine} AND mp.result = 'win' ORDER BY m.duration_ms, m.ended_at, m.rowid LIMIT 1`,
      ),
      duelOpponent: db.prepare('SELECT nick FROM match_players WHERE match_id = ? AND pid <> ? ORDER BY seat LIMIT 1'),
      totals: db.prepare(
        `SELECT COUNT(*) matches,
           COALESCE(SUM(mp.result = 'win' AND mp.left_early = 0), 0) wins,
           COALESCE(SUM(mp.result = 'draw' AND mp.left_early = 0), 0) draws ${mine}`,
      ),
      weapons: db.prepare(
        `SELECT mp.weapon, COUNT(*) matches, COALESCE(SUM(mp.result = 'win' AND mp.left_early = 0), 0) wins, AVG(mp.wpm) avg_wpm ${mine} GROUP BY mp.weapon`,
      ),
      recent: db.prepare(
        `SELECT m.id, m.ended_at, m.mode, m.duration_ms, mp.pid, mp.weapon, mp.result, mp.left_early, mp.wpm, mp.accuracy, mp.xp_gain ${mine}
         ORDER BY m.ended_at DESC, m.rowid DESC LIMIT ${RECENT_MATCHES}`,
      ),
      opponents: db.prepare('SELECT nick, weapon, level FROM match_players WHERE match_id = ? AND pid <> ? ORDER BY seat'),
    };
  }

  /** The account's xp, or null when it does not exist / is deleted. */
  xp(userId: number): number | null {
    const r = this.st.xp.get(userId) as Row | undefined;
    if (!r || r.deleted_at !== null) return null;
    return Number(r.xp);
  }

  /** Adds xp (not to deleted accounts); true when a row was updated. */
  addXp(userId: number, gain: number): boolean {
    return Number(this.st.addXp.run(gain, userId).changes) === 1;
  }

  /** v2.28: the hidden rating and rated-game count; null when the account does not exist / is deleted. */
  rating(userId: number): { rating: number; ratingDev: number; ratedGames: number } | null {
    const r = this.st.rating.get(userId) as Row | undefined;
    return r ? { rating: Number(r.rating), ratingDev: Number(r.rating_dev), ratedGames: Number(r.rated_games) } : null;
  }

  /** docs/SPEC-newbie-bot.md: the measured WPM of the account's latest `n` public duels really typed, newest first. */
  /** docs/SPEC-mobile-playable.md §1.8: `phone` = this join is in phone mode (the phone matches only; else every other one). */
  recentWpm(userId: number, n: number, phone: boolean): number[] {
    return ((phone ? this.st.recentWpmPhone : this.st.recentWpmOther).all(userId, n) as Row[]).map((r) => Number(r.wpm));
  }

  /** docs/SPEC-trophies.md: the visible trophies, rank and demotion shields left (null: no such live account). */
  trophies(userId: number): RankState | null {
    const r = this.st.trophies.get(userId) as Row | undefined;
    // docs/SPEC-rank-division-countdown.md §3: the rank is the trophies' (users.arena is written but never read)
    return r ? { trophies: Number(r.trophies), arena: arenaOfTrophies(Number(r.trophies)), shields: Number(r.rank_shields) } : null;
  }

  setTrophies(userId: number, s: RankState): void {
    this.st.setTrophies.run(s.trophies, s.arena, s.shields, userId);
  }

  /** docs/SPEC-ranked-season.md §3.1: the season current at `nowIso` (null: none has started). */
  season(nowIso: string): Season | null {
    const r = this.st.season.get(nowIso) as Row | undefined;
    return r ? { id: Number(r.id), number: Number(r.number), startsAt: r.starts_at as string } : null;
  }

  /** Whether the account took its starting trophies in `season` (placed at or after its start). */
  placedIn(userId: number, season: Season): boolean {
    const r = this.st.seasonAt.get(userId) as Row | undefined;
    return !!r && r.season_placed_at !== null && (r.season_placed_at as string) >= season.startsAt;
  }

  /**
   * docs/SPEC-ranked-season.md §3.2: the account's starting trophies for the current season (max(0, rating − 1000)), unless it took
   * them already; returns the rank state then (null: no such live account, or no season).
   */
  placeIfNew(userId: number, nowIso: string): RankState | null {
    const season = this.season(nowIso);
    const r = this.st.seasonAt.get(userId) as Row | undefined;
    if (!season || !r) return null;
    if (!this.placedIn(userId, season)) {
      const trophies = seedTrophies(Number(r.rating));
      const arena = arenaOfTrophies(trophies);
      this.st.place.run(trophies, arena, arena > ARENA_FLOORED ? 1 : 0, nowIso, userId);
    }
    return this.trophies(userId);
  }

  /** docs/SPEC-ranked-season.md §5: the season dialog was seen. */
  setSeasonSeen(userId: number, nowIso: string): void {
    this.st.seen.run(nowIso, userId);
  }

  /** v2.28, v2.32: sets the rating and its RD after a rated game (rated_games + 1). */
  setRating(userId: number, rating: number, ratingDev: number): void {
    this.st.setRating.run(rating, ratingDev, userId);
  }

  private streaks(userId: number): { best: number; current: number } {
    const rows = this.st.results.all(userId) as Row[];
    return winStreaks(rows.map((r) => (Number(r.left_early) === 1 ? 'loss' : String(r.result))));
  }

  private record(st: StatementSync, userId: number): RecordValue | null {
    const r = st.get(userId) as Row | undefined;
    if (!r) return null;
    const vs = r.mode === 'duel' ? ((this.st.duelOpponent.get(r.id as string, r.pid as string) as Row | undefined)?.nick as string | undefined) ?? null : null;
    return { value: Number(r.value), at: r.at as string, vs };
  }

  /** spec coin-highlights §2.1, daily-quests §2: public matches (not left early) already on the UTC+8 calendar day of `nowIso`. */
  today(userId: number, nowIso: string): DailyProgress {
    const r = this.st.today.get(userId, nowIso) as Row;
    return { won: Number(r.won) === 1, matches: Number(r.matches), hits: Number(r.hits) };
  }

  /** The records the match being written is compared with (spec §3.4 step 3). */
  records(userId: number): UserRecords {
    const s = this.streaks(userId);
    return {
      matches: Number((this.st.count.get(userId) as Row).n),
      bestWpm: num((this.st.bestWpm.get(userId) as Row | undefined)?.value),
      bestAccuracy: num((this.st.bestAcc.get(userId) as Row | undefined)?.value),
      fastestWin: num((this.st.fastestWin.get(userId) as Row | undefined)?.value),
      bestWinStreak: s.best,
      currentWinStreak: s.current,
    };
  }

  /** GET /api/me/profile (spec §3.5). */
  profile(userId: number, xp: number): Profile {
    const t = this.st.totals.get(userId) as Row;
    const matches = Number(t.matches);
    const wins = Number(t.wins);
    const draws = Number(t.draws);
    const byWeapon = new Map((this.st.weapons.all(userId) as Row[]).map((r) => [r.weapon as string, r]));
    const s = this.streaks(userId);
    return {
      progression: progressionOf(xp),
      totals: { matches, wins, losses: matches - wins - draws, draws },
      records: {
        bestWpm: this.record(this.st.bestWpm, userId),
        bestAccuracy: this.record(this.st.bestAcc, userId),
        fastestWin: this.record(this.st.fastestWin, userId),
        bestWinStreak: s.best,
        currentWinStreak: s.current,
      },
      weapons: WEAPON_IDS.map((w) => {
        const r = byWeapon.get(w);
        const avg = num(r?.avg_wpm);
        return { weapon: w, matches: Number(r?.matches ?? 0), wins: Number(r?.wins ?? 0), avgWpm: avg === null ? null : r1(avg) };
      }),
      recent: (this.st.recent.all(userId) as Row[]).map((r) => ({
        matchId: r.id as string,
        at: r.ended_at as string,
        mode: r.mode as GameMode,
        weapon: r.weapon as WeaponId,
        result: (Number(r.left_early) === 1 ? 'loss' : r.result) as MatchResult,
        wpm: num(r.wpm),
        accuracy: num(r.accuracy),
        durationMs: Number(r.duration_ms),
        xpGain: num(r.xp_gain) ?? 0,
        opponents: (this.st.opponents.all(r.id as string, r.pid as string) as Row[]).map((o) => ({
          nick: o.nick as string,
          weapon: o.weapon as WeaponId,
          level: num(o.level) ?? 1,
        })),
      })),
    };
  }
}
