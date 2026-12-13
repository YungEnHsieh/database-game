/**
 * Account API client (spec v2.15 §5, §7). Same origin (Vite proxies /api in
 * dev); the session token is an HttpOnly cookie that JS never sees.
 */
import type {
  AccountSettings,
  DailyProgress,
  EquipSlot,
  GameMode,
  GmAction,
  GmBroadcast,
  GmMailPage,
  GmThreadView,
  GmUserHit,
  GrimoireBook,
  Inventory,
  Locale,
  MailCategory,
  MailClaim,
  MailI18n,
  MailList,
  MailStatus,
  MailThreadView,
  MeDungeon,
  PlayerMailCategory,
  ReportReason,
  MatchResult,
  Progression,
  WeaponId,
  WordListsBody,
} from '@typewizard/shared';
import { platformHeaders } from './platform.js';

export type ProviderId = 'google' | 'discord';

export interface Me {
  user: {
    id: number;
    kind: 'guest' | 'full';
    handle: string | null;
    avatarUrl: string | null;
    createdAt: string;
    handleChangedAt: string | null;
  };
  identities: { id: number; provider: ProviderId; displayName: string | null; email: string | null; linkedAt: string }[];
  sessions: { id: string; createdAt: string; lastUsedAt: string; userAgent: string | null; current: boolean }[];
  handleRequired: boolean;
  /** docs/SPEC-account-settings.md: lang / nextName (docs/SPEC-avatar-per-account.md: avatar) kept on the account (older servers: missing). */
  settings?: AccountSettings;
  /** v2.16 (older servers: missing). */
  progression?: Progression;
  /** v2.18: coins, owned items, equipped cosmetics, unlocked weapons (older servers: missing). */
  inventory?: Inventory | null;
  /** v2.30: unread GM replies (v2.30.1: and system mail), unclaimed coin / gem attachments (older servers: missing). */
  mail?: { unread: number; claimable?: number; /** v2.30.1, admins only: tickets waiting for a GM. */ gmNew?: number };
  /** v2.30: this account answers mail (/gm). */
  admin?: boolean;
  /** v2.34: the account has played at least one match (older servers: missing). */
  played?: boolean;
  /** docs/SPEC-newcomer-path.md §1.1: finished the tutorial or played a match (older servers: missing). */
  tutorialDone?: boolean;
  /** docs/SPEC-tutorial-split.md §1.4: the tutorial's first part is done (a row with step ≥ 3) or played (older servers: missing). */
  tutorialHalf?: boolean;
  /** docs/SPEC-newcomer-path.md §1.5: public duels left that are always against a fill bot, 0–NEWCOMER_MATCHES (4) (older servers: missing). */
  newcomerLeft?: number;
  /** docs/SPEC-daily-quests.md: today's quest progress (older servers: missing). */
  quests?: DailyProgress;
  /**
   * docs/SPEC-ranked-season.md §5, §6: the current season's number (null: none), whether this account took its starting trophies
   * and saw the season dialog, its weapons out of the `need`ed, and the starting trophies it would take now (older servers: missing).
   */
  ranked?: { season: number | null; placed: boolean; seen: boolean; weapons: number; need: number; seed: number };
  /**
   * docs/SPEC-pve-entrance.md §1.2: this account's dungeon progress — present whenever the server has its account
   * database (docs/SPEC-pve-launch.md §1: no switch; every account, newcomers too); absent (an older server): no 副本 card, /chapter goes back to the lobby.
   */
  dungeon?: MeDungeon;
}

/** v2.34 POST /api/tutorial: how a tutorial ended. */
export interface TutorialRun {
  /** 'card' is no longer sent (docs/SPEC-first-match-path.md §1.3: reduced motion plays the scene too). */
  mode: 'scene' | 'card';
  /** The last step passed (5 = finished; the card is always 0). */
  step: number;
  skipped: boolean;
  /** docs/SPEC-first-match-path.md §1.5: the tab was closed mid-way (absent: false). */
  closed?: boolean;
  /** docs/SPEC-newcomer-path.md §1.2: per step entered — time on it, submits, failed submits, whether the stuck hint showed. */
  steps?: { ms: number; submits: number; misses: number; hint: boolean }[];
  nextName: boolean;
  ms: number;
}

export interface RecordValue {
  value: number;
  at: string;
  vs: string | null;
}

/** GET /api/me/profile (spec v2.16 §3.5). */
export interface Profile {
  progression: Progression;
  totals: { matches: number; wins: number; losses: number; draws: number };
  records: {
    bestWpm: RecordValue | null;
    bestAccuracy: RecordValue | null;
    fastestWin: RecordValue | null;
    bestWinStreak: number;
    currentWinStreak: number;
  };
  weapons: { weapon: WeaponId; matches: number; wins: number; avgWpm: number | null }[];
  recent: {
    matchId: string;
    at: string;
    mode: GameMode;
    weapon: WeaponId;
    result: MatchResult;
    wpm: number | null;
    accuracy: number | null;
    durationMs: number;
    xpGain: number;
    opponents: { nick: string; weapon: WeaponId; level: number }[];
  }[];
}

