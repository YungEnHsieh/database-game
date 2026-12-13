/**
 * docs/SPEC-pve-staffs.md §4.1: the frost, thunder and vine staffs in the dungeon and the two controls (freeze, stun) —
 * standing still, cancelled blows and their cooldowns, frost stacks and their slow, the shatter, the thunder's cast and
 * mark, vine patches that bite while awake, the message order of the appendix. Every control test runs on both kinds
 * (§4.1 7). Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DUNGEON,
  FROST_STACK_DECAY_MS,
  FROST_STACK_FREEZE_MS,
  FROST_THAW_SHATTER_DMG,
  MONSTERS,
  RAGE_MAX,
  SHOT_BASE_MS,
  SHOT_SPEED,
  TICK_MS,
  VINE_DPS_PER_LAYER,
  VINE_WAKE_MS,
  WEAPONS,
  moveAt,
  scaledDamage,
  vinesAwake,
  walkSpeed,
  type DungeonWeaponId,
  type MonsterKind,
  type Side,
  type SpawnDef,
} from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { SEED, seeded } from '../support/seed.js';
import { checkGeometry, clientMirror, run, stageWith, type Dg, type Run } from './support.js';

const KINDS: MonsterKind[] = ['mossling', 'stump'];
const frost = WEAPONS.frost;
const thunder = WEAPONS.thunder;
const vine = WEAPONS.vine;
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
/** One wave (the boss wave) of these spawns. */
const only = (spawns: SpawnDef[]) => stageWith([{ spawns, limitMs: 0 }]);
const one = (kind: MonsterKind, side: Side, atMs = 0) => only([{ atMs, kind, side }]);
/**
 * So many HP that nothing here fells it; and no summon (a stumpback standing still for one would take the place of the
 * walking these tests time — its summons, a control in their telegraph included, are stump-summon.test.ts's).
 */
function tough(m: Monster): Monster {
  m.hp = m.hpMax = 1_000_000;
  m.summonReadyAt = Infinity;
  return m;
}
/** The ultimate at `name` (rage filled by the cheat first). */
function ult(r: Run, name: string): void {
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit(name.toUpperCase());
}
/** The flight a bolt launched now at `m` would have (the §4.3 formula; a thunder bolt's cast or mark instead). */
function flightAt(r: Run, m: Monster, w: DungeonWeaponId, isUlt: boolean): number {
  const wd = WEAPONS[w];
  const fixed = isUlt ? wd.ult.markMs : wd.castMs;
  if (fixed !== undefined) return fixed;
  const c = r.circle();
  const p = r.pos(m);
  return Math.round((SHOT_BASE_MS + Math.hypot(p.x - c.x, p.y - c.y) / SHOT_SPEED) / wd.speedMul);
}
/** The message types sent since `from` about monster `id` (its own messages), dgTick left out. */
function about(r: Run, from: number, id: number): string[] {
  return r.log.slice(from).flatMap(({ msg }) => {
    const mid = 'monsterId' in msg ? msg.monsterId : msg.t === 'dgSpawn' ? msg.monster.id : msg.t === 'dgRename' && msg.on === 'monster' ? msg.id : undefined;
    return mid === id ? [msg.t] : [];
  });
}
/** The log index of the first message since `from` that satisfies `f`. */
const indexOf = (r: Run, from: number, f: (l: Run['log'][number]) => boolean) => r.log.findIndex((l, i) => i >= from && f(l));
/** The other circle farthest from circle `id`. */
function farFrom(r: Run, id: number) {
  const c = r.circle(id);
  return r.room.circles.filter((o) => o.id !== id).reduce((a, b) => (Math.hypot(b.x - c.x, b.y - c.y) > Math.hypot(a.x - c.x, a.y - c.y) ? b : a));
}

