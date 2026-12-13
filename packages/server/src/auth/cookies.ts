/**
 * Cookies (spec v2.15 §4): `tw_session` (the opaque session token) and
 * `tw_oauth` (state + PKCE verifier + intent + return path of one OAuth round
 * trip, HMAC-SHA256 signed, 5 minutes). Both HttpOnly, SameSite=Lax — except docs/SPEC-embed-crazygames.md §1.3: a
 * `tw_session` issued to (or cleared for) the page embedded on CrazyGames is `HttpOnly; Secure; SameSite=None; Partitioned`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AuthConfig, ProviderId } from './config.js';

export const SESSION_COOKIE = 'tw_session';
export const OAUTH_COOKIE = 'tw_oauth';
export const OAUTH_MAX_AGE_S = 300;

export function parseCookies(header: string | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || Object.hasOwn(out, k)) continue;
    let v = part.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export interface CookieOptions {
  maxAge: number;
  path: string;
  secure: boolean;
  /** docs/SPEC-embed-crazygames.md §1.3: CHIPS — `Secure; SameSite=None; Partitioned` (only ever set together with `secure`). */
  partitioned?: boolean;
}

export function serializeCookie(name: string, value: string, o: CookieOptions): string {
  const head = [`${name}=${encodeURIComponent(value)}`, `Max-Age=${Math.max(0, Math.floor(o.maxAge))}`, `Path=${o.path}`, 'HttpOnly'];
  if (o.partitioned) return [...head, 'Secure', 'SameSite=None', 'Partitioned'].join('; ');
  return [...head, 'SameSite=Lax', ...(o.secure ? ['Secure'] : [])].join('; ');
}

/**
 * docs/SPEC-embed-crazygames.md §1.3: the session cookie is partitioned when EMBED_ANCESTORS is set, the cookie is
 * `Secure` (BASE_URL is https) and the request carries `x-tw-embed: crazygames` (decided per request; nothing is stored).
 */
export function embeddedRequest(cfg: AuthConfig, embedHeader: string | string[] | undefined): boolean {
  return cfg.embedAncestors.length > 0 && cfg.secure && embedHeader === 'crazygames';
}

export function sessionCookie(cfg: AuthConfig, token: string, partitioned = false): string {
  return serializeCookie(SESSION_COOKIE, token, { maxAge: cfg.sessionDays * 86_400, path: '/', secure: cfg.secure, partitioned });
}

export function clearSessionCookie(cfg: AuthConfig, partitioned = false): string {
  return serializeCookie(SESSION_COOKIE, '', { maxAge: 0, path: '/', secure: cfg.secure, partitioned });
}

export type OAuthIntent = 'login' | 'link' | 'upgrade';

export interface OAuthState {
  provider: ProviderId;
  state: string;
  verifier: string;
  intent: OAuthIntent;
  returnTo: string;
  /** The session user the intent was decided for (link / upgrade), else null. */
  uid: number | null;
  /** Issue time (ms): the cookie is refused after OAUTH_MAX_AGE_S even if the browser kept it. */
  iat: number;
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

function mac(cfg: AuthConfig, payload: string): Buffer {
  return createHmac('sha256', cfg.secret).update(payload).digest();
}

export function oauthCookie(cfg: AuthConfig, s: OAuthState): string {
  // provider.state.verifier.intent.returnTo (+ uid, iat), base64url JSON, then the HMAC.
  const payload = b64(JSON.stringify([s.provider, s.state, s.verifier, s.intent, s.returnTo, s.uid, s.iat]));
  const value = `${payload}.${mac(cfg, payload).toString('base64url')}`;
  return serializeCookie(OAUTH_COOKIE, value, { maxAge: OAUTH_MAX_AGE_S, path: '/api/auth', secure: cfg.secure });
}

export function clearOauthCookie(cfg: AuthConfig): string {
  return serializeCookie(OAUTH_COOKIE, '', { maxAge: 0, path: '/api/auth', secure: cfg.secure });
}

/** The verified state cookie, or null (missing, bad HMAC, malformed or older than 5 minutes). */
export function readOauthCookie(cfg: AuthConfig, cookieHeader: string | undefined, now: number): OAuthState | null {
  const raw = parseCookies(cookieHeader)[OAUTH_COOKIE];
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const sig = Buffer.from(raw.slice(dot + 1), 'base64url');
  const want = mac(cfg, payload);
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
  try {
    const [provider, state, verifier, intent, returnTo, uid, iat] = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as unknown[];
    if (typeof iat !== 'number' || now - iat > OAUTH_MAX_AGE_S * 1000 || now < iat - 60_000) return null;
    if (typeof state !== 'string' || typeof verifier !== 'string' || typeof returnTo !== 'string') return null;
    if (intent !== 'login' && intent !== 'link' && intent !== 'upgrade') return null;
    return { provider: provider as ProviderId, state, verifier, intent, returnTo, uid: typeof uid === 'number' ? uid : null, iat };
  } catch {
    return null;
  }
}
