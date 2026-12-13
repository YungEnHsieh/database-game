/**
 * docs/SPEC-pve-m1-slice.md §2.2: where the dungeon's messages go and come from — the real server over the game's socket, or
 * the fake room in the page (`/dungeon?fake=1`). Both are one interface; the session and the scene never know which.
 */
import { NO_COSMETICS, type DungeonS2C } from '@typewizard/shared';
import type { GameClient } from '../client.js';
import { runGate } from './runGate.js';
import { FAKE_TICK_MS, FakeDungeonRoom, type FakeIn } from './fakeRoom.js';
import type { DgIn } from './model.js';

export interface DungeonLink {
  /** `dungeon` messages, and the typing (`input` / `submit`) that the server routes to the dungeon outside a match. */
  send(msg: FakeIn): void;
  /** The server's clock (ms). */
  now(): number;
  /** Whether messages can go out now (the socket is open). */
  readonly up: boolean;
  /** Leave (the server closes the run) and stop listening. */
  close(): void;
}

/** `at`: the server time the message arrived (default: now; /run replays a run's messages at the times they came). */
export type Deliver = (msg: DgIn, at?: number) => void;

/** The fake room, ticking on a timer. Its messages arrive a microtask later, in order (as if from a socket). */
export class FakeLink implements DungeonLink {
  readonly up = true;
  private readonly room: FakeDungeonRoom;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly queue: DungeonS2C[] = [];
  private closed = false;

  /** `firstWave`: the fake room's dev start (FakeDungeonRoom). */
  constructor(deliver: Deliver, firstWave = 0) {
    const flush = () => {
      for (const m of this.queue.splice(0)) if (!this.closed) deliver(m);
    };
    this.room = new FakeDungeonRoom(
      () => Date.now(),
      Math.random,
      (m) => {
        if (this.queue.push(m) === 1) queueMicrotask(flush);
      },
      { nick: 'You', level: 1, cosmetics: NO_COSMETICS },
      firstWave,
    );
    this.timer = setInterval(() => this.room.tick(), FAKE_TICK_MS);
  }

  send(msg: FakeIn): void {
    if (!this.closed) this.room.receive(msg);
  }

  /** The wave (from 0) the next start begins at (/dungeon's wave picker, docs/SPEC-pve-stage2.md §6). */
  set firstWave(w: number) {
    this.room.firstWave = w;
  }

  now(): number {
    return Date.now();
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
  }
}

/**
 * The game's socket (GameClient's Net has no way to remove a listener, so one is added the first time and passes messages
 * to whichever link is open).
 */
let listening: Deliver | null = null;
let hooked = false;

export class NetLink implements DungeonLink {
  constructor(
    private readonly client: GameClient,
    deliver: Deliver,
  ) {
    listening = deliver;
    if (!hooked) {
      hooked = true;
      client.net.on((m) => {
        if (!listening) return;
        // docs/SPEC-pve-entrance.md: a player run (its welcome carries `run`) is runGate's — /run's, not this page's
        if (runGate.holding || (m.t === 'dgWelcome' && m.run)) return;
        if (m.t.startsWith('dg') || (m.t === 'error' && m.code === 'dungeon_off')) listening(m as DgIn);
      });
    }
  }

  get up(): boolean {
    return this.client.net.connected;
  }

  send(msg: FakeIn): void {
    this.client.net.send(msg);
  }

  now(): number {
    return this.client.net.serverNow();
  }

  close(): void {
    listening = null;
    this.client.net.send({ t: 'dungeon', op: 'leave' });
  }
}
