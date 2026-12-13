import type { BotProfileId } from './ids.js';

/**
 * Bot profiles (spec v2.33.6): one class per profile, one file each in this folder. A profile is data — a body (how the bot
 * senses and types) and a brain (what it does about what it sees); the behaviour that reads them is the server's
 * (server/src/bot/). Shared so that the report can list the profiles without importing the server.
 */

export type Range = readonly [min: number, max: number];

/** How a bot answers a shot it has noticed. Must sum to 1. */
export interface ReactionOdds {
  ignore: number;
  teleport: number;
  shield: number;
}

/** Log-normal distribution given by its median and 10th / 90th percentiles (ms). */
export interface LogNormal {
  median: number;
  p10: number;
  p90: number;
}

/**
 * v2.32.5 `human2`: what to type next is drawn from a model fitted to real players' choices (a multinomial
 * logit with `shoot` as the reference, so only the other three have coefficients) instead of a stay budget and
 * an ultimate delay. One row per action: intercept + the state features below (docs/SPEC-v2.32.5.md).
 */
export interface PolicyCoefs {
  b0: number;
  /** Full rage (the ultimate can be fired). Unused for `ult` (it is only drawn at full rage). */
  rage: number;
  /** The enemy I would shoot is frozen. */
  frozen: number;
  /** Enemy vines grow under me. */
  vine: number;
  /** Time on this island: 2–5 s / 5–10 s / over 10 s (under 2 s is the reference). */
  i25: number;
  i510: number;
  i10: number;
  /** HP lead (mine − the enemy's): behind by more than 10 / ahead by more than 10 (v2.33.4; four steps before). */
  behind: number;
  ahead: number;
  /** Weapon offsets (wand is the reference). */
  w_fire: number;
  w_frost: number;
  w_thunder: number;
  w_vine: number;
  /** v2.33.4: the enemy I would shoot carries 1 / 2 frost stacks (what the frost chain used to fake). */
  e1: number;
  e2: number;
}
export interface Policy {
  teleport: PolicyCoefs;
  shield: PolicyCoefs;
  ult: PolicyCoefs;
}

/**
 * docs/SPEC-bot-human3.md: the human3 next-action model — any of the state features of server/src/bot/board.ts by name (the
 * ones cross validation kept), one coefficient per feature and action (`shoot` is the reference); and the teleport destination
 * model (one score per empty island: its name's length over the shortest, burning, my vine layers on it).
 */
export interface Policy3 {
  features: readonly string[];
  teleport: readonly number[];
  shield: readonly number[];
  ult: readonly number[];
  dest: Readonly<Record<string, number>>;
}

/** `pauseMs` is given for this WPM; other speeds scale it by `PAUSE_REF_WPM / wpm` (spec v2.21.3 §1.2). */
export const PAUSE_REF_WPM = 50;

/** v2.17.2: the pause before a word never drops below this (fast bots used to reach 0). */
export const PAUSE_MIN_MS = 250;

/**
 * v2.33.4: nor above this, just under the match log's 2 s pause cut (`PAUSE_MS`): a pause before a word always counts as
 * typing time, so a slow bot's measured WPM stays the set one. Only the slowest bots reach it (20 WPM: 1400–3050 ms uncapped).
 */
export const PAUSE_MAX_MS = 1900;

/**
 * The body (spec v2.10 §1, v2.11.1 §2): how fast a bot sees and types, with no say in what it types.
 * Used by senses.ts, timing.ts and typist.ts only.
 *
 * WPM (v2.11.1): a bot's `wpm` is what the match log measures (`PlayerRecord.wpm`:
 * letters ÷ typing time with pauses over 2 s removed), not its finger speed.
 * Letters inside a word come every `60000 / (wpm × 5) / burst` ms (±30%); the
 * gap before each word is `pauseMs × PAUSE_REF_WPM / wpm` (v2.21.3: both from real
 * players' ratios, so the measured WPM equals `wpm` without compensating terms).
 *
 * v2.33.4, two general rules from real players' words (docs/SPEC-v2.33.4.md §2): waits are right-skewed (log-normal,
 * most short, a few long) rather than uniform; and a word, once started, is a motor programme that runs to the end —
 * whatever changes while it is typed (the target leaves, the name changes, a shot comes) it is usually finished.
 */
