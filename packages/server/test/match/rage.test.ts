/** Rage is a reward for skill (docs/SPEC-rage-skill.md). Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FROST_STACKS_TO_FREEZE,
  RAGE_MAX,
  RAGE_ULT_BLOCKED,
  TICK_MS,
  RAGE_HIT_DEALT,
  RAGE_BLOCKED,
  RAGE_DODGE,
  RAGE_MISS,
  RESPAWN_MS,
  type PlayerState,
  summarize,
  type MatchEvent,
  type MatchMeta,
} from '@typewizard/shared';
import { NO_SINK, botDuel, botVsPassive, scriptedDuel, scriptedFfa } from '../support/duel.js';

/** SPEC-rage-skill §3: rage is a reward for skill — hits, reactive dodges, blocks; misses cost; SPEC-rage-keep: full rage stays until spent or death. */
test('rage for skill', () => {
  type T = ReturnType<typeof scriptedDuel>;
  /** Fire `text` from `p` and pin its landing to `at` (ms, absolute). */
  const fireAt = (t: T, p: PlayerState, text: string, at: number) => {
    t.submit(p, text);
    const sh = t.room.shots.at(-1)!;
    assert(sh.pid === p.id, `${text}: no shot fired`);
    sh.arriveAt = at;
    return sh;
  };
  /** `n` normal bolts from A at B's island, all landing on the same tick `at`. */
  const volley = (t: T, n: number, at: number) => {
    for (let k = 0; k < n; k++) fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, at);
    t.step(at - t.clock.now);
  };
  const resultOf = (t: T, id: number) => {
    while (!t.room.events.some((e) => e.type === 'shotResult' && e.shot === id)) t.step(TICK_MS);
    const e = t.room.events.find((x) => x.type === 'shotResult' && x.shot === id);
    return e && e.type === 'shotResult' ? e.result : null;
  };
  const count = (t: T, type: 'rageFull' | 'rageDrop', pid: string) => t.room.events.filter((e) => e.type === type && e.pid === pid).length;
  const MISS = 'qqqqqq'; // no island name: a submit outcome `miss`
  const outcomes = (t: T, pid: string) => t.room.events.flatMap((e) => (e.type === 'submit' && e.pid === pid ? [e.outcome] : []));

  assert(
    RAGE_HIT_DEALT === 17 && RAGE_DODGE === 11 && RAGE_BLOCKED === 8 && RAGE_ULT_BLOCKED === 19 && RAGE_MISS === 6,
    'rage constants changed',
  );

  // Six hits fill (102 → 100, one rageFull); five are 85. Being hit gives nothing.
  {
    const t = scriptedDuel('wand', 'wand');
    volley(t, 6, t.clock.now + 10 * TICK_MS);
    assert(t.A.rage === RAGE_MAX && count(t, 'rageFull', t.A.id) === 1, `six hits: full, one rageFull (${t.A.rage})`);
    assert(t.B.rage === 0, `being hit: nothing (${t.B.rage})`);
    const u = scriptedDuel('wand', 'wand');
    volley(u, 5, u.clock.now + 10 * TICK_MS);
    assert(u.A.rage === 5 * RAGE_HIT_DEALT && count(u, 'rageFull', u.A.id) === 0, `five hits: 85, not full (${u.A.rage})`);
  }

  // A miss: 51 → 45; three more hits 96; the seventh fills. At 0 a miss stays 0; feedbacks (frozen, shieldCd) and rageNotFull cost nothing.
  {
    const t = scriptedDuel('wand', 'wand');
    t.submit(t.A, MISS);
    assert(t.A.rage === 0 && outcomes(t, t.A.id).join() === 'miss', `miss at 0: stays 0 (${t.A.rage})`);
    volley(t, 3, t.clock.now + 10 * TICK_MS);
    t.submit(t.A, MISS);
    assert(t.A.rage === 3 * RAGE_HIT_DEALT - RAGE_MISS, `51 − 6 = 45 (${t.A.rage})`);
    volley(t, 3, t.clock.now + 10 * TICK_MS);
    assert(t.A.rage === 96 && count(t, 'rageFull', t.A.id) === 0, `six hits and a miss: 96 (${t.A.rage})`);
    volley(t, 1, t.clock.now + 10 * TICK_MS);
    assert(t.A.rage === RAGE_MAX && count(t, 'rageFull', t.A.id) === 1, 'the seventh hit fills');

    const u = scriptedDuel('wand', 'wand');
    u.A.rage = 30;
    u.submit(u.A, u.room.islands[u.A.islandId]!.name);
    u.submit(u.A, u.room.islands[u.A.islandId]!.name);
    u.A.frozenUntil = u.clock.now + 1000;
    u.submit(u.A, MISS);
    u.A.frozenUntil = 0;
    u.A.rage = 50;
    u.submit(u.A, u.room.islands[u.B.islandId]!.name.toUpperCase());
    assert(outcomes(u, u.A.id).join() === 'ok,shieldCd,frozen,rageNotFull' && u.A.rage === 50, `feedbacks and rageNotFull cost nothing (${outcomes(u, u.A.id)}, ${u.A.rage})`);
  }

  // An ultimate hit: shooter 0, victim 0.
  {
    const t = scriptedDuel('wand', 'wand');
    t.A.rage = RAGE_MAX;
    const u = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name.toUpperCase(), t.clock.now + 2 * TICK_MS);
    assert(u.ult && t.A.rage === 0, 'ultimate: rage spent');
    assert(resultOf(t, u.id) === 'hit' && t.A.rage === 0 && t.B.rage === 0, `ultimate hit: nobody gains (${t.A.rage}, ${t.B.rage})`);
  }

  // Shield blocks: a normal bolt +8, an ultimate +19 (the shooter 0); a vine ultimate's extra seed 0.
  {
    const t = scriptedDuel('wand', 'wand');
    const shieldB = () => {
      t.B.shieldUntil = t.clock.now + 10_000;
      t.B.shieldBroken = false;
    };
    shieldB();
    const n = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 2 * TICK_MS);
    assert(resultOf(t, n.id) === 'blocked' && t.B.rage === RAGE_BLOCKED && t.A.rage === 0, `blocked bolt: B +8 (${t.B.rage})`);
    t.step(1000);
    shieldB();
    t.A.rage = RAGE_MAX;
    const u = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name.toUpperCase(), t.clock.now + 2 * TICK_MS);
    assert(resultOf(t, u.id) === 'blocked' && t.B.rage === RAGE_BLOCKED + RAGE_ULT_BLOCKED && t.A.rage === 0, `blocked ultimate: B +19, A 0 (${t.B.rage}, ${t.A.rage})`);

    const v = scriptedDuel('vine', 'wand');
    v.B.shieldUntil = v.clock.now + 60_000;
    v.A.rage = RAGE_MAX;
    v.submit(v.A, v.emptyIsland().name.toUpperCase()); // the typed ultimate goes to an empty island; B's island gets a `seed`
    const seed = v.room.shots.find((x) => x.seed && x.to === v.B.islandId);
    assert(seed, 'fixture: a seed flies at B');
    v.land();
    const r = v.room.events.find((e) => e.type === 'shotResult' && e.shot === seed.id);
    assert(r?.type === 'shotResult' && r.result === 'blocked' && v.B.rage === 0 && v.A.rage === 0, `blocked ultimate seed: nobody gains (${v.B.rage})`);
  }

  // Reactive dodge: B teleports after the shot left and lands before it arrives → dodged, B +11.
  // Pre-emptive: B's channel began before the shot (still on the island, so it is aimed at B) → 0.
  {
    const t = scriptedDuel('wand', 'wand');
    const sh = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 20 * TICK_MS);
    t.step(2 * TICK_MS);
    t.submit(t.B, t.emptyIsland().name);
    assert(resultOf(t, sh.id) === 'dodged' && t.B.rage === RAGE_DODGE && t.A.rage === 0, `reactive dodge: B +11 (${t.B.rage})`);

    const u = scriptedDuel('wand', 'wand');
    u.submit(u.B, u.emptyIsland().name);
    u.step(TICK_MS);
    assert(u.B.teleportTo !== null && u.room.islands[u.B.islandId]!.ownerId === u.B.id, 'fixture: B still channeling on its island');
    const pre = fireAt(u, u.A, u.room.islands[u.B.islandId]!.name, u.clock.now + 20 * TICK_MS);
    const ev = u.room.events.find((e) => e.type === 'shot' && e.shot === pre.id);
    assert(ev?.type === 'shot' && ev.aimed === u.B.id, 'fixture: the shot is aimed at B');
    assert(resultOf(u, pre.id) === 'dodged' && u.B.rage === 0, `pre-emptive dodge: 0 (${u.B.rage})`);
  }

  // A dodge the freeze cut short: B took off after the bolts left, the third frost stack froze the channel away → hit, 0.
  {
    const t = scriptedDuel('frost', 'wand');
    t.B.frostStacks = FROST_STACKS_TO_FREEZE - 1;
    t.B.frostDecayAt = t.clock.now + 60_000;
    const home = t.B.islandId;
    const s1 = fireAt(t, t.A, t.room.islands[home]!.name, t.clock.now + 4 * TICK_MS);
    const s2 = fireAt(t, t.A, t.room.islands[home]!.name, t.clock.now + 30 * TICK_MS);
    t.step(TICK_MS);
    t.submit(t.B, t.emptyIsland().name);
    assert(t.B.teleportTo !== null, 'fixture: B channels');
    assert(resultOf(t, s1.id) === 'hit' && t.B.teleportTo === null && t.B.islandId === home, 'fixture: the freeze cancelled the channel');
    assert(resultOf(t, s2.id) === 'hit' && t.B.rage === 0, `interrupted dodge: hit, 0 (${t.B.rage})`);
  }

  // A shot at an empty island (aimed null; an ultimate — lower case would be a teleport) gives nobody anything, whoever teleports meanwhile.
  {
    const t = scriptedDuel('wand', 'wand');
    const E = t.emptyIsland();
    t.A.rage = RAGE_MAX;
    const sh = fireAt(t, t.A, E.name.toUpperCase(), t.clock.now + 20 * TICK_MS);
    t.step(2 * TICK_MS);
    t.submit(t.B, t.room.islands.find((i) => i.ownerId === null && i.id !== E.id)!.name);
    assert(resultOf(t, sh.id) === 'empty' && t.A.rage === 0 && t.B.rage === 0, `empty island: nobody (${t.A.rage}, ${t.B.rage})`);
  }

  // SPEC-rage-keep: full rage never drops — not with time, not for a miss (lower or CAPS); a hit at full is no second
  // rageFull; the ultimate spends it.
  {
    const t = scriptedDuel('wand', 'wand');
    volley(t, 6, t.clock.now + 10 * TICK_MS);
    t.B.hp = t.B.hpMax;
    t.step(60_000);
    assert(t.A.rage === RAGE_MAX && count(t, 'rageDrop', t.A.id) === 0, `60 s at full: still full (${t.A.rage})`);
    t.submit(t.A, MISS);
    t.submit(t.A, MISS.toUpperCase());
    assert(t.A.rage === RAGE_MAX, `a miss at full: nothing (${t.A.rage})`);
    assert(outcomes(t, t.A.id).slice(-2).join() === 'miss,miss', 'fixture: both were misses');
    volley(t, 1, t.clock.now + 10 * TICK_MS);
    assert(t.A.rage === RAGE_MAX && count(t, 'rageFull', t.A.id) === 1, 'a hit at full: no second rageFull');
    assert(t.cb.all('tick').at(-1)!.players.every((p) => !('rageHoldUntil' in p)), 'tick: no rageHoldUntil');
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    assert(t.A.rage === 0, 'cast: 0');
  }

  // Death at full: rage 0 at once; still 0 after the respawn.
  {
    const t = scriptedFfa(['wand', 'wand']);
    const [P, Q] = t.ps as [PlayerState, PlayerState];
    P.rage = RAGE_MAX - RAGE_HIT_DEALT;
    t.submit(P, t.room.islands[Q.islandId]!.name);
    while (P.rage < RAGE_MAX) t.step(TICK_MS);
    P.hp = 1;
    t.submit(Q, t.room.islands[P.islandId]!.name);
    while (P.alive) t.step(TICK_MS);
    assert(P.rage === 0, `death: rage 0 at once (${P.rage})`);
    t.step(RESPAWN_MS);
    assert(P.alive && P.rage === 0 && !t.room.events.some((e) => e.type === 'rageDrop'), 'respawned: 0, no rageDrop');
  }

  // summarize still reads a schema 9 match: rageFull → 3 s → rageDrop → end: 3 s at full, one drop.
  {
    const t = scriptedDuel('wand', 'wand');
    t.step(1000);
    const meta = (t.room as unknown as { matchMeta(now: number): MatchMeta }).matchMeta(t.clock.now + 5000);
    const at = meta.durationMs - 5000;
    const evs: MatchEvent[] = [
      ...t.room.events,
      { seq: 1000, t: at, type: 'rageFull', pid: t.A.id },
      { seq: 1001, t: at + 3000, type: 'rageDrop', pid: t.A.id, to: 83 },
    ];
    const a = summarize(evs, meta).players.find((p) => p.pid === t.A.id)!;
    assert(Math.abs(a.rageFullMs - 3000) <= TICK_MS && a.rageDrops === 1, `summarize: rageFullMs ${a.rageFullMs}, rageDrops ${a.rageDrops}`);
  }

  // Bots: a CAPS word being typed when the rage stops being full is dropped (buffer cleared), never sent as rageNotFull.
  {
    const t = botVsPassive(40, 'wand');
    t.B.rage = RAGE_MAX;
    t.step(TICK_MS);
    t.b.ultAt = t.clock.now;
    t.b.nextAt = t.clock.now;
    // 15 s, not 5: the bot may first finish a long lowercase word with typos (~2.5 s), then pauses ~2.5 s before the ultimate.
    const end = t.clock.now + 15000;
    while (!(t.b.upper && t.B.input.length >= 2) && t.clock.now < end) t.step(TICK_MS);
    assert(t.b.upper && t.B.input.length >= 2, 'fixture: the bot types its ultimate');
    // 0, not just below full: a bolt of the bot's own landing in this very tick adds rage and must not refill the bar.
    t.B.rage = 0;
    t.step(TICK_MS);
    assert(t.B.rage < RAGE_MAX && !t.b.upper && t.B.input === '', `rage no longer full mid-word: word dropped (${t.B.input})`);
    t.step(3000);
    assert(!t.room.events.some((e) => e.type === 'submit' && e.pid === t.B.id && e.outcome === 'rageNotFull'), 'bot: no rageNotFull');
    t.room.close();
    for (const seed of [11, 12]) {
      const { events } = botDuel(seed, NO_SINK);
      assert(!events.some((e) => e.type === 'submit' && e.outcome === 'rageNotFull'), `botDuel ${seed}: a bot sent rageNotFull`);
    }
  }
  console.log('rage-skill ok — 17 / 11 / 8 / 19 / −6, no rage for being hit / seeds / bites, reactive dodges only, full rage never drops, bots drop CAPS');
});
