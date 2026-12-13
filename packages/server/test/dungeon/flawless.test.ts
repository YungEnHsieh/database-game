/**
 * docs/SPEC-pve-flawless.md 驗收 2: the flawless clear on the server — judged once at the run's end (`dgEnd.flawless`), the
 * stage's first one pays DUNGEON_FLAWLESS.firstCoins in the run's one ledger row and later ones only count, a clear that lost
 * HP, a failure and a give-up are never one; every stage of chapter 1 flawless grants `frame_woods` once (user_items, price
 * 0), all in the run's one transaction; a taken-back client is told the HP lost so far; a database from before migration 036
 * keeps its rows and reads them as none. Fake clock, `:memory:` database, no network. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { AVATAR_FRAMES, DUNGEON_FLAWLESS, chapterFlawless, flawlessFrame, isFlawless } from '@typewizard/shared';
import { coinMismatches, xpMismatches } from '../../src/db/read.js';
import { DungeonQueries } from '../../src/db/dungeon.js';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { migrate } from '../../src/db/open.js';
import { Grimoire } from '../../src/dungeon/grimoire.js';
import { words } from '../support/duel.js';
import { fakeClient, ofType, quickStage, runsHarness, type Dg } from './entrance-support.js';

const lastEnd = (got: ReturnType<typeof fakeClient>['got']) => ofType(got, 'dgEnd').at(-1) as Dg<'dgEnd'>;

/** The three stages of chapter 1, quick (one mossling a wave), under their own ids: woods-1's rewards are 300 / 100 first, 60 / 8 again. */
const chapter = () => runsHarness({ stages: { 'woods-1': quickStage(2, 'woods-1'), 'woods-2': quickStage(2, 'woods-2'), 'woods-3': quickStage(2, 'woods-3') } });

type H = ReturnType<typeof chapter>;

/** One run of `stage` played to its end by the quick player (who kills each mossling as it comes: no HP lost). */
function flawlessRun(h: H, user: ReturnType<H['account']>, stage = 'woods-1') {
  const c = fakeClient();
  const run = h.enter(c, user, stage);
  h.until(() => !run.live, 120_000, `${stage} cleared`, run);
  return { run, end: lastEnd(c.got) };
}

/** One run of `stage` where the player first stands still until a mossling has hit it, then clears it. */
function hurtRun(h: H, user: ReturnType<H['account']>, stage = 'woods-1') {
  const c = fakeClient();
  const run = h.enter(c, user, stage);
  h.until(() => run.room.dmgTaken > 0, 60_000, 'a mossling’s blow landed (standing still)');
  h.until(() => !run.live, 120_000, `${stage} cleared after the hit`, run);
  return { run, end: lastEnd(c.got) };
}

const progress = (h: H, userId: number, stage: string) =>
  h.db.prepare('SELECT clears, flawless, flawless_at FROM dungeon_progress WHERE user_id = ? AND stage = ?').get(userId, stage) as { clears: number; flawless: number; flawless_at: string | null } | undefined;

test('§1 shared: flawless = cleared with 0 HP lost; the chapter’s frame once every stage of it is flawless; frame_woods is an achievement frame', () => {
  assert.equal(isFlawless('cleared', 0), true);
  assert.equal(isFlawless('cleared', 1), false);
  for (const r of ['failed', 'abandoned', 'aborted'] as const) assert.equal(isFlawless(r, 0), false, r);
  assert.equal(flawlessFrame('woods-3', ['woods-1', 'woods-2']), null);
  assert.equal(flawlessFrame('woods-3', ['woods-1', 'woods-2', 'woods-3']), 'frame_woods');
  assert.equal(flawlessFrame('nowhere', ['woods-1', 'woods-2', 'woods-3']), null);
  // §2: a stage added to the chapter later counts for whoever has not got the frame yet
  const grown = { woods: { nodes: [{ stage: 'woods-1' }, { stage: 'woods-2' }, { stage: 'woods-3' }, { stage: 'woods-4' }, { stage: null }] } };
  assert.equal(flawlessFrame('woods-3', ['woods-1', 'woods-2', 'woods-3'], grown), null);
  assert.equal(flawlessFrame('woods-4', ['woods-1', 'woods-2', 'woods-3', 'woods-4'], grown), 'frame_woods');
  assert.deepEqual(chapterFlawless('woods', ['woods-2']), { done: 1, total: 3 });
  assert.deepEqual(AVATAR_FRAMES.find((f) => f.id === 'frame_woods'), { id: 'frame_woods', source: 'achievement' });
  assert.equal(DUNGEON_FLAWLESS.firstCoins, 50);
});

