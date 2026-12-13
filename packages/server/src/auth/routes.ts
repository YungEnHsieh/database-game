/**
 * The account HTTP API (spec v2.15 §5) on raw node:http. `handleApi` claims
 * every `/api/*` request (returns false otherwise so serveStatic takes it).
 * Responses: `cache-control: no-store`, JSON errors `{ error, message? }`.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { generateCodeVerifier } from 'arctic';
import {
  GUIDE_MATCHES,
  NEWCOMER_MATCHES,
  NO_COSMETICS,
  SHOP_BY_ID,
  WEAPON_IDS,
  WORD_LIST_NAME_MAX,
  WORD_LISTS_MAX,
  fitsSlot,
  isColorSlot,
  isFrameId,
  isCosmeticSlot,
  fitsColor,
  levelOf,
  parseAccountSettings,
  parseWordList,
  progressionOf,
  validateHandle,
  type Cosmetics,
  type WeaponId,
  type WeaponSkinData,
  type WordListsBody,
  RANKED_MIN_WEAPONS,
  arenaOfTrophies,
  seedTrophies,
  type RankState,
  STAGES,
  type MeDungeon,
  type StageId,
  type GuideMatch,
} from '@typewizard/shared';
import { Audit, ipHash, purgeIps } from './audit.js';
import { type AuthConfig, isAdmin, PROVIDER_IDS, type ProviderId } from './config.js';
import {
  clearOauthCookie,
  clearSessionCookie,
  embeddedRequest,
  oauthCookie,
  readOauthCookie,
  sessionCookie,
  type OAuthIntent,
} from './cookies.js';
import { buildProviders, sanitizeProfile, type Profile, type Provider } from './providers.js';
import { DEFAULT_LIMITS, limitClass, RateLimiter, type LimitClass } from './ratelimit.js';
import { Sessions, type Resolved } from './session.js';
import { MailQueries } from '../db/mail.js';
import { appVersion } from '../matchlog.js';
import { type MailNotify, MailRoutes } from '../mail/routes.js';
import { ProgressionQueries } from '../db/progression.js';
import { NEWBIE_RD, NEWBIE_RECENT, RD_START } from '../rating.js';
import { ShopQueries } from '../db/shop.js';
import { FUNNEL_DAYS_DEFAULT, FUNNEL_DAYS_MAX, growthFunnel } from '../db/funnel.js';
import { parseVisit, VISIT_BOT_UA, VisitQueries, visitLang } from '../db/visits.js';
import { normalizeShareCode, WordListQueries } from '../db/wordlists.js';
import { DungeonQueries } from '../db/dungeon.js';
import type { Grimoire } from '../dungeon/grimoire.js';
import { blocked, type User, Users } from './users.js';
import { NameFilter } from './nameFilter.js';

export interface AuthOptions {
  config: AuthConfig;
  /** Default: the providers enabled by the config (tests pass FakeProviders). */
  providers?: Map<ProviderId, Provider>;
  limits?: Record<LimitClass, number>;
  /** Clock (tests). */
  now?: () => number;
  /** Hourly cleanup timer (default true; tests turn it off). */
  timers?: boolean;
  /** SPEC-name-moderation §1.2: the account-name blocklist (default: data/words/block-names*.txt). */
  names?: NameFilter;
  /**
   * docs/SPEC-pve-entrance.md §1.2, docs/SPEC-pve-launch.md §1: index.ts gives it whenever the server has its account
   * database (no switch) — `/api/me` then carries `dungeon` (every account;
   * docs/SPEC-no-newcomer-gates.md §1.4); `live` is the stage of the account's live player run (the run directory's). docs/SPEC-pve-grimoire.md
   * §2: `book` is the grimoire the account's words are counted against (the dungeon's word list, worked out once).
   */
  dungeon?: { live(userId: number): StageId | null; book: Grimoire };
}

