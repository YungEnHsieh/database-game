import {
  GUIDE_PROFILE,
  RAGE_MAX,
  TELEPORT_CHANNEL_PER_STACK_MS,
  TELEPORT_DELAY_MS,
  TICK_MS,
  classifyTarget,
  findIsland,
  guideBotNumbers,
  type GuideBotNumbers,
  type Island,
  type PlayerState,
  type Shot,
} from '@typewizard/shared';
import type { Room } from './Room.js';

/** An island is burning now (any fire, whoever lit it). */
const burning = (i: Island, now: number): boolean => i.scorches.some((w) => now >= w.from && now < w.until);

/** A whole number in [lo, hi], uniform. */
const between = (rng: () => number, [lo, hi]: readonly [number, number]): number => lo + Math.floor(rng() * (hi - lo + 1));

/**
 * docs/SPEC-game-guide.md §1.6: typing `dest` letter by letter would make the cue read "aimed at you" for a player standing on
 * `theirs` — the cue's dodge is a buffer that starts `theirs` with 2 letters or more, or is all of it. So `dest` must not start
 * with `theirs`, and `theirs` must not start with the first 2 letters of `dest`. (No name for the player: nothing to mislead.)
 */
export function misleads(dest: string, theirs: string): boolean {
  if (!theirs) return false;
  return dest.startsWith(theirs) || (dest.length >= 2 && theirs.startsWith(dest.slice(0, 2)));
}

/**
 * docs/SPEC-game-guide.md §1.4 (docs/SPEC-first-match-teaches.md §1.5): the guide bot of game-guide matches 1 and 2 — a small
 * rule-based opponent, apart from Bot.ts and its profiles, its numbers those of its match (`guideBotNumbers(n)`: `N.attack`,
 * `N.flightMs`, `N.keyMs`, …). It types through the same buffer / submit path a human uses (`handleInput`, `handleSubmit`), so
 * its bubble shows.
 *
 *  - Before its first word it stands still: the first word starts at the player's first hit on it, or `firstShotMs` into
 *    play, whichever comes first.
 *  - A round: `gapMs` after its previous bolt landed → the name of the island the player stands on, a key every `keyMs` →
 *    held `holdMs` → sent. The player leaving (a teleport submitted, or no longer on that island) sends it the next tick: an
 *    empty island still in the intent lock, so a bolt that misses and burns it — never a teleport (a send that would not be a
 *    shot at the player is never made). A held word gone stale (the island renamed, its grace over) is typed again at once,
 *    without the gap.
 *  - Every `moveEvery` bolts it moves, during the next gap, to a random empty island that is not burning and whose name does
 *    not mislead the cue (`misleads`: so its buffer reads as aimed at the player only when it is); never while typing, holding
 *    or with its own bolt in the air, never before its first bolt, and never sent while a bolt of the player is flying at it
 *    (it would read as a dodge: the move waits for the landing). docs/SPEC-first-match-teaches.md §1.6: nor while the player's
 *    rage is full — the cue then says to cast the ultimate at its island, and a move would make that one miss: a due move
 *    waits until the rage is spent, one being typed is dropped (the round goes on with the next bolt).
 *  - docs/SPEC-game-guide.md §1.4: the dodge (match 2: `dodgeChance`; match 1: never). The moment a plain bolt of the
 *    player's leaves for its island, with that chance it teleports away: the empty island a move could take with the shortest
 *    name, typed faster than its other words — a key every `dodgeKeyMs` (GUIDE_DODGE_KEY_MS), the send as one more — and
 *    sent; only when it is sent, and its channel over, before the bolt lands (a teleport still channeling is hit; else not
 *    tried, never half a word). Never against an ultimate or with the player's rage full, never while typing, holding or a
 *    move (a word in hand), with its own bolt in the air or before its first bolt. A dodge counts as a move (the `moveEvery`
 *    count starts again). The player's rage filling while it types one drops it (the cue's ultimate must hit).
 *  - It never shields, never casts an ultimate (lower case only), never answers a bolt but by the dodge.
 *
 * The room gives its bolts `flightMs` of flight and its attack `attack` (Room.addGuideBot).
 */
export class GuideBot {
  /** The match log's bot_profile. */
  readonly profileId = GUIDE_PROFILE;
  /** This match's numbers. */
  readonly n: GuideBotNumbers;
  /** Bolts sent (tests / metrics). */
  shots = 0;
  /** Island changes sent, dodges included (tests / metrics). */
  moves = 0;
  /** Dodges sent (tests / metrics). */
  dodges = 0;
  /** Plain bolts of the player's at it, and how many of them it tried to dodge (tests). */
  boltsAtMe = 0;

