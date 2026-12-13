/**
 * docs/SPEC-ref-tracking.md §1.5: the new-player funnel behind GET /api/growth/funnel — counts only (no row, no hash, no id),
 * grouped by (UTC day, ref, host). A pure function of the database and "now" (the endpoint and the tests share it).
 *
 * A new browser = its earliest `land` with is_new = 1 and a client_hash (its first visit); its attribution (ref, host, touch)
 * and day are that row's for good. `lands` counts every land event by its own day / ref / host. "Played a match" = a
 * match_players row (human, not left early) with that client_hash in a `live` match whose ended_at falls in the window.
 * docs/SPEC-visit-funnel.md §1.4: + `ready` / `entered` — new browsers with a `ready` / `enter` event within 24 h of their first
 * visit (0 for days before the feature). Counts only; load times are not returned.
 */
import type { DatabaseSync } from 'node:sqlite';

export const FUNNEL_DAYS_DEFAULT = 14;
export const FUNNEL_DAYS_MAX = 60;
/** §1.5: at most this many rows; past it, each day keeps its biggest rows and folds the rest into `(other)`. */
export const FUNNEL_ROWS_MAX = 500;
export const FUNNEL_OTHER = '(other)';
const DAY_MS = 86_400_000;

export interface FunnelRow {
  day: string;
  ref: string | null;
  host: string | null;
  lands: number;
  newBrowsers: number;
  newTouch: number;
  ready: number;
  entered: number;
  started: number;
  played1: number;
  played2: number;
  returned: number;
}

export interface Funnel {
  generatedAt: string;
  days: number;
  rows: FunnelRow[];
}

const COUNTS = ['lands', 'newBrowsers', 'newTouch', 'ready', 'entered', 'started', 'played1', 'played2', 'returned'] as const;

// A finished match of this browser (`c`) that counts, ended in [lo, hi).
const PLAYED = `FROM match_players mp JOIN matches m ON m.id = mp.match_id
  WHERE mp.client_hash = nb.c AND mp.human = 1 AND mp.left_early = 0 AND m.source = 'live'`;

const NEW_BROWSERS = `
WITH firsts AS (
  SELECT client_hash AS c, at, ref, host, touch, ROW_NUMBER() OVER (PARTITION BY client_hash ORDER BY at, id) AS k
  FROM visit_events WHERE kind = 'land' AND is_new = 1 AND client_hash IS NOT NULL
),
nb AS (
  SELECT c, at, substr(at, 1, 10) AS day, ref, host, touch,
    strftime('%Y-%m-%dT%H:%M:%fZ', at, '+1 day') AS at24,
    strftime('%Y-%m-%dT%H:%M:%fZ', at, '+2 days') AS at48
  FROM firsts WHERE k = 1 AND at >= :since
),
per AS (
  SELECT day, ref, host, touch,
    EXISTS (SELECT 1 FROM visit_events s WHERE s.client_hash = nb.c AND s.kind = 'ready' AND s.at >= nb.at AND s.at < nb.at24) AS ready,
    EXISTS (SELECT 1 FROM visit_events s WHERE s.client_hash = nb.c AND s.kind = 'enter' AND s.at >= nb.at AND s.at < nb.at24) AS entered,
    EXISTS (SELECT 1 FROM visit_events s WHERE s.client_hash = nb.c AND s.kind = 'start' AND s.at >= nb.at AND s.at < nb.at24) AS started,
    (SELECT COUNT(*) ${PLAYED} AND m.ended_at >= nb.at AND m.ended_at < nb.at24) AS played,
    (EXISTS (SELECT 1 FROM visit_events l WHERE l.client_hash = nb.c AND l.kind = 'land' AND l.at >= nb.at24 AND l.at < nb.at48)
      OR EXISTS (SELECT 1 ${PLAYED} AND m.ended_at >= nb.at24 AND m.ended_at < nb.at48)) AS returned
  FROM nb
)
SELECT day, ref, host, COUNT(*) AS newBrowsers, SUM(touch) AS newTouch, SUM(ready) AS ready, SUM(entered) AS entered, SUM(started) AS started,
  SUM(played >= 1) AS played1, SUM(played >= 2) AS played2, SUM(returned) AS returned
FROM per GROUP BY day, ref, host`;

const LANDS = `SELECT substr(at, 1, 10) AS day, ref, host, COUNT(*) AS lands FROM visit_events
WHERE kind = 'land' AND at >= :since GROUP BY day, ref, host`;

type Raw = Record<string, unknown>;

/** §1.5: the funnel of the last `days` UTC days (today included) as of `now` (ms). */
export function growthFunnel(db: DatabaseSync, now: number, days = FUNNEL_DAYS_DEFAULT): Funnel {
  const since = new Date(now - (days - 1) * DAY_MS).toISOString().slice(0, 10) + 'T00:00:00.000Z';
  const rows = new Map<string, FunnelRow>();
  const row = (r: Raw): FunnelRow => {
    const day = String(r.day);
    const ref = r.ref == null ? null : String(r.ref);
    const host = r.host == null ? null : String(r.host);
    const key = JSON.stringify([day, ref, host]);
    let x = rows.get(key);
    if (!x) {
      x = { day, ref, host, lands: 0, newBrowsers: 0, newTouch: 0, ready: 0, entered: 0, started: 0, played1: 0, played2: 0, returned: 0 };
      rows.set(key, x);
    }
    return x;
  };
  for (const r of db.prepare(LANDS).all({ since }) as Raw[]) row(r).lands = Number(r.lands);
  for (const r of db.prepare(NEW_BROWSERS).all({ since }) as Raw[]) {
    const x = row(r);
    for (const k of COUNTS) if (k !== 'lands') x[k] = Number(r[k] ?? 0);
  }
  const sorted = [...rows.values()].sort(
    (a, b) =>
      (a.day < b.day ? 1 : a.day > b.day ? -1 : 0) ||
      b.newBrowsers - a.newBrowsers ||
      b.lands - a.lands ||
      (a.ref ?? '').localeCompare(b.ref ?? '') ||
      (a.host ?? '').localeCompare(b.host ?? ''),
  );
  return { generatedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), days, rows: capRows(sorted) };
}

/**
 * §1.5: over FUNNEL_ROWS_MAX rows → each day keeps at most floor(500 / days present) rows: its first ones (already sorted)
 * and one `ref: null, host: "(other)"` row summing the rest of that day.
 */
export function capRows(sorted: FunnelRow[]): FunnelRow[] {
  if (sorted.length <= FUNNEL_ROWS_MAX) return sorted;
  const byDay = new Map<string, FunnelRow[]>();
  for (const r of sorted) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const per = Math.max(1, Math.floor(FUNNEL_ROWS_MAX / byDay.size));
  const out: FunnelRow[] = [];
  for (const [day, list] of byDay) {
    if (list.length <= per) {
      out.push(...list);
      continue;
    }
    const other: FunnelRow = { day, ref: null, host: FUNNEL_OTHER, lands: 0, newBrowsers: 0, newTouch: 0, ready: 0, entered: 0, started: 0, played1: 0, played2: 0, returned: 0 };
    for (const r of list.slice(per - 1)) for (const k of COUNTS) other[k] += r[k];
    out.push(...list.slice(0, per - 1), other);
  }
  return out;
}
