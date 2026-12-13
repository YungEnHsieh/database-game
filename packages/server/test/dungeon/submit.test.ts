/** docs/SPEC-pve-m1-slice.md §6.1 1–3, 5–7: what a submit does, bolts, blows, resonance, the fire staff. Run with: npm test */
import '../support/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DUNGEON,
  MONSTERS,
  NAME_GRACE_MS,
  RAGE_MAX,
  RAGE_MISS,
  SCORCH_DPS,
  SHIELD_BREAK_INVULN_MS,
  SHIELD_CD_MS,
  SHIELD_MS,
  SHOT_BASE_MS,
  SHOT_SPEED,
  TELEPORT_DELAY_MS,
  TICK_MS,
  WEAPONS,
  dungeonFrame,
  inFrame,
  moveEnd,
  scaledDamage,
  type DungeonS2C,
  type DungeonWeaponId,
} from '@typewizard/shared';
import { SEED, seeded } from '../support/seed.js';
import { nearestTarget, run, stageWith, wave, type Dg } from './support.js';

const mossling = MONSTERS.mossling;
const flight = (dist: number, w: DungeonWeaponId) => Math.round((SHOT_BASE_MS + dist / SHOT_SPEED) / WEAPONS[w].speedMul);

test('§6.1 1: a monster’s name always hits (it walks meanwhile); the flight time is the §4.3 formula, fixed at launch', () => {
  for (const weapon of ['wand', 'fire'] as const) {
    const r = run({ seed: SEED, weapon, stage: stageWith([wave(2)]) });
    r.play();
    r.spawned(2);
    r.step(300);
    const m = r.room.monsters[0]!;
    const c = r.circle();
    const dist = Math.hypot(m.x - c.x, m.y - c.y);
    const at = { x: m.x, y: m.y };
    const from = r.log.length;
    // docs/SPEC-pve-full-view.md §4: it entered 0.3 s ago and is still outside the camera's frame — the client was told
    // of it as it entered (its dgSpawn), and its name is good all the same
    assert(!inFrame(dungeonFrame(r.room.stage.circles), at), 'fixture: still outside the frame');
    const sp = r.all('dgSpawn').find((s) => s.monster.id === m.id)!;
    assert.deepEqual([sp.monster.name, sp.monster.hp], [m.name, mossling.hp], 'told of as it entered');
    r.submit(m.name);
    assert.deepEqual(r.types(from), ['dgBolt', 'dgRename'], `${weapon}: a shot at a monster outside the frame is dgBolt, then dgRename`);
    const bolt = r.all('dgBolt', from)[0]!.bolt;
    assert.equal(bolt.monsterId, m.id);
    assert.equal(bolt.fromCircle, c.id);
    assert.equal(bolt.launchAt, r.clock.now);
    assert.equal(bolt.arriveAt - bolt.launchAt, flight(dist, weapon), `${weapon}: (SHOT_BASE_MS + distance / SHOT_SPEED) / speedMul`);
    assert(!bolt.ult && bolt.weapon === weapon);
    r.until(() => r.all('dgBoltResult').length > 0, 3000, 'the bolt arrives');
    const res = r.last('dgBoltResult')!;
    const arrivedTick = r.log.find((l) => l.msg.t === 'dgBoltResult')!.at;
    assert(arrivedTick >= bolt.arriveAt && arrivedTick < bolt.arriveAt + TICK_MS, 'resolved on the first tick at or after arriveAt');
    assert.equal(res.result, 'hit', `${weapon}: it hits`);
    assert.equal(res.dmg, scaledDamage(WEAPONS[weapon].power, 100));
    assert.equal(res.hp, 0);
    assert(Math.hypot(res.x - at.x, res.y - at.y) > 1, 'the monster had walked on: the bolt followed it');
    const seq = r.types(from).filter((t) => t !== 'dgWindup');
    const i = seq.indexOf('dgBoltResult');
    assert.deepEqual(seq.slice(i, i + (weapon === 'fire' ? 3 : 2)), weapon === 'fire' ? ['dgBoltResult', 'dgScorch', 'dgGone'] : ['dgBoltResult', 'dgGone']);
    assert.equal(r.last('dgGone')!.cause, 'bolt');
  }
});

