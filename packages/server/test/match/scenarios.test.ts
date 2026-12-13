/** Scripted rule scenarios: intent lock, CAPS without rage, ultimates, shields, frost stacks, renames, free actions. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FROST_STACK_DECAY_MS,
  FROST_STACK_FREEZE_MS,
  NAME_GRACE_MS,
  PLAYER_MAX_HP,
  RAGE_MAX,
  RAGE_ULT_BLOCKED,
  SHIELD_BREAK_INVULN_MS,
  SHIELD_MS,
  SCORCH_DPS,
  SCORCH_WAVE_SPEED,
  TICK_MS,
  WEAPONS,
  TELEPORT_DELAY_MS,
  TELEPORT_CHANNEL_PER_STACK_MS,
  FROST_SHATTER_DMG,
  liveGraceNames,
  scorchHurts,
  type PlayerState,
  type WeaponId,
} from '@typewizard/shared';
import { BOT_PROFILES } from '../../src/Bot.js';
import { Room } from '../../src/Room.js';
import { NO_SINK, scriptedDuel, scriptedFfa, withBotProfile, withFireUltScorch, wordMsMax, words } from '../support/duel.js';
import { FakeClient } from '../support/fake-client.js';
import { checkInvariants } from '../support/invariants.js';
import { fixedMap } from '../support/seed.js';

test('rule scenarios', () => {
  // 1. Intent lock: B teleports away while A types B's island → A's submit fires a missing shot.
  {
    const t = scriptedDuel('wand', 'wand');
    const old = t.room.islands[t.B.islandId]!;
    t.submit(t.B, t.emptyIsland().name);
    t.step(400);
    assert(t.B.islandId !== old.id && old.ownerId === null, 'B did not teleport');
    assert(old.vacatedBy === t.B.id, 'vacatedBy not set');
    const shotsBefore = t.ca.all('shot').length;
    t.submit(t.A, old.name);
    assert(t.A.teleportTo === null && t.A.islandId !== old.id, 'intent lock: A teleported instead of shooting');
    assert(t.ca.all('shot').length === shotsBefore + 1, 'intent lock: no shot fired');
    t.step(3000);
    assert(t.ca.all('shotResult').some((r) => r.result === 'dodged'), 'locked shot should be dodged');
    // After the lock expires the empty island is a teleport target again.
    t.submit(t.A, old.name);
    assert(t.A.teleportTo === old.id, 'expired intent lock should allow teleport');
  }

  // 2. CAPS = ultimate (v2.8): without full rage it is a miss (cleared, no stun since SPEC-caps-lock-hud) with `rageNotFull`
  // feedback, never a normal shot / teleport; with full rage it is the ultimate.
  {
    const t = scriptedDuel('wand', 'wand');
    const target = t.room.islands[t.B.islandId]!;
    t.A.rage = 50;
    const caps = target.name.toUpperCase();
    t.room.handleInput(t.A.id, caps, 0, t.clock.now);
    const shots = t.ca.all('shot').length;
    const misses = t.ca.all('miss').length;
    t.submit(t.A, caps);
    assert(t.ca.all('shot').length === shots, 'CAPS without full rage must not fire');
    assert(t.A.input === '' && t.A.stunnedUntil === 0, 'CAPS without full rage should clear, not stun');
    assert(t.ca.all('miss').length === misses + 1, 'CAPS without full rage should broadcast miss');
    assert(t.ca.all('feedback').at(-1)?.kind === 'rageNotFull' && t.cb.all('feedback').length === 0, 'expected private rageNotFull feedback');
    assert(t.A.rage === 50 && target.name === caps.toLowerCase(), 'rageNotFull must not touch rage or rename');
    // CAPS on an empty island without rage, right away: still rageNotFull, never a teleport.
    const fbs = t.ca.all('feedback').length;
    t.submit(t.A, t.emptyIsland().name.toUpperCase());
    assert(t.A.teleportTo === null && t.ca.all('feedback').length === fbs + 1 && t.ca.all('feedback').at(-1)?.kind === 'rageNotFull', 'CAPS empty island without rage must not teleport');
    t.A.rage = RAGE_MAX;
    t.step(500);
    assert(t.A.rage === RAGE_MAX, 'full rage should not decay');
    t.submit(t.A, target.name.toUpperCase());
    const s2 = t.ca.all('shot').at(-1);
    assert(s2 && s2.shot.ult && s2.shot.dmg === WEAPONS.wand.ult.power, 'CAPS with full rage should be the wand ultimate');
    assert((t.A.rage as number) === 0, 'ultimate should reset rage');
  }

  // 2a. A miss never stuns (v2.13.1 a typo, SPEC-caps-lock-hud CAPS without full rage): the next input and word
  //     are accepted at once; a miss leaves `stunnedUntil` alone, so it cannot cut a thunder stun short.
  {
    const t = scriptedDuel('wand', 'wand');
    const names = new Set(t.room.islands.map((i) => i.name));
    let junk = 'qzxjv';
    while (names.has(junk)) junk += 'q';
    t.room.handleInput(t.A.id, junk, 0, t.clock.now);
    const misses = t.ca.all('miss').length;
    t.submit(t.A, junk);
    const m = t.ca.all('miss').at(-1);
    assert(t.ca.all('miss').length === misses + 1 && m?.stunnedUntil === 0, 'miss should broadcast the unchanged stunnedUntil (0)');
    assert(t.A.input === '' && t.A.stunnedUntil <= t.clock.now, 'a plain miss must clear but not stun');
    t.clock.now += 50;
    t.room.handleInput(t.A.id, 'ab', 0, t.clock.now);
    assert(t.A.input === 'ab', 'input 50 ms after a miss should be accepted');
    t.room.handleInput(t.A.id, '', 0, t.clock.now);
    t.step(TICK_MS);

    // rageNotFull: no stun either; the next input and word go through at once.
    const target = t.room.islands[t.B.islandId]!;
    t.A.rage = 0;
    t.submit(t.A, target.name.toUpperCase());
    assert(t.A.stunnedUntil === 0 && t.ca.all('miss').at(-1)?.stunnedUntil === 0, 'rageNotFull must not stun');
    assert(t.ca.all('feedback').at(-1)?.kind === 'rageNotFull' && t.A.input === '', 'rageNotFull: feedback, buffer cleared');
    t.room.handleInput(t.A.id, 'ab', 0, t.clock.now);
    assert(t.A.input === 'ab', 'input right after rageNotFull should be accepted');
    t.submit(t.A, target.name);
    assert(t.ca.all('shot').length === 1, 'the word right after rageNotFull should fire');

    // A miss during a thunder stun (Room.miss called directly — a stunned submit is ignored) keeps its end.
    const u = scriptedDuel('wand', 'thunder');
    u.B.rage = RAGE_MAX;
    u.submit(u.B, u.room.islands[u.A.islandId]!.name.toUpperCase());
    u.land();
    const stun = u.A.stunnedUntil;
    assert(stun > u.clock.now, 'thunder ultimate should stun A');
    const room = u.room as unknown as { entries: Map<string, unknown>; miss(e: unknown, now: number): void };
    room.miss(room.entries.get(u.A.id), u.clock.now);
    assert(u.A.stunnedUntil === stun && u.ca.all('miss').at(-1)?.stunnedUntil === stun, 'a miss must not shorten a thunder stun');
  }

  // 2b. Fire ultimate at a plain empty island (v2.8): no direct damage, scorch everywhere but mine, rage 0.
  {
    const t = scriptedDuel('fire', 'wand');
    const empty = t.emptyIsland();
    t.A.rage = RAGE_MAX;
    t.submit(t.A, empty.name.toUpperCase());
    const ult = t.ca.all('shot').at(-1)?.shot;
    assert(ult && ult.ult && ult.to === empty.id && t.A.teleportTo === null, 'CAPS empty island with full rage should fire the ultimate');
    assert(t.A.rage === 0, 'ultimate at an empty island should reset rage');
    while (!t.ca.all('shotResult').some((r) => r.shotId === ult.id)) t.step(TICK_MS);
    assert(t.ca.all('shotResult').at(-1)?.result === 'dodged', 'ult at an empty island lands empty (dodged)');
    assert(t.B.hp === PLAYER_MAX_HP, 'ult at an empty island deals no direct damage');
    const sc = t.ca.all('scorch').at(-1);
    assert(sc && sc.items.length === t.room.islands.length - 1 && !sc.items.some((it) => it.islandId === t.A.islandId), 'empty-island fire ult should scorch every island but mine');
  }

  // 2c. Wand ultimate at an empty island: just a splash, rage 0.
  {
    const t = scriptedDuel('wand', 'wand');
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.emptyIsland().name.toUpperCase());
    const ult = t.ca.all('shot').at(-1)?.shot;
    assert(ult && ult.ult && t.A.rage === 0, 'wand CAPS empty island should fire the ultimate');
    t.land();
    assert(t.ca.all('shotResult').at(-1)?.result === 'dodged' && t.ca.all('scorch').length === 0, 'wand ult at an empty island: splash only');
  }

  // 2d. v2.37: CAPS on my own island with full rage is the ultimate cast on myself — frost: an empty ult (rage spent,
  //     buffer cleared, my island renamed, no shield, no freeze, no feedback).
  {
    const t = scriptedDuel('frost', 'wand');
    const own = t.room.islands[t.A.islandId]!;
    const caps = own.name.toUpperCase();
    t.A.rage = RAGE_MAX;
    t.room.handleInput(t.A.id, caps, 0, t.clock.now);
    t.submit(t.A, caps);
    assert(t.ca.all('feedback').length === 0 && t.ca.all('action').at(-1)?.kind === 'ult', 'CAPS own island: a self-cast ult, no feedback');
    assert(t.A.shieldUntil <= t.clock.now && t.A.rage === 0 && t.A.input === '', 'CAPS own island: no shield, rage spent, buffer cleared');
    assert(t.A.stunnedUntil <= t.clock.now && own.name !== caps.toLowerCase() && t.room.shots.length === 0, 'CAPS own island: no stun, renamed, no shot');
    assert(t.room.events.some((e) => e.type === 'selfUlt' && e.pid === t.A.id && e.island === own.id), 'selfUlt event');
  }

  // 2e. CAPS empty island: judged as an ultimate, never a teleport.
  {
    const t = scriptedDuel('wand', 'wand');
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.emptyIsland().name.toUpperCase());
    assert(t.ca.all('shot').at(-1)?.shot.ult === true && t.ca.all('feedback').length === 0, 'CAPS empty island should fire the ultimate');
    t.A.rage = 10;
    t.submit(t.A, t.emptyIsland().name.toUpperCase());
    assert(t.ca.all('feedback').at(-1)?.kind === 'rageNotFull', 'CAPS under a teleport lock without rage → rageNotFull');
  }

  // 3. Shooting under a shield is allowed (v2.6) and keeps the shield; refused shield keeps the buffer.
  {
    const t = scriptedDuel('fire', 'wand');
    const target = t.room.islands[t.B.islandId]!;
    const own = t.room.islands[t.A.islandId]!.name;
    t.submit(t.A, own);
    const until = t.A.shieldUntil;
    assert(until === t.clock.now + SHIELD_MS, `shield should last ${SHIELD_MS} ms`);
    const shots = t.ca.all('shot').length;
    t.submit(t.A, target.name);
    assert(t.ca.all('shot').length === shots + 1, 'shooting under a shield should be allowed');
    assert(t.A.shieldUntil === until, 'shooting must not drop the shield');
    t.step(2000);
    // Raising the shield renamed my island (v2.7); type its current name.
    const own2 = t.room.islands[t.A.islandId]!.name;
    assert(own2 !== own, 'raising the shield should rename my island');
    t.room.handleInput(t.A.id, own2, 0, t.clock.now);
    t.submit(t.A, own2);
    assert(t.ca.all('feedback').at(-1)?.kind === 'shieldCd', 'expected shield cooldown feedback');
    assert(t.A.input === own2, 'feedback should not clear the buffer');
    assert(t.room.islands[t.A.islandId]!.name === own2, 'a refused shield must not rename');
    assert(t.A.stunnedUntil <= t.clock.now, 'feedback should not stun');
    assert(t.cb.all('feedback').length === 0, 'feedback leaked to the other player');
  }

  // 3d. One-hit shield: the first block breaks it; 0.5 s invulnerability (v2.11); the next shot after that hits.
  {
    const t = scriptedDuel('wand', 'wand');
    const target = t.room.islands[t.B.islandId]!;
    t.submit(t.B, t.room.islands[t.B.islandId]!.name);
    t.submit(t.A, target.name);
    const s1 = t.ca.all('shot').at(-1)!.shot;
    t.step(TICK_MS * 3);
    t.submit(t.A, target.name); // lands ~150 ms after the first: inside the invulnerability window
    const s2 = t.ca.all('shot').at(-1)!.shot;
    while (!t.ca.all('shotResult').some((r) => r.shotId === s1.id)) t.step(TICK_MS);
    const r1 = t.ca.all('shotResult').find((r) => r.shotId === s1.id)!;
    const brokeAt = s1.arriveAt; // SPEC-tick-order §2.2: the window counts from the arrival, not the tick
    assert(r1.result === 'blocked' && r1.shieldBroken && t.B.shieldBroken, 'first shot should break the shield');
    assert(t.B.shieldUntil === brokeAt + SHIELD_BREAK_INVULN_MS && r1.victimShieldUntil === t.B.shieldUntil, 'break should leave a 0.5 s window');
    while (!t.ca.all('shotResult').some((r) => r.shotId === s2.id)) t.step(TICK_MS);
    assert(t.ca.all('shotResult').find((r) => r.shotId === s2.id)!.result === 'blocked', 'shot inside the invulnerability window should be blocked');
    assert(t.B.shieldUntil === brokeAt + SHIELD_BREAK_INVULN_MS, 'invulnerability must not be extended');
    t.step(SHIELD_BREAK_INVULN_MS);
    const hp = t.B.hp;
    t.submit(t.A, target.name);
    t.step(3000);
    assert(t.ca.all('shotResult').at(-1)?.result === 'hit' && t.B.hp === hp - WEAPONS.wand.power, 'shot after the window should hit');
  }

  // 3d'. v2.11: a shot landing 0.45 s after the break is blocked, one landing 0.6 s after it hits.
  {
    const t = scriptedDuel('wand', 'wand');
    const target = t.room.islands[t.B.islandId]!;
    t.submit(t.B, target.name);
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const s1 = t.ca.all('shot').at(-1)!.shot;
    const flight = s1.arriveAt - s1.launchAt;
    // Same island pair → same flight time: launch offsets equal landing offsets.
    t.step(450);
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const s2 = t.ca.all('shot').at(-1)!.shot;
    t.step(150);
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const s3 = t.ca.all('shot').at(-1)!.shot;
    assert(s2.arriveAt - s2.launchAt === flight && s3.arriveAt - s3.launchAt === flight, 'flight times differ');
    t.land();
    const res = (id: number) => t.ca.all('shotResult').find((r) => r.shotId === id)?.result;
    // Landings resolve on the next tick; equal flight times keep the offsets exact.
    const r1 = t.ca.all('shotResult').find((r) => r.shotId === s1.id)!;
    assert(res(s1.id) === 'blocked' && r1.shieldBroken, 'first shot breaks the shield');
    const brokeAt = r1.victimShieldUntil! - SHIELD_BREAK_INVULN_MS;
    assert(brokeAt >= s1.arriveAt && brokeAt < s1.arriveAt + TICK_MS, 'break at the landing tick');
    assert(s2.arriveAt - s1.arriveAt === 450 && res(s2.id) === 'blocked', `0.45 s after the break should be blocked (${res(s2.id)})`);
    assert(s3.arriveAt - s1.arriveAt === 600 && res(s3.id) === 'hit', `0.6 s after the break should hit (${res(s3.id)})`);
  }

  // 3e. Blocking an ultimate gives the defender rage.
  {
    const t = scriptedDuel('wand', 'wand');
    t.submit(t.B, t.room.islands[t.B.islandId]!.name);
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    const rage = t.B.rage;
    t.land(); // v2.34.2: the ult may fly > 1200 ms on a wide layout; wait for it to land (the shield outlasts it)
    const r = t.ca.all('shotResult').at(-1);
    assert(r && r.result === 'blocked' && t.B.hp === PLAYER_MAX_HP, 'ultimate should be blocked');
    assert(t.B.rage >= rage + RAGE_ULT_BLOCKED - 1 && r.victimRage !== undefined, `blocking an ult should give +${RAGE_ULT_BLOCKED} rage`);
  }

  // 4e. Frost stacks: three hits → frozen 2 s (v2.13), submits refused, stacks 0.
  {
    const t = scriptedDuel('frost', 'wand');
    const target = () => t.room.islands[t.B.islandId]!.name;
    for (let k = 1; k <= 2; k++) {
      t.submit(t.A, target());
      t.land();
      assert(t.B.frostStacks === k, `expected ${k} frost stacks, got ${t.B.frostStacks}`);
      assert(t.ca.all('shotResult').at(-1)?.victimFrostStacks === k, 'shotResult should carry victimFrostStacks');
    }
    t.submit(t.A, target());
    const frozeAt = t.ca.all('shot').at(-1)!.shot.arriveAt; // SPEC-tick-order §2.2: the freeze counts from the arrival
    while (!(t.B.frozenUntil > t.clock.now)) t.step(TICK_MS);
    assert(t.B.frostStacks === 0 && t.ca.all('shotResult').at(-1)?.victimFrostStacks === 0, 'freeze should clear the stacks');
    assert(t.B.frozenUntil === frozeAt + FROST_STACK_FREEZE_MS, 'stack freeze should last 2 s');
    assert(t.cb.all('freeze').at(-1)?.pids[0] === t.B.id, 'stack freeze should broadcast freeze');
    const acts = t.cb.all('action').length + t.cb.all('shot').length;
    t.submit(t.B, t.emptyIsland().name);
    t.submit(t.B, t.room.islands[t.A.islandId]!.name);
    assert(t.cb.all('action').length + t.cb.all('shot').length === acts && t.cb.all('feedback').at(-1)?.kind === 'frozen', 'frozen submits should be refused');
    t.step(FROST_STACK_FREEZE_MS + TICK_MS);
    t.submit(t.B, t.emptyIsland().name);
    assert(t.B.teleportTo !== null, 'should act again after the stack freeze');
  }

  // 4f. v2.9: two stacks then a teleport → still 2 stacks, decay timer untouched, no frost event.
  {
    const t = scriptedDuel('frost', 'wand');
    for (let k = 0; k < 2; k++) {
      t.submit(t.A, t.room.islands[t.B.islandId]!.name);
      t.land();
    }
    assert(t.B.frostStacks === 2, 'expected 2 stacks');
    const decayAt = t.B.frostDecayAt;
    const frostEvents = t.ca.all('frost').length;
    t.submit(t.B, t.emptyIsland().name);
    assert(t.B.teleportTo !== null, 'teleport should start');
    assert(t.B.frostStacks === 2 && t.B.frostDecayAt === decayAt, 'teleport must not shed a stack or reset the decay timer');
    assert(t.ca.all('frost').length === frostEvents, 'teleport take-off must not broadcast frost');
    t.step(TELEPORT_DELAY_MS + 2 * TELEPORT_CHANNEL_PER_STACK_MS + TICK_MS);
    assert(t.B.teleportTo === null && t.B.frostStacks === 2, 'stacks should survive the landing');
  }

  // 4g. Decay: two stacks, 8 s (v2.13) → 1, another 8 s → 0.
  {
    const t = scriptedDuel('frost', 'wand');
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    t.step(1300);
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    while (t.B.frostStacks < 2) t.step(TICK_MS);
    t.step(FROST_STACK_DECAY_MS - 100);
    assert(t.B.frostStacks === 2, 'stack decayed too early');
    t.step(200);
    assert(t.B.frostStacks === 1 && t.ca.all('frost').at(-1)?.stacks === 1, 'expected 1 stack after 8 s');
    t.step(FROST_STACK_DECAY_MS);
    assert(t.B.frostStacks === 0 && t.ca.all('frost').at(-1)?.stacks === 0, 'expected 0 stacks after 16 s');
  }

  // 4h. A shield block adds no stack; an ultimate hit clears the stacks.
  {
    const t = scriptedDuel('frost', 'wand', fixedMap());
    for (let k = 0; k < 2; k++) {
      t.submit(t.A, t.room.islands[t.B.islandId]!.name);
      t.land();
    }
    const decayAt = t.B.frostDecayAt;
    // v2.20: raise the shield just before the bolt lands.
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const third = t.ca.all('shot').at(-1)!.shot;
    while (t.clock.now < third.arriveAt - 300) t.step(TICK_MS);
    t.submit(t.B, t.room.islands[t.B.islandId]!.name);
    assert(t.clock.now < t.B.shieldUntil, 'B should shield');
    assert(third.arriveAt < t.B.shieldUntil, `fixture: the bolt must land inside the ${SHIELD_MS} ms shield (lands ${third.arriveAt - t.clock.now} ms after it went up)`);
    t.land();
    assert(t.ca.all('shotResult').at(-1)?.result === 'blocked', 'third bolt should be blocked');
    assert(t.B.frostStacks === 2 && t.B.frostDecayAt === decayAt && t.B.frozenUntil <= t.clock.now, 'block must not add or reset stacks');
    t.step(SHIELD_BREAK_INVULN_MS + TICK_MS);
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    t.land(); // v2.23.1: was step(1500), shorter than some flights
    assert(t.ca.all('shotResult').at(-1)?.result === 'hit' && t.B.frostStacks === 0, 'ultimate hit should clear the stacks');
    assert(t.B.frozenUntil > t.clock.now, 'ultimate should freeze');
  }

  // 4i. v2.13: a hit during the teleport channel adds a stack (it does not lengthen that channel).
  {
    const t = scriptedDuel('frost', 'wand');
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const sh = t.ca.all('shot').at(-1)!.shot;
    while (t.clock.now < sh.arriveAt - 120) t.step(TICK_MS);
    t.submit(t.B, t.emptyIsland().name);
    const landAt = t.B.teleportAt;
    while (!t.ca.all('shotResult').some((r) => r.shotId === sh.id)) t.step(TICK_MS);
    assert(t.ca.all('shotResult').at(-1)?.result === 'hit' && t.B.frostStacks === 1, 'hit during teleport channel should add a stack');
    assert(t.B.teleportTo === null || t.B.teleportAt === landAt, 'a mid-channel stack must not lengthen the channel');
  }

  // 4. v2.13: no teleport lock — teleport right after a frost hit lands.
  {
    const t = scriptedDuel('frost', 'wand');
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const sh = t.ca.all('shot').at(-1)!.shot;
    while (!t.ca.all('shotResult').some((r) => r.shotId === sh.id)) t.step(TICK_MS);
    assert(t.ca.all('shotResult').at(-1)?.result === 'hit' && t.B.frostStacks === 1, 'frost bolt should hit');
    const dest = t.emptyIsland();
    t.submit(t.B, dest.name);
    assert(t.B.teleportTo === dest.id && t.cb.all('feedback').length === 0, 'teleport right after a frost hit should start');
    t.step(TELEPORT_DELAY_MS + TELEPORT_CHANNEL_PER_STACK_MS + TICK_MS);
    assert(t.B.islandId === dest.id, 'teleport after a frost hit should land');
  }

  // 4j. v2.13: channel length = 300 ms + 300 ms per frost stack at submit.
  for (const stacks of [0, 1, 2]) {
    const t = scriptedDuel('wand', 'wand');
    t.A.frostStacks = stacks;
    t.A.frostDecayAt = stacks ? t.clock.now + 60_000 : 0;
    const dest = t.emptyIsland();
    t.submit(t.A, dest.name);
    const want = TELEPORT_DELAY_MS + stacks * TELEPORT_CHANNEL_PER_STACK_MS;
    assert(want === [300, 600, 900][stacks], 'channel constants changed');
    assert(t.A.teleportAt - t.clock.now === want, `channel with ${stacks} stacks should be ${want} ms, got ${t.A.teleportAt - t.clock.now}`);
    const begin = t.cb.all('action').find((m) => m.kind === 'teleportBegin');
    assert(begin && begin.at === t.A.teleportAt, 'teleportBegin.at should be the landing time');
    const ev = t.room.events.find((e) => e.type === 'teleport');
    assert(ev && ev.type === 'teleport' && ev.landAt - ev.t === want, 'teleport event landAt should match');
    t.step(want - TICK_MS);
    assert(t.A.teleportTo === dest.id, `landed before ${want} ms`);
    t.step(TICK_MS);
    assert(t.A.teleportTo === null && t.A.islandId === dest.id, `should land at ${want} ms`);
  }

  // 4k. v2.13: third stack mid-channel → frozen 2 s, teleport cancelled (v2.20: 10 only, no shatter).
  {
    const t = scriptedDuel('frost', 'wand');
    t.B.frostStacks = 2;
    t.B.frostDecayAt = t.clock.now + 60_000;
    const from = t.B.islandId;
    t.submit(t.A, t.room.islands[from]!.name);
    const sh = t.ca.all('shot').at(-1)!.shot;
    // B starts its 900 ms channel so the bolt lands ~500 ms into it.
    while (t.clock.now < sh.arriveAt - 500) t.step(TICK_MS);
    const dest = t.emptyIsland();
    const destName = dest.name;
    t.room.handleInput(t.B.id, 'ab', 0, t.clock.now);
    t.submit(t.B, destName);
    assert(t.B.teleportTo === dest.id && t.B.teleportAt - t.clock.now === 900, 'B should channel 900 ms');
    const newName = dest.name;
    assert(newName !== destName, 'destination renamed at submit');
    t.room.handleInput(t.B.id, 'xy', 0, t.clock.now);
    const hp = t.B.hp;
    while (!t.ca.all('shotResult').some((r) => r.shotId === sh.id)) t.step(TICK_MS);
    const res = t.ca.all('shotResult').find((r) => r.shotId === sh.id)!;
    assert(res.result === 'hit' && res.shatter === undefined && !res.thawed, 'v2.20: the third stack has no shatter');
    assert(t.B.hp === hp - WEAPONS.frost.power, `B should lose only the bolt's 100 (lost ${hp - t.B.hp})`);
    assert(FROST_SHATTER_DMG === 0 && WEAPONS.frost.power === 100 && FROST_STACK_FREEZE_MS === 2000, 'frost constants changed');
    assert(t.B.frostStacks === 0 && t.B.frozenBy === t.A.id, 'third stack: stacks cleared, frozenBy = the shooter');
    assert(t.B.frozenUntil === sh.arriveAt + FROST_STACK_FREEZE_MS, 'stack freeze should last 2 s');
    assert(t.B.teleportTo === null && t.B.islandId === from && t.room.islands[from]!.ownerId === t.B.id, 'cancelled teleport: B stays');
    assert(t.B.input === '' && t.cb.all('typing').at(-1)?.text === '', 'cancel should clear the buffer');
    const cancel = t.ca.all('action').find((m) => m.kind === 'teleportCancel');
    assert(cancel && cancel.pid === t.B.id && cancel.from === from && cancel.to === dest.id, 'teleportCancel action');
    const ev = t.room.events.filter((e) => e.type === 'teleportCancel');
    assert(ev.length === 1 && ev[0]!.type === 'teleportCancel' && ev[0]!.cause === 'stacks' && ev[0]!.by === t.A.id, 'teleportCancel event');
    const sr = t.room.events.find((e) => e.type === 'shotResult' && e.shot === sh.id);
    assert(sr && sr.type === 'shotResult' && sr.dmg === 100 && sr.shatter === undefined && sr.stacks === 0, 'event: dmg 100, no shatter, stacks 0');
    t.step(1000);
    assert(!t.room.events.some((e) => e.type === 'land' && e.pid === t.B.id), 'no land after a cancel');
    assert(dest.name === newName && dest.ownerId === null && t.B.islandId === from, 'destination keeps its new name, nobody lands');
    t.step(FROST_STACK_FREEZE_MS);
    t.submit(t.B, t.emptyIsland().name);
    assert(t.B.teleportTo !== null && t.B.teleportAt - t.clock.now === TELEPORT_DELAY_MS, 'B teleports again (0 stacks) after the freeze');
  }

  // 4l. v2.13: frost ultimate mid-channel → 200 dmg, frozen 2 s, cancelled, stacks cleared.
  {
    const t = scriptedDuel('frost', 'wand');
    t.B.frostStacks = 1;
    t.B.frostDecayAt = t.clock.now + 60_000;
    const from = t.B.islandId;
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[from]!.name.toUpperCase());
    const sh = t.ca.all('shot').at(-1)!.shot;
    while (t.clock.now < sh.arriveAt - 400) t.step(TICK_MS);
    t.submit(t.B, t.emptyIsland().name);
    assert(t.B.teleportAt - t.clock.now === 600, 'B should channel 600 ms with one stack');
    const hp = t.B.hp;
    while (!t.ca.all('shotResult').some((r) => r.shotId === sh.id)) t.step(TICK_MS);
    const res = t.ca.all('shotResult').find((r) => r.shotId === sh.id)!;
    assert(res.result === 'hit' && res.shatter === undefined && t.B.hp === hp - 200 && WEAPONS.frost.ult.power === 200, 'frost ult: 200 dmg, no shatter');
    assert(t.B.frozenUntil === sh.arriveAt + 2000 && t.B.frostStacks === 0, 'frost ult: frozen 2 s, stacks cleared');
    assert(t.B.teleportTo === null && t.B.islandId === from, 'frost ult cancels the channel');
    const ev = t.room.events.find((e) => e.type === 'teleportCancel');
    assert(ev && ev.type === 'teleportCancel' && ev.cause === 'ult' && ev.by === t.A.id, 'teleportCancel cause ult');
    assert(t.ca.all('action').some((m) => m.kind === 'teleportCancel' && m.pid === t.B.id), 'teleportCancel broadcast');
  }

  // 4m. v2.13 lethal shatter → v2.20: the third stack deals only the bolt — 150 HP survives with 50
  //     (frozen), 100 HP dies to the bolt itself (dmg 100, no shatter, credited to the shooter).
  for (const [hp0, dies] of [[150, false], [100, true]] as const) {
    const t = scriptedDuel('frost', 'wand');
    t.B.frostStacks = 2;
    t.B.frostDecayAt = t.clock.now + 60_000;
    t.B.hp = hp0;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    t.land();
    const sr = t.room.events.find((e) => e.type === 'shotResult' && e.result === 'hit');
    assert(sr && sr.type === 'shotResult' && sr.dmg === 100 && sr.shatter === undefined, `third stack at ${hp0} HP: dmg 100, no shatter`);
    const d = t.room.events.find((e) => e.type === 'death');
    if (dies) {
      assert(d && d.type === 'death' && d.pid === t.B.id && d.by === t.A.id && d.cause === 'shot', 'third-stack kill credited to the shooter');
      assert(!t.B.alive && t.B.hp === 0 && t.B.frozenBy === null, 'B should be dead (frozenBy cleared)');
    } else {
      assert(!d && t.B.alive && t.B.hp === 50 && t.B.frozenUntil > t.clock.now, 'B should survive with 50 HP, frozen');
    }
  }

  // 4n. v2.13: decay 8 s — third bolt landing 7.9 s after the second freezes; 8.1 s → 1 + 1 stacks.
  for (const [gap, freezes] of [[7900, true], [8100, false]] as const) {
    const t = scriptedDuel('frost', 'wand');
    assert(FROST_STACK_DECAY_MS === 8000, 'decay should be 8 s');
    t.B.frostStacks = 2;
    const secondAt = t.clock.now;
    t.B.frostDecayAt = secondAt + FROST_STACK_DECAY_MS;
    t.step(gap - 1000);
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const sh = t.ca.all('shot').at(-1)!.shot;
    // Pin the landing to exactly `gap` after the second stack.
    sh.arriveAt = secondAt + gap;
    while (!t.ca.all('shotResult').some((r) => r.shotId === sh.id)) t.step(TICK_MS);
    if (freezes) assert(t.B.frozenUntil > t.clock.now && t.B.frostStacks === 0, `bolt at +${gap} ms should freeze`);
    else assert(t.B.frozenUntil <= t.clock.now && t.B.frostStacks === 2, `bolt at +${gap} ms: decayed to 1, then +1 = 2 (got ${t.B.frostStacks})`);
  }

  // 4o. v2.13: fire hit scorches 1.5 s — still burning at 1.4 s, not at 1.6 s.
  {
    const t = scriptedDuel('fire', 'wand');
    assert(WEAPONS.fire.power === 110 && WEAPONS.fire.onHit.scorchMs === 1500, 'fire constants changed');
    t.submit(t.A, t.room.islands[t.B.islandId]!.name);
    const sh = t.ca.all('shot').at(-1)!.shot;
    while (!t.ca.all('shotResult').some((r) => r.shotId === sh.id)) t.step(TICK_MS);
    const hitAt = t.clock.now;
    const isl = t.room.islands[t.B.islandId]!;
    // scale-x10: 60/s is 3 whole HP per tick, so the burn shows from the landing tick on (6/s at 0.3 per tick did not yet).
    const burn1 = (SCORCH_DPS * TICK_MS) / 1000;
    assert(t.B.hp === PLAYER_MAX_HP - WEAPONS.fire.power || t.B.hp === PLAYER_MAX_HP - WEAPONS.fire.power - burn1, `fire bolt deals its dmg (hp ${t.B.hp})`);
    assert(scorchHurts(isl, hitAt + 1400, t.B.id) && !scorchHurts(isl, hitAt + 1600, t.B.id), 'scorch should last 1.5 s');
    while (t.clock.now < hitAt + 1600) t.step(TICK_MS);
    const hp16 = t.B.hp;
    assert(hp16 <= PLAYER_MAX_HP - WEAPONS.fire.power - 80, `scorch should burn ~90 HP in 1.5 s (hp ${hp16})`);
    t.step(500);
    assert(t.B.hp === hp16, 'not burning after 1.6 s');
  }

  // 4b. Frost ultimate (v2.2): a CAPS enemy-island projectile; a hit freezes and teleport-locks the victim for 2 s.
  {
    const t = scriptedDuel('frost', 'wand');
    const freezeMs = WEAPONS.frost.ult.freezeMs!;
    t.A.rage = RAGE_MAX;
    const hpB = t.B.hp;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    const ultShot = t.ca.all('shot').at(-1);
    assert(ultShot && ultShot.shot.ult && ultShot.shot.dmg === WEAPONS.frost.ult.power, 'frost ultimate should be a projectile');
    assert(t.A.rage === 0, 'frost ultimate should reset rage');
    assert(t.B.frozenUntil <= t.clock.now, 'frost ultimate must not freeze before landing');
    // Step tick by tick until it lands so the landing time is known exactly.
    let landedAt = 0;
    while (!landedAt) {
      t.step(TICK_MS);
      if (t.ca.all('shotResult').some((r) => r.shotId === ultShot.shot.id)) landedAt = t.clock.now;
    }
    const res = t.ca.all('shotResult').find((r) => r.shotId === ultShot.shot.id)!;
    assert(res.result === 'hit' && t.B.hp === hpB - WEAPONS.frost.ult.power, 'frost ultimate should hit for its dmg');
    assert(Math.abs(t.B.frozenUntil - (landedAt + freezeMs)) <= TICK_MS, `frozenUntil should be ~now+${freezeMs}`);
    assert(res.victimFrozenUntil === t.B.frozenUntil, 'shotResult should carry victimFrozenUntil');
    const fr = t.cb.all('freeze').at(-1);
    assert(fr && fr.pids.length === 1 && fr.pids[0] === t.B.id && fr.byPid === t.A.id, 'freeze event should name only the victim');
    // Frozen: typing and submitting are ignored, buffer kept.
    const kept = t.B.input;
    t.room.handleInput(t.B.id, 'abc', 0, t.clock.now);
    assert(t.B.input === kept, 'frozen player should not type');
    const shotsBefore = t.cb.all('shot').length;
    const tpBefore = t.cb.all('action').length;
    t.submit(t.B, t.room.islands[t.A.islandId]!.name);
    t.submit(t.B, t.emptyIsland().name);
    assert(t.cb.all('shot').length === shotsBefore && t.cb.all('action').length === tpBefore, 'frozen submit should be ignored');
    assert(t.B.teleportTo === null, 'frozen player teleported');
    // Recovers after 2 s.
    t.step(freezeMs + TICK_MS);
    t.submit(t.B, t.emptyIsland().name);
    assert(t.B.teleportTo !== null, 'player should teleport again after the freeze');
  }

  // 4c. Frost ultimate blocked by a shield: no freeze, no lock.
  {
    const t = scriptedDuel('frost', 'wand');
    t.B.shieldUntil = t.clock.now + 10_000;
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    t.step(3000);
    assert(t.ca.all('shotResult').at(-1)?.result === 'blocked', 'shielded frost ultimate should be blocked');
    assert(t.B.frozenUntil === 0, 'blocked frost ultimate must not freeze');
    assert(t.ca.all('freeze').length === 0, 'blocked frost ultimate must not broadcast freeze');
  }

  // 4d. FFA: the frost ultimate freezes only the player it hits.
  {
    const clock = { now: 2_500_000 };
    const room = new Room('script-ffa', 'ffa', words, clock.now, NO_SINK);
    const clients = [0, 1, 2, 3].map(() => new FakeClient(clock));
    const pids = room.seat(
      clients.map((client, i) => ({ client, nick: `P${i}`, weapon: (i === 0 ? 'frost' : 'wand') as WeaponId })),
      0,
      clock.now,
    );
    while (room.phase !== 'playing') {
      clock.now += TICK_MS;
      room.tick(clock.now);
    }
    const [A, V, O1, O2] = pids.map((p) => room.getPlayer(p)!);
    A!.rage = RAGE_MAX;
    room.handleSubmit(A!.id, room.islands[V!.islandId]!.name.toUpperCase(), 0, clock.now);
    for (let i = 0; i < 3000 / TICK_MS; i++) {
      clock.now += TICK_MS;
      room.tick(clock.now);
    }
    assert(V!.frozenUntil > 0 && V!.hp < PLAYER_MAX_HP, 'FFA: victim should be frozen');
    assert(O1!.frozenUntil === 0 && O2!.frozenUntil === 0 && A!.frozenUntil === 0, 'FFA: only the victim may be frozen');
    room.close();
  }
  // 3b. Teleport is free and has no cooldown: three in a row, none refused.
  {
    const t = scriptedDuel('wand', 'wand');
    for (let k = 0; k < 3; k++) {
      const dest = t.emptyIsland();
      const fb = t.ca.all('feedback').length;
      t.submit(t.A, dest.name);
      assert(t.A.teleportTo === dest.id, `teleport ${k + 1} was refused`);
      assert(t.ca.all('feedback').length === fb, `teleport ${k + 1} got feedback`);
      t.step(400);
      assert(t.A.islandId === dest.id && t.A.teleportTo === null, `teleport ${k + 1} did not land`);
    }
  }

  // 3c. Shooting costs nothing: back-to-back shots are all accepted and leave the shooter unchanged.
  {
    const t = scriptedDuel('fire', 'wand');
    const target = t.room.islands[t.B.islandId]!;
    const before = JSON.stringify({ ...t.A, input: '' });
    for (let k = 0; k < 12; k++) t.submit(t.A, target.name);
    assert(t.ca.all('shot').filter((m) => m.shot.pid === t.A.id).length === 12, 'some back-to-back shots were refused');
    assert(t.ca.all('feedback').length === 0, 'shooting produced feedback');
    assert(JSON.stringify({ ...t.A, input: '' }) === before, 'shooting changed the shooter state');
  }

  // 5. Fire ultimate blocked by a shield: no damage, no scorch anywhere, the blocker still gets RAGE_ULT_BLOCKED rage (v2.7).
  {
    const t = scriptedDuel('fire', 'wand');
    t.B.shieldUntil = t.clock.now + 10_000;
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    const rageB = t.B.rage;
    t.step(4000);
    assert(t.ca.all('shotResult').at(-1)?.result === 'blocked', 'ultimate should be blockable');
    assert(t.ca.all('scorch').length === 0, 'a blocked fire ultimate must not scorch anything');
    assert(t.room.islands.every((i) => i.scorches.length === 0), 'no island may burn after a blocked fire ultimate');
    assert(t.B.hp === PLAYER_MAX_HP && t.B.rage >= rageB + RAGE_ULT_BLOCKED - 5, `blocked fire ult: no damage, +${RAGE_ULT_BLOCKED} rage (rage ${t.B.rage})`);
  }

  // 5a. Fire ultimate on an empty island: a scorch wave spreads from the landing island at
  // SCORCH_WAVE_SPEED; every island but the caster's burns for 3 s from its own start time.
  {
    const t = scriptedDuel('fire', 'wand');
    // B leaves; A's CAPS shot at the island B left is intent-locked → it lands on an empty island.
    const left = t.room.islands[t.B.islandId]!;
    t.submit(t.B, t.emptyIsland().name);
    t.step(400);
    t.A.rage = RAGE_MAX;
    t.submit(t.A, left.name.toUpperCase());
    const ult = t.ca.all('shot').at(-1)!.shot;
    assert(ult.ult && ult.to === left.id, 'expected a fire ultimate at the vacated island');
    while (!t.ca.all('shotResult').some((r) => r.shotId === ult.id)) t.step(TICK_MS);
    const landAt = ult.arriveAt; // SPEC-tick-order §2.2
    assert(t.ca.all('shotResult').at(-1)?.result === 'dodged', 'ult at an empty island should be dodged');
    const sc = t.ca.all('scorch').at(-1);
    assert(sc && sc.originIslandId === left.id && sc.items.length === t.room.islands.length - 1, 'dodged fire ult should still scorch all islands but one');
    assert(!sc.items.some((it) => it.islandId === t.A.islandId), 'fire ultimate must spare the caster island');
    const ms = WEAPONS.fire.ult.scorchMs!;
    for (const it of sc.items) {
      const isl = t.room.islands[it.islandId]!;
      const want = landAt + Math.round((Math.hypot(isl.x - left.x, isl.y - left.y) / SCORCH_WAVE_SPEED) * 1000);
      assert(it.from === want && it.until === want + ms, `island ${it.islandId}: wave start ${it.from}, want ${want}`);
      assert(isl.scorches.some((w) => w.from === it.from && w.until === it.until && w.by === t.A.id), 'island scorch window mismatch');
    }
    assert(sc.items.find((it) => it.islandId === left.id)!.from === landAt, 'the landing island burns at once');
    // B stands on an island the wave reaches later: no damage before its start, damage after.
    const bItem = sc.items.find((it) => it.islandId === t.B.islandId)!;
    assert(bItem && bItem.from > landAt, 'B island should ignite after the landing island');
    const hp0 = t.B.hp;
    while (t.clock.now + TICK_MS < bItem.from) t.step(TICK_MS);
    assert(t.B.hp === hp0, 'scorch damage must not start before the wave arrives');
    t.step(1000 + TICK_MS);
    assert(t.B.hp < hp0, 'scorch damage should start once the wave arrives');
  }

  // 5c. Scorch damage is credited to the caster and gives no rage.
  {
    const t = scriptedDuel('fire', 'wand');
    const hpBefore = t.B.hp;
    const isl = t.room.islands[t.B.islandId]!;
    isl.scorches = [{ from: t.clock.now, until: t.clock.now + 2000, by: t.A.id }];
    const rage = t.A.rage;
    t.step(2000);
    const want = SCORCH_DPS * 2;
    // scale-x10: within one tick (3 HP; 6/s used to land in whole points every 3–4 ticks)
    assert(hpBefore - t.B.hp >= want - (SCORCH_DPS * TICK_MS) / 1000 && hpBefore - t.B.hp <= want, `2s of scorch should deal ${want}, dealt ${hpBefore - t.B.hp}`);
    assert(t.A.rage <= rage, 'scorch should not give rage');
  }

  // 5b. Fire ultimate landing while the caster is mid-teleport spares the island being left.
  {
    const t = scriptedDuel('fire', 'wand');
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.room.islands[t.B.islandId]!.name.toUpperCase());
    const ult = t.ca.all('shot').at(-1)!.shot;
    while (t.clock.now < ult.arriveAt - 150) t.step(TICK_MS);
    const leaving = t.A.islandId;
    const dest = t.emptyIsland();
    t.submit(t.A, dest.name);
    assert(t.A.teleportTo === dest.id, 'teleport during ult flight refused');
    while (!t.ca.all('shotResult').some((r) => r.shotId === ult.id)) t.step(TICK_MS);
    const sc = t.ca.all('scorch').at(-1)!;
    const ids = sc.items.map((it) => it.islandId);
    assert(!ids.includes(leaving) && ids.includes(dest.id), 'mid-teleport fire ult should spare the island being left');
  }

  // 7. Renames (v2.8: at submit): firing renames the target island at once; the old
  // name is accepted for NAME_GRACE_MS (0.5 s since v2.11); landing does not rename again.
  {
    const t = scriptedDuel('fire', 'wand');
    const target = t.room.islands[t.B.islandId]!;
    const oldName = target.name;
    t.submit(t.A, oldName);
    const firedAt = t.clock.now;
    const sh = t.ca.all('shot').at(-1)!.shot;
    const rn = t.cb.all('rename').at(-1);
    assert(sh.word === oldName, 'the shot carries the word that was typed');
    const rg = rn?.graceNames.at(-1);
    assert(rn && rn.islandId === target.id && rg?.name === oldName && rn.name === target.name && rn.name !== oldName, 'firing should rename the target island at once');
    assert(rg.until === firedAt + NAME_GRACE_MS && target.graceNames.at(-1)?.name === oldName, 'grace should last NAME_GRACE_MS');
    const renames = t.ca.all('rename').length;
    while (!t.ca.all('shotResult').some((r) => r.shotId === sh.id)) t.step(TICK_MS);
    assert(t.ca.all('shotResult').at(-1)?.result === 'hit', 'the shot should hit');
    assert(t.ca.all('rename').length === renames, 'landing must not rename (v2.8)');
    // Fireball 0.3 s after launch with the same (old) name: still that island (grace, 0.5 s), renamed again.
    const t2 = scriptedDuel('fire', 'wand');
    const tg = t2.room.islands[t2.B.islandId]!;
    const n0 = tg.name;
    t2.submit(t2.A, n0);
    const a = t2.ca.all('shot').at(-1)!.shot;
    t2.step(300);
    const n1 = tg.name;
    t2.submit(t2.A, n0);
    const b = t2.ca.all('shot').at(-1)!.shot;
    assert(b.id !== a.id && b.to === tg.id, 'same name 0.3 s after the first fireball should still target the island');
    assert(
      tg.graceNames.map((g) => g.name).join() === [n0, n1].join() && tg.name !== n1 && tg.name !== n0,
      'second shot renames again; both old names stay in grace (v2.11)',
    );
    t2.land();
    // After the grace the first name is a plain miss.
    const t3 = scriptedDuel('fire', 'wand');
    const tg3 = t3.room.islands[t3.B.islandId]!;
    const m0 = tg3.name;
    t3.submit(t3.A, m0);
    t3.step(NAME_GRACE_MS + TICK_MS);
    const misses = t3.ca.all('miss').length;
    const shots = t3.ca.all('shot').length;
    t3.submit(t3.A, m0);
    assert(t3.ca.all('miss').length === misses + 1 && t3.ca.all('shot').length === shots, 'the same name after the grace should be a miss');
    const r3 = t3.ca.all('rename').length;
    t3.step(600);
    assert(t3.ca.all('rename').length === r3, 'a typo miss must not rename');
  }

  // 7b. Teleport renames the destination at submit; shield renames my own island; refusals do not rename.
  {
    const t = scriptedDuel('frost', 'wand');
    const dest = t.emptyIsland();
    const dn = dest.name;
    const from = t.A.islandId;
    const fromName = t.room.islands[from]!.name;
    t.submit(t.A, dn);
    assert(t.A.teleportTo === dest.id && dest.name !== dn && dest.graceNames.at(-1)?.name === dn, 'teleport should rename the destination at submit (v2.8)');
    const renames = t.ca.all('rename').length;
    t.step(400);
    assert(t.A.islandId === dest.id && t.ca.all('rename').length === renames, 'teleport landing must not rename again');
    assert(t.room.islands[from]!.name === fromName, 'the island left behind keeps its name');
    const own = dest.name;
    t.submit(t.A, own);
    assert(t.A.shieldUntil > t.clock.now && dest.name !== own && dest.graceNames.at(-1)?.name === own, 'raising a shield should rename my island at once');
    // Refused submits (frozen) keep names.
    t.B.frozenUntil = t.clock.now + 5000;
    const e = t.room.islands.find((i) => i.ownerId === null && i.vacatedBy === null)!;
    const en = e.name;
    t.submit(t.B, en);
    assert(t.cb.all('feedback').at(-1)?.kind === 'frozen' && e.name === en, 'a refused teleport must not rename');
  }

  // 7c. Many renames: names stay unique among current names and old names in grace.
  {
    const t = scriptedDuel('wand', 'wand');
    for (let k = 0; k < 60; k++) {
      t.submit(t.A, t.room.islands[t.A.islandId]!.name);
      t.A.shieldCdUntil = 0;
      t.submit(t.B, t.room.islands[t.B.islandId]!.name);
      t.B.shieldCdUntil = 0;
      t.step(TICK_MS * 2);
    }
    assert(t.ca.all('rename').length >= 120, 'expected many renames');
  }

  // 8. Bot (v2.7, optimal profile since v2.10): with one frost stack and a frost bolt incoming it always teleports.
  // v2.23.1: one run on a fixed map whose bolt outlasts the slowest possible escape (asserted).
  {
    const prof = BOT_PROFILES.optimal;
    const wpm = 400;
    const clock = { now: 2_700_000 };
    const room = new Room('bot-frost', 'duel', words, clock.now, { ...NO_SINK, botProfile: 'optimal', rng: fixedMap() });
    const ca = new FakeClient(clock);
    const [pa] = room.seat([{ client: ca, nick: 'A', weapon: 'frost' }], 0, clock.now);
    const bot = room.addBot(wpm, 'wand', clock.now, true);
    // No typos: a stray miss would make this probabilistic.
    (room.getBot(bot.id) as unknown as { accuracy: number }).accuracy = 1;
    room.handleReady(pa!, clock.now);
    while (room.phase !== 'playing') {
      clock.now += TICK_MS;
      room.tick(clock.now);
    }
    const A = room.getPlayer(pa!)!;
    const B = room.getPlayer(bot.id)!;
    B.frostStacks = 1;
    B.frostDecayAt = clock.now + 60_000;
    room.handleSubmit(A.id, room.islands[B.islandId]!.name, 0, clock.now);
    const sh = room.shots.at(-1)!;
    const longest = Math.max(...room.islands.filter((i) => i.ownerId === null).map((i) => i.name.length));
    const escapeMax = prof.body.rttMs / 2 + prof.body.perceiveMs[1] + prof.body.readMs[1] + wordMsMax(prof, wpm, longest);
    assert(sh.arriveAt - sh.launchAt > escapeMax, `fixture: the bolt flies ${sh.arriveAt - sh.launchAt} ms, the slowest escape (${longest} letters) takes ${escapeMax}`);
    let tp = false;
    while (clock.now < sh.arriveAt) {
      clock.now += TICK_MS;
      room.tick(clock.now);
      if (ca.all('action').some((m) => m.pid === B.id && m.kind === 'teleportBegin')) tp = true;
    }
    assert(tp, 'bot with 1 frost stack should teleport from a frost bolt');
    room.close();
  }

  // 8b. v2.13: a bot whose escape channel is cancelled by a third-stack freeze does not get stuck:
  // it stays on its island and acts again after the freeze.
  withBotProfile('optimal', () => {
    for (let k = 0; k < 4; k++) {
      const clock = { now: 9_700_000 + k * 1_000_000 };
      const room = new Room('bot-cancel', 'duel', words, clock.now, NO_SINK);
      const ca = new FakeClient(clock);
      const [pa] = room.seat([{ client: ca, nick: 'A', weapon: 'frost' }], 0, clock.now);
      const bot = room.addBot(400, 'wand', clock.now, true);
      (room.getBot(bot.id) as unknown as { accuracy: number }).accuracy = 1;
      room.handleReady(pa!, clock.now);
      while (room.phase !== 'playing') {
        clock.now += TICK_MS;
        room.tick(clock.now);
      }
      room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
      const A = room.getPlayer(pa!)!;
      const B = room.getPlayer(bot.id)!;
      B.frostStacks = 2;
      B.frostDecayAt = clock.now + 60_000;
      const from = B.islandId;
      room.handleSubmit(A.id, room.islands[from]!.name, 0, clock.now);
      const sh = room.shots.at(-1)!;
      sh.arriveAt = clock.now + 60_000; // held back until the bot is channeling
      let cancelledAt = 0;
      const deadline = clock.now + 10_000;
      while (!cancelledAt && clock.now < deadline) {
        clock.now += TICK_MS;
        room.tick(clock.now);
        A.hp = PLAYER_MAX_HP;
        if (B.teleportTo !== null && sh.arriveAt > clock.now + TICK_MS) sh.arriveAt = clock.now + TICK_MS;
        if (ca.all('action').some((m) => m.pid === B.id && m.kind === 'teleportCancel')) cancelledAt = clock.now;
      }
      assert(cancelledAt > 0, 'bot channel should have been cancelled');
      assert(B.islandId === from && B.teleportTo === null && B.frozenUntil > clock.now, 'cancelled bot stays frozen on its island');
      const acted = ca.log.length;
      let actedAt = 0;
      while (!actedAt && clock.now < cancelledAt + 6000) {
        clock.now += TICK_MS;
        room.tick(clock.now);
        A.hp = PLAYER_MAX_HP;
        if (ca.log.slice(acted).some((l) => (l.msg.t === 'shot' && l.msg.shot.pid === B.id) || (l.msg.t === 'action' && l.msg.pid === B.id)))
          actedAt = clock.now;
      }
      assert(actedAt >= B.frozenUntil, `bot should act again after the freeze (acted ${actedAt ? actedAt - cancelledAt : -1} ms after the cancel)`);
      room.close();
    }
  });

  // 8c. The match record of a human bot shot at 30 times (v2.10): every key present, the bot fields
  // set. v2.23.1: the reply-share checks (±8 points over 300 shots) are gone — the bot's likeness to
  // players is `npm run calibrate`'s job. Proactive island changes are switched off here.
  withBotProfile('human', () => {
    const clock = { now: 20_000_000 };
    const room = new Room('bot-human', 'duel', words, clock.now, { ...NO_SINK, rng: fixedMap() });
    const ca = new FakeClient(clock);
    // Fire bolts fly ≥ 0.7 s, so every shot is still in the air when the 300–600 ms (+ rtt/2) perception ends.
    const [pa] = room.seat([{ client: ca, nick: 'A', weapon: 'fire' }], 0, clock.now);
    const bot = room.addBot(65, 'wand', clock.now, true);
    const b = room.getBot(bot.id)!;
    assert(b.profile.id === 'human', 'room should give fill bots the human profile by default');
    (b as unknown as { accuracy: number }).accuracy = 1;
    room.handleReady(pa!, clock.now);
    while (room.phase !== 'playing') {
      clock.now += TICK_MS;
      room.tick(clock.now);
    }
    room.phaseEndsAt = Number.MAX_SAFE_INTEGER;
    const A = room.getPlayer(pa!)!;
    const B = room.getPlayer(bot.id)!;
    const noMoves = () => ((b as unknown as { stayUntil: number }).stayUntil = Infinity);
    const SHOTS = 30;
    for (let k = 0; k < SHOTS; k++) {
      // Reset so every reply is feasible: shield ready, no frost, full HP, nobody frozen.
      for (const p of [A, B]) {
        p.hp = PLAYER_MAX_HP;
        p.frostStacks = 0;
        p.frozenUntil = 0;
        p.stunnedUntil = 0;
        p.rage = 0;
      }
      B.shieldCdUntil = 0;
      B.shieldUntil = 0;
      // Wait until B stands still (not channeling a teleport).
      while (B.teleportTo !== null) {
        clock.now += TICK_MS;
        room.tick(clock.now);
        noMoves();
      }
      room.handleSubmit(A.id, room.islands[B.islandId]!.name, 0, clock.now);
      const until = clock.now + 3000;
      while (clock.now < until) {
        clock.now += TICK_MS;
        room.tick(clock.now);
        noMoves();
        if (!room.closed) checkInvariants(room, clock.now);
        A.hp = PLAYER_MAX_HP;
        B.hp = PLAYER_MAX_HP;
      }
    }
    // The end record (v2.10): every key present, nothing undefined, `human` set on every row.
    room.phaseEndsAt = clock.now;
    clock.now += TICK_MS;
    room.tick(clock.now);
    const end = ca.all('end')[0];
    assert(end && end.record && room.record, 'end should carry the match record');
    const rec = room.record;
    assert(rec.endReason === 'time' && rec.humans === 1 && rec.bots === 1 && rec.botProfile === 'human', 'bad match record header');
    assert(rec.hpTimeline.length > 10 && rec.hpTimeline.every((row) => row.length === 3), 'bad hpTimeline');
    const keys = (o: object) => JSON.stringify(Object.keys(o));
    const [ph, pb] = rec.players;
    assert(ph && pb && keys(ph) === keys(pb), 'player rows should have identical keys');
    assert(ph.human === true && pb.human === false && pb.botProfile === 'human' && pb.botWpm === 65 && ph.botProfile === null, 'bad human / bot fields');
    const undef = (o: unknown, path: string): void => {
      if (o === undefined) assert(false, `match record field ${path} is undefined`);
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) undef(v, `${path}.${k}`);
    };
    undef(rec, 'record');
    assert(pb.incoming === ph.shots && ph.shots >= SHOTS, `incoming ${pb.incoming} vs shots ${ph.shots}`);
    assert(pb.teleports === b.reactions.teleport || pb.teleports > 0, 'bot teleports not counted');
    assert(pb.wpm !== null && pb.wpm > 30 && pb.wpm < 120, `bot wpm ${pb.wpm} far from its 65 WPM`);
    assert(pb.reaction !== null, 'human bot reaction missing');
    const rates = (pb.dodgeRate ?? 0) + (pb.shieldRate ?? 0) + (pb.ignoreRate ?? 0);
    // Each rate is rounded to 3 decimals (metrics r3): the sum may pass 1 by up to 3 × 0.0005.
    assert(rates > 0.9 && rates <= 1 + 3 * 0.0005 + 1e-9, `dodge+shield+ignore rates should cover the incoming shots (${rates})`);
    console.log(
      `match record ok — bot wpm ${pb.wpm}, accuracy ${pb.accuracy}, reaction ${JSON.stringify(pb.reaction)}, dodge/shield/ignore ${pb.dodgeRate}/${pb.shieldRate}/${pb.ignoreRate}`,
    );
    room.close();
  });

  // 6. Standing still is safe: 30 s on one island with no enemy fire costs no HP.
  {
    const t = scriptedDuel('wand', 'wand');
    const island = t.A.islandId;
    const hpA = t.A.hp;
    const hpB = t.B.hp;
    t.step(30_000);
    assert(t.room.phase === 'playing', 'duel should still be running after 30s idle');
    assert(t.A.islandId === island && t.A.alive, 'A should still be on its island');
    assert(t.A.hp === hpA && t.B.hp === hpB, `idle HP should not change (A ${hpA}->${t.A.hp}, B ${hpB}->${t.B.hp})`);
    assert(t.ca.all('death').length === 0, 'nobody should die standing still');
  }
  console.log('scenarios ok');
});

/** v2.11 §1–§3 scenarios: several old names, intent lock by typing start, scorch windows. */
test('old names in grace, intent lock by typing start, scorch windows', () => {
  // §1. Two attackers rename the same island 0.3 s apart: both old names keep their own
  // 0.5 s; a third player's submit of the first old name at 0.4 s still hits that island.
  {
    const t = scriptedFfa(['wand', 'wand', 'wand', 'wand']);
    const [A, B, C, X] = t.ps as [PlayerState, PlayerState, PlayerState, PlayerState];
    const target = t.room.islands[X.islandId]!;
    const n0 = target.name;
    const t0 = t.clock.now;
    t.submit(A, n0);
    const n1 = target.name;
    assert(n1 !== n0, 'first shot should rename');
    t.step(300);
    t.submit(B, n1);
    const n2 = target.name;
    assert(t.room.shots.filter((s) => s.to === target.id).length === 2, 'second attacker should fire at the same island');
    const g = target.graceNames;
    assert(
      g.length === 2 && g[0]!.name === n0 && g[0]!.until === t0 + NAME_GRACE_MS && g[1]!.name === n1 && g[1]!.until === t.clock.now + NAME_GRACE_MS,
      `both old names should stay in grace with their own expiry: ${JSON.stringify(g)}`,
    );
    t.step(100);
    assert(t.clock.now - t0 === 400, 'timing');
    const shots = t.room.shots.length;
    t.submit(C, n0);
    const sc = t.room.shots.at(-1)!;
    assert(t.room.shots.length === shots + 1 && sc.pid === C.id && sc.to === target.id, 'first old name at 0.4 s should still hit the island');
    assert(target.name !== n2 && liveGraceNames(target, t.clock.now).join() === [n0, n1, n2].join(), 'third rename keeps every live old name');
    // Exactly 0.5 s after the first rename its old name is gone: a miss.
    t.step(100);
    const misses = t.clients[0]!.all('miss').length;
    t.submit(C, n0);
    assert(t.clients[0]!.all('miss').length === misses + 1, 'old name 0.5 s after the rename should be a miss');
    t.room.close();
  }

  // §2. Intent lock by typing start (v2.11).
  const intent = (startTyping: 'before' | 'channel' | 'after') => {
    const t = scriptedDuel('wand', 'wand');
    const old = t.room.islands[t.B.islandId]!;
    const name = old.name;
    if (startTyping === 'before') t.room.handleInput(t.A.id, name.slice(0, 2), 0, t.clock.now);
    t.submit(t.B, t.emptyIsland().name);
    if (startTyping === 'channel') {
      t.step(150);
      assert(t.B.teleportTo !== null, 'B should still be channeling');
      t.room.handleInput(t.A.id, name.slice(0, 2), 0, t.clock.now);
    }
    while (t.B.teleportTo !== null) t.step(TICK_MS);
    const landedAt = t.clock.now;
    assert(old.ownerId === null && old.vacatedAt === landedAt, 'vacatedAt should be the landing time');
    if (startTyping === 'after') {
      t.step(200);
      t.room.handleInput(t.A.id, name.slice(0, 2), 0, t.clock.now);
      t.step(800);
    } else {
      t.step(500);
    }
    t.room.handleInput(t.A.id, name, 0, t.clock.now);
    const shots = t.ca.all('shot').length;
    t.submit(t.A, name);
    return { t, old, shot: t.ca.all('shot').length === shots + 1 };
  };
  {
    const { t, shot } = intent('before');
    assert(shot && t.A.teleportTo === null, 'typing started before B left: the submit should be a shot');
    t.land();
    assert(t.ca.all('shotResult').at(-1)?.result === 'dodged', 'that shot should miss (dodged)');
  }
  {
    const { t, shot } = intent('channel');
    assert(shot && t.A.teleportTo === null, 'typing started during B\'s channel: the submit should be a shot');
    t.land();
    assert(t.ca.all('shotResult').at(-1)?.result === 'dodged', 'that shot should miss');
  }
  {
    const { t, old, shot } = intent('after');
    assert(!shot && t.A.teleportTo === old.id, 'typing started 0.2 s after B landed: the submit should teleport');
    t.step(TELEPORT_DELAY_MS + TICK_MS);
    assert(t.A.islandId === old.id, 'teleport should land');
  }

  // §3. Scorch windows: A and B both fire-ult (1 s apart). Each window hurts everyone but
  // its caster; overlapping windows credit the earliest one. These two window-semantics checks
  // need long overlapping windows, so they keep the pre-v2.14 3 s ultimate scorch (v2.14: 1.5 s).
  // v2.23.1: a fixed map — phase 2 below needs B's windows to outlast A's by a few ticks, i.e. the
  // islands far enough apart (asserted as the fixture's precondition).
  withFireUltScorch(3000, () => {
    const t = scriptedFfa(['fire', 'fire', 'wand'], fixedMap());
    const [A, B, C] = t.ps as [PlayerState, PlayerState, PlayerState];
    const busy = () => [A.islandId, B.islandId, C.islandId];
    A.rage = RAGE_MAX;
    t.submit(A, t.emptyIsland(busy()).name.toUpperCase());
    t.step(1000);
    B.rage = RAGE_MAX;
    t.submit(B, t.emptyIsland(busy()).name.toUpperCase());
    while (t.room.shots.length) t.step(TICK_MS);
    // B teleports onto an island both of them lit.
    const e3 = t.room.islands.find((i) => i.ownerId === null && i.scorches.some((w) => w.by === A.id) && i.scorches.some((w) => w.by === B.id))!;
    assert(e3, 'expected an island lit by both');
    t.submit(B, e3.name);
    t.step(TELEPORT_DELAY_MS + TICK_MS);
    assert(B.islandId === e3.id, 'B should have landed on the doubly lit island');
    const win = (islandId: number, by: string) => t.room.islands[islandId]!.scorches.find((w) => w.by === by)!;
    const aOnC = win(C.islandId, A.id);
    const bOnC = win(C.islandId, B.id);
    const aOnE = win(e3.id, A.id);
    const bOnE = win(e3.id, B.id);
    const bOnA = win(A.islandId, B.id);
    assert(aOnC && bOnC && aOnE && bOnE && bOnA, 'missing scorch windows');
    assert(!t.room.islands[A.islandId]!.scorches.some((w) => w.by === A.id), 'A must not light its own island');
    assert(aOnC.from < bOnC.from && aOnE.from < bOnE.from, 'A lit first');
    const measure = (from: number, to: number) => {
      while (t.clock.now < from) t.step(TICK_MS);
      const hp0 = [A.hp, B.hp, C.hp];
      const sc0 = [A.score, B.score, C.score];
      while (t.clock.now + TICK_MS < to) t.step(TICK_MS);
      return { hp: [hp0[0]! - A.hp, hp0[1]! - B.hp, hp0[2]! - C.hp], sc: [A.score - sc0[0]!, B.score - sc0[1]!, C.score - sc0[2]!] };
    };
    // Phase 1: every window burns. A burns only from B; B (on e3) and C are credited to A.
    const p1 = measure(Math.max(t.clock.now, aOnC.from, bOnC.from, aOnE.from, bOnE.from, bOnA.from) + TICK_MS, Math.min(aOnC.until, bOnC.until, aOnE.until, bOnE.until, bOnA.until));
    assert(p1.hp[0]! > 0 && p1.hp[1]! > 0 && p1.hp[2]! > 0, `phase 1: everyone should burn ${JSON.stringify(p1)}`);
    assert(p1.sc[0] === p1.hp[1]! + p1.hp[2]! && p1.sc[1] === p1.hp[0], `phase 1: B and C credited to A, A to B ${JSON.stringify(p1)}`);
    // Phase 2: A's windows are over, B's still burn: C keeps burning credited to B; B no longer burns.
    const p2From = Math.max(aOnC.until, aOnE.until) + TICK_MS;
    const p2To = Math.min(bOnC.until, bOnA.until);
    assert(p2To - p2From >= 4 * TICK_MS, `fixture: phase 2 window too short on this map (${p2To - p2From} ms)`);
    const p2 = measure(p2From, p2To);
    assert(p2.hp[1] === 0 && p2.hp[2]! > 0 && p2.hp[0]! > 0, `phase 2: B safe, A and C burn ${JSON.stringify(p2)}`);
    assert(p2.sc[0] === 0 && p2.sc[1] === p2.hp[0]! + p2.hp[2]!, `phase 2: credited to B ${JSON.stringify(p2)}`);
    t.room.close();
  });
  // Standing still in a duel, both fire-ult 1 s apart: each burns only from the other's fire.
  withFireUltScorch(3000, () => {
    const t = scriptedDuel('fire', 'fire');
    t.A.rage = RAGE_MAX;
    t.submit(t.A, t.emptyIsland().name.toUpperCase());
    t.step(1000);
    t.B.rage = RAGE_MAX;
    t.submit(t.B, t.room.islands.find((i) => i.ownerId === null)!.name.toUpperCase());
    t.land();
    const isA = t.room.islands[t.A.islandId]!;
    const isB = t.room.islands[t.B.islandId]!;
    assert(isA.scorches.every((w) => w.by === t.B.id) && isB.scorches.every((w) => w.by === t.A.id), 'casters spare their own island');
    const wA = isA.scorches[0]!;
    const wB = isB.scorches[0]!;
    while (t.clock.now <= Math.max(wA.from, wB.from)) t.step(TICK_MS);
    const hp0 = [t.A.hp, t.B.hp];
    const sc0 = [t.A.score, t.B.score];
    while (t.clock.now + TICK_MS < Math.min(wA.until, wB.until)) t.step(TICK_MS);
    const dA = hp0[0]! - t.A.hp;
    const dB = hp0[1]! - t.B.hp;
    assert(dA > 0 && dB > 0, `both should burn (A ${dA}, B ${dB})`);
    assert(t.A.score - sc0[0]! === dB && t.B.score - sc0[1]! === dA, 'each burn is credited to the other caster');
  });
  console.log('v2.11 scenarios ok');
});

