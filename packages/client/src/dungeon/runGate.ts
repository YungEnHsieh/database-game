/**
 * docs/SPEC-pve-entrance.md §1.5, §1.8 (appendix 誰做什麼 → 客戶端 1–4): the player's dungeon run as the whole page sees it.
 * One per tab, built in main.tsx and fed every socket message from the moment the socket opens: a `dgWelcome` with `run`
 * may arrive right after connecting, on any page, before /run is even loaded — this is what catches it (and what makes
 * the page go to /run, app.tsx RunRoute). It keeps that run's messages (the welcome and everything since, with the
 * server time each arrived) so /run's session can rebuild the run whenever it attaches.
 *
 * Small on purpose (it is in the start-up code): no model, no scene — those are /run's chunk. Pure apart from the
 * transport it is given (tests drive it with a fake one).
 *
 * The dev page `/dungeon` keeps its own path (`dgWelcome` without `run`): the gate ignores those runs, and the dev page
 * ignores everything while the gate holds a player run (dungeon/link.ts).
 */
import type { C2S, DungeonS2C, DungeonWeaponId, ErrorCode, StageId, WeaponId } from '@typewizard/shared';
import { Store } from '../ui/store.js';

type DgEnd = Extract<DungeonS2C, { t: 'dgEnd' }>;

/** What the gate reads: the dungeon's messages and the `error`s the player path answers with. */
export type GateIn = DungeonS2C | { t: 'error'; code?: ErrorCode | string; weapon?: WeaponId };

/** What it sends: the player path's own messages, `resume`, and the typing /run's keyboard routes through it. */
export type GateOut =
  | { t: 'dungeon'; op: 'enter'; stage: StageId; weapon: DungeonWeaponId }
  | { t: 'dungeon'; op: 'abandon' }
  | { t: 'resume' }
  | Extract<C2S, { t: 'input' | 'submit' }>;

/** Where messages go: the game's socket, or (dev, `?fake=1`) the fake player room (dungeon/devStub.ts). */
export interface GateTransport {
  send(msg: GateOut): void;
  /** The server's clock (ms). */
  now(): number;
  /** Whether a message sent now goes out. */
  up(): boolean;
  /** Resolves once a run may be entered: the socket open and the stage built (client.ts `stageOk`, as a queue join). */
  ready(): Promise<boolean>;
}

/**
 * none: no player run here. entering: `enter` sent, no answer yet. probing: /run was opened with no run known (a
 * reload) — `resume` sent, waiting for the run or `no_seat`. live: a run under way (countdown to inscription).
 * leaving: `abandon` sent, waiting for its `dgEnd`. ended: the run is over and its result card is up (cleared, failed, aborted).
 */
export type RunStatus = 'none' | 'entering' | 'probing' | 'live' | 'leaving' | 'ended';

/** The refusals of `enter` the 備戰室 shows (appendix: the error table). */
export const ENTER_REFUSALS: ReadonlySet<string> = new Set<ErrorCode>([
  'dungeon_off',
  'dungeon_no_session',
  'dungeon_locked',
  'dungeon_rate_limited',
  'weapon_locked',
  'draining',
  'handle_required',
]);

export interface RunView {
  status: RunStatus;
  /** The run's stage (its welcome's), or the stage being entered; kept after the end (再打一次, the way back to its 備戰室). */
  stage: StageId | null;
  /** The latest welcome took this tab back to a run under way. */
  resumed: boolean;
  /** Status ended: the run's `dgEnd`. */
  end: DgEnd | null;
  /** Status none after a run: where /run goes — the chapter map, or the lobby (`joined_elsewhere`). null: nowhere set. */
  exit: 'map' | 'lobby' | null;
  /** The latest `enter` refused (the 備戰室 shows it); `n` grows with every refusal, so the same one twice still shows. */
  refusal: { code: string; weapon?: WeaponId; n: number } | null;
  /** Grows with every player welcome (a new run, or taken back to one). */
  seq: number;
}

const NONE: RunView = { status: 'none', stage: null, resumed: false, end: null, exit: null, refusal: null, seq: 0 };

/** A message as it arrived, with the server time it arrived at (a monster's new way glides from where it was then). */
export interface Arrived {
  msg: GateIn;
  at: number;
}

/** /run gives up waiting for an answer to its probe after this long (the run is then not this tab's). */
export const PROBE_MS = 4000;

export class RunGate {
  readonly view = new Store<RunView>(NONE);
  private transport: GateTransport | null = null;
  /** The current run's welcome and every message of it since (empty: none). */
  private log: Arrived[] = [];
  private sink: ((msg: GateIn, at: number) => void) | null = null;
  private refusals = 0;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private wasUp = false;
  /** A player welcome arrived (main.tsx: a queue still waiting is dropped — the server took this tab into the run instead). */
  onWelcome: (() => void) | null = null;
  /** The run is settled for this tab (its end, given up, gone, taken by another tab): main.tsx re-reads /api/me. */
  onSettled: (() => void) | null = null;

  /** The transport (main.tsx: the socket; the dev stub swaps in its fake room). */
  use(t: GateTransport): void {
    this.transport = t;
  }

  get state(): RunView {
    return this.view.get();
  }

  private set(p: Partial<RunView>): void {
    this.view.set({ ...this.view.get(), ...p });
  }

  /** Whether a player run's messages are being taken (the dev page keeps out of the way meanwhile). */
  get holding(): boolean {
    const s = this.state.status;
    return s === 'live' || s === 'leaving' || s === 'ended';
  }

  now(): number {
    return this.transport?.now() ?? Date.now();
  }

  up(): boolean {
    return this.transport?.up() ?? false;
  }

  send(msg: GateOut): void {
    this.transport?.send(msg);
  }

