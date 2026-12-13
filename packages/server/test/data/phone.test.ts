/**
 * docs/SPEC-mobile-playable.md §1.8: phone mode in the match log — the join / createRoom / joinRoom field reaches
 * `match_players.phone` (true 1, false 0, absent or not a boolean NULL, bots NULL), never any message; migration 028 on a
 * database that already has matches; the analysis readers leave phone matches out. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { NO_COSMETICS, TICK_MS, arenaEase, type MatchRecord, type S2C } from '@typewizard/shared';
import { noPhone, phoneMatch, readLiveMatches, wordListCounts } from '@typewizard/analytics';
import { Matchmaker, type QueueClient } from '../../src/Matchmaker.js';
import { Room } from '../../src/Room.js';
import { RoomDirectory } from '../../src/Rooms.js';
import { MIGRATIONS } from '../../src/db/migrations.js';
import { migrate, openDb } from '../../src/db/open.js';
import { ProgressionQueries } from '../../src/db/progression.js';
import { rebuildSummaries } from '../../src/db/read.js';
import { SqliteSink } from '../../src/db/store.js';
import type { WsIdentity } from '../../src/auth/routes.js';
import { NEWBIE_RECENT, newbieFloorWpm } from '../../src/rating.js';
import { loadWordLists } from '../../src/words.js';
import { attachWebSocket } from '../../src/ws.js';
import { botDuel, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';
import { guest, harness, me } from '../support/mail.js';

type Row = Record<string, unknown>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('phone: join / createRoom / joinRoom → match_players.phone, never in a message', async () => {
  const log = console.log;
  console.log = () => {};
  const db = openDb(':memory:');
  const sink = new SqliteSink(db, { quiet: true });
  const mm = new Matchmaker(words, { realtime: false, sink });
  const dir = new RoomDirectory(loadWordLists(), { realtime: false, sink });
  const server = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const wss = attachWebSocket(server, mm, { resolveCookie: () => null, wsOriginOk: () => true }, dir);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  const conns: { ws: WebSocket; raw: string[]; got: S2C[] }[] = [];
  const open = async () => {
    const ws = new WebSocket(url);
    const c = { ws, raw: [] as string[], got: [] as S2C[] };
    ws.on('message', (d) => (c.raw.push(String(d)), c.got.push(JSON.parse(String(d)) as S2C)));
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    conns.push(c);
    return { ...c, send: (m: object) => ws.send(JSON.stringify(m)) };
  };
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 300 && !cond(); i++) await sleep(10);
    assert(cond(), what);
  };
  const humanRows = () => db.prepare('SELECT match_id, pid, nick, phone FROM match_players WHERE human = 1 ORDER BY rowid').all() as Row[];
  const matches = () => Number((db.prepare('SELECT COUNT(*) n FROM matches').get() as Row).n);
  try {
    // ---- public duels (one at a time: each human gets its fill bot), surrendered in the countdown → settled at GO
    const rooms = (mm as unknown as { rooms: Map<string, Room> }).rooms;
    const cases: [string, unknown][] = [
      ['true', true],
      ['false', false],
      ['absent', undefined],
      ['string', 'yes'],
      ['number', 1],
    ];
    for (const [label, phone] of cases) {
      const c = await open();
      const n0 = matches();
      c.send({ t: 'join', nick: label, mode: 'duel', weapon: 'wand', ...(phone === undefined ? {} : { phone }) });
      await sleep(20);
      let now = Date.now();
      for (const end = now + 10_000; now < end && rooms.size === 0; ) mm.tick((now += 100));
      await until(() => c.got.some((m) => m.t === 'welcome'), `${label}: welcome`);
      c.send({ t: 'leave' });
      await sleep(20);
      for (const end = now + 120_000; now < end && matches() === n0; ) mm.tick((now += TICK_MS));
      assert.equal(matches(), n0 + 1, `${label}: the match was written`);
      for (let i = 0; i < 50 && rooms.size > 0; i++) mm.tick((now += 1000));
      c.ws.close();
    }
    const pub = humanRows();
    assert.deepEqual(
      pub.map((r) => r.phone),
      [1, 0, null, null, null],
      'public: true → 1, false → 0, absent / a string / a number → NULL',
    );
    assert.equal(Number((db.prepare('SELECT COUNT(*) n FROM match_players WHERE human = 0 AND phone IS NOT NULL').get() as Row).n), 0, 'bots: NULL');
    assert.equal(Number((db.prepare('SELECT COUNT(*) n FROM match_players WHERE human = 0').get() as Row).n), 5, 'five fill bots');

    // ---- a private room: the host in phone mode, the guest on a desktop; the guest surrenders, the host gets `end`
    const a = await open();
    const b = await open();
    a.send({ t: 'createRoom', nick: 'Host', weapon: 'wand', phone: true });
    await until(() => a.got.some((m) => m.t === 'roomState'), 'createRoom → roomState');
    const code = (a.got.find((m) => m.t === 'roomState') as Extract<S2C, { t: 'roomState' }>).room.code;
    b.send({ t: 'joinRoom', code, nick: 'Guest', weapon: 'fire', phone: false });
    await until(() => dir.get(code)!.members.size === 2, 'joinRoom');
    b.send({ t: 'roomReady', ready: true });
    await sleep(20);
    a.send({ t: 'startRoom' });
    await until(() => a.got.some((m) => m.t === 'welcome') && b.got.some((m) => m.t === 'welcome'), 'startRoom → welcome');
    a.send({ t: 'ready' });
    b.send({ t: 'leave' });
    await sleep(20);
    let now = Date.now();
    const n0 = matches();
    for (const end = now + 120_000; now < end && matches() === n0; ) dir.tick((now += TICK_MS));
    await until(() => a.got.some((m) => m.t === 'end'), 'the host gets end');
    const selfId = (c: { got: S2C[] }) => (c.got.find((m) => m.t === 'welcome') as Extract<S2C, { t: 'welcome' }>).selfId;
    const priv = new Map(
      (db.prepare('SELECT mp.pid, mp.phone FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE m.private = 1').all() as Row[]).map((r) => [r.pid, r.phone]),
    );
    assert.equal(priv.size, 2, 'private room: two rows');
    assert.equal(priv.get(selfId(a)), 1, 'private room: createRoom phone true → 1');
    assert.equal(priv.get(selfId(b)), 0, 'private room: joinRoom phone false → 0');
    a.ws.close();
    b.ws.close();

    // ---- §1.8: nobody is ever told (roomState, welcome, end's record, …)
    const all = conns.flatMap((c) => c.raw);
    assert(all.length > 20 && all.some((s) => s.includes('"t":"roomState"')) && all.some((s) => s.includes('"t":"end"')), 'messages were seen');
    // a key, not a value: "phone" is also an English word and can be an island's name
    for (const s of all) assert(!/"phone":/.test(s), `no message carries phone: ${s.slice(0, 120)}`);
  } finally {
    for (const c of conns) c.ws.close();
    await new Promise<void>((r) => wss.close(() => r()));
    mm.closeAll();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
    console.log = log;
  }
});

test('phone: a resumed seat keeps its phone mode (the new connection said nothing)', () => {
  const clock = { now: 3_000_000 };
  const db = openDb(':memory:');
  const room = new Room('resume', 'duel', words, clock.now, { sink: new SqliteSink(db, { quiet: true }) });
  const first = new FakeClient(clock);
  first.meta = { clientId: '0123456789abcdef', userAgent: 'ua', userId: null, level: 1, phone: true };
  const [pid] = room.seat([{ client: first, nick: 'P', weapon: 'wand' }], 0, clock.now);
  room.addBot(40, 'wand', clock.now, true);
  assert(room.detach(pid!), 'the seat goes offline');
  const second = new FakeClient(clock);
  second.meta = { clientId: '0123456789abcdef', userAgent: 'ua', userId: null, level: 1 };
  assert.equal(room.offlineSeat(second.meta), pid, 'the key finds the seat');
  room.attach(pid!, second, clock.now);
  assert.equal(second.meta.phone, true, 'the resumed connection carries the seat\'s phone mode');
  // one that said "unknown" (null) on its own join is not overwritten
  const third = new FakeClient(clock);
  third.meta = { clientId: 'fedcba9876543210', userAgent: 'ua', userId: null, level: 1, phone: null };
  const room2 = new Room('resume2', 'duel', words, clock.now, { sink: null });
  const [p2] = room2.seat([{ client: new FakeClient(clock), nick: 'Q', weapon: 'wand' }], 0, clock.now);
  room2.detach(p2!);
  room2.attach(p2!, third, clock.now);
  assert.equal(third.meta.phone, null, 'an explicit null stays');
  room.close();
  room2.close();
  db.close();
});

/** A bot duel's record with seat 0 turned into a human (client id, UA), as the sink would get it from a human-vs-bot match. */
function humanVsBot(seed: number, id: string): { record: MatchRecord; events: ReturnType<typeof botDuel>['events'] } {
  const d = botDuel(seed);
  const [h, bot] = d.record.players;
  const human = { ...h!, human: true, botProfile: null, botWpm: null, clientId: `${seed}`.padStart(16, '0'), userAgent: 'ua' };
  return { record: { ...d.record, id, humans: 1, bots: 1, players: [human, bot!] }, events: d.events };
}

