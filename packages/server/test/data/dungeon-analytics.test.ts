/**
 * docs/SPEC-pve-launch.md §5: the report's 副本 tab (analytics `dungeonData`) against hand-written rows in an in-memory
 * database with the real schema (the server's migrations, as the other analytics tests): every block's numbers are worked
 * out by hand below. Also: no rows, and a database from before the dungeon migrations (or before `dungeon_runs.wpm`, or before
 * migration 036's flawless columns). docs/SPEC-pve-flawless.md §6: the flawless rate per stage, the accounts with a flawless
 * clear, the funnel's "chapter 1 all flawless". Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { GRIMOIRE_FULL, STAGES, inGrimoire } from '@typewizard/shared';
import { DUNGEON_ALL, DUNGEON_SIM_CLEAR, buildReportData, dungeonData, dungeonWpmBucket, readDungeonRuns, renderReportHtml, reportVersion, simClearAt, wilson } from '@typewizard/analytics';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { migrate, openDb } from '../../src/db/open.js';

const D1 = '2026-12-01';
const D2 = '2026-12-02';
const OUT = 'abcdefghijklmnopqrstuvwxy'; // longer than any name: never in the book

interface Run {
  user: number | null;
  stage: string;
  weapon: string;
  level: number;
  result: 'cleared' | 'failed' | 'abandoned' | 'aborted';
  ms: number;
  wave: number;
  first?: boolean;
  /** The run's card wpm (`dungeon_runs.wpm`); absent = NULL. */
  wpm?: number;
  /** docs/SPEC-pve-flawless.md: a flawless clear (`dungeon_runs.flawless`). */
  flawless?: boolean;
  version?: string;
  day: string;
}

/** u1 guest, u2 full, u3 guest; `null` = an account deleted since. Two days, two versions, two staffs. */
const RUNS: Run[] = [
  /* r1  */ { user: 1, stage: 'woods-1', weapon: 'wand', level: 1, result: 'cleared', ms: 80_000, wave: 4, first: true, wpm: 24.0, flawless: true, day: D1 },
  /* r2  */ { user: 1, stage: 'woods-2', weapon: 'wand', level: 2, result: 'failed', ms: 50_000, wave: 3, wpm: 26.0, day: D1 },
  /* r3  */ { user: 1, stage: 'woods-2', weapon: 'wand', level: 2, result: 'cleared', ms: 120_000, wave: 4, first: true, wpm: 28.0, flawless: true, day: D2 },
  /* r4  */ { user: 2, stage: 'woods-1', weapon: 'fire', level: 5, result: 'failed', ms: 30_000, wave: 1, wpm: 19.9, day: D1 },
  /* r5  */ { user: 2, stage: 'woods-1', weapon: 'fire', level: 5, result: 'failed', ms: 40_000, wave: 4, day: D1 },
  /* r6  */ { user: 2, stage: 'woods-1', weapon: 'fire', level: 5, result: 'cleared', ms: 100_000, wave: 4, first: true, wpm: 36.0, version: '2.62.0', day: D2 },
  /* r7  */ { user: 2, stage: 'woods-1', weapon: 'wand', level: 5, result: 'cleared', ms: 90_000, wave: 4, wpm: 33.0, flawless: true, version: '2.62.0', day: D2 },
  /* r8  */ { user: 3, stage: 'woods-1', weapon: 'wand', level: 1, result: 'abandoned', ms: 5_000, wave: -1, version: '2.62.0', day: D2 },
  /* r9  */ { user: 3, stage: 'woods-1', weapon: 'wand', level: 1, result: 'abandoned', ms: 20_000, wave: 2, wpm: 30.0, version: '2.62.0', day: D2 },
  /* r10 */ { user: null, stage: 'woods-1', weapon: 'wand', level: 1, result: 'cleared', ms: 110_000, wave: 4, first: true, wpm: 21.0, flawless: true, day: D1 },
  /* r11 */ { user: null, stage: 'woods-3', weapon: 'wand', level: 3, result: 'aborted', ms: 10_000, wave: 0, day: D1 },
  /* r12 */ { user: 2, stage: 'woods-2', weapon: 'fire', level: 5, result: 'cleared', ms: 130_000, wave: 4, first: true, wpm: 37.4, version: '2.62.0', day: D2 },
  /* r13 */ { user: 2, stage: 'woods-3', weapon: 'fire', level: 5, result: 'failed', ms: 60_000, wave: 4, wpm: 37.5, version: '2.62.0', day: D2 },
];