/** What a WebSocket connection learns from its Cookie header (§6). */
export interface WsIdentity {
  userId: number;
  kind: 'guest' | 'full';
  handle: string | null;
  /** v2.16: career xp (the level at join is levelOf(xp)). */
  xp: number;
  /** v2.28: hidden rating (matchmaking only). */
  rating: number;
  /**
   * docs/SPEC-newbie-bot.md: its RD, and (only while it is over NEWBIE_RD) the WPM of the latest real public duels, newest first —
   * docs/SPEC-mobile-playable.md §1.8: per kind of device (`phone`: played in phone mode; `desktop`: the others, old NULL rows too);
   * the join picks the one of its own device.
   */
  ratingDev: number;
  recentWpm: { phone: number[]; desktop: number[] };
  /** docs/SPEC-newcomer-path.md §1.5: fewer than NEWCOMER_MATCHES rated public duels — its duels are bot-filled at join. */
  newcomer: boolean;
  /**
   * docs/SPEC-game-guide.md §1.2 (docs/SPEC-first-match-teaches.md §1.1): which game-guide match its public casual duel is —
   * its finished matches + 1 (match_players rows of this account with human = 1 and left_early = 0, private rooms included)
   * while that is at most GUIDE_MATCHES; 0: none (GUIDE_MATCHES finished or more).
   */
  guide: GuideMatch | 0;
  /**
   * docs/SPEC-trophies.md: the visible trophies and arena (the fill bot's ease and level follow the arena); docs/SPEC-ranked-season.md
   * §3, §5: trophies null until placed in the current season (not shown), the arena then the one its starting trophies would give.
   */
  trophies: number | null;
  arena: number;
  /** v2.18: the weapons this account may join with. */
  weapons: WeaponId[];
  /** v2.18: equipped cosmetics (fixed at join for the whole match). */
  cosmetics: Cosmetics;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

const BODY_MAX = 4096;
/**
 * v2.30: a mail body (2000 characters of CJK text is ~6 KB in UTF-8); docs/SPEC-mail-ops.md §1.3: 16 KB, a GM text may come in
 * both interface languages (6 KB + 2 KB, titles, 20 account ids).
 */
const MAIL_BODY_MAX = 16_384;
const DAY_MS = 86_400_000;

function maskEmail(e: string | null): string | null {
  if (!e) return null;
  const at = e.lastIndexOf('@');
  if (at < 1) return '***';
  return `${e[0]}***${e.slice(at)}`;
}

/** §8.6: only same-site relative paths ("/x"), never "//host" or "/\host". */
export function safeReturn(r: string | null): string {
  if (!r || !r.startsWith('/') || r.startsWith('//') || r.includes('\\') || /[\0-\x1f]/.test(r) || r.length > 512) return '/';
  return r;
}

export class Auth {
  readonly enabled: boolean;
  private readonly cfg: AuthConfig;
  private readonly providers: Map<ProviderId, Provider>;
  private readonly limiter: RateLimiter;
  /** SPEC-client-errors §1.2: the `k`s whose stack line has been printed (at most CLIENT_ERROR_KEYS, then cleared). */
  private readonly clientErrSeen = new Set<string>();
  private readonly now: () => number;
  private readonly users: Users | null;
  private readonly sessions: Sessions | null;
  private readonly audit: Audit | null;
  private readonly progression: ProgressionQueries | null;
  private readonly shop: ShopQueries | null;
  private readonly mail: MailQueries | null;
  private readonly wordLists: WordListQueries | null;
  /** docs/SPEC-ref-tracking.md §1.3: the visit log (null = MATCH_DB=0: POST /api/visit answers 204 and writes nothing). */
  private readonly visits: VisitQueries | null;
  /** §1.5: the funnel per `days`, kept 60 s (the query scans the match tables). */
  private readonly funnelCache = new Map<number, { at: number; body: string }>();
  private readonly mailRoutes: MailRoutes | null;
  /** docs/SPEC-mail-ops.md §1.8: who hears of mail changes (the WebSocket layer). */
  private readonly mailListeners = new Set<MailNotify>();
  /** SPEC-name-moderation §1.4: who closes a just-banned account's connections (the WebSocket layer). */
  private readonly banListeners = new Set<(userId: number) => void>();
  private readonly names: NameFilter;
  /** docs/SPEC-pve-entrance.md §1.2 (null: DUNGEON_OPEN off, or no database). */
  private readonly dungeon: { live(userId: number): StageId | null; q: DungeonQueries } | null;
  private readonly origin: string;
  private readonly db: DatabaseSync | null;
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(db: DatabaseSync | null, opts: AuthOptions) {
    this.cfg = opts.config;
    this.enabled = db !== null;
    this.providers = opts.providers ?? buildProviders(this.cfg);
    this.limiter = new RateLimiter(opts.limits ?? DEFAULT_LIMITS);
    this.now = opts.now ?? Date.now;
    this.origin = new URL(this.cfg.baseUrl).origin;
    this.db = db;
    this.names = opts.names ?? (db ? NameFilter.load() : NameFilter.none);
    this.users = db ? new Users(db, this.names) : null;
    this.sessions = db ? new Sessions(db, this.cfg.sessionDays) : null;
    this.audit = db ? new Audit(db) : null;
    this.progression = db ? new ProgressionQueries(db) : null;
    this.shop = db ? new ShopQueries(db) : null;
    this.mail = db ? new MailQueries(db) : null;
    this.wordLists = db ? new WordListQueries(db) : null;
    this.visits = db ? new VisitQueries(db) : null;
    this.dungeon = db && opts.dungeon ? { live: opts.dungeon.live, q: new DungeonQueries(db, opts.dungeon.book) } : null;
    this.mailRoutes = this.mail
      ? new MailRoutes(this.mail, (ids) => this.mailListeners.forEach((f) => f(ids)), {
          isAdmin: (id) => this.cfg.adminUserIds.has(id),
          banned: (id) => this.banListeners.forEach((f) => f(id)),
        })
      : null;
    if (this.sessions) {
      this.sessions.cleanup(this.now());
      this.mail!.cleanup(this.now());
      this.visits!.purge(this.now());
      purgeIps(db!, this.now());
      this.mailTick(); // seeds the scheduled-start check
      if (opts.timers !== false) {
        const every = (ms: number, what: string, fn: () => void) => {
          const t = setInterval(() => {
            try {
              fn();
            } catch (err) {
              console.error(`[auth] ${what} cleanup failed:`, err);
            }
          }, ms);
          t.unref();
          this.timers.push(t);
        };
        every(3_600_000, 'session', () => this.sessions!.cleanup(this.now()));
        // v2.30: closed mail threads older than 90 days.
        every(DAY_MS, 'mail', () => this.mail!.cleanup(this.now()));
        // docs/SPEC-mail-ops.md §1.8: a scheduled broadcast starting tells every connection.
        every(60_000, 'mail start', () => this.mailTick());
        // docs/SPEC-ref-tracking.md §1.4: visit rows older than 90 days.
        every(DAY_MS, 'visit', () => this.visits!.purge(this.now()));
        // docs/SPEC-ip-retention.md §1.3: raw IPs in auth_events / sessions older than 90 days.
        every(DAY_MS, 'ip', () => purgeIps(db!, this.now()));
      }
    }
  }

  /** docs/SPEC-mail-ops.md §1.8: `fn(userIds | null = everyone)` when someone's mail changed; returns the unsubscribe. */
  onMail(fn: MailNotify): () => void {
    this.mailListeners.add(fn);
    return () => this.mailListeners.delete(fn);
  }

  /** SPEC-name-moderation §1.4: `fn(userId)` when a GM bans that account; returns the unsubscribe. */
  onBanned(fn: (userId: number) => void): () => void {
    this.banListeners.add(fn);
    return () => this.banListeners.delete(fn);
  }

  /** §1.8: the 60 s check for scheduled broadcasts that just started (the timer; tests call it). */
  mailTick(): void {
    this.mailRoutes?.tick(this.now());
  }

  /** Enabled providers in display order (none while the account system is off). */
  providerList(): ProviderId[] {
    return this.enabled ? PROVIDER_IDS.filter((p) => this.providers.has(p)) : [];
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  /** §6: resolved once per connection (and again at each join). */
  resolveCookie(cookieHeader: string | undefined): WsIdentity | null {
    if (!this.sessions) return null;
    try {
      const r = this.sessions.resolve(cookieHeader, this.now());
      if (!r) return null;
      const inv = this.shop!.inventory(r.user.id, r.user.xp);
      const rated = this.progression?.rating(r.user.id) ?? null;
      const ratingDev = rated?.ratingDev ?? RD_START;
      return {
        userId: r.user.id,
        kind: r.user.kind,
        handle: r.user.handle,
        xp: r.user.xp,
        rating: r.user.rating,
        ratingDev,
        recentWpm:
          ratingDev > NEWBIE_RD && this.progression
            ? { phone: this.progression.recentWpm(r.user.id, NEWBIE_RECENT, true), desktop: this.progression.recentWpm(r.user.id, NEWBIE_RECENT, false) }
            : { phone: [], desktop: [] },
        newcomer: (rated?.ratedGames ?? 0) < NEWCOMER_MATCHES,
        guide: this.guideMatch(r.user.id),
        ...(this.placed(r.user.id) ? { trophies: r.user.trophies, arena: r.user.arena } : { trophies: null, arena: arenaOfTrophies(seedTrophies(r.user.rating)) }),
        weapons: inv?.weapons ?? ['wand'],
        cosmetics: inv?.equipped ?? { ...NO_COSMETICS },
      };
    } catch (err) {
      console.error('[auth] session lookup failed:', err);
      return null;
    }
  }

  /**
   * docs/SPEC-game-guide.md §1.2: which game-guide match the account's next public casual duel is — finished matches + 1 (a match
   * left early is not finished; private rooms count) while at most GUIDE_MATCHES, else 0.
   */
  private guideMatch(userId: number): GuideMatch | 0 {
    const { n } = this.db!.prepare(`SELECT COUNT(*) n FROM (SELECT 1 FROM match_players WHERE user_id = ? AND human = 1 AND left_early = 0 LIMIT ${GUIDE_MATCHES})`).get(userId) as { n: number };
    return n < GUIDE_MATCHES ? ((n + 1) as GuideMatch) : 0;
  }

  /** docs/SPEC-ranked-season.md §3.1: the account took its starting trophies in the current season. */
  private placed(userId: number): boolean {
    const season = this.progression?.season(new Date(this.now()).toISOString());
    return !!season && this.progression!.placedIn(userId, season);
  }

  /** docs/SPEC-ranked-season.md §3.2: a ranked join — the starting trophies if new this season; null: no season (or no db). */
  placeRanked(userId: number): RankState | null {
    return this.progression?.placeIfNew(userId, new Date(this.now()).toISOString()) ?? null;
  }

  /** true when the request was an /api/* request (answered here). */
  handleApi(req: IncomingMessage, res: ServerResponse): boolean {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return false;
    this.route(req, res, url).catch((err) => {
      if (err instanceof HttpError) return this.json(res, err.status, { error: err.code, ...err.extra });
      console.error('[auth] request failed:', err);
      if (!res.headersSent) this.json(res, 500, { error: 'internal' });
      else res.end();
    });
    return true;
  }

  // ---------------------------------------------------------------- plumbing

  private json(res: ServerResponse, status: number, body: unknown, cookies: string[] = []): void {
    const data = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(data),
      ...(cookies.length ? { 'set-cookie': cookies } : {}),
    });
    res.end(data);
  }

