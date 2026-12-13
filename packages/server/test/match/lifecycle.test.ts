/** A disconnected seat stays; every match plays to its end (docs/SPEC-match-lifecycle.md). Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODES, MATCH_INTRO_MS, RESULTS_MS, TICK_MS, VINE_WAKE_MS, xpForMatch, NO_COSMETICS, type S2C, type WeaponId } from '@typewizard/shared';
import { openDb } from '../../src/db/open.js';
import { SqliteSink } from '../../src/db/store.js';
import { DRAIN_MAX_MS, Matchmaker, drainStep, singleWordLists } from '../../src/Matchmaker.js';
import { RoomDirectory } from '../../src/Rooms.js';
import type { MatchSink } from '../../src/db/sink.js';
import { Room } from '../../src/Room.js';
import { words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';
import { checkEventTimes, checkInvariants } from '../support/invariants.js';

test('disconnect keeps the seat', () => {
  /** A client holding a seat key (§4.3): an account id and / or this browser's clientId. */
  const keyed = (clock: { now: number }, userId: number | null, clientId: string | null = null) => {
    const c = new FakeClient(clock);
    c.meta = { clientId, userAgent: null, userId, level: 1 };
    return c;
  };
  const CID = '0123456789abcdef';
  /** A public duel (Matchmaker, fake clock) between two keyed humans, playing. */
  const duel = (ka: [number | null, string | null], kb: [number | null, string | null], wb: WeaponId = 'wand') => {
    const clock = { now: 3_000_000 };
    const mm = new Matchmaker(words, { realtime: false });
    const a = keyed(clock, ...ka);
    const b = keyed(clock, ...kb);
    mm.join(a, 'A', 'duel', 'wand', clock.now);
    mm.join(b, 'B', 'duel', wb, clock.now);
    const room = a.room!;
    assert(room && b.room === room, 'v2.39.2 fixture: A and B matched');
    room.handleReady(a.pid!, clock.now);
    room.handleReady(b.pid!, clock.now);
    const step = (ms: number) => {
      const end = clock.now + ms;
      while (clock.now < end) {
        clock.now += TICK_MS;
        mm.tick(clock.now);
        if (!room.closed) checkInvariants(room, clock.now);
      }
    };
    step(MATCH_INTRO_MS + MODES.duel.countdownMs + TICK_MS);
    assert(room.phase === 'playing', 'v2.39.2 fixture: playing');
    const A = room.getPlayer(a.pid!)!;
    const B = room.getPlayer(b.pid!)!;
    const land = () => {
      while (room.shots.length) step(TICK_MS);
    };
    return { clock, mm, a, b, room, A, B, step, land };
  };

  // 1. A's socket closes mid-match: B sees `offline`, the seat stays (no playerLeft, no leave event), A's buffer is
  //    cleared, B's bolt and B's vines still hurt A.
  {
    const t = duel([1, null], [2, null], 'vine');
    t.room.handleInput(t.a.pid!, 'ab', 0, t.clock.now);
    assert(t.A.input === 'ab', 'fixture: A typing');
    assert(t.room.detach(t.a.pid!), '1: the seat is kept');
    assert(t.b.all('offline').some((m) => m.pid === t.A.id && m.offline), '1: B gets offline true');
    assert(t.room.playerCount === 2 && t.A.offline === true && !t.b.first('playerLeft'), '1: the seat stays, no playerLeft');
    assert(!t.room.events.some((e) => e.type === 'leave'), '1: no leave event');
    assert(t.A.input === '' && t.A.inputStartedAt === 0 && t.b.all('typing').at(-1)?.text === '', '1: A\'s buffer cleared (typing \'\')');
    assert(t.room.snapshot(t.clock.now).players.find((p) => p.id === t.A.id)?.offline === true, '1: snapshot carries offline');
    const hp = t.A.hp;
    t.room.handleSubmit(t.b.pid!, t.room.islands[t.A.islandId]!.name, 0, t.clock.now);
    t.land();
    assert(t.b.all('shotResult').some((m) => m.result === 'hit' && m.victimId === t.A.id) && t.A.hp < hp, '1: B\'s bolt hits the offline A');
    const hp1 = t.A.hp;
    t.room.islands[t.A.islandId]!.vines = [{ by: t.B.id, layers: 2 }];
    t.step(VINE_WAKE_MS + 2000);
    assert(t.A.hp < hp1, `1: B's vines bite the offline A (${hp1} → ${t.A.hp})`);
    t.mm.closeAll();
  }

  // 2. Same key reconnects (userId; userId null: clientId): welcome with the old pid, B sees offline false, A shoots again.
  for (const [ka, kind] of [[[1, null], 'userId'], [[null, CID], 'clientId']] as const) {
    const t = duel([ka[0], ka[1]], [2, null]);
    t.room.detach(t.a.pid!);
    const a2 = keyed(t.clock, ka[0], ka[1]);
    assert(t.mm.resume(a2, t.clock.now), `2 (${kind}): the key takes the seat back`);
    const w = a2.all('welcome')[0];
    assert(w && w.selfId === t.a.pid && w.state.players.some((p) => p.id === t.B.id), `2 (${kind}): welcome with the old pid, B in it`);
    assert(a2.room === t.room && a2.pid === t.a.pid && t.A.offline === false, `2 (${kind}): seated again, online`);
    assert(t.b.all('offline').at(-1)?.pid === t.A.id && t.b.all('offline').at(-1)?.offline === false, `2 (${kind}): B gets offline false`);
    const shots = a2.all('shot').length;
    t.room.handleSubmit(a2.pid!, t.room.islands[t.B.islandId]!.name, 0, t.clock.now);
    assert(a2.all('shot').length === shots + 1, `2 (${kind}): A's submit fires`);
    assert(!t.mm.resume(keyed(t.clock, ka[0], ka[1]), t.clock.now), `2 (${kind}): an online seat is not taken`);
    t.mm.closeAll();
  }

  // 3. Wrong key: another userId; a seat with a userId and a connection without one (same clientId); another clientId.
  {
    const t = duel([1, CID], [2, null]);
    t.room.detach(t.a.pid!);
    for (const [c, what] of [
      [keyed(t.clock, 3, CID), 'another userId'],
      [keyed(t.clock, null, CID), 'no userId, same clientId'],
    ] as const) {
      assert(!t.mm.resume(c, t.clock.now) && !c.room && !c.first('welcome'), `3: ${what} does not take the seat`);
    }
    const u = duel([null, CID], [2, null]);
    u.room.detach(u.a.pid!);
    const other = keyed(u.clock, null, 'fedcba9876543210');
    assert(!u.mm.resume(other, u.clock.now) && !other.room, '3: another clientId does not take the seat');
    // …and it queues as usual.
    u.mm.join(other, 'C', 'duel', 'wand', u.clock.now);
    assert(other.first('queued') && u.A.offline === true, '3: the stranger queues as usual');
    t.mm.closeAll();
    u.mm.closeAll();
  }

  // (v2.39.2 tests 4 and 5 — the match ends when nobody is watching — are replaced by 'match lifecycle' §8.7 / §8.3.)

  // 6. §3.3: a second join from a seated connection — the welcome again, same selfId, nobody left (the ws decision).
  {
    const clock = { now: 5_000_000 };
    const mm = new Matchmaker(words, { realtime: false });
    const a = keyed(clock, 1);
    const b = keyed(clock, 2);
    mm.join(a, 'A', 'duel', 'wand', clock.now);
    mm.join(b, 'B', 'duel', 'wand', clock.now);
    const room = a.room!;
    // ws.ts `case 'join'`: seated in a live public match → rewelcome, no leaveAll.
    assert(room.phase !== 'ended' && room.rewelcome(a.pid!, clock.now), '6: rewelcome');
    const ws = a.all('welcome');
    assert(ws.length === 2 && ws[1]!.selfId === ws[0]!.selfId, '6: a second welcome, same selfId');
    assert(room.humanCount === 2 && !b.first('playerLeft') && mm.queueLength('duel') === 0, '6: still two humans, nobody left or queued');
    mm.closeAll();
  }

  // 7. An ended match keeps nothing: detach refuses (the socket's close removes the seat as before).
  {
    const t = duel([1, null], [2, null]);
    t.step(MODES.duel.durationMs);
    assert(t.room.phase === 'ended', '7: fixture: ended on time');
    assert(!t.room.detach(t.a.pid!) && t.A.offline === undefined, '7: no seat kept after the end');
    t.room.removePlayer(t.a.pid!, t.clock.now);
    assert(t.room.playerCount === 1, '7: removed as before');
    t.mm.closeAll();
  }

  console.log('v2.39.2 ok — a disconnected public seat stays (offline, still hit and bitten), its key (userId, else clientId) takes it back, a re-sent join re-welcomes');
});

