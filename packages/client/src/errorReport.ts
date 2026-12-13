/**
 * SPEC-client-errors §1.1: script errors, unhandled rejections and a failed start-up go to POST /api/client-error
 * as `{ m, s, v, p }` (message, stack, version, masked path) — no user id, no name. At most 5 per page load, each
 * message + first stack line once; noise (cross-origin "Script error.", extensions, ResizeObserver, fetch network
 * failures) is dropped. Nothing is prevented: the console still shows every error. Imported first by main.tsx.
 */
import { platformHeaders } from './platform.js';

export interface ErrorPayload {
  m: string;
  s: string;
  v: string;
  p: string;
}

const MAX_REPORTS = 5;
const EXTENSION = /(?:chrome|moz|safari|safari-web)-extension:\/\//;
const FETCH_FAILED = new Set(['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed']);

/** The path without ids (app.tsx routes): /room/CODE → /room/:code, /mail/ID → /mail/:id. No query, no hash. */
export function maskPath(path: string): string {
  return path.replace(/^\/room\/[^/]+/, '/room/:code').replace(/^\/mail\/[^/]+/, '/mail/:id');
}

/** Where the error came from: a window `error` event (its filename), an unhandled rejection, or the start-up catch. */
export interface ErrorSource {
  kind: 'error' | 'rejection' | 'boot';
  /** The `error` event's message when it carries no Error object (e.g. `Script error.`). */
  message?: string;
  filename?: string;
}

/** Message and stack of anything thrown; `null` = not reported (§1.1 filters). */
export function describe(err: unknown, src: ErrorSource): { m: string; s: string } | null {
  const e = err as { message?: unknown; stack?: unknown; name?: unknown } | null | undefined;
  const isObj = !!e && typeof e === 'object';
  const raw = isObj && typeof e.message === 'string' ? e.message : err == null ? (src.message ?? '') : String(err);
  const m = raw.slice(0, 300);
  const s = isObj && typeof e.stack === 'string' ? e.stack.split('\n').slice(0, 8).join('\n').slice(0, 1500) : '';
  if (!m || m === 'Script error.' || m.startsWith('ResizeObserver loop')) return null;
  if (EXTENSION.test(s) || EXTENSION.test(src.filename ?? '')) return null;
  if (src.kind === 'rejection' && isObj && e.name === 'TypeError' && FETCH_FAILED.has(raw)) return null;
  return { m, s };
}

/** The per-page-load reporter: filters, dedupes (message + first stack line) and caps at 5 sends. */
export class ErrorReporter {
  private readonly seen = new Set<string>();
  private sent = 0;

  constructor(
    private readonly send: (p: ErrorPayload) => void,
    private readonly version: string,
    private readonly path: () => string,
  ) {}

  report(err: unknown, src: ErrorSource = { kind: 'boot' }): void {
    try {
      if (this.sent >= MAX_REPORTS) return;
      const d = describe(err, src);
      if (!d) return;
      const key = `${d.m}\n${d.s.split('\n', 1)[0]}`;
      if (this.seen.has(key)) return;
      this.seen.add(key);
      this.sent++;
      this.send({ m: d.m, s: d.s, v: this.version, p: maskPath(this.path()) });
    } catch {
      /* reporting never throws */
    }
  }
}

function post(p: ErrorPayload): void {
  void fetch('/api/client-error', {
    method: 'POST',
    keepalive: true,
    headers: { ...platformHeaders(), 'content-type': 'application/json' }, // docs/SPEC-embed-crazygames.md §1.3
    body: JSON.stringify(p),
  }).catch(() => {});
}

/** The page's reporter (null outside a browser, e.g. under node:test). */
export const errorReporter: ErrorReporter | null =
  typeof window === 'undefined' ? null : new ErrorReporter(post, __APP_VERSION__, () => location.pathname);

if (errorReporter) {
  const r = errorReporter;
  window.addEventListener('error', (ev) => r.report(ev.error, { kind: 'error', message: ev.message, filename: ev.filename }));
  window.addEventListener('unhandledrejection', (ev) => r.report(ev.reason, { kind: 'rejection' }));
}

/** The start-up failure of main.tsx. */
export function reportError(err: unknown): void {
  errorReporter?.report(err, { kind: 'boot' });
}
