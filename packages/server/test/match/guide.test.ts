/**
 * docs/SPEC-game-guide.md §3 (docs/SPEC-first-match-teaches.md §3): the game guide — the matchmaker opens game-guide match n
 * (word list `guide<n>`) for an account with n − 1 finished matches, the guide bot of matches 1–2 and its rules (§1.4), the names
 * (§1.7), Tier 0 in a private room. Never touches a database. Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MATCH_INTRO_MS,
  MODES,
  NO_COSMETICS,
  RAGE_MAX,
  GUIDE_DODGE_CHANCE,
  GUIDE_PROFILE,
  TICK_MS,
  guideBotNumbers,
  guideWordList,
  WEAPONS,
  liveGraceNames,
  scaledDamage,
  GUIDE3_ATTACK_SCALE,
  LIVE_PROFILE,
  attackFor,
  botWeapons,
  shotArriveMs,
  type GuideMatch,
  type Island,
  type MatchRecord,
  type S2C,
  type WeaponId,
} from '@typewizard/shared';
import { Matchmaker } from '../../src/Matchmaker.js';
import type { Room } from '../../src/Room.js';
import { RoomDirectory } from '../../src/Rooms.js';
import { guideWords, loadWordLists } from '../../src/words.js';
import { FakeClient } from '../support/fake-client.js';
import { checkInvariants } from '../support/invariants.js';

const lists = loadWordLists();
/** Each game-guide match's words. */
const WORDS = { 1: new Set(guideWords(lists, 1)), 2: new Set(guideWords(lists, 2)), 3: new Set(guideWords(lists, 3)) } as const;
/** §1.3: each match's name lengths. */
const LENGTHS = { 1: [1, 2], 2: [1, 3], 3: [2, 4] } as const;

interface JoinOpts {
  guide?: 0 | 1 | 2 | 3;
  guideAlways?: 0 | 1 | 2 | 3;
  ranked?: boolean;
  humansOnly?: boolean;
}

/** One account pressing Start (a public casual duel unless `ranked` / `humansOnly`). */
function join(o: JoinOpts = {}) {
  const clock = { now: 3_000_000 };
  const stored: MatchRecord[] = [];
  const sink = { write: (m: { record: MatchRecord }) => (stored.push(m.record), null) };
  const mm = new Matchmaker(lists, { realtime: false, sink: sink as never, guideAlways: o.guideAlways ?? 0 });
  const c = new FakeClient(clock, 1, 1000);
  c.meta!.userId = 7;
  c.meta!.guide = o.guide ?? 1;
  mm.join(c, 'Ann', 'duel', 'wand', clock.now, NO_COSMETICS, o.humansOnly ?? false, o.ranked ?? false);
  return { clock, mm, c, stored };
}

/** Game-guide match `n` (1 or 2: the guide bot), played: the passive player readied, ticked to the start of play. */
function guideMatch(n: 1 | 2 = 1) {
  const j = join({ guide: n });
  const room = j.c.room!;
  assert.equal(room?.guide, n, `guide room ${n}`);
  room.handleReady(j.c.pid!, j.clock.now);
  const me = room.getPlayer(j.c.pid!)!;
  const bot = room.players().find((p) => p.isBot)!;
  const tb = room.getGuideBot(bot.id)!;
  const step = (ms: number, each?: () => void) => {
    const end = j.clock.now + ms;
    while (j.clock.now < end) {
      j.clock.now += TICK_MS;
      j.mm.tick(j.clock.now);
      if (!room.closed) checkInvariants(room, j.clock.now);
      each?.();
    }
  };
  const until = (done: () => boolean, maxMs: number, each?: () => void) => {
    const end = j.clock.now + maxMs;
    while (!done() && j.clock.now < end) step(TICK_MS, each);
    return done();
  };
  assert.ok(until(() => room.phase === 'playing', MATCH_INTRO_MS + MODES.duel.countdownMs + 2000), 'playing');
  const msgs = (from = 0) => j.c.log.filter((l) => l.at >= from).map((l) => ({ at: l.at, m: l.msg }));
  const island = (id: number) => room.islandById(id)!;
  const emptyIsland = (not: (i: Island) => boolean = () => false) => room.islands.find((i) => i.ownerId === null && !not(i))!;
  return { ...j, room, me, bot, tb, step, until, msgs, island, emptyIsland, N: guideBotNumbers(n) };
}

/**
 * docs/SPEC-game-guide.md §1.6: what the cue reads as "aimed at me" from the opponent's buffer — it starts my island's name with
 * 2 letters or more, or is all of it (the cue's own rule, written again here).
 */
const readsAimed = (buffer: string, mine: string): boolean => {
  const b = buffer.toLowerCase();
  return !!b && mine.startsWith(b) && (b.length >= 2 || b === mine);
};

const botShots = (msgs: { at: number; m: S2C }[], botId: string) => msgs.filter((x) => x.m.t === 'shot' && x.m.shot.pid === botId) as { at: number; m: Extract<S2C, { t: 'shot' }> }[];

