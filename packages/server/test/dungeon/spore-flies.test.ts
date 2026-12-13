/**
 * docs/SPEC-pve-spore-flies.md 怎麼驗收 2: a sporebloom's spore, once cast (dgWindup shot), is on its own — it lands on the
 * circle it marked at its landsAt whatever becomes of the bloom (felled, frozen, stunned, uprooting), with a dgStrike that
 * carries the bloom's id; the stage is still cleared at the last monster's death; the state carries the spores whose bloom
 * has left. (The frozen / stunned bloom's rhythm is also in stage2.test.ts §10 3.)
 * Fake clock, seeded rng (a failure prints SEED). Run with: npm test
 */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MONSTERS, RAGE_MAX, STAGES, SHOT_BASE_MS, SHOT_SPEED, TELEPORT_DELAY_MS, TICK_MS, WEAPONS, inRange, type DungeonSpore, type SpawnDef, type StageDef } from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { SEED } from '../support/seed.js';
import { checkGeometry, clientMirror, run, type Run, type RunOpts } from './support.js';

const S2 = STAGES['woods-2'];
const shot = MONSTERS.bloom.shot!;
/** A long way off: a monster still to come keeps the wave (and so the stage) from being cleared. */
const LATER = 3_600_000;
/** woods-2's ground, one wave of these spawns. */
const only = (spawns: SpawnDef[]): StageDef => ({ ...S2, waves: [{ spawns, limitMs: 0 }], bossWave: 0 });
const tough = (m: Monster) => ((m.hp = m.hpMax = 1_000_000), m);
const shotsOf = (r: Run, id: number) => r.all('dgWindup').filter((w) => w.monsterId === id && w.attack === 'shot');
const sporesOf = (r: Run, id: number) => r.all('dgStrike').filter((s) => s.monsterId === id && s.attack === 'shot');
/** The room's time of message `msg` (a blow's: the moment it landed). */
const evOf = (r: Run, msg: unknown) => r.log.find((l) => l.msg === msg)!.ev;

/** A plain bolt's flight from my circle to monster `m` now (the frost ultimate's too). */
const flight = (r: Run, m: Monster) => Math.round(SHOT_BASE_MS + Math.hypot(r.pos(m).x - r.circle().x, r.pos(m).y - r.circle().y) / SHOT_SPEED);

/** A run with the client's mirror checked every tick; the wizard is given HP enough for every spore. */
function scene(o: RunOpts) {
  const r = run({ check: checkGeometry, ...o });
  const mirror = clientMirror(r);
  r.play();
  const w = r.room.wizard;
  w.hpMax = w.hp = 100_000;
  const until = (cond: () => boolean, ms: number, what: string) => r.until(() => (mirror.check(r.clock.now), cond()), ms, what);
  const step = (ms: number) => {
    const end = r.clock.now + ms;
    while (r.clock.now < end) (r.tick(), mirror.check(r.clock.now));
  };
  /** Ticks until the clock is `t`. */
  const to = (t: number) => step(t - r.clock.now);
  const land = (id: number) => {
    r.submit(r.room.circles[id]!.name);
    until(() => w.circleId === id, TELEPORT_DELAY_MS + TICK_MS, `I land on ${id}`);
  };
  /** The next bolt fells `m`. */
  const fell = (m: Monster) => {
    m.hp = 1;
    r.submit(m.name);
    until(() => !r.mon(m.id), 3000, `monster ${m.id} falls`);
  };
  const ult = (m: Monster) => {
    r.room.set(undefined, RAGE_MAX, r.clock.now);
    r.submit(m.name.toUpperCase());
  };
  return { r, w, until, step, to, land, fell, ult, mirror };
}

/** One bloom out (rooted, its first spore just marked) and a mossling that never comes; `sc.to(cast + ms)` moves on from the cast. */
function oneBloom(seed: number, weapon: RunOpts['weapon'] = 'wand') {
  const sc = scene({ seed, weapon, stage: only([{ atMs: 0, kind: 'bloom', side: 'top' }, { atMs: LATER, kind: 'mossling', side: 'left' }]) });
  const { r } = sc;
  r.spawned(1);
  const m = r.room.monsters[0]!;
  sc.until(() => shotsOf(r, m.id).length === 1, 120_000, 'its first spore is marked');
  const wu = shotsOf(r, m.id)[0]!;
  const cast = wu.landsAt - shot.telegraphMs;
  assert.equal(wu.circleId, sc.w.circleId, 'it marks my circle');
  return { ...sc, m, wu, cast };
}