  private empty(res: ServerResponse, cookies: string[] = []): void {
    res.writeHead(204, { 'cache-control': 'no-store', ...(cookies.length ? { 'set-cookie': cookies } : {}) });
    res.end();
  }

  private redirect(res: ServerResponse, location: string, cookies: string[] = []): void {
    res.writeHead(302, { location, 'cache-control': 'no-store', ...(cookies.length ? { 'set-cookie': cookies } : {}) });
    res.end();
  }


  private ua(req: IncomingMessage): string | null {
    const ua = req.headers['user-agent'];
    return typeof ua === 'string' ? ua.slice(0, 300) : null;
  }

  /**
   * §4: state-changing requests must come from our own pages: Origin = BASE_URL's
   * origin (or the request's own host — dev through the Vite proxy, where BASE_URL
   * may be the Funnel URL); no Origin → Sec-Fetch-Site must be same-origin.
   */
  private originOk(req: IncomingMessage): boolean {
    return sameOrigin(req, this.origin) ?? req.headers['sec-fetch-site'] === 'same-origin';
  }

  /** docs/SPEC-server-guard.md §1.1: the per-IP connection count's key — the ip_hash of the client IP (null: no IP). */
  wsIpKey(req: IncomingMessage): string | null {
    return ipHash(this.cfg.secret, clientIp(req, this.cfg.trustProxy));
  }

  /** SPEC-ws-hardening §6.1: the /ws upgrade — a foreign Origin is refused; none (tests, scripts) passes. */
  wsOriginOk(req: IncomingMessage): boolean {
    return sameOrigin(req, this.origin) !== false;
  }

