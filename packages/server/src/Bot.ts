import { canUlt, type Island, type PlayerState } from '@typewizard/shared';
import type { Room } from './Room.js';
import { Mind, type Reaction, type Why } from './bot/mind.js';
import { BOT_PROFILES, type BotProfile } from './bot/profile.js';
import { Senses } from './bot/senses.js';
import { Timing } from './bot/timing.js';
import { Typist } from './bot/typist.js';
import { canShield, canTeleport, nearestEnemyIsland } from './bot/world.js';
import { logNormal, roll } from './bot/random.js';

export { BOT_PROFILES, PAUSE_MAX_MS, PAUSE_MIN_MS, PAUSE_REF_WPM, parseBotProfile, patchProfile } from './bot/profile.js';
export type { Body, BotProfile, BotProfileId, Brain, LogNormal, Policy, PolicyCoefs, ProfilePatch, ReactionOdds } from './bot/profile.js';
export { randomBotName } from './bot/names.js';
export { logNormal } from './bot/random.js';
export { wordPauseMs } from './bot/timing.js';

/**
 * A bot plays through the same buffer / submit path a human uses (docs/SPEC-v2.32.13.md). It is split by the
 * question each part answers; this class only wires them together once per tick:
 *
 *  - `Senses` (bot/senses.ts)  what it notices and when: shots, new freezes, a new island, vines under it
 *  - `Mind`   (bot/mind.ts)    what it wants: the next word (rules, or the fitted policy of bot/learned.ts),
 *                              the answer to a shot, a freeze follow-up
 *  - `Timing` (bot/timing.ts)  every wait: key speed, the gap before a word or a reply, seeing, rereading
 *  - `Typist` (bot/typist.ts)  the fingers: typos, backspace, submit, the network delay, renames, retargeting
 *  - `BotProfile` (bot/profile.ts) every number of the above: a `body` (senses, timing, typist; one for all
 *                              human-like profiles) and a `brain` (mind, learned; what tells profiles apart)
 *
 * Incoming shots (v2.10, see BotProfile): each enemy shot launched at my island
 * is noticed with `noticeChance` (else never reacted to). A noticed shot is
 * answered `perceiveMs` (+ rtt/2) after launch by rolling ignore / teleport / shield from
 * `react` (or `frost1` / `frost2` for a frost bolt while I carry frost stacks).
 * Teleport impossible (no empty island) → shield; shield on cooldown → ignore.
 * A word being typed is finished first unless the body drops it (`dropChance`);
 * the reply then starts after it is sent. A teleport waits
 * `readMs` more before its first key. Already typing a teleport (an escape or a
 * proactive move) → a teleport reply keeps it. `optimal` also re-rolls a defence each
 * time it picks a new word while a shot is flying at it.
 *
 * Frozen (v2.13: there is no teleport lock any more): it cannot type, but it
 * decides its reply to an incoming shot and starts typing the tick the freeze
 * ends. A freeze that cancels its teleport channel just drops `teleportTo`, and
 * the bot carries on from its island.
 *
 * CAPS (v2.8) is always an ultimate, so the bot only types CAPS when its rage is
 * full. Should the rage stop being full (death) while a CAPS word is still being typed, the word is
 * dropped (buffer cleared); one already sent (`inFlight`) is not.
 *
 * Freeze follow-up (v2.18.4, both profiles): the owner of the island the bot is about to
 * shoot (the pending word's target, or the nearest enemy when no word is picked) was just
 * frozen (its `frozenUntil` rose) and the bot has not typed the word's first key yet → the
 * word is dropped and the next one is picked at freezeStart + rtt/2 + `perceiveMs` with no
 * pause (an idle stretch is cut short too), when that is earlier than it would have been.
 * A word already being typed is never interrupted.
 */
export class Bot {
  /** Rolled replies to noticed shots, plus shots never noticed (tests / metrics). */
  readonly reactions = { unseen: 0, ignore: 0, teleport: 0, shield: 0 };

