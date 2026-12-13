/**
 * docs/SPEC-pve-entrance.md §4.1 3, 4, 7, 9 (and §1.6–§1.8): the player runs — rewards written with the run, the ledger
 * and both invariants, progress, a run with no connection, the offline give-up, the drain's abort, the level at entry,
 * account deletion, no sink. Fake clock, `:memory:` database, no network. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUNGEON, attackFor, hpMaxFor, levelOf, moveAt } from '@typewizard/shared';
import { DatabaseSync } from 'node:sqlite';
import { coinMismatches, xpMismatches } from '../../src/db/read.js';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { migrate } from '../../src/db/open.js';
import { Users } from '../../src/auth/users.js';
import { NameFilter } from '../../src/auth/nameFilter.js';
import { drainStep } from '../../src/Matchmaker.js';
import { fakeClient, ofType, quickStage, quietStage, runsHarness, type Dg } from './entrance-support.js';

const lastEnd = (got: ReturnType<typeof fakeClient>['got']) => ofType(got, 'dgEnd').at(-1) as Dg<'dgEnd'> | undefined;

/** Five quick waves under woods-1's id: woods-1's reward numbers (5 waves: 8 per wave + 20), played in seconds. */
const five = () => runsHarness({ stages: { 'woods-1': quickStage(5) } });

test('§4.1 3, 4: first clear 300 / 100 and progress; repeat clear 60 / 8; ledger kind dungeon; both invariants hold', () => {
  const h = five();
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  const welcome = ofType(c.got, 'dgWelcome')[0]!;
  assert.deepEqual(welcome.run, { resumed: false }, 'a new run: dgWelcome with run.resumed false');
  h.until(() => !run.live, 120_000, 'the first run clears', run);
  const end = lastEnd(c.got)!;
  assert.equal(end.result, 'cleared');
  const types = c.got.map((m) => m.t).filter((t) => t !== 'dgTick');
  assert.deepEqual(types.slice(-3), ['dgInscribe', 'dgPhase', 'dgEnd'], 'the last inscription word, dgPhase cleared, dgEnd');
  const a = end.award!;
  assert.ok(a, 'dgEnd carries the award once written');
  assert.equal(a.firstClear, true);
  assert.deepEqual(a.xp, { perWave: 8, waves: 0, clear: 0, firstClear: 300, total: 300 });
  assert.deepEqual(a.coins, { clear: 0, firstClear: 100, total: 100 });
  assert.deepEqual([a.xpBefore, a.xpGain, a.xpAfter, a.levelBefore, a.levelAfter], [0, 300, 300, levelOf(0), levelOf(300)]);
  // docs/SPEC-pve-flawless.md §2: the quick player loses no HP — its first clear is also its first flawless clear (+50 in the same row)
  assert.equal(end.dmgTaken, 0);
  assert.equal(a.flawlessCoins, 50);
  assert.deepEqual([a.coinsBefore, a.coinGain, a.coinsAfter], [0, 150, 150]);
  assert.equal(a.wavesCleared, 5);
  const r = h.row(run.id)!;
  assert.equal(r.result, 'cleared');
  assert.deepEqual([r.user_id, r.stage, r.weapon, r.level, r.waves_cleared, r.xp_gain, r.coin_gain, r.first_clear, r.version], [user.userId, 'woods-1', 'wand', 1, 5, 300, 150, 1, 'test']);
  assert.deepEqual([r.ms, r.wave, r.submits, r.misses, r.chars, r.dmg_taken], [end.ms, end.wave, end.submits, end.misses, end.chars, end.dmgTaken], 'the row keeps dgEnd’s numbers');
  assert.equal(r.wpm, end.wpm, 'dungeon_runs.wpm = dgEnd.wpm (the harness submits without keys: null)');
  const p = h.db.prepare('SELECT * FROM dungeon_progress WHERE user_id = ?').all(user.userId) as Record<string, unknown>[];
  assert.equal(p.length, 1);
  assert.deepEqual([p[0]!.stage, p[0]!.clears, p[0]!.best_ms], ['woods-1', 1, end.ms]);
  assert.equal(h.count("SELECT COUNT(*) n FROM coin_ledger WHERE kind = 'dungeon' AND delta = 150 AND ref = ?", run.id), 1, 'one ledger row, kind dungeon, ref = the run');
  assert.equal(h.runs.liveOf(user.userId), null, 'no longer live: can enter again at once');

  // the same stage again: the repeat numbers (40 + 20 XP, 8 coins), no first clear
  const run2 = h.enter(c, user);
  h.until(() => !run2.live, 120_000, 'the second run clears', run2);
  const a2 = lastEnd(c.got)!.award!;
  assert.equal(a2.firstClear, false);
  assert.deepEqual(a2.xp, { perWave: 8, waves: 40, clear: 20, firstClear: 0, total: 60 });
  assert.deepEqual(a2.coins, { clear: 8, firstClear: 0, total: 8 });
  assert.deepEqual([a2.xpBefore, a2.xpAfter, a2.coinsBefore, a2.coinsAfter], [300, 360, 150, 158], 'a second flawless clear pays nothing more');
  const p2 = h.db.prepare('SELECT clears, best_ms, first_cleared_at FROM dungeon_progress WHERE user_id = ?').get(user.userId) as Record<string, unknown>;
  assert.equal(p2.clears, 2);
  assert.equal(p2.first_cleared_at, p[0]!.first_cleared_at, 'the first clear’s time stays');
  assert.equal(p2.best_ms, Math.min(end.ms, lastEnd(c.got)!.ms));
  assert.equal(h.count("SELECT COUNT(*) n FROM coin_ledger WHERE kind = 'dungeon'"), 2);
  assert.deepEqual(xpMismatches(h.db), [], 'users.xp = match XP + dungeon XP');
  assert.deepEqual(coinMismatches(h.db), [], 'coins = ledger; ledger dungeon = dungeon_runs.coin_gain');
  // nothing of it reaches the match tables (no daily quest, first win, rating, stats or history)
  assert.equal(h.count('SELECT COUNT(*) n FROM match_players'), 0);
  const u = h.db.prepare('SELECT rating, rated_games, trophies FROM users WHERE id = ?').get(user.userId) as Record<string, unknown>;
  assert.deepEqual([u.rating, u.rated_games, u.trophies], [1000, 3, 0], 'rating, rated games and trophies untouched');
});