  private async body(req: IncomingMessage, max = BODY_MAX): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > max) throw new HttpError(400, 'bad_request', { message: 'body too large' });
      chunks.push(c as Buffer);
    }
    if (!n) return {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      throw new HttpError(400, 'bad_request', { message: 'invalid JSON' });
    }
  }

  private current(req: IncomingMessage): Resolved | null {
    return this.sessions!.resolve(req.headers.cookie, this.now());
  }

  private requireSession(req: IncomingMessage): Resolved {
    const s = this.current(req);
    if (!s) throw new HttpError(401, 'unauthorized');
    return s;
  }

  /** Re-sends the session cookie when its expiry slid (fresh Max-Age); partitioned for the embedded page (docs/SPEC-embed-crazygames.md §1.3). */
  private refreshCookie(req: IncomingMessage, s: Resolved | null): string[] {
    return s?.refreshed ? [sessionCookie(this.cfg, s.token, this.embedded(req))] : [];
  }

  /** docs/SPEC-embed-crazygames.md §1.3: this request's tw_session gets the partitioned attributes (cookies.ts embeddedRequest). */
  private embedded(req: IncomingMessage): boolean {
    return embeddedRequest(this.cfg, req.headers['x-tw-embed']);
  }

  private meBody(user: User, sessionId: string): unknown {
    const now = this.now();
    const played = !!this.db!.prepare('SELECT 1 FROM match_players WHERE user_id = ? LIMIT 1').get(user.id);
    const newcomerLeft = this.newcomerLeft(user.id);
    return {
      user: {
        id: user.id,
        kind: user.kind,
        handle: user.handle,
        avatarUrl: user.avatarUrl,
        createdAt: user.createdAt,
        handleChangedAt: user.handleChangedAt,
      },
      identities: this.users!.identities(user.id).map((i) => ({
        id: i.id,
        provider: i.provider,
        displayName: i.displayName,
        email: maskEmail(i.email),
        linkedAt: i.createdAt,
      })),
      sessions: this.sessions!.list(user.id, now).map((s) => ({
        id: s.id.slice(0, 8),
        createdAt: s.createdAt,
        lastUsedAt: s.lastUsedAt,
        userAgent: s.userAgent,
        current: s.id === sessionId,
      })),
      handleRequired: user.kind === 'full' && user.handle === null,
      settings: user.settings,
      // docs/SPEC-ranked-season.md §5: the rank only once placed in the current season
      progression: { ...progressionOf(user.xp), ...(this.placed(user.id) ? { trophies: user.trophies, arena: user.arena, shields: user.rankShields } : {}) },
      inventory: this.shop!.inventory(user.id, user.xp),
      // v2.30: unread GM replies (v2.30.1: and system mail) and unclaimed coins; whether this account answers mail (/gm).
      mail: {
        unread: this.mail!.unread(user.id, new Date(now).toISOString()),
        claimable: this.mail!.claimable(user.id, new Date(now).toISOString()),
        // v2.30.1: tickets waiting for a GM (admins only; the GM nav badge).
        ...(isAdmin(this.cfg, user) ? { gmNew: this.mail!.gmNew() } : {}),
      },
      admin: isAdmin(this.cfg, user),
      // v2.34: an account that has played counts as having seen the tutorial (a new device skips it).
      played,
      // docs/SPEC-newcomer-path.md §1.1: a finished tutorial (a row with step 5) or any match — the lobby sends the rest to /tutorial.
      tutorialDone: played || !!this.db!.prepare('SELECT 1 FROM tutorial_runs WHERE user_id = ? AND step = 5 LIMIT 1').get(user.id),
      // docs/SPEC-tutorial-split.md §1.4: the first part (attack, teleport away, the free fight; step 3) is behind it — START
      // opens the second part. Any row with step ≥ 3 (a finished first part, or a later step passed).
      tutorialHalf: played || !!this.db!.prepare('SELECT 1 FROM tutorial_runs WHERE user_id = ? AND step >= 3 LIMIT 1').get(user.id),
      // docs/SPEC-newcomer-path.md §1.5: public duels left that are bot-filled at join (0–NEWCOMER_MATCHES; never the rating).
      newcomerLeft,
      // docs/SPEC-daily-quests.md §2: today's quest progress (the lobby's 每日任務)
      quests: this.progression!.today(user.id, new Date(now).toISOString()),
      ranked: this.rankedBody(user, now),
      // docs/SPEC-pve-launch.md §1: every account of a server with the dungeon (index.ts: whenever there is an account database)
      ...(this.dungeon ? { dungeon: this.dungeonBody(user.id) } : {}),
    };
  }

  /** docs/SPEC-newcomer-path.md §1.5: `/api/me`'s `newcomerLeft` — public duels left that are bot-filled at join. */
  private newcomerLeft(userId: number): number {
    return Math.max(0, NEWCOMER_MATCHES - (this.progression!.rating(userId)?.ratedGames ?? 0));
  }

  /**
   * docs/SPEC-pve-entrance.md (appendix decision 13): every stage with data, cleared or not, and the live run's stage;
   * docs/SPEC-pve-grimoire.md §4: and how much of the grimoire the account holds; docs/SPEC-pve-flawless.md §3: the stages cleared flawless.
   */
  private dungeonBody(userId: number): MeDungeon {
    const d = this.dungeon!;
    return {
      stages: d.q.progress(userId, Object.keys(STAGES)) as MeDungeon['stages'],
      live: d.live(userId),
      grimoire: d.q.grimoireCount(userId),
      // docs/SPEC-pve-flawless.md §3: the stages cleared flawless (only stages that have data)
      flawless: d.q.flawless(userId).filter((id): id is StageId => Object.hasOwn(STAGES, id)),
    };
  }

  /**
   * docs/SPEC-ranked-season.md §5, §6: the current season (null: none started), whether this account took its starting trophies in it
   * and saw its dialog, its weapons against RANKED_MIN_WEAPONS, and the starting trophies it would take now.
   */
  private rankedBody(user: User, now: number): unknown {
    const season = this.progression!.season(new Date(now).toISOString());
    const weapons = this.shop!.inventory(user.id, user.xp)?.weapons.length ?? 1;
    return {
      season: season?.number ?? null,
      placed: !!season && this.progression!.placedIn(user.id, season),
      seen: !!season && user.seasonSeenAt !== null && user.seasonSeenAt >= season.startsAt,
      weapons,
      need: RANKED_MIN_WEAPONS,
      seed: seedTrophies(user.rating),
    };
  }

  /** v2.18: `{ inventory }` of a shop / equip response. */
  private inventoryBody(userId: number): unknown {
    const user = this.users!.get(userId);
    const inventory = user ? this.shop!.inventory(user.id, user.xp) : null;
    if (!inventory) throw new HttpError(401, 'unauthorized');
    return { inventory };
  }

  /** docs/SPEC-ref-tracking.md §1.5: GET /api/growth/funnel?days=N (1–60, default 14) with `Authorization: Bearer <GROWTH_TOKEN>`. */
  private funnel(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const token = this.cfg.growthToken;
    if (!token) throw new HttpError(404, 'not_found');
    if (!bearerOk(req.headers.authorization, token)) throw new HttpError(401, 'unauthorized');
    const raw = url.searchParams.get('days');
    const days = raw === null ? FUNNEL_DAYS_DEFAULT : /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
    if (days < 1 || days > FUNNEL_DAYS_MAX) throw new HttpError(400, 'bad_request', { message: `days is 1–${FUNNEL_DAYS_MAX}` });
    const now = this.now();
    let hit = this.funnelCache.get(days);
    if (!hit || now - hit.at >= FUNNEL_CACHE_MS || now < hit.at) {
      hit = { at: now, body: JSON.stringify(growthFunnel(this.db!, now, days)) };
      this.funnelCache.set(days, hit);
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(hit.body) });
    res.end(hit.body);
  }

  // ---------------------------------------------------------------- routing

  private async route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname;
    const method = req.method ?? 'GET';
    const ip = clientIp(req, this.cfg.trustProxy);
    const ipH = ipHash(this.cfg.secret, ip);
    if (!this.limiter.take(limitClass(path, method), ipH ?? 'unknown', this.now())) throw new HttpError(429, 'rate_limited');

    if (method === 'GET' && path === '/api/auth/providers') {
      // docs/SPEC-pve-open-entry-art.md §1, docs/SPEC-pve-launch.md §1: `dungeon: true` whenever the server has its account
      // database — a visitor with no session sees the 副本 card from this; absent without one (MATCH_DB=0).
      return this.json(res, 200, { enabled: this.enabled, providers: this.providerList(), ...(this.dungeon ? { dungeon: true } : {}) });
    }
    // SPEC-ws-hardening §8: CSP Report-Only violations — one log line, no DB, no Origin check (reports may come without one).
    if (method === 'POST' && path === '/api/csp-report') {
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const c of req) {
        if ((n += (c as Buffer).length) > CSP_REPORT_MAX) throw new HttpError(413, 'too_large');
        chunks.push(c as Buffer);
      }
      console.log(`[csp] ${cspReportLine(Buffer.concat(chunks).toString('utf8'))}`);
      return this.empty(res);
    }
    // SPEC-client-errors §1.2: a player's script error — log lines only (no DB, no session, no IP); bad bodies are dropped silently.
    if (method === 'POST' && path === '/api/client-error') {
      if (!this.originOk(req)) throw new HttpError(403, 'bad_origin');
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const c of req) {
        if ((n += (c as Buffer).length) > CLIENT_ERROR_MAX) throw new HttpError(413, 'too_large');
        chunks.push(c as Buffer);
      }
      const ua = req.headers['user-agent'];
      for (const line of clientErrorLines(Buffer.concat(chunks).toString('utf8'), typeof ua === 'string' ? ua : '', this.clientErrSeen)) console.log(line);
      return this.empty(res);
    }
    // docs/SPEC-ref-tracking.md §1.3: a tab's `land` / `start` — no session, no cookie; always 204 (bad bodies and bots are
    // dropped silently, MATCH_DB=0 writes nothing). No IP, ip_hash or User-Agent is stored or printed; docs/SPEC-ip-retention.md
    // §1.5: the Accept-Language header's first tag is.
    if (method === 'POST' && path === '/api/visit') {
      if (!this.originOk(req)) throw new HttpError(403, 'bad_origin');
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const c of req) {
        if ((n += (c as Buffer).length) > VISIT_MAX) throw new HttpError(413, 'too_large');
        chunks.push(c as Buffer);
      }
      const ua = req.headers['user-agent'];
      if (this.visits && !(typeof ua === 'string' && VISIT_BOT_UA.test(ua))) {
        const row = parseVisit(Buffer.concat(chunks).toString('utf8'));
        if (row) this.visits.insert(row, this.now(), visitLang(req.headers['accept-language']));
      }
      return this.empty(res);
    }
    if (!this.enabled) throw new HttpError(404, 'disabled');
    // docs/SPEC-ref-tracking.md §1.5: counts only, for the growth side; 404 unless GROWTH_TOKEN is set.
    if (method === 'GET' && path === '/api/growth/funnel') return this.funnel(req, res, url);
    if ((method === 'POST' || method === 'DELETE' || method === 'PUT' || method === 'PATCH') && !this.originOk(req)) {
      throw new HttpError(403, 'bad_origin');
    }
    // `ip` is the hash; `ipRaw` (docs/SPEC-ip-retention.md §1.2) only reaches auth_events.ip / sessions.ip.
    const info = { ip: ipH, ipRaw: ip, ua: this.ua(req) };

    let m: RegExpExecArray | null;
    if (method === 'GET' && (m = /^\/api\/auth\/login\/([a-z]+)$/.exec(path))) return this.login(req, res, m[1]!, url);
    if (method === 'GET' && (m = /^\/api\/auth\/callback\/([a-z]+)$/.exec(path))) return this.callback(req, res, m[1]!, url, info);
    if (method === 'POST' && path === '/api/auth/guest') {
      const cur = this.current(req);
      if (cur) return this.json(res, 200, this.meBody(cur.user, cur.session.id), this.refreshCookie(req, cur));
      const user = this.users!.createGuest(this.now());
      const s = this.sessions!.create(user.id, ipH, ip, info.ua, this.now());
      this.audit!.log('guest', { userId: user.id, ...info }, this.now());
      return this.json(res, 200, this.meBody(user, s.id), [sessionCookie(this.cfg, s.token, this.embedded(req))]);
    }
    if (method === 'POST' && path === '/api/auth/logout') {
      const cur = this.current(req);
      if (cur) {
        this.sessions!.revoke(cur.session.id, this.now());
        this.audit!.log('logout', { userId: cur.user.id, ...info }, this.now());
      }
      return this.empty(res, [clearSessionCookie(this.cfg, this.embedded(req))]);
    }
    if (method === 'POST' && path === '/api/auth/logout-all') {
      const cur = this.requireSession(req);
      this.sessions!.revokeAll(cur.user.id, undefined, this.now());
      this.audit!.log('logout', { userId: cur.user.id, ...info, detail: 'all' }, this.now());
      return this.empty(res, [clearSessionCookie(this.cfg, this.embedded(req))]);
    }
    if (path === '/api/me' && method === 'GET') {
      const cur = this.requireSession(req);
      this.users!.touch(cur.user.id, this.now());
      return this.json(res, 200, this.meBody(this.users!.get(cur.user.id)!, cur.session.id), this.refreshCookie(req, cur));
    }
    if (path === '/api/me/grimoire' && method === 'GET') {
      // docs/SPEC-pve-grimoire.md (appendix 共用): the account's book — only for an account `/api/me` gives `dungeon` (404 otherwise)
      const cur = this.requireSession(req);
      if (!this.dungeon) throw new HttpError(404, 'not_found');
      return this.json(res, 200, this.dungeon!.q.grimoire(cur.user.id), this.refreshCookie(req, cur));
    }
    if (path === '/api/me/profile' && method === 'GET') {
      // v2.16 §3.5: the profile panel (queries over match_players / matches, no cache).
      const cur = this.requireSession(req);
      const user = this.users!.get(cur.user.id)!;
      return this.json(res, 200, this.progression!.profile(user.id, user.xp), this.refreshCookie(req, cur));
    }
    if (path === '/api/me' && method === 'DELETE') {
      const cur = this.requireSession(req);
      this.users!.softDelete(cur.user.id, this.now());
      // docs/SPEC-ip-retention.md §1.4: no raw IP on the delete row (Audit.log drops it too).
      this.audit!.log('delete', { userId: cur.user.id, ip: info.ip, ua: info.ua, detail: cur.user.kind }, this.now());
      console.log(`[auth] user ${cur.user.id} deleted`);
      return this.empty(res, [clearSessionCookie(this.cfg, this.embedded(req))]);
    }
    if (path === '/api/me/handle' && method === 'POST') {
      const cur = this.requireSession(req);
      if (cur.user.kind !== 'full') throw new HttpError(403, 'guest');
      const body = await this.body(req);
      const handle = typeof body.handle === 'string' ? body.handle.trim() : '';
      const r = this.users!.setHandle(cur.user.id, handle, this.now());
      if (!r.ok) {
        if (r.error === 'guest') throw new HttpError(403, 'guest');
        if (r.error === 'taken') throw new HttpError(409, 'taken', { reason: 'taken' });
        if (r.error === 'closed') throw new HttpError(403, 'closed', { reason: 'closed' });
        throw new HttpError(400, 'invalid_handle', { reason: r.error });
      }
      if (r.old !== handle) this.audit!.log('handle', { userId: cur.user.id, ...info, detail: r.old }, this.now());
      return this.json(res, 200, this.meBody(this.users!.get(cur.user.id)!, cur.session.id));
    }
    if (path === '/api/me/season-seen' && method === 'POST') {
      // docs/SPEC-ranked-season.md §5: the season dialog was shown (once per account and season)
      const cur = this.requireSession(req);
      this.progression!.setSeasonSeen(cur.user.id, new Date(this.now()).toISOString());
      return this.empty(res, this.refreshCookie(req, cur));
    }
    if (path === '/api/me/settings' && method === 'POST') {
      // docs/SPEC-account-settings.md §1.2: lang / nextName follow the account (guests too).
      const cur = this.requireSession(req);
      const s = parseAccountSettings(await this.body(req));
      if (!s || Object.keys(s).length === 0) throw new HttpError(400, 'invalid');
      const settings = this.users!.patchSettings(cur.user.id, s);
      if (!settings) throw new HttpError(401, 'unauthorized');
      return this.json(res, 200, { settings }, this.refreshCookie(req, cur));
    }
    if (path === '/api/tutorial' && method === 'POST') {
      // v2.34 §4: one row per finished / skipped tutorial; docs/SPEC-first-match-path.md §1.5: or closed tab (optional `closed`);
      // docs/SPEC-newcomer-path.md §1.2: optional `steps`, one entry per step entered, stored as JSON text.
      const cur = this.requireSession(req);
      const b = await this.body(req);
      const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
      // docs/SPEC-tutorial-coins.md §1.1: optional `forced` (the forced tutorial true, a replay from Settings false); docs/SPEC-first-match-teaches.md §1.2: no coins
      if ((b.mode !== 'scene' && b.mode !== 'card') || !int(b.step, 0, 5) || typeof b.skipped !== 'boolean' || typeof b.nextName !== 'boolean' || !int(b.ms, 0, 3_600_000) || (b.closed !== undefined && typeof b.closed !== 'boolean') || (b.forced !== undefined && typeof b.forced !== 'boolean')) {
        throw new HttpError(400, 'invalid');
      }
      if (b.steps !== undefined && !tutorialStepsOk(b.steps)) throw new HttpError(400, 'invalid');
      // docs/SPEC-first-match-teaches.md §1.2: `forced` is still taken (old clients send it) but pays nothing any more
      this.db!.prepare('INSERT INTO tutorial_runs (user_id, mode, step, skipped, next_name, ms, version, at, closed, steps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        cur.user.id,
        b.mode as string,
        b.step as number,
        b.skipped ? 1 : 0,
        b.nextName ? 1 : 0,
        b.ms as number,
        appVersion(),
        new Date(this.now()).toISOString(),
        b.closed ? 1 : 0,
        b.steps === undefined ? null : JSON.stringify(b.steps),
      );
      return this.empty(res, this.refreshCookie(req, cur));
    }
    if (path === '/api/shop/buy' && method === 'POST') {
      // v2.18 §3.4: guests may buy too; the ledger is the record (not audited).
      const cur = this.requireSession(req);
      const body = await this.body(req);
      const id = typeof body.item === 'string' ? body.item : '';
      const item = Object.hasOwn(SHOP_BY_ID, id) ? SHOP_BY_ID[id] : undefined;
      if (!item) throw new HttpError(404, 'unknown_item');
      // docs/SPEC-shop.md §1.2: owned first (owners keep what they bought at any level), then off the shelves (docs/SPEC-shop-wizard-redo.md), cash-only and the level gate
      if (this.shop!.inventory(cur.user.id, cur.user.xp)?.owned.includes(item.id)) throw new HttpError(409, 'already_owned');
      if (item.unlisted) throw new HttpError(403, 'unlisted');
      // docs/SPEC-shop.md: a weapon skin needs its weapon
      if (item.kind === 'weaponSkin' && !this.shop!.inventory(cur.user.id, cur.user.xp)?.weapons.includes((item.data as WeaponSkinData).weapon)) throw new HttpError(403, 'weapon_needed');
      if (item.price === null) throw new HttpError(403, 'not_for_coins');
      if (levelOf(cur.user.xp) < item.level) throw new HttpError(403, 'level_locked', { level: item.level });
      const r = this.shop!.buy(cur.user.id, { ...item, price: item.price }, new Date(this.now()).toISOString());
      if (r === 'gone') throw new HttpError(401, 'unauthorized');
      if (r === 'owned') throw new HttpError(409, 'already_owned');
      if (r === 'insufficient') throw new HttpError(402, 'insufficient_coins', { coins: this.shop!.coins(cur.user.id) ?? 0, price: item.price });
      console.log(`[shop] user ${cur.user.id} bought ${item.id} for ${item.price}`);
      return this.json(res, 200, this.inventoryBody(cur.user.id));
    }
    if (path === '/api/me/equip' && method === 'POST') {
      const cur = this.requireSession(req);
      const body = await this.body(req);
      const slot = body.slot;
      const raw = body.item;
      if (!(isCosmeticSlot(slot) || slot === 'weaponSkin' || isColorSlot(slot) || slot === 'frame') || (raw !== null && typeof raw !== 'string')) throw new HttpError(400, 'invalid');
      const item = raw as string | null;
      // docs/SPEC-wizard-colors.md: a colour slot takes one of its colours (free, nothing to own); docs/SPEC-avatar-frames.md: the frame slot a frame
      if (item !== null && (isColorSlot(slot) ? !fitsColor(slot, item) : slot === 'frame' ? !isFrameId(item) : !fitsSlot(slot, item))) throw new HttpError(400, 'invalid');
      // docs/SPEC-wizard-locker.md §1.2: a weapon look comes off one named weapon (putting one on, its own weapon: `weapon` is ignored)
      const weapon = (WEAPON_IDS as readonly unknown[]).includes(body.weapon) ? (body.weapon as WeaponId) : undefined;
      if (slot === 'weaponSkin' && item === null && !weapon) throw new HttpError(400, 'invalid');
      const r = this.shop!.equip(cur.user.id, slot, item, weapon);
      if (r === 'gone') throw new HttpError(401, 'unauthorized');
      if (r === 'not_owned') throw new HttpError(403, 'not_owned');
      return this.json(res, 200, this.inventoryBody(cur.user.id));
    }
    if (path === '/api/me/wordlists' || path.startsWith('/api/me/wordlists/')) {
      const cur = this.requireSession(req);
      return this.json(res, 200, await this.wordListRoute(req, method, path, cur), this.refreshCookie(req, cur));
    }
    if (method === 'DELETE' && (m = /^\/api\/me\/identities\/(\d+)$/.exec(path))) {
      const cur = this.requireSession(req);
      const id = Number(m[1]);
      const target = this.users!.identities(cur.user.id).find((i) => i.id === id);
      const r = this.users!.unlink(cur.user.id, id);
      if (r === 'not_found') throw new HttpError(404, 'not_found');
      if (r === 'last_identity') throw new HttpError(409, 'last_identity');
      this.audit!.log('unlink', { userId: cur.user.id, provider: target?.provider, ...info }, this.now());
      return this.empty(res);
    }
    if (/^\/api\/(mail|gm)(\/|$)/.test(path)) {
      // v2.30 mailbox (mail/routes.ts): every route needs a session.
      const cur = this.requireSession(req);
      const r = await this.mailRoutes!.handle({
        method,
        path,
        url,
        user: cur.user,
        admin: isAdmin(this.cfg, cur.user),
        now: this.now(),
        // Mail keeps the ip_hash only (docs/SPEC-ip-retention.md §1.2): the raw IP is not passed on.
        info: { ip: info.ip, ua: info.ua },
        body: () => this.body(req, MAIL_BODY_MAX),
        inventory: () => this.shop!.inventory(cur.user.id, cur.user.xp),
      });
      if (r) return this.json(res, r.status, r.body, this.refreshCookie(req, cur));
    }
    if (method === 'GET' && path === '/api/handle/available') {
      const h = (url.searchParams.get('h') ?? '').trim();
      const bad = validateHandle(h);
      if (bad) return this.json(res, 200, { ok: false, reason: bad });
      // SPEC-name-moderation §1.3: the blocklist after the shared rules (which word is never said).
      if (this.names.blocked(h)) return this.json(res, 200, { ok: false, reason: 'blocked' });
      const cur = this.current(req);
      if (this.users!.handleTaken(h, cur?.user.id ?? null)) return this.json(res, 200, { ok: false, reason: 'taken' });
      return this.json(res, 200, { ok: true });
    }
    throw new HttpError(404, 'not_found');
  }

  /** docs/SPEC-word-lists.md §1.3: every answer is the account's whole list (`{ lists }`); a guest reads none and writes nothing. */
  private async wordListRoute(req: IncomingMessage, method: string, path: string, cur: Resolved): Promise<WordListsBody> {
    const q = this.wordLists!;
    const uid = cur.user.id;
    const at = new Date(this.now()).toISOString();
    if (method === 'GET' && path === '/api/me/wordlists') return { lists: cur.user.kind === 'full' ? q.list(uid) : [] };
    if (cur.user.kind !== 'full') throw new HttpError(403, 'guest');
    const full = () => new HttpError(409, 'word_lists_full', { max: WORD_LISTS_MAX });
    let m: RegExpExecArray | null;
    if (method === 'POST' && path === '/api/me/wordlists') {
      const b = await this.body(req, WORD_LIST_BODY_MAX);
      const name = wordListName(b.name);
      const words = wordListWords(b.text);
      if (name === null || words === null) throw new HttpError(400, 'invalid');
      if (q.create(uid, name, words, at) === 'full') throw full();
    } else if (method === 'POST' && path === '/api/me/wordlists/import') {
      const b = await this.body(req);
      if (typeof b.code !== 'string') throw new HttpError(400, 'invalid');
      const code = normalizeShareCode(b.code);
      const r = code ? q.importCode(uid, code, at) : 'not_found';
      if (r === 'not_found') throw new HttpError(404, 'not_found');
      if (r === 'full') throw full();
    } else if (method === 'POST' && (m = /^\/api\/me\/wordlists\/(\d{1,15})\/share$/.exec(path))) {
      const b = await this.body(req);
      if (typeof b.on !== 'boolean') throw new HttpError(400, 'invalid');
      if (!q.share(uid, Number(m[1]), b.on)) throw new HttpError(404, 'not_found');
    } else if (method === 'POST' && (m = /^\/api\/me\/wordlists\/(\d{1,15})$/.exec(path))) {
      const b = await this.body(req, WORD_LIST_BODY_MAX);
      const name = b.name === undefined ? undefined : wordListName(b.name);
      const words = b.text === undefined ? undefined : wordListWords(b.text);
      if (name === null || words === null || (name === undefined && words === undefined)) throw new HttpError(400, 'invalid');
      if (!q.update(uid, Number(m[1]), { name, words }, at)) throw new HttpError(404, 'not_found');
    } else if (method === 'DELETE' && (m = /^\/api\/me\/wordlists\/(\d{1,15})$/.exec(path))) {
      if (!q.remove(uid, Number(m[1]))) throw new HttpError(404, 'not_found');
    } else throw new HttpError(404, 'not_found');
    return { lists: q.list(uid) };
  }

  // ---------------------------------------------------------------- OAuth

  private async login(req: IncomingMessage, res: ServerResponse, p: string, url: URL): Promise<void> {
    const provider = this.providers.get(p as ProviderId);
    if (!provider) throw new HttpError(404, 'not_found');
    const cur = this.current(req);
    const intent: OAuthIntent = !cur ? 'login' : cur.user.kind === 'full' ? 'link' : 'upgrade';
    const state = randomBytes(16).toString('hex');
    const verifier = generateCodeVerifier();
    const target = provider.authUrl(state, verifier);
    const cookie = oauthCookie(this.cfg, {
      provider: provider.id,
      state,
      verifier,
      intent,
      returnTo: safeReturn(url.searchParams.get('return')),
      uid: cur ? cur.user.id : null,
      iat: this.now(),
    });
    this.redirect(res, target.toString(), [cookie]);
  }

  private async callback(
    req: IncomingMessage,
    res: ServerResponse,
    p: string,
    url: URL,
    info: { ip: string | null; ipRaw: string | null; ua: string | null },
  ): Promise<void> {
    const now = this.now();
    const clear = clearOauthCookie(this.cfg);
    const fail = (reason: string, extra: string[] = []) => this.redirect(res, `/?auth=error&reason=${reason}`, [clear, ...extra]);
    const st = readOauthCookie(this.cfg, req.headers.cookie, now);
    const q = url.searchParams;
    const provider = this.providers.get(p as ProviderId);
    if (!st || !provider || st.provider !== p || !q.get('state') || st.state !== q.get('state')) return fail('state');
    if (q.get('error')) return this.redirect(res, '/?auth=cancel', [clear]);
    const code = q.get('code');
    let profile: Profile;
    try {
      if (!code) throw new Error('no code');
      profile = sanitizeProfile(await provider.exchange(code, st.verifier));
    } catch (err) {
      const e = err as Error;
      console.error(`[auth] ${provider.id} code exchange failed: ${e?.name ?? 'Error'}: ${String(e?.message ?? '').slice(0, 160)}`);
      this.audit!.log('denied', { provider: provider.id, ...info, detail: 'provider' }, now);
      return fail('provider');
    }

    const users = this.users!;
    const sessions = this.sessions!;
    const cur = this.current(req);
    if (st.intent !== 'login' && (!cur || cur.user.id !== st.uid)) return fail('state');
    const found = users.findByIdentity(provider.id, profile.providerUserId);
    const cookies: string[] = [clear];
    const newSession = (userId: number) => {
      const s = sessions.create(userId, info.ip, info.ipRaw, info.ua, now);
      cookies.push(sessionCookie(this.cfg, s.token));
    };
    const banned = (userId: number) => {
      this.audit!.log('denied', { userId, provider: provider.id, ...info, detail: 'banned' }, now);
      return fail('banned');
    };

    let userId: number;
    // A guest that was upgraded in another tab meanwhile behaves like a full session (link).
    const intent: OAuthIntent = st.intent === 'upgrade' && cur && cur.user.kind === 'full' ? 'link' : st.intent;
    if (intent === 'login') {
      if (found) {
        if (blocked(found.user, now)) return banned(found.user.id);
        users.touchIdentity(found.identity.id, profile, now);
        userId = found.user.id;
      } else {
        userId = users.createFull(provider.id, profile, now).id;
      }
      if (cur) sessions.revoke(cur.session.id, now);
      newSession(userId);
      this.audit!.log('login', { userId, provider: provider.id, ...info }, now);
    } else if (intent === 'upgrade') {
      const guest = cur!.user;
      if (!found) {
        userId = users.upgradeGuest(guest.id, provider.id, profile, now).id;
        this.audit!.log('upgrade', { userId, provider: provider.id, ...info }, now);
      } else {
        // The identity already has a full account: switch to it (no merge; the guest row stays).
        if (blocked(found.user, now)) return banned(found.user.id);
        users.touchIdentity(found.identity.id, profile, now);
        userId = found.user.id;
        this.audit!.log('login', { userId, provider: provider.id, ...info, detail: `from_guest=${guest.id}` }, now);
      }
      // Privilege change → a fresh session token.
      sessions.revoke(cur!.session.id, now);
      newSession(userId);
    } else {
      const self = cur!.user;
      userId = self.id;
      if (!found) {
        users.attachIdentity(self.id, provider.id, profile, now);
        this.audit!.log('link', { userId, provider: provider.id, ...info }, now);
      } else if (found.user.id !== self.id) {
        this.audit!.log('denied', { userId, provider: provider.id, ...info, detail: 'identity_taken' }, now);
        return fail('identity_taken');
      } else {
        users.touchIdentity(found.identity.id, profile, now);
      }
    }
    console.log(`[auth] ${intent} ${provider.id} user ${userId}`);
    const user = users.get(userId)!;
    this.redirect(res, user.kind === 'full' && user.handle === null ? '/?setup=handle' : st.returnTo, cookies);
  }
}

