/** Ready handshake and countdown timing. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODES, MATCH_INTRO_MS, READY_TIMEOUT_MS, TICK_MS } from '@typewizard/shared';
import { Room } from '../../src/Room.js';
import { NO_SINK, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';

test('ready handshake and countdown', () => {
  const cd = MODES.duel.countdownMs;
  const make = (t0: number) => {
    const clock = { now: t0 };
    const room = new Room('ready', 'duel', words, clock.now, NO_SINK);
    const ca = new FakeClient(clock);
    const cb = new FakeClient(clock);
    const [pa, pb] = room.seat(
      [
        { client: ca, nick: 'A', weapon: 'wand' },
        { client: cb, nick: 'B', weapon: 'wand' },
      ],
      0,
      clock.now,
    );
    const step = (ms: number) => {
      const end = clock.now + ms;
      while (clock.now < end) {
        clock.now += TICK_MS;
        room.tick(clock.now);
      }
    };
    return { clock, room, ca, cb, pa: pa!, pb: pb!, step };
  };
  const startedPhase = (c: FakeClient) => c.log.find((l) => l.msg.t === 'phase' && l.msg.phase === 'countdown');
  const playingPhase = (c: FakeClient) => c.log.find((l) => l.msg.t === 'phase' && l.msg.phase === 'playing');

  // Welcome: waiting, deadline = now + READY_TIMEOUT_MS.
  {
    const t = make(4_000_000);
    const w = t.ca.first('welcome');
    assert(w && w.msg.t === 'welcome' && w.msg.state.countdownStartedAt === 0, 'countdown must not start before ready');
    assert(w.msg.state.phaseEndsAt === t.clock.now + READY_TIMEOUT_MS, 'welcome phaseEndsAt should be the ready deadline');
  }

  // v2.29: MATCH_INTRO_MS ≤ READY_TIMEOUT_MS, so the worst case (a slow loader) keeps its timing.
  assert(MATCH_INTRO_MS <= READY_TIMEOUT_MS, 'MATCH_INTRO_MS must be ≤ READY_TIMEOUT_MS');

  // Both ready after 0.5 s → the countdown waits for the match intro (createdAt + MATCH_INTRO_MS);
  // playing = start + countdownMs.
  {
    const t = make(4_100_000);
    const t0 = t.clock.now;
    t.step(500);
    t.room.handleReady(t.pa, t.clock.now);
    assert(t.room.countdownStartedAt === 0 && !startedPhase(t.ca), 'one ready must not start the countdown');
    t.room.handleReady(t.pb, t.clock.now);
    assert(t.room.countdownStartedAt === 0 && !startedPhase(t.cb), 'all ready during the match intro must not start the countdown yet');
    t.step(MATCH_INTRO_MS - 500 - TICK_MS);
    assert(t.room.countdownStartedAt === 0, 'countdown started before the match intro ended');
    t.step(TICK_MS);
    const startAt = t0 + MATCH_INTRO_MS;
    const ph = startedPhase(t.cb);
    assert(t.room.countdownStartedAt === startAt && ph && ph.at === startAt, `all ready early → the countdown starts at createdAt + MATCH_INTRO_MS (got ${t.room.countdownStartedAt - t0})`);
    assert(ph.msg.t === 'phase' && ph.msg.phaseEndsAt === startAt + cd && ph.msg.countdownStartedAt === startAt, 'bad countdown phase msg');
    t.room.handleReady(t.pa, t.clock.now); // duplicate ready is harmless
    assert(t.ca.all('phase').length === 1, 'duplicate ready re-broadcast the phase');
    // Typing during the countdown (including the GO part) is ignored.
    t.step(cd - 100);
    const isl = t.room.islands.find((i) => i.ownerId === null)!;
    t.room.handleInput(t.pa, isl.name.slice(0, 2), 0, t.clock.now);
    t.room.handleSubmit(t.pa, isl.name, 0, t.clock.now);
    const A = t.room.getPlayer(t.pa)!;
    assert(t.room.phase === 'countdown', 'playing started before countdownMs elapsed');
    assert(A.input === '' && A.teleportTo === null && t.ca.all('typing').length === 0 && t.ca.all('action').length === 0,
      'input/submit during the countdown must be ignored');
    t.step(200);
    const pl = playingPhase(t.ca);
    assert(pl && pl.at >= startAt + cd && pl.at < startAt + cd + TICK_MS, `playing should start at countdown start + ${cd}`);
    t.room.close();
  }

  // One client never sends ready → the countdown starts at the ready timeout anyway.
  {
    const t = make(4_200_000);
    const t0 = t.clock.now;
    t.room.handleReady(t.pa, t.clock.now);
    t.step(READY_TIMEOUT_MS - 100);
    assert(t.room.countdownStartedAt === 0, 'countdown started before the ready timeout');
    t.step(200);
    const ph = startedPhase(t.ca);
    assert(ph && ph.at >= t0 + READY_TIMEOUT_MS && ph.at < t0 + READY_TIMEOUT_MS + TICK_MS, 'countdown should start at the ready timeout');
    const startAt = t.room.countdownStartedAt;
    t.step(cd + 100);
    const pl = playingPhase(t.ca);
    assert(pl && pl.at >= startAt + cd && pl.at < startAt + cd + TICK_MS, 'playing should start countdownMs after the timeout start');
    t.room.close();
  }

  // v2.29: the last ready after the match intro → the countdown starts at that ready.
  {
    const t = make(4_250_000);
    t.room.handleReady(t.pa, t.clock.now);
    t.step(MATCH_INTRO_MS + 300);
    assert(t.room.countdownStartedAt === 0, 'countdown started without everyone ready');
    t.room.handleReady(t.pb, t.clock.now);
    assert(t.room.countdownStartedAt === t.clock.now, 'a ready after the intro starts the countdown at once');
    t.room.close();
  }

  // Bots count as ready; an FFA late joiner's ready does not reset the countdown.
  {
    const clock = { now: 4_300_000 };
    const room = new Room('ready-ffa', 'ffa', words, clock.now, NO_SINK);
    const c0 = new FakeClient(clock);
    const [p0] = room.seat([{ client: c0, nick: 'H', weapon: 'wand' }], 3, clock.now);
    const created = clock.now;
    room.handleReady(p0!, clock.now);
    assert(room.countdownStartedAt === 0, 'v2.29: ready at once still waits for the match intro');
    clock.now += MATCH_INTRO_MS;
    room.tick(clock.now);
    const startAt = room.countdownStartedAt;
    assert(startAt === created + MATCH_INTRO_MS, 'bots should count as ready');
    clock.now += 1000;
    room.tick(clock.now);
    const late = new FakeClient(clock);
    const lp = room.addHuman(late, 'Late', 'wand', clock.now);
    const lw = late.first('welcome');
    assert(lw && lw.msg.t === 'welcome' && lw.msg.state.countdownStartedAt === startAt, 'late joiner should see the running countdown');
    room.handleReady(lp.id, clock.now);
    assert(room.countdownStartedAt === startAt && room.phaseEndsAt === startAt + MODES.ffa.countdownMs, 'late ready reset the countdown');
    assert(c0.all('phase').length === 1, 'late ready re-broadcast the phase');
    room.close();
  }
  console.log('ready/countdown ok');
});
