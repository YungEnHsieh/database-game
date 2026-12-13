/**
 * docs/SPEC-ref-tracking.md §1.1–§1.2: where this visitor came from. At start-up `land` reads `?ref=` (else `utm_source`),
 * takes `ref` / `utm_*` out of the address bar and sends `{ e: 'land', … }` to POST /api/visit; the first press of start
 * sends `start`. Each at most once per tab (sessionStorage `tw.visit`), fire-and-forget like errorReport.ts: no retry, no
 * console, nothing waits on it. Nothing is sent under automation (navigator.webdriver) or on /demo. No user id, no name,
 * no full referrer — the referrer's host name only.
 * docs/SPEC-visit-funnel.md §1.1: two more points in between — `ready` (account + Pixi stage up, before the socket) and
 * `enter` (the splash's first gesture) — and every event carries `ms` (ms since the page load began); `ready` also `b`
 * (1 = the tab was hidden at some point since `land`: a throttled background load, not a load time).
 */
import { REF_CODE, REF_HOST, VISIT_MS_MAX, type VisitKind, type VisitPayload } from '@typewizard/shared';
import { maskPath } from './errorReport.js';
import { clientId, clientIdIsNew, TOUCH } from './device.js';
import { platformHeaders } from './platform.js';

const MARK = 'tw.visit';
const HOST_MAX = 60;

/** §1.1: the ref code of a query string — `ref`, or `utm_source` when there is no `ref`; lowercased, then REF_CODE or nothing. */
export function readRef(search: string): string | undefined {
  const q = new URLSearchParams(search);
  const raw = q.get('ref') ?? q.get('utm_source');
  const r = raw?.toLowerCase();
  return r && REF_CODE.test(r) ? r : undefined;
}

/** §1.1: path + query + hash without `ref` and `utm_*` (other parameters and the hash kept); null = nothing to remove. */
export function stripTracking(href: string): string | null {
  const u = new URL(href);
  const drop = [...u.searchParams.keys()].filter((k) => k === 'ref' || k.startsWith('utm_'));
  if (drop.length === 0) return null;
  for (const k of drop) u.searchParams.delete(k);
  return u.pathname + u.search + u.hash;
}

/** §1.2 `h`: the referrer's host (lowercase, no leading `www.`, ≤ 60 characters); nothing when empty, unparsable or our own origin. */
export function referrerHost(referrer: string, ownOrigin: string): string | undefined {
  if (!referrer) return undefined;
  try {
    const u = new URL(referrer);
    if (u.origin === ownOrigin) return undefined;
    const h = u.hostname.toLowerCase().replace(/^www\./, '').slice(0, HOST_MAX);
    return REF_HOST.test(h) ? h : undefined;
  } catch {
    return undefined;
  }
}

/** What the tracker reads from the page (a fake under node:test). */
export interface VisitEnv {
  href: () => string;
  referrer: string;
  webdriver: boolean;
  touch: boolean;
  version: string;
  /** sessionStorage `tw.visit` (may throw: then once per page load). */
  storage: { get(): string | null; set(v: string): void };
  clientId: () => { id: string | undefined; isNew: boolean };
  replaceUrl: (pathSearchHash: string) => void;
  send: (p: VisitPayload) => void;
  /** docs/SPEC-visit-funnel.md §1.1: ms since the page load began (performance.now()). */
  now: () => number;
  /** docs/SPEC-visit-funnel.md §1.1: document.visibilityState === 'hidden'. */
  hidden: () => boolean;
  /** docs/SPEC-visit-funnel.md §1.1: calls `fn` on each visibilitychange (from `land` on). */
  onVisibility: (fn: () => void) => void;
}

/** docs/SPEC-visit-funnel.md §1.1: Math.round(ms) when that is an integer in [0, VISIT_MS_MAX], else nothing. */
export function visitMs(ms: number): number | undefined {
  const r = Math.round(ms);
  return Number.isInteger(r) && r >= 0 && r <= VISIT_MS_MAX ? r : undefined;
}

/**
 * The per-tab visit reporter: `land()` once at start-up, `ready()` when playable, `enter()` on the splash's first gesture,
 * `start()` on each play press (each kind sends once).
 */
export class VisitTracker {
  private readonly sent = new Set<VisitKind>();
  /** docs/SPEC-visit-funnel.md §1.1 `b`: the tab was hidden at `land` or since. */
  private wasHidden = false;

  constructor(private readonly env: VisitEnv) {}

