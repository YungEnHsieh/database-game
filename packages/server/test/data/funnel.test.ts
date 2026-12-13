/**
 * docs/SPEC-ref-tracking.md §3.3: the funnel query (db/funnel.ts) over a hand-made day of visits and matches — every count,
 * left_early not counting, attribution staying with the first visit; and the 500-row cap.
 * docs/SPEC-visit-funnel.md §3.3: + `ready` / `entered` (within 24 h of the first visit).
 * In-memory database only.
 * Run with: npm test
 */
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { capRows, FUNNEL_OTHER, growthFunnel, type FunnelRow } from '../../src/db/funnel.js';
import { openDb } from '../../src/db/open.js';
import { clientHash } from '../../src/db/store.js';
import { VisitQueries, type VisitRow } from '../../src/db/visits.js';

const H = 3_600_000;
const D = Date.UTC(2026, 10, 10, 10); // 2026-11-10 10:00 UTC
const NOW = Date.UTC(2026, 10, 17, 12);

const cid = (n: number) => n.toString(16).padStart(16, '0');

function land(q: VisitQueries, c: number, at: number, o: Partial<VisitRow> = {}): void {
  q.insert({ kind: 'land', clientHash: clientHash(cid(c)), isNew: 1, ref: 'a', host: 'reddit.com', path: '/', touch: 0, version: '2.46.0', ...o }, at);
}
function start(q: VisitQueries, c: number, at: number, kind: VisitRow['kind'] = 'start'): void {
  q.insert({ kind, clientHash: clientHash(cid(c)), isNew: 0, ref: null, host: null, path: '/', touch: 0, version: '2.46.0' }, at);
}

let matchN = 0;
/** A finished match of browser `c` (plus a bot) that ended at `endedAt`. */
function played(db: DatabaseSync, c: number, endedAt: number, o: { leftEarly?: boolean; source?: string } = {}): void {
  const id = `m${++matchN}`;
  const at = new Date(endedAt).toISOString();
  db.prepare(
    `INSERT INTO matches (id, schema, version, room_id, mode, started_at, ended_at, duration_ms, end_reason, islands, island_names, humans, bots, hp_timeline, source)
     VALUES (?, 2, 'test', ?, 'duel', ?, ?, 60000, 'hp', 2, '[]', 1, 1, '[]', ?)`,
  ).run(id, id, at, at, o.source ?? 'live');
  const ins = db.prepare(
    `INSERT INTO match_players (match_id, pid, seat, client_hash, nick, human, bot_profile, bot_wpm, weapon, result, final_hp, kills, deaths, joined_at_ms, left_early,
       keystrokes, shots, hits, dmg_dealt, dmg_taken, teleports, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'wand', 'loss', 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, 0, '{}')`,
  );
  ins.run(id, 'p1', 0, clientHash(cid(c)), 'me', 1, null, null, o.leftEarly ? 1 : 0);
  ins.run(id, 'p2', 1, null, 'bot', 0, 'human', 45, 0);
}