const CSP_REPORT_MAX = 8192;
/** SPEC-word-lists: a name plus the text of up to ROOM_WORDS_MAX words (the client sends the parsed words, ≤ 7.5 KB). */
const WORD_LIST_BODY_MAX = 8192;

/**
 * docs/SPEC-newcomer-path.md §1.2: POST /api/tutorial `steps` — 1–5 entries `{ ms, submits, misses, hint }` and nothing else:
 * ms an integer 0–3,600,000, submits / misses integers 0–9999, hint a boolean.
 */
export function tutorialStepsOk(v: unknown): boolean {
  if (!Array.isArray(v) || v.length < 1 || v.length > 5) return false;
  const int = (x: unknown, hi: number) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= hi;
  return v.every((s) => {
    if (typeof s !== 'object' || s === null || Array.isArray(s)) return false;
    const keys = Object.keys(s);
    const o = s as Record<string, unknown>;
    return keys.length === 4 && int(o.ms, 3_600_000) && int(o.submits, 9999) && int(o.misses, 9999) && typeof o.hint === 'boolean';
  });
}

/** SPEC-word-lists §1.1: control characters and line breaks removed, the ends trimmed, then 1–WORD_LIST_NAME_MAX characters; else null. */
export function wordListName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '').trim();
  const n = [...s].length;
  return n >= 1 && n <= WORD_LIST_NAME_MAX ? s : null;
}