test('§2, §3: the first flawless clear — dgEnd.flawless, +50 in the run’s one ledger row, firstFlawless; the second only counts; invariants hold', () => {
  const h = chapter();
  const user = h.account();
  const { run, end } = flawlessRun(h, user);
  assert.equal(end.result, 'cleared');
  assert.equal(end.dmgTaken, 0, 'the quick player loses no HP');
  assert.equal(end.flawless, true);
  const a = end.award!;
  assert.equal(a.firstClear, true);
  assert.equal(a.firstFlawless, true);
  assert.equal(a.flawlessCoins, 50);
  assert.deepEqual(a.coins, { clear: 0, firstClear: 100, total: 100 }, 'the stage’s own reward parts are as before');
  assert.deepEqual([a.coinsBefore, a.coinGain, a.coinsAfter], [0, 150, 150], 'the flawless coins are in the run’s coins');
  assert.equal(a.xpGain, 300, 'no XP for it');
  assert.equal(a.frame, undefined, 'one stage of three: no frame yet');
  assert.equal(h.count('SELECT COUNT(*) n FROM coin_ledger WHERE ref = ?', run.id), 1, 'one ledger row');
  assert.equal(h.count("SELECT COUNT(*) n FROM coin_ledger WHERE ref = ? AND delta = 150 AND kind = 'dungeon'", run.id), 1);
  const r = h.row(run.id)!;
  assert.deepEqual([r.flawless, r.coin_gain, r.dmg_taken], [1, 150, 0]);
  const p = progress(h, user.userId, 'woods-1')!;
  assert.deepEqual([p.clears, p.flawless, p.flawless_at], [1, 1, r.ended_at]);

  // the same stage flawless again: counted, nothing more paid, the first one's time stays
  const two = flawlessRun(h, user);
  assert.equal(two.end.flawless, true);
  const a2 = two.end.award!;
  assert.equal(a2.firstFlawless, undefined);
  assert.equal(a2.flawlessCoins, undefined);
  assert.deepEqual([a2.coinGain, a2.coins.total], [8, 8], 'the repeat clear’s coins only');
  const p2 = progress(h, user.userId, 'woods-1')!;
  assert.deepEqual([p2.clears, p2.flawless, p2.flawless_at], [2, 2, p.flawless_at]);
  assert.equal(h.row(two.run.id)!.flawless, 1);
  assert.deepEqual(coinMismatches(h.db), []);
  assert.deepEqual(xpMismatches(h.db), []);
});