test('spore flies 1: the bloom felled about 1 s after its cast (the bolt typed at the cast) — its dgGone, then, at the landsAt it was marked with, dgStrike shot with its id: 90 while I stand on the marked circle; missed (no damage) once I teleported away', () => {
  for (const away of [false, true]) {
    const { r, w, m, wu, cast, fell, land, until } = oneBloom(SEED + (away ? 1 : 0));
    const home = w.circleId;
    const from = r.log.length;
    fell(m);
    const died = evOf(r, r.all('dgGone', from)[0]!)!;
    assert(died > cast + 500 && died < cast + 1500, `fixture: felled ${died - cast} ms after the cast, its spore in flight`);
    assert.equal(r.room.phase, 'playing', 'fixture: a monster is still to come');
    assert.deepEqual(r.room.spores, [{ monsterId: m.id, circleId: home, landsAt: wu.landsAt, from: wu.from }], 'the spore flies on without its bloom');
    if (away) land((home + 1) % r.room.circles.length);
    assert(r.clock.now < wu.landsAt, 'fixture: all of it before the spore lands');
    const hp = w.hp;
    until(() => sporesOf(r, m.id).length === 1, shot.telegraphMs, 'the spore falls');
    const s = sporesOf(r, m.id)[0]!;
    assert.equal(evOf(r, s), wu.landsAt, 'at its landsAt');
    assert.deepEqual(
      [s.monsterId, s.attack, s.circleId, s.result, s.dmg, s.hp],
      away ? [m.id, 'shot', home, 'missed', 0, hp] : [m.id, 'shot', home, 'hit', shot.dmg, hp - shot.dmg],
      away ? 'I had left: missed' : 'still on the marked circle: the spore’s damage',
    );
    assert.equal(w.hp, away ? hp : hp - shot.dmg);
    const types = r.log.slice(from).map((l) => l.msg).filter((x) => x.t === 'dgGone' || x.t === 'dgStrike' || x.t === 'dgStatus');
    assert.deepEqual(types.map((x) => x.t), ['dgGone', 'dgStrike'], 'dgGone, then the dgStrike (no other message about the spore)');
    assert.deepEqual(r.room.spores, [], 'landed: gone');
    r.step(shot.cooldownMs);
    assert.equal(r.all('dgStrike').length, 1, 'it lands once');
  }
});

test('spore flies 1b: the shield blocks a spore whose bloom has left, as any other', () => {
  const { r, w, m, wu, fell, until } = oneBloom(SEED + 2);
  fell(m);
  assert(r.clock.now < wu.landsAt, 'fixture: felled with its spore in flight');
  r.submit(r.circle().name);
  assert(w.shieldUntil > wu.landsAt, 'fixture: the shield is up when it lands');
  until(() => sporesOf(r, m.id).length === 1, shot.telegraphMs, 'the spore falls');
  assert.deepEqual([sporesOf(r, m.id)[0]!.result, sporesOf(r, m.id)[0]!.dmg, w.hp], ['blocked', 0, w.hpMax]);
});

