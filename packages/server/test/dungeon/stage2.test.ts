/**
 * docs/SPEC-pve-stage2.md §10 (server items 1–10) and its appendix 附錄：合約: the sporebloom (range, rooting, its spore,
 * uprooting and following), the greathorn (trigger, the fixed line, the dash, winded), controls on both, the messages in
 * the appendix's order, woods-2's five waves, the entry lock and reward, and random runs (the client's view, nobody stuck).
 * Fake clock, seeded rng (a failure prints SEED). Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DUNGEON,
  MONSTERS,
  RAGE_MAX,
  STAGES,
  TELEPORT_DELAY_MS,
  TICK_MS,
  WEAPONS,
  chargeStrikeAt,
  circlesInRange,
  inRange,
  moveAt,
  moveEnd,
  spawnEdge,
  type DungeonS2C,
  type DungeonWeaponId,
  type MonsterKind,
  type MonsterMove,
  type Side,
  type SpawnDef,
  type StageDef,
} from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { discsFor, segDist, spawnPoint, type Pt } from '../../src/dungeon/geometry.js';
import { words } from '../support/duel.js';
import { SEED, seeded } from '../support/seed.js';
import { POLICIES, POLICY_IDS } from './sim/policies.js';
import { MAX_RUN_MS, simulate } from './sim/run.js';
import { checkGeometry, clientMirror, entryLog, onSpawnLine, run, simAct, steered, type Dg, type Run, type RunOpts } from './support.js';
import { fakeClient, ofType, quickStage, runsHarness } from './entrance-support.js';

const S2 = STAGES['woods-2'];
const bloom = MONSTERS.bloom;
const shot = bloom.shot!;
// These tests are laid out on the old ground (LIT below), which was drawn for the bloom's first range: 600 covers both
// left circles from the left edge. docs/SPEC-pve-vision.md §7 made it 500 for the camera's sake; the rules read
// `shot.range` whatever it is, the shipped number is asserted in stage2-contract.test.ts.
(shot as { range: number }).range = 600;
const stag = MONSTERS.stag;
const charge = stag.charge!;
const sides: Side[] = ['top', 'right', 'bottom', 'left'];
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
/**
 * The two kinds' own rules are tested on woods-2's ground as it was before docs/SPEC-pve-vision.md (1600 × 1260, the
 * same four circles 800 left and 760 up): smaller than the camera's frame, so the room keeps the spawn lines on the
 * ground's edges (the whole of each edge) and the fixtures keep their numbers. The random runs and the stage itself below
 * play the real woods-2.
 */
const LIT: StageDef = {
  ...S2,
  field: { w: 1600, h: 1260 },
  circles: [
    { x: 400, y: 340 },
    { x: 1200, y: 340 },
    { x: 400, y: 940 },
    { x: 1200, y: 940 },
  ],
};
/** LIT's field and circles, one wave (the boss wave) of these spawns. */
const only = (spawns: SpawnDef[]): StageDef => ({ ...LIT, waves: [{ spawns, limitMs: 0 }], bossWave: 0 });
/** woods-2 as it is, one wave of these spawns. */
const only2 = (spawns: SpawnDef[]): StageDef => ({ ...S2, waves: [{ spawns, limitMs: 0 }], bossWave: 0 });
/** A run on LIT (the name is from when a run had a vision: docs/SPEC-pve-full-view.md took it away). */
const litRun = (o: RunOpts) => run(o);
const tough = (m: Monster) => ((m.hp = m.hpMax = 1_000_000), m);
/** The ultimate at `name` (rage filled by the cheat first). */
function ult(r: Run, name: string): void {
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit(name.toUpperCase());
}
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const pt = ([x, y]: [number, number]): Pt => ({ x, y });

/** The messages about monster `id` from log index `from` on (dgTick left out), each with its index and send time. */
function about(r: Run, id: number, from = 0) {
  const out: { i: number; at: number; msg: DungeonS2C }[] = [];
  for (let i = from; i < r.log.length; i++) {
    const { at, msg } = r.log[i]!;
    const mine = msg.t === 'dgSpawn' ? msg.monster.id === id : 'monsterId' in msg && msg.monsterId === id;
    if (mine) out.push({ i, at, msg });
  }
  return out;
}
/** The types of the messages from index `from` on (dgTick left out). */
const typesFrom = (r: Run, from: number) => r.log.slice(from).map((l) => l.msg.t).filter((t) => t !== 'dgTick');

/** The shots monster `id` wound up, and its spores that fell. */
const shotsOf = (r: Run, id: number, from = 0) => r.all('dgWindup', from).filter((w) => w.monsterId === id && w.attack === 'shot');
const sporesOf = (r: Run, id: number, from = 0) => r.all('dgStrike', from).filter((s) => s.monsterId === id && s.attack === 'shot');
const stancesOf = (r: Run, id: number, from = 0) => r.all('dgStance', from).filter((s) => s.monsterId === id);

/**
 * A steered draw that puts a monster of `radius` entering from `side` where `ok` holds (the room draws its spawn point
 * first, uniformly over the qualifying part of the edge, the wizard on `circle` and no other monster out): the first of
 * 1000 evenly spaced draws that does.
 */
function drawFor(stage: StageDef, circle: number, side: Side, radius: number, ok: (p: Pt) => boolean): number {
  for (let k = 0; k < 1000; k++) {
    const v = (k + 0.5) / 1000;
    // the room's spawn line: kept on the field (LIT: its edge)
    const ends = spawnEdge(stage.circles, side, radius).map((q) => ({ x: Math.max(0, Math.min(stage.field.w, q.x)), y: Math.max(0, Math.min(stage.field.h, q.y)) })) as [Pt, Pt];
    const p = spawnPoint(() => v, ends, stage.circles[circle]!, discsFor(stage.circles, radius), [], radius);
    if (ok(p)) return v;
  }
  throw new Error('fixture: no such spawn point');
}

// ------------------------------------------------------------------------------------------------ the sporebloom

