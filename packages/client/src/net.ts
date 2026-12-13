import { decode, encode, type C2S, type S2C } from '@typewizard/shared';
import { LagWatch } from './lagWatch.js';

/** docs/SPEC-connection-warning.md §1: how often the pings in flight are looked at. */
const LAG_CHECK_MS = 500;

export type MessageHandler = (msg: S2C) => void;

/** docs/SPEC-server-guard.md: the server's answer when /ws is at its global / per-IP connection cap. */
export type FullCode = 'server_full' | 'network_full';

/** docs/SPEC-server-guard.md §1.3: after a "full" refusal the next try waits 30 s ± 5 s (not the usual back-off). */
const FULL_RETRY_MS = 30_000;
const FULL_JITTER_MS = 5_000;

/**
 * Thin WebSocket wrapper with auto-reconnect and a server-clock estimate so
 * timers / stun bars render against server time.
 */
export class Net {
  private ws: WebSocket | null = null;
  private handlers: MessageHandler[] = [];
  private reconnectDelay = 500;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pingSeq = 0;
  private pingSentAt = new Map<number, number>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private openWaiters: (() => void)[] = [];
  /** serverTime ≈ Date.now() + offset */
  offset = 0;
  rttMs = 0;
  /** Last raw round trip, reported with the next ping (match log, v2.10). */
  private lastRtt: number | undefined;
  connected = false;
  onStatus: ((connected: boolean) => void) | null = null;
  /** docs/SPEC-connection-warning.md: connected, but the pings come back late or not at all (the match shows 連線不穩). */
  slow = false;
  onSlow: ((slow: boolean) => void) | null = null;
  private readonly lag = new LagWatch();
  private lagTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * docs/SPEC-server-guard.md §1.3: the server refused my connection as full (null: not refused, or admitted since).
   * While set, an opened socket counts as connected only once it answers a ping (a refused one is closed first).
   */
  full: FullCode | null = null;
  onFull: ((code: FullCode | null) => void) | null = null;

  constructor(private readonly url: string) {}

  connect(): void {
    // A socket still open or opening is replaced, never left behind: a guest session made before main's connect() runs
    // reopen() first, and the orphan kept its room seat (a ghost member, docs/SPEC-room-spectate.md screenshots).
    const prev = this.ws;
    if (prev && prev.readyState <= WebSocket.OPEN) prev.close();
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      if (this.full === null) this.admitted();
      this.startPing();
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      const msg = decode<S2C>(String(ev.data));
      if (!msg) return;
      if (msg.t === 'pong') {
        // docs/SPEC-server-guard.md §1.3: an answered ping = the server let me in.
        if (this.full !== null) {
          this.full = null;
          this.onFull?.(null);
          this.admitted();
        }
        return this.onPong(msg.n, msg.st);
      }
      if (msg.t === 'error' && (msg.code === 'server_full' || msg.code === 'network_full')) {
        this.full = msg.code;
        this.onFull?.(msg.code);
        return; // the server closes this socket next (1013)
      }
      for (const h of this.handlers) h(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return; // replaced by reopen()
      this.connected = false;
      this.onStatus?.(false);
      this.stopPing();
      // docs/SPEC-server-guard.md §1.3: refused as full → every try waits ~30 s, so blocked tabs do not hammer a full server.
      const delay = this.full !== null ? FULL_RETRY_MS - FULL_JITTER_MS + Math.random() * 2 * FULL_JITTER_MS : this.reconnectDelay;
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
      if (this.full === null) this.reconnectDelay = Math.min(this.reconnectDelay * 2, 8000);
    };
    ws.onerror = () => ws.close();
  }

  /** The socket is open and the server kept it: connected (the reconnect back-off starts over). */
  private admitted(): void {
    this.connected = true;
    this.reconnectDelay = 500;
    this.onStatus?.(true);
    for (const w of this.openWaiters.splice(0)) w();
  }

