/**
 * Opaque sessions (spec v2.15 §4, §8.2): a 32-byte random token lives only in
 * the `tw_session` cookie; the DB keeps sha256(token) as the primary key, so a
 * lookup is a plain PK query (no timing side channel to guard). Sliding expiry,
 * written at most once a day per session.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { storedIp } from './audit.js';
import { parseCookies, SESSION_COOKIE } from './cookies.js';
import { blocked, type User, Users } from './users.js';

export interface Session {
  id: string;
  userId: number;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
  userAgent: string | null;
}

export interface Resolved {
  user: User;
  session: Session;
  /** The expiry slid forward: the caller should re-send the cookie (fresh Max-Age). */
  refreshed: boolean;
  /** The raw token (to re-send the cookie). */
  token: string;
}

const DAY = 86_400_000;
const SLIDE_AFTER_MS = DAY;
const KEEP_DEAD_MS = 7 * DAY;
const iso = (now: number) => new Date(now).toISOString();
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

type Row = Record<string, unknown>;

export class Sessions {
  private readonly users: Users;

  constructor(
    private readonly db: DatabaseSync,
    private readonly days: number,
  ) {
    this.users = new Users(db);
  }

  /** docs/SPEC-ip-retention.md §1.2: `ipRaw` = the raw clientIp() result (stored normalised as `sessions.ip`). */
  create(userId: number, ipHash: string | null, ipRaw: string | null, ua: string | null, now = Date.now()): { token: string; id: string } {
    const token = randomBytes(32).toString('hex');
    const id = tokenHash(token);
    this.db
      .prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, last_used_at, ip_hash, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, iso(now), iso(now + this.days * DAY), iso(now), ipHash, storedIp(ipRaw), ua?.slice(0, 300) ?? null);
    return { token, id };
  }

  /** The live session behind a Cookie header: not revoked, not expired, user neither deleted nor banned. */
  resolve(cookieHeader: string | undefined | null, now = Date.now()): Resolved | null {
    const token = parseCookies(cookieHeader)[SESSION_COOKIE];
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(tokenHash(token)) as Row | undefined;
    if (!r || r.revoked_at !== null || Date.parse(r.expires_at as string) <= now) return null;
    const user = this.users.get(Number(r.user_id));
    if (!user || blocked(user, now)) return null;
    let session: Session = {
      id: r.id as string,
      userId: Number(r.user_id),
      createdAt: r.created_at as string,
      expiresAt: r.expires_at as string,
      lastUsedAt: r.last_used_at as string,
      userAgent: (r.user_agent as string | null) ?? null,
    };
    let refreshed = false;
    if (now - Date.parse(session.lastUsedAt) > SLIDE_AFTER_MS) {
      session = { ...session, lastUsedAt: iso(now), expiresAt: iso(now + this.days * DAY) };
      this.db.prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?').run(session.lastUsedAt, session.expiresAt, session.id);
      refreshed = true;
    }
    return { user, session, refreshed, token };
  }

  revoke(id: string, now = Date.now()): void {
    this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(iso(now), id);
  }

  revokeAll(userId: number, exceptId?: string, now = Date.now()): void {
    this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?').run(iso(now), userId, exceptId ?? '');
  }

  /** Active sessions of a user, newest use first. */
  list(userId: number, now = Date.now()): Session[] {
    const rows = this.db
      .prepare('SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_used_at DESC')
      .all(userId, iso(now)) as Row[];
    return rows.map((r) => ({
      id: r.id as string,
      userId: Number(r.user_id),
      createdAt: r.created_at as string,
      expiresAt: r.expires_at as string,
      lastUsedAt: r.last_used_at as string,
      userAgent: (r.user_agent as string | null) ?? null,
    }));
  }

  /** Deletes rows expired or revoked more than 7 days ago (startup + hourly). */
  cleanup(now = Date.now()): number {
    const cut = iso(now - KEEP_DEAD_MS);
    return Number(this.db.prepare('DELETE FROM sessions WHERE expires_at < ? OR revoked_at < ?').run(cut, cut).changes);
  }
}