/**
 * v2.27 §1.1: the teleport race. An old name retired while the island was empty (`vacant`), submitted
 * in grace once an enemy has landed there, is a lost teleport (OCCUPIED), not a shot.
 */
test('teleport race: an old name in grace after the landing', () => {
  const race = () => {
    const t = scriptedDuel('wand', 'wand');
    const X = t.emptyIsland();
    const old = X.name;
    t.submit(t.A, old);
    assert(t.A.teleportTo === X.id, 'v2.27: A channels to X');
    assert(X.graceNames.at(-1)?.vacant === true, 'v2.27: a teleport retires the name as vacant');
    t.step(TELEPORT_DELAY_MS + TICK_MS);
    assert(X.ownerId === t.A.id && t.A.islandId === X.id, 'v2.27: A landed on X');
    assert(t.clock.now < X.graceNames.at(-1)!.until, 'fixture: the old name is still in grace');
    return { ...t, X, old };
  };
  // 1. B submits X's old name in grace after A landed → OCCUPIED: no shot, buffer cleared, A unhurt.
  {
    const t = race();
    const hp = t.A.hp;
    const n = t.cb.log.length;
    t.submit(t.B, t.old);
    assert(t.room.shots.length === 0, 'v2.27: the lost race fires no shot');
    assert(t.B.input === '' && t.B.teleportTo === null, "v2.27: B's buffer is cleared, no channel");
    const fail = t.cb.log.slice(n).find((l) => l.msg.t === 'action' && l.msg.kind === 'teleportFail' && l.msg.pid === t.B.id);
    assert(fail, 'v2.27: B gets teleportFail (OCCUPIED)');
    assert(!t.cb.log.slice(n).some((l) => l.msg.t === 'miss'), 'v2.27: not a miss');
    t.step(1000);
    assert(t.A.hp === hp, 'v2.27: A takes no damage');
  }
  // 2. B submits X's current name after A landed → a shot (the visible pre-aim stays).
  {
    const t = race();
    t.submit(t.B, t.X.name);
    assert(t.room.shots.length === 1 && t.room.shots[0]!.pid === t.B.id, 'v2.27: the current name still shoots');
  }
  // 3. A shoots B's island Y (renamed with B on it) and submits Y's old name in grace → a shot.
  {
    const t = scriptedDuel('wand', 'wand');
    const Y = t.room.islands[t.B.islandId]!;
    const old = Y.name;
    t.submit(t.A, old);
    assert(t.room.shots.length === 1, 'fixture: first shot');
    assert(Y.graceNames.at(-1)?.vacant === undefined, 'v2.27: a shot retires the name with the owner on it');
    t.step(TICK_MS);
    t.submit(t.A, old);
    assert(t.room.shots.length === 2, 'v2.27: an old name retired by a shot still shoots');
  }
  // 4. CAPS with full rage after the race → an ultimate (always an attack).
  {
    const t = race();
    t.B.rage = RAGE_MAX;
    t.submit(t.B, t.old.toUpperCase());
    assert(t.room.shots.length === 1 && t.room.shots[0]!.ult, 'v2.27: CAPS is always an ultimate');
  }
});
