/** The match database: round trip, constraints, rebuild, migrations (spec v2.12). Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert, { deepStrictEqual } from 'node:assert/strict';
import { TICK_MS, EVENT_SCHEMA, type MatchEvent, type MatchRecord } from '@typewizard/shared';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb } from '../../src/db/open.js';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { readEvents, readMatches, rebuildSummaries } from '../../src/db/read.js';
import { SqliteSink, packEvents, unpackEvents } from '../../src/db/store.js';
import { Room } from '../../src/Room.js';
import { botDuel, words } from '../support/duel.js';
import { FIXTURE_DIR } from '../support/fixtures.js';
import { legacyCopyMatches, legacyReadEvents, legacyWriteEvents } from '../support/legacy-events.js';

test('database round trip', () => {
  // Round trip through an in-memory database.
  const db = openDb(':memory:');
  const sink = new SqliteSink(db, { quiet: true });
  const { record, events } = botDuel(7, { sink });
  const back = readMatches(db);
  assert(back.length === 1, `expected 1 match in the db, got ${back.length}`);
  deepStrictEqual(back[0], record, 'readMatches should return the written record');
  const evs = readEvents(db, record.id);
  assert(evs.length === events.length && evs.length > 50, `readEvents: ${evs.length} vs ${events.length} written`);
  assert(evs.every((e, i) => e.seq === i), 'event seq should be 0..n-1');
  deepStrictEqual(evs, events, 'readEvents should return the written events');
  const counts = db.prepare('SELECT (SELECT COUNT(*) FROM matches) m, (SELECT COUNT(*) FROM match_players) p, (SELECT COUNT(*) FROM match_events) e, (SELECT SUM(n) FROM match_events) n').get()!;
  assert(Number(counts.m) === 1 && Number(counts.p) === 2 && Number(counts.e) === 1 && Number(counts.n) === events.length, `row counts ${JSON.stringify(counts)}`);

  // v2.13 (event schema 2): shotResult.shatter and teleportCancel survive the round trip and are summarized.
  {
    let found: ReturnType<typeof botDuel> | null = null;
    for (let seed = 100; seed < 160 && !found; seed++) {
      const d = botDuel(seed, { sink }, [85, 'frost', 85, 'frost']);
      if (d.events.some((e) => e.type === 'shotResult' && e.shatter) && d.events.some((e) => e.type === 'teleportCancel')) found = d;
    }
    assert(found, 'no frost duel with both a (thaw) shatter and a teleportCancel');
    deepStrictEqual(readEvents(db, found.record.id), found.events, 'schema-2 events round trip');
    deepStrictEqual(readMatches(db).find((m) => m.id === found!.record.id), found.record, 'schema-2 record round trip');
    const es = db.prepare('SELECT event_schema FROM matches WHERE id = ?').get(found.record.id)!;
    assert(Number(es.event_schema) === 11 && EVENT_SCHEMA === 11, `event_schema should be 11 (docs/SPEC-wind-staff.md), got ${es.event_schema}`);
    const shat = found.events.reduce((n, e) => n + (e.type === 'shotResult' && e.shatter ? e.shatter : 0), 0);
    const cancels = found.events.filter((e) => e.type === 'teleportCancel').length;
    const recs = found.record.players;
    assert(recs.reduce((n, p) => n + p.shatterDealt, 0) === shat && recs.reduce((n, p) => n + p.shatterTaken, 0) === shat, 'shatter totals');
    assert(recs.reduce((n, p) => n + p.teleportsCancelled, 0) === cancels && recs.every((p) => p.lockedMs === 0), 'cancel totals / lockedMs 0');
    // v2.20: schema-4 events (thawBy) rebuild to the same summaries.
    const rowsBefore = db.prepare('SELECT * FROM match_players WHERE match_id = ? ORDER BY seat').all(found.record.id);
    rebuildSummaries(db);
    deepStrictEqual(db.prepare('SELECT * FROM match_players WHERE match_id = ? ORDER BY seat').all(found.record.id), rowsBefore, 'schema-4 rebuild changed match_players');
    assert(found.events.some((e) => e.type === 'shotResult' && e.thaw && e.thawBy), 'schema-4 frost duel carries thawBy');
    // SPEC-events-storage: deleting a match deletes its match_events row (ON DELETE CASCADE).
    db.prepare('DELETE FROM matches WHERE id <> ?').run(record.id);
    assert(Number(db.prepare('SELECT COUNT(*) n FROM match_events').get()!.n) === 1, 'match_events rows of deleted matches are gone');
    assert(readEvents(db, found.record.id).length === 0, 'a deleted match reads no events');
  }

  // Foreign keys are enforced.
  let fkFailed = false;
  try {
    db.prepare("INSERT INTO match_events (match_id, n, format, data) VALUES ('no-such-match', 0, 1, x'')").run();
  } catch {
    fkFailed = true;
  }
  assert(fkFailed, 'an event for a missing match must fail its foreign key');
  let checkFailed = false;
  try {
    db.prepare(
      `INSERT INTO match_players (match_id, pid, seat, client_hash, nick, human, bot_profile, bot_wpm, weapon, result, final_hp, kills, deaths,
        joined_at_ms, left_early, keystrokes, shots, hits, dmg_dealt, dmg_taken, teleports, summary)
       VALUES (?, 'x', 9, NULL, 'x', 1, 'human', 50, 'wand', 'loss', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '{}')`,
    ).run(record.id);
  } catch {
    checkFailed = true;
  }
  assert(checkFailed, 'a human row with bot fields must fail the CHECK');

  // Rebuilding the cached summaries from the events changes nothing.
  const before = db.prepare('SELECT * FROM match_players ORDER BY match_id, seat').all();
  const hpBefore = db.prepare('SELECT hp_timeline, first_hit_ms FROM matches').all();
  assert(rebuildSummaries(db) === 1, 'rebuildSummaries should rebuild the one live match');
  deepStrictEqual(db.prepare('SELECT * FROM match_players ORDER BY match_id, seat').all(), before, 'rebuild changed match_players');
  deepStrictEqual(db.prepare('SELECT hp_timeline, first_hit_ms FROM matches').all(), hpBefore, 'rebuild changed matches');
  // v2.21.2: a row summarized before wpmIntra existed gets it back from the events, everything else unchanged.
  db.exec(`UPDATE match_players SET summary = json_remove(summary, '$.wpmIntra')`);
  assert((db.prepare(`SELECT COUNT(*) AS n FROM match_players WHERE json_type(summary, '$.wpmIntra') IS NULL`).get() as { n: number }).n === before.length, 'old rows lack wpmIntra');
  rebuildSummaries(db);
  deepStrictEqual(db.prepare('SELECT * FROM match_players ORDER BY match_id, seat').all(), before, 'rebuild must restore wpmIntra and nothing else');

  // A failing write (duplicate id) is logged and swallowed, never thrown into the Room.
  const err = console.error;
  let logged = 0;
  console.error = () => void logged++;
  const failed = sink.write({ record, events });
  console.error = err;
  assert(failed === null, 'a failed write returns no award');
  assert(logged === 1 && Number(db.prepare('SELECT COUNT(*) n FROM matches').get()!.n) === 1, 'a failed write should be logged and rolled back');
  db.close();

  // Migrations are applied once; reopening only reads.
  const dir = mkdtempSync(join(tmpdir(), 'tw-db-'));
  try {
    const file = join(dir, 'nested', 'test.sqlite');
    openDb(file).close();
    const db2 = openDb(file);
    const n = Number(db2.prepare('SELECT COUNT(*) n FROM schema_migrations').get()!.n);
    db2.close();
    assert(n === MIGRATIONS.length, `schema_migrations should have ${MIGRATIONS.length} rows after two opens, has ${n}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Timing of one write (duel above; an FFA here).
  let ffaRec: MatchRecord | null = null;
  const db3 = openDb(':memory:');
  const sink3 = new SqliteSink(db3, { quiet: true });
  {
    let now = 12_000_000;
    const room = new Room('dbffa', 'ffa', words, now, { sink: sink3, onRecord: (r) => (ffaRec = r) });
    for (let i = 0; i < 6; i++) room.addBot(50, undefined, now, true);
    for (let i = 0; i < 20_000 && !ffaRec; i++) {
      now += TICK_MS;
      room.tick(now);
    }
    assert(ffaRec, 'db ffa never ended');
    console.log(
      `db ok — round trip, FKs, CHECK, rebuild, migrations; sink.write duel ${sink.lastWriteMs.toFixed(1)} ms (${events.length} events), ` +
        `ffa ${sink3.lastWriteMs.toFixed(1)} ms (${room.events.length} events)`,
    );
  }
  db3.close();
});

/** A database at migration 17 (the old `events` table), foreign keys on. */
function db17(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((m) => m.version <= 17)) {
    db.exec(m.sql);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, new Date().toISOString());
  }
  return db;
}

