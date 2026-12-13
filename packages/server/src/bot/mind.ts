import { FROST_STACK_FREEZE_MS, canUlt, type Island, type PlayerState } from '@typewizard/shared';
import type { Room } from '../Room.js';
import { Memory } from './board.js';
import { chooseLearned, chooseLearned3, pickDestination } from './learned.js';
import type { Brain, ReactionOdds } from './profile.js';
import { logNormal, pick, roll } from './random.js';
import type { Haste, Timing, WordPlan } from './timing.js';
import { canShield, canTeleport, emptyIslands, enemyFrostStacks, moveDestinations, nearestEnemyIsland } from './world.js';

/** Why a word was started (retargeting; also handy when debugging calibration). */
export type Why = 'shoot' | 'ult' | 'reply' | 'move' | 'rethink';

/** The next word: which island to type, in CAPS (an ultimate) or not, and why. How long to wait before it is timing.ts. */
export interface Choice extends WordPlan {
  why: Why;
}

/** What the mind needs to know about the word being typed (typist.ts). */
export interface WordView {
  readonly target: Island | null;
  readonly word: string;
  readonly buffer: string;
  readonly why: Why;
  readonly nextAt: number;
  escaping(): boolean;
}


export type Reaction = keyof ReactionOdds;

/**
 * What a bot wants to do: the next action at a word boundary (`choose`), the answer to a noticed shot
 * (`answerShot`), whether to follow a freeze up (`followUpAt`), and the little state those need (the stay
 * budget, the ultimate delay, when it landed). It never types and never waits; the answer to "how long" is
 * timing.ts and the typing is typist.ts.
 *
 * `choose` has two strategies by profile: the rules below (human, optimal) and the fitted model of learned.ts (human2).
 *
 * Rules, in order, whenever it is not mid-word (spec §9):
 *  1. full rage and the ult delay is over (or the enemy just landed) → ultimate (CAPS enemy island)
 *  2. (optimal) a shot is flying at me → re-roll a defence
 *  3. (human, v2.11.1) the stay budget on this island is used up → teleport to an empty island that is neither
 *     intent-locked nor burning (none: look again in 500 ms)
 *  4. otherwise shoot the nearest enemy (shooting under a shield is allowed since v2.6)
 */
export class Mind {
  /** Proactive move once this passes (Infinity: never). */
  stayUntil = Infinity;
  /** Full rage: fire the ultimate from this time on (null: rage not full). */
  ultAt: number | null = null;
  /** v2.32.5: when I landed on (or spawned at) this island; the learned policy's time-on-island feature. */
  landedAt = 0;
  /** Proactive island changes started (tests / metrics). */
  proactiveMoves = 0;
  /** docs/SPEC-bot-human3.md: my last action, last shot, last hurt (human3's features). */
  readonly memory: Memory;

  constructor(
    private readonly room: Room,
    private readonly pid: string,
    private readonly brain: Brain,
    private readonly timing: Timing,
    /** The word being typed, read only. */
    private readonly typing: WordView,
    /** Rolled replies are counted here (tests / metrics). */
    private readonly reactions: Record<Reaction, number>,
  ) {
    this.memory = new Memory(room, pid);
  }

  /** Dead: nothing to hold on to. */
  reset(): void {
    this.ultAt = null;
  }

  /** A new island (landing, spawn, respawn) draws a new stay budget. */
  landed(now: number): void {
    this.landedAt = now;
    this.stayUntil = this.brain.stayMs ? now + logNormal(this.brain.stayMs) : Infinity;
  }

  /**
   * Room callback (v2.11.1): an enemy shot hit me (not blocked). Shortens the stay
   * budget; `firstFrostStack`: the hit gave me my first frost stack.
   */
  onHit(now: number, firstFrostStack: boolean): void {
    if (!Number.isFinite(this.stayUntil) || this.stayUntil <= now) return;
    let rest = (this.stayUntil - now) * this.brain.hitStayMul;
    if (firstFrostStack) rest *= this.brain.frostStayMul;
    this.stayUntil = now + rest;
  }

  /** v2.31: standing on enemy vines: the remaining stay budget is multiplied by `frostStayMul` once per `times`. */
  onVines(now: number, times: number): void {
    this.shrinkStay(now, this.brain.frostStayMul ** times);
  }

  /** Multiplies the remaining stay budget (nothing when there is none). */
  private shrinkStay(now: number, mul: number): void {
    if (!Number.isFinite(this.stayUntil) || this.stayUntil <= now) return;
    this.stayUntil = now + (this.stayUntil - now) * mul;
  }

  /** Full rage: roll when the ultimate will be fired (v2.11.1 ultDelay). */
  trackRage(s: PlayerState, now: number): void {
    if (!canUlt(s)) {
      this.ultAt = null;
      return;
    }
    if (this.ultAt !== null) return;
    const d = this.brain.ultDelay;
    this.ultAt = Math.random() < d.nowChance ? now : now + roll(d.waitMs);
  }

  /** The ult delay is over, or an enemy landed on a new island less than 1 s ago. */
  private ultDue(now: number): boolean {
    if (this.ultAt === null) return false;
    if (now >= this.ultAt) return true;
    return this.room.islands.some(
      (i) => i.vacatedBy !== null && i.vacatedBy !== this.pid && now - i.vacatedAt < 1000 && this.room.isLivingEnemyOf(this.pid, i.vacatedBy),
    );
  }

  /**
   * A noticed shot is still flying at me (v2.10): the reply, or null (ignore it; or already typing an escape or a
   * proactive move, maybe pre-typed under a lock: keep it). Whether the word being typed is dropped for it is the
   * body's (typist.ts `drops`).
   */
  answerShot(s: PlayerState, now: number, frostBolt: boolean): Reaction | null {
    const reply = this.rollReply(s, frostBolt, now);
    this.reactions[reply]++;
    if (reply === 'ignore' || this.typing.escaping()) return null;
    return reply;
  }