test('§4.1 3: failed — waves cleared × per-wave XP, no coins (3 waves: 24; none: 0); a failure is never a first clear', () => {
  const h = five();
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  h.until(() => run.room.wavesCleared === 3, 120_000, 'three waves cleared', run);
  // stop typing: the fourth wave's mossling wears the wizard down
  h.until(() => !run.live, 900_000, 'the wizard falls');
  const end = lastEnd(c.got)!;
  assert.equal(end.result, 'failed');
  assert.deepEqual(end.award!.xp, { perWave: 8, waves: 24, clear: 0, firstClear: 0, total: 24 });
  assert.deepEqual(end.award!.coins, { clear: 0, firstClear: 0, total: 0 });
  assert.equal(end.award!.firstClear, false);
  assert.equal(h.row(run.id)!.waves_cleared, 3);
  assert.equal(h.count('SELECT COUNT(*) n FROM dungeon_progress'), 0, 'a failure makes no progress row');
  assert.equal(h.count('SELECT COUNT(*) n FROM coin_ledger'), 0, '0 coins: no ledger row');
  const order = c.got.map((m) => m.t).filter((t) => t !== 'dgTick');
  assert.deepEqual(order.slice(-3), ['dgStrike', 'dgPhase', 'dgEnd'], 'the blow to 0, dgPhase failed, dgEnd');

  // standing still from the start: 0
  const run2 = h.enter(c, user);
  h.until(() => !run2.live, 900_000, 'the idle wizard falls');
  const e2 = lastEnd(c.got)!;
  assert.equal(e2.result, 'failed');
  assert.equal(e2.award!.xp.total + e2.award!.coins.total, 0);
  assert.equal(e2.award!.wavesCleared, 0);
  assert.deepEqual(xpMismatches(h.db), []);
  assert.deepEqual(coinMismatches(h.db), []);
});

