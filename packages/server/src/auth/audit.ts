/**
 * Auth audit log (spec v2.15 §4): one `auth_events` row per guest creation,
 * login, logout, link / unlink, handle change, upgrade, deletion or refusal.
 * No FK to users: the rows outlive a deleted account.
 */
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

export type AuditType = 'guest' | 'login' | 'logout' | 'link' | 'unlink' | 'handle' | 'upgrade' | 'delete' | 'denied';

/** sha256(AUTH_SECRET + ip), first 16 hex (the raw clientIp() string; docs/SPEC-ip-retention.md §1.2: unchanged). */
export function ipHash(secret: Buffer, ip: string | null | undefined): string | null {
  if (!ip) return null;
  return createHash('sha256').update(secret).update(ip).digest('hex').slice(0, 16);
}

/**
 * docs/SPEC-ip-retention.md §1.2: the raw IP as stored in `auth_events.ip` / `sessions.ip` — a leading `::ffff:` dropped,
 * anything net.isIP() rejects → null. Never returned by an API, never logged.
 */
export function storedIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return isIP(v) === 0 ? null : v;
}

/** docs/SPEC-ip-retention.md §1.3: raw IPs are kept this long, then set to NULL (the rows and their ip_hash stay). */
export const IP_KEEP_DAYS = 90;
const DAY_MS = 86_400_000;

/** §1.3: NULLs `auth_events.ip` / `sessions.ip` older than 90 days (startup + daily); returns how many rows changed. */
export function purgeIps(db: DatabaseSync, now: number): number {
  const cutoff = new Date(now - IP_KEEP_DAYS * DAY_MS).toISOString();
  const a = db.prepare('UPDATE auth_events SET ip = NULL WHERE ip IS NOT NULL AND at < ?').run(cutoff).changes;
  const s = db.prepare('UPDATE sessions SET ip = NULL WHERE ip IS NOT NULL AND created_at < ?').run(cutoff).changes;
  return Number(a) + Number(s);
}

export interface AuditInfo {
  userId?: number | null;
  provider?: string | null;
  /** Already hashed (ipHash). */
  ip?: string | null;
  /** docs/SPEC-ip-retention.md §1.2: the raw clientIp() result (normalised by storedIp before writing). */
  ipRaw?: string | null;
  ua?: string | null;
  detail?: string | null;
}

export class Audit {
  private readonly st: StatementSync;
  constructor(db: DatabaseSync) {
    this.st = db.prepare('INSERT INTO auth_events (user_id, type, provider, at, ip_hash, ip, user_agent, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  }

  /** §1.4: a `delete` row never carries the raw IP. */
  log(type: AuditType, i: AuditInfo = {}, now = Date.now()): void {
    const ip = type === 'delete' ? null : storedIp(i.ipRaw);
    this.st.run(i.userId ?? null, type, i.provider ?? null, new Date(now).toISOString(), i.ip ?? null, ip, i.ua?.slice(0, 300) ?? null, i.detail?.slice(0, 200) ?? null);
  }
}