  /**
   * v2.18.4 freeze follow-up: `frozen` (an enemy) was just frozen. When it is the player I am about to shoot and I
   * am between words, returns when to pick the next word again (with no pause; full rage may now pick the
   * ultimate); else null. A word already being typed is never interrupted.
   */
  /**
   * How much to hurry the word just chosen (timing.ts `Haste`). A freeze follow-up: at once. The frost chain (`brain.frostChain`,
   * v2.33.4): a frost bot's shot at an enemy with 2+ frost stacks at once, with 1 stack never after an idle stretch.
   */
  haste(s: PlayerState, c: Choice, followUp: boolean): Haste {
    if (followUp) return 'now';
    if (this.brain.frostChain && s.weapon === 'frost' && c.why === 'shoot') {
      const stacks = enemyFrostStacks(this.room, this.pid, c.island);
      if (stacks !== null && stacks >= 2) return 'now';
      if (stacks === 1) return 'noIdle';
    }
    return 'none';
  }

  followUpAt(s: PlayerState, now: number, frozen: PlayerState): number | null {
    // Busy: frozen / stunned / channeling myself, or a word being typed.
    if (now < s.frozenUntil || now < s.stunnedUntil || s.teleportTo !== null) return null;
    const t = this.typing;
    if (t.buffer !== '') return null;
    if (t.target) {
      // A defence or a move is pending, or the pending shot is at someone else.
      if ((t.why !== 'shoot' && t.why !== 'ult') || t.target.ownerId !== frozen.id) return null;
    } else {
      const me = this.room.islandById(s.islandId);
      const nearest = me ? nearestEnemyIsland(this.room, this.pid, me) : undefined;
      if (!nearest || nearest.ownerId !== frozen.id) return null;
    }
    const freezeStart = frozen.frozenUntil - FROST_STACK_FREEZE_MS;
    const at = Math.max(now, freezeStart + this.timing.see());
    // A picked word that would start sooner anyway is kept (optimal's short pauses). With no word
    // picked yet, deciding now would add a pause or an idle stretch: decide at `at` instead.
    if (t.target && at >= t.nextAt) return null;
    return at;
  }

  /** Ignore / teleport / shield, with the profile's odds; infeasible choices fall back. */
  private rollReply(s: PlayerState, frostBolt: boolean, now: number): Reaction {
    const p = this.brain;
    const odds = frostBolt && s.frostStacks >= 2 ? p.frost2 : frostBolt && s.frostStacks >= 1 ? p.frost1 : p.react;
    const r = Math.random();
    let reply: Reaction = r < odds.ignore ? 'ignore' : r < odds.ignore + odds.teleport ? 'teleport' : 'shield';
    if (reply === 'teleport' && !canTeleport(this.room, s, now)) reply = 'shield';
    if (reply === 'shield' && !canShield(s, now)) reply = 'ignore';
    return reply;
  }

  /** The island a teleport reply goes to (an empty one), or null when there is none. */
  teleportTarget(now = Date.now()): Island | null {
    if (this.brain.policy3) return pickDestination(this.room, this.pid, now, this.brain.policy3) ?? pick(emptyIslands(this.room)) ?? null;
    return pick(emptyIslands(this.room)) ?? null;
  }

  /** The next word at a word boundary (null: nothing to do now). */
  choose(s: PlayerState, now: number): Choice | null {
    const me = this.room.islandById(s.islandId);
    if (!me) return null;
    const nearest = nearestEnemyIsland(this.room, this.pid, me);

    const env = { room: this.room, pid: this.pid, brain: this.brain, s, now, me, nearest, landedAt: this.landedAt, onMove: () => this.proactiveMoves++ };
    // docs/SPEC-bot-human3.md: the full-state model
    if (this.brain.policy3) return chooseLearned3(env, this.brain.policy3, this.memory);
    // v2.32.5 (human2): the next word comes from the fitted policy (ultimate and moves included).
    if (this.brain.policy) {
      return chooseLearned({
        room: this.room,
        pid: this.pid,
        brain: this.brain,
        s,
        now,
        me,
        nearest,
        landedAt: this.landedAt,
        onMove: () => this.proactiveMoves++,
      });
    }

    // 1. Ultimate (after the profile's ult delay).
    if (canUlt(s) && this.ultDue(now)) {
      if (nearest) return { island: nearest, upper: true, why: 'ult' };
    }
    // 2. Omniscient re-think (optimal): any shot flying at me gets a fresh defence roll.
    if (this.brain.rethinkIncoming) {
      const sh = this.room.shots.find((x) => x.to === s.islandId && x.pid !== this.pid);
      if (sh) {
        const reply = this.rollReply(s, sh.weapon === 'frost', now);
        if (reply === 'teleport') {
          const dest = pick(emptyIslands(this.room));
          if (dest) return { island: dest, upper: false, why: 'rethink' };
        } else if (reply === 'shield') {
          return { island: me, upper: false, why: 'rethink' };
        }
      }
    }
    // 3. Proactive island change (v2.11.1): same read-then-type flow as an escape.
    if (now >= this.stayUntil) {
      const dest = pick(moveDestinations(this.room, this.pid, now));
      if (dest) {
        this.proactiveMoves++;
        return { island: dest, upper: false, why: 'move' };
      }
      this.stayUntil = now + 500;
    }
    // 4. Shoot.
    if (nearest) return { island: nearest, upper: false, why: 'shoot' };
    return null;
  }
}