  private readonly senses: Senses;
  private readonly mind: Mind;
  private readonly timing: Timing;
  private readonly typist: Typist;
  /** v2.18.4: the next word is a freeze follow-up — picked without a pause. */
  private followUp = false;
  /** A reply put off until the current word is sent. */
  private deferred: { shotId: number; reply: Reaction } | null = null;
  /** docs/SPEC-bot-human4.md §2.2: a finished shield / teleport word held until an enemy shot (or the enemy's landing), or `until`. */
  private held: { since: number; until: number; releaseAt: number | null; enemyIsland: number | null } | null = null;
  /** docs/SPEC-bot-human4.md §2.3: in a teleport's channel; `preType`: the next shot is typed meanwhile and sent once landed. */
  private channel: { preType: boolean } | null = null;

  constructor(
    private readonly room: Room,
    readonly pid: string,
    readonly wpm: number,
    readonly profile: BotProfile = BOT_PROFILES.human,
  ) {
    this.timing = new Timing(profile.body, wpm);
    this.senses = new Senses(room, pid, profile.body, this.reactions, !!profile.brain.shieldMarks);
    this.typist = new Typist(room, pid, profile.body, this.timing);
    this.mind = new Mind(room, pid, profile.brain, this.timing, this.typist, this.reactions);
  }

  /** Proactive island changes started (tests / metrics). */
  get proactiveMoves(): number {
    return this.mind.proactiveMoves;
  }

  update(now: number): void {
    const s = this.room.getPlayer(this.pid);
    if (!s || !s.alive) {
      this.typist.clear();
      this.senses.forget();
      this.deferred = null;
      this.held = null;
      this.channel = null;
      this.mind.reset();
      return;
    }
    this.mind.memory.update(now);
    this.senses.observeShots(s, now);
    if (this.senses.landed(s)) {
      this.mind.landed(now);
      this.afterLanding(now);
    } else if (this.channel && s.teleportTo === null) this.afterLanding(now); // the channel was cut (a freeze): back where it was
    const grew = this.senses.vineGrowth(s, now);
    if (grew !== null) this.mind.onVines(now, grew);
    this.mind.trackRage(s, now);
    this.followFreeze(s, now);
    const typist = this.typist;
    if (typist.upper && typist.target && !typist.inFlight && !canUlt(s)) {
      typist.resetWord();
      if (s.input) this.room.handleInput(this.pid, '', now, now);
    }
    if (typist.inFlight) {
      typist.deliverIfDue(now);
      return;
    }
    if (now < s.stunnedUntil) {
      typist.resetWord();
      if (typist.nextAt < s.stunnedUntil) typist.nextAt = s.stunnedUntil + this.timing.afterStun();
      return;
    }
    // Frozen: no typing (the buffer is kept). Decide the reply to an incoming shot now
    // and start typing the tick the freeze ends (v2.8).
    if (now < s.frozenUntil) {
      this.perceive(s, now);
      typist.nextAt = Math.max(typist.nextAt, s.frozenUntil);
      return;
    }
    if (s.teleportTo !== null) return this.inChannel(s, now);
    if (this.held) return this.holding(s, now);

    // A noticed shot's perception delay is over: maybe drop the current word and defend.
    if (this.perceive(s, now)) return;
    // A reply put off until the word was sent.
    if (this.deferred && !typist.target) {
      const d = this.deferred;
      this.deferred = null;
      if (this.senses.stillIncoming(d.shotId, s) && this.execute(s, d.reply, now)) return;
    }

    if (typist.rereadRenamed(s, now)) return;
    typist.dropIfEnemyLeft(s, now);
    if (now < typist.nextAt) return;

    if (!typist.target) {
      const choice = this.mind.choose(s, now);
      const followUp = this.followUp;
      this.followUp = false;
      if (choice) typist.start(choice.island, choice.upper, now, this.timing.beforeWord(choice, this.mind.haste(s, choice, followUp)), choice.why);
      else typist.nextAt = now + 200;
      return;
    }
    if (this.startHold(s, now)) return;
    typist.step(now);
  }

  /** docs/SPEC-bot-human4.md §2.3: a teleport's channel — now and then the next shot is typed meanwhile (sent once landed). */
  private inChannel(s: PlayerState, now: number): void {
    this.channel ??= { preType: Math.random() < (this.profile.body.preTypeChance ?? 0) };
    if (!this.channel.preType || s.teleportTo === null) return;
    const t = this.typist;
    if (!t.target) {
      const dest = this.room.islandById(s.teleportTo);
      const enemy = dest ? nearestEnemyIsland(this.room, this.pid, dest) : undefined;
      if (!enemy) return;
      t.start(enemy, false, now, 0, 'shoot');
      t.hold = true;
      t.holdChecked = true;
    }
    if (t.hold && now >= t.nextAt) t.step(now);
  }

