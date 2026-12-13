/**
 * docs/SPEC-asset-tiers.md §1.8: the one scheduler for the game's files, by the tiers of assets/tiers.ts.
 *
 * - `get(path, run, opts)`: load one file (a path relative to dist/, no query; or a logical key such as `js:GameScene`
 *   with `opts.tier`) with the caller's own loader (`run`: a Pixi texture, an `<img>`, a dynamic import…), once per
 *   loader kind — every later call of the same kind gets the same promise. A file loaded by two kinds (a lobby picture
 *   preloaded as an image, later a Pixi texture) is fetched by the second only once the first is in (from the HTTP
 *   cache, the URLs being the same). A tier 2, 3 or 6 file waits until the tier before it is complete (higher tiers never
 *   compete with lower ones); tier 4 and 5 files (and files of no tier) start at once, the player is waiting for them.
 *   A failure is retried once; a second failure is reported (`onFailed`), counts as done for the progress, and rejects
 *   (the caller draws without the picture). A tier 2 attempt that has not answered in `TIER2_TIMEOUT_MS` counts as
 *   failed (§1.3), so the start prompt is never withheld for ever.
 * - `expect(tier, paths)`: these belong to that tier for this page (the player's own outfit and staff: tier 2), whatever
 *   the table says; the tier waits for them and its progress counts them. A load of one of them that is already waiting
 *   for that tier (asked for before the `expect`: the lobby's figure, docs/SPEC-load-deadlock.md) starts now —
 *   the tier would otherwise wait for a file that waits for the tier.
 * - `hold(tier, promise)`: the tier is not complete before `promise` settles (the player's loadout is not known yet).
 * - `need(paths)`: start these now, whatever their tier (queue jumping, §1.8); files nobody `get`s yet are preloaded as
 *   images.
 * - `preloadRest(tier)`: preload, as images, the files of that tier that no code has asked for (the lobby's DOM pictures).
 * - `tier(n)`: resolves once tier n and every tier before it are complete. Tier 1 (the main program) is in when this
 *   module runs; tiers 2 and 3 are complete when every file listed for them is done and every hold settled; tier 4 and
 *   up have no list (on demand) and resolve with tier 3.
 * - `progress(n)`: `{ done, total }` over the files listed for tier n; `done` only grows (`total` may grow with `expect`).
 */
import { reportError } from '../errorReport.js';
import { Store } from '../ui/store.js';
import { tierOf as tierOfTable, type Tier } from './tiers.js';

export interface Progress {
  done: number;
  total: number;
}

export interface LoaderOptions {
  /** The files listed for tiers 2 and 3 (paths relative to dist/). */
  expected: Partial<Record<Tier, readonly string[]>>;
  /** Preload one file with no loader of its own (an image). Rejects on failure. */
  preload: (path: string, attempt: number) => Promise<unknown>;
  /** A file failed twice. */
  onFailed: (path: string, err: unknown) => void;
  tierOf?: (path: string) => Tier | null | undefined;
  /** §1.3: how long a tier 2 attempt may stay unanswered (ms). */
  tier2TimeoutMs?: number;
}

export interface GetOptions {
  /** Which loader (`image`, `texture`, `rig`…): the same file loaded by two kinds is two jobs (see the header). */
  kind?: string;
  /** The tier of a key that is not a file in the table (a code chunk). */
  tier?: Tier;
}

interface Job {
  path: string;
  promise: Promise<unknown>;
  /** Let it start now, whatever its tier (`need`). */
  force: () => void;
}

/** §1.3: a tier 2 attempt with no answer after this long counts as failed (and is tried once more). */
export const TIER2_TIMEOUT_MS = 30_000;

/** The tiers whose files wait for the tier before them. */
const GATED: ReadonlySet<Tier> = new Set<Tier>([2, 3, 6]);
/** The tiers with a list of files (the rest are on demand). */
const LISTED = [2, 3] as const;
const GENERIC = 'image';

export class AssetLoader {
  private readonly jobs = new Map<string, Job>();
  private readonly byPath = new Map<string, Job[]>();
  private readonly expected = new Map<Tier, Set<string>>();
  private readonly done = new Map<Tier, Set<string>>();
  private readonly holds = new Map<Tier, number>();
  private readonly stores = new Map<Tier, Store<Progress>>();
  private readonly gates = new Map<Tier, { promise: Promise<void>; resolve: () => void; open: boolean }>();
  private readonly tierOfPath: (path: string) => Tier | null | undefined;
  private readonly finished = new Set<string>();