test('§6.1 1: a target that left before the bolt arrives — gone, no damage, landing where it left', () => {
  // fire: my own ultimate's scorch wears a monster at my circle's edge down; a lethal bolt is then beaten to it by the fire
  // (a second mossling much later keeps the run going once the first has left)
  const r = run({ seed: SEED, weapon: 'fire', stage: stageWith([{ spawns: [0, 60_000].map((atMs) => ({ atMs, kind: 'mossling' as const, side: 'left' as const })), limitMs: 0 }]) });
  r.play();
  r.until(() => r.room.monsters[0]?.state === 'windup', 40_000, 'the mossling reaches the edge');
  const m = r.room.monsters[0]!;
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit(r.circle().name.toUpperCase());
  r.step(1000);
  assert(m.hp <= 50 && m.hp > 0, `burnt down to ${m.hp}`);
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit(r.circle().name.toUpperCase()); // the fire goes on
  const from = r.log.length;
  r.submit(m.name);
  const bolt = r.all('dgBolt', from)[0]!.bolt;
  assert.equal(m.name, '', 'lethal: the name is put away');
  r.until(() => r.all('dgBoltResult', from).length > 0, 2000, 'the bolt arrives');
  const gone = r.all('dgGone', from);
  assert.equal(gone.length, 1);
  assert.equal(gone[0]!.cause, 'scorch', 'the scorch felled it first');
  const res = r.all('dgBoltResult', from)[0]!;
  assert.equal(res.boltId, bolt.id);
  assert.equal(res.result, 'gone');
  assert.equal(res.dmg, 0);
  assert.equal(res.hp, 0);
  assert.equal(res.x, Math.round(m.x * 10) / 10, 'lands where the monster left');
  assert.equal(res.y, Math.round(m.y * 10) / 10);
  const sc = r.all('dgScorch', from).at(-1)!.scorch;
  assert.deepEqual([sc.x, sc.y, sc.r], [res.x, res.y, DUNGEON.SCORCH_R], 'a fire bolt that finds nothing still burns there');
  assert.equal(r.room.wave, 0);
});

test('§6.1 2: once lethal bolts fly, the name is empty and cannot be targeted; the bolt then fells it', () => {
  const r = run({ seed: SEED, stage: stageWith([wave(2)]) });
  r.play();
  r.spawned(2);
  const m = r.room.monsters[0]!;
  const old = m.name;
  let from = r.log.length;
  r.submit(old);
  const rn = r.all('dgRename', from)[0]!;
  assert.deepEqual([rn.on, rn.id, rn.name, rn.graceNames], ['monster', m.id, '', []], 'dgRename with an empty name and no old names');
  assert.equal(m.name, '');
  from = r.log.length;
  r.submit(old);
  assert.deepEqual(r.types(from), ['dgMiss'], 'its old name is no target any more');
  assert.equal(r.room.flying.length, 1);
  r.until(() => !r.mon(m.id), 3000, 'it leaves');
  assert.equal(r.last('dgGone')!.monsterId, m.id);

  // not lethal yet (a monster with more HP than one bolt; raised by hand): a new name, the old one in grace, then locked
  const n = r.room.monsters[0]!;
  n.hp = n.hpMax = 300;
  const first = n.name;
  r.submit(first);
  assert(n.name && n.name !== first, 'a non-lethal shot renames it');
  assert.deepEqual(n.graceNames.map((g) => g.name), [first]);
  assert.equal(n.graceNames[0]!.until, r.clock.now + NAME_GRACE_MS);
  r.submit(first); // the old name in grace still counts: 280 in flight < 300
  assert.equal(r.room.flying.length, 2);
  assert(n.name.length > 0);
  r.submit(n.name); // 420 ≥ 300
  assert.equal(n.name, '');
  assert.deepEqual(n.graceNames, []);
  r.until(() => !r.mon(n.id), 3000, 'the three bolts fell it');
  const hits = r.all('dgBoltResult').filter((b) => b.monsterId === n.id);
  assert.deepEqual(hits.map((h) => [h.result, h.hp]), [
    ['hit', 160],
    ['hit', 20],
    ['hit', 0],
  ]);
});