test('§1: a clear that lost HP, a failure and a give-up are no flawless clear (no flag, no coins, not counted)', () => {
  const h = chapter();
  const user = h.account();
  const { run, end } = hurtRun(h, user);
  assert.equal(end.result, 'cleared');
  assert.ok(end.dmgTaken > 0);
  assert.equal(end.flawless, undefined, 'dgEnd carries no flawless');
  assert.equal(end.award!.firstFlawless, undefined);
  assert.equal(end.award!.flawlessCoins, undefined);
  assert.equal(end.award!.coinGain, 100, 'the first clear’s coins only');
  assert.equal(h.row(run.id)!.flawless, 0);
  assert.deepEqual([progress(h, user.userId, 'woods-1')!.flawless, progress(h, user.userId, 'woods-1')!.flawless_at], [0, null]);

  // a failure (a dying wizard has always lost HP) and a give-up in the countdown (no HP lost: still none)
  const c = fakeClient();
  const failed = h.enter(c, user, 'woods-2');
  h.until(() => !failed.live, 900_000, 'woods-2 failed (nobody typing)');
  const fe = lastEnd(c.got);
  assert.equal(fe.result, 'failed');
  assert.equal(fe.flawless, undefined);
  assert.equal(h.row(failed.id)!.flawless, 0);
  const c2 = fakeClient();
  const gaveUp = h.enter(c2, user, 'woods-1');
  gaveUp.abandon(h.clock.now);
  const ge = lastEnd(c2.got);
  assert.equal(ge.result, 'abandoned');
  assert.equal(ge.dmgTaken, 0);
  assert.equal(ge.flawless, undefined, 'given up with no HP lost: still not flawless');
  assert.equal(h.row(gaveUp.id)!.flawless, 0);
  assert.equal(h.count('SELECT COUNT(*) n FROM dungeon_progress WHERE user_id = ? AND flawless_at IS NOT NULL', user.userId), 0);
  // and after it, a flawless clear of woods-1 is still its first one
  const later = flawlessRun(h, user);
  assert.equal(later.end.award!.firstFlawless, true);
  assert.equal(later.end.award!.coinGain, 8 + 50);
});

test('§2: every stage of chapter 1 flawless — the run that makes it grants frame_woods (user_items, price 0) once; more flawless clears grant nothing', () => {
  const h = chapter();
  const user = h.account();
  // woods-2 and woods-3 open in order; woods-1 is cleared with a hit first, so the last flawless one is woods-1's
  hurtRun(h, user, 'woods-1');
  assert.equal(flawlessRun(h, user, 'woods-2').end.award!.frame, undefined);
  assert.equal(flawlessRun(h, user, 'woods-3').end.award!.frame, undefined, 'woods-1 not flawless yet');
  const last = flawlessRun(h, user, 'woods-1');
  const a = last.end.award!;
  assert.equal(a.firstFlawless, true);
  assert.equal(a.frame, 'frame_woods');
  assert.equal(a.coinGain, 8 + 50, 'a repeat clear, a first flawless one');
  const owned = h.db.prepare("SELECT item, price, bought_at FROM user_items WHERE user_id = ? AND item = 'frame_woods'").all(user.userId) as { item: string; price: number; bought_at: string }[];
  assert.deepEqual(owned.map((r) => [r.item, r.price, r.bought_at]), [['frame_woods', 0, h.row(last.run.id)!.ended_at]]);
  assert.equal(h.count('SELECT COUNT(*) n FROM coin_ledger WHERE ref = ?', last.run.id), 1, 'still one ledger row for the run');
  // again, any stage: no second grant, no second award.frame
  for (const stage of ['woods-3', 'woods-1']) {
    const again = flawlessRun(h, user, stage);
    assert.equal(again.end.award!.frame, undefined, stage);
  }
  assert.equal(h.count("SELECT COUNT(*) n FROM user_items WHERE user_id = ? AND item = 'frame_woods'", user.userId), 1);
  // the frame can be worn (an owned frame: the equip check is the shop's)
  assert.deepEqual(coinMismatches(h.db), []);
});

