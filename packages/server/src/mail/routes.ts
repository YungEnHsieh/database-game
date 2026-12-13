/**
 * v2.30 mailbox API (spec v2.30 §2): /api/mail/* for the player, /api/gm/* for the
 * admins (ADMIN_USER_IDS). Called by Auth.route with the session already resolved;
 * answers { status, body } or null (not a mail path → 404 there).
 * docs/SPEC-mail-ops.md §1.11: titles and `?lang=`, item attachments, reports, claim-all, delete; GM-started mail, search and paging,
 * broadcast schedule / eligibility / edit / recall, the audit log; §1.8 the `mail` push (`notify`) and the scheduled-start check (`tick`).
 */
import {
  LOCALES,
  MAIL_ALL_CATEGORIES,
  MAIL_BROADCAST_DAYS,
  MAIL_BROADCAST_DAYS_MAX,
  MAIL_COINS_MAX,
  MAIL_DIRECT_MAX,
  MAIL_GEMS_MAX,
  MAIL_ITEMS_MAX,
  MAIL_TEXT_MAX,
  MAIL_TITLE_MAX,
  REPORT_REASONS,
  REPORT_TEXT_MAX,
  isMailCategory,
  isMailItem,
  parseLocale,
  type GmThreadView,
  type Locale,
  type MailCategory,
  type MailI18n,
  type MailMessage,
  type MailStatus,
  type MailThreadView,
  type ReportReason,
} from '@typewizard/shared';
import type { User } from '../auth/users.js';
import { HttpError } from '../auth/routes.js';
import { type Attachments, type BroadcastPatch, type GmText, type MailMeta, MailQueries, publicThread } from '../db/mail.js';

/** Per account and rolling 24 h (GMs exempt). */
export const MAIL_DAILY_THREADS = 5;
export const MAIL_DAILY_MESSAGES = 30;
/** docs/SPEC-mail-ops.md §1.5: reports per account and rolling 24 h, apart from the two above. */
export const MAIL_DAILY_REPORTS = 10;
const DAY = 86_400_000;
const GM_META: MailMeta = { version: null, userAgent: null, ipHash: null };
const GM_STATUS = new Set(['new', 'answered', 'closed', 'all']);

export interface MailRequest {
  method: string;
  path: string;
  url: URL;
  user: User;
  admin: boolean;
  now: number;
  info: { ip: string | null; ua: string | null };
  body(): Promise<Record<string, unknown>>;
  /** v2.30.1: the account's inventory after a claim. */
  inventory(): unknown;
}

export interface MailReply {
  status: number;
  body: unknown;
}

/** §1.8: who to tell that their mail changed (null = every account). */
export type MailNotify = (userIds: number[] | null) => void;

/** SPEC-name-moderation §1.4: what the GM account actions need from the account system. */
export interface GmAccountHooks {
  /** Is this account a GM (ADMIN_USER_IDS)? */
  isAdmin(userId: number): boolean;
  /** This account was just banned: close its live connections. */
  banned(userId: number): void;
}

/** SPEC-name-moderation §1.4: a ban lasts 1–365 days (0 lifts it). */
export const GM_BAN_DAYS_MAX = 365;

/** trim, 1–`max` characters, else 400 `code`. */
function mailText(v: unknown, max = MAIL_TEXT_MAX, code = 'text'): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t || t.length > max) throw new HttpError(400, code);
  return t;
}

/** §1.6: a title — one line (control characters become spaces), trimmed, 1–60; missing / empty → null, or 400 `title` when `required`. */
function titleOf(v: unknown, required: boolean): string | null {
  if (v !== undefined && v !== null && typeof v !== 'string') throw new HttpError(400, 'title');
  const t = (v ?? '').replace(/\p{Cc}/gu, ' ').trim();
  if (!t) {
    if (required) throw new HttpError(400, 'title');
    return null;
  }
  if (t.length > MAIL_TITLE_MAX) throw new HttpError(400, 'title');
  return t;
}

/** An optional integer field: missing → `dflt`, else an integer in [min, max] or 400 `code`. */
function intIn(v: unknown, min: number, max: number, dflt: number, code: string): number {
  if (v === undefined || v === null) return dflt;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new HttpError(400, code);
  return v;
}

/** An ISO time (anything Date.parse reads), normalised; else 400 `code`. */
function timeOf(v: unknown, code: string): string {
  const ms = typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN;
  if (!Number.isFinite(ms)) throw new HttpError(400, code);
  return new Date(ms).toISOString();
}

