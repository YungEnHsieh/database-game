/**
 * Accounts (spec v2.15 §3–§5): guest and full users, provider identities,
 * handles (unique case-insensitively, renames paid in gems) and soft deletion.
 */
import { randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { GUEST_HANDLE_HEX, GUEST_HANDLE_PREFIX, arenaOfTrophies, parseAccountSettings, validateHandle, type AccountSettings, type HandleUnavailable } from '@typewizard/shared';
import type { ProviderId } from './config.js';
import type { Profile } from './providers.js';
import { inTransaction } from '../db/store.js';
import { RATING_START } from '../rating.js';
import { NameFilter } from './nameFilter.js';

export interface User {
  id: number;
  kind: 'guest' | 'full';
  handle: string | null;
  handleChangedAt: string | null;
  email: string | null;
  avatarUrl: string | null;
  createdAt: string;
  lastSeenAt: string;
  deletedAt: string | null;
  bannedUntil: string | null;
  /** v2.16: career xp (0 before migration 003 ran). */
  xp: number;
  /** v2.28: hidden rating (1000 before migration 007 ran); server only, never in an API response. */
  rating: number;
  /** docs/SPEC-trophies.md: the visible trophies and the arena shown (0 / 1 before migration 027 ran). */
  trophies: number;
  arena: number;
  rankShields: number;
  /** docs/SPEC-ranked-season.md §3.1: when it last took a season's starting trophies / saw the season dialog (null: never). */
  seasonPlacedAt: string | null;
  seasonSeenAt: string | null;
  /** docs/SPEC-account-settings.md: `users.settings` (only the known keys). */
  settings: AccountSettings;
}

export interface Identity {
  id: number;
  userId: number;
  provider: ProviderId;
  providerUserId: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
  lastLoginAt: string;
}

type Row = Record<string, unknown>;
const iso = (now: number) => new Date(now).toISOString();

function toUser(r: Row): User {
  return {
    id: Number(r.id),
    kind: r.kind as User['kind'],
    handle: (r.handle as string | null) ?? null,
    handleChangedAt: (r.handle_changed_at as string | null) ?? null,
    email: (r.email as string | null) ?? null,
    avatarUrl: (r.avatar_url as string | null) ?? null,
    createdAt: r.created_at as string,
    lastSeenAt: r.last_seen_at as string,
    deletedAt: (r.deleted_at as string | null) ?? null,
    bannedUntil: (r.banned_until as string | null) ?? null,
    xp: Number(r.xp ?? 0),
    rating: Number(r.rating ?? 1000),
    trophies: Number(r.trophies ?? 0),
    // docs/SPEC-rank-division-countdown.md §3: the rank is the trophies' (users.arena is written but never read)
    arena: arenaOfTrophies(Number(r.trophies ?? 0)),
    rankShields: Number(r.rank_shields ?? 0),
    seasonPlacedAt: (r.season_placed_at as string | null) ?? null,
    seasonSeenAt: (r.season_seen_at as string | null) ?? null,
    settings: settingsOf(r.settings),
  };
}

function settingsOf(raw: unknown): AccountSettings {
  try {
    return parseAccountSettings(JSON.parse(String(raw ?? '{}'))) ?? {};
  } catch {
    return {};
  }
}

function toIdentity(r: Row): Identity {
  return {
    id: Number(r.id),
    userId: Number(r.user_id),
    provider: r.provider as ProviderId,
    providerUserId: r.provider_user_id as string,
    email: (r.email as string | null) ?? null,
    displayName: (r.display_name as string | null) ?? null,
    avatarUrl: (r.avatar_url as string | null) ?? null,
    createdAt: r.created_at as string,
    lastLoginAt: r.last_login_at as string,
  };
}

/** Deleted, or banned until a time still in the future (§8.9). */
export function blocked(u: User, now = Date.now()): boolean {
  return u.deletedAt !== null || (u.bannedUntil !== null && Date.parse(u.bannedUntil) > now);
}

export type SetHandleResult =
  | { ok: true; old: string | null }
  | { ok: false; error: 'guest' | HandleUnavailable | 'closed' };

/** The unique index on handle said no (a race for the same name): rolls the rename back. */
class TakenRace extends Error {}

/** `Guest_XXXXXX` (GUEST_HANDLE_HEX = 6 random hex digits, SPEC-launch-fixes §1.2): a guest account's name, and (SPEC-ws-hardening §4) a cookie-less connection's nick. */
export function guestName(): string {
  return GUEST_HANDLE_PREFIX + randomInt(16 ** GUEST_HANDLE_HEX).toString(16).toUpperCase().padStart(GUEST_HANDLE_HEX, '0');
}

export class Users {
  constructor(
    private readonly db: DatabaseSync,
    /** SPEC-name-moderation §1.3: checked by setHandle after validateHandle (default: nothing blocked). */
    private readonly names: NameFilter = NameFilter.none,
  ) {}

  get(id: number): User | null {
    const r = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
    return r ? toUser(r) : null;
  }

  /** docs/SPEC-account-settings.md §1.2: merge `s` (already validated) into `users.settings`; null = no such user. */
  patchSettings(id: number, s: AccountSettings): AccountSettings | null {
    const r = this.db.prepare('UPDATE users SET settings = json_patch(settings, ?) WHERE id = ? RETURNING settings').get(JSON.stringify(s), id) as Row | undefined;
    return r ? settingsOf(r.settings) : null;
  }

  /** SPEC-guest-name-and-pages §1.1: a guest is named `Guest_XXXXXX` (6 random hex digits, SPEC-launch-fixes §1.2); the unique index on handle decides collisions. */
  createGuest(now = Date.now()): User {
    const ins = this.db.prepare("INSERT INTO users (kind, handle, created_at, last_seen_at, rating) VALUES ('guest', ?, ?, ?, ?) RETURNING *");
    for (let tries = 0; ; tries++) {
      const handle = guestName();
      try {
        return toUser(ins.get(handle, iso(now), iso(now), RATING_START) as Row);
      } catch (e) {
        if (tries >= 8 || !/UNIQUE/.test(String(e))) throw e;
      }
    }
  }

  findByIdentity(provider: ProviderId, pid: string): { user: User; identity: Identity } | null {
    const i = this.db.prepare('SELECT * FROM auth_identities WHERE provider = ? AND provider_user_id = ?').get(provider, pid) as Row | undefined;
    if (!i) return null;
    const u = this.get(Number(i.user_id));
    return u ? { user: u, identity: toIdentity(i) } : null;
  }

  identities(userId: number): Identity[] {
    return (this.db.prepare('SELECT * FROM auth_identities WHERE user_id = ? ORDER BY id').all(userId) as Row[]).map(toIdentity);
  }

  /** New full account (handle NULL until the player picks one) with its first identity. */
  createFull(provider: ProviderId, p: Profile, now = Date.now()): User {
    return inTransaction(this.db, () => {
      const r = this.db
        .prepare("INSERT INTO users (kind, email, email_verified, avatar_url, created_at, last_seen_at, rating) VALUES ('full', ?, ?, ?, ?, ?, ?) RETURNING *")
        .get(p.email, p.emailVerified ? 1 : 0, p.avatarUrl, iso(now), iso(now), RATING_START) as Row;
      this.insertIdentity(Number(r.id), provider, p, now);
      return toUser(r);
    });
  }

  attachIdentity(userId: number, provider: ProviderId, p: Profile, now = Date.now()): Identity {
    return this.insertIdentity(userId, provider, p, now);
  }

  /** The guest becomes a full account: same user id, so its matches stay its own; the Guest_XXXX name is dropped (the handle card follows). */
  upgradeGuest(userId: number, provider: ProviderId, p: Profile, now = Date.now()): User {
    return inTransaction(this.db, () => {
      this.db
        .prepare("UPDATE users SET kind = 'full', handle = NULL, email = ?, email_verified = ?, avatar_url = ?, last_seen_at = ? WHERE id = ? AND kind = 'guest'")
        .run(p.email, p.emailVerified ? 1 : 0, p.avatarUrl, iso(now), userId);
      this.insertIdentity(userId, provider, p, now);
      return this.get(userId)!;
    });
  }

  /** A returning login: refresh the identity's profile copy. */
  touchIdentity(identityId: number, p: Profile, now = Date.now()): void {
    this.db
      .prepare('UPDATE auth_identities SET email = ?, display_name = ?, avatar_url = ?, last_login_at = ? WHERE id = ?')
      .run(p.email, p.displayName, p.avatarUrl, iso(now), identityId);
  }

  private insertIdentity(userId: number, provider: ProviderId, p: Profile, now: number): Identity {
    const r = this.db
      .prepare(
        `INSERT INTO auth_identities (user_id, provider, provider_user_id, email, display_name, avatar_url, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(userId, provider, p.providerUserId, p.email, p.displayName, p.avatarUrl, iso(now), iso(now)) as Row;
    return toIdentity(r);
  }

  /** Is `handle` free (case-insensitively) for `selfId`? */
  handleTaken(handle: string, selfId: number | null = null): boolean {
    const r = this.db.prepare('SELECT id FROM users WHERE handle = ? COLLATE NOCASE').get(handle) as Row | undefined;
    return !!r && Number(r.id) !== selfId;
  }

  /**
   * SPEC-settings-page §1.5, one BEGIN IMMEDIATE transaction: validation + uniqueness; the first handle and a case-only
   * change are free. docs/SPEC-shop-wizard-redo.md §3: every other change is closed for now ('closed', no gems looked at or taken).
   */
  setHandle(userId: number, handle: string, now = Date.now()): SetHandleResult {
    try {
      return inTransaction(this.db, (): SetHandleResult => {
        const u = this.get(userId);
        if (!u || u.kind !== 'full') return { ok: false, error: 'guest' };
        const bad = validateHandle(handle);
        if (bad) return { ok: false, error: bad };
        if (this.names.blocked(handle)) return { ok: false, error: 'blocked' };
        if (u.handle === handle) return { ok: true, old: u.handle };
        const rename = (sql: string, ...args: (string | number)[]) => {
          try {
            this.db.prepare(sql).run(...args);
          } catch (err) {
            if (/UNIQUE/i.test(String(err))) throw new TakenRace();
            throw err;
          }
        };
        if (u.handle !== null && u.handle.toLowerCase() === handle.toLowerCase()) {
          rename('UPDATE users SET handle = ? WHERE id = ?', handle, userId);
          return { ok: true, old: u.handle };
        }
        if (u.handle !== null) return { ok: false, error: 'closed' };
        if (this.handleTaken(handle, userId)) return { ok: false, error: 'taken' };
        rename('UPDATE users SET handle = ?, handle_changed_at = ? WHERE id = ?', handle, iso(now), userId);
        return { ok: true, old: u.handle };
      });
    } catch (err) {
      // Lost a race for the same name: the partial unique index said no, the charge rolled back with it.
      if (err instanceof TakenRace) return { ok: false, error: 'taken' };
      throw err;
    }
  }

  /** Removes an identity; a full account keeps at least one. */
  unlink(userId: number, identityId: number): 'ok' | 'not_found' | 'last_identity' {
    const ids = this.identities(userId);
    const target = ids.find((i) => i.id === identityId);
    if (!target) return 'not_found';
    if (ids.length <= 1) return 'last_identity';
    this.db.prepare('DELETE FROM auth_identities WHERE id = ? AND user_id = ?').run(identityId, userId);
    return 'ok';
  }

  /**
   * Soft delete: handle released, personal fields cleared, identities removed,
   * sessions revoked, matches kept but anonymised (match_players.user_id NULL; docs/SPEC-pve-entrance.md §1.7: dungeon
   * runs too, dungeon_runs.user_id NULL; the account's dungeon progress goes with it; docs/SPEC-pve-grimoire.md: and its
   * grimoire words).
   */
  softDelete(userId: number, now = Date.now()): void {
    inTransaction(this.db, () => {
      this.db
        .prepare("UPDATE users SET deleted_at = ?, handle = NULL, email = NULL, email_verified = 0, avatar_url = NULL, settings = '{}' WHERE id = ?")
        .run(iso(now), userId);
      this.db.prepare('DELETE FROM auth_identities WHERE user_id = ?').run(userId);
      this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(iso(now), userId);
      // docs/SPEC-ip-retention.md §1.4: the account's raw IPs go at once (the rows and their ip_hash stay).
      this.db.prepare('UPDATE auth_events SET ip = NULL WHERE user_id = ? AND ip IS NOT NULL').run(userId);
      this.db.prepare('UPDATE sessions SET ip = NULL WHERE user_id = ? AND ip IS NOT NULL').run(userId);
      this.db.prepare('UPDATE match_players SET user_id = NULL WHERE user_id = ?').run(userId);
      this.db.prepare('UPDATE dungeon_runs SET user_id = NULL WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM dungeon_progress WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM dungeon_words WHERE user_id = ?').run(userId);
      // v2.30: the account's mail goes with it (messages by ON DELETE CASCADE).
      this.db.prepare('DELETE FROM mail_threads WHERE user_id = ?').run(userId);
      // SPEC-word-lists §1.1: and its saved word lists.
      this.db.prepare('DELETE FROM word_lists WHERE user_id = ?').run(userId);
    });
  }

  touch(userId: number, now = Date.now()): void {
    this.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(iso(now), userId);
  }
}
