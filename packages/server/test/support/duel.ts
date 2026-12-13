import assert from 'node:assert/strict';
import {
  MODES,
  PLAYER_MAX_HP,
  MATCH_INTRO_MS,
  TICK_MS,
  WEAPONS,
  type Island,
  type PlayerState,
  type S2C,
  type WeaponId,
  type MatchRecord,
} from '@typewizard/shared';
import type { BotProfile, BotProfileId } from '../../src/Bot.js';
import { Room } from '../../src/Room.js';
import { loadWordLists } from '../../src/words.js';
import { FakeClient } from './fake-client.js';
import { checkInvariants } from './invariants.js';
import { seeded, withSeededRandom } from './seed.js';

export const words = loadWordLists().std;

/** Tests never get a match sink: no database is ever written (spec v2.12 §5). */
export const NO_SINK = { sink: null } as const;

/** Runs `fn` with BOT_PROFILE set (Room reads it when it is created). */
export function withBotProfile(p: BotProfileId, fn: () => void): void {
  const prev = process.env.BOT_PROFILE;
  process.env.BOT_PROFILE = p;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env.BOT_PROFILE;
    else process.env.BOT_PROFILE = prev;
  }
}

/**
 * The longest a bot takes from one key to the next inside a word: `60000 / (wpm × 5) / burst`
 * at the top of Bot's ±30% jitter, × 1.5 when the key is a backspace fixing a typo; never under
 * a tick (a bot sends at most one key per tick).
 */
export const keyMsMax = (p: BotProfile, wpm: number) => Math.max(TICK_MS, ((1.3 * 1.5 * 60_000) / (wpm * 5)) / p.body.burst);

/** Upper bound for typing a `len`-letter word: its keys, plus a tick to the first key and one for the submit. */
export const wordMsMax = (p: BotProfile, wpm: number, len: number) => (len + 2) * keyMsMax(p, wpm);

/** Run `fn` with the fire ultimate's scorch set to `ms` (restored afterwards). */
export function withFireUltScorch(ms: number, fn: () => void): void {
  const ult = WEAPONS.fire.ult as { scorchMs?: number };
  const was = ult.scorchMs;
  ult.scorchMs = ms;
  try {
    fn();
  } finally {
    ult.scorchMs = was;
  }
}

/** A countdown-finished room with two passive humans, for scripted scenarios. */
export function scriptedDuel(wa: WeaponId, wb: WeaponId, rng?: () => number) {
  const clock = { now: 2_000_000 };
  const room = new Room('script', 'duel', words, clock.now, { ...NO_SINK, rng });
  const ca = new FakeClient(clock);
  const cb = new FakeClient(clock);
  const [pa, pb] = room.seat(
    [
      { client: ca, nick: 'A', weapon: wa },
      { client: cb, nick: 'B', weapon: wb },
    ],
    0,
    clock.now,
  );
  room.handleReady(pa!, clock.now);
  room.handleReady(pb!, clock.now);
  const step = (ms: number) => {
    const end = clock.now + ms;
    while (clock.now < end) {
      clock.now += TICK_MS;
      room.tick(clock.now);
      if (!room.closed) checkInvariants(room, clock.now);
    }
  };
  step(MATCH_INTRO_MS + MODES.duel.countdownMs + TICK_MS);
  assert(room.phase === 'playing', 'scripted room not playing');
  const A = room.getPlayer(pa!)!;
  const B = room.getPlayer(pb!)!;
  const submit = (p: PlayerState, text: string) => room.handleSubmit(p.id, text, 0, clock.now);
  const emptyIsland = () => room.islands.find((i) => i.ownerId === null)!;
  /** Step until every projectile in flight has landed. */
  const land = () => {
    while (room.shots.length) step(TICK_MS);
  };
  return { clock, room, ca, cb, A, B, step, submit, emptyIsland, land };
}

