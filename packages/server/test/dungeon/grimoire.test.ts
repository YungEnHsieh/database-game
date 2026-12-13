/**
 * docs/SPEC-pve-grimoire.md 怎麼驗收 §2: the grimoire on the server — which submits a run records, the words written with
 * the run (every result, the same transaction, rolled back with it), `award.grimoire`, `/api/me`'s `dungeon.grimoire`,
 * `GET /api/me/grimoire`, account deletion, words out of the book. Fake clock, `:memory:` database, loopback only.
 * Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { GRIMOIRE_FULL, GRIMOIRE_LEN, NEWCOMER_MATCHES, RAGE_MAX, STAGES, dungeonReward, grimoireWords, type DungeonResult } from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { SqliteDungeonSink, DungeonQueries } from '../../src/db/dungeon.js';
import { coinMismatches, xpMismatches } from '../../src/db/read.js';
import { loadAuthConfig, type AuthConfig } from '../../src/auth/config.js';
import { createAuth, type Auth } from '../../src/auth/routes.js';
import { DEFAULT_LIMITS } from '../../src/auth/ratelimit.js';
import { Users } from '../../src/auth/users.js';
import { NameFilter } from '../../src/auth/nameFilter.js';
import { Grimoire } from '../../src/dungeon/grimoire.js';
import type { StoredDungeonRun } from '../../src/dungeon/sink.js';
import { Jar } from '../support/mail.js';
import { words } from '../support/duel.js';
import { SEED } from '../support/seed.js';
import { fakeClient, makeAccount, ofType, quickStage, runsHarness, type Dg } from './entrance-support.js';

const book = new Grimoire(words);
/** The book's words, in the list's order. */
const inBook = grimoireWords(words);
const lastEnd = (got: ReturnType<typeof fakeClient>['got']) => ofType(got, 'dgEnd').at(-1) as Dg<'dgEnd'> | undefined;

/** The account's `dungeon_words` rows as { word: count }. */
function stored(db: ReturnType<typeof openDb>, userId: number): Record<string, number> {
  const rows = db.prepare('SELECT word, count FROM dungeon_words WHERE user_id = ? ORDER BY word').all(userId) as { word: string; count: number }[];
  return Object.fromEntries(rows.map((r) => [r.word, Number(r.count)]));
}

/** How many times each of `typed` occurs (the book a run of these submits should leave). */
function tally(typed: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const w of typed) out[w] = (out[w] ?? 0) + 1;
  return out;
}

/** A finished run of `userId` as `DungeonRuns` hands it to the sink, with `typed` as its words. */
function runOf(userId: number, typed: Record<string, number>, result: DungeonResult = 'failed', endedAt = '2026-11-26T12:05:00.000Z'): StoredDungeonRun {
  const waves = STAGES['woods-1'].waves.length;
  return {
    id: randomUUID(),
    userId,
    stage: 'woods-1',
    weapon: 'wand',
    level: 1,
    result,
    ms: 60_000,
    wave: result === 'cleared' ? waves - 1 : 1,
    wavesCleared: result === 'cleared' ? waves : 1,
    submits: 10,
    misses: 0,
    chars: 40,
    dmgTaken: 0,
    wpm: null,
    words: new Map(Object.entries(typed)),
    version: 'test',
    startedAt: '2026-11-26T12:00:00.000Z',
    endedAt,
  };
}

/** The reward function `DungeonRuns` passes (the shared one). */
const rewardOf = (run: StoredDungeonRun) => (clearedBefore: boolean) => dungeonReward('woods-1', { result: run.result, wavesCleared: run.wavesCleared, clearedBefore });

test('shared contract: the book holds 4–5 letter words with today’s data; the book is the list’s words of those lengths', () => {
  assert.deepEqual(GRIMOIRE_LEN, [4, 5]);
  assert.equal(book.total, inBook.length);
  assert.ok(book.total > 0);
  assert.ok(inBook.every((w) => w.length >= 4 && w.length <= 5));
  assert.deepEqual(Object.keys(book.totals), [...Object.keys(book.totals)].sort(), 'totals by letter, a to z');
  assert.ok(Object.keys(book.totals).every((l) => /^[a-z]$/.test(l) && book.totals[l]! > 0), 'only letters that have words');
  assert.equal(Object.values(book.totals).reduce((a, b) => a + b, 0), book.total);
  for (const [l, n] of Object.entries(book.totals)) assert.equal(n, inBook.filter((w) => w[0] === l).length, `letter ${l}`);
});