test('§6.1 3: another circle teleports, my own shields, on cooldown only dgFeedback, anything else misses; CAPS row by row', () => {
  const r = run({ seed: SEED, stage: stageWith([wave(3, 0, 0), { spawns: [{ atMs: 30_000, kind: 'mossling', side: 'left' }], limitMs: 0 }]) });
  const w = r.room.wizard;
  // the countdown: nothing
  r.submit(r.circle(0).name);
  assert.deepEqual(r.types(1), [], 'nothing in the countdown');
  r.play();
  r.spawned(3);
  // another circle: teleport (dgAction teleportBegin → dgRename of the destination), nothing while it channels, then it lands
  const dest = r.circle(0);
  const destName = dest.name;
  let from = r.log.length;
  r.submit(destName);
  assert.deepEqual(r.types(from), ['dgAction', 'dgRename']);
  const tb = r.all('dgAction', from)[0]!;
  assert.deepEqual([tb.kind, tb.from, tb.to, tb.word, tb.startedAt, tb.at], ['teleportBegin', 2, 0, destName, r.clock.now, r.clock.now + TELEPORT_DELAY_MS]);
  const rn = r.all('dgRename', from)[0]!;
  assert.equal(rn.on, 'circle');
  assert.equal(rn.id, 0);
  assert(rn.nextName && rn.nextName !== rn.name);
  assert.deepEqual(rn.graceNames.map((g) => g.name), [destName]);
  from = r.log.length;
  r.submit(r.circle(1).name);
  r.submit('zzzzzz');
  assert.deepEqual(r.types(from), [], 'submits while channelling are ignored');
  r.until(() => w.circleId === 0, TELEPORT_DELAY_MS + TICK_MS, 'it lands');
  const land = r.all('dgAction', from).find((a) => a.kind === 'teleport')!;
  assert.deepEqual([land.from, land.to, land.at], [2, 0, tb.at]);
  // the old name, still in grace, is now my own circle: a shield
  assert(r.clock.now < rn.graceNames[0]!.until);
  from = r.log.length;
  r.submit(destName);
  assert.deepEqual(r.types(from), ['dgAction', 'dgRename'], 'an old name in grace counts');
  const sh = r.all('dgAction', from)[0]!;
  assert.deepEqual([sh.kind, sh.from, sh.to, sh.until, sh.cdUntil], ['shield', 0, 0, r.clock.now + SHIELD_MS, r.clock.now + SHIELD_CD_MS]);
  assert.equal(r.all('dgRename', from)[0]!.id, 0);
  // on cooldown: only dgFeedback, the buffer kept
  from = r.log.length;
  r.submit(r.circle(0).name);
  assert.deepEqual(r.types(from), ['dgFeedback']);
  assert.equal(r.all('dgFeedback', from)[0]!.kind, 'shieldCd');
  assert.equal(w.input, r.circle(0).name);
  // once the grace is over the old name is a typo
  r.step(NAME_GRACE_MS);
  r.room.set(undefined, 50, r.clock.now);
  from = r.log.length;
  r.submit(destName);
  assert.deepEqual(r.types(from), ['dgMiss']);
  assert.equal(r.all('dgMiss', from)[0]!.rage, 50 - RAGE_MISS);
  assert.equal(w.input, '');
  // mixed case matches nothing
  from = r.log.length;
  const nm = r.circle(1).name;
  r.submit(nm[0]!.toUpperCase() + nm.slice(1));
  assert.deepEqual(r.types(from), ['dgMiss']);
  // CAPS without full rage: dgFeedback rageNotFull, then a dgMiss that costs nothing
  const rage = w.rage;
  from = r.log.length;
  r.submit(r.room.monsters[0]!.name.toUpperCase());
  assert.deepEqual(r.types(from), ['dgFeedback', 'dgMiss']);
  assert.equal(r.all('dgFeedback', from)[0]!.kind, 'rageNotFull');
  assert.equal(r.all('dgMiss', from)[0]!.rage, rage);
  // CAPS with full rage at a monster: dgAction ult (to -1, rage 0) → dgBolt (ult) → dgRename (monster)
  const m = r.room.monsters[0]!;
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  from = r.log.length;
  r.submit(m.name.toUpperCase());
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgRename']);
  const ua = r.all('dgAction', from)[0]!;
  assert.deepEqual([ua.kind, ua.from, ua.to, ua.rage], ['ult', 0, -1, 0]);
  const ub = r.all('dgBolt', from)[0]!.bolt;
  assert(ub.ult && ub.monsterId === m.id);
  assert.equal(r.all('dgRename', from)[0]!.id, m.id);
  assert.equal(w.rage, 0);
  // CAPS with full rage at another circle: it flies to that point (monsterId null), then the circle is renamed
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  const c1 = r.circle(1);
  from = r.log.length;
  r.submit(c1.name.toUpperCase());
  assert.deepEqual(r.types(from), ['dgAction', 'dgBolt', 'dgRename']);
  const ga = r.all('dgAction', from)[0]!;
  assert.deepEqual([ga.kind, ga.from, ga.to, ga.rage], ['ult', 0, 1, 0]);
  const gb = r.all('dgBolt', from)[0]!.bolt;
  assert.deepEqual([gb.monsterId, gb.x, gb.y, gb.ult], [null, c1.x, c1.y, true]);
  assert.equal(r.all('dgRename', from)[0]!.id, 1);
  r.until(() => r.all('dgBoltResult', from).some((b) => b.boltId === gb.id), 3000, 'the point ultimate lands');
  const gr = r.all('dgBoltResult', from).find((b) => b.boltId === gb.id)!;
  assert.deepEqual([gr.result, gr.monsterId, gr.x, gr.y, gr.dmg, gr.hp], ['ground', null, c1.x, c1.y, 0, 0]);
  assert.equal(r.all('dgScorch', from).length, 0, 'a wand’s point ultimate is wasted');
  // CAPS with full rage on my own circle (wand): nothing but the action and the rename; rage spent
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  from = r.log.length;
  r.submit(r.circle(0).name.toUpperCase());
  assert.deepEqual(r.types(from).filter((t) => t !== 'dgWindup'), ['dgAction', 'dgRename']);
  const sa = r.all('dgAction', from)[0]!;
  assert.deepEqual([sa.kind, sa.from, sa.to, sa.rage], ['ult', 0, 0, 0]);
  assert.equal(w.rage, 0);
  // CAPS naming nothing is a typo
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  from = r.log.length;
  r.submit('QQQQZZ');
  assert.deepEqual(r.types(from), ['dgMiss']);
  assert.equal(w.rage, RAGE_MAX, 'full rage does not drop on a miss');
});

