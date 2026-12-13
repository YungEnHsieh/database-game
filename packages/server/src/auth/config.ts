/**
 * Account-system settings (spec v2.15 §2), read once from the environment
 * (`node --env-file-if-exists=.env` loads `.env`; no dotenv).
 */
import { randomBytes } from 'node:crypto';

export const PROVIDER_IDS = ['google', 'discord'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ProviderCredentials {
  clientId: string;
  clientSecret: string;
}

export interface AuthConfig {
  /** Public origin + optional path prefix, no trailing slash (redirect URIs hang off it). */
  baseUrl: string;
  /** Cookies get `Secure` (BASE_URL is https). */
  secure: boolean;
  sessionDays: number;
  /**
   * SPEC-ws-hardening §6.2: TRUST_PROXY = how many trusted proxies are in front (0: the socket address). With N ≥ 1 the
   * client IP is the Nth X-Forwarded-For entry from the right, and only when the socket peer is loopback / a Unix socket.
   */
  trustProxy: number;
  /** HMAC key of the state cookie and salt of ip_hash. */
  secret: Buffer;
  /** Enabled providers (both id and secret set), in display order. */
  credentials: Partial<Record<ProviderId, ProviderCredentials>>;
  /** v2.30: ADMIN_USER_IDS — users.id of the full accounts that answer mail (GM). Ids never change; handles do. */
  adminUserIds: Set<number>;
  /** docs/SPEC-ref-tracking.md §1.5: GROWTH_TOKEN — the bearer token of GET /api/growth/funnel (null: the endpoint is 404). */
  growthToken: string | null;
  /**
   * docs/SPEC-embed-crazygames.md §1.2: EMBED_ANCESTORS — the origins allowed to frame us (added after `'self'` in
   * `frame-ancestors`). Empty: the header stays `frame-ancestors 'self'` and the partitioned session cookie (§1.3) is off.
   */
  embedAncestors: readonly string[];
}

type Env = Record<string, string | undefined>;

function parseSecret(raw: string | undefined): Buffer | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0) return Buffer.from(s, 'hex');
  return Buffer.from(s, /^[A-Za-z0-9+/_-]+=*$/.test(s) ? 'base64' : 'utf8');
}

/** `warn`: complain about a missing / short AUTH_SECRET (off when the account system is disabled). */
export function loadAuthConfig(env: Env = process.env, port = Number(env.PORT ?? 8090), warn = true): AuthConfig {
  const baseUrl = (env.BASE_URL?.trim() || `http://localhost:${port}`).replace(/\/+$/, '');
  let secret = parseSecret(env.AUTH_SECRET);
  if (!secret || secret.length < 32) {
    // SPEC-ws-hardening §7: the ip_hash salt must survive restarts in production, accounts or not.
    if (env.NODE_ENV === 'production') throw new Error('AUTH_SECRET must be set (≥ 32 bytes) in production — generate one with: openssl rand -base64 48');
    if (!warn) {
      /* accounts off: nothing signed with it matters */
    } else if (secret) console.warn('AUTH_SECRET is shorter than 32 bytes — using a random one for this run instead.');
    else console.warn('AUTH_SECRET is not set — generated a random one for this run (OAuth logins in progress fail after a restart; sessions are not affected).');
    secret = randomBytes(32);
  }
  const credentials: AuthConfig['credentials'] = {};
  for (const p of PROVIDER_IDS) {
    const id = env[`OAUTH_${p.toUpperCase()}_CLIENT_ID`]?.trim();
    const sec = env[`OAUTH_${p.toUpperCase()}_CLIENT_SECRET`]?.trim();
    if (id && sec) credentials[p] = { clientId: id, clientSecret: sec };
  }
  const days = Number(env.SESSION_DAYS);
  return {
    baseUrl,
    secure: baseUrl.startsWith('https:'),
    sessionDays: Number.isFinite(days) && days > 0 ? days : 30,
    trustProxy: Math.max(0, Math.floor(Number(env.TRUST_PROXY) || 0)),
    secret,
    credentials,
    adminUserIds: new Set((env.ADMIN_USER_IDS ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)),
    growthToken: env.GROWTH_TOKEN?.trim() || null,
    embedAncestors: parseEmbedAncestors(env.EMBED_ANCESTORS),
  };
}

/** docs/SPEC-embed-crazygames.md §1.2: one EMBED_ANCESTORS entry — https:// or capacitor://, an optional `*.`, a host; no path, no port. */
const ANCESTOR = /^(https|capacitor):\/\/(\*\.)?[a-z0-9.-]+$/;

/**
 * docs/SPEC-embed-crazygames.md §1.2: EMBED_ANCESTORS, whitespace-separated. One entry that does not match (`*`, `http:`,
 * a path or a port) → the whole list is ignored (as if unset) with a one-line warning.
 */
export function parseEmbedAncestors(raw: string | undefined, warn: (line: string) => void = console.warn): string[] {
  const list = (raw ?? '').split(/\s+/).filter(Boolean);
  const bad = list.find((a) => !ANCESTOR.test(a));
  if (bad === undefined) return list;
  warn(`EMBED_ANCESTORS: ${JSON.stringify(bad.slice(0, 100))} is not https://host or capacitor://host — embedding stays off.`);
  return [];
}

/** v2.30 §3: a GM = a full account whose users.id is in ADMIN_USER_IDS (a guest's id dies with its cookie, so guests never count). */
export function isAdmin(cfg: AuthConfig, u: { id: number; kind: string }): boolean {
  return u.kind === 'full' && cfg.adminUserIds.has(u.id);
}

/** Enabled providers (both env vars set). */
export function providers(cfg: AuthConfig): ProviderId[] {
  return PROVIDER_IDS.filter((p) => cfg.credentials[p]);
}

export function baseUrl(cfg: AuthConfig): string {
  return cfg.baseUrl;
}

export function secure(cfg: AuthConfig): boolean {
  return cfg.secure;
}

export function redirectUri(cfg: AuthConfig, p: ProviderId): string {
  return `${cfg.baseUrl}/api/auth/callback/${p}`;
}