test('§1: a bolt, a teleport, a shield and an ultimate each add one; a typo, CAPS without full rage, the shield on cooldown and the inscription nothing', () => {
  // two waves of one mossling (the ultimate fells the first, the bolt the second) and woods-1's own inscription
  const stage = { ...quickStage(2), inscription: STAGES['woods-1'].inscription };
  const h = runsHarness({ stages: { 'woods-1': stage } });
  const user = h.account();
  const c = fakeClient();
  const run = h.enter(c, user);
  const room = run.room;
  const w = room.wizard;
  h.until(() => room.phase === 'playing' && room.monsters.some((m) => m.name), 30_000, 'the first mossling is out');
  const counted: string[] = [];
  const other = room.circles.find((x) => x.id !== w.circleId)!;
  // teleport
  counted.push(other.name);
  run.submit(other.name);
  h.until(() => w.teleportTo === null && w.circleId === other.id, 5_000, 'it lands');
  // shield, then my own circle again while the shield cools down
  counted.push(room.circles[w.circleId]!.name);
  run.submit(room.circles[w.circleId]!.name);
  assert.ok(w.shieldCdUntil > h.clock.now, 'the shield is up and cooling down');
  run.submit(room.circles[w.circleId]!.name);
  // a typo; CAPS of a third circle without full rage
  run.submit('qqqqzz');
  room.set(undefined, 0);
  const third = room.circles.find((x) => x.id !== w.circleId && x.id !== other.id)!;
  run.submit(third.name.toUpperCase());
  assert.equal(room.wavesCleared, 0);
  // the ultimate at the mossling (lower case in the book)
  room.set(undefined, RAGE_MAX);
  const m1 = room.monsters.find((m) => m.name)!;
  counted.push(m1.name);
  run.submit(m1.name.toUpperCase());
  assert.equal(w.rage, 0, 'the ultimate went out');
  h.until(() => room.wavesCleared === 1 && room.monsters.some((m) => m.name), 30_000, 'the second mossling is out');
  // a bolt
  const m2 = room.monsters.find((m) => m.name)!;
  counted.push(m2.name);
  run.submit(m2.name);
  h.until(() => room.phase === 'inscription', 30_000, 'every wave cleared');
  // the inscription (woods-1's has words the book holds: they still do not count)
  assert.ok(stage.inscription.some((x) => book.has(x)));
  for (const x of stage.inscription) run.submit(x);
  assert.equal(run.live, false);
  const end = lastEnd(c.got)!;
  assert.equal(end.result, 'cleared', `SEED=${SEED}`);
  assert.equal(end.misses, 1, 'the one typo');
  const want = tally(counted);
  assert.deepEqual(Object.fromEntries(room.typedRight), want, 'the room counted the four');
  assert.deepEqual(stored(h.db, user.userId), want, 'only the four words, one each');
  assert.ok(counted.every((x) => book.has(x)), 'names come from the book');
  const n = Object.keys(want).length;
  assert.deepEqual(end.award!.grimoire, { fresh: n, gained: counted.length, filled: 0, known: n, total: book.total, points: counted.length, full: 0 });
});

test('§1: the same word right in two runs counts 2 (first_at stays the first run’s); the second run has nothing fresh', () => {
  const db = openDb(':memory:');
  const sink = new SqliteDungeonSink(db, book, { quiet: true });
  const u = makeAccount(db);
  const [a, b] = inBook;
  const r1 = runOf(u.userId, { [a!]: 1 }, 'failed', '2026-11-26T12:05:00.000Z');
  assert.deepEqual(sink.write(r1, rewardOf(r1))!.grimoire, { fresh: 1, gained: 1, filled: 0, known: 1, total: book.total, points: 1, full: 0 });
  const r2 = runOf(u.userId, { [a!]: 1, [b!]: 3 }, 'cleared', '2026-11-26T13:05:00.000Z');
  assert.deepEqual(sink.write(r2, rewardOf(r2))!.grimoire, { fresh: 1, gained: 4, filled: 0, known: 2, total: book.total, points: 5, full: 0 });
  assert.deepEqual(stored(db, u.userId), tally([a!, a!, b!, b!, b!]));
  const firstAt = (word: string) => (db.prepare('SELECT first_at FROM dungeon_words WHERE user_id = ? AND word = ?').get(u.userId, word) as { first_at: string }).first_at;
  assert.equal(firstAt(a!), r1.endedAt);
  assert.equal(firstAt(b!), r2.endedAt);
  const r3 = runOf(u.userId, { [a!]: 2 });
  assert.deepEqual(sink.write(r3, rewardOf(r3))!.grimoire, { fresh: 0, gained: 2, filled: 0, known: 2, total: book.total, points: 7, full: 0 });
  assert.equal(stored(db, u.userId)[a!], 4);
});

