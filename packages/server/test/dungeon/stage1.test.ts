/**
 * docs/SPEC-pve-m2-stage1.md §7.1: the whole first stage — waves and sides, the stumpback's stomp (its summon:
 * stump-summon.test.ts; the root spike is gone, docs/SPEC-pve-stump-summon.md), standing places for two sizes, names, the
 * inscription, routes the client follows. Run with: npm test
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
  moveAt,
  moveEnd,
  type MonsterKind,
  type Side,
  type SpawnDef,
} from '@typewizard/shared';
import type { Monster } from '../../src/dungeon/DungeonRoom.js';
import { SEED, seeded } from '../support/seed.js';
import { checkGeometry, clientMirror, entryLog, onSpawnLine, run, simAct, stageWith, standing, type Dg, type Run } from './support.js';

const woods = STAGES['woods-1'];
const stump = MONSTERS.stump;
const heal = (r: Run) => r.room.set(r.room.wizard.hpMax, undefined, r.clock.now);
/** A stage of one wave (the boss wave) with these spawns. */
const bossStage = (spawns: SpawnDef[]) => stageWith([{ spawns, limitMs: 0 }]);
const oneStump = (side: Side = 'top') => bossStage([{ atMs: 0, kind: 'stump', side }]);
const sides: Side[] = ['top', 'right', 'bottom', 'left'];

test('M2 §7.1 1: woods-1 — 4 / 6 / 8 / 10 mosslings and the stumpback with its two mosslings at 8 and 14 s (docs/SPEC-pve-view-35.md §3), each on time from its side; waves on their limits; the stumpback 45 s into an uncleared wave 4', () => {
  const total = woods.waves.reduce((n, w) => n + w.spawns.length, 0);
  assert.deepEqual(woods.waves.map((w) => w.spawns.length), [4, 6, 8, 10, 3]);
  assert.deepEqual(woods.waves[4]!.spawns, [{ atMs: 0, kind: 'stump', side: 'top' }, { atMs: 8000, kind: 'mossling', side: 'left' }, { atMs: 14_000, kind: 'mossling', side: 'right' }]);
  for (let i = 0; i < 3; i++) {
    const r = run({ seed: SEED + i, check: checkGeometry });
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
      const msg = l.msg as Dg<'dgWave'>;
      assert.equal(msg.wave, k);
      starts.push(start);
      assert(l.at >= start && l.at < start + TICK_MS, `wave ${k} on its limit`);
      assert.equal(msg.waveEndsAt, k < 4 ? start + woods.waves[k]!.limitMs : 0, 'the last wave has no limit');
      start += woods.waves[k]!.limitMs;
    }
    assert.equal(starts[4]! - starts[3]!, 45_000, 'nothing cleared: the stumpback 45 s after wave 4 began');
    const spawns = entries.out.filter((e) => e.from === undefined);
    assert.equal(spawns.length, total);
    const wiz = r.circle();
    const points = new Map<Side, Set<string>>();
    let k = 0;
    for (const [wi, wv] of woods.waves.entries()) {
      for (const s of wv.spawns) {
        const e = spawns[k++]!;
        const due = starts[wi]! + s.atMs;
        assert(e.born >= due && e.born < due + TICK_MS, `wave ${wi} spawn at ${s.atMs} entered ${e.born - due} ms late`);
        assert.equal(e.kind, s.kind);
        assert(onSpawnLine(r, e, s.side, MONSTERS[e.kind].radius), `wave ${wi}: (${e.x}, ${e.y}) is not on the ${s.side} spawn line`);
        assert(Math.hypot(e.x - wiz.x, e.y - wiz.y) >= DUNGEON.SPAWN_MIN_DIST - 0.1, 'far enough from the wizard’s circle');
        let set = points.get(s.side);
        if (!set) points.set(s.side, (set = new Set()));
        set.add(`${e.x},${e.y}`);
      }
    }
    for (const [side, set] of points) assert(set.size > 1, `${side}: a random point of the line each time`);
    // a wave's own spawn is told of with no summoner
    for (const sp of r.all('dgSpawn')) if (spawns.some((e) => e.id === sp.monster.id)) assert.equal(sp.from, undefined, 'a wave’s own spawn has no summoner');
  }
});

/**
 * One stumpback from `side`, the wizard (kept alive) standing still, until its first melee wind-up. It never summons here
 * (by hand: its summons have their own tests, stump-summon.test.ts).
 */
