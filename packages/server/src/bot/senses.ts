import { rootAwake, vineLayersBiting, type PlayerState } from '@typewizard/shared';
import type { Room } from '../Room.js';
import type { Body } from './profile.js';
import { roll } from './random.js';

/** A noticed enemy shot waiting for the bot's reaction time. */
export interface Perception {
  shotId: number;
  at: number;
  startDelay: number;
}

/**
 * What a bot notices and when: enemy shots (noticed or not, with the reaction delay), new freezes of the
 * enemy, changes of island and of the vines under it. It only reads the room and remembers what it has
 * already seen; what to do about it is decided in mind.ts.
 */
export class Senses {
  private islandSeen = -1;
  /** Enemy vine layers under me when last looked (0 on a new island). */
  private vineSeen = 0;
  /** The last `frozenUntil` seen per enemy (a rise is a new freeze). */
  private readonly seenFrozen = new Map<string, number>();
  /** Enemy shots already seen (noticed or not). */
  private readonly seenShots = new Set<number>();
  private perceptions: Perception[] = [];

  constructor(
    private readonly room: Room,
    private readonly pid: string,
    private readonly body: Body,
    /** Shots never noticed are counted here (tests / metrics). */
    private readonly reactions: { unseen: number },
    /** brain.shieldMarks: a marking ultimate locked on to me counts as incoming wherever it flies (and is always noticed). */
    private readonly marks = false,
  ) {}

  /** Dead: forget the pending shots and the island. */
  forget(): void {
    this.perceptions = [];
    this.islandSeen = -1;
  }

  /** Registers enemy shots newly launched at my island: noticed or not, and when. */
  observeShots(s: PlayerState, now: number): void {
    const seeLate = this.body.rttMs / 2;
    for (const sh of this.room.shots) {
      const marked = this.marks && sh.markPid === this.pid;
      if ((sh.to !== s.islandId && !marked) || sh.pid === this.pid || this.seenShots.has(sh.id)) continue;
      this.seenShots.add(sh.id);
      if (marked || Math.random() < this.body.noticeChance) {
        const d = roll(this.body.perceiveMs);
        this.perceptions.push(
          this.body.decideAtLaunch
            ? { shotId: sh.id, at: Math.max(now, sh.launchAt + seeLate), startDelay: d }
            : { shotId: sh.id, at: Math.max(now, sh.launchAt + seeLate + d), startDelay: 0 },
        );
      } else {
        this.reactions.unseen++;
      }
    }
    if (this.seenShots.size > 64) {
      const live = new Set(this.room.shots.map((sh) => sh.id));
      for (const id of this.seenShots) if (!live.has(id)) this.seenShots.delete(id);
    }
  }

  /** The first noticed shot whose reaction time is over (taken off the list), if any. */
  nextDue(now: number): Perception | undefined {
    const i = this.perceptions.findIndex((p) => p.at <= now);
    return i < 0 ? undefined : this.perceptions.splice(i, 1)[0];
  }

  /** The shot is still flying at my island. */
  stillIncoming(shotId: number, s: PlayerState) {
    const sh = this.room.shots.find((x) => x.id === shotId);
    return sh && (sh.to === s.islandId || (this.marks && sh.markPid === this.pid)) ? sh : undefined;
  }

  /** True the first time it is called on a new island (landing, spawn, respawn). */
  landed(s: PlayerState): boolean {
    if (s.islandId === this.islandSeen) return false;
    this.islandSeen = s.islandId;
    this.vineSeen = 0;
    return true;
  }

  /**
   * v2.31: enemy vines under me. When more layers grow than last seen (or I step on them) returns how many
   * times the stay budget shrinks (1 for the first layer, then one per extra layer); else null.
   * v2.37: biting layers only (their owner rooted and awake) — sleeping vines are no reason to leave.
   */
  vineGrowth(s: PlayerState, now: number): number | null {
    const me = this.room.islandById(s.islandId);
    const n = me ? vineLayersBiting(me, this.pid, (by) => rootAwake(this.room.getPlayer(by), now)) : 0;
    const grew = n > this.vineSeen ? (this.vineSeen === 0 ? 1 : n - this.vineSeen) : null;
    this.vineSeen = n;
    return grew;
  }

  /** v2.18.4: an enemy of mine that was frozen anew since the last look (the last one when several), else null. */
  newFreeze(now: number): PlayerState | null {
    let frozen: PlayerState | null = null;
    for (const p of this.room.players()) {
      if (p.id === this.pid || !p.alive || !this.room.isLivingEnemyOf(this.pid, p.id)) continue;
      const last = this.seenFrozen.get(p.id) ?? 0;
      this.seenFrozen.set(p.id, p.frozenUntil);
      if (p.frozenUntil > last && p.frozenUntil > now) frozen = p;
    }
    return frozen;
  }
}
