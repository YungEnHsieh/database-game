/** Matchmaking: queue → simultaneous welcome, bot fill, cancel; ranked word tiers. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MATCH_LEVEL_RELAX_MS, MODES, WORD_TIER_LENGTHS, TICK_MS, type WeaponId, type MatchRecord } from '@typewizard/shared';
import { Matchmaker } from '../../src/Matchmaker.js';
import { BOT_WPM_MIN, NEWBIE_RD, newbieFloorWpm } from '../../src/rating.js';
import { arenaEase } from '@typewizard/shared';
import { Room } from '../../src/Room.js';
import { loadWordLists } from '../../src/words.js';
import { NO_SINK, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';

test('matchmaking', () => {
  const clock = { now: 1_000_000 };
  const mm = new Matchmaker(words, { realtime: false });

  // Two humans: both queued, both welcomed in the same instant, room starts in countdown.
  const a = new FakeClient(clock);
  const b = new FakeClient(clock);
  mm.join(a, 'Alice', 'duel', 'fire', clock.now);
  assert(a.first('queued') && !a.first('welcome'), 'first duel player should only be queued');
  assert(mm.roomCount === 0, 'room created before the queue was full');
  clock.now += 1200;
  mm.join(b, 'Bob', 'duel', 'frost', clock.now);
  const wa = a.first('welcome');
  const wb = b.first('welcome');
  assert(b.first('queued'), 'second player never got queued');
  assert(wa && wb && wa.at === wb.at, 'duel players were not welcomed together');
  assert(wa.msg.t === 'welcome' && wa.msg.state.phase === 'countdown', 'room did not start in countdown');
  assert(a.room && a.room === b.room, 'players not seated in the same room');
  assert(a.room.getPlayer(a.pid!)?.weapon === 'fire' && b.room!.getPlayer(b.pid!)?.weapon === 'frost', 'weapons lost');
  assert(mm.queueLength('duel') === 0, 'queue not drained');

  // Cancel leaves the queue.
  const c = new FakeClient(clock);
  mm.join(c, 'Carol', 'duel', 'wand', clock.now);
  assert(mm.cancel(c, clock.now) && mm.queueLength('duel') === 0, 'cancel did not leave the queue');

  // docs/SPEC-queue-weapon.md: a queued ticket changes its weapon and keeps its wait (the bot fill counts from the join).
  {
    const w = new FakeClient(clock);
    const at = clock.now;
    mm.join(w, 'Wren', 'duel', 'wand', clock.now);
    clock.now += 2000;
    assert(mm.setWeapon(w, 'frost'), 'setWeapon should find the queued ticket');
    while (!w.first('welcome') && clock.now < at + 20_000) {
      clock.now += TICK_MS;
      mm.tick(clock.now);
    }
    const ww = w.first('welcome');
    assert(ww && ww.at < at + MODES.duel.botFillAfterMs + 2 * TICK_MS, 'changing the weapon must not restart the wait');
    assert(w.room!.getPlayer(w.pid!)?.weapon === 'frost', 'the match must use the weapon set while queued');
    assert(!mm.setWeapon(new FakeClient(clock), 'fire'), 'setWeapon on a client that is not queued does nothing');
  }

  // Alone: bots fill after botFillAfterMs.
  const d = new FakeClient(clock);
  const joinedAt = clock.now;
  mm.join(d, 'Dave', 'duel', 'nonsense' as WeaponId, clock.now);
  const q = d.all('queued')[0];
  assert(q && q.queuedAt === joinedAt && q.count === 1 && q.needed === 2, 'bad queued message');
  while (!d.first('welcome') && clock.now < joinedAt + 20_000) {
    clock.now += TICK_MS;
    mm.tick(clock.now);
  }
  const wd = d.first('welcome');
  assert(wd && wd.at >= joinedAt + MODES.duel.botFillAfterMs, 'bot fill did not happen on time');
  assert(d.room!.players().filter((p) => p.isBot).length === 1, 'expected one fill bot');
  // v2.24: a fill bot has a plain name — no "Bot " prefix, never a human's nick (Math.random 0 would pick "Ava" first).
  assert(d.room!.players().every((p) => !p.nick.startsWith('Bot ')), 'fill bot names carry no "Bot " prefix');
  {
    const random = Math.random;
    Math.random = () => 0;
    try {
      const r = new Room('names', 'duel', words, clock.now, NO_SINK);
      r.seat([{ client: new FakeClient(clock), nick: 'Ava', weapon: 'wand' }], 1, clock.now);
      const bot = r.players().find((p) => p.isBot)!;
      assert(bot.nick !== 'Ava' && !bot.nick.startsWith('Bot '), `fill bot must not take the human's nick (got ${bot.nick})`);
      r.close();
    } finally {
      Math.random = random;
    }
  }

  // v2.20: a humansOnly ticket is never bot-filled, however long it waits; a second human still matches it.
  const h = new FakeClient(clock);
  const hAt = clock.now;
  mm.join(h, 'Hana', 'duel', 'wand', clock.now, undefined, true);
  while (clock.now < hAt + MODES.duel.botFillAfterMs + 30_000) {
    clock.now += TICK_MS;
    mm.tick(clock.now);
  }
  assert(!h.room && h.first('queued'), 'a humansOnly ticket must not be bot-filled');
  const h2 = new FakeClient(clock);
  mm.join(h2, 'Hugo', 'duel', 'frost', clock.now, undefined, true);
  assert(h.room && h.room === h2.room && h.room.players().every((p) => !p.isBot), 'two humansOnly tickets should match each other without bots');

  // FFA: a late joiner enters a counting-down room directly.
  const ffa: FakeClient[] = [];
  for (let i = 0; i < MODES.ffa.minPlayers; i++) {
    const f = new FakeClient(clock);
    mm.join(f, `F${i}`, 'ffa', 'wand', clock.now);
    ffa.push(f);
  }
  assert(ffa.every((f) => f.room && f.room === ffa[0]!.room), 'ffa group not seated together');
  const late = new FakeClient(clock);
  mm.join(late, 'Late', 'ffa', 'wand', clock.now);
  assert(late.room === ffa[0]!.room && !late.first('queued'), 'ffa late join should skip the queue');

  // Duel rooms do not take late joiners.
  const e = new FakeClient(clock);
  mm.join(e, 'Eve', 'duel', 'wand', clock.now);
  assert(!e.room && e.first('queued'), 'duel late joiner should queue');

  mm.closeAll();
  console.log('matchmaking ok');
});

test('ranked word tiers', () => {
  const lists = loadWordLists();
  /** A fixed rng sequence (repeats its last value). */
  const seq = (...xs: number[]) => {
    let i = 0;
    return () => xs[Math.min(i++, xs.length - 1)]!;
  };
  const stored: MatchRecord[] = [];
  const sink = { write: (m: { record: MatchRecord }) => (stored.push(m.record), null) };
  const inWindow = (id: string, names: readonly string[]) => {
    const t = Number(/^tier:(\d)-\1$/.exec(id)?.[1]);
    const [lo, hi] = WORD_TIER_LENGTHS[t - 1]!;
    return names.every((n) => n.length >= lo && n.length <= hi);
  };
  const play = (mm: Matchmaker, clock: { now: number }, room: Room) => {
    for (let i = 0; i < 200_000 && !room.closed; i++) {
      clock.now += TICK_MS;
      mm.tick(clock.now);
    }
    assert(room.closed, 'ranked room never closed');
  };

  // Two humans at 2540 (40 WPM; v2.33.8 scale): rankedTierRange(2540) = 3..5, tier = 3 + floor(rng × 3).
  for (const [r, want] of [[0, 3], [0.5, 4], [0.999, 5]] as const) {
    const clock = { now: 50_000_000 };
    const mm = new Matchmaker(lists, { realtime: false, sink, rng: seq(r) });
    const a = new FakeClient(clock, 3, 2540);
    const b = new FakeClient(clock, 7, 2540);
    mm.join(a, 'A', 'duel', 'wand', clock.now);
    mm.join(b, 'B', 'duel', 'fire', clock.now);
    const w = a.first('welcome');
    const id = `tier:${want}-${want}`;
    assert(w && w.msg.t === 'welcome' && w.msg.state.wordList === id, `2540 + 2540, rng ${r} → ${id} (got ${w && w.msg.t === 'welcome' ? w.msg.state.wordList : '-'})`);
    const st = w.msg.state;
    assert(st.players.every((p) => typeof p.level === 'number') && st.players.find((p) => p.nick === 'A')!.level === 3 && st.players.find((p) => p.nick === 'B')!.level === 7, 'welcome players carry their level');
    // Keys only: island names are random words and some contain "rating" (operating, generating, …).
    const hasKey = (o: unknown, k: string): boolean => !!o && typeof o === 'object' && Object.entries(o).some(([key, v]) => key.toLowerCase().includes(k) || hasKey(v, k));
    assert(!hasKey(st, 'rating'), 'rating is never sent');
    assert(inWindow(id, a.room!.islands.map((i) => i.name)), `island names inside ${id}'s letters`);
    if (r === 0.5) {
      const n = stored.length;
      play(mm, clock, a.room!);
      const rec = stored[n]!;
      assert(stored.length === n + 1 && rec.wordList === id, `the record's wordList is the room's (${rec?.wordList})`);
      assert(inWindow(id, rec.islandNames), `record island names inside ${id}'s letters`);
    }
    mm.closeAll();
  }

  // One 2881 human (48.4 WPM) + a fill bot: rankedTierRange(2881) = 5..6 (docs/SPEC-match-limits.md: never 7); the bot's ± BOT_WPM_JITTER uses the same rng.
  for (const [r, want] of [[0, 5], [0.4, 5], [0.6, 6], [0.999, 6]] as const) {
    const clock = { now: 60_000_000 };
    const mm = new Matchmaker(lists, { realtime: false, rng: seq(r) });
    const h = new FakeClient(clock, 10, 2881);
    mm.join(h, 'H', 'duel', 'frost', clock.now);
    for (let i = 0; i < 400 && !h.room; i++) {
      clock.now += TICK_MS;
      mm.tick(clock.now);
    }
    const w = h.first('welcome');
    assert(w && w.msg.t === 'welcome' && w.msg.state.wordList === `tier:${want}-${want}`, `2881 + bot, rng ${r} → tier:${want}-${want}`);
    const bot = w.msg.state.players.find((p) => p.isBot)!;
    assert(bot && typeof bot.level === 'number', 'a fill bot carries a level');
    assert(inWindow(`tier:${want}-${want}`, h.room!.islands.map((i) => i.name)), 'bot-filled duel: names inside the tier');
    mm.closeAll();
  }

  // docs/SPEC-newbie-bot.md: a new account (RD over NEWBIE_RD) who just typed 60 WPM gets a bot at its recent speed, not its rating's
  {
    const botWpmOf = (meta: { ratingDev?: number; recentWpm?: number[] }) => {
      const clock = { now: 80_000_000 };
      const mm = new Matchmaker(lists, { realtime: false, rng: seq(0.5) });
      const h = new FakeClient(clock, 1, 1000);
      Object.assign(h.meta!, meta);
      mm.join(h, 'H', 'duel', 'wand', clock.now);
      for (let i = 0; i < 400 && !h.room; i++) {
        clock.now += TICK_MS;
        mm.tick(clock.now);
      }
      const entries = (h.room as unknown as { entries: Map<string, { bot?: { wpm: number } }> }).entries;
      const wpm = [...entries.values()].find((e) => e.bot)!.bot!.wpm;
      mm.closeAll();
      return wpm;
    };
    const floor = newbieFloorWpm([58, 60, 61, 59, 62], arenaEase(1))!;
    assert(floor > 40, `a 60 WPM newcomer's floor is well over the 1000 rating's bot (${floor})`);
    assert(botWpmOf({ ratingDev: 300, recentWpm: [58, 60, 61, 59, 62] }) === floor, 'RD 300 + recent 60 WPM: the bot is at the floor');
    assert(botWpmOf({ ratingDev: 300, recentWpm: [] }) === BOT_WPM_MIN, 'no match yet: the rating decides (1000 → the slowest bot)');
    assert(botWpmOf({ ratingDev: NEWBIE_RD, recentWpm: [58, 60, 61, 59, 62] }) === BOT_WPM_MIN, 'RD at NEWBIE_RD: the rating alone');
  }

  // FFA stays on the standard list.
  {
    const clock = { now: 70_000_000 };
    const mm = new Matchmaker(lists, { realtime: false, rng: seq(0.5) });
    const fs: FakeClient[] = [];
    for (let i = 0; i < MODES.ffa.minPlayers; i++) {
      const f = new FakeClient(clock, 1, 1400);
      mm.join(f, `F${i}`, 'ffa', 'wand', clock.now);
      fs.push(f);
    }
    const w = fs[0]!.first('welcome');
    assert(w && w.msg.t === 'welcome' && w.msg.state.wordList === 'std', `FFA → std (got ${w && w.msg.t === 'welcome' ? w.msg.state.wordList : '-'})`);
    mm.closeAll();
  }
  console.log('ranked tiers ok — 1000+1000 → tier 3/4/5 by rng, 1300 + bot → 5/6/7, FFA std, record wordList, names in the tier window');
});

