import assert from 'node:assert/strict';
import {
  FROST_STACKS_TO_FREEZE,
  INPUT_MAX_LEN,
  INTENT_LOCK_MS,
  RAGE_MAX,
  liveGraceNames,
  LEVEL_CAP,
  hpMaxFor,
  type S2C,
  type MatchEvent,
} from '@typewizard/shared';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from '../../src/matchlog.js';
import { Room } from '../../src/Room.js';

/**
 * Event-level checker: a teleport must never start onto an intent-locked island
 * (v2.11: unless the word was started after the occupant landed elsewhere).
 */
export class IntentLockChecker {
  private vacated = new Map<number, { by: string; at: number }>();
  /** When each player's buffer went non-empty (0 = empty), mirrored from events. */
  private started = new Map<string, number>();
  teleports = 0;
  constructor(private readonly clock: { now: number }) {}
  observe = (m: S2C): void => {
    if (m.t === 'typing') {
      if (!m.text) this.started.set(m.pid, 0);
      else if (!this.started.get(m.pid)) this.started.set(m.pid, this.clock.now);
      return;
    }
    // The server empties the buffer on every accepted submit / miss / death.
    if (m.t === 'miss' || m.t === 'death') this.started.set(m.pid, 0);
    if (m.t === 'shot') this.started.set(m.shot.pid, 0);
    if (m.t !== 'action') return;
    if (m.kind === 'teleport') this.vacated.set(m.from, { by: m.pid, at: m.at ?? this.clock.now });
    if (m.kind === 'teleportBegin') {
      this.teleports++;
      const v = this.vacated.get(m.to);
      const startedAt = this.started.get(m.pid) ?? 0;
      assert(
        !v || v.by === m.pid || this.clock.now - v.at >= INTENT_LOCK_MS || startedAt > v.at,
        `intent lock violated: ${m.pid} teleported onto island ${m.to} ${this.clock.now - (v?.at ?? 0)}ms after ${v?.by} left`,
      );
    }
    if (m.kind === 'teleportBegin' || m.kind === 'shield' || m.kind === 'ult' || m.kind === 'teleportFail') this.started.set(m.pid, 0);
  };
}

/** SPEC-tick-order §4.9: event `t` never goes back as `seq` grows (the `join` events written right after `start` carry the seat time). */
export const eventTimes = new WeakMap<readonly MatchEvent[], { n: number; t: number }>();

export let eventTimesChecked = 0;

export function checkEventTimes(events: readonly MatchEvent[]): void {
  const seen = eventTimes.get(events) ?? { n: 0, t: -Infinity };
  for (; seen.n < events.length; seen.n++) {
    const e = events[seen.n]!;
    if (e.type === 'join') continue;
    assert(e.t >= seen.t, `event t went back: seq ${e.seq} ${e.type} t=${e.t} < ${seen.t}`);
    seen.t = e.t;
    eventTimesChecked++;
  }
  eventTimes.set(events, seen);
}

export function checkInvariants(room: Room, now: number): void {
  checkEventTimes(room.events);
  // Current names and old names still in grace are all distinct (v2.7 renames).
  const names = new Set<string>();
  for (const i of room.islands) {
    assert(!names.has(i.name), `duplicate island name ${i.name}`);
    names.add(i.name);
  }
  for (const i of room.islands) {
    for (const g of liveGraceNames(i, now)) {
      assert(!names.has(g), `grace name ${g} of island ${i.id} collides`);
      names.add(g);
    }
  }
  for (const i of room.islands) {
    if (i.ownerId) {
      const p = room.getPlayer(i.ownerId);
      assert(p && p.islandId === i.id, `island ${i.id} owner ${i.ownerId} mismatch`);
    }
  }
  for (const p of room.players()) {
    if (p.alive) assert(room.islands[p.islandId]?.ownerId === p.id, `player ${p.id} not owner of its island`);
    assert(Number.isInteger(p.hp) && p.hp >= 0 && p.hp <= p.hpMax, `hp out of range ${p.hp} (max ${p.hpMax})`);
    assert(p.hpMax >= hpMaxFor(1) && p.hpMax <= hpMaxFor(LEVEL_CAP), `hpMax out of range ${p.hpMax}`);
    assert(p.rage >= 0 && p.rage <= RAGE_MAX, `rage out of range ${p.rage}`);
    assert(p.input.length <= INPUT_MAX_LEN, `input too long`);
    assert(Number.isInteger(p.frostStacks) && p.frostStacks >= 0 && p.frostStacks < FROST_STACKS_TO_FREEZE, `frost stacks out of range ${p.frostStacks}`);
    if (!p.alive) assert(p.hp === 0, `dead player with hp ${p.hp}`);
  }
  for (const sh of room.shots) {
    assert(sh.arriveAt > sh.launchAt, 'shot with non-positive flight time');
  }
}

/** Every file under DATA_DIR (spec v2.12 §5: tests create none). */
export function listDataDir(): string[] {
  const root = dataDir();
  const out: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(root);
  return out.sort();
}