function fill(db: DatabaseSync): void {
  const user = db.prepare('INSERT INTO users (id, kind, created_at, last_seen_at) VALUES (?, ?, ?, ?)');
  user.run(1, 'guest', `${D1}T00:00:00.000Z`, `${D2}T00:00:00.000Z`);
  user.run(2, 'full', `${D1}T00:00:00.000Z`, `${D2}T00:00:00.000Z`);
  user.run(3, 'guest', `${D2}T00:00:00.000Z`, `${D2}T00:00:00.000Z`);
  const run = db.prepare(`INSERT INTO dungeon_runs (id, user_id, stage, weapon, level, result, ms, wave, waves_cleared, submits, misses, chars,
      dmg_taken, xp_gain, coin_gain, first_clear, version, started_at, ended_at, wpm, flawless) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 40, 2, 160, ?, 0, 0, ?, ?, ?, ?, ?, ?)`);
  RUNS.forEach((r, i) => {
    const hh = String(i + 1).padStart(2, '0');
    run.run(`run-${hh}`, r.user, r.stage, r.weapon, r.level, r.result, r.ms, r.wave, r.result === 'cleared' ? 5 : Math.max(0, r.wave), r.flawless ? 0 : 100, r.first ? 1 : 0, r.version ?? '2.61.0', `${r.day}T${hh}:00:00.000Z`, `${r.day}T${hh}:05:00.000Z`, r.wpm ?? null, r.flawless ? 1 : 0);
  });
  const prog = db.prepare('INSERT INTO dungeon_progress (user_id, stage, first_cleared_at, clears, best_ms, flawless_at, flawless) VALUES (?, ?, ?, ?, ?, ?, ?)');
  prog.run(1, 'woods-1', `${D1}T01:05:00.000Z`, 1, 80_000, `${D1}T01:05:00.000Z`, 1);
  prog.run(1, 'woods-2', `${D2}T03:05:00.000Z`, 1, 120_000, `${D2}T03:05:00.000Z`, 1);
  prog.run(2, 'woods-1', `${D2}T06:05:00.000Z`, 2, 90_000, `${D2}T07:05:00.000Z`, 1);
  prog.run(2, 'woods-2', `${D2}T12:05:00.000Z`, 1, 130_000, null, 0);
  const word = db.prepare('INSERT INTO dungeon_words (user_id, word, count, first_at) VALUES (?, ?, ?, ?)');
  const at = `${D1}T01:05:00.000Z`;
  word.run(1, 'mossy', 12, at); // full: 10 points
  word.run(1, 'ferns', 3, at);
  word.run(1, OUT, 9, at); // not a length the book holds: not counted
  word.run(2, 'stone', 4, at);
  word.run(3, 'river', GRIMOIRE_FULL, at);
  word.run(3, 'cloud', 10, at);
  word.run(3, 'grass', 1, at);
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test('dungeon analytics: every block of the 副本 tab against hand-computed numbers', () => {
  const db = openDb(':memory:');
  try {
    fill(db);
    assert.ok(inGrimoire('mossy') && !inGrimoire(OUT));
    assert.equal(readDungeonRuns(db).length, 13);
    assert.deepEqual(Object.fromEntries(readDungeonRuns(db).map((r) => [r.id, r.wpm])), Object.fromEntries(RUNS.map((r, i) => [`run-${String(i + 1).padStart(2, '0')}`, r.wpm ?? null])));
    const data = dungeonData(db);
    assert.equal(data.tables, true);
    assert.deepEqual(data.versions, ['2.62.0', '2.61.0']);
    assert.deepEqual(Object.keys(data.byVersion).sort(), ['*', '2.61.0', '2.62.0']);
    const all = data.byVersion[DUNGEON_ALL]!;
    assert.equal(all.runs, 13);
    assert.equal(all.deletedRuns, 2); // r10, r11

    // --- overview per day
    assert.deepEqual(all.days, [
      // r1 r2 r4 r5 r10 r11; accounts u1 (guest) u2 (full), both on their first day; r10 r11 have no account
      { day: D1, runs: 6, accounts: 2, guests: 1, full: 1, firstTimers: 2, deletedRuns: 2 },
      // r3 r6 r7 r8 r9 r12 r13; u1 u3 guests, u2 full; only u3 is new
      { day: D2, runs: 7, accounts: 3, guests: 2, full: 1, firstTimers: 1, deletedRuns: 0 },
    ]);

    // --- per stage
    const [s1, s2, s3] = all.stages;
    assert.deepEqual(all.stages.map((s) => s.stage), ['woods-1', 'woods-2', 'woods-3']);
    const n1 = STAGES['woods-1'].waves.length;
    assert.ok(n1 >= 5);
    // woods-1: r1 r4 r5 r6 r7 r8 r9 r10
    assert.deepEqual(
      { started: s1!.started, cleared: s1!.cleared, failed: s1!.failed, abandoned: s1!.abandoned, aborted: s1!.aborted, firstClears: s1!.firstClears, accounts: s1!.accounts },
      { started: 8, cleared: 4, failed: 2, abandoned: 2, aborted: 0, firstClears: 3, accounts: 3 },
    );
    assert.deepEqual(s1!.rate, wilson(4, 6));
    assert.ok(near(s1!.rate.p, (100 * 4) / 6));
    // r4 died in wave index 1 (第 2 段), r5 in index 4 (第 5 段)
    assert.deepEqual(s1!.failAt, Object.assign(new Array(n1).fill(0), { 1: 1, 4: 1 }));
    // r8 gave up in the countdown (index 0), r9 in wave index 2 (index 3)
    assert.deepEqual(s1!.abandonAt, Object.assign(new Array(n1 + 1).fill(0), { 0: 1, 3: 1 }));
    // cleared ms 80, 90, 100, 110 s → median 95 s, P90 = 100 + 0.7 × 10
    assert.equal(s1!.clearMsMedian, 95_000);
    assert.ok(near(s1!.clearMsP90, 107_000));
    // woods-2: r2 (failed, wave index 3) r3 r12
    assert.deepEqual([s2!.started, s2!.cleared, s2!.failed, s2!.abandoned, s2!.aborted, s2!.firstClears, s2!.accounts], [3, 2, 1, 0, 0, 2, 2]);
    assert.deepEqual(s2!.rate, wilson(2, 3));
    assert.equal(s2!.failAt[3], 1);
    assert.equal(s2!.failAt.reduce((a, b) => a + b, 0), 1);
    assert.equal(s2!.clearMsMedian, 125_000);
    assert.ok(near(s2!.clearMsP90, 129_000));
    // woods-3: r11 (aborted, a deleted account) r13 (failed, wave index 4): nothing cleared
    assert.deepEqual([s3!.started, s3!.cleared, s3!.failed, s3!.abandoned, s3!.aborted, s3!.firstClears, s3!.accounts], [2, 0, 1, 0, 1, 0, 1]);
    assert.equal(s3!.rate.p, 0);
    assert.equal(s3!.failAt[4], 1);
    assert.ok(Number.isNaN(s3!.clearMsMedian) && Number.isNaN(s3!.clearMsP90));

    // --- docs/SPEC-pve-flawless.md §6: woods-1's flawless clears r1 r7 r10 of 4 cleared, by u1 and u2 (r10's account is
    // deleted); woods-2's r3 of 2, by u1; woods-3 none cleared
    assert.deepEqual([s1!.flawless, s1!.flawlessAccounts], [3, 2]);
    assert.deepEqual(s1!.flawlessRate, wilson(3, 4));
    assert.deepEqual([s2!.flawless, s2!.flawlessAccounts], [1, 1]);
    assert.deepEqual(s2!.flawlessRate, wilson(1, 2));
    assert.deepEqual([s3!.flawless, s3!.flawlessAccounts], [0, 0]);
    assert.equal(all.funnel.chapter1Flawless, 0, 'nobody has woods-3 flawless');

    // --- against the simulation (decided runs by their own card wpm; the sim column interpolated at the bucket's centre)
    // live buckets: woods-1 r4 (19.9) r10 (21.0) → 20, r1 (24.0) → 25, r6 (36.0) r7 (33.0) → 35; woods-2 r2 (26.0) → 25,
    // r3 (28.0) → 30, r12 (37.4) → 35; woods-3 r13 (37.5) → 40. Sim-only buckets: the centres inside the points' range —
    // woods-1 [17.4, 25.6] → 20, 25; woods-2 [25.8, 34.5] → 30; woods-3 [30.5, 39.0] → 35
    const cell = (stage: string, wpm: number) => all.speed.rows.find((r) => r.stage === stage && r.wpm === wpm)!;
    assert.deepEqual(all.speed.rows.map((r) => `${r.stage}@${r.wpm}`), [
      'woods-1@20', 'woods-1@25', 'woods-1@35',
      'woods-2@25', 'woods-2@30', 'woods-2@35',
      'woods-3@35', 'woods-3@40',
    ]);
    const pick = (r: ReturnType<typeof cell>) => [r.runs, r.cleared, r.accounts, r.wandRuns, r.wandCleared];
    const sim = (stage: string, wpm: number) => cell(stage, wpm).sim;
    // r4 (u2, fire, failed) and r10 (a deleted account, the wand, cleared): one account
    assert.deepEqual(pick(cell('woods-1', 20)), [2, 1, 1, 1, 1]);
    assert.deepEqual(cell('woods-1', 20).rate, wilson(1, 2));
    // 20 lies between 17.4 → 4.3 and 21.5 → 76.7: 4.3 + 72.4 × 2.6 / 4.1 = 50.2122…
    assert.ok(near(sim('woods-1', 20)!, 4.3 + (72.4 * 2.6) / 4.1) && Math.abs(sim('woods-1', 20)! - 50.2122) < 1e-4);
    assert.deepEqual(pick(cell('woods-1', 25)), [1, 1, 1, 1, 1]); // r1
    // 25 between 21.5 → 76.7 and 25.6 → 98.9: 76.7 + 22.2 × 3.5 / 4.1 = 95.6512…
    assert.ok(Math.abs(sim('woods-1', 25)! - 95.6512) < 1e-4);
    assert.deepEqual(pick(cell('woods-1', 35)), [2, 2, 1, 1, 1]); // r6 r7 (r7 the wand)
    assert.equal(sim('woods-1', 35), null, 'past the last point (25.6): no extrapolation');
    assert.deepEqual(pick(cell('woods-2', 25)), [1, 0, 1, 1, 0]); // r2
    assert.equal(sim('woods-2', 25), null, 'before the first point (25.8)');
    assert.deepEqual(pick(cell('woods-2', 30)), [1, 1, 1, 1, 1]); // r3
    // 30 between 25.8 → 1.7 and 30.2 → 61.4: 1.7 + 59.7 × 4.2 / 4.4 = 58.6864…
    assert.ok(Math.abs(sim('woods-2', 30)! - 58.6864) < 1e-4);
    assert.deepEqual(pick(cell('woods-2', 35)), [1, 1, 1, 0, 0]); // r12
    assert.equal(sim('woods-2', 35), null);
    assert.deepEqual(pick(cell('woods-3', 35)), [0, 0, 0, 0, 0]); // the sim's row only
    // 35 between 34.7 → 64.3 and 39.0 → 91.1: 64.3 + 26.8 × 0.3 / 4.3 = 66.1698…
    assert.ok(Math.abs(sim('woods-3', 35)! - 66.1698) < 1e-4);
    assert.deepEqual(pick(cell('woods-3', 40)), [1, 0, 1, 0, 0]); // r13
    assert.equal(sim('woods-3', 40), null);
    // the only decided run without a card wpm is r5 (u2); r8 (none) and r9 are not decided, r11 neither
    assert.deepEqual([all.speed.noSpeedRuns, all.speed.noSpeedAccounts], [1, 1]);
    // buckets are 5 wide, centred on multiples of 5
    assert.deepEqual([22.49, 22.5, 27.49, 27.5, 25].map(dungeonWpmBucket), [20, 25, 25, 30, 25]);
    // the sim's own points come back exactly; outside them nothing; a stage without points nothing
    for (const [stage, pts] of Object.entries(DUNGEON_SIM_CLEAR)) for (const p of pts) assert.ok(near(simClearAt(stage, p.wpm)!, p.clear), `${stage} ${p.wpm}`);
    assert.deepEqual([simClearAt('woods-1', 17.3), simClearAt('woods-1', 25.7), simClearAt('woods-9', 30)], [null, null, null]);
    assert.deepEqual(data.simPoints, DUNGEON_SIM_CLEAR);

    // --- staffs
    assert.deepEqual(
      all.staffs.map((w) => [w.weapon, w.runs, w.accounts, w.cleared, w.failed, w.abandoned, w.aborted]),
      [
        ['wand', 8, 3, 4, 1, 2, 1], // r1 r2 r3 r7 r8 r9 r10 r11
        ['fire', 5, 1, 2, 3, 0, 0], // r4 r5 r6 r12 r13
      ],
    );
    assert.deepEqual(all.staffs[0]!.rate, wilson(4, 5));
    assert.deepEqual(all.staffs[1]!.rate, wilson(2, 5));

    // --- funnel: u1 (3 runs), u2 (6), u3 (2) all played more than once; u1 and u2 cleared woods-1 and woods-2, nobody woods-3
    assert.equal(all.funnel.played, 3);
    assert.equal(all.funnel.repeat, 3);
    assert.deepEqual(all.funnel.cleared.filter((c) => c.stage.startsWith('woods-')).slice(0, 3), [
      { stage: 'woods-1', accounts: 2 },
      { stage: 'woods-2', accounts: 2 },
      { stage: 'woods-3', accounts: 0 },
    ]);

    // --- one game version: 2.62.0 = r6 r7 r8 r9 r12 r13 (all on day 2)
    const v2 = data.byVersion['2.62.0']!;
    assert.equal(v2.runs, 6);
    // u2 and u3; u2's first dungeon run was the day before (in 2.61.0), so only u3 is new
    assert.deepEqual(v2.days, [{ day: D2, runs: 6, accounts: 2, guests: 1, full: 1, firstTimers: 1, deletedRuns: 0 }]);
    assert.deepEqual(v2.stages.map((s) => [s.stage, s.started, s.cleared, s.failed, s.abandoned]), [['woods-1', 4, 2, 0, 2], ['woods-2', 1, 1, 0, 0], ['woods-3', 1, 0, 1, 0]]);
    assert.deepEqual([v2.funnel.played, v2.funnel.repeat, v2.funnel.cleared[0]!.accounts], [2, 2, 1]);
    assert.equal(data.byVersion['2.61.0']!.runs, 7);
    // 2.61.0: u1 has r1 r2 r3, u2 has r4 r5 (no clear yet in this version)
    assert.deepEqual([data.byVersion['2.61.0']!.funnel.played, data.byVersion['2.61.0']!.funnel.cleared[0]!.accounts], [2, 1]);

    // --- progress now (dungeon_progress)
    assert.deepEqual(data.progress, [
      { stage: 'woods-1', accounts: 2, clears: 3, bestMsMedian: 85_000, flawlessAccounts: 2, flawless: 2 },
      { stage: 'woods-2', accounts: 2, clears: 2, bestMsMedian: 125_000, flawlessAccounts: 1, flawless: 1 },
    ]);

    // --- grimoire: u1 2 words, 10 + 3 = 13 points, 1 full (the over-long word is not counted); u2 1 word, 4 points;
    // u3 3 words, 10 + 10 + 1 = 21 points, 2 full
    const g = data.grimoire!;
    assert.deepEqual([g.accounts, g.guests, g.full, g.withFull, g.pointsMax, g.fullCount], [3, 2, 1, 2, 21, GRIMOIRE_FULL]);
    assert.equal(g.wordsMedian, 2);
    assert.ok(near(g.wordsP90, 2.8)); // [1, 2, 3]
    assert.equal(g.pointsMedian, 13);
    assert.ok(near(g.pointsP90, 19.4)); // [4, 13, 21] → 13 + 0.8 × 8

    // --- the report carries it; the page has the tab and its six blocks; nothing personal in the data
    const rd = buildReportData({ db, sim: false });
    assert.deepEqual({ ...rd.dungeon, byVersion: null }, { ...dungeonData(db), byVersion: null });
    assert.equal(rd.dungeon.byVersion[DUNGEON_ALL]!.runs, 13);
    const html = renderReportHtml(rd, '');
    assert.ok(html.includes('data-tab="dungeon"') && html.includes('data-panel="dungeon"'));
    for (const id of ['dgDays', 'dgStages', 'dgSim', 'dgStaffs', 'dgFunnel', 'dgBook']) assert.ok(html.includes(`<section id="${id}">`), id);
    const json = JSON.stringify(rd.dungeon);
    assert.ok(!/email|"ip"|handle|user_?id/i.test(json), 'no account identifiers in the dungeon data');
    // the newest run's end is in the page token (a served page reloads after a run): r13 ended last
    const v = reportVersion(db, false);
    assert.equal(v.dungeon, `${D2}T13:05:00.000Z`);
    assert.ok(v.token.endsWith(`|${D2}T13:05:00.000Z`));
  } finally {
    db.close();
  }
});

test('dungeon analytics: no dungeon rows, and a database from before the dungeon migrations — the report still builds', () => {
  const db = openDb(':memory:');
  try {
    const d = dungeonData(db);
    assert.equal(d.tables, true);
    assert.deepEqual([d.versions, d.byVersion, d.progress], [[], {}, []]);
    assert.equal(d.grimoire!.accounts, 0);
    const rd = buildReportData({ db, sim: false });
    assert.deepEqual(rd.dungeon.byVersion, {});
    const html = renderReportHtml(rd, '');
    assert.ok(html.includes('還沒有資料'));
    // no run: the token is the two-part one it always was
    assert.equal(reportVersion(db, false).token, '-|-');
  } finally {
    db.close();
  }
  // no table at all (an empty file, or a snapshot from before migration 031)
  const old = new DatabaseSync(':memory:');
  try {
    old.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, kind TEXT NOT NULL)');
    const d = dungeonData(old);
    assert.equal(d.tables, false);
    assert.deepEqual([d.versions, d.byVersion, d.progress, d.grimoire], [[], {}, [], null]);
    assert.deepEqual(readDungeonRuns(old), []);
    const rd = buildReportData({ db: old, sim: false });
    assert.equal(rd.dungeon.tables, false);
    renderReportHtml(rd, '');
    // runs without the later tables (between migrations 031 and 034, or without `users`): still no error
    old.exec(`DROP TABLE users; CREATE TABLE dungeon_runs (id TEXT PRIMARY KEY, user_id INTEGER, stage TEXT, weapon TEXT, level INTEGER, result TEXT, ms INTEGER,
      wave INTEGER, waves_cleared INTEGER, first_clear INTEGER, version TEXT, started_at TEXT, ended_at TEXT);
      INSERT INTO dungeon_runs VALUES ('a', 7, 'woods-1', 'wand', 1, 'cleared', 90000, 4, 5, 1, '2.61.0', '2026-12-01T00:00:00.000Z', '2026-12-01T00:02:00.000Z')`);
    const d2 = dungeonData(old);
    assert.equal(d2.byVersion[DUNGEON_ALL]!.runs, 1);
    // the account's kind is not known without `users`: counted as an account, neither guest nor full
    assert.deepEqual(d2.byVersion[DUNGEON_ALL]!.days, [{ day: '2026-12-01', runs: 1, accounts: 1, guests: 0, full: 0, firstTimers: 1, deletedRuns: 0 }]);
    // no `wpm` column (before migration 035): the run has no card wpm and is left out of 跟模擬對照
    assert.equal(readDungeonRuns(old)[0]!.wpm, null);
    // nor a `flawless` one (before migration 036): no run was one
    assert.equal(readDungeonRuns(old)[0]!.flawless, false);
    assert.deepEqual([d2.byVersion[DUNGEON_ALL]!.speed.noSpeedRuns, d2.byVersion[DUNGEON_ALL]!.speed.noSpeedAccounts], [1, 1]);
    assert.equal(d2.grimoire, null);
  } finally {
    old.close();
  }
});