test('phone: migration 028 on a database that already has matches; db:rebuild', () => {
  // a current database's match rows, copied into one migrated up to 027 (no phone column yet)
  const cur = openDb(':memory:');
  const sink = new SqliteSink(cur, { quiet: true });
  const m = humanVsBot(31, 'old-match');
  sink.write({ record: m.record, events: m.events });
  const old = new DatabaseSync(':memory:');
  old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const x of MIGRATIONS.filter((x) => x.version < 28)) {
    old.exec(x.sql);
    x.run?.(old);
    old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(x.version, 'x');
  }
  const cols = (t: string) => (old.prepare(`PRAGMA table_info(${t})`).all() as Row[]).map((c) => c.name as string);
  assert(!cols('match_players').includes('phone'), 'before 028: no phone column');
  for (const t of ['matches', 'match_players', 'match_events']) {
    const cs = cols(t);
    const ins = old.prepare(`INSERT INTO ${t} (${cs.join(', ')}) VALUES (${cs.map(() => '?').join(', ')})`);
    for (const r of cur.prepare(`SELECT ${cs.join(', ')} FROM ${t}`).all() as Row[]) ins.run(...(cs.map((c) => r[c]) as never[]));
  }
  const before = old.prepare('SELECT * FROM match_players ORDER BY rowid').all() as Row[];
  // 028 and whatever came after it (docs/SPEC-ranked-season.md: 029)
  assert.equal(migrate(old), MIGRATIONS.filter((x) => x.version >= 28).length, 'migrate applies 028 onwards');
  assert(cols('match_players').includes('phone'), '028: match_players.phone');
  const after = old.prepare('SELECT * FROM match_players ORDER BY rowid').all() as Row[];
  assert.deepEqual(
    after.map(({ phone: _, ...r }) => r),
    before.map((r) => ({ ...r })),
    'the old rows are unchanged',
  );
  assert(after.every((r) => r.phone === null), 'old rows: NULL');
  // the human / bot CHECK still holds, and the new one: 0/1, humans only
  let extra = 0;
  const mp = (patch: Record<string, unknown>) => {
    const r: Row = { ...(after.find((x) => Number(x.human) === 1) as Row), pid: `p0.${++extra}`, seat: 10 + extra, ...patch };
    const ks = Object.keys(r);
    return () => old.prepare(`INSERT INTO match_players (${ks.join(', ')}) VALUES (${ks.map(() => '?').join(', ')})`).run(...(ks.map((k) => r[k]) as never[]));
  };
  mp({ phone: 1 })();
  mp({ phone: 0 })();
  assert.throws(mp({ phone: 2 }), /CHECK/, 'phone 2 refused');
  assert.throws(mp({ human: 0, bot_profile: 'human', bot_wpm: 40, client_hash: null, user_agent: null, phone: 0 }), /CHECK/, 'a bot with phone refused');
  assert.throws(mp({ human: 0, bot_profile: 'human', bot_wpm: 40, phone: null }), /CHECK/, 'the old human / bot CHECK still holds (a bot with a client hash)');
  old.prepare("DELETE FROM match_players WHERE pid LIKE 'p0.%'").run();
  // db:rebuild re-derives the summaries and leaves phone alone
  old.prepare('UPDATE match_players SET phone = 1 WHERE human = 1').run();
  assert.equal(rebuildSummaries(old), 1, 'db:rebuild rebuilds the match');
  assert.equal(Number((old.prepare('SELECT phone FROM match_players WHERE human = 1').get() as Row).phone), 1, 'rebuild keeps phone');
  old.close();
  cur.close();
});

