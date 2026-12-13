/**
 * Coins (v2.18; highlights in docs/SPEC-coin-highlights.md, revised in docs/SPEC-coin-highlights-v2.md): a formula of its own, independent of XP.
 * 0 for leaving early, else 10 for finishing + 10 win / 5 draw + up to three highlights
 * + a win-streak milestone + the day's first win + the daily quests (docs/SPEC-daily-quests.md).
 */
import type { PlayerRecord } from './protocol.js';

export const COIN_BASE = 10;
export const COIN_WIN = 10;
export const COIN_DRAW = 5;

/** Highlights: at most COIN_TAGS_MAX per match, taken in COIN_TAG_ORDER. */
export type CoinTag = 'flawless' | 'close' | 'comeback' | 'parry' | 'dominant' | 'finisher' | 'deadeye' | 'sharp' | 'nimble' | 'guard' | 'valiant' | 'streak3' | 'streak5' | 'streak10' | 'daily' | 'questMatches' | 'questHits' | 'questAll';
export const COIN_TAG_COINS: Readonly<Record<CoinTag, number>> = {
  flawless: 10, close: 6, comeback: 6, parry: 6, valiant: 5, dominant: 4, finisher: 4, deadeye: 4, sharp: 4, nimble: 4, guard: 4,
  streak3: 3, streak5: 5, streak10: 8,
  daily: 30, questMatches: 15, questHits: 15, questAll: 30,
};
/** Pick order (highest coins first; daily, streak* and quest* take no highlight slot). */
export const COIN_TAG_ORDER: readonly CoinTag[] = ['flawless', 'comeback', 'close', 'parry', 'valiant', 'dominant', 'finisher', 'deadeye', 'sharp', 'nimble', 'guard'];
export const COIN_TAGS_MAX = 3;
export const COIN_FLAWLESS_INCOMING = 6; // flawless: won, ≥ 6 enemy attacks at me, dmgTaken 0 (every source; healing does not undo it)
export const COIN_CLOSE_HP = 0.2; // close: finalHp / hpMax ≤ 0.2
export const COIN_COMEBACK_GAP = 0.3; // comeback: at some hpTimeline sample my HP share ≤ the opponent's − 0.3
export const COIN_DOMINANT_HP = 0.8; // dominant: won with finalHp / hpMax ≥ 0.8, not flawless
export const COIN_DEADEYE_RATE = 0.9; // deadeye: hits / shots ≥ 0.9 and shots ≥ COIN_DEADEYE_SHOTS (the results radar's hit rate)
export const COIN_DEADEYE_SHOTS = 10;
export const COIN_SHARP_ACC = 0.95; // sharp: typing accuracy ≥ 0.95 and submits ≥ COIN_SHARP_SUBMITS
export const COIN_SHARP_SUBMITS = 15;
export const COIN_NIMBLE_RATE = 0.7; // nimble: 1 − ignoreRate ≥ 0.7 over ≥ COIN_NIMBLE_INCOMING enemy attacks (the radar's dodge)
export const COIN_NIMBLE_INCOMING = 10;
export const COIN_VALIANT_HP = 0.3; // valiant: lost and the opponent ended under 30% HP
export const COIN_PARRY_ULTS = 1; // parry: blocked ≥ 1 enemy ultimate with the shield
export const COIN_GUARD_BLOCKS = 3; // guard: ≥ 3 shield blocks
export const COIN_FINISHER_KILLS = 1; // finisher: won, and an ultimate of mine took the opponent's last HP
export const COIN_STREAK_MILESTONES: Readonly<Record<number, CoinTag>> = { 3: 'streak3', 5: 'streak5', 10: 'streak10' };
/** The day of "first win today": the UTC+8 calendar day (players are mostly in Taiwan). */
export const COIN_DAILY_UTC_OFFSET_MIN = 480;
/** Daily quests (docs/SPEC-daily-quests.md): first win (the `daily` tag), QUEST_MATCHES finished, QUEST_HITS hits, then all three. */
export const QUEST_MATCHES = 3;
/** Simulated duels land 6–10 hits a match (median), so 25 is about 3–5 matches. */
export const QUEST_HITS = 25;
/**
 * One match's cap (docs/SPEC-coin-highlights-v2.md §1.2): 10 + 10 + flawless 10 + parry 6 + one 4-coin tag (flawless takes no damage,
 * so it excludes comeback, close and dominant) + streak10 8 + daily 30 + questMatches 15 + questHits 15 + questAll 30 = 138.
 */
export const COIN_MAX_PER_MATCH = 138;

/** Today's (UTC+8) public matches not left early, before the one being settled; also GET /api/me `quests`. */
export interface DailyProgress {
  won: boolean;
  matches: number;
  hits: number;
}
/** How many of the three daily quests are done (0..3). */
export function questsDone(d: DailyProgress): number {
  return Number(d.won) + Number(d.matches >= QUEST_MATCHES) + Number(d.hits >= QUEST_HITS);
}