test('§4.1 1 / 7: frozen — it stands still, winds up nothing, summons nothing; the wizard teleports meanwhile: it turns only when the freeze ends, then walks to his circle (both kinds)', () => {
  for (const [i, kind] of KINDS.entries()) {
    const r = run({ seed: SEED + i, weapon: 'frost', stage: one(kind, 'left'), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    r.step(1000);
    assert.equal(m.state, 'walk');
    const from = r.log.length;
    const flight = flightAt(r, m, 'frost', true);
    ult(r, m.name);
    const bolt = r.all('dgBolt', from)[0]!.bolt;
    assert.equal(bolt.arriveAt - bolt.launchAt, flight);
    r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgStatus', from).length > 0), 3000, `${kind}: frozen`);
    const st = r.all('dgStatus', from)[0]!;
    assert.deepEqual([st.monsterId, st.frostStacks, st.frozenUntil, st.stunnedUntil, st.at, st.cancelled], [m.id, 0, bolt.arriveAt + frost.ult.freezeMs!, 0, bolt.arriveAt, undefined]);
    // dgBoltResult → dgStatus → dgMove (one point, from the hit on)
    const bi = indexOf(r, from, (l) => l.msg.t === 'dgBoltResult');
    assert.deepEqual(r.log.slice(bi, bi + 3).map((l) => l.msg.t), ['dgBoltResult', 'dgStatus', 'dgMove'], `${kind}: the appendix's order`);
    const stop = r.log[bi + 2]!.msg as Dg<'dgMove'>;
    assert.deepEqual([stop.monsterId, stop.move.at, stop.move.path.length], [m.id, bolt.arriveAt, 1]);
    assert.equal(m.state, 'held');
    const place = m.place;
    assert(place, 'its place is kept');
    // the wizard leaves for the farthest circle meanwhile
    const old = r.circle();
    const away = farFrom(r, old.id);
    const still = r.pos(m);
    const mark = r.log.length;
    r.submit(away.name);
    while (r.clock.now + TICK_MS < st.frozenUntil) {
      r.tick();
      heal(r);
      mirror.check(r.clock.now);
      const p = r.pos(m);
      assert(p.x === still.x && p.y === still.y, `${kind}: it does not move while frozen`);
    }
    assert.equal(r.room.wizard.circleId, away.id, 'landed');
    assert.deepEqual(about(r, mark, m.id), [], `${kind}: nothing about it while frozen — no turn at the landing, no wind-up, no summon`);
    assert.equal(m.place, place, 'its place still kept');
    r.until(() => (heal(r), about(r, mark, m.id).length > 0), 2 * TICK_MS, `${kind}: the freeze ends`);
    const go = r.all('dgMove', mark).find((x) => x.monsterId === m.id)!;
    assert.equal(go.move.at, st.frozenUntil, 'at the moment the freeze ends');
    // to a place round the circle the wizard stands on now (a stumpback may stop for a summon right after)
    const [ex, ey] = go.move.path.at(-1)!;
    assert(Math.hypot(ex - away.x, ey - away.y) < Math.hypot(ex - old.x, ey - old.y), `${kind}: it heads for the circle the wizard went to`);
    assert(Math.abs(Math.hypot(ex - away.x, ey - away.y) - (DUNGEON.CIRCLE_R + MONSTERS[kind].radius)) < 1e-6, 'a place at its edge');
    assert.equal(go.move.speed, MONSTERS[kind].speed);
    mirror.check(r.clock.now);
  }
});

test('§4.1 1 / 7: stunned (thunder ultimate) — it stands still for 0.8 s, then walks on to the wizard’s circle (both kinds)', () => {
  for (const [i, kind] of KINDS.entries()) {
    const r = run({ seed: SEED + i, weapon: 'thunder', stage: one(kind, 'top'), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    const from = r.log.length;
    ult(r, m.name);
    const bolt = r.all('dgBolt', from)[0]!.bolt;
    assert.equal(bolt.arriveAt - bolt.launchAt, thunder.ult.markMs, 'the strike 2 s after the cast');
    r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgStatus', from).length > 0), 3000, `${kind}: stunned`);
    const st = r.all('dgStatus', from)[0]!;
    assert.deepEqual([st.frozenUntil, st.stunnedUntil, st.at], [0, bolt.arriveAt + thunder.ult.stunMs!, bolt.arriveAt]);
    const hit = r.all('dgBoltResult', from)[0]!;
    // stopped where the strike found it (its route since then is that one point)
    const at = moveAt(m.move, bolt.arriveAt);
    assert.deepEqual([hit.result, hit.x, hit.y, hit.dmg], ['hit', Math.round(at.x * 10) / 10, Math.round(at.y * 10) / 10, scaledDamage(thunder.ult.power!, 100)], 'struck where it was then');
    const still = r.pos(m);
    const mark = r.log.length;
    while (r.clock.now + TICK_MS < st.stunnedUntil) {
      r.tick();
      heal(r);
      mirror.check(r.clock.now);
      assert.deepEqual(r.pos(m), still, `${kind}: it does not move while stunned`);
    }
    assert.deepEqual(about(r, mark, m.id), []);
    r.until(() => (heal(r), about(r, mark, m.id).length > 0), 2 * TICK_MS, `${kind}: the stun ends`);
    const go = r.all('dgMove', mark).find((x) => x.monsterId === m.id)!;
    assert.equal(go.move.at, st.stunnedUntil);
    assert.equal(m.place!.circle, r.room.wizard.circleId);
  }
});

/**
 * A monster at the edge of the wizard's circle striking again and again (the wizard kept alive): fires `w`'s ultimate at it
 * so that it lands at least 100 ms into a coming wind-up and 100 ms before its blow (wind-ups start at the end of each rest: restUntil + k × (windup +
 * rest)). Returns the run, the monster and the bolt.
 */
function hitInWindup(kind: MonsterKind, w: DungeonWeaponId, seed: number) {
  const r = run({ seed, weapon: w, stage: one(kind, 'top'), check: checkGeometry });
  r.play();
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  const { windupMs, restMs } = m.def.melee;
  r.until(() => (heal(r), m.state === 'rest'), 120_000, `${kind}: it reaches the edge and strikes`);
  const from = r.log.length;
  r.until(() => {
    heal(r);
    if (m.state !== 'rest') return false;
    const arrive = r.clock.now + flightAt(r, m, w, true);
    for (let k = 0; k < 4; k++) {
      const start = m.restUntil + k * (windupMs + restMs);
      if (arrive >= start + 100 && arrive < start + windupMs - 100) {
        ult(r, m.name);
        return true;
      }
    }
    return false;
  }, 20_000, 'a moment to fire');
  const bolt = r.all('dgBolt', from)[0]!.bolt;
  return { r, m, bolt };
}

test('§4.1 2 / 7: a freeze cancels a melee wind-up — the blow never lands, no wind-up for restMs from the freeze (then at the freeze’s end); a stun shorter than the rest: the wind-up waits for the rest (both kinds)', () => {
  for (const [i, kind] of KINDS.entries()) {
    const { windupMs, restMs } = MONSTERS[kind].melee;
    for (const w of ['frost', 'thunder'] as const) {
      const { r, m, bolt } = hitInWindup(kind, w, SEED + i);
      const mark = r.log.length;
      r.until(() => (heal(r), r.all('dgStatus', mark).length > 0), 3000, 'the control lands');
      const st = r.all('dgStatus', mark)[0]!;
      const A = bolt.arriveAt;
      assert.equal(st.cancelled, 'melee', `${kind} / ${w}: the wind-up is cancelled`);
      const wu = r.all('dgWindup').filter((x) => x.monsterId === m.id && x.landsAt > A - windupMs && x.landsAt <= A + windupMs);
      assert.equal(wu.length, 1, 'it was winding up');
      const cancelled = wu[0]!;
      assert(cancelled.landsAt > A, 'the blow had not landed');
      assert.equal(m.windup, null);
      assert.equal(r.room.state(r.clock.now).monsters[0]!.windup, null);
      // the appendix: dgBoltResult → dgStatus (cancelled) — standing at its place: no dgMove
      const bi = indexOf(r, mark, (l) => l.msg.t === 'dgBoltResult' && l.msg.boltId === bolt.id);
      assert.deepEqual(about(r, bi, m.id).slice(0, 2), ['dgBoltResult', 'dgStatus']);
      const controlEnd = Math.max(st.frozenUntil, st.stunnedUntil);
      const next = A + Math.max(restMs, controlEnd - A);
      const after = r.log.findIndex((l) => l.msg === st);
      r.until(() => (heal(r), r.all('dgWindup', after).some((x) => x.monsterId === m.id)), next - r.clock.now + 2 * TICK_MS, `${kind} / ${w}: it winds up again`);
      assert.equal(r.all('dgStrike', after).filter((s) => s.monsterId === m.id).length, 0, 'the cancelled blow never lands');
      const again = r.all('dgWindup', after).find((x) => x.monsterId === m.id)!;
      assert.equal(again.landsAt - windupMs, next, `${kind} / ${w}: not before restMs from the control, nor before it ends`);
      if (w === 'thunder') assert(controlEnd < A + restMs, 'the stun is shorter than the rest: it waited for the rest');
      else assert(controlEnd > A + restMs, 'the freeze is longer than the rest: at its end');
      assert.equal(r.all('dgMove', mark).filter((x) => x.monsterId === m.id).length, 0, 'it never left its place');
    }
  }
});

test('§4.1 4: frost stacks — one, two: 75 %, 50 % walking speed (the rest of the same route, from where it is); the third freezes 2 s and resets; one fades 8 s after the latest change (both kinds)', () => {
  for (const [i, kind] of KINDS.entries()) {
    const r = run({ seed: SEED + i, weapon: 'frost', stage: one(kind, 'left'), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    r.step(500);
    const speeds: number[] = [];
    let from = r.log.length;
    for (let k = 0; k < 2; k++) {
      const before = r.log.length;
      r.submit(m.name);
      const bolt = r.all('dgBolt', before)[0]!.bolt;
      const end = m.move.path.at(-1)!;
      r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgStatus', before).length > 0), 3000, 'the stack');
      const st = r.all('dgStatus', before)[0]!;
      assert.deepEqual([st.frostStacks, st.frozenUntil, st.at], [k + 1, 0, bolt.arriveAt]);
      const bi = indexOf(r, before, (l) => l.msg.t === 'dgBoltResult');
      assert.deepEqual(r.log.slice(bi, bi + 3).map((l) => l.msg.t), ['dgBoltResult', 'dgStatus', 'dgMove']);
      const mv = r.log[bi + 2]!.msg as Dg<'dgMove'>;
      assert.equal(mv.move.at, bolt.arriveAt);
      assert.deepEqual(mv.move.path.at(-1), end, 'the same route on');
      speeds.push(mv.move.speed);
    }
    assert.deepEqual(speeds, [walkSpeed(MONSTERS[kind], 1), walkSpeed(MONSTERS[kind], 2)]);
    assert.deepEqual(speeds, [MONSTERS[kind].speed * 0.75, MONSTERS[kind].speed * 0.5]);
    // fading: 8 s after the second stack, one goes (it walks faster again); 8 s later the other
    const second = r.all('dgStatus', from).at(-1)!;
    from = r.log.length;
    r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgStatus', from).length >= 2), 2 * FROST_STACK_DECAY_MS + 1000, 'two stacks fade');
    const fades = r.all('dgStatus', from);
    assert.deepEqual(fades.map((x) => [x.frostStacks, x.at]), [
      [1, second.at + FROST_STACK_DECAY_MS],
      [0, second.at + 2 * FROST_STACK_DECAY_MS],
    ]);
    // walking then, it goes on faster from that moment (the first fade: surely still on its way)
    const at = (t: number) => r.all('dgMove', from).filter((x) => x.monsterId === m.id && x.move.at === t);
    assert.deepEqual(at(fades[0]!.at).map((x) => x.move.speed), [walkSpeed(MONSTERS[kind], 1)]);
    for (const x of at(fades[1]!.at)) assert.equal(x.move.speed, MONSTERS[kind].speed);
    // three at once: the third freezes for 2 s, stacks back to 0
    r.step(200);
    from = r.log.length;
    for (let k = 0; k < 3; k++) r.submit(m.name);
    r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgStatus', from).length >= 3), 3000, 'three stacks');
    const st = r.all('dgStatus', from);
    const A = st[2]!.at;
    assert.deepEqual(st.map((x) => [x.frostStacks, x.frozenUntil]), [
      [1, 0],
      [2, 0],
      [0, A + FROST_STACK_FREEZE_MS],
    ]);
    assert.equal(m.state, 'held');
    assert.equal(m.frostDecayAt, 0, 'no fading with no stacks');
  }
});

test('§4.1 4: wind-ups and telegraphs keep their times with frost stacks', () => {
  // a melee wind-up after a stack added at the edge
  for (const kind of KINDS) {
    const r = run({ seed: SEED, weapon: 'frost', stage: one(kind, 'top') });
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    r.until(() => (heal(r), m.state === 'rest'), 120_000, 'at the edge');
    const from = r.log.length;
    r.submit(m.name);
    r.until(() => (heal(r), r.all('dgStatus', from).length > 0 && r.all('dgWindup', from).filter((x) => x.attack === 'melee').length > 1), 10_000, 'a stack, then wind-ups');
    assert.equal(m.frostStacks, 1);
    // (a stumpback's summons come between: the melee ones)
    const wus = r.all('dgWindup', from).filter((x) => x.attack === 'melee');
    assert.equal(wus[1]!.landsAt - wus[0]!.landsAt, m.def.melee!.restMs + m.def.melee!.windupMs);
  }
});

test('§4.1 4: the shatter — any bolt at a frozen monster thaws it, +80 power, no stack; the ultimate at a frozen one shatters, then freezes again (one dgStatus)', () => {
  for (const [i, kind] of KINDS.entries()) {
    const r = run({ seed: SEED + i, weapon: 'frost', stage: one(kind, 'left'), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    r.step(300);
    let from = r.log.length;
    for (let k = 0; k < 3; k++) r.submit(m.name);
    r.until(() => (heal(r), mirror.check(r.clock.now), m.state === 'held'), 3000, 'frozen');
    // a normal bolt at it while frozen
    from = r.log.length;
    r.submit(m.name);
    const bolt = r.all('dgBolt', from)[0]!.bolt;
    assert(bolt.arriveAt < m.frozenUntil, 'it lands in the freeze');
    const hp = m.hp;
    r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgStatus', from).length > 0), 3000, 'it lands');
    const res = r.all('dgBoltResult', from)[0]!;
    const shatter = scaledDamage(FROST_THAW_SHATTER_DMG, 100);
    assert.deepEqual([res.dmg, res.shatter, res.hp], [scaledDamage(frost.power, 100), shatter, hp - frost.power - shatter]);
    const st = r.all('dgStatus', from)[0]!;
    assert.deepEqual([st.frostStacks, st.frozenUntil, st.cancelled], [0, bolt.arriveAt, undefined], 'thawed at the shatter, no stack added');
    // then on its way at once: dgBoltResult → dgStatus → dgMove (walking, from the shatter)
    const bi = indexOf(r, from, (l) => l.msg.t === 'dgBoltResult');
    assert.deepEqual(r.log.slice(bi, bi + 3).map((l) => l.msg.t), ['dgBoltResult', 'dgStatus', 'dgMove']);
    assert.equal((r.log[bi + 2]!.msg as Dg<'dgMove'>).move.at, bolt.arriveAt);
    assert.equal(m.state, 'walk');
    // a stack, then the ultimate: frozen, stacks gone
    r.step(200);
    r.submit(m.name);
    r.until(() => (heal(r), m.frostStacks === 1), 3000, 'a stack');
    from = r.log.length;
    ult(r, m.name);
    r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgStatus', from).length > 0), 3000, 'the ultimate lands');
    const u = r.all('dgStatus', from)[0]!;
    assert.deepEqual([u.frostStacks, u.frozenUntil - u.at], [0, frost.ult.freezeMs]);
    assert.equal(r.all('dgBoltResult', from)[0]!.shatter, undefined, 'not frozen before: no shatter');
    // the ultimate at it frozen: one dgStatus, frozen again from then
    from = r.log.length;
    ult(r, m.name);
    const b2 = r.all('dgBolt', from)[0]!.bolt;
    assert(b2.arriveAt < m.frozenUntil);
    r.until(() => (heal(r), mirror.check(r.clock.now), r.all('dgBoltResult', from).length > 0), 3000, 'it lands');
    const res2 = r.all('dgBoltResult', from)[0]!;
    assert.deepEqual([res2.dmg, res2.shatter], [scaledDamage(frost.ult.power!, 100), shatter]);
    const st2 = r.all('dgStatus', from);
    assert.equal(st2.length, 1, 'one dgStatus');
    assert.deepEqual([st2[0]!.frozenUntil, st2[0]!.frostStacks], [b2.arriveAt + frost.ult.freezeMs!, 0], 'frozen again from the shatter');
    assert.deepEqual(about(r, from, m.id).filter((t) => t !== 'dgBolt' && t !== 'dgRename'), ['dgBoltResult', 'dgStatus'], 'still standing: no dgMove');
  }
});

test('§4.1 4 / appendix: a bolt that fells — the shatter’s damage included — sends dgGone, no dgStatus nor dgMove; the frost ultimate typed at a circle is wasted (as the wand’s)', () => {
  const r = run({ seed: SEED, weapon: 'frost', stage: only([{ atMs: 0, kind: 'mossling', side: 'left' }, { atMs: 0, kind: 'mossling', side: 'left' }]) });
  r.play();
  r.spawned(2);
  const [a] = r.room.monsters;
  tough(a!);
  r.step(300);
  for (let k = 0; k < 3; k++) r.submit(a!.name);
  r.until(() => a!.state === 'held', 3000, 'frozen');
  // 150 HP left: 100 from the bolt + 80 from the shatter fell it
  a!.hp = 150;
  const from = r.log.length;
  r.submit(a!.name);
  r.until(() => !r.mon(a!.id), 3000, 'it falls');
  const i = indexOf(r, from, (l) => l.msg.t === 'dgBoltResult');
  assert.deepEqual(r.log.slice(i, i + 2).map((l) => l.msg.t), ['dgBoltResult', 'dgGone']);
  assert.equal((r.log[i]!.msg as Dg<'dgBoltResult'>).shatter, scaledDamage(FROST_THAW_SHATTER_DMG, 100));
  assert.equal(about(r, from, a!.id).filter((t) => t === 'dgStatus' || t === 'dgMove').length, 0);
  // the ultimate at my own circle: nothing (rage spent, circle renamed); at another: a bolt that lands on the ground
  const own = r.circle();
  let f2 = r.log.length;
  ult(r, own.name);
  assert.deepEqual(r.types(f2), ['dgAction', 'dgRename']);
  assert.equal(r.room.wizard.rage, 0);
  const other = farFrom(r, own.id);
  f2 = r.log.length;
  ult(r, other.name);
  assert.deepEqual(r.types(f2), ['dgAction', 'dgBolt', 'dgRename']);
  assert.equal(r.all('dgBolt', f2)[0]!.bolt.monsterId, null);
});

test('§4.1 5: thunder — a normal bolt lands 0.1 s after the submit whatever the distance; the mark strikes where the monster is 2 s later (no transfer when it has left)', () => {
  // the first at the edge of my circle, the second just entered far away (two distances)
  const r = run({ seed: SEED, weapon: 'thunder', stage: only([{ atMs: 0, kind: 'mossling', side: 'left' }, { atMs: 30_000, kind: 'mossling', side: 'top' }]) });
  r.play();
  r.spawned(1);
  r.until(() => (heal(r), r.room.monsters[0]!.state !== 'walk'), 45_000, 'the first at the edge');
  r.spawned(2);
  r.step(100);
  const c = r.circle();
  const ms = r.room.monsters.map(tough);
  const dist = ms.map((m) => Math.hypot(r.pos(m).x - c.x, r.pos(m).y - c.y));
  assert(Math.abs(dist[0]! - dist[1]!) > 50, 'two distances');
  let from = r.log.length;
  for (const m of ms) r.submit(m.name);
  const bolts = r.all('dgBolt', from).map((b) => b.bolt);
  assert.deepEqual(bolts.map((b) => b.arriveAt - b.launchAt), [thunder.castMs, thunder.castMs]);
  r.step(thunder.castMs! + TICK_MS);
  const res = r.all('dgBoltResult', from);
  assert.deepEqual(res.map((x) => [x.result, x.dmg]), [
    ['hit', thunder.power],
    ['hit', thunder.power],
  ]);
  assert(r.log.filter((l) => l.msg.t === 'dgBoltResult').slice(-2).every((l) => l.at - bolts[0]!.launchAt <= thunder.castMs! + TICK_MS), 'on the first tick after 0.1 s');
  assert.deepEqual(r.all('dgStatus', from), [], 'a normal bolt changes nothing else');
  // the mark on a monster that leaves before the strike: gone, where it left, and nothing after
  const m = ms[0]!;
  from = r.log.length;
  ult(r, m.name);
  const mark = r.all('dgBolt', from)[0]!.bolt;
  assert.deepEqual([mark.ult, mark.monsterId, mark.arriveAt - mark.launchAt], [true, m.id, thunder.ult.markMs]);
  r.step(500);
  m.hp = 50;
  r.submit(m.name);
  r.until(() => !r.mon(m.id), 1000, 'it falls');
  const was = moveAt(m.move, r.clock.now);
  const goneAt = r.log.length;
  r.until(() => r.all('dgBoltResult', goneAt).length > 0, 3000, 'the strike');
  const g = r.all('dgBoltResult', goneAt)[0]!;
  assert.deepEqual([g.boltId, g.result, g.x, g.y, g.dmg], [mark.id, 'gone', Math.round(was.x * 10) / 10, Math.round(was.y * 10) / 10, 0]);
  r.step(1000);
  assert.deepEqual(r.types(goneAt).filter((t) => t !== 'dgWindup' && t !== 'dgStrike' && t !== 'dgMove'), ['dgBoltResult'], 'nothing after');
});

test('§4.1 5: the thunder ultimate typed at a circle marks the monster nearest that circle whose name is not put away (only if all are: the nearest of all); none out: no bolt', () => {
  const r = run({ seed: SEED, weapon: 'thunder', stage: only([{ atMs: 2000, kind: 'mossling', side: 'left' }, { atMs: 2000, kind: 'mossling', side: 'right' }, { atMs: 2000, kind: 'stump', side: 'top' }]) });
  r.play();
  const w = r.room.wizard;
  // none out: dgAction → dgRename (circle), rage spent, no bolt
  let from = r.log.length;
  ult(r, r.circle().name);
  assert.deepEqual(r.types(from), ['dgAction', 'dgRename']);
  assert.equal(w.rage, 0);
  r.spawned(3);
  r.step(1500);
  r.room.monsters.forEach(tough);
  const nearest = (c: { x: number; y: number }, named: boolean) =>
    [...r.room.monsters].filter((m) => !named || m.name).sort((a, b) => Math.hypot(r.pos(a).x - c.x, r.pos(a).y - c.y) - Math.hypot(r.pos(b).x - c.x, r.pos(b).y - c.y) || a.id - b.id)[0]!;
  for (const c of r.room.circles) {
    from = r.log.length;
    const t = nearest(c, true);
    const word = c.name;
    ult(r, word);
    assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgRename'], 'no rename of the monster (its name stays)');
    const act = r.all('dgAction', from)[0]!;
    assert.deepEqual([act.kind, act.to], ['ult', c.id]);
    const b = r.all('dgBolt', from)[0]!.bolt;
    assert.deepEqual([b.monsterId, b.ult, b.arriveAt - b.launchAt], [t.id, true, thunder.ult.markMs]);
    assert.equal(r.all('dgRename', from)[0]!.on, 'circle');
    r.step(100);
  }
  r.step(2500);
  // the nearest to my circle has its name put away (by hand: lethal bolts in flight) — the next nearest is marked
  const c = r.circle();
  const first = nearest(c, true);
  first.hp = 50;
  r.submit(first.name);
  assert.equal(first.name, '', 'put away');
  from = r.log.length;
  ult(r, c.name);
  assert.equal(r.all('dgBolt', from)[0]!.bolt.monsterId, nearest(c, true).id);
  assert.notEqual(nearest(c, true).id, first.id);
  // every name put away: the nearest of all; lethal: its (empty) name is not sent again
  r.step(100);
  for (const m of r.room.monsters) {
    if (!m.name) continue;
    m.hp = Math.min(m.hp, 50);
    r.submit(m.name);
  }
  assert(r.room.monsters.every((m) => !m.name));
  from = r.log.length;
  ult(r, c.name);
  assert.equal(r.all('dgBolt', from)[0]!.bolt.monsterId, nearest(c, false).id);
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgRename']);
});

test('§4.1 5 / appendix: the thunder ultimate at a monster — dgAction, dgBolt, dgRename; it lands on a wind-up: dgBoltResult → dgStatus (stunned, cancelled) and the blow never lands', () => {
  const r = run({ seed: SEED, weapon: 'thunder', stage: one('mossling', 'left') });
  r.play();
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  r.step(500);
  const from = r.log.length;
  ult(r, m.name);
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgRename']);
  assert.deepEqual([r.all('dgAction', from)[0]!.to, r.all('dgRename', from)[0]!.id], [-1, m.id]);
  const { r: r2, m: m2, bolt } = hitInWindup('mossling', 'thunder', SEED);
  const mark = r2.log.length;
  r2.until(() => (heal(r2), r2.all('dgStatus', mark).length > 0), 3000, 'the strike');
  const i = indexOf(r2, mark, (l) => l.msg.t === 'dgBoltResult');
  assert.deepEqual(r2.log.slice(i, i + 2).map((l) => l.msg.t), ['dgBoltResult', 'dgStatus']);
  const st = r2.log[i + 1]!.msg as Dg<'dgStatus'>;
  assert.deepEqual([st.cancelled, st.stunnedUntil], ['melee', bolt.arriveAt + thunder.ult.stunMs!]);
  assert.equal(m2.windup, null);
});

/** A vine run: one tough mossling standing at the edge of my circle (ring 1), resting between blows. */
function vineAtEdge(seed: number) {
  const r = run({ seed, weapon: 'vine', stage: one('mossling', 'top') });
  r.play();
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  r.until(() => (heal(r), m.state === 'rest' || m.state === 'windup'), 60_000, 'at the edge');
  return { r, m };
}

/** HP a monster lost between two looks, without the bolts that landed meanwhile. */
function bitten(r: Run, m: Monster, from: number, hpBefore: number): number {
  const bolts = r.all('dgBoltResult', from).filter((b) => b.monsterId === m.id).reduce((n, b) => n + b.dmg, 0);
  return hpBefore - m.hp - bolts;
}

test('§4.1 6: vine — a seed grows a patch where it lands (dgBoltResult → dgVine), gone after 15 s with no message; awake, each patch bites 8 a second, two patches twice; half heals the wizard', () => {
  const { r, m } = vineAtEdge(SEED);
  const w = r.room.wizard;
  assert(vinesAwake(w, r.clock.now), 'stood since the start');
  let from = r.log.length;
  r.submit(m.name);
  const seed = r.all('dgBolt', from)[0]!.bolt;
  assert.equal(seed.arriveAt - seed.launchAt, Math.round((SHOT_BASE_MS + (DUNGEON.CIRCLE_R + m.def.radius) / SHOT_SPEED) / vine.speedMul), 'speed × 0.6');
  r.until(() => (heal(r), r.all('dgVine', from).length > 0), 3000, 'it lands');
  const bi = indexOf(r, from, (l) => l.msg.t === 'dgBoltResult');
  assert.deepEqual(r.log.slice(bi, bi + 2).map((l) => l.msg.t), ['dgBoltResult', 'dgVine']);
  const res = r.log[bi]!.msg as Dg<'dgBoltResult'>;
  const v = r.all('dgVine', from)[0]!.vine;
  assert.deepEqual([v.x, v.y, v.r, v.from, v.until], [res.x, res.y, DUNGEON.VINE_R, seed.arriveAt, seed.arriveAt + DUNGEON.VINE_PATCH_MS]);
  assert.equal(res.dmg, scaledDamage(vine.power, 100));
  assert.deepEqual(r.room.state(r.clock.now).vines, [v]);
  // one patch: 8 a second; the wizard heals half (his HP lowered first; blows taken are added back)
  r.room.set(600, undefined, r.clock.now);
  const per = scaledDamage(VINE_DPS_PER_LAYER, 100);
  const look = (ms: number) => {
    const f = r.log.length;
    const hp = m.hp;
    const whp = w.hp;
    r.step(ms);
    const took = bitten(r, m, f, hp);
    const blows = r.all('dgStrike', f).reduce((n, s) => n + s.dmg, 0);
    return { took, healed: w.hp - whp + blows };
  };
  let o = look(4000);
  assert(Math.abs(o.took - 4 * per) <= 1, `one patch: ${o.took} in 4 s`);
  assert(Math.abs(o.healed - o.took / 2) <= 1, `healed ${o.healed} of ${o.took}`);
  // a second seed at the same monster (it stands still): two patches, each bites
  from = r.log.length;
  r.submit(m.name);
  r.until(() => r.all('dgVine', from).length > 0, 3000, 'the second patch');
  o = look(4000);
  assert(Math.abs(o.took - 8 * per) <= 1, `two patches: ${o.took} in 4 s`);
  // the first patch runs out at its `until` (no message); the state drops it
  r.until(() => (heal(r), r.clock.now >= v.until), 20_000, 'the first patch’s end');
  r.tick();
  assert.equal(r.room.state(r.clock.now).vines.length, 1);
  assert.equal(r.all('dgVine').length, 2, 'no message when one runs out');
  // healing never passes the cap
  r.room.set(w.hpMax, undefined, r.clock.now);
  for (let k = 0; k < 40; k++) {
    r.tick();
    assert(w.hp <= w.hpMax);
  }
});

test('§4.1 6: vines sleep while a teleport channels and while the shield is up; awake 1.5 s after the landing or the shield’s end', () => {
  const { r, m } = vineAtEdge(SEED);
  const w = r.room.wizard;
  const from = r.log.length;
  r.submit(m.name);
  r.submit(m.name);
  r.until(() => r.all('dgVine', from).length === 2, 3000, 'two patches');
  // the shield: no bite from raising it to 1.5 s after it ends (a blow may break it: then its invulnerability's end)
  const watch = (until: () => number, what: string) => {
    let last = m.hp;
    let woke = 0;
    while (!woke || r.clock.now < woke + 1000) {
      r.tick();
      const awake = vinesAwake(w, r.clock.now);
      if (!awake) assert.equal(m.hp, last, `${what}: no bite while asleep`);
      if (awake && !woke) {
        woke = r.clock.now;
        assert(woke >= until() + VINE_WAKE_MS && woke < until() + VINE_WAKE_MS + TICK_MS, `${what}: awake 1.5 s after`);
      }
      last = m.hp;
    }
    return last;
  };
  const before = m.hp;
  r.submit(r.circle().name);
  assert(w.shieldUntil > r.clock.now && !vinesAwake(w, r.clock.now), 'asleep at once');
  const hp = watch(() => w.shieldUntil, 'shield');
  assert(hp < before, 'and bites again once awake');
  // a teleport away and straight back (the mossling returns to its place in the patches)
  const away = farFrom(r, w.circleId);
  const home = w.circleId;
  r.submit(away.name);
  assert(!vinesAwake(w, r.clock.now), 'asleep from the cast');
  r.until(() => w.circleId === away.id, 1000, 'landed away');
  r.tick();
  r.submit(r.room.circles[home]!.name);
  const hp2 = m.hp;
  r.until(() => w.circleId === home, 1000, 'landed home');
  watch(() => w.landedAt, 'teleport');
  assert(m.hp < hp2, 'bites again once awake');
});

/**
 * docs/SPEC-pve-staffs.md §1.5: the order the vine ultimate picks monsters round `c` — worked out here on its own: names
 * not put away first, near to far (centre to `c`), then the put-away ones near to far; equal distances: the smaller id.
 */
function seedOrder(r: Run, c: { x: number; y: number }, but?: Monster): number[] {
  const d = (m: Monster) => Math.hypot(r.pos(m).x - c.x, r.pos(m).y - c.y);
  return r.room.monsters
    .filter((m) => m !== but)
    .sort((a, b) => Number(!a.name) - Number(!b.name) || d(a) - d(b) || a.id - b.id)
    .map((m) => m.id);
}

/**
 * Ticks until every bolt in `bolts` has landed; each tick in which one lands with no blow on the wizard must leave the
 * resonance as it was (an ultimate's hit gives none). Returns how many such ticks were checked.
 */
function landAll(r: Run, bolts: { id: number }[]): number {
  let checked = 0;
  const ids = new Set(bolts.map((b) => b.id));
  const done = () => r.all('dgBoltResult').filter((x) => ids.has(x.boltId)).length === ids.size;
  for (let k = 0; k < 400 && !done(); k++) {
    const f = r.log.length;
    const rage = r.room.wizard.rage;
    r.tick();
    heal(r);
    const landed = r.all('dgBoltResult', f).filter((x) => ids.has(x.boltId));
    if (landed.length && !r.all('dgStrike', f).length) {
      checked++;
      assert.equal(r.room.wizard.rage, rage, 'an ultimate seed gives no resonance');
      for (const x of landed) assert.equal(x.rage, rage);
    }
  }
  assert(done(), 'every seed landed');
  return checked;
}

test('§4.1 6: the vine ultimate at a monster — up to VINE_ULT_SEEDS seeds, one per monster: the typed one first, the rest nearest my circle (names not put away first); power 60, speed × 0.6, a patch where each lands, no resonance', () => {
  assert.equal(DUNGEON.VINE_ULT_SEEDS, 5);
  const sides = ['top', 'right', 'bottom', 'left', 'top', 'right', 'bottom'] as const;
  const r = run({ seed: SEED, weapon: 'vine', stage: only(sides.map((side, k) => ({ atMs: k * 150, kind: 'mossling' as const, side }))) });
  r.play();
  r.spawned(7);
  r.step(800);
  r.room.monsters.forEach(tough);
  const w = r.room.wizard;
  const home = r.circle();
  // the typed monster: the one farthest from my circle (it is in, though four nearer ones are not counted before it)
  const typed = r.room.monsters.find((m) => m.id === seedOrder(r, home).at(-1))!;
  const want = [typed.id, ...seedOrder(r, home, typed).slice(0, DUNGEON.VINE_ULT_SEEDS - 1)];
  const flights = new Map(r.room.monsters.map((m) => [m.id, flightAt(r, m, 'vine', true)]));
  const name0 = typed.name;
  let from = r.log.length;
  ult(r, typed.name);
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt', 'dgRename'], `SEED=${SEED}`);
  const act = r.all('dgAction', from)[0]!;
  assert.deepEqual([act.kind, act.to, act.rage, w.rage], ['ult', -1, 0, 0]);
  const bolts = r.all('dgBolt', from).map((b) => b.bolt);
  assert.deepEqual(bolts.map((b) => b.monsterId), want, `SEED=${SEED}: the typed one, then the nearest four`);
  for (const b of bolts) {
    assert.deepEqual([b.ult, b.weapon, b.fromCircle, b.launchAt], [true, 'vine', w.circleId, r.clock.now]);
    assert.equal(b.arriveAt - b.launchAt, flights.get(b.monsterId!), 'each its own flight (speed × 0.6)');
  }
  const rn = r.all('dgRename', from)[0]!;
  assert.deepEqual([rn.on, rn.id], ['monster', typed.id]);
  assert.notEqual(typed.name, name0, 'the typed monster takes a new name; the others keep theirs');
  assert(landAll(r, bolts) > 0, 'resonance checked on a landing');
  const results = r.all('dgBoltResult', from);
  assert.deepEqual(results.map((x) => x.boltId).sort((a, b) => a - b), bolts.map((b) => b.id).sort((a, b) => a - b));
  for (const x of results) {
    assert.deepEqual([x.result, x.dmg], ['hit', scaledDamage(vine.power, 100)]);
    const i = indexOf(r, from, (l) => l.msg.t === 'dgBoltResult' && l.msg.boltId === x.boltId);
    const v = r.log[i + 1]!.msg as Dg<'dgVine'>;
    assert.equal(v.t, 'dgVine', 'each seed grows its own patch right after its result');
    assert.deepEqual([v.vine.x, v.vine.y, v.vine.r], [x.x, x.y, DUNGEON.VINE_R]);
  }
  assert.equal(r.all('dgVine', from).length, DUNGEON.VINE_ULT_SEEDS);

  // three names put away (by hand: lethal bolts in flight at the three nearest): the seeds go to the four named ones, then
  // the nearest put-away one; at my own circle's name: nearest that circle, then the circle renamed
  r.step(500);
  const lowered: Monster[] = [];
  for (const id of seedOrder(r, home).slice(0, 3)) {
    const m = r.mon(id)!;
    lowered.push(m);
    m.hp = 50;
    r.submit(m.name);
    assert.equal(m.name, '', 'put away');
  }
  const order = seedOrder(r, home);
  assert.deepEqual(order.slice(4).map((id) => !r.mon(id)!.name), [true, true, true], 'the put-away ones come last');
  from = r.log.length;
  ult(r, home.name);
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt', 'dgBolt', 'dgRename'], `SEED=${SEED}`);
  assert.deepEqual(r.all('dgBolt', from).map((b) => b.bolt.monsterId), order.slice(0, 5), `SEED=${SEED}`);
  assert.deepEqual([r.all('dgAction', from)[0]!.to, r.all('dgRename', from)[0]!.on, r.all('dgRename', from)[0]!.id], [home.id, 'circle', home.id]);
  assert(lowered.some((m) => m.id === order[4]));
});

test('§4.1 6: the vine ultimate at a circle — fewer monsters, fewer seeds, nearest that circle; a monster the bolts in flight now fell has its name put away (after every dgBolt, before the circle); none out: one seed on the circle’s centre', () => {
  const r = run({ seed: SEED, weapon: 'vine', stage: only([{ atMs: 2000, kind: 'mossling', side: 'left' }, { atMs: 2000, kind: 'mossling', side: 'right' }, { atMs: 2000, kind: 'stump', side: 'top' }]) });
  r.play();
  const w = r.room.wizard;
  // none out: one seed to the typed circle's centre (my own and another), a patch there
  for (const c of [r.circle(), farFrom(r, w.circleId)]) {
    const from = r.log.length;
    ult(r, c.name);
    assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgRename']);
    const b = r.all('dgBolt', from)[0]!.bolt;
    assert.deepEqual([b.monsterId, b.x, b.y, b.fromCircle, b.ult], [null, c.x, c.y, w.circleId, true]);
    assert.deepEqual([r.all('dgRename', from)[0]!.on, r.all('dgRename', from)[0]!.id], ['circle', c.id]);
    assert.equal(w.rage, 0);
    r.until(() => r.all('dgVine', from).length > 0, 3000, 'it lands');
    const i = indexOf(r, from, (l) => l.msg.t === 'dgBoltResult');
    assert.deepEqual(r.log.slice(i, i + 2).map((l) => l.msg.t), ['dgBoltResult', 'dgVine']);
    assert.equal((r.log[i]!.msg as Dg<'dgBoltResult'>).result, 'ground');
    assert.deepEqual([r.all('dgVine', from)[0]!.vine.x, r.all('dgVine', from)[0]!.vine.y], [c.x, c.y]);
  }
  r.spawned(3);
  r.step(1500);
  r.room.monsters.forEach(tough);
  // three out: three seeds, nearest the typed circle, for each circle
  for (const c of r.room.circles) {
    const from = r.log.length;
    const want = seedOrder(r, c);
    ult(r, c.name);
    assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgBolt', 'dgBolt', 'dgRename'], `SEED=${SEED}`);
    assert.deepEqual(r.all('dgBolt', from).map((b) => b.bolt.monsterId), want, `SEED=${SEED}: circle ${c.id}`);
    assert.equal(r.all('dgAction', from)[0]!.to, c.id);
    assert.equal(w.rage, 0);
    r.step(100);
  }
  // the second nearest has 50 HP: its seed fells it — its name is put away, after the bolts and before the circle
  const c = farFrom(r, w.circleId);
  const want = seedOrder(r, c);
  const low = r.mon(want[1]!)!;
  // (the seeds already flying at it count: one more seed of 60 makes them enough)
  low.hp = low.incoming + 50;
  const from = r.log.length;
  ult(r, c.name);
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgBolt', 'dgBolt', 'dgRename', 'dgRename'], `SEED=${SEED}`);
  const [lk, cr] = r.all('dgRename', from);
  assert.deepEqual([lk!.on, lk!.id, lk!.name, cr!.on, cr!.id], ['monster', low.id, '', 'circle', c.id]);
  assert.equal(low.name, '');
});

test('§4.1 6: the vine ultimate with one monster out is one seed (an ordinary seed\'s power, no resonance); a vine bite that fells is dgGone vine', () => {
  const { r, m } = vineAtEdge(SEED);
  const from = r.log.length;
  ult(r, m.name);
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgRename']);
  assert.equal(r.room.wizard.rage, 0, 'resonance spent');
  // (blows on the wizard at the edge give resonance meanwhile: landAll checks only the landings without one)
  landAll(r, r.all('dgBolt', from).map((b) => b.bolt));
  const res = r.all('dgBoltResult', from)[0]!;
  assert.deepEqual([res.result, res.dmg], ['hit', scaledDamage(vine.power, 100)], 'docs/SPEC-vine-buff.md: an ordinary seed\'s power, as the fake room');
  // felled by a bite
  m.hp = 3;
  const f = r.log.length;
  r.until(() => !r.mon(m.id), 2000, 'bitten to death');
  assert.deepEqual(r.all('dgGone', f).map((g) => [g.monsterId, g.cause]), [[m.id, 'vine']]);
});

test('§4.1 6: a seed whose target left grows its patch where the target was (dgBoltResult gone → dgVine)', () => {
  // a second monster much later keeps the wave (and the bolts) going
  const r = run({ seed: SEED, weapon: 'vine', stage: only([{ atMs: 0, kind: 'mossling', side: 'left' }, { atMs: 60_000, kind: 'mossling', side: 'right' }]) });
  r.play();
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  r.step(300);
  const from = r.log.length;
  r.submit(m.name);
  r.step(200);
  r.submit(m.name);
  // the first seed fells it (by hand: 1 HP left), the second finds it gone
  m.hp = 1;
  r.until(() => r.all('dgVine', from).length === 2, 5000, 'both seeds landed');
  const results = r.all('dgBoltResult', from);
  assert.deepEqual(results.map((b) => b.result), ['hit', 'gone']);
  assert.deepEqual([results[1]!.x, results[1]!.y], [results[0]!.x, results[0]!.y], 'gone: where it left');
  const vines = r.all('dgVine', from).map((x) => x.vine);
  for (const [k, b] of results.entries()) assert.deepEqual([vines[k]!.x, vines[k]!.y], [b.x, b.y], `${b.result}: the patch where it landed`);
  const i = indexOf(r, from, (l) => l.msg.t === 'dgBoltResult');
  assert.deepEqual(r.log.slice(i, i + 3).map((l) => l.msg.t), ['dgBoltResult', 'dgVine', 'dgGone']);
});

/** A random player for `weapon`: shots at random monsters, the ultimate whenever full (at a monster or a circle), teleports now and then. */
function randomPlay(r: Run, rng: () => number, hops: boolean, next: { shot: number; hop: number }) {
  const w = r.room.wizard;
  if (w.teleportTo !== null) return;
  if (hops && r.clock.now >= next.hop) {
    next.hop = r.clock.now + 1500 + rng() * 6000;
    const others = r.room.circles.filter((c) => c.id !== w.circleId);
    r.submit(others[Math.floor(rng() * others.length)]!.name);
    return;
  }
  if (r.clock.now < next.shot) return;
  next.shot = r.clock.now + 150 + rng() * 900;
  const ts = r.room.monsters.filter((m) => m.name);
  if (w.rage >= RAGE_MAX && rng() < 0.3) return r.submit(r.room.circles[Math.floor(rng() * 3)]!.name.toUpperCase());
  if (!ts.length) return;
  const t = ts[Math.floor(rng() * ts.length)]!;
  r.submit(w.rage >= RAGE_MAX ? t.name.toUpperCase() : t.name);
}

test('§4.1 8: random runs with the five staffs — the client’s moveAt (with speeds changing and controls) and its stacks and controls equal the room’s; no body in a circle', () => {
  let statuses = 0;
  let held = 0;
  let vines = 0;
  let multiSeed = 0;
  for (let i = 0; i < 10; i++) {
    const weapon = (['frost', 'thunder', 'vine', 'frost', 'wand', 'fire', 'frost', 'thunder', 'vine', 'frost'] as const)[i]!;
    const rng = seeded(SEED + 700 + i);
    const spawns: SpawnDef[] = [];
    for (let k = 0; k < 16; k++) spawns.push({ atMs: Math.floor(rng() * 20_000), kind: k % 6 === 0 ? 'stump' : 'mossling', side: (['top', 'right', 'bottom', 'left'] as const)[Math.floor(rng() * 4)]! });
    spawns.sort((a, b) => a.atMs - b.atMs);
    const r = run({ seed: SEED + i, weapon, stage: only(spawns), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    const next = { shot: r.clock.now + 500, hop: r.clock.now + 3000 };
    while (!r.room.ended && r.room.phase === 'playing' && r.clock.now < r.room.playStartedAt + 60_000) {
      const prev = r.clock.now;
      r.tick();
      heal(r);
      mirror.check(prev + rng() * TICK_MS);
      mirror.check(r.clock.now);
      held += r.room.monsters.filter((m) => m.state === 'held').length;
      randomPlay(r, rng, i % 2 === 1, next);
    }
    statuses += r.all('dgStatus').length;
    vines += r.all('dgVine').length;
    if (weapon !== 'vine') continue;
    // §1.5: each vine ultimate is its dgAction then up to VINE_ULT_SEEDS dgBolts, one per monster
    const ts = r.log.map((l) => l.msg).filter((m) => m.t !== 'dgTick');
    for (const [k, m] of ts.entries()) {
      if (m.t !== 'dgAction' || m.kind !== 'ult') continue;
      const seeds: (number | null)[] = [];
      for (let j = k + 1; j < ts.length && ts[j]!.t === 'dgBolt'; j++) seeds.push((ts[j] as Dg<'dgBolt'>).bolt.monsterId);
      assert(seeds.length >= 1 && seeds.length <= DUNGEON.VINE_ULT_SEEDS, `SEED=${SEED}: ${seeds.length} seeds`);
      assert.equal(new Set(seeds).size, seeds.length, `SEED=${SEED}: one seed per monster`);
      if (seeds.length > 1) multiSeed++;
    }
  }
  assert(statuses > 20 && held > 40 && vines > 10 && multiSeed > 0, `${statuses} dgStatus, ${held} held monster-ticks, ${vines} patches, ${multiSeed} vine ultimates of several seeds`);
});

test('§4.1 7: the walking speed of every kind under every stack count is walkSpeed (the data, no kind looked at)', () => {
  for (const kind of KINDS) for (let s = 0; s < 3; s++) assert.equal(walkSpeed(MONSTERS[kind], s), MONSTERS[kind].speed * (1 - s * DUNGEON.FROST_SLOW_PER_STACK));
});