test('phone: the analysis readers leave phone matches out (phone 0 / NULL stay)', () => {
  const db = openDb(':memory:');
  const sink = new SqliteSink(db, { quiet: true });
  const uid = Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a') RETURNING id").get() as Row).id);
  const written: Record<string, MatchRecord> = {};
  for (const [i, id, phone] of [
    [1, 'm-phone', true],
    [2, 'm-desk', false],
    [3, 'm-unknown', undefined],
  ] as const) {
    const m = humanVsBot(40 + i, id);
    // spread in time, the phone match the newest
    const at = new Date(Date.parse('2026-11-20T00:00:00Z') + (4 - i) * 60_000).toISOString();
    const record = { ...m.record, at, players: m.record.players.map((p) => (p.human ? { ...p, wpm: 40 + i, keystrokes: 200, wpmRaw: 40 + i } : p)) };
    const pid = record.players[0]!.pid;
    sink.write({ record, events: m.events, userIds: { [pid]: uid }, ...(phone === undefined ? {} : { phones: { [pid]: phone } }) });
    written[id] = record;
  }
  assert.deepEqual(
    (db.prepare('SELECT match_id, phone FROM match_players WHERE human = 1 ORDER BY match_id').all() as Row[]).map((r) => [r.match_id, r.phone]),
    [
      ['m-desk', 0],
      ['m-phone', 1],
      ['m-unknown', null],
    ],
    'the sink writes phones',
  );
  // readLiveMatches: phone matches out by default; withPhone keeps them, each player carrying phone
  assert.deepEqual(readLiveMatches(db).map((m) => m.id).sort(), ['m-desk', 'm-unknown'], 'readLiveMatches: no phone match');
  const withPhone = readLiveMatches(db, 'main', { withPhone: true });
  assert.deepEqual(withPhone.map((m) => m.id).sort(), ['m-desk', 'm-phone', 'm-unknown'], 'withPhone: all three');
  assert.deepEqual(
    withPhone.filter(phoneMatch).map((m) => m.id),
    ['m-phone'],
    'phoneMatch picks the phone one',
  );
  const byId = new Map(withPhone.map((m) => [m.id, m]));
  assert.equal(byId.get('m-desk')!.players[0]!.phone, false);
  assert.equal(byId.get('m-unknown')!.players[0]!.phone, null);
  assert.equal(byId.get('m-phone')!.players[1]!.phone, null, 'the bot: null');
  // the word-list counts (calibrate's header, the report's tabs)
  assert.equal(wordListCounts(db).reduce((t, c) => t + c.matches, 0), 2, 'wordListCounts: the phone match not counted');
  // the raw-SQL readers (likeness, botbody, expectedVsActual) share the fragment
  assert.deepEqual(
    (db.prepare(`SELECT id FROM matches m WHERE 1 = 1${noPhone(db)} ORDER BY id`).all() as Row[]).map((r) => r.id),
    ['m-desk', 'm-unknown'],
    'noPhone',
  );
  assert.deepEqual(
    (db.prepare(`SELECT id FROM matches WHERE 1 = 1${noPhone(db, 'main', 'matches')} ORDER BY id`).all() as Row[]).map((r) => r.id),
    ['m-desk', 'm-unknown'],
    'noPhone without an alias',
  );
  // a database from before 028: no column → nothing filtered
  const bare = new DatabaseSync(':memory:');
  bare.exec('CREATE TABLE match_players (match_id TEXT, human INTEGER)');
  assert.equal(noPhone(bare), '', 'no phone column → no filter');
  bare.close();
  // the newbie fill bot's floor (docs/SPEC-newbie-bot.md) reads the desktop / unknown matches only
  const pq = new ProgressionQueries(db);
  assert.deepEqual(pq.recentWpm(uid, 10, false), [42, 43], 'recentWpm (not phone): newest first, desktop and unknown (no phone match 41)');
  assert.deepEqual(pq.recentWpm(uid, 10, true), [41], 'recentWpm (phone): the phone match only');
  db.close();
});