test('docs/SPEC-pve-flawless.md §6: the funnel’s “chapter 1 all flawless” counts accounts with a flawless run of every stage of it; a 035 database reads as none', () => {
  const db = openDb(':memory:');
  try {
    db.prepare("INSERT INTO users (id, kind, created_at, last_seen_at) VALUES (1, 'guest', ?, ?), (2, 'full', ?, ?)").run(`${D1}T00:00:00.000Z`, `${D1}T00:00:00.000Z`, `${D1}T00:00:00.000Z`, `${D1}T00:00:00.000Z`);
    const run = db.prepare(`INSERT INTO dungeon_runs (id, user_id, stage, weapon, level, result, ms, wave, waves_cleared, submits, misses, chars, dmg_taken, xp_gain,
        coin_gain, first_clear, version, started_at, ended_at, wpm, flawless) VALUES (?, ?, ?, 'wand', 1, 'cleared', 90000, 4, 5, 40, 0, 160, ?, 0, 0, 0, '2.63.0', ?, ?, NULL, ?)`);
    let i = 0;
    const add = (user: number, stage: string, flawless: boolean) => {
      const at = `${D1}T${String(++i).padStart(2, '0')}:00:00.000Z`;
      run.run(`f${i}`, user, stage, flawless ? 0 : 60, at, at, flawless ? 1 : 0);
    };
    // u1: all three flawless (woods-1 twice); u2: all three cleared, woods-3 only with a hit
    for (const st of ['woods-1', 'woods-1', 'woods-2', 'woods-3']) add(1, st, true);
    add(2, 'woods-1', true);
    add(2, 'woods-2', true);
    add(2, 'woods-3', false);
    const all = dungeonData(db).byVersion[DUNGEON_ALL]!;
    assert.equal(all.funnel.chapter1Flawless, 1);
    assert.deepEqual(all.stages.map((s) => [s.stage, s.flawless, s.flawlessAccounts]), [['woods-1', 3, 2], ['woods-2', 2, 2], ['woods-3', 1, 1]]);
    assert.ok(renderReportHtml(buildReportData({ db, sim: false }), '').includes('第一章全無傷'));
  } finally {
    db.close();
  }
  // a database migrated to 035 only: no flawless columns — every run and progress row reads as none
  const old = new DatabaseSync(':memory:');
  try {
    old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((x) => x.version <= 35)) {
      old.exec(m.sql);
      m.run?.(old);
      old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
    }
    old.prepare("INSERT INTO users (id, kind, created_at, last_seen_at) VALUES (1, 'guest', ?, ?)").run(`${D1}T00:00:00.000Z`, `${D1}T00:00:00.000Z`);
    old.prepare(`INSERT INTO dungeon_runs (id, user_id, stage, weapon, level, result, ms, wave, waves_cleared, submits, misses, chars, dmg_taken, xp_gain, coin_gain,
        first_clear, version, started_at, ended_at) VALUES ('o', 1, 'woods-1', 'wand', 1, 'cleared', 90000, 4, 5, 40, 0, 160, 0, 300, 100, 1, '2.62.0', ?, ?)`).run(`${D1}T01:00:00.000Z`, `${D1}T01:05:00.000Z`);
    old.prepare('INSERT INTO dungeon_progress (user_id, stage, first_cleared_at, clears, best_ms) VALUES (1, ?, ?, 1, 90000)').run('woods-1', `${D1}T01:05:00.000Z`);
    assert.equal(readDungeonRuns(old)[0]!.flawless, false);
    const d = dungeonData(old);
    assert.deepEqual([d.byVersion[DUNGEON_ALL]!.stages[0]!.flawless, d.progress[0]!.flawlessAccounts, d.progress[0]!.flawless], [0, 0, 0]);
    renderReportHtml(buildReportData({ db: old, sim: false }), '');
    // and once migrated, the same rows read the same way
    migrate(old);
    assert.equal(dungeonData(old).progress[0]!.flawlessAccounts, 0);
  } finally {
    old.close();
  }
});