  /** Landed (or spawned): a word typed in the channel goes out; else the first key waits `afterLandMs` (a look at the new board). */
  private afterLanding(now: number): void {
    const was = this.channel;
    this.channel = null;
    if (!was) return;
    if (was.preType && this.typist.target) {
      this.typist.hold = false;
      return;
    }
    const wait = this.profile.body.afterLandMs;
    if (wait) this.typist.nextAt = Math.max(this.typist.nextAt, now + logNormal(wait));
  }

  /**
   * docs/SPEC-bot-human4.md §2.2: a shield or teleport word just typed in full is held (not sent) with the body's chance, when no
   * enemy shot is flying at me. True: held (nothing else this tick).
   */
  private startHold(s: PlayerState, now: number): boolean {
    const hb = this.profile.body.hold;
    const t = this.typist;
    if (!hb || t.holdChecked || !t.target || t.upper || !t.complete()) return false;
    t.holdChecked = true;
    const shield = t.target.id === s.islandId;
    const chance = shield ? hb.shield : t.target.ownerId === null ? hb.teleport : 0;
    if (!(chance > 0) || this.room.shots.some((sh) => sh.pid !== this.pid && sh.to === s.islandId) || Math.random() >= chance) return false;
    t.hold = true;
    this.held = { since: now, until: now + roll(hb.maxMs), releaseAt: null, enemyIsland: this.enemy()?.islandId ?? null };
    return true;
  }

  /** The held word: sent `reactMs` after an enemy shot at me (a teleport: or the enemy's landing), at `until` anyway; dropped if it went stale. */
  private holding(s: PlayerState, now: number): void {
    const h = this.held!;
    const hb = this.profile.body.hold!;
    const t = this.typist;
    // the shots are watched here, not answered one by one
    while (this.senses.nextDue(now));
    const stale = !t.target || !t.hold || (t.target.id !== s.islandId && t.target.ownerId !== null) || (t.word !== t.target.name && !t.target.graceNames.some((g) => g.name === t.word && now < g.until));
    if (stale) {
      this.held = null;
      if (t.target && t.hold) {
        if (s.input) this.room.handleInput(this.pid, '', now, now);
        t.resetWord();
        t.nextAt = now;
      }
      return;
    }
    if (h.releaseAt === null) {
      if (this.room.shots.some((sh) => sh.pid !== this.pid && sh.to === s.islandId && sh.launchAt >= h.since)) h.releaseAt = now + this.profile.body.rttMs / 2 + logNormal(hb.reactMs);
      else if (t.target!.id !== s.islandId) {
        const e = this.enemy();
        if (e && e.teleportTo === null && e.islandId !== h.enemyIsland) h.releaseAt = now + logNormal(hb.reactMs);
      }
    }
    if ((h.releaseAt !== null && now >= h.releaseAt) || now >= h.until) {
      this.held = null;
      t.release(now);
    }
  }

  /** The living enemy (a duel's one). */
  private enemy(): PlayerState | undefined {
    return this.room.players().find((p) => p.id !== this.pid && p.alive && this.room.isLivingEnemyOf(this.pid, p.id));
  }

  /** Room callback (v2.11.1): an enemy shot hit me (not blocked). `firstFrostStack`: the hit gave me my first frost stack. */
  onHit(now: number, firstFrostStack: boolean): void {
    this.mind.onHit(now, firstFrostStack);
  }

  /** v2.14: my freeze ended early (shatter the ice) — resume typing now instead of at the old freeze end. */
  onThaw(now: number): void {
    if (this.typist.nextAt > now) this.typist.nextAt = now;
  }