/**
 * §1.8: the newbie fill bot's floor (docs/SPEC-newbie-bot.md) reads the latest matches of the join's own kind of device. An account
 * with slow phone matches and fast desktop ones: resolveCookie carries both lists, the join picks one.
 */
test('phone: the newbie floor reads the same kind of device', async () => {
  const log = console.log;
  console.log = () => {};
  const h = await harness();
  try {
    const seed = (uid: number, n: number, phone: boolean | undefined, wpm: number, id: string) => {
      const m = humanVsBot(60 + n, id);
      const at = new Date(Date.parse('2026-11-10T00:00:00Z') + n * 60_000).toISOString();
      const record = { ...m.record, at, players: m.record.players.map((p) => (p.human ? { ...p, wpm, wpmRaw: wpm, keystrokes: 200 } : p)) };
      // no userIds in the write (no XP, no rating: the account stays a newbie), then the row is the account's
      new SqliteSink(h.db, { quiet: true }).write({ record, events: m.events, ...(phone === undefined ? {} : { phones: { [record.players[0]!.pid]: phone } }) });
      h.db.prepare('UPDATE match_players SET user_id = ? WHERE match_id = ? AND human = 1').run(uid, id);
    };
    const idOf = async (j: Awaited<ReturnType<typeof guest>>) => (await me(h, j)).user.id as number;
    // both: 3 phone matches at 20–24 WPM, 3 desktop at 60–64 and an old one without the flag (NULL counts as desktop)
    const both = await guest(h);
    const b = await idOf(both);
    [20, 22, 24].forEach((w, i) => seed(b, i, true, w, `both-p${i}`));
    [60, 62, 64].forEach((w, i) => seed(b, 10 + i, false, w, `both-d${i}`));
    seed(b, 20, undefined, 58, 'both-old');
    const idB = h.auth.resolveCookie(both.header())!;
    assert.deepEqual(idB.recentWpm, { phone: [24, 22, 20], desktop: [58, 64, 62, 60] }, 'both lists, newest first');
    const fPhone = newbieFloorWpm(idB.recentWpm.phone, arenaEase(1));
    const fDesk = newbieFloorWpm(idB.recentWpm.desktop, arenaEase(1));
    assert(fPhone !== null && fDesk !== null && fPhone < fDesk, `phone floor ${fPhone} < desktop floor ${fDesk}`);
    assert.deepEqual(new ProgressionQueries(h.db).recentWpm(b, NEWBIE_RECENT, true), [24, 22, 20]);
    // phone only: no floor from a desktop join; desktop only: none from a phone join
    const ph = await guest(h);
    const p = await idOf(ph);
    [30, 32].forEach((w, i) => seed(p, 30 + i, true, w, `ph-${i}`));
    const idP = h.auth.resolveCookie(ph.header())!;
    assert.deepEqual(idP.recentWpm, { phone: [32, 30], desktop: [] }, 'phone-only account');
    assert.equal(newbieFloorWpm(idP.recentWpm.desktop, arenaEase(1)), null, 'phone-only account joining on a desktop: no floor');
    assert.notEqual(newbieFloorWpm(idP.recentWpm.phone, arenaEase(1)), null, '…and a floor on the phone');
    const dk = await guest(h);
    const d = await idOf(dk);
    seed(d, 40, false, 70, 'dk-0');
    const idD = h.auth.resolveCookie(dk.header())!;
    assert.deepEqual(idD.recentWpm, { phone: [], desktop: [70] }, 'desktop-only account');
    assert.equal(newbieFloorWpm(idD.recentWpm.phone, arenaEase(1)), null, 'desktop-only account joining on a phone: no floor');
  } finally {
    await h.close();
    console.log = log;
  }
});