  private mode: 'start' | 'gap' | 'type' | 'hold' | 'fly' | 'move' | 'dodge' = 'start';
  /** 'start': when the first word starts at the latest (set at the first update: play has started). */
  private firstAt = Infinity;
  /** 'gap': when the next word starts. */
  private gapEnd = 0;
  /** 'gap': when a due move starts typing. */
  private moveAt = 0;
  /** 'type' / 'move' / 'dodge': the next key. */
  private keyAt = 0;
  /** 'hold': when the held word goes out anyway. */
  private holdUntil = 0;
  /** The island the word is typed for ('type', 'hold': the player's; 'move', 'dodge': the destination). */
  private target: Island | null = null;
  private word = '';
  /** 'dodge': the bolt it runs from. */
  private dodging: Shot | null = null;
  /** Bolts since the last move, and how many make the next move. */
  private sinceMove = 0;
  private moveEvery: number;
  private moveDue = false;

  constructor(
    private readonly room: Room,
    readonly pid: string,
    /** The fill bot's WPM by the usual rule (match log `bot_wpm`, the rating uses it); it does not set this bot's speed. */
    readonly wpm: number,
    /** Which game-guide match (docs/SPEC-game-guide.md §1.4: its numbers). */
    readonly match: 1 | 2 = 1,
    private readonly rng: () => number = Math.random,
  ) {
    this.n = guideBotNumbers(match);
    this.moveEvery = between(rng, this.n.moveEvery);
  }

  /** What it is doing (tests). */
  get state(): GuideBot['mode'] {
    return this.mode;
  }

  /** Room callback: a bolt of the player hit me — the first word starts now (if it has not yet). */
  onHit(now: number): void {
    if (this.mode === 'start') this.firstAt = Math.min(this.firstAt, now);
  }

  /**
   * Room callback (docs/SPEC-game-guide.md §1.4): `shot` of `from` has just left for the island I stand on — with `dodgeChance`
   * I teleport away, if this is a time to and the word can be sent before it lands.
   */
  onBolt(shot: Shot, from: PlayerState, now: number): void {
    const s = this.room.getPlayer(this.pid);
    if (!s || !s.alive || from.id === this.pid || shot.ult || shot.to !== s.islandId) return;
    this.boltsAtMe++;
    // the times it never dodges: the player's rage full, a word in hand (typing, holding, a move), its own bolt in the air, before its first bolt
    if (from.rage >= RAGE_MAX || this.mode !== 'gap' || s.teleportTo !== null || now < s.stunnedUntil || now < s.frozenUntil) return;
    if (!(this.rng() < this.n.dodgeChance)) return;
    const to = this.shortestTarget(s, from, now);
    // every key and the send `dodgeKeyMs` apart, each on a tick (so a key takes it rounded up to whole ticks), the first up to
    // a tick late (a tick lands what is due before the bots move), then the teleport's channel: away before the bolt lands, or
    // not tried (a teleport still channeling is hit)
    const key = Math.ceil(this.n.dodgeKeyMs / TICK_MS) * TICK_MS;
    const channel = TELEPORT_DELAY_MS + s.frostStacks * TELEPORT_CHANNEL_PER_STACK_MS;
    if (!to || now + (to.name.length + 1) * key + TICK_MS + channel >= shot.arriveAt) return;
    this.clear(s, now);
    this.mode = 'dodge';
    this.target = to;
    this.word = to.name;
    this.dodging = shot;
    this.keyAt = now + this.n.dodgeKeyMs;
  }