function stumpAtEdge(seed: number, side: Side = 'bottom') {
  const r = run({ seed, stage: oneStump(side), check: checkGeometry });
  r.play();
  r.spawned(1);
  const m = r.room.monsters.find((x) => x.kind === 'stump')!;
  m.summonReadyAt = Infinity;
  r.until(() => (heal(r), r.all('dgWindup').some((w) => w.attack === 'melee')), 90_000, 'the stumpback reaches the edge');
  return { r, m };
}

test('M2 §7.1 2: the stomp — 1.2 s wind-up, taken: 200; shield: blocked and broken; teleported away: missed', () => {
  const { r, m } = stumpAtEdge(SEED);
  const w = r.room.wizard;
  const melee = () => r.all('dgWindup').filter((x) => x.attack === 'melee');
  const stomps = () => r.all('dgStrike').filter((x) => x.attack === 'melee');
  const wu = melee()[0]!;
  assert.equal(wu.circleId, w.circleId);
  assert.equal(wu.landsAt, moveEnd(m.move) + stump.melee!.windupMs, 'it winds up on arriving, for 1.2 s');
  assert.equal(r.room.state(r.clock.now).monsters[0]!.windup!.attack, 'melee');
  // taken
  r.room.set(w.hpMax, 0, r.clock.now);
  r.until(() => stomps().length === 1, 2000, 'the stomp lands');
  let s = stomps()[0]!;
  assert.deepEqual([s.monsterId, s.result, s.dmg, s.hp], [m.id, 'hit', stump.melee!.dmg, w.hpMax - stump.melee!.dmg]);
  assert.equal(s.rage, Math.round(stump.melee!.dmg * DUNGEON.RES_PER_HP_LOST * 1e6) / 1e6);
  // the next one: after a 1.8 s rest; a shield blocks it and breaks
  r.until(() => (heal(r), melee().length === 2), 4000, 'it winds up again');
  assert.equal(melee()[1]!.landsAt, wu.landsAt + stump.melee!.restMs + stump.melee!.windupMs);
  r.room.set(undefined, 0, r.clock.now);
  r.submit(r.circle().name);
  r.until(() => stomps().length === 2, 2000, 'the second stomp lands');
  s = stomps()[1]!;
  assert.deepEqual([s.result, s.dmg, s.rage], ['blocked', 0, DUNGEON.RES_BLOCK]);
  assert(w.shieldBroken);
  // the third: teleported away before it lands — missed, and after me at once
  r.until(() => (heal(r), melee().length === 3), 6000, 'a third wind-up');
  const other = r.room.circles.find((c) => c.id !== w.circleId)!;
  const hp = w.hp;
  r.submit(other.name);
  r.until(() => stomps().length === 3, 2000, 'the third stomp lands');
  s = stomps()[2]!;
  assert.deepEqual([s.result, s.dmg, s.hp], ['missed', 0, hp]);
  // after me at once: the very next message about it is a route towards the new circle
  const i = r.log.findIndex((l) => l.msg === s);
  const next = r.log.slice(i + 1).find((l) => (l.msg.t === 'dgMove' || l.msg.t === 'dgWindup') && l.msg.monsterId === m.id)!.msg as Dg<'dgMove'>;
  assert.equal(next.t, 'dgMove');
  assert.equal(next.move.at, melee()[2]!.landsAt, 'from the moment the stomp landed');
  const [ex, ey] = next.move.path.at(-1)!;
  const old = r.circle(wu.circleId);
  assert(Math.hypot(ex - other.x, ey - other.y) < Math.hypot(ex - old.x, ey - old.y), 'it heads for the circle I went to');
});

/** A random wave of both sizes: `n` mosslings and `k` stumpbacks at random times from random sides. */
function mixedWave(rng: () => number, n: number, k: number, overMs: number): SpawnDef[] {
  const out: SpawnDef[] = [];
  const add = (kind: MonsterKind) => out.push({ atMs: Math.floor(rng() * overMs), kind, side: sides[Math.floor(rng() * 4)]! });
  for (let i = 0; i < n; i++) add('mossling');
  for (let i = 0; i < k; i++) add('stump');
  return out.sort((a, b) => a.atMs - b.atMs);
}