// ---------------------------------------------------------------- §3.1–3.3 the room

for (const n of [1, 2] as const) {
  test(`game guide ${n}: the matchmaker opens a guide room at join (word list guide${n}, the guide bot, fire staff)`, () => {
    const N = guideBotNumbers(n);
    const { c, clock, mm, stored } = join({ guide: n });
    const w = c.first('welcome');
    assert.ok(w && w.at === clock.now && w.msg.t === 'welcome', 'seated at join, never queued');
    assert.ok(!c.first('queued'), 'never queued');
    const st = (w.msg as Extract<S2C, { t: 'welcome' }>).state;
    assert.equal(st.guide, n, 'RoomState.guide');
    assert.equal(st.wordList, guideWordList(n), `word list guide${n}`);
    const bots = st.players.filter((p) => p.isBot);
    assert.equal(bots.length, 1, 'one fill bot');
    assert.equal(bots[0]!.weapon, 'fire', 'the bot has the fire staff');
    assert.equal(bots[0]!.attack, N.attack, `attack ${N.attack}`);
    assert.equal(c.room!.getGuideBot(bots[0]!.id)?.match, n, 'it is the GuideBot of this match');
    // played out (the player never types): the record
    c.room!.handleReady(c.pid!, clock.now);
    for (let i = 0; i < 20_000 && !stored.length; i++) {
      clock.now += TICK_MS;
      mm.tick(clock.now);
    }
    const rec = stored[0];
    assert.ok(rec, 'the match ended and was stored');
    assert.equal(rec.wordList, guideWordList(n), `record word_list guide${n}`);
    const rb = rec.players.find((p) => !p.human)!;
    assert.equal(rb.botProfile, GUIDE_PROFILE, "record bot_profile 'guide'");
    assert.equal(rb.weapon, 'fire');
    assert.ok(typeof rb.botWpm === 'number' && rb.botWpm > 0, `bot_wpm from the fill rule (${rb.botWpm})`);
    mm.closeAll();
  });
}

test('game guide: only a public casual duel of an account with fewer than 3 finished matches (GUIDE_ALWAYS=n for every one)', () => {
  // the account's match: meta.guide 1 / 2 / 3 → that room
  for (const n of [1, 2, 3] as const) {
    const j = join({ guide: n });
    assert.equal(j.c.room?.guide, n, `meta.guide ${n} → guide room ${n}`);
    j.mm.closeAll();
  }
  // 3 finished (meta.guide 0): a normal duel — queued like anyone, a normal room after the fill
  const done = join({ guide: 0 });
  assert.ok(done.c.first('queued') && !done.c.room, 'a finished account queues');
  done.clock.now += 20_000;
  done.mm.tick(done.clock.now);
  assert.ok(done.c.room && !done.c.room.guide && !done.c.room.players().some((p) => done.c.room!.getGuideBot(p.id)), 'filled: a normal room, a normal bot');
  assert.ok((done.c.first('welcome')!.msg as Extract<S2C, { t: 'welcome' }>).state.guide === undefined, 'no guide in its RoomState');
  done.mm.closeAll();
  // never ranked, never humansOnly (even with GUIDE_ALWAYS)
  for (const o of [{ ranked: true }, { humansOnly: true }, { ranked: true, guideAlways: 2 }, { humansOnly: true, guideAlways: 1 }, { ranked: true, guide: 2 }, { humansOnly: true, guide: 2 }] as JoinOpts[]) {
    const j = join(o);
    j.clock.now += 20_000;
    j.mm.tick(j.clock.now);
    assert.ok(!j.c.room?.guide, `${JSON.stringify(o)}: never a game-guide match`);
    j.mm.closeAll();
  }
  // GUIDE_ALWAYS: any account's public casual duel is that match (the option, and the env var read at construction)
  for (const n of [1, 2, 3] as const) {
    const always = join({ guide: 0, guideAlways: n });
    assert.equal(always.c.room?.guide, n, `guideAlways ${n}: game-guide match ${n} for a finished account`);
    always.mm.closeAll();
    const early = join({ guide: 1, guideAlways: n });
    assert.equal(early.c.room?.guide, n, `guideAlways ${n}: whatever the account's own match`);
    early.mm.closeAll();
  }
  const prev = process.env.GUIDE_ALWAYS;
  try {
    for (const [v, n] of [['1', 1], ['2', 2], ['3', 3], ['4', 0], ['x', 0], ['', 0]] as const) {
      process.env.GUIDE_ALWAYS = v;
      const clock = { now: 1 };
      const mm = new Matchmaker(lists, { realtime: false });
      const c = new FakeClient(clock, 1, 1000);
      mm.join(c, 'Guest', 'duel', 'wand', clock.now);
      assert.equal(c.room?.guide ?? 0, n, `GUIDE_ALWAYS=${v}: no meta at all → ${n ? `game-guide match ${n}` : 'none'}`);
      mm.closeAll();
    }
  } finally {
    if (prev === undefined) delete process.env.GUIDE_ALWAYS;
    else process.env.GUIDE_ALWAYS = prev;
  }
  // a private room never (its host is a brand-new account)
  const clock = { now: 9_000_000 };
  const dir = new RoomDirectory(lists, { realtime: false });
  const host = new FakeClient(clock, 1, 1000);
  host.meta!.guide = 1;
  const r = dir.create(host, { nick: 'Wen', weapon: 'wand', level: 1, cosmetics: NO_COSMETICS }, { settings: { mode: 'duel' } }, clock.now)!;
  dir.bot(host, { add: true }, clock.now);
  dir.start(host, clock.now);
  assert.ok(r.game && !r.game.guide && host.room === r.game, 'a private room: never a game-guide match');
  dir.closeAll();
});