test('§2: the whole award is the run’s one transaction — a failing frame grant leaves no run row, no coins, no progress, no frame', () => {
  const h = chapter();
  const user = h.account();
  flawlessRun(h, user, 'woods-1');
  flawlessRun(h, user, 'woods-2');
  const coinsBefore = Number((h.db.prepare('SELECT coins FROM users WHERE id = ?').get(user.userId) as { coins: number }).coins);
  h.db.exec("CREATE TRIGGER no_frames BEFORE INSERT ON user_items BEGIN SELECT RAISE(ABORT, 'no frames today'); END");
  const c = fakeClient();
  const run = h.enter(c, user, 'woods-3');
  const quiet = console.error;
  console.error = () => {};
  try {
    h.until(() => !run.live, 120_000, 'woods-3 cleared', run);
  } finally {
    console.error = quiet;
  }
  const end = lastEnd(c.got);
  assert.equal(end.flawless, true, 'the run itself was flawless');
  assert.equal(end.award, undefined, 'nothing written: no award');
  assert.equal(h.row(run.id), undefined, 'no run row');
  assert.equal(progress(h, user.userId, 'woods-3'), undefined, 'no progress');
  assert.equal(h.count('SELECT COUNT(*) n FROM coin_ledger WHERE ref = ?', run.id), 0, 'no coins');
  assert.equal(Number((h.db.prepare('SELECT coins FROM users WHERE id = ?').get(user.userId) as { coins: number }).coins), coinsBefore);
  assert.equal(h.count("SELECT COUNT(*) n FROM user_items WHERE item = 'frame_woods'"), 0);
  // the next one (the grant allowed again) pays it all, once
  h.db.exec('DROP TRIGGER no_frames');
  const ok = flawlessRun(h, user, 'woods-3');
  assert.equal(ok.end.award!.frame, 'frame_woods');
  assert.equal(ok.end.award!.firstFlawless, true);
  assert.equal(ok.end.award!.coinGain, 100 + 50);
  assert.deepEqual(coinMismatches(h.db), []);
});

test('§3, §4: /api/me’s list (DungeonQueries.flawless) and a client taken back is told the HP lost so far (dgWelcome.state.dmgTaken)', () => {
  const h = chapter();
  const user = h.account();
  flawlessRun(h, user, 'woods-1');
  hurtRun(h, user, 'woods-2');
  const q = new DungeonQueries(h.db, new Grimoire(words));
  assert.deepEqual(q.flawless(user.userId), ['woods-1']);
  const c = fakeClient();
  const run = h.enter(c, user, 'woods-3');
  assert.equal(ofType(c.got, 'dgWelcome')[0]!.state.dmgTaken, 0);
  h.until(() => run.room.dmgTaken > 0, 60_000, 'hit');
  const back = fakeClient();
  h.runs.take(back, run, h.clock.now);
  const w = ofType(back.got, 'dgWelcome').at(-1)!;
  assert.equal(w.state.dmgTaken, run.room.dmgTaken);
});

test('migration 036: a 035 database keeps its runs and progress — read as no flawless clear, the columns there with their defaults', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 35)) {
    db.exec(m.sql);
    m.run?.(db);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const t0 = '2026-12-01T00:00:00.000Z';
  const uid = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', ?, ?) RETURNING id").get(t0, t0) as { id: number }).id);
  db.prepare('INSERT INTO dungeon_progress (user_id, stage, first_cleared_at, clears, best_ms) VALUES (?, ?, ?, 2, 90000)').run(uid, 'woods-1', t0);
  db.prepare(
    `INSERT INTO dungeon_runs (id, user_id, stage, weapon, level, result, ms, wave, waves_cleared, submits, misses, chars, dmg_taken, xp_gain, coin_gain, first_clear, version, started_at, ended_at, wpm)
     VALUES ('old', ?, 'woods-1', 'wand', 1, 'cleared', 90000, 4, 5, 40, 1, 160, 0, 300, 100, 1, '2.62.0', ?, ?, 30.5)`,
  ).run(uid, t0, t0);
  assert.equal(migrate(db), MIGRATIONS.filter((x) => x.version > 35).length);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  const p = db.prepare('SELECT clears, best_ms, flawless, flawless_at FROM dungeon_progress').get() as Record<string, unknown>;
  assert.deepEqual([p.clears, p.best_ms, p.flawless, p.flawless_at], [2, 90000, 0, null], 'kept; a clear with dmg_taken 0 back then is not counted after the fact');
  const r = db.prepare("SELECT coin_gain, wpm, flawless FROM dungeon_runs WHERE id = 'old'").get() as Record<string, unknown>;
  assert.deepEqual([r.coin_gain, r.wpm, r.flawless], [100, 30.5, 0]);
  assert.deepEqual(new DungeonQueries(db, new Grimoire(words)).flawless(uid), []);
  assert.throws(() => db.prepare("UPDATE dungeon_runs SET flawless = 2 WHERE id = 'old'").run(), 'flawless is 0 or 1');
  db.close();
});