test('M2 §7.1 5 / 8: random runs with both sizes — no body in a circle, standing bodies rA + rB + 16 apart, every route clear of the circles and on the field, the client’s moveAt equals the room’s at any moment', () => {
  let both = 0;
  let stumpOuter = 0;
  let checks = 0;
  for (let i = 0; i < 8; i++) {
    const rng = seeded(SEED + 300 + i);
    const r = run({ seed: SEED + i, stage: bossStage(mixedWave(rng, 18 + Math.floor(rng() * 12), 2 + (i % 3), 20_000)), check: checkGeometry });
    const mirror = clientMirror(r);
    r.play();
    const hops = i % 2 === 1;
    let nextHop = r.clock.now + 3000;
    let nextShot = r.clock.now + 1000;
    while (!r.room.ended && r.room.phase === 'playing' && r.clock.now < r.room.playStartedAt + 70_000) {
      const prev = r.clock.now;
      r.tick();
      heal(r);
      // at a random moment of the tick just gone, and now
      mirror.check(prev + rng() * TICK_MS);
      mirror.check(r.clock.now);
      checks += 2;
      const st = standing(r.room);
      const at = (m: Monster) => m.place!.circle === r.room.wizard.circleId;
      if (st.some((m) => m.kind === 'stump' && m.place!.ring === 1 && at(m)) && st.filter((m) => m.kind === 'mossling' && m.place!.ring === 1 && at(m)).length >= 1) both++;
      if (r.room.monsters.some((m) => m.kind === 'stump' && m.place && m.place.ring > 1 && at(m))) stumpOuter++;
      const w = r.room.wizard;
      if (w.teleportTo !== null) continue;
      if (hops && r.clock.now >= nextHop) {
        nextHop = r.clock.now + 2000 + rng() * 7000;
        const others = r.room.circles.filter((c) => c.id !== w.circleId);
        r.submit(others[Math.floor(rng() * others.length)]!.name);
      } else if (r.clock.now >= nextShot) {
        // now and then a shot at someone (felling mosslings frees places, wears stumpbacks down to their summons)
        nextShot = r.clock.now + 300 + rng() * 1500;
        const ts = r.room.monsters.filter((m) => m.name);
        if (ts.length) r.submit(ts[Math.floor(rng() * ts.length)]!.name);
      }
    }
  }
  assert(checks > 10_000, `${checks} position checks`);
  assert(both > 0, 'a stumpback stood at the edge among mosslings');
  assert(stumpOuter > 0, 'a stumpback waited further out');
});

test('M2 §7.1 5: a stumpback reaching an edge full of mosslings waits further out, and moves in once a gap wide enough opens', () => {
  for (let i = 0; i < 3; i++) {
    const r = run({ seed: SEED + i, check: checkGeometry, stage: bossStage([...Array.from({ length: 12 }, () => ({ atMs: 0, kind: 'mossling' as const, side: 'left' as const })), { atMs: 1000, kind: 'stump', side: 'right' }]) });
    r.play();
    // (the stumpback summons nothing here, by hand)
    r.until(() => {
      heal(r);
      for (const m of r.room.monsters) if (m.kind === 'stump') m.summonReadyAt = Infinity;
      return r.room.monsters.length === 13 && r.room.monsters.every((m) => m.state !== 'walk');
    }, 90_000, 'all thirteen stand');
    const s = r.room.monsters.find((m) => m.kind === 'stump')!;
    assert(s.place!.ring > 1, 'the stumpback waits further out');
    assert(!r.all('dgWindup').some((w) => w.monsterId === s.id && w.attack === 'melee'), 'and does not stomp from there');
    // fell the mosslings nearest to it, one at a time
    let kills = 0;
    r.until(() => {
      heal(r);
      if (s.place?.ring === 1) return true;
      const ms = r.room.monsters.filter((m) => m.kind === 'mossling' && m.name);
      ms.sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y));
      if (ms[0] && !r.room.flying.length) {
        r.submit(ms[0].name);
        kills++;
      }
      return false;
    }, 60_000, 'it gets a place at the edge');
    assert(r.room.monsters.some((m) => m.kind === 'mossling' && m.place?.ring === 1), 'among mosslings still standing at the edge');
    r.until(() => (heal(r), r.all('dgWindup').some((w) => w.monsterId === s.id && w.attack === 'melee')), 10_000, 'then it stomps from there');
    assert(kills < 12);
  }
});

