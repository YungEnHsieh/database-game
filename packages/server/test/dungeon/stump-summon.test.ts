/**
 * docs/SPEC-pve-stump-summon.md 怎麼驗收 2 (server): the stumpback summons mosslings on a clock — first 4 s after it
 * entered, standing still for 1.5 s (dgMove, dgWindup summon), then two beside it; at most three of its own alive (fewer
 * then, none at the cap until one falls); a freeze in the telegraph cancels it and the next waits 10 s; a stomp being
 * wound up when the time comes is finished first; no root spike anywhere. Far from every circle it summons all the same, every message sent.
 * Fake clock, seeded rng (a failure prints SEED). Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUNGEON, MONSTERS, RAGE_MAX, SHOT_BASE_MS, SHOT_SPEED, STAGES, TICK_MS, WEAPONS, moveAt, type Side, type SpawnDef } from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { SEED } from '../support/seed.js';
import { checkGeometry, clientMirror, run, stageWith, type Dg, type Run, type RunOpts } from './support.js';

const stump = MONSTERS.stump;
const summon = stump.summon!;
const mossling = MONSTERS.mossling;
const woods = STAGES['woods-1'];
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
const oneStump = (side: Side = 'top', extra: SpawnDef[] = []) => stageWith([{ spawns: [{ atMs: 0, kind: 'stump', side }, ...extra], limitMs: 0 }]);
/** So many HP that nothing here fells it. */
const tough = (m: Monster) => ((m.hp = m.hpMax = 1_000_000), m);
/** Its summon wind-ups so far. */
const summonsOf = (r: Run, id: number, from = 0) => r.all('dgWindup', from).filter((w) => w.monsterId === id && w.attack === 'summon');
/** The monsters it summoned, as the room has them. */
const itsOwn = (r: Run, id: number) => r.room.monsters.filter((m) => m.from === id);

/** A stumpback from the top, on its way for a while. */
function walking(o: Partial<RunOpts> = {}) {
  const r = run({ seed: SEED, stage: oneStump('top'), check: checkGeometry, ...o });
  const mirror = clientMirror(r);
  r.play();
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
  return { r, m, mirror, until };
}

test('stump summon 2: 4 s after entering it stops (one-point dgMove, then dgWindup summon, circle -1), stands 1.5 s, then two mosslings come out beside it (dgSpawn from it, no dgStrike) and it walks on', () => {
  const { r, m, until } = walking();
  const born = m.born;
  until(() => summonsOf(r, m.id).length === 1, summon.firstMs + 1000, 'the first summon');
  const wu = summonsOf(r, m.id)[0]!;
  const start = born + summon.firstMs;
  assert.deepEqual([wu.circleId, wu.landsAt], [-1, start + summon.telegraphMs], 'as soon as 4 s have passed, 1.5 s of telegraph');
  const wi = r.log.findIndex((l) => l.msg === wu);
  const stop = r.log[wi - 1]!.msg as Dg<'dgMove'>;
  assert.deepEqual([stop.t, stop.monsterId, stop.move.at, stop.move.path.length], ['dgMove', m.id, start, 1], 'a one-point dgMove first (it was walking)');
  assert.equal(m.state, 'summon');
  const still = moveAt(m.move, start);
  // it stands still for the telegraph
  until(() => {
    if (r.clock.now < wu.landsAt) assert.deepEqual(r.pos(m), still, 'it stands still while it summons');
    return itsOwn(r, m.id).length > 0;
  }, summon.telegraphMs + 100, 'its mosslings come out');
  const sp = r.all('dgSpawn').filter((s) => s.from === m.id);
  assert.equal(sp.length, summon.count);
  const R = stump.radius + mossling.radius + DUNGEON.MONSTER_SPACE;
  for (const s of sp) {
    assert.deepEqual([s.monster.kind, s.monster.hp, s.monster.move.at], ['mossling', mossling.hp, wu.landsAt]);
    const [x, y] = s.monster.move.path[0]!;
    assert(Math.abs(Math.hypot(x - still.x, y - still.y) - R) < 1e-6, 'out of the ground beside it');
    for (const c of r.room.circles) assert(Math.hypot(x - c.x, y - c.y) >= DUNGEON.CIRCLE_R + mossling.radius - 1e-6, 'not in a circle');
    assert.equal(r.mon(s.monster.id)!.wave, m.wave, 'its wave');
  }
  // the order: its mosslings' dgSpawns, then it walks on (dgMove from that moment); never a dgStrike
  const si = r.log.findIndex((l) => l.msg === sp[0]);
  const next = r.log.slice(si + sp.length).find((l) => l.msg.t !== 'dgTick' && 'monsterId' in l.msg && l.msg.monsterId === m.id)!.msg as Dg<'dgMove'>;
  assert.deepEqual([next.t, next.move.at], ['dgMove', wu.landsAt], 'then it walks on');
  assert.equal(m.state, 'walk');
  assert.equal(r.all('dgStrike').filter((s) => s.monsterId === m.id).length, 0, 'a summon has no dgStrike');
  assert.equal(m.summonReadyAt, wu.landsAt + summon.everyMs);
  assert.equal(r.room.summonedCount, summon.count);
});