/** §1.4: up to MAIL_ITEMS_MAX different catalog items of a kind still in the UI; else 400 `items`. */
function itemsOf(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAIL_ITEMS_MAX || new Set(v).size !== v.length || !v.every(isMailItem)) throw new HttpError(400, 'items');
  return v as string[];
}

function attachments(b: Record<string, unknown>): Attachments {
  return { coins: intIn(b.coins, 0, MAIL_COINS_MAX, 0, 'coins'), gems: intIn(b.gems, 0, MAIL_GEMS_MAX, 0, 'gems'), items: itemsOf(b.items) };
}

/** §1.3: `{ <lang>: { title?, text } }` for interface languages only, each under the same limits; else 400. */
function i18nOf(v: unknown): MailI18n {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'i18n');
  const out: MailI18n = {};
  for (const [k, e] of Object.entries(v)) {
    if (!(LOCALES as readonly string[]).includes(k) || !e || typeof e !== 'object') throw new HttpError(400, 'i18n');
    const entry = e as Record<string, unknown>;
    const title = titleOf(entry.title, false);
    out[k as Locale] = title ? { title, text: mailText(entry.text) } : { text: mailText(entry.text) };
  }
  return out;
}

const gmText = (b: Record<string, unknown>, titleRequired: boolean): GmText => ({ title: titleOf(b.title, titleRequired), text: mailText(b.text), i18n: i18nOf(b.i18n) });

export class MailRoutes {
  /** §1.8: the last scheduled-start check (null = not seeded yet). */
  private lastTick: string | null = null;

  constructor(
    private readonly q: MailQueries,
    private readonly notify: MailNotify = () => {},
    private readonly accounts: GmAccountHooks = { isAdmin: () => false, banned: () => {} },
  ) {}

  /** §1.8: every 60 s — a scheduled broadcast that started since the last check tells every connection (once). */
  tick(now: number): void {
    const at = new Date(now).toISOString();
    if (this.lastTick !== null && this.q.startedBetween(this.lastTick, at)) this.notify(null);
    this.lastTick = at;
  }

  /** A thread this player may see now (VISIBLE: own, not hidden; a broadcast live and for them); else 404. */
  private visibleThread(id: string, userId: number, at: string, lang: Locale | null = null) {
    const t = this.q.visibleThread(Number(id), userId, at, lang);
    if (!t) throw new HttpError(404, 'not_found');
    return t;
  }

  /** Any player's ticket (GM); a broadcast is not one. */
  private ticket(id: string) {
    const t = this.q.thread(Number(id));
    if (!t || t.kind !== 'ticket') throw new HttpError(404, 'not_found');
    return t;
  }

  /** SPEC-launch-fixes §1.5: writing to the GM needs a full account (guests only receive); checked before the body and the daily limit. */
  private requireAccount(user: User): void {
    if (user.kind === 'guest') throw new HttpError(403, 'account_required');
  }

  private checkDaily(userId: number, now: number, newThread: boolean): void {
    const c = this.q.daily(userId, new Date(now - DAY).toISOString());
    if ((newThread && c.threads >= MAIL_DAILY_THREADS) || c.messages >= MAIL_DAILY_MESSAGES) throw new HttpError(429, 'daily_limit');
  }

  private meta(r: MailRequest, b: Record<string, unknown>): MailMeta {
    return { version: typeof b.version === 'string' ? b.version.slice(0, 32) : null, userAgent: r.info.ua?.slice(0, 200) ?? null, ipHash: r.info.ip };
  }