export interface Body {
  /** In-word letter speed relative to the measured WPM (real players 1.50–1.68). */
  burst: number;
  /**
   * Pause before each word (reading / deciding) at PAUSE_REF_WPM; other WPMs scale it by `PAUSE_REF_WPM / wpm` (a slower typist
   * pauses proportionally longer). Log-normal (v2.33.4, capped at PAUSE_MAX_MS), or a Range: uniform and uncapped (the rule
   * of the old body, which the old live `human` keeps).
   */
  pauseMs: LogNormal | Range;
  /**
   * Instead of `pauseMs`, with `chance` the bot idles `ms` before a word (looking at the
   * board). Always over the log's 2 s pause cut, so it never counts as typing time and
   * does not scale with WPM (v2.11.1 calibration addition; real players' wpmRaw ≈ 0.7 × wpm).
   */
  idle: { chance: number; ms: Range };
  /** Simulated round trip: events are seen rtt/2 late, submits arrive rtt/2 late. */
  rttMs: number;
  /** Chance each letter is typed right. */
  accuracy: number;
  /** Chance a typo is fixed with backspace (otherwise the wrong word is submitted, a miss). */
  fixChance: number;
  /** Something happens (a shot launches, a name changes, an enemy leaves) → the bot sees it (uniform; + rtt/2). */
  perceiveMs: Range;
  /** Chance a shot is noticed at all; an unnoticed shot is never reacted to. */
  noticeChance: number;
  /**
   * false: the bot notices and decides when `perceiveMs` is over (and keeps typing until then).
   * true (optimal, the v2.9 bot): it decides the instant the shot launches, drops its word
   * at once, and `perceiveMs` is the pause before the defence's first key.
   */
  decideAtLaunch: boolean;
  /**
   * v2.33.4: something changed under a word being typed — the enemy whose island it is left, the island was renamed and its
   * old name expired, or the bot decided to answer an incoming shot. With this chance it drops the word (after rtt/2 +
   * `perceiveMs`: retypes the new name, picks a new target, types the reply); otherwise it finishes it first (at a vacated
   * island it fires at the empty island, a stale name is a miss, the reply comes after the submit). Real players 6–10%.
   */
  dropChance: number;
  /** The same for an ultimate word (real players watch it more: it is worth a whole rage bar; 28%). */
  ultDropChance: number;
  /** Finding and reading the destination island before typing a teleport. */
  readMs: Range;
  /** The pause before a proactive move is `pauseMs` times this (real players start a move sooner than a shot). */
  movePauseMul: number;
  /** Dropping a word whose island was renamed: the pause before retyping the new name. */
  renameRereadMs: Range;
  /** docs/SPEC-bot-human4.md §2.3: the pause before a proactive shield is the usual gap times this (unset: 1). */
  shieldPauseMul?: number;
  /** docs/SPEC-bot-human4.md §2.3: after landing, the first key waits at least this long (looking at the new board). Unset: no wait. */
  afterLandMs?: LogNormal;
  /** docs/SPEC-bot-human4.md §2.3: the chance the next shot is typed during a teleport's channel (sent once landed). Unset: 0. */
  preTypeChance?: number;
  /**
   * docs/SPEC-bot-human4.md §2.2: a finished shield / teleport word is held (not sent) with these chances, when no enemy shot is
   * flying at me: sent `reactMs` after an enemy shot is launched at me (a teleport also after the enemy lands), else after `maxMs`.
   */
  hold?: { shield: number; teleport: number; reactMs: LogNormal; maxMs: Range };
}

/** The brain: what a bot does about what it sees. Used by mind.ts and learned.ts only. */
export interface Brain {
  /** v2.32.5: the next-action model (human2); null = the rules of mind.ts (stay budget, ult delay). */
  policy: Policy | null;
  /** docs/SPEC-bot-human3.md: the full-state model; when set it replaces `policy` (moves included). */
  policy3?: Policy3;
  /** Proactive island changes: stay budget drawn on landing / spawn (null: never moves unprovoked). */
  stayMs: LogNormal | null;
  /** A hit taken multiplies the remaining stay budget. */
  hitStayMul: number;
  /** Getting the first frost stack multiplies the remaining stay budget (again). */
  frostStayMul: number;
  /** Full rage: chance to fire at once; otherwise wait `waitMs` (shooting normally), early if the enemy just landed. */
  ultDelay: { nowChance: number; waitMs: Range };
  /** Reply to a noticed shot (no frost stack, or not a frost bolt). */
  react: ReactionOdds;
  /** Reply to a noticed frost bolt with 1 / 2 frost stacks on me. */
  frost1: ReactionOdds;
  frost2: ReactionOdds;
  /**
   * Also re-roll a defence every time it picks a new word while any shot is flying at it
   * (the pre-v2.10 omniscient behaviour; `optimal` only).
   */
  rethinkIncoming: boolean;
  /**
   * The v2.18.4 frost chain (v2.33.4: an optional field; on for the old live `human` and `optimal` only):
   * a frost bot's shot at an enemy with 2+ frost stacks has no pause before it, with 1 stack never an idle stretch.
   */
  frostChain?: boolean;
  /**
   * v2.33.4, the old rule (the old live `human`): a shot noticed with more than half the word typed → finish the word
   * first with this chance, then reply. Unset: the body's `dropChance` decides (v2.33.4).
   */
  finishWordChance?: number;
  /**
   * v2.35.0: an ultimate that reaches every island (the fire staff's scorchAll, the vine staff's seedAll) is typed at the enemy's
   * island with this chance, else at a random island other than my own (real players: 42–46%, they just type one). Unset: always
   * the enemy's (1).
   */
  globalUltAtEnemy?: number | Partial<Record<'fire' | 'vine', number>>;
  /**
   * docs/SPEC-bot-dodger.md (dodger only): a marking ultimate (thunder) locked on to me is always noticed, wherever it was typed,
   * and answered with a shield at once (the word being typed is dropped): a teleport does not escape it, a shield up at the
   * strike blocks it.
   */
  shieldMarks?: boolean;
  /** docs/SPEC-bot-dodger.md (dodger only): a noticed shot of these weapons is answered with a shield (a teleport when it is down). */
  shieldVs?: readonly string[];
  /** With `shieldVs`: that shield drops the word being typed (else it waits for the word, like other replies). */
  shieldNow?: boolean;
}

/** One bot profile. Subclasses set the numbers; a profile that changes only the brain extends the one whose body it keeps. */
export abstract class Profile {
  /** Stored with every bot in the match log (`botProfile`) and picked by BOT_PROFILE / the report. */
  abstract readonly id: BotProfileId;
  // v2.33: names and descriptions are the report's (analytics/setups.ts): shared holds no interface text (i18n:check)
  /** Listed in the report's 機器人 tab (false: a test fixture). */
  readonly inReport: boolean = true;
  abstract body: Body;
  abstract brain: Brain;
}
