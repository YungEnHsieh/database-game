/**
 * v2.30 mailbox queries (spec v2.30 §1–§2, §7): threads between a player and the GM,
 * system mail to everyone (broadcast), plain-text messages, read marks, coin
 * / gem attachments and their claims, the daily counts and the retention cleanup.
 * docs/SPEC-mail-ops.md: titles and other languages, item attachments, broadcast schedule / eligibility / edit / recall,
 * GM-started threads, reports, claim-all, hiding (delete), GM search and paging, the gm_actions audit log.
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import {
  levelOf,
  type BroadcastState,
  type GmAction,
  type GmActionKind,
  type GmBroadcast,
  type GmMailMessage,
  type GmMailUser,
  type GmOtherThreads,
  type GmReport,
  type GmThreadMatch,
  type GmThreadSummary,
  type GmUserHit,
  type Locale,
  type MailCategory,
  type MailClaim,
  type MailI18n,
  type MailKind,
  type MailSender,
  type MailStatus,
  type MailThread,
  type MailThreadSummary,
  type ReportReason,
} from '@typewizard/shared';
import { ShopQueries } from './shop.js';
import { inTransaction } from './store.js';

type Row = Record<string, unknown>;

/** A closed thread is deleted this long after its last change, a broadcast this long after it expired. */
export const MAIL_KEEP_DAYS = 90;
const DAY = 86_400_000;
/** docs/SPEC-mail-ops.md §1.9: GM list page size; the player's other threads beside an open one. */
export const GM_PAGE = 50;
const GM_OTHERS = 20;

/** What a player message carries besides its text (GM / system messages: all null). */
export interface MailMeta {
  version: string | null;
  userAgent: string | null;
  ipHash: string | null;
}

/** What a GM message may carry (§1.4). */
export interface Attachments {
  coins: number;
  gems: number;
  items: string[];
}
export const NO_ATTACHMENTS: Attachments = { coins: 0, gems: 0, items: [] };

/** A GM text: the default language plus the others (§1.3). */
export interface GmText {
  title: string | null;
  text: string;
  i18n: MailI18n;
}

/** A thread with its owner (null = broadcast). */
export type ThreadRow = MailThread & { userId: number | null; matchId: string | null; targetPid: string | null };

export type ClaimResult = MailClaim | 'not_found' | 'expired' | 'claimed';
export type DeleteResult = number | 'not_found' | 'unclaimed' | 'open';
export type EditResult = { fields: string[] } | 'not_found' | 'recalled' | 'claimed' | 'started';

/** §1.2 edit: what may change (undefined = unchanged). */
export interface BroadcastPatch {
  title?: string | null;
  text?: string;
  i18n?: MailI18n;
  startsAt?: string;
  expiresAt?: string;
  coins?: number;
  gems?: number;
  items?: string[];
  eligibleBefore?: string | null;
}

const FIRST_TEXT = '(SELECT m.text FROM mail_messages m WHERE m.thread_id = t.id ORDER BY m.id LIMIT 1) first_text';
const FIRST_I18N = '(SELECT m.text_i18n FROM mail_messages m WHERE m.thread_id = t.id ORDER BY m.id LIMIT 1) first_i18n';
const TARGET_NAME = '(SELECT p.nick FROM match_players p WHERE p.match_id = t.match_id AND p.pid = t.target_pid) target_name';
const UNREAD_FROM_GM = "(SELECT COUNT(*) FROM mail_messages m WHERE m.thread_id = t.id AND m.sender = 'gm' AND m.read_at IS NULL)";
const BROADCAST_UNREAD = 'NOT EXISTS (SELECT 1 FROM mail_reads r WHERE r.user_id = ?1 AND r.thread_id = t.id)';
/**
 * What ?1 (the user) may see at ?2 (now, ISO) — the one condition the list, the unread and claimable counts, a claim and a read
 * share (docs/SPEC-mail-ops.md §1.2): own tickets not hidden (§1.7), and broadcasts started, not expired, not recalled, for accounts
 * created by `eligible_before` (NULL: any), not deleted by this player.
 */
const VISIBLE = `((t.user_id = ?1 AND t.player_hidden_at IS NULL)
  OR (t.kind = 'broadcast' AND t.starts_at <= ?2 AND t.expires_at > ?2 AND t.recalled_at IS NULL
      AND (t.eligible_before IS NULL OR t.eligible_before >= (SELECT u.created_at FROM users u WHERE u.id = ?1))
      AND NOT EXISTS (SELECT 1 FROM mail_reads h WHERE h.user_id = ?1 AND h.thread_id = t.id AND h.hidden = 1)))`;
/** A message of `t` with something ?1 has not claimed. */
const UNCLAIMED = '(m.coins > 0 OR m.gems > 0 OR m.items IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM mail_claims c WHERE c.user_id = ?1 AND c.message_id = m.id)';
const THREAD_CLAIMABLE = `(SELECT COUNT(*) FROM mail_messages m WHERE m.thread_id = t.id AND ${UNCLAIMED}) claimable`;
/** §1.12 the list's attachment marker: messages that ever carried something, and the coins / items still to claim. */
const THREAD_GIFT = `(SELECT COUNT(*) FROM mail_messages m WHERE m.thread_id = t.id AND (m.coins > 0 OR m.gems > 0 OR m.items IS NOT NULL)) gifts,
  (SELECT COALESCE(SUM(m.coins), 0) FROM mail_messages m WHERE m.thread_id = t.id AND ${UNCLAIMED}) gift_coins,
  (SELECT COALESCE(SUM(json_array_length(m.items)), 0) FROM mail_messages m WHERE m.thread_id = t.id AND m.items IS NOT NULL AND ${UNCLAIMED}) gift_items`;

