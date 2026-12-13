/**
 * docs/SPEC-pve-entrance.md §1.5: /run's link — the run runGate holds, as the dungeon session sees a link (dungeon/link.ts).
 * It only reads: the run's messages come from the gate (the whole run so far when it attaches), the typing goes out through
 * it. Closing it sends nothing — leaving the page is not giving the run up (only `abandon` is, runGate.abandon).
 */
import type { DgIn } from './model.js';
import type { FakeIn } from './fakeRoom.js';
import type { Deliver, DungeonLink } from './link.js';
import type { RunGate } from './runGate.js';

export class GateLink implements DungeonLink {
  private detach: (() => void) | null = null;
  /** The leave dialog is open: no typing meanwhile (the session reads `up`). */
  paused = false;

  constructor(
    private readonly gate: RunGate,
    private readonly deliver: Deliver,
  ) {}

  /** Start taking the run (everything so far first, at the times it arrived). Call once the session is built. */
  attach(): void {
    this.detach?.();
    this.detach = this.gate.attach((m, at) => this.deliver(m as DgIn, at));
  }

  get up(): boolean {
    return this.gate.up() && !this.paused;
  }

  /** Only the typing goes this way (`input` / `submit`); the run's own messages are the gate's (enter, abandon). */
  send(msg: FakeIn): void {
    if (msg.t === 'input' || msg.t === 'submit') this.gate.send(msg);
  }

  now(): number {
    return this.gate.now();
  }

  close(): void {
    this.detach?.();
    this.detach = null;
  }
}