  /** v2.18.4 freeze follow-up: the player I am about to shoot was just frozen → re-decide at once (bot/mind.ts `followUpAt`). */
  private followFreeze(s: PlayerState, now: number): void {
    // A submit in flight: look again once it has arrived (the next tick), so a freeze landing
    // in this tick is not lost.
    if (this.typist.inFlight) return;
    const frozen = this.senses.newFreeze(now);
    if (!frozen) return;
    const at = this.mind.followUpAt(s, now, frozen);
    if (at === null) return;
    this.typist.resetWord();
    this.typist.nextAt = at;
    this.followUp = true;
  }

  /**
   * Handles perceptions whose delay is over. Returns true when the current word was
   * replaced by a defence (nothing else to do this tick).
   */
  private perceive(s: PlayerState, now: number): boolean {
    let acted = false;
    for (let p = this.senses.nextDue(now); p; p = this.senses.nextDue(now)) {
      const sh = this.senses.stillIncoming(p.shotId, s);
      if (!sh) continue;
      // docs/SPEC-bot-dodger.md: locked on by a marking ultimate → a shield now, whatever is being typed
      if (this.profile.brain.shieldMarks && sh.markPid === this.pid) {
        if (canShield(s, now) && this.execute(s, 'shield', now, now < s.frozenUntil ? 0 : p.startDelay)) acted = true;
        continue;
      }
      const shieldIt = !!this.profile.brain.shieldVs?.includes(sh.weapon) && canShield(s, now);
      if (shieldIt && this.profile.brain.shieldNow) {
        if (this.execute(s, 'shield', now, now < s.frozenUntil ? 0 : p.startDelay)) acted = true;
        continue;
      }
      const reply = this.profile.brain.shieldVs?.includes(sh.weapon) ? (shieldIt ? 'shield' : 'teleport') : this.mind.answerShot(s, now, sh.weapon === 'frost');
      if (!reply) continue;
      // A word being typed is usually finished first (v2.33.4 `dropChance`; the live human: `finishWordChance` once over half
      // the word is typed); frozen, nothing is being typed anyway.
      const t = this.typist;
      const finish = this.profile.brain.finishWordChance;
      // (evaluated in this order: the dice are thrown only for a word being typed, as the old rule did)
      if (now >= s.frozenUntil && t.target && (finish === undefined ? !t.drops() : t.buffer.length > t.word.length / 2 && Math.random() < finish)) {
        this.deferred = { shotId: sh.id, reply };
        continue;
      }
      if (this.execute(s, reply, now, now < s.frozenUntil ? 0 : p.startDelay)) acted = true;
    }
    return acted;
  }

  /** Starts typing the reply. Returns true if the current word was replaced. */
  private execute(s: PlayerState, reply: Reaction, now: number, startDelay = 0): boolean {
    let island: Island | null = null;
    let delay = startDelay;
    if (reply === 'teleport' && canTeleport(this.room, s, now)) {
      island = this.mind.teleportTarget(now);
      delay = this.timing.beforeReply(true, startDelay);
    } else if (reply !== 'ignore' && canShield(s, now)) {
      island = this.room.islandById(s.islandId) ?? null;
      delay = this.timing.beforeReply(false, startDelay);
    }
    if (!island || island === this.typist.target || this.typist.escaping()) return false;
    this.typist.start(island, false, now, delay, 'reply');
    return true;
  }

  // ---- Test seams: the tests set and read these directly (docs/SPEC-v2.32.13.md §3) ----

  get nextAt(): number { return this.typist.nextAt; }
  set nextAt(v: number) { this.typist.nextAt = v; }
  get stayUntil(): number { return this.mind.stayUntil; }
  set stayUntil(v: number) { this.mind.stayUntil = v; }
  get ultAt(): number | null { return this.mind.ultAt; }
  set ultAt(v: number | null) { this.mind.ultAt = v; }
  get accuracy(): number { return this.typist.accuracy; }
  set accuracy(v: number) { this.typist.accuracy = v; }
  get target(): Island | null { return this.typist.target; }
  get buffer(): string { return this.typist.buffer; }
  get word(): string { return this.typist.word; }
  get upper(): boolean { return this.typist.upper; }
  get why(): Why { return this.typist.why; }
  get inFlight(): unknown { return this.typist.inFlight; }
  resetWord(): void { this.typist.resetWord(); }
  get finishingVacated(): boolean { return this.typist.finishingVacated(); }
}
