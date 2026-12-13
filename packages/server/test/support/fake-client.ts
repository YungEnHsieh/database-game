import type { S2C, WeaponId } from '@typewizard/shared';
import type { QueueClient } from '../../src/Matchmaker.js';
import { Room } from '../../src/Room.js';

/** Records every message a client receives, with the fake time it arrived. */
export class FakeClient implements QueueClient {
  readonly log: { at: number; msg: S2C }[] = [];
  room: Room | null = null;
  pid: string | null = null;
  closed = false;
  meta?: { clientId: string | null; userAgent: string | null; userId?: number | null; level?: number; rating?: number; ratingDev?: number; recentWpm?: number[]; newcomer?: boolean; guide?: 0 | 1 | 2 | 3; trophies?: number; arena?: number; phone?: boolean | null; weapons?: WeaponId[] };
  constructor(
    private readonly clock: { now: number },
    /** v2.16: level at join (meta.level); undefined = no meta (level 1). */
    level?: number,
    /** v2.28: hidden rating (meta.rating); undefined = 1000. */
    rating?: number,
  ) {
    if (level !== undefined) this.meta = { clientId: null, userAgent: null, userId: null, level, rating };
  }
  send(msg: S2C): void {
    this.log.push({ at: this.clock.now, msg });
  }
  onRoomClosed(): void {
    this.closed = true;
  }
  onMatched(room: Room, pid: string): void {
    this.room = room;
    this.pid = pid;
  }
  first(t: S2C['t']): { at: number; msg: S2C } | undefined {
    return this.log.find((l) => l.msg.t === t);
  }
  all<T extends S2C['t']>(t: T): Extract<S2C, { t: T }>[] {
    return this.log.filter((l) => l.msg.t === t).map((l) => l.msg as Extract<S2C, { t: T }>);
  }
}
