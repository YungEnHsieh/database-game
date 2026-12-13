/** Frost: shatter the ice, the third stack, frozenBy / thawBy (and the v2.14 mixed-case and scorch checks). Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FROST_STACK_FREEZE_MS,
  PLAYER_MAX_HP,
  RAGE_MAX,
  SCORCH_DPS,
  TICK_MS,
  WEAPONS,
  TELEPORT_DELAY_MS,
  FROST_SHATTER_DMG,
  FROST_THAW_SHATTER_DMG,
  RAGE_HIT_DEALT,
  matchPrefix,
  scorchHurts,
  type PlayerState,
  EVENT_SCHEMA,
  WEAPON_IDS,
  summarize,
  type MatchEvent,
  type MatchMeta,
  type MatchRecord,
} from '@typewizard/shared';
import { BatchAccumulator } from '@typewizard/analytics';
import { BOT_PROFILES, logNormal } from '../../src/Bot.js';
import { Room } from '../../src/Room.js';
import { type BotInternals, NO_SINK, botVsPassive, scriptedDuel, scriptedFfa, withBotProfile, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';
import { fixedMap, seeded } from '../support/seed.js';

/** v2.14: rage 20 / 15 (no rage for an ultimate hit's shooter), shatter the ice, mixed case = miss, fire ult scorch 1.5 s. */
test('frost: shatter the ice, mixed case is a miss, fire ultimate scorch 1.5 s', () => {
  const near = (a: number, b: number, msg: string) => assert(Math.abs(a - b) <= 0.2, `${msg} (got ${a}, want ${b})`);
  /** Fire `text` from `p` and pin its landing to `at` (ms, absolute). */
  const fireAt = (t: ReturnType<typeof scriptedDuel>, p: PlayerState, text: string, at: number) => {
    t.submit(p, text);
    const sh = t.ca.all('shot').at(-1)!.shot;
    assert(sh.pid === p.id, `${text}: no shot fired`);
    sh.arriveAt = at;
    return sh;
  };
  const resultOf = (t: ReturnType<typeof scriptedDuel>, id: number) => {
    while (!t.ca.all('shotResult').some((r) => r.shotId === id)) t.step(TICK_MS);
    return t.ca.all('shotResult').find((r) => r.shotId === id)!;
  };
  const eventOf = (t: ReturnType<typeof scriptedDuel>, id: number) => {
    const e = t.room.events.find((x) => x.type === 'shotResult' && x.shot === id);
    assert(e && e.type === 'shotResult', `no shotResult event for shot ${id}`);
    return e;
  };

  // 1. Rage: see match/rage.test.ts (SPEC-rage-skill).

  // 2. Shatter the ice (stack freeze): frozen until T+2000, a frost bolt at T+500 thaws (frozenUntil = T+500),
  //    deals 100 + 80, adds no stack, carries thaw; the victim can type at once. summarize ends the freeze there.
  {
    assert(FROST_THAW_SHATTER_DMG === 80, 'thaw shatter should be 80');
    const t = scriptedDuel('frost', 'wand');
    t.B.frostStacks = 2;
    t.B.frostDecayAt = t.clock.now + 60_000;
    const T = t.clock.now + 2 * TICK_MS;
    const s1 = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, T);
    const s2 = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, T + 500);
    resultOf(t, s1.id);
    assert(t.B.frozenUntil === T + FROST_STACK_FREEZE_MS, 'third stack should freeze until T+2000');
    const hp = t.B.hp;
    t.B.rage = 0;
    t.A.rage = 0;
    const r = resultOf(t, s2.id);
    assert(t.clock.now === T + 500, 'thaw bolt should land at T+500');
    assert(r.result === 'hit' && r.thawed === true && r.shatter === FROST_THAW_SHATTER_DMG && r.victimFrozenUntil === T + 500, 'shotResult: thawed, shatter 80, victimFrozenUntil = now');
    assert(t.B.frozenUntil === T + 500 && t.B.frostStacks === 0, `thaw: frozenUntil = T+500, stacks 0 (got ${t.B.frozenUntil - T}, ${t.B.frostStacks})`);
    assert(hp - t.B.hp === 180, `thaw: 100 + 80 damage (lost ${hp - t.B.hp})`);
    const ev = eventOf(t, s2.id);
    assert(ev.thaw === true && ev.dmg === 180 && ev.shatter === 80 && ev.stacks === 0, 'shotResult event: thaw, dmg 180, shatter 80, stacks 0');
    assert(t.room.events.filter((e) => e.type === 'freeze').length === 1, 'a thaw is no freeze');
    near(t.A.rage, RAGE_HIT_DEALT, 'thaw: shooter +17 once (the shatter adds none)');
    near(t.B.rage, 0, 'thaw: the victim gets nothing (SPEC-rage-skill)');
    t.room.handleInput(t.B.id, 'ab', 0, t.clock.now);
    assert(t.B.input === 'ab', 'a thawed player can type at once');
    t.room.handleInput(t.B.id, '', 0, t.clock.now);
    t.step(500);
    const meta = (t.room as unknown as { matchMeta(now: number): MatchMeta }).matchMeta(t.clock.now);
    const recs = summarize(t.room.events, meta).players;
    const ra = recs.find((p) => p.pid === t.A.id)!;
    const rb = recs.find((p) => p.pid === t.B.id)!;
    assert(rb.frozenMs === 500, `summarize: thawed freeze lasts 500 ms (got ${rb.frozenMs})`);
    assert(ra.thawsDealt === 1 && rb.thawsTaken === 1 && ra.thawsTaken === 0 && rb.thawsDealt === 0, 'summarize: thawsDealt / thawsTaken');
    assert(ra.shatterDealt === FROST_THAW_SHATTER_DMG && rb.shatterTaken === 80, 'summarize: only the thaw shatter (v2.20: the third stack has none)');
    assert(ev.thawBy === t.A.id && r.thawBy === t.A.id, 'v2.20: thawBy = the freezer (here the shooter)');
    // v2.18.4: a batch with this duel counts the thaw on side A.
    const acc = new BatchAccumulator();
    acc.add({ id: 'thaw', durationMs: 30_000, endReason: 'time', players: [ra, rb] } as unknown as MatchRecord, ra.pid);
    const bm = acc.metrics();
    assert(bm.a.thaws === 1 && bm.b.thaws === 0, `batch metrics: thaws a ${bm.a.thaws} / b ${bm.b.thaws}`);
  }

  // 3. Shatter the ice on an ultimate freeze.
  {
    const t = scriptedDuel('frost', 'wand');
    t.A.rage = RAGE_MAX;
    const T = t.clock.now + 2 * TICK_MS;
    const u = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name.toUpperCase(), T);
    const s = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, T + 500);
    resultOf(t, u.id);
    assert(t.B.frozenUntil === T + WEAPONS.frost.ult.freezeMs!, 'frost ultimate should freeze 2 s');
    const hp = t.B.hp;
    const r = resultOf(t, s.id);
    assert(r.thawed === true && t.B.frozenUntil === T + 500 && hp - t.B.hp === 180 && t.B.frostStacks === 0, 'thaw after an ultimate freeze');
  }

  // 4. v2.20: frost ultimate on a frozen victim: shatters first (80), then 200 and a fresh 2 s freeze.
  {
    const t = scriptedDuel('frost', 'wand');
    t.B.frozenUntil = t.clock.now + 2000;
    t.B.frozenBy = t.A.id;
    t.A.rage = RAGE_MAX;
    const u = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name.toUpperCase(), t.clock.now + 500);
    const hp = t.B.hp;
    const r = resultOf(t, u.id);
    assert(r.result === 'hit' && r.thawed === true && r.shatter === 80 && hp - t.B.hp === 280, 'frost ult on frozen: 80 + 200');
    assert(t.B.frozenUntil === t.clock.now + 2000 && r.victimFrozenUntil === t.clock.now + 2000, 'frost ult on frozen: re-frozen for 2 s');
    const ev = eventOf(t, u.id);
    assert(ev.thaw === true && ev.frozenUntil !== undefined && ev.dmg === 280, 'frost ult on frozen: thaw + frozenUntil in the event');
  }

  // 5. v2.20: wand on a frozen victim shatters the ice too (see 'frost: third stack freezes…' below for the other weapons).
  {
    const t = scriptedDuel('wand', 'wand');
    t.B.frozenUntil = t.clock.now + 2000;
    const s = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 500);
    const hp = t.B.hp;
    const r = resultOf(t, s.id);
    assert(r.result === 'hit' && r.thawed === true && r.shatter === 80 && hp - t.B.hp === WEAPONS.wand.power + 80, 'wand on frozen: thaw');
    assert(t.B.frozenUntil === t.clock.now, 'wand on frozen: thawed now');
  }

  // 6. Lethal thaw: 120 HP → dead, dmg 120 (100 + 20 shatter), credited to the shooter.
  {
    const t = scriptedDuel('frost', 'wand');
    t.B.frozenUntil = t.clock.now + 2000;
    t.B.hp = 120;
    const s = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 500);
    const r = resultOf(t, s.id);
    assert(r.thawed === true && r.shatter === 20, 'lethal thaw: shatter capped at 20');
    const ev = eventOf(t, s.id);
    assert(ev.dmg === 120 && ev.shatter === 20 && ev.thaw === true, `lethal thaw event: dmg 120, shatter 20 (got ${ev.dmg}/${ev.shatter})`);
    const d = t.room.events.find((e) => e.type === 'death');
    assert(d && d.type === 'death' && d.pid === t.B.id && d.by === t.A.id && d.cause === 'shot', 'thaw kill credited to the shooter');
    assert(!t.B.alive && t.B.hp === 0, 'B should be dead');
  }

  // 7. A human bot thawed by a frost bolt goes on typing within 1 s (not at the old freeze end).
  //    v2.23.1: one run on a fixed map, frozen mid-word (asserted) — between words it may be in a
  //    2.1–2.8 s idle stretch, which a thaw rightly does not cut short.
  withBotProfile('human', () => {
    const clock = { now: 31_000_000 };
    const room = new Room('bot-thaw', 'duel', words, clock.now, { ...NO_SINK, rng: fixedMap() });
    const ca = new FakeClient(clock);
    const [pa] = room.seat([{ client: ca, nick: 'A', weapon: 'frost' }], 0, clock.now);
    const bot = room.addBot(60, 'wand', clock.now, true);
    const b = room.getBot(bot.id) as unknown as BotInternals;
    room.handleReady(pa!, clock.now);
    while (room.phase !== 'playing') {
      clock.now += TICK_MS;
      room.tick(clock.now);
    }
    room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
    const A = room.getPlayer(pa!)!;
    const B = room.getPlayer(bot.id)!;
    const tick = () => {
      clock.now += TICK_MS;
      room.tick(clock.now);
      A.hp = PLAYER_MAX_HP;
      B.hp = PLAYER_MAX_HP;
      b.stayUntil = Infinity;
    };
    for (let i = 0; i < 40; i++) tick();
    for (let guard = 0; (b.buffer === '' || b.inFlight || B.teleportTo !== null) && guard < 200; guard++) tick();
    assert(b.buffer !== '' && !b.inFlight && B.teleportTo === null, 'fixture: the bot should be mid-word');
    // Freeze it in place (2 s), then thaw it 500 ms later.
    B.shieldUntil = 0;
    B.frozenUntil = clock.now + FROST_STACK_FREEZE_MS;
    for (let i = 0; i < 500 / TICK_MS; i++) tick();
    room.handleSubmit(A.id, room.islands[B.islandId]!.name, 0, clock.now);
    const sh = room.shots.at(-1)!;
    sh.arriveAt = clock.now + TICK_MS;
    tick();
    const thawedAt = clock.now;
    assert(ca.all('shotResult').some((r) => r.shotId === sh.id && r.thawed), 'bot should be thawed');
    const from = ca.log.length;
    let actedAt = 0;
    while (!actedAt && clock.now < thawedAt + 2000) {
      tick();
      if (
        ca.log
          .slice(from)
          .some(
            (l) =>
              (l.msg.t === 'typing' && l.msg.pid === B.id && l.msg.text !== '') ||
              (l.msg.t === 'shot' && l.msg.shot.pid === B.id) ||
              (l.msg.t === 'action' && l.msg.pid === B.id),
          )
      )
        actedAt = clock.now;
    }
    assert(actedAt && actedAt - thawedAt <= 1000, `thawed bot should act within 1 s (acted ${actedAt ? actedAt - thawedAt : -1} ms after)`);
    room.close();
  });

  // 7b. v2.24: every letter enters the buffer again, so a word typed past the end of the name is sent whole: a miss.
  {
    const t = scriptedDuel('wand', 'wand');
    const isl = t.room.islands[t.B.islandId]!;
    const n = isl.name;
    const shots = t.ca.all('shot').length;
    const misses = t.ca.all('miss').length;
    t.submit(t.A, n + 'es');
    assert(t.ca.all('shot').length === shots && t.ca.all('miss').length === misses + 1 && isl.name === n, `${n}es against ${n}: a miss, no rename`);
    t.room.close();
  }

  // 8. Mixed case matches no island (v2.14): saFFron / Saffron → miss without a stun; SAFFRON with full
  //    rage → ultimate; saffron → normal shot. Prefix matching follows the same rule.
  {
    const t = scriptedDuel('wand', 'wand');
    const isl = t.room.islands[t.B.islandId]!;
    let n = isl.name;
    assert(n.length >= 4, 'island names have at least 4 letters');
    assert(matchPrefix(isl, n.slice(0, 3), t.clock.now) && matchPrefix(isl, n.slice(0, 3).toUpperCase(), t.clock.now), 'lower / upper prefixes match');
    assert(!matchPrefix(isl, n.slice(0, 2) + n[2]!.toUpperCase(), t.clock.now), 'mixed-case prefix must not match');
    for (const mixed of [n.slice(0, 2) + n.slice(2, 4).toUpperCase() + n.slice(4), n[0]!.toUpperCase() + n.slice(1)]) {
      const shots = t.ca.all('shot').length;
      const misses = t.ca.all('miss').length;
      t.A.rage = RAGE_MAX;
      t.room.handleInput(t.A.id, mixed, 0, t.clock.now);
      t.submit(t.A, mixed);
      assert(t.ca.all('shot').length === shots && t.ca.all('miss').length === misses + 1, `${mixed}: should be a miss`);
      assert(t.A.input === '' && t.A.stunnedUntil <= t.clock.now && t.A.rage === RAGE_MAX && isl.name === n, `${mixed}: no stun, rage kept, no rename`);
      const sub = t.room.events.filter((e) => e.type === 'submit').at(-1);
      assert(sub && sub.type === 'submit' && sub.outcome === 'miss', `${mixed}: submit event outcome miss`);
      t.step(TICK_MS);
    }
    t.submit(t.A, n.toUpperCase());
    const u = t.ca.all('shot').at(-1);
    assert(u && u.shot.ult && u.shot.pid === t.A.id, 'CAPS with full rage: ultimate');
    n = isl.name;
    t.submit(t.A, n);
    const s = t.ca.all('shot').at(-1);
    assert(s && !s.shot.ult && s.shot.pid === t.A.id && s.shot.to === isl.id, 'lowercase: normal shot');
  }

  // 9. Fire ultimate scorch 1.5 s: still burning 1.4 s after the ring reaches an island, not at 1.6 s.
  {
    assert(WEAPONS.fire.ult.scorchMs === 1500 && WEAPONS.fire.ult.power === 220, 'fire ultimate constants');
    const t = scriptedDuel('fire', 'wand');
    t.A.rage = RAGE_MAX;
    const u = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name.toUpperCase(), t.clock.now + 2 * TICK_MS);
    resultOf(t, u.id);
    let checked = 0;
    for (const isl of t.room.islands) {
      if (isl.id === t.A.islandId) continue;
      const w = isl.scorches.find((x) => x.by === t.A.id);
      assert(w, `island ${isl.id} should be scorched by the fire ultimate`);
      assert(scorchHurts(isl, w.from + 1400, t.B.id) && !scorchHurts(isl, w.from + 1600, t.B.id), 'fire ult scorch should last 1.5 s');
      checked++;
    }
    assert(checked > 0, 'no island scorched');
  }

  console.log('v2.14 scenarios ok');
});