// ---------------------------------------------------------------- §3.4 names

/** Every current and next name from `words` and `lo`–`hi` letters; names, next names and names in grace all different. */
function checkNames(r: Room, now: number, words: ReadonlySet<string>, [lo, hi]: readonly [number, number], label: string): void {
  for (const i of r.islands) {
    for (const w of [i.name, i.nextName]) assert.ok(words.has(w) && w.length >= lo && w.length <= hi, `${label}: ${i.name} / ${i.nextName} from the list, ${lo}–${hi} letters`);
  }
  const live = r.islands.flatMap((i) => [i.name, i.nextName, ...liveGraceNames(i, now)]);
  assert.equal(new Set(live).size, live.length, `${label}: names, next names and names in grace all different (${live.join(' ')})`);
}

for (const n of [1, 2, 3] as const) {
  test(`game guide ${n}: every name ${LENGTHS[n].join('–')} letters, the longest seen; renames at full speed never run out`, () => {
    const { c, clock, mm } = join({ guide: n });
    const room = c.room!;
    const lens = new Set<number>();
    const seen = () => room.islands.forEach((i) => (lens.add(i.name.length), lens.add(i.nextName.length)));
    checkNames(room, clock.now, WORDS[n], LENGTHS[n], 'start');
    seen();
    // two renames every tick for a minute: faster than two players can type a letter and Space
    for (let k = 0; k < 2400; k++) {
      room.renameIsland(room.islands[k % room.islands.length]!, clock.now);
      checkNames(room, clock.now, WORDS[n], LENGTHS[n], `rename ${k}`);
      seen();
      if (k % 2) clock.now += TICK_MS;
    }
    for (let l = LENGTHS[n][0]; l <= LENGTHS[n][1]; l++) assert.ok(lens.has(l), `${l}-letter names come up (${[...lens].sort().join()})`);
    mm.closeAll();
  });
}

test('Tier 0 alone (a private duel): renames at full speed never run out', () => {
  const clock = { now: 3_000_000 };
  const dir = new RoomDirectory(lists, { realtime: false });
  const host = new FakeClient(clock, 1, 1000);
  const r = dir.create(host, { nick: 'Wen', weapon: 'wand', level: 1, cosmetics: NO_COSMETICS }, { settings: { mode: 'duel', words: { kind: 'tier', from: 0, to: 0 } } }, clock.now)!;
  dir.bot(host, { add: true }, clock.now);
  dir.start(host, clock.now);
  const g = r.game!;
  const t0 = new Set(lists.tier0);
  checkNames(g, clock.now, t0, [1, 1], 'tier 0 start');
  for (let k = 0; k < 1200; k++) {
    g.renameIsland(g.islands[k % g.islands.length]!, clock.now);
    checkNames(g, clock.now, t0, [1, 1], `tier 0 rename ${k}`);
    clock.now += TICK_MS;
  }
  dir.closeAll();
});

// ---------------------------------------------------------------- §3.5 the bot