test('stump summon 2: two of its own alive — the next brings one; three — none, until one falls, then at once', () => {
  const { r, m, until } = walking();
  until(() => summonsOf(r, m.id).length === 1 && itsOwn(r, m.id).length === 2, 7000, 'the first two');
  for (const o of itsOwn(r, m.id)) tough(o);
  const first = summonsOf(r, m.id)[0]!;
  // the next: everyMs after the first came out, one mossling (min(2, 3 − 2))
  until(() => summonsOf(r, m.id).length === 2, summon.everyMs + 500, 'the second summon');
  const second = summonsOf(r, m.id)[1]!;
  assert.equal(second.landsAt - summon.telegraphMs, first.landsAt + summon.everyMs);
  until(() => r.clock.now >= second.landsAt, summon.telegraphMs + 100, 'it completes');
  assert.equal(itsOwn(r, m.id).length, 3, 'one more: three');
  assert.equal(r.all('dgSpawn').filter((s) => s.from === m.id && s.monster.move.at === second.landsAt).length, 1, 'just one came out');
  for (const o of itsOwn(r, m.id)) tough(o);
  // three alive: its time comes and goes — it waits
  const due = second.landsAt + summon.everyMs;
  assert.equal(m.summonReadyAt, due);
  until(() => r.clock.now >= due + 2000, summon.everyMs + 3000, 'well past its time');
  assert.equal(summonsOf(r, m.id).length, 2, 'no summon with three alive');
  // one falls (a bolt that fells it): the summon starts the moment it leaves
  const victim = itsOwn(r, m.id)[0]!;
  victim.hp = victim.hpMax = 50;
  r.submit(victim.name);
  const bolt = r.last('dgBolt')!.bolt;
  until(() => summonsOf(r, m.id).length === 3, 3000, 'the third summon');
  const third = summonsOf(r, m.id)[2]!;
  assert.equal(third.landsAt - summon.telegraphMs, bolt.arriveAt, 'at once, when one of the three fell');
  const gi = r.log.findIndex((l) => l.msg.t === 'dgGone' && l.msg.monsterId === victim.id);
  assert(gi >= 0 && gi < r.log.findIndex((l) => l.msg === third), 'after its dgGone');
  until(() => r.clock.now >= third.landsAt, summon.telegraphMs + 100, 'it completes');
  assert.equal(itsOwn(r, m.id).length, 3, 'one more again (two were alive)');
  assert.equal(r.room.summonedCount, 4);
});

