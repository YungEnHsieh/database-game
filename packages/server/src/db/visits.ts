/**
 * docs/SPEC-ref-tracking.md §1.3–§1.4: the visit log — one row per `land` / `start` a browser tab sends to POST /api/visit.
 * Stored: the time, the kind, the clientId's hash (never the id), the ref code, the referrer's host, the masked path, touch,
 * the client version, (docs/SPEC-ip-retention.md §1.5) the browser's first Accept-Language tag. Never an IP, an ip_hash,
 * a User-Agent or a user id. Rows older than 90 days are deleted.
 * docs/SPEC-visit-funnel.md §1.2–§1.3: also `ready` / `enter`, each with `ms` (ms since the page load began) and, on `ready`,
 * `bg` (1 = the tab was in the background at some point before it).
 */
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { REF_CODE, REF_HOST, VISIT_MS_MAX, type VisitKind } from '@typewizard/shared';
import { clientHash } from './store.js';

export const VISIT_KEEP_DAYS = 90;
const DAY_MS = 86_400_000;
const PATH_MAX = 60;
const VERSION_MAX = 20;
const CLIENT_ID = /^[0-9a-f]{16}$/;
/**
 * §1.3: crawlers, link previews and monitors are not visitors. docs/SPEC-visit-funnel.md §1.2: + Google Ads' landing-page
 * checkers (Google-AdWords-Express, Google-Adwords-DisplayAds-WebRender), AdSense (Mediapartners-Google) and the link
 * checker behind YouTube links, whose user agent is the bare `Google-Safety`.
 */
export const VISIT_BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|adwords|webrender|mediapartners|google-safety/i;
const KINDS: readonly VisitKind[] = ['land', 'ready', 'enter', 'start'];

export interface VisitRow {
  kind: VisitKind;
  clientHash: string | null;
  isNew: 0 | 1;
  ref: string | null;
  host: string | null;
  path: string;
  touch: 0 | 1;
  version: string;
  /** docs/SPEC-visit-funnel.md §1.2: ms since the page load began (0–3,600,000), else null. */
  ms?: number | null;
  /** docs/SPEC-visit-funnel.md §1.2: `ready` only — 1 = the tab was hidden before it; else null. */
  bg?: 0 | 1 | null;
}

/** Printable ASCII without spaces (anything else → '?'), cut at `max`. */
const ascii = (v: string, max: number) => v.replace(/[^\x21-\x7e]/g, '?').slice(0, max);

/**
 * §1.3: the row of one /api/visit body, or null = not written (not JSON, `e` not land / ready / enter / start, a field of the
 * wrong type). A bad `r` / `h` / `c` / `ms` / `b` only empties that column; `p` / `v` are cut. `r` / `h` are kept for `land`
 * only, `b` for `ready` only. Never throws.
 */
export function parseVisit(body: string): VisitRow | null {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { e, c, n, r, h, p, t, v: ver, ms, b } = v as Record<string, unknown>;
  if (!KINDS.includes(e as VisitKind)) return null;
  const bit = (x: unknown) => x === undefined || x === 0 || x === 1;
  const optStr = (x: unknown) => x === undefined || typeof x === 'string';
  if (!bit(n) || !bit(t) || !optStr(c) || !optStr(r) || !optStr(h) || typeof p !== 'string' || typeof ver !== 'string') return null;
  const land = e === 'land';
  return {
    kind: e as VisitKind,
    clientHash: typeof c === 'string' && CLIENT_ID.test(c) ? clientHash(c) : null,
    isNew: n === 1 ? 1 : 0,
    ref: land && typeof r === 'string' && REF_CODE.test(r) ? r : null,
    host: land && typeof h === 'string' && REF_HOST.test(h) ? h : null,
    path: ascii(p, PATH_MAX),
    touch: t === 1 ? 1 : 0,
    version: ascii(ver, VERSION_MAX),
    ms: typeof ms === 'number' && Number.isInteger(ms) && ms >= 0 && ms <= VISIT_MS_MAX ? ms : null,
    bg: e === 'ready' && (b === 0 || b === 1) ? b : null,
  };
}

const LANG_TAG = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/;
const LANG_MAX = 16;

/**
 * docs/SPEC-ip-retention.md §1.5: the first language tag of an Accept-Language header (before the first comma, `;q=` dropped),
 * lower-cased; null when missing or not like `en`, `zh-tw`, `zh-hant-tw` (at most 16 characters). Never throws.
 */
export function visitLang(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const tag = header.split(',')[0]!.split(';')[0]!.trim().toLowerCase();
  return tag.length <= LANG_MAX && LANG_TAG.test(tag) ? tag : null;
}

export class VisitQueries {
  private readonly ins: StatementSync;
  private readonly del: StatementSync;

  constructor(db: DatabaseSync) {
    this.ins = db.prepare('INSERT INTO visit_events (at, kind, client_hash, is_new, ref, host, path, touch, version, lang, ms, bg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    this.del = db.prepare('DELETE FROM visit_events WHERE at < ?');
  }

  insert(row: VisitRow, now: number, lang: string | null = null): void {
    this.ins.run(new Date(now).toISOString(), row.kind, row.clientHash, row.isNew, row.ref, row.host, row.path, row.touch, row.version, lang, row.ms ?? null, row.bg ?? null);
  }

  /** §1.4: deletes the rows older than 90 days; returns how many. */
  purge(now: number): number {
    return Number(this.del.run(new Date(now - VISIT_KEEP_DAYS * DAY_MS).toISOString()).changes);
  }
}