test('§10 1: the sporebloom — walks until my circle is within 600 and roots there; first spore 1.5 s after rooting, then every 5 s; it marks the circle I stand on (channelling: the old one); 2 s later 90 / blocked by the shield / missed once I landed elsewhere', () => {
  for (const [n, side] of (['top', 'right'] as const).entries()) {
    const r = litRun({ seed: SEED + n, stage: only([{ atMs: 0, kind: 'bloom', side }]), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    const w = r.room.wizard;
    const home = r.circle();
    const spawn = r.all('dgSpawn')[0]!;
    const path = spawn.monster.move.path;
    assert(!inRange(pt(path[0]!), home, shot.range), 'fixture: it enters out of range');
    // §10.1: the route ends where the range begins, nowhere within it before
    assert(Math.abs(dist(pt(path.at(-1)!), home) - shot.range) < 0.02, `SEED=${SEED}: its route ends ${dist(pt(path.at(-1)!), home)} from my circle`);
    for (const p of path.slice(0, -1)) assert(dist(pt(p), home) > shot.range, 'not within range before its end');
    assert.deepEqual([spawn.monster.stance, spawn.monster.windup], [undefined, null]);
    r.until(() => (heal(r), mirror.check(r.clock.now), m.state === 'rooted'), 60_000, 'it roots');
    const rooted = stancesOf(r, m.id)[0]!;
    const arrived = moveEnd(spawn.monster.move);
    assert.deepEqual(rooted.stance, { kind: 'rooted', since: arrived, until: 0 }, 'rooted where its route ends');
    assert.equal(rooted.at, arrived);
    assert.deepEqual(about(r, m.id).map((x) => x.msg.t), ['dgSpawn', 'dgStance'], 'it walked its first route to the end');
    // the first spore: marked 1.5 s after rooting, falls 2 s later on my circle — taken
    r.until(() => (heal(r), mirror.check(r.clock.now), sporesOf(r, m.id).length === 1), 10_000, 'the first spore falls');
    const [wu1] = shotsOf(r, m.id);
    assert.deepEqual([wu1!.circleId, wu1!.landsAt - shot.telegraphMs, wu1!.landsAt], [home.id, arrived + shot.firstMs, arrived + shot.firstMs + shot.telegraphMs]);
    const s1 = sporesOf(r, m.id)[0]!;
    assert.deepEqual([s1.circleId, s1.result, s1.dmg, s1.hp], [home.id, 'hit', shot.dmg, w.hpMax - shot.dmg]);
    assert.equal(s1.rage, Math.round(shot.dmg * DUNGEON.RES_PER_HP_LOST * 1e6) / 1e6, 'resonance for the HP lost');
    // the second: 5 s after the first was marked; my shield blocks it and breaks
    r.until(() => (heal(r), mirror.check(r.clock.now), shotsOf(r, m.id).length === 2), 10_000, 'the second spore is marked');
    const wu2 = shotsOf(r, m.id)[1]!;
    assert.equal(wu2.landsAt - shot.telegraphMs, wu1!.landsAt - shot.telegraphMs + shot.cooldownMs, 'every 5 s (cast to cast)');
    r.room.set(undefined, 0, r.clock.now);
    r.submit(home.name);
    r.until(() => (heal(r), mirror.check(r.clock.now), sporesOf(r, m.id).length === 2), 3000, 'the second spore falls');
    const s2 = sporesOf(r, m.id)[1]!;
    assert.deepEqual([s2.result, s2.dmg, s2.rage], ['blocked', 0, DUNGEON.RES_BLOCK]);
    assert(w.shieldBroken);
    // the third: cast while I channel a teleport — it marks the circle I am leaving, and misses me there
    const rangeOf = circlesInRange(m, r.room.circles, shot.range);
    const to = r.room.circles.find((c) => c.id !== home.id && rangeOf.includes(c.id)) ?? r.room.circles.find((c) => c.id !== home.id)!;
    r.until(() => (heal(r), r.clock.now + TICK_MS >= m.shotReadyAt - TELEPORT_DELAY_MS / 2), 10_000, 'just before the third cast');
    r.submit(to.name);
    assert.notEqual(w.teleportTo, null);
    r.until(() => (heal(r), mirror.check(r.clock.now), sporesOf(r, m.id).length === 3), 4000, 'the third spore falls');
    const wu3 = shotsOf(r, m.id)[2]!;
    assert(wu3.landsAt - shot.telegraphMs < w.landedAt, 'fixture: cast in the channel');
    assert.equal(wu3.circleId, home.id, 'a channelling wizard still stands on the old circle');
    assert.deepEqual([sporesOf(r, m.id)[2]!.result, sporesOf(r, m.id)[2]!.dmg], ['missed', 0]);
    // it never moved once rooted
    assert.deepEqual(about(r, m.id).filter((x) => x.msg.t === 'dgMove'), []);
  }
});

test('§10 1 / 2: the sporebloom entering in range roots at once (dgSpawn, then dgStance in the same moment); landed in range: nothing, the next spore marks the new circle; landed out of range: it uproots for 1 s, then walks (dgMove, no dgStance) and roots again (1.5 s anew); out of range during a telegraph: the spore still falls (missed), then it uproots; back in range meanwhile: it stays or roots where it stands', () => {
  // woods-2, I stand bottom-left (2); a bloom entering on the left edge level with the gap between the two left circles
  // covers both (0 and 2) and neither on the right (1, 3)
  const v = drawFor(LIT, LIT.start, 'left', bloom.radius, (p) => p.y > 500 && p.y < 700 && inRange(p, LIT.circles[2]!, shot.range));
  const st = steered(SEED);
  const r = litRun({ seed: SEED, rng: st.rng, stage: only([{ atMs: 1000, kind: 'bloom', side: 'left' }]), check: checkGeometry });
  const mirror = clientMirror(r);
  r.play();
  r.until(() => r.clock.now + TICK_MS >= r.room.playStartedAt + 1000, 2000, 'the bloom is due');
  st.next.push(v);
  r.spawned(1);
  const m = tough(r.room.monsters[0]!);
  const w = r.room.wizard;
  const c = (id: number) => r.room.circles[id]!;
  const step = (ms: number) => {
    const end = r.clock.now + ms;
    while (r.clock.now < end) (r.tick(), heal(r), mirror.check(r.clock.now));
  };
  const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
  const land = (id: number) => {
    r.submit(c(id).name);
    until(() => w.circleId === id, TELEPORT_DELAY_MS + TICK_MS, `I land on ${id}`);
    return r.log.findIndex((l) => l.msg.t === 'dgAction' && l.msg.kind === 'teleport' && l.msg.at === w.landedAt);
  };
  assert.deepEqual(circlesInRange(m, LIT.circles, shot.range), [0, 2], 'fixture: it covers both left circles');
  // entering in range: dgSpawn (a one-point route), then dgStance rooted, the same moment
  const entered = about(r, m.id);
  assert.deepEqual(entered.map((x) => x.msg.t), ['dgSpawn', 'dgStance']);
  const sp = entered[0]!.msg as Dg<'dgSpawn'>;
  assert.equal(sp.monster.move.path.length, 1);
  assert.deepEqual((entered[1]!.msg as Dg<'dgStance'>).stance, { kind: 'rooted', since: sp.monster.move.at, until: 0 });
  assert.equal(entered[1]!.i, entered[0]!.i + 1, 'right after its dgSpawn');
  // 1. the first spore falls on 2; then I land on 0 (in range): no message about it at the landing; the next marks 0
  until(() => sporesOf(r, m.id).length === 1, 10_000, 'the first spore');
  assert.equal(shotsOf(r, m.id)[0]!.landsAt, sp.monster.move.at + shot.firstMs + shot.telegraphMs);
  let li = land(0);
  step(TICK_MS);
  assert.deepEqual(about(r, m.id, li).map((x) => x.msg.t), [], 'landed in range: nothing about it');
  until(() => shotsOf(r, m.id).length === 2, 6000, 'the second spore is marked');
  assert.equal(shotsOf(r, m.id)[1]!.circleId, 0, 'it marks the circle I moved to');
  until(() => sporesOf(r, m.id).length === 2, 3000, 'the second spore falls');
  // 2. I land on 1, out of range (no spore marked): it uproots from the landing (1 s), then walks towards 1, cut at its range
  li = land(1);
  const t1 = w.landedAt;
  let mine = about(r, m.id, li);
  assert.deepEqual(mine.map((x) => x.msg.t), ['dgStance'], 'the landing: dgStance uprooting');
  assert.deepEqual((mine[0]!.msg as Dg<'dgStance'>).stance, { kind: 'uprooting', since: t1, until: t1 + shot.uprootMs });
  until(() => m.state === 'walk', shot.uprootMs + TICK_MS, 'it walks');
  mine = about(r, m.id, mine[0]!.i + 1);
  assert.deepEqual(mine.map((x) => x.msg.t), ['dgMove'], 'uprooted: dgMove only (no dgStance)');
  const walk = (mine[0]!.msg as Dg<'dgMove'>).move;
  assert.equal(walk.at, t1 + shot.uprootMs);
  assert(Math.abs(dist(pt(walk.path.at(-1)!), c(1)) - shot.range) < 0.02, 'its route ends where 1 comes in range');
  // 3. a second into its walk I land back on 0, which it still covers: a one-point dgMove, then dgStance rooted (firstMs anew)
  step(1000 - TELEPORT_DELAY_MS);
  assert(inRange(r.pos(m), c(0), shot.range - 50), 'fixture: 0 still in range');
  li = land(0);
  const t2 = w.landedAt;
  mine = about(r, m.id, li);
  assert.deepEqual(mine.map((x) => x.msg.t), ['dgMove', 'dgStance']);
  assert.deepEqual([(mine[0]!.msg as Dg<'dgMove'>).move.path.length, (mine[0]!.msg as Dg<'dgMove'>).move.at], [1, t2]);
  assert.deepEqual((mine[1]!.msg as Dg<'dgStance'>).stance, { kind: 'rooted', since: t2, until: 0 });
  // 4. its next spore marks 0 (1.5 s after rooting, or 5 s after the last cast if later); in the telegraph I land on 1:
  // nothing at the landing, the spore falls on 0 (missed), then it uproots from that moment
  until(() => shotsOf(r, m.id).length === 3, 6000, 'the third spore is marked');
  const wu3 = shotsOf(r, m.id)[2]!;
  assert.equal(wu3.landsAt - shot.telegraphMs, Math.max(t2 + shot.firstMs, shotsOf(r, m.id)[1]!.landsAt - shot.telegraphMs + shot.cooldownMs));
  assert.equal(wu3.circleId, 0);
  li = land(1);
  assert.deepEqual(about(r, m.id, li).map((x) => x.msg.t), [], 'landed in the telegraph: nothing about it');
  until(() => sporesOf(r, m.id).length === 3, 3000, 'the third spore falls');
  const si = r.log.findIndex((l) => l.msg === sporesOf(r, m.id)[2]);
  assert.deepEqual([sporesOf(r, m.id)[2]!.result, sporesOf(r, m.id)[2]!.circleId], ['missed', 0]);
  mine = about(r, m.id, si);
  assert.deepEqual(mine.map((x) => x.msg.t), ['dgStrike', 'dgStance'], 'dgStrike, then dgStance uprooting');
  assert.deepEqual((mine[1]!.msg as Dg<'dgStance'>).stance, { kind: 'uprooting', since: wu3.landsAt, until: wu3.landsAt + shot.uprootMs });
  // 5. while it uproots I land back on 0 (in range): nothing then; at the uproot's end it roots again where it stands
  li = land(0);
  assert.deepEqual(about(r, m.id, li).map((x) => x.msg.t), []);
  until(() => m.state === 'rooted', shot.uprootMs, 'it roots again');
  mine = about(r, m.id, li);
  assert.deepEqual(mine.map((x) => x.msg.t), ['dgStance']);
  assert.deepEqual((mine[0]!.msg as Dg<'dgStance'>).stance, { kind: 'rooted', since: wu3.landsAt + shot.uprootMs, until: 0 });
  until(() => shotsOf(r, m.id).length === 4, 6000, 'the fourth spore is marked');
  const cast3 = wu3.landsAt - shot.telegraphMs;
  assert.equal(shotsOf(r, m.id)[3]!.landsAt - shot.telegraphMs, Math.max(wu3.landsAt + shot.uprootMs + shot.firstMs, cast3 + shot.cooldownMs), 'firstMs anew (or the cooldown, if later)');
});

// docs/SPEC-pve-spore-flies.md changed the rule this test first wrote down (a spore cancelled by its bloom's death or by a
// control): a spore, once cast, lands whatever becomes of its bloom. What is left of "felled: no spore" is the stage's end.
test('§10 3 (docs/SPEC-pve-spore-flies.md): the last monster out, a sporebloom, felled with its spore in flight — the stage is cleared at its death and the spore never falls; frozen or stunned with its spore in flight — dgStatus with no cancelled, no dgMove, the spore falls at its time, the next cast cooldownMs after the last cast and not before the control ends; rooted without a telegraph — dgStatus only, its rhythm kept; two blooms marking my circle each take 90', () => {
  // felled in the telegraph, nothing else left to come: cleared then and there
  {
    const r = litRun({ seed: SEED, stage: only([{ atMs: 0, kind: 'bloom', side: 'top' }]), check: checkGeometry });
    r.play();
    r.spawned(1);
    const m = r.room.monsters[0]!;
    r.until(() => (heal(r), shotsOf(r, m.id).length === 1), 60_000, 'its first spore is marked');
    const wu = shotsOf(r, m.id)[0]!;
    m.hp = 100; // one bolt
    const from = r.log.length;
    r.submit(m.name);
    assert(r.all('dgBolt', from)[0]!.bolt.arriveAt < wu.landsAt, 'fixture: the bolt lands in the telegraph');
    r.until(() => (heal(r), !r.mon(m.id)), 3000, 'it falls');
    const hp = r.room.wizard.hp;
    assert.equal(r.room.phase, 'inscription', 'cleared at its death: the spore in flight is no monster');
    assert(r.clock.now < wu.landsAt, 'fixture: the spore had not landed');
    assert.deepEqual([r.room.spores.length, r.room.state(r.clock.now).spores], [0, undefined], 'no spore is kept past the clear');
    r.step(shot.telegraphMs);
    assert.deepEqual(typesFrom(r, from).filter((t) => t === 'dgBoltResult' || t === 'dgGone' || t === 'dgStrike' || t === 'dgPhase'), ['dgBoltResult', 'dgGone', 'dgPhase']);
    assert.equal(r.all('dgStrike').length, 0, 'no spore falls after the clear');
    assert.equal(r.room.wizard.hp, hp, 'the cleared wizard is not hurt');
  }
  // frozen (frost ultimate) and stunned (thunder ultimate) in the telegraph
  for (const weapon of ['frost', 'thunder'] as const) {
    const r = litRun({ seed: SEED + 1, weapon, stage: only([{ atMs: 0, kind: 'bloom', side: 'top' }]), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
    const plain = (from: number) => about(r, m.id, from).filter((x) => x.msg.t !== 'dgBolt' && x.msg.t !== 'dgRename');
    until(() => sporesOf(r, m.id).length === 1, 60_000, 'its first spore falls');
    // rooted, no telegraph: frozen / stunned — dgStatus only; its next cast as it was, or at the control's end if later
    const due = m.shotReadyAt;
    let from = r.log.length;
    ult(r, m.name);
    until(() => m.state === 'held', 3000, 'held while rooted');
    let mine = plain(from);
    assert.deepEqual(mine.map((x) => x.msg.t), ['dgBoltResult', 'dgStatus']);
    assert.equal((mine[1]!.msg as Dg<'dgStatus'>).cancelled, undefined);
    until(() => shotsOf(r, m.id).length === 2, 8000, 'the second spore is marked');
    assert.equal(shotsOf(r, m.id)[1]!.landsAt - shot.telegraphMs, Math.max(due, m.frozenUntil, m.stunnedUntil), 'its rhythm kept (the cooldown ran meanwhile)');
    assert.deepEqual(plain(from).filter((x) => x.msg.t === 'dgMove' || x.msg.t === 'dgStance'), [], 'no dgMove, no dgStance');
    // in a telegraph: the frost ultimate right after the second spore is marked; the thunder mark (2 s) typed to strike
    // 0.5 s into the third's
    if (weapon === 'thunder') {
      const cast = m.shotReadyAt;
      until(() => r.clock.now + TICK_MS + WEAPONS.thunder.ult.markMs! >= cast + 500, 6000, 'the moment to mark it');
    }
    const fell = sporesOf(r, m.id).length;
    from = r.log.length;
    ult(r, m.name);
    const bolt = r.all('dgBolt', from)[0]!.bolt;
    until(() => r.all('dgBoltResult', from).length > 0, 3000, 'the ultimate lands');
    const marked = shotsOf(r, m.id).at(-1)!;
    assert.equal(shotsOf(r, m.id).length, weapon === 'frost' ? 2 : 3, 'fixture: the telegraph it lands in');
    assert(bolt.arriveAt > marked.landsAt - shot.telegraphMs && bolt.arriveAt < marked.landsAt, `fixture (${weapon}): it lands in the telegraph`);
    // (the thunder mark was typed before the spore was marked)
    mine = plain(from).filter((x) => x.msg !== marked);
    assert.deepEqual(mine.map((x) => x.msg.t), ['dgBoltResult', 'dgStatus'], `${weapon}: dgBoltResult, dgStatus (no dgMove)`);
    const status = mine[1]!.msg as Dg<'dgStatus'>;
    assert.deepEqual([status.cancelled, status.at], [undefined, bolt.arriveAt], `${weapon}: the control cancels no spore`);
    assert.equal(m.state, 'held');
    const free = Math.max(m.frozenUntil, m.stunnedUntil);
    // the spore falls at its time on the circle it marked (I am still on it: 90), the bloom held or not
    until(() => sporesOf(r, m.id).length === fell + 1, shot.telegraphMs + TICK_MS, 'the spore cast before the control falls');
    const fallen = sporesOf(r, m.id).at(-1)!;
    assert.deepEqual([fallen.circleId, fallen.result, fallen.dmg], [marked.circleId, 'hit', shot.dmg]);
    assert.equal(r.log.find((l) => l.msg === fallen)!.ev, marked.landsAt, `${weapon}: at the landsAt it was marked with`);
    until(() => shotsOf(r, m.id).length === (weapon === 'frost' ? 3 : 4), 8000, 'the next spore is marked');
    const cast = marked.landsAt - shot.telegraphMs;
    assert.equal(shotsOf(r, m.id).at(-1)!.landsAt - shot.telegraphMs, Math.max(cast + shot.cooldownMs, free), `${weapon}: the next one cooldownMs after the last cast (not after the control), and not before the control ends`);
    assert.equal(sporesOf(r, m.id).length, fell + 1);
    assert.deepEqual(about(r, m.id, from).filter((x) => x.msg.t === 'dgMove'), [], 'it never moved');
  }
  // two blooms marking my circle: each spore takes 90
  {
    const r = litRun({ seed: SEED + 2, stage: only([{ atMs: 0, kind: 'bloom', side: 'top' }, { atMs: 0, kind: 'bloom', side: 'right' }]), check: checkGeometry });
    r.play();
    r.spawned(2);
    const w = r.room.wizard;
    w.hpMax = w.hp = 100_000;
    const [a, b] = r.room.monsters.map(tough);
    r.until(() => sporesOf(r, a!.id).length >= 2 && sporesOf(r, b!.id).length >= 2, 60_000, 'both strike twice');
    let hp = 100_000;
    for (const s of r.all('dgStrike')) {
      assert.deepEqual([s.attack, s.circleId, s.result, s.dmg, s.hp], ['shot', LIT.start, 'hit', shot.dmg, hp - shot.dmg], 'each spore 90');
      hp = s.hp;
    }
  }
});

// ------------------------------------------------------------------------------------------------ the greathorn

/** A greathorn's charge as the log has it: its telegraph and the dash's route right before it. */
function chargesOf(r: Run, id: number, from = 0) {
  const out: { wu: Dg<'dgWindup'>; i: number; move: MonsterMove }[] = [];
  for (let i = from; i < r.log.length; i++) {
    const msg = r.log[i]!.msg;
    if (msg.t !== 'dgWindup' || msg.monsterId !== id || msg.attack !== 'charge') continue;
    const prev = r.log[i - 1]!.msg as Dg<'dgMove'>;
    assert.equal(prev.t, 'dgMove', 'the dash’s route right before its telegraph');
    assert.equal(prev.monsterId, id);
    out.push({ wu: msg, i, move: prev.move });
  }
  return out;
}

/** The line checks of §10.4: from where it stood through the marked centre, 900 long (shorter only to the field's edge). */
function checkLine(r: Run, c: { wu: Dg<'dgWindup'>; move: MonsterMove }, what: string): void {
  const { wu, move } = c;
  const line = wu.line!;
  assert(line, `${what}: a charge carries its line`);
  const circle = r.room.circles[wu.circleId]!;
  assert.deepEqual(move, { at: line.dashAt, speed: charge.speed, path: [line.from, line.to], charge: true }, `${what}: dgMove = the line, at dashAt, 1500`);
  assert(segDist(pt(line.from), pt(line.to), circle) < 1e-6, `${what}: through the marked centre`);
  const len = dist(pt(line.from), pt(line.to));
  const { w, h } = r.room.stage.field;
  const [ex, ey] = line.to;
  const onEdge = Math.min(ex, ey, w - ex, h - ey) < 1e-6;
  assert(Math.abs(len - charge.length) < 1e-6 || (len < charge.length && onEdge), `${what}: ${len} long, its end (${ex}, ${ey})`);
  assert(dist(pt(line.from), circle) <= charge.trigger + 1e-6, `${what}: telegraphed within the trigger`);
  assert(len - dist(pt(line.from), circle) >= DUNGEON.CIRCLE_R + stag.radius - 1e-6, `${what}: it overshoots the circle`);
  assert.equal(wu.landsAt, chargeStrikeAt(pt(line.from), circle, line.dashAt, charge.speed), `${what}: landsAt = chargeStrikeAt`);
}

test('§10 4: the greathorn — telegraphs once my circle is within 750; the line through its centre, 900 long; 2 s later it dashes along it at 1500; on my circle as it passes: 250, blocked by the shield, missed when I left; then 2.5 s winded where it stopped, then again', () => {
  for (let n = 0; n < 2; n++) {
    const r = litRun({ seed: SEED + n, stage: only([{ atMs: 0, kind: 'stag', side: 'top' }]), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    const w = r.room.wizard;
    const home = r.circle();
    const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
    const spawn = r.all('dgSpawn')[0]!;
    const path = spawn.monster.move.path;
    assert(Math.abs(dist(pt(path.at(-1)!), home) - charge.trigger) < 0.02, 'its route ends where the trigger begins');
    // 1. taken
    until(() => chargesOf(r, m.id).length === 1, 60_000, 'the first telegraph');
    let c = chargesOf(r, m.id)[0]!;
    const t0 = moveEnd(spawn.monster.move);
    assert.equal(c.wu.line!.dashAt, t0 + charge.telegraphMs, 'telegraphed on arriving, the dash 2 s later');
    assert.equal(c.wu.circleId, home.id);
    checkLine(r, c, 'charge 1');
    const stood = r.pos(m);
    until(() => r.clock.now >= c.wu.line!.dashAt - TICK_MS, 3000, 'just before the dash');
    assert.deepEqual(r.pos(m), stood, 'it stands while telegraphing');
    until(() => r.all('dgStrike').length === 1, 2000, 'it passes my circle');
    const s1 = r.all('dgStrike')[0]!;
    assert.deepEqual([s1.attack, s1.circleId, s1.result, s1.dmg, s1.hp], ['charge', home.id, 'hit', charge.dmg, w.hpMax - charge.dmg]);
    assert(dist(moveAt(c.move, c.wu.landsAt), home) < 1e-6, 'struck as its centre passed the circle’s');
    until(() => m.state === 'winded', 1000, 'winded');
    const end = moveEnd(c.move);
    let ws = stancesOf(r, m.id).at(-1)!;
    assert.deepEqual(ws.stance, { kind: 'winded', since: end, until: end + charge.windedMs });
    const at = r.pos(m);
    assert.deepEqual([at.x, at.y], c.move.path[1], 'winded at the line’s end');
    // 2. winded 2.5 s without moving, then (still within the trigger) at once the next telegraph; my shield blocks it
    until(() => chargesOf(r, m.id).length === 2, charge.windedMs + TICK_MS, 'the next telegraph');
    c = chargesOf(r, m.id)[1]!;
    assert.equal(c.wu.line!.dashAt, end + charge.windedMs + charge.telegraphMs, 'right after the winded stand');
    assert.deepEqual(c.move.path[0], [at.x, at.y], 'from where it stood');
    checkLine(r, c, 'charge 2');
    assert.equal(stancesOf(r, m.id).length, 1, 'no dgStance when the winded stand ends');
    r.room.set(undefined, 0, r.clock.now);
    r.submit(home.name);
    until(() => r.all('dgStrike').length === 2, 4000, 'it passes again');
    assert.deepEqual([r.all('dgStrike')[1]!.result, r.all('dgStrike')[1]!.rage], ['blocked', DUNGEON.RES_BLOCK]);
    // 3. telegraphed, I leave: no message about it at the landing, it dashes the same line, misses, winds far from me
    until(() => chargesOf(r, m.id).length === 3, 8000, 'a third telegraph');
    c = chargesOf(r, m.id)[2]!;
    const away = r.room.circles.filter((x) => x.id !== home.id).reduce((a, b) => (dist(b, pt(c.move.path[1]!)) > dist(a, pt(c.move.path[1]!)) ? b : a));
    r.submit(away.name);
    until(() => w.circleId === away.id, 1000, 'I land');
    const li = r.log.length;
    until(() => m.state === 'winded', 4000, 'winded again');
    assert.deepEqual(about(r, m.id, li).map((x) => x.msg.t), ['dgStrike', 'dgStance'], 'the same dash: dgStrike (missed), dgStance');
    assert.equal(r.all('dgStrike')[2]!.result, 'missed');
    ws = stancesOf(r, m.id).at(-1)!;
    assert.equal(ws.stance.since, moveEnd(c.move));
    // after the winded stand: after me
    until(() => about(r, m.id, li).some((x) => x.msg.t === 'dgMove' || x.msg.t === 'dgWindup'), charge.windedMs + TICK_MS, 'it goes on');
    const nx = about(r, m.id, li).find((x) => x.msg.t === 'dgMove')!.msg as Dg<'dgMove'>;
    assert.equal(nx.move.at, ws.stance.until + (nx.move.charge ? charge.telegraphMs : 0));
    if (!nx.move.charge) assert(Math.abs(dist(pt(nx.move.path.at(-1)!), away) - charge.trigger) < 0.02, 'towards my new circle, cut at the trigger');
  }
});

/** The routes the client holds at log index `upTo` (exclusive), from dgSpawn / dgMove / dgGone. */
function routesAt(r: Run, upTo: number) {
  const routes = new Map<number, { move: MonsterMove; kind: MonsterKind }>();
  for (let i = 0; i < upTo; i++) {
    const msg = r.log[i]!.msg;
    if (msg.t === 'dgSpawn') routes.set(msg.monster.id, { move: msg.monster.move, kind: msg.monster.kind });
    else if (msg.t === 'dgMove') routes.get(msg.monsterId)!.move = msg.move;
    else if (msg.t === 'dgGone') routes.delete(msg.monsterId);
  }
  return routes;
}

test('§10 5: the greathorn’s line ends in no circle and on no monster standing when it appeared; the dash touches no other monster’s HP or route; frozen in the telegraph — cancelled, withdrawn (one-point dgMove), no strike, again at the thaw; felled in it — no strike; controlled in the dash — it dashes on, strikes, winds, and moves again when both are over', () => {
  // a ring of mosslings at my circle's edge, then the greathorn: its lines end clear of them
  let ends = 0;
  let slid = 0;
  for (let n = 0; n < 4; n++) {
    const spawns: SpawnDef[] = [];
    for (let k = 0; k < 10; k++) spawns.push({ atMs: k * 300, kind: 'mossling', side: sides[k % 4]! });
    spawns.push({ atMs: 9000, kind: 'stag', side: sides[n]! });
    const r = litRun({ seed: SEED + n, stage: only(spawns), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.until(() => (heal(r), r.room.monsters.length === 11), 20_000, 'all out');
    r.room.monsters.forEach(tough);
    const m = r.room.monsters.find((x) => x.kind === 'stag')!;
    r.until(() => (heal(r), mirror.check(r.clock.now), chargesOf(r, m.id).length >= 3), 90_000, 'three charges');
    for (const c of chargesOf(r, m.id)) {
      const t = c.wu.line!.dashAt - charge.telegraphMs;
      const end = pt(c.wu.line!.to);
      for (const o of r.room.circles) assert(dist(end, o) >= DUNGEON.CIRCLE_R + stag.radius - 1e-6, `SEED=${SEED}: the end is in circle ${o.id}`);
      // the monsters standing when it appeared (routes ended), as the messages before its dgMove say
      for (const [id, o] of routesAt(r, c.i - 1)) {
        if (id === m.id || moveEnd(o.move) > t) continue;
        const d = dist(end, moveAt(o.move, t));
        if (Math.abs(d - (stag.radius + MONSTERS[o.kind].radius)) < 1e-6) slid++;
        assert(d >= stag.radius + MONSTERS[o.kind].radius - 1e-6, `SEED=${SEED}: the end ${d} from monster ${id} standing there`);
      }
      ends++;
      // the dash: no other monster's route changes while it runs, nobody's HP changes (nothing is typed)
      const dashEnd = moveEnd(c.move);
      for (const l of r.log) if (l.msg.t === 'dgMove' && l.msg.monsterId !== m.id) assert(!(l.msg.move.at >= c.wu.line!.dashAt && l.msg.move.at < dashEnd), 'a route changed during the dash');
    }
    assert.equal(r.all('dgBolt').length, 0, 'fixture: nothing typed');
    assert(r.room.monsters.every((o) => o.hp === 1_000_000), 'no monster hurt');
  }
  assert(ends >= 12, `${ends} lines checked (${slid} ended against a standing monster)`);

  // frozen in the telegraph (the frost ultimate right after the line appears): cancelled, withdrawn, telegraphed again at the thaw
  {
    const r = litRun({ seed: SEED, weapon: 'frost', stage: only([{ atMs: 0, kind: 'stag', side: 'top' }]), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    r.until(() => (heal(r), mirror.check(r.clock.now), chargesOf(r, m.id).length === 1), 60_000, 'it telegraphs');
    const c = chargesOf(r, m.id)[0]!;
    const from = r.log.length;
    ult(r, m.name);
    const bolt = r.all('dgBolt', from)[0]!.bolt;
    assert(bolt.arriveAt < c.wu.line!.dashAt, 'fixture: it lands in the telegraph');
    r.until(() => (heal(r), mirror.check(r.clock.now), m.state === 'held'), 3000, 'frozen');
    const mine = about(r, m.id, from).filter((x) => x.msg.t !== 'dgBolt' && x.msg.t !== 'dgRename');
    assert.deepEqual(mine.map((x) => x.msg.t), ['dgBoltResult', 'dgStatus', 'dgMove']);
    assert.equal((mine[1]!.msg as Dg<'dgStatus'>).cancelled, 'charge');
    const back = (mine[2]!.msg as Dg<'dgMove'>).move;
    assert.deepEqual([back.at, back.path, back.charge], [bolt.arriveAt, [c.move.path[0]], undefined], 'the dash withdrawn: one point where it stands');
    // at the thaw (no cooldown): the next telegraph at once, from the same spot
    r.until(() => (heal(r), mirror.check(r.clock.now), chargesOf(r, m.id).length === 2), WEAPONS.frost.ult.freezeMs! + TICK_MS, 'telegraphed again');
    const c2 = chargesOf(r, m.id)[1]!;
    assert.equal(c2.wu.line!.dashAt, m.frozenUntil + charge.telegraphMs, 'at the thaw');
    assert.deepEqual(c2.move.path[0], c.move.path[0]);
    assert(!r.all('dgStrike').some((s) => s.monsterId === m.id && r.log.find((l) => l.msg === s)!.at < c2.wu.line!.dashAt), 'the cancelled charge never struck');
    // felled in the telegraph: no strike
    m.hp = 100;
    const f2 = r.log.length;
    r.submit(m.name);
    r.until(() => (heal(r), !r.mon(m.id)), 3000, 'it falls');
    assert(r.all('dgBolt', f2)[0]!.bolt.arriveAt < c2.wu.line!.dashAt);
    r.step(3000);
    assert.equal(r.all('dgStrike', f2).length, 0, 'felled in the telegraph: no strike');
  }

  // stunned in the dash (the thunder mark lands 100 ms into it), then frozen at the end of its winded stand
  for (const late of [false, true]) {
    const r = litRun({ seed: SEED + 7, weapon: late ? 'frost' : 'thunder', stage: only([{ atMs: 0, kind: 'stag', side: 'top' }]), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (heal(r), mirror.check(r.clock.now), cond()), ms, what);
    until(() => chargesOf(r, m.id).length === 1, 60_000, 'it telegraphs');
    const c = chargesOf(r, m.id)[0]!;
    const dashAt = c.wu.line!.dashAt;
    const end = moveEnd(c.move);
    let from = r.log.length;
    if (!late) {
      until(() => r.clock.now + TICK_MS + WEAPONS.thunder.ult.markMs! >= dashAt + 100, 3000, 'the moment to mark it');
      from = r.log.length;
      ult(r, m.name);
      const bolt = r.all('dgBolt', from)[0]!.bolt;
      assert(bolt.arriveAt >= dashAt && bolt.arriveAt < end, 'fixture: the stun lands in the dash');
      until(() => m.state === 'winded', 3000, 'winded');
      const mine = about(r, m.id, from).filter((x) => x.msg.t !== 'dgBolt' && x.msg.t !== 'dgRename' && x.msg.t !== 'dgStrike');
      assert.deepEqual(mine.map((x) => x.msg.t), ['dgBoltResult', 'dgStatus', 'dgStance'], 'no cancel, no dgMove: it dashes on');
      assert.equal((mine[1]!.msg as Dg<'dgStatus'>).cancelled, undefined);
      assert.equal(r.all('dgStrike').filter((s) => s.monsterId === m.id).length, 1, 'it still struck');
      assert.deepEqual((mine[2]!.msg as Dg<'dgStance'>).stance, { kind: 'winded', since: end, until: end + charge.windedMs });
      until(() => chargesOf(r, m.id).length === 2 || m.state === 'walk', charge.windedMs + 1000, 'it goes on');
      const nx = about(r, m.id, from).find((x) => x.msg.t === 'dgMove' && x.msg.move.at > end)!.msg as Dg<'dgMove'>;
      assert.equal(nx.move.at === end + charge.windedMs || nx.move.at === end + charge.windedMs + charge.telegraphMs, true, 'after its winded stand (the stun long over)');
    } else {
      until(() => m.state === 'winded', 4000, 'winded');
      const until2 = stancesOf(r, m.id).at(-1)!.stance.until;
      // the frost ultimate typed so that it lands within the last second of the winded stand
      const flight = Math.round(500 + dist(r.pos(m), r.circle()) / 1.2);
      until(() => r.clock.now + TICK_MS + flight >= until2 - 600, 3000, 'the moment');
      from = r.log.length;
      ult(r, m.name);
      const bolt = r.all('dgBolt', from)[0]!.bolt;
      assert(bolt.arriveAt < until2 && bolt.arriveAt > until2 - 1000, `fixture: the freeze lands late in the winded stand (${until2 - bolt.arriveAt} ms before its end)`);
      until(() => about(r, m.id, from).some((x) => x.msg.t === 'dgMove'), 4000, 'it moves again');
      const mine = about(r, m.id, from).filter((x) => x.msg.t !== 'dgBolt' && x.msg.t !== 'dgRename');
      assert.deepEqual(mine.slice(0, 2).map((x) => x.msg.t), ['dgBoltResult', 'dgStatus']);
      const nx = mine.find((x) => x.msg.t === 'dgMove')!.msg as Dg<'dgMove'>;
      const thaw = bolt.arriveAt + WEAPONS.frost.ult.freezeMs!;
      assert(thaw > until2, 'fixture: the freeze outlasts the winded stand');
      assert(nx.move.at === thaw || nx.move.at === thaw + charge.telegraphMs, `it moves again at the thaw (${nx.move.at - thaw})`);
    }
  }
});

test('§10 4 / appendix: the wizard lands — a walking greathorn heads for the new circle (cut at its trigger), or, already within it, a one-point dgMove then its telegraph; telegraphing, dashing or winded: no message', () => {
  let near = 0;
  let far = 0;
  let busy = 0;
  for (let n = 0; n < 8; n++) {
    const r = litRun({ seed: SEED + n, stage: only([{ atMs: 0, kind: 'stag', side: sides[n % 4]! }]), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    r.spawned(1);
    const m = tough(r.room.monsters[0]!);
    const rng = seeded(SEED + 40 + n);
    const w = r.room.wizard;
    let hops = 0;
    while (hops < 6 && r.clock.now < r.room.playStartedAt + 120_000) {
      const wait = w.landedAt + 1500 + rng() * 3000;
      r.until(() => (heal(r), mirror.check(r.clock.now), r.clock.now > wait), 10_000, 'a while');
      const to = r.room.circles.filter((c) => c.id !== w.circleId)[Math.floor(rng() * 3)]!;
      r.submit(to.name);
      r.until(() => (heal(r), mirror.check(r.clock.now), w.circleId === to.id), 1000, 'I land');
      hops++;
      const li = r.log.findIndex((l) => l.msg.t === 'dgAction' && l.msg.kind === 'teleport' && l.msg.at === w.landedAt);
      const at = w.landedAt;
      // what it was doing when I landed, as its messages before the landing say
      let route: MonsterMove | null = null;
      let stance: Dg<'dgStance'>['stance'] | null = null;
      for (const x of about(r, m.id, 0)) {
        if (x.i >= li) break;
        if (x.msg.t === 'dgSpawn') route = x.msg.monster.move;
        else if (x.msg.t === 'dgMove') route = x.msg.move;
        else if (x.msg.t === 'dgStance') stance = x.msg.stance;
      }
      const charging = !!route!.charge && at < moveEnd(route!);
      const winded = stance?.kind === 'winded' && stance.since <= at && at < stance.until;
      const walking = !route!.charge && at < moveEnd(route!);
      // its messages of that moment (the landing's turn): routes starting then, stances from then
      const mine = about(r, m.id, li).filter((x) => r.log[x.i]!.at === r.log[li]!.at && x.msg.t !== 'dgStrike');
      const moves = mine.filter((x) => x.msg.t === 'dgMove' && x.msg.move.at === at);
      if (charging || winded) {
        busy++;
        assert.deepEqual([moves.length, mine.filter((x) => x.msg.t === 'dgStance' && x.msg.at === at).length], [0, 0], `${charging ? 'telegraphing or dashing' : 'winded'}: no message at the landing`);
        continue;
      }
      if (!walking) continue;
      assert(moves.length > 0, 'walking: turned at the landing');
      const first = (moves[0]!.msg as Dg<'dgMove'>).move;
      if (first.path.length === 1) {
        near++;
        const types = mine.map((x) => x.msg.t);
        assert.deepEqual(types.slice(0, 3), ['dgMove', 'dgMove', 'dgWindup'], 'within the trigger: one point, the dash, the telegraph');
        assert(inRange(pt(first.path[0]!), to, charge.trigger));
      } else {
        far++;
        assert(Math.abs(dist(pt(first.path.at(-1)!), to) - charge.trigger) < 0.02, 'towards the new circle, cut at the trigger');
      }
    }
  }
  console.log(`# §10 4 landings: a walking greathorn turned ${far} times towards a far circle, ${near} times within its trigger; ${busy} landings while it telegraphed, dashed or stood winded`);
  assert(far > 0 && near > 0 && busy > 0, `walking and turned: ${far} far, ${near} near, ${busy} busy`);
});

test('appendix (dgWelcome / dgSpawn): the whole state carries a stance in effect, a charge’s line and its dash’s route (copies), and nothing of them for stage 1’s monsters', () => {
  const r = litRun({ seed: SEED, stage: only([{ atMs: 0, kind: 'bloom', side: 'right' }, { atMs: 0, kind: 'stag', side: 'top' }, { atMs: 0, kind: 'mossling', side: 'left' }]), check: checkGeometry });
  r.play();
  r.spawned(3);
  r.room.monsters.forEach(tough);
  const [b, s, moss] = ['bloom', 'stag', 'mossling'].map((k) => r.room.monsters.find((m) => m.kind === k)!);
  const pub = (id: number) => r.room.state(r.clock.now).monsters.find((m) => m.id === id)!;
  r.until(() => (heal(r), b!.state === 'rooted' && s!.state === 'charge' && r.clock.now < s!.move.at), 60_000, 'rooted and telegraphing at once');
  let pb = pub(b!.id);
  assert.deepEqual(pb.stance, b!.stance);
  assert.notEqual(pb.stance, b!.stance, 'a copy');
  let ps = pub(s!.id);
  assert.deepEqual(ps.windup, { attack: 'charge', circleId: s!.windup!.circleId, landsAt: s!.windup!.landsAt, line: s!.windup!.line });
  assert.notEqual(ps.windup!.line!.from, s!.windup!.line!.from, 'the line’s points copied');
  assert.deepEqual(ps.move, { at: s!.move.at, speed: charge.speed, path: s!.move.path, charge: true });
  assert.equal(ps.stance, undefined);
  const pm = pub(moss!.id);
  assert(!('stance' in pm) && !('charge' in pm.move), 'stage 1’s monsters: no stance, no charge');
  r.until(() => (heal(r), s!.state === 'winded'), 4000, 'winded');
  ps = pub(s!.id);
  assert.deepEqual([ps.stance?.kind, ps.windup, ps.move.charge], ['winded', null, true], 'winded at its dash’s end');
  const until = s!.stance!.until;
  r.until(() => (heal(r), r.clock.now >= until), 3000, 'the winded stand is over');
  assert.equal(pub(s!.id).stance, undefined, 'a stance that is over is left out');
  pb = pub(b!.id);
  assert.equal(pb.stance?.kind, 'rooted');
});

// ------------------------------------------------------------------------------------------------ woods-2

test('§10 7: woods-2 — five waves on time from their sides (nothing cleared: each on its limit); the big bar is the greathorn’s alone; cleared, the inscription', () => {
  const total = S2.waves.reduce((n, w) => n + w.spawns.length, 0);
  {
    const r = run({ seed: SEED, stage: S2, check: checkGeometry });
    const entries = entryLog(r);
    r.play();
    while (!r.room.ended && entries.out.filter((e) => e.from === undefined).length < total) {
      r.tick();
      heal(r);
      entries.read();
    }
    const waves = r.log.filter((l) => l.msg.t === 'dgWave');
    assert.equal(waves.length, 5);
    const starts: number[] = [];
    let start = r.room.playStartedAt;
    for (const [k, l] of waves.entries()) {
      assert.equal((l.msg as Dg<'dgWave'>).wave, k);
      starts.push(start);
      assert(l.at >= start && l.at < start + TICK_MS, `wave ${k} on its limit`);
      start += S2.waves[k]!.limitMs;
    }
    const spawns = entries.out.filter((e) => e.from === undefined);
    assert.equal(spawns.length, total);
    let k = 0;
    for (const [wi, wv] of S2.waves.entries()) {
      for (const s of wv.spawns) {
        const e = spawns[k++]!;
        const due = starts[wi]! + s.atMs;
        assert(e.born >= due && e.born < due + TICK_MS, `wave ${wi} spawn at ${s.atMs} entered ${e.born - due} ms late`);
        assert.equal(e.kind, s.kind);
        assert(onSpawnLine(r, e, s.side, MONSTERS[e.kind].radius), `wave ${wi}: (${e.x}, ${e.y}) is not on the ${s.side} spawn line`);
      }
    }
  }
  // the big bar: the boss wave's own spawns of kind `boss` — the greathorn alone (its blooms do not count)
  const bossOwn = S2.waves[S2.bossWave]!.spawns.filter((s) => s.kind === S2.boss);
  assert.deepEqual([S2.boss, S2.bossWave, bossOwn.length], ['stag', 4, 1]);
  assert(S2.waves[S2.bossWave]!.spawns.some((s) => s.kind !== S2.boss), 'fixture: other kinds enter in the boss wave');
  // a player who at once types the nearest name (kept alive) clears all six, then types the inscription
  for (let n = 0; n < 2; n++) {
    const r = run({ seed: SEED + 10 + n, stage: S2, weapon: n ? 'fire' : 'wand' });
    r.play();
    r.until(() => (heal(r), simAct(r), r.room.phase !== 'playing'), 15 * 60_000, 'every wave cleared');
    assert.equal(r.room.phase, 'inscription');
    assert.equal(r.all('dgWaveCleared').length, 5);
    r.until(() => (simAct(r), r.room.ended), 60_000, 'the inscription typed');
    assert.equal(r.room.result, 'cleared');
    assert.deepEqual(r.all('dgInscribe').map((x) => x.done), [1, 2, 3, 4, 5, 6, 7]);
  }
});

test('§10 8: woods-2 is shut until woods-1 is cleared, then open; its reward — first clear 300 XP / 100 coins, a repeat 5 × 10 + 25 = 75 XP / 12 coins', () => {
  const h = runsHarness({ stages: { 'woods-1': quickStage(1), 'woods-2': quickStage(5, 'woods-2') } });
  const user = h.account();
  assert.equal(h.runs.canEnter('woods-2', h.runs.cleared(user.userId)), false, 'shut before woods-1 is cleared');
  const c = fakeClient();
  const r1 = h.enter(c, user);
  h.until(() => !r1.live, 120_000, 'woods-1 cleared', r1);
  assert.equal(h.runs.canEnter('woods-2', h.runs.cleared(user.userId)), true, 'open once it is');
  const end = () => ofType(c.got, 'dgEnd').at(-1)!;
  const r2 = h.enter(c, user, 'woods-2');
  h.until(() => !r2.live, 120_000, 'woods-2 cleared', r2);
  let a = end().award!;
  assert.deepEqual([a.firstClear, a.xp.total, a.coins.total], [true, 300, 100]);
  const r3 = h.enter(c, user, 'woods-2');
  h.until(() => !r3.live, 120_000, 'woods-2 cleared again', r3);
  a = end().award!;
  assert.deepEqual(a.xp, { perWave: 10, waves: 50, clear: 25, firstClear: 0, total: 75 });
  assert.deepEqual(a.coins, { clear: 12, firstClear: 0, total: 12 });
  assert.equal(h.row(r3.id)!.stage, 'woods-2');
});

// ------------------------------------------------------------------------------------------------ random runs

/** A random wave of all four kinds on woods-2's map: mosslings, a stumpback or two, blooms, a greathorn now and then. */
function randomWave(rng: () => number): SpawnDef[] {
  const out: SpawnDef[] = [];
  const add = (kind: MonsterKind) => out.push({ atMs: Math.floor(rng() * 15_000), kind, side: sides[Math.floor(rng() * 4)]! });
  const n = 6 + Math.floor(rng() * 10);
  for (let i = 0; i < n; i++) add('mossling');
  for (let i = 0; i < 1 + Math.floor(rng() * 4); i++) add('bloom');
  if (rng() < 0.5) add('stump');
  if (rng() < 0.7) add('stag');
  return out.sort((a, b) => a.atMs - b.atMs);
}

/** A random player: shots, ultimates (often), teleports now and then. */
function randomPlay(r: Run, rng: () => number, next: { shot: number; hop: number }): void {
  const w = r.room.wizard;
  if (w.teleportTo !== null) return;
  if (r.clock.now >= next.hop) {
    next.hop = r.clock.now + 1500 + rng() * 5000;
    const others = r.room.circles.filter((c) => c.id !== w.circleId);
    return r.submit(others[Math.floor(rng() * others.length)]!.name);
  }
  if (r.clock.now < next.shot) return;
  next.shot = r.clock.now + 150 + rng() * 700;
  const ts = r.room.monsters.filter((m) => m.name);
  if (!ts.length) return;
  const t = ts[Math.floor(rng() * ts.length)]!;
  if (rng() < 0.25) return ult(r, t.name);
  r.submit(t.name);
}

test('§10 6 / 10: thousands of random runs on woods-2’s map (five staffs, both new kinds, controls, teleports) — no monster 5 s neither walking, placed, held nor striking / rooted / uprooting / charging / winded; a rooted bloom always covers my circle; the client’s positions, stances and wind-ups equal the room’s', () => {
  const RUNS = 1500;
  const STUCK_MS = 5000;
  const weapons: DungeonWeaponId[] = ['wand', 'fire', 'frost', 'thunder', 'vine'];
  let longest = 0;
  const seen = { rooted: 0, uproot: 0, charge: 0, winded: 0, held: 0, struck: 0 };
  for (let i = 0; i < RUNS; i++) {
    const rng = seeded(SEED + 7000 + i);
    const weapon = weapons[i % weapons.length]!;
    const r = run({ seed: SEED + i, weapon, stage: only2(randomWave(rng)) });
    const mirror = i < 60 ? clientMirror(r) : null;
    r.play();
    const next = { shot: r.clock.now + 300, hop: r.clock.now + 1500 + rng() * 5000 };
    const idle = new Map<number, number>();
    const fresh = new Set<number>();
    while (!r.room.ended && r.room.phase === 'playing' && r.clock.now < r.room.playStartedAt + 30_000) {
      r.tick();
      heal(r);
      const now = r.clock.now;
      if (mirror) (checkGeometry(r.room), mirror.check(now));
      const w = r.room.wizard;
      for (const m of r.room.monsters) {
        if (!fresh.has(m.id)) (fresh.add(m.id), (m.hp = m.hpMax = m.def.hp * 4));
        if (m.state === 'rooted' || m.state === 'uproot' || m.state === 'charge' || m.state === 'winded' || m.state === 'held') seen[m.state]++;
        if (m.state === 'rooted' && !m.windup) assert(inRange(r.pos(m), r.room.circles[w.circleId]!, shot.range), `SEED=${SEED} run ${i}: bloom ${m.id} rooted out of range`);
        const p = moveAt(m.move, now);
        const ok =
          (m.state === 'walk' && moveEnd(m.move) > now) ||
          m.state === 'held' ||
          m.state === 'windup' ||
          m.state === 'summon' ||
          m.state === 'rooted' ||
          m.state === 'uproot' ||
          m.state === 'charge' ||
          m.state === 'winded' ||
          (m.state !== 'walk' && !!m.place && Math.hypot(p.x - m.place.x, p.y - m.place.y) < 1e-6);
        if (ok) idle.delete(m.id);
        else {
          const since = idle.get(m.id) ?? now;
          idle.set(m.id, since);
          longest = Math.max(longest, now - since);
          assert(now - since < STUCK_MS, `SEED=${SEED} run ${i} (${weapon}): monster ${m.id} (${m.kind}, ${m.state}) stuck ${now - since} ms`);
        }
      }
      randomPlay(r, rng, next);
    }
    seen.struck += r.all('dgStrike').filter((s) => s.attack === 'shot' || s.attack === 'charge').length;
  }
  console.log(`# §10 10: ${RUNS} runs; monster-ticks rooted ${seen.rooted}, uprooting ${seen.uproot}, charging ${seen.charge}, winded ${seen.winded}, held ${seen.held}; ${seen.struck} spores and charges landed; the longest stretch doing nothing: ${longest} ms`);
  assert(seen.rooted > 0 && seen.uproot > 0 && seen.charge > 0 && seen.winded > 0 && seen.struck > 0, 'every new state was met');
});

test('§5: STAGE=woods-2 — each policy plays woods-2 to the end (cleared or failed, never stuck); its runs report spores, charges and how many circles a rooted bloom covers', () => {
  for (const policy of POLICY_IDS) {
    let rootings = 0;
    for (let i = 0; i < 6; i++) {
      const wpm = [25, 35, 45, 80][i % 4]!;
      const seed = SEED + i;
      const r = simulate({ stage: S2, weapon: 'wand', level: 1, wpm, acc: 0.92, policy: POLICIES[policy], seed, words, maxMs: MAX_RUN_MS });
      assert.notEqual(r.result, 'timeout', `${policy} run ${i} (${wpm} WPM, seed ${seed}) still going after ${MAX_RUN_MS} ms`);
      rootings += r.rootings;
      if (r.rootings) {
        const mean = r.rootCover / r.rootings;
        assert(mean >= 1 && mean <= 4, `a rooted bloom covers ${mean} circles`);
      }
      const spores = r.spores.hit + r.spores.blocked + r.spores.missed;
      const shotDmg = r.dmgByWave.reduce((n, d) => n + d.shot, 0);
      // every spore that hit took 90 (the last one, at HP 0, what was left)
      assert(shotDmg <= r.spores.hit * shot.dmg && (r.spores.hit === 0 || shotDmg > (r.spores.hit - 1) * shot.dmg), `${shotDmg} HP lost to ${r.spores.hit} spores`);
      assert(r.dmgByWave.every((d) => d.melee.bloom === 0 && d.melee.stag === 0), 'no melee from the new kinds');
      assert(spores <= 40 * S2.waves.reduce((n, wv) => n + wv.spawns.filter((x) => x.kind === 'bloom').length, 0), 'spores counted');
    }
    assert(rootings > 0, `${policy}: blooms rooted`);
  }
});