test('§1.8 abandon: dgEnd abandoned with nothing (no dgPhase before it), written; in the countdown wave −1 and ms 0', () => {
  const h = five();
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  h.until(() => run.room.wavesCleared === 2, 120_000, 'two waves cleared', run);
  const before = c.got.length;
  run.abandon(h.clock.now);
  const after = c.got.slice(before).map((m) => m.t);
  assert.deepEqual(after, ['dgEnd'], 'only dgEnd');
  const end = lastEnd(c.got)!;
  assert.equal(end.result, 'abandoned');
  assert.equal(end.award!.xp.total + end.award!.coins.total, 0, 'nothing, whatever was cleared');
  assert.equal(end.award!.wavesCleared, 2);
  assert.ok(end.ms > 0 && end.ms === h.clock.now - run.room.playStartedAt, 'ms runs to the moment it was given up');
  assert.equal(h.row(run.id)!.result, 'abandoned');
  assert.equal(h.runs.liveOf(user.userId), null);
  // nothing reaches it any more
  const n = c.got.length;
  run.submit('anything');
  h.step(1000);
  assert.equal(c.got.length, n, 'the room takes nothing more');

  const run2 = h.enter(c, user);
  run2.abandon(h.clock.now);
  const e2 = lastEnd(c.got)!;
  assert.deepEqual([e2.result, e2.wave, e2.ms], ['abandoned', -1, 0], 'given up in the countdown');
  assert.equal(h.row(run2.id)!.wave, -1);
  assert.equal(e2.wpm, null, 'nothing typed: no card wpm');
  assert.equal(h.row(run2.id)!.wpm, null, 'docs/SPEC-pve-launch.md §5: dgEnd.wpm null → dungeon_runs.wpm NULL');
});

test('docs/SPEC-pve-launch.md §5: the row keeps the run’s own card wpm (dgEnd.wpm; NULL when nothing was typed: §1.8 abandon)', () => {
  const h = five();
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  h.until(() => run.room.phase === 'playing', 30_000, 'the countdown ends');
  // two words typed key by key, 150 ms a key (client time = the clock), then given up
  for (const word of ['qzxv', 'vxzq']) {
    h.step(400);
    for (let i = 1; i <= word.length; i++) {
      run.input(word.slice(0, i), h.clock.now);
      h.step(150);
    }
    run.submit(word, h.clock.now);
    h.tick();
  }
  run.abandon(h.clock.now);
  const end = lastEnd(c.got)!;
  assert.equal(end.result, 'abandoned');
  assert.ok(typeof end.wpm === 'number' && end.wpm > 0, `keys were typed: a card wpm (${end.wpm})`);
  assert.equal(h.row(run.id)!.wpm, end.wpm, 'dungeon_runs.wpm = dgEnd.wpm');
});