  /**
   * /run's session attaches: it is handed the whole run so far (the welcome and everything since, at the times they
   * arrived), then every new message. Returns the detach function.
   */
  attach(sink: (msg: GateIn, at: number) => void): () => void {
    this.sink = sink;
    for (const a of this.log) sink(a.msg, a.at);
    return () => {
      if (this.sink === sink) this.sink = null;
    };
  }

  /** Every socket message (the transport's), with the server time it arrived; the ones not the dungeon's are skipped. */
  receive(input: { t: string }, at = this.now()): void {
    const msg = input as GateIn;
    if (msg.t === 'error') return this.error(msg);
    // appendix: an `enter` while this account has a public match under way takes this tab back to the match instead
    if (input.t === 'welcome' || input.t === 'series') {
      if (this.state.status === 'entering') this.set({ status: 'none' });
      return;
    }
    if (!msg.t.startsWith('dg')) return;
    const m = msg as DungeonS2C;
    if (m.t === 'dgWelcome') {
      if (!m.run) return; // a dev run (/dungeon)
      this.clearProbe();
      const leaving = this.state.status === 'leaving';
      this.log = [{ msg: m, at }];
      this.set({ status: leaving ? 'leaving' : 'live', stage: m.state.stage, resumed: m.run.resumed, end: null, exit: null, refusal: null, seq: this.state.seq + 1 });
      this.sink?.(m, at);
      this.onWelcome?.();
      // taken back (a reconnect) while giving it up: the `abandon` may have been lost with the old socket
      if (leaving) this.send({ t: 'dungeon', op: 'abandon' });
      return;
    }
    if (!this.holding || this.log.length === 0) return; // a dev run's, or one this tab let go of
    this.log.push({ msg: m, at });
    this.sink?.(m, at);
    if (m.t !== 'dgEnd') return;
    if (m.result === 'abandoned') {
      this.log = [];
      this.set({ status: 'none', end: m, exit: 'map' });
    } else this.set({ status: 'ended', end: m });
    this.onSettled?.();
  }

  private error(msg: Extract<GateIn, { t: 'error' }>): void {
    const s = this.state.status;
    const code = msg.code ?? '';
    if (s === 'entering' && ENTER_REFUSALS.has(code)) {
      this.set({ status: 'none', exit: null, refusal: { code, ...(msg.weapon ? { weapon: msg.weapon } : {}), n: ++this.refusals } });
      return;
    }
    // appendix: no live run of mine any more (it ended while I was away, decision 8) — back to the map
    if (code === 'no_seat' && (s === 'live' || s === 'leaving' || s === 'probing' || s === 'entering')) {
      this.clearProbe();
      this.drop('map');
      return;
    }
    // another tab of this account took the run (or the match); this one is out (client.ts flashes the line in the lobby)
    if (code === 'joined_elsewhere' && s !== 'none') {
      this.clearProbe();
      this.drop('lobby');
    }
  }

  private drop(exit: 'map' | 'lobby'): void {
    this.log = [];
    this.set({ status: 'none', end: null, exit });
    this.onSettled?.();
  }

  /** The 備戰室's START (and the result card's 再打一次): enter `stage` holding `weapon`, once the transport is ready. */
  async enter(stage: StageId, weapon: DungeonWeaponId): Promise<void> {
    const s = this.state.status;
    if (s === 'entering' || s === 'live' || s === 'leaving') return;
    this.log = [];
    this.set({ status: 'entering', stage, end: null, exit: null, refusal: null });
    const ok = (await this.transport?.ready()) ?? false;
    if (this.state.status !== 'entering') return; // answered or left meanwhile
    if (!ok) return this.set({ status: 'none' });
    this.send({ t: 'dungeon', op: 'enter', stage, weapon });
  }

  /** The 離開 key (or Back), confirmed: give the run up; its `dgEnd abandoned` (or `no_seat`) ends it here. */
  abandon(): void {
    if (this.state.status !== 'live') return;
    this.set({ status: 'leaving' });
    this.send({ t: 'dungeon', op: 'abandon' });
  }

  /** The 備戰室 closed: its refusal is not shown again on the next visit. */
  clearRefusal(): void {
    if (this.state.refusal) this.set({ refusal: null });
  }

  /** Off the result card (回地圖), or /run closed with no run: forget it here. */
  close(): void {
    this.clearProbe();
    this.log = [];
    this.set({ status: 'none', end: null, exit: null });
  }

  /**
   * /run opened with no run known (a reload, an address typed): ask the server (`resume`). The run comes back as a
   * welcome; none → `no_seat` → the map. Nothing in PROBE_MS (this connection already holds it, or nobody answers): the map.
   */
  probe(): void {
    if (this.state.status !== 'none') return;
    this.set({ status: 'probing', exit: null });
    if (this.up()) this.send({ t: 'resume' });
    this.clearProbe();
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (this.state.status === 'probing') this.set({ status: 'none', exit: 'map' });
    }, PROBE_MS);
  }

  private clearProbe(): void {
    if (this.probeTimer === null) return;
    clearTimeout(this.probeTimer);
    this.probeTimer = null;
  }

  /** The socket's state (main.tsx follows client.session): back after a drop while in a run (or probing) → `resume`. */
  setConnected(up: boolean): void {
    const back = up && !this.wasUp;
    const dropped = !up && this.wasUp;
    this.wasUp = up;
    const s = this.state.status;
    // an `enter` sent on the socket that dropped may never be answered: START can be pressed again
    if (dropped && s === 'entering') return this.set({ status: 'none' });
    if (back && (s === 'live' || s === 'leaving' || s === 'probing')) this.send({ t: 'resume' });
  }
}

/** The one gate of this tab (main.tsx wires it; app.tsx and the pages read it). */
export const runGate = new RunGate();
