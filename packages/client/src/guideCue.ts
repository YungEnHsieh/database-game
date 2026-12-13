import { RAGE_MAX, type Island, type RoomState } from '@typewizard/shared';

/**
 * docs/SPEC-game-guide.md §1.6 (docs/SPEC-first-match-teaches.md §1.6): the game guide's one cue, the same in all three matches —
 * "type this word and press Space!" — under the island to type: the opponent's (`attack`, red) or, while the opponent's word or
 * bolt is aimed at me, an empty island to jump to (`dodge`, green); with my rage full (and no dodge), the opponent's island again
 * for its capitals version (`ult`, gold — its plate drawn in capitals). docs/SPEC-first-match-teaches.md §1.7: `dodge` also puts
 * the danger mark on my island.
 */
export type GuideMode = 'attack' | 'dodge' | 'ult';
export interface GuideCue {
  mode: GuideMode;
  /** The island whose plate the tag hangs under. */
  island: number;
}

/**
 * docs/SPEC-game-guide.md §1.6: an opponent's buffer reads as aimed at the island called `name` — it starts the name (any case)
 * with 2 letters or more, or is all of it.
 */
export function aimsAt(buffer: string, name: string): boolean {
  const b = buffer.toLowerCase();
  return !!b && name.startsWith(b) && (b.length >= 2 || b === name);
}

/** An island is burning at `now` (any fire). */
const burning = (i: Island, now: number): boolean => i.scorches.some((w) => now >= w.from && now < w.until);

/**
 * The cue for player `selfId` (null: no cue — not in the room, knocked out, or no opponent left). Pure: the room in, the cue
 * out; `prev` (the last frame's cue) keeps a dodge's island for as long as that dodge lasts, unless the island stops being empty.
 *
 * - `dodge`: I still stand on my island, not channeling a teleport, and the opponent's buffer (any case) starts my island's
 *   current name with 2 letters or more, or is all of it (docs/SPEC-game-guide.md §1.6: a longer name warns at its second
 *   letter; a one-letter name once typed), or an opponent's bolt is flying at my island. The island: `prev`'s while it is still a dodge and that
 *   island is still empty; else the empty island nearest mine that is not burning (none: the nearest empty one).
 * - `ult`: no dodge and my rage is full (`RAGE_MAX`) — the opponent's island. A dodge comes first: capitals at an empty island
 *   would waste the ultimate on it.
 * - `attack`: any other time (a teleport of mine sent: at once; the ultimate sent, rage back to 0) — the opponent's island.
 */
export function guideCue(room: Pick<RoomState, 'islands' | 'players' | 'shots'>, selfId: string, now: number, prev: GuideCue | null = null): GuideCue | null {
  const me = room.players.find((p) => p.id === selfId);
  if (!me || !me.alive) return null;
  const foe = room.players.find((p) => p.id !== selfId && p.alive);
  if (!foe) return null;
  const mine = room.islands.find((i) => i.id === me.islandId);
  const aimed = !!mine && me.teleportTo === null && (aimsAt(foe.input, mine.name) || room.shots.some((s) => s.pid !== selfId && s.to === mine.id));
  if (mine && aimed) {
    const empty = room.islands.filter((i) => i.ownerId === null && i.id !== mine.id);
    const kept = prev?.mode === 'dodge' ? empty.find((i) => i.id === prev.island) : undefined;
    if (kept) return { mode: 'dodge', island: kept.id };
    const dist = (i: Island) => Math.hypot(i.x - mine.x, i.y - mine.y);
    const nearest = (xs: Island[]) => xs.reduce<Island | undefined>((b, i) => (!b || dist(i) < dist(b) ? i : b), undefined);
    const to = nearest(empty.filter((i) => !burning(i, now))) ?? nearest(empty);
    if (to) return { mode: 'dodge', island: to.id };
  }
  return { mode: me.rage >= RAGE_MAX ? 'ult' : 'attack', island: foe.islandId };
}