test('stump summon 2: frozen in the telegraph — no mossling, dgStatus cancelled summon (no dgMove: it stood already), the next 10 s after the freeze; a stun cancels it too', () => {
  for (const weapon of ['frost', 'thunder'] as const) {
    const { r, m, until } = walking({ weapon });
    const due = m.born + summon.firstMs;
    const c = r.circle();
    const flight = () => {
      const fixed = WEAPONS[weapon].ult.markMs;
      if (fixed !== undefined) return fixed;
      const p = r.pos(m);
      return Math.round((SHOT_BASE_MS + Math.hypot(p.x - c.x, p.y - c.y) / SHOT_SPEED) / WEAPONS[weapon].speedMul);
    };
    // the control lands 100–150 ms into the telegraph
    let from = r.log.length;
    until(() => {
      if (r.clock.now + flight() < due + 100) return false;
      r.room.set(undefined, RAGE_MAX, r.clock.now);
      r.submit(m.name.toUpperCase());
      return true;
    }, summon.firstMs + 2000, 'the moment to fire');
    const bolt = r.all('dgBolt', from)[0]!.bolt;
    until(() => r.all('dgStatus', from).length > 0, 3000, 'the control lands');
    const wu = summonsOf(r, m.id)[0]!;
    assert(bolt.arriveAt > wu.landsAt - summon.telegraphMs && bolt.arriveAt < wu.landsAt, `fixture (${weapon}): in the telegraph`);
    const st = r.all('dgStatus', from)[0]!;
    assert.deepEqual([st.monsterId, st.cancelled, st.at], [m.id, 'summon', bolt.arriveAt]);
    const si = r.log.findIndex((l) => l.msg === st);
    assert.equal(r.log[si - 1]!.msg.t, 'dgBoltResult');
    assert(!r.log.slice(si + 1).some((l) => l.msg.t === 'dgMove' && l.msg.monsterId === m.id && l.msg.move.at === st.at), 'no dgMove at the control');
    assert.equal(m.windup, null);
    from = r.log.length;
    until(() => r.clock.now > wu.landsAt + 500, 3000, 'past the telegraph');
    assert.equal(itsOwn(r, m.id).length, 0, `${weapon}: no mossling came out`);
    assert.equal(r.room.summonedCount, 0);
    // the next: everyMs from the cancel (it walks on meanwhile, once the control is over)
    until(() => summonsOf(r, m.id).length === 2, summon.everyMs + 1000, 'the next summon');
    assert.equal(summonsOf(r, m.id)[1]!.landsAt - summon.telegraphMs, bolt.arriveAt + summon.everyMs, `${weapon}: everyMs (8 s: docs/SPEC-pve-view-35.md §3) after the cancel`);
  }
});

test('stump summon 2: its time comes while it winds up a stomp — the stomp lands first, then the summon (dgStrike, dgWindup summon); a summon running when its rest ends — the stomp waits for it', () => {
  const r = run({ seed: SEED, stage: oneStump('bottom'), check: checkGeometry });
  const mirror = clientMirror(r);
  r.play();
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  m.summonReadyAt = Infinity;
  const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
  const melee = stump.melee!;
  until(() => m.state === 'windup', 90_000, 'it winds up its first stomp');
  // its time comes in the wind-up
  const stomp = m.windup!.landsAt;
  m.summonReadyAt = r.clock.now;
  const from = r.log.length;
  until(() => summonsOf(r, m.id, from).length === 1, melee.windupMs + 200, 'the summon');
  const wu = summonsOf(r, m.id, from)[0]!;
  assert.equal(wu.landsAt - summon.telegraphMs, stomp, 'the moment the stomp landed');
  const mine = r.log.slice(from).filter((l) => 'monsterId' in l.msg && l.msg.monsterId === m.id).map((l) => [l.msg.t, 'attack' in l.msg ? l.msg.attack : '']);
  assert.deepEqual(mine.slice(0, 2), [['dgStrike', 'melee'], ['dgWindup', 'summon']], 'dgStrike, then the summon (no dgMove: it stands at its place)');
  // the summon ends inside the rest: the next stomp when the rest is over, as ever
  assert(wu.landsAt < stomp + melee.restMs, 'fixture: it ends inside the rest');
  until(() => r.all('dgWindup', from).some((w) => w.monsterId === m.id && w.attack === 'melee'), melee.restMs + 200, 'the next stomp');
  const next = r.all('dgWindup', from).find((w) => w.monsterId === m.id && w.attack === 'melee')!;
  assert.equal(next.landsAt, stomp + melee.restMs + melee.windupMs);
  // a summon that runs past the end of the rest: the stomp waits for it (rule 5)
  m.summonReadyAt = Infinity;
  const f2 = r.log.length;
  until(() => r.all('dgStrike', f2).some((s) => s.monsterId === m.id), melee.windupMs + 100, 'that stomp lands');
  const strikeAt = next.landsAt;
  m.summonReadyAt = strikeAt + 500;
  until(() => summonsOf(r, m.id, f2).length === 1, 1000, 'a summon in the rest');
  const w2 = summonsOf(r, m.id, f2)[0]!;
  assert.equal(w2.landsAt - summon.telegraphMs, strikeAt + 500);
  assert(w2.landsAt > strikeAt + melee.restMs, 'fixture: it runs past the rest');
  until(() => r.all('dgWindup', f2).some((w) => w.monsterId === m.id && w.attack === 'melee'), 3000, 'the stomp after it');
  const after = r.all('dgWindup', f2).find((w) => w.monsterId === m.id && w.attack === 'melee')!;
  assert.equal(after.landsAt - melee.windupMs, w2.landsAt, 'the stomp starts when the summon is done, not when the rest ended');
});