/** Like scriptedDuel but an FFA room with one passive human per weapon (v2.11 multi-player scenarios). */
export function scriptedFfa(weapons: WeaponId[], rng?: () => number) {
  const clock = { now: 5_000_000 };
  const room = new Room('script-ffa', 'ffa', words, clock.now, { ...NO_SINK, rng });
  const clients = weapons.map(() => new FakeClient(clock));
  const pids = room.seat(
    weapons.map((w, i) => ({ client: clients[i]!, nick: `P${i}`, weapon: w })),
    0,
    clock.now,
  );
  for (const pid of pids) room.handleReady(pid, clock.now);
  const step = (ms: number) => {
    const end = clock.now + ms;
    while (clock.now < end) {
      clock.now += TICK_MS;
      room.tick(clock.now);
      if (!room.closed) checkInvariants(room, clock.now);
    }
  };
  step(MATCH_INTRO_MS + MODES.ffa.countdownMs + TICK_MS);
  assert(room.phase === 'playing', 'scripted ffa room not playing');
  const ps = pids.map((pid) => room.getPlayer(pid)!);
  const submit = (p: PlayerState, text: string) => room.handleSubmit(p.id, text, 0, clock.now);
  const type = (p: PlayerState, text: string) => room.handleInput(p.id, text, 0, clock.now);
  const emptyIsland = (not: number[] = []) => room.islands.find((i) => i.ownerId === null && !not.includes(i.id))!;
  return { clock, room, clients, ps, step, submit, type, emptyIsland };
}

/**
 * A human-profile bot against a passive human (who never types and whose HP is kept full,
 * so the match never ends). `each` runs after every tick.
 */
export function botVsPassive(wpm: number, botWeapon: WeaponId = 'wand', profile: BotProfileId = 'human', rng?: () => number) {
  const clock = { now: 40_000_000 };
  const room = new Room('bot-v2111', 'duel', words, clock.now, { ...NO_SINK, botProfile: profile, rng });
  const ca = new FakeClient(clock);
  const [pa] = room.seat([{ client: ca, nick: 'A', weapon: 'wand' }], 0, clock.now);
  const bot = room.addBot(wpm, botWeapon, clock.now, true);
  const b = room.getBot(bot.id)!;
  room.handleReady(pa!, clock.now);
  const events: { at: number; m: S2C }[] = [];
  room.onEvent = (m) => events.push({ at: clock.now, m });
  while (room.phase !== 'playing') {
    clock.now += TICK_MS;
    room.tick(clock.now);
  }
  room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
  const A = room.getPlayer(pa!)!;
  const B = room.getPlayer(bot.id)!;
  const step = (ms: number, each?: () => void) => {
    const end = clock.now + ms;
    while (clock.now < end) {
      clock.now += TICK_MS;
      room.tick(clock.now);
      A.hp = PLAYER_MAX_HP;
      B.hp = PLAYER_MAX_HP;
      if (!room.closed) checkInvariants(room, clock.now);
      each?.();
    }
  };
  return { clock, room, A, B, b, events, step };
}

/** The Bot internals the v2.18.4 scenarios drive (private fields; tests only). */
export interface BotInternals {
  ultAt: number | null;
  nextAt: number;
  target: Island | null;
  buffer: string;
  word: string;
  upper: boolean;
  why: string;
  stayUntil: number;
  inFlight: unknown;
  finishingVacated: boolean;
  resetWord(): void;
}

/** One bot duel to the end (returns the room, its record and events); the same seed replays the same match. */
export function botDuel(
  seed: number,
  opts: ConstructorParameters<typeof Room>[4] = {},
  bots: [number, WeaponId, number, WeaponId] = [50, 'fire', 50, 'frost'],
) {
  let rec: MatchRecord | null = null;
  let room!: Room;
  withSeededRandom(seed, () => {
    let now = 9_000_000 + seed;
    room = new Room(`db${seed}`, 'duel', words, now, { rng: seeded(seed), ...opts, onRecord: (r) => (rec = r) });
    room.addBot(bots[0], bots[1], now, true);
    room.addBot(bots[2], bots[3], now, true);
    for (let i = 0; i < 20_000 && !rec; i++) {
      now += TICK_MS;
      room.tick(now);
    }
  });
  assert(rec, 'db duel never ended');
  return { room, record: rec as MatchRecord, events: room.events };
}

export const near = (a: number, b: number, eps = 0.1) => Math.abs(a - b) <= eps;