test('funnel: one day of ref=a, every count', () => {
  const db = openDb(':memory:');
  const q = new VisitQueries(db);
  // Five new browsers on 2026-11-10 from ref=a.
  land(q, 1, D, { touch: 1 }); // touch; start; 1 match in 24 h
  start(q, 1, D + 60_000);
  played(db, 1, D + 2 * H);
  played(db, 1, D + 3 * H, { source: 'sim' }); // not a live match: not counted
  land(q, 2, D + 60_000); // start; 2 matches in 24 h
  start(q, 2, D + 2 * 60_000);
  played(db, 2, D + 1 * H);
  played(db, 2, D + 20 * H);
  land(q, 3, D + 2 * 60_000); // start; its only match was left early
  start(q, 3, D + 3 * 60_000);
  played(db, 3, D + 1 * H, { leftEarly: true });
  land(q, 4, D + 3 * 60_000); // back at hour 30 from ref=b: returned, still counted under a
  land(q, 4, D + 3 * 60_000 + 30 * H, { ref: 'b', isNew: 0 });
  land(q, 5, D + 4 * 60_000); // nothing else
  // docs/SPEC-visit-funnel.md §3.3: 4 of the 5 have `ready`, 3 have `enter` — browser 4's at hour 25 (outside the 24 h).
  for (const c of [1, 2, 3, 4]) start(q, c, D + (c + 1) * 60_000 - 1000, 'ready');
  start(q, 1, D + 50_000, 'enter');
  start(q, 2, D + 90_000, 'enter');
  start(q, 4, D + 3 * 60_000 + 25 * H, 'enter');
  // A browser from before the feature (is_new = 0): lands only.
  land(q, 6, D + 5 * 60_000, { isNew: 0 });
  // A new browser from ref=c whose first match ends at hour 25: not played1, but returned.
  land(q, 7, D + 6 * 60_000, { ref: 'c', host: null });
  played(db, 7, D + 6 * 60_000 + 25 * H);

  const f = growthFunnel(db, NOW, 14);
  assert.equal(f.days, 14);
  assert.equal(f.generatedAt, '2026-11-17T12:00:00Z');
  const zero = { lands: 0, newBrowsers: 0, newTouch: 0, ready: 0, entered: 0, started: 0, played1: 0, played2: 0, returned: 0 };
  assert.deepEqual(f.rows, [
    { ...zero, day: '2026-11-11', ref: 'b', host: 'reddit.com', lands: 1 },
    { day: '2026-11-10', ref: 'a', host: 'reddit.com', lands: 6, newBrowsers: 5, newTouch: 1, ready: 4, entered: 2, started: 3, played1: 2, played2: 1, returned: 1 },
    { ...zero, day: '2026-11-10', ref: 'c', host: null, lands: 1, newBrowsers: 1, returned: 1 },
  ]);

  // Only the last `days` UTC days: days=7 from 2026-11-17 starts at 2026-11-11.
  assert.deepEqual(
    growthFunnel(db, NOW, 7).rows.map((r) => [r.day, r.ref]),
    [['2026-11-11', 'b']],
  );
  // A browser counts as new once: its earliest land, even if a later land also says is_new = 1.
  land(q, 1, D + 50 * H, { ref: 'z' });
  const again = growthFunnel(db, NOW, 14).rows;
  assert.equal(again.find((r) => r.ref === 'z')!.newBrowsers, 0);
  assert.equal(again.find((r) => r.ref === 'a')!.newBrowsers, 5);
});

test('funnel: over 500 rows, each day folds its tail into (other)', () => {
  const r = (day: string, i: number): FunnelRow => ({ day, ref: `r${i}`, host: null, lands: 1, newBrowsers: 1, newTouch: 0, ready: 1, entered: 1, started: 1, played1: 0, played2: 0, returned: 0 });
  const one = Array.from({ length: 501 }, (_, i) => r('2026-11-17', i));
  const capped = capRows(one);
  assert.equal(capped.length, 500);
  assert.deepEqual(capped.slice(0, 499), one.slice(0, 499));
  assert.deepEqual(capped[499], { day: '2026-11-17', ref: null, host: FUNNEL_OTHER, lands: 2, newBrowsers: 2, newTouch: 0, ready: 2, entered: 2, started: 2, played1: 0, played2: 0, returned: 0 });
  // Two days, 300 rows each → 250 per day (249 + other).
  const two = [...Array.from({ length: 300 }, (_, i) => r('2026-11-17', i)), ...Array.from({ length: 300 }, (_, i) => r('2026-11-16', i))];
  const c2 = capRows(two);
  assert.equal(c2.length, 500);
  assert.equal(c2.filter((x) => x.host === FUNNEL_OTHER).length, 2);
  assert.equal(c2.find((x) => x.day === '2026-11-16' && x.host === FUNNEL_OTHER)!.lands, 51);
  assert.equal(capRows(one.slice(0, 500)).length, 500);
});