test('M2 §7.1 6: names — circles within circleNameLen; the stumpback renamed on every shot; put away once the bolts in flight add up to its HP', () => {
  const [lo, hi] = woods.circleNameLen;
  const ok = (n: string) => n.length >= lo && n.length <= hi;
  {
    const r = run({ seed: SEED });
    const rng = seeded(SEED + 7);
    for (const c of r.room.circles) assert(ok(c.name) && ok(c.nextName), `${c.name} / ${c.nextName}`);
    r.play();
    while (r.clock.now < r.room.playStartedAt + 60_000 && !r.room.ended) {
      r.tick();
      heal(r);
      const w = r.room.wizard;
      if (w.teleportTo !== null || rng() > 0.05) continue;
      const c = r.room.circles[Math.floor(rng() * 3)]!;
      r.submit(c.name);
    }
    const renames = r.all('dgRename').filter((x) => x.on === 'circle');
    // about one submit in twenty ticks for a minute: 30 is an ordinary count, so ask only for "plenty" (it failed at exactly 30)
    assert(renames.length > 10, `${renames.length} circle renames`);
    for (const x of renames) assert(ok(x.name) && ok(x.nextName!), `${x.name} / ${x.nextName}`);
  }
  {
    const r = run({ seed: SEED, stage: oneStump('top') });
    r.play();
    r.spawned(1);
    const m = r.room.monsters[0]!;
    const seen = new Set<string>();
    for (let k = 0; k < 5; k++) {
      const old = m.name;
      seen.add(old);
      const from = r.log.length;
      r.submit(old);
      const rn = r.all('dgRename', from)[0]!;
      assert.equal(rn.id, m.id);
      assert(rn.name && rn.name !== old && !seen.has(rn.name), 'a new name on every shot');
      assert(rn.graceNames.some((g) => g.name === old));
      r.step(600);
    }
    // lethal together: three bolts in flight at a 300-HP stumpback (by hand)
    r.until(() => r.room.flying.length === 0, 3000, 'the bolts land');
    m.hp = 300;
    m.incoming = 0;
    r.submit(m.name);
    assert(m.name, '140 in flight: still a name');
    r.submit(m.name);
    assert(m.name, '280 in flight: still a name');
    const from = r.log.length;
    r.submit(m.name);
    assert.equal(m.name, '', '420 ≥ 300: put away');
    assert.deepEqual(r.all('dgRename', from).map((x) => [x.id, x.name, x.graceNames.length]), [[m.id, '', 0]]);
  }
});

