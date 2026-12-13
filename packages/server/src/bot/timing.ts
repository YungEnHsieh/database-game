import type { Island } from '@typewizard/shared';
import { PAUSE_MAX_MS, PAUSE_MIN_MS, PAUSE_REF_WPM, type Body, type LogNormal, type Range } from './profile.js';
import { jitter, logNormal, roll } from './random.js';

/**
 * The pause before a word (v2.21.3): `pauseMs × PAUSE_REF_WPM / wpm`, never below
 * PAUSE_MIN_MS (an absolute perception floor, v2.17.2; it does not scale) nor above PAUSE_MAX_MS (v2.33.4).
 */
export function wordPauseMs(body: Body, wpm: number, rng: () => number = Math.random): number {
  const p = body.pauseMs;
  // v2.33.4: a Range is the older rule (uniform, no cap), which the old live `human` keeps
  if (Array.isArray(p)) return Math.max(PAUSE_MIN_MS, roll(p as Range, rng) * (PAUSE_REF_WPM / wpm));
  return Math.min(PAUSE_MAX_MS, Math.max(PAUSE_MIN_MS, logNormal(p as LogNormal, rng) * (PAUSE_REF_WPM / wpm)));
}

/**
 * How much the brain wants to hurry the next word (mind.ts `haste`): `now` no gap at all (a freeze follow-up, the frost chain at 2+
 * stacks), `noIdle` a pause but never an idle stretch (the frost chain at 1 stack), `none` the usual gap.
 */
export type Haste = 'none' | 'noIdle' | 'now';

/** What a word is for, as far as the wait before it goes. */
export interface WordPlan {
  island: Island;
  upper: boolean;
  why: 'shoot' | 'ult' | 'reply' | 'move' | 'rethink';
}

/** A lowercase word at an empty island is a teleport (a proactive move, or an escape). */
export function isTeleport(w: { island: Island; upper: boolean }): boolean {
  return !w.upper && w.island.ownerId === null;
}

/**
 * Every wait of a bot: the speed of a key, the gap before a word, the time to see something. It is the body's
 * (profile `body`, the same for every human-like profile): nothing here decides what to type (mind.ts) or types
 * it (typist.ts), and it never reads the room.
 *
 * Before a word picked at a word boundary (`beforeWord`):
 *  - a proactive move / re-thought teleport: a pause (× `movePauseMul`), then finding and reading the destination (`readMs`)
 *  - a freeze follow-up (v2.18.4): none (the wait was seeing the freeze, rtt/2 + `perceiveMs`)
 *  - otherwise by the brain's haste (v2.33.4, only the frost chain hurries): none / a pause / a pause, or now and then an idle stretch
 * Before a reply to a noticed shot (`beforeReply`): the reaction's start delay, plus `readMs` for a teleport.
 */
export class Timing {
  /** Ms between two keys inside a word (1 word = 5 chars by convention), before the ±30% jitter. */
  readonly letterMs: number;

  constructor(
    private readonly body: Body,
    private readonly wpm: number,
  ) {
    this.letterMs = 60_000 / (wpm * 5) / body.burst;
  }

  /** The next letter. */
  key(): number {
    return this.letterMs * jitter();
  }

  /** A backspace fixing a typo. */
  fix(): number {
    return this.letterMs * 1.5 * jitter();
  }

  /** A plain pause before a word. */
  pause(): number {
    return wordPauseMs(this.body, this.wpm);
  }

  /** A pause, or now and then an idle stretch (looking at the board). */
  private gap(): number {
    const idle = this.body.idle;
    return idle.chance > 0 && Math.random() < idle.chance ? roll(idle.ms) : this.pause();
  }

  /** The wait before a word picked at a word boundary (see the class comment). */
  beforeWord(w: WordPlan, haste: Haste): number {
    if ((w.why === 'move' || w.why === 'rethink') && isTeleport(w)) return this.pause() * this.body.movePauseMul + roll(this.body.readMs);
    if (haste === 'now') return 0;
    // docs/SPEC-bot-human4.md §2.3: a proactive shield (my own island) is thought over a little longer
    if (w.why === 'reply' && !w.upper && w.island.ownerId !== null && this.body.shieldPauseMul) return this.gap() * this.body.shieldPauseMul;
    if (haste === 'noIdle') return this.pause();
    return this.gap();
  }

  /** The wait before a reply to a noticed shot: `startDelay` (optimal's reaction time), plus reading the destination of a teleport. */
  beforeReply(teleport: boolean, startDelay: number): number {
    return teleport ? startDelay + roll(this.body.readMs) : startDelay;
  }

  /** A stun is over: a pause before typing again. */
  afterStun(): number {
    return this.pause();
  }

  /** From something happening to the bot seeing it: rtt/2 + `perceiveMs`. */
  see(): number {
    return this.body.rttMs / 2 + roll(this.body.perceiveMs);
  }

  /** The island being typed was renamed and its old name expired: reading the new one. */
  reread(): number {
    return roll(this.body.renameRereadMs);
  }
}