export interface Providers {
  enabled: boolean;
  providers: ProviderId[];
  /** docs/SPEC-pve-open-entry-art.md §1: the server opens the dungeon (absent: it does not, or an older server). */
  dungeon?: boolean;
}

export const PROVIDER_NAME: Record<ProviderId, string> = { google: 'Google', discord: 'Discord' };

export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; error: string; body: Record<string, unknown> };

async function call<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      // docs/SPEC-embed-crazygames.md §1.3: platformHeaders() — `x-tw-embed` when embedded (the partitioned session cookie).
      headers: { ...platformHeaders(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* not JSON (old server: the SPA fallback) */
    }
    if (res.ok && (res.status === 204 || !text || text.trimStart().startsWith('{'))) return { ok: true, status: res.status, data: json as T };
    return { ok: false, status: res.status, error: typeof json.error === 'string' ? json.error : `http_${res.status}`, body: json };
  } catch {
    return { ok: false, status: 0, error: 'network', body: {} };
  }
}

export const api = {
  /** SPEC-stale-client-ime §1.1: the server's version (compared with the build's on every socket open). */
  health: () => call<{ ok?: boolean; version?: unknown }>('GET', '/api/health'),
  providers: () => call<Providers>('GET', '/api/auth/providers'),
  me: () => call<Me>('GET', '/api/me'),
  profile: () => call<Profile>('GET', '/api/me/profile'),
  /** docs/SPEC-pve-grimoire.md (appendix, 共用): the account's grimoire; 404 when /api/me has no `dungeon`. */
  grimoire: () => call<GrimoireBook>('GET', '/api/me/grimoire'),
  guest: () => call<Me>('POST', '/api/auth/guest'),
  logout: () => call<void>('POST', '/api/auth/logout'),
  logoutAll: () => call<void>('POST', '/api/auth/logout-all'),
  deleteMe: () => call<void>('DELETE', '/api/me'),
  /** docs/SPEC-account-settings.md §1.2: merge into the account's settings; 400 invalid. */
  settings: (s: AccountSettings) => call<{ settings: AccountSettings }>('POST', '/api/me/settings', s),
  /** docs/SPEC-ranked-season.md §5: the season dialog was shown. */
  seasonSeen: () => call<void>('POST', '/api/me/season-seen'),
  setHandle: (handle: string) => call<Me>('POST', '/api/me/handle', { handle }),
  available: (h: string) => call<{ ok: boolean; reason?: string }>('GET', `/api/handle/available?h=${encodeURIComponent(h)}`),
  unlink: (id: number) => call<void>('DELETE', `/api/me/identities/${id}`),
  /** v2.18 shop: 402 insufficient_coins, 409 already_owned, 404 unknown_item. */
  buy: (item: string) => call<{ inventory: Inventory }>('POST', '/api/shop/buy', { item }),
  /** v2.18: 400 invalid, 403 not_owned. */
  /** docs/SPEC-wizard-locker.md §1.2: `weapon` names the weapon a look comes off (putting one on, the server takes the look's own). */
  equip: (slot: EquipSlot, item: string | null, weapon?: WeaponId) => call<{ inventory: Inventory }>('POST', '/api/me/equip', { slot, item, weapon }),
  /** v2.30 mailbox: 400 text / category / title, 404, 409 closed, 429 daily_limit / rate_limited. docs/SPEC-mail-ops.md §1.3: `lang` picks the GM texts' language. */
  mail: (lang?: Locale) => call<MailList>('GET', `/api/mail${lang ? `?lang=${lang}` : ''}`),
  mailThread: (id: number, lang?: Locale) => call<MailThreadView>('GET', `/api/mail/${id}${lang ? `?lang=${lang}` : ''}`),
  /** docs/SPEC-gm-report-entry.md §2: `matchId` — a match the player sat in (「回報這場對局」); 404 not_found otherwise. */
  sendMail: (category: PlayerMailCategory, text: string, title?: string, matchId?: string) =>
    call<{ id: number }>('POST', '/api/mail', { category, title, text, matchId, version: __APP_VERSION__ }),
  replyMail: (id: number, text: string) => call<{ id: number }>('POST', `/api/mail/${id}/reply`, { text }),
  /** docs/SPEC-mail-ops.md §1.5: 403 account_required (guests), 404 not in that match / no such seat, 409 reported, 429 daily_limit. */
  reportMatch: (matchId: string, pid: string, reason: ReportReason, text?: string) =>
    call<{ id: number }>('POST', '/api/mail/report', { matchId, pid, reason, text, version: __APP_VERSION__ }),
  /** §1.7: every claimable attachment at once. */
  claimAllMail: () => call<MailClaim & { inventory: Inventory }>('POST', '/api/mail/claim-all'),
  /** §1.7: all or nothing — 404 not_found, 409 unclaimed / open. */
  deleteMail: (ids: number[]) => call<{ deleted: number }>('POST', '/api/mail/delete', { ids }),
  /** §1.9: `before` = the previous page's `next`. */
  gmMail: (status: MailStatus | 'all', o: { category?: MailCategory; q?: string; before?: string } = {}) => {
    const p = new URLSearchParams({ status });
    for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
    return call<GmMailPage>('GET', `/api/gm/mail?${p}`);
  },
  gmThread: (id: number) => call<GmThreadView>('GET', `/api/gm/mail/${id}`),
  /** §1.4: 400 coins / items. */
  gmReply: (id: number, text: string, coins = 0, items: string[] = []) => call<{ id: number }>('POST', `/api/gm/mail/${id}/reply`, { text, coins, items }),
  gmClose: (id: number) => call<{ ok: boolean }>('POST', `/api/gm/mail/${id}/close`),
  /** §1.1: one GM-started thread per account (1–20); 400 userIds / title / text / i18n / coins / items, 404 an unknown account. */
  gmDirect: (o: { userIds: number[]; title: string; text: string; i18n?: MailI18n; coins?: number; items?: string[] }) => call<{ ids: number[] }>('POST', '/api/gm/mail', o),
  /** §1.9: accounts by handle prefix, guest name or id (at most 20). */
  gmUsers: (q: string) => call<{ users: GmUserHit[] }>('GET', `/api/gm/users?q=${encodeURIComponent(q)}`),
  /** SPEC-name-moderation §1.4: days 1–365 bans, 0 lifts; 400 guest / days, 403 gm_target, 404. */
  gmBan: (userId: number, days: number) => call<{ bannedUntil: string | null }>('POST', `/api/gm/users/${userId}/ban`, { days }),
  /** §1.4: the account's handle goes (it picks a new one); 400 guest, 403 gm_target, 404. */
  gmRename: (userId: number) => call<{ ok: boolean }>('POST', `/api/gm/users/${userId}/rename`),
  gmBroadcasts: () => call<{ broadcasts: GmBroadcast[] }>('GET', '/api/gm/broadcasts'),
  /** §1.2: only the fields that change; 409 claimed / started / recalled, 400 expiresAt / startsAt / …. */
  gmEditBroadcast: (
    id: number,
    p: Partial<{ title: string; text: string; i18n: MailI18n; startsAt: string; expiresAt: string; coins: number; items: string[]; eligibleBefore: string | null }>,
  ) => call<{ fields: string[] }>('POST', `/api/gm/broadcast/${id}`, p),
  gmRecallBroadcast: (id: number) => call<{ ok: boolean }>('POST', `/api/gm/broadcast/${id}/recall`),
  gmActions: () => call<{ actions: GmAction[] }>('GET', '/api/gm/actions'),
  /** v2.30.1: 404, 409 claimed, 410 expired; §1.4 `granted` / `owned` items. */
  claimMail: (messageId: number) => call<MailClaim & { inventory: Inventory }>('POST', `/api/mail/claim/${messageId}`),
  /** v2.34: 400 out-of-range body, 401 no session. */
  tutorial: (run: TutorialRun) => call<void>('POST', '/api/tutorial', run),
  /**
   * docs/SPEC-first-match-path.md §1.5: the same POST while the page goes away (pagehide) — sendBeacon (a plain-text
   * body; the server parses any body as JSON), or fetch with keepalive when the beacon is refused. No answer is read.
   */
  tutorialBeacon: (run: TutorialRun): void => {
    const body = JSON.stringify(run);
    try {
      if (navigator.sendBeacon?.('/api/tutorial', body)) return;
    } catch {
      /* fall through to fetch */
    }
    void fetch('/api/tutorial', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body }).catch(() => {});
  },
  /** §1.2: `startsAt` (default now), `eligibleBefore` (default the start; null = later accounts too); §1.6 a title (400 `title` without). */
  gmBroadcast: (o: { title: string; text: string; i18n?: MailI18n; coins?: number; items?: string[]; days?: number; startsAt?: string; eligibleBefore?: string | null }) =>
    call<{ id: number }>('POST', '/api/gm/broadcast', o),
  /** docs/SPEC-word-lists.md §1.3: each answers the whole list; 403 guest, 400 invalid, 404 not_found, 409 word_lists_full, 429 rate_limited (import). */
  wordLists: () => call<WordListsBody>('GET', '/api/me/wordlists'),
  addWordList: (name: string, text: string) => call<WordListsBody>('POST', '/api/me/wordlists', { name, text }),
  editWordList: (id: number, p: { name?: string; text?: string }) => call<WordListsBody>('POST', `/api/me/wordlists/${id}`, p),
  deleteWordList: (id: number) => call<WordListsBody>('DELETE', `/api/me/wordlists/${id}`),
  shareWordList: (id: number, on: boolean) => call<WordListsBody>('POST', `/api/me/wordlists/${id}/share`, { on }),
  importWordList: (code: string) => call<WordListsBody>('POST', '/api/me/wordlists/import', { code }),
};

export const loginUrl = (p: ProviderId, ret = '/') => `/api/auth/login/${p}?return=${encodeURIComponent(ret)}`;
