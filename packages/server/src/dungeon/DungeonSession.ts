/**
 * docs/SPEC-pve-m1-slice.md §2.1: a connection's dungeon run, the way /demo's sandbox is one (docs/SPEC-demo-sandbox.md) —
 * ws.ts makes one on a valid `start` (DUNGEON=1 only) and closes it on `leave`, any join, a sandbox or the socket closing.
 * This is the part with the real clock and the timer; the run itself (`DungeonRoom`) has neither. Never in the
 * Matchmaker or the RoomDirectory, no seat, nothing written.
 */
import {
  DUNGEON_WEAPONS,
  STAGES,
  TICK_MS,
  type Cosmetics,
  type DungeonS2C,
  type DungeonWeaponId,
  type StageId,
} from '@typewizard/shared';
import { DungeonRoom, type DungeonEvent } from './DungeonRoom.js';

export interface DungeonStart {
  stage: StageId;
  weapon: DungeonWeaponId;
}

/** §3.3: a `start` with a known stage and a weapon of DUNGEON_WEAPONS; anything else is null (ignored, no answer). */
export function parseDungeonStart(msg: Record<string, unknown>): DungeonStart | null {
  const { stage, weapon } = msg;
  if (typeof stage !== 'string' || !Object.hasOwn(STAGES, stage)) return null;
  if (typeof weapon !== 'string' || !(DUNGEON_WEAPONS as readonly string[]).includes(weapon)) return null;
  return { stage: stage as StageId, weapon: weapon as DungeonWeaponId };
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export interface DungeonSessionOptions {
  /** Real time (tests pass a fake one). */
  clock?: () => number;
  rng?: () => number;
  /** Tick on a timer (default); tests call `tick()` themselves. */
  realtime?: boolean;
  onEvent?: (e: DungeonEvent) => void;
}

export class DungeonSession {
  readonly room: DungeonRoom;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly clock: () => number;

  constructor(
    client: { send: (msg: DungeonS2C) => void },
    words: readonly string[],
    start: DungeonStart,
    wizard: { nick: string; level: number; cosmetics: Cosmetics },
    opts: DungeonSessionOptions = {},
  ) {
    this.clock = opts.clock ?? Date.now;
    this.room = new DungeonRoom({
      stage: STAGES[start.stage],
      weapon: start.weapon,
      wizard,
      words,
      clock: this.clock,
      rng: opts.rng ?? Math.random,
      send: (m) => client.send(m),
      onEvent: opts.onEvent,
    });
    if (opts.realtime ?? true) {
      this.timer = setInterval(() => this.tick(), TICK_MS);
      this.timer.unref?.();
    }
  }

  /** A `dungeon` message other than start / leave (anything malformed is ignored whole). */
  handle(msg: Record<string, unknown>): void {
    if (msg.op !== 'set') return;
    const hp = num(msg.hp);
    const rage = num(msg.rage);
    if ((msg.hp !== undefined && hp === undefined) || (msg.rage !== undefined && rage === undefined)) return;
    this.room.set(hp, rage);
  }

  /** My `input` / `submit` (ws.ts routes them here while I have no match); `cts` the message's, for the card's WPM. */
  input(text: unknown, cts = 0): void {
    this.room.handleInput(text, undefined, cts);
  }
  submit(text: unknown, cts = 0): void {
    this.room.handleSubmit(text, undefined, cts);
  }

  tick(): void {
    try {
      this.room.tick(this.clock());
    } catch (err) {
      // as a match's tick error: only this run stops
      console.error('[dungeon] tick error', err);
      this.close();
    }
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.room.close();
  }
}