const count = (db: DatabaseSync, sql: string, ...args: string[]) => Number(Object.values(db.prepare(sql).get(...args)!)[0]);

test('match_events: pack / unpack (docs/SPEC-events-storage.md)', () => {
  // Every fixture: the blob gives back what the old table gave (t rounded, no pid on system events, rename's doer in `by`).
  const old = db17();
  old.exec('PRAGMA foreign_keys = OFF'); // fixture matches have no matches / match_players rows
  const files = readdirSync(FIXTURE_DIR).filter((f) => /^summarize-.*\.json$/.test(f));
  assert(files.length > 0, 'no summarize fixtures');
  for (const f of files) {
    const { events } = JSON.parse(readFileSync(join(FIXTURE_DIR, f), 'utf8')) as { events: MatchEvent[] };
    legacyWriteEvents(old, f, events);
    const p = packEvents(events);
    assert(p.n === events.length && p.format === 1, `${f}: n / format`);
    deepStrictEqual(unpackEvents(p.format, p.data), legacyReadEvents(old, f), `${f}: unpack(pack) = the old table read back`);
    // The fixtures' t are whole ms; the old t_ms column rounded, so must the blob.
    const frac = events.map((e, i) => ({ ...e, t: e.t + (i % 2 ? 0.4 : 0.6) }));
    legacyWriteEvents(old, `${f} frac`, frac);
    const q = packEvents(frac);
    deepStrictEqual(unpackEvents(q.format, q.data), legacyReadEvents(old, `${f} frac`), `${f}: fractional t rounds like the old column`);
  }
  old.close();
  const evs = botDuel(11).events;
  assert.throws(() => packEvents(evs.filter((e) => e.seq !== 3)), /seq/, 'a seq gap must throw');
  assert.throws(() => unpackEvents(2, packEvents(evs).data), /format/, 'an unknown format must throw');
  // Only 018 uses the new Migration fields (docs/SPEC-default-staff-recolor.md §3: 021 also has a `run`, no vacuum).
  deepStrictEqual(MIGRATIONS.filter((m) => m.run).map((m) => m.version), [18, 21], 'run only on 018 and 021');
  deepStrictEqual(MIGRATIONS.filter((m) => m.vacuum).map((m) => m.version), [18], 'vacuum only on 018');
});