/** The run of `seed` with one mossling, ticked until it winds up at my circle. */
function windingUp(seed: number) {
  const r = run({ seed, stage: stageWith([wave(1)]) });
  r.play();
  r.until(() => r.all('dgWindup').length > 0, 40_000, 'the mossling winds up');
  const wu = r.last('dgWindup')!;
  assert.equal(wu.circleId, r.room.wizard.circleId);
  assert.equal(wu.attack, 'melee');
  const m = r.mon(wu.monsterId)!;
  // it winds up the moment it reaches the end of its route (not on the next tick)
  assert.equal(wu.landsAt, moveEnd(m.move) + mossling.melee!.windupMs, 'it winds up on arriving');
  assert(moveEnd(m.move) <= r.clock.now && moveEnd(m.move) > r.clock.now - TICK_MS);
  return { r, wu, m };
}

test('§6.1 5: a blow — teleported away first: missed; shield: blocked; neither: hit', () => {
  // teleported before it lands: missed, no damage, no rage, and it comes after me at once
  {
    const { r, wu, m } = windingUp(SEED);
    const w = r.room.wizard;
    const other = r.room.circles.find((c) => c.id !== w.circleId)!;
    r.submit(other.name);
    r.until(() => r.all('dgStrike').length > 0, 1000, 'the blow lands');
    const s = r.last('dgStrike')!;
    assert.deepEqual([s.monsterId, s.circleId, s.result, s.dmg, s.hp, s.rage], [m.id, wu.circleId, 'missed', 0, w.hpMax, 0]);
    assert.equal(w.hp, w.hpMax);
    assert.equal(w.rage, 0, 'dodging gives nothing');
    assert.equal(m.state, 'walk', 'after me at once');
    assert.equal(m.place!.circle, other.id);
  }
  // shield: blocked, the shield breaks (invulnerable SHIELD_BREAK_INVULN_MS more), +RES_BLOCK
  {
    const { r, wu } = windingUp(SEED + 1);
    const w = r.room.wizard;
    r.submit(r.circle().name);
    r.until(() => r.all('dgStrike').length > 0, 1000, 'the blow lands');
    const s = r.last('dgStrike')!;
    assert.deepEqual([s.result, s.dmg, s.hp, s.rage, s.shieldUntil], ['blocked', 0, w.hpMax, DUNGEON.RES_BLOCK, wu.landsAt + SHIELD_BREAK_INVULN_MS]);
    assert(w.shieldBroken);
    assert.equal(w.shieldUntil, wu.landsAt + SHIELD_BREAK_INVULN_MS);
    // a second blow inside the invulnerability (raised by hand): blocked too, but it gives no rage
    const m = r.mon(wu.monsterId)!;
    m.state = 'windup';
    m.windup = { attack: 'melee', circleId: wu.circleId, landsAt: r.clock.now + 100 };
    r.until(() => r.all('dgStrike').length > 1, 1000, 'the second blow lands');
    const s2 = r.last('dgStrike')!;
    assert.deepEqual([s2.result, s2.dmg, s2.hp, s2.rage], ['blocked', 0, w.hpMax, DUNGEON.RES_BLOCK]);
  }
  // taken: HP off, rage + HP lost × RES_PER_HP_LOST; then a rest, and the next wind-up
  {
    const { r, wu, m } = windingUp(SEED + 2);
    const w = r.room.wizard;
    r.until(() => r.all('dgStrike').length > 0, 1000, 'the blow lands');
    const s = r.last('dgStrike')!;
    const lost = mossling.melee!.dmg;
    assert.deepEqual([s.result, s.dmg, s.hp], ['hit', lost, w.hpMax - lost]);
    assert.equal(s.rage, Math.round(lost * DUNGEON.RES_PER_HP_LOST * 1e6) / 1e6);
    assert.equal(w.rage, 4, 'Lv1: 60 HP lost = 4');
    assert.equal(m.state, 'rest');
    r.until(() => r.all('dgWindup').length > 1, 3000, 'it winds up again');
    assert.equal(r.last('dgWindup')!.landsAt, wu.landsAt + mossling.melee!.restMs + mossling.melee!.windupMs);
  }
  // §4.3: a hit does not interrupt a wind-up (a monster with more HP than the bolt; raised by hand)
  {
    const { r, wu, m } = windingUp(SEED + 3);
    m.hp = m.hpMax = 1000;
    r.submit(m.name);
    r.until(() => r.all('dgBoltResult').length > 0, 1000, 'the bolt lands');
    assert.equal(r.last('dgBoltResult')!.result, 'hit');
    assert(r.log.find((l) => l.msg.t === 'dgBoltResult')!.at < wu.landsAt, 'it landed during the wind-up');
    r.until(() => r.all('dgStrike').length > 0, 1000, 'the blow lands');
    assert.equal(r.last('dgStrike')!.result, 'hit', 'the blow still lands');
  }
});

