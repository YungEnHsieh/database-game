import { TICK_MS, type Island, type PlayerState } from '@typewizard/shared';
import type { Room } from '../Room.js';
import type { Why } from './mind.js';
import type { Body } from './profile.js';
import { randomOtherLetter } from './random.js';
import { isTeleport, type Timing } from './timing.js';
import { enemyOwned } from './world.js';

/** A submit pressed but not yet arrived at the server (rtt/2). */
interface InFlight {
  text: string;
  pressedAt: number;
  due: number;
  at: number;
}

/**
 * The fingers: types the chosen island's name key by key into the same buffer / submit path a human uses, so
 * it obeys every rule (stun, cooldowns, teleport channel…). It makes typos and fixes most of them with
 * backspace so the rhythm looks human, and a finished word reaches the server rtt/2 late (v2.11.1).
 * It does not choose a word (mind.ts) or the gap before it (timing.ts); it is told when to start.
 *
 * Renames (v2.7): targets are chosen by their current name. If the island being typed is renamed mid-word, the
 * bot finishes the old name while it is still in grace (the server accepts it); once the grace is over it waits
 * `renameRereadMs`, clears the buffer and types the new name. v2.17.2: a word's first key is never earlier than
 * the island's `renamedAt` + rtt/2 + `perceiveMs` (the bot has to see the new name first, like a player).
 *
 * Retarget (v2.11.1, human): the enemy whose island is being typed left it → after rtt/2 + `perceiveMs` the
 * word is dropped and a new target picked.
 */
export class Typist {
  /** The next key (or the next word's first key) is not before this time. */
  nextAt = 0;
  target: Island | null = null;
  /** The name being typed (the target's name when the word started). */
  word = '';
  upper = false;
  /** The word was chosen as a teleport destination (an empty island at the time). */
  private teleportWord = false;
  /** The shot target's enemy left it: drop the word at this time (0: not noticed yet; Infinity: it will be finished). */
  private retargetAt = 0;
  /** v2.35.0: an ultimate started at an island with no enemy on it on purpose (brain.globalUltAtEnemy): never dropped for that. */
  private freeUlt = false;
  why: Why = 'shoot';
  buffer = '';
  private pendingFix = false;
  /** The word went stale (renamed, grace over) and the bot chose to finish it anyway. */
  private keepStale = false;
  /** Per-letter accuracy (mutable for tests). */
  accuracy: number;
  inFlight: InFlight | null = null;
  /** v2.21.3: when the last submit was due; the next word's pause counts from it (0: no submit just sent). */
  private gapFrom = 0;
  /** docs/SPEC-bot-human4.md §2.2: a finished word is held (not sent) until `release`. */
  hold = false;
  /** The hold was already decided for this word. */
  holdChecked = false;

  constructor(
    private readonly room: Room,
    private readonly pid: string,
    private readonly body: Body,
    private readonly timing: Timing,
  ) {
    this.accuracy = body.accuracy;
  }

  /** v2.33.4: the shot target's enemy left and the bot chose to finish the word anyway (`dropChance`). */
  finishingVacated(): boolean {
    return this.retargetAt === Infinity;
  }

  /**
   * v2.33.4: something changed under the word being typed; true = drop it (`dropChance`, `ultDropChance` for CAPS),
   * false = finish it first. Nothing typed yet: always dropped (nothing to finish).
   */
  drops(): boolean {
    if (this.buffer === '') return true;
    const chance = this.upper ? this.body.ultDropChance : this.body.dropChance;
    return chance >= 1 || (chance > 0 && Math.random() < chance);
  }

  /** Typing a teleport destination (an empty island, lowercase): an escape or a proactive move. */
  escaping(): boolean {
    return !!this.target && this.teleportWord && this.target.ownerId === null;
  }

  resetWord(): void {
    this.target = null;
    this.word = '';
    this.upper = false;
    this.teleportWord = false;
    this.buffer = '';
    this.pendingFix = false;
    this.retargetAt = 0;
    this.freeUlt = false;
    this.keepStale = false;
    this.gapFrom = 0;
    this.hold = false;
    this.holdChecked = false;
  }

  /** Dead: drop the word and anything on its way. */
  clear(): void {
    this.resetWord();
    this.inFlight = null;
  }

  /** Starts typing `island`'s name once `delay` (from the last submit) and the time to see its current name have passed. */
  start(island: Island, upper: boolean, now: number, delay: number, why: Why): void {
    const from = this.gapFrom || now;
    this.resetWord();
    if (this.room.getPlayer(this.pid)?.input) this.room.handleInput(this.pid, '', now, now);
    this.target = island;
    this.word = island.name;
    this.upper = upper;
    this.teleportWord = isTeleport({ island, upper });
    // v2.17.2: the first key waits until the bot could have seen the island's current name.
    const seeAt = island.renamedAt + this.timing.see();
    this.nextAt = Math.max(now, from + delay, seeAt);
    this.why = why;
    this.freeUlt = upper && why === 'ult' && !enemyOwned(this.room, this.pid, island);
  }