  update(now: number): void {
    const s = this.room.getPlayer(this.pid);
    if (!s || !s.alive) return;
    if (this.firstAt === Infinity) this.firstAt = now + this.n.firstShotMs;
    const foe = this.foe();
    if (!foe) return;
    // Its own channel: nothing to do until it has landed.
    if (s.teleportTo !== null) return;
    // Cannot type now (frozen, stunned): the keys wait; the room keeps the buffer.
    if (now < s.stunnedUntil || now < s.frozenUntil) {
      this.keyAt = Math.max(this.keyAt, now + this.n.keyMs);
      return;
    }
    switch (this.mode) {
      case 'start':
        if (now >= this.firstAt) this.startWord(now);
        return;
      case 'fly':
        // the next gap starts once its bolt has landed
        if (this.room.shots.some((sh) => sh.pid === this.pid)) return;
        this.mode = 'gap';
        this.gapEnd = now + between(this.rng, this.n.gapMs);
        this.moveAt = now + Math.min(1000, (this.gapEnd - now) / 4);
        return;
      case 'gap':
        if (this.moveDue && now >= this.moveAt && foe.rage < RAGE_MAX) return this.startMove(s, foe, now);
        if (now >= this.gapEnd) this.startWord(now);
        return;
      case 'type':
        return this.typing(s, foe, now);
      case 'hold':
        return this.holding(s, foe, now);
      case 'move':
        return this.moving(s, foe, now);
      case 'dodge':
        return this.dodge(s, foe, now);
    }
  }

  /** The player (a duel's one living opponent). */
  private foe(): PlayerState | undefined {
    return this.room.players().find((p) => p.id !== this.pid && p.alive);
  }

  /** A new word for the player's island: the first key `keyMs` from now. */
  private startWord(now: number): void {
    this.mode = 'type';
    this.target = null;
    this.word = '';
    this.keyAt = now + this.n.keyMs;
  }

  private clear(s: PlayerState, now: number): void {
    if (s.input) this.room.handleInput(this.pid, '', now, now);
  }

  /** Back to the gap it was in, nothing in hand. */
  private toGap(s: PlayerState, now: number): void {
    this.clear(s, now);
    this.mode = 'gap';
    this.target = null;
    this.word = '';
    this.dodging = null;
  }

  /** One key toward the player's island's current name (a buffer that no longer fits it is cleared first). */
  private typing(s: PlayerState, foe: PlayerState, now: number): void {
    const island = this.room.islandById(foe.islandId);
    // The player is between islands: wait for the landing, then type the new one.
    if (!island || foe.teleportTo !== null) {
      this.clear(s, now);
      this.keyAt = Math.max(this.keyAt, now + this.n.keyMs);
      return;
    }
    if (this.target !== island || this.word !== island.name || !this.word.startsWith(s.input)) {
      if (s.input && !island.name.startsWith(s.input)) this.clear(s, now);
      this.target = island;
      this.word = island.name;
    }
    if (now < this.keyAt) return;
    if (s.input.length < this.word.length) {
      this.room.handleInput(this.pid, this.word.slice(0, s.input.length + 1), now, now);
      this.keyAt = now + this.n.keyMs;
    }
    if (s.input === this.word) {
      this.mode = 'hold';
      this.holdUntil = now + this.n.holdMs;
    }
  }

  /** The whole name is typed: sent at holdUntil, or at once when the player leaves; typed again if it went stale. */
  private holding(s: PlayerState, foe: PlayerState, now: number): void {
    const island = this.target!;
    const left = foe.teleportTo !== null || foe.islandId !== island.id;
    const valid = island.name === this.word || island.graceNames.some((g) => g.name === this.word && now < g.until);
    if (!left && !valid) {
      // renamed, its grace over: the new name, at once (no gap)
      this.clear(s, now);
      return this.startWord(now);
    }
    if (left || now >= this.holdUntil) this.send(s, now);
  }

  /** Sends the held word — only if it is a shot at the player (else typed again: it never teleports by mistake). */
  private send(s: PlayerState, now: number): void {
    const island = findIsland(this.room.islands, this.word, now);
    const kind = island ? classifyTarget(island, s, (o) => this.room.isLivingEnemyOf(this.pid, o), now) : null;
    if (kind !== 'enemy') {
      this.clear(s, now);
      return this.startWord(now);
    }
    this.room.handleSubmit(this.pid, this.word, now, now);
    this.shots++;
    this.mode = 'fly';
    this.target = null;
    this.word = '';
    if (++this.sinceMove >= this.moveEvery) this.moveDue = true;
  }

  /** The islands a move or a dodge may take: empty, not mine, not burning, a name that does not mislead the cue (`misleads`). */
  private targets(s: PlayerState, foe: PlayerState, now: number, not?: Island): Island[] {
    const theirs = this.room.islandById(foe.islandId)?.name ?? '';
    return this.room.islands.filter((i) => i !== not && i.ownerId === null && i.id !== s.islandId && !burning(i, now) && !misleads(i.name, theirs));
  }

  /** A random one of `targets`. */
  private moveTarget(s: PlayerState, foe: PlayerState, now: number, not?: Island): Island | null {
    const ok = this.targets(s, foe, now, not);
    return ok.length ? ok[Math.floor(this.rng() * ok.length)]! : null;
  }