test('spore flies 2: the bloom frozen / stunned with its spore in flight — dgStatus with no cancelled, the spore lands at its landsAt (the bloom still held or not); its next spore cooldownMs after the last cast, and not before the control ends (a control outlasting the cooldown: at its end)', () => {
  for (const weapon of ['frost', 'thunder'] as const) {
    const { r, w, m, until, ult } = oneBloom(SEED + 3, weapon);
    tough(m);
    const home = w.circleId;
    const heldUntil = () => Math.max(m.frozenUntil, m.stunnedUntil);
    /** The thunder ultimate strikes markMs after it is typed, the frost one after its bolt's flight: typed to land about `at`. */
    const ultAt = (at: number) => {
      const lead = weapon === 'thunder' ? WEAPONS.thunder.ult.markMs! : flight(r, m);
      until(() => r.clock.now + TICK_MS >= at - lead, 20_000, 'the moment to type the ultimate');
      ult(m);
    };
    until(() => sporesOf(r, m.id).length === 1, shot.telegraphMs + TICK_MS, 'the first spore falls');
    // caught about 0.8 s into its second spore's flight
    const cast = m.shotReadyAt;
    const from = r.log.length;
    ultAt(cast + 800);
    until(() => m.state === 'held', 4000, `${weapon}: held`);
    const wu = shotsOf(r, m.id)[1]!;
    assert.equal(wu.landsAt - shot.telegraphMs, cast);
    const st = r.all('dgStatus', from).filter((x) => x.monsterId === m.id);
    assert(st[0]!.at > cast && st[0]!.at < wu.landsAt, `fixture (${weapon}): caught with its spore in flight`);
    assert.deepEqual(st.map((x) => x.cancelled), [undefined], `${weapon}: one dgStatus, nothing cancelled`);
    assert.deepEqual(m.windup && [m.windup.attack, m.windup.circleId, m.windup.landsAt], ['shot', home, wu.landsAt], 'its spore is still in flight');
    assert.equal(m.shotReadyAt, cast + shot.cooldownMs, 'the cooldown is not restarted');
    const free1 = heldUntil();
    until(() => sporesOf(r, m.id).length === 2, shot.telegraphMs, 'the spore falls');
    const s = sporesOf(r, m.id)[1]!;
    assert.equal(evOf(r, s), wu.landsAt, `${weapon}: at its landsAt`);
    assert.deepEqual([s.circleId, s.result, s.dmg], [home, 'hit', shot.dmg]);
    // the next one: cooldownMs after the cast (the control ended long before)
    until(() => shotsOf(r, m.id).length === 3, shot.cooldownMs + TICK_MS, 'the third spore is marked');
    const cast3 = shotsOf(r, m.id)[2]!.landsAt - shot.telegraphMs;
    assert(free1 < cast + shot.cooldownMs, 'fixture: the control ended within the cooldown');
    assert.equal(cast3, cast + shot.cooldownMs, `${weapon}: not restarted by the control`);
    // held from a little before the next cooldown's end to past it: the fourth spore at the control's end, no sooner
    until(() => sporesOf(r, m.id).length === 3, shot.telegraphMs + TICK_MS, 'the third spore falls');
    ultAt(cast3 + shot.cooldownMs - 400);
    until(() => m.state === 'held', 4000, `${weapon}: held again`);
    const free = heldUntil();
    assert.equal(shotsOf(r, m.id).length, 3, 'fixture: caught before its fourth cast');
    assert(free > cast3 + shot.cooldownMs, 'fixture: the control outlasts the cooldown');
    until(() => shotsOf(r, m.id).length === 4, 10_000, 'the fourth spore is marked');
    assert.equal(shotsOf(r, m.id)[3]!.landsAt - shot.telegraphMs, free, `${weapon}: at the control's end, later than the cooldown`);
    assert.equal(r.all('dgStatus').filter((x) => x.cancelled).length, 0);
  }
});