  /**
   * The target was renamed under me: keep the old name while it is in grace; after that, with `dropChance`, wait and
   * retype the new name, else finish the old one (a miss). True: this tick is used up.
   */
  rereadRenamed(s: PlayerState, now: number): boolean {
    if (!this.target || this.word === this.target.name) return false;
    const t = this.target;
    const graceOk = t.graceNames.some((g) => g.name === this.word && now < g.until);
    if (graceOk || this.keepStale) return false;
    if (!this.drops()) {
      this.keepStale = true;
      return false;
    }
    this.word = t.name;
    this.buffer = '';
    this.pendingFix = false;
    if (s.input) this.room.handleInput(this.pid, '', now, now);
    this.nextAt = Math.max(this.nextAt, now + this.timing.reread());
    return true;
  }

  /**
   * The enemy I am typing at left its island: notice it like a shot, then pick a new target (v2.11.1; finishing
   * first would fire at the empty island or even teleport onto it). v2.20: an ultimate word too — the ultDue
   * "enemy just landed" rule then aims it at the new island.
   */
  dropIfEnemyLeft(s: PlayerState, now: number): void {
    if (this.freeUlt || !(this.target && (this.why === 'shoot' || this.why === 'ult') && !enemyOwned(this.room, this.pid, this.target))) return;
    if (!this.retargetAt) this.retargetAt = this.drops() ? now + this.timing.see() : Infinity;
    if (now >= this.retargetAt) {
      if (s.input) this.room.handleInput(this.pid, '', now, now);
      this.resetWord();
      this.nextAt = now;
    }
  }

  /** One key of the current word (a backspace for a typo, or the submit once the word is complete). */
  step(now: number): void {
    const name = this.upper ? this.word.toUpperCase() : this.word;
    if (this.pendingFix) {
      this.pendingFix = false;
      this.buffer = this.buffer.slice(0, -1);
      this.room.handleInput(this.pid, this.buffer, now, now);
      this.nextAt = this.keyClock(now) + this.timing.fix();
      return;
    }
    if (this.buffer.length < name.length) {
      const expected = name[this.buffer.length]!;
      let ch = expected;
      if (Math.random() > this.accuracy) {
        ch = randomOtherLetter(expected.toLowerCase());
        if (this.upper) ch = ch.toUpperCase();
        this.pendingFix = Math.random() < this.body.fixChance; // the rest go uncorrected -> wrong submit
      }
      this.buffer += ch;
      this.room.handleInput(this.pid, this.buffer, now, now);
      this.nextAt = this.keyClock(now) + this.timing.key();
      return;
    }
    if (this.hold) return;
    this.submit(now);
  }

  /** The word is typed in full and right (ready to send). */
  complete(): boolean {
    return !!this.target && !this.pendingFix && this.buffer === (this.upper ? this.word.toUpperCase() : this.word);
  }

  /** docs/SPEC-bot-human4.md §2.2: send the held word now (false: it is not complete). */
  release(now: number): boolean {
    if (!this.complete()) return false;
    this.hold = false;
    this.submit(now);
    return true;
  }

  /** The pressed submit reaches the server (client timestamp = the press) once its flight time is over. */
  deliverIfDue(now: number): void {
    const f = this.inFlight!;
    if (now < f.at) return;
    this.inFlight = null;
    this.room.handleSubmit(this.pid, f.text, f.pressedAt, now);
    this.afterSubmit(now, f.due);
  }

  private submit(now: number): void {
    const half = this.body.rttMs / 2;
    const due = this.keyClock(now);
    if (half > 0) {
      this.inFlight = { text: this.buffer, pressedAt: now, due, at: now + half };
      return;
    }
    this.room.handleSubmit(this.pid, this.buffer, now, now);
    this.afterSubmit(now, due);
  }

  private afterSubmit(now: number, due: number): void {
    // Rejected with feedback (buffer kept): drop it and rethink.
    if (this.room.getPlayer(this.pid)?.input) this.room.handleInput(this.pid, '', now, now);
    this.resetWord();
    // v2.21.3: the pause before the next word runs from the press, like a person's (not from
    // the tick the submit arrived plus the tick the next word is picked).
    this.gapFrom = due;
    // The next word's pause is part of start().
    this.nextAt = now;
  }

  /**
   * v2.21.3: the next key is scheduled from when this one was due, not from the tick that
   * sent it, so tick rounding (≈ TICK_MS / 2 per key) does not pile up into the in-word speed.
   * A due time more than a tick old (a freeze, a reaction) starts afresh.
   */
  private keyClock(now: number): number {
    return Math.max(this.nextAt, now - TICK_MS);
  }
}