/**
 * v2.20 (spec §5): the third stack only freezes; any projectile shatters the ice (+80 credited to
 * whoever froze the victim, `thawBy`); `frozenBy`; no self-cast ultimate; the human bot drops an
 * ultimate word when its target leaves; stay budget median 3.4 s.
 */
test('frost: third stack freezes, any bolt shatters, frozenBy, ultimate retarget', () => {
  type Fire = { submit: (p: PlayerState, text: string) => void; ca: FakeClient };
  const fireAt = (t: Fire, p: PlayerState, text: string, at: number) => {
    const before = t.ca.all('shot').length;
    t.submit(p, text);
    // v2.31: the typed target's shot comes first (a vine ultimate's seeds follow it).
    const sh = t.ca.all('shot')[before]!.shot;
    assert(sh.pid === p.id, `${text}: no shot fired`);
    sh.arriveAt = at;
    return sh;
  };
  const resultOf = (t: Fire & { step: (ms: number) => void }, id: number) => {
    while (!t.ca.all('shotResult').some((r) => r.shotId === id)) t.step(TICK_MS);
    return t.ca.all('shotResult').find((r) => r.shotId === id)!;
  };
  const eventOf = (room: Room, id: number) => {
    const e = room.events.find((x) => x.type === 'shotResult' && x.shot === id);
    assert(e && e.type === 'shotResult', `no shotResult event for shot ${id}`);
    return e;
  };
  const metaOf = (room: Room, now: number) => (room as unknown as { matchMeta(now: number): MatchMeta }).matchMeta(now);

  // 1. Third stack: frozen 2 s, stacks 0, no shatter, only the bolt's 100; frozenBy = the shooter.
  {
    assert(FROST_SHATTER_DMG === 0, 'v2.20: FROST_SHATTER_DMG should be 0');
    const t = scriptedDuel('frost', 'wand');
    t.B.frostStacks = 2;
    t.B.frostDecayAt = t.clock.now + 60_000;
    const hp = t.B.hp;
    const sh = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 2 * TICK_MS);
    const r = resultOf(t, sh.id);
    assert(r.result === 'hit' && r.shatter === undefined && !r.thawed && hp - t.B.hp === 100, `third stack: 100 dmg, no shatter (lost ${hp - t.B.hp})`);
    assert(t.B.frozenUntil === t.clock.now + FROST_STACK_FREEZE_MS && t.B.frostStacks === 0 && t.B.frozenBy === t.A.id, 'third stack: frozen 2 s, 0 stacks, frozenBy A');
    // frozenBy clears when the freeze runs out.
    t.step(FROST_STACK_FREEZE_MS + TICK_MS);
    assert(t.B.frozenBy === null, 'frozenBy cleared after the freeze ran out');
  }

  // 2. Any normal bolt shatters the ice (wand / fire / frost): thaw now, +80, thaw + thawBy, no stack.
  // (docs/SPEC-star-staff.md: the star staff's stars leave after the gather, so the landing time forced here does not fit them;
  // docs/SPEC-wind-staff.md: nor a gust, which lands when its front passes and deals the damage of the distance)
  for (const w of WEAPON_IDS.filter((x) => !WEAPONS[x].burst && !WEAPONS[x].gust)) {
    const t = scriptedDuel(w, 'wand');
    t.B.frozenUntil = t.clock.now + 2000;
    t.B.frozenBy = t.A.id;
    const hp = t.B.hp;
    const sh = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 500);
    const score = t.A.score;
    const r = resultOf(t, sh.id);
    assert(r.result === 'hit' && r.thawed === true && r.shatter === FROST_THAW_SHATTER_DMG && r.thawBy === t.A.id, `${w}: thawed, shatter 80, thawBy A`);
    assert(hp - (r.victimHp ?? 0) === WEAPONS[w].power + 80, `${w}: bolt + 80 (lost ${hp - (r.victimHp ?? 0)})`);
    assert(t.B.frozenUntil === t.clock.now && t.B.frozenBy === null && t.B.frostStacks === 0, `${w}: thawed now, frozenBy null, no stack`);
    // scale-x10: a fire bolt's burn lands its first 3 HP in the same tick (6/s at 0.3 per tick did not yet).
    const burn = t.A.score - score - (WEAPONS[w].power + 80);
    assert(burn === 0 || (w === 'fire' && burn === (SCORCH_DPS * TICK_MS) / 1000), `${w}: 1v1 — the shooter (= freezer) scores both (+${burn})`);
    const ev = eventOf(t.room, sh.id);
    assert(ev.thaw === true && ev.thawBy === t.A.id && ev.shatter === 80 && ev.dmg === WEAPONS[w].power + 80, `${w}: event thaw / thawBy / shatter`);
  }
  // Shatter capped by the HP left after the bolt (wand dmg + 50 HP → shatter 50, dead).
  {
    const t = scriptedDuel('wand', 'wand');
    t.B.frozenUntil = t.clock.now + 2000;
    t.B.hp = WEAPONS.wand.power + 50;
    const sh = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 500);
    const r = resultOf(t, sh.id);
    assert(r.shatter === 50 && !t.B.alive && t.B.frozenBy === null, 'wand thaw: shatter capped at 50, dead, frozenBy cleared');
  }

  // 3. Ultimates on a frozen victim: shatter 80 first; frost 200 + a fresh 2 s freeze; fire 220 + scorch; wand 350.
  //    v2.39: vine 60 (the typed seed; its other seeds are tested in weapons/vine.test.ts). (Star staff, wind staff: as in 2.)
  for (const w of WEAPON_IDS.filter((x) => !WEAPONS[x].burst && !WEAPONS[x].gust)) {
    const t = scriptedDuel(w, 'wand');
    t.B.frozenUntil = t.clock.now + 2000;
    t.B.frozenBy = t.A.id;
    t.A.rage = RAGE_MAX;
    const hp = t.B.hp;
    const u = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name.toUpperCase(), t.clock.now + 500);
    const r = resultOf(t, u.id);
    const ultDmg = WEAPONS[w].ult.power!;
    assert(r.thawed === true && r.shatter === 80 && hp - (r.victimHp ?? 0) === ultDmg + 80, `${w} ult on frozen: 80 + ${ultDmg} (lost ${hp - (r.victimHp ?? 0)})`);
    if (w === 'frost') {
      assert(t.B.frozenUntil === t.clock.now + 2000 && r.victimFrozenUntil === t.clock.now + 2000 && t.B.frozenBy === t.A.id, 'frost ult: re-frozen 2 s by A');
      assert(t.room.events.some((e) => e.type === 'freeze' && e.cause === 'ult' && e.pid === t.B.id), 'frost ult: freeze event');
      // summarize: the thaw ends the old freeze, the new one runs 2 s.
      t.step(2000 + TICK_MS);
      const rb = summarize(t.room.events, metaOf(t.room, t.clock.now)).players.find((p) => p.pid === t.B.id)!;
      assert(rb.frozenMs >= 2000 && rb.frozenMs <= 2000 + 2 * TICK_MS && rb.thawsTaken === 1 && rb.frozenByUlt === 1, `summarize frost ult on frozen: frozenMs ${rb.frozenMs}`);
    } else {
      assert(t.B.frozenUntil === t.clock.now, `${w} ult: thawed`);
    }
    if (w === 'fire') assert(t.ca.all('scorch').some((m) => m.pid === t.A.id), 'fire ult on frozen: scorch as usual');
  }

  // 4. Scorch does not thaw; a shield-blocked bolt does not thaw.
  {
    const t = scriptedDuel('fire', 'wand');
    const sh = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 2 * TICK_MS);
    resultOf(t, sh.id);
    t.B.frozenUntil = t.clock.now + 1000;
    const until = t.B.frozenUntil;
    const hp = t.B.hp;
    t.step(500);
    assert(t.B.hp < hp && t.B.frozenUntil === until, 'scorch burns a frozen player without thawing');
    assert(!t.room.events.some((e) => e.type === 'shotResult' && e.thaw), 'scorch: no thaw');
  }
  {
    const t = scriptedDuel('wand', 'wand');
    t.submit(t.B, t.room.islands[t.B.islandId]!.name);
    assert(t.clock.now < t.B.shieldUntil, 'B should shield');
    t.B.frozenUntil = t.clock.now + 2000;
    const until = t.B.frozenUntil;
    const sh = fireAt(t, t.A, t.room.islands[t.B.islandId]!.name, t.clock.now + 2 * TICK_MS);
    const r = resultOf(t, sh.id);
    assert(r.result === 'blocked' && !r.thawed && t.B.frozenUntil === until, 'a blocked bolt does not thaw');
  }

  // 5. FFA: C (frost) freezes B; A (wand) shatters — the 80 (score, shatterDealt, thawsDealt, dmgDealt)
  //    goes to C, the bolt to A. Then the same after C left: thawBy still C's pid, C's row exists.
  for (const leaves of [false, true]) {
    const t = scriptedFfa(['wand', 'wand', 'frost']);
    const [A, B, C] = t.ps as [PlayerState, PlayerState, PlayerState];
    const ca = t.clients[0]!;
    const cc = t.clients[2]!;
    const ft = { submit: t.submit, ca: cc, step: t.step };
    B.frostStacks = 2;
    B.frostDecayAt = t.clock.now + 60_000;
    const f = fireAt(ft, C, t.room.islands[B.islandId]!.name, t.clock.now + 2 * TICK_MS);
    resultOf(ft, f.id);
    assert(B.frozenBy === C.id && B.frozenUntil > t.clock.now, 'FFA: B frozen by C');
    if (leaves) t.room.removePlayer(C.id, t.clock.now);
    const sA = A.score;
    const sC = C.score;
    const sh = fireAt({ submit: t.submit, ca }, A, t.room.islands[B.islandId]!.name, t.clock.now + 2 * TICK_MS);
    const r = resultOf({ submit: t.submit, ca, step: t.step }, sh.id);
    assert(r.thawed === true && r.thawBy === C.id && r.shatter === 80, `FFA${leaves ? ' (C left)' : ''}: thawBy C`);
    assert(A.score - sA === WEAPONS.wand.power, `FFA: A scores only the bolt (${A.score - sA})`);
    if (!leaves) assert(C.score - sC === 80, `FFA: C scores the shatter (${C.score - sC})`);
    const ev = eventOf(t.room, sh.id);
    assert(ev.thawBy === C.id && ev.pid === A.id, 'FFA event: thawBy C, shooter A');
    const recs = summarize(t.room.events, metaOf(t.room, t.clock.now)).players;
    const ra = recs.find((p) => p.pid === A.id)!;
    const rc = recs.find((p) => p.pid === C.id);
    assert(rc, 'FFA: the freezer keeps a summary row');
    assert(ra.shatterDealt === 0 && ra.thawsDealt === 0 && ra.dmgDealt === WEAPONS.wand.power, `FFA summarize: A ${ra.dmgDealt} / ${ra.shatterDealt}`);
    if (!leaves) assert(rc.shatterDealt === 80 && rc.thawsDealt === 1 && rc.dmgDealt === 100 + 80, `FFA summarize: C ${rc.dmgDealt} / ${rc.shatterDealt}`);
    t.room.close();
  }

  // 5b. frozenBy is cleared by death and stays null after the respawn (FFA).
  {
    const t = scriptedFfa(['wand', 'frost']);
    const [A, B] = t.ps as [PlayerState, PlayerState];
    A.frozenUntil = t.clock.now + 5000;
    A.frozenBy = B.id;
    A.hp = 1;
    const sh = fireAt({ submit: t.submit, ca: t.clients[1]! }, B, t.room.islands[A.islandId]!.name, t.clock.now + 2 * TICK_MS);
    resultOf({ submit: t.submit, ca: t.clients[1]!, step: t.step }, sh.id);
    assert(!A.alive && A.frozenBy === null, 'death clears frozenBy');
    while (!A.alive) t.step(TICK_MS);
    assert(A.frozenBy === null && A.frozenUntil === 0, 'respawn: not frozen, frozenBy null');
    t.room.close();
  }

  // 6. v2.37 self-cast: CAPS own island with full rage never hits anyone (no shot, nobody frozen or stunned, B's HP
  //    kept); rage spent.
  for (const w of WEAPON_IDS) {
    // v2.38: a marking ultimate (thunder) cast on my own island locks on to the opponent instead (v2.33.6 scenario 4).
    // v2.39: the vine self-cast sows a seed on every island (weapons/vine.test.ts).
    // docs/SPEC-star-staff.md: the starfall locks on like thunder (weapons/star.test.ts).
    if (WEAPONS[w].ult.markMs || WEAPONS[w].ult.seedAll || WEAPONS[w].ult.track) continue;
    const t = scriptedDuel(w, 'wand');
    t.A.rage = RAGE_MAX;
    const hpB = t.B.hp;
    t.submit(t.A, t.room.islands[t.A.islandId]!.name.toUpperCase());
    assert(!t.ca.all('feedback').some((m) => m.kind === 'ultOwnIsland') && t.room.shots.length === 0, `${w}: own island in CAPS → no feedback, no shot`);
    assert(t.A.rage === 0 && t.B.frozenUntil === 0 && t.B.stunnedUntil <= t.clock.now && !t.room.events.some((e) => e.type === 'freeze' || e.type === 'stun'), `${w}: nothing cast at anyone`);
    t.step(500);
    // (fire: B's island burns too — scenario in weapons/self-cast.test.ts)
    if (w !== 'fire') assert(t.B.hp === hpB, `${w}: self-cast took no HP from B`);
    assert(t.room.events.some((e) => e.type === 'selfUlt'), `${w}: selfUlt event`);
  }

  // 7. Events: schema 4; a hand-made shotResult with thawBy credits the shatter to thawBy, without
  //    it to the shooter (the pre-v2.20 reading).
  {
    assert(EVENT_SCHEMA >= 4, 'EVENT_SCHEMA should be at least 4');
    const t = scriptedFfa(['wand', 'wand', 'frost']);
    const [A, B, C] = t.ps as [PlayerState, PlayerState, PlayerState];
    const meta = metaOf(t.room, t.clock.now);
    const base: MatchEvent[] = [
      { t: 0, type: 'shot', pid: A.id, shot: 1, from: A.islandId, to: B.islandId, aimed: B.id, ult: false, weapon: 'wand', landAt: 100 },
      { t: 100, type: 'shotResult', shot: 1, pid: A.id, result: 'hit', victim: B.id, dmg: 23, shatter: 8, thaw: true },
    ] as MatchEvent[];
    const old = summarize(base, meta).players;
    assert(old.find((p) => p.pid === A.id)!.shatterDealt === 8 && old.find((p) => p.pid === A.id)!.dmgDealt === 23, 'no thawBy: the shooter gets it');
    (base[1] as Extract<MatchEvent, { type: 'shotResult' }>).thawBy = C.id;
    const neu = summarize(base, meta).players;
    const ra = neu.find((p) => p.pid === A.id)!;
    const rc = neu.find((p) => p.pid === C.id)!;
    assert(ra.dmgDealt === 15 && ra.shatterDealt === 0 && rc.dmgDealt === 8 && rc.shatterDealt === 8 && rc.thawsDealt === 1, 'thawBy: C gets the 8');
    assert(neu.find((p) => p.pid === B.id)!.shatterTaken === 8, 'victim shatterTaken unchanged');
    t.room.close();
  }

  // 8. Human bot: an ultimate word is dropped when its target leaves, and re-aimed at the new island (v2.33.4: when the
  //    body drops it, `ultDropChance`; forced to 1 here to test the drop itself).
  const ultDrop = BOT_PROFILES.human.body.ultDropChance;
  BOT_PROFILES.human.body.ultDropChance = 1;
  try {
    const t = botVsPassive(25, 'wand', 'human', fixedMap());
    const human = BOT_PROFILES.human;
    const b = t.b as unknown as BotInternals;
    // A long name so the bot is still typing when A has landed elsewhere. v2.23.1: put back between
    // words whenever a normal shot renamed it, so the ultimate is typed at the long name.
    const home = t.room.islands[t.A.islandId]!;
    const long = 'abcdefghijkl';
    t.B.rage = RAGE_MAX;
    let guard = 0;
    while (!(b.why === 'ult' && b.target?.id === home.id && b.word === long && b.buffer.length >= 1) && guard++ < 2000) {
      if (b.ultAt !== null) b.ultAt = Math.min(b.ultAt, t.clock.now);
      if (home.name !== long && b.buffer === '') {
        home.name = long;
        home.graceNames = [];
      }
      t.step(TICK_MS);
    }
    assert(b.why === 'ult' && b.target?.id === home.id && b.word === long, 'fixture: bot should be typing its ultimate at A\'s long name');
    // The rest of the word takes at least its letters at the bottom of Bot's ±30% jitter; A's
    // teleport plus the bot noticing it must fit inside.
    const restMin = (long.length - b.buffer.length) * 0.7 * (60_000 / (25 * 5) / human.body.burst);
    const dropMax = TELEPORT_DELAY_MS + TICK_MS + human.body.rttMs / 2 + human.body.perceiveMs[1] + 2 * TICK_MS;
    assert(restMin > dropMax, `fixture: the rest of the ultimate word (≥ ${Math.round(restMin)} ms) must outlast A's move + noticing it (${dropMax} ms)`);
    const dest = t.room.islands.find((i) => i.ownerId === null)!;
    t.room.handleSubmit(t.A.id, dest.name, 0, t.clock.now);
    t.step(TELEPORT_DELAY_MS + TICK_MS);
    assert(t.A.islandId === dest.id, 'A should have moved');
    const landedAt = t.clock.now;
    let dropped = 0;
    t.step(1500, () => {
      if (!dropped && b.target?.id !== home.id) dropped = t.clock.now;
    });
    assert(dropped && dropped - landedAt <= human.body.rttMs / 2 + human.body.perceiveMs[1] + 2 * TICK_MS, `ult word dropped ${dropped - landedAt} ms after A landed`);
    // v2.23.1: was 8 s — an idle stretch plus a long new name at 25 WPM can take longer.
    t.step(20_000);
    const ults = t.events.filter((e) => e.m.t === 'shot' && e.m.shot.pid === t.B.id && e.m.shot.ult);
    assert(ults.length >= 1, 'bot should fire its ultimate');
    assert(ults.every((e) => e.m.t === 'shot' && e.m.shot.to !== home.id), 'no ultimate at the island A left');
    console.log(`v2.20 bot: ult word dropped ${dropped - landedAt} ms after the target left, ultimate fired at the new island`);
    t.room.close();
  } finally {
    BOT_PROFILES.human.body.ultDropChance = ultDrop;
  }

  // 8b. logNormal() hits the profile's quantiles (the sampler's maths, on a seeded source; v2.23.1:
  //     the profile's own numbers are no longer pinned here).
  {
    const st = BOT_PROFILES.human.brain.stayMs!;
    const rng = seeded(3400);
    const xs = Array.from({ length: 20_000 }, () => logNormal(st, rng)).sort((x, y) => x - y);
    const q = (p: number) => xs[Math.floor(p * (xs.length - 1))]!;
    assert(
      Math.abs(q(0.5) - st.median) < 150 && Math.abs(q(0.1) - st.p10) < 100 && Math.abs(q(0.9) - st.p90) < 600,
      `stay quantiles ${q(0.1).toFixed(0)} / ${q(0.5).toFixed(0)} / ${q(0.9).toFixed(0)} vs ${st.p10} / ${st.median} / ${st.p90}`,
    );
  }
  console.log('v2.20 ok — third stack freezes only, any projectile shatters (thawBy), frozenBy, no ultSelf, ult retarget, logNormal quantiles');
});