  async handle(r: MailRequest): Promise<MailReply | null> {
    const { method, path } = r;
    const q = this.q;
    const uid = r.user.id;
    const at = new Date(r.now).toISOString();
    const lang = parseLocale(r.url.searchParams.get('lang'));
    let m: RegExpExecArray | null;

    // ---------------------------------------------------------------- player
    if (path === '/api/mail' && method === 'GET') return { status: 200, body: { unread: q.unread(uid, at), threads: q.list(uid, at, lang) } };
    if (path === '/api/mail' && method === 'POST') {
      this.requireAccount(r.user);
      const b = await r.body();
      if (!isMailCategory(b.category)) throw new HttpError(400, 'category');
      const title = titleOf(b.title, false);
      const text = mailText(b.text);
      // docs/SPEC-gm-report-entry.md §2: 「回報這場對局」 names the match — one the player sat in, else 404 (like a report)
      let matchId: string | null = null;
      if (b.matchId !== undefined && b.matchId !== null) {
        if (typeof b.matchId !== 'string' || b.matchId.length > 64 || !q.playedIn(uid, b.matchId)) throw new HttpError(404, 'not_found');
        matchId = b.matchId;
      }
      this.checkDaily(uid, r.now, true);
      return { status: 201, body: { id: q.create(uid, b.category, text, this.meta(r, b), at, title, matchId) } };
    }
    if (path === '/api/mail/report' && method === 'POST') {
      // §1.5: the same answers for a bot's seat and a human's (nothing tells them apart).
      this.requireAccount(r.user);
      const b = await r.body();
      if (!(REPORT_REASONS as readonly unknown[]).includes(b.reason)) throw new HttpError(400, 'reason');
      const text = b.text === undefined || b.text === null ? '' : typeof b.text === 'string' && b.text.trim().length <= REPORT_TEXT_MAX ? b.text.trim() : null;
      if (text === null) throw new HttpError(400, 'text');
      const matchId = typeof b.matchId === 'string' && b.matchId.length <= 64 ? b.matchId : null;
      const pid = typeof b.pid === 'string' && b.pid.length <= 64 ? b.pid : null;
      if (!matchId || !pid || !q.canReport(uid, matchId, pid)) throw new HttpError(404, 'not_found');
      if (q.alreadyReported(uid, matchId, pid)) throw new HttpError(409, 'reported');
      if (q.reportsSince(uid, new Date(r.now - DAY).toISOString()) >= MAIL_DAILY_REPORTS) throw new HttpError(429, 'daily_limit');
      return { status: 201, body: { id: q.report(uid, matchId, pid, b.reason as ReportReason, text, this.meta(r, b), at) } };
    }
    if (path === '/api/mail/claim-all' && method === 'POST') {
      const c = q.claimAll(uid, at);
      console.log(`[mail] user ${uid} claimed all: ${c.coins} coins, ${c.gems} gems, items ${c.granted.join(',') || '-'}`);
      return { status: 200, body: { ...c, inventory: r.inventory() } };
    }
    if (method === 'POST' && (m = /^\/api\/mail\/claim\/(\d+)$/.exec(path))) {
      const c = q.claim(uid, Number(m[1]), at);
      if (c === 'not_found') throw new HttpError(404, 'not_found');
      if (c === 'expired') throw new HttpError(410, 'expired');
      if (c === 'claimed') throw new HttpError(409, 'claimed');
      console.log(`[mail] user ${uid} claimed ${c.coins} coins, ${c.gems} gems, items ${c.granted.join(',') || '-'} from message ${m[1]}`);
      return { status: 200, body: { ...c, inventory: r.inventory() } };
    }
    if (path === '/api/mail/delete' && method === 'POST') {
      const b = await r.body();
      if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 500 || !b.ids.every((x) => Number.isSafeInteger(x) && x > 0)) throw new HttpError(400, 'ids');
      const d = q.hide(uid, b.ids as number[], at);
      if (d === 'not_found') throw new HttpError(404, 'not_found');
      if (typeof d === 'string') throw new HttpError(409, d);
      return { status: 200, body: { deleted: d } };
    }
    if (method === 'GET' && (m = /^\/api\/mail\/(\d+)$/.exec(path))) {
      const t = this.visibleThread(m[1]!, uid, at, lang);
      if (t.kind === 'broadcast') q.markBroadcastRead(uid, t.id, at);
      else q.markRead(t.id, 'gm', at);
      const messages = q.messages(t.id, uid, lang).map(({ id, sender, text, at, coins, gems, items, claimed }): MailMessage => ({ id, sender, text, at, coins, gems, ...(items ? { items } : {}), claimed }));
      const view: MailThreadView = { thread: publicThread(t), messages };
      return { status: 200, body: view };
    }
    if (method === 'POST' && (m = /^\/api\/mail\/(\d+)\/reply$/.exec(path))) {
      this.requireAccount(r.user);
      const t = this.visibleThread(m[1]!, uid, at);
      const b = await r.body();
      const text = mailText(b.text);
      if (t.kind === 'broadcast') throw new HttpError(409, 'broadcast');
      if (t.status === 'closed') throw new HttpError(409, 'closed');
      this.checkDaily(uid, r.now, false);
      return { status: 201, body: { id: q.reply(t.id, 'player', text, this.meta(r, b), 'new', at) } };
    }
    if (!path.startsWith('/api/gm/')) return null;

