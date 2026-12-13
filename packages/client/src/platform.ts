/**
 * docs/SPEC-embed-crazygames.md §1.1 and §1.4: where this tab runs — the official site (`web`) or embedded on CrazyGames.
 * Everything that differs between the two reads the fields of `platform` below; nothing else asks "is it CrazyGames".
 * main.tsx calls initPlatform() once, before visitLand(); until then (and outside a browser) the platform is `web`.
 */

export interface Platform {
  id: 'web' | 'crazygames';
  /** Google / Discord sign-in, linking another sign-in method, logging out. */
  externalLogin: boolean;
  /** Links to the playable web version: how-to-play, FAQ, the room's copy link. */
  siteLinks: boolean;
  /** The art and audio credits are links that open in a new tab (false: shown inside the settings panel). */
  creditsLinks: boolean;
}

const WEB: Readonly<Platform> = Object.freeze({ id: 'web', externalLogin: true, siteLinks: true, creditsLinks: true });
const CRAZYGAMES: Readonly<Platform> = Object.freeze({ id: 'crazygames', externalLogin: false, siteLinks: false, creditsLinks: false });

/** §1.1: the query parameter, its only accepted value, and the sessionStorage key that keeps embed mode for the tab. */
const PARAM = 'embed';
const EMBED_ID = 'crazygames';
const MARK = 'tw.embed';

/** What the detection reads (a fake under node:test). */
export interface PlatformEnv {
  /** `location.search` of the entry URL. */
  search: string;
  /** The page is inside a frame (`window.self !== window.top`, or reading `window.top` threw). */
  framed: boolean;
  /** sessionStorage `tw.embed` (either call may throw). */
  storage: { get(): string | null; set(v: string): void };
}

/** The detection's verdict: the platform, and the query string without `embed` when it must leave the address bar (else null). */
export interface PlatformDecision {
  platform: Readonly<Platform>;
  search: string | null;
}

/**
 * Pure (§1.1): embed mode needs both `?embed=crazygames` (or `tw.embed` from earlier in this tab) and a frame. Embedded:
 * remembered in `tw.embed` (best effort). `?embed=crazygames` without a frame: the official site, and `embed` is taken out
 * of the query (the other parameters stay). Any other `embed` value counts as none.
 */
export function decidePlatform(env: PlatformEnv): PlatformDecision {
  const q = new URLSearchParams(env.search);
  const asked = q.get(PARAM) === EMBED_ID;
  if (!env.framed) {
    if (!asked) return { platform: WEB, search: null };
    q.delete(PARAM);
    const rest = q.toString();
    return { platform: WEB, search: rest ? `?${rest}` : '' };
  }
  let marked = false;
  try {
    marked = env.storage.get() === EMBED_ID;
  } catch {
    /* no sessionStorage */
  }
  if (!asked && !marked) return { platform: WEB, search: null };
  try {
    env.storage.set(EMBED_ID);
  } catch {
    /* no sessionStorage: this page load only */
  }
  return { platform: CRAZYGAMES, search: null };
}

/** The tab's platform (`web` until initPlatform() runs). */
export let platform: Readonly<Platform> = WEB;

/** §1.3: headers every /api request of this tab carries (auth.ts call(), visit.ts, errorReport.ts). */
export function platformHeaders(): Record<string, string> {
  return platform.id === 'crazygames' ? { 'x-tw-embed': EMBED_ID } : {};
}

/** §1.1: `tw.embed` kept in memory when sessionStorage is unusable. */
let memoryMark: string | null = null;

function browserEnv(): PlatformEnv & { replaceSearch(search: string): void } {
  let framed: boolean;
  try {
    framed = window.self !== window.top;
  } catch {
    framed = true;
  }
  return {
    search: location.search,
    framed,
    storage: {
      get: () => {
        try {
          return sessionStorage.getItem(MARK);
        } catch {
          return memoryMark;
        }
      },
      set: (v) => {
        memoryMark = v;
        try {
          sessionStorage.setItem(MARK, v);
        } catch {
          /* kept in memory */
        }
      },
    },
    replaceSearch: (search) => history.replaceState(history.state, '', location.pathname + search + location.hash),
  };
}

/** main.tsx start-up (before visitLand): decide once, clean the address bar when told to. `env`: a fake under node:test. */
export function initPlatform(env: PlatformEnv & { replaceSearch(search: string): void } = browserEnv()): Readonly<Platform> {
  const d = decidePlatform(env);
  platform = d.platform;
  if (d.search !== null) env.replaceSearch(d.search);
  return platform;
}