for (const n of [1, 2] as const) {
  const N = guideBotNumbers(n);

  test(`game guide ${n} bot: waits ${N.firstShotMs / 1000} s, a key every ${N.keyMs} ms, holds ${N.holdMs / 1000} s, ${N.flightMs / 1000} s bolts, the gap, moves every ${N.moveEvery.join('–')} bolts, never shields / ults`, () => {
    const { room, me, bot, tb, step, msgs, island, clock } = guideMatch(n);
    const play0 = clock.now;
    room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
    // per tick: the bot's buffer, its mode, and what the player's island is called
    let lastInput = '';
    let lastKeyAt = 0;
    let completeAt = 0;
    let firstKeyAt = 0;
    let prevMode = tb.state;
    let shotsSeen = 0;
    const holds: number[] = [];
    let shotsAtMove = 0;
    const shotsBetweenMoves: number[] = [];
    const bad: string[] = [];
    step(150_000, () => {
      const b = room.getPlayer(bot.id)!;
      const now = clock.now;
      if (b.input !== lastInput) {
        if (b.input.length > lastInput.length) {
          if (!firstKeyAt) firstKeyAt = now;
          if (lastInput && now - lastKeyAt < N.keyMs) bad.push(`key after ${now - lastKeyAt} ms`);
          lastKeyAt = now;
        }
        if (b.input !== b.input.toLowerCase()) bad.push(`capitals ${b.input}`);
        lastInput = b.input;
      }
      // docs/SPEC-game-guide.md §1.6: its buffer reads as aimed at me (the cue's rule) only while it aims at me
      const mine = island(me.islandId).name;
      if (readsAimed(b.input, mine) && me.teleportTo === null && tb.state !== 'type' && tb.state !== 'hold') bad.push(`buffer ${b.input} reads as aimed at my island ${mine} in mode ${tb.state}`);
      if (tb.state === 'hold' && prevMode !== 'hold') completeAt = now;
      if (tb.shots > shotsSeen) {
        shotsSeen = tb.shots;
        holds.push(now - completeAt);
      }
      prevMode = tb.state;
    });
    const all = msgs(play0);
    const shots = botShots(all, bot.id);
    assert.ok(firstKeyAt >= play0 + N.firstShotMs, `no key before ${N.firstShotMs} ms (first at +${firstKeyAt - play0})`);
    assert.ok(shots.length >= 8, `it shoots (${shots.length} bolts)`);
    for (const s of shots) {
      assert.equal(s.m.shot.arriveAt - s.m.shot.launchAt, N.flightMs, `every bolt flies ${N.flightMs} ms`);
      assert.equal(s.m.shot.ult, false, 'never an ultimate');
      assert.equal(s.m.shot.dmg, scaledDamage(WEAPONS.fire.power, N.attack), `damage = scaledDamage(110, ${N.attack})`);
      assert.equal(s.m.shot.dmg, scaledDamage(110, N.attack));
    }
    const hits = all.filter((x) => x.m.t === 'shotResult' && x.m.pid === bot.id && x.m.result === 'hit') as { at: number; m: Extract<S2C, { t: 'shotResult' }> }[];
    assert.ok(hits.length > 0 && hits.every((h) => h.m.dmg === scaledDamage(110, N.attack)), `hits deal scaledDamage(110, ${N.attack}) (${hits.map((h) => h.m.dmg).join()})`);
    // each send at least N.holdMs after the word was complete (the player never moved)
    assert.ok(holds.length === shots.length && holds.every((h) => h >= N.holdMs), `held ≥ ${N.holdMs} ms before each send (${holds.join()})`);
    // gaps: a bolt's landing → the next bolt ≥ gap + typing + hold
    for (let i = 1; i < shots.length; i++) {
      const gap = shots[i]!.at - shots[i - 1]!.m.shot.arriveAt;
      assert.ok(gap >= N.gapMs[0] + N.keyMs + N.holdMs, `bolt ${i}: ${gap} ms after the last landing`);
    }
    // never shields, never ults; moves: teleports only, every 2–3 bolts, to a fitting island, never while a bolt of mine flies at it
    const acts = all.filter((x) => x.m.t === 'action' && x.m.pid === bot.id) as { at: number; m: Extract<S2C, { t: 'action' }> }[];
    assert.ok(acts.every((a) => a.m.kind === 'teleportBegin' || a.m.kind === 'teleport'), `only teleports (${[...new Set(acts.map((a) => a.m.kind))].join()})`);
    const moves = acts.filter((a) => a.m.kind === 'teleportBegin');
    assert.ok(moves.length >= 2 && moves.length === tb.moves, `it moves (${moves.length})`);
    for (const mv of moves) {
      const before = shots.filter((s) => s.at < mv.at);
      shotsBetweenMoves.push(before.length - shotsAtMove);
      shotsAtMove = before.length;
      const last = before.at(-1);
      assert.ok(last && last.m.shot.arriveAt <= mv.at, 'never with its own bolt in the air, never before its first bolt');
    }
    assert.ok(shotsBetweenMoves.every((n) => n >= N.moveEvery[0] && n <= N.moveEvery[1]), `a move every ${N.moveEvery.join('–')} bolts (${shotsBetweenMoves.join()})`);
    assert.deepEqual(bad, [], bad.slice(0, 5).join('; '));
    assert.ok(me.alive, 'the player who never moved is alive');
    console.log(`guide ${n} bot ok — first key +${firstKeyAt - play0} ms, ${shots.length} bolts (${hits.length} hits), ${moves.length} moves every ${shotsBetweenMoves.join('/')} bolts, hp ${me.hp}/${me.hpMax}`);
  });

  test(`game guide ${n} bot: the player leaving sends the held word at once (a shot, never a teleport); a stale word is typed again without the gap`, () => {
    const { room, me, bot, tb, step, until, msgs, island, emptyIsland, clock } = guideMatch(n);
    room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
    assert.ok(until(() => tb.state === 'hold', 30_000), 'the bot holds a word');
    const from = island(me.islandId);
    const at = clock.now;
    const to = emptyIsland((i) => i.name.startsWith(room.getPlayer(bot.id)!.input));
    room.handleSubmit(me.id, to.name, 0, clock.now);
    assert.ok(me.teleportTo !== null, 'I am leaving');
    step(2 * TICK_MS);
    const sent = botShots(msgs(at), bot.id);
    assert.equal(sent.length, 1, 'sent within 2 ticks');
    assert.equal(sent[0]!.m.shot.to, from.id, 'at the island I left');
    assert.ok(room.getPlayer(bot.id)!.teleportTo === null && room.getPlayer(bot.id)!.islandId !== from.id, 'a shot, not a teleport');
    assert.ok(until(() => !room.shots.some((s) => s.pid === bot.id), N.flightMs + 500), 'landed');
    const res = msgs(at).find((x) => x.m.t === 'shotResult' && x.m.pid === bot.id);
    assert.ok(res && res.m.t === 'shotResult' && res.m.result === 'dodged', 'it missed (the island burns)');

    // the next held word goes stale: my island renamed, its grace runs out before the hold → typed again, no gap
    assert.ok(until(() => tb.state === 'hold' && me.teleportTo === null, 30_000), 'holding again');
    const mine = island(me.islandId);
    room.renameIsland(mine, clock.now);
    const renamedAt = clock.now;
    assert.ok(until(() => tb.state === 'type', N.holdMs), 'stale → typing again');
    assert.ok(clock.now - renamedAt <= 600 + TICK_MS, `at the end of the grace (${clock.now - renamedAt} ms)`);
    assert.ok(until(() => room.getPlayer(bot.id)!.input.length > 0, N.keyMs + TICK_MS), 'the first key without the gap');
    assert.ok(mine.name.startsWith(room.getPlayer(bot.id)!.input), 'the new name');
  });

  test(`game guide ${n} bot: the player hitting it first starts its first word`, () => {
    const { room, me, bot, tb, until, island, clock } = guideMatch(n);
    const t0 = clock.now;
    room.handleSubmit(me.id, island(room.getPlayer(bot.id)!.islandId).name, 0, clock.now);
    assert.ok(until(() => room.getPlayer(bot.id)!.hp < room.getPlayer(bot.id)!.hpMax, 5000), 'my bolt hit it');
    assert.ok(until(() => tb.state !== 'start', TICK_MS * 2), 'it starts at the hit');
    assert.ok(until(() => room.getPlayer(bot.id)!.input.length > 0, N.keyMs + TICK_MS), 'first key 400 ms later');
    assert.ok(clock.now - t0 < N.firstShotMs, `well before ${N.firstShotMs} ms (${clock.now - t0})`);
  });

  // ---------------------------------------------------------------- §3.10a

  test(`game guide ${n}: with my rage full, an ultimate at the bot always hits (no shield; it never moves while my bolt flies)`, () => {
    const { room, me, bot, tb, step, until, msgs, island, clock } = guideMatch(n);
    room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
    const b = room.getPlayer(bot.id)!;
    const states = new Map<string, number>();
    const missed: string[] = [];
    // each part of the bot's round in turn (waiting, typing at me, holding, its bolt in the air, typing a move), a random tick
    // into it; never during the 300 ms channel of a move already sent (it has left that island), nor while my own bolt or
    // teleport is under way
    const ROUND = ['gap', 'type', 'hold', 'fly', 'move'] as const;
    for (let k = 0; k < 4 * ROUND.length && me.alive; k++) {
      const want = ROUND[k % ROUND.length]!;
      const ready = () => tb.state === want && b.teleportTo === null && me.teleportTo === null && !room.shots.some((x) => x.pid === me.id);
      if (!until(ready, 60_000)) continue;
      step(TICK_MS * Math.floor(Math.random() * 8));
      if (!ready()) continue;
      me.rage = RAGE_MAX;
      b.hp = b.hpMax; // keeps it standing for the next one
      const at = clock.now;
      room.handleSubmit(me.id, island(b.islandId).name.toUpperCase(), 0, clock.now);
      const sent = msgs(at).find((x) => x.m.t === 'shot' && x.m.shot.pid === me.id);
      assert.ok(sent && sent.m.t === 'shot' && sent.m.shot.ult, `an ultimate went out (bot ${want})`);
      const id = sent.m.shot.id;
      assert.ok(until(() => !room.shots.some((x) => x.id === id), 10_000), 'it landed');
      const res = msgs(at).find((x) => x.m.t === 'shotResult' && x.m.shotId === id);
      if (!res || res.m.t !== 'shotResult' || res.m.result !== 'hit') missed.push(`${want}: ${res && res.m.t === 'shotResult' ? res.m.result : 'no result'}`);
      states.set(want, (states.get(want) ?? 0) + 1);
    }
    const seen = [...states].map(([k, n]) => `${k} ${n}`).join(', ');
    assert.deepEqual(missed, [], `every ultimate hits (${missed.join('; ')})`);
    assert.ok(ROUND.every((r) => states.has(r)), `sent in every part of the bot's round (${seen})`);
    console.log(`guide ${n} ult ok — every ultimate hit; bot states ${seen}; ${tb.moves} moves`);
  });

  test(`game guide ${n} bot: it never moves while my rage is full (the cue points the ultimate at its island), and moves again once the rage is spent`, () => {
    const { room, me, bot, tb, step, until, msgs, clock } = guideMatch(n);
    room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
    const b = room.getPlayer(bot.id)!;
    assert.ok(until(() => tb.moves >= 1, 120_000), 'it moves with my rage not full');
    assert.ok(until(() => b.teleportTo === null, 2000), 'landed');
    const moves = tb.moves;
    const home = b.islandId;
    const at = clock.now;
    for (let t = 0; t < 90_000; t += TICK_MS) {
      me.rage = RAGE_MAX;
      me.hp = me.hpMax;
      step(TICK_MS);
      assert.equal(b.teleportTo, null, 'no teleport under way');
      assert.notEqual(tb.state, 'move', 'not typing a move');
    }
    assert.equal(tb.moves, moves, 'no move in 90 s');
    assert.equal(b.islandId, home, 'the same island');
    assert.ok(msgs(at).filter((x) => x.m.t === 'shot' && x.m.shot.pid === bot.id).length >= 5, 'it kept shooting');
    me.rage = 0;
    assert.ok(until(() => { me.hp = me.hpMax; return tb.moves > moves; }, 60_000), 'the rage spent: the due move happens');
  });

  // ---------------------------------------------------------------- §3.6

  test(`game guide ${n}: a player who never moves is alive after 180 s`, () => {
    const { room, me, step } = guideMatch(n);
    room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
    step(180_000);
    assert.ok(me.alive, `alive after 180 s (hp ${me.hp} / ${me.hpMax})`);
  });
}