test('§1: failed, abandoned and aborted runs record their words; no sink records nothing', () => {
  const h = runsHarness({ stages: { 'woods-1': quickStage(3) } });
  const user = h.account();
  const c = fakeClient();
  const typedIn = (end: (run: ReturnType<typeof h.enter>) => void) => {
    const run = h.enter(c, user);
    h.until(() => run.room.phase === 'playing' && run.room.monsters.some((m) => m.name), 30_000, 'a mossling is out');
    const name = run.room.monsters.find((m) => m.name)!.name;
    run.submit(name);
    end(run);
    assert.equal(run.live, false);
    return { name, end: lastEnd(c.got)! };
  };
  const failed = typedIn((run) => run.room.set(0, undefined));
  assert.equal(failed.end.result, 'failed');
  const abandoned = typedIn((run) => run.abandon());
  assert.equal(abandoned.end.result, 'abandoned');
  const aborted = typedIn((run) => run.abort());
  assert.equal(aborted.end.result, 'aborted');
  const all = [failed.name, abandoned.name, aborted.name];
  assert.deepEqual(stored(h.db, user.userId), tally(all));
  assert.equal(aborted.end.award!.grimoire!.known, Object.keys(tally(all)).length);

  const none = runsHarness({ sink: false, stages: { 'woods-1': quickStage(1) } });
  const u0 = none.account();
  const r0 = none.enter(fakeClient(), u0);
  none.until(() => !r0.live, 60_000, 'clears', r0);
  assert.ok(r0.room.typedRight.size > 0, 'the room counted');
  assert.equal(none.count('SELECT COUNT(*) n FROM dungeon_words'), 0, 'nothing written');
});

test('§2: a recorded word out of the book is kept but never counted or listed; back in the book, it counts again', () => {
  const db = openDb(':memory:');
  const sink = new SqliteDungeonSink(db, book, { quiet: true });
  const u = makeAccount(db);
  const [a, b] = inBook;
  // 'zzzzz' is no word of the list; a three-letter word is too short for the book
  const r = runOf(u.userId, { [a!]: 1, [b!]: 2, zzzzz: 1, cat: 1 });
  assert.deepEqual(sink.write(r, rewardOf(r))!.grimoire, { fresh: 2, gained: 3, filled: 0, known: 2, total: book.total, points: 3, full: 0 });
  assert.deepEqual(stored(db, u.userId), tally([a!, b!, b!, 'zzzzz', 'cat']), 'what was typed right is stored');
  const q = new DungeonQueries(db, book);
  assert.deepEqual(q.grimoire(u.userId).words, { [a!]: 1, [b!]: 2 });
  assert.deepEqual(q.grimoireCount(u.userId), { known: 2, total: book.total, points: 3, full: 0 });
  // the list loses `b`: kept in the table, out of the count, the listing and the total
  const smaller = new Grimoire(words.filter((x) => x !== b));
  const q2 = new DungeonQueries(db, smaller);
  assert.deepEqual(q2.grimoire(u.userId).words, { [a!]: 1 });
  assert.deepEqual(q2.grimoireCount(u.userId), { known: 1, total: book.total - 1, points: 1, full: 0 });
  assert.equal(Object.values(q2.grimoire(u.userId).totals).reduce((x, y) => x + y, 0), book.total - 1);
  // a run on the smaller list typing `b` again: stored, nothing fresh
  const s2 = new SqliteDungeonSink(db, smaller, { quiet: true });
  const r2 = runOf(u.userId, { [b!]: 1 });
  assert.deepEqual(s2.write(r2, rewardOf(r2))!.grimoire, { fresh: 0, gained: 0, filled: 0, known: 1, total: book.total - 1, points: 1, full: 0 });
  assert.equal(stored(db, u.userId)[b!], 3);
  assert.deepEqual(q.grimoire(u.userId).words, { [a!]: 1, [b!]: 3 }, 'back in the book: there again');
});