test('match lifecycle', () => {
  // Matches go through Matchmaker / Room on a fake clock into a counting :memory: sink (only users rows are made by hand).
  const db = openDb(':memory:');
  const inner = new SqliteSink(db, { quiet: true });
  let writes = 0;
  let lastAward: ReturnType<MatchSink['write']> = null;
  const sink: MatchSink = {
    write: (m) => {
      checkEventTimes(m.events);
      writes++;
      return (lastAward = inner.write(m));
    },
  };
  const user = () => Number((db.prepare("INSERT INTO users (kind, created_at, last_seen_at) VALUES ('guest', 'a', 'a') RETURNING id").get() as { id: number }).id);
  const clock = { now: 7_000_000 };
  const keyed = (userId: number | null, clientId: string | null = null) => {
    const c = new FakeClient(clock);
    c.meta = { clientId, userAgent: null, userId, level: 1 };
    return c;
  };
  /** ws.ts leaveMatch (the `leave` message: the leave button / back): a surrender while the match is live (SPEC-room-seat). */
  const leave = (c: FakeClient) => {
    if (!c.room!.surrender(c.pid!, clock.now)) c.room!.removePlayer(c.pid!, clock.now);
    c.room = null;
    c.pid = null;
  };
  /** ws.ts dropMatch (a socket closed, a tab taken over): the live seat stays offline. */
  const drop = (c: FakeClient) => {
    if (!c.room!.detach(c.pid!)) c.room!.removePlayer(c.pid!, clock.now);
    c.room = null;
    c.pid = null;
  };
  /** ws.ts `join`: my live seat first (Matchmaker.resume), else the queue. */
  const start = (mm: Matchmaker, c: FakeClient) => {
    if (!mm.resume(c, clock.now)) mm.join(c, 'P', 'duel', 'wand', clock.now);
  };
  const run = (mm: Matchmaker, done: () => boolean, maxMs = 400_000) => {
    for (const end = clock.now + maxMs; !done(); ) {
      assert(clock.now < end, 'lifecycle: ran out of time');
      clock.now += TICK_MS;
      mm.tick(clock.now);
    }
  };
  const ends = (room: Room) => {
    const got: Extract<S2C, { t: 'end' }>[] = [];
    room.onEvent = (m) => {
      if (m.t === 'end') got.push(m);
    };
    return got;
  };
  /** One human queued alone: the bot fills in, ready sent (`ready` false: never sent). */
  const botMatch = (c: FakeClient, ready = true) => {
    const mm = new Matchmaker(words, { realtime: false, sink });
    mm.join(c, 'Solo', 'duel', 'wand', clock.now);
    run(mm, () => !!c.room);
    if (ready) c.room!.handleReady(c.pid!, clock.now);
    return { mm, room: c.room!, pid: c.pid! };
  };
  const humanMatch = (a: FakeClient, b: FakeClient) => {
    const mm = new Matchmaker(words, { realtime: false, sink });
    mm.join(a, 'A', 'duel', 'wand', clock.now);
    mm.join(b, 'B', 'duel', 'wand', clock.now);
    assert(!!a.room && a.room === b.room, 'lifecycle fixture: A and B matched');
    return { mm, room: a.room!, pa: a.pid!, pb: b.pid! };
  };
  const playing = (mm: Matchmaker, room: Room) => run(mm, () => room.phase === 'playing');
  const record = (room: Room) => room.record!.players;

  /** SPEC-room-seat §1: a surrender / still offline at the end = leftEarly — a loss, no XP, no coins. */
  const forfeited = (room: Room, end: Extract<S2C, { t: 'end' }> | undefined, pid: string, what: string) => {
    const me = record(room).find((p) => p.pid === pid)!;
    assert(me.leftEarly && me.result === 'loss', `${what}: leftEarly, a loss (${me.result})`);
    const aw = end?.award?.[pid];
    assert(!aw || (aw.xpGain === 0 && aw.coins.total === 0), `${what}: no XP, no coins`);
  };

  // 1. Bot match, surrender mid-match: over at once, one record, the human leftEarly with nothing.
  {
    const a = keyed(user());
    const { mm, room, pid } = botMatch(a);
    playing(mm, room);
    const w0 = writes;
    const got = ends(room);
    leave(a);
    assert(room.phase === 'ended' && writes === w0 + 1 && got.length === 1, '1: surrender ends the match at once, one record');
    assert(room.record!.endReason === 'disconnect', `1: end reason disconnect (${room.record!.endReason})`);
    forfeited(room, got[0], pid, '1');
    run(mm, () => room.closed, RESULTS_MS + 1000);
    assert(mm.roomCount === 0, '1: closed after the results');
  }

  // 2. Bot match, the socket closes mid-match and never comes back: the bot keeps shooting the offline seat, the match
  //    plays to its end, one record — still offline at the end = surrendered then.
  {
    const a = keyed(user());
    const { mm, room, pid } = botMatch(a);
    playing(mm, room);
    const w0 = writes;
    const got = ends(room);
    let botShots = 0;
    const seen = room.onEvent!;
    room.onEvent = (m, to) => {
      if (m.t === 'shot' && m.shot.pid !== pid) botShots++;
      seen(m, to);
    };
    drop(a);
    assert(!room.closed && room.getPlayer(pid)?.offline === true && room.playerCount === 2, '2: room open, seat offline');
    run(mm, () => room.phase === 'ended');
    assert(writes === w0 + 1 && got.length === 1 && botShots > 0, `2: one record, the bot kept attacking (${botShots} shots)`);
    forfeited(room, got[0], pid, '2');
    mm.closeAll();
  }

  // 3. Dropped, back before the end: a normal result and award.
  {
    const u = user();
    const a = keyed(u);
    const { mm, room, pid } = botMatch(a);
    playing(mm, room);
    const got = ends(room);
    drop(a);
    for (const end = clock.now + 2000; clock.now < end; ) mm.tick((clock.now += TICK_MS));
    const a2 = keyed(u);
    assert(mm.resume(a2, clock.now) && a2.pid === pid, '3: the key takes the seat back');
    run(mm, () => room.phase === 'ended');
    const me = record(room).find((p) => p.pid === pid)!;
    const end = got[0]!;
    assert(!me.leftEarly && me.result === (end.ranking[0]!.pid === pid ? 'win' : 'loss'), `3: not leftEarly, result as the ranking (${me.result})`);
    const aw = end.award?.[pid];
    assert(!!aw && aw.xpGain === xpForMatch(me, { enemyHpMax: record(room).find((p) => p.pid !== pid)!.hpMax }).total && aw.coinsAfter - aw.coinsBefore === aw.coins.total, `3: award as a normal ${me.result}`);
    mm.closeAll();
  }

  // 4. Human vs human, A surrenders in the countdown: at GO the match ends, B wins, A leftEarly.
  {
    const a = keyed(user());
    const b = keyed(user());
    const { mm, room, pa, pb } = humanMatch(a, b);
    room.handleReady(pb, clock.now);
    const w0 = writes;
    const got = ends(room);
    leave(a);
    assert(room.phase === 'countdown' && room.playerCount === 2 && room.getPlayer(pa)!.offline === true, '4: A offline until GO');
    run(mm, () => room.phase === 'ended', 30_000);
    assert(writes === w0 + 1 && record(room).find((p) => p.pid === pb)!.result === 'win', '4: ended at GO, B wins');
    forfeited(room, got[0], pa, '4');
    mm.closeAll();
  }

  // 5. After a surrender START queues anew; after a drop START takes the same seat back (same selfId, nothing queued).
  {
    const u = user();
    const a = keyed(u);
    const { mm, room, pid } = botMatch(a);
    playing(mm, room);
    drop(a);
    const a2 = keyed(u);
    start(mm, a2);
    assert(a2.all('welcome')[0]?.selfId === pid && a2.room === room && mm.queueLength('duel') === 0, '5: START after a drop takes the same seat back');
    assert(room.getPlayer(pid)!.offline === false, '5: back online');
    const v = keyed(user());
    const h = humanMatch(v, keyed(user()));
    h.room.handleReady(h.pa, clock.now);
    leave(v);
    const v2 = keyed(v.meta!.userId!);
    start(h.mm, v2);
    assert(!v2.first('welcome') && v2.first('queued'), '5: START after a surrender queues, the seat is not taken back');
    mm.closeAll();
    h.mm.closeAll();
  }

  // 6. v2.34.8 takeover (the ws.ts part is in test/auth.ts): tab A seated, tab B of the account presses START — A's seat
  //    goes offline (dropMatch) and B takes it (same selfId); the room's humans stay as they were.
  {
    const u = user();
    const a = keyed(u);
    const b = keyed(user());
    const { mm, room, pa } = humanMatch(a, b);
    const tab = keyed(u);
    drop(a); // ws.ts: dropMatch(c) + joined_elsewhere to the old tab
    start(mm, tab);
    assert(tab.all('welcome')[0]?.selfId === pa && room.humanCount === 2 && room.playerCount === 2, '6: the new tab has the same seat');
    mm.closeAll();
  }

  // 7. Both humans offline: the room runs to time, one record, both lose.
  {
    const a = keyed(user());
    const b = keyed(user());
    const { mm, room, pa, pb } = humanMatch(a, b);
    playing(mm, room);
    const w0 = writes;
    const got = ends(room);
    drop(a);
    drop(b);
    assert(!room.closed && room.phase === 'playing', '7: nobody watching, still playing');
    run(mm, () => room.phase === 'ended');
    assert(writes === w0 + 1 && room.record!.endReason === 'time', `7: one record, ended on time (${room.record!.endReason})`);
    forfeited(room, got[0], pa, '7 (A)');
    forfeited(room, got[0], pb, '7 (B)');
    mm.closeAll();
  }

  // 8. A seat without a key (no userId, no clientId): kept to the end, one record; no new connection can take it.
  {
    const a = keyed(null, null);
    const { mm, room, pid } = botMatch(a);
    playing(mm, room);
    const w0 = writes;
    drop(a);
    assert(room.getPlayer(pid)?.offline === true, '8: kept, offline');
    assert(!mm.resume(keyed(null, null), clock.now), '8: nobody takes a keyless seat');
    run(mm, () => room.phase === 'ended');
    assert(writes === w0 + 1, '8: one record');
    mm.closeAll();
  }

  // 9. Drain: queued tickets and new joins get `draining`, resume still works, the live match plays out and is recorded,
  //    then the drain may exit; past DRAIN_MAX_MS the live ones are aborted — match_aborted, no record, closed.
  {
    const u = user();
    const a = keyed(u);
    const { mm, room, pid } = botMatch(a);
    const q = keyed(user());
    mm.join(q, 'Q', 'duel', 'wand', clock.now);
    const t0 = clock.now;
    mm.drain();
    assert(q.all('error').some((e) => e.code === 'draining') && mm.queueLength('duel') === 0, '9: a queued ticket gets draining');
    const late = keyed(user());
    mm.join(late, 'L', 'duel', 'wand', clock.now);
    assert(late.all('error').some((e) => e.code === 'draining') && !late.first('queued'), '9: a new join gets draining');
    drop(a);
    const back = keyed(u);
    assert(mm.resume(back, clock.now) && back.pid === pid, '9: resume still works');
    const w0 = writes;
    assert(drainStep(mm.liveMatches(), t0, clock.now).left === 1, '9: one live match');
    run(mm, () => room.phase === 'ended');
    assert(writes === w0 + 1 && drainStep(mm.liveMatches(), t0, clock.now).left === 0, '9: played out and recorded — the drain may exit');

    const a2 = keyed(user());
    const b2 = keyed(user());
    const h = humanMatch(a2, b2);
    playing(h.mm, h.room);
    h.mm.drain();
    const w1 = writes;
    assert(drainStep(h.mm.liveMatches(), clock.now, clock.now + DRAIN_MAX_MS - 1).left === 1, '9: before the limit nothing is aborted');
    const r = drainStep(h.mm.liveMatches(), clock.now, clock.now + DRAIN_MAX_MS);
    assert(r.left === 0 && r.aborted === 1, '9: at the limit the live match is aborted');
    assert([a2, b2].every((c) => c.all('error').some((e) => e.code === 'match_aborted')), '9: every human gets match_aborted');
    assert(writes === w1 && h.room.record === null && h.room.closed && h.mm.roomCount === 0, '9: no record, room closed');
    mm.closeAll();

    // Private rooms: createRoom / joinRoom / startRoom refused while draining.
    const dir = new RoomDirectory(singleWordLists(words), { realtime: false });
    const host = keyed(user());
    const init = { nick: 'H', weapon: 'wand' as WeaponId, level: 1, cosmetics: NO_COSMETICS };
    const pr = dir.create(host, init, {}, clock.now)!;
    dir.bot(host, { add: true }, clock.now);
    dir.drain();
    const guest = keyed(user());
    assert(!dir.create(guest, init, {}, clock.now) && !dir.join(guest, pr.code, init, clock.now), '9: create / join refused');
    dir.start(host, clock.now);
    assert(guest.all('error').filter((e) => e.code === 'draining').length === 2 && host.all('error').some((e) => e.code === 'draining') && !pr.game, '9: draining sent, no match started');
    dir.closeAll();
  }

  // 10. Private room vs a bot, the last human leaves the room mid-match: a surrender — one private record (no award), the
  //     match closes, the room waits.
  {
    const dir = new RoomDirectory(singleWordLists(words), { realtime: false, sink });
    const host = keyed(user());
    const pr = dir.create(host, { nick: 'H', weapon: 'wand', level: 1, cosmetics: NO_COSMETICS }, {}, clock.now)!;
    dir.bot(host, { add: true }, clock.now);
    dir.start(host, clock.now);
    const game = pr.game!;
    game.handleReady(host.pid!, clock.now);
    while (game.phase !== 'playing') dir.tick((clock.now += TICK_MS));
    const w0 = writes;
    dir.leave(host, clock.now);
    const row = db.prepare('SELECT private FROM matches WHERE id = ?').get(game.record!.id) as { private: number } | undefined;
    assert(writes === w0 + 1 && row?.private === 1 && lastAward === null, '10: one private record, no award');
    while (!game.closed) dir.tick((clock.now += TICK_MS));
    assert(pr.game === null && pr.status === 'waiting' && pr.members.size === 0, '10: the match closed, the room waits (empty)');
    dir.closeAll();
  }

  // 11. SPEC-room-seat §1.3: private rooms keep a dropped member (and the host) until the match closes.
  {
    const dir = new RoomDirectory(singleWordLists(words), { realtime: false, sink });
    const init = (nick: string) => ({ nick, weapon: 'wand' as WeaponId, level: 1, cosmetics: NO_COSMETICS });
    const uh = user();
    const ug = user();
    const host = keyed(uh);
    const guest = keyed(ug);
    const pr = dir.create(host, init('H'), {}, clock.now)!;
    dir.join(guest, pr.code, init('G'), clock.now);
    /** Starts a match with these connections and plays it to GO. */
    const go = (h: FakeClient, g: FakeClient) => {
      dir.setReady(g, true, clock.now);
      dir.start(h, clock.now);
      const game = pr.game!;
      assert(game, '11: started');
      game.handleReady(h.pid!, clock.now);
      game.handleReady(g.pid!, clock.now);
      while (game.phase !== 'playing') dir.tick((clock.now += TICK_MS));
      return game;
    };
    const playOut = (game: Room) => {
      while (!game.closed) dir.tick((clock.now += TICK_MS));
    };
    const hostId = pr.hostId;

    // a. The guest drops mid-match: still a member, the host unchanged, its seat offline; the key takes both back.
    let game = go(host, guest);
    const gpid = guest.pid!;
    dir.drop(guest, clock.now);
    guest.room = guest.pid = null;
    assert(pr.members.size === 2 && pr.hostId === hostId && game.getPlayer(gpid)!.offline === true, '11a: dropped guest still a member, seat offline');
    assert(!host.all('playerLeft').length, '11a: the host saw nobody leave');
    const guest2 = keyed(ug);
    assert(dir.resume(guest2, clock.now) && guest2.pid === gpid && guest2.all('welcome')[0]?.selfId === gpid, '11a: the key takes the seat back (same selfId)');
    assert(dir.roomOf(guest2) === pr && game.getPlayer(gpid)!.offline === false, '11a: back in the room and online');
    playOut(game);
    assert(pr.status === 'waiting' && pr.members.size === 2, '11a: after the match both are still in the room');

    // b. The host drops and is still offline at the close: out of the room, the guest becomes host; the host's record
    //    is leftEarly.
    game = go(host, guest2);
    const hpid = host.pid!;
    dir.drop(host, clock.now);
    host.room = host.pid = null;
    playOut(game);
    assert(pr.members.size === 1 && pr.hostId !== hostId && dir.roomOf(guest2) === pr, '11b: the dropped host left at the close, the guest is host');
    assert(game.record!.players.find((p) => p.pid === hpid)!.leftEarly, '11b: offline at the end = leftEarly');

    // c. The guest (now host) gets a new opponent; the opponent surrenders mid-match: the host wins at once, the
    //    opponent stays a member, and its key cannot take the seat back.
    const uo = user();
    const opp = keyed(uo);
    dir.join(opp, pr.code, init('O'), clock.now);
    game = go(guest2, opp);
    const opid = opp.pid!;
    leave(opp);
    assert(game.phase === 'ended' && game.record!.players.find((p) => p.pid === guest2.pid)!.result === 'win', '11c: surrender → the other side wins at once');
    assert(pr.members.size === 2 && dir.roomOf(opp) === pr, '11c: the surrenderer is still in the room');
    assert(!dir.resume(keyed(uo), clock.now) && game.getPlayer(opid) === undefined, '11c: a surrendered seat is not taken back');
    playOut(game);

    // d. leaveRoom mid-match = out of the room and a surrender.
    game = go(guest2, opp);
    dir.leave(opp, clock.now);
    assert(pr.members.size === 1 && game.phase === 'ended', '11d: leaveRoom → out of the room, the match settled');
    playOut(game);
    dir.closeAll();
  }

  // SPEC-ws-hardening §5.1 / §10.4: a room whose tick throws is aborted (match_aborted, no record); another room of the
  // same Matchmaker plays on and is recorded.
  {
    const a = keyed(user());
    const b = keyed(user());
    const c = keyed(user());
    const d = keyed(user());
    const mm = new Matchmaker(words, { realtime: false, sink });
    for (const [x, n] of [[a, 'A'], [b, 'B'], [c, 'C'], [d, 'D']] as const) mm.join(x, n, 'duel', 'wand', clock.now);
    const bad = a.room!;
    const good = c.room!;
    assert(bad === b.room && good === d.room && bad !== good, 'tick error fixture: two rooms');
    run(mm, () => bad.phase === 'playing' && good.phase === 'playing');
    const w0 = writes;
    bad.tick = () => {
      throw new Error('test: tick blew up');
    };
    const quiet = console.error;
    console.error = () => {};
    run(mm, () => good.phase === 'ended');
    console.error = quiet;
    assert(bad.closed && bad.record === null && [a, b].every((x) => x.all('error').some((e) => e.code === 'match_aborted')), 'tick error: that room aborted, match_aborted to its players, no record');
    assert(writes === w0 + 1 && good.record !== null && ![c, d].some((x) => x.all('error').some((e) => e.code === 'match_aborted')), 'tick error: the other room played out and was recorded');
    mm.closeAll();
  }
  console.log('match lifecycle ok — leaving surrenders, a drop keeps the seat (offline at the end = surrendered), private rooms keep dropped members, drain then abort');
});