// ---------------------------------------------------------------- docs/SPEC-game-guide.md §3.4: match 2's dodge

/**
 * Game-guide match 2, the player (the wand) shooting plain bolts at the bot for `ms` (one whenever none of mine is in the air and
 * nobody is channeling — at once, or with `random` 0.05–3 s later, so the bolts meet the bot in all its states; both kept alive,
 * my rage held by `rage`): what became of my bolts, and every tick checked — the bot's buffer reads as aimed at me only while
 * it aims at me (moves and dodges never do).
 */
function shootAtBot(ms: number, rage: () => number, ult = false, random = false) {
  const g = guideMatch(2);
  const { room, me, bot, tb, step, msgs, island, clock } = g;
  room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
  const b = room.getPlayer(bot.id)!;
  const at = clock.now;
  const bad: string[] = [];
  let wait = 0;
  step(ms, () => {
    me.hp = me.hpMax;
    b.hp = b.hpMax;
    me.rage = rage();
    const mine = island(me.islandId).name;
    if (readsAimed(b.input, mine) && me.teleportTo === null && tb.state !== 'type' && tb.state !== 'hold') bad.push(`buffer ${b.input} reads as aimed at ${mine} in mode ${tb.state}`);
    if (me.teleportTo !== null || b.teleportTo !== null || room.shots.some((x) => x.pid === me.id)) return;
    if (random && wait === 0) wait = 1 + Math.floor(Math.random() * 60);
    if (random && --wait > 0) return;
    if (ult) me.rage = RAGE_MAX;
    const name = island(b.islandId).name;
    room.handleSubmit(me.id, ult ? name.toUpperCase() : name, 0, clock.now);
  });
  // my last bolt lands (and a dodge from it is over) before counting
  g.until(() => !room.shots.some((x) => x.pid === me.id) && tb.state !== 'dodge' && b.teleportTo === null, 5000, () => ((me.hp = me.hpMax), (b.hp = b.hpMax)));
  const all = msgs(at);
  const mine = new Set(all.flatMap((x) => (x.m.t === 'shot' && x.m.shot.pid === me.id ? [x.m.shot.id] : [])));
  const results = all.flatMap((x) => (x.m.t === 'shotResult' && mine.has(x.m.shotId) ? [x.m.result] : []));
  const count = (r: string) => results.filter((x) => x === r).length;
  return { ...g, bad, bolts: results.length, dodged: count('dodged'), hit: count('hit'), ults: all.filter((x) => x.m.t === 'shot' && x.m.shot.pid === me.id && x.m.shot.ult).length };
}