test('migration 018_match_events', () => {
  const cur = openDb(':memory:');
  const sink = new SqliteSink(cur, { quiet: true });
  const d1 = botDuel(21, { sink });
  const d2 = botDuel(22, { sink }, [85, 'frost', 85, 'fire']);
  const d3 = botDuel(23, { sink }); // stored without events (like the jsonl imports)

  const db = db17();
  legacyCopyMatches(cur, db, [d3.record.id]);
  const before = [d1, d2].map((d) => legacyReadEvents(db, d.record.id));
  assert(migrate(db) === MIGRATIONS.filter((m) => m.version >= 18).length, 'migrate applies 018 (and every later one)');
  deepStrictEqual(readEvents(db, d1.record.id), before[0], '018: the first match reads the same');
  deepStrictEqual(readEvents(db, d2.record.id), before[1], '018: the second match reads the same');
  deepStrictEqual(readEvents(db, d1.record.id), d1.events, '018: = the events written');
  deepStrictEqual(readEvents(db, d3.record.id), [], '018: the match without events reads none');
  assert(count(db, 'SELECT COUNT(*) FROM match_events') === 2 && count(db, 'SELECT COUNT(*) FROM match_events WHERE match_id = ?', d3.record.id) === 0, '018: one row per match with events');
  assert(count(db, 'SELECT SUM(n) FROM match_events') === d1.events.length + d2.events.length, '018: SUM(n)');
  assert(count(db, "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('events', 'events_match_type', 'events_type')") === 0, '018: events table and indexes gone');
  assert(db.prepare('PRAGMA foreign_key_check').all().length === 0, '018: foreign keys hold');
  db.close();

  // A seq gap fails the whole migration; the old table stays as it was.
  const bad = db17();
  legacyCopyMatches(cur, bad, [d1.record.id, d2.record.id, d3.record.id]);
  legacyWriteEvents(bad, d1.record.id, d1.events.filter((e) => e.seq !== 5));
  const rows = legacyReadEvents(bad, d1.record.id);
  assert.throws(() => migrate(bad), /seq/, '018 with a seq gap must throw');
  deepStrictEqual(legacyReadEvents(bad, d1.record.id), rows, '018 rolled back: the events table is untouched');
  assert(count(bad, "SELECT COUNT(*) FROM sqlite_master WHERE name = 'match_events'") === 0, '018 rolled back: no match_events');
  assert(count(bad, 'SELECT MAX(version) FROM schema_migrations') === 17, '018 rolled back: not recorded');
  bad.close();
  cur.close();
});