  /**
   * v2.15: drop the socket and connect again, so the server sees the session
   * cookie set since (a new guest, a login). Resolves true once open (false
   * after 4 s; the usual reconnect keeps trying).
   */
  reopen(): Promise<boolean> {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const old = this.ws;
    this.ws = null;
    this.stopPing();
    this.connected = false;
    old?.close();
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 4000);
      this.openWaiters.push(() => {
        clearTimeout(t);
        resolve(true);
      });
      this.connect();
    });
  }

  /** Resolves once the socket is open (at once if it already is). */
  whenOpen(): Promise<void> {
    if (this.connected) return Promise.resolve();
    return new Promise((resolve) => this.openWaiters.push(resolve));
  }

  on(handler: MessageHandler): void {
    this.handlers.push(handler);
  }

  send(msg: C2S): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(encode(msg));
  }

  /** v2.34.5 /tutorial: the server time the clock stands at while paused (null: running), and the time spent paused. */
  private frozen: number | null = null;
  private pausedTotal = 0;

  /** Server time; it stands still while paused (v2.34.5 /tutorial). */
  serverNow(): number {
    return this.frozen ?? Date.now() + this.offset - this.pausedTotal;
  }

  /**
   * v2.34.5 /tutorial: freeze the game clock (serverNow stops — the ping's offset updates do not move it; resume
   * continues from the same instant). `at`: stop at that server time if it has already passed (a late timer must not
   * let a scheduled moment slip by).
   */
  pause(at?: number): void {
    if (this.frozen !== null) return;
    const now = this.serverNow();
    this.frozen = at === undefined ? now : Math.min(now, at);
  }

  resume(): void {
    if (this.frozen === null) return;
    this.pausedTotal = Date.now() + this.offset - this.frozen;
    this.frozen = null;
  }

  /** docs/SPEC-demo-sandbox.md §1.4: the /demo sandbox's clock as the server sent it (its `pausedTotal` and `frozenAt`). */
  setClock(pausedTotal: number, frozenAt: number | null): void {
    this.pausedTotal = pausedTotal;
    this.frozen = frozenAt;
  }

  /** v2.34.5: leaving the tutorial — running again and back on the server's own time (the fake match is gone). */
  resetClock(): void {
    this.frozen = null;
    this.pausedTotal = 0;
  }

  private startPing(): void {
    this.stopPing();
    const ping = () => {
      const n = ++this.pingSeq;
      this.pingSentAt.set(n, performance.now());
      this.send(this.lastRtt === undefined ? { t: 'ping', n } : { t: 'ping', n, rtt: Math.round(this.lastRtt) });
    };
    ping();
    this.pingTimer = setInterval(ping, 2000);
    this.lagTimer = setInterval(() => this.checkLag(), LAG_CHECK_MS);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.lagTimer) clearInterval(this.lagTimer);
    this.lagTimer = null;
    // docs/SPEC-connection-warning.md §1: a closed socket is not "unstable" (Reconnecting… says it); its pings are gone
    this.pingSentAt.clear();
    this.lastRtt = undefined;
    this.lag.reset();
    this.setSlow(false);
  }

  /** docs/SPEC-connection-warning.md §1: the oldest ping still unanswered and the last round trip → the warning. */
  private checkLag(): void {
    let oldest: number | null = null;
    for (const at of this.pingSentAt.values()) if (oldest === null || at < oldest) oldest = at;
    this.setSlow(this.connected && this.lag.check(oldest, this.lastRtt, performance.now()));
  }

  private setSlow(slow: boolean): void {
    if (slow === this.slow) return;
    this.slow = slow;
    this.onSlow?.(slow);
  }

  private onPong(n: number, serverTime: number): void {
    const sent = this.pingSentAt.get(n);
    // pings before this one with no pong (dropped by the rate limit) would read as unanswered forever
    for (const k of this.pingSentAt.keys()) if (k <= n) this.pingSentAt.delete(k);
    if (sent === undefined) return;
    const rtt = performance.now() - sent;
    this.lastRtt = rtt;
    this.rttMs = this.rttMs ? this.rttMs * 0.7 + rtt * 0.3 : rtt;
    const estimate = serverTime + rtt / 2 - Date.now();
    this.offset = this.offset ? this.offset * 0.8 + estimate * 0.2 : estimate;
  }
}