test('game guide 2 bot: some of my plain wand bolts are dodged (more than 3%, fewer than GUIDE_DODGE_CHANCE of them); its words never read as aimed at me', () => {
  // whether a dodge is away in time depends on the distance: a dodge to a one-letter island takes 2 × GUIDE_DODGE_KEY_MS of
  // keys and 0.3 s of channel, a wand bolt (a new account's staff) flies 0.6–1.2 s; many matches (layouts), each bolt at a
  // random moment
  let bolts = 0;
  let dodged = 0;
  let seen = 0;
  let tried = 0;
  let matches = 0;
  for (; matches < 200 && bolts < 8000; matches++) {
    const r = shootAtBot(240_000, () => 0, false, true);
    r.mm.closeAll();
    bolts += r.bolts;
    dodged += r.dodged;
    seen += r.tb.boltsAtMe;
    tried += r.tb.dodges;
    assert.equal(r.dodged, r.tb.dodges, 'every miss is one of its dodges (a move is never sent with my bolt in the air)');
    assert.deepEqual(r.bad, [], r.bad.slice(0, 5).join('; '));
  }
  const share = dodged / bolts;
  console.log(`guide 2 dodge — ${matches} matches, ${bolts} bolts at it: ${dodged} dodged (${(100 * share).toFixed(1)}%; chance ${GUIDE_DODGE_CHANCE[1]}, only when in time)`);
  assert.ok(bolts >= 8000, `a large sample (${bolts} bolts)`);
  assert.ok(share > 0.03 && share < GUIDE_DODGE_CHANCE[1], `3% < ${dodged} / ${bolts} < ${GUIDE_DODGE_CHANCE[1]}`);
  assert.equal(seen >= bolts && tried === dodged, true, 'counted the same');
});