test('§3: a word typed right for the 9th, 10th and 11th time — proficiency 9, 10, 10; the 10th fills it, the 11th gains nothing; the count goes on', () => {
  const db = openDb(':memory:');
  const sink = new SqliteDungeonSink(db, book, { quiet: true });
  const u = makeAccount(db);
  const [a] = inBook;
  const write = (n: number) => {
    const r = runOf(u.userId, { [a!]: n });
    return sink.write(r, rewardOf(r))!.grimoire;
  };
  assert.equal(GRIMOIRE_FULL, 10, 'the counts below are written for 10');
  assert.deepEqual(write(8), { fresh: 1, gained: 8, filled: 0, known: 1, total: book.total, points: 8, full: 0 });
  assert.deepEqual(write(1), { fresh: 0, gained: 1, filled: 0, known: 1, total: book.total, points: 9, full: 0 }, 'the 9th');
  assert.deepEqual(write(1), { fresh: 0, gained: 1, filled: 1, known: 1, total: book.total, points: 10, full: 1 }, 'the 10th fills it');
  assert.deepEqual(write(1), { fresh: 0, gained: 0, filled: 0, known: 1, total: book.total, points: 10, full: 1 }, 'the 11th: already full');
  assert.equal(stored(db, u.userId)[a!], 11, 'the database keeps counting past full');
  assert.deepEqual(new DungeonQueries(db, book).grimoireCount(u.userId), { known: 1, total: book.total, points: 10, full: 1 });
});

test('§3: one run taking a word from 8 to 12 gains 2 and fills 1', () => {
  const db = openDb(':memory:');
  const sink = new SqliteDungeonSink(db, book, { quiet: true });
  const u = makeAccount(db);
  const [a, b] = inBook;
  const r1 = runOf(u.userId, { [a!]: 8 });
  sink.write(r1, rewardOf(r1));
  // `b` new in the same run: fresh, its 3 gained too
  const r2 = runOf(u.userId, { [a!]: 4, [b!]: 3 });
  assert.deepEqual(sink.write(r2, rewardOf(r2))!.grimoire, { fresh: 1, gained: 2 + 3, filled: 1, known: 2, total: book.total, points: 13, full: 1 });
  assert.deepEqual(stored(db, u.userId), { [a!]: 12, [b!]: 3 });
});

test('§3: points, full, gained and filled count only the book’s words — a word out of it, full or filling, adds nothing', () => {
  const db = openDb(':memory:');
  const sink = new SqliteDungeonSink(db, book, { quiet: true });
  const u = makeAccount(db);
  const [a, b] = inBook;
  // 'zzzzz' is no word of the list: stored, typed past full, never counted
  const r1 = runOf(u.userId, { [a!]: 12, [b!]: 9, zzzzz: 15 });
  assert.deepEqual(sink.write(r1, rewardOf(r1))!.grimoire, { fresh: 2, gained: 10 + 9, filled: 1, known: 2, total: book.total, points: 19, full: 1 });
  // the list loses `b`: typing it a 10th time fills nothing and gains nothing; `a` is already full
  const smaller = new Grimoire(words.filter((x) => x !== b));
  const s2 = new SqliteDungeonSink(db, smaller, { quiet: true });
  const r2 = runOf(u.userId, { [a!]: 1, [b!]: 1, zzzzz: 1 });
  assert.deepEqual(s2.write(r2, rewardOf(r2))!.grimoire, { fresh: 0, gained: 0, filled: 0, known: 1, total: book.total - 1, points: 10, full: 1 });
  assert.deepEqual(new DungeonQueries(db, smaller).grimoireCount(u.userId), { known: 1, total: book.total - 1, points: 10, full: 1 });
  assert.deepEqual(stored(db, u.userId), { [a!]: 13, [b!]: 10, zzzzz: 16 });
  // back in the book, `b` counts full
  assert.deepEqual(new DungeonQueries(db, book).grimoireCount(u.userId), { known: 2, total: book.total, points: 20, full: 2 });
});