  /** §1.1–§1.2: reads the ref code, cleans the address bar, sends `land` (first load of this tab only). */
  land(): void {
    try {
      const href = this.env.href();
      const u = new URL(href);
      const ref = readRef(u.search);
      const clean = stripTracking(href);
      if (clean !== null) this.env.replaceUrl(clean);
      this.watchVisibility();
      this.emit('land', u.pathname, { r: ref, h: referrerHost(this.env.referrer, u.origin) });
    } catch {
      /* never throws */
    }
  }

  /** docs/SPEC-visit-funnel.md §1.1: account and Pixi stage ready, right before the socket connects (not for ?auto=1). */
  ready(): void {
    try {
      this.emit('ready', new URL(this.env.href()).pathname, { b: this.wasHidden || this.env.hidden() ? 1 : 0 });
    } catch {
      /* never throws */
    }
  }

  /** docs/SPEC-visit-funnel.md §1.1: the splash's first gesture (before its fade). */
  enter(): void {
    try {
      this.emit('enter', new URL(this.env.href()).pathname, {});
    } catch {
      /* never throws */
    }
  }

  /** §1.2: start pressed (account.beforePlay(), or the lobby's START before it sends a first-timer to /tutorial). */
  start(): void {
    try {
      this.emit('start', new URL(this.env.href()).pathname, {});
    } catch {
      /* never throws */
    }
  }

  /** `b` starts at `land`: hidden already, or a visibilitychange to hidden later. */
  private watchVisibility(): void {
    try {
      if (this.env.hidden()) this.wasHidden = true;
      this.env.onVisibility(() => {
        try {
          if (this.env.hidden()) this.wasHidden = true;
        } catch {
          /* never throws */
        }
      });
    } catch {
      /* no visibility API: b stays 0 */
    }
  }

  private emit(e: VisitKind, path: string, extra: { r?: string; h?: string; b?: 0 | 1 }): void {
    if (this.env.webdriver || path.startsWith('/demo')) return;
    if (this.sent.has(e) || this.marked().includes(e)) return;
    this.sent.add(e);
    try {
      this.env.storage.set([...new Set([...this.marked(), ...this.sent])].join(','));
    } catch {
      /* no sessionStorage: once per page load */
    }
    const { id, isNew } = this.env.clientId();
    const p: VisitPayload = { e, n: isNew && id ? 1 : 0, p: maskPath(path), t: this.env.touch ? 1 : 0, v: this.env.version };
    if (id) p.c = id;
    if (extra.r) p.r = extra.r;
    if (extra.h) p.h = extra.h;
    let ms: number | undefined;
    try {
      ms = visitMs(this.env.now());
    } catch {
      /* no clock: no ms */
    }
    if (ms !== undefined) p.ms = ms;
    if (extra.b !== undefined) p.b = extra.b;
    this.env.send(p);
  }

  /** The kinds this tab already sent (sessionStorage), e.g. `land,start`. */
  private marked(): string[] {
    try {
      return (this.env.storage.get() ?? '').split(',');
    } catch {
      return [];
    }
  }
}

function post(p: VisitPayload): void {
  void fetch('/api/visit', {
    method: 'POST',
    keepalive: true,
    headers: { ...platformHeaders(), 'content-type': 'application/json' }, // docs/SPEC-embed-crazygames.md §1.3
    body: JSON.stringify(p),
  }).catch(() => {});
}

/** The page's tracker (null outside a browser, e.g. under node:test). */
export const visitTracker: VisitTracker | null =
  typeof window === 'undefined'
    ? null
    : new VisitTracker({
        href: () => location.href,
        referrer: document.referrer,
        webdriver: navigator.webdriver === true,
        touch: matchMedia(TOUCH).matches,
        version: __APP_VERSION__,
        storage: { get: () => sessionStorage.getItem(MARK), set: (v) => sessionStorage.setItem(MARK, v) },
        clientId: () => {
          const id = clientId();
          return { id, isNew: clientIdIsNew() };
        },
        replaceUrl: (url) => history.replaceState(history.state, '', url),
        send: post,
        now: () => performance.now(),
        hidden: () => document.visibilityState === 'hidden',
        onVisibility: (fn) => document.addEventListener('visibilitychange', fn),
      });

/** main.tsx start-up. */
export function visitLand(): void {
  visitTracker?.land();
}

/** docs/SPEC-visit-funnel.md §1.1: main.tsx, right before client.connect() (not for ?auto=1). */
export function visitReady(): void {
  visitTracker?.ready();
}

/** docs/SPEC-visit-funnel.md §1.1: the splash's first gesture (passed to Splash by main.tsx). */
export function visitEnter(): void {
  visitTracker?.enter();
}

/** A play press (Account.beforePlay, LobbyPage START). */
export function visitStart(): void {
  visitTracker?.start();
}