test('game guide 2 bot: never dodges with my rage full — plain bolts or ultimates; never moves then', () => {
  const plain = shootAtBot(300_000, () => RAGE_MAX);
  assert.ok(plain.bolts >= 100, `plain bolts with my rage full (${plain.bolts})`);
  assert.equal(plain.dodged, 0, `none dodged (${plain.dodged} of ${plain.bolts})`);
  assert.ok(plain.tb.dodges === 0 && plain.tb.moves === 0, `no dodge, no move (${plain.tb.dodges}, ${plain.tb.moves})`);
  assert.deepEqual(plain.bad, [], plain.bad.slice(0, 5).join('; '));
  // ultimates: each sent with the rage just filled, the rage spent by it (so between them it is 0: moves may come, never a dodge)
  const ult = shootAtBot(300_000, () => 0, true);
  assert.ok(ult.ults >= 50 && ult.ults - ult.bolts <= 1, `ultimates (${ult.ults} sent, ${ult.bolts} landed)`);
  assert.equal(ult.dodged, 0, `no ultimate dodged (${ult.dodged} of ${ult.bolts})`);
  assert.equal(ult.tb.dodges, 0, 'no dodge');
  assert.deepEqual(ult.bad, [], ult.bad.slice(0, 5).join('; '));
  console.log(`guide 2 no dodge — ${plain.bolts} plain bolts with rage full, ${ult.ults} ultimates (${ult.hit} hit): none dodged`);
});

test('game guide 1 bot: never dodges (GUIDE_DODGE_CHANCE 0)', () => {
  const g = guideMatch(1);
  g.room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
  const b = g.room.getPlayer(g.bot.id)!;
  g.step(300_000, () => {
    g.me.hp = g.me.hpMax;
    b.hp = b.hpMax;
    g.me.rage = 0;
    if (g.me.teleportTo !== null || b.teleportTo !== null || g.room.shots.some((x) => x.pid === g.me.id)) return;
    g.room.handleSubmit(g.me.id, g.island(b.islandId).name, 0, g.clock.now);
  });
  assert.ok(g.tb.boltsAtMe >= 100 && g.tb.dodges === 0, `${g.tb.boltsAtMe} bolts at it, ${g.tb.dodges} dodges`);
});

// ---------------------------------------------------------------- docs/SPEC-game-guide.md §3.5: match 3

test('game guide 3: the real fill bot (human4, never the dodger), its attack × GUIDE3_ATTACK_SCALE, Tier 1 (word list guide3)', () => {
  const profiles = new Map<string, number>();
  for (let k = 0; k < 300; k++) {
    const { c, clock, mm } = join({ guide: 3 });
    const w = c.first('welcome');
    assert.ok(w && w.at === clock.now && !c.first('queued'), 'seated at join, never queued');
    const st = (w!.msg as Extract<S2C, { t: 'welcome' }>).state;
    assert.equal(st.guide, 3, 'RoomState.guide 3');
    assert.equal(st.wordList, guideWordList(3), 'word list guide3');
    const room = c.room!;
    const b = st.players.find((p) => p.isBot)!;
    assert.ok(!room.getGuideBot(b.id), 'not the guide bot');
    const bot = room.getBot(b.id)!;
    profiles.set(bot.profile.id, (profiles.get(bot.profile.id) ?? 0) + 1);
    assert.equal(b.attack, Math.round(attackFor(b.level) * GUIDE3_ATTACK_SCALE), `attack ${b.attack} = round(attackFor(${b.level}) × ${GUIDE3_ATTACK_SCALE})`);
    assert.ok(b.attack < attackFor(b.level), 'softer than its level');
    assert.ok(botWeapons(b.level).includes(b.weapon), `a weapon of its level (${b.weapon})`);
    assert.ok(room.islands.every((i) => WORDS[3].has(i.name)), 'Tier 1 names');
    mm.closeAll();
  }
  assert.deepEqual([...profiles.keys()], [LIVE_PROFILE], `always ${LIVE_PROFILE}, never the dodger (${[...profiles].map(([k, v]) => `${k} ${v}`).join(', ')})`);
});