/** SPEC-word-lists §1.1: what `parseWordList` keeps (no per-mode minimum); null when that is nothing. */
export function wordListWords(v: unknown): string[] | null {
  if (typeof v !== 'string') return null;
  const w = parseWordList(v, 'duel').words;
  return w.length ? w : null;
}

/** `<violated-directive> <blocked-uri> <document path>` of a report-uri body (or a Reporting API one); never throws. */
export function cspReportLine(body: string): string {
  let r: Record<string, unknown> = {};
  try {
    const v = JSON.parse(body);
    r = (Array.isArray(v) ? v[0]?.body : (v?.['csp-report'] ?? v)) ?? {};
  } catch {
    /* logged as '-' */
  }
  const field = (...keys: string[]) => {
    const x = keys.map((k) => r[k]).find((x) => typeof x === 'string' && x);
    return typeof x === 'string' ? x.replace(/[^\x21-\x7e]/g, '?').slice(0, 200) : '-';
  };
  let doc = field('document-uri', 'documentURL');
  try {
    doc = new URL(doc).pathname;
  } catch {
    /* not a URL: as is */
  }
  return `${field('violated-directive', 'effective-directive', 'effectiveDirective')} ${field('blocked-uri', 'blockedURL')} ${doc}`;
}

const CLIENT_ERROR_MAX = 4096;
/** docs/SPEC-ref-tracking.md §1.3: the /api/visit body cap. */
const VISIT_MAX = 1024;
/** §1.5: how long one `days` value's funnel is reused. */
const FUNNEL_CACHE_MS = 60_000;