test('§4.1 7: with no connection the run plays on, a connection takes it back with the whole state; ended meanwhile: written and paid', () => {
  const h = five();
  const user = h.account();
  const c1 = fakeClient();
  const run = h.enter(c1, user);
  h.until(() => run.room.phase === 'playing' && run.room.monsters.length > 0, 10_000, 'a monster is out');
  h.runs.release(c1, h.clock.now);
  const hp = run.room.wizard.hp;
  const seen = c1.got.length;
  h.until(() => run.room.wizard.hp < hp, 120_000, 'the monster strikes the wizard while nobody holds the run');
  assert.equal(c1.got.length, seen, 'nothing is sent to the connection that let go');
  // a new connection takes it back: the whole state, positions as moveAt says
  const c2 = fakeClient();
  h.runs.take(c2, run, h.clock.now);
  const w = ofType(c2.got, 'dgWelcome')[0]!;
  assert.deepEqual(w.run, { resumed: true });
  assert.equal(w.state.phase, 'playing');
  assert.equal(w.state.playStartedAt, run.room.playStartedAt);
  assert.equal(w.state.wizard.hp, run.room.wizard.hp);
  for (const m of w.state.monsters) {
    const server = run.room.monsters.find((x) => x.id === m.id)!;
    const a = moveAt(m.move, h.clock.now + 777);
    const b = moveAt(server.move, h.clock.now + 777);
    assert.ok(Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9, 'the client’s moveAt is the server’s');
    assert.equal(m.hp, server.hp);
  }
  // let go again and let it end without anyone: still written and paid (the waves cleared)
  h.runs.release(c2, h.clock.now);
  h.until(() => !run.live, 900_000, 'the run ends with nobody holding it');
  assert.equal(ofType(c2.got, 'dgEnd').length, 0, 'nobody hears its end');
  const r = h.row(run.id)!;
  assert.equal(r.result, 'failed');
  assert.ok(Number(r.xp_gain) === 0 || Number(r.xp_gain) === 8 * Number(r.waves_cleared));
  assert.equal((h.db.prepare('SELECT xp FROM users WHERE id = ?').get(user.userId) as { xp: number }).xp, Number(r.xp_gain));
  assert.equal(h.runs.liveOf(user.userId), null, 'nothing left to take back (no_seat)');
});

test('§4.1 7: a paid run with nobody holding it (two waves cleared, then the connection drops)', () => {
  const h = five();
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  h.until(() => run.room.wavesCleared === 2, 120_000, 'two waves cleared', run);
  h.runs.release(c, h.clock.now);
  h.until(() => !run.live, DUNGEON.OFFLINE_ABANDON_MS - 1000, 'the wizard falls before the offline give-up');
  assert.deepEqual([h.row(run.id)!.result, h.row(run.id)!.xp_gain], ['failed', 16]);
  assert.equal((h.db.prepare('SELECT xp FROM users WHERE id = ?').get(user.userId) as { xp: number }).xp, 16, 'paid with nobody there');
});

test('§4.1 7: no connection for OFFLINE_ABANDON_MS is a give-up (no reward); taking it back starts the count over', () => {
  const h = runsHarness({ stages: { 'woods-1': quietStage() } });
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  h.runs.release(c, h.clock.now);
  h.step(DUNGEON.OFFLINE_ABANDON_MS - 10_000);
  assert.ok(run.live, 'still live just before the limit');
  const c2 = fakeClient();
  h.runs.take(c2, run, h.clock.now);
  h.runs.release(c2, h.clock.now);
  h.step(DUNGEON.OFFLINE_ABANDON_MS - 1000);
  assert.ok(run.live, 'the count started over when it was taken back');
  h.step(2000);
  assert.ok(!run.live, 'given up');
  const r = h.row(run.id)!;
  assert.deepEqual([r.result, r.xp_gain, r.coin_gain], ['abandoned', 0, 0]);
  assert.equal(ofType(c2.got, 'dgEnd').length, 0, 'no message: nobody is there');
});

test('§4.1 9: the drain aborts a live run — dgEnd aborted (no dgPhase, nothing paid) to its holder, a row aborted', () => {
  const h = five();
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  h.until(() => run.room.wavesCleared === 1, 60_000, 'a wave cleared', run);
  h.runs.drain();
  assert.equal(h.runs.draining, true);
  assert.deepEqual(h.runs.liveRuns(), [run], 'the drain waits for it');
  const before = c.got.length;
  const { left, aborted } = drainStep(h.runs.liveRuns(), 0, h.clock.now, true);
  assert.deepEqual([left, aborted], [0, 1]);
  assert.deepEqual(c.got.slice(before).map((m) => m.t), ['dgEnd']);
  const end = lastEnd(c.got)!;
  assert.equal(end.result, 'aborted');
  assert.equal(end.award!.xp.total + end.award!.coins.total, 0);
  assert.deepEqual([h.row(run.id)!.result, h.row(run.id)!.xp_gain], ['aborted', 0]);
  assert.deepEqual(h.runs.liveRuns(), []);
});