/** Every message that carries the wizard's rage agrees with §4.6, applied to the messages before it. */
function checkRageLedger(log: readonly { msg: DungeonS2C }[]): number {
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const ult = new Map<number, boolean>();
  let rage = 0;
  let notFull = false;
  let shieldWhole = false;
  let inscription = false;
  let checked = 0;
  const expect = (got: number, what: string) => {
    checked++;
    assert.equal(got, rage, `${what}: rage ${got}, §4.6 says ${rage}`);
  };
  for (const { msg } of log) {
    switch (msg.t) {
      case 'dgBolt':
        ult.set(msg.bolt.id, msg.bolt.ult);
        break;
      case 'dgBoltResult':
        if (msg.result === 'hit' && !ult.get(msg.boltId)) rage = Math.min(RAGE_MAX, r6(rage + DUNGEON.RES_HIT));
        expect(msg.rage, `bolt ${msg.result}${ult.get(msg.boltId) ? ' (ult)' : ''}`);
        break;
      case 'dgStrike':
        if (msg.result === 'hit') rage = Math.min(RAGE_MAX, r6(rage + msg.dmg * DUNGEON.RES_PER_HP_LOST));
        // only the block that breaks the shield gives rage; the blows soaked in the invulnerability after it give none
        if (msg.result === 'blocked' && shieldWhole) {
          rage = Math.min(RAGE_MAX, r6(rage + DUNGEON.RES_BLOCK));
          shieldWhole = false;
        }
        expect(msg.rage, `strike ${msg.result}`);
        break;
      case 'dgFeedback':
        notFull = msg.kind === 'rageNotFull';
        break;
      case 'dgPhase':
        inscription = msg.phase === 'inscription';
        break;
      case 'dgMiss':
        // M2 §4.6: a wrong word of the inscription costs nothing
        if (!notFull && !inscription && rage < RAGE_MAX) rage = Math.max(0, r6(rage - RAGE_MISS));
        notFull = false;
        expect(msg.rage, 'miss');
        break;
      case 'dgAction':
        if (msg.kind === 'shield') shieldWhole = true;
        if (msg.kind === 'ult') {
          rage = 0;
          expect(msg.rage!, 'ult');
        }
        break;
      case 'dgTick':
        expect(msg.rage, 'tick');
        break;
    }
  }
  return checked;
}

