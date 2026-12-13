/**
 * v2.30 in-game mailbox (spec v2.30 §4): player ↔ GM threads. The API shapes the
 * server sends and the client reads; the player side never sees who the GM is.
 * docs/SPEC-mail-ops.md: titles, languages, item attachments, reports, GM-started mail, broadcast schedule / eligibility / recall.
 */
import type { Locale } from './settings.js';

/** v2.33: ids only; the labels are in the client dictionary (`t.mail.category.<id>`). The categories a player writes in. */
export const MAIL_CATEGORY_IDS = ['bug', 'balance', 'idea', 'other'] as const;
export type PlayerMailCategory = (typeof MAIL_CATEGORY_IDS)[number];
/** docs/SPEC-mail-ops.md §1.1 / §1.5: also a report (the results page) and a GM-started thread (`notice`). */
export type MailCategory = PlayerMailCategory | 'report' | 'notice';
export const MAIL_ALL_CATEGORIES: readonly MailCategory[] = [...MAIL_CATEGORY_IDS, 'report', 'notice'];
export type MailStatus = 'new' | 'answered' | 'closed';
export type MailSender = 'player' | 'gm' | 'system';
/** v2.30.1: a player's question (ticket) or a system mail to everyone (broadcast). */
export type MailKind = 'ticket' | 'broadcast';