// docs/SPEC-newcomer-path.md §1.5 (replaces SPEC-first-match-path.md §1.4): a newcomer's duel is bot-filled at join —
// it never looks at queued humans, never enters the queue, and nobody queued is grouped with it.
test('newcomer duels: bot-filled at join', () => {
  const clock = { now: 2_000_000 };
  const mm = new Matchmaker(words, { realtime: false });
  let uid = 0;
  const client = (rating: number, newcomer: boolean) => {
    const c = new FakeClient(clock, 1, rating);
    c.meta!.userId = ++uid;
    c.meta!.newcomer = newcomer;
    return c;
  };
  const humans = (c: FakeClient) => c.room!.players().filter((p) => !p.isBot).length;
  const bots = (c: FakeClient) => c.room!.players().filter((p) => p.isBot).length;

  // Alone: the join itself opens the room (one human + one fill bot), no tick, never a `queued`.
  const a = client(1000, true);
  mm.join(a, 'Ann', 'duel', 'wand', clock.now);
  const wa = a.first('welcome');
  assert.ok(wa && wa.at === clock.now, 'a newcomer ticket is matched at join');
  assert.ok(humans(a) === 1 && bots(a) === 1, 'one human + one fill bot');
  assert.ok(!a.first('queued'), 'a newcomer ticket is never queued');
  assert.equal(mm.queueLength('duel'), 0, 'nothing left queued');

  // A human within MATCH_RATING_GAP already queued (even past the relax time): still the bot, the human keeps waiting.
  const b = client(1000, false);
  mm.join(b, 'Ben', 'duel', 'wand', clock.now);
  assert.ok(!b.room && b.first('queued'), 'a regular ticket queues');
  clock.now += MATCH_LEVEL_RELAX_MS + 1000;
  mm.tick(clock.now);
  assert.ok(!b.room, 'still queued before botFillAfterMs');
  const bQueued = b.all('queued').length;
  const c = client(1000, true);
  mm.join(c, 'Cat', 'duel', 'wand', clock.now);
  assert.ok(c.room && c.room !== b.room && humans(c) === 1 && bots(c) === 1, 'the queued human is not taken: the newcomer gets a fill bot');
  assert.ok(!b.room && mm.queueLength('duel') === 1, 'the queued human stays queued');
  assert.equal(b.all('queued').length, bQueued, 'the queued human never saw the newcomer (no new `queued` count)');

  // The other way round: a regular ticket joining later never meets a newcomer (there is none in the queue to meet).
  const d = client(1000, true);
  mm.join(d, 'Dot', 'duel', 'wand', clock.now);
  const e = client(1000, false);
  mm.join(e, 'Eli', 'duel', 'wand', clock.now);
  assert.ok(d.room && d.room !== e.room && humans(d) === 1, 'a newcomer is never in a room with a queued human');
  assert.ok(e.room && e.room === b.room && humans(e) === 2, 'the two regular humans meet each other');
  assert.equal(mm.queueLength('duel'), 0, 'queue drained');

  // newcomer + humansOnly: queues and is never bot-filled; a human may join it.
  const h = client(1000, true);
  const hAt = clock.now;
  mm.join(h, 'Hal', 'duel', 'wand', clock.now, undefined, true);
  assert.ok(!h.room && h.first('queued'), 'a humansOnly newcomer ticket queues');
  while (clock.now < hAt + MODES.duel.botFillAfterMs + 5000) {
    clock.now += TICK_MS;
    mm.tick(clock.now);
  }
  assert.ok(!h.room, 'a humansOnly newcomer ticket is never bot-filled');
  const k = client(1000, false);
  mm.join(k, 'Kim', 'duel', 'wand', clock.now);
  assert.ok(h.room && h.room === k.room && humans(h) === 2 && bots(h) === 0, 'a humansOnly newcomer ticket meets a human');

  // Not a newcomer (the account's NEWCOMER_MATCHES-th rated duel onward): the usual botFillAfterMs wait.
  const f = client(1000, false);
  const fAt = clock.now;
  mm.join(f, 'Fin', 'duel', 'wand', clock.now);
  assert.ok(!f.room, 'a regular ticket is not matched at join');
  while (!f.room && clock.now < fAt + 20_000) {
    clock.now += TICK_MS;
    mm.tick(clock.now);
  }
  const wf = f.first('welcome');
  assert.ok(wf && wf.at >= fAt + MODES.duel.botFillAfterMs, 'a regular ticket waits botFillAfterMs');

  // FFA ignores it (only duels).
  const g = client(1000, true);
  mm.join(g, 'Gus', 'ffa', 'wand', clock.now);
  assert.ok(!g.room && mm.queueLength('ffa') === 1, 'newcomer does not apply to FFA');

  // Draining refuses a newcomer like anyone else.
  mm.drain();
  const z = client(1000, true);
  mm.join(z, 'Zed', 'duel', 'wand', clock.now);
  assert.ok(!z.room && z.all('error').some((m) => m.code === 'draining'), 'draining: a newcomer gets `draining` too');

  mm.closeAll();
});