test('phone: the join hands the matchmaker the list of its own device', async () => {
  const ident: WsIdentity = {
    userId: 7,
    kind: 'guest',
    handle: null,
    xp: 0,
    rating: 1000,
    ratingDev: 350,
    recentWpm: { phone: [21, 23], desktop: [61, 63] },
    newcomer: false,
    weapons: ['wand'],
    cosmetics: { ...NO_COSMETICS, weaponSkins: {} },
  };
  const mm = new Matchmaker(words, { realtime: false });
  const seen: (number[] | undefined)[] = [];
  const join = mm.join.bind(mm);
  mm.join = (client: QueueClient, ...rest) => {
    seen.push(client.meta?.recentWpm);
    return join(client, ...rest);
  };
  const server = createServer((_q, res) => res.writeHead(404).end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const wss = attachWebSocket(server, mm, { resolveCookie: () => ident, wsOriginOk: () => true });
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`, { headers: { cookie: 'tw_session=x' } });
  try {
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    for (const phone of [true, false, undefined, 'yes']) {
      const n = seen.length;
      ws.send(JSON.stringify({ t: 'join', nick: 'n', mode: 'duel', weapon: 'wand', ...(phone === undefined ? {} : { phone }) }));
      for (let i = 0; i < 100 && seen.length === n; i++) await sleep(10);
      ws.send(JSON.stringify({ t: 'cancel' }));
    }
    assert.deepEqual(seen, [[21, 23], [61, 63], [61, 63], [61, 63]], 'phone → the phone list; false / absent / not a boolean → the desktop list');
  } finally {
    ws.close();
    await new Promise<void>((r) => wss.close(() => r()));
    mm.closeAll();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