/** SPEC-settings-page §1.7: most gems one GM reply or system mail may carry. */
export const MAIL_GEMS_MAX = 100;
/** docs/SPEC-mail-ops.md §1.6: a thread's title (characters, after trim). */
export const MAIL_TITLE_MAX = 60;
/** §1.4: most shop items one GM message may carry. */
export const MAIL_ITEMS_MAX = 5;
/** §1.1: most accounts one GM-started mail goes to (one thread each). */
export const MAIL_DIRECT_MAX = 20;
/** §1.5: why a seat is reported (ids; the client words them). */
export const REPORT_REASONS = ['cheat', 'name', 'abuse', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
/** §1.5: a report's optional description. */
export const REPORT_TEXT_MAX = 500;

export function isMailCategory(v: unknown): v is PlayerMailCategory {
  return typeof v === 'string' && (MAIL_CATEGORY_IDS as readonly string[]).includes(v);
}

/** §1.3: a GM text in other interface languages (the default one is `title` / `text`); a missing title falls back to the default. */
export type MailI18n = Partial<Record<Locale, { title?: string; text: string }>>;

export interface MailThread {
  id: number;
  kind: MailKind;
  category: MailCategory;
  status: MailStatus;
  createdAt: string;
  updatedAt: string;
  /** v2.30.1: a broadcast's end (not listed, not claimable after); tickets null. */
  expiresAt: string | null;
  /** §1.6: in the reader's language (`?lang=`), null = none (the list shows category + preview). */
  title: string | null;
  /** §1.5, report threads only: the reason and the reported seat's name in that match (the client builds 「檢舉：<name>」). */
  reason?: ReportReason;
  match?: { id: string; name: string };
}

/**
 * A row of GET /api/mail: `preview` = the first message's first 60 characters; `unread` = messages for this side not read yet;
 * `claimable` (player list only, §1.7) = attachments in it the player has not claimed (0 → deletable once read / closed).
 */
export interface MailThreadSummary extends MailThread {
  preview: string;
  unread: number;
  claimable?: number;
  /** §1.12 (player list only): the thread carried attachments — the coins and the number of items still to claim (both 0 = all claimed). */
  gift?: { coins: number; items: number };
}

export interface MailMessage {
  id: number;
  sender: MailSender;
  text: string;
  at: string;
  /** v2.30.1: attached coins (0 = none). */
  coins: number;
  /** SPEC-settings-page §1.7: attached gems (0 = none). */
  gems: number;
  /** §1.4: attached shop item ids (absent = none). */
  items?: string[];
  /** v2.30.1: the reader already claimed them (player view; the GM view: false). */
  claimed: boolean;
}

/** GET /api/mail */
export interface MailList {
  unread: number;
  threads: MailThreadSummary[];
}

/** GET /api/mail/:id */
export interface MailThreadView {
  thread: MailThread;
  messages: MailMessage[];
}

/** POST /api/mail/claim/:id and /api/mail/claim-all (plus `inventory`): §1.4 items already owned are skipped, never paid out. */
export interface MailClaim {
  coins: number;
  gems: number;
  granted: string[];
  owned: string[];
}

/** The player as the GM sees them (no email, no ip_hash). */
export interface GmMailUser {
  id: number;
  kind: 'guest' | 'full';
  handle: string | null;
  level: number;
}

export interface GmThreadSummary extends MailThreadSummary {
  user: GmMailUser;
}

export interface GmMailMessage extends MailMessage {
  version: string | null;
  userAgent: string | null;
  /** §1.3: the other languages as written (absent = one language only). */
  i18n?: Partial<Record<Locale, string>>;
}

/** §1.9: the player's other threads beside the open one (newest first, at most 20) and how many there are. */
export interface GmOtherThreads {
  total: number;
  threads: { id: number; category: MailCategory; status: MailStatus; title: string | null; createdAt: string; updatedAt: string }[];
}

/** §1.5: the GM's view of a report — the match, every seat (human or bot: GM only), the reported account and its 30-day count. */
export interface GmReport {
  matchId: string;
  pid: string;
  reason: ReportReason;
  /** null = the match is no longer in the database. */
  match: { startedAt: string; durationMs: number; mode: string; private: boolean } | null;
  seats: { pid: string; name: string; weapon: string; human: boolean; userId: number | null }[];
  /** The reported seat's account (null: a bot, a seat without an account, or a deleted account). */
  account: GmUserHit | null;
  /** Different reporters of that account in the last 30 days (null without an account). */
  reporters30d: number | null;
}

/** docs/SPEC-gm-report-entry.md §2: the match a player's own thread was written about (「回報這場對局」), as the GM sees it. */
export interface GmThreadMatch {
  matchId: string;
  /** null = the match is no longer in the database. */
  match: GmReport['match'];
  seats: GmReport['seats'];
}

/** GET /api/gm/mail/:id */
export interface GmThreadView {
  thread: MailThread;
  user: GmMailUser & { createdAt: string };
  messages: GmMailMessage[];
  others?: GmOtherThreads;
  report?: GmReport;
  /** docs/SPEC-gm-report-entry.md §2: a thread (not a report) written about a match */
  match?: GmThreadMatch;
}

/** GET /api/gm/mail */
export interface GmMailPage {
  threads: GmThreadSummary[];
  /** The `before` of the next page; null = this was the last. */
  next: string | null;
}

/** GET /api/gm/users */
export interface GmUserHit extends GmMailUser {
  createdAt: string;
  /** SPEC-name-moderation §1.4: banned until (ISO; null = never banned or lifted; may be in the past). */
  bannedUntil: string | null;
}

export type BroadcastState = 'scheduled' | 'live' | 'expired' | 'recalled';

/** GET /api/gm/broadcasts: everything the edit form needs, plus who claimed. */
export interface GmBroadcast {
  id: number;
  state: BroadcastState;
  title: string | null;
  text: string;
  i18n: MailI18n;
  coins: number;
  gems: number;
  items: string[];
  createdAt: string;
  startsAt: string;
  expiresAt: string;
  /** null = accounts created later count too. */
  eligibleBefore: string | null;
  recalledAt: string | null;
  claims: number;
}

/** SPEC-name-moderation §1.4: ban (`fields` = [days]), unban, rename (`fields` = [the old name]). */
export type GmActionKind = 'reply' | 'close' | 'direct' | 'broadcast' | 'edit' | 'recall' | 'ban' | 'unban' | 'rename';

/** GET /api/gm/actions: §1.9 audit log (ids only, no text). */
export interface GmAction {
  id: number;
  gmId: number;
  action: GmActionKind;
  threadId: number | null;
  messageId: number | null;
  userId: number | null;
  coins: number;
  gems: number;
  items: string[];
  /** `edit`: the fields changed. */
  fields: string[];
  at: string;
  /** Read-time joins (null once the thread is cleaned up / the account has no name): the thread's title, the target account's name. */
  title: string | null;
  handle: string | null;
}