function parseJson<T>(s: unknown, dflt: T): T {
  if (typeof s !== 'string') return dflt;
  try {
    return JSON.parse(s) as T;
  } catch {
    return dflt;
  }
}

/** `{ lang: value }` JSON → the reader's language, else the default (§1.3). */
function pick(dflt: string | null, i18n: unknown, lang: Locale | null): string | null {
  if (!lang) return dflt;
  const m = parseJson<Record<string, string>>(i18n, {});
  return typeof m[lang] === 'string' ? m[lang] : dflt;
}

/** MailI18n → the two columns' JSON (NULL when empty). */
function splitI18n(i18n: MailI18n): { title: string | null; text: string | null } {
  const titles: Record<string, string> = {};
  const texts: Record<string, string> = {};
  for (const [k, v] of Object.entries(i18n)) {
    if (!v) continue;
    texts[k] = v.text;
    if (v.title) titles[k] = v.title;
  }
  return { title: Object.keys(titles).length ? JSON.stringify(titles) : null, text: Object.keys(texts).length ? JSON.stringify(texts) : null };
}

function joinI18n(titleJson: unknown, textJson: unknown): MailI18n {
  const titles = parseJson<Record<string, string>>(titleJson, {});
  const texts = parseJson<Record<string, string>>(textJson, {});
  const out: MailI18n = {};
  for (const k of Object.keys(texts) as Locale[]) out[k] = titles[k] ? { title: titles[k], text: texts[k]! } : { text: texts[k]! };
  return out;
}

const itemsJson = (items: string[]): string | null => (items.length ? JSON.stringify(items) : null);
const itemsOf = (s: unknown): string[] => parseJson<string[]>(s, []);

function toThread(r: Row, lang: Locale | null): ThreadRow {
  const t: ThreadRow = {
    id: Number(r.id),
    userId: r.user_id === null ? null : Number(r.user_id),
    kind: r.kind as MailKind,
    category: r.category as MailCategory,
    status: r.status as MailStatus,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    expiresAt: (r.expires_at as string | null) ?? null,
    title: pick((r.title as string | null) ?? null, r.title_i18n, lang),
    matchId: (r.match_id as string | null) ?? null,
    targetPid: (r.target_pid as string | null) ?? null,
  };
  if (r.category === 'report') {
    t.reason = r.reason as ReportReason;
    t.match = { id: r.match_id as string, name: (r.target_name as string | null) ?? '' };
  }
  return t;
}

/** The API thread (no owner, no raw report columns). */
export function publicThread(t: ThreadRow): MailThread {
  const { userId: _u, matchId: _m, targetPid: _p, ...rest } = t;
  return rest;
}

function toSummary(r: Row, lang: Locale | null): MailThreadSummary {
  const preview = Array.from(pick((r.first_text as string | null) ?? '', r.first_i18n, lang) ?? '')
    .slice(0, 60)
    .join('');
  const s: MailThreadSummary = { ...publicThread(toThread(r, lang)), preview, unread: Number(r.unread) };
  if (r.claimable !== undefined) s.claimable = Number(r.claimable);
  if (Number(r.gifts ?? 0) > 0) s.gift = { coins: Number(r.gift_coins), items: Number(r.gift_items) };
  return s;
}

function toUser(r: Row): GmMailUser {
  return { id: Number(r.uid), kind: r.ukind as GmMailUser['kind'], handle: (r.handle as string | null) ?? null, level: levelOf(Number(r.xp ?? 0)) };
}

/** A GM's view of an account (search hit, report block, thread author). */
const toHit = (r: Row): GmUserHit => ({ ...toUser(r), createdAt: r.created_at as string, bannedUntil: (r.banned_until as string | null) ?? null });