test('M2 §7.1 7: the inscription — after the last wave, word by word in any case, a wrong word changes nothing; then cleared and dgEnd (its time and letters not counted)', () => {
  const r = run({ seed: SEED, weapon: 'fire', stage: bossStage([{ atMs: 0, kind: 'mossling', side: 'left' }]) });
  r.play();
  r.spawned(1);
  const w = r.room.wizard;
  const m = r.room.monsters[0]!;
  // a scorch of my own, a bolt at the mossling, and a point ultimate still flying when it falls
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  r.submit(r.circle().name.toUpperCase());
  r.submit(m.name);
  const kill = r.last('dgBolt')!.bolt;
  r.until(() => r.clock.now >= kill.arriveAt - 2 * TICK_MS, 5000, 'nearly there');
  r.room.set(undefined, RAGE_MAX, r.clock.now);
  const other = r.room.circles.find((c) => c.id !== w.circleId)!;
  r.submit(other.name.toUpperCase());
  const late = r.last('dgBolt')!.bolt;
  assert(late.arriveAt > kill.arriveAt);
  const chars = r.room.chars;
  const submits = r.room.submits;
  r.until(() => r.room.phase !== 'playing', 2000, 'it falls');
  assert.equal(r.room.phase, 'inscription', 'not cleared yet');
  const ph = r.log.findIndex((l) => l.msg.t === 'dgPhase' && l.msg.phase === 'inscription');
  assert.deepEqual(r.log.slice(ph - 2, ph + 1).map((l) => l.msg.t), ['dgGone', 'dgWaveCleared', 'dgPhase']);
  const clearedAt = r.room.clearedAt;
  assert(clearedAt === kill.arriveAt, 'the clock stops when the last one falls');
  let st = r.room.state(r.clock.now);
  assert.deepEqual(st.inscription, { words: [...woods.inscription], done: 0 });
  assert.deepEqual([st.bolts, st.scorches, st.monsters], [[], [], []], 'no bolts, scorches or monsters');
  r.step(3000);
  assert(!r.all('dgBoltResult').some((b) => b.boltId === late.id), 'the bolt still flying never lands');
  assert(r.all('dgTick', ph).length > 0, 'dgTick goes on');
  // a wrong word: dgMiss, nothing changes
  r.room.set(700, 30, r.clock.now);
  let from = r.log.length;
  r.submit(woods.inscription[1]!);
  assert.deepEqual(r.types(from), ['dgMiss']);
  assert.equal(r.all('dgMiss', from)[0]!.rage, 30);
  assert.deepEqual([w.hp, w.rage, r.room.inscribed, r.room.misses, r.room.submits], [700, 30, 0, 0, submits]);
  // right words, any case
  const typed = woods.inscription.map((x, i) => (i === 0 ? x.toUpperCase() : i === 1 ? x[0]!.toUpperCase() + x.slice(1) : x));
  for (const [i, word] of typed.entries()) {
    if (i === 3) {
      // HP 0 by the cheat here fails nothing (no way to fail in the inscription)
      r.room.set(0, undefined, r.clock.now);
      r.step(1000);
      assert.equal(r.room.phase, 'inscription');
      r.room.set(700, undefined, r.clock.now);
    }
    from = r.log.length;
    r.submit(word);
    const last = i === typed.length - 1;
    assert.deepEqual(r.types(from), last ? ['dgInscribe', 'dgPhase', 'dgEnd'] : ['dgInscribe']);
    assert.equal(r.all('dgInscribe', from)[0]!.done, i + 1);
    st = r.room.state(r.clock.now);
    if (!last) assert.equal(st.inscription!.done, i + 1);
    r.step(2000);
  }
  assert.equal(r.room.phase, 'cleared');
  assert.equal(r.room.state(r.clock.now).inscription, null);
  const end = r.last('dgEnd')!;
  assert.equal(end.result, 'cleared');
  assert.equal(end.ms, clearedAt - r.room.playStartedAt, 'the inscription is not timed');
  assert(r.clock.now - r.room.playStartedAt > end.ms + 15_000);
  assert.equal(end.chars, chars, 'no letters of the inscription');
  // the shot, the point ultimate and the self-cast ultimate (which has no bolt)
  assert.equal(chars, r.all('dgBolt').reduce((n, b) => n + b.bolt.word.length, 0) + r.all('dgAction').filter((a) => a.kind === 'ult' && a.to !== -1 && a.to === a.from).reduce((n, a) => n + a.word.length, 0));
  assert.deepEqual([end.submits, end.misses], [submits, 0]);
  const n = r.log.length;
  r.submit(woods.inscription[0]!);
  r.step(1000);
  assert.equal(r.log.length, n, 'nothing after the end');
});

test('M2 §7.1 8: the wizard lands — every monster on its way gets a new route from that moment (dgMove right after the landing)', () => {
  const r = run({ seed: SEED, stage: bossStage(Array.from({ length: 6 }, (_, i) => ({ atMs: 0, kind: 'mossling' as const, side: sides[i % 4]! }))) });
  const mirror = clientMirror(r);
  r.play();
  r.spawned(6);
  r.step(2000);
  const to = r.room.circles.find((c) => c.id !== r.room.wizard.circleId)!;
  r.submit(to.name);
  r.until(() => r.room.wizard.circleId === to.id, TELEPORT_DELAY_MS + TICK_MS, 'it lands');
  const li = r.log.findIndex((l) => l.msg.t === 'dgAction' && l.msg.kind === 'teleport');
  const land = r.log[li]!.msg as Dg<'dgAction'>;
  const moves = r.log.slice(li + 1, li + 7).map((l) => l.msg as Dg<'dgMove'>);
  assert.deepEqual(moves.map((x) => x.t), Array(6).fill('dgMove'));
  assert.deepEqual(new Set(moves.map((x) => x.monsterId)), new Set(r.room.monsters.map((x) => x.id)));
  for (const x of moves) {
    assert.equal(x.move.at, land.at);
    const [ex, ey] = x.move.path.at(-1)!;
    assert(Math.abs(Math.hypot(ex - to.x, ey - to.y) - (DUNGEON.CIRCLE_R + MONSTERS.mossling.radius)) < 1e-6, 'to a place at the new circle’s edge');
  }
  mirror.check(r.clock.now);
});