test('§6.1 6: resonance — every row of §4.6 over whole runs of a player doing everything; full rage never drops', () => {
  const kinds = new Set<string>();
  let fullMisses = 0;
  for (const [i, weapon] of (['wand', 'fire', 'wand', 'fire'] as const).entries()) {
    const rng = seeded(SEED + 100 + i);
    const r = run({ seed: SEED + i, weapon });
    r.play();
    let next = r.clock.now;
    let seen = r.log.length;
    while (!r.room.ended && r.clock.now < r.room.playStartedAt + 120_000) {
      r.tick();
      const w = r.room.wizard;
      if (w.teleportTo !== null) continue;
      const others = r.room.circles.filter((c) => c.id !== w.circleId);
      // a wind-up just started: sometimes away before it lands, sometimes a shield (on cooldown: dgFeedback)
      const fresh = r.all('dgWindup', seen).length > 0;
      seen = r.log.length;
      if (fresh) {
        const y = rng();
        if (y < 0.15) r.submit(others[0]!.name);
        else if (y < 0.3) r.submit(r.circle().name);
        if (y < 0.3) continue;
      }
      if (r.clock.now < next) continue;
      next = r.clock.now + 900 + rng() * 900;
      const x = rng();
      const t = nearestTarget(r);
      if (w.rage >= RAGE_MAX && x < 0.3) {
        // full: a typo first (must not drop it), then an ultimate somewhere
        r.submit('qqqqzzz');
        fullMisses++;
        const y = rng();
        if (y < 0.5 && t) r.submit(t.name.toUpperCase());
        else if (y < 0.75) r.submit(others[0]!.name.toUpperCase());
        else r.submit(r.circle().name.toUpperCase());
      } else if (x < 0.3 && t) r.submit(t.name);
      else if (x < 0.52) r.submit(r.circle().name);
      else if (x < 0.57) r.submit(others[Math.floor(rng() * others.length)]!.name);
      else if (x < 0.64) r.submit('xqxqxq');
      else if (x < 0.68 && t) r.submit(t.name.toUpperCase());
      // else: a pause (blows land)
    }
    const checked = checkRageLedger(r.log);
    assert(checked > 100, `${checked} rage values checked`);
    for (const l of r.log) kinds.add(l.msg.t === 'dgStrike' ? `strike:${l.msg.result}` : l.msg.t === 'dgBoltResult' ? `bolt:${l.msg.result}` : l.msg.t);
  }
  for (const k of ['strike:hit', 'strike:blocked', 'strike:missed', 'bolt:hit', 'dgMiss', 'dgFeedback', 'dgAction']) assert(kinds.has(k), `the runs had ${k}`);
  assert(fullMisses > 0, 'a miss at full rage was tried');
});

