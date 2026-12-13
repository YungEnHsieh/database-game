/**
 * Writing matches (spec v2.12 §4.4): one transaction per match — the `matches`
 * row, every `match_players` row and the events (one `match_events` blob,
 * docs/SPEC-events-storage.md) — with reused prepared statements. SqliteSink never throws into the Room.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  BO3_SWEEP,
  BO3_SWEEP_BONUS,
  EVENT_SCHEMA,
  SYSTEM_EVENT_TYPES,
  coinsForMatch,
  endPlaces,
  eventPid,
  levelOf,
  settleTrophies,
  xpForMatch,
  type MatchAward,
  type PlayerAward,
  type MatchEvent,
  type MatchRecord,
  type PlayerRecord,
  type RecordKind,
} from '@typewizard/shared';
import { ProgressionQueries } from './progression.js';
import { ShopQueries } from './shop.js';
import { BOT_RD, RATING_START, RD_START, botRating, scoreOf, update, wpmBoostedRd } from '../rating.js';
import { botRatingShift } from '@typewizard/shared';
import type { MatchSink, StoredMatch, StoredSeries } from './sink.js';

/** Privacy (§7): the DB only ever sees this hash of a browser's clientId. */
export function clientHash(clientId: string | null | undefined): string | null {
  return clientId ? createHash('sha256').update(clientId).digest('hex').slice(0, 16) : null;
}

/** The PlayerRecord as stored in `match_players.summary`: clientId replaced by its hash. */
export function storedPlayer(p: PlayerRecord): PlayerRecord {
  return { ...p, clientId: p.human ? clientHash(p.clientId) : null };
}

/** An event's `pid` (the doer for rename) and `data` = the event without seq / t / type / pid. */
export function eventRow(e: MatchEvent): { pid: string | null; data: Record<string, unknown> } {
  // A plain copy loop: several times faster than rest destructuring on the Pi.
  const rest: Record<string, unknown> = {};
  const src = e as unknown as Record<string, unknown>;
  for (const k in src) if (k !== 'seq' && k !== 't' && k !== 'type' && k !== 'pid') rest[k] = src[k];
  return { pid: eventPid(e), data: rest };
}

/** One event in a `match_events` blob of format 1 (docs/SPEC-events-storage.md §1.1); its seq is its index. */
export type EventTuple = [t_ms: number, type: string, pid: string | null, data: Record<string, unknown>];

/** Format 1: the tuples as UTF-8 JSON, raw deflate. The one place that encodes a `match_events` row. */
export function packTuples(rows: EventTuple[]): { n: number; format: 1; data: Buffer } {
  return { n: rows.length, format: 1, data: deflateRawSync(JSON.stringify(rows)) };
}

/** A match's events as one `match_events` row; seq must be 0..n-1. */
export function packEvents(events: readonly MatchEvent[]): { n: number; format: 1; data: Buffer } {
  return packTuples(
    events.map((e, i): EventTuple => {
      if (e.seq !== i) throw new Error(`event ${i} has seq ${e.seq}`);
      const row = eventRow(e);
      return [Math.round(e.t), e.type, row.pid, row.data];
    }),
  );
}

/** A `match_events` row back to the events (system events carry no pid, rename's doer stays in `by`). */
export function unpackEvents(format: number, data: Uint8Array): MatchEvent[] {
  if (format !== 1) throw new Error(`unknown match_events format ${format}`);
  const rows = JSON.parse(inflateRawSync(data).toString('utf8')) as EventTuple[];
  return rows.map(([t, type, pid, rest], seq) => {
    const p = pid !== null && !SYSTEM_EVENT_TYPES.includes(type as MatchEvent['type']) ? { pid } : {};
    return { seq, t, type, ...p, ...rest } as MatchEvent;
  });
}

export interface MatchStatements {
  match: StatementSync;
  player: StatementSync;
  events: StatementSync;
}