test('spore flies 3: after the cast I teleport out of the bloom’s range — the spore still lands on the circle it marked (missed), and only then the bloom uproots; frozen in between, it uproots at the thaw instead and the spore lands all the same', () => {
  // the circle farthest from the bloom is out of its range
  const far = (r: Run, m: Monster) => {
    const p = r.pos(m);
    const out = r.room.circles.filter((c) => !inRange(p, c, shot.range));
    assert(out.length > 0, 'fixture: a circle out of its range');
    return out[0]!.id;
  };
  {
    const { r, w, m, wu, land, until } = oneBloom(SEED + 5);
    tough(m);
    const home = w.circleId;
    const from = r.log.length;
    land(far(r, m));
    assert(r.clock.now < wu.landsAt, 'fixture: landed before the spore');
    assert.equal(m.state, 'rooted', 'its spore in flight: it stays rooted at the landing');
    until(() => sporesOf(r, m.id).length === 1, shot.telegraphMs, 'the spore falls');
    const s = sporesOf(r, m.id)[0]!;
    assert.deepEqual([evOf(r, s), s.circleId, s.result, s.dmg], [wu.landsAt, home, 'missed', 0]);
    const mine = r.log.slice(from).map((l) => l.msg).filter((x) => 'monsterId' in x && x.monsterId === m.id && x.t !== 'dgTick');
    assert.deepEqual(mine.map((x) => x.t), ['dgStrike', 'dgStance'], 'dgStrike, then dgStance uprooting');
    assert.deepEqual(m.stance, { kind: 'uprooting', since: wu.landsAt, until: wu.landsAt + shot.uprootMs });
  }
  {
    // stunned 0.3 s into its second spore's flight (the thunder mark, typed 2 s ahead: stunned 0.8 s), I land out of its
    // range meanwhile: free again with its spore still in flight, it uproots then — and the spore lands all the same
    const { r, w, m, land, until, ult } = oneBloom(SEED + 6, 'thunder');
    tough(m);
    const home = w.circleId;
    until(() => sporesOf(r, m.id).length === 1, shot.telegraphMs + TICK_MS, 'the first spore falls');
    const cast = m.shotReadyAt;
    until(() => r.clock.now + TICK_MS >= cast + 300 - WEAPONS.thunder.ult.markMs!, 20_000, 'the moment to type the ultimate');
    ult(m);
    until(() => shotsOf(r, m.id).length === 2, 3000, 'the second spore is marked');
    const wu = shotsOf(r, m.id)[1]!;
    assert.equal(wu.circleId, home);
    const dest = far(r, m);
    const from = r.log.length;
    land(dest);
    assert.equal(m.state, 'held', 'fixture: stunned when I land');
    until(() => m.state === 'uproot', shot.telegraphMs, 'free out of range: it uproots, its spore still in flight');
    assert.equal(m.stance!.since, m.stunnedUntil, 'at the stun’s end');
    assert(m.stance!.since < wu.landsAt, 'fixture: before the spore lands');
    assert.deepEqual(m.windup && [m.windup.attack, m.windup.landsAt], ['shot', wu.landsAt], 'the spore is still in flight');
    assert.equal(sporesOf(r, m.id).length, 1);
    until(() => sporesOf(r, m.id).length === 2, shot.telegraphMs, 'the spore falls');
    const s = sporesOf(r, m.id)[1]!;
    assert.deepEqual([evOf(r, s), s.circleId, s.result], [wu.landsAt, home, 'missed'], 'on the circle it marked, at its time');
    const stances = r.all('dgStance', from).filter((x) => x.monsterId === m.id);
    assert.deepEqual(stances.map((x) => x.stance.kind), ['uprooting'], 'one uprooting: the landing spore starts no second one');
    until(() => m.state === 'walk', shot.uprootMs + TICK_MS, 'it walks on');
    assert.equal(m.windup, null);
    assert.equal(r.all('dgStatus').filter((x) => x.cancelled).length, 0);
  }
});

test('spore flies 4: two blooms cast one after the other, the first felled — each spore lands at its own time on the circle it marked', () => {
  const sc = scene({ seed: SEED + 7, stage: only([{ atMs: 0, kind: 'bloom', side: 'top' }, { atMs: 700, kind: 'bloom', side: 'left' }, { atMs: LATER, kind: 'mossling', side: 'left' }]) });
  const { r, w, until, fell } = sc;
  r.spawned(2);
  const [a, b] = r.room.monsters as [Monster, Monster];
  tough(b);
  // both rooted, neither's spore in flight: their next casts set 0.7 s apart (the room's own clock for each)
  until(() => a.state === 'rooted' && b.state === 'rooted' && !a.windup && !b.windup, 180_000, 'both rooted, between casts');
  a.shotReadyAt = r.clock.now + 1000;
  b.shotReadyAt = r.clock.now + 1700;
  const seen = shotsOf(r, a.id).length + shotsOf(r, b.id).length;
  until(() => shotsOf(r, a.id).length + shotsOf(r, b.id).length === seen + 2, 3000, 'both spores in flight at once');
  const wa = shotsOf(r, a.id).at(-1)!;
  const wb = shotsOf(r, b.id).at(-1)!;
  assert.notEqual(wa.landsAt, wb.landsAt, 'fixture: one after the other');
  const [first, firstWu, second, secondWu] = wa.landsAt < wb.landsAt ? [a, wa, b, wb] : [b, wb, a, wa];
  const na = sporesOf(r, first.id).length;
  const nb = sporesOf(r, second.id).length;
  const from = r.log.length;
  fell(first);
  assert(r.clock.now < firstWu.landsAt, 'fixture: felled with its spore in flight');
  assert.deepEqual(r.room.spores.map((s) => s.monsterId), [first.id]);
  const hp = w.hp;
  until(() => sporesOf(r, second.id).length === nb + 1, 2 * shot.telegraphMs, 'both fall');
  const strikes = r.all('dgStrike', from);
  assert.deepEqual(
    strikes.map((s) => [s.monsterId, s.circleId, s.result, evOf(r, s)]),
    [
      [first.id, firstWu.circleId, 'hit', firstWu.landsAt],
      [second.id, secondWu.circleId, 'hit', secondWu.landsAt],
    ],
  );
  assert.equal(sporesOf(r, first.id).length, na + 1);
  assert.equal(w.hp, hp - 2 * shot.dmg);
});