test('stump summon 2: no root spike anywhere — whole woods-1 runs send no spike wind-up, strike or cancel', () => {
  assert.equal(stump.spike, undefined);
  for (let i = 0; i < 2; i++) {
    const r = run({ seed: SEED + i });
    r.play();
    // nothing typed (kept alive) until the boss has been out a while
    r.until(() => (heal(r), r.room.monsters.some((m) => m.kind === 'stump' && r.clock.now > m.born + 30_000)), 400_000, 'the boss a while out');
    const spikes = r.log.filter(({ msg }) => (msg.t === 'dgWindup' || msg.t === 'dgStrike') && msg.attack === 'spike').length + r.all('dgStatus').filter((s) => s.cancelled === 'spike').length;
    assert.equal(spikes, 0);
    assert(r.room.summonedCount > 0, 'it summoned');
  }
});

test('stump summon 6 / full view §4: far from every circle it summons all the same and the client hears all of it — its dgSpawn as it entered, the summon’s dgWindup, its mosslings’ dgSpawn (from it) on the tick they come out; dgWelcome lists all three', () => {
  const r = run({ seed: SEED, stage: oneStump('top'), check: checkGeometry });
  const mirror = clientMirror(r);
  r.play();
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
  until(() => itsOwn(r, m.id).length === summon.count, summon.firstMs + summon.telegraphMs + 200, 'it summons');
  const far = (p: { x: number; y: number }) => Math.min(...r.room.circles.map((c) => Math.hypot(p.x - c.x, p.y - c.y)));
  assert(far(r.pos(m)) > 400, 'fixture: it summoned more than 400 from every circle (the old vision)');
  const kids = itsOwn(r, m.id);
  const out = m.born + summon.firstMs + summon.telegraphMs;
  const mine = r.log.filter(({ msg }) => (msg.t === 'dgSpawn' ? msg.monster.id === m.id : 'monsterId' in msg && msg.monsterId === m.id)).map((l) => l.msg);
  assert.equal(mine[0]!.t, 'dgSpawn', 'its dgSpawn first');
  assert(mine.some((x) => x.t === 'dgWindup' && x.attack === 'summon'), 'its summon’s dgWindup is sent');
  for (const k of kids) {
    assert.equal(k.born, out);
    assert(far(r.pos(k)) > 400, 'fixture: out more than 400 from every circle');
    const i = r.log.findIndex((l) => l.msg.t === 'dgSpawn' && l.msg.monster.id === k.id);
    const sp = r.log[i]!.msg as Dg<'dgSpawn'>;
    assert.deepEqual([sp.from, sp.monster.move.at, 'born' in sp], [m.id, out, false]);
    assert(r.log[i]!.at >= out && r.log[i]!.at < out + TICK_MS, 'on the tick it came out');
    assert(!r.log.slice(0, i).some(({ msg }) => ('monsterId' in msg && msg.monsterId === k.id) || (msg.t === 'dgRename' && msg.on === 'monster' && msg.id === k.id)), 'nothing names it before');
  }
  assert.deepEqual(r.room.state().monsters.map((x) => x.id), [m.id, ...kids.map((k) => k.id)], 'dgWelcome lists all three');
  assert.equal(woods.waves.at(-1)!.spawns[0]!.kind, 'stump', 'woods-1 still ends with it');
});