export function prepareMatchStatements(db: DatabaseSync): MatchStatements {
  return {
    match: db.prepare(`INSERT INTO matches (id, schema, event_schema, version, room_id, mode, started_at, ended_at, duration_ms,
        end_reason, islands, island_names, humans, bots, first_hit_ms, hp_timeline, source, private, custom_words, word_list, ranked, season_id, series_id, game_no)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    player: db.prepare(`INSERT INTO match_players (match_id, pid, seat, user_id, client_hash, nick, human, bot_profile, bot_wpm, weapon,
        result, place, final_hp, kills, deaths, joined_at_ms, left_early, user_agent, wpm, wpm_raw, accuracy, keystrokes, shots,
        hits, dmg_dealt, dmg_taken, teleports, dodge_rate, summary, level, hp_max, xp_gain, coin_gain, rating_before, rating_after, rating_dev_before, rating_dev_after,
        trophies_before, trophies_after, phone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    events: db.prepare('INSERT INTO match_events (match_id, n, format, data) VALUES (?, ?, ?, ?)'),
  };
}

const b = (v: boolean) => (v ? 1 : 0);

/**
 * Inserts one match (no transaction of its own). `xpGains` (v2.16): pid → XP the
 * human got (match_players.xp_gain); level / hp_max come from the record (NULL for
 * records from before v2.16). `coinGains` (v2.18): pid → coins (match_players.coin_gain).
 * `ratings` (v2.28, v2.32): pid → [rating_before, rating_after, rating_dev_before, rating_dev_after] (rated public duels only).
 * `trophies` (docs/SPEC-trophies.md): pid → [trophies_before, trophies_after] (the same matches).
 */
/** When the match began (its end − its duration). */
const startedIso = (m: StoredMatch) => new Date(Date.parse(m.record.at) - m.record.durationMs).toISOString();

export function insertMatch(
  st: MatchStatements,
  m: StoredMatch,
  opts: {
    eventSchema: number | null;
    xpGains?: Readonly<Record<string, number>>;
    coinGains?: Readonly<Record<string, number>>;
    ratings?: Readonly<Record<string, readonly [number, number, number, number]>>;
    trophies?: Readonly<Record<string, readonly [number, number]>>;
    /** docs/SPEC-ranked-season.md §3.1: a ranked duel's season (the one current when it started). */
    seasonId?: number | null;
  },
): void {
  const r: MatchRecord = m.record;
  const endedMs = Date.parse(r.at);
  const startedAt = new Date(endedMs - r.durationMs).toISOString();
  st.match.run(
    r.id,
    r.schema,
    opts.eventSchema,
    r.version,
    r.roomId,
    r.mode,
    startedAt,
    r.at,
    r.durationMs,
    r.endReason,
    r.islands,
    JSON.stringify(r.islandNames),
    r.humans,
    r.bots,
    r.firstHitAt,
    JSON.stringify(r.hpTimeline),
    'live',
    b(m.private === true),
    b(m.customWords === true),
    r.wordList ?? 'std',
    b(m.ranked === true),
    opts.seasonId ?? null,
    m.series?.id ?? null,
    m.series?.gameNo ?? null,
  );
  const places = endPlaces(m.events);
  r.players.forEach((p, seat) => {
    const sp = storedPlayer(p);
    st.player.run(
      r.id,
      p.pid,
      seat,
      p.human ? (m.userIds?.[p.pid] ?? null) : null,
      sp.clientId,
      p.nick,
      b(p.human),
      p.human ? null : p.botProfile,
      p.human ? null : p.botWpm,
      p.weapon,
      p.result,
      places.get(p.pid) ?? null,
      p.finalHp,
      p.kills,
      p.deaths,
      p.joinedAtMs,
      b(p.leftEarly),
      p.human ? p.userAgent : null,
      p.wpm,
      p.wpmRaw,
      p.accuracy,
      p.keystrokes,
      p.shots,
      p.hits,
      p.dmgDealt,
      p.dmgTaken,
      p.teleports,
      p.dodgeRate,
      JSON.stringify(sp),
      p.level ?? null,
      p.hpMax ?? null,
      p.human ? (opts.xpGains?.[p.pid] ?? null) : null,
      p.human ? (opts.coinGains?.[p.pid] ?? null) : null,
      opts.ratings?.[p.pid]?.[0] ?? null,
      opts.ratings?.[p.pid]?.[1] ?? null,
      opts.ratings?.[p.pid]?.[2] ?? null,
      opts.ratings?.[p.pid]?.[3] ?? null,
      opts.trophies?.[p.pid]?.[0] ?? null,
      opts.trophies?.[p.pid]?.[1] ?? null,
      // docs/SPEC-mobile-playable.md §1.8: humans only; not said → NULL
      p.human && typeof m.phones?.[p.pid] === 'boolean' ? b(m.phones[p.pid]!) : null,
    );
  });
  const ev = packEvents(m.events);
  st.events.run(r.id, ev.n, ev.format, ev.data);
}

/** Runs `fn` in a transaction (rolled back on any error). */
export function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

export class SqliteSink implements MatchSink {
  private readonly st: MatchStatements;
  private readonly pq: ProgressionQueries;
  private readonly shop: ShopQueries;
  /** Duration of the last write (ms; reports / tests). */
  lastWriteMs = 0;

  constructor(
    readonly db: DatabaseSync,
    private readonly opts: { quiet?: boolean } = {},
  ) {
    this.st = prepareMatchStatements(db);
    this.pq = new ProgressionQueries(db);
    this.shop = new ShopQueries(db);
  }

  /**
   * v2.16: XP, levels and personal records are settled in the same transaction as
   * the match rows (spec §3.4). Returns the award of every human with a (not deleted)
   * account, or null when the write failed (rolled back, nothing awarded).
   * v2.18: coins are settled in the same transaction, right after the XP (spec §3.2).
   */
  write(m: StoredMatch): MatchAward | null {
    if (m.private) return this.writePrivate(m);
    const t0 = performance.now();
    try {
      const award = inTransaction(this.db, () => {
        // docs/SPEC-ranked-bo3.md §6: a series' row comes with its first game written (its season: the one current at its start)
        if (m.series) this.seriesRow(m.series.id, m.series.startedAt);
        const award: MatchAward = {};
        const xpGains: Record<string, number> = {};
        const coinGains: Record<string, number> = {};
        for (const p of m.record.players) {
          const userId = p.human ? (m.userIds?.[p.pid] ?? null) : null;
          if (userId === null) continue;
          const xpBefore = this.pq.xp(userId);
          if (xpBefore === null) {
            // Deleted (or unknown) account: no XP, and none recorded against it;
            // no coins either (coin_gain stays NULL, spec v2.18 §7.2 item 9).
            xpGains[p.pid] = 0;
            continue;
          }
          // spec xp-model §3: the damage share is against the highest HP cap among the others (duel = the opponent).
          const enemyHpMax = Math.max(0, ...m.record.players.filter((o) => o.pid !== p.pid).map((o) => o.hpMax));
          const x = xpForMatch(p, { enemyHpMax });
          // docs/SPEC-ranked-bo3.md §5: a 2 : 0 series' winner gets BO3_SWEEP_BONUS of the series' XP on its last game
          const sweep = m.series?.sweep?.pid === p.pid ? m.series.sweep : null;
          if (sweep) {
            x.sweep = Math.round(BO3_SWEEP_BONUS * (sweep.priorXp + x.total));
            x.total += x.sweep;
          }
          const old = this.pq.records(userId);
          const newRecords: RecordKind[] = [];
          // docs/SPEC-newcomer-path.md §1.7: the first measured WPM is a record too (only WPM; the others still need an old one).
          if (p.wpm !== null && (old.bestWpm === null || p.wpm > old.bestWpm)) newRecords.push('wpm');
          if (old.matches > 0) {
            if (p.accuracy !== null && old.bestAccuracy !== null && p.accuracy > old.bestAccuracy) newRecords.push('accuracy');
            const won = p.result === 'win' && !p.leftEarly;
            if (won && old.fastestWin !== null && m.record.durationMs < old.fastestWin) newRecords.push('fastestWin');
            if (won && old.bestWinStreak > 0 && old.currentWinStreak + 1 > old.bestWinStreak) newRecords.push('winStreak');
          }
          if (!this.pq.addXp(userId, x.total)) {
            xpGains[p.pid] = 0;
            continue;
          }
          xpGains[p.pid] = x.total;
          const xpAfter = xpBefore + x.total;
          // v2.18 §3.2: coins (a 0 gain writes no ledger row; coin_gain is still 0).
          // spec coin-highlights §2.2: this match's row is inserted after the loop, so today() does not see it.
          const coins = coinsForMatch(p, {
            durationMs: m.record.durationMs,
            hpTimeline: m.record.hpTimeline,
            players: m.record.players,
            winStreakBefore: old.currentWinStreak,
            today: this.pq.today(userId, m.record.at),
          });
          if (sweep) {
            coins.sweep = Math.round(BO3_SWEEP_BONUS * (sweep.priorCoins + coins.total));
            coins.total += coins.sweep;
          }
          const coinsBefore = this.shop.coins(userId) ?? 0;
          if (coins.total !== 0 && !this.shop.addCoins(userId, coins.total, 'match', m.record.id, m.record.at)) {
            throw new Error(`coins for user ${userId} not written`);
          }
          coinGains[p.pid] = coins.total;
          award[p.pid] = {
            xpBefore,
            xpGain: x.total,
            xpAfter,
            levelBefore: levelOf(xpBefore),
            levelAfter: levelOf(xpAfter),
            xp: x,
            newRecords,
            coinsBefore,
            coinGain: coins.total,
            coinsAfter: coinsBefore + coins.total,
            coins,
          };
        }
        // v2.28: the hidden rating, after XP and coins (public duels only; FFA is not rated).
        const rated = m.record.mode === 'duel' ? this.rate(m) : undefined;
        // docs/SPEC-ranked-season.md §3.1: a ranked duel belongs to the season current when it started
        const seasonId = m.ranked === true ? (this.pq.season(m.series?.startedAt ?? startedIso(m))?.id ?? null) : null;
        // docs/SPEC-trophies.md: each rated player's trophy change goes on their award too
        for (const [pid, t] of Object.entries(rated?.trophies ?? {})) if (award[pid]) award[pid].trophies = t;
        const trophies = rated && Object.fromEntries(Object.entries(rated.trophies).map(([pid, t]) => [pid, [t.before, t.after] as const]));
        insertMatch(this.st, m, { eventSchema: EVENT_SCHEMA, xpGains, coinGains, ratings: rated?.ratings, trophies, seasonId });
        return award;
      });
      this.lastWriteMs = performance.now() - t0;
      if (!this.opts.quiet) {
        console.log(`[db] match ${m.record.id} (${m.record.mode}, ${m.events.length} events) written in ${this.lastWriteMs.toFixed(1)} ms`);
      }
      return award;
    } catch (err) {
      console.error(`[db] writing match ${m.record.id} failed:`, err);
      return null;
    }
  }

  /**
   * v2.28 §1.1, v2.32: Glicko for every human with a live account, both sides from their
   * pre-match (rating, RD). The opponent: another account's, a bot's (botRating(wpm), BOT_RD),
   * else (1000, RD_START). docs/SPEC-trophies.md: then each one's visible trophies (docs/SPEC-rank-speed-table.md §1.2: against the
   * opponent's trophies before this match; a bot's or an unplaced account's count as mine) —
   * docs/SPEC-ranked-season.md §1, §3.1: only in a ranked duel, of an account placed in the season the match started in, and only
   * if that season is still the current one when it ends.
   */
  private rate(m: StoredMatch): { ratings: Record<string, [number, number, number, number]>; trophies: Record<string, NonNullable<PlayerAward['trophies']>> } {
    const players = m.record.players;
    const before = new Map<string, { userId: number; rating: number; rd: number }>();
    for (const p of players) {
      const userId = p.human ? (m.userIds?.[p.pid] ?? null) : null;
      const r = userId === null ? null : this.pq.rating(userId);
      if (r) before.set(p.pid, { userId: userId!, rating: r.rating, rd: r.ratingDev });
    }
    const out: Record<string, [number, number, number, number]> = {};
    const trophies: Record<string, NonNullable<PlayerAward['trophies']>> = {};
    // docs/SPEC-ranked-bo3.md §5: a series game moves no trophies (settleSeries does, once)
    const season = m.ranked === true && !m.series ? this.pq.season(startedIso(m)) : null;
    const seasonLive = season !== null && this.pq.season(m.record.at)?.id === season.id;
    const ranks = new Map<string, number>();
    if (seasonLive)
      for (const [pid, b] of before) {
        const t = this.pq.placedIn(b.userId, season!) ? this.pq.trophies(b.userId) : null;
        if (t) ranks.set(pid, t.trophies);
      }
    for (const p of players) {
      const me = before.get(p.pid);
      const o = players.find((x) => x !== p);
      if (!me || !o) continue;
      const ob = before.get(o.pid);
      const bot = !(o.human || o.botWpm === null);
      // docs/SPEC-bot-human4.md §2.4: a bot's rating is the curve's at its WPM less its profile's shift
      const [rb, rdb] = bot ? [botRating(o.botWpm!) - botRatingShift(o.botProfile), BOT_RD] : [ob?.rating ?? RATING_START, ob?.rd ?? RD_START];
      // v2.33.8 §4: against a bot, a much faster match than the rating says moves the rating more (human duels: the plain RD)
      const after = update(me.rating, bot ? wpmBoostedRd(me.rating, me.rd, p) : me.rd, rb, rdb, scoreOf(p));
      this.pq.setRating(me.userId, after.rating, after.rd);
      out[p.pid] = [me.rating, after.rating, me.rd, after.rd];
      const t = seasonLive && this.pq.placedIn(me.userId, season!) ? this.pq.trophies(me.userId) : null;
      if (t) {
        const next = settleTrophies(t, ranks.get(o.pid) ?? t.trophies, scoreOf(p));
        this.pq.setTrophies(me.userId, next);
        trophies[p.pid] = { before: t.trophies, gain: next.trophies - t.trophies, after: next.trophies, arenaBefore: t.arena, arenaAfter: next.arena, shieldsBefore: t.shields, shieldsAfter: next.shields };
      }
    }
    return { ratings: out, trophies };
  }

  /** docs/SPEC-ranked-bo3.md §6: the series' row, once (its season: the one current at `startedAt`). */
  private seriesRow(id: string, startedAt: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO series (id, season_id, started_at) VALUES (?, ?, ?)')
      .run(id, this.pq.season(startedAt)?.id ?? null, startedAt);
  }

  /**
   * docs/SPEC-ranked-bo3.md §5, §6: a finished series — its row and seats, and each placed account's trophies moved once: the
   * single-match change for a win or a loss (docs/SPEC-rank-speed-table.md §1.2: against the other seat's trophies before it; a bot's
   * or an unplaced account's count as mine), × BO3_SWEEP for a 2 : 0. Only if the
   * season it started in is still the current one (docs/SPEC-ranked-season.md §3.1) and the account was placed in it.
   */
  settleSeries(s: StoredSeries): Record<number, NonNullable<PlayerAward['trophies']>> | null {
    try {
      return inTransaction(this.db, () => {
        this.seriesRow(s.id, s.startedAt);
        const season = this.pq.season(s.startedAt);
        const live = season !== null && this.pq.season(s.endedAt)?.id === season.id;
        this.db.prepare('UPDATE series SET ended_at = ?, end_reason = ?, games = ? WHERE id = ?').run(s.endedAt, s.endReason, s.games, s.id);
        const seat = this.db.prepare(
          'INSERT INTO series_players (series_id, seat, user_id, nick, human, wins, result, trophies_before, trophies_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        const out: Record<number, NonNullable<PlayerAward['trophies']>> = {};
        // every seat's rank before the series (read first: the other seat's is what each one plays against)
        const pre = new Map(s.players.map((p) => [p.seat, live && p.userId !== null && this.pq.placedIn(p.userId, season!) ? this.pq.trophies(p.userId) : null]));
        for (const p of s.players) {
          const t = pre.get(p.seat) ?? null;
          const other = s.players.find((x) => x.seat !== p.seat);
          if (t) {
            const opp = (other && pre.get(other.seat)?.trophies) ?? t.trophies;
            const next = settleTrophies(t, opp, p.result === 'win' ? 1 : 0, s.sweep ? BO3_SWEEP : 1);
            this.pq.setTrophies(p.userId!, next);
            out[p.seat] = { before: t.trophies, gain: next.trophies - t.trophies, after: next.trophies, arenaBefore: t.arena, arenaAfter: next.arena, shieldsBefore: t.shields, shieldsAfter: next.shields };
          }
          seat.run(s.id, p.seat, p.userId, p.nick, b(p.human), p.wins, p.result, out[p.seat]?.before ?? null, out[p.seat]?.after ?? null);
        }
        return out;
      });
    } catch (err) {
      console.error(`[db] settling series ${s.id} failed:`, err);
      return null;
    }
  }

  /**
   * v2.19 §3.3: a private-room match is stored like any other (private = 1) but awards
   * nothing — xp_gain / coin_gain are 0 for every account holder, no ledger row, no
   * records — so the db:rebuild invariants hold as they are. Always returns null (no award).
   */
  private writePrivate(m: StoredMatch): null {
    const t0 = performance.now();
    try {
      inTransaction(this.db, () => {
        const zero: Record<string, number> = {};
        for (const p of m.record.players) if (p.human && (m.userIds?.[p.pid] ?? null) !== null) zero[p.pid] = 0;
        insertMatch(this.st, m, { eventSchema: EVENT_SCHEMA, xpGains: zero, coinGains: zero });
      });
      this.lastWriteMs = performance.now() - t0;
      if (!this.opts.quiet) console.log(`[db] private match ${m.record.id} (${m.record.mode}) written in ${this.lastWriteMs.toFixed(1)} ms`);
    } catch (err) {
      console.error(`[db] writing private match ${m.record.id} failed:`, err);
    }
    return null;
  }
}