  constructor(private readonly opts: LoaderOptions) {
    this.tierOfPath = opts.tierOf ?? ((p) => tierOfTable(p));
    for (const t of LISTED) {
      const files = new Set(opts.expected[t] ?? []);
      this.expected.set(t, files);
      this.done.set(t, new Set());
      this.holds.set(t, 0);
      this.stores.set(t, new Store<Progress>({ done: 0, total: files.size }));
    }
    for (const t of [1, 2, 3] as const) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => (resolve = r));
      this.gates.set(t, { promise, resolve, open: false });
    }
    this.open(1);
  }

  /** Resolves once tier `n` (and every tier before it) is complete. */
  tier(n: Tier): Promise<void> {
    return this.gates.get(Math.min(n, 3) as 1 | 2 | 3)!.promise;
  }

  /** Whether `tier(n)` has resolved (synchronously). */
  isComplete(n: Tier): boolean {
    return this.gates.get(Math.min(n, 3) as 1 | 2 | 3)!.open;
  }

  /** `{ done, total }` over the files listed for tier `n` (2 or 3; other tiers: always 0 of 0). */
  progress(n: Tier): Store<Progress> {
    let s = this.stores.get(n);
    if (!s) this.stores.set(n, (s = new Store<Progress>({ done: 0, total: 0 })));
    return s;
  }

  /** These belong to tier `tier` (2 or 3) on this page: it waits for them, its progress counts them. Ignored once complete. */
  expect(tier: 2 | 3, paths: Iterable<string>): void {
    if (this.isComplete(tier)) return;
    const set = this.expected.get(tier)!;
    const done = this.done.get(tier)!;
    for (const p of paths) {
      if (set.has(p)) continue;
      set.add(p);
      if (this.finished.has(p)) done.add(p);
      // asked for before it was this tier's: it may be waiting for this very tier (the header)
      else for (const j of this.byPath.get(p) ?? []) j.force();
    }
    this.stores.get(tier)!.set({ done: done.size, total: set.size });
  }

  /** Tier `tier` is not complete before `p` settles. */
  hold(tier: 2 | 3, p: Promise<unknown>): void {
    if (this.isComplete(tier)) return;
    this.holds.set(tier, this.holds.get(tier)! + 1);
    const release = () => {
      this.holds.set(tier, this.holds.get(tier)! - 1);
      this.check();
    };
    p.then(release, release);
  }

  /** The tier a path loads in: the lowest of the table's and any `expect`. */
  private effectiveTier(path: string, given?: Tier): Tier | null | undefined {
    let t = given ?? this.tierOfPath(path);
    for (const l of LISTED) if (this.expected.get(l)!.has(path) && (t == null || l < t)) t = l;
    return t;
  }

  /** Load `path` once with `run` (see the header). */
  get<T>(path: string, run: (attempt: number) => Promise<T>, opts: GetOptions = {}): Promise<T> {
    const key = `${opts.kind ?? GENERIC}:${path}`;
    const old = this.jobs.get(key);
    if (old) return old.promise as Promise<T>;
    const tier = this.effectiveTier(path, opts.tier);
    let force!: () => void;
    const forced = new Promise<void>((r) => (force = r));
    const gate = tier != null && GATED.has(tier) ? Promise.race([this.tier((tier - 1) as Tier), forced]) : Promise.resolve();
    // another kind already fetching it: after that one (then it comes from the HTTP cache)
    const before = (this.byPath.get(path) ?? []).map((j) => j.promise.catch(() => {}));
    const timeout = tier === 2 ? (this.opts.tier2TimeoutMs ?? TIER2_TIMEOUT_MS) : 0;
    const attempt = (n: number): Promise<T> => (timeout ? withTimeout(run(n), timeout, path) : run(n));
    const promise = Promise.all([gate, ...before])
      .then(() => attempt(0))
      .catch(() => attempt(1))
      .then(
        (v) => {
          this.finish(path);
          return v;
        },
        (err: unknown) => {
          this.opts.onFailed(path, err);
          this.finish(path);
          throw err;
        },
      );
    // the caller may not wait (a preload); a failure is already reported
    promise.catch(() => {});
    const job = { path, promise, force };
    this.jobs.set(key, job);
    this.byPath.set(path, [...(this.byPath.get(path) ?? []), job]);
    return promise;
  }

  /** Start these files now, whatever their tier; resolves when all are in (or failed twice). Never rejects. */
  need(paths: Iterable<string>): Promise<void> {
    const all: Promise<unknown>[] = [];
    for (const p of paths) {
      const jobs = this.byPath.get(p);
      if (jobs?.length) {
        for (const j of jobs) {
          j.force();
          all.push(j.promise.catch(() => {}));
        }
        continue;
      }
      const promise = this.get(p, (a) => this.opts.preload(p, a));
      this.jobs.get(`${GENERIC}:${p}`)!.force();
      all.push(promise.catch(() => {}));
    }
    return Promise.all(all).then(() => undefined);
  }

  /** Preload the files listed for `tier` that nothing has asked for yet (they still wait for the tier before). */
  preloadRest(tier: Tier): void {
    for (const p of this.expected.get(tier) ?? []) {
      if (!this.byPath.get(p)?.length && !p.startsWith('js:')) void this.get(p, (a) => this.opts.preload(p, a)).catch(() => {});
    }
  }

  private finish(path: string): void {
    this.finished.add(path);
    for (const t of LISTED) {
      if (!this.expected.get(t)!.has(path)) continue;
      const done = this.done.get(t)!;
      if (done.has(path)) continue;
      done.add(path);
      this.stores.get(t)!.set({ done: done.size, total: this.expected.get(t)!.size });
    }
    this.check();
  }

  private open(t: 1 | 2 | 3): void {
    const g = this.gates.get(t)!;
    if (g.open) return;
    g.open = true;
    g.resolve();
    this.check();
  }

  /** Open every listed tier whose files are all done, whose holds settled and whose previous tier is open. */
  private check(): void {
    for (const t of LISTED) {
      const g = this.gates.get(t)!;
      if (g.open || !this.gates.get((t - 1) as 1 | 2)!.open) continue;
      if (this.holds.get(t)! === 0 && this.done.get(t)!.size >= this.expected.get(t)!.size) this.open(t);
    }
  }
}