test('§1.6: the level for HP and attack is the level at entry (XP gained meanwhile changes nothing)', () => {
  const h = five();
  const xp = 2000;
  const user = h.account({ xp });
  const lv = levelOf(xp);
  assert.ok(lv > 1, 'fixture: above level 1');
  const c = fakeClient();
  const run = h.enter(c, user);
  h.db.prepare('UPDATE users SET xp = xp + 50000 WHERE id = ?').run(user.userId);
  h.until(() => !run.live, 120_000, 'the run clears', run);
  const w = ofType(c.got, 'dgWelcome')[0]!.state.wizard;
  assert.deepEqual([w.level, w.hpMax, w.attack], [lv, hpMaxFor(lv), attackFor(lv)]);
  assert.equal(h.row(run.id)!.level, lv);
  assert.equal(lastEnd(c.got)!.award!.xpBefore, xp + 50000, 'the award reads the account as it is at the end');
});

test('§1.7: no sink — nothing written, dgEnd without award; the account deleted mid-run — the row anonymised, nothing paid', () => {
  const none = runsHarness({ sink: false, stages: { 'woods-1': quickStage(1) } });
  const u0 = none.account();
  const c0 = fakeClient();
  const r0 = none.enter(c0, u0);
  none.until(() => !r0.live, 60_000, 'clears', r0);
  const e0 = lastEnd(c0.got)!;
  assert.equal(e0.result, 'cleared');
  assert.equal('award' in e0, false, 'no award without a sink');
  assert.equal(none.count('SELECT COUNT(*) n FROM dungeon_runs'), 0);
  assert.deepEqual(none.runs.cleared(u0.userId), [], 'no sink: nothing cleared');

  const h = five();
  const users = new Users(h.db, NameFilter.none);
  const a = h.account();
  const c = fakeClient();
  const done = h.enter(c, a);
  h.until(() => !done.live, 120_000, 'a first clear', done);
  const live = h.enter(c, a);
  users.softDelete(a.userId, h.clock.now);
  assert.equal(h.count('SELECT COUNT(*) n FROM dungeon_progress WHERE user_id = ?', a.userId), 0, 'progress goes with the account');
  assert.equal(h.count('SELECT COUNT(*) n FROM dungeon_runs WHERE user_id = ?', a.userId), 0, 'its runs are anonymised');
  assert.equal(h.count('SELECT COUNT(*) n FROM dungeon_runs WHERE user_id IS NULL'), 1, '…but kept');
  h.until(() => !live.live, 120_000, 'the live run ends', live);
  const e = lastEnd(c.got)!;
  assert.equal('award' in e, false, 'a deleted account: nothing paid');
  assert.deepEqual([h.row(live.id)!.user_id, h.row(live.id)!.xp_gain, h.row(live.id)!.coin_gain], [null, 0, 0]);
  assert.deepEqual(xpMismatches(h.db), []);
  assert.deepEqual(coinMismatches(h.db), []);
});