/** A LIKE prefix pattern for `q` (its % _ \ taken literally). */
const prefix = (q: string) => `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function broadcastState(r: Row, now: string): BroadcastState {
  if (r.recalled_at) return 'recalled';
  if ((r.expires_at as string) <= now) return 'expired';
  return (r.starts_at as string) > now ? 'scheduled' : 'live';
}

export class MailQueries {
  private readonly st: Record<
    | 'list'
    | 'unread'
    | 'claimable'
    | 'claimableIds'
    | 'thread'
    | 'visibleThread'
    | 'threadUnclaimed'
    | 'messages'
    | 'markRead'
    | 'markBroadcastRead'
    | 'hideBroadcast'
    | 'hideTicket'
    | 'insertThread'
    | 'insertNotice'
    | 'insertReport'
    | 'insertBroadcast'
    | 'insertMessage'
    | 'setStatus'
    | 'bump'
    | 'daily'
    | 'reports'
    | 'reported'
    | 'reporterSeat'
    | 'targetSeat'
    | 'gmList'
    | 'gmNew'
    | 'user'
    | 'users'
    | 'liveUser'
    | 'ban'
    | 'dropHandle'
    | 'others'
    | 'othersCount'
    | 'match'
    | 'seats'
    | 'reporters'
    | 'claimTarget'
    | 'claimed'
    | 'insertClaim'
    | 'broadcastRow'
    | 'broadcasts'
    | 'claimsOf'
    | 'updateBroadcast'
    | 'updateBroadcastMessage'
    | 'recall'
    | 'started'
    | 'audit'
    | 'actions'
    | 'cleanup',
    StatementSync
  >;
  private readonly shop: ShopQueries;

  constructor(readonly db: DatabaseSync) {
    this.shop = new ShopQueries(db);
    this.st = {
      list: db.prepare(
        `SELECT t.*, ${FIRST_TEXT}, ${FIRST_I18N}, ${TARGET_NAME}, ${THREAD_CLAIMABLE}, ${THREAD_GIFT},
           CASE t.kind WHEN 'broadcast' THEN ${BROADCAST_UNREAD} ELSE ${UNREAD_FROM_GM} END unread
         FROM mail_threads t WHERE ${VISIBLE} ORDER BY t.kind = 'broadcast' DESC, t.updated_at DESC, t.id DESC`,
      ),
      unread: db.prepare(`SELECT COALESCE(SUM(CASE t.kind WHEN 'broadcast' THEN ${BROADCAST_UNREAD} ELSE ${UNREAD_FROM_GM} END), 0) n FROM mail_threads t WHERE ${VISIBLE}`),
      claimable: db.prepare(`SELECT COUNT(*) n FROM mail_messages m JOIN mail_threads t ON t.id = m.thread_id WHERE ${UNCLAIMED} AND ${VISIBLE}`),
      claimableIds: db.prepare(`SELECT m.id FROM mail_messages m JOIN mail_threads t ON t.id = m.thread_id WHERE ${UNCLAIMED} AND ${VISIBLE} ORDER BY m.id`),
      thread: db.prepare(`SELECT t.*, ${TARGET_NAME} FROM mail_threads t WHERE t.id = ?`),
      visibleThread: db.prepare(`SELECT t.*, ${TARGET_NAME} FROM mail_threads t WHERE t.id = ?3 AND ${VISIBLE}`),
      threadUnclaimed: db.prepare(`SELECT COUNT(*) n FROM mail_messages m WHERE m.thread_id = ?2 AND ${UNCLAIMED}`),
      messages: db.prepare(
        'SELECT m.*, EXISTS (SELECT 1 FROM mail_claims c WHERE c.message_id = m.id AND c.user_id = ?2) claimed FROM mail_messages m WHERE m.thread_id = ?1 ORDER BY m.id',
      ),
      markRead: db.prepare('UPDATE mail_messages SET read_at = ? WHERE thread_id = ? AND sender = ? AND read_at IS NULL'),
      markBroadcastRead: db.prepare('INSERT OR IGNORE INTO mail_reads (user_id, thread_id, at) VALUES (?, ?, ?)'),
      hideBroadcast: db.prepare('INSERT INTO mail_reads (user_id, thread_id, at, hidden) VALUES (?, ?, ?, 1) ON CONFLICT (user_id, thread_id) DO UPDATE SET hidden = 1'),
      hideTicket: db.prepare('UPDATE mail_threads SET player_hidden_at = ? WHERE id = ?'),
      // docs/SPEC-gm-report-entry.md §2: match_id (as a report's) when the thread is about a match the player sat in
      insertThread: db.prepare("INSERT INTO mail_threads (user_id, category, status, created_at, updated_at, title, match_id) VALUES (?, ?, 'new', ?, ?, ?, ?) RETURNING id"),
      insertNotice: db.prepare(
        "INSERT INTO mail_threads (user_id, category, status, created_at, updated_at, title, title_i18n) VALUES (?, 'notice', 'answered', ?, ?, ?, ?) RETURNING id",
      ),
      insertReport: db.prepare(
        "INSERT INTO mail_threads (user_id, category, status, created_at, updated_at, match_id, target_pid, reason) VALUES (?, 'report', 'new', ?, ?, ?, ?, ?) RETURNING id",
      ),
      insertBroadcast: db.prepare(
        `INSERT INTO mail_threads (user_id, kind, category, status, created_at, updated_at, expires_at, title, title_i18n, starts_at, eligible_before)
         VALUES (NULL, 'broadcast', 'other', 'answered', ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ),
      insertMessage: db.prepare(
        'INSERT INTO mail_messages (thread_id, sender, text, at, version, user_agent, ip_hash, coins, gems, text_i18n, items) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      ),
      setStatus: db.prepare('UPDATE mail_threads SET status = ?, updated_at = ? WHERE id = ?'),
      // §1.7: a new message brings a hidden thread back to the player's list.
      bump: db.prepare('UPDATE mail_threads SET status = ?, updated_at = ?, player_hidden_at = NULL WHERE id = ?'),
      // §1.5: reports and GM-started threads are not the player's 5 threads; a report's own text is not one of the 30 messages.
      daily: db.prepare(
        `SELECT (SELECT COUNT(*) FROM mail_threads WHERE user_id = ?1 AND created_at >= ?2 AND category NOT IN ('report', 'notice')) threads,
           (SELECT COUNT(*) FROM mail_messages m JOIN mail_threads t ON t.id = m.thread_id WHERE t.user_id = ?1 AND m.sender = 'player' AND m.at >= ?2
              AND NOT (t.category = 'report' AND m.id = (SELECT MIN(f.id) FROM mail_messages f WHERE f.thread_id = t.id))) messages`,
      ),
      reports: db.prepare("SELECT COUNT(*) n FROM mail_threads WHERE user_id = ? AND category = 'report' AND created_at >= ?"),
      reported: db.prepare("SELECT 1 FROM mail_threads WHERE user_id = ? AND category = 'report' AND match_id = ? AND target_pid = ?"),
      reporterSeat: db.prepare('SELECT 1 FROM match_players WHERE match_id = ? AND user_id = ?'),
      targetSeat: db.prepare('SELECT 1 FROM match_players WHERE match_id = ?1 AND pid = ?2 AND user_id IS NOT ?3'),
      gmNew: db.prepare("SELECT COUNT(*) n FROM mail_threads WHERE kind = 'ticket' AND status = 'new'"),
      gmList: db.prepare(
        `SELECT t.*, ${FIRST_TEXT}, ${FIRST_I18N}, ${TARGET_NAME},
           (SELECT COUNT(*) FROM mail_messages m WHERE m.thread_id = t.id AND m.sender = 'player' AND m.read_at IS NULL) unread,
           u.id uid, u.kind ukind, u.handle, u.xp
         FROM mail_threads t JOIN users u ON u.id = t.user_id
         WHERE (?1 = 'all' OR t.status = ?1) AND (?2 IS NULL OR t.category = ?2)
           AND (?3 IS NULL OR u.id = ?4 OR u.handle LIKE ?3 ESCAPE '\\')
           AND (?5 IS NULL OR t.updated_at < ?5 OR (t.updated_at = ?5 AND t.id < ?6))
         ORDER BY t.updated_at DESC, t.id DESC LIMIT ${GM_PAGE + 1}`,
      ),
      user: db.prepare('SELECT id uid, kind ukind, handle, xp, created_at, banned_until FROM users WHERE id = ?'),
      users: db.prepare(
        `SELECT id uid, kind ukind, handle, xp, created_at, banned_until FROM users WHERE deleted_at IS NULL AND (id = ?2 OR handle LIKE ?1 ESCAPE '\\')
         ORDER BY id = ?2 DESC, handle, id LIMIT 20`,
      ),
      liveUser: db.prepare('SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL'),
      ban: db.prepare('UPDATE users SET banned_until = ? WHERE id = ?'),
      dropHandle: db.prepare('UPDATE users SET handle = NULL WHERE id = ?'),
      others: db.prepare(`SELECT * FROM mail_threads WHERE user_id = ? AND id <> ? ORDER BY updated_at DESC, id DESC LIMIT ${GM_OTHERS}`),
      othersCount: db.prepare('SELECT COUNT(*) n FROM mail_threads WHERE user_id = ? AND id <> ?'),
      match: db.prepare('SELECT started_at, duration_ms, mode, private FROM matches WHERE id = ?'),
      seats: db.prepare('SELECT pid, nick, weapon, human, user_id FROM match_players WHERE match_id = ? ORDER BY seat'),
      reporters: db.prepare(
        `SELECT COUNT(DISTINCT t.user_id) n FROM mail_threads t JOIN match_players p ON p.match_id = t.match_id AND p.pid = t.target_pid
         WHERE t.category = 'report' AND p.user_id = ? AND t.created_at >= ?`,
      ),
      claimTarget: db.prepare(
        `SELECT m.coins, m.gems, m.items, t.kind, t.expires_at, t.recalled_at, ${VISIBLE} visible FROM mail_messages m JOIN mail_threads t ON t.id = m.thread_id WHERE m.id = ?3`,
      ),
      claimed: db.prepare('SELECT 1 FROM mail_claims WHERE user_id = ? AND message_id = ?'),
      insertClaim: db.prepare('INSERT INTO mail_claims (user_id, message_id, at) VALUES (?, ?, ?)'),
      broadcastRow: db.prepare(
        `SELECT t.*, m.id mid, m.text, m.text_i18n, m.coins, m.gems, m.items, (SELECT COUNT(*) FROM mail_claims c WHERE c.message_id = m.id) claims
         FROM mail_threads t JOIN mail_messages m ON m.thread_id = t.id WHERE t.id = ? AND t.kind = 'broadcast'`,
      ),
      broadcasts: db.prepare(
        `SELECT t.*, m.id mid, m.text, m.text_i18n, m.coins, m.gems, m.items, (SELECT COUNT(*) FROM mail_claims c WHERE c.message_id = m.id) claims
         FROM mail_threads t JOIN mail_messages m ON m.thread_id = t.id WHERE t.kind = 'broadcast' ORDER BY t.id DESC LIMIT 200`,
      ),
      claimsOf: db.prepare('SELECT COUNT(*) n FROM mail_claims c JOIN mail_messages m ON m.id = c.message_id WHERE m.thread_id = ?'),
      updateBroadcast: db.prepare('UPDATE mail_threads SET title = ?, title_i18n = ?, starts_at = ?, updated_at = ?, expires_at = ?, eligible_before = ? WHERE id = ?'),
      updateBroadcastMessage: db.prepare('UPDATE mail_messages SET text = ?, text_i18n = ?, coins = ?, gems = ?, items = ? WHERE thread_id = ?'),
      recall: db.prepare("UPDATE mail_threads SET recalled_at = ? WHERE id = ? AND kind = 'broadcast' AND recalled_at IS NULL"),
      // §1.8: scheduled broadcasts (start later than sent) whose start fell in (?1, ?2].
      started: db.prepare(
        "SELECT COUNT(*) n FROM mail_threads WHERE kind = 'broadcast' AND recalled_at IS NULL AND starts_at > created_at AND starts_at > ?1 AND starts_at <= ?2 AND expires_at > ?2",
      ),
      audit: db.prepare('INSERT INTO gm_actions (gm_id, action, thread_id, message_id, target_user, coins, gems, items, fields, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      // the thread's title and the account's name as they are now (the log itself keeps ids only)
      actions: db.prepare('SELECT a.*, t.title, u.handle FROM gm_actions a LEFT JOIN mail_threads t ON t.id = a.thread_id LEFT JOIN users u ON u.id = a.target_user ORDER BY a.id DESC LIMIT 200'),
      cleanup: db.prepare("DELETE FROM mail_threads WHERE (status = 'closed' AND updated_at < ?1) OR (kind = 'broadcast' AND expires_at < ?1)"),
    };
  }

  // ---------------------------------------------------------------- player

  /** Visible broadcasts first, then the player's own threads; newest change first. */
  list(userId: number, now: string, lang: Locale | null = null): MailThreadSummary[] {
    return (this.st.list.all(userId, now) as Row[]).map((r) => toSummary(r, lang));
  }

  /** GM messages the player has not read yet, plus unread visible broadcasts. */
  unread(userId: number, now: string): number {
    return Number((this.st.unread.get(userId, now) as Row).n);
  }

  /** Attachments the player may still claim. */
  claimable(userId: number, now: string): number {
    return Number((this.st.claimable.get(userId, now) as Row).n);
  }

  /** Any thread (the GM's view; a report's seat name with it). */
  thread(id: number): ThreadRow | null {
    const r = this.st.thread.get(id) as Row | undefined;
    return r ? toThread(r, null) : null;
  }

  /** A thread `userId` may see at `now` (VISIBLE), else null. */
  visibleThread(id: number, userId: number, now: string, lang: Locale | null = null): ThreadRow | null {
    const r = this.st.visibleThread.get(userId, now, id) as Row | undefined;
    return r ? toThread(r, lang) : null;
  }

  /** A thread's messages; `claimed` = `reader` claimed the attachment; text in `lang` (else the default). */
  messages(threadId: number, reader: number | null, lang: Locale | null = null): (GmMailMessage & { ipHash: string | null })[] {
    return (this.st.messages.all(threadId, reader) as Row[]).map((r) => {
      const m: GmMailMessage & { ipHash: string | null } = {
        id: Number(r.id),
        sender: r.sender as MailSender,
        text: pick(r.text as string, r.text_i18n, lang)!,
        at: r.at as string,
        coins: Number(r.coins),
        gems: Number(r.gems),
        claimed: Number(r.claimed) === 1,
        version: (r.version as string | null) ?? null,
        userAgent: (r.user_agent as string | null) ?? null,
        ipHash: (r.ip_hash as string | null) ?? null,
      };
      if (r.items !== null) m.items = itemsOf(r.items);
      if (r.text_i18n !== null) m.i18n = parseJson(r.text_i18n, {});
      return m;
    });
  }

  /** The reader opened the thread: every message from `sender` is read now. */
  markRead(threadId: number, sender: MailSender, at: string): void {
    this.st.markRead.run(at, threadId, sender);
  }

  markBroadcastRead(userId: number, threadId: number, at: string): void {
    this.st.markBroadcastRead.run(userId, threadId, at);
  }

  /** A new thread with its first (player) message; returns the thread id. `matchId`: docs/SPEC-gm-report-entry.md §2. */
  create(userId: number, category: MailCategory, text: string, meta: MailMeta, at: string, title: string | null = null, matchId: string | null = null): number {
    return inTransaction(this.db, () => {
      const id = Number((this.st.insertThread.get(userId, category, at, at, title, matchId) as Row).id);
      this.insertMessage(id, 'player', text, null, meta, NO_ATTACHMENTS, at);
      return id;
    });
  }

  /** One more message (GM: optionally with attachments, `gmId` audited); the thread moves to `status` (and back into a hidden list). */
  reply(threadId: number, sender: MailSender, text: string, meta: MailMeta, status: MailStatus, at: string, att: Attachments = NO_ATTACHMENTS, gmId?: number, userId?: number): number {
    return inTransaction(this.db, () => {
      const id = this.insertMessage(threadId, sender, text, null, meta, att, at);
      this.st.bump.run(status, at, threadId);
      if (gmId !== undefined) this.audit(gmId, 'reply', { threadId, messageId: id, userId, ...att }, at);
      return id;
    });
  }

  setStatus(threadId: number, status: MailStatus, at: string, gmId?: number, userId?: number): void {
    inTransaction(this.db, () => {
      this.st.setStatus.run(status, at, threadId);
      if (gmId !== undefined) this.audit(gmId, 'close', { threadId, userId }, at);
    });
  }

  /** Claims a message's attachments in its own BEGIN IMMEDIATE transaction (claim row, ledgers and items together). */
  claim(userId: number, messageId: number, at: string): ClaimResult {
    return inTransaction(this.db, () => this.claimIn(userId, messageId, at));
  }

  /** §1.7: every attachment the player may claim, in one transaction (one ledger row per message, as single claims). */
  claimAll(userId: number, at: string): MailClaim {
    return inTransaction(this.db, () => {
      const sum: MailClaim = { coins: 0, gems: 0, granted: [], owned: [] };
      for (const r of this.st.claimableIds.all(userId, at) as Row[]) {
        const c = this.claimIn(userId, Number(r.id), at);
        if (typeof c === 'string') continue; // cannot happen: listed by the same condition in the same transaction
        sum.coins += c.coins;
        sum.gems += c.gems;
        sum.granted.push(...c.granted);
        sum.owned.push(...c.owned);
      }
      return sum;
    });
  }

  /**
   * The claim itself (the caller's transaction): VISIBLE decides (a ticket's attachments are its player's only, a broadcast only for
   * eligible accounts while live); items already owned are skipped (§1.4, nothing paid instead).
   */
  private claimIn(userId: number, messageId: number, at: string): ClaimResult {
    const r = this.st.claimTarget.get(userId, at, messageId) as Row | undefined;
    const coins = Number(r?.coins ?? 0);
    const gems = Number(r?.gems ?? 0);
    const items = itemsOf(r?.items);
    if (!r || (coins <= 0 && gems <= 0 && !items.length)) return 'not_found';
    if (Number(r.visible) !== 1) return r.kind === 'broadcast' && r.recalled_at === null && (r.expires_at as string) <= at ? 'expired' : 'not_found';
    if (this.st.claimed.get(userId, messageId)) return 'claimed';
    this.st.insertClaim.run(userId, messageId, at);
    // Deleted meanwhile: throw so the claim row rolls back with it.
    const ok = (coins <= 0 || this.shop.addCoins(userId, coins, 'mail', String(messageId), at)) && (gems <= 0 || this.shop.addGems(userId, gems, 'mail', String(messageId), at));
    if (!ok) throw new Error(`mail claim: account ${userId} is gone`);
    const out: MailClaim = { coins, gems, granted: [], owned: [] };
    for (const item of items) {
      const g = this.shop.grantItem(userId, item, at);
      if (g === 'gone') throw new Error(`mail claim: account ${userId} is gone`);
      (g === 'ok' ? out.granted : out.owned).push(item);
    }
    return out;
  }

  /**
   * §1.7: takes threads out of the player's list — all or none: one not visible → not_found, one with an unclaimed attachment →
   * unclaimed, a ticket not closed → open. A ticket is hidden (the GM keeps it), a broadcast marked hidden for this player only.
   */
  hide(userId: number, ids: number[], at: string): DeleteResult {
    return inTransaction(this.db, (): DeleteResult => {
      const threads: ThreadRow[] = [];
      for (const id of new Set(ids)) {
        const t = this.visibleThread(id, userId, at);
        if (!t) return 'not_found';
        if (Number((this.st.threadUnclaimed.get(userId, id) as Row).n) > 0) return 'unclaimed';
        if (t.kind === 'ticket' && t.status !== 'closed') return 'open';
        threads.push(t);
      }
      for (const t of threads) {
        if (t.kind === 'broadcast') this.st.hideBroadcast.run(userId, t.id, at);
        else this.st.hideTicket.run(at, t.id);
      }
      return threads.length;
    });
  }

  /** Threads opened and player messages sent since `since` (ISO); §1.5 reports and GM-started threads left out. */
  daily(userId: number, since: string): { threads: number; messages: number } {
    const r = this.st.daily.get(userId, since) as Row;
    return { threads: Number(r.threads), messages: Number(r.messages) };
  }

  // ---------------------------------------------------------------- reports (§1.5)

  /** Reports this account filed since `since`. */
  reportsSince(userId: number, since: string): number {
    return Number((this.st.reports.get(userId, since) as Row).n);
  }

  /** docs/SPEC-gm-report-entry.md §2: the player sat in `matchId` (a thread about it may name it). */
  playedIn(userId: number, matchId: string): boolean {
    return !!this.st.reporterSeat.get(matchId, userId);
  }

  /** The reporter played in `matchId` and `pid` is another seat of it (a bot or a human alike). */
  canReport(userId: number, matchId: string, pid: string): boolean {
    return !!this.st.reporterSeat.get(matchId, userId) && !!this.st.targetSeat.get(matchId, pid, userId);
  }

  alreadyReported(userId: number, matchId: string, pid: string): boolean {
    return !!this.st.reported.get(userId, matchId, pid);
  }

  /** A report thread with its (possibly empty) description as the first message. */
  report(userId: number, matchId: string, pid: string, reason: ReportReason, text: string, meta: MailMeta, at: string): number {
    return inTransaction(this.db, () => {
      const id = Number((this.st.insertReport.get(userId, at, at, matchId, pid, reason) as Row).id);
      this.insertMessage(id, 'player', text, null, meta, NO_ATTACHMENTS, at);
      return id;
    });
  }

  // ---------------------------------------------------------------- GM

  /** v2.30.1: tickets waiting for a GM (status new) — the GM nav badge. */
  gmNew(): number {
    return Number((this.st.gmNew.get() as Row).n);
  }

  /** §1.9: the GM's ticket list — status / category / player filter, GM_PAGE per page after the `before` cursor ("<updatedAt>,<id>"). */
  gmList(o: { status: MailStatus | 'all'; category: MailCategory | null; q: string | null; before: { at: string; id: number } | null }): {
    threads: GmThreadSummary[];
    next: string | null;
  } {
    const q = o.q ? prefix(o.q) : null;
    const qId = o.q && /^\d{1,15}$/.test(o.q) ? Number(o.q) : -1;
    const rows = this.st.gmList.all(o.status, o.category, q, qId, o.before?.at ?? null, o.before?.id ?? null) as Row[];
    const more = rows.length > GM_PAGE;
    const threads = rows.slice(0, GM_PAGE).map((r) => ({ ...toSummary(r, null), user: toUser(r) }));
    const last = threads.at(-1);
    return { threads, next: more && last ? `${last.updatedAt},${last.id}` : null };
  }

  user(userId: number): (GmMailUser & { createdAt: string }) | null {
    const r = this.st.user.get(userId) as Row | undefined;
    return r ? { ...toUser(r), createdAt: r.created_at as string } : null;
  }

  /** SPEC-name-moderation §1.4: an account with its ban (the report block). */
  account(userId: number): GmUserHit | null {
    const r = this.st.user.get(userId) as Row | undefined;
    return r ? toHit(r) : null;
  }

  /** §1.9: accounts by handle prefix (guest names too) or id, at most 20. */
  users(q: string): GmUserHit[] {
    const id = /^\d{1,15}$/.test(q) ? Number(q) : -1;
    return (this.st.users.all(prefix(q), id) as Row[]).map(toHit);
  }

  /**
   * SPEC-name-moderation §1.4: `until` = banned until then (`days` logged), null = lifted; one transaction with its audit row.
   * The sessions stay: `blocked()` refuses them while the ban lasts.
   */
  ban(gmId: number, userId: number, until: string | null, days: number, at: string): void {
    inTransaction(this.db, () => {
      this.st.ban.run(until, userId);
      this.audit(gmId, until ? 'ban' : 'unban', until ? { userId, fields: [String(days)] } : { userId }, at);
    });
  }

  /** §1.4: the handle goes (NULL: the account picks a new one, the first pick is free); the old name is logged. */
  rename(gmId: number, userId: number, at: string): string | null {
    return inTransaction(this.db, () => {
      const old = ((this.st.user.get(userId) as Row | undefined)?.handle as string | null | undefined) ?? null;
      this.st.dropHandle.run(userId);
      this.audit(gmId, 'rename', { userId, fields: old ? [old] : [] }, at);
      return old;
    });
  }

  /** Every id is an existing, not deleted account. */
  liveUsers(ids: number[]): boolean {
    return ids.every((id) => !!this.st.liveUser.get(id));
  }

  /** §1.9: the player's other threads (newest first, at most 20) and their number. */
  others(userId: number, threadId: number): GmOtherThreads {
    return {
      total: Number((this.st.othersCount.get(userId, threadId) as Row).n),
      threads: (this.st.others.all(userId, threadId) as Row[]).map((r) => ({
        id: Number(r.id),
        category: r.category as MailCategory,
        status: r.status as MailStatus,
        title: (r.title as string | null) ?? null,
        createdAt: r.created_at as string,
        updatedAt: r.updated_at as string,
      })),
    };
  }

  /** docs/SPEC-gm-report-entry.md §2: a match as the GM sees it — when and how it was played, and every seat (bot or not). */
  matchView(matchId: string): GmThreadMatch {
    const m = this.st.match.get(matchId) as Row | undefined;
    const seats = (this.st.seats.all(matchId) as Row[]).map((r) => ({
      pid: r.pid as string,
      name: r.nick as string,
      weapon: r.weapon as string,
      human: Number(r.human) === 1,
      userId: r.user_id === null ? null : Number(r.user_id),
    }));
    return { matchId, match: m ? { startedAt: m.started_at as string, durationMs: Number(m.duration_ms), mode: m.mode as string, private: Number(m.private) === 1 } : null, seats };
  }

  /** §1.5: the GM's report block — the match, every seat (bot or not), the reported account and its different reporters in 30 days. */
  reportView(t: ThreadRow, now: number): GmReport {
    const { match, seats } = this.matchView(t.matchId!);
    const uid = seats.find((s) => s.pid === t.targetPid)?.userId ?? null;
    const account = uid === null ? null : this.account(uid);
    return {
      matchId: t.matchId!,
      pid: t.targetPid!,
      reason: t.reason!,
      match,
      seats,
      account,
      reporters30d: account ? Number((this.st.reporters.get(account.id, new Date(now - 30 * DAY).toISOString()) as Row).n) : null,
    };
  }

  /** §1.1: a GM-started thread (category notice, answered) per account, each audited; returns the thread ids. */
  direct(gmId: number, userIds: number[], msg: GmText, att: Attachments, at: string): number[] {
    return inTransaction(this.db, () => {
      const i18n = splitI18n(msg.i18n);
      return userIds.map((uid) => {
        const id = Number((this.st.insertNotice.get(uid, at, at, msg.title, i18n.title) as Row).id);
        const mid = this.insertMessage(id, 'gm', msg.text, i18n.text, { version: null, userAgent: null, ipHash: null }, att, at);
        this.audit(gmId, 'direct', { threadId: id, messageId: mid, userId: uid, ...att }, at);
        return id;
      });
    });
  }

  /** System mail from `startsAt` to `expiresAt`, for accounts created by `eligibleBefore` (null: any); returns the thread id. */
  broadcast(gmId: number, msg: GmText, att: Attachments, o: { startsAt: string; expiresAt: string; eligibleBefore: string | null }, at: string): number {
    return inTransaction(this.db, () => {
      const i18n = splitI18n(msg.i18n);
      // updated_at = the start: the player's list orders (and dates) a broadcast by when it appeared.
      const id = Number((this.st.insertBroadcast.get(at, o.startsAt, o.expiresAt, msg.title, i18n.title, o.startsAt, o.eligibleBefore) as Row).id);
      const mid = this.insertMessage(id, 'system', msg.text, i18n.text, { version: null, userAgent: null, ipHash: null }, att, at);
      this.audit(gmId, 'broadcast', { threadId: id, messageId: mid, ...att }, at);
      return id;
    });
  }

  /** §1.9: every broadcast still in the database (newest first, at most 200), with its state and claim count. */
  broadcasts(now: string): GmBroadcast[] {
    return (this.st.broadcasts.all() as Row[]).map((r) => this.toBroadcast(r, now));
  }

  broadcastById(id: number, now: string): GmBroadcast | null {
    const r = this.st.broadcastRow.get(id) as Row | undefined;
    return r ? this.toBroadcast(r, now) : null;
  }

  private toBroadcast(r: Row, now: string): GmBroadcast {
    return {
      id: Number(r.id),
      state: broadcastState(r, now),
      title: (r.title as string | null) ?? null,
      text: r.text as string,
      i18n: joinI18n(r.title_i18n, r.text_i18n),
      coins: Number(r.coins),
      gems: Number(r.gems),
      items: itemsOf(r.items),
      createdAt: r.created_at as string,
      startsAt: r.starts_at as string,
      expiresAt: r.expires_at as string,
      eligibleBefore: (r.eligible_before as string | null) ?? null,
      recalledAt: (r.recalled_at as string | null) ?? null,
      claims: Number(r.claims),
    };
  }

  /**
   * §1.2: changes a broadcast (fields equal to the current value are not changes). Attachments and eligibility only while nobody
   * claimed (else `claimed`), the start only before it (else `started`); a recalled one not at all. Read marks stay.
   */
  editBroadcast(id: number, p: BroadcastPatch, gmId: number, at: string): EditResult {
    return inTransaction(this.db, (): EditResult => {
      const cur = this.broadcastById(id, at);
      if (!cur) return 'not_found';
      if (cur.recalledAt) return 'recalled';
      const next = { ...cur, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) } as GmBroadcast;
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const fields = (['title', 'text', 'i18n', 'startsAt', 'expiresAt', 'coins', 'gems', 'items', 'eligibleBefore'] as const).filter((k) => !same(cur[k], next[k]));
      if (fields.some((f) => f === 'coins' || f === 'gems' || f === 'items' || f === 'eligibleBefore') && Number((this.st.claimsOf.get(id) as Row).n) > 0) return 'claimed';
      if (fields.includes('startsAt') && cur.startsAt <= at) return 'started';
      if (!fields.length) return { fields };
      const i18n = splitI18n(next.i18n);
      this.st.updateBroadcast.run(next.title, i18n.title, next.startsAt, next.startsAt, next.expiresAt, next.eligibleBefore, id);
      this.st.updateBroadcastMessage.run(next.text, i18n.text, next.coins, next.gems, itemsJson(next.items), id);
      this.audit(gmId, 'edit', { threadId: id, coins: next.coins, gems: next.gems, items: next.items, fields }, at);
      return { fields };
    });
  }

  /** §1.2: nobody sees or claims it any more (claimed coins stay). false = not a live (unrecalled) broadcast. */
  recall(id: number, gmId: number, at: string): boolean {
    return inTransaction(this.db, () => {
      if (Number(this.st.recall.run(at, id).changes) !== 1) return false;
      this.audit(gmId, 'recall', { threadId: id }, at);
      return true;
    });
  }

  /** §1.8: did a scheduled broadcast start in (since, now]? */
  startedBetween(since: string, now: string): boolean {
    return Number((this.st.started.get(since, now) as Row).n) > 0;
  }

  /** §1.9: the audit log, newest 200. */
  actions(): GmAction[] {
    return (this.st.actions.all() as Row[]).map((r) => ({
      id: Number(r.id),
      gmId: Number(r.gm_id),
      action: r.action as GmActionKind,
      threadId: r.thread_id === null ? null : Number(r.thread_id),
      messageId: r.message_id === null ? null : Number(r.message_id),
      userId: r.target_user === null ? null : Number(r.target_user),
      coins: Number(r.coins),
      gems: Number(r.gems),
      items: itemsOf(r.items),
      fields: parseJson<string[]>(r.fields, []),
      at: r.at as string,
      title: (r.title as string | null) ?? null,
      handle: (r.handle as string | null) ?? null,
    }));
  }

  /** Retention: closed threads untouched for MAIL_KEEP_DAYS and broadcasts expired that long go (messages and claims with them); gm_actions stay. */
  cleanup(now: number): number {
    return Number(this.st.cleanup.run(new Date(now - MAIL_KEEP_DAYS * DAY).toISOString()).changes);
  }

  // ---------------------------------------------------------------- helpers (inside the caller's transaction)

  private insertMessage(threadId: number, sender: MailSender, text: string, i18n: string | null, meta: MailMeta, att: Attachments, at: string): number {
    return Number(
      (this.st.insertMessage.get(threadId, sender, text, at, meta.version, meta.userAgent, meta.ipHash, att.coins, att.gems, i18n, itemsJson(att.items)) as Row).id,
    );
  }

  private audit(
    gmId: number,
    action: GmActionKind,
    o: { threadId?: number; messageId?: number; userId?: number; coins?: number; gems?: number; items?: string[]; fields?: string[] },
    at: string,
  ): void {
    this.st.audit.run(
      gmId,
      action,
      o.threadId ?? null,
      o.messageId ?? null,
      o.userId ?? null,
      o.coins ?? 0,
      o.gems ?? 0,
      o.items?.length ? JSON.stringify(o.items) : null,
      o.fields ? JSON.stringify(o.fields) : null,
      at,
    );
  }
}