  /** docs/SPEC-game-guide.md §1.4: a dodge's island — one of `targets` with the shortest name (ties: at random). */
  private shortestTarget(s: PlayerState, foe: PlayerState, now: number): Island | null {
    const ok = this.targets(s, foe, now);
    if (!ok.length) return null;
    const len = Math.min(...ok.map((i) => i.name.length));
    const short = ok.filter((i) => i.name.length === len);
    return short[Math.floor(this.rng() * short.length)]!;
  }

  /** The destination is still one a move may take (taken, burning, renamed or now misleading: not). */
  private fits(to: Island, foe: PlayerState, now: number): boolean {
    const theirs = this.room.islandById(foe.islandId)?.name ?? '';
    return to.ownerId === null && to.name === this.word && !burning(to, now) && !misleads(to.name, theirs);
  }

  /** The typed teleport goes out (an island that is not plainly empty for me — an intent lock — is not sent: false). */
  private teleport(s: PlayerState, now: number): boolean {
    if (classifyTarget(this.target!, s, (o) => this.room.isLivingEnemyOf(this.pid, o), now) !== 'empty') return false;
    this.room.handleSubmit(this.pid, this.word, now, now);
    this.moves++;
    this.moveDue = false;
    this.sinceMove = 0;
    this.moveEvery = between(this.rng, this.n.moveEvery);
    this.mode = 'gap';
    this.target = null;
    this.word = '';
    this.dodging = null;
    return true;
  }

  private startMove(s: PlayerState, foe: PlayerState, now: number): void {
    const to = this.moveTarget(s, foe, now);
    if (!to) {
      // nowhere to go now: this gap goes on without a move (the next one tries again)
      this.moveAt = this.gapEnd + 1;
      return;
    }
    this.mode = 'move';
    this.target = to;
    this.word = to.name;
    this.keyAt = now + this.n.keyMs;
  }

  /** Typing a move; a destination that went bad (taken, burning, renamed, or now misleading the cue) is picked again. */
  private moving(s: PlayerState, foe: PlayerState, now: number): void {
    const to = this.target!;
    // §1.6: the player's rage filled while I typed — stay for the ultimate (the move is still due, for a later gap)
    if (foe.rage >= RAGE_MAX) return this.toGap(s, now);
    if (!this.fits(to, foe, now)) return this.repick(s, foe, now);
    if (now < this.keyAt) return;
    if (s.input.length < this.word.length) {
      this.room.handleInput(this.pid, this.word.slice(0, s.input.length + 1), now, now);
      this.keyAt = now + this.n.keyMs;
      return;
    }
    // never a dodge: with the player's bolt on its way to me the move waits until it has landed
    if (this.room.shots.some((sh) => sh.pid !== this.pid && sh.to === s.islandId)) return;
    // typed: a teleport only (an island that is not plainly empty for me — an intent lock — is picked again)
    if (!this.teleport(s, now)) this.repick(s, foe, now, to);
  }

  /** The move's destination went bad: the buffer cleared, another one (none: the move waits for the next gap). */
  private repick(s: PlayerState, foe: PlayerState, now: number, not?: Island): void {
    this.clear(s, now);
    const next = this.moveTarget(s, foe, now, not);
    if (!next) {
      this.toGap(s, now);
      this.moveAt = this.gapEnd + 1;
      return;
    }
    this.target = next;
    this.word = next.name;
    this.keyAt = now + this.n.keyMs;
  }

  /**
   * docs/SPEC-game-guide.md §1.4: typing a dodge. Given up (back to the gap, the buffer cleared) when the player's rage fills
   * (the cue's ultimate must hit), the bolt has landed, or the destination went bad (no other is tried: the time was counted
   * for this one).
   */
  private dodge(s: PlayerState, foe: PlayerState, now: number): void {
    const bolt = this.dodging!;
    if (foe.rage >= RAGE_MAX || !this.room.shots.includes(bolt) || !this.fits(this.target!, foe, now)) return this.toGap(s, now);
    if (now < this.keyAt) return;
    if (s.input.length < this.word.length) {
      this.room.handleInput(this.pid, this.word.slice(0, s.input.length + 1), now, now);
      this.keyAt = now + this.n.dodgeKeyMs;
      return;
    }
    if (this.teleport(s, now)) this.dodges++;
    else this.toGap(s, now);
  }
}