test('spore flies 5: the last monster is a bloom felled with its spore in flight — the stage is cleared at its death (dgGone, dgWaveCleared, dgPhase inscription), the clock stops there, and the spore never lands: no dgStrike, no damage, none in the state', () => {
  const sc = scene({ seed: SEED + 8, stage: only([{ atMs: 0, kind: 'bloom', side: 'top' }]) });
  const { r, w } = sc;
  r.spawned(1);
  const m = r.room.monsters[0]!;
  sc.until(() => shotsOf(r, m.id).length === 1, 120_000, 'its first spore is marked');
  const wu = shotsOf(r, m.id)[0]!;
  sc.to(wu.landsAt - shot.telegraphMs + 1000);
  const from = r.log.length;
  w.hp = 50; // (the spore would be the end of me)
  m.hp = 1;
  r.submit(m.name);
  r.until(() => !r.mon(m.id), 3000, 'it falls');
  const died = r.clock.now;
  assert(died < wu.landsAt, 'fixture: felled with its spore in flight');
  assert.equal(r.room.phase, 'inscription', 'cleared at its death: a spore is no monster');
  assert.equal(r.room.clearedAt, evOf(r, r.all('dgGone', from)[0]!));
  assert.deepEqual(r.types(from).filter((t) => t !== 'dgBolt' && t !== 'dgRename' && t !== 'dgBoltResult'), ['dgGone', 'dgWaveCleared', 'dgPhase']);
  assert.deepEqual([r.room.spores, r.room.state(r.clock.now).spores], [[], undefined]);
  const hp = w.hp;
  r.step(2 * shot.telegraphMs);
  assert(r.clock.now > wu.landsAt);
  assert.equal(r.all('dgStrike').length, 0, 'no spore lands after the clear');
  assert.deepEqual([w.hp, r.room.phase, r.room.dmgTaken], [hp, 'inscription', 0]);
  // the run ends as any cleared one
  for (const word of r.room.stage.inscription) r.submit(word);
  assert.equal(r.room.result, 'cleared');
});

test('spore flies 6: the state (dgWelcome for a client taken back to the run) — a living bloom’s spore is its windup (frozen too), one whose bloom has left is in `spores` (monsterId, circleId, landsAt, from) until it lands; no `spores` field when there is none', () => {
  const { r, m, wu, cast, to, fell, until, ult } = oneBloom(SEED + 9, 'frost');
  const spore = (): DungeonSpore[] | undefined => r.room.state(r.clock.now).spores;
  const mine = () => r.room.state(r.clock.now).monsters.find((x) => x.id === m.id);
  assert.deepEqual([mine()!.windup, spore()], [{ attack: 'shot', circleId: wu.circleId, landsAt: wu.landsAt }, undefined], 'alive: its wind-up, as before');
  const hp = m.hp;
  tough(m);
  ult(m);
  until(() => m.state === 'held', 1000, 'frozen');
  assert.deepEqual([mine()!.windup, spore()], [{ attack: 'shot', circleId: wu.circleId, landsAt: wu.landsAt }, undefined], 'frozen: still its wind-up');
  to(cast + 1000);
  m.hpMax = hp;
  fell(m);
  const st = r.room.state(r.clock.now);
  assert.deepEqual(st.monsters, []);
  assert.deepEqual(st.spores, [{ monsterId: m.id, circleId: wu.circleId, landsAt: wu.landsAt, from: wu.from }]);
  assert(st.spores![0]!.landsAt > st.now, 'still to land');
  // (a copy: nothing of the room's)
  st.spores![0]!.from.x += 1;
  assert.deepEqual(spore()![0]!.from, wu.from);
  until(() => sporesOf(r, m.id).length === 1, shot.telegraphMs, 'the spore falls');
  assert.equal(spore(), undefined, 'landed: no field');
  assert.equal('spores' in r.room.state(r.clock.now), false);
});