test('§6.1 6: resonance, one row at a time', () => {
  const r = run({ seed: SEED, stage: stageWith([wave(4)]) });
  const w = r.room.wizard;
  r.play();
  r.spawned(4);
  // a normal hit +RES_HIT
  r.submit(r.room.monsters[0]!.name);
  r.until(() => r.all('dgBoltResult').length === 1, 3000, 'the bolt lands');
  assert.equal(w.rage, DUNGEON.RES_HIT);
  // an ultimate hit: 0 (spent, and nothing back)
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit(r.room.monsters[0]!.name.toUpperCase());
  r.until(() => r.all('dgBoltResult').length === 2, 3000, 'the ultimate lands');
  assert.equal(r.last('dgBoltResult')!.result, 'hit');
  assert.equal(w.rage, 0);
  // a typo −RAGE_MISS, never below 0
  r.room.set(undefined, 4, r.clock.now);
  r.submit('qqqqzz');
  assert.equal(w.rage, 0);
  r.submit('qqqqzz');
  assert.equal(w.rage, 0);
  // full: a typo takes nothing
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit('qqqqzz');
  assert.equal(w.rage, RAGE_MAX);
  // full: a hit and a blow add nothing past RAGE_MAX
  r.submit(r.room.monsters[0]!.name);
  r.until(() => r.all('dgBoltResult').length === 3, 3000, 'the bolt lands');
  assert.equal(w.rage, RAGE_MAX);
  r.until(() => r.all('dgStrike').some((s) => s.result === 'hit'), 40_000, 'a blow lands');
  assert.equal(w.rage, RAGE_MAX);
});