    // ---------------------------------------------------------------- GM
    if (!r.admin) throw new HttpError(403, 'forbidden');
    const sp = r.url.searchParams;
    if (path === '/api/gm/mail' && method === 'GET') {
      const s = sp.get('status') ?? 'new';
      const c = sp.get('category');
      const query = (sp.get('q') ?? '').trim().slice(0, 40) || null;
      const cur = /^(.{1,40}),(\d{1,15})$/.exec(sp.get('before') ?? '');
      return {
        status: 200,
        body: q.gmList({
          status: (GM_STATUS.has(s) ? s : 'new') as MailStatus | 'all',
          category: MAIL_ALL_CATEGORIES.includes(c as MailCategory) ? (c as MailCategory) : null,
          q: query,
          before: cur ? { at: cur[1]!, id: Number(cur[2]) } : null,
        }),
      };
    }
    if (path === '/api/gm/mail' && method === 'POST') {
      // §1.1: a GM-started thread for each of 1–20 accounts.
      const b = await r.body();
      const ids = b.userIds;
      if (!Array.isArray(ids) || !ids.length || ids.length > MAIL_DIRECT_MAX || new Set(ids).size !== ids.length || !ids.every((x) => Number.isSafeInteger(x) && x > 0)) {
        throw new HttpError(400, 'userIds');
      }
      const msg = gmText(b, true);
      const att = attachments(b);
      if (!q.liveUsers(ids as number[])) throw new HttpError(404, 'not_found');
      const threads = q.direct(uid, ids as number[], msg, att, at);
      console.log(`[mail] user ${uid} wrote to ${ids.length} accounts (${att.coins} coins, ${att.gems} gems, items ${att.items.join(',') || '-'})`);
      this.notify(ids as number[]);
      return { status: 201, body: { ids: threads } };
    }
    if (method === 'GET' && (m = /^\/api\/gm\/mail\/(\d+)$/.exec(path))) {
      const t = this.ticket(m[1]!);
      const player = q.user(t.userId!);
      if (!player) throw new HttpError(404, 'not_found');
      q.markRead(t.id, 'player', at);
      // Never the ip_hash, never an email.
      const messages = q.messages(t.id, t.userId).map(({ ipHash: _, ...msg }) => msg);
      const view: GmThreadView = { thread: publicThread(t), user: player, messages, others: q.others(t.userId!, t.id) };
      if (t.category === 'report') view.report = q.reportView(t, r.now);
      else if (t.matchId) view.match = q.matchView(t.matchId);
      return { status: 200, body: view };
    }
    if (method === 'POST' && (m = /^\/api\/gm\/mail\/(\d+)\/reply$/.exec(path))) {
      const t = this.ticket(m[1]!);
      const b = await r.body();
      const text = mailText(b.text);
      const att = attachments(b);
      const id = q.reply(t.id, 'gm', text, GM_META, 'answered', at, att, uid, t.userId!);
      this.notify([t.userId!]);
      return { status: 201, body: { id } };
    }
    if (method === 'POST' && (m = /^\/api\/gm\/mail\/(\d+)\/close$/.exec(path))) {
      const t = this.ticket(m[1]!);
      q.setStatus(t.id, 'closed', at, uid, t.userId!);
      return { status: 200, body: { ok: true } };
    }
    if (path === '/api/gm/users' && method === 'GET') {
      const query = (sp.get('q') ?? '').trim().slice(0, 40);
      return { status: 200, body: { users: query ? q.users(query) : [] } };
    }
    if (method === 'POST' && (m = /^\/api\/gm\/users\/(\d+)\/(ban|rename)$/.exec(path))) {
      // SPEC-name-moderation §1.4: a full account other than a GM's (yours included); a guest is a new one after clearing cookies.
      const target = q.liveUsers([Number(m[1])]) ? q.user(Number(m[1])) : null;
      if (!target) throw new HttpError(404, 'not_found');
      if (target.kind !== 'full') throw new HttpError(400, 'guest');
      if (target.id === uid || this.accounts.isAdmin(target.id)) throw new HttpError(403, 'gm_target');
      if (m[2] === 'rename') {
        const old = q.rename(uid, target.id, at);
        console.log(`[gm] user ${uid} cleared the name of user ${target.id} (${old ?? '-'})`);
        // The `mail` push makes an open page re-read /api/me (handle null: it asks for a name at the next start).
        this.notify([target.id]);
        return { status: 200, body: { ok: true } };
      }
      const b = await r.body();
      const days = b.days;
      if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > GM_BAN_DAYS_MAX) throw new HttpError(400, 'days');
      const until = days > 0 ? new Date(r.now + days * DAY).toISOString() : null;
      q.ban(uid, target.id, until, days, at);
      console.log(`[gm] user ${uid} ${until ? `banned user ${target.id} until ${until}` : `lifted the ban of user ${target.id}`}`);
      if (until) this.accounts.banned(target.id);
      return { status: 200, body: { bannedUntil: until } };
    }
    if (path === '/api/gm/broadcasts' && method === 'GET') return { status: 200, body: { broadcasts: q.broadcasts(at) } };
    if (path === '/api/gm/actions' && method === 'GET') return { status: 200, body: { actions: q.actions() } };
    if (method === 'POST' && path === '/api/gm/broadcast') {
      // v2.30.1 §7: system mail; §1.2: from `startsAt` (default now; never before now) for `days`, to accounts created by
      // `eligibleBefore` (default the start; null = any). §1.6: a title is required (owner decision after phase 1: no title-less broadcasts).
      const b = await r.body();
      const msg = gmText(b, true);
      const att = attachments(b);
      const days = intIn(b.days, 1, MAIL_BROADCAST_DAYS_MAX, MAIL_BROADCAST_DAYS, 'days');
      const startsAt = this.startOf(b.startsAt, r.now);
      const expiresAt = new Date(Date.parse(startsAt) + days * DAY).toISOString();
      const eligibleBefore = b.eligibleBefore === null ? null : b.eligibleBefore === undefined ? startsAt : timeOf(b.eligibleBefore, 'eligibleBefore');
      const id = q.broadcast(uid, msg, att, { startsAt, expiresAt, eligibleBefore }, at);
      console.log(`[mail] user ${uid} sent broadcast ${id} (${att.coins} coins, ${att.gems} gems, items ${att.items.join(',') || '-'}, from ${startsAt}, ${days} days)`);
      if (startsAt === at) this.notify(null);
      return { status: 201, body: { id } };
    }
    if (method === 'POST' && (m = /^\/api\/gm\/broadcast\/(\d+)$/.exec(path))) {
      // §1.2: change a broadcast; only the fields sent.
      const id = Number(m[1]);
      const cur = q.broadcastById(id, at);
      if (!cur) throw new HttpError(404, 'not_found');
      const b = await r.body();
      const p: BroadcastPatch = {};
      if (b.title !== undefined) p.title = titleOf(b.title, true);
      if (b.text !== undefined) p.text = mailText(b.text);
      if (b.i18n !== undefined) p.i18n = i18nOf(b.i18n);
      if (b.startsAt !== undefined && timeOf(b.startsAt, 'startsAt') !== cur.startsAt) p.startsAt = this.startOf(b.startsAt, r.now);
      if (b.expiresAt !== undefined) p.expiresAt = timeOf(b.expiresAt, 'expiresAt');
      if (b.coins !== undefined) p.coins = intIn(b.coins, 0, MAIL_COINS_MAX, 0, 'coins');
      if (b.gems !== undefined) p.gems = intIn(b.gems, 0, MAIL_GEMS_MAX, 0, 'gems');
      if (b.items !== undefined) p.items = itemsOf(b.items);
      if (b.eligibleBefore !== undefined) p.eligibleBefore = b.eligibleBefore === null ? null : timeOf(b.eligibleBefore, 'eligibleBefore');
      const starts = Date.parse(p.startsAt ?? cur.startsAt);
      const ends = Date.parse(p.expiresAt ?? cur.expiresAt);
      if (ends <= starts || ends > starts + MAIL_BROADCAST_DAYS_MAX * DAY) throw new HttpError(400, 'expiresAt');
      const e = q.editBroadcast(id, p, uid, at);
      if (e === 'not_found') throw new HttpError(404, 'not_found');
      if (typeof e === 'string') throw new HttpError(409, e);
      return { status: 200, body: { fields: e.fields } };
    }
    if (method === 'POST' && (m = /^\/api\/gm\/broadcast\/(\d+)\/recall$/.exec(path))) {
      const cur = q.broadcastById(Number(m[1]), at);
      if (!cur) throw new HttpError(404, 'not_found');
      if (!q.recall(cur.id, uid, at)) throw new HttpError(409, 'recalled');
      console.log(`[mail] user ${uid} recalled broadcast ${cur.id}`);
      if (cur.state === 'live') this.notify(null);
      return { status: 200, body: { ok: true } };
    }
    return null;
  }

  /** A broadcast's start: missing → now; a time before now → now; more than MAIL_BROADCAST_DAYS_MAX days ahead → 400 `startsAt`. */
  private startOf(v: unknown, now: number): string {
    if (v === undefined || v === null) return new Date(now).toISOString();
    const t = Date.parse(timeOf(v, 'startsAt'));
    if (t > now + MAIL_BROADCAST_DAYS_MAX * DAY) throw new HttpError(400, 'startsAt');
    return new Date(Math.max(t, now)).toISOString();
  }
}