export interface CoinBreakdown {
  total: number;
  /** 10, or 0 for leaving early. */
  base: number;
  /** 10 / 5 / 0. */
  outcome: number;
  /** Only the earned ones, in display order: highlights by COIN_TAG_ORDER, then streak, daily, quests. */
  tags: Array<{ tag: CoinTag; coins: number }>;
  /** docs/SPEC-ranked-bo3.md §5: a 2 : 0 series winner's bonus, on its last game (absent: none). */
  sweep?: number;
}

/** What coinsForMatch needs beyond the PlayerRecord; all given by the caller (store.write). */
export interface CoinContext {
  durationMs: number;
  /** MatchRecord.hpTimeline: [t, ...hp] with hp in `players` order. */
  hpTimeline: ReadonlyArray<readonly [number, ...(number | null)[]]>;
  /** MatchRecord.players (the opponent, both hpMax, the hpTimeline column). */
  players: readonly PlayerRecord[];
  /** The win streak before this match (ProgressionQueries.records().currentWinStreak). */
  winStreakBefore: number;
  /** Today's progress before this match (ProgressionQueries.today()); a quest pays in the match that crosses it. */
  today: DailyProgress;
}

/** Coins for one match: 0 (left early) or 10..COIN_MAX_PER_MATCH. Pure. */
export function coinsForMatch(p: PlayerRecord, ctx: CoinContext): CoinBreakdown {
  if (p.leftEarly) return { total: 0, base: 0, outcome: 0, tags: [] };
  const win = p.result === 'win';
  const outcome = win ? COIN_WIN : p.result === 'draw' ? COIN_DRAW : 0;
  const duel = ctx.players.length === 2;
  const opp = duel ? ctx.players.find((o) => o.pid !== p.pid) : undefined;
  const meCol = ctx.players.findIndex((o) => o.pid === p.pid) + 1;
  const oppCol = opp ? ctx.players.indexOf(opp) + 1 : -1;
  const share = (hp: number, max: number) => (max > 0 ? hp / max : 0);
  const flawless = win && p.incoming >= COIN_FLAWLESS_INCOMING && p.dmgTaken === 0;
  const hit: Record<string, boolean> = {
    flawless,
    close: win && !flawless && share(p.finalHp, p.hpMax) <= COIN_CLOSE_HP,
    // close, comeback (and dominant) mean having lost HP, so never with flawless (also keeps COIN_MAX_PER_MATCH on inconsistent input)
    comeback:
      win &&
      !flawless &&
      !!opp &&
      ctx.hpTimeline.some((row) => {
        const me = row[meCol];
        const o = row[oppCol];
        return me != null && o != null && share(me, p.hpMax) <= share(o, opp.hpMax) - COIN_COMEBACK_GAP;
      }),
    valiant: p.result === 'loss' && !!opp && share(opp.finalHp, opp.hpMax) < COIN_VALIANT_HP,
    dominant: win && !flawless && share(p.finalHp, p.hpMax) >= COIN_DOMINANT_HP,
    deadeye: p.shots >= COIN_DEADEYE_SHOTS && p.hits / p.shots >= COIN_DEADEYE_RATE,
    sharp: p.accuracy !== null && p.accuracy >= COIN_SHARP_ACC && p.submits >= COIN_SHARP_SUBMITS,
    nimble: p.ignoreRate !== null && p.incoming >= COIN_NIMBLE_INCOMING && 1 - p.ignoreRate >= COIN_NIMBLE_RATE,
    parry: p.ultsBlocked >= COIN_PARRY_ULTS,
    guard: p.shieldBlocks >= COIN_GUARD_BLOCKS,
    finisher: win && (p.ultKills ?? 0) >= COIN_FINISHER_KILLS,
  };
  const tags: CoinTag[] = COIN_TAG_ORDER.filter((t) => hit[t]).slice(0, COIN_TAGS_MAX);
  const streak = win ? COIN_STREAK_MILESTONES[ctx.winStreakBefore + 1] : undefined;
  if (streak) tags.push(streak);
  const t = ctx.today;
  const after: DailyProgress = { won: t.won || win, matches: t.matches + 1, hits: t.hits + p.hits };
  if (win && !t.won) tags.push('daily');
  if (t.matches < QUEST_MATCHES && after.matches >= QUEST_MATCHES) tags.push('questMatches');
  if (t.hits < QUEST_HITS && after.hits >= QUEST_HITS) tags.push('questHits');
  if (questsDone(t) < 3 && questsDone(after) === 3) tags.push('questAll');
  const out = tags.map((tag) => ({ tag, coins: COIN_TAG_COINS[tag] }));
  return { total: COIN_BASE + outcome + out.reduce((s, t) => s + t.coins, 0), base: COIN_BASE, outcome, tags: out };
}
