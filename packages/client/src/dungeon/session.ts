/**
 * docs/SPEC-pve-m1-slice.md §2.2: one dungeon run on the page — the link (server or fake room), the model built from its
 * messages, and the keyboard. Typing reuses the match's `TypingInput` (input.ts) as it is: letters are mirrored with
 * `input`, Space / Enter sends `submit`, a word sent during a teleport's channel waits for the landing (§4.1), a refused shield
 * gives the word back. One TypingInput serves every visit (it cannot remove its key listener); it types only while a run is
 * open and playing or in its inscription (M2 §4.6: the same keys type and send its words).
 */
import type { DungeonWeaponId, StageId } from '@typewizard/shared';
import { TypingInput } from '../input.js';
import type { Net } from '../net.js';
import type { Deliver, DungeonLink } from './link.js';
import { DungeonModel, type DgIn } from './model.js';
import { willTeleport, type Target } from './typing.js';

/** A submit that will start a teleport counts as channelling at once, for at most this long (client.ts does the same). */
const TELEPORT_EXPECT_MS = 1000;

let active: DungeonSession | null = null;
let shared: TypingInput | null = null;

function keyboard(): TypingInput {
  if (!shared) {
    // TypingInput only calls `send` on the Net it is given: route that to the open run's link.
    const route = { send: (m: Parameters<Net['send']>[0]) => (m.t === 'input' || m.t === 'submit' ? active?.link.send(m) : undefined) } as unknown as Net;
    shared = new TypingInput(
      route,
      () => active?.canType() ?? false,
      () => active?.channeling() ?? false,
      () => active?.link.now() ?? Date.now(),
    );
    shared.on('submit', (word) => active?.submitted(word));
  }
  return shared;
}

export class DungeonSession {
  readonly model = new DungeonModel();
  readonly link: DungeonLink;
  readonly input: TypingInput;
  private teleportExpectedUntil = 0;

  constructor(open: (deliver: Deliver) => DungeonLink) {
    this.link = open((m, at) => this.receive(m, at));
    this.input = keyboard();
    this.input.clear();
    active = this;
  }

  private receive(m: DgIn, at = this.link.now()): void {
    if (active !== this) return;
    this.model.apply(m, at);
    const input = this.input;
    switch (m.t) {
      case 'dgWelcome':
        input.clear();
        this.teleportExpectedUntil = 0;
        break;
      case 'dgMiss':
        // a typo keeps the letters typed after it: mirror them again (client.ts, selfMiss)
        this.teleportExpectedUntil = 0;
        if (input.buffer) input.resync();
        break;
      case 'dgFeedback':
        this.teleportExpectedUntil = 0;
        if (m.kind === 'shieldCd') input.restore(); // the server kept the word (§4.1)
        break;
      case 'dgAction':
        if (m.kind !== 'teleport') this.teleportExpectedUntil = 0;
        else input.flushPending(); // landed: send the word queued during the channel
        break;
      case 'dgBolt':
        this.teleportExpectedUntil = 0;
        break;
      case 'dgPhase':
        if (m.phase !== 'playing') input.clear(); // the inscription starts with an empty buffer too
        break;
    }
  }

  /** Every name on the map, monsters first (none during the inscription: only its words count there, M2 §4.6). */
  targets(): Target[] {
    const out: Target[] = [];
    if (this.model.phase === 'inscription') return out;
    for (const m of this.model.monsters.values()) out.push({ on: 'monster', id: m.id, name: m.name, graceNames: m.graceNames });
    for (const c of this.model.circles) out.push({ on: 'circle', id: c.id, name: c.name, graceNames: c.graceNames });
    return out;
  }

  canType(): boolean {
    const w = this.model.wizard;
    const p = this.model.phase;
    return (p === 'playing' || p === 'inscription') && !!w && w.hp > 0 && this.link.up;
  }

  channeling(): boolean {
    const w = this.model.wizard;
    return (!!w && w.teleportTo !== null) || performance.now() < this.teleportExpectedUntil;
  }

  submitted(word: string): void {
    const w = this.model.wizard;
    if (w && willTeleport(this.targets(), word, w.circleId, this.link.now())) this.teleportExpectedUntil = performance.now() + TELEPORT_EXPECT_MS;
  }

  /** Every frame: the queued word goes out if the channel ended without a landing (client.ts's safety net). */
  frame(): void {
    if (this.input.pending && !this.channeling()) this.input.flushPending();
  }

  /** The dev path's start (/dungeon): `stage` picked on the page (docs/SPEC-pve-stage2.md §6). */
  start(weapon: DungeonWeaponId, stage: StageId): void {
    this.input.clear();
    this.link.send({ t: 'dungeon', op: 'start', stage, weapon });
  }

  /** The two cheats (§2.2): full resonance, full HP. */
  cheat(set: { hp?: number; rage?: number }): void {
    this.link.send({ t: 'dungeon', op: 'set', ...set });
  }

  dispose(): void {
    if (active === this) active = null;
    this.input.clear();
    this.link.close();
    this.model.reset();
  }
}
