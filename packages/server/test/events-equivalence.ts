/**
 * docs/SPEC-events-storage.md §3 等價性: migration 018 against a real snapshot (at migration 17). Two copies in a temp dir
 * (the snapshot itself is never opened for writing): the "before" copy is read with the old code (test/support/legacy-events.ts),
 * the "after" copy is migrated with openDb. Every match's JSON.stringify(readEvents) must hash the same, and one
 * rebuildSummaries must leave the same summary columns as the old rebuild did. Prints sizes and timings; exit 1 on any difference.
 * Not part of npm test (it needs a snapshot); without one it says so and exits 0.
 *
 * Run with: npx tsx test/events-equivalence.ts <snapshot.sqlite>     (from packages/server)
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db/open.js';
import { readEvents, rebuildSummaries } from '../src/db/read.js';
import { legacyReadEvents, legacyRebuildSummaries } from './support/legacy-events.js';

const arg = process.argv[2];
const snap = arg && resolve(process.env.INIT_CWD ?? process.cwd(), arg);
if (!snap || !existsSync(snap)) {
  console.log(`events-equivalence: no snapshot${arg ? ` at ${snap}` : ' given'} — skipped (usage: npx tsx test/events-equivalence.ts <snapshot.sqlite>)`);
  process.exit(0);
}

const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const mb = (f: string) => ((statSync(f).size + (existsSync(`${f}-wal`) ? statSync(`${f}-wal`).size : 0)) / 1e6).toFixed(1);
const count = (db: DatabaseSync, sql: string) => Number(Object.values(db.prepare(sql).get()!)[0]);
/** Summary columns after a rebuild: matches' hp_timeline / first_hit_ms and every match_players column, per row. */
const summaries = (db: DatabaseSync) =>
  new Map<string, string>([
    ...(db.prepare('SELECT id, hp_timeline, first_hit_ms FROM matches').all() as Record<string, unknown>[]).map((r): [string, string] => [`m ${r.id}`, sha(r)]),
    ...(db.prepare('SELECT * FROM match_players').all() as Record<string, unknown>[]).map((r): [string, string] => [`p ${r.match_id} ${r.pid}`, sha(r)]),
  ]);

const dir = mkdtempSync(join(tmpdir(), 'tw-events-'));
let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};
try {
  const before = join(dir, 'before.sqlite');
  const after = join(dir, 'after.sqlite');
  copyFileSync(snap, before);
  copyFileSync(snap, after);
  console.log(`snapshot ${mb(snap)} MB, copies in ${dir}`);

  // ---- before: the old table, the old reader, the old rebuild
  const b = new DatabaseSync(before);
  const v = count(b, 'SELECT MAX(version) FROM schema_migrations');
  if (v !== 17) throw new Error(`the snapshot is at migration ${v}; this check needs one at 17 (the last with the events table)`);
  const ids = (b.prepare('SELECT id FROM matches ORDER BY id').all() as { id: string }[]).map((r) => r.id);
  const hashes = new Map<string, string>();
  let nEvents = 0;
  let withEvents = 0;
  for (const id of ids) {
    const ev = legacyReadEvents(b, id);
    nEvents += ev.length;
    if (ev.length) withEvents++;
    hashes.set(id, sha(ev));
  }
  const rebuiltBefore = legacyRebuildSummaries(b);
  const sumBefore = summaries(b);
  b.close();
  console.log(`before: ${ids.length} matches, ${withEvents} with events, ${nEvents} events, ${rebuiltBefore} rebuilt`);

  // ---- after: openDb migrates (018 + VACUUM), then the new reader and rebuild
  const t0 = performance.now();
  const a = openDb(after);
  console.log(`openDb (migration + VACUUM) ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  let same = 0;
  for (const id of ids) if (sha(readEvents(a, id)) === hashes.get(id)) same++;
  check(same === ids.length, `readEvents: ${same} / ${ids.length} matches hash the same (${withEvents} with events)`);
  const rebuiltAfter = rebuildSummaries(a);
  check(rebuiltAfter === rebuiltBefore, `rebuildSummaries: ${rebuiltAfter} matches (before ${rebuiltBefore})`);
  const sumAfter = summaries(a);
  let rowsSame = 0;
  for (const [k, h] of sumBefore) if (sumAfter.get(k) === h) rowsSame++;
  check(rowsSame === sumBefore.size && sumAfter.size === sumBefore.size, `summary rows: ${rowsSame} / ${sumBefore.size} the same (matches + match_players)`);
  check(count(a, "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('events', 'events_match_type', 'events_type')") === 0, 'no events table or index');
  const rows = count(a, 'SELECT COUNT(*) FROM match_events');
  const n = count(a, 'SELECT COALESCE(SUM(n), 0) FROM match_events');
  check(rows === withEvents && n === nEvents, `match_events: ${rows} rows, SUM(n) ${n}`);
  const fk = a.prepare('PRAGMA foreign_key_check').all().length;
  check(fk === 0, `foreign_key_check: ${fk} violation(s)`);
  const integrity = (a.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[]).map((r) => r.integrity_check).join('; ');
  check(integrity === 'ok', `integrity_check: ${integrity}`);
  a.close();
  console.log(`size: ${mb(snap)} MB → ${mb(after)} MB`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `events-equivalence: ${failed} check(s) FAILED` : 'events-equivalence: all checks passed');
process.exit(failed ? 1 : 0);