test('§6.1 7: fire — a bolt leaves SCORCH_R, monsters inside lose SCORCH_DPS a second and those outside nothing; the ultimate ULT_SCORCH_R', () => {
  const dps = scaledDamage(SCORCH_DPS, 100);
  // a normal bolt at a monster at my circle's edge: the scorch where it was hit
  {
    const r = run({ seed: SEED, weapon: 'fire', stage: stageWith([wave(5)]) });
    r.play();
    r.until(() => r.room.monsters.length === 5 && r.room.monsters.every((m) => m.state !== 'walk'), 45_000, 'all five stand at the edge');
    const a = r.room.monsters[0]!;
    r.submit(a.name);
    r.until(() => r.all('dgScorch').length > 0, 2000, 'it lands');
    const sc = r.last('dgScorch')!.scorch;
    const res = r.last('dgBoltResult')!;
    assert.deepEqual([sc.x, sc.y, sc.r], [res.x, res.y, DUNGEON.SCORCH_R]);
    assert.equal(sc.until - sc.from, WEAPONS.fire.onHit.scorchMs);
    const others = r.room.monsters.filter((m) => m.id !== a.id);
    const hp0 = new Map(others.map((m) => [m.id, m.hp]));
    r.step(1000);
    let inside = 0;
    for (const m of others) {
      const lost = hp0.get(m.id)! - m.hp;
      if (Math.hypot(m.x - sc.x, m.y - sc.y) <= sc.r) {
        inside++;
        assert.equal(lost, dps, `monster ${m.id} inside lost ${lost} in a second`);
      } else assert.equal(lost, 0, `monster ${m.id} outside lost ${lost}`);
    }
    assert(inside < others.length, 'some stand outside a normal scorch');
  }
  // the ultimate on my own circle: ULT_SCORCH_R round my circle — the edge burns, a monster still far away does not
  {
    // the late one enters at 40 s: a mossling entering at the far corner of the left edge walks about 21 s to my circle
    // (the diagonal ÷ its speed), so 20 s was too soon for some seeds
    const r = run({ seed: SEED + 1, weapon: 'fire', stage: stageWith([{ spawns: [0, 0, 0, 40_000].map((atMs) => ({ atMs, kind: 'mossling' as const, side: 'left' as const })), limitMs: 0 }]) });
    r.play();
    const healed = (cond: () => boolean) => () => (r.room.set(r.room.wizard.hpMax, undefined, r.clock.now), cond());
    r.until(healed(() => r.room.monsters.length === 4), 41_000, 'the late one enters');
    assert.equal(r.room.monsters.filter((m) => m.state !== 'walk').length, 3, 'the first three stand at the edge');
    const c = r.circle();
    r.room.set(undefined, RAGE_MAX, r.clock.now);
    const from = r.log.length;
    r.submit(c.name.toUpperCase());
    assert.deepEqual(r.types(from), ['dgAction', 'dgScorch', 'dgRename'], 'self-cast: dgAction ult → dgScorch → dgRename');
    const sc = r.all('dgScorch', from)[0]!.scorch;
    assert.deepEqual([sc.x, sc.y, sc.r, sc.from, sc.until], [c.x, c.y, DUNGEON.ULT_SCORCH_R, r.clock.now, r.clock.now + WEAPONS.fire.ult.scorchMs!]);
    const hp0 = new Map(r.room.monsters.map((m) => [m.id, m.hp]));
    const wizHp = r.room.wizard.hp;
    r.step(1000);
    let inside = 0;
    for (const m of r.room.monsters) {
      const lost = hp0.get(m.id)! - m.hp;
      if (Math.hypot(m.x - sc.x, m.y - sc.y) <= sc.r) {
        inside++;
        assert.equal(lost, dps);
      } else assert.equal(lost, 0);
    }
    assert(inside >= 3, 'the three at the edge burn');
    assert(r.room.monsters.some((m) => Math.hypot(m.x - sc.x, m.y - sc.y) > sc.r), 'the late one is outside');
    const blows = r.all('dgStrike', from).reduce((n, s) => n + s.dmg, 0);
    assert.equal(wizHp - r.room.wizard.hp, blows, 'scorch never hurts the wizard (only blows did)');
  }
  // the ultimate at a monster (ULT_SCORCH_R where it hit) and at another circle (ULT_SCORCH_R at its centre)
  {
    const r = run({ seed: SEED + 2, weapon: 'fire', stage: stageWith([wave(2)]) });
    r.play();
    r.spawned(2);
    r.room.set(undefined, RAGE_MAX, r.clock.now);
    r.submit(r.room.monsters[0]!.name.toUpperCase());
    r.until(() => r.all('dgScorch').length > 0, 3000, 'the ultimate lands');
    const res = r.last('dgBoltResult')!;
    assert.equal(res.dmg, scaledDamage(WEAPONS.fire.ult.power!, 100));
    const sc = r.last('dgScorch')!.scorch;
    assert.deepEqual([sc.x, sc.y, sc.r, sc.until - sc.from], [res.x, res.y, DUNGEON.ULT_SCORCH_R, WEAPONS.fire.ult.scorchMs]);
    const c1 = r.room.circles.find((c) => c.id !== r.room.wizard.circleId)!;
    r.room.set(undefined, RAGE_MAX, r.clock.now);
    const from = r.log.length;
    r.submit(c1.name.toUpperCase());
    r.until(() => r.all('dgScorch', from).length > 0, 3000, 'the point ultimate lands');
    const g = r.all('dgScorch', from)[0]!.scorch;
    assert.deepEqual([g.x, g.y, g.r], [c1.x, c1.y, DUNGEON.ULT_SCORCH_R]);
  }
});
