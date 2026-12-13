/**
 * Where a finished match goes (spec v2.12 §4.4). Room only knows this interface,
 * never the database: the server passes a SqliteSink (store.ts), tests and
 * simulations pass nothing.
 */
import type { MatchAward, MatchEvent, MatchRecord, PlayerAward } from '@typewizard/shared';

export interface StoredMatch {
  record: MatchRecord;
  events: MatchEvent[];
  /**
   * v2.15: account of each human (pid → users.id; guests too). Only goes to
   * `match_players.user_id` — PlayerRecord stays without it, like clientId.
   */
  userIds?: Readonly<Record<string, number | null>>;
  /**
   * docs/SPEC-mobile-playable.md §1.8: pid → whether the human played in phone mode (null / missing: not said). Only goes to
   * `match_players.phone` (analysis only) — never into PlayerRecord, which clients see.
   */
  phones?: Readonly<Record<string, boolean | null>>;
  /**
   * v2.19: a private-room (or practice) match — no XP, no coins, `matches.private = 1`, left
   * out of every statistic. Set by the RoomDirectory's sink wrapper, never by Room.
   */
  private?: boolean;
  /** v2.19: the match used a custom word list (`matches.custom_words`). */
  customWords?: boolean;
  /** docs/SPEC-ranked-season.md §1: a ranked public duel (`matches.ranked`): only these move the trophies. Set by Room. */
  ranked?: boolean;
  /**
   * docs/SPEC-ranked-bo3.md §5, §6: a game of a ranked series — it moves the hidden rating, XP and coins as any duel but no
   * trophies (the series does, `settleSeries`); `sweep`: this game ends a 2 : 0 series, its winner `pid` gets BO3_SWEEP_BONUS of the
   * series' XP and coins (`prior`: its first game's) on top.
   */
  series?: { id: string; gameNo: number; startedAt: string; sweep?: { pid: string; priorXp: number; priorCoins: number } };
}

/** docs/SPEC-ranked-bo3.md §5, §6: a finished ranked series, settled once. */
export interface StoredSeries {
  id: string;
  /** When its first game began / its last ended (ISO): the season is the one current at the start, and still at the end. */
  startedAt: string;
  endedAt: string;
  endReason: 'won' | 'surrender' | 'none';
  games: number;
  sweep: boolean;
  players: { seat: number; userId: number | null; nick: string; human: boolean; wins: number; result: 'win' | 'loss' }[];
}

export interface MatchSink {
  /**
   * Must not throw (a failing write is logged and dropped). v2.16: returns the XP
   * award of the match's account holders (null: nothing written / no accounts).
   */
  write(m: StoredMatch): MatchAward | null;
  /** docs/SPEC-ranked-bo3.md §5: the series' trophies, seat → change (only placed accounts of the season); null: nothing written. */
  settleSeries?(s: StoredSeries): Record<number, NonNullable<PlayerAward['trophies']>> | null;
}