test('game guide 3: real rules — bolts fly by distance, it shields and casts ultimates, a player who never moves can die; the record keeps its profile', () => {
  let shields = 0;
  let ults = 0;
  let deaths = 0;
  let checked = 0;
  const flights = new Set<number>();
  let still = 0;
  // a newcomer's fill bot shields seldom: matches until both are seen a few times (at most 60)
  let k = 0;
  for (; k < 60 && (k < 8 || shields < 3 || ults < 3); k++) {
    const { c, clock, mm, stored } = join({ guide: 3 });
    const room = c.room!;
    room.handleReady(c.pid!, clock.now);
    const me = room.getPlayer(c.pid!)!;
    const b = room.players().find((p) => p.isBot)!;
    const at = clock.now;
    // half of them the player shoots at it all match long (it shields, its rage fills), half the player stands still (and may be killed)
    const shoots = k % 2 === 0;
    for (let i = 0; i < 20_000 && !stored.length; i++) {
      clock.now += TICK_MS;
      mm.tick(clock.now);
      if (!room.closed) checkInvariants(room, clock.now);
      if (shoots && room.phase === 'playing' && me.alive && b.alive && me.teleportTo === null && !room.shots.some((x) => x.pid === me.id)) {
        me.hp = me.hpMax;
        b.hp = b.hpMax; // both kept standing: a whole match of it
        room.handleSubmit(me.id, room.islandById(b.islandId)!.name, 0, clock.now);
      }
    }
    const log = c.log.filter((l) => l.at >= at).map((l) => l.msg);
    for (const m of log) {
      if (m.t === 'action' && m.pid === b.id && m.kind === 'shield') shields++;
      if (m.t === 'shot' && m.shot.pid === b.id) {
        if (m.shot.ult) ults++;
        else if (!m.shot.burst) {
          // a plain bolt flies by the distance (the room's flight, never the guide bot's fixed one)
          const want = shotArriveMs(room.islandById(m.shot.from)!, room.islandById(m.shot.to)!, WEAPONS[m.shot.weapon]);
          assert.equal(m.shot.arriveAt - m.shot.launchAt, want, `bolt ${m.shot.id}: the distance's flight`);
          flights.add(want);
          checked++;
        }
      }
    }
    if (!shoots) still++;
    if (!shoots && stored[0]?.endReason === 'kill' && stored[0].players.find((p) => p.human)?.result === 'loss') deaths++;
    const rb = stored[0]?.players.find((p) => !p.human);
    assert.ok(rb && rb.botProfile === LIVE_PROFILE, `record bot_profile ${rb?.botProfile}`);
    assert.equal(stored[0]!.wordList, guideWordList(3));
    mm.closeAll();
  }
  console.log(`guide 3 ok — ${k} matches: ${checked} plain bolts (${flights.size} flight times), ${shields} shields, ${ults} ultimates, a still player lost ${deaths} of ${still}`);
  assert.ok(checked > 20 && flights.size > 1, `flight times by distance (${[...flights].join()})`);
  assert.ok(shields > 0, `it shields (${shields})`);
  assert.ok(ults > 0, `it casts ultimates (${ults})`);
  assert.ok(deaths > 0, `a player who never moves can lose (${deaths} of ${still})`);
});

// ---------------------------------------------------------------- §3.7

test('Tier 0: a private duel on the 26 letters plays to the end; FFA is refused by the words minimum', () => {
  const clock = { now: 12_000_000 };
  const stored: MatchRecord[] = [];
  const dir = new RoomDirectory(lists, { realtime: false, sink: { write: (m: { record: MatchRecord }) => (stored.push(m.record), null) } as never });
  const host = new FakeClient(clock, 1, 1000);
  const r = dir.create(host, { nick: 'Wen', weapon: 'wand', level: 1, cosmetics: NO_COSMETICS }, { settings: { mode: 'duel', words: { kind: 'tier', from: 0, to: 0 } } }, clock.now)!;
  dir.bot(host, { add: true }, clock.now);
  dir.start(host, clock.now);
  const g = r.game!;
  assert.ok(g && g.islands.every((i) => /^[a-z]$/.test(i.name)), 'one-letter names');
  g.handleReady(host.pid!, clock.now);
  for (let i = 0; i < 20_000 && r.game; i++) {
    clock.now += TICK_MS;
    dir.tick(clock.now);
  }
  assert.ok(!r.game, 'the match closed');
  assert.equal(stored[0]?.wordList, 'tier:0-0', "record word_list 'tier:0-0'");
  dir.setSettings(host, { mode: 'ffa' }, clock.now);
  for (let i = 0; i < MODES.ffa.maxPlayers; i++) dir.bot(host, { add: true }, clock.now);
  const st = host.log.filter((l) => l.msg.t === 'roomState').at(-1)!.msg as Extract<S2C, { t: 'roomState' }>;
  assert.ok(!st.room.canStart && st.room.startBlock?.code === 'words_min', `FFA on Tier 0: words_min (${JSON.stringify(st.room.startBlock)})`);
  dir.closeAll();
});
