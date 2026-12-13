/**
 * In-memory token buckets keyed by ip_hash (spec v2.15 §4): /api/auth/* 20 per
 * minute, /api/handle/available 30, every other /api/* 120. Over → 429.
 * v2.30: a POST to /api/mail* or /api/gm/* is class `mail`, 6 per minute.
 * SPEC-word-lists §1.2: importing a share code is class `wordlist`, 10 per minute (guessing codes).
 * SPEC-client-errors §1.2: POST /api/client-error is class `clienterr`, 10 per minute.
 * docs/SPEC-ref-tracking.md §1.3: POST /api/visit is class `visit`, 60 per minute (a classroom behind one IP);
 * docs/SPEC-visit-funnel.md §1.2: 120 (a tab now sends land + ready + enter within seconds).
 * SPEC-ws-hardening §3: `ws` is the WebSocket messages of one connection — its own instance
 * (ws.ts, a 1.5 s window: 60 per 1.5 s = 40/s sustained, bursts of 60); the HTTP limiter never uses it.
 */
export type LimitClass = 'auth' | 'handle' | 'api' | 'mail' | 'wordlist' | 'clienterr' | 'visit' | 'ws';

export const DEFAULT_LIMITS: Record<LimitClass, number> = { auth: 20, handle: 30, api: 120, mail: 6, wordlist: 10, clienterr: 10, visit: 120, ws: 60 };
/** SPEC-ws-hardening §3: the window of the ws.ts instance (DEFAULT_LIMITS.ws tokens per this many ms). */
export const WS_WINDOW_MS = 1500;

interface Bucket {
  tokens: number;
  at: number;
}

export function limitClass(path: string, method = 'GET'): LimitClass {
  if (path.startsWith('/api/auth/')) return 'auth';
  if (method === 'POST' && /^\/api\/(mail|gm)(\/|$)/.test(path)) return 'mail';
  if (path === '/api/handle/available') return 'handle';
  if (method === 'POST' && path === '/api/me/wordlists/import') return 'wordlist';
  if (method === 'POST' && path === '/api/client-error') return 'clienterr';
  if (method === 'POST' && path === '/api/visit') return 'visit';
  return 'api';
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private calls = 0;

  constructor(
    private readonly perMinute: Record<LimitClass, number> = DEFAULT_LIMITS,
    private readonly windowMs = 60_000,
  ) {}

  /** Takes one token; false = over the limit. */
  take(cls: LimitClass, key: string, now = Date.now()): boolean {
    if (++this.calls % 1000 === 0) this.sweep(now);
    const cap = this.perMinute[cls];
    const k = `${cls}|${key}`;
    let b = this.buckets.get(k);
    if (!b) {
      b = { tokens: cap, at: now };
      this.buckets.set(k, b);
    } else {
      b.tokens = Math.min(cap, b.tokens + ((now - b.at) * cap) / this.windowMs);
      b.at = now;
    }
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** Drops buckets that have refilled completely (keeps the map small). */
  private sweep(now: number): void {
    for (const [k, b] of this.buckets) if (now - b.at >= this.windowMs) this.buckets.delete(k);
  }
}