/** §1.5: `Bearer <token>` against GROWTH_TOKEN, in constant time (both sides hashed first, so the lengths match). */
export function bearerOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '');
  if (!m) return false;
  const h = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(m[1]!), h(token));
}
const CLIENT_ERROR_KEYS = 500;

/** SPEC-client-errors §1.2: one line of printable ASCII — line breaks → ' | ', anything else outside 0x20–0x7e → '?', then cut. */
function logText(v: string, max: number, spaces = true): string {
  const s = v.replace(/\r\n|\r|\n/g, ' | ').replace(spaces ? /[^\x20-\x7e]/gu : /[^\x21-\x7e]/gu, '?').slice(0, max);
  return s || '-';
}

/** SPEC-client-errors §1.2: `Chrome/<major>`, `Firefox/…`, `Safari/…`, `Edge/…` from a User-Agent; anything else `other`. */
export function uaFamily(ua: string): string {
  let m: RegExpExecArray | null;
  if ((m = /\bEdg(?:e|A|iOS)?\/(\d+)/.exec(ua))) return `Edge/${m[1]}`;
  if ((m = /\bFirefox\/(\d+)/.exec(ua))) return `Firefox/${m[1]}`;
  if ((m = /\bChrome\/(\d+)/.exec(ua))) return `Chrome/${m[1]}`;
  if ((m = /\bVersion\/(\d+)\S* .*\bSafari\//.exec(ua))) return `Safari/${m[1]}`;
  return 'other';
}

/**
 * SPEC-client-errors §1.2: the log lines of one /api/client-error body `{ m, s, v, p }` — `[client] …`, plus `[client:stack] …`
 * the first time its `k` is seen (`seen` is updated). Not JSON or a field not a string → no lines. Never throws.
 */
export function clientErrorLines(body: string, ua: string, seen: Set<string>): string[] {
  let r: unknown;
  try {
    r = JSON.parse(body);
  } catch {
    return [];
  }
  if (!r || typeof r !== 'object') return [];
  const { m, s, v, p } = r as Record<string, unknown>;
  if (typeof m !== 'string' || typeof s !== 'string' || typeof v !== 'string' || typeof p !== 'string') return [];
  const k = createHash('sha256').update(`${v}\n${m}\n${s.split('\n', 1)[0]}`).digest('hex').slice(0, 8);
  const lines = [`[client] k=${k} v=${logText(v, 20, false)} ua=${uaFamily(ua)} p=${logText(p, 60, false)} m=${logText(m, 200)}`];
  if (!seen.has(k)) {
    if (seen.size >= CLIENT_ERROR_KEYS) seen.clear();
    seen.add(k);
    lines.push(`[client:stack] k=${k} ${logText(s, 1200)}`);
  }
  return lines;
}

/**
 * The request's Origin against ours (spec v2.15 §4, shared by the API and /ws since SPEC-ws-hardening §6.1): true when it
 * is BASE_URL's origin or names the request's own host (dev through the Vite proxy); false when foreign; null = no Origin.
 */
export function sameOrigin(req: IncomingMessage, ours: string): boolean | null {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || origin === 'null') return null;
  if (origin === ours) return true;
  try {
    return !!req.headers.host && new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * SPEC-ws-hardening §6.2: the client IP. trustProxy = trusted proxies in front; X-Forwarded-For is read only when the socket
 * peer is loopback or a Unix socket (no address) — then the Nth entry from the right (the leftmost when there are fewer).
 */
export function clientIp(req: Pick<IncomingMessage, 'headers' | 'socket'>, trustProxy: number): string | null {
  const peer = req.socket.remoteAddress;
  if (trustProxy > 0 && (peer === undefined || LOOPBACK.has(peer))) {
    const xff = req.headers['x-forwarded-for'];
    const list = (Array.isArray(xff) ? xff.join(',') : (xff ?? '')).split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) return list[Math.max(0, list.length - trustProxy)]!;
  }
  return peer ?? null;
}

/** The account system over the match database (null db = MATCH_DB=0: disabled). */
export function createAuth(db: DatabaseSync | null, opts: AuthOptions): Auth {
  return new Auth(db, opts);
}