/** `p`, or a rejection after `ms` without an answer (the attempt itself is not cancelled). */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(`no answer in ${ms} ms: ${what}`)), ms);
    p.then(
      (v) => {
        clearTimeout(id);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(id);
        reject(e);
      },
    );
  });
}

/** The public URL of a dist-relative path (`?v=`: spec v2.22.4 §1.2, the files keep their names across versions). */
export function assetUrl(path: string, attempt = 0): string {
  const env = (import.meta as { env?: { BASE_URL?: string } }).env;
  const base = env?.BASE_URL || '/';
  const v = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
  // a retry gets its own URL: a failed load may be remembered under the first one (Pixi's Assets cache)
  return `${base.endsWith('/') ? base : base + '/'}${path}?v=${v}${attempt ? `&retry=${attempt}` : ''}`;
}

/**
 * §1.8: tier 6 (music, sounds) is not preloaded when the browser asks to save data or the connection is 2G; without the
 * API (Safari, Firefox) it is.
 */
export function mayPreloadIdle(nav: { connection?: { saveData?: boolean; effectiveType?: string } } = typeof navigator === 'undefined' ? {} : (navigator as never)): boolean {
  const c = nav.connection;
  if (!c) return true;
  return !c.saveData && c.effectiveType !== '2g' && c.effectiveType !== 'slow-2g';
}

function preloadImage(path: string, attempt: number): Promise<void> {
  const img = new Image();
  img.src = assetUrl(path, attempt);
  return img.decode();
}

/** The page's loader. The tier 2 and 3 lists come from the build (vite.config.ts `__ASSET_TIERS__`, from tiers.ts). */
export const loader = new AssetLoader({
  expected: typeof __ASSET_TIERS__ === 'undefined' ? {} : __ASSET_TIERS__,
  preload: preloadImage,
  onFailed: (path, err) => {
    console.error(`asset ${path} failed to load`, err);
    reportError(new Error(`asset failed: ${path}`)); // SPEC-client-errors: one `[client]` line in the server log
  },
});