test('§1: a failing write rolls back the whole run — XP, coins, progress, the row and the words — and returns null', () => {
  const db = openDb(':memory:');
  const sink = new SqliteDungeonSink(db, book, { quiet: true });
  const u = makeAccount(db);
  const [a, b, c] = inBook;
  // the second word of the run fails (the first is already in)
  db.exec(`CREATE TRIGGER fail_word BEFORE INSERT ON dungeon_words WHEN (SELECT COUNT(*) FROM dungeon_words WHERE user_id = NEW.user_id) >= 1
    BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  const r = runOf(u.userId, { [a!]: 1, [b!]: 1, [c!]: 1 }, 'cleared');
  const logged: unknown[] = [];
  const was = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  let award;
  try {
    award = sink.write(r, rewardOf(r));
  } finally {
    console.error = was;
  }
  assert.equal(award, null);
  assert.equal(logged.length, 1, 'only logged');
  const one = (sql: string) => Number((db.prepare(sql).get(u.userId) as { n: number }).n);
  assert.equal(one('SELECT xp n FROM users WHERE id = ?'), 0, 'no XP');
  assert.equal(one('SELECT coins n FROM users WHERE id = ?'), 0, 'no coins');
  assert.equal(one('SELECT COUNT(*) n FROM coin_ledger WHERE user_id = ?'), 0);
  assert.equal(one('SELECT COUNT(*) n FROM dungeon_progress WHERE user_id = ?'), 0);
  assert.equal(one('SELECT COUNT(*) n FROM dungeon_runs WHERE user_id = ?'), 0);
  assert.equal(one('SELECT COUNT(*) n FROM dungeon_words WHERE user_id = ?'), 0, 'no word either');
  db.exec('DROP TRIGGER fail_word');
  const award2 = sink.write(r, rewardOf(r))!;
  assert.ok(award2.firstClear && award2.xpGain > 0 && award2.coinGain > 0, 'the same run writes once the failure is gone');
  assert.deepEqual(award2.grimoire, { fresh: 3, gained: 3, filled: 0, known: 3, total: book.total, points: 3, full: 0 });
  assert.deepEqual(xpMismatches(db), []);
  assert.deepEqual(coinMismatches(db), []);
});

test('§1: account deletion removes the account’s words (another account’s stay); a deleted account’s run records none', () => {
  const db = openDb(':memory:');
  const sink = new SqliteDungeonSink(db, book, { quiet: true });
  const users = new Users(db, NameFilter.none);
  const gone = makeAccount(db);
  const kept = makeAccount(db);
  const [a, b] = inBook;
  for (const u of [gone, kept]) {
    const r = runOf(u.userId, { [a!]: 1, [b!]: 1 });
    sink.write(r, rewardOf(r));
  }
  users.softDelete(gone.userId, Date.UTC(2026, 10, 27));
  assert.deepEqual(stored(db, gone.userId), {});
  assert.deepEqual(stored(db, kept.userId), tally([a!, b!]));
  const late = runOf(gone.userId, { [a!]: 1 });
  assert.equal(sink.write(late, rewardOf(late)), null, 'written anonymised, nothing paid');
  assert.deepEqual(stored(db, gone.userId), {}, 'and no word recorded');
  // an account that never existed: the same
  const ghost = runOf(9999, { [a!]: 1 });
  assert.equal(sink.write(ghost, rewardOf(ghost)), null);
  assert.equal(Number((db.prepare('SELECT COUNT(*) n FROM dungeon_words WHERE user_id = 9999').get() as { n: number }).n), 0);
});

/**
 * The account API on a loopback port as index.ts wires it (docs/SPEC-pve-launch.md §1): over an `:memory:` database, with
 * `dungeon`; `database` false is MATCH_DB=0 — no database, no accounts, no `dungeon`.
 */
async function api(database: boolean) {
  const db = openDb(':memory:');
  let auth!: Auth;
  const server = createServer((req, res) => {
    if (!auth.handleApi(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config: AuthConfig = { ...loadAuthConfig({ BASE_URL: base, AUTH_SECRET: 'ab'.repeat(32) }), credentials: {} };
  auth = createAuth(database ? db : null, { config, timers: false, limits: { ...DEFAULT_LIMITS, auth: 10_000, api: 10_000 }, dungeon: database ? { live: () => null, book } : undefined });
  const req = async (jar: Jar, path: string) => {
    const res = await fetch(base + path, { headers: { origin: base, ...(jar.cookies.size ? { cookie: jar.header() } : {}) } });
    jar.store(res);
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  /** A guest session (its id) — past the newcomer matches unless `newcomer` (a brand-new account: no match played). */
  const guest = async (newcomer = false) => {
    const jar = new Jar();
    const res = await fetch(base + '/api/auth/guest', { method: 'POST', headers: { origin: base } });
    jar.store(res);
    const id = ((await res.json()) as { user: { id: number } }).user.id;
    if (!newcomer) db.prepare('UPDATE users SET rated_games = ? WHERE id = ?').run(NEWCOMER_MATCHES, id);
    return { jar, id };
  };
  const close = async () => {
    auth.stop();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return { db, req, guest, close, sink: new SqliteDungeonSink(db, book, { quiet: true }) };
}

test('§3: /api/me’s dungeon.grimoire and GET /api/me/grimoire — the book’s words only, totals by letter; 401 without a session, 404 without a database, a newcomer too', async () => {
  const h = await api(true);
  try {
    const g = await h.guest();
    assert.deepEqual((await h.req(g.jar, '/api/me')).body.dungeon.grimoire, { known: 0, total: book.total, points: 0, full: 0 });
    const empty = await h.req(g.jar, '/api/me/grimoire');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { words: {}, totals: book.totals });
    const [a, b, c] = inBook;
    // `c` past full, 'zzzzz' (out of the book) too: points and full count `c` at GRIMOIRE_FULL and leave 'zzzzz' out
    const r = runOf(g.id, { [a!]: 2, [b!]: 1, [c!]: 11, zzzzz: 12 });
    const award = h.sink.write(r, rewardOf(r))!;
    const count = { known: 3, total: book.total, points: 2 + 1 + GRIMOIRE_FULL, full: 1 };
    assert.deepEqual(award.grimoire, { fresh: 3, gained: 2 + 1 + GRIMOIRE_FULL, filled: 1, ...count });
    assert.deepEqual((await h.req(g.jar, '/api/me')).body.dungeon.grimoire, count);
    const full = await h.req(g.jar, '/api/me/grimoire');
    assert.deepEqual(full.body.words, { [a!]: 2, [b!]: 1, [c!]: 11 }, 'only words the book holds, raw counts');
    assert.deepEqual(Object.keys(full.body).sort(), ['totals', 'words']);
    assert.equal(full.body.totals[a![0]!], book.totals[a![0]!]);
    // another account sees only its own
    const other = await h.guest();
    assert.deepEqual((await h.req(other.jar, '/api/me/grimoire')).body.words, {});
    // no session: 401 (as /api/me)
    assert.equal((await h.req(new Jar(), '/api/me/grimoire')).status, 401);
    // docs/SPEC-no-newcomer-gates.md §1.4, §3 2: a brand-new account (still in its newcomer matches) has the book too
    const fresh = await h.guest(true);
    const freshMe = (await h.req(fresh.jar, '/api/me')).body;
    assert.equal(freshMe.newcomerLeft, NEWCOMER_MATCHES);
    assert.deepEqual(freshMe.dungeon.grimoire, { known: 0, total: book.total, points: 0, full: 0 });
    const freshBook = await h.req(fresh.jar, '/api/me/grimoire');
    assert.equal(freshBook.status, 200);
    assert.deepEqual(freshBook.body, { words: {}, totals: book.totals });
  } finally {
    await h.close();
  }
  // docs/SPEC-pve-launch.md §1: no database (MATCH_DB=0) — no accounts, no book: 404 for everyone
  const off = await api(false);
  try {
    assert.equal((await off.req(new Jar(), '/api/me')).status, 404);
    assert.equal((await off.req(new Jar(), '/api/me/grimoire')).status, 404);
  } finally {
    await off.close();
  }
});