test('§4.1 7 (appendix item 4): taken back on woods-1 — summoned monsters carry `from`, the inscription carries clearedAt', () => {
  const h = runsHarness();
  const user = h.account({ xp: 20_000 });
  const c = fakeClient();
  const run = h.enter(c, user);
  h.until(() => run.room.monsters.some((m) => m.kind === 'stump'), 600_000, 'the boss enters', run);
  // (left alone: a player typing at once fells it before its first summon)
  h.until(() => run.room.monsters.some((m) => m.from !== undefined), 60_000, 'the boss summons');
  const c2 = fakeClient();
  h.runs.take(c2, run, h.clock.now);
  const st = ofType(c2.got, 'dgWelcome')[0]!.state;
  // docs/SPEC-pve-full-view.md §4: every monster out; nothing of the old vision
  assert.deepEqual(st.monsters.map((m) => m.id), run.room.monsters.map((m) => m.id));
  assert(!('vision' in st) && !('darkWindups' in st));
  const spawns = new Map(ofType(c.got, 'dgSpawn').map((s) => [s.monster.id, s.from]));
  for (const m of st.monsters) assert.equal(m.from, spawns.get(m.id), `monster ${m.id}: from as its dgSpawn said`);
  assert.ok(st.monsters.some((m) => m.from !== undefined));
  assert.equal(st.clearedAt, 0, 'not cleared yet');
  h.until(() => run.room.phase === 'inscription', 600_000, 'every wave cleared', run);
  const c3 = fakeClient();
  h.runs.take(c3, run, h.clock.now);
  const st3 = ofType(c3.got, 'dgWelcome')[0]!.state;
  assert.equal(st3.phase, 'inscription');
  assert.ok(st3.clearedAt > st3.playStartedAt && st3.playStartedAt > 0);
  assert.deepEqual(st3.inscription, { words: [...run.room.stage.inscription], done: run.room.inscribed });
  h.until(() => !run.live, 60_000, 'inscribed', run);
  const end = lastEnd(c3.got)!;
  assert.equal(end.ms, st3.clearedAt - st3.playStartedAt, 'the time stopped at the last wave');
  assert.equal(end.award!.firstClear, true);
});

test('§1.7 migration 031: on a 030 database the ledger keeps its rows (ids too), takes kind dungeon, refuses others; both tables exist', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version <= 30)) {
    db.exec(m.sql);
    m.run?.(db);
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(m.version, 'x');
  }
  const t0 = '2026-11-01T00:00:00.000Z';
  const uid = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at, coins) VALUES ('guest', ?, ?, 30) RETURNING id").get(t0, t0) as { id: number }).id);
  const one = (kind: string, delta: number) => Number((db.prepare('INSERT INTO coin_ledger (user_id, delta, kind, ref, at) VALUES (?, ?, ?, ?, ?) RETURNING id').get(uid, delta, kind, 'r', t0) as { id: number }).id);
  const ids = [one('match', 10), one('buy', -5), one('mail', 25)];
  assert.equal(migrate(db), MIGRATIONS.filter((x) => x.version > 30).length);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  const rows = db.prepare('SELECT id, kind, delta FROM coin_ledger ORDER BY id').all() as { id: number; kind: string; delta: number }[];
  assert.deepEqual(rows.map((r) => [r.id, r.kind, r.delta]), [[ids[0], 'match', 10], [ids[1], 'buy', -5], [ids[2], 'mail', 25]], 'kept with their ids');
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'coin_ledger_user'").get(), 'index rebuilt');
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'dungeon_runs_user_stage'").get());
  one('dungeon', 8);
  assert.throws(() => one('bogus', 1), "only the four kinds");
  assert.throws(() => db.prepare("INSERT INTO dungeon_runs (id, user_id, stage, weapon, level, result, ms, wave, waves_cleared, submits, misses, chars, dmg_taken, xp_gain, coin_gain, first_clear, version, started_at, ended_at) VALUES ('x', ?, 'woods-1', 'wand', 1, 'won', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'v', ?, ?)").run(uid, t0, t0), 'result CHECK');
  const cols = (t: string) => (db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name);
  // (and docs/SPEC-pve-flawless.md's migration 036 adds two)
  assert.deepEqual(cols('dungeon_progress'), ['user_id', 'stage', 'first_cleared_at', 'clears', 'best_ms', 'flawless_at', 'flawless']);
  assert.ok(!cols('dungeon_runs').some((c) => /ip/.test(c)), 'no IP column');
  db.close();
});
