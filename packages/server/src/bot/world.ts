import { INTENT_LOCK_MS, scorchEnd, type Island, type PlayerState } from '@typewizard/shared';
import type { Room } from '../Room.js';

/** Read-only questions a bot asks the room about the board. No state, no randomness. */

export function emptyIslands(room: Room): Island[] {
  return room.islands.filter((i) => i.ownerId === null);
}

/** docs/SPEC-bot-human3.md: empty islands not intent-locked by someone else (burning ones too: human3 weighs them). */
export function intentFree(room: Room, pid: string, now: number): Island[] {
  return emptyIslands(room).filter((i) => !(i.vacatedBy !== null && i.vacatedBy !== pid && now - i.vacatedAt < INTENT_LOCK_MS));
}

/** Empty islands a proactive move may pick: not intent-locked by someone else, not burning. */
export function moveDestinations(room: Room, pid: string, now: number): Island[] {
  return emptyIslands(room).filter(
    (i) =>
      !(i.vacatedBy !== null && i.vacatedBy !== pid && now - i.vacatedAt < INTENT_LOCK_MS) &&
      scorchEnd(i, now) <= now,
  );
}

export function nearestEnemyIsland(room: Room, pid: string, me: Island): Island | undefined {
  let best: Island | undefined;
  let bestD = Infinity;
  for (const i of room.islands) {
    if (i.ownerId === null || i.ownerId === pid) continue;
    if (!room.isLivingEnemyOf(pid, i.ownerId)) continue;
    const d = Math.hypot(i.x - me.x, i.y - me.y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** The island belongs to a living enemy of `pid`. */
export function enemyOwned(room: Room, pid: string, i: Island): boolean {
  return i.ownerId !== null && i.ownerId !== pid && room.isLivingEnemyOf(pid, i.ownerId);
}

/** Frost stacks on the owner of `island` when it is a living enemy's (what the frost chain looks at); else null. */
export function enemyFrostStacks(room: Room, pid: string, island: Island): number | null {
  if (!enemyOwned(room, pid, island)) return null;
  return room.getPlayer(island.ownerId!)?.frostStacks ?? 0;
}

/** docs/SPEC-wind-staff.md: and `s` (when given) is not pinned by the wind staff's ultimate at `now`. */
export function canTeleport(room: Room, s?: PlayerState, now = Date.now()): boolean {
  if (s && now < (s.pinnedUntil ?? 0)) return false;
  return emptyIslands(room).length > 0;
}

export function canShield(s: PlayerState, now: number): boolean {
  return now >= s.shieldCdUntil && now >= s.shieldUntil;
}
