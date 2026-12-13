/**
 * OAuth providers (spec v2.15 §4), each a thin wrapper over arctic v3. The
 * provider's access token is used once to read the profile and then dropped:
 * nothing from the token response is stored or logged.
 */
import { Discord, Google, decodeIdToken } from 'arctic';
import { type AuthConfig, type ProviderId, providers, redirectUri } from './config.js';

export interface Profile {
  providerUserId: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface Provider {
  id: ProviderId;
  /** Where to send the browser (state + PKCE S256 challenge of `verifier`). */
  authUrl(state: string, verifier: string): URL;
  /** Code → tokens → profile. Throws on any failure. */
  exchange(code: string, verifier: string): Promise<Profile>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

async function getJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`profile request failed: HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** OIDC: the whole profile comes from the id_token claims (no userinfo call). */
export function googleProvider(clientId: string, clientSecret: string, redirect: string): Provider {
  const g = new Google(clientId, clientSecret, redirect);
  return {
    id: 'google',
    authUrl: (state, verifier) => g.createAuthorizationURL(state, verifier, ['openid', 'email', 'profile']),
    async exchange(code, verifier) {
      const tokens = await g.validateAuthorizationCode(code, verifier);
      // The id_token came straight from Google's token endpoint over TLS, so its claims are trusted as is.
      const c = decodeIdToken(tokens.idToken()) as Record<string, unknown>;
      const sub = str(c.sub);
      if (!sub) throw new Error('id_token without sub');
      return {
        providerUserId: sub,
        email: str(c.email),
        emailVerified: c.email_verified === true || c.email_verified === 'true',
        displayName: str(c.name),
        avatarUrl: str(c.picture),
      };
    },
  };
}

export function discordProvider(clientId: string, clientSecret: string, redirect: string): Provider {
  const d = new Discord(clientId, clientSecret, redirect);
  return {
    id: 'discord',
    authUrl: (state, verifier) => d.createAuthorizationURL(state, verifier, ['identify', 'email']),
    async exchange(code, verifier) {
      const tokens = await d.validateAuthorizationCode(code, verifier);
      const u = await getJson('https://discord.com/api/users/@me', tokens.accessToken());
      const id = str(u.id);
      if (!id) throw new Error('discord user without id');
      const avatar = str(u.avatar);
      return {
        providerUserId: id,
        email: str(u.email),
        emailVerified: u.verified === true,
        displayName: str(u.global_name) ?? str(u.username),
        avatarUrl: avatar ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png?size=128` : null,
      };
    },
  };
}

/** The providers enabled by the environment. */
export function buildProviders(cfg: AuthConfig): Map<ProviderId, Provider> {
  const out = new Map<ProviderId, Provider>();
  for (const p of providers(cfg)) {
    const c = cfg.credentials[p]!;
    const make = p === 'google' ? googleProvider : discordProvider;
    out.set(p, make(c.clientId, c.clientSecret, redirectUri(cfg, p)));
  }
  return out;
}

const clip = (v: string | null, n: number): string | null => (v === null ? null : v.slice(0, n) || null);

/** §8.8: every profile field truncated, avatar only over https. */
export function sanitizeProfile(p: Profile): Profile {
  const email = clip(p.email?.trim() ?? null, 254);
  let avatar = clip(p.avatarUrl, 512);
  if (avatar !== null) {
    try {
      if (new URL(avatar).protocol !== 'https:') avatar = null;
    } catch {
      avatar = null;
    }
  }
  return {
    providerUserId: String(p.providerUserId).slice(0, 128),
    email,
    emailVerified: email !== null && p.emailVerified,
    displayName: clip(p.displayName?.trim() ?? null, 64),
    avatarUrl: avatar,
  };
}

/**
 * Test double (spec §10): `authUrl` points at a fake host; `exchange(code)`
 * returns `profiles[code]`, and fails when the verifier is not the one from authUrl.
 */
export class FakeProvider implements Provider {
  readonly verifiers = new Set<string>();
  constructor(
    readonly id: ProviderId,
    readonly profiles: Record<string, Profile> = {},
  ) {}

  authUrl(state: string, verifier: string): URL {
    this.verifiers.add(verifier);
    const u = new URL(`https://fake-${this.id}.invalid/authorize`);
    u.searchParams.set('state', state);
    return u;
  }

  async exchange(code: string, verifier: string): Promise<Profile> {
    if (!this.verifiers.has(verifier)) throw new Error('fake: wrong PKCE verifier');
    const p = this.profiles[code];
    if (!p) throw new Error('fake: unknown code');
    return p;
  }
}
